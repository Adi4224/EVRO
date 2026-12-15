import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { offsetPoint } from '@evro/core';
import type { NewReport } from '../src/services/kept.ts';

const A = { lat: 17.739, lng: 83.2297 };
const NOW = Date.parse('2026-12-15T10:00:00Z');
let disk: Record<string, string>;
/** The page as it is after it was opened again. */
const open = async () => { vi.resetModules(); return import('../src/services/kept.ts'); };
const block = (over: Partial<NewReport> = {}): NewReport => ({
  id: crypto.randomUUID(), category: 'road_closure', severity: 'high', description: null, location: A, observedAt: new Date(Date.now()).toISOString(), simulated: false, blocksRoad: true, onRoad: false, ...over,
});

describe('reports kept in the browser', () => {
  beforeEach(() => {
    disk = {};
    vi.stubGlobal('localStorage', { getItem: (k: string) => disk[k] ?? null, setItem: (k: string, v: string) => { disk[k] = v; } });
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('closes the road beside the reported place, and still does after a reload', async () => {
    const road = offsetPoint(A, 90, 40);
    const report = block();
    const kept = await open();
    expect(await kept.report(report, async () => road)).toMatchObject({ location: road, blocksRoad: true, verification: 'unverified' });
    await kept.report(report, async () => null);
    const again = await open();
    expect(again.reports()).toHaveLength(1);
    expect(again.roadblocks(A, false)).toEqual([{ ...road, onRoad: true }]);
  });
  it('keeps the place when no road is close or the phone is offline', async () => {
    const kept = await open();
    expect((await kept.report(block(), async () => offsetPoint(A, 90, 400))).location).toEqual(A);
    expect((await kept.report(block(), async () => null)).location).toEqual(A);
    expect(kept.roadblocks(A, false).map((r) => r.onRoad)).toEqual([false, false]);
  });
  it('opens a road that is reported open, and forgets old reports', async () => {
    const kept = await open();
    const { id } = await kept.report(block(), async () => null);
    await kept.change(id, 'open', async () => null);
    expect(kept.roadblocks(A, false)).toEqual([]);
    expect(kept.reports()[0]).toMatchObject({ resolution: 'active', blocksRoad: false });
    await kept.change(id, 'blocked', async () => null);
    expect(kept.roadblocks(A, false)).toHaveLength(1);
    // A closure counts for three days.
    vi.setSystemTime(NOW + 73 * 3600_000);
    expect(kept.roadblocks(A, false)).toEqual([]);
    expect(kept.reports()).toEqual([]);
  });
  it('uses practice reports only in practice', async () => {
    const kept = await open();
    await kept.report(block({ simulated: true }), async () => null);
    expect([kept.roadblocks(A, false).length, kept.roadblocks(A, true).length]).toEqual([0, 1]);
  });
});
