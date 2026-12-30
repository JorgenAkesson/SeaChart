import type { ChartFile } from './chartFile';

export interface ZoomVisibilitySettings {
  enabled: boolean;
  overviewScale: number;
  coastalScale: number;
  detailScale: number;
  coastalMaxNm: number;
  detailMaxNm: number;
  harbourMaxNm: number;
}

export const DEFAULT_ZOOM_VISIBILITY: ZoomVisibilitySettings = {
  enabled: true,
  overviewScale: 1_000_000,
  coastalScale: 200_000,
  detailScale: 50_000,
  coastalMaxNm: 30,
  detailMaxNm: 15,
  harbourMaxNm: 5,
};

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function isZoomVisibilitySettings(value: unknown): value is ZoomVisibilitySettings {
  if (!value || typeof value !== 'object') return false;
  return 'enabled' in value && typeof value.enabled === 'boolean' &&
    'overviewScale' in value && positive(value.overviewScale) &&
    'coastalScale' in value && positive(value.coastalScale) &&
    'detailScale' in value && positive(value.detailScale) &&
    'coastalMaxNm' in value && positive(value.coastalMaxNm) &&
    'detailMaxNm' in value && positive(value.detailMaxNm) &&
    'harbourMaxNm' in value && positive(value.harbourMaxNm) &&
    value.overviewScale > value.coastalScale && value.coastalScale > value.detailScale &&
    value.coastalMaxNm > value.detailMaxNm && value.detailMaxNm > value.harbourMaxNm;
}

export function migrateLegacyZoomVisibility(saved: unknown): ZoomVisibilitySettings | undefined {
  if (!saved || typeof saved !== 'object' || !('enabled' in saved) || typeof saved.enabled !== 'boolean') return undefined;
  const v = saved as Record<string, unknown>;
  const validNm = (v.oneCharacterMaxNm === null || positive(v.oneCharacterMaxNm)) &&
    positive(v.twoCharactersMaxNm) && positive(v.threeCharactersMaxNm) && positive(v.fourCharactersMaxNm) &&
    v.twoCharactersMaxNm > v.threeCharactersMaxNm && v.threeCharactersMaxNm > v.fourCharactersMaxNm &&
    (v.oneCharacterMaxNm === null || (positive(v.oneCharacterMaxNm) && v.oneCharacterMaxNm > v.twoCharactersMaxNm));
  const one = v.oneDigitFrom === undefined ? 0 : v.oneDigitFrom;
  const validMultiplier = typeof one === 'number' && Number.isFinite(one) && one >= 0 &&
    positive(v.twoDigitsFrom) && positive(v.threeDigitsFrom) && positive(v.fourDigitsFrom) &&
    v.twoDigitsFrom > one && v.threeDigitsFrom > v.twoDigitsFrom && v.fourDigitsFrom > v.threeDigitsFrom;
  return validNm || validMultiplier ? { ...DEFAULT_ZOOM_VISIBILITY, enabled: saved.enabled } : undefined;
}

export function chartHasValidScale(chart: ChartFile): boolean {
  return positive(chart.kap?.scale);
}

export function chartAllowedAtSpan(chart: ChartFile, verticalNm: number | undefined, settings: ZoomVisibilitySettings): boolean {
  const scale = chart.kap?.scale;
  if (!settings.enabled || !positive(scale)) return true;
  if (scale >= settings.overviewScale) return true;
  if (verticalNm === undefined || !Number.isFinite(verticalNm) || verticalNm <= 0) return false;
  const limit = scale >= settings.coastalScale ? settings.coastalMaxNm :
    scale >= settings.detailScale ? settings.detailMaxNm : settings.harbourMaxNm;
  // Allow floating-point round trips at an exact NM boundary.
  return verticalNm <= limit + 1e-9 * Math.max(1, limit);
}

export function visibleChartLayers<T extends { chart: ChartFile; visible: boolean }>(
  layers: T[], verticalNm: number | undefined, settings: ZoomVisibilitySettings,
): T[] {
  const enabled = layers.filter((layer) => layer.visible);
  const allowed = enabled.filter((layer) => chartAllowedAtSpan(layer.chart, verticalNm, settings));
  if (allowed.length || !enabled.length) return allowed;
  const largestScale = enabled.reduce((largest, layer) => Math.max(largest, layer.chart.kap?.scale ?? 0), 0);
  return enabled.filter((layer) => layer.chart.kap?.scale === largestScale);
}
