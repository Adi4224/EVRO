import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { LoaderCircle, Mic, X } from 'lucide-react';
import type { Command, Incident, IncidentCategory, ManeuverKind } from '@evro/core';
import { isRoadblock } from '@evro/core';
import { answerConfirmation, run, type Result } from '../services/commands.ts';
import { inPreview, openInBrowser } from '../services/preview.ts';
import { dismissVoiceMessage, toggleListening } from '../services/voice.ts';
import { notify, set, useApp } from '../state.ts';
import { signSvg } from '../map/markers.ts';
import { roadNumber } from '../map/style.ts';

/** Runs a command from a button and shows the reason if it fails. */
export async function act(command: Command, options: { tell?: boolean } = {}): Promise<Result> {
  const result = await run(command);
  if (!result.ok) notify(result.text, 'problem');
  else if ((options.tell || result.canUndo) && !result.awaitingConfirmation) notify(result.text, 'info', result.canUndo);
  return result;
}

export function IconButton({ label, onClick, pressed, disabled, className = '', children }: {
  label: string; onClick: () => void; pressed?: boolean; disabled?: boolean; className?: string; children: ReactNode;
}) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export function Switch({ label, hint, checked, disabled, onChange }: {
  label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void;
}) {
  return (
    <label className={`switch${disabled ? ' is-disabled' : ''}`}>
      <span>{label}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <label key={id} className={id === value ? 'is-on' : ''}>
          <input type="radio" name={label} checked={id === value} onChange={() => onChange(id)} />{text}
        </label>
      ))}
    </div>
  );
}

export function Sign({ incident, category }: { incident?: Incident; category?: IncidentCategory }) {
  const kind = incident ? (isRoadblock(incident) ? 'road_closure' : incident.category) : category!;
  return <span className="sign-icon" dangerouslySetInnerHTML={{ __html: signSvg(kind) }} />;
}

/** "NH 16" as a milestone, any other road as plain text. */
export function Road({ name }: { name: string }) {
  const { kind, prefix, number } = roadNumber(name);
  if (!prefix) return <span className="road-name">{name}</span>;
  return <span className={`milestone is-${kind.toLowerCase()}`}><b>{prefix}</b><span>{number}</span></span>;
}

// ---------------------------------------------------------------- Direction arrows

const HEAD = 'M0 0 14 19H-14z';
const arrow = (path: string, x: number, y: number, turn: number, extra?: ReactNode) => (
  <>
    {extra}
    <path d={path} fill="none" stroke="currentColor" strokeWidth="9" strokeLinejoin="round" />
    <path d={HEAD} fill="currentColor" transform={`translate(${x} ${y}) rotate(${turn})`} />
  </>
);
const ghost = <path d="M24 60V10" fill="none" stroke="currentColor" strokeWidth="9" opacity=".35" />;

const RIGHT: Partial<Record<ManeuverKind, ReactNode>> = {
  slight_right: arrow('M22 60V42L42 20', 52, 8, 42),
  right: arrow('M18 60V34q0-8 8-8h18', 62, 26, 90),
  sharp_right: arrow('M18 60V20L42 42', 55, 54, 133),
  uturn_right: arrow('M16 60V24a14 14 0 0 1 28 0v16', 44, 58, 180),
  ramp_right: arrow('M24 60V46L42 24', 52, 12, 40, ghost),
};

export function ManeuverArrow({ kind, exit }: { kind: ManeuverKind; exit?: number | null }) {
  const right = kind.replace('left', 'right') as ManeuverKind;
  let drawing: ReactNode;
  if (RIGHT[right]) drawing = <g transform={kind === right ? undefined : 'translate(64 0) scale(-1 1)'}>{RIGHT[right]}</g>;
  else if (kind === 'roundabout') {
    drawing = (
      <>
        <path d="M32 62V48" stroke="currentColor" strokeWidth="9" />
        <circle cx="32" cy="34" r="14" fill="none" stroke="currentColor" strokeWidth="7" />
        <path d="M44 24l5-5" stroke="currentColor" strokeWidth="8" /><path d={HEAD} fill="currentColor" transform="translate(60 8) rotate(45) scale(.85)" />
        {exit && <text x="32" y="40.500" textAnchor="middle" fontSize="18" fontWeight="800" fill="currentColor">{exit}</text>}
      </>
    );
  } else if (kind === 'merge') drawing = arrow('M18 60C18 44 32 44 32 30V18', 32, 3, 0, <path d="M46 60C46 44 32 44 32 30" fill="none" stroke="currentColor" strokeWidth="9" opacity=".35" />);
  else if (kind === 'arrive') drawing = <path d="M32 62C20 46 12 37 12 25a20 20 0 0 1 40 0c0 12-8 21-20 37zm0-28a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" fill="currentColor" fillRule="evenodd" />;
  else if (kind === 'stop') drawing = <><circle cx="32" cy="32" r="19" fill="none" stroke="currentColor" strokeWidth="9" /><circle cx="32" cy="32" r="6" fill="currentColor" /></>;
  else if (kind === 'ferry') drawing = <path d="M10 40h44l-7 14H17zM18 36V24h28v12M30 24V12h4v12" fill="currentColor" stroke="currentColor" strokeWidth="2" />;
  else drawing = arrow('M32 60V20', 32, 3, 0);
  return <svg className="maneuver" viewBox="0 0 64 64" aria-hidden="true">{drawing}</svg>;
}

/** A flyover from the side, with the arrow on the level to take. */
export function LevelArrow({ kind }: { kind: 'up' | 'below' }) {
  const up = kind === 'up';
  return (
    <svg className="level-arrow" viewBox="0 0 56 32" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="4.500" strokeLinejoin="round">
      <path d={up ? 'M18 27H54' : 'M2 8H54M16 10v10M40 10v10'} opacity=".5" />
      <path d={up ? 'M2 27H9L22 9H42' : 'M2 27H42'} />
      <path d={up ? 'M41 1 54 9 41 17z' : 'M41 20.500 53 27 41 33.500z'} fill="currentColor" stroke="none" />
    </svg>
  );
}

// ---------------------------------------------------------------- Messages over the map

export function ConfirmCard() {
  const confirm = useApp((s) => s.confirm);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirm) yes.current?.focus(); }, [confirm]);
  if (!confirm) return null;
  const answer = async (ok: boolean) => {
    const result = await answerConfirmation(ok);
    if (ok) notify(result.text, result.ok ? 'info' : 'problem', result.canUndo);
  };
  return (
    <div className="confirm" role="alertdialog" aria-label="Please confirm" onKeyDown={(e) => { if (e.key === 'Escape') void answer(false); }}>
      <p>{confirm.question}</p>
      <div className="row">
        <button type="button" className="button" onClick={() => void answer(false)}>Cancel</button>
        <button type="button" className="button is-primary" ref={yes} onClick={() => void answer(true)}>{confirm.yes}</button>
      </div>
    </div>
  );
}

export function Notice() {
  const notice = useApp((s) => s.notice);
  return (
    <div aria-live="polite" className="notice-slot">
      {notice && (
        <div className={`notice is-${notice.tone}`} key={notice.id}>
          <span>{notice.text}</span>
          {notice.canUndo && <button type="button" className="notice-undo" onClick={() => { set({ notice: null }); void act({ name: 'undo', input: {} }, { tell: true }); }}>Undo</button>}
          <IconButton label="Dismiss" onClick={() => set({ notice: null })}><X size={18} /></IconButton>
        </div>
      )}
    </div>
  );
}

export function MicButton({ className = '' }: { className?: string }) {
  const listening = useApp((s) => s.voice.listening);
  const working = useApp((s) => s.voice.working);
  const label = listening ? 'Finish speaking' : 'Speak a command';
  return (
    <button type="button" className={`mic ${className}${listening ? ' is-listening' : ''}`} aria-pressed={listening} disabled={working} onClick={toggleListening} aria-label={label} title={label}>
      {working ? <LoaderCircle className="spin" size={22} /> : <Mic size={22} />}
    </button>
  );
}

/** Shows that the app is listening, what it heard, or why it could not listen. */
export function VoiceStatus() {
  const voice = useApp((s) => s.voice);
  const thinking = useApp((s) => s.thinking);
  if (voice.message) {
    return <div className="voice-status is-problem" role="alert"><span>{voice.message}</span>{inPreview && <button type="button" className="voice-open" onClick={() => void openInBrowser()}>Open in my browser</button>}<IconButton label="Dismiss" onClick={dismissVoiceMessage}><X size={18} /></IconButton></div>;
  }
  const busy = voice.working || (thinking && voice.heard !== '');
  if (!voice.listening && !busy) return null;
  return (
    <div className="voice-status" role="status">
      {voice.listening
        // The bars follow the real sound, so a silent microphone is easy to notice.
        ? <span className="bars" aria-hidden="true">{[0.5, 0.8, 1, 0.75, 0.45].map((share, i) => <i key={i} style={{ height: 5 + 25 * Math.min(1, voice.level * 1.5) * share }} />)}</span>
        : <LoaderCircle className="spin" size={22} aria-hidden="true" />}
      <span>{voice.heard || (voice.listening ? 'Listening. Say where you want to go.' : 'Working out the words')}</span>
    </div>
  );
}

const phone = matchMedia('(max-width: 820px)');
export const isPhone = () => phone.matches;
export const useIsPhone = () => useSyncExternalStore((f) => { phone.addEventListener('change', f); return () => phone.removeEventListener('change', f); }, () => phone.matches);
