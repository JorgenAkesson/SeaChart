import type { ChartFile } from './chartFile';
import { ChartRenderer } from './ChartRenderer';
import {
  applyAffine,
  composeAffine,
  fitPixelToWorld,
  IDENTITY,
  latLonToWorld,
  unwrapLon,
  type Affine,
  type Point,
} from './georef';
import { decodeKapInWorker } from './kap/decodeKapInWorker';

/** A chart in the layer stack, as managed by the app. */
export interface LayerSpec {
  id: string;
  chart: ChartFile;
  visible: boolean;
}

/** Maps world coordinates to CSS pixels: screen = offset + world * scale. */
export interface ViewTransform {
  scale: number;
  ox: number;
  oy: number;
}

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function unionBounds(list: Bounds[]): Bounds | undefined {
  if (!list.length) return undefined;
  return {
    x0: Math.min(...list.map((b) => b.x0)),
    y0: Math.min(...list.map((b) => b.y0)),
    x1: Math.max(...list.map((b) => b.x1)),
    y1: Math.max(...list.map((b) => b.y1)),
  };
}

function boundsOf(points: Point[]): Bounds {
  return {
    x0: Math.min(...points.map((p) => p.x)),
    y0: Math.min(...points.map((p) => p.y)),
    x1: Math.max(...points.map((p) => p.x)),
    y1: Math.max(...points.map((p) => p.y)),
  };
}

function polygonArea(points: Point[]): number {
  let area = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    area += (points[j].x + points[i].x) * (points[j].y - points[i].y);
  }
  return Math.abs(area / 2);
}

/** Whether a chart has enough reference points to be placed on the shared world map. */
export const isGeoreferenced = (chart: ChartFile) => !!chart.kap && !!fitPixelToWorld(chart.kap.refs);

/**
 * One chart in the layer stack: decodes the raster in a worker and draws it into world
 * coordinates, clipped to the chart border (PLY) so its margins don't cover other charts.
 */
export class ChartLayer {
  readonly id: string;
  chart: ChartFile;
  readonly width: number;
  readonly height: number;
  /** True if placed by its REF points; otherwise world coordinates are chart pixels. */
  readonly geo: boolean;
  readonly toWorld: Affine;
  /** World bounding box of the charted area. */
  readonly bounds: Bounds;
  /** Chart pixels per world unit. */
  readonly density: number;
  visible = true;
  renderer: ChartRenderer | null = null;
  decodeMs?: number;
  private readonly clip?: Point[];
  private readonly abort = new AbortController();

  constructor(spec: LayerSpec, onReady: (layer: ChartLayer) => void, onError: (layer: ChartLayer, message: string) => void) {
    this.id = spec.id;
    this.chart = spec.chart;
    this.visible = spec.visible;
    const kap = spec.chart.kap;
    if (!kap?.width || !kap.height) throw new Error('Chart header has no raster size.');
    this.width = kap.width;
    this.height = kap.height;

    const fitted = fitPixelToWorld(kap.refs);
    this.geo = !!fitted;
    this.toWorld = fitted ?? IDENTITY;
    this.density = 1 / Math.sqrt(Math.abs(this.toWorld.a * this.toWorld.d - this.toWorld.b * this.toWorld.c));

    const m = this.toWorld;
    const raster = boundsOf([
      applyAffine(m, 0, 0),
      applyAffine(m, this.width, 0),
      applyAffine(m, 0, this.height),
      applyAffine(m, this.width, this.height),
    ]);
    this.bounds = raster;

    if (this.geo && kap.border.length >= 3) {
      const poly = kap.border.map((p) => latLonToWorld(p.lat, unwrapLon(p.lon, m.e)));
      const b = boundsOf(poly);
      const inter = { x0: Math.max(b.x0, raster.x0), y0: Math.max(b.y0, raster.y0), x1: Math.min(b.x1, raster.x1), y1: Math.min(b.y1, raster.y1) };
      const rasterArea = (raster.x1 - raster.x0) * (raster.y1 - raster.y0);
      // Ignore borders that are degenerate or don't match the raster.
      if (inter.x1 > inter.x0 && inter.y1 > inter.y0 && polygonArea(poly) > rasterArea * 0.05) {
        this.clip = poly;
        this.bounds = inter;
      }
    }

    decodeKapInWorker(spec.chart.data, this.abort.signal)
      .then((decoded) => {
        if (this.abort.signal.aborted) return;
        this.renderer = new ChartRenderer(decoded);
        this.decodeMs = decoded.decodeMs;
        onReady(this);
      })
      .catch((e: unknown) => {
        if (!this.abort.signal.aborted) onError(this, e instanceof Error ? e.message : String(e));
      });
  }

  destroy() {
    this.abort.abort();
    this.renderer?.dispose();
    this.renderer = null;
  }

  setVisible(visible: boolean) {
    if (visible === this.visible) return;
    this.visible = visible;
    if (!visible) this.renderer?.clearCache();
  }

  /** Draws the layer; returns false if another frame is needed to complete it. */
  draw(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number, deadline: number): boolean {
    if (!this.visible || !this.renderer) return true;
    const k = view.scale * dpr;
    const toDevice: Affine = { a: k, b: 0, c: 0, d: k, e: view.ox * dpr, f: view.oy * dpr };

    // Skip charts outside the view.
    const { width, height } = ctx.canvas;
    const b = this.bounds;
    if (b.x1 * k + toDevice.e < 0 || b.x0 * k + toDevice.e > width) return true;
    if (b.y1 * k + toDevice.f < 0 || b.y0 * k + toDevice.f > height) return true;

    ctx.save();
    if (this.clip) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      for (const p of this.clip) {
        const q = applyAffine(toDevice, p.x, p.y);
        ctx.lineTo(q.x, q.y);
      }
      ctx.closePath();
      ctx.clip();
    }
    const complete = this.renderer.draw(ctx, composeAffine(toDevice, this.toWorld), deadline);
    ctx.restore();
    return complete;
  }
}
