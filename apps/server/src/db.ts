import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { postgis } from '@electric-sql/pglite-postgis';
import { ROOT } from './config.ts';

/**
 * PostgreSQL with PostGIS, running inside this process and saved to a folder.
 * It runs the same migration files as Supabase, including the security rules.
 */

export type Query = Pick<Transaction, 'query'>;

export interface Db {
  /** Runs as a signed-in person. The database's security rules apply. */
  asUser<T>(userId: string, work: (q: Query) => Promise<T>): Promise<T>;
  /** Runs as the server itself. Use only for things no person may do. */
  asServer<T>(work: (q: Query) => Promise<T>): Promise<T>;
  /** Saves a copy to return to if the folder is ever damaged. */
  backUp(): Promise<void>;
  close(): Promise<void>;
}

/** The people and the vehicle that local mode uses instead of sign-in. */
export const LOCAL = {
  driver: '00000000-0000-4000-8000-000000000001',
  dispatcher: '00000000-0000-4000-8000-000000000002',
  vehicle: '00000000-0000-4000-8000-000000000101',
  callSign: 'Ambulance 1',
} as const;

/** What a Supabase project already has, and a plain PostgreSQL does not. */
const SUPABASE_STAND_INS = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema extensions;
  grant usage on schema auth, public, extensions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to service_role;
  alter default privileges in schema public grant all on sequences to service_role;
  create schema local;
  create table local.migrations (name text primary key, applied_at timestamptz not null default now());
`;

const SEED = `
  insert into auth.users values ('${LOCAL.driver}'), ('${LOCAL.dispatcher}');
  update public.profiles set role = 'driver', display_name = 'Local driver' where id = '${LOCAL.driver}';
  update public.profiles set role = 'dispatcher', display_name = 'Local dispatcher' where id = '${LOCAL.dispatcher}';
  insert into public.emergency_vehicles (id, call_sign) values ('${LOCAL.vehicle}', '${LOCAL.callSign}');
  insert into public.vehicle_assignments (vehicle_id, driver_id) values ('${LOCAL.vehicle}', '${LOCAL.driver}');
`;

const copyOf = (dataDir: string) => `${dataDir}-backup.tar.gz`;

/**
 * A computer that loses power, or a program that is forced to stop, can leave
 * the folder half written. That folder is then left as it is, and the last copy
 * is opened in a new one, so the app always starts. A small file says which
 * folder is in use. (Windows does not allow renaming: the failed attempt to
 * open the damaged files still holds them.)
 */
async function openFolder(dataDir: string): Promise<PGlite> {
  const extensions = { postgis };
  const inUse = `${dataDir}.folder`;
  const folder = existsSync(inUse) ? resolve(dirname(dataDir), readFileSync(inUse, 'utf8').trim()) : dataDir;
  mkdirSync(folder, { recursive: true });
  try {
    return await PGlite.create({ dataDir: folder, extensions });
  } catch (error) {
    if (!existsSync(resolve(folder, 'PG_VERSION'))) throw error;
    const next = `${dataDir}-${Date.now()}`;
    const copy = copyOf(dataDir);
    const fromCopy = existsSync(copy);
    console.warn(`The saved data was damaged, probably by a forced stop. It is kept in ${folder}. ${fromCopy ? 'Using the last copy.' : 'Starting with an empty database.'}`);
    mkdirSync(next, { recursive: true });
    const pg = await PGlite.create({ dataDir: next, extensions, ...(fromCopy && { loadDataDir: new Blob([readFileSync(copy)]) }) });
    writeFileSync(inUse, basename(next));
    return pg;
  }
}

export async function openDb(dataDir: string | null): Promise<Db> {
  const pg = dataDir ? await openFolder(dataDir) : await PGlite.create({ extensions: { postgis } });

  const fresh = (await pg.query<{ fresh: boolean }>(`select to_regclass('local.migrations') is null as fresh`)).rows[0]!.fresh;
  if (fresh) await pg.exec(SUPABASE_STAND_INS);
  const applied = new Set((await pg.query<{ name: string }>('select name from local.migrations')).rows.map((r) => r.name));
  const dir = resolve(ROOT, 'supabase/migrations');
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (applied.has(name)) continue;
    await pg.exec(`begin; ${readFileSync(resolve(dir, name), 'utf8')}; insert into local.migrations (name) values ('${name}'); commit;`);
  }
  if (fresh) await pg.exec(SEED);

  const as = <T>(role: 'authenticated' | 'service_role', userId: string, work: (q: Query) => Promise<T>) =>
    pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
      await tx.exec(`set local role ${role}`);
      return work(tx);
    }) as Promise<T>;

  return {
    asUser: (userId, work) => as('authenticated', userId, work),
    asServer: (work) => as('service_role', '', work),
    async backUp() {
      if (!dataDir) return;
      const copy = copyOf(dataDir);
      // Written beside the old copy first, so there is always a whole one.
      writeFileSync(`${copy}.new`, Buffer.from(await (await pg.dumpDataDir('gzip')).arrayBuffer()));
      renameSync(`${copy}.new`, copy);
    },
    close: () => pg.close(),
  };
}
