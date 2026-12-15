import { notify } from '../state.ts';
import { api } from './api.ts';

/** Claude's preview window blocks the microphone and GPS for every page, whatever this app does. */
export const inPreview = /Electron|Claude/i.test(navigator.userAgent);

/** Opens the app in the person's own browser, where both work. */
export async function openInBrowser(): Promise<void> {
  try {
    await api.openInBrowser();
    notify('EVRO is open in your browser. Press the microphone there and choose "Allow".');
  } catch {
    notify(`Open ${location.origin} in Chrome or Edge.`, 'problem');
  }
}
