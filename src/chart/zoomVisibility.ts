import { chartDetailCode, type ChartFile } from './chartFile';

export interface ZoomVisibilitySettings {
  enabled: boolean;
  oneCharacterMaxNm: number | null;
  twoCharactersMaxNm: number;
  threeCharactersMaxNm: number;
  fourCharactersMaxNm: number;
}

export const DEFAULT_ZOOM_VISIBILITY: ZoomVisibilitySettings = {
  enabled: true,
  oneCharacterMaxNm: null,
  twoCharactersMaxNm: 30,
  threeCharactersMaxNm: 15,
  fourCharactersMaxNm: 5,
};

export function isZoomVisibilitySettings(value: unknown): value is ZoomVisibilitySettings {
  if (!value || typeof value !== 'object') return false;
  return 'enabled' in value && typeof value.enabled === 'boolean' &&
    'oneCharacterMaxNm' in value &&
    (value.oneCharacterMaxNm === null || (typeof value.oneCharacterMaxNm === 'number' && Number.isFinite(value.oneCharacterMaxNm))) &&
    'twoCharactersMaxNm' in value && typeof value.twoCharactersMaxNm === 'number' &&
    'threeCharactersMaxNm' in value && typeof value.threeCharactersMaxNm === 'number' &&
    'fourCharactersMaxNm' in value && typeof value.fourCharactersMaxNm === 'number' &&
    Number.isFinite(value.twoCharactersMaxNm) &&
    Number.isFinite(value.threeCharactersMaxNm) &&
    Number.isFinite(value.fourCharactersMaxNm) && value.fourCharactersMaxNm > 0 &&
    value.threeCharactersMaxNm > value.fourCharactersMaxNm &&
    value.twoCharactersMaxNm > value.threeCharactersMaxNm &&
    (value.oneCharacterMaxNm === null || value.oneCharacterMaxNm > value.twoCharactersMaxNm);
}

export function migrateLegacyZoomVisibility(saved: unknown): ZoomVisibilitySettings | undefined {
  if (!saved || typeof saved !== 'object' || !('enabled' in saved) || typeof saved.enabled !== 'boolean') return undefined;
  const value = 'oneDigitFrom' in saved ? saved : { ...saved, oneDigitFrom: 0 };
  const valid = 'oneDigitFrom' in value && typeof value.oneDigitFrom === 'number' &&
    'twoDigitsFrom' in value && typeof value.twoDigitsFrom === 'number' &&
    'threeDigitsFrom' in value && typeof value.threeDigitsFrom === 'number' &&
    'fourDigitsFrom' in value && typeof value.fourDigitsFrom === 'number' &&
    Number.isFinite(value.oneDigitFrom) && value.oneDigitFrom >= 0 &&
    Number.isFinite(value.twoDigitsFrom) && value.twoDigitsFrom > value.oneDigitFrom &&
    Number.isFinite(value.threeDigitsFrom) && value.threeDigitsFrom > value.twoDigitsFrom &&
    Number.isFinite(value.fourDigitsFrom) && value.fourDigitsFrom > value.threeDigitsFrom;
  return valid ? { ...DEFAULT_ZOOM_VISIBILITY, enabled: saved.enabled } : undefined;
}

export function chartAllowedAtSpan(chart: ChartFile, verticalNm: number | undefined, settings: ZoomVisibilitySettings): boolean {
  if (!settings.enabled) return true;
  const characterCount = chartDetailCode(chart)?.length;
  if (characterCount === 1 && settings.oneCharacterMaxNm === null) return true;
  if (verticalNm === undefined || !Number.isFinite(verticalNm) || verticalNm <= 0) return false;
  // Mercator round trips can place an exact NM limit slightly above the threshold.
  const within = (limit: number) => verticalNm <= limit + 1e-9 * Math.max(1, limit);
  switch (characterCount) {
    case 1: return settings.oneCharacterMaxNm !== null && within(settings.oneCharacterMaxNm);
    case 2: return within(settings.twoCharactersMaxNm);
    case 3: return within(settings.threeCharactersMaxNm);
    case 4: return within(settings.fourCharactersMaxNm);
    default: return false;
  }
}
