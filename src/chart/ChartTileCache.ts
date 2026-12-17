import type { DecodeRequest, DecodeResponse } from './kap/kapWorker';
import { readCachedTile, removeCachedCharts, saveCachedTile } from './chartTileStorage';

export const CHART_TILE_SIZE = 512;
export const CHART_TILE_CACHE_BYTES = 32 * 1024 * 1024;

interface TileRequest {
  key: string;
  chartId: string;
  data: Blob | Uint8Array;
  level: number;
  tx: number;
  ty: number;
  width: number;
  height: number;
  priority: number;
  overview: boolean;
  cacheKey?: string;
  cacheId?: string;
}

/** One cache and one decoder for the entire map, not one per open chart. */
export class ChartTileCache {
  private readonly tiles = new Map<string, { canvas: HTMLCanvasElement; bytes: number }>();
  private readonly requests = new Map<string, TileRequest>();
  private wanted = new Set<string>();
  private queue: TileRequest[] = [];
  private active?: TileRequest;
  private worker?: Worker;
  private workerChartId?: string;
  private readonly failed = new Set<string>();
  private bytes = 0;
  private loading = 0;
  private readonly onChange: () => void;
  private readonly onReady: (id: string, milliseconds: number) => void;
  private readonly onError: (id: string, message: string) => void;
  private readonly onLoading: (count: number) => void;
  private readonly limit: number;
  private readonly onCacheError: (message: string) => void;
  private cacheFailed = false;
  private pendingWrites = 0;
  private readonly chartWrites = new Map<string, Set<Promise<void>>>();
  private disposed = false;

  constructor(
    onChange: () => void,
    onReady: (id: string, milliseconds: number) => void,
    onError: (id: string, message: string) => void,
    onLoading: (count: number) => void,
    limit = CHART_TILE_CACHE_BYTES,
    onCacheError: (message: string) => void = (message) => console.warn(message),
  ) {
    this.onChange = onChange;
    this.onReady = onReady;
    this.onError = onError;
    this.onLoading = onLoading;
    this.limit = limit;
    this.onCacheError = onCacheError;
  }

  beginFrame() {
    this.requests.clear();
  }

  get(chartId: string, data: Blob | Uint8Array, width: number, height: number, level: number, tx: number, ty: number, priority: number, overview = false, cacheId?: string) {
    if (this.failed.has(chartId)) return undefined;
    const key = `${chartId}/${level}/${tx}/${ty}`;
    const previous = this.requests.get(key);
    const request = {
      key, chartId, data, level, tx, ty, priority, overview,
      cacheId,
      cacheKey: cacheId ? `v1:${cacheId}:${level}:${tx}:${ty}` : undefined,
      width: Math.min(CHART_TILE_SIZE, Math.ceil(width / 2 ** level) - tx * CHART_TILE_SIZE),
      height: Math.min(CHART_TILE_SIZE, Math.ceil(height / 2 ** level) - ty * CHART_TILE_SIZE),
    };
    if (!previous || (overview && !previous.overview) || (overview === previous.overview && priority < previous.priority)) {
      this.requests.set(key, request);
    }
    const tile = this.tiles.get(key);
    if (tile) {
      this.tiles.delete(key);
      this.tiles.set(key, tile);
    }
    return tile?.canvas;
  }

  endFrame() {
    let reserved = 0;
    const selected: TileRequest[] = [];
    for (const request of [...this.requests.values()].sort((a, b) => Number(b.overview) - Number(a.overview) || a.priority - b.priority)) {
      const size = request.width * request.height * 4;
      if (reserved + size > this.limit) continue;
      reserved += size;
      selected.push(request);
    }
    this.wanted = new Set(selected.map((request) => request.key));
    this.queue = selected
      .filter((request) => request.key !== this.active?.key && !this.tiles.has(request.key))
      .sort((a, b) => a.priority - b.priority || Number(b.overview) - Number(a.overview));
    if (this.active && !this.wanted.has(this.active.key)) this.stopWorker();
    this.updateLoading();
    this.next();
  }

  removeChart(id: string, cacheId?: string) {
    this.removeCharts([{ id, cacheId }]);
  }

  removeCharts(charts: { id: string; cacheId?: string }[]) {
    if (!charts.length) return;
    const ids = new Set(charts.map((chart) => chart.id));
    for (const id of ids) this.failed.delete(id);
    for (const [key, request] of this.requests) if (ids.has(request.chartId)) this.requests.delete(key);
    this.queue = this.queue.filter((request) => !ids.has(request.chartId));
    if (this.active && ids.has(this.active.chartId)) this.stopWorker();
    for (const [key, tile] of this.tiles) {
      if (!ids.has(key.slice(0, key.indexOf('/')))) continue;
      this.release(key, tile);
    }
    this.updateLoading();
    this.next();
    const cacheIds = charts.flatMap((chart) => chart.cacheId ? [chart.cacheId] : []);
    if (cacheIds.length && !this.cacheFailed) {
      const writes = cacheIds.flatMap((id) => [...(this.chartWrites.get(id) ?? [])]);
      void Promise.all(writes).then(() => removeCachedCharts(cacheIds))
        .catch((e: unknown) => this.reportCacheError(e));
    }
  }

  dispose() {
    this.disposed = true;
    this.queue = [];
    this.stopWorker();
    for (const [key, tile] of this.tiles) this.release(key, tile);
    this.requests.clear();
    this.wanted.clear();
    this.failed.clear();
    this.updateLoading();
  }

  private release(key: string, tile: { canvas: HTMLCanvasElement; bytes: number }) {
    tile.canvas.width = tile.canvas.height = 0;
    this.tiles.delete(key);
    this.bytes -= tile.bytes;
  }

  private stopWorker() {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = undefined;
    this.workerChartId = undefined;
    this.active = undefined;
  }

  private updateLoading() {
    const count = new Set([...this.queue, ...(this.active ? [this.active] : [])].map((request) => request.chartId)).size;
    if (count === this.loading) return;
    this.loading = count;
    this.onLoading(count);
  }

  private next() {
    if (this.active) return;
    const request = this.queue.shift();
    if (!request) {
      this.stopWorker();
      this.updateLoading();
      return;
    }
    this.active = request;
    if (request.cacheKey && !this.cacheFailed) {
      void readCachedTile(request.cacheKey).then((tile) => {
        if (this.active !== request) return;
        if (tile && (tile.width !== request.width || tile.height !== request.height)) {
          throw new Error('Stored chart tile has incorrect dimensions.');
        }
        if (tile) this.finish({ ok: true, tile, decodeMs: 0 }, true);
        else this.decode(request);
      }).catch((e: unknown) => {
        this.reportCacheError(e);
        if (this.active === request) this.decode(request);
      });
    } else {
      this.decode(request);
    }
  }

  private reportCacheError(error: unknown) {
    if (this.disposed || this.cacheFailed) return;
    this.cacheFailed = true;
    this.onCacheError(`Cannot use chart tile cache: ${error instanceof Error ? error.message : String(error)}. Charts will still be decoded.`);
  }

  private decode(request: TileRequest) {
    try {
      if (!this.worker) {
        this.worker = new Worker(new URL('./kap/kapWorker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (event: MessageEvent<DecodeResponse>) => this.finish(event.data);
        this.worker.onerror = (event) => {
          console.error('Chart tile worker error:', event);
          this.finish({ ok: false, error: event.message || 'Chart tile decoder failed without details; check the browser console.' });
        };
      }
      const message: DecodeRequest = { chartId: request.chartId, level: request.level, tx: request.tx, ty: request.ty };
      if (this.workerChartId !== request.chartId) {
        message.data = request.data instanceof Blob ? request.data : request.data.slice().buffer;
        this.workerChartId = request.chartId;
      }
      this.worker.postMessage(message, message.data instanceof ArrayBuffer ? [message.data] : []);
    } catch (e) {
      this.finish({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  private finish(response: DecodeResponse, cached = false) {
    const request = this.active;
    if (!request) return;
    this.active = undefined;
    if (!response.ok) {
      this.failed.add(request.chartId);
      this.queue = this.queue.filter((item) => item.chartId !== request.chartId);
      this.stopWorker();
      this.onError(request.chartId, response.error);
    } else {
      try {
        const { tile } = response;
        if (tile.width !== request.width || tile.height !== request.height || tile.rgba.length !== tile.width * tile.height * 4) {
          throw new Error('Chart decoder returned an invalid tile.');
        }
        const bytes = tile.rgba.byteLength;
        for (const [key, cached] of this.tiles) {
          if (this.bytes + bytes <= this.limit) break;
          if (!this.wanted.has(key)) this.release(key, cached);
        }
        if (this.bytes + bytes > this.limit) throw new Error('Chart tile cache exceeded its memory budget.');
        const canvas = document.createElement('canvas');
        canvas.width = tile.width;
        canvas.height = tile.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Cannot create a chart tile canvas.');
        context.putImageData(new ImageData(tile.rgba, tile.width, tile.height), 0, 0);
        this.tiles.set(request.key, { canvas, bytes });
        this.bytes += bytes;
        if (!cached && request.cacheKey && request.cacheId && !this.cacheFailed && this.pendingWrites < 2) {
          this.pendingWrites++;
          const cacheId = request.cacheId;
          const writes = this.chartWrites.get(cacheId) ?? new Set<Promise<void>>();
          this.chartWrites.set(cacheId, writes);
          const write = saveCachedTile(request.cacheKey, tile)
            .catch((e: unknown) => this.reportCacheError(e))
            .finally(() => {
              this.pendingWrites--;
              writes.delete(write);
              if (!writes.size) this.chartWrites.delete(cacheId);
            });
          writes.add(write);
        }
        this.onReady(request.chartId, response.decodeMs);
      } catch (e) {
        this.failed.add(request.chartId);
        this.queue = this.queue.filter((item) => item.chartId !== request.chartId);
        this.stopWorker();
        this.onError(request.chartId, e instanceof Error ? e.message : String(e));
      }
    }
    this.updateLoading();
    this.onChange();
    this.next();
  }
}
