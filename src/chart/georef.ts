import type { KapRef } from './kap/kapHeader';

export type Point = { x: number; y: number };

/** 2D affine transform in canvas order: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export const applyAffine = (m: Affine, x: number, y: number): Point => ({
  x: m.a * x + m.c * y + m.e,
  y: m.b * x + m.d * y + m.f,
});

/** Returns outer ∘ inner (apply inner first). */
export function composeAffine(outer: Affine, inner: Affine): Affine {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

export function invertAffine(m: Affine): Affine | undefined {
  const det = m.a * m.d - m.b * m.c;
  if (!det || !Number.isFinite(det)) return undefined;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

const toMercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const fromMercY = (y: number) => (Math.atan(Math.sinh(y)) * 180) / Math.PI;

/**
 * World coordinates shared by all charts: Mercator with x = longitude in degrees and
 * y = -(Mercator northing) scaled to degrees, so y grows southwards like screen pixels.
 */
export const latLonToWorld = (lat: number, lon: number): Point => ({ x: lon, y: (-toMercY(lat) * 180) / Math.PI });
export const worldToLatLon = (x: number, y: number) => ({
  lat: fromMercY((-y * Math.PI) / 180),
  lon: ((((x + 180) % 360) + 360) % 360) - 180,
});

/** Ground distance along the screen's vertical centreline, including map rotation. */
export function verticalMapSpanNm(topY: number, bottomY: number, rotation = 0): number | undefined {
  if (!Number.isFinite(topY) || !Number.isFinite(bottomY) || !Number.isFinite(rotation)) return undefined;
  const center = (topY + bottomY) / 2;
  const span = Math.abs(bottomY - topY);
  const cosine = Math.abs(Math.cos(rotation));
  const top = worldToLatLon(0, center - span * cosine / 2).lat;
  const bottom = worldToLatLon(0, center + span * cosine / 2).lat;
  const degrees = cosine > 1e-6
    ? Math.abs(top - bottom) / cosine
    : span * Math.cos(worldToLatLon(0, center).lat * Math.PI / 180);
  const nm = degrees * Math.PI / 180 * 6_371_008.8 / 1852;
  return nm > 0 && Number.isFinite(nm) ? nm : undefined;
}

export interface NauticalScaleBar {
  width: number;
  nauticalMiles: number;
}

/** Local ground distance at this Mercator northing, in CSS pixels and nautical miles. */
export function nauticalScaleBar(worldY: number, pixelsPerDegree: number, maxWidth: number): NauticalScaleBar | undefined {
  if (!Number.isFinite(worldY) || !Number.isFinite(pixelsPerDegree) || pixelsPerDegree <= 0 ||
    !Number.isFinite(maxWidth) || maxWidth <= 0) return undefined;
  const { lat } = worldToLatLon(0, worldY);
  const nmPerPixel = (Math.PI * 6_371_008.8 / 180) * Math.cos(lat * Math.PI / 180) / (1852 * pixelsPerDegree);
  const maxNm = maxWidth * nmPerPixel;
  if (!Number.isFinite(maxNm) || maxNm <= 0) return undefined;
  const unit = 10 ** Math.floor(Math.log10(maxNm));
  const fraction = maxNm / unit;
  const nauticalMiles = (fraction >= 5 ? 5 : fraction >= 2 ? 2 : 1) * unit;
  return { width: nauticalMiles / nmPerPixel, nauticalMiles };
}

/** Shifts a longitude by ±360° so it lies within 180° of `near` (charts crossing the date line). */
export const unwrapLon = (lon: number, near: number) => lon + 360 * Math.round((near - lon) / 360);

/** Solves the 3x3 system m·v = r with Gaussian elimination; returns undefined if singular. */
function solve3(m: number[][], r: number[]): number[] | undefined {
  const a = m.map((row, i) => [...row, r[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let i = c + 1; i < 3; i++) if (Math.abs(a[i][c]) > Math.abs(a[p][c])) p = i;
    if (Math.abs(a[p][c]) < 1e-12) return undefined;
    [a[c], a[p]] = [a[p], a[c]];
    for (let i = 0; i < 3; i++) {
      if (i === c) continue;
      const f = a[i][c] / a[c][c];
      for (let k = c; k < 4; k++) a[i][k] -= f * a[c][k];
    }
  }
  return a.map((row, i) => row[3] / row[i]);
}

/**
 * Fits a chart pixel -> world transform to the chart's REF points (least-squares affine fit in
 * Mercator space). Accurate enough for overlaying charts and position read-out.
 */
export function fitPixelToWorld(refs: KapRef[]): Affine | undefined {
  if (refs.length < 3) return undefined;
  const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const atX = [0, 0, 0];
  const atY = [0, 0, 0];
  for (const ref of refs) {
    const row = [1, ref.x, ref.y];
    const w = latLonToWorld(ref.lat, unwrapLon(ref.lon, refs[0].lon));
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) ata[i][j] += row[i] * row[j];
      atX[i] += row[i] * w.x;
      atY[i] += row[i] * w.y;
    }
  }
  const xc = solve3(ata, atX);
  const yc = solve3(ata, atY);
  if (!xc || !yc) return undefined;
  const m = { a: xc[1], b: yc[1], c: xc[2], d: yc[2], e: xc[0], f: yc[0] };
  return Object.values(m).every(Number.isFinite) && invertAffine(m) ? m : undefined;
}

function formatDegMin(value: number, pos: string, neg: string, degDigits: number): string {
  const hemi = value >= 0 ? pos : neg;
  const abs = Math.abs(value);
  let deg = Math.floor(abs);
  let min = (abs - deg) * 60;
  if (min >= 59.9995) {
    deg += 1;
    min = 0;
  }
  return `${String(deg).padStart(degDigits, '0')}°${min.toFixed(3).padStart(6, '0')}′ ${hemi}`;
}

export function formatLatLon(lat: number, lon: number): string {
  return `${formatDegMin(lat, 'N', 'S', 2)}  ${formatDegMin(lon, 'E', 'W', 3)}`;
}
