import type { GpsFix, LatLng } from '@evro/core';
import { get, set, type GpsStatus } from '../state.ts';
import { checkPhone, native } from './native.ts';
import { inPreview } from './preview.ts';

/** Browser GPS: permission, accuracy warnings and continuous updates. */

/** Worse than this, the position could be on the wrong road. */
const WEAK_ACCURACY_M = 100;

const MESSAGE: Record<Exclude<GpsStatus, 'off' | 'asking' | 'ok' | 'weak'>, string> = {
  denied: inPreview ? 'This preview window blocks GPS. It works in Chrome or Edge.' : native ? 'Location is not allowed for EVRO. Allow it in the phone\'s settings, then try again.' : 'Location access is blocked. Allow it in the browser\'s site settings, then try again.',
  unavailable: 'Your position could not be found. Move to open sky or check that location is turned on for this device.',
  insecure: 'The browser gives location only to secure pages. Open the app over HTTPS, or on this computer at localhost.',
};

let watch: number | null = null;
const listeners = new Set<(fix: GpsFix) => void>();

export function onFix(listener: (fix: GpsFix) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function fail(status: keyof typeof MESSAGE): void {
  stopLocation();
  set((s) => ({ gps: { ...s.gps, status, message: MESSAGE[status] } }));
}

function start(): void {
  if (watch !== null) return;
  if (!window.isSecureContext) return fail('insecure');
  if (!('geolocation' in navigator)) return fail('unavailable');
  set((s) => ({ gps: { ...s.gps, status: 'asking', message: null } }));
  watch = navigator.geolocation.watchPosition((p) => {
    const fix: GpsFix = {
      location: { lat: p.coords.latitude, lng: p.coords.longitude },
      accuracyM: p.coords.accuracy,
      headingDeg: p.coords.heading !== null && !Number.isNaN(p.coords.heading) ? p.coords.heading % 360 : null,
      speedMps: p.coords.speed,
      at: p.timestamp,
      simulated: false,
    };
    const weak = fix.accuracyM > WEAK_ACCURACY_M;
    set({ gps: { status: weak ? 'weak' : 'ok', fix, message: weak ? `Position is only accurate to about ${Math.round(fix.accuracyM)} m.` : null } });
    listeners.forEach((f) => f(fix));
  }, (error) => {
    if (error.code === error.PERMISSION_DENIED) return fail('denied');
    // A timeout after a good fix is a passing gap, not a failure.
    if (!get().gps.fix) fail('unavailable');
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20_000 });
}

export function stopLocation(): void {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
}

/** Turns GPS on if needed and waits for a position. Throws a readable error. */
export async function locate(): Promise<GpsFix> {
  const current = get().gps;
  if (current.fix && Date.now() - current.fix.at < 15_000 && watch !== null) return current.fix;
  start();
  return new Promise((resolve, reject) => {
    const check = setInterval(() => {
      const { status, message, fix } = get().gps;
      if ((status === 'ok' || status === 'weak') && fix) { clearInterval(check); resolve(fix); }
      else if (status !== 'asking') { clearInterval(check); reject(new Error(message ?? MESSAGE.unavailable)); }
    }, 60);
  });
}

/** Starts quietly if the user allowed location on an earlier visit. Never prompts. */
export async function resumeIfAllowed(): Promise<boolean> {
  if (native) {
    await checkPhone().catch(() => undefined);
    if (get().phoneAllows?.location) start();
    return get().phoneAllows?.location ?? false;
  }
  try {
    const permission = await navigator.permissions.query({ name: 'geolocation' });
    if (permission.state !== 'granted') return false;
    start();
    return true;
  } catch { return false; }
}

/** The vehicle while driving, otherwise this device. */
export function bestPosition(): LatLng | null {
  const s = get();
  return s.nav?.progress?.position ?? s.gps.fix?.location ?? null;
}
