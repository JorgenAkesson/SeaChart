import { useCallback, useEffect, useRef, useState } from 'react';
import { formatRouteLength, type Route } from '../chart/routes';
import type { Waypoint } from '../chart/waypoints';

export type RouteDraft = Pick<Route, 'name' | 'waypointNumbers'> & { id?: number };

interface RouteEditorProps {
  draft: RouteDraft;
  waypoints: Waypoint[];
  onChange: (draft: RouteDraft) => void;
  onSave: (start?: boolean) => Promise<void>;
  onCancel: () => void;
  onHide: () => void;
}

export function RouteEditor({ draft, waypoints, onChange, onSave, onCancel, onHide }: RouteEditorProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const writing = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const dragging = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | undefined>(undefined);
  const [position, setPosition] = useState({ left: 12, top: 72 });
  const moveTo = useCallback((left: number, top: number) => {
    if (!panel.current) return;
    setPosition({
      left: Math.max(8, Math.min(window.innerWidth - panel.current.offsetWidth - 8, left)),
      top: Math.max(8, Math.min(window.innerHeight - panel.current.offsetHeight - 8, top)),
    });
  }, []);
  useEffect(() => {
    const resize = () => {
      const bounds = panel.current?.getBoundingClientRect();
      if (bounds) moveTo(bounds.left, bounds.top);
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [moveTo]);
  const reorder = (index: number, delta: number) => {
    const numbers = [...draft.waypointNumbers];
    [numbers[index], numbers[index + delta]] = [numbers[index + delta], numbers[index]];
    onChange({ ...draft, waypointNumbers: numbers });
  };
  return (
    <section ref={panel} className="dialog route-editor" role="dialog" aria-modal="false" aria-labelledby="route-editor-title"
      style={{ left: position.left, top: position.top, maxHeight: `min(45dvh, calc(100dvh - ${position.top + 8}px))` }}>
      <header className="route-editor-handle" role="button" tabIndex={0} aria-label="Move route editor"
        title="Drag to move, or use the arrow keys"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const bounds = panel.current!.getBoundingClientRect();
          dragging.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: bounds.left, top: bounds.top };
        }}
        onPointerMove={(event) => {
          const drag = dragging.current;
          if (drag?.pointerId === event.pointerId) moveTo(drag.left + event.clientX - drag.x, drag.top + event.clientY - drag.y);
        }}
        onPointerUp={() => { dragging.current = undefined; }}
        onPointerCancel={() => { dragging.current = undefined; }}
        onLostPointerCapture={() => { dragging.current = undefined; }}
        onKeyDown={(event) => {
          const delta = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[event.key];
          if (!delta) return;
          event.preventDefault();
          moveTo(position.left + delta[0], position.top + delta[1]);
        }}>
        <h2 id="route-editor-title">{draft.id === undefined ? 'Create route' : 'Edit route'}</h2>
        <span>Drag to move</span>
      </header>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (writing.current) return;
        writing.current = true;
        setBusy(true);
        setError(undefined);
        try {
          const submitter = (event.nativeEvent as SubmitEvent).submitter;
          await onSave(submitter instanceof HTMLButtonElement && submitter.value === 'start');
        } catch (e) {
          setError(`Cannot save route: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          writing.current = false;
          setBusy(false);
        }
      }}>
        <label>Route name
          <input autoFocus required maxLength={100} value={draft.name} disabled={busy}
            onChange={(event) => onChange({ ...draft, name: event.target.value })} />
        </label>
        <p>Total length: {formatRouteLength(draft.waypointNumbers, waypoints)}</p>
        <p>Tap map markers to select waypoints, or tap the map to create one. Drag the title bar to move this editor out of the way. You can also hide and show it without losing changes.</p>
        <ol className="route-points">
          {draft.waypointNumbers.map((number, index) => {
            const point = waypoints.find((item) => item.number === number);
            return (
              <li key={number}>
                <span>#{number} {point?.name ?? 'Missing waypoint'}</span>
                <button type="button" aria-label={`Move waypoint ${number} up`} disabled={busy || index === 0} onClick={() => reorder(index, -1)}>Up</button>
                <button type="button" aria-label={`Move waypoint ${number} down`} disabled={busy || index === draft.waypointNumbers.length - 1} onClick={() => reorder(index, 1)}>Down</button>
                <button type="button" aria-label={`Remove waypoint ${number} from route`} disabled={busy}
                  onClick={() => onChange({ ...draft, waypointNumbers: draft.waypointNumbers.filter((item) => item !== number) })}>Remove</button>
              </li>
            );
          })}
        </ol>
        {draft.waypointNumbers.length === 0 && <p>No waypoints selected. Empty routes can be saved but cannot be started.</p>}
        {error && <p className="dialog-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={onCancel}>Cancel route editing</button>
          <button type="button" disabled={busy} onClick={onHide}>Hide editor</button>
          <button type="submit" className="primary" disabled={busy || !draft.name.trim()}>{busy ? 'Saving...' : 'Save route'}</button>
          <button type="submit" value="start" disabled={busy || !draft.name.trim() || draft.waypointNumbers.length === 0}>Start route</button>
        </div>
      </form>
    </section>
  );
}
