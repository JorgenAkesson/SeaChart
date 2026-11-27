export interface SavedMapView {
  center: { x: number; y: number };
  /** CSS pixels per world unit, independent of screen size and device pixel ratio. */
  scale: number;
  geo: boolean;
  focus?: { x: number; y: number };
}

const storageKey = 'seachart.mapView';

export function isSavedMapView(value: unknown): value is SavedMapView {
  if (!value || typeof value !== 'object') return false;
  return 'center' in value && !!value.center && typeof value.center === 'object' &&
    'x' in value.center && typeof value.center.x === 'number' && Number.isFinite(value.center.x) &&
    'y' in value.center && typeof value.center.y === 'number' && Number.isFinite(value.center.y) &&
    'scale' in value && typeof value.scale === 'number' && Number.isFinite(value.scale) && value.scale > 0 &&
    'geo' in value && typeof value.geo === 'boolean' &&
    (!('focus' in value) || (value.geo && !!value.focus && typeof value.focus === 'object' &&
      'x' in value.focus && typeof value.focus.x === 'number' && Number.isFinite(value.focus.x) &&
      'y' in value.focus && typeof value.focus.y === 'number' && Number.isFinite(value.focus.y)));
}

export function loadMapView(): SavedMapView | undefined {
  const saved = localStorage.getItem(storageKey);
  if (saved === null) return undefined;
  const value: unknown = JSON.parse(saved);
  if (!isSavedMapView(value)) throw new Error('Saved map view is invalid.');
  return value;
}

// Synchronous storage also preserves the latest view when the app is backgrounded or closed.
export function saveMapView(view: SavedMapView): void {
  if (!isSavedMapView(view)) throw new Error('Map view is invalid.');
  localStorage.setItem(storageKey, JSON.stringify(view));
}
