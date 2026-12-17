import type { LayerSpec } from './ChartLayer';
import { DEFAULT_ZOOM_VISIBILITY, isZoomVisibilitySettings, migrateLegacyZoomVisibility, type ZoomVisibilitySettings } from './zoomVisibility';
import { isWaypointStore, type WaypointStore } from './waypoints';
import { isRouteStore, validateRouteWaypoints, type RouteStore } from './routes';
import { isTrackPoint, restoreTracks, type MovementTrack, type TrackPoint } from './tracks';

const databaseName = 'seachart';
const storeName = 'session';
const layersKey = 'layers';
const zoomSettingsKey = 'zoomVisibility';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 2);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName);
      if (!request.result.objectStoreNames.contains('trackPoints')) {
        request.result.createObjectStore('trackPoints', { keyPath: ['trackId', 'timestamp'] });
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Chart storage is blocked by another open app window.'));
    };
    request.onerror = () => reject(request.error ?? new Error('Cannot open chart storage.'));
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

export async function loadMovementTracks(): Promise<MovementTrack[]> {
  const db = await openDatabase();
  try {
    const points = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = db.transaction('trackPoints', 'readonly');
      const request = transaction.objectStore('trackPoints').getAll();
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot read tracks.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot read tracks.'));
    });
    return restoreTracks(points);
  } finally {
    db.close();
  }
}

export async function saveTrackPoint(point: TrackPoint): Promise<void> {
  if (!isTrackPoint(point)) throw new Error('Track point is invalid.');
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('trackPoints', 'readwrite');
      transaction.objectStore('trackPoints').add(point);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot save track point.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot save track point.'));
    });
  } finally {
    db.close();
  }
}

export async function removeMovementTracks(): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('trackPoints', 'readwrite');
      transaction.objectStore('trackPoints').clear();
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot remove tracks.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot remove tracks.'));
    });
  } finally {
    db.close();
  }
}

export async function loadMovementRecording(): Promise<boolean> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).get('movementRecording');
      transaction.oncomplete = () => {
        if (request.result === undefined) resolve(false);
        else if (typeof request.result === 'boolean') resolve(request.result);
        else reject(new Error('Saved movement recording setting is invalid.'));
      };
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot read movement recording setting.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot read movement recording setting.'));
    });
  } finally {
    db.close();
  }
}

export async function saveMovementRecording(enabled: boolean): Promise<void> {
  await saveSessionValue('movementRecording', enabled);
}

export async function loadSavedLayers(onMigration?: () => void): Promise<LayerSpec[]> {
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
            (layer.chart.data instanceof Blob || layer.chart.data instanceof Uint8Array) &&
            (layer.chart.cacheId === undefined || (typeof layer.chart.cacheId === 'string' && layer.chart.cacheId.length > 0)) &&
            layer.chart.kap?.palette instanceof Map,
          )
        ) {
          const layers = value as LayerSpec[];
          for (const layer of layers) {
            if (!layer.chart.cacheId) {
              layer.chart.cacheId = crypto.randomUUID();
              onMigration?.();
            }
            if (layer.chart.data instanceof Uint8Array) {
              layer.chart.data = new Blob([new Uint8Array(layer.chart.data)]);
              onMigration?.();
            }
          }
          resolve(layers);
        }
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
  if (!isZoomVisibilitySettings(settings)) throw new Error('Scale thresholds and NM limits must be positive and strictly decreasing.');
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

export async function loadRoutes(): Promise<RouteStore> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).get('routes');
      transaction.oncomplete = () => {
        const value: unknown = request.result;
        if (value === undefined) resolve({ nextId: 1, routes: [] });
        else if (isRouteStore(value)) resolve(value);
        else reject(new Error('Saved route data is invalid.'));
      };
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot read saved routes.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot read saved routes.'));
    });
  } finally {
    db.close();
  }
}

export async function saveWaypointRoutes(waypoints: WaypointStore, routes: RouteStore): Promise<void> {
  if (!isWaypointStore(waypoints) || !isRouteStore(routes)) throw new Error('Waypoint or route data is invalid.');
  validateRouteWaypoints(routes, waypoints.points);
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      store.put(waypoints, 'waypoints');
      store.put(routes, 'routes');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Cannot save waypoints and routes.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Cannot save waypoints and routes.'));
    });
  } finally {
    db.close();
  }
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
