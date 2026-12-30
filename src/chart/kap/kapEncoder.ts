import { latLonToWorld, unwrapLon, worldToLatLon } from '../georef';
import { makeKapPalette } from './kapPalette';

export interface ChartCorners {
  north: number;
  south: number;
  west: number;
  east: number;
}

const MAX_MERCATOR_LAT = 85.05112878;

export function chartCornersFromLeft(
  width: number, height: number,
  top: { lat: number; lon: number }, bottom: { lat: number; lon: number },
): ChartCorners {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 ||
    ![top.lat, top.lon, bottom.lat, bottom.lon].every(Number.isFinite) ||
    top.lat > MAX_MERCATOR_LAT || bottom.lat < -MAX_MERCATOR_LAT || top.lat <= bottom.lat ||
    top.lon < -180 || top.lon > 180 || bottom.lon < -180 || bottom.lon > 180) {
    throw new Error('Enter valid top-left and bottom-left WGS84 coordinates for a north-up Mercator image.');
  }
  if (Math.abs(unwrapLon(top.lon, bottom.lon) - bottom.lon) > 1e-9) {
    throw new Error('The left corner longitudes must match for a north-up image.');
  }
  const topY = latLonToWorld(top.lat, top.lon).y;
  const bottomY = latLonToWorld(bottom.lat, bottom.lon).y;
  const span = (bottomY - topY) * (width - 1) / (height - 1);
  if (!Number.isFinite(span) || span <= 0 || span > 180) {
    throw new Error('The calculated chart width must be greater than zero and at most 180 degrees.');
  }
  const corners = {
    north: top.lat,
    south: bottom.lat,
    west: bottom.lon,
    east: worldToLatLon(bottom.lon + span, 0).lon,
  };
  validateChartCorners(corners);
  return corners;
}

export function validateChartCorners(corners: ChartCorners): void {
  const { north, south, west, east } = corners;
  const lonSpan = (east - west + 360) % 360;
  if (![north, south, west, east].every(Number.isFinite) || north > MAX_MERCATOR_LAT ||
    south < -MAX_MERCATOR_LAT || north <= south || west < -180 || west > 180 ||
    east < -180 || east > 180 || lonSpan <= 0 || lonSpan > 180) {
    throw new Error('Enter valid north/south latitudes and west/east longitudes for a north-up Mercator map spanning at most 180 degrees.');
  }
}

export function encodeKap(width: number, height: number, rgba: Uint8ClampedArray, corners: ChartCorners): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 ||
    !Number.isSafeInteger(width * height * 4) || rgba.length !== width * height * 4) {
    throw new Error('The crop must be at least 2 by 2 pixels and match the image data.');
  }
  validateChartCorners(corners);
  const { north, south, west, east } = corners;
  const palette = makeKapPalette(rgba);

  const lines = [
    '! Created from a user-provided image. Not for navigation.',
    'VER/2.0',
    `BSB/NA=Converted image,NU=1,RA=${width},${height},DU=254`,
    'KNP/GD=WGS84,PR=MERCATOR,UN=METERS',
    `REF/1,0,0,${north},${west}`,
    `REF/2,${width - 1},0,${north},${east}`,
    `REF/3,${width - 1},${height - 1},${south},${east}`,
    `REF/4,0,${height - 1},${south},${west}`,
    `PLY/1,${north},${west}`,
    `PLY/2,${north},${east}`,
    `PLY/3,${south},${east}`,
    `PLY/4,${south},${west}`,
  ];
  palette.colors.forEach(([r, g, b], index) => lines.push(`RGB/${index + 1},${r},${g},${b}`));
  let headerText = `${lines.join('\r\n')}\r\n`;
  if (headerText.length < 1000) headerText += `!${' '.repeat(997 - headerText.length > 0 ? 997 - headerText.length : 0)}\r\n`;
  const header = new TextEncoder().encode(headerText);
  let bytes = new Uint8Array(Math.max(4096, header.length + 3));
  let length = 0;
  const write = (value: number) => {
    if (length >= 0xffffffff) throw new Error('The encoded chart exceeds the KAP file size limit.');
    if (length === bytes.length) {
      const next = new Uint8Array(Math.min(bytes.length * 2, 0xffffffff));
      next.set(bytes);
      bytes = next;
    }
    bytes[length++] = value;
  };
  const writeNumber = (value: number) => {
    const groups = [value & 127];
    while ((value = Math.floor(value / 128)) > 0) groups.push(value & 127);
    for (let i = groups.length - 1; i >= 0; i--) write(groups[i] | (i ? 128 : 0));
  };
  const u32 = (value: number) => {
    write((value >>> 24) & 255); write((value >>> 16) & 255); write((value >>> 8) & 255); write(value & 255);
  };
  for (const byte of header) write(byte);
  write(26); write(0); write(7);
  const offsets: number[] = [];
  for (let y = 0; y < height; y++) {
    offsets.push(length);
    writeNumber(y + 1);
    for (let x = 0; x < width;) {
      const color = palette.indexAt((y * width + x) * 4);
      let end = x + 1;
      while (end < width && palette.indexAt((y * width + end) * 4) === color) end++;
      const count = end - x - 1;
      write(color | (count ? 128 : 0));
      if (count) writeNumber(count);
      x = end;
    }
    write(0);
  }
  const table = length;
  offsets.forEach(u32);
  u32(table);
  return bytes.slice(0, length);
}
