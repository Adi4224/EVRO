import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { MapProfile } from '@evro/core';

export const ROOT = resolve(import.meta.dirname, '../../..');

const envFile = resolve(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const optional = z.string().trim().optional().transform((v) => v || undefined);

const schema = z.object({
  MAP_PROFILE: z.enum(['open', 'google']).default('open'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5173),
  GOOGLE_MAPS_BROWSER_KEY: optional,
  GOOGLE_MAPS_MAP_ID: optional,
  GOOGLE_MAPS_SERVER_KEY: optional,
  VALHALLA_URL: z.url().default('https://valhalla1.openstreetmap.de'),
  PHOTON_URL: z.url().default('https://photon.komoot.io'),
  OVERPASS_URL: z.url().default('https://overpass-api.de/api/interpreter'),
  LLM_BASE_URL: z.url().default('https://api.openai.com/v1'),
  LLM_MODEL: optional,
  LLM_API_KEY: optional,
  LOCAL_AI: z.enum(['on', 'off']).default('on'),
});

export interface Config {
  profile: MapProfile;
  port: number;
  google: { browserKey: string; serverKey: string; mapId: string } | null;
  valhallaUrl: string;
  photonUrl: string;
  overpassUrl: string;
  llm: { baseUrl: string; model: string; apiKey: string | undefined } | null;
  /** Run the downloaded open-source models on this computer. */
  localAi: boolean;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // Treat "KEY=" in .env as not set.
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    throw new Error(`Check your .env file:\n${parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`);
  }
  const e = parsed.data;
  if (e.MAP_PROFILE === 'google' && !(e.GOOGLE_MAPS_BROWSER_KEY && e.GOOGLE_MAPS_SERVER_KEY)) {
    throw new Error('MAP_PROFILE is "google", but GOOGLE_MAPS_BROWSER_KEY and GOOGLE_MAPS_SERVER_KEY are not both set in .env.\n'
      + 'Add them, or set MAP_PROFILE=open to use the OpenStreetMap version.');
  }
  return {
    profile: e.MAP_PROFILE,
    port: e.PORT,
    google: e.GOOGLE_MAPS_BROWSER_KEY && e.GOOGLE_MAPS_SERVER_KEY
      ? { browserKey: e.GOOGLE_MAPS_BROWSER_KEY, serverKey: e.GOOGLE_MAPS_SERVER_KEY, mapId: e.GOOGLE_MAPS_MAP_ID ?? 'DEMO_MAP_ID' }
      : null,
    valhallaUrl: e.VALHALLA_URL.replace(/\/$/, ''),
    photonUrl: e.PHOTON_URL.replace(/\/$/, ''),
    overpassUrl: e.OVERPASS_URL,
    llm: e.LLM_MODEL ? { baseUrl: e.LLM_BASE_URL.replace(/\/$/, ''), model: e.LLM_MODEL, apiKey: e.LLM_API_KEY } : null,
    localAi: e.LOCAL_AI === 'on',
  };
}
