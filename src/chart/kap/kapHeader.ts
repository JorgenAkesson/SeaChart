export interface KapRef {
  x: number;
  y: number;
  lat: number;
  lon: number;
}

export interface KapHeader {
  name?: string;
  scale?: number;
  width?: number;
  height?: number;
  datum?: string;
  projection?: string;
  depthUnits?: string;
  /** Palette from the RGB/ records: index -> [r, g, b]. */
  palette: Map<number, [number, number, number]>;
  /** Georeference points (pixel <-> lat/lon) from REF/ records. */
  refs: KapRef[];
  /** Chart border polygon from PLY/ records. */
  border: { lat: number; lon: number }[];
  /** Raw header records, e.g. { BSB: ['NA=...,NU=...,RA=...'], RGB: ['1,255,255,255', ...] } */
  records: Record<string, string[]>;
}

export type HeaderRecords = Record<string, string[]>;

/**
 * Splits BSB-style text ("XXX/value" lines) into records. Continuation lines start with a
 * space and are appended with a comma (same as GDAL). Lines starting with '!' are comments.
 */
export function parseHeaderRecords(text: string): HeaderRecords {
  const records: HeaderRecords = {};
  let current: string | undefined;
  for (const rawLine of text.split(/\r\n|\n\r|\r|\n/)) {
    if (!rawLine.trim() || rawLine.startsWith('!')) continue;
    if (rawLine.startsWith(' ') && current) {
      const list = records[current];
      list[list.length - 1] += ',' + rawLine.trim();
      continue;
    }
    if (rawLine.length < 4 || rawLine[3] !== '/') {
      current = undefined;
      continue;
    }
    current = rawLine.slice(0, 3).toUpperCase();
    (records[current] ??= []).push(rawLine.slice(4).trim());
  }
  return records;
}

/** Reads `KEY=value` from a comma-separated record value. */
export function valueField(value: string, key: string): string | undefined {
  const m = value.match(new RegExp(`(?:^|,)\\s*${key}=([^,]*)`, 'i'));
  return m ? m[1].trim() : undefined;
}

/** Reads `KEY=value` from the first matching record of the given type. */
export function recordField(records: HeaderRecords, record: string, key: string): string | undefined {
  for (const value of records[record] ?? []) {
    const v = valueField(value, key);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Parses the text part of a KAP file (everything before the 0x1A 0x00 marker). */
export function parseKapHeader(text: string): KapHeader {
  const records = parseHeaderRecords(text);
  const field = (record: string, key: string) => recordField(records, record, key);

  // BSB/ uses RA=width,height; the older NOS/ format uses RA=x0,y0,width,height.
  let width: number | undefined;
  let height: number | undefined;
  for (const [record, offset] of [['BSB', 0], ['NOS', 2]] as const) {
    for (const value of records[record] ?? []) {
      const m = value.match(/(?:^|,)\s*RA=([\d\s,]+)/);
      const nums = m?.[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number);
      if (nums && nums.length >= offset + 2) {
        width ??= nums[offset];
        height ??= nums[offset + 1];
      }
    }
  }

  const numbers = (value: string) => value.split(',').map((s) => Number(s.trim()));

  const palette = new Map<number, [number, number, number]>();
  for (const value of records['RGB'] ?? []) {
    const [i, r, g, b] = numbers(value);
    if (Number.isInteger(i) && i >= 0 && i < 256) palette.set(i, [r | 0, g | 0, b | 0]);
  }

  const refs: KapRef[] = [];
  for (const value of records['REF'] ?? []) {
    const [, x, y, lat, lon] = numbers(value);
    if ([x, y, lat, lon].every(Number.isFinite)) refs.push({ x, y, lat, lon });
  }

  const border: { lat: number; lon: number }[] = [];
  for (const value of records['PLY'] ?? []) {
    const [, lat, lon] = numbers(value);
    if (Number.isFinite(lat) && Number.isFinite(lon)) border.push({ lat, lon });
  }

  const scale = field('KNP', 'SC');
  return {
    name: field('BSB', 'NA') ?? field('NOS', 'NA'),
    scale: scale && Number.isFinite(Number(scale)) ? Number(scale) : undefined,
    width,
    height,
    datum: field('KNP', 'GD'),
    projection: field('KNP', 'PR'),
    depthUnits: field('KNP', 'UN'),
    palette,
    refs,
    border,
    records,
  };
}
