import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { History, MessageSquareText, Moon, Route as RouteIcon, Settings, Sun, TriangleAlert, WifiOff, X } from 'lucide-react';
import { isOpen, LANGUAGES, type Language } from '@evro/core';
import { inPreview, openInBrowser } from '../services/preview.ts';
import { chooseMicrophone, loadMicrophones } from '../services/voice.ts';
import { start } from '../start.ts';
import { currentIncidents, set, setLanguage, setMuted, setPractice, setTheme, useApp, type AiState, type State, type Tab, type ThemeChoice } from '../state.ts';
import { AssistantPanel } from './AssistantPanel.tsx';
import { ConfirmCard, IconButton, MicButton, Notice, Segmented, Switch, useIsPhone, VoiceStatus } from './common.tsx';
import { IncidentPanel } from './IncidentPanel.tsx';
import { MapControls } from './MapControls.tsx';
import { MapView } from './MapView.tsx';
import { Gantry, SpeedPlate, SuggestionCard, TripBar } from './Navigation.tsx';
import { RidesPanel } from './RidesPanel.tsx';
import { RoutePanel } from './RoutePanel.tsx';

export function App() {
  const phone = useIsPhone();
  const navigating = useApp((s) => s.nav !== null);
  // The assistant tab has its own microphone, unless the phone sheet is closed over it.
  const askingHere = useApp((s) => s.tab === 'assistant' && !(phone && s.sheet === 'low'));
  const practice = useApp((s) => s.practice);
  const online = useApp((s) => s.online);
  const hosted = useApp((s) => s.config?.hosted === true);
  // While driving, questions go under the sign, where they do not cover the vehicle.
  const decideOnTop = useApp((s) => s.nav !== null && !(phone && s.sheet !== 'low'));
  const startupError = useApp((s) => s.startupError);

  if (startupError) {
    return (
      <main className="startup" role="alert">
        <Brand />
        <p>{startupError}</p>
        <button type="button" className="button is-primary" onClick={() => void start()}>Try again</button>
      </main>
    );
  }
  // The map comes first in the page, and the panel stands in front of it.
  return (
    <div className={`app${navigating ? ' is-navigating' : ''}`}>
      <Panel phone={phone} />
      <main className="stage">
        <MapView />
        <div className="over-top">
          {(practice || !online || (inPreview && !navigating)) && (
            <div className="banners">
              {inPreview && !navigating && <div className="banner is-preview" role="status"><span>{phone ? 'No microphone or GPS here' : 'This preview window blocks the microphone and GPS'}</span><button type="button" onClick={() => void openInBrowser()}>Open in my browser</button></div>}
              {practice && <div className="banner is-practice" role="status"><span>{phone ? 'Practice mode: simulated' : 'Practice mode: the vehicle and new reports are simulated'}</span>{!navigating && <button type="button" onClick={() => setPractice(false)}>Turn off</button>}</div>}
              {!online && <div className="banner is-offline" role="status"><WifiOff size={17} /><span>{hosted ? 'No connection. Your route and its directions continue.' : 'Connection lost. New routes and reports from others are paused.'}</span></div>}
            </div>
          )}
          {phone && !navigating && !practice && online && <div className="brand-row"><Brand /><Recording /></div>}
          <Gantry />
          <SuggestionCard />
          {decideOnTop && <ConfirmCard />}
        </div>
        <MapControls />
        <div className="over-bottom">
          <Notice />
          {!decideOnTop && <ConfirmCard />}
          <VoiceStatus />
          {!navigating && <SpeedPlate />}
          <TripBar />
        </div>
        {!navigating && !askingHere && <MicButton className="is-floating" />}
      </main>
    </div>
  );
}

const Brand = () => (
  <span className="brand"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21V6M5.500 11.500 12 5l6.500 6.500" fill="none" stroke="currentColor" strokeWidth="3.800" /></svg>EVRO</span>
);

/** Shown for as long as a ride is being recorded, so that nobody is recorded without knowing. */
function Recording() {
  const on = useApp((s) => s.rides.recordingSince !== null);
  return on ? <span className="recording" role="status">Recording</span> : null;
}

const TABS: [Tab, string, typeof RouteIcon][] = [['route', 'Route', RouteIcon], ['incidents', 'Incidents', TriangleAlert], ['assistant', 'Assistant', MessageSquareText]];

function Panel({ phone }: { phone: boolean }) {
  const tab = useApp((s) => s.tab);
  const sheet = useApp((s) => s.sheet);
  const navigating = useApp((s) => s.nav !== null);
  const dark = useApp((s) => s.dark);
  const count = useApp((s) => currentIncidents(s).filter(isOpen).length);
  const [page, setPage] = useState<'settings' | 'rides' | null>(null);
  const turnTo = (to: 'settings' | 'rides') => { setPage(page === to ? null : to); if (phone) set({ sheet: 'high' }); };
  // While driving, the map has the whole screen until the panel is asked for.
  if (navigating && sheet === 'low') return null;

  const actions = (
    <>
      {!phone && <IconButton label={dark ? 'Use light mode' : 'Use dark mode'} onClick={() => setTheme(dark ? 'light' : 'dark')}>{dark ? <Sun size={20} /> : <Moon size={20} />}</IconButton>}
      <IconButton label="Rides" pressed={page === 'rides'} onClick={() => turnTo('rides')}><History size={20} /></IconButton>
      <IconButton label="Settings" pressed={page === 'settings'} onClick={() => turnTo('settings')}><Settings size={20} /></IconButton>
    </>
  );
  return (
    <aside className={`panel${phone ? ` sheet is-${sheet}` : ''}`} aria-label="Controls">
      {phone && <SheetHandle sheet={sheet} closes={navigating} />}
      {!phone && <header className="panel-head"><Brand /><Recording /><span className="brand-name">Emergency Vehicle Route Optimization</span>{actions}{navigating && <IconButton label="Close and return to navigation" onClick={() => set({ sheet: 'low' })}><X size={21} /></IconButton>}</header>}
      {page === 'settings' ? <SettingsPanel onClose={() => setPage(null)} /> : page === 'rides' ? <RidesPanel onClose={() => setPage(null)} /> : (
        <>
          <div className="tab-row">
          <nav className="tabs" aria-label="Sections">
            {TABS.map(([id, label, Icon]) => (
              <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => set((s) => ({ tab: id, ...(s.sheet === 'low' && { sheet: 'mid' }) }))}>
                <Icon size={19} />{label}{id === 'incidents' && count > 0 && <span className="count">{count}</span>}
              </button>
            ))}
          </nav>
          {phone && actions}
          </div>
          <div className="panel-scroll">
            {tab === 'route' ? <RoutePanel /> : tab === 'incidents' ? <IncidentPanel /> : <AssistantPanel />}
          </div>
        </>
      )}
    </aside>
  );
}

const ORDER: State['sheet'][] = ['low', 'mid', 'high'];

function SheetHandle({ sheet, closes }: { sheet: State['sheet']; closes: boolean }) {
  const from = useRef<number | null>(null);
  const move = (by: number) => set({ sheet: ORDER[Math.min(2, Math.max(0, ORDER.indexOf(sheet) + by))]! });
  const up = (e: PointerEvent) => {
    if (from.current === null) return;
    const dy = e.clientY - from.current;
    from.current = null;
    if (Math.abs(dy) > 24) move(dy < 0 ? (dy < -260 ? 2 : 1) : dy > 260 ? -2 : -1);
    else set({ sheet: closes ? 'low' : sheet === 'high' ? 'low' : ORDER[ORDER.indexOf(sheet) + 1]! });
  };
  return (
    <button type="button" className="sheet-handle" aria-label={closes ? 'Close and return to navigation' : sheet === 'high' ? 'Make the panel smaller' : 'Make the panel larger'}
      onPointerDown={(e) => { from.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerUp={up}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set({ sheet: closes || sheet === 'high' ? 'low' : 'high' }); } }} />
  );
}

function SettingsPanel({ onClose }: { onClose: () => void }) {
  const s = useApp();
  return (
    <section className="panel-scroll panel-body" aria-label="Settings">
      <header className="section-head"><h2>Settings</h2><IconButton label="Close settings" onClick={onClose}><X size={20} /></IconButton></header>
      <fieldset>
        <legend>Appearance</legend>
        <Segmented<ThemeChoice> label="Appearance" options={[['light', 'Light'], ['dark', 'Dark'], ['system', 'Match device']]} value={s.theme} onChange={setTheme} />
      </fieldset>
      <fieldset>
        <legend>Language for directions</legend>
        <Segmented<Language> label="Language" options={Object.entries(LANGUAGES) as [Language, string][]} value={s.language} onChange={setLanguage} />
        <p className="note">Directions are written and spoken in this language. The rest of the app is in English.{s.nav && ' This trip keeps its language until the route is recalculated.'}</p>
      </fieldset>
      <MicrophoneSettings />
      <Switch label="Spoken directions and replies" checked={!s.voice.muted} onChange={(on) => setMuted(!on)} />
      <Switch label="Practice mode" hint="Simulated vehicle and reports, kept apart from real ones" checked={s.practice} disabled={s.nav !== null} onChange={setPractice} />
    </section>
  );
}

const AI_STATE: Record<AiState, string> = { ready: 'Ready', starting: 'Starting', failed: 'Could not start', off: 'Not set up' };

function MicrophoneSettings() {
  const { microphone, microphones } = useApp((s) => s.voice);
  const ai = useApp((s) => s.config?.ai);
  const hosted = useApp((s) => s.config?.hosted === true);
  useEffect(() => { if (!hosted) void loadMicrophones(); }, [hosted]);
  // The browser's own recogniser always uses the device's normal microphone.
  if (hosted) {
    return (
      <fieldset>
        <legend>Voice</legend>
        <div className="voice-test"><MicButton /><p className="note">Press and speak. Your browser turns your words into text, and most browsers send the recording to their maker for that.</p></div>
      </fieldset>
    );
  }
  return (
    <fieldset>
      <legend>Voice</legend>
      {microphones.length > 0 ? (
        <select className="select" aria-label="Microphone" value={microphone ?? ''} onChange={(e) => chooseMicrophone(e.target.value || null)}>
          <option value="">The microphone this device normally uses</option>
          {microphones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      ) : <p className="note">{inPreview ? 'This preview window blocks every microphone, so changing it does not help. Open EVRO in your own browser to use your voice.' : 'Press the microphone once and allow it. You can then choose between microphones here.'}</p>}
      <div className="voice-test"><MicButton /><p className="note">Press and speak. The bars over the map move with your voice. If this microphone does not hear you, the others are tried.</p></div>
      {ai && (
        <dl className="models">
          <div><dt>Speech recognition</dt><dd className={`is-${ai.speech}`}>{AI_STATE[ai.speech]}</dd></div>
          <div><dt>Language model</dt><dd className={`is-${ai.assistant}`}>{AI_STATE[ai.assistant]}</dd></div>
        </dl>
      )}
      <p className="note">{ai && (ai.speech === 'off' || ai.assistant === 'off') ? 'Run "npm run setup-ai" once to download the open-source models. They run on this computer.' : 'Both are open source and run on this computer.'}</p>
    </fieldset>
  );
}
