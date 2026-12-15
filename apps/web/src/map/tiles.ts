import type { LatLng } from '@evro/core';

/** Map tiles with full road detail. Levels of roads are worked out one such tile at a time. */
export const LEVEL_ZOOM = 14;
/** From here on, raised roads are drawn at their height: they are wide enough on screen for it to be seen. */
export const DECK_ZOOM = 14.5;
export const TILES_ACROSS = 2 ** LEVEL_ZOOM;

export const tileAt = ({ lat, lng }: LatLng) => ({
  x: Math.floor(((lng + 180) / 360) * TILES_ACROSS),
  y: Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * TILES_ACROSS),
});

export const tileCorner = (x: number, y: number): LatLng => ({
  lng: (x / TILES_ACROSS) * 360 - 180,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILES_ACROSS))) * 180) / Math.PI,
});
