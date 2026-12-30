import { applyAffine, invertAffine, type Affine } from './georef';
import { CHART_TILE_SIZE, ChartTileCache } from './ChartTileCache';

export const SEA_COLOR = '#cfe6f3';

/** Requests only visible tiles; compressed charts never become whole-image rasters. */
export class ChartRenderer {
  private readonly id: string;
  private readonly data: Blob | Uint8Array;
  readonly width: number;
  readonly height: number;
  private readonly cache: ChartTileCache;
  private readonly cacheId?: string;

  constructor(
    id: string,
    data: Blob | Uint8Array,
    width: number,
    height: number,
    cache: ChartTileCache,
    cacheId?: string,
  ) {
    this.id = id;
    this.data = data;
    this.width = width;
    this.height = height;
    this.cache = cache;
    this.cacheId = cacheId;
  }

  dispose(removeCached = false, cacheRemoved = false) {
    if (!cacheRemoved) this.cache.removeChart(this.id, removeCached ? this.cacheId : undefined);
  }

  draw(ctx: CanvasRenderingContext2D, m: Affine, priority: number): boolean {
    const canvas = ctx.canvas;
    const inv = invertAffine(m);
    if (!inv) return true;
    const s = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
    const aligned =
      m.a > 0 && m.d > 0 && Math.abs(m.b / m.a) * canvas.width < 0.5 && Math.abs(m.c / m.d) * canvas.height < 0.5;
    ctx.imageSmoothingEnabled = s < 2;
    ctx.imageSmoothingQuality = 'medium';
    if (aligned) ctx.setTransform(1, 0, 0, 1, 0, 0);
    else ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);

    // Keep a small whole-chart fallback while full-detail tiles arrive.
    const maxLevel = Math.max(0, Math.ceil(Math.log2(Math.max(this.width, this.height) / 128)));
    const overview = this.cache.get(this.id, this.data, this.width, this.height, maxLevel, 0, 0, priority, true, this.cacheId);
    if (overview) {
      if (aligned) ctx.drawImage(overview, m.e, m.f, this.width * m.a, this.height * m.d);
      else ctx.drawImage(overview, 0, 0, this.width, this.height);
    }

    const corners = [
      applyAffine(inv, 0, 0),
      applyAffine(inv, canvas.width, 0),
      applyAffine(inv, 0, canvas.height),
      applyAffine(inv, canvas.width, canvas.height),
    ];
    const level = s >= 1 ? 0 : Math.min(maxLevel, Math.floor(Math.log2(1 / s)));
    const f = 2 ** level;
    const lw = Math.ceil(this.width / f);
    const lh = Math.ceil(this.height / f);
    const fx = this.width / lw;
    const fy = this.height / lh;
    const lx0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.x)) / fx));
    const lx1 = Math.min(lw, Math.ceil(Math.max(...corners.map((p) => p.x)) / fx));
    const ly0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.y)) / fy));
    const ly1 = Math.min(lh, Math.ceil(Math.max(...corners.map((p) => p.y)) / fy));
    if (lx1 <= lx0 || ly1 <= ly0) return true;

    for (let ty = Math.floor(ly0 / CHART_TILE_SIZE); ty * CHART_TILE_SIZE < ly1; ty++) {
      for (let tx = Math.floor(lx0 / CHART_TILE_SIZE); tx * CHART_TILE_SIZE < lx1; tx++) {
        const tile = this.cache.get(this.id, this.data, this.width, this.height, level, tx, ty, priority + 1, false, this.cacheId);
        if (!tile) continue;
        const cx0 = tx * CHART_TILE_SIZE * fx;
        const cy0 = ty * CHART_TILE_SIZE * fy;
        const cx1 = (tx * CHART_TILE_SIZE + tile.width) * fx;
        const cy1 = (ty * CHART_TILE_SIZE + tile.height) * fy;
        if (aligned) {
          const x0 = Math.round(m.e + cx0 * m.a);
          const y0 = Math.round(m.f + cy0 * m.d);
          const x1 = Math.round(m.e + cx1 * m.a);
          const y1 = Math.round(m.f + cy1 * m.d);
          ctx.drawImage(tile, x0, y0, x1 - x0, y1 - y0);
        } else {
          ctx.drawImage(tile, cx0, cy0, cx1 - cx0, cy1 - cy0);
        }
      }
    }
    return true;
  }
}
