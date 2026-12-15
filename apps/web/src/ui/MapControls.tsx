import { useState } from 'react';
import { Compass, Layers, LoaderCircle, LocateFixed, LocateOff, Maximize, Minus, Plus, Route as RouteIcon, X } from 'lucide-react';
import { BASE_STYLES, type BaseStyle, type Overlay } from '@evro/core';
import { mapControl } from '../map/control.ts';
import { set, setThreeD, useApp } from '../state.ts';
import { act, IconButton, Sign, Switch } from './common.tsx';

const BASE_LABEL: Record<BaseStyle, string> = { roadmap: 'Road map', satellite: 'Satellite', hybrid: 'Hybrid', terrain: 'Terrain' };
const LAYERS: [Overlay, string][] = [
  ['places', 'Places: food, fuel, schools, sights'], ['speed_limits', 'Speed limits'],
  ['traffic', 'Live traffic and congestion'], ['transit', 'Public transport'], ['bicycle', 'Cycle routes'],
  ['incidents', 'Reported incidents'], ['closures', 'Closures and roadblocks'], ['vehicles', 'Emergency vehicles'],
];

export function MapControls() {
  const threeD = useApp((s) => s.threeD);
  const gps = useApp((s) => s.gps.status);
  const open = useApp((s) => s.layersOpen);
  const hasRoute = useApp((s) => s.routes.length > 0);
  const navigating = useApp((s) => s.nav !== null);
  const [locating, setLocating] = useState(false);
  const find = async () => {
    setLocating(true);
    await act({ name: 'getCurrentLocation', input: {} }, { tell: true });
    setLocating(false);
  };
  const full = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => undefined);
  const blocked = gps === 'denied' || gps === 'unavailable' || gps === 'insecure';

  return (
    <>
      <div className="controls" role="group" aria-label="Map controls">
        <div className="control-group"><IconButton label="Map type and layers" pressed={open} onClick={() => set({ layersOpen: !open })}><Layers size={22} /></IconButton></div>
        <div className="control-group only-wide">
          <IconButton label="Zoom in" onClick={() => void act({ name: 'zoomMap', input: { direction: 'in' } })}><Plus size={22} /></IconButton>
          <IconButton label="Zoom out" onClick={() => void act({ name: 'zoomMap', input: { direction: 'out' } })}><Minus size={22} /></IconButton>
        </div>
        <div className="control-group">
          <IconButton label={threeD ? 'Show a flat map' : 'Show the map in 3D'} pressed={threeD} className="dimension" onClick={() => setThreeD(!threeD)}>3D</IconButton>
          <IconButton label="Point the map north" onClick={() => mapControl.current?.northUp()}><Compass size={22} /></IconButton>
          {hasRoute && !navigating && <IconButton label="Show the whole route" onClick={() => void act({ name: 'showRouteOverview', input: {} })}><RouteIcon size={21} /></IconButton>}
          <IconButton label="Full screen" className="only-wide" onClick={full}><Maximize size={20} /></IconButton>
        </div>
        {!navigating && (
          <div className="control-group">
            <IconButton label={blocked ? 'Location is not available. Try again.' : 'Show my position'} className={`locate is-${gps}`} disabled={locating} onClick={() => void find()}>
              {locating ? <LoaderCircle className="spin" size={22} /> : blocked ? <LocateOff size={22} /> : <LocateFixed size={22} />}
            </IconButton>
          </div>
        )}
      </div>
      {open && <LayerPanel />}
    </>
  );
}

function LayerPanel() {
  const base = useApp((s) => s.base);
  const overlays = useApp((s) => s.overlays);
  const live = useApp((s) => s.config?.capabilities.liveTraffic ?? false);
  const open = useApp((s) => s.config?.profile === 'open');
  return (
    <div className="layers" role="dialog" aria-label="Map type and layers" onKeyDown={(e) => { if (e.key === 'Escape') set({ layersOpen: false }); }}>
      <header><h2>Map</h2><IconButton label="Close" onClick={() => set({ layersOpen: false })}><X size={20} /></IconButton></header>
      <div className="bases" role="radiogroup" aria-label="Map type">
        {BASE_STYLES.map((b) => (
          <label key={b} className={b === base ? 'is-on' : ''}>
            <input type="radio" name="base" checked={b === base} onChange={() => void act({ name: 'setBaseStyle', input: { style: b } })} />
            <span className={`swatch is-${b}`} aria-hidden="true" />{BASE_LABEL[b]}
          </label>
        ))}
      </div>
      {open && (base === 'satellite' || base === 'hybrid') && <p className="note">These free satellite photos show about 10 m per pixel, so streets look blurred up close.</p>}
      <div className="layer-list">
        {LAYERS.map(([id, label]) => {
          const missing = id === 'traffic' ? !live : !open && (id === 'places' || id === 'speed_limits');
          return <Switch key={id} label={label} hint={!missing ? undefined : id === 'traffic' ? 'Not available in the OpenStreetMap version' : id === 'places' ? 'Google draws its own places' : 'Not available in the Google version'} disabled={missing} checked={!missing && overlays[id]} onChange={(visible) => void act({ name: 'setMapLayer', input: { layer: id, visible } })} />;
        })}
      </div>
      <div className="legend">
        <span><Sign category="other" />Reported incident</span>
        <span><Sign category="road_closure" />Road blocked</span>
        {open && <span><i className="speed-limit">40</i>Speed limit</span>}
        {open && <span><i className="speed-limit is-legal">60</i>Legal maximum, no limit recorded</span>}
      </div>
    </div>
  );
}
