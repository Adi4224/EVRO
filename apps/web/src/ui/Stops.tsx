import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, ArrowUpDown, Check, LoaderCircle, LocateFixed, MapPinned, Plus, Search, X } from 'lucide-react';
import { MAX_STOPS, parseCoordinates, type PlaceSuggestion } from '@evro/core';
import { changeStops, choosePlace, stopOnMap, type Result } from '../services/commands.ts';
import { coordinateText, searchPlaces } from '../services/routing.ts';
import { get, notify, set, useApp, type ViaStop } from '../state.ts';
import { act, IconButton } from './common.tsx';

type Which = 'origin' | 'via' | 'destination';

/** Shows what went wrong, or what changed together with a way back. */
const tell = (result: Promise<Result>) => void result.then((r) => { if (!r.ok || r.canUndo) notify(r.text, r.ok ? 'info' : 'problem', r.canUndo); });

/** Start, places on the way and destination, with search as you type. */
export function Stops() {
  const any = useApp((s) => s.origin !== null || s.destination !== null);
  const via = useApp((s) => s.via);
  const driving = useApp((s) => s.nav !== null);
  const [adding, setAdding] = useState(false);
  const waiting = via.filter((v) => !v.done);
  const moveUp = (stop: ViaStop) => {
    const i = via.indexOf(stop);
    const next = [...via];
    next.splice(i - 1, 2, stop, via[i - 1]!);
    tell(changeStops(next, `${stop.name} now comes first.`));
  };

  return (
    <div className="trip-plan">
      <div className="stops">
        <div className="stops-fields">
          {!driving && <StopField which="origin" label="Start" />}
          {via.map((v, i) => v.done
            ? <div key={v.id} className="stop is-done"><span className="stop-mark" aria-hidden="true"><Check size={13} strokeWidth={3.5} /></span><span className="stop-name">{v.name}</span><small>Passed</small></div>
            : <StopField key={v.id} which="via" label={`Stop ${i + 1}`} stop={v} number={i + 1} onMoveUp={i > 0 && !via[i - 1]!.done ? () => moveUp(v) : undefined} />)}
          {adding && <StopField which="via" label="New stop" number={via.length + 1} autoFocus onClose={() => setAdding(false)} />}
          <StopField which="destination" label="Destination" />
        </div>
        {!driving && <IconButton label="Swap start and destination" disabled={!any} onClick={() => void act({ name: 'swapEnds', input: {} })}><ArrowUpDown size={20} /></IconButton>}
      </div>
      {!adding && waiting.length < MAX_STOPS && <button type="button" className="text-button add-stop" onClick={() => setAdding(true)}><Plus size={18} />Add a stop on the way</button>}
    </div>
  );
}

function StopField({ which, label, stop: given, number, autoFocus, onMoveUp, onClose }: {
  which: Which; label: string; stop?: ViaStop; number?: number; autoFocus?: boolean; onMoveUp?: () => void; onClose?: () => void;
}) {
  const own = useApp((s) => (which === 'via' ? null : s[which]));
  const driving = useApp((s) => s.nav !== null);
  const stop = which === 'via' ? given ?? null : own;
  const [text, setText] = useState<string | null>(null); // Null while not editing.
  const [found, setFound] = useState<{ places: PlaceSuggestion[]; message: string | null; busy: boolean }>({ places: [], message: null, busy: false });
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const open = text !== null;
  const query = text?.trim() ?? '';
  const point = parseCoordinates(query);

  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  useEffect(() => {
    setActive(-1);
    if (query.length < 3 || point || query === stop?.name) { setFound({ places: [], message: null, busy: false }); return; }
    const abort = new AbortController();
    setFound((f) => ({ ...f, busy: true }));
    const timer = setTimeout(() => {
      searchPlaces(query, abort.signal)
        .then((places) => setFound({ places, busy: false, message: places.length ? null : 'No match. Check the spelling, add the town, or choose on the map.' }))
        .catch((error: Error) => { if (!abort.signal.aborted) setFound({ places: [], busy: false, message: error.message }); });
    }, 320);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query]);

  const command = which === 'origin' ? 'setOrigin' : 'setDestination';
  const close = () => { setText(null); input.current?.blur(); onClose?.(); };
  const options: { key: string; icon: 'gps' | 'map' | 'place'; name: string; detail: string; pick: () => void }[] = point
    ? [{ key: 'point', icon: 'map', name: coordinateText(point), detail: 'Use these coordinates', pick: () => (which === 'via' ? tell(stopOnMap(point, given?.id)) : void act({ name: command, input: { coordinates: point } })) }]
    : [
      ...(found.places.length ? [] : [
        ...(which === 'via' || (which === 'destination' && driving) ? [] : [{ key: 'gps', icon: 'gps' as const, name: 'Your current location', detail: 'Uses GPS', pick: () => void act({ name: command, input: { useCurrentLocation: true } }) }]),
        { key: 'map', icon: 'map' as const, name: 'Choose on the map', detail: 'Then tap the place', pick: () => set({ pick: which, pickStop: given?.id ?? null, sheet: 'low' }) },
      ]),
      ...found.places.map((p) => ({ key: p.id, icon: 'place' as const, name: p.name, detail: p.detail, pick: () => tell(choosePlace(which, p, given?.id)) })),
    ];

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') return close();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const option = options[active] ?? (found.places.length || point ? options[0] : undefined);
      if (option) { option.pick(); close(); }
    }
  };
  const clear = () => {
    setText(null);
    if (which === 'origin') set({ origin: null });
    else if (which === 'destination') set({ destination: null });
    else if (given) tell(changeStops(get().via.filter((v) => v.id !== given.id), `${given.name} is no longer on the way.`));
    else onClose?.();
  };
  const canClear = which === 'via' ? true : stop !== null && !driving;

  return (
    <div className={`stop is-${which}`}>
      <span className="stop-mark" aria-hidden="true">{which === 'via' && number}</span>
      <input ref={input} type="text" role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined} autoComplete="off" spellCheck={false}
        placeholder={which === 'origin' ? 'Start: search or use GPS' : which === 'via' ? 'Pass through: town, place, address' : 'Destination: hospital, address, place'}
        value={text ?? stop?.name ?? ''} onFocus={(e) => { setText(stop?.name ?? ''); set({ sheet: 'high' }); e.target.select(); }}
        onChange={(e) => setText(e.target.value)} onBlur={() => { setText(null); onClose?.(); }} onKeyDown={onKeyDown} />
      {onMoveUp && !open && <IconButton label={`Visit ${stop?.name ?? 'this stop'} earlier`} onClick={onMoveUp}><ArrowUp size={17} /></IconButton>}
      {found.busy && open ? <LoaderCircle className="spin" size={18} aria-label="Searching" />
        : canClear && <IconButton label={which === 'via' ? `Remove ${stop?.name ?? 'this stop'}` : `Clear ${label.toLowerCase()}`} onClick={clear}><X size={18} /></IconButton>}
      {open && (
        <ul className="matches" id={listId} role="listbox" aria-label={`Matches for ${label.toLowerCase()}`}>
          {options.map((o, i) => (
            // Pressing must not move focus, or the list would close before the click.
            <li key={o.key} id={`${listId}-${i}`} role="option" aria-selected={i === active} onMouseDown={(e) => e.preventDefault()} onClick={() => { o.pick(); close(); }}>
              {o.icon === 'gps' ? <LocateFixed size={19} /> : o.icon === 'map' ? <MapPinned size={19} /> : <Search size={19} />}
              <span><strong>{o.name}</strong>{o.detail && <small>{o.detail}</small>}</span>
            </li>
          ))}
          {found.message && <li className="matches-note">{found.message}</li>}
        </ul>
      )}
    </div>
  );
}
