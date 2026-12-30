import { useRef, useState, type ReactNode } from "react";
import { formatLatLon } from "../chart/georef";
import type { Waypoint } from "../chart/waypoints";
import type { Route } from "../chart/routes";
import { RoutesSettings } from "./RoutesSettings";

interface SideMenuProps {
  open: boolean;
  settingsOpen: boolean;
  onClose: () => void;
  onCloseSettings: () => void;
  onOpenLocal: () => void;
  onOpenHelp: () => void;
  onConvertImage?: () => void;
  onAisSettings: () => void;
  demoActive: boolean;
  onDemoActiveChange: (enabled: boolean) => void;
  gpsEnabled: boolean;
  gpsError?: string;
  onGpsEnabledChange: (enabled: boolean) => void;
  followGps: boolean;
  headsUp: boolean;
  positionViewError?: string;
  onFollowGpsChange: (enabled: boolean) => void;
  onHeadsUpChange: (enabled: boolean) => void;
  showGpsPosition: boolean;
  showGpsMotion: boolean;
  gpsDisplayError?: string;
  onShowGpsPositionChange: (show: boolean) => void;
  onShowGpsMotionChange: (show: boolean) => void;
  charts: {
    id: string;
    title: string;
    relativePath?: string;
    visible: boolean;
    missingScale?: boolean;
  }[];
  onRemoveCharts: (ids: string[]) => void;
  onSetChartEnabled: (id: string, enabled: boolean) => void;
  onZoomSettings: () => void;
  routesReady: boolean;
  movementTrackSettings: ReactNode;
  routes: Route[];
  activeRouteId?: number;
  editingRoute: boolean;
  onStartRoute: (route: Route) => void;
  onEditRoute: (route: Route) => void;
  onDeleteRoute: (id: number) => Promise<void>;
  showZoomPanel: boolean;
  zoomPanelError?: string;
  onShowZoomPanelChange: (show: boolean) => void;
  waypoints: Waypoint[];
  navigationNumber?: number;
  onFindWaypoint: (point: Waypoint) => string | undefined;
  onNavigateWaypoint: (point: Waypoint) => void;
  onEditWaypoint: (point: Waypoint) => void;
  onDeleteWaypoints: (numbers: number[]) => Promise<void>;
  waypointsReady: boolean;
}

export function SideMenu({
  open,
  settingsOpen,
  onClose,
  onCloseSettings,
  onOpenLocal,
  onOpenHelp,
  onConvertImage,
  onAisSettings,
  demoActive,
  onDemoActiveChange,
  gpsEnabled,
  gpsError,
  onGpsEnabledChange,
  followGps = false,
  headsUp = false,
  positionViewError,
  onFollowGpsChange,
  onHeadsUpChange,
  showGpsPosition = true,
  showGpsMotion = true,
  gpsDisplayError,
  onShowGpsPositionChange,
  onShowGpsMotionChange,
  charts,
  onRemoveCharts,
  onSetChartEnabled,
  onZoomSettings,
  routesReady,
  movementTrackSettings,
  routes,
  activeRouteId,
  editingRoute,
  onStartRoute,
  onEditRoute,
  onDeleteRoute,
  showZoomPanel,
  zoomPanelError,
  onShowZoomPanelChange,
  waypoints,
  navigationNumber,
  onFindWaypoint,
  onNavigateWaypoint,
  onEditWaypoint,
  onDeleteWaypoints,
  waypointsReady,
}: SideMenuProps) {
  const [search, setSearch] = useState("");
  const [chartLimit, setChartLimit] = useState(100);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [waypointSearch, setWaypointSearch] = useState("");
  const [selectedWaypoints, setSelectedWaypoints] = useState<Set<number>>(
    new Set(),
  );
  const [waypointBusy, setWaypointBusy] = useState(false);
  const deletingWaypoints = useRef(false);
  const [waypointError, setWaypointError] = useState<string>();
  const query = search.trim().toLocaleLowerCase();
  const filteredCharts = charts.filter((chart) =>
    chart.title.toLocaleLowerCase().includes(query),
  );
  const selectedIds = filteredCharts
    .filter((chart) => selected.has(chart.id))
    .map((chart) => chart.id);
  const allSelected =
    filteredCharts.length > 0 && selectedIds.length === filteredCharts.length;
  const waypointQuery = waypointSearch.trim().toLocaleLowerCase();
  const filteredWaypoints = waypoints.filter(
    (point) =>
      point.name.toLocaleLowerCase().includes(waypointQuery) ||
      String(point.number).includes(waypointQuery),
  );
  const selectedNumbers = filteredWaypoints
    .filter((point) => selectedWaypoints.has(point.number))
    .map((point) => point.number);
  const allWaypointsSelected =
    filteredWaypoints.length > 0 &&
    selectedNumbers.length === filteredWaypoints.length;

  const deleteWaypoints = async (numbers: number[]) => {
    if (deletingWaypoints.current || numbers.length === 0) return;
    deletingWaypoints.current = true;
    setWaypointBusy(true);
    setWaypointError(undefined);
    try {
      await onDeleteWaypoints(numbers);
      setSelectedWaypoints(
        (current) =>
          new Set([...current].filter((number) => !numbers.includes(number))),
      );
    } catch (e) {
      setWaypointError(
        `Cannot delete waypoints: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      deletingWaypoints.current = false;
      setWaypointBusy(false);
    }
  };

  return (
    <>
      <div className={`scrim ${open || settingsOpen ? "visible" : ""}`} onClick={settingsOpen ? onCloseSettings : onClose} />
      <nav id="settings-menu" aria-label="Settings" className={`side-menu settings-menu ${settingsOpen ? "open" : ""}`} aria-hidden={!settingsOpen}>
        <div className="side-menu-header">Settings</div>
        <button type="button" className="menu-item" onClick={onOpenHelp}>
          <span className="menu-icon" aria-hidden="true">?</span> Help
        </button>
        <label className="menu-item menu-debug-toggle">
          <input
            type="checkbox"
            checked={demoActive}
            onChange={(event) => onDemoActiveChange(event.target.checked)}
          />
          Enable demo GPS (Varberg)
        </label>
        <label className="menu-item menu-debug-toggle">
          <input
            type="checkbox"
            checked={gpsEnabled}
            onChange={(event) => onGpsEnabledChange(event.target.checked)}
          />
          Enable GPS
        </label>
        {gpsError && (
          <p className="menu-setting-error" role="alert">
            {gpsError}
          </p>
        )}
        <label className="menu-item menu-debug-toggle">
          <input type="checkbox" checked={followGps} onChange={(event) => onFollowGpsChange(event.target.checked)} />
          Center map on GPS position
        </label>
        <label className="menu-item menu-debug-toggle">
          <input type="checkbox" checked={headsUp} onChange={(event) => onHeadsUpChange(event.target.checked)} />
          Heads up (GPS direction up)
        </label>
        {positionViewError && <p className="menu-setting-error" role="alert">{positionViewError}</p>}
        <label className="menu-item menu-debug-toggle">
          <input type="checkbox" checked={showGpsPosition} onChange={(event) => onShowGpsPositionChange(event.target.checked)} />
          Show GPS position
        </label>
        <label className="menu-item menu-debug-toggle">
          <input type="checkbox" checked={showGpsMotion} onChange={(event) => onShowGpsMotionChange(event.target.checked)} />
          Show GPS speed and course
        </label>
        {gpsDisplayError && <p className="menu-setting-error" role="alert">{gpsDisplayError}</p>}
        <label className="menu-item menu-debug-toggle">
          <input
            type="checkbox"
            checked={showZoomPanel}
            onChange={(event) => onShowZoomPanelChange(event.target.checked)}
          />
          Debug panel
        </label>
        {zoomPanelError && (
          <p className="menu-setting-error" role="alert">
            {zoomPanelError}
          </p>
        )}
        <button className="menu-item" onClick={onOpenLocal}>
          <span className="menu-icon">📂</span> Open charts…
        </button>
        {onConvertImage && <button type="button" className="menu-item" onClick={onConvertImage}>
          <span className="menu-icon" aria-hidden="true">▣</span> Convert image to chart…
        </button>}
        <button type="button" className="menu-item" onClick={onAisSettings}>
          <span className="menu-icon" aria-hidden="true">≋</span> AIS connection…
        </button>
        <button className="menu-item" onClick={onZoomSettings}>
          <span className="menu-icon" aria-hidden="true">
            ≣
          </span>{" "}
          Chart visibility by zoom…
        </button>
        {movementTrackSettings}
      </nav>
      <nav id="main-menu" aria-label="Main menu" className={`side-menu ${open ? "open" : ""}`} aria-hidden={!open}>
        <div className="side-menu-header">SeaChart</div>
        {waypointsReady && (
          <details className="menu-chart-list">
            <summary>Waypoints ({waypoints.length})</summary>
            <div className="menu-chart-filters">
              <p>Press and hold the chart for one second and choose Set waypoint to add a waypoint.</p>
              <label>
                Search waypoints
                <input
                  type="search"
                  value={waypointSearch}
                  disabled={waypointBusy}
                  placeholder="Name or number"
                  onChange={(event) => {
                    setWaypointSearch(event.target.value);
                    setSelectedWaypoints(new Set());
                  }}
                />
              </label>
              <p role="status">
                {filteredWaypoints.length} of {waypoints.length} waypoints
              </p>
              <label className="menu-chart-select">
                <input
                  type="checkbox"
                  checked={allWaypointsSelected}
                  ref={(input) => {
                    if (input)
                      input.indeterminate =
                        selectedNumbers.length > 0 && !allWaypointsSelected;
                  }}
                  disabled={waypointBusy || filteredWaypoints.length === 0}
                  onChange={(event) =>
                    setSelectedWaypoints(
                      new Set(
                        event.target.checked
                          ? filteredWaypoints.map((point) => point.number)
                          : [],
                      ),
                    )
                  }
                />
                Select all filtered waypoints
              </label>
              <button
                className="menu-item"
                disabled={waypointBusy || selectedNumbers.length === 0}
                onClick={() => {
                  void deleteWaypoints(selectedNumbers);
                }}
              >
                {waypointBusy
                  ? "Deleting…"
                  : `Delete selected (${selectedNumbers.length})`}
              </button>
              {waypointError && (
                <p className="dialog-error" role="alert">
                  {waypointError}
                </p>
              )}
            </div>
            {filteredWaypoints.length === 0 && (
              <p className="menu-chart-empty">
                {waypoints.length === 0
                  ? "No waypoints saved."
                  : "No waypoints match your search."}
              </p>
            )}
            {filteredWaypoints.map((point) => (
              <div className="menu-waypoint-row" key={point.number}>
                <label className="menu-chart-select">
                  <input
                    type="checkbox"
                    aria-label={`Select waypoint ${point.number}`}
                    checked={selectedWaypoints.has(point.number)}
                    disabled={waypointBusy}
                    onChange={(event) => {
                      const next = new Set(selectedWaypoints);
                      if (event.target.checked) next.add(point.number);
                      else next.delete(point.number);
                      setSelectedWaypoints(next);
                    }}
                  />
                  <span className="menu-chart-title">
                    <strong>
                      #{point.number} {point.name}
                    </strong>
                    <span className="waypoint-coordinates">
                      {formatLatLon(point.latitude, point.longitude)}
                    </span>
                  </span>
                </label>
                <button
                  className="menu-item"
                  disabled={waypointBusy}
                  aria-label={`Find waypoint ${point.number}`}
                  onClick={() => setWaypointError(onFindWaypoint(point))}
                >
                  Find
                </button>
                <button
                  className="menu-item menu-waypoint-navigate"
                  disabled={waypointBusy}
                  aria-label={`Navigate to waypoint ${point.number}`}
                  aria-pressed={navigationNumber === point.number}
                  onClick={() => onNavigateWaypoint(point)}
                >
                  {navigationNumber === point.number
                    ? "Navigating"
                    : "Navigate"}
                </button>
                <button
                  className="menu-item"
                  disabled={waypointBusy}
                  aria-label={`Edit waypoint ${point.number}`}
                  onClick={() => onEditWaypoint(point)}
                >
                  Edit
                </button>
                <button
                  className="menu-item"
                  disabled={waypointBusy}
                  aria-label={`Delete waypoint ${point.number}`}
                  onClick={() => {
                    void deleteWaypoints([point.number]);
                  }}
                >
                  <span className="menu-icon" aria-hidden="true">
                    ✕
                  </span>
                </button>
              </div>
            ))}
          </details>
        )}
        {routesReady && (
          <details className="menu-chart-list">
            <summary>Routes ({routes.length})</summary>
            <RoutesSettings
              routes={routes}
              waypoints={waypoints}
              activeRouteId={activeRouteId}
              editingRoute={editingRoute}
              onStart={onStartRoute}
              onEdit={onEditRoute}
              onDelete={onDeleteRoute}
            />
          </details>
        )}
        {charts.length > 0 && (
          <details className="menu-chart-list">
            <summary>Charts ({charts.length})</summary>
            <div className="menu-chart-filters">
              <p>
                Disabled charts stay hidden at every zoom. Selection checkboxes
                are for removal.
              </p>
              <label>
                Search charts
                <input
                  type="search"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setSelected(new Set());
                    setChartLimit(100);
                  }}
                  placeholder="Chart name"
                />
              </label>
              <p role="status">
                {filteredCharts.length} of {charts.length} charts
              </p>
              <label className="menu-chart-select">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(input) => {
                    if (input)
                      input.indeterminate =
                        selectedIds.length > 0 && !allSelected;
                  }}
                  disabled={filteredCharts.length === 0}
                  onChange={(event) =>
                    setSelected(
                      new Set(
                        event.target.checked
                          ? filteredCharts.map((chart) => chart.id)
                          : [],
                      ),
                    )
                  }
                />
                Select all filtered charts
              </label>
              <button
                className="menu-item"
                disabled={selectedIds.length === 0}
                onClick={() => {
                  onRemoveCharts(selectedIds);
                  setSelected(new Set());
                }}
              >
                Remove selected ({selectedIds.length})
              </button>
            </div>
            {filteredCharts.length === 0 && (
              <p className="menu-chart-empty">No charts match your search.</p>
            )}
            {filteredCharts.length > 0 && (
              <div className="menu-chart-header" aria-hidden="true">
                <span>Chart</span>
                <span>State</span>
                <span />
              </div>
            )}
            {filteredCharts.slice(0, chartLimit).map((chart) => (
              <div className="menu-chart-row" key={chart.id}>
                <label className="menu-chart-select">
                  <input
                    type="checkbox"
                    aria-label={`Select chart ${chart.title}`}
                    checked={selected.has(chart.id)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(chart.id);
                      else next.delete(chart.id);
                      setSelected(next);
                    }}
                  />
                  <span className="menu-chart-title">{chart.title}
                    <span className="menu-chart-path">{chart.relativePath ? `Path: ${chart.relativePath}` : "Path unavailable"}</span>
                    {chart.missingScale && <span className="chart-scale-warning">Scale unavailable; automatic zoom filtering not applied</span>}
                  </span>
                </label>
                <button
                  className="menu-item menu-chart-visibility"
                  role="switch"
                  aria-label={`Chart ${chart.title} enabled`}
                  aria-checked={chart.visible}
                  title={
                    chart.visible
                      ? "Enabled — click to disable"
                      : "Disabled — click to enable"
                  }
                  onClick={() => onSetChartEnabled(chart.id, !chart.visible)}
                >
                  <span
                    className="chart-visibility-switch"
                    aria-hidden="true"
                  />
                </button>
                <button
                  className="menu-item"
                  aria-label={`Remove chart ${chart.title}`}
                  onClick={() => onRemoveCharts([chart.id])}
                >
                  <span className="menu-icon" aria-hidden="true">
                    ✕
                  </span>
                </button>
              </div>
            ))}
            {filteredCharts.length > chartLimit && (
              <button className="menu-item" onClick={() => setChartLimit((limit) => limit + 100)}>
                Show more charts ({chartLimit} of {filteredCharts.length} shown)
              </button>
            )}
          </details>
        )}
      </nav>
    </>
  );
}
