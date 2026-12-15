/** Calls to outside services: time limits, one retry, spacing and short-term caching. */

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface UpstreamOptions {
  /** Plain name for error messages, such as "The routing service". */
  name: string;
  timeoutMs?: number;
  /** Give up on the first attempt sooner than this, and ask again. For servers that sometimes hang. */
  firstMs?: number;
  signal?: AbortSignal;
}

export async function fetchJson<T>(url: string, init: RequestInit, options: UpstreamOptions): Promise<{ status: number; body: T }> {
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout((attempt === 0 ? options.firstMs : undefined) ?? options.timeoutMs ?? 12_000);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    try {
      const res = await fetch(url, {
        ...init,
        signal,
        headers: { 'user-agent': 'emergency-nav-prototype/0.1', accept: 'application/json', ...init.headers },
      });
      if ((res.status === 429 || res.status >= 500) && attempt === 0) {
        await res.body?.cancel();
        await wait(800);
        continue;
      }
      if (res.status === 429) throw new UserError(503, 'busy', `${options.name} is receiving too many requests. Wait a few seconds and try again.`);
      if (res.status >= 500) throw new UserError(502, 'upstream', `${options.name} is not working right now. Try again shortly.`);
      return { status: res.status, body: (await res.json()) as T };
    } catch (error) {
      if (error instanceof UserError || options.signal?.aborted) throw error;
      if (attempt === 0 && (!timeout.aborted || options.firstMs)) {
        await wait(timeout.aborted ? 0 : 400);
        continue;
      }
      throw new UserError(504, 'unreachable', timeout.aborted
        ? `${options.name} took too long to answer. Try again.`
        : `${options.name} could not be reached. Check the internet connection.`);
    }
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts at most one call per interval. Public servers ask for this. Calls that can wait go after all others. */
export function spacer(intervalMs: number): (canWait?: boolean) => Promise<void> {
  const first: (() => void)[] = [];
  const later: (() => void)[] = [];
  let next = 0;
  let planned = false;
  const start = () => {
    if (planned || first.length + later.length === 0) return;
    planned = true;
    setTimeout(() => {
      planned = false;
      next = Date.now() + intervalMs;
      (first.shift() ?? later.shift())!();
      start();
    }, Math.max(0, next - Date.now()));
  };
  return (canWait = false) => new Promise((go) => { (canWait ? later : first).push(go); start(); });
}

/** Small cache for repeated identical requests. Never holds Google content. */
export class ShortCache<T> {
  private readonly items = new Map<string, { at: number; value: Promise<T> }>();
  private readonly ttlMs: number;
  private readonly max: number;
  constructor(ttlMs: number, max = 200) {
    this.ttlMs = ttlMs;
    this.max = max;
  }
  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.items.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value;
    const value = load();
    this.items.delete(key);
    this.items.set(key, { at: Date.now(), value });
    value.catch(() => this.items.delete(key));
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value!);
    return value;
  }
}
