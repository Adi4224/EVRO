/** Records from the microphone as 16 kHz mono sound, and notices when someone starts and stops talking. */

const RATE = 16_000;
const FRAME_MS = 30;
const FRAME = (RATE * FRAME_MS) / 1000;

const WORKLET = `registerProcessor('evro-recorder', class extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; }
});`;

export interface RecorderEvents {
  /** Loudness from 0 to 1, about 30 times a second. */
  level(value: number): void;
  /** Called while talking, with everything recorded so far. */
  progress(): void;
  /**
   * Recording has ended. `spoke` is false when no voice was noticed. There may
   * still be a very quiet one in `wav()`, unless `silent` says that no
   * microphone gave any sound at all.
   */
  end(result: { spoke: boolean; silent: boolean; tried: string[] }): void;
  /** The usual microphone did not hear the voice, and this one did. */
  switched(microphone: { id: string; name: string }, from: string): void;
}

export interface Recording {
  /** Base64 WAV from just before the first word. Null before anyone speaks, and everything once the recording has ended without a clear voice. */
  wav(): string | null;
  /** How long the last word has been over, in milliseconds. */
  quietMs(): number;
  finish(): void;
  cancel(): void;
}

const START_TIMEOUT_MS = 7000;
const LONGEST_MS = 25_000;
/** With no voice for this long, the other microphones are tried as well. */
const TRY_OTHERS_MS = 1500;
/** Shorter than this, a sound is a click or a knock and not a word. */
const SHORTEST_WORD = 150 / FRAME_MS;
const PROGRESS_MS = 900;
/** A microphone hisses or clicks for a moment after it opens. No voice is looked for until then. */
const SETTLE = 500 / FRAME_MS;
/** Below this, a microphone is not delivering sound. Even a quiet room measured 0.0003, and a headset without a microphone 0.0001. */
const SILENT = 0.0002;
/** Inputs that carry the computer's own sound, and wireless headsets, whose sound quality drops when they are opened. */
const NOT_BY_ITSELF = /stereo mix|what u hear|loopback|virtual|cable|streaming|hands-?free|bluetooth/i;

let prepared: Promise<AudioContext> | null = null;

/** Sets up sound processing once. Done ahead of time, it does not cost the first word. */
export function prepareRecorder(): Promise<AudioContext> {
  prepared ??= (async () => {
    const context = new AudioContext();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try {
      await context.audioWorklet.addModule(url);
      return context;
    } catch (error) {
      void context.close();
      prepared = null;
      throw error;
    } finally { URL.revokeObjectURL(url); }
  })();
  return prepared;
}

/** One open microphone. Everything is kept from the start, so no words are lost while choosing between several. */
class Ear {
  readonly name: string;
  readonly id: string;
  readonly frames: Float32Array[] = [];
  loudest = 0;
  firstVoice = -1;
  lastVoice = -1;
  /** Loudness just now. */
  loud = 0;
  /** How many moments of voice there were. */
  voiced = 0;
  private energy = 0;
  /** Background noise. Starts at what a quiet room sounds like. */
  private floor = 0.0005;
  private settled = 0;
  private streak = 0;
  private readonly source: MediaStreamAudioSourceNode;
  private readonly node: AudioWorkletNode;
  private readonly stream: MediaStream;

  constructor(context: AudioContext, stream: MediaStream, id: string) {
    this.stream = stream;
    this.id = id;
    this.name = plainName(stream.getAudioTracks()[0]!.label) || 'the microphone';
    const step = context.sampleRate / RATE;
    let frame = new Float32Array(FRAME);
    let filled = 0;
    let position = 0; // Where the next output sample falls in the incoming sound.
    let sum = 0;
    let count = 0;
    this.source = context.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(context, 'evro-recorder', { numberOfInputs: 1, numberOfOutputs: 0 });
    this.source.connect(this.node);
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      // Averages the samples that fall into each output sample, which also removes most aliasing.
      for (const x of e.data) {
        sum += x; count++;
        if (++position < step) continue;
        position -= step;
        frame[filled++] = sum / count;
        sum = 0; count = 0;
        if (filled < FRAME) continue;
        const done = frame;
        frame = new Float32Array(FRAME);
        filled = 0;
        this.hear(done);
      }
    };
  }

  private hear(f: Float32Array): void {
    this.frames.push(f);
    let power = 0;
    for (const x of f) power += x * x;
    const loud = Math.sqrt(power / f.length);
    this.loud = loud;
    // Some devices send pure silence at first, which is not part of settling.
    if (loud > 0 && this.settled < SETTLE) this.settled++;
    if (this.settled < SETTLE) return;
    this.loudest = Math.max(this.loudest, loud);
    const n = this.frames.length - 1;
    const talking = loud > Math.max(0.0014, this.floor * 3);
    // Follows the noise down at once. Upwards it is learned slowly, and hardly at all while talking.
    this.floor += (loud - this.floor) * (loud < this.floor ? 0.25 : talking ? 0.004 : 0.06);
    this.streak = talking ? this.streak + 1 : 0;
    if (this.streak >= 3) {
      if (this.firstVoice < 0) { this.firstVoice = n - 2; this.voiced = 2; this.energy = 0; }
      this.lastVoice = n;
      this.voiced++;
    }
    if (this.firstVoice >= 0) this.energy += loud;
  }

  /** What was heard was not a word. */
  forget(): void { this.firstVoice = this.lastVoice = -1; }

  /** How loud the voice is on this microphone. */
  voice(): number {
    return this.firstVoice < 0 ? 0 : this.energy / (this.frames.length - this.firstVoice);
  }

  /** Everything from just before the first word. A voice heard right after settling may have started earlier. */
  spoken(): Float32Array[] { return this.frames.slice(this.firstVoice < 2 * SETTLE ? 0 : this.firstVoice - 12); }

  quietMs(): number { return this.lastVoice < 0 ? 0 : (this.frames.length - 1 - this.lastVoice) * FRAME_MS; }

  ended(listener: () => void): void { this.stream.getAudioTracks()[0]!.onended = listener; }

  close(): void {
    this.node.port.onmessage = null;
    this.source.disconnect();
    this.stream.getTracks().forEach((t) => t.stop());
  }
}

/** Chrome puts "Default - " in front of the name of the standard microphone. */
const plainName = (label: string) => label.replace(/^(default|communications) - /i, '');

const openMicrophone = (deviceId: MediaTrackConstraints['deviceId']) => navigator.mediaDevices.getUserMedia({
  audio: { ...(deviceId && { deviceId }), channelCount: 1, echoCancellation: true, noiseSuppression: true,
    // The browser's volume control distorts the first words while it adjusts. `encode` sets the volume instead.
    autoGainControl: false },
});

/** The microphone that heard a voice last, since the page was opened. */
let proven: string | null = null;

/**
 * Records one sentence. The chosen microphone comes first. If it is not known
 * to work, or nothing is heard on it, the others listen too and the one that
 * hears the voice best is used. `pauseMs` says how long a pause ends the
 * recording. It may change while someone is talking.
 */
export async function record(deviceId: string | null, pauseMs: () => number, on: RecorderEvents): Promise<Recording> {
  if (!window.isSecureContext || !navigator.mediaDevices) throw new DOMException('insecure', 'SecurityError');
  const [opened, sound] = await Promise.allSettled([
    openMicrophone(deviceId ? { ideal: deviceId } : undefined),
    prepareRecorder().then(async (c) => { await c.resume(); return c; }),
  ]);
  if (opened.status === 'rejected') throw opened.reason;
  if (sound.status === 'rejected') {
    opened.value.getTracks().forEach((t) => t.stop());
    throw sound.reason;
  }
  const context = sound.value;
  const first = new Ear(context, opened.value, deviceId ?? '');
  const ears = [first];
  const started = performance.now();
  let reported = started;
  let others = false;
  let open = true;

  /** The microphone that hears the voice best. The person's own one wins unless another is clearly better. */
  const best = (): Ear | null => {
    const score = (e: Ear) => e.voice() * (e === first ? 1.5 : 1);
    const ear = ears.reduce((a, b) => (score(b) > score(a) ? b : a));
    return ear.firstVoice < 0 ? null : ear;
  };

  const close = () => { open = false; clearInterval(clock); ears.forEach((e) => e.close()); void context.suspend(); };
  const end = () => {
    if (!open) return;
    close();
    const ear = best();
    if (ear) {
      proven = ear.name;
      if (first.firstVoice < 0) on.switched({ id: ear.id, name: ear.name }, first.name);
    }
    on.end({ spoke: ear !== null, silent: ears.every((e) => e.loudest < SILENT), tried: ears.map((e) => e.name) });
  };

  const openOthers = async () => {
    if (others) return;
    others = true;
    for (const m of await microphones()) {
      if (m.name === first.name || NOT_BY_ITSELF.test(m.name)) continue;
      void openMicrophone({ exact: m.id }).then((stream) => {
        if (open) ears.push(new Ear(context, stream, m.id));
        else stream.getTracks().forEach((t) => t.stop());
      }).catch(() => undefined); // One that is in use elsewhere is no loss.
    }
  };

  // A clock of its own, because a broken microphone may send nothing at all.
  const clock = setInterval(() => {
    const now = performance.now();
    const ear = best();
    const loudest = ear ?? ears.reduce((a, b) => (b.loud > a.loud ? b : a));
    on.level(Math.min(1, Math.sqrt(loudest.loud / Math.max(loudest.loudest, 0.02)) * 0.9));
    if (!ear) {
      if (now - started > TRY_OTHERS_MS) void openOthers();
      if (now - started > START_TIMEOUT_MS) end();
      return;
    }
    if (ear.quietMs() >= pauseMs()) return ear.voiced < SHORTEST_WORD ? ear.forget() : end();
    if ((ear.frames.length - ear.firstVoice) * FRAME_MS > LONGEST_MS) return end();
    if (now - reported >= PROGRESS_MS) { reported = now; on.progress(); }
  }, FRAME_MS);

  first.ended(end);
  if (proven !== first.name) void openOthers();

  return {
    quietMs: () => best()?.quietMs() ?? 0,
    wav: () => {
      const ear = best();
      if (ear) return encode(ear.spoken());
      return open ? null : encode(ears.reduce((a, b) => (b.loudest > a.loudest ? b : a)).frames);
    },
    finish: end,
    cancel: () => { if (open) close(); },
  };
}

function encode(frames: Float32Array[]): string {
  const samples = frames.length * FRAME;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, samples * 2, true);
  // Quiet microphones are common, so the loudest word always reaches the same volume.
  let peak = 0;
  for (const f of frames) for (const x of f) peak = Math.max(peak, Math.abs(x));
  const gain = Math.min(60, 0.7 / Math.max(peak, 1e-4));
  let at = 44;
  for (const f of frames) for (const v of f) { const x = v * gain; view.setInt16(at, Math.max(-1, Math.min(1, x)) * 0x7fff, true); at += 2; }
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

export async function microphones(): Promise<{ id: string; name: string }[]> {
  const all = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
  // Chrome lists the standard device twice, under a generic name as well.
  return all.filter((d) => d.kind === 'audioinput' && d.label && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d) => ({ id: d.deviceId, name: d.label }));
}
