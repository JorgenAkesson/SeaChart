import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { chartTitle, type ChartFile } from "../chart/chartFile";
import { isGeoreferenced, type LayerSpec } from "../chart/ChartLayer";
import { ChartViewport, type ZoomState } from "../chart/ChartViewport";
import {
  formatLatLon,
  worldToLatLon,
  type NauticalScaleBar,
} from "../chart/georef";
import {
  positionChartError,
  validPosition,
  waypointNavigation,
  formatNavigation,
  formatPositionMotion,
  WAYPOINT_ARRIVAL_NM,
  type ChartPosition,
  type PositionMode,
} from "../chart/position";
import { GPS_UPDATE_INTERVAL_MS, useDevicePosition } from "./useDevicePosition";
import { useDemoPosition } from "./useDemoPosition";
import {
  visibleChartLayers,
  type ZoomVisibilitySettings,
} from "../chart/zoomVisibility";
import type { Waypoint, WaypointPosition } from "../chart/waypoints";
import { routeLengthNm } from "../chart/routes";
import type { MovementTrack, TrackSource } from "../chart/tracks";
import {
  loadMapView,
  saveMapView,
  type SavedMapView,
} from "../chart/mapViewStorage";
import { hasFreshAisPosition, type AisTarget } from "../chart/ais";
import type { AisBounds } from "../chart/openWaters";
import { AisBoatDetails } from "./AisBoatDetails";
const NO_AIS_TARGETS: AisTarget[] = [];

interface ChartViewProps {
  aisTargets?: AisTarget[];
  onlineAisStatus?: string;
  onAisBounds?: (bounds: AisBounds | undefined) => void;
  ref?: Ref<ChartViewHandle>;
  /** Chart layers, bottom to top. */
  layers: LayerSpec[];
  onLayersChange: (layers: LayerSpec[]) => void;
  onLayerError: (id: string, message: string) => void;
  positionMode: PositionMode;
  followGps: boolean;
  headsUp: boolean;
  onDisableHeadsUp: () => boolean;
  showGpsPosition: boolean;
  showGpsMotion: boolean;
  zoomVisibility: ZoomVisibilitySettings;
  showZoomPanel: boolean;
  waypoints: Waypoint[];
  onAddWaypoint: (position: WaypointPosition) => void;
  onEditWaypoint: (number: number) => void;
  onMoveWaypoint: (number: number, position: WaypointPosition) => Promise<void>;
  tracks: MovementTrack[];
  movementRecording: boolean;
  onTrackPosition: (
    position: ChartPosition | undefined,
    source: TrackSource | undefined,
  ) => void;
  onMapViewError: (message: string | undefined) => void;
  navigationTarget?: Waypoint;
  routeProgress?: string;
  routeEditing: boolean;
  routeWaypointNumbers?: number[];
  activeRouteWaypointNumbers?: number[];
  routesReady: boolean;
  onCreateRoute: () => void;
  onStopNavigation: () => void;
  onEditActiveRoute?: () => void;
  onArrive: (point: Waypoint, fix: ChartPosition) => void;
}

export interface ChartViewHandle {
  centerWaypoint: (point: WaypointPosition) => string | undefined;
}

type Panel =
  | { kind: "none" }
  | { kind: "layers" }
  | { kind: "info"; id: string };

function MotionFields({ motion }: { motion: ReturnType<typeof formatPositionMotion> }) {
  return (
    <>
      <div>Course (COG): {motion.heading}</div>
      <div>Speed (SOG): {motion.speed}</div>
    </>
  );
}

export function MapScale({ scaleBar }: { scaleBar: NauticalScaleBar }) {
  const nauticalMiles = Number(scaleBar.nauticalMiles.toPrecision(6));
  const meters = Number((nauticalMiles * 1852).toPrecision(6));
  return (
    <span
      className="chart-nm-scale"
      style={{ width: scaleBar.width }}
      role="img"
      aria-label={`Map scale: ${nauticalMiles} nautical miles, ${meters} metres at map centre`}
      title="Approximate ground distance at the map centre"
    >
      <span className="chart-nm-scale-labels">
        <span>0</span>
        <span>{nauticalMiles} NM</span>
      </span>
      <span className="chart-nm-scale-line" />
      <span className="chart-nm-scale-labels">
        <span>0</span>
        <span>{meters} m</span>
      </span>
    </span>
  );
}

export function ChartView({
  aisTargets = NO_AIS_TARGETS,
  onlineAisStatus,
  onAisBounds,
  ref,
  layers,
  onLayersChange,
  onLayerError,
  positionMode,
  followGps = false,
  headsUp = false,
  onDisableHeadsUp,
  showGpsPosition = true,
  showGpsMotion = true,
  zoomVisibility,
  showZoomPanel,
  waypoints,
  onAddWaypoint,
  onEditWaypoint,
  onMoveWaypoint,
  tracks,
  movementRecording,
  onTrackPosition,
  onMapViewError,
  navigationTarget,
  routeProgress,
  routeEditing,
  routeWaypointNumbers,
  activeRouteWaypointNumbers,
  routesReady,
  onCreateRoute,
  onStopNavigation,
  onEditActiveRoute,
  onArrive,
}: ChartViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const positionRef = useRef<HTMLSpanElement>(null);
  const gpsUpdateRef = useRef<HTMLSpanElement>(null);
  const lastGpsUpdateRef = useRef<ChartPosition | undefined>(undefined);
  const viewportRef = useRef<ChartViewport | null>(null);
  const aisBoundsRef = useRef(onAisBounds);
  useEffect(() => { aisBoundsRef.current = onAisBounds; }, [onAisBounds]);
  const errorRef = useRef(onLayerError);
  const mapViewErrorRef = useRef(onMapViewError);
  const waypointTapRef = useRef(onEditWaypoint);
  const waypointMoveRef = useRef(onMoveWaypoint);
  const disableHeadsUpRef = useRef(onDisableHeadsUp);
  const initialMapView = useRef<SavedMapView | undefined>(undefined);
  const chartMenuRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(
    ref,
    () => ({
      centerWaypoint: (point) =>
        viewportRef.current
          ? viewportRef.current.centerWaypoint(point)
          : "The map is not ready to find a waypoint.",
    }),
    [],
  );

  /** Decode time per ready layer id. */
  const [decoded, setDecoded] = useState<Record<string, number>>({});
  const [decodingCount, setDecodingCount] = useState(0);
  const [panel, setPanel] = useState<Panel>({ kind: "none" });
  const [positionInBounds, setPositionInBounds] = useState(false);
  const [rotated, setRotated] = useState(false);
  const [zoom, setZoom] = useState<ZoomState>({ factor: 1, min: 0.5, max: 1 });
  const [scaleBar, setScaleBar] = useState<NauticalScaleBar>();
  const [visibleLayerIds, setVisibleLayerIds] = useState<string[]>();
  const [visibleChartLimit, setVisibleChartLimit] = useState(100);
  const [waypointError, setWaypointError] = useState<string>();
  const [cacheError, setCacheError] = useState<string>();
  const [chartMenu, setChartMenu] = useState<{
    point: WaypointPosition;
    x: number;
    y: number;
  }>();
  const [distanceTarget, setDistanceTarget] = useState<WaypointPosition>();
  const [aisMmsi, setAisMmsi] = useState<string>();
  const aisTarget = aisTargets.find(target => target.mmsi === aisMmsi && hasFreshAisPosition(target));
  const aisDetailsOpenRef = useRef(false);
  useEffect(() => { aisDetailsOpenRef.current = !!aisTarget; }, [aisTarget]);
  const effectiveLayers = useMemo(
    () => {
      const visible = visibleLayerIds
        ? new Set(visibleLayerIds)
        : new Set(visibleChartLayers(layers, zoom.verticalNm, zoomVisibility).map((layer) => layer.id));
      return layers.map((layer) => ({
        ...layer,
        visible: layer.visible && visible.has(layer.id),
      }));
    },
    [layers, zoom.verticalNm, zoomVisibility, visibleLayerIds],
  );
  const visibleCharts = effectiveLayers.filter((layer) => layer.visible);
  const chartError = positionChartError(effectiveLayers);
  const {
    position: devicePosition,
    error: positionError,
    foreground,
    diagnostics: gpsDiagnostics,
  } = useDevicePosition(positionMode === "device" && !chartError);
  const demo = useDemoPosition(positionMode === "demo", navigationTarget);
  const position =
    positionMode === "demo"
      ? demo
      : positionMode === "device"
        ? devicePosition
        : undefined;
  const tracking = positionMode !== "off";
  const currentFix =
    tracking && foreground && !chartError && position && validPosition(position)
      ? position
      : undefined;
  const navigation =
    currentFix && navigationTarget
      ? waypointNavigation(currentFix, navigationTarget)
      : undefined;
  const motion = formatPositionMotion(currentFix);
  const positionMotion = formatPositionMotion(position);
  const showPositionMotion = tracking && position && validPosition(position) &&
    (positionMode === "demo" || (foreground && !chartError && !positionError));
  const showLocationCard = !!navigationTarget || !!distanceTarget || (tracking && (
    positionMode === "demo" || showGpsPosition || !!chartError || !foreground ||
    !!positionError || !position || !validPosition(position)
  ));
  const routeTailNm = useMemo(
    () =>
      activeRouteWaypointNumbers && navigationTarget
        ? routeLengthNm(
            activeRouteWaypointNumbers,
            waypoints,
            navigationTarget.number,
          )
        : undefined,
    [activeRouteWaypointNumbers, waypoints, navigationTarget],
  );
  const remainingNm =
    navigation && routeTailNm !== undefined
      ? navigation.distanceNm + routeTailNm
      : undefined;
  const distance =
    currentFix && distanceTarget
      ? waypointNavigation(currentFix, distanceTarget)
      : undefined;

  useEffect(() => {
    onTrackPosition(
      currentFix,
      currentFix && positionMode !== "off" ? positionMode : undefined,
    );
  }, [currentFix, positionMode, movementRecording, onTrackPosition]);

  useEffect(() => {
    if (devicePosition === lastGpsUpdateRef.current) return;
    lastGpsUpdateRef.current = devicePosition;
    if (
      positionMode !== "device" ||
      !foreground ||
      !devicePosition ||
      !validPosition(devicePosition) ||
      !gpsUpdateRef.current
    )
      return;
    const animation = gpsUpdateRef.current.animate(
      [
        { backgroundColor: "#16834a", transform: "scale(1.3)" },
        { backgroundColor: "#8799a8", transform: "scale(1)" },
      ],
      { duration: 500 },
    );
    return () => animation.cancel();
  }, [devicePosition, foreground, positionMode]);

  useEffect(() => {
    errorRef.current = onLayerError;
  }, [onLayerError]);

  useEffect(() => {
    mapViewErrorRef.current = onMapViewError;
  }, [onMapViewError]);

  useEffect(() => {
    waypointTapRef.current = onEditWaypoint;
  }, [onEditWaypoint]);

  useEffect(() => {
    waypointMoveRef.current = onMoveWaypoint;
  }, [onMoveWaypoint]);

  useEffect(() => {
    disableHeadsUpRef.current = onDisableHeadsUp;
  }, [onDisableHeadsUp]);

  useEffect(() => {
    try {
      initialMapView.current = loadMapView();
    } catch (e) {
      initialMapView.current = undefined;
      mapViewErrorRef.current(
        `Cannot restore map view: ${e instanceof Error ? e.message : String(e)}. Fitting charts instead.`,
      );
    }
    const viewport = new ChartViewport(
      canvasRef.current!,
      containerRef.current!,
    );
    viewport.onAisTap = setAisMmsi;
    viewport.onMapTap = () => {
      if (!aisDetailsOpenRef.current) return false;
      aisDetailsOpenRef.current = false;
      setAisMmsi(undefined);
      return true;
    };
    viewport.onAisBounds = bounds => aisBoundsRef.current?.(bounds);
    let lastSaved = initialMapView.current
      ? JSON.stringify(initialMapView.current)
      : undefined;
    let saveFailed = false;
    const persistView = () => {
      const current = viewport.getMapView();
      if (!current) return;
      const serialized = JSON.stringify(current);
      if (serialized === lastSaved) return;
      try {
        saveMapView(current);
        lastSaved = serialized;
        if (saveFailed) mapViewErrorRef.current(undefined);
        saveFailed = false;
      } catch (e) {
        saveFailed = true;
        mapViewErrorRef.current(
          `Cannot save map view: ${e instanceof Error ? e.message : String(e)}. Position and zoom may not be restored.`,
        );
      }
    };
    viewport.onDraw = (center, geo, nextZoom, nextScaleBar, visibleIds) => {
      persistView();
      setVisibleLayerIds((current) =>
        current && current.length === visibleIds.length && current.every((id, index) => id === visibleIds[index])
          ? current
          : visibleIds,
      );
      setZoom((current) =>
        current.factor === nextZoom.factor &&
        current.min === nextZoom.min &&
        current.max === nextZoom.max &&
        current.verticalNm === nextZoom.verticalNm
          ? current
          : nextZoom,
      );
      setScaleBar((current) =>
        current?.width === nextScaleBar?.width &&
        current?.nauticalMiles === nextScaleBar?.nauticalMiles
          ? current
          : nextScaleBar,
      );
      if (!positionRef.current) return;
      const pos = worldToLatLon(center.x, center.y);
      positionRef.current.textContent = geo
        ? formatLatLon(pos.lat, pos.lon)
        : `x ${Math.round(center.x)}  y ${Math.round(center.y)}`;
    };
    viewport.onLayerReady = (id, ms) => setDecoded((d) => ({ ...d, [id]: ms }));
    viewport.onLoadingChange = setDecodingCount;
    viewport.onRotationChange = setRotated;
    viewport.onDisableHeadsUp = () => disableHeadsUpRef.current();
    viewport.onLayerError = (id, message) => errorRef.current(id, message);
    viewport.onCacheError = setCacheError;
    viewport.onWaypointTap = (number) => {
      setChartMenu(undefined);
      setDistanceTarget(undefined);
      waypointTapRef.current(number);
    };
    viewport.onWaypointMove = (number, point) => {
      setChartMenu(undefined);
      void waypointMoveRef.current(number, point).catch((e: unknown) => {
        setWaypointError(
          `Cannot move waypoint: ${e instanceof Error ? e.message : String(e)} The previous position was kept.`,
        );
      });
    };
    viewport.onWaypointMoveError = setWaypointError;
    viewport.onChartTap = (clientX, clientY) => {
      setDistanceTarget(undefined);
      try {
        const point = viewport.waypointPositionAt(clientX, clientY);
        const rect = containerRef.current!.getBoundingClientRect();
        setWaypointError(undefined);
        setChartMenu({
          point,
          x: Math.max(8, Math.min(clientX - rect.left, rect.width - 198)),
          y: Math.max(8, Math.min(clientY - rect.top, rect.height - 148)),
        });
      } catch (e) {
        setWaypointError(e instanceof Error ? e.message : String(e));
      }
    };
    viewportRef.current = viewport;
    const onVisibilityChange = () => {
      if (document.hidden) persistView();
    };
    window.addEventListener("pagehide", persistView);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", persistView);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      viewport.destroy();
      viewportRef.current = null;
    };
  }, []);

  useEffect(() => { viewportRef.current?.setAisTargets(aisTargets); }, [aisTargets]);

  useEffect(() => {
    viewportRef.current?.setZoomVisibility(zoomVisibility);
  }, [zoomVisibility]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.setLayers(layers);
    const saved = initialMapView.current;
    initialMapView.current = undefined;
    if (saved && layers.length > 0 && !viewport.restoreMapView(saved)) {
      mapViewErrorRef.current(
        "The saved map view does not match the loaded charts. Fitting charts instead.",
      );
    }
  }, [layers]);

  useEffect(() => {
    viewportRef.current?.setWaypoints(waypoints);
  }, [waypoints]);

  useEffect(() => {
    viewportRef.current?.setTracks(tracks);
  }, [tracks]);

  useEffect(() => {
    viewportRef.current?.setRouteWaypoints(routeWaypointNumbers ?? []);
  }, [routeWaypointNumbers]);

  useEffect(() => {
    viewportRef.current?.setRoutePath(activeRouteWaypointNumbers ?? []);
  }, [activeRouteWaypointNumbers]);

  useEffect(() => {
    viewportRef.current?.setNavigationTarget(navigationTarget);
  }, [navigationTarget]);

  useEffect(() => {
    viewportRef.current?.setDistanceTarget(distanceTarget);
  }, [distanceTarget]);

  useEffect(() => {
    if (!chartMenu) return;
    chartMenuRef.current?.querySelector("button")?.focus();
    const dismissOutside = (event: PointerEvent | WheelEvent) => {
      if (
        event.target instanceof Node &&
        !chartMenuRef.current?.contains(event.target)
      )
        setChartMenu(undefined);
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setChartMenu(undefined);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("wheel", dismissOutside);
    document.addEventListener("keydown", dismissEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("wheel", dismissOutside);
      document.removeEventListener("keydown", dismissEscape);
    };
  }, [chartMenu]);

  useEffect(() => {
    if (
      navigationTarget &&
      navigation &&
      currentFix &&
      navigation.distanceNm <= WAYPOINT_ARRIVAL_NM
    ) {
      onArrive(navigationTarget, currentFix);
    }
  }, [navigationTarget, navigation, currentFix, onArrive]);

  useEffect(() => {
    viewportRef.current?.setPositionView(followGps, headsUp);
  }, [followGps, headsUp]);

  useEffect(() => {
    setPositionInBounds(
      viewportRef.current?.setPosition(currentFix, positionMode === "demo") ??
        false,
    );
  }, [layers, currentFix, positionMode, zoom.verticalNm, zoomVisibility, visibleLayerIds]);

  const readyCount = layers.filter((l) => decoded[l.id] !== undefined).length;
  const geo = layers.some((l) => isGeoreferenced(l.chart));
  const infoLayer =
    panel.kind === "info" ? layers.find((l) => l.id === panel.id) : undefined;
  const showLayers =
    panel.kind === "layers" || (panel.kind === "info" && !infoLayer);

  const update = (id: string, change: (l: LayerSpec) => LayerSpec | null) =>
    onLayersChange(
      layers.flatMap((l) => (l.id === id ? (change(l) ?? []) : [l])),
    );
  const move = (id: string, delta: number) => {
    const i = layers.findIndex((l) => l.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= layers.length) return;
    const next = [...layers];
    [next[i], next[j]] = [next[j], next[i]];
    onLayersChange(next);
  };

  return (
    <div className="chart-view" ref={containerRef}>
      <canvas ref={canvasRef} className="chart-canvas" />
      {aisTarget && <AisBoatDetails key={aisTarget.mmsi} target={aisTarget} online={onlineAisStatus !== undefined}
        onClose={() => setAisMmsi(undefined)} />}
      {cacheError && (
        <div className="toast" role="alert" onClick={() => setCacheError(undefined)}>
          {cacheError}
        </div>
      )}
      {waypointError && (
        <div
          className="toast"
          role="alert"
          onClick={() => setWaypointError(undefined)}
        >
          {waypointError}
        </div>
      )}

      {chartMenu && (
        <div
          ref={chartMenuRef}
          className="chart-click-menu"
          role="group"
          aria-label="Chart options"
          style={{ left: chartMenu.x, top: chartMenu.y }}
        >
          <button
            type="button"
            onClick={() => {
              onAddWaypoint(chartMenu.point);
              setChartMenu(undefined);
            }}
          >
            {routeEditing ? "New waypoint for route" : "Set waypoint"}
          </button>
          <button
            type="button"
            onClick={() => {
              setDistanceTarget(chartMenu.point);
              setChartMenu(undefined);
            }}
          >
            Distance to here
          </button>
          {!routeEditing && (
            <button
              type="button"
              disabled={!routesReady}
              onClick={() => {
                onCreateRoute();
                setChartMenu(undefined);
              }}
            >
              Create route
            </button>
          )}
        </div>
      )}

      {layers.length === 0 && (
        <div className="chart-overlay">
          <p>No chart loaded. Open settings ⚙ to open sea chart files.</p>
        </div>
      )}
      {layers.length > 0 && decodingCount > 0 && readyCount === 0 && (
        <div className="chart-overlay">
          <div className="chart-message">
            <div className="spinner" />
            Decoding chart…
          </div>
        </div>
      )}
      {layers.length > 0 && !effectiveLayers.some((layer) => layer.visible) && (
        <div className="chart-overlay">
          <p>
            No charts visible. Zoom in, adjust chart visibility settings, or
            show charts in the chart list.
          </p>
        </div>
      )}
      {readyCount > 0 && decodingCount > 0 && (
        <div className="chart-pill">
          <div className="spinner small" />
          Decoding {decodingCount} chart{decodingCount > 1 ? "s" : ""}…
        </div>
      )}

      {layers.length > 0 && (
        <>
          {showZoomPanel && (
            <div className="chart-zoom">
              <span>Zoom {zoom.factor.toFixed(2)}×</span>
              <input
                type="range"
                aria-label="Map zoom"
                aria-valuetext={`${zoom.factor.toFixed(2)} times`}
                min={Math.log2(Math.min(zoom.min, zoom.factor))}
                max={Math.log2(Math.max(zoom.max, zoom.factor))}
                step="any"
                value={Math.log2(zoom.factor)}
                onChange={(event) =>
                  viewportRef.current?.setZoomFactor(
                    2 ** Number(event.target.value),
                  )
                }
              />
              <span className="chart-zoom-details">
                {zoom.verticalNm !== undefined && (
                  <span>Vertical {zoom.verticalNm.toFixed(2)} NM</span>
                )}
                <span
                  className="chart-gps-indicator"
                  title="Flashes on each device GPS position update"
                >
                  GPS <span ref={gpsUpdateRef} className="chart-gps-dot" />
                </span>
              </span>
              {positionMode === "device" && (
                <span className="chart-gps-diagnostics">
                  Requested: {GPS_UPDATE_INTERVAL_MS / 1000} s
                  {gpsDiagnostics ? (
                    <>
                      <br />
                      Last callback:{" "}
                      {new Date(
                        gpsDiagnostics.receivedAt,
                      ).toLocaleTimeString()}{" "}
                      ({gpsDiagnostics.result})
                      <br />
                      Callback gap:{" "}
                      {gpsDiagnostics.intervalMs === undefined
                        ? "waiting for next"
                        : `${(gpsDiagnostics.intervalMs / 1000).toFixed(1)} s`}
                      <br />
                      Fix age at receipt:{" "}
                      {gpsDiagnostics.fixAgeMs === undefined
                        ? "unavailable"
                        : `${(gpsDiagnostics.fixAgeMs / 1000).toFixed(1)} s`}
                    </>
                  ) : (
                    <>
                      <br />
                      Waiting for GPS callback
                    </>
                  )}
                </span>
              )}
              {onlineAisStatus && (
                <div role="status" className="chart-gps-diagnostics">
                  {onlineAisStatus} ({aisTargets.filter(target => hasFreshAisPosition(target)).length} boats)
                </div>
              )}
              <details className="chart-debug-charts">
                <summary>Visible charts ({visibleCharts.length})</summary>
                <ul aria-label="Visible charts">
                  {visibleCharts.slice(0, visibleChartLimit).map((layer) => (
                    <li key={layer.id}>
                      {chartTitle(layer.chart)}
                      {chartTitle(layer.chart) !== layer.chart.fileName &&
                        ` (${layer.chart.fileName})`}
                    </li>
                  ))}
                </ul>
                {visibleCharts.length > visibleChartLimit && (
                  <button type="button" onClick={() => setVisibleChartLimit((limit) => limit + 100)}>
                    Show more visible charts ({visibleChartLimit} of {visibleCharts.length} shown)
                  </button>
                )}
              </details>
            </div>
          )}
          {geo && <div className="crosshair" />}
          <div className="chart-bottom-status">
            <div className="chart-status">
              <span ref={positionRef} />
            </div>
            {scaleBar ? (
              <div className="chart-scale-container">
                <MapScale scaleBar={scaleBar} />
              </div>
            ) : (
              effectiveLayers.some((layer) => layer.visible) && (
                <div className="chart-scale-container chart-nm-scale-unavailable">
                  NM scale unavailable (no georeference)
                </div>
              )
            )}
          </div>
        </>
      )}
      {layers.length > 0 && (tracking || rotated) && (
        <div className="chart-controls">
          {rotated && (
            <button type="button" aria-label="Align north up" title="Align north up"
              onClick={() => viewportRef.current?.alignNorth()}>
              N↑
            </button>
          )}
          {tracking && <button
            aria-label="Center on my position"
            disabled={
              !positionInBounds ||
              !!chartError ||
              !position ||
              !validPosition(position)
            }
            onClick={() => viewportRef.current?.centerPosition()}
          >
            ◎
          </button>}
        </div>
      )}

      {(showLocationCard || (showGpsMotion && showPositionMotion)) && (
        <div
          className="location-status-group"
          role="status"
          aria-live="polite"
        >
          {showLocationCard && <div className={`location-status${positionMode === "demo" ? " demo-status" : ""}`}>
          {navigationTarget && (
            <div className="navigation-status">
              <strong>
                Navigation active: #{navigationTarget.number}{" "}
                {navigationTarget.name}
              </strong>
              {routeProgress && <div>{routeProgress}</div>}
              {showGpsMotion && <MotionFields motion={motion} />}
              {navigation && currentFix ? (
                <>
                  <div>
                    {formatNavigation(
                      navigation,
                      activeRouteWaypointNumbers ? "Next waypoint" : "Distance",
                    )}
                  </div>
                  {currentFix.accuracy > WAYPOINT_ARRIVAL_NM * 1852 && (
                    <div>
                      GPS accuracy ±{Math.ceil(currentFix.accuracy)} m exceeds
                      the 9.26 m arrival radius.
                    </div>
                  )}
                </>
              ) : (
                <div>
                  {!tracking
                    ? "Enable GPS in Settings or start demo GPS to get a position."
                    : !foreground
                      ? "Waiting for the app to return to the foreground."
                      : (chartError ??
                        positionError ??
                        "Waiting for a current position…")}
                </div>
              )}
              {activeRouteWaypointNumbers && (
                <>
                  {!navigation && <div>Next waypoint: unavailable</div>}
                  <div>
                    To end:{" "}
                    {remainingNm === undefined
                      ? "unavailable"
                      : `${remainingNm.toFixed(3)} NM`}
                  </div>
                </>
              )}
              <div className="navigation-actions">
                <button type="button" onClick={onStopNavigation}>
                  Stop navigation
                </button>
                {onEditActiveRoute && (
                  <button type="button" onClick={onEditActiveRoute}>
                    Edit route
                  </button>
                )}
              </div>
            </div>
          )}
          {distanceTarget && (
            <div className="distance-status">
              <strong>Distance to selected point</strong>
              <div>
                {distance
                  ? `${distance.distanceNm.toFixed(3)} NM`
                  : !tracking
                    ? "Enable GPS in Settings or start demo GPS to get a position."
                    : !foreground
                      ? "Waiting for the app to return to the foreground."
                      : (chartError ??
                        positionError ??
                        "Waiting for a current position…")}
              </div>
              <button
                type="button"
                onClick={() => setDistanceTarget(undefined)}
              >
                Clear distance
              </button>
            </div>
          )}
          {tracking &&
            (positionMode === "demo" ? (
              <>
                <strong>DEMO GPS — simulated position</strong>
                {position && validPosition(position) ? showGpsPosition && (
                  <div>
                    {formatLatLon(position.latitude, position.longitude)}
                    {!chartError && !positionInBounds ? " · outside chart bounds" : ""}
                  </div>
                ) : <div>Waiting for simulated position…</div>}
                {chartError && <div>{chartError}</div>}
              </>
            ) : (
              (chartError ??
              (!foreground
                ? "Location tracking paused while the app is in the background."
                : (positionError ??
                  (position && validPosition(position)
                    ? showGpsPosition && <div>
                        {formatLatLon(position.latitude, position.longitude)}
                        {positionInBounds ? "" : " · outside chart bounds"}
                      </div>
                    : "Waiting for a current location…"))))
            ))}
          </div>}
          {showGpsMotion && showPositionMotion && (
            <div className={`motion-status${positionMode === "demo" ? " demo-status" : ""}`}
              role="group" aria-label="Course and speed">
              <MotionFields motion={positionMotion} />
            </div>
          )}
        </div>
      )}

      {layers.length > 0 && showLayers && (
        <div className="chart-panel layer-panel">
          <h3>Charts</h3>
          <p className="hint">The top of the list is drawn on top.</p>
          <ul>
            {[...layers].reverse().map((layer, i) => {
              const ready = decoded[layer.id] !== undefined;
              const scale = layer.chart.kap?.scale;
              const hiddenByZoom = layer.visible &&
                !effectiveLayers.find((effective) => effective.id === layer.id)?.visible;
              return (
                <li
                  key={layer.id}
                  className={
                    layer.visible && !hiddenByZoom ? "" : "hidden-layer"
                  }
                >
                  <label className="layer-toggle">
                    <input
                      type="checkbox"
                      checked={layer.visible}
                      onChange={() =>
                        update(layer.id, (l) => ({ ...l, visible: !l.visible }))
                      }
                    />
                    <span className="layer-text">
                      <span className="layer-name">
                        {chartTitle(layer.chart)}
                      </span>
                      <span className="layer-meta">
                        {scale
                          ? `1:${scale.toLocaleString()}`
                          : layer.chart.fileName}
                        {layer.chart.catalog?.chart.number &&
                          ` · chart ${layer.chart.catalog.chart.number}`}
                        {layer.chart.catalog?.panel.type &&
                          ` · ${layer.chart.catalog.panel.type.toLowerCase()}`}
                        {!ready && " · decoding…"}
                        {layer.visible && hiddenByZoom && " · hidden by zoom"}
                      </span>
                    </span>
                  </label>
                  <div className="layer-actions">
                    <button
                      aria-label="Zoom to chart"
                      onClick={() => viewportRef.current?.fitLayer(layer.id)}
                    >
                      ◎
                    </button>
                    <button
                      aria-label="Move up"
                      disabled={i === 0}
                      onClick={() => move(layer.id, 1)}
                    >
                      ▲
                    </button>
                    <button
                      aria-label="Move down"
                      disabled={i === layers.length - 1}
                      onClick={() => move(layer.id, -1)}
                    >
                      ▼
                    </button>
                    <button
                      aria-label="Chart information"
                      onClick={() => setPanel({ kind: "info", id: layer.id })}
                    >
                      i
                    </button>
                    <button
                      aria-label="Close chart"
                      onClick={() => update(layer.id, () => null)}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {infoLayer && (
        <ChartInfo
          chart={infoLayer.chart}
          decodeMs={decoded[infoLayer.id]}
          onBack={() => setPanel({ kind: "layers" })}
        />
      )}
    </div>
  );
}

function ChartInfo({
  chart,
  decodeMs,
  onBack,
}: {
  chart: ChartFile;
  decodeMs?: number;
  onBack: () => void;
}) {
  const kap = chart.kap;
  const catalog = chart.catalog;
  return (
    <div className="chart-panel chart-info">
      <button className="back-button" onClick={onBack}>
        ‹ Charts
      </button>
      <h3>{chartTitle(chart)}</h3>
      <table>
        <tbody>
          {catalog && (
            <>
              <tr>
                <th>Chart</th>
                <td>
                  {[catalog.chart.number, catalog.chart.name]
                    .filter(Boolean)
                    .join(" – ")}
                </td>
              </tr>
              <tr>
                <th>Panel</th>
                <td>
                  {[
                    `K${String(catalog.panel.index).padStart(2, "0")}`,
                    catalog.panel.type,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                </td>
              </tr>
              {catalog.chart.classification && (
                <tr>
                  <th>Type</th>
                  <td>{catalog.chart.classification}</td>
                </tr>
              )}
              {catalog.chart.edition && (
                <tr>
                  <th>Edition</th>
                  <td>{catalog.chart.edition}</td>
                </tr>
              )}
              {catalog.chart.noticeToMariners && (
                <tr>
                  <th>Notice to Mariners</th>
                  <td>{catalog.chart.noticeToMariners}</td>
                </tr>
              )}
            </>
          )}
          <tr>
            <th>File</th>
            <td>{chart.fileName}</td>
          </tr>
          <tr>
            <th>Size</th>
            <td>{(chart.sizeBytes / 1024).toFixed(1)} KB</td>
          </tr>
          <tr>
            <th>Format</th>
            <td>
              {chart.format === "kap" ? "BSB/KAP raster chart" : "Unknown"}
            </td>
          </tr>
          {kap?.width && (
            <tr>
              <th>Raster</th>
              <td>
                {kap.width} × {kap.height} px, {kap.palette.size} colours
              </td>
            </tr>
          )}
          {kap?.scale && (
            <tr>
              <th>Scale</th>
              <td>1:{kap.scale.toLocaleString()}</td>
            </tr>
          )}
          {kap?.projection && (
            <tr>
              <th>Projection</th>
              <td>{kap.projection}</td>
            </tr>
          )}
          {kap?.datum && (
            <tr>
              <th>Datum</th>
              <td>{kap.datum}</td>
            </tr>
          )}
          {kap?.depthUnits && (
            <tr>
              <th>Depths</th>
              <td>{kap.depthUnits}</td>
            </tr>
          )}
          {kap && (
            <tr>
              <th>Reference points</th>
              <td>{kap.refs.length}</td>
            </tr>
          )}
          {kap && (
            <tr>
              <th>Border points</th>
              <td>{kap.border.length}</td>
            </tr>
          )}
          {decodeMs !== undefined && (
            <tr>
              <th>Decoded in</th>
              <td>{Math.round(decodeMs)} ms</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
