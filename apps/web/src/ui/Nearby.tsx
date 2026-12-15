import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, LocateFixed, MapPinned, Plus, X } from 'lucide-react';
import { formatDistance, formatDuration, NEARBY, NEARBY_KINDS, type NearbyKind, type NearbyPlace } from '@evro/core';
import { facilitySvg } from '../map/facilities.ts';
import { choosePlace, run } from '../services/commands.ts';
import { notify, set, useApp } from '../state.ts';
import { act, IconButton, isPhone } from './common.tsx';

/** Signs for the kinds of place someone on the road may need, and what was found. */
export function Nearby() {
  const found = useApp((s) => s.nearby);
  const origin = useApp((s) => s.origin !== null);
  const driving = useApp((s) => s.nav !== null);
  // Once there is a destination, the routes matter more, so this waits behind a button.
  const planned = useApp((s) => s.destination !== null);
  const gps = useApp((s) => s.gps.status);
  const [asked, setAsked] = useState(false);
  const section = useRef<HTMLElement>(null);
  const places = found?.status === 'ready' ? found.places : null;
  // On a phone the results start below the edge of the sheet.
  useEffect(() => { if (places && isPhone()) section.current?.querySelector('.places')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [places]);
  if (planned && !asked && !found) {
    return <button type="button" className="text-button find-nearby" onClick={() => setAsked(true)}><MapPinned size={18} />Places nearby</button>;
  }
  const close = () => { setAsked(false); set({ nearby: null }); };
  const look = (kind: NearbyKind) => { if (found?.kind === kind && found.status !== 'error') set({ nearby: null }); else void run({ name: 'findNearby', input: { kind } }); };

  return (
    <section className="nearby" ref={section} aria-label="Places nearby">
      <header>
        <h2>Find the nearest</h2>
        {(planned || found) && <IconButton label="Close nearby places" onClick={close}><X size={18} /></IconButton>}
      </header>
      <div className="facilities">
        {NEARBY_KINDS.map((kind) => (
          <button key={kind} type="button" aria-pressed={found?.kind === kind} title={`Nearest ${NEARBY[kind].plural}`} onClick={() => look(kind)}>
            <span className="facility-sign" dangerouslySetInnerHTML={{ __html: facilitySvg(kind) }} />
            {NEARBY[kind].short}
          </button>
        ))}
      </div>
      {found?.status === 'loading' && <p className="note looking" role="status"><LoaderCircle className="spin" size={16} />Looking for {NEARBY[found.kind].plural}</p>}
      {found?.status === 'error' && <p className="message is-problem" role="alert">{found.message}{gps === 'denied' || gps === 'unavailable' ? ' You can also enter a start above.' : ''}</p>}
      {found?.status === 'ready' && <NearbyList kind={found.kind} places={found.places} focusedId={found.focusedId} />}
      {!found && !driving && !origin && (
        <button type="button" className="text-button" onClick={() => void act({ name: 'setOrigin', input: { useCurrentLocation: true } })}><LocateFixed size={18} />Start from my current location</button>
      )}
    </section>
  );
}

export function NearbyList({ kind, places, focusedId = null }: { kind: NearbyKind; places: NearbyPlace[]; focusedId?: string | null }) {
  const canStop = useApp((s) => s.destination !== null);
  const focused = useRef<HTMLLIElement>(null);
  useEffect(() => { focused.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [focusedId]);

  const go = async (p: NearbyPlace) => {
    const { origin, nav } = useApp.getState();
    const result = await choosePlace('destination', p);
    if (!result.ok || nav) notify(result.text, result.ok ? 'info' : 'problem', result.canUndo);
    else if (!origin) void act({ name: 'setOrigin', input: { useCurrentLocation: true } });
  };
  const stopAt = async (p: NearbyPlace) => {
    const result = await choosePlace('via', p);
    if (result.ok) set({ nearby: null });
    notify(result.text, result.ok ? 'info' : 'problem', result.canUndo);
  };
  const { note } = NEARBY[kind];
  return (
    <ul className="places">
      {places.slice(0, 8).map((p) => (
        <li key={p.id} ref={p.id === focusedId ? focused : undefined} className={p.id === focusedId ? 'is-focused' : ''}>
          <button type="button" className="place" onClick={() => void go(p)}>
            <span><strong>{p.name}</strong><small>{p.specialist ? 'May be a specialist clinic. ' : ''}{p.detail}</small></span>
            <span className="place-time">{p.driveSeconds !== null ? formatDuration(p.driveSeconds) : formatDistance(p.distanceM)}<small>{p.driveMeters !== null ? formatDistance(p.driveMeters) : 'straight line'}</small></span>
          </button>
          {canStop && <IconButton label={`Stop at ${p.name} on the way`} onClick={() => void stopAt(p)}><Plus size={19} /></IconButton>}
        </li>
      ))}
      {note && <li className="note">{note}</li>}
    </ul>
  );
}
