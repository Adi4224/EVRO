import { VEHICLE_KINDS, VEHICLES } from '@evro/core';
import { vehicleSvg } from '../map/markers.ts';
import { useApp } from '../state.ts';
import { act } from './common.tsx';

/** Five parking bays. The vehicle in the green one is the one being driven. */
export function VehicleBays() {
  const chosen = useApp((s) => s.vehicle);
  return (
    <div className="bays" role="radiogroup" aria-label="Vehicle">
      {VEHICLE_KINDS.map((kind) => (
        <label key={kind} className={kind === chosen ? 'is-on' : ''}>
          <input type="radio" name="vehicle" checked={kind === chosen} onChange={() => void act({ name: 'setVehicle', input: { vehicle: kind } })} />
          <span dangerouslySetInnerHTML={{ __html: vehicleSvg(kind, 50) }} />
          {VEHICLES[kind].label}
        </label>
      ))}
    </div>
  );
}
