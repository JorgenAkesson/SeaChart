import { useEffect, useRef, useState } from 'react';
import { ChartView } from './components/ChartView';
import { DownloadDialog } from './components/DownloadDialog';
import { SideMenu } from './components/SideMenu';
import { chartDetailCode, chartTitle, downloadChartFiles, loadChartFile, matchCatalogs, type ChartFile } from './chart/chartFile';
import { isGeoreferenced, type LayerSpec } from './chart/ChartLayer';
import { loadSavedLayers, saveLayers, loadZoomVisibility, saveZoomVisibility } from './chart/chartStorage';
import type { PositionMode } from './chart/position';
import { DEFAULT_ZOOM_VISIBILITY, type ZoomVisibilitySettings } from './chart/zoomVisibility';
import { ZoomVisibilityDialog } from './components/ZoomVisibilityDialog';

let nextLayerId = 1;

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
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** Latest layer stack, for async handlers (downloads) that finish after other changes. */
  const layersRef = useRef(layers);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());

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

  const subtitle = layers.length === 1 ? chartTitle(layers[0].chart) : layers.length > 1 ? `${layers.length} charts` : '';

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
          <ChartView layers={layers} onLayersChange={updateLayers} onLayerError={handleLayerError}
            positionMode={positionMode} onPositionModeChange={setPositionMode} zoomVisibility={zoomVisibility} />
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
        {(storageError || zoomSettingsError) && (
          <div className="storage-error" role="alert">
            {storageError && <div>{storageError}</div>}
            {zoomSettingsError && <div>{zoomSettingsError}</div>}
          </div>
        )}
      </main>

      <SideMenu
        open={menuOpen}
        hasChart={layers.length > 0}
        onZoomSettings={() => {
          setMenuOpen(false);
          setZoomSettingsOpen(true);
        }}
        charts={[...layers].reverse().map((layer) => ({
          id: layer.id, title: chartTitle(layer.chart), visible: layer.visible, filterCode: chartDetailCode(layer.chart),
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
        onClear={() => {
          setMenuOpen(false);
          updateLayers([]);
        }}
      />

      {dialogOpen && (
        <DownloadDialog busy={busy} error={error} onCancel={() => setDialogOpen(false)} onDownload={handleDownload} />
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
