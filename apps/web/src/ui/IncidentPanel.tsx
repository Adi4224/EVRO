import { useEffect, useRef, useState } from 'react';
import { CloudOff, LocateFixed, MapPinned, TriangleAlert } from 'lucide-react';
import {
  CATEGORY_LABEL, distanceM, formatAge, formatDistance, INCIDENT_CATEGORIES, isOpen, isRoadblock, SEVERITIES, usuallyBlocks,
  type Incident, type Severity,
} from '@evro/core';
import { mapControl } from '../map/control.ts';
import { changeIncident } from '../services/incidents.ts';
import { bestPosition, locate } from '../services/location.ts';
import { coordinateText } from '../services/routing.ts';
import { currentIncidents, get, notify, set, useApp } from '../state.ts';
import { act, Segmented, Sign, Switch } from './common.tsx';

const SEVERITY_LABEL: Record<Severity, string> = { low: 'Low', moderate: 'Moderate', high: 'High', critical: 'Critical' };
const SOURCE_LABEL: Record<Incident['source'], string> = {
  manual: 'Reported by a person', authority_feed: 'From an authority', internet_api: 'From a data service', lora: 'Received by LoRa', sensor: 'From a sensor', simulation: 'Practice report',
};

export function IncidentPanel() {
  const s = useApp();
  if (s.draft) return <ReportForm />;
  const open = currentIncidents(s).filter(isOpen).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const from = bestPosition() ?? s.origin?.location ?? null;
  return (
    <section className="panel-body" aria-label="Incidents">
      <button type="button" className="report-button" onClick={startReport}><TriangleAlert size={22} />Report an incident</button>
      {s.waitingReports > 0 && <p className="message"><CloudOff size={19} />{s.waitingReports === 1 ? '1 report is' : `${s.waitingReports} reports are`} saved here and will be sent when the connection returns.</p>}
      {open.length === 0
        ? <p className="empty">No incidents are reported. {s.config?.hosted ? 'Your reports appear here and on the map, and stay on this device.' : 'Reports appear here and on the map for everyone as soon as they are sent.'}</p>
        : <ul className="incidents">{open.map((i) => <IncidentRow key={i.id} incident={i} from={from} />)}</ul>}
    </section>
  );
}

function startReport(): void {
  set({ draft: { category: 'road_closure', severity: 'high', description: '', location: bestPosition(), blocksRoad: true }, sheet: 'high' });
}

function IncidentRow({ incident: i, from }: { incident: Incident; from: Parameters<typeof distanceM>[0] | null }) {
  const focused = useApp((s) => s.focusedIncidentId === i.id);
  const row = useRef<HTMLLIElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (focused) row.current?.scrollIntoView({ block: 'nearest' }); }, [focused]);

  const change = async (to: Parameters<typeof changeIncident>[1], text: string) => {
    setBusy(true);
    await changeIncident(i, to).then(() => notify(text)).catch((e: Error) => notify(e.message, 'problem'));
    setBusy(false);
  };
  const blocked = isRoadblock(i);

  return (
    <li ref={row} className={`incident${focused ? ' is-focused' : ''}`}>
      <button type="button" className="incident-main" aria-expanded={focused} onClick={() => {
        set({ focusedIncidentId: focused ? null : i.id });
        if (!focused) mapControl.current?.focus(i.location, 15);
      }}>
        <Sign incident={i} />
        <span>
          <strong>{CATEGORY_LABEL[i.category]}</strong>
          <small>{[i.affectedRoad, from && `${formatDistance(distanceM(from, i.location))} away`, formatAge(i.updatedAt)].filter(Boolean).join(', ')}</small>
        </span>
        {blocked && <span className="status">Road blocked</span>}
      </button>
      {focused && (
        <div className="incident-more">
          {i.description && <p>{i.description}</p>}
          <dl>
            <div><dt>Severity</dt><dd>{SEVERITY_LABEL[i.severity]}</dd></div>
            <div><dt>Source</dt><dd>{SOURCE_LABEL[i.source]}</dd></div>
            <div><dt>Seen</dt><dd>{formatAge(i.observedAt)}</dd></div>
            <div><dt>Place</dt><dd>{coordinateText(i.location)}</dd></div>
          </dl>
          <div className="review">
            {blocked
              ? <button type="button" className="button" disabled={busy} onClick={() => void change('open', 'The road is open again. Routes may use it.')}>Road is open again</button>
              : <button type="button" className="button is-danger" disabled={busy} onClick={() => void change('blocked', 'Roadblock added. Routes now avoid it.')}>Road is blocked</button>}
            <button type="button" className="button is-primary" disabled={busy} onClick={() => void change('cleared', 'Incident removed.')}>Remove, it is over</button>
          </div>
        </div>
      )}
    </li>
  );
}

function ReportForm() {
  const draft = useApp((s) => s.draft)!;
  const practice = useApp((s) => s.practice);
  const hosted = useApp((s) => s.config?.hosted === true);
  const navigating = useApp((s) => s.nav !== null);
  const [locating, setLocating] = useState(false);
  const change = (d: Partial<typeof draft>) => set((s) => ({ draft: s.draft && { ...s.draft, ...d } }));

  const useMine = async () => {
    setLocating(true);
    await locate().then((fix) => { change({ location: fix.location }); mapControl.current?.focus(fix.location, 16); }).catch((e: Error) => notify(e.message, 'problem'));
    setLocating(false);
  };
  const send = () => void act({ name: 'reportIncident', input: { category: draft.category, severity: draft.severity, ...(draft.description.trim() && { description: draft.description.trim() }), coordinates: draft.location!, blocksRoad: draft.blocksRoad } });

  return (
    <section className="panel-body" aria-label="Report an incident">
      <h2>Report an incident</h2>
      <div className="categories" role="radiogroup" aria-label="What happened">
        {INCIDENT_CATEGORIES.map((c) => (
          <label key={c} className={c === draft.category ? 'is-on' : ''}>
            <input type="radio" name="category" checked={c === draft.category} onChange={() => change({ category: c, blocksRoad: usuallyBlocks(c) })} />
            <Sign category={c} />{CATEGORY_LABEL[c]}
          </label>
        ))}
      </div>
      <Switch label="Nothing can get past" hint={navigating ? 'You get other routes right away' : 'Routes will go around this place'} checked={draft.blocksRoad} onChange={(blocksRoad) => change({ blocksRoad })} />
      <fieldset>
        <legend>Severity</legend>
        <Segmented label="Severity" options={SEVERITIES.map((x) => [x, SEVERITY_LABEL[x]] as const)} value={draft.severity} onChange={(severity) => change({ severity })} />
      </fieldset>
      <fieldset>
        <legend>Place</legend>
        <p className="report-place">{draft.location ? coordinateText(draft.location) : 'Not chosen yet'}</p>
        <div className="row">
          <button type="button" className="button" disabled={locating} onClick={() => void useMine()}><LocateFixed size={18} />{locating ? 'Finding you' : 'My position'}</button>
          <button type="button" className="button" onClick={() => set({ pick: 'incident', sheet: 'low' })}><MapPinned size={18} />On the map</button>
        </div>
      </fieldset>
      <label className="field">{hosted ? 'Note (optional)' : 'What should others know? (optional)'}
        <textarea rows={2} maxLength={1000} value={draft.description} onChange={(e) => change({ description: e.target.value })} placeholder="For example: left lane blocked by a truck" />
      </label>
      <p className="note">{hosted ? 'This report stays on this device. Your routes avoid the place, other people do not see it.' : practice ? 'Practice mode is on, so only practice users see this report.' : 'Everyone using EVRO sees this report as soon as you send it.'}</p>
      <div className="row">
        <button type="button" className="button" onClick={() => set({ draft: null, pick: null, ...(get().nav && { sheet: 'low' }) })}>Cancel</button>
        <button type="button" className="button is-primary" disabled={!draft.location} onClick={send}>Send report</button>
      </div>
    </section>
  );
}
