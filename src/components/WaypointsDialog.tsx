import { useRef, useState } from 'react';
import { putWaypoint, validWaypointInput, validWaypointPosition, type Waypoint, type WaypointPosition, type WaypointStore } from '../chart/waypoints';

interface WaypointsDialogProps {
  store: WaypointStore;
  initialPosition?: WaypointPosition;
  initialWaypoint?: Waypoint;
  saveAvailable: boolean;
  addToRoute?: boolean;
  onNavigate: (number: number) => void;
  onSave: (store: WaypointStore) => Promise<void>;
  onClose: () => void;
}

interface Draft {
  number?: number;
  name: string;
  latitude: string;
  longitude: string;
}

export function WaypointsDialog({ store, initialPosition, initialWaypoint, saveAvailable, addToRoute, onNavigate, onSave, onClose }: WaypointsDialogProps) {
  const [draft, setDraft] = useState<Draft>(() => initialWaypoint ? {
    number: initialWaypoint.number,
    name: initialWaypoint.name,
    latitude: String(initialWaypoint.latitude),
    longitude: String(initialWaypoint.longitude),
  } : {
    name: saveAvailable ? `Waypoint ${store.nextNumber}` : 'Waypoint',
    latitude: initialPosition?.latitude.toFixed(7) ?? '',
    longitude: initialPosition?.longitude.toFixed(7) ?? '',
  });
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState<string>();
  const proposed = {
    name: draft.name,
    latitude: Number(draft.latitude),
    longitude: Number(draft.longitude),
  };
  const validPosition = draft.latitude.trim() !== '' && draft.longitude.trim() !== '' && validWaypointPosition(proposed);
  const valid = validPosition && validWaypointInput(proposed);

  const save = async (next: WaypointStore, navigateNumber?: number) => {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await onSave(next);
      if (navigateNumber !== undefined) onNavigate(navigateNumber);
      onClose();
    } catch (e) {
      setError(`Cannot save waypoints: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const submit = (navigate: boolean) => {
    if (!saveAvailable || !valid || busy || writing.current) return;
    try {
      const next = putWaypoint(store, proposed, draft.number);
      void save(next, navigate ? (draft.number ?? store.nextNumber) : undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="dialog-backdrop">
      <section className="dialog waypoints-dialog" role="dialog" aria-modal="true" aria-labelledby="waypoints-title">
        <h2 id="waypoints-title">{draft.number === undefined ? (saveAvailable ? `New waypoint ${store.nextNumber}` : 'Map position') : `Edit waypoint ${draft.number}`}</h2>
          <form onSubmit={(event) => {
            event.preventDefault();
            submit(false);
          }}>
            <label>Name
              <input autoFocus required maxLength={100} value={draft.name} disabled={busy}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <label>Latitude (decimal degrees)
              <input type="number" step="any" min="-90" max="90" required value={draft.latitude} disabled={busy}
                onChange={(event) => setDraft({ ...draft, latitude: event.target.value })} />
            </label>
            <label>Longitude (decimal degrees)
              <input type="number" step="any" min="-180" max="180" required value={draft.longitude} disabled={busy}
                onChange={(event) => setDraft({ ...draft, longitude: event.target.value })} />
            </label>
            {!valid && <div className="dialog-error" role="alert">To save, enter a name, latitude strictly between -90 and 90, and longitude from -180 to 180.</div>}
            {!saveAvailable && <div className="dialog-error">Waypoint storage is unavailable or still loading. Saving and navigation are disabled.</div>}
            {error && <div className="dialog-error" role="alert">{error}</div>}
            <div className="dialog-actions">
              <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
              {draft.number !== undefined && <button type="button" disabled={!saveAvailable || busy}
                onClick={() => void save({ ...store, points: store.points.filter((point) => point.number !== draft.number) })}>Remove waypoint</button>}
              {!addToRoute && <button type="button" disabled={!saveAvailable || !valid || busy}
                onClick={() => submit(true)}>Save and navigate</button>}
              <button type="submit" className="primary" disabled={!saveAvailable || !valid || busy}>{busy ? 'Saving…' : addToRoute ? 'Save and add to route' : 'Save waypoint'}</button>
            </div>
          </form>
      </section>
    </div>
  );
}
