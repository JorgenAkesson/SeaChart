import { useEffect, useRef, useState } from 'react';
import { ChartView, type ChartViewHandle } from './components/ChartView';
import { DownloadDialog } from './components/DownloadDialog';
import { SideMenu } from './components/SideMenu';
import { chartTitle, downloadChartFiles, loadChartFile, matchCatalogs, type ChartFile } from './chart/chartFile';
import { isGeoreferenced, type LayerSpec } from './chart/ChartLayer';
import { loadSavedLayers, saveLayers, loadZoomVisibility, saveZoomVisibility, loadWaypoints, saveWaypoints } from './chart/chartStorage';
import { WAYPOINT_ARRIVAL_NM, type PositionMode } from './chart/position';
import { DEFAULT_ZOOM_VISIBILITY, type ZoomVisibilitySettings } from './chart/zoomVisibility';
import { ZoomVisibilityDialog } from './components/ZoomVisibilityDialog';
import { WaypointsDialog } from './components/WaypointsDialog';
import type { Waypoint, WaypointPosition, WaypointStore } from './chart/waypoints';

let nextLayerId = 1;
type NavigationSelection = { number: number };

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
      if (chart.catalog) next[duplicate] = { ...next[duplicate], chart: { ...next[duplicate].chart, catalog: chart.catalog } };
      else messages.push(`${name} is already loaded.`);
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
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [layers, setLayers] = useState<LayerSpec[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState(false);
  const [storageError, setStorageError] = useState<string>();
  const [positionMode, setPositionMode] = useState<PositionMode>('off');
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
  const [navigationSelection, setNavigationSelection] = useState<NavigationSelection>();
  const [mapViewError, setMapViewError] = useState<string>();
  const [waypointsDialog, setWaypointsDialog] = useState<{ position: WaypointPosition } | { point: Waypoint } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chartViewRef = useRef<ChartViewHandle>(null);
  /** Latest layer stack, for async handlers (downloads) that finish after other changes. */
  const layersRef = useRef(layers);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const waypointsRef = useRef(waypoints);
  const waypointWriting = useRef(false);
  const navigationRef = useRef<NavigationSelection>(undefined);

  const selectNavigation = (selection: NavigationSelection | undefined) => {
    navigationRef.current = selection;
    setNavigationSelection(selection);
  };

  useEffect(() => {
    let cancelled = false;
    void loadWaypoints().then((saved) => {
      if (cancelled) return;
      waypointsRef.current = saved;
      setWaypoints(saved);
      setWaypointsReady(true);
    }).catch((e: unknown) => {
      if (!cancelled) setWaypointsError(`Cannot restore waypoints: ${e instanceof Error ? e.message : String(e)}. Waypoint changes are disabled.`);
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
        setNotices((current) => [...current, 'Chart filtering now uses vertical NM: 1 character always, 2 at 30 NM, 3 at 15 NM, 4 at 5 NM or less. Previous multiplier limits were replaced.']);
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
    void loadSavedLayers().then((saved) => {
      if (cancelled) return;
      const restored = saved.map((layer) => ({ ...layer, id: String(nextLayerId++) }));
      layersRef.current = restored;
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

  const handleDownload = async (url: string) => {
    setBusy(true);
    setError(undefined);
    try {
      add(await downloadChartFiles(url));
      setDialogOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLocalFiles = async (files: File[]) => {
    try {
      add(await Promise.all(files.map(async (f) => loadChartFile(f.name, new Uint8Array(await f.arrayBuffer())))));
    } catch (e) {
      setNotices([`Cannot open chart files: ${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const handleLayerError = (id: string, message: string) => {
    const layer = layersRef.current.find((l) => l.id === id);
    updateLayers(layersRef.current.filter((l) => l.id !== id));
    setNotices((n) => [...n, `Cannot show ${layer ? chartTitle(layer.chart) : 'chart'}: ${message}`]);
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

  const persistWaypoints = async (next: WaypointStore) => {
    if (waypointWriting.current) throw new Error('Another waypoint change is still being saved.');
    waypointWriting.current = true;
    try {
      await saveWaypoints(next);
      waypointsRef.current = next;
      setWaypoints(next);
      const current = navigationRef.current;
      if (current && !next.points.some((point) => point.number === current.number)) {
        selectNavigation(undefined);
        setNotices((current) => [...current, 'Navigation stopped: the target waypoint was deleted.']);
      }
    } finally {
      waypointWriting.current = false;
    }
  };

  const subtitle = layers.length === 1 ? chartTitle(layers[0].chart) : layers.length > 1 ? `${layers.length} charts` : '';
  const navigationTarget = waypoints.points.find((point) => point.number === navigationSelection?.number);

  return (
    <div className="app">
      <header className="top-bar">
        <button className="icon-button" aria-label="Open menu" disabled={!storageReady || !zoomSettingsReady} onClick={() => setMenuOpen(true)}>
          ☰
        </button>
        <h1>SeaChart</h1>
        {subtitle && <span className="top-bar-subtitle">{subtitle}</span>}
      </header>

      <main className="content">
        {storageReady && zoomSettingsReady ? (
          <ChartView ref={chartViewRef} layers={layers} onLayersChange={updateLayers} onLayerError={handleLayerError}
            positionMode={positionMode} onPositionModeChange={setPositionMode} zoomVisibility={zoomVisibility}
            showZoomPanel={zoomPanel.show}
            onMapViewError={setMapViewError}
            navigationTarget={navigationTarget}
            onStopNavigation={() => selectNavigation(undefined)}
            onArrive={(point, accuracy) => {
              if (navigationRef.current !== navigationSelection) return;
              selectNavigation(undefined);
              const warning = accuracy > WAYPOINT_ARRIVAL_NM * 1852
                ? ` GPS accuracy ±${Math.ceil(accuracy)} m exceeds the arrival radius; arrival is uncertain.` : '';
              setNotices((current) => [...current, `Reported arrival at waypoint ${point.number} (${point.name}). Navigation stopped.${warning}`]);
            }}
            waypoints={waypoints.points} onEditWaypoint={editWaypoint} onAddWaypoint={(position) => {
              setWaypointsDialog({ position });
            }} />
        ) : (
          <div className="chart-view"><div className="chart-overlay">Restoring charts…</div></div>
        )}
        {notices.length > 0 && (
          <div className="toast" role="alert" onClick={() => setNotices([])}>
            {notices.map((n, i) => (
              <div key={i}>{n}</div>
            ))}
          </div>
        )}
        {(storageError || zoomSettingsError || waypointsError || mapViewError || zoomPanel.error) && (
          <div className="storage-error" role="alert">
            {storageError && <div>{storageError}</div>}
            {zoomSettingsError && <div>{zoomSettingsError}</div>}
            {waypointsError && <div>{waypointsError}</div>}
            {mapViewError && <div>{mapViewError}</div>}
            {zoomPanel.error && <div>{zoomPanel.error}</div>}
          </div>
        )}
      </main>

      <SideMenu
        open={menuOpen}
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
          selectNavigation({ number: point.number });
          setMenuOpen(false);
        }}
        onEditWaypoint={(point) => editWaypoint(point.number)}
        onDeleteWaypoints={async (numbers) => {
          const current = waypointsRef.current;
          await persistWaypoints({ ...current, points: current.points.filter((point) => !numbers.includes(point.number)) });
        }}
        onZoomSettings={() => {
          setMenuOpen(false);
          setZoomSettingsOpen(true);
        }}
        charts={[...layers].reverse().map((layer) => ({
          id: layer.id, title: chartTitle(layer.chart), visible: layer.visible,
        }))}
        onSetChartEnabled={(id, enabled) => updateLayers(layersRef.current.map((layer) =>
          layer.id === id ? { ...layer, visible: enabled } : layer))}
        onRemoveCharts={(ids) => updateLayers(layersRef.current.filter((layer) => !ids.includes(layer.id)))}
        demoActive={positionMode === 'demo'}
        onToggleDemo={() => {
          setMenuOpen(false);
          setPositionMode((mode) => mode === 'demo' ? 'off' : 'demo');
        }}
        onClose={() => setMenuOpen(false)}
        onDownload={() => {
          setMenuOpen(false);
          setError(undefined);
          setDialogOpen(true);
        }}
        onOpenLocal={() => {
          setMenuOpen(false);
          fileInputRef.current?.click();
        }}
      />

      {dialogOpen && (
        <DownloadDialog busy={busy} error={error} onCancel={() => setDialogOpen(false)} onDownload={handleDownload} />
      )}
      {waypointsDialog && (
        <WaypointsDialog store={waypoints}
          initialPosition={'position' in waypointsDialog ? waypointsDialog.position : undefined}
          initialWaypoint={'point' in waypointsDialog ? waypointsDialog.point : undefined}
          saveAvailable={waypointsReady}
          onNavigate={(number) => selectNavigation({ number })}
          onClose={() => setWaypointsDialog(null)}
          onSave={persistWaypoints} />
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

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length) void handleLocalFiles(files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
