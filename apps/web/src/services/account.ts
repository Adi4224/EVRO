import type { SupabaseClient } from '@supabase/supabase-js';
import { get, set } from '../state.ts';

/**
 * Signing in. The password goes straight to the sign-in service and is never
 * kept. Accounts are made by the team's owner, so there is no way to join here.
 */

const SESSION = 'evro.account';
const PERSON = 'evro.person';

let client: Promise<SupabaseClient> | null = null;

/** The team's database, as the person who is signed in. Null where none is set up. */
export function database(): Promise<SupabaseClient> | null {
  const account = get().config?.account;
  if (!account) return null;
  // Loaded only where it is used, because it is larger than most of the app.
  client ??= import('@supabase/supabase-js').then(({ createClient }) => createClient(account.url, account.key, { auth: { storageKey: SESSION, detectSessionInUrl: false } }));
  return client;
}

function show(person: { id: string; email: string } | null): void {
  try {
    if (person) localStorage.setItem(PERSON, JSON.stringify(person));
    else localStorage.removeItem(PERSON);
  } catch { /* Private browsing: signed in until the page closes. */ }
  if (get().person?.id !== person?.id) set({ person });
}

export async function connectAccount(): Promise<void> {
  const connecting = database();
  if (!connecting) return;
  // Known at once, also without a connection, so that a ride gets its owner.
  try { set({ person: JSON.parse(localStorage.getItem(PERSON) ?? 'null') as { id: string; email: string } | null }); } catch { /* Signed out. */ }
  const db = await connecting;
  db.auth.onAuthStateChange((event, session) => {
    if (session) show({ id: session.user.id, email: session.user.email ?? '' });
    // Without a connection there is no fresh session, but the person is still signed in.
    else if (event === 'SIGNED_OUT' || localStorage.getItem(SESSION) === null) show(null);
  });
}

export async function signIn(email: string, password: string): Promise<void> {
  const db = await database();
  if (!db) throw new Error('No team database is set up yet.');
  const { error } = await db.auth.signInWithPassword({ email: email.trim(), password });
  if (!error) return;
  throw new Error(error.code === 'invalid_credentials' ? 'That email and password do not match an account.'
    : error.name === 'AuthRetryableFetchError' ? 'The sign-in service could not be reached. Check your connection, then try again.'
      : `You could not be signed in. ${error.message}`);
}

export async function signOut(): Promise<void> {
  await (await database())?.auth.signOut({ scope: 'local' });
  show(null);
}
