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
import type { ChartTileCache } from './ChartTileCache';
import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';

/** A chart in the layer stack, as managed by the app. */
export interface LayerSpec {
  id: string;
  chart: ChartFile;
  visible: boolean;
}

/** Scales/translates world coordinates, then rotates around the screen centre. */
export interface ViewTransform {
  scale: number;
  ox: number;
  oy: number;
  rotation?: number;
}

export function viewToDevice(view: ViewTransform, width: number, height: number, dpr: number): Affine {
  const c = Math.cos(view.rotation ?? 0);
  const s = Math.sin(view.rotation ?? 0);
  const x = view.ox * dpr - width / 2;
  const y = view.oy * dpr - height / 2;
  const k = view.scale * dpr;
  return {
    a: k * c, b: k * s, c: -k * s, d: k * c,
    e: width / 2 + c * x - s * y,
    f: height / 2 + s * x + c * y,
  };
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
 * One chart in the layer stack: draws on-demand raster tiles into world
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
  readonly coverage: MultiPolygon;
  /** Chart pixels per world unit. */
  readonly density: number;
  visible = true;
  renderer: ChartRenderer | null = null;
  decodeMs?: number;
  private readonly clip?: Point[];

  constructor(spec: LayerSpec, cache: ChartTileCache) {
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
    const rasterPoints = [
      applyAffine(m, 0, 0),
      applyAffine(m, this.width, 0),
      applyAffine(m, this.width, this.height),
      applyAffine(m, 0, this.height),
    ];
    const raster = boundsOf(rasterPoints);
    const polygon = (points: Point[]): Polygon => {
      const ring = points.map(({ x, y }) => [x, y] as [number, number]);
      ring.push(ring[0]);
      return [ring];
    };
    this.coverage = [polygon(rasterPoints)];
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
        this.coverage = polygonClipping.intersection(this.coverage, polygon(poly));
      }
    }

    this.renderer = new ChartRenderer(this.id, spec.chart.data, this.width, this.height, cache, spec.chart.cacheId);
  }

  destroy(removeCached = false, cacheRemoved = false) {
    this.renderer?.dispose(removeCached, cacheRemoved);
    this.renderer = null;
  }

  setVisible(visible: boolean) {
    if (visible === this.visible) return;
    this.visible = visible;
  }

  /** Draws the layer; returns false if another frame is needed to complete it. */
  draw(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number, priority: number): boolean {
    if (!this.visible || !this.renderer) return true;
    const { width, height } = ctx.canvas;
    const toDevice = viewToDevice(view, width, height, dpr);

    // Test all rotated corners, not just the north-up bounds.
    const b = this.bounds;
    const projected = boundsOf([
      applyAffine(toDevice, b.x0, b.y0), applyAffine(toDevice, b.x1, b.y0),
      applyAffine(toDevice, b.x0, b.y1), applyAffine(toDevice, b.x1, b.y1),
    ]);
    if (projected.x1 < 0 || projected.x0 > width || projected.y1 < 0 || projected.y0 > height) return true;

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
    const complete = this.renderer.draw(ctx, composeAffine(toDevice, this.toWorld), priority);
    ctx.restore();
    return complete;
  }
}
