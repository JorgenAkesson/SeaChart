import type { LayerSpec } from './ChartLayer';
import { DEFAULT_ZOOM_VISIBILITY, isZoomVisibilitySettings, migrateLegacyZoomVisibility, type ZoomVisibilitySettings } from './zoomVisibility';
import { isWaypointStore, type WaypointStore } from './waypoints';

const databaseName = 'seachart';
const storeName = 'session';
const layersKey = 'layers';
const zoomSettingsKey = 'zoomVisibility';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Chart storage is blocked by another open app window.'));
    };
    request.onerror = () => reject(request.error ?? new Error('Cannot open chart storage.'));
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

export async function loadSavedLayers(): Promise<LayerSpec[]> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).get(layersKey);
      transaction.oncomplete = () => {
        const value: unknown = request.result;
        if (value === undefined) resolve([]);
        else if (
          Array.isArray(value) &&
          value.every((layer) =>
            typeof layer?.id === 'string' &&
            typeof layer.visible === 'boolean' &&
            layer.chart?.format === 'kap' &&
            layer.chart.data instanceof Uint8Array &&
            layer.chart.kap?.palette instanceof Map,
          )
        ) resolve(value as LayerSpec[]);
        else reject(new Error('Saved chart data is invalid.'));
      };
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot read saved charts.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot read saved charts.'));
    });
  } finally {
    db.close();
  }
}

export async function saveLayers(layers: LayerSpec[]): Promise<void> {
  await saveSessionValue(layersKey, layers);
}

export async function loadZoomVisibility(): Promise<{ settings: ZoomVisibilitySettings; migrated: boolean }> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).get(zoomSettingsKey);
      transaction.oncomplete = () => {
        const saved: unknown = request.result;
        if (saved === undefined) resolve({ settings: { ...DEFAULT_ZOOM_VISIBILITY }, migrated: false });
        else if (isZoomVisibilitySettings(saved)) resolve({ settings: saved, migrated: false });
        else {
          const settings = migrateLegacyZoomVisibility(saved);
          if (settings) resolve({ settings, migrated: true });
          else reject(new Error('Saved chart visibility settings are invalid.'));
        }
      };
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot read zoom visibility settings.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot read zoom visibility settings.'));
    });
  } finally {
    db.close();
  }
}

export async function saveZoomVisibility(settings: ZoomVisibilitySettings): Promise<void> {
  if (!isZoomVisibilitySettings(settings)) throw new Error('NM limits must be positive and strictly decrease with prefix length; 1-character charts may be always allowed.');
  await saveSessionValue(zoomSettingsKey, settings);
}

export async function loadWaypoints(): Promise<WaypointStore> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).get('waypoints');
      transaction.oncomplete = () => {
        const value: unknown = request.result;
        if (value === undefined) resolve({ nextNumber: 1, points: [] });
        else if (isWaypointStore(value)) resolve(value);
        else reject(new Error('Saved waypoint data is invalid.'));
      };
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot read saved waypoints.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot read saved waypoints.'));
    });
  } finally {
    db.close();
  }
}

export async function saveWaypoints(store: WaypointStore): Promise<void> {
  if (!isWaypointStore(store)) throw new Error('Waypoint data is invalid.');
  await saveSessionValue('waypoints', store);
}

async function saveSessionValue(key: string, value: unknown): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot save app data.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot save app data.'));
    });
  } finally {
    db.close();
  }
}
