import type { KapTile } from './kap/kapDecoder';

export const DISK_TILE_CACHE_BYTES = 256 * 1024 * 1024;
const database = 'seachart-tile-cache';
const tilesName = 'tiles';
const metaName = 'meta';

interface StoredTile {
  key: string;
  width: number;
  height: number;
  bytes: number;
  created: number;
  rgba: Blob;
}

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(tilesName, { keyPath: 'key' }).createIndex('created', 'created');
      request.result.createObjectStore(metaName);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Tile cache is blocked by another app window.'));
    };
    request.onerror = () => reject(request.error ?? new Error('Cannot open tile cache.'));
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

export async function readCachedTile(key: string): Promise<KapTile | undefined> {
  const db = await openCache();
  try {
    const value = await new Promise<StoredTile | undefined>((resolve, reject) => {
      const tx = db.transaction(tilesName, 'readonly');
      const request = tx.objectStore(tilesName).get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('Cannot read tile cache.'));
      tx.onerror = () => reject(tx.error ?? new Error('Cannot read tile cache.'));
    });
    if (value === undefined) return undefined;
    if (!Number.isInteger(value.width) || value.width < 1 || value.width > 512 ||
      !Number.isInteger(value.height) || value.height < 1 || value.height > 512 ||
      !(value.rgba instanceof Blob) || value.rgba.size !== value.width * value.height * 4) {
      throw new Error('Stored chart tile is invalid.');
    }
    return { width: value.width, height: value.height, rgba: new Uint8ClampedArray(await value.rgba.arrayBuffer()) };
  } finally {
    db.close();
  }
}

export async function saveCachedTile(key: string, tile: KapTile, limit = DISK_TILE_CACHE_BYTES): Promise<void> {
  const rgba = new Blob([tile.rgba]);
  const db = await openCache();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([tilesName, metaName], 'readwrite');
      const tiles = tx.objectStore(tilesName);
      const meta = tx.objectStore(metaName);
      const old = tiles.get(key);
      const total = meta.get('bytes');
      let error: Error | undefined;
      total.onsuccess = () => {
        const current: unknown = total.result;
        if (current !== undefined && (typeof current !== 'number' || !Number.isSafeInteger(current) || current < 0)) {
          error = new Error('Tile cache size is invalid.');
          tx.abort();
          return;
        }

        const previous: unknown = old.result?.bytes;
        if (previous !== undefined && (typeof previous !== 'number' || !Number.isSafeInteger(previous) || previous < 0)) {
          error = new Error('Stored chart tile size is invalid.');
          tx.abort();
          return;
        }
        let bytes = (current ?? 0) - (previous ?? 0);
        if (old.result) tiles.delete(key);
        const cursor = tiles.index('created').openCursor();
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (bytes + rgba.size > limit && item) {
            const size: unknown = (item.value as StoredTile).bytes;
            if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
              error = new Error('Stored chart tile size is invalid.');
              tx.abort();
              return;
            }
            bytes -= size;
            item.delete();
            item.continue();
            return;
          }
          if (bytes < 0 || bytes + rgba.size > limit) {
            error = new Error('Tile cache size is inconsistent.');
            tx.abort();
            return;
          }
          tiles.put({ key, width: tile.width, height: tile.height, bytes: rgba.size, created: Date.now(), rgba } satisfies StoredTile);
          meta.put(bytes + rgba.size, 'bytes');
        };
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(error ?? tx.error ?? new Error('Cannot save tile cache.'));
      tx.onerror = () => reject(error ?? tx.error ?? new Error('Cannot save tile cache.'));
    });
  } finally {
    db.close();
  }
}

export async function removeCachedChart(cacheId: string): Promise<void> {
  return removeCachedCharts([cacheId]);
}

export async function removeCachedCharts(cacheIds: string[]): Promise<void> {
  if (!cacheIds.length) return;
  const ids = new Set(cacheIds);
  const db = await openCache();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([tilesName, metaName], 'readwrite');
      const tiles = tx.objectStore(tilesName);
      const meta = tx.objectStore(metaName);
      const total = meta.get('bytes');
      let error: Error | undefined;
      total.onsuccess = () => {
        const value: unknown = total.result;
        if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
          error = new Error('Tile cache size is invalid.');
          tx.abort();
          return;
        }
        let bytes = value ?? 0;
        const onlyId = ids.size === 1 ? ids.values().next().value : undefined;
        const prefix = onlyId === undefined ? undefined : `v1:${onlyId}:`;
        const cursor = tiles.openCursor(prefix ? IDBKeyRange.bound(prefix, `${prefix}\uffff`) : undefined);
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (item) {
            const key = String(item.primaryKey);
            const parts = key.split(':');
            const cacheId = parts[0] === 'v1' && parts.length >= 5 ? parts.slice(1, -3).join(':') : undefined;
            if (!cacheId || !ids.has(cacheId)) {
              item.continue();
              return;
            }
            const size: unknown = (item.value as StoredTile).bytes;
            if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > bytes) {
              error = new Error('Stored chart tile size is invalid.');
              tx.abort();
              return;
            }
            bytes -= size;
            item.delete();
            item.continue();
          } else {
            meta.put(bytes, 'bytes');
          }
        };
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(error ?? tx.error ?? new Error('Cannot remove chart tiles.'));
      tx.onerror = () => reject(error ?? tx.error ?? new Error('Cannot remove chart tiles.'));
    });
  } finally {
    db.close();
  }
}
