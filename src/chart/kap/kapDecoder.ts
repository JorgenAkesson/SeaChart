import { parseKapHeader, type KapHeader } from './kapHeader';

/** Decoded KAP raster: one palette index per pixel plus a palette of packed RGBA colours. */
export interface KapRaster {
  width: number;
  height: number;
  /** Palette index per pixel, row-major. */
  indices: Uint8Array;
  /** Packed little-endian RGBA (0xAABBGGRR) per palette index; unused entries are transparent. */
  palette: Uint32Array;
}

/** Downscaled RGBA copy of the raster; `level` n is 1/2^n of the original size. */
export interface RgbaLevel {
  level: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const PLAIN_SIGNATURES = [ascii('BSB/'), ascii('NOS/')];
/** NO1 files are obfuscated by adding 9 to every byte. */
const NO1_SIGNATURES = PLAIN_SIGNATURES.map((sig) => sig.map((b) => (b + 9) & 0xff));

function containsBytes(data: Uint8Array, needle: number[], limit: number): boolean {
  const end = Math.min(data.length, limit) - needle.length;
  outer: for (let i = 0; i <= end; i++) {
    for (let j = 0; j < needle.length; j++) if (data[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const hasAny = (data: Uint8Array, signatures: number[][]) => signatures.some((sig) => containsBytes(data, sig, 1000));

export function isKapFile(data: Uint8Array): boolean {
  return hasAny(data, PLAIN_SIGNATURES) || hasAny(data, NO1_SIGNATURES);
}

/** Returns plain KAP bytes, undoing the NO1 obfuscation if present. */
export function normalizeKapBytes(data: Uint8Array): Uint8Array {
  if (!hasAny(data, PLAIN_SIGNATURES) && hasAny(data, NO1_SIGNATURES)) {
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) out[i] = (data[i] - 9) & 0xff;
    return out;
  }
  return data;
}

/** Position of the 0x1A 0x00 sequence that ends the text header, or -1. */
export function findKapDataMarker(data: Uint8Array): number {
  for (let i = 0; i < data.length - 1; i++) {
    if (data[i] === 0x1a && data[i + 1] === 0x00) return i;
  }
  return -1;
}

export function readKapHeader(data: Uint8Array): KapHeader | undefined {
  const marker = findKapDataMarker(data);
  if (marker < 0) return undefined;
  return parseKapHeader(new TextDecoder('latin1').decode(data.subarray(0, marker)));
}

function readU32BE(data: Uint8Array, pos: number): number {
  return ((data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3]) >>> 0;
}

/** Row offsets from the index table at the end of the file, or null if it's missing/invalid. */
function readRowIndex(data: Uint8Array, firstRow: number, height: number): Uint32Array | null {
  const len = data.length;
  if (len < firstRow + 4) return null;
  const table = readU32BE(data, len - 4);
  if (table <= firstRow || table + 4 * height > len - 4) return null;
  const offsets = new Uint32Array(height);
  for (let i = 0; i < height; i++) {
    const o = readU32BE(data, table + 4 * i);
    if (o < firstRow || o >= table) return null;
    offsets[i] = o;
  }
  return offsets;
}

export interface KapRowReader {
  width: number;
  height: number;
  palette: Uint32Array;
  readRow: (row: number, output: Uint8Array) => void;
}

/** Reads compressed rows without allocating a whole-chart raster. */
export function openKapRows(data: Uint8Array): KapRowReader {
  const marker = findKapDataMarker(data);
  if (marker < 0) throw new Error('Not a KAP file: no end-of-header marker found.');
  const header = parseKapHeader(new TextDecoder('latin1').decode(data.subarray(0, marker)));
  const width = header.width ?? 0;
  const height = header.height ?? 0;
  if (width <= 0 || height <= 0) throw new Error('KAP header has no valid raster size (RA=).');
  if (header.palette.size === 0) throw new Error('KAP header has no colour palette (RGB/).');

  let depth = data[marker + 2];
  // Some USGS files store the bit depth as an ASCII digit.
  if (depth >= 0x31 && depth <= 0x38) depth -= 0x30;
  if (!(depth >= 1 && depth <= 7)) throw new Error(`Unsupported KAP bit depth: ${depth}.`);

  const palette = new Uint32Array(256);
  for (const [i, [r, g, b]] of header.palette) palette[i] = (0xff << 24) | (b << 16) | (g << 8) | r;

  const len = data.length;
  const shift = 7 - depth;
  const valueMask = ((1 << depth) - 1) << shift;
  const countMask = (1 << shift) - 1;

  /** Reads a row number (variable-length 7-bit big-endian integer); returns [value, nextPos]. */
  const readRowMarker = (start: number, skipZeros: boolean): [number, number] => {
    let pos = start;
    let b: number;
    let value = 0;
    do {
      b = data[pos++];
      // Some files pad rows with extra zeros before the row number.
      while (skipZeros && value === 0 && b === 0 && pos < len) b = data[pos++];
      value = value * 128 + (b & 0x7f);
    } while (b & 0x80 && pos < len);
    return [value, pos];
  };

  /**
   * Decodes one row and returns the position after it. `limit` is the next row's offset when
   * an index table is available; it's used (like GDAL) to recover rows containing a stray 0 byte.
   */
  const decodeRow = (start: number, row: number, output: Uint8Array, limit?: number): number => {
    let pos = readRowMarker(start, row !== 0)[1];
    let px = 0;
    const end = width;
    for (;;) {
      while (pos < len) {
        let b = data[pos++];
        if (b === 0) break;
        const value = (b & valueMask) >> shift;
        let run = b & countMask;
        while (b & 0x80 && pos < len) {
          b = data[pos++];
          run = run * 128 + (b & 0x7f);
        }
        let n = run + 1;
        if (px + n > end) n = end - px;
        if (n === 1) output[px] = value;
        else if (n > 0) output.fill(value, px, px + n);
        px += n;
      }
      // Complete (or just one pixel short, which some charts are): done.
      if (px >= end - 1 || pos >= len || row === height - 1) return pos;
      if (limit !== undefined) {
        if (pos >= limit) return pos;
      } else {
        // Row 'row' is 0-based; the next row's marker is row+2 (1-based) or row+1 (old 0-based files).
        const next = readRowMarker(pos, false)[0];
        if (next === row + 2 || next === row + 1) return pos;
      }
      // The 0 byte was inside the row data: keep filling this row.
    }
  };

  const firstRow = marker + 3;
  const rowIndex = readRowIndex(data, firstRow, height);
  const offsets = rowIndex ?? new Uint32Array(height);
  let indexedRows = 0;
  let nextOffset = firstRow;
  return {
    width, height, palette,
    readRow(row, output) {
      if (!Number.isInteger(row) || row < 0 || row >= height || output.length !== width) throw new Error('Invalid KAP row request.');
      output.fill(0);
      if (rowIndex) {
        decodeRow(offsets[row], row, output, row + 1 < height ? offsets[row + 1] : undefined);
      } else if (row < indexedRows) {
        decodeRow(offsets[row], row, output, row + 1 < indexedRows ? offsets[row + 1] : undefined);
      } else {
        while (indexedRows <= row) {
          output.fill(0);
          offsets[indexedRows] = nextOffset;
          if (nextOffset < len) nextOffset = decodeRow(nextOffset, indexedRows, output);
          indexedRows++;
        }
      }
    },
  };
}

/** Decodes a (normalized) KAP file into palette indices. */
export function decodeKap(data: Uint8Array): KapRaster {
  const reader = openKapRows(data);
  const { width, height, palette } = reader;
  const indices = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) reader.readRow(row, indices.subarray(row * width, (row + 1) * width));
  return { width, height, indices, palette };
}

export interface KapTile {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

/** Box-filters just one tile, using a single source row as scratch space. */
export function decodeKapTile(reader: KapRowReader, level: number, tx: number, ty: number, tileSize = 512): KapTile {
  const { width, height, palette } = reader;
  if (!Number.isInteger(level) || level < 0 || level > Math.ceil(Math.log2(Math.max(width, height))) ||
    !Number.isInteger(tx) || tx < 0 || !Number.isInteger(ty) || ty < 0 ||
    !Number.isInteger(tileSize) || tileSize < 1 || tileSize > 512) throw new Error('Invalid KAP tile request.');
  const factor = 2 ** level;
  const x0 = tx * tileSize;
  const y0 = ty * tileSize;
  const tw = Math.min(tileSize, Math.ceil(width / factor) - x0);
  const th = Math.min(tileSize, Math.ceil(height / factor) - y0);
  if (tw <= 0 || th <= 0) throw new Error('KAP tile is outside the chart.');
  const rgba = new Uint8ClampedArray(tw * th * 4);
  const row = new Uint8Array(width);
  const sums = new Float64Array(tw * 3);
  const opaque = new Uint32Array(tw);
  const sx0 = x0 * factor;
  const sx1 = Math.min(width, (x0 + tw) * factor);
  for (let y = 0; y < th; y++) {
    sums.fill(0);
    opaque.fill(0);
    const sy0 = (y0 + y) * factor;
    const sy1 = Math.min(height, sy0 + factor);
    for (let sy = sy0; sy < sy1; sy++) {
      reader.readRow(sy, row);
      for (let x = 0, sx = sx0; sx < sx1; x++) {
        const end = Math.min(sx1, sx + factor);
        let red = 0, green = 0, blue = 0, count = 0;
        for (; sx < end; sx++) {
          const color = palette[row[sx]];
          if (!(color >>> 24)) continue;
          red += color & 0xff;
          green += (color >>> 8) & 0xff;
          blue += (color >>> 16) & 0xff;
          count++;
        }
        const i = x * 3;
        sums[i] += red;
        sums[i + 1] += green;
        sums[i + 2] += blue;
        opaque[x] += count;
      }
    }
    for (let x = 0; x < tw; x++) {
      const count = opaque[x];
      if (!count) continue;
      const i = (y * tw + x) * 4;
      rgba[i] = sums[x * 3] / count;
      rgba[i + 1] = sums[x * 3 + 1] / count;
      rgba[i + 2] = sums[x * 3 + 2] / count;
      rgba[i + 3] = 255 * count / ((Math.min(width, (x0 + x + 1) * factor) - (x0 + x) * factor) * (sy1 - sy0));
    }
  }
  return { width: tw, height: th, rgba };
}

/** Halves an RGBA image with alpha-weighted 2x2 averaging. */
function downsample(
  src: Uint8ClampedArray<ArrayBuffer>,
  w: number,
  h: number,
): { rgba: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } {
  const ow = Math.ceil(w / 2);
  const oh = Math.ceil(h / 2);
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let oy = 0; oy < oh; oy++) {
    const y0 = oy * 2;
    const y1 = Math.min(y0 + 1, h - 1);
    for (let ox = 0; ox < ow; ox++) {
      const x0 = ox * 2;
      const x1 = Math.min(x0 + 1, w - 1);
      const i0 = (y0 * w + x0) * 4;
      const i1 = (y0 * w + x1) * 4;
      const i2 = (y1 * w + x0) * 4;
      const i3 = (y1 * w + x1) * 4;
      const a0 = src[i0 + 3], a1 = src[i1 + 3], a2 = src[i2 + 3], a3 = src[i3 + 3];
      const a = a0 + a1 + a2 + a3;
      const r = src[i0] * a0 + src[i1] * a1 + src[i2] * a2 + src[i3] * a3;
      const g = src[i0 + 1] * a0 + src[i1 + 1] * a1 + src[i2 + 1] * a2 + src[i3 + 1] * a3;
      const b = src[i0 + 2] * a0 + src[i1 + 2] * a1 + src[i2 + 2] * a2 + src[i3 + 2] * a3;
      const o = (oy * ow + ox) * 4;
      if (a > 0) {
        out[o] = r / a;
        out[o + 1] = g / a;
        out[o + 2] = b / a;
        out[o + 3] = a / 4;
      }
    }
  }
  return { rgba: out, width: ow, height: oh };
}

/**
 * Builds pre-scaled RGBA levels starting at 1/4 size, halving until the image fits in `maxDim`.
 * Levels 0 and 1 are rendered directly from the palette indices, so they aren't stored.
 */
export function buildOverviews(raster: KapRaster, maxDim = 1024): RgbaLevel[] {
  const { width: w, height: h, indices, palette } = raster;
  if (Math.max(Math.ceil(w / 2), Math.ceil(h / 2)) <= maxDim) return [];

  // Level 2 straight from the indices: alpha-weighted 4x4 box filter.
  const f = 4;
  let lw = Math.ceil(w / f);
  let lh = Math.ceil(h / f);
  let rgba = new Uint8ClampedArray(lw * lh * 4);
  const sums = new Float64Array(lw * 3);
  const opaque = new Uint32Array(lw);
  const total = new Uint32Array(lw);
  for (let oy = 0; oy < lh; oy++) {
    sums.fill(0);
    opaque.fill(0);
    total.fill(0);
    const yEnd = Math.min(h, (oy + 1) * f);
    for (let sy = oy * f; sy < yEnd; sy++) {
      const base = sy * w;
      for (let sx = 0; sx < w; sx++) {
        const c = palette[indices[base + sx]];
        const ox = sx >> 2;
        total[ox]++;
        if (c >>> 24) {
          const k = ox * 3;
          sums[k] += c & 0xff;
          sums[k + 1] += (c >>> 8) & 0xff;
          sums[k + 2] += (c >>> 16) & 0xff;
          opaque[ox]++;
        }
      }
    }
    for (let ox = 0; ox < lw; ox++) {
      const n = opaque[ox];
      if (!n) continue;
      const o = (oy * lw + ox) * 4;
      rgba[o] = sums[ox * 3] / n;
      rgba[o + 1] = sums[ox * 3 + 1] / n;
      rgba[o + 2] = sums[ox * 3 + 2] / n;
      rgba[o + 3] = (255 * n) / total[ox];
    }
  }

  const levels: RgbaLevel[] = [{ level: 2, width: lw, height: lh, rgba }];
  let level = 2;
  while (Math.max(lw, lh) > maxDim) {
    ({ rgba, width: lw, height: lh } = downsample(rgba, lw, lh));
    levels.push({ level: ++level, width: lw, height: lh, rgba });
  }
  return levels;
}
