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

const COVERAGE_PRECISION = 1e9;

function normalizePolygon(polygon: Polygon): Polygon {
  return polygon.map((ring) => {
    const normalized = ring.map(([x, y]) => [
      Math.round(x * COVERAGE_PRECISION) / COVERAGE_PRECISION,
      Math.round(y * COVERAGE_PRECISION) / COVERAGE_PRECISION,
    ] as [number, number]);
    if (normalized.length && (normalized[0][0] !== normalized.at(-1)![0] ||
      normalized[0][1] !== normalized.at(-1)![1])) {
      normalized.push(normalized[0]);
    }
    return normalized;
  });
}

function normalizeCoverage(coverage: MultiPolygon): MultiPolygon {
  return coverage.map(normalizePolygon);
}

export function selectChartCoverage<T extends CoverageLayer>(
  layers: T[], viewport: Polygon, verticalNm: number | undefined, settings: ZoomVisibilitySettings,
): CoverageSelection<T> {
  const normalizedViewport = normalizePolygon(viewport);
  const enabled = layers.filter((layer) => layer.visible);
  const allowed = enabled.filter((layer) => chartAllowedAtSpan(layer.chart, verticalNm, settings));
  const candidates = enabled.filter((layer) => !chartAllowedAtSpan(layer.chart, verticalNm, settings));
  if (!candidates.length) return { allowed, fallback: [] };

  const points = normalizedViewport[0];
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
  const clipped = (layer: T) => layer.coverage.length
    ? normalizeCoverage(polygonClipping.intersection(normalizeCoverage(layer.coverage), normalizedViewport))
    : [];
  const allowedRegions = allowed.filter(inView).map(clipped).filter((region) => region.length);
  const covered: MultiPolygon[] = [...allowedRegions];
  const fallback: CoverageSelection<T>['fallback'] = [];
  for (const { layer } of ordered) {
    const footprint = clipped(layer);
    if (!footprint.length) continue;
    let region = footprint;
    for (const existing of covered) {
      if (!region.length) break;
      region = normalizeCoverage(polygonClipping.difference(region, existing));
    }
    if (!region.length) continue;
    fallback.push({ layer, region });
    covered.push(region);
  }
  return { allowed, fallback };
}
