/** Remembers how to take back the last change, so changes need no question first. */

let last: { done: string; back: () => Promise<void> | void } | null = null;

/** `done` completes the sentence "Undone: ..." shown after taking it back. */
export function remember(done: string, back: () => Promise<void> | void): void {
  last = { done, back };
}

export async function undoLast(): Promise<string | null> {
  const change = last;
  last = null;
  if (!change) return null;
  await change.back();
  return change.done;
}

export const forget = () => { last = null; };
