import { useRef, useState } from "react";
import { formatRouteLength, type Route } from "../chart/routes";
import type { Waypoint } from "../chart/waypoints";

interface RoutesSettingsProps {
  routes: Route[];
  waypoints: Waypoint[];
  activeRouteId?: number;
  editingRoute: boolean;
  onStart: (route: Route) => void;
  onEdit: (route: Route) => void;
  onDelete: (id: number) => Promise<void>;
}

export function RoutesSettings({
  routes,
  waypoints,
  activeRouteId,
  editingRoute,
  onStart,
  onEdit,
  onDelete,
}: RoutesSettingsProps) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [deleteId, setDeleteId] = useState<number>();
  const writing = useRef(false);
  return (
    <div className="routes-settings">
      {editingRoute && (
        <p>Save or cancel route editing before changing routes.</p>
      )}
      <p>
        To create a route, press and hold the map for one second and choose Create route. Start selects
        the first waypoint.
      </p>
      <p>Arrival uses 0.005 NM (9.26 m) radius.</p>
      {routes.length === 0 && <p>No routes saved.</p>}
      {routes.map((route) => (
        <section
          className="route-setting"
          key={route.id}
          aria-label={`Route ${route.name}`}
        >
          <h3>
            {route.name} ({formatRouteLength(route.waypointNumbers, waypoints)})
            {route.id === activeRouteId ? " (active)" : ""}
          </h3>
          <ol>
            {route.waypointNumbers.map((number) => (
              <li key={number}>
                #{number}{" "}
                {waypoints.find((point) => point.number === number)?.name ??
                  "Missing waypoint"}
              </li>
            ))}
          </ol>
          {route.waypointNumbers.length === 0 && (
            <p>Empty route. Edit it to add waypoints.</p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              disabled={
                busy || editingRoute || route.waypointNumbers.length === 0
              }
              onClick={() => onStart(route)}
            >
              Start
            </button>
            <button
              type="button"
              disabled={busy || editingRoute}
              onClick={() => onEdit(route)}
            >
              Edit
            </button>
            <button
              type="button"
              disabled={busy || editingRoute}
              onClick={() => setDeleteId(route.id)}
            >
              Delete
            </button>
          </div>
          {deleteId === route.id && (
            <div role="group" aria-label={`Delete route ${route.name}`}>
              <p>
                Delete this route? Its waypoints will be kept.
                {route.id === activeRouteId
                  ? " Active route navigation will stop."
                  : ""}
              </p>
              <div className="dialog-actions">
                <button
                  type="button"
                  disabled={busy || editingRoute}
                  onClick={() => setDeleteId(undefined)}
                >
                  Keep route
                </button>
                <button
                  type="button"
                  disabled={busy || editingRoute}
                  onClick={async () => {
                    if (writing.current) return;
                    writing.current = true;
                    setBusy(true);
                    setError(undefined);
                    try {
                      await onDelete(route.id);
                      setDeleteId(undefined);
                    } catch (e) {
                      setError(
                        `Cannot delete route: ${e instanceof Error ? e.message : String(e)}`,
                      );
                    } finally {
                      writing.current = false;
                      setBusy(false);
                    }
                  }}
                >
                  Confirm delete route
                </button>
              </div>
            </div>
          )}
        </section>
      ))}
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
