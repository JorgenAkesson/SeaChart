import { isGeoreferenced, type LayerSpec } from './ChartLayer';

export type PositionMode = 'off' | 'device' | 'demo';

export interface ChartPosition {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
}

export const MAX_POSITION_AGE = 30_000;

export function validPosition(position: ChartPosition, now = Date.now()): boolean {
  return Number.isFinite(position.latitude) && Math.abs(position.latitude) < 90 &&
    Number.isFinite(position.longitude) && Math.abs(position.longitude) <= 180 &&
    Number.isFinite(position.accuracy) && position.accuracy >= 0 &&
    Number.isFinite(position.timestamp) && position.timestamp <= now + 5_000 &&
    now - position.timestamp <= MAX_POSITION_AGE;
}

export function positionChartError(layers: LayerSpec[]): string | undefined {
  const visible = layers.filter((layer) => layer.visible);
  if (!visible.length) return 'Show a georeferenced WGS84 chart to plot your position.';
  if (visible.some((layer) => !isGeoreferenced(layer.chart))) {
    return 'Position cannot be plotted: a visible chart has no usable reference points.';
  }
  if (visible.some((layer) => !/^WGS[\s-]*84$/i.test(layer.chart.kap?.datum?.trim() ?? ''))) {
    return 'Position cannot be plotted: every visible chart must specify the WGS84 datum.';
  }
  return undefined;
}
