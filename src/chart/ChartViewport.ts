import { ChartLayer, unionBounds, viewToDevice, type Bounds, type LayerSpec, type ViewTransform } from './ChartLayer';
import { SEA_COLOR } from './ChartRenderer';
import { ChartTileCache } from './ChartTileCache';
import { applyAffine, latLonToWorld, nauticalScaleBar, unwrapLon, verticalMapSpanNm, worldToLatLon, type NauticalScaleBar } from './georef';
import { formatNavigationLine, positionChartError, predictPosition, validPosition, waypointNavigation, type ChartPosition } from './position';
import { validWaypointPosition, type Waypoint, type WaypointPosition } from './waypoints';
import { visibleChartLayers, DEFAULT_ZOOM_VISIBILITY, type ZoomVisibilitySettings } from './zoomVisibility';
import { isSavedMapView, type SavedMapView } from './mapViewStorage';
import type { MovementTrack } from './tracks';
import { selectChartCoverage, type CoverageSelection } from './chartCoverage';
import type { Polygon } from 'polygon-clipping';
import { hasFreshAisPosition, type AisTarget } from './ais';
import type { AisBounds } from './openWaters';

/** Maximum zoom: device-independent pixels per chart pixel of the most detailed chart. */
const MAX_PIXEL_ZOOM = 16;
const DOUBLE_TAP_MS = 350;
const CHART_MENU_HOLD_MS = 1000;
const WAYPOINT_TAP_RADIUS = 22;
const MAX_WAYPOINT_TAP_MS = 500;
const WAYPOINT_HOLD_MS = 500;

type Point = { x: number; y: number };

export interface ZoomState {
  factor: number;
  min: number;
  max: number;
  verticalNm?: number;
}

/**
 * Owns the chart canvas: the layer stack, sizing, the draw loop and touch/mouse interaction
 * (drag to pan, pinch / wheel / double-tap to zoom). All charts share one world coordinate
 * system (see georef.ts), so overlapping charts are drawn on top of each other.
 */
export class ChartViewport {
  /** Called after each drawn frame with the world point at the centre of the view. */
  onDraw?: (center: Point, geo: boolean, zoom: ZoomState, scaleBar: NauticalScaleBar | undefined, visibleIds: string[]) => void;
  onLayerReady?: (id: string, decodeMs: number) => void;
  onLayerError?: (id: string, message: string) => void;
  onCacheError?: (message: string) => void;
  onLoadingChange?: (count: number) => void;
  onWaypointTap?: (number: number) => void;
  onAisTap?: (mmsi: string) => void;
  /** Return true to consume a short map tap before selection or double-tap zoom. */
  onMapTap?: () => boolean;
  onAisBounds?: (bounds: AisBounds | undefined) => void;
  onWaypointMove?: (number: number, position: WaypointPosition) => void;
  onWaypointMoveError?: (message: string) => void;
  onChartTap?: (clientX: number, clientY: number) => void;
  onRotationChange?: (rotated: boolean) => void;
  onDisableHeadsUp?: () => boolean;

  /** Bottom to top. */
  private layers: ChartLayer[] = [];
  private readonly tileCache = new ChartTileCache(
    () => this.requestDraw(),
    (id, ms) => {
      const layer = this.layers.find((item) => item.id === id);
      if (layer && layer.decodeMs === undefined) {
        layer.decodeMs = ms;
        this.onLayerReady?.(id, ms);
      }
    },
    (id, message) => this.onLayerError?.(id, message),
    (count) => this.onLoadingChange?.(count),
    undefined,
    (message) => this.onCacheError?.(message),
  );
  private view: ViewTransform | null = null;
  private focusPoint: Point | undefined;
  private position: ChartPosition | undefined;
  private simulatedPosition = false;
  private followGps = false;
  private headsUp = false;
  private lastCourse: number | undefined;
  private rotation = 0;
  private waypoints: Waypoint[] = [];
  private aisTargets: AisTarget[] = [];
  private routeWaypointNumbers: number[] = [];
  private routePathNumbers: number[] = [];
  private tracks: MovementTrack[] = [];
  private holdTimer: ReturnType<typeof setTimeout> | undefined;
  private waypointDrag: {
    pointerId: number;
    waypoint: Waypoint;
    start: Point;
    origin: Point;
    position: WaypointPosition;
    moved: boolean;
  } | undefined;
  private navigationTarget: Waypoint | undefined;
  private distanceTarget: WaypointPosition | undefined;
  private zoomVisibility: ZoomVisibilitySettings = DEFAULT_ZOOM_VISIBILITY;
  private coverageCache?: { layers: ChartLayer[]; key: string; selection: CoverageSelection<ChartLayer> };
  private size = { w: 0, h: 0 };
  private frame = 0;
  private readonly pointers = new Map<number, Point>();
  private tap: (Point & { t: number; moved: boolean }) | null = null;
  private lastTap: (Point & { t: number }) | null = null;
  private chartMenuPointerId: number | undefined;
  private tapTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly observer: ResizeObserver;
  private readonly canvas: HTMLCanvasElement;
  private readonly container: HTMLElement;

  constructor(canvas: HTMLCanvasElement, container: HTMLElement) {
    this.canvas = canvas;
    this.container = container;
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(container);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('lostpointercapture', this.onPointerUp);
    canvas.addEventListener('contextmenu', this.onContextMenu);
    this.resize();
  }

  destroy() {
    this.cancelTap();
    this.observer.disconnect();
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('lostpointercapture', this.onPointerUp);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    cancelAnimationFrame(this.frame);
    this.tileCache.dispose();
    for (const layer of this.layers) layer.destroy(false, true);
    this.layers = [];
  }

  /**
   * Syncs the layer stack with `specs` (bottom to top): registers new charts, frees
   * removed ones and applies order/visibility. Zooms to newly added charts.
   */
  setLayers(specs: LayerSpec[]) {
    this.cancelWaypointDrag();
    const existing = new Map(this.layers.map((l) => [l.id, l]));
    const added: ChartLayer[] = [];
    const next: ChartLayer[] = [];
    for (const spec of specs) {
      let layer = existing.get(spec.id);
      if (layer) {
        existing.delete(spec.id);
        layer.chart = spec.chart;
        layer.setVisible(spec.visible);
      } else {
        try {
          layer = new ChartLayer(spec, this.tileCache);
        } catch (e) {
          const id = spec.id;
          queueMicrotask(() => this.onLayerError?.(id, e instanceof Error ? e.message : String(e)));
          continue;
        }
        added.push(layer);
      }
      next.push(layer);
    }
    const removed = [...existing.values()];
    if (removed.length) this.tileCache.removeCharts(removed.map((layer) => ({ id: layer.id, cacheId: layer.chart.cacheId })));
    for (const layer of removed) layer.destroy(false, true);

    const wasEmpty = !this.view;
    this.layers = next;
    if (!next.length) {
      this.view = null;
      this.focusPoint = undefined;
    }
    else if (wasEmpty) this.fit();
    else if (added.length) this.fitBounds(unionBounds(added.map((l) => l.bounds)));
    this.requestDraw();
  }

  /** Fits all visible charts (or all charts if none is visible) into the view. */
  fit() {
    const visible = this.visibleLayers;
    this.fitBounds(unionBounds((visible.length ? visible : this.layers).map((l) => l.bounds)));
  }

  fitLayer(id: string) {
    this.fitBounds(this.layers.find((l) => l.id === id)?.bounds);
  }

  getMapView(): SavedMapView | undefined {
    if (!this.view || !this.layers.length || !this.size.w || !this.size.h) return undefined;
    return {
      center: {
        x: (this.size.w / 2 - this.view.ox) / this.view.scale,
        y: (this.size.h / 2 - this.view.oy) / this.view.scale,
      },
      scale: this.view.scale,
      geo: this.layers[0].geo,
      ...(this.focusPoint ? { focus: this.focusPoint } : {}),
    };
  }

  restoreMapView(saved: SavedMapView): boolean {
    if (!isSavedMapView(saved) || !this.layers.length || !this.size.w || !this.size.h ||
      this.layers.some((layer) => layer.geo !== saved.geo)) return false;
    const [min, max] = this.scaleLimits();
    const scale = Math.min(max, Math.max(min, saved.scale));
    this.focusPoint = saved.focus;
    this.setView({
      scale,
      ox: this.size.w / 2 - saved.center.x * scale,
      oy: this.size.h / 2 - saved.center.y * scale,
    });
    return true;
  }

  zoomCenter(factor: number) {
    this.zoomAt(factor, this.size.w / 2, this.size.h / 2);
  }

  setZoomFactor(factor: number) {
    if (!this.view) return;
    this.zoomCenter(factor * this.fitScale / this.view.scale);
  }

  setZoomVisibility(settings: ZoomVisibilitySettings) {
    this.cancelWaypointDrag();
    this.zoomVisibility = settings;
    this.requestDraw();
  }

  setWaypoints(waypoints: Waypoint[]) {
    this.cancelWaypointDrag();
    this.waypoints = waypoints;
    this.requestDraw();
  }

  setRouteWaypoints(numbers: number[]) {
    this.routeWaypointNumbers = numbers;
    this.requestDraw();
  }

  setRoutePath(numbers: number[]) {
    this.routePathNumbers = numbers;
    this.requestDraw();
  }

  setTracks(tracks: MovementTrack[]) {
    this.tracks = tracks;
    this.requestDraw();
  }

  setNavigationTarget(target: Waypoint | undefined) {
    this.navigationTarget = target;
    this.requestDraw();
  }

  setDistanceTarget(target: WaypointPosition | undefined) {
    this.distanceTarget = target;
    this.requestDraw();
  }

  cancelTap() {
    this.cancelWaypointDrag();
    if (this.tapTimer !== undefined) clearTimeout(this.tapTimer);
    this.tapTimer = undefined;
    this.tap = null;
    this.lastTap = null;
    this.chartMenuPointerId = undefined;
  }

  private clearHold() {
    if (this.holdTimer !== undefined) clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
  }

  private cancelWaypointDrag() {
    this.clearHold();
    if (!this.waypointDrag) return;
    this.waypointDrag = undefined;
    this.canvas.style.cursor = '';
    this.requestDraw();
  }

  private moveHeldWaypoint(point: Point) {
    const drag = this.waypointDrag;
    if (!drag || !this.view) return;
    const start = this.screenToWorld(drag.start);
    const end = this.screenToWorld(point);
    const coordinate = worldToLatLon(drag.origin.x + end.x - start.x, drag.origin.y + end.y - start.y);
    const position = { latitude: coordinate.lat, longitude: coordinate.lon };
    if (!validWaypointPosition(position)) {
      this.cancelTap();
      this.onWaypointMoveError?.('Cannot move waypoint outside the supported coordinate range. The previous position was kept.');
      return;
    }
    drag.position = position;
    drag.moved = Math.hypot(point.x - drag.start.x, point.y - drag.start.y) >= 3;
    this.requestDraw();
  }

  private waypointAt(point: Point): Waypoint | undefined {
    if (!this.view || positionChartError(this.visibleLayers)) return undefined;
    let closest: Waypoint | undefined;
    let bestDistance = WAYPOINT_TAP_RADIUS;
    for (const waypoint of this.waypoints) {
      const world = this.positionWorld(waypoint);
      const { x, y } = this.worldToScreen(world);
      if (x < 0 || x > this.size.w || y < 0 || y > this.size.h) continue;
      const distance = Math.hypot(point.x - x, point.y - y);
      if (distance <= bestDistance) {
        closest = waypoint;
        bestDistance = distance;
      }
    }
    return closest;
  }

  waypointPositionAt(clientX: number, clientY: number): WaypointPosition {
    const error = positionChartError(this.visibleLayers);
    if (!this.view || error) throw new Error(error ?? 'Open a georeferenced WGS84 chart to add a waypoint.');
    const rect = this.canvas.getBoundingClientRect();
    const world = this.screenToWorld({ x: clientX - rect.left, y: clientY - rect.top });
    const coordinate = worldToLatLon(world.x, world.y);
    const point = { latitude: coordinate.lat, longitude: coordinate.lon };
    if (!validWaypointPosition(point)) throw new Error('This map position is outside the supported coordinate range.');
    return point;
  }

  private get visibleLayers(): ChartLayer[] {
    const selection = this.coverageSelection;
    const selected = new Set([...selection.allowed, ...selection.fallback.map(({ layer }) => layer)]);
    return this.layers.filter((layer) => selected.has(layer));
  }

  private get coverageSelection(): CoverageSelection<ChartLayer> {
    const view = this.view;
    if (!view || !this.size.w || !this.size.h) {
      return { allowed: visibleChartLayers(this.layers, this.verticalNm, this.zoomVisibility), fallback: [] };
    }
    const key = JSON.stringify([
      view.scale, view.ox, view.oy, this.rotation, this.size.w, this.size.h, this.zoomVisibility,
      this.layers.map((layer) => [layer.visible, layer.geo, layer.chart.kap?.scale]),
    ]);
    if (this.coverageCache?.layers === this.layers && this.coverageCache.key === key) return this.coverageCache.selection;
    const corners = [
      this.screenToWorld({ x: 0, y: 0 }),
      this.screenToWorld({ x: this.size.w, y: 0 }),
      this.screenToWorld({ x: this.size.w, y: this.size.h }),
      this.screenToWorld({ x: 0, y: this.size.h }),
    ];
    const ring = corners.map(({ x, y }) => [x, y] as [number, number]);
    ring.push(ring[0]);
    const viewport: Polygon = [ring];
    const selection = selectChartCoverage(this.layers, viewport, this.verticalNm, this.zoomVisibility);
    this.coverageCache = { layers: this.layers, key, selection };
    return selection;
  }

  private get verticalNm(): number | undefined {
    if (!this.view || !this.layers.length || !this.layers.every((layer) => layer.geo)) return undefined;
    return verticalMapSpanNm(-this.view.oy / this.view.scale, (this.size.h - this.view.oy) / this.view.scale, this.rotation);
  }

  setPositionView(followGps: boolean, headsUp: boolean) {
    this.followGps = followGps;
    const disabledHeadsUp = this.headsUp && !headsUp;
    this.headsUp = headsUp;
    if (disabledHeadsUp) this.setRotation(0);
    this.updatePositionView(true);
  }

  setAisTargets(targets: AisTarget[]) {
    this.aisTargets = targets;
    this.requestDraw();
  }

  private aisAt(point: Point): AisTarget | undefined {
    if (!this.view || positionChartError(this.visibleLayers)) return undefined;
    let nearest: AisTarget | undefined;
    let distance = 22;
    for (const target of this.aisTargets) {
      if (!hasFreshAisPosition(target)) continue;
      const screen = this.worldToScreen(this.positionWorld({ latitude: target.latitude!, longitude: target.longitude! }));
      const delta = Math.hypot(screen.x - point.x, screen.y - point.y);
      if (delta < distance) { nearest = target; distance = delta; }
    }
    return nearest;
  }

  getAisBounds(): AisBounds | undefined {
    if (!this.view || !this.size.w || !this.size.h || positionChartError(this.visibleLayers)) return undefined;
    const points = [
      this.screenToWorld({ x: 0, y: 0 }), this.screenToWorld({ x: this.size.w, y: 0 }),
      this.screenToWorld({ x: 0, y: this.size.h }), this.screenToWorld({ x: this.size.w, y: this.size.h }),
    ];
    const latitudes = points.map(point => worldToLatLon(point.x, point.y).lat);
    return [Math.min(...latitudes), Math.min(...points.map(point => point.x)),
      Math.max(...latitudes), Math.max(...points.map(point => point.x))];
  }

  setPosition(position: ChartPosition | undefined, simulated = false): boolean {
    const updated = position !== this.position;
    this.position = position;
    this.simulatedPosition = simulated;
    this.updatePositionView(updated);
    this.requestDraw();
    return position ? this.positionInBounds(position) : false;
  }

  private updatePositionView(center: boolean) {
    const compatible = !positionChartError(this.visibleLayers);
    const fix = this.position;
    const valid = fix && validPosition(fix) && compatible;
    if (valid && fix.course !== undefined && Number.isFinite(fix.course) && fix.course >= 0 && fix.course < 360) {
      this.lastCourse = fix.course;
    }
    // Keep an active pan, pinch or waypoint drag in one stable screen coordinate system.
    if (this.pointers.size > 0) return;
    if (this.headsUp) this.setRotation(-(this.lastCourse ?? 0) * Math.PI / 180);
    if (center && this.followGps && valid) this.centerPosition();
    this.requestDraw();
  }

  private setRotation(rotation: number) {
    if (rotation === this.rotation) return;
    this.cancelTap();
    this.rotation = rotation;
    this.onRotationChange?.(Math.abs(Math.atan2(Math.sin(rotation), Math.cos(rotation))) > 1e-6);
    this.requestDraw();
  }

  private disableHeadsUp(): boolean {
    if (!this.headsUp) return true;
    if (!this.onDisableHeadsUp?.()) return false;
    this.headsUp = false;
    return true;
  }

  alignNorth() {
    if (!this.disableHeadsUp()) return;
    this.setRotation(0);
  }

  private worldToScreen(point: Point): Point {
    return applyAffine(viewToDevice({ ...this.view!, rotation: this.rotation }, this.size.w, this.size.h, 1), point.x, point.y);
  }

  private unrotateScreen(point: Point): Point {
    const c = Math.cos(this.rotation);
    const s = Math.sin(this.rotation);
    const x = point.x - this.size.w / 2;
    const y = point.y - this.size.h / 2;
    return { x: this.size.w / 2 + c * x + s * y, y: this.size.h / 2 - s * x + c * y };
  }

  private screenToWorld(point: Point): Point {
    const unrotated = this.unrotateScreen(point);
    return { x: (unrotated.x - this.view!.ox) / this.view!.scale, y: (unrotated.y - this.view!.oy) / this.view!.scale };
  }

  centerPosition() {
    if (!this.position || !validPosition(this.position) || !this.view ||
      (!this.followGps && !this.positionInBounds(this.position))) return;
    const point = this.positionWorld(this.position);
    if (this.followGps) this.focusPoint = point;
    this.setView({
      ...this.view,
      ox: this.size.w / 2 - point.x * this.view.scale,
      oy: this.size.h / 2 - point.y * this.view.scale,
    });
  }

  centerWaypoint(position: WaypointPosition): string | undefined {
    const error = positionChartError(this.visibleLayers);
    if (!this.view || error) return error ?? 'Open a georeferenced WGS84 chart to find a waypoint.';
    if (!validWaypointPosition(position)) return 'The waypoint position is invalid.';
    const point = this.positionWorld(position);
    const bounds = this.allBounds;
    this.focusPoint = bounds && (point.x < bounds.x0 || point.x > bounds.x1 ||
      point.y < bounds.y0 || point.y > bounds.y1) ? point : undefined;
    this.setView({
      ...this.view,
      ox: this.size.w / 2 - point.x * this.view.scale,
      oy: this.size.h / 2 - point.y * this.view.scale,
    });
    return undefined;
  }

  private positionWorld(position: WaypointPosition): Point {
    const center = this.view ? (this.size.w / 2 - this.view.ox) / this.view.scale : position.longitude;
    return latLonToWorld(position.latitude, unwrapLon(position.longitude, center));
  }

  private positionInBounds(position: ChartPosition): boolean {
    const point = this.positionWorld(position);
    return this.visibleLayers.some((layer) => layer.geo &&
      point.x >= layer.bounds.x0 && point.x <= layer.bounds.x1 &&
      point.y >= layer.bounds.y0 && point.y <= layer.bounds.y1);
  }

  private get allBounds(): Bounds | undefined {
    return unionBounds(this.layers.map((l) => l.bounds));
  }

  private fitBounds(b: Bounds | undefined) {
    if (!b) return;
    this.focusPoint = undefined;
    const { w, h } = this.size;
    const bw = Math.max(b.x1 - b.x0, 1e-9);
    const bh = Math.max(b.y1 - b.y0, 1e-9);
    const scale = Math.min(w / bw, h / bh) || 1;
    this.view = { scale, ox: w / 2 - ((b.x0 + b.x1) / 2) * scale, oy: h / 2 - ((b.y0 + b.y1) / 2) * scale };
    this.setView(this.view);
  }

  private get fitScale(): number {
    const b = this.allBounds;
    if (!b) return 1;
    return Math.min(this.size.w / (b.x1 - b.x0), this.size.h / (b.y1 - b.y0)) || 1;
  }

  private scaleLimits(): [number, number] {
    if (!this.layers.length) return [1, 1];
    const fitScale = this.fitScale;
    const max = MAX_PIXEL_ZOOM * Math.max(...this.layers.map((l) => l.density));
    return [Math.min(fitScale / 2, max), Math.max(max, fitScale)];
  }

  private requestDraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw() {
    this.onAisBounds?.(this.getAisBounds());
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const { view } = this;
    this.tileCache.beginFrame();
    if (!this.layers.length || !view) {
      this.tileCache.endFrame();
      drawPlaceholder(ctx, this.size.w, this.size.h, dpr);
      return;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = SEA_COLOR;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    let complete = true;
    const selection = this.coverageSelection;
    const visibleLayers = this.visibleLayers;
    const rotatedView = { ...view, rotation: this.rotation };
    const toDevice = viewToDevice(rotatedView, this.canvas.width, this.canvas.height, dpr);
    for (const { layer, region } of selection.fallback) {
      ctx.save();
      ctx.setTransform(toDevice.a, toDevice.b, toDevice.c, toDevice.d, toDevice.e, toDevice.f);
      ctx.beginPath();
      for (const polygon of region) {
        for (const ring of polygon) {
          for (const [index, [x, y]] of ring.entries()) {
            if (index === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
        }
      }
      ctx.clip('evenodd');
      if (!layer.draw(ctx, rotatedView, dpr, visibleLayers.length - visibleLayers.indexOf(layer))) complete = false;
      ctx.restore();
    }
    for (const layer of selection.allowed) {
      if (!layer.draw(ctx, rotatedView, dpr, visibleLayers.length - visibleLayers.indexOf(layer))) complete = false;
    }
    this.tileCache.endFrame();
    const compatible = !positionChartError(visibleLayers);
    if (compatible) {
      for (const target of this.aisTargets) {
        if (!hasFreshAisPosition(target)) continue;
        const { x, y } = this.worldToScreen(this.positionWorld({ latitude: target.latitude!, longitude: target.longitude! }));
        if (x < 0 || y < 0 || x > this.size.w || y > this.size.h) continue;
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr);
        ctx.rotate((target.course ?? 0) * Math.PI / 180 + this.rotation);
        ctx.beginPath();
        if (target.course === undefined) ctx.arc(0, 0, 7, 0, Math.PI * 2);
        else { ctx.moveTo(0, -12); ctx.lineTo(7, 8); ctx.lineTo(0, 5); ctx.lineTo(-7, 8); ctx.closePath(); }
        ctx.fillStyle = '#a348b5';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.font = '12px sans-serif';
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#fff';
        ctx.fillStyle = '#552064';
        const label = target.name ?? target.mmsi;
        ctx.strokeText(label, x + 12, y + 4);
        ctx.fillText(label, x + 12, y + 4);
        ctx.restore();
      }
    }
    if (compatible && this.tracks.length > 0) {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (const track of this.tracks) {
        ctx.strokeStyle = track.source === 'demo' ? '#d36b00' : '#1565c0';
        ctx.fillStyle = ctx.strokeStyle;
        ctx.setLineDash(track.source === 'demo' ? [5, 4] : []);
        ctx.beginPath();
        let longitude = (this.size.w / 2 - view.ox) / view.scale;
        for (const [index, point] of track.points.entries()) {
          longitude = unwrapLon(point.longitude, longitude);
          const world = latLonToWorld(point.latitude, longitude);
          const { x, y } = this.worldToScreen(world);
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          if (track.points.length === 1) {
            ctx.arc(x, y, 2.5, 0, 2 * Math.PI);
            ctx.fill();
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }
    if (compatible && this.routePathNumbers.length > 1) {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = '#006f76';
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.beginPath();
      const centerLongitude = (this.size.w / 2 - view.ox) / view.scale;
      let longitude = centerLongitude;
      let connected = false;
      for (const number of this.routePathNumbers) {
        const waypoint = this.waypoints.find((point) => point.number === number);
        if (!waypoint) {
          connected = false;
          longitude = centerLongitude;
          continue;
        }
        const point = this.waypointDrag?.waypoint.number === number ? this.waypointDrag.position : waypoint;
        longitude = unwrapLon(point.longitude, longitude);
        const world = latLonToWorld(point.latitude, longitude);
        const { x, y } = this.worldToScreen(world);
        if (connected) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        connected = true;
      }
      ctx.stroke();
      ctx.restore();
    }
    if (this.position && validPosition(this.position) && this.navigationTarget && compatible) {
      const start = this.positionWorld(this.position);
      const end = latLonToWorld(this.navigationTarget.latitude, unwrapLon(this.navigationTarget.longitude, start.x));
      const reading = waypointNavigation(this.position, this.navigationTarget);
      if (reading) drawNavigationLine(ctx,
        this.worldToScreen(start), this.worldToScreen(end),
        this.size, dpr, formatNavigationLine(reading));
    }
    if (this.distanceTarget && compatible) {
      const target = this.positionWorld(this.distanceTarget);
      if (this.position && validPosition(this.position)) {
        const start = this.positionWorld(this.position);
        const end = latLonToWorld(this.distanceTarget.latitude, unwrapLon(this.distanceTarget.longitude, start.x));
        const reading = waypointNavigation(this.position, this.distanceTarget);
        if (reading) drawNavigationLine(ctx,
          this.worldToScreen(start), this.worldToScreen(end),
          this.size, dpr, `${reading.distanceNm.toFixed(3)} NM`, '#006f76');
      }
      const { x, y } = this.worldToScreen(target);
      if (x >= 0 && x <= this.size.w && y >= 0 && y <= this.size.h) {
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr);
        ctx.beginPath();
        ctx.arc(0, 0, 5, 0, 2 * Math.PI);
        ctx.fillStyle = '#006f76';
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }
    if (this.waypoints.length > 0 && compatible) {
      for (const waypoint of this.waypoints) {
        const drag = this.waypointDrag?.waypoint.number === waypoint.number ? this.waypointDrag : undefined;
        const point = this.positionWorld(drag?.position ?? waypoint);
        const { x, y } = this.worldToScreen(point);
        if (x >= 0 && x <= this.size.w && y >= 0 && y <= this.size.h) {
          const routeIndex = this.routeWaypointNumbers.indexOf(waypoint.number);
          drawWaypoint(ctx, x, y, dpr, waypoint, routeIndex < 0 ? undefined : routeIndex + 1, !!drag);
        }
      }
    }
    if (this.position && validPosition(this.position) &&
      (this.positionInBounds(this.position) || (this.followGps && compatible))) {
      const point = this.positionWorld(this.position);
      const screen = this.worldToScreen(point);
      const x = screen.x * dpr;
      const y = screen.y * dpr;
      const fix = this.position;
      const markers = [5, 15, 30, 60].flatMap((minutes) => {
        const predicted = predictPosition(fix, minutes * 60);
        return predicted ? [{ point: predicted, minutes }] : [];
      });
      if (markers.length === 4 && fix.speed !== undefined) {
        const longitudeOffset = point.x - this.position.longitude;
        const toScreen = (p: Point) => this.worldToScreen({ x: p.x + longitudeOffset, y: p.y });
        drawCourseLine(ctx, { x: x / dpr, y: y / dpr },
          markers.map((marker) => ({ ...marker, point: toScreen(marker.point) })),
          fix.speed * 3600 / 1852, dpr, this.simulatedPosition);
      }
      const course = this.position.course;
      const screenCourse = course !== undefined && Number.isFinite(course) && course >= 0 && course < 360
        ? ((course + this.rotation * 180 / Math.PI) % 360 + 360) % 360 : undefined;
      drawPositionIcon(ctx, x, y, dpr, this.simulatedPosition, screenCourse);
    }
    if (!complete) this.requestDraw();
    const [min, max] = this.scaleLimits();
    const fitScale = this.fitScale;
    const center = { x: (this.size.w / 2 - view.ox) / view.scale, y: (this.size.h / 2 - view.oy) / view.scale };
    const scaleBar = visibleLayers.length > 0 && visibleLayers.every((layer) => layer.geo)
      ? nauticalScaleBar(center.y, view.scale, Math.min(160, this.size.w - 128))
      : undefined;
    this.onDraw?.(
      center,
      this.layers[0].geo,
      { factor: view.scale / fitScale, min: min / fitScale, max: max / fitScale, verticalNm: this.verticalNm },
      scaleBar,
      visibleLayers.map((layer) => layer.id),
    );
  }

  /** Sizes the canvas in device pixels, keeping the same chart point at the centre. */
  private resize = () => {
    this.cancelTap();
    const dpr = window.devicePixelRatio || 1;
    const { clientWidth: w, clientHeight: h } = this.container;
    const old = this.size;
    const v = this.view;
    if (v && old.w && old.h) {
      const cx = (old.w / 2 - v.ox) / v.scale;
      const cy = (old.h / 2 - v.oy) / v.scale;
      this.view = { scale: v.scale, ox: w / 2 - cx * v.scale, oy: h / 2 - cy * v.scale };
    }
    this.size = { w, h };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.draw();
  };

  /** Keeps the screen centre on the charts so they can't be panned out of sight. */
  private setView(v: ViewTransform) {
    const bounds = this.allBounds;
    const b = bounds && this.focusPoint ? unionBounds([bounds, {
      x0: this.focusPoint.x, x1: this.focusPoint.x, y0: this.focusPoint.y, y1: this.focusPoint.y,
    }]) : bounds;
    if (!b) return;
    const { w, h } = this.size;
    this.view = {
      scale: v.scale,
      ox: Math.min(w / 2 - b.x0 * v.scale, Math.max(w / 2 - b.x1 * v.scale, v.ox)),
      oy: Math.min(h / 2 - b.y0 * v.scale, Math.max(h / 2 - b.y1 * v.scale, v.oy)),
    };
    this.requestDraw();
  }

  private zoomAt(factor: number, px: number, py: number) {
    const v = this.view;
    if (!v) return;
    const anchor = this.unrotateScreen({ x: px, y: py });
    px = anchor.x;
    py = anchor.y;
    const [min, max] = this.scaleLimits();
    const scale = Math.min(max, Math.max(min, v.scale * factor));
    const k = scale / v.scale;
    this.setView({ scale, ox: px - (px - v.ox) * k, oy: py - (py - v.oy) * k });
  }

  private panBy(dx: number, dy: number) {
    const v = this.view;
    const c = Math.cos(this.rotation);
    const s = Math.sin(this.rotation);
    if (v) this.setView({ ...v, ox: v.ox + c * dx + s * dy, oy: v.oy - s * dx + c * dy });
  }

  private localPoint(e: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.cancelTap();
    const p = this.localPoint(e);
    this.zoomAt(Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  };

  private onContextMenu = (e: Event) => e.preventDefault();

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (this.tapTimer !== undefined) {
      clearTimeout(this.tapTimer);
      this.tapTimer = undefined;
    }
    this.canvas.setPointerCapture(e.pointerId);
    const p = this.localPoint(e);
    this.pointers.set(e.pointerId, p);
    this.tap = this.pointers.size === 1 ? { ...p, t: performance.now(), moved: false } : null;
    if (this.pointers.size !== 1) {
      this.cancelWaypointDrag();
      this.chartMenuPointerId = undefined;
      this.lastTap = null;
      return;
    }
    const waypoint = this.waypointAt(p);
    if (waypoint && this.onWaypointMove) {
      this.holdTimer = setTimeout(() => {
        this.holdTimer = undefined;
        if (!this.tap || this.tap.moved || this.pointers.size !== 1 || this.waypointAt(p)?.number !== waypoint.number) return;
        this.waypointDrag = {
          pointerId: e.pointerId, waypoint, start: p, origin: this.positionWorld(waypoint),
          position: { latitude: waypoint.latitude, longitude: waypoint.longitude }, moved: false,
        };
        this.tap = null;
        this.lastTap = null;
        this.canvas.style.cursor = 'grabbing';
        this.requestDraw();
      }, WAYPOINT_HOLD_MS);
    } else if (!waypoint && this.onChartTap) {
      this.holdTimer = setTimeout(() => {
        this.holdTimer = undefined;
        if (!this.tap || this.tap.moved || this.pointers.size !== 1 || !this.pointers.has(e.pointerId) || this.waypointAt(p)) return;
        this.tap = null;
        this.lastTap = null;
        this.chartMenuPointerId = e.pointerId;
        const rect = this.canvas.getBoundingClientRect();
        this.onChartTap?.(p.x + rect.left, p.y + rect.top);
      }, CHART_MENU_HOLD_MS);
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    const p = this.localPoint(e);
    if (this.chartMenuPointerId === e.pointerId) {
      this.pointers.set(e.pointerId, p);
      return;
    }
    if (this.waypointDrag?.pointerId === e.pointerId) {
      this.pointers.set(e.pointerId, p);
      this.moveHeldWaypoint(p);
      return;
    }
    const panStart = this.holdTimer !== undefined && this.tap ? this.tap : prev;
    if (this.tap && Math.hypot(p.x - this.tap.x, p.y - this.tap.y) > 10) this.tap.moved = true;
    if (this.holdTimer !== undefined) {
      if (this.tap?.moved) this.clearHold();
      else {
        this.pointers.set(e.pointerId, p);
        return;
      }
    }

    if (this.pointers.size === 1) {
      this.pointers.set(e.pointerId, p);
      this.panBy(p.x - panStart.x, p.y - panStart.y);
      return;
    }

    // Keep the world point under the midpoint fixed while zooming and panning.
    const [idA, idB] = [...this.pointers.keys()];
    const before = [this.pointers.get(idA)!, this.pointers.get(idB)!];
    this.pointers.set(e.pointerId, p);
    const after = [this.pointers.get(idA)!, this.pointers.get(idB)!];
    const mid = (q: Point[]) => ({ x: (q[0].x + q[1].x) / 2, y: (q[0].y + q[1].y) / 2 });
    const dist = (q: Point[]) => Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y);
    const m0 = mid(before);
    const m1 = mid(after);
    const d0 = dist(before);
    if (!this.view || d0 === 0) return;
    const d1 = dist(after);
    if (d1 === 0) return;
    const anchor = this.screenToWorld(m0);
    const [min, max] = this.scaleLimits();
    const scale = Math.min(max, Math.max(min, this.view.scale * d1 / d0));
    const target = this.unrotateScreen(m1);
    this.setView({ scale, ox: target.x - anchor.x * scale, oy: target.y - anchor.y * scale });
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    this.clearHold();
    if (this.chartMenuPointerId === e.pointerId) {
      this.chartMenuPointerId = undefined;
      this.pointers.delete(e.pointerId);
      return;
    }
    if (this.waypointDrag?.pointerId === e.pointerId) {
      if (e.type === 'pointerup') this.moveHeldWaypoint(this.localPoint(e));
      const drag = this.waypointDrag;
      this.pointers.delete(e.pointerId);
      this.cancelTap();
      if (drag?.moved && e.type === 'pointerup') this.onWaypointMove?.(drag.waypoint.number, drag.position);
      return;
    }
    this.pointers.delete(e.pointerId);
    const tap = this.tap;
    this.tap = null;
    if (!tap || tap.moved || e.type !== 'pointerup') return;

    const now = performance.now();
    if (now - tap.t > MAX_WAYPOINT_TAP_MS) {
      this.lastTap = null;
      return;
    }
    if (this.onMapTap?.()) {
      this.cancelTap();
      return;
    }
    const last = this.lastTap;
    if (last && now - last.t < DOUBLE_TAP_MS && Math.hypot(tap.x - last.x, tap.y - last.y) < 40) {
      this.lastTap = null;
      this.zoomAt(2, tap.x, tap.y);
    } else {
      this.lastTap = { x: tap.x, y: tap.y, t: now };
      const waypoint = this.waypointAt(tap);
      const ais = !waypoint && this.aisAt(tap);
      if (ais) {
        this.tapTimer = setTimeout(() => {
          this.tapTimer = undefined;
          if (this.aisAt(tap)?.mmsi === ais.mmsi) this.onAisTap?.(ais.mmsi);
        }, DOUBLE_TAP_MS);
        return;
      }
      if (!waypoint) return;
      this.tapTimer = setTimeout(() => {
        this.tapTimer = undefined;
        if (this.waypointAt(tap)?.number === waypoint.number) this.onWaypointTap?.(waypoint.number);
      }, DOUBLE_TAP_MS);
    }
  };
}

function drawWaypoint(ctx: CanvasRenderingContext2D, x: number, y: number, dpr: number, waypoint: Waypoint, routeOrder?: number, dragging = false) {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr);
  if (dragging) {
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, 2 * Math.PI);
    ctx.strokeStyle = '#006f76';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(0, 0, routeOrder === undefined ? 5 : 8, 0, 2 * Math.PI);
  const color = routeOrder === undefined ? '#7b1fa2' : '#006f76';
  const label = routeOrder === undefined ? waypoint.name : `${routeOrder}. ${waypoint.name}`;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.font = 'bold 13px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.lineWidth = 3;
  ctx.strokeText(label, 9, -5);
  ctx.fillStyle = color;
  ctx.fillText(label, 9, -5);
  ctx.restore();
}

function visibleLineRange(start: Point, end: Point, size: { w: number; h: number }, marginX = 0, marginY = 0) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let first = 0;
  let last = 1;
  if (marginX * 2 > size.w || marginY * 2 > size.h) return undefined;
  for (const [direction, distance] of [
    [-dx, start.x - marginX], [dx, size.w - marginX - start.x],
    [-dy, start.y - marginY], [dy, size.h - marginY - start.y],
  ]) {
    if (direction === 0) {
      if (distance < 0) return undefined;
    } else {
      const t = distance / direction;
      if (direction < 0) first = Math.max(first, t);
      else last = Math.min(last, t);
      if (first > last) return undefined;
    }
  }
  return { first, last };
}

function drawNavigationLine(ctx: CanvasRenderingContext2D, start: Point, end: Point,
  size: { w: number; h: number }, dpr: number, label: string, color = '#9b006b') {
  const visible = visibleLineRange(start, end, size);
  if (!visible) return;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = '14px sans-serif';
  let angle = Math.atan2(dy, dx);
  if (angle > Math.PI / 2) angle -= Math.PI;
  else if (angle < -Math.PI / 2) angle += Math.PI;
  const halfWidth = ctx.measureText(label).width / 2;
  const cosine = Math.abs(Math.cos(angle));
  const sine = Math.abs(Math.sin(angle));
  const range = visibleLineRange(start, end, size, cosine * halfWidth + sine * 8 + 2, sine * halfWidth + cosine * 8 + 2) ?? visible;
  const middle = (range.first + range.last) / 2;
  const length = Math.hypot(dx, dy);
  if (length > 0) {
    const gap = (halfWidth + 4) / length;
    const before = middle - gap;
    const after = middle + gap;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    if (before > 0) {
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(start.x + Math.min(before, 1) * dx, start.y + Math.min(before, 1) * dy);
    }
    if (after < 1) {
      ctx.moveTo(start.x + Math.max(after, 0) * dx, start.y + Math.max(after, 0) * dy);
      ctx.lineTo(end.x, end.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.translate(start.x + middle * dx, start.y + middle * dy);
  ctx.rotate(angle);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#fff';
  ctx.strokeText(label, 0, 0);
  // A fine colored stroke thickens the text even when the font has no medium weight.
  ctx.lineWidth = 0.15;
  ctx.strokeStyle = color;
  ctx.strokeText(label, 0, 0);
  ctx.fillStyle = color;
  ctx.fillText(label, 0, 0);
  ctx.restore();
}

function drawCourseLine(ctx: CanvasRenderingContext2D, start: Point, markers: { point: Point; minutes: number }[],
  nauticalMiles: number, dpr: number, simulated: boolean) {
  const end = markers.at(-1)?.point;
  if (!end) return;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length <= 0) return;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = simulated ? '#b34300' : '#0068d9';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
  const nx = -dy / length;
  const ny = dx / length;
  ctx.font = 'bold 12px sans-serif';
  ctx.textAlign = nx < 0 ? 'right' : 'left';
  ctx.textBaseline = 'middle';
  for (const { point, minutes } of markers) {
    const distance = nauticalMiles * minutes / 60;
    const time = minutes === 60 ? '1 h' : `${minutes} min`;
    ctx.beginPath();
    ctx.moveTo(point.x - nx * 4, point.y - ny * 4);
    ctx.lineTo(point.x + nx * 4, point.y + ny * 4);
    ctx.lineWidth = 2;
    ctx.strokeStyle = simulated ? '#b34300' : '#0068d9';
    ctx.stroke();
    const text = `${Number(distance.toFixed(2))} NM (${time})`;
    const x = point.x + nx * 8;
    const y = point.y + ny * 8;
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = simulated ? '#b34300' : '#0068d9';
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

function drawPositionIcon(ctx: CanvasRenderingContext2D, x: number, y: number, dpr: number, simulated: boolean, course?: number) {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, x, y);
  ctx.save();
  ctx.beginPath();
  if (course !== undefined && Number.isFinite(course) && course >= 0 && course < 360) {
    ctx.rotate(course * Math.PI / 180);
    ctx.moveTo(0, -17);
    ctx.lineTo(8, -4);
    ctx.lineTo(7, 13);
    ctx.lineTo(-7, 13);
    ctx.lineTo(-8, -4);
    ctx.closePath();
  } else {
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
  }
  ctx.fillStyle = simulated ? '#b34300' : '#0068d9';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = simulated ? '#702800' : '#004181';
  ctx.stroke();
  ctx.restore();
  if (simulated) {
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff';
    ctx.strokeText('DEMO', 20, -12);
    ctx.fillStyle = '#b34300';
    ctx.fillText('DEMO', 20, -12);
  }
  ctx.restore();
}

function drawPlaceholder(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = SEA_COLOR;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(11, 61, 107, 0.15)';
  ctx.lineWidth = 1;
  const step = 80;
  ctx.beginPath();
  for (let x = 0; x <= w; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
  }
  for (let y = 0; y <= h; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
  }
  ctx.stroke();
}
