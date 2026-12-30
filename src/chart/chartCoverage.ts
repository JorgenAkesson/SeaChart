import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';
import type { Bounds } from './ChartLayer';
import type { ChartFile } from './chartFile';
import { chartAllowedAtSpan, type ZoomVisibilitySettings } from './zoomVisibility';

export interface CoverageLayer {
  chart: ChartFile;
  visible: boolean;
  bounds: Bounds;
  coverage: MultiPolygon;
}

export interface CoverageSelection<T> {
  allowed: T[];
  fallback: { layer: T; region: MultiPolygon }[];
}

export function selectChartCoverage<T extends CoverageLayer>(
  layers: T[], viewport: Polygon, verticalNm: number | undefined, settings: ZoomVisibilitySettings,
): CoverageSelection<T> {
  const enabled = layers.filter((layer) => layer.visible);
  const allowed = enabled.filter((layer) => chartAllowedAtSpan(layer.chart, verticalNm, settings));
  const candidates = enabled.filter((layer) => !chartAllowedAtSpan(layer.chart, verticalNm, settings));
  if (!candidates.length) return { allowed, fallback: [] };

  const points = viewport[0];
  const bounds = {
    x0: Math.min(...points.map(([x]) => x)),
    y0: Math.min(...points.map(([, y]) => y)),
    x1: Math.max(...points.map(([x]) => x)),
    y1: Math.max(...points.map(([, y]) => y)),
  };
  const inView = (layer: T) => layer.bounds.x1 > bounds.x0 && layer.bounds.x0 < bounds.x1 &&
    layer.bounds.y1 > bounds.y0 && layer.bounds.y0 < bounds.y1;
  const ordered = candidates.filter(inView).map((layer, index) => ({ layer, index }))
    .sort((a, b) => (b.layer.chart.kap?.scale ?? 0) - (a.layer.chart.kap?.scale ?? 0) || b.index - a.index);
  if (!ordered.length) return { allowed, fallback: [] };
  const clipped = (layer: T) => layer.coverage.length ? polygonClipping.intersection(layer.coverage, viewport) : [];
  const allowedRegions = allowed.filter(inView).map(clipped).filter((region) => region.length);
  let covered = allowedRegions.length ? polygonClipping.union(allowedRegions[0], ...allowedRegions.slice(1)) : [];
  const fallback: CoverageSelection<T>['fallback'] = [];
  for (const { layer } of ordered) {
    const footprint = clipped(layer);
    if (!footprint.length) continue;
    const region = covered.length ? polygonClipping.difference(footprint, covered) : footprint;
    if (!region.length) continue;
    fallback.push({ layer, region });
    covered = covered.length ? polygonClipping.union(covered, region) : region;
  }
  return { allowed, fallback };
}
