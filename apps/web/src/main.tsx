import { createRoot } from 'react-dom/client';
import '@fontsource-variable/overpass';
import './ui/styles.css';
import { start } from './start.ts';
import { App } from './ui/App.tsx';

createRoot(document.getElementById('root')!).render(<App />);
void start();

// For inspecting state in the browser console during development.
if (import.meta.env.DEV) void import('./state.ts').then(({ useApp }) => Object.assign(window, { evroState: useApp }));
