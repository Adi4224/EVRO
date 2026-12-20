import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, CloudCheck, LogOut, MapPinOff, Smartphone, Trash2, X } from 'lucide-react';
import { formatClock, formatDistance, formatDuration, lostTo, VEHICLE_KINDS, VEHICLES, type SlowCause, type VehicleKind } from '@evro/core';
import { mapControl } from '../map/control.ts';
import { signIn, signOut } from '../services/account.ts';
import { locate } from '../services/location.ts';
import { recorder } from '../services/native.ts';
import { deleteRide, loadOtherRides, setRideVehicle } from '../services/rides.ts';
import { notify, set, setRecordRides, useApp, type RideSummary } from '../state.ts';
import { IconButton, Switch } from './common.tsx';

const CAUSE: Record<SlowCause, string> = { traffic: 'Traffic', signal: 'Signal or crossing', stop: 'Stop' };
const failed = (e: unknown) => notify(e instanceof Error ? e.message : 'That did not work.', 'problem');

export function RidesPanel({ onClose }: { onClose: () => void }) {
  const { list, problem } = useApp((s) => s.rides);
  const person = useApp((s) => s.person);
  const account = useApp((s) => s.config?.account ?? null);
  const record = useApp((s) => s.recordRides);
  useEffect(() => { void loadOtherRides(); }, [person]);
  const waiting = person ? list.filter((r) => !r.sent).length : 0;

  return (
    <section className="panel-scroll panel-body" aria-label="Rides">
      <header className="section-head"><h2>Rides</h2><IconButton label="Close rides" onClick={onClose}><X size={20} /></IconButton></header>
      {account && !person ? <SignIn /> : <><RecordingState /><PhoneSetup /></>}
      {list.length > 0 && (
        <>
          <p className="rides-total"><strong>{list.length === 1 ? '1 ride' : `${list.length} rides`}</strong>{formatDistance(list.reduce((sum, r) => sum + r.distanceM, 0))} in all</p>
          {waiting > 0 && <p className="note">{problem ?? (waiting === 1 ? '1 ride is on its way to the team database.' : `${waiting} rides are on their way to the team database.`)}</p>}
          <ul className="rides">{list.map((r) => <Ride key={r.id} ride={r} />)}</ul>
        </>
      )}
      {list.length === 0 && !(account && !person) && <p className="empty">No rides yet. A ride starts once you drive, and ends after eight minutes without driving.</p>}
      <div>
        <Switch label="Record every ride" hint="Where you drove, how fast, and which routes were offered" checked={record} onChange={setRecordRides} />
        {person && <p className="signed-in"><span>Signed in as {person.email}</span><button type="button" className="text-button" onClick={() => void signOut().catch(failed)}><LogOut size={17} />Sign out</button></p>}
        {!account && <p className="note">No team database is set up, so rides stay on this device.</p>}
      </div>
    </section>
  );
}

function RecordingState() {
  const since = useApp((s) => s.rides.recordingSince);
  const record = useApp((s) => s.recordRides);
  const gps = useApp((s) => s.gps);
  const inPhoneApp = useApp((s) => s.phoneAllows !== null);
  if (!record) return <p className="message">Recording is turned off.</p>;
  if (since) return <p className="message is-good">Recording a ride since {formatClock(new Date(since))}.</p>;
  // The phone app measures by itself, and says below what it still needs for that.
  if (inPhoneApp || ['ok', 'weak', 'asking'].includes(gps.status)) return null;
  return (
    <div className="message is-problem">
      <p>Location is off, so rides are not recorded.{gps.message && ` ${gps.message}`}</p>
      <button type="button" className="button" onClick={() => void locate().catch(failed)}><MapPinOff size={18} />Turn on location</button>
    </div>
  );
}

/** In the phone app: what is still needed to record while EVRO is closed. */
function PhoneSetup() {
  const allows = useApp((s) => s.phoneAllows);
  const record = useApp((s) => s.recordRides);
  const [refused, setRefused] = useState(false);
  if (!allows || !record || Object.values(allows).every(Boolean)) return null;
  const allow = async () => {
    const now = await recorder.allow();
    set({ phoneAllows: now });
    setRefused(!now.location || !now.activity || !now.always);
    // The map may use the position as well from now on.
    if (now.location) await locate();
  };
  const missing = [!allows.location || !allows.always ? 'location all the time' : '', !allows.activity ? 'physical activity' : '', !allows.notifications ? 'notifications' : '', !allows.battery ? 'running without battery limits' : ''].filter(Boolean);
  return (
    <div className="message">
      <p>To record rides while EVRO is closed, the phone has to allow {missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)}` : missing[0]}.</p>
      <button type="button" className="button" onClick={() => void allow().catch(failed)}>Allow</button>
      {refused && <button type="button" className="button" onClick={() => void recorder.openSettings().catch(failed)}>Open the phone's settings</button>}
    </div>
  );
}

function SignIn() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setProblem(null);
    void signIn(String(form.get('email')), String(form.get('password'))).catch((error: Error) => setProblem(error.message)).finally(() => setBusy(false));
  };
  return (
    <form className="sign-in" onSubmit={submit}>
      <p>Sign in to record your rides. Each account sees only its own.</p>
      <label className="field">Email<input className="text-input" name="email" type="email" autoComplete="username" required /></label>
      <label className="field">Password<input className="text-input" name="password" type="password" autoComplete="current-password" required /></label>
      {problem && <p className="message is-problem" role="alert">{problem}</p>}
      <button type="submit" className="button is-primary" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</button>
    </form>
  );
}

const day = (at: number) => new Date(at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

function Ride({ ride }: { ride: RideSummary }) {
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const lost = (cause: SlowCause) => lostTo(ride.slow ?? [], cause);
  const minutes = (['traffic', 'signal'] as const).filter((c) => lost(c) >= 30).map((c) => `${formatDuration(lost(c))} ${c === 'traffic' ? 'in traffic' : 'at signals'}`);
  const work = (doing: Promise<void>) => { setBusy(true); void doing.catch(failed).finally(() => setBusy(false)); };

  return (
    <li className="ride">
      <button type="button" className="ride-main" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="ride-when"><strong>{day(ride.startedAt)}, {formatClock(new Date(ride.startedAt))}</strong><span>{formatDistance(ride.distanceM)} in {formatDuration((ride.endedAt - ride.startedAt) / 1000)}</span></span>
        <TimeStrip ride={ride} />
        <span className="ride-lost">{ride.slow === null ? 'Traffic is not worked out yet' : minutes.length ? minutes.join(', ') : 'No long delays'}</span>
        <ChevronDown size={19} aria-hidden="true" />
      </button>
      {open && (
        <div className="ride-more">
          {ride.slow && ride.slow.length > 0 && (
            <ul className="slow-spots">
              {[...ride.slow].sort((a, b) => b.seconds - a.seconds).slice(0, 8).map((s) => (
                <li key={s.from}>
                  <button type="button" onClick={() => { mapControl.current?.focus(s.at, 16); set((x) => (x.sheet === 'high' ? { sheet: 'mid' } : {})); }}>
                    <i className={`is-${s.cause}`} /><span>{CAUSE[s.cause]}{s.road && ` on ${s.road}`}</span><span>{s.seconds < 60 ? `${s.seconds} s` : formatDuration(s.seconds)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <label className="field">Vehicle
            <select className="select" value={ride.vehicle} disabled={busy} onChange={(e) => work(setRideVehicle(ride, e.target.value as VehicleKind))}>
              {VEHICLE_KINDS.map((k) => <option key={k} value={k}>{VEHICLES[k].label}</option>)}
            </select>
          </label>
          <p className="note ride-where">{ride.sent ? <><CloudCheck size={17} />{ride.elsewhere ? 'In the team database, recorded on another device' : 'In the team database'}</> : <><Smartphone size={17} />On this device only</>}</p>
          {sure ? (
            <div className="row">
              <button type="button" className="button" onClick={() => setSure(false)}>Keep it</button>
              <button type="button" className="button is-danger" disabled={busy} onClick={() => work(deleteRide(ride))}>Delete for good</button>
            </div>
          ) : <button type="button" className="text-button is-delete" onClick={() => setSure(true)}><Trash2 size={17} />Delete this ride</button>}
        </div>
      )}
    </li>
  );
}

/** The ride from start to end, with the time it was held up. The line below says the same in words. */
function TimeStrip({ ride }: { ride: RideSummary }) {
  const whole = ride.endedAt - ride.startedAt;
  return (
    <svg className="time-strip" viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">
      {ride.slow?.map((s) => <rect key={s.from} className={`is-${s.cause}`} x={((s.from - ride.startedAt) / whole) * 1000} width={Math.max(5, (s.seconds * 1e6) / whole)} height="10" />)}
    </svg>
  );
}
