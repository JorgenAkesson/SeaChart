import { useEffect, useRef, useState } from 'react';
import { ChartView, type ChartViewHandle } from './components/ChartView';
import { SideMenu } from './components/SideMenu';
import { chartTitle, loadLocalChartFile, matchCatalogs, type ChartFile } from './chart/chartFile';
import { isGeoreferenced, type LayerSpec } from './chart/ChartLayer';
import { loadSavedLayers, saveLayers, loadZoomVisibility, saveZoomVisibility, loadWaypoints, loadRoutes, saveWaypointRoutes } from './chart/chartStorage';
import { WAYPOINT_ARRIVAL_NM, type PositionMode } from './chart/position';
import { chartHasValidScale, DEFAULT_ZOOM_VISIBILITY, type ZoomVisibilitySettings } from './chart/zoomVisibility';
import { ZoomVisibilityDialog } from './components/ZoomVisibilityDialog';
import { HelpDialog } from './components/HelpDialog';
import { WaypointsDialog } from './components/WaypointsDialog';
import { putWaypoint, type Waypoint, type WaypointPosition, type WaypointStore } from './chart/waypoints';
import { advanceRouteNavigation, formatRouteLength, putRoute, reconcileRouteNavigation, removeMissingRouteWaypoints, validateRouteWaypoints, type NavigationSelection, type Route, type RouteStore } from './chart/routes';
import { RouteEditor, type RouteDraft } from './components/RouteEditor';
import { TrackSettings } from './components/TrackSettings';
import { useMovementTracks } from './components/useMovementTracks';
import { Capacitor } from '@capacitor/core';
import { buildChartFolderTree, folderEntriesToFiles, selectAndroidChartFolder, type ChartFolderNode, type FolderEntry } from './chart/chartFolder';
import { ChartPickerDialog } from './components/ChartPickerDialog';
import { DEFAULT_AIS_SETTINGS, hasFreshAisPosition, loadAisSettings, saveAisSettings, type AisSettings } from './chart/ais';
import { useAisConnection } from './components/useAisConnection';
import { AisSettingsDialog } from './components/AisSettingsDialog';
import type { AisBounds } from './chart/openWaters';
import { ImageChartDialog } from './components/ImageChartDialog';

let nextLayerId = 1;

type ChartSelection =
  | { kind: 'android'; root: ChartFolderNode; files: FolderEntry[] }
  | { kind: 'browser'; root: ChartFolderNode; files: File[] };

/**
 * Adds charts to the layer stack (bottom to top). .BSB catalogs are linked to their KAP panels.
 * Charts are inserted by scale so that more detailed charts lie on top of overview charts.
 * Returns the new stack and any rejection messages.
 */
function addCharts(layers: LayerSpec[], files: ChartFile[]): { layers: LayerSpec[]; messages: string[] } {
  const matched = matchCatalogs(files, layers.map((l) => l.chart));
  const next = layers.map((l) => ({ ...l, chart: matched.updated.get(l.chart) ?? l.chart }));
  const messages = [...matched.messages];
  for (const chart of matched.charts) {
    const name = chart.fileName;
    if (chart.format !== 'kap' || !chart.kap?.width || !chart.kap.height) {
      messages.push(`${name}: unsupported file format. Only BSB/KAP charts (.kap, .bsb) can be shown.`);
      continue;
    }
    const duplicate = next.findIndex((l) => l.chart.fileName === name && l.chart.sizeBytes === chart.sizeBytes);
    if (duplicate >= 0) {
      // Re-opening a panel together with its .BSB just adds the catalog info.
      const existing = next[duplicate];
      next[duplicate] = {
        ...existing,
        chart: {
          ...existing.chart,
          relativePath: existing.chart.relativePath ?? chart.relativePath,
          catalog: chart.catalog ?? existing.chart.catalog,
        },
      };
      if (!chart.catalog) messages.push(`${name} is already loaded.`);
      continue;
    }
    const geo = isGeoreferenced(chart);
    if (next.length && isGeoreferenced(next[0].chart) !== geo) {
      messages.push(
        geo
          ? `${name} can't be combined with the loaded chart, which has no reference points. Close it first.`
          : `${name} has no reference points (REF), so it can't be placed on top of the other charts.`,
      );
      continue;
    }
    const scale = chart.kap.scale ?? 0;
    let index = next.findIndex((l) => (l.chart.kap?.scale ?? 0) < scale);
    if (index < 0) index = next.length;
    next.splice(index, 0, { id: String(nextLayerId++), chart, visible: true });
  }
  return { layers: next, messages };
}

export default function App() {
  const [aisConfig, setAisConfig] = useState<{ settings: AisSettings; error?: string }>(() => {
    try { return { settings: loadAisSettings() }; }
    catch (e) { return { settings: DEFAULT_AIS_SETTINGS, error: `Cannot restore AIS settings: ${e instanceof Error ? e.message : String(e)}. AIS is disabled.` }; }
  });
  const [aisBounds, setAisBounds] = useState<AisBounds>();
  const ais = useAisConnection(aisConfig.settings, aisBounds);
  const updateAisBounds = (bounds: AisBounds | undefined) => setAisBounds(current =>
    current === bounds || (current && bounds && current.every((value, index) => value === bounds[index])) ? current : bounds);
  const [aisSettingsOpen, setAisSettingsOpen] = useState(false);
  const movement = useMovementTracks();
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [imageChartOpen, setImageChartOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [layers, setLayers] = useState<LayerSpec[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState(false);
  const [storageError, setStorageError] = useState<string>();
  const [gpsSetting, setGpsSetting] = useState<{ enabled: boolean; error?: string }>(() => {
    try {
      const saved = localStorage.getItem('seachart.gpsEnabled');
      if (saved !== null && saved !== 'true' && saved !== 'false') throw new Error('Saved setting is invalid.');
      return { enabled: saved !== 'false' };
    } catch (e) {
      return { enabled: true, error: `Cannot restore GPS setting: ${e instanceof Error ? e.message : String(e)}. GPS is enabled by default.` };
    }
  });
  const [demoActive, setDemoActive] = useState(false);
  const [positionView, setPositionView] = useState<{ followGps: boolean; headsUp: boolean; error?: string }>(() => {
    try {
      const saved = localStorage.getItem('seachart.positionView');
      if (saved === null) return { followGps: false, headsUp: false };
      const value: unknown = JSON.parse(saved);
      if (!value || typeof value !== 'object' ||
        !('followGps' in value) || typeof value.followGps !== 'boolean' ||
        !('headsUp' in value) || typeof value.headsUp !== 'boolean') throw new Error('Saved setting is invalid.');
      return { followGps: value.followGps, headsUp: value.headsUp };
    } catch (e) {
      return { followGps: false, headsUp: false, error: `Cannot restore GPS view settings: ${e instanceof Error ? e.message : String(e)}. Automatic centering and heads up are disabled by default.` };
    }
  });
  const changePositionView = (key: 'followGps' | 'headsUp', enabled: boolean) => {
    const next = { followGps: positionView.followGps, headsUp: positionView.headsUp, [key]: enabled };
    try {
      localStorage.setItem('seachart.positionView', JSON.stringify(next));
      setPositionView(next);
      return true;
    } catch (e) {
      setPositionView((current) => ({ ...current, error: `Cannot save GPS view settings: ${e instanceof Error ? e.message : String(e)}. The setting was not changed.` }));
      return false;
    }
  };
  const [gpsDisplay, setGpsDisplay] = useState<{ showPosition: boolean; showMotion: boolean; error?: string }>(() => {
    try {
      const saved = localStorage.getItem('seachart.gpsDisplay');
      if (saved === null) return { showPosition: true, showMotion: true };
      const value: unknown = JSON.parse(saved);
      if (!value || typeof value !== 'object' ||
        !('showPosition' in value) || typeof value.showPosition !== 'boolean' ||
        !('showMotion' in value) || typeof value.showMotion !== 'boolean') throw new Error('Saved setting is invalid.');
      return { showPosition: value.showPosition, showMotion: value.showMotion };
    } catch (e) {
      return { showPosition: true, showMotion: true, error: `Cannot restore GPS display settings: ${e instanceof Error ? e.message : String(e)}. Both readouts are shown by default.` };
    }
  });
  const changeGpsDisplay = (key: 'showPosition' | 'showMotion', show: boolean) => {
    const next = { showPosition: gpsDisplay.showPosition, showMotion: gpsDisplay.showMotion, [key]: show };
    try {
      localStorage.setItem('seachart.gpsDisplay', JSON.stringify(next));
      setGpsDisplay(next);
    } catch (e) {
      setGpsDisplay((current) => ({ ...current, error: `Cannot save GPS display settings: ${e instanceof Error ? e.message : String(e)}. The setting was not changed.` }));
    }
  };
  const positionMode: PositionMode = demoActive ? 'demo' : gpsSetting.enabled ? 'device' : 'off';
  const [zoomVisibility, setZoomVisibility] = useState<ZoomVisibilitySettings>(DEFAULT_ZOOM_VISIBILITY);
  const [zoomSettingsReady, setZoomSettingsReady] = useState(false);
  const [zoomSettingsError, setZoomSettingsError] = useState<string>();
  const [zoomSettingsOpen, setZoomSettingsOpen] = useState(false);
  const [zoomPanel, setZoomPanel] = useState<{ show: boolean; error?: string }>(() => {
    try {
      const saved = localStorage.getItem('seachart.showZoomPanel');
      if (saved !== null && saved !== 'true' && saved !== 'false') {
        throw new Error('Saved setting is invalid.');
      }
      return { show: saved !== 'false' };
    } catch (e) {
      return { show: true, error: `Cannot restore zoom debug panel setting: ${e instanceof Error ? e.message : String(e)}. The panel is shown by default.` };
    }
  });
  const [waypoints, setWaypoints] = useState<WaypointStore>({ nextNumber: 1, points: [] });
  const [waypointsReady, setWaypointsReady] = useState(false);
  const [waypointsError, setWaypointsError] = useState<string>();
  const [routes, setRoutes] = useState<RouteStore>({ nextId: 1, routes: [] });
  const [routeDraft, setRouteDraft] = useState<RouteDraft>();
  const [routeEditorVisible, setRouteEditorVisible] = useState(true);
  const [routeCompletion, setRouteCompletion] = useState<string>();
  const [navigationSelection, setNavigationSelection] = useState<NavigationSelection>();
  const [mapViewError, setMapViewError] = useState<string>();
  const [waypointsDialog, setWaypointsDialog] = useState<{ position: WaypointPosition; addToRoute?: boolean } | { point: Waypoint } | null>(null);
  const [chartSelection, setChartSelection] = useState<ChartSelection>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const chartViewRef = useRef<ChartViewHandle>(null);
  /** Latest layer stack, for async handlers (downloads) that finish after other changes. */
  const layersRef = useRef(layers);
  const restoredLayersRef = useRef<LayerSpec[] | undefined>(undefined);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const chartImports = useRef(new Set<AbortController>());
  const waypointsRef = useRef(waypoints);
  const routesRef = useRef(routes);
  const waypointWriting = useRef(false);
  const navigationRef = useRef<NavigationSelection>(undefined);

  const selectNavigation = (selection: NavigationSelection | undefined) => {
    navigationRef.current = selection;
    setNavigationSelection(selection);
    if (selection) setRouteCompletion(undefined);
  };

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadWaypoints(), loadRoutes()]).then(([saved, savedRoutes]) => {
      if (cancelled) return;
      validateRouteWaypoints(savedRoutes, saved.points);
      waypointsRef.current = saved;
      routesRef.current = savedRoutes;
      setWaypoints(saved);
      setRoutes(savedRoutes);
      setWaypointsReady(true);
    }).catch((e: unknown) => {
      if (!cancelled) setWaypointsError(`Cannot restore waypoints and routes: ${e instanceof Error ? e.message : String(e)}. Waypoint and route changes are disabled.`);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadZoomVisibility().then(({ settings, migrated }) => {
      if (cancelled) return;
      setZoomVisibility(settings);
      setZoomSettingsReady(true);
      if (migrated) {
        setNotices((current) => [...current, 'Chart visibility now uses chart scale. Previous name-based or multiplier limits were replaced with scale-based defaults; the enabled setting was preserved.']);
        void saveZoomVisibility(settings).catch((e: unknown) => {
          if (!cancelled) setZoomSettingsError(`Cannot save migrated NM settings: ${e instanceof Error ? e.message : String(e)}.`);
        });
      }
    }).catch((e: unknown) => {
      if (cancelled) return;
      setZoomSettingsError(`Cannot restore zoom settings: ${e instanceof Error ? e.message : String(e)}. Using default rules.`);
      setZoomSettingsReady(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let migrated = false;
    void loadSavedLayers(() => { migrated = true; }).then((saved) => {
      if (cancelled) return;
      const restored = saved.map((layer) => ({ ...layer, id: String(nextLayerId++) }));
      layersRef.current = restored;
      restoredLayersRef.current = migrated ? undefined : restored;
      setLayers(restored);
      setStorageAvailable(true);
      setStorageReady(true);
    }).catch((e: unknown) => {
      if (cancelled) return;
      setStorageError(`Cannot restore saved charts: ${e instanceof Error ? e.message : String(e)}. Changes will not be saved.`);
      setStorageReady(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!storageReady || !storageAvailable) return;
    if (layers === restoredLayersRef.current) {
      restoredLayersRef.current = undefined;
      return;
    }
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        await saveLayers(layers);
        setStorageError(undefined);
      } catch (e) {
        setStorageError(`Cannot save charts: ${e instanceof Error ? e.message : String(e)}. They may not be restored next time.`);
      }
    });
  }, [layers, storageReady, storageAvailable]);

  useEffect(() => {
    if (!notices.length) return;
    const timer = setTimeout(() => setNotices([]), 6000);
    return () => clearTimeout(timer);
  }, [notices]);

  const add = (charts: ChartFile[]) => {
    const result = addCharts(layersRef.current, charts);
    layersRef.current = result.layers;
    setLayers(result.layers);
    setNotices(result.messages);
  };

  const updateLayers = (next: LayerSpec[]) => {
    layersRef.current = next;
    setLayers(next);
  };

  const importCharts = async (selectFiles: (signal: AbortSignal) => Promise<{ file: File; relativePath?: string }[] | null>) => {
    const controller = new AbortController();
    chartImports.current.add(controller);
    try {
      const files = await selectFiles(controller.signal);
      controller.signal.throwIfAborted();
      if (files === null) return;
      if (!files.length) {
        setNotices(['The selected folder contains no files.']);
        return;
      }
      const charts: ChartFile[] = [];
      for (const { file, relativePath } of files) {
        controller.signal.throwIfAborted();
        charts.push(await loadLocalChartFile(file, relativePath));
      }
      controller.signal.throwIfAborted();
      add(charts);
    } catch (e) {
      if (!controller.signal.aborted) setNotices([`Cannot open chart files: ${e instanceof Error ? e.message : String(e)}`]);
    } finally {
      chartImports.current.delete(controller);
    }
  };

  const handleLayerError = (id: string, message: string) => {
    const layer = layersRef.current.find((l) => l.id === id);
    setNotices((n) => [...n, `Cannot show ${layer ? chartTitle(layer.chart) : 'chart'}: ${message} The chart was kept; reload the app to retry.`]);
  };

  const editWaypoint = (number: number) => {
    if (waypointWriting.current) {
      setNotices((current) => [...current, 'A waypoint change is still being saved. Please try again.']);
      return;
    }
    const point = waypointsRef.current.points.find((item) => item.number === number);
    if (!point) {
      setNotices((current) => [...current, 'This waypoint no longer exists.']);
      return;
    }
    setWaypointsDialog({ point });
  };

  const persistWaypointRoutes = async (next: WaypointStore, nextRoutes: RouteStore) => {
    if (!waypointsReady) throw new Error('Waypoint and route storage is unavailable or still loading.');
    if (waypointWriting.current) throw new Error('Another waypoint or route change is still being saved.');
    waypointWriting.current = true;
    try {
      await saveWaypointRoutes(next, nextRoutes);
      const previousRoutes = routesRef.current;
      waypointsRef.current = next;
      routesRef.current = nextRoutes;
      setWaypoints(next);
      setRoutes(nextRoutes);
      setRouteDraft((draft) => draft ? {
        ...draft, waypointNumbers: draft.waypointNumbers.filter((number) => next.points.some((point) => point.number === number)),
      } : undefined);
      const current = navigationRef.current;
      if (current?.kind === 'route') {
        const previous = previousRoutes.routes.find((route) => route.id === current.routeId);
        const updated = nextRoutes.routes.find((route) => route.id === current.routeId);
        const reconciled = previous ? reconcileRouteNavigation(current, previous, updated) : undefined;
        if (reconciled !== current) {
          selectNavigation(reconciled);
          setNotices((items) => [...items, reconciled
            ? 'The current route waypoint was removed. Continuing to the next remaining waypoint.'
            : 'Route navigation stopped: the route was deleted or there is no next waypoint.']);
        }
      } else if (current && !next.points.some((point) => point.number === current.number)) {
        selectNavigation(undefined);
        setNotices((current) => [...current, 'Navigation stopped: the target waypoint was deleted.']);
      }
    } finally {
      waypointWriting.current = false;
    }
  };

  const persistWaypoints = (next: WaypointStore) =>
    persistWaypointRoutes(next, removeMissingRouteWaypoints(routesRef.current, next.points));

  const changeRouteDraft = (draft: RouteDraft | undefined) => {
    if (waypointWriting.current) {
      setNotices((current) => [...current, 'A waypoint or route change is still being saved. Please try again.']);
      return;
    }
    setRouteDraft(draft);
  };

  const editRoute = (route: Route) => {
    if (routeDraft && routeDraft.id !== route.id) {
      setNotices((current) => [...current, 'Save or cancel the current route draft before editing another route.']);
      return;
    }
    if (!routeDraft) changeRouteDraft({ ...route, waypointNumbers: [...route.waypointNumbers] });
    setRouteEditorVisible(true);
    setMenuOpen(false);
  };

  const subtitle = layers.length === 1 ? chartTitle(layers[0].chart) : layers.length > 1 ? `${layers.length} charts` : '';
  const navigationTarget = waypoints.points.find((point) => point.number === navigationSelection?.number);
  const activeRoute = navigationSelection?.kind === 'route'
    ? routes.routes.find((route) => route.id === navigationSelection.routeId) : undefined;

  return (
    <div className="app">
      <header className="top-bar">
        <button className="icon-button" aria-label="Open menu" aria-controls="main-menu" aria-expanded={menuOpen} disabled={!storageReady || !zoomSettingsReady} onClick={() => setMenuOpen(true)}>
          ☰
        </button>
        <h1>SeaChart</h1>
        {subtitle && <span className="top-bar-subtitle">{subtitle}</span>}
        <button ref={settingsButtonRef} className="icon-button settings-button" aria-label="Open settings" aria-controls="settings-menu" aria-expanded={settingsOpen} disabled={!storageReady || !zoomSettingsReady} onClick={() => setSettingsOpen(true)}>
          <span aria-hidden="true">⚙</span>
        </button>
      </header>

      <main className="content">
        {routeDraft && routeEditorVisible && (
          <RouteEditor draft={routeDraft} waypoints={waypoints.points} onChange={changeRouteDraft}
            onHide={() => setRouteEditorVisible(false)}
            onCancel={() => changeRouteDraft(undefined)}
            onSave={async (start = false) => {
              if (start && routeDraft.waypointNumbers.length === 0) throw new Error('Add a waypoint to the route before starting.');
              const routeId = routeDraft.id ?? routesRef.current.nextId;
              const next = putRoute(routesRef.current, routeDraft, waypointsRef.current.points, routeDraft.id);
              await persistWaypointRoutes(waypointsRef.current, next);
              if (start) selectNavigation({ kind: 'route', routeId, number: routeDraft.waypointNumbers[0] });
              setRouteDraft(undefined);
            }} />
        )}
        <div className="map-content">
        {routeDraft && !routeEditorVisible && (
          <button type="button" autoFocus className="route-editor-toggle" onClick={() => setRouteEditorVisible(true)}>Show route editor</button>
        )}
        {storageReady && zoomSettingsReady ? (
          <ChartView ref={chartViewRef} layers={layers} onLayersChange={updateLayers} onLayerError={handleLayerError}
            aisTargets={ais.targets}
            onlineAisStatus={aisConfig.settings.enabled && aisConfig.settings.source === 'openwaters' ? ais.status : undefined}
            onAisBounds={updateAisBounds}
            positionMode={positionMode} zoomVisibility={zoomVisibility}
            followGps={positionView.followGps} headsUp={positionView.headsUp}
            onDisableHeadsUp={() => changePositionView('headsUp', false)}
            showGpsPosition={gpsDisplay.showPosition} showGpsMotion={gpsDisplay.showMotion}
            showZoomPanel={zoomPanel.show}
            onMapViewError={setMapViewError}
            navigationTarget={navigationTarget}
            routeProgress={activeRoute && navigationSelection
              ? `${activeRoute.name} (${formatRouteLength(activeRoute.waypointNumbers, waypoints.points)}): waypoint ${activeRoute.waypointNumbers.indexOf(navigationSelection.number) + 1} of ${activeRoute.waypointNumbers.length}` : undefined}
            routeEditing={!!routeDraft}
            tracks={movement.tracks}
            movementRecording={movement.enabled}
            onTrackPosition={movement.recordPosition}
            onMoveWaypoint={async (number, position) => {
              const current = waypointsRef.current;
              const point = current.points.find((item) => item.number === number);
              if (!point) throw new Error('This waypoint no longer exists.');
              await persistWaypoints(putWaypoint(current, { ...point, ...position }, number));
            }}
            routeWaypointNumbers={routeDraft?.waypointNumbers ?? activeRoute?.waypointNumbers}
            activeRouteWaypointNumbers={activeRoute?.waypointNumbers}
            routesReady={waypointsReady}
            onCreateRoute={() => {
              changeRouteDraft({ name: `Route ${routesRef.current.nextId}`, waypointNumbers: [] });
              setRouteEditorVisible(true);
            }}
            onStopNavigation={() => selectNavigation(undefined)}
            onEditActiveRoute={activeRoute ? () => editRoute(activeRoute) : undefined}
            onArrive={(point, fix) => {
              if (navigationRef.current !== navigationSelection) return;
              const current = navigationRef.current;
              if (!current || current.number !== point.number) return;
              const warning = fix.accuracy > WAYPOINT_ARRIVAL_NM * 1852
                ? ` GPS accuracy ±${Math.ceil(fix.accuracy)} m exceeds the arrival radius; arrival is uncertain.` : '';
              if (current.kind === 'route') {
                const route = routesRef.current.routes.find((item) => item.id === current.routeId);
                if (!route) return;
                const next = advanceRouteNavigation(current, route, fix.timestamp);
                if (next === current) return;
                selectNavigation(next);
                if (next) {
                  setNotices((items) => [...items, `Reported arrival at waypoint ${point.number}. Continuing along ${route.name}.${warning}`]);
                } else {
                  setRouteCompletion(`Route completed: ${route.name}. Reported arrival at final waypoint ${point.number} (${point.name}).${warning}`);
                }
              } else {
                selectNavigation(undefined);
                setNotices((items) => [...items, `Reported arrival at waypoint ${point.number} (${point.name}). Navigation stopped.${warning}`]);
              }
            }}
            waypoints={waypoints.points} onEditWaypoint={(number) => {
              if (routeDraft) {
                changeRouteDraft({ ...routeDraft, waypointNumbers: routeDraft.waypointNumbers.includes(number)
                  ? routeDraft.waypointNumbers.filter((item) => item !== number) : [...routeDraft.waypointNumbers, number] });
              } else editWaypoint(number);
            }} onAddWaypoint={(position) => {
              setWaypointsDialog({ position, addToRoute: !!routeDraft });
            }} />
        ) : (
          <div className="chart-view"><div className="chart-overlay">Restoring charts…</div></div>
        )}
        {routeCompletion && (
          <div className="route-completion" role="status">
            <p>{routeCompletion}</p>
            <button type="button" onClick={() => setRouteCompletion(undefined)}>Dismiss route completion</button>
          </div>
        )}
        {notices.length > 0 && (
          <div className="toast" role="alert" onClick={() => setNotices([])}>
            {notices.map((n, i) => (
              <div key={i}>{n}</div>
            ))}
          </div>
        )}
        {(storageError || zoomSettingsError || waypointsError || mapViewError || zoomPanel.error || gpsSetting.error || positionView.error || gpsDisplay.error || movement.error) && (
          <div className="storage-error" role="alert">
            {storageError && <div>{storageError}</div>}
            {zoomSettingsError && <div>{zoomSettingsError}</div>}
            {waypointsError && <div>{waypointsError}</div>}
            {mapViewError && <div>{mapViewError}</div>}
            {zoomPanel.error && <div>{zoomPanel.error}</div>}
            {gpsSetting.error && <div>{gpsSetting.error}</div>}
            {positionView.error && <div>{positionView.error}</div>}
            {gpsDisplay.error && <div>{gpsDisplay.error}</div>}
            {movement.error && <div>{movement.error}</div>}
          </div>
        )}
        </div>
      </main>

      <SideMenu
        open={menuOpen}
        onConvertImage={Capacitor.isNativePlatform() ? undefined : () => { setSettingsOpen(false); setImageChartOpen(true); }}
        onAisSettings={() => { setSettingsOpen(false); setAisSettingsOpen(true); }}
        settingsOpen={settingsOpen}
        onCloseSettings={() => setSettingsOpen(false)}
        onOpenHelp={() => {
          setSettingsOpen(false);
          setHelpOpen(true);
        }}
        gpsEnabled={gpsSetting.enabled}
        gpsError={gpsSetting.error}
        followGps={positionView.followGps}
        headsUp={positionView.headsUp}
        positionViewError={positionView.error}
        onFollowGpsChange={(enabled) => changePositionView('followGps', enabled)}
        onHeadsUpChange={(enabled) => changePositionView('headsUp', enabled)}
        showGpsPosition={gpsDisplay.showPosition}
        showGpsMotion={gpsDisplay.showMotion}
        gpsDisplayError={gpsDisplay.error}
        onShowGpsPositionChange={(show) => changeGpsDisplay('showPosition', show)}
        onShowGpsMotionChange={(show) => changeGpsDisplay('showMotion', show)}
        onGpsEnabledChange={(enabled) => {
          try {
            localStorage.setItem('seachart.gpsEnabled', String(enabled));
            setGpsSetting({ enabled });
          } catch (e) {
            setGpsSetting((current) => ({ ...current, error: `Cannot save GPS setting: ${e instanceof Error ? e.message : String(e)}. The setting was not changed.` }));
          }
        }}
        movementTrackSettings={<TrackSettings enabled={movement.enabled} ready={movement.ready}
          count={movement.tracks.length} error={movement.error} onChange={movement.changeEnabled} onRemoveAll={movement.removeAll} />}
        routesReady={waypointsReady}
        routes={routes.routes}
        activeRouteId={activeRoute?.id}
        editingRoute={!!routeDraft}
        onStartRoute={(route) => {
          const current = routesRef.current.routes.find((item) => item.id === route.id);
          const number = current?.waypointNumbers[0];
          if (number === undefined) {
            setNotices((items) => [...items, 'Add a waypoint to the route before starting.']);
            return;
          }
          selectNavigation({ kind: 'route', routeId: route.id, number });
          setMenuOpen(false);
        }}
        onEditRoute={editRoute}
        onDeleteRoute={async (id) => {
          const current = routesRef.current;
          await persistWaypointRoutes(waypointsRef.current, { ...current, routes: current.routes.filter((route) => route.id !== id) });
        }}
        showZoomPanel={zoomPanel.show}
        zoomPanelError={zoomPanel.error}
        onShowZoomPanelChange={(show) => {
          try {
            localStorage.setItem('seachart.showZoomPanel', String(show));
            setZoomPanel({ show });
          } catch (e) {
            setZoomPanel((current) => ({ ...current, error: `Cannot save zoom debug panel setting: ${e instanceof Error ? e.message : String(e)}. The setting was not changed.` }));
          }
        }}
        waypointsReady={waypointsReady}
        waypoints={waypoints.points}
        navigationNumber={navigationSelection?.number}
        onFindWaypoint={(point) => {
          if (!chartViewRef.current) return 'The map is not ready to find a waypoint.';
          const error = chartViewRef.current.centerWaypoint(point);
          if (!error) setMenuOpen(false);
          return error;
        }}
        onNavigateWaypoint={(point) => {
          selectNavigation({ kind: 'waypoint', number: point.number });
          setMenuOpen(false);
        }}
        onEditWaypoint={(point) => editWaypoint(point.number)}
        onDeleteWaypoints={async (numbers) => {
          const current = waypointsRef.current;
          await persistWaypoints({ ...current, points: current.points.filter((point) => !numbers.includes(point.number)) });
        }}
        onZoomSettings={() => {
          setSettingsOpen(false);
          setZoomSettingsOpen(true);
        }}
        charts={[...layers].reverse().map((layer) => ({
          id: layer.id, title: chartTitle(layer.chart), visible: layer.visible,
          relativePath: layer.chart.relativePath,
          missingScale: !chartHasValidScale(layer.chart),
        }))}
        onSetChartEnabled={(id, enabled) => updateLayers(layersRef.current.map((layer) =>
          layer.id === id ? { ...layer, visible: enabled } : layer))}
        onRemoveCharts={(ids) => {
          const removed = new Set(ids);
          const next = layersRef.current.filter((layer) => !removed.has(layer.id));
          if (!next.length && chartImports.current.size) {
            for (const controller of chartImports.current) controller.abort();
            setNotices(['Chart imports canceled because all charts were removed.']);
          }
          updateLayers(next);
        }}
        demoActive={demoActive}
        onDemoActiveChange={setDemoActive}
        onClose={() => setMenuOpen(false)}
        onOpenLocal={() => {
          if (!storageReady) {
            setNotices(['Saved charts are still loading. Please wait before importing charts.']);
            return;
          }
          setSettingsOpen(false);
          if (Capacitor.getPlatform() === 'android') {
            const controller = new AbortController();
            chartImports.current.add(controller);
            void (async () => {
              try {
                const folder = await selectAndroidChartFolder(controller.signal);
                if (folder) setChartSelection({
                  kind: 'android',
                  root: buildChartFolderTree(folder.rootName, folder.folders, folder.files),
                  files: folder.files,
                });
                else settingsButtonRef.current?.focus();
              } catch (e) {
                if (!controller.signal.aborted) setNotices([`Cannot open chart folder: ${e instanceof Error ? e.message : String(e)}`]);
              } finally {
                chartImports.current.delete(controller);
              }
            })();
          } else if (folderInputRef.current && 'webkitdirectory' in folderInputRef.current) {
            folderInputRef.current.click();
          } else {
            setNotices(['Folder selection is not supported on this device. Select chart files instead.']);
            fileInputRef.current?.click();
          }
        }}
      />

      {(aisConfig.settings.enabled || aisConfig.error) &&
        (aisConfig.settings.source !== 'openwaters' || aisConfig.error || ais.error) && <div className="ais-connection-status">
        {aisConfig.settings.source !== 'openwaters' && <div role="status">{ais.status} ({ais.targets.filter(target => hasFreshAisPosition(target)).length} boats)</div>}
        {(aisConfig.error || ais.error) && <div role="alert">{aisConfig.error || ais.error}</div>}
      </div>}
      {imageChartOpen && <ImageChartDialog onClose={() => {
        setImageChartOpen(false);
        settingsButtonRef.current?.focus();
      }} />}
      {aisSettingsOpen && <AisSettingsDialog settings={aisConfig.settings} status={ais.status} error={aisConfig.error || ais.error}
        diagnostics={ais.diagnostics} boatCount={ais.targets.filter(target => hasFreshAisPosition(target)).length}
        onCancel={() => { setAisSettingsOpen(false); settingsButtonRef.current?.focus(); }}
        onSave={(settings) => {
          saveAisSettings(settings);
          setAisConfig({ settings });
          setAisSettingsOpen(false);
          settingsButtonRef.current?.focus();
        }} />}

      {waypointsDialog && (
        <WaypointsDialog store={waypoints}
          initialPosition={'position' in waypointsDialog ? waypointsDialog.position : undefined}
          initialWaypoint={'point' in waypointsDialog ? waypointsDialog.point : undefined}
          saveAvailable={waypointsReady}
          addToRoute={'addToRoute' in waypointsDialog && waypointsDialog.addToRoute}
          onNavigate={(number) => selectNavigation({ kind: 'waypoint', number })}
          onClose={() => setWaypointsDialog(null)}
          onSave={async (next) => {
            const added = next.points.filter((point) => !waypointsRef.current.points.some((item) => item.number === point.number));
            await persistWaypoints(next);
            if ('addToRoute' in waypointsDialog && waypointsDialog.addToRoute) {
              setRouteDraft((draft) => draft ? { ...draft, waypointNumbers: [...draft.waypointNumbers, ...added.map((point) => point.number)] } : draft);
            }
          }} />
      )}
      {zoomSettingsOpen && (
        <ZoomVisibilityDialog
          settings={zoomVisibility}
          onCancel={() => setZoomSettingsOpen(false)}
          onSave={async (settings) => {
            await saveZoomVisibility(settings);
            setZoomVisibility(settings);
            setZoomSettingsError(undefined);
            setZoomSettingsOpen(false);
          }}
        />
      )}
      {helpOpen && <HelpDialog onClose={() => {
        setHelpOpen(false);
        settingsButtonRef.current?.focus();
      }} />}

      {chartSelection && <ChartPickerDialog root={chartSelection.root}
        onCancel={() => {
          setChartSelection(undefined);
          settingsButtonRef.current?.focus();
        }}
        onOpen={(indexes) => {
          const selection = chartSelection;
          setChartSelection(undefined);
          settingsButtonRef.current?.focus();
          indexes.sort((a, b) => a - b);
          if (selection.kind === 'android') {
            void importCharts((signal) => folderEntriesToFiles(indexes.map((index) => selection.files[index]), signal));
          } else {
            void importCharts(async () => indexes.map((index) => ({ file: selection.files[index] })));
          }
        }} />}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length) void importCharts(async () => files.map((file) => ({ file })));
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length) {
            try {
              const rootName = files[0].webkitRelativePath.split('/')[0];
              if (!rootName) throw new Error('The selected files do not include folder paths.');
              const entries = files.map((file) => ({ name: file.name, relativePath: file.webkitRelativePath }));
              setChartSelection({ kind: 'browser', root: buildChartFolderTree(rootName, [], entries), files });
            } catch (error) {
              setNotices([`Cannot open chart folder: ${error instanceof Error ? error.message : String(error)}`]);
            }
          } else {
            setNotices(['The selected folder contains no files.']);
          }
          e.target.value = '';
        }}
      />
    </div>
  );
}
