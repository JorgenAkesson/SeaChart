import { applyAffine, invertAffine, type Affine } from './georef';
import type { DecodedKap } from './kap/decodeKapInWorker';

const TILE_SIZE = 512;
const MAX_CACHED_TILES = 48;
export const SEA_COLOR = '#cfe6f3';

function canvasFromImageData(image: ImageData): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')!.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Draws a decoded raster chart onto a canvas. The chart is split into 512px tiles that are
 * created on demand (and cached) at the resolution level matching the current zoom, so even
 * very large charts render quickly without allocating one huge bitmap.
 */
export class ChartRenderer {
  readonly width: number;
  readonly height: number;
  private readonly tiles = new Map<string, HTMLCanvasElement>();
  private readonly overview?: HTMLCanvasElement;
  private readonly maxLevel: number;
  private readonly decoded: DecodedKap;

  constructor(decoded: DecodedKap) {
    this.decoded = decoded;
    this.width = decoded.raster.width;
    this.height = decoded.raster.height;
    const top = decoded.overviews.at(-1);
    this.maxLevel = top ? top.level : 1;
    if (top) {
      this.overview = canvasFromImageData(new ImageData(new Uint8ClampedArray(top.rgba), top.width, top.height));
    }
  }

  dispose() {
    this.clearCache();
    if (this.overview) this.overview.width = this.overview.height = 0;
  }

  /** Frees cached tiles (e.g. while the chart is hidden). */
  clearCache() {
    for (const tile of this.tiles.values()) tile.width = tile.height = 0;
    this.tiles.clear();
  }

  /**
   * Draws the visible part of the chart using `m` (chart pixel -> device pixel). Tile creation
   * stops at `deadline` to keep the UI fluid; returns false if tiles are still missing and
   * another frame should be drawn.
   */
  draw(ctx: CanvasRenderingContext2D, m: Affine, deadline: number): boolean {
    const canvas = ctx.canvas;
    const inv = invertAffine(m);
    if (!inv) return true;
    // Device pixels per chart pixel.
    const s = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
    // North-up charts are drawn with pixel-snapped tiles; rotated/skewed ones via a canvas transform.
    const aligned =
      m.a > 0 && m.d > 0 && Math.abs(m.b / m.a) * canvas.width < 0.5 && Math.abs(m.c / m.d) * canvas.height < 0.5;

    ctx.imageSmoothingEnabled = s < 2;
    ctx.imageSmoothingQuality = 'medium';
    if (aligned) ctx.setTransform(1, 0, 0, 1, 0, 0);
    else ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);

    // Coarse whole-chart image underneath, so there are no holes while tiles are being created.
    if (this.overview) {
      if (aligned) ctx.drawImage(this.overview, m.e, m.f, this.width * m.a, this.height * m.d);
      else ctx.drawImage(this.overview, 0, 0, this.width, this.height);
    }

    // Visible area in chart pixels.
    const corners = [
      applyAffine(inv, 0, 0),
      applyAffine(inv, canvas.width, 0),
      applyAffine(inv, 0, canvas.height),
      applyAffine(inv, canvas.width, canvas.height),
    ];
    const px0 = Math.min(...corners.map((p) => p.x));
    const px1 = Math.max(...corners.map((p) => p.x));
    const py0 = Math.min(...corners.map((p) => p.y));
    const py1 = Math.max(...corners.map((p) => p.y));

    const level = s >= 1 ? 0 : Math.min(this.maxLevel, Math.floor(Math.log2(1 / s)));
    const f = 2 ** level;
    const lw = Math.ceil(this.width / f);
    const lh = Math.ceil(this.height / f);
    // Chart pixels per level pixel (exact, so the level image covers the chart precisely).
    const fx = this.width / lw;
    const fy = this.height / lh;

    const lx0 = Math.max(0, Math.floor(px0 / fx));
    const ly0 = Math.max(0, Math.floor(py0 / fy));
    const lx1 = Math.min(lw, Math.ceil(px1 / fx));
    const ly1 = Math.min(lh, Math.ceil(py1 / fy));
    if (lx1 <= lx0 || ly1 <= ly0) return true;

    let complete = true;
    for (let ty = Math.floor(ly0 / TILE_SIZE); ty * TILE_SIZE < ly1; ty++) {
      for (let tx = Math.floor(lx0 / TILE_SIZE); tx * TILE_SIZE < lx1; tx++) {
        const key = `${level}/${tx}/${ty}`;
        let tile = this.tiles.get(key);
        if (tile) {
          this.tiles.delete(key);
        } else {
          if (performance.now() > deadline) {
            complete = false;
            continue;
          }
          tile = this.createTile(level, tx, ty, lw, lh);
        }
        this.tiles.set(key, tile);

        const cx0 = tx * TILE_SIZE * fx;
        const cy0 = ty * TILE_SIZE * fy;
        const cx1 = (tx * TILE_SIZE + tile.width) * fx;
        const cy1 = (ty * TILE_SIZE + tile.height) * fy;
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

    while (this.tiles.size > MAX_CACHED_TILES) {
      const oldest = this.tiles.keys().next().value!;
      const tile = this.tiles.get(oldest)!;
      tile.width = tile.height = 0;
      this.tiles.delete(oldest);
    }
    return complete;
  }

  private createTile(level: number, tx: number, ty: number, lw: number, lh: number): HTMLCanvasElement {
    const { indices, palette, width: w, height: h } = this.decoded.raster;
    const x0 = tx * TILE_SIZE;
    const y0 = ty * TILE_SIZE;
    const tw = Math.min(TILE_SIZE, lw - x0);
    const th = Math.min(TILE_SIZE, lh - y0);
    const image = new ImageData(tw, th);
    const out = new Uint32Array(image.data.buffer);

    if (level === 0) {
      for (let y = 0; y < th; y++) {
        const src = (y0 + y) * w + x0;
        const dst = y * tw;
        for (let x = 0; x < tw; x++) out[dst + x] = palette[indices[src + x]];
      }
    } else if (level === 1) {
      // Average 2x2 source pixels, ignoring transparent ones.
      for (let y = 0; y < th; y++) {
        const sy0 = (y0 + y) * 2;
        const r0 = sy0 * w;
        const r1 = Math.min(sy0 + 1, h - 1) * w;
        for (let x = 0; x < tw; x++) {
          const sx0 = (x0 + x) * 2;
          const sx1 = Math.min(sx0 + 1, w - 1);
          const c0 = palette[indices[r0 + sx0]];
          const c1 = palette[indices[r0 + sx1]];
          const c2 = palette[indices[r1 + sx0]];
          const c3 = palette[indices[r1 + sx1]];
          // Palette alpha is 0 or 255, so the top bit tells whether a pixel is opaque.
          const o0 = c0 >>> 31, o1 = c1 >>> 31, o2 = c2 >>> 31, o3 = c3 >>> 31;
          const n = o0 + o1 + o2 + o3;
          const r = (c0 & 0xff) * o0 + (c1 & 0xff) * o1 + (c2 & 0xff) * o2 + (c3 & 0xff) * o3;
          const g = ((c0 >>> 8) & 0xff) * o0 + ((c1 >>> 8) & 0xff) * o1 + ((c2 >>> 8) & 0xff) * o2 + ((c3 >>> 8) & 0xff) * o3;
          const b = ((c0 >>> 16) & 0xff) * o0 + ((c1 >>> 16) & 0xff) * o1 + ((c2 >>> 16) & 0xff) * o2 + ((c3 >>> 16) & 0xff) * o3;
          out[y * tw + x] = n
            ? ((((255 * n) >> 2) << 24) | (((b / n) | 0) << 16) | (((g / n) | 0) << 8) | ((r / n) | 0)) >>> 0
            : 0;
        }
      }
    } else {
      const ov = this.decoded.overviews.find((l) => l.level === level)!;
      for (let y = 0; y < th; y++) {
        const start = ((y0 + y) * ov.width + x0) * 4;
        image.data.set(ov.rgba.subarray(start, start + tw * 4), y * tw * 4);
      }
    }
    return canvasFromImageData(image);
  }
}
