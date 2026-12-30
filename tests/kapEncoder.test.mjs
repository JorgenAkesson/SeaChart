import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

let server;
let encodeKap;
let chartCornersFromLeft;
let decoder;
let fitPixelToWorld;
let worldToLatLon;
const corners = { north: 58, south: 57, west: 11, east: 12 };

before(async () => {
  server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  ({ encodeKap, chartCornersFromLeft } = await server.ssrLoadModule('/src/chart/kap/kapEncoder.ts'));
  decoder = await server.ssrLoadModule('/src/chart/kap/kapDecoder.ts');
  ({ fitPixelToWorld, worldToLatLon } = await server.ssrLoadModule('/src/chart/georef.ts'));
});

after(async () => { await server?.close(); });

test('generated KAP retains pixels, long runs, row indexes and geographic references', () => {
  const width = 300;
  const height = 130;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      rgba.set(x < 200 ? [255, 0, 0, 255] : [0, 0, 255, 255], offset);
    }
  }
  const bytes = encodeKap(width, height, rgba, corners);
  const header = decoder.readKapHeader(bytes);
  assert.equal(header.width, width);
  assert.equal(header.height, height);
  assert.equal(header.datum, 'WGS84');
  assert.equal(header.name, 'Converted image');
  assert.deepEqual(header.refs, [
    { x: 0, y: 0, lat: 58, lon: 11 },
    { x: 299, y: 0, lat: 58, lon: 12 },
    { x: 299, y: 129, lat: 57, lon: 12 },
    { x: 0, y: 129, lat: 57, lon: 11 },
  ]);
  assert.ok(fitPixelToWorld(header.refs));
  const reader = decoder.openKapRows(bytes);
  for (const y of [129, 0, 127, 128]) {
    const row = new Uint8Array(width);
    reader.readRow(y, row);
    assert.ok(row.slice(0, 200).every(value => reader.palette[value] === 0xff0000ff));
    assert.ok(row.slice(200).every(value => reader.palette[value] === 0xffff0000));
  }
});

test('preserves image colours exactly when the opaque palette fits', () => {
  const rgba = Uint8ClampedArray.from([
    33, 45, 55, 255, 210, 61, 93, 255,
    0, 0, 0, 128, 33, 45, 55, 255,
  ]);
  const reader = decoder.openKapRows(encodeKap(2, 2, rgba, corners));
  const row = new Uint8Array(2);
  reader.readRow(0, row);
  assert.deepEqual([...row].map(index => reader.palette[index]), [0xff372d21, 0xff5d3dd2]);
  reader.readRow(1, row);
  assert.deepEqual([...row].map(index => reader.palette[index]), [0xff7f7f7f, 0xff372d21]);
});

test('uses an adaptive palette to reduce gradient colour error', () => {
  const width = 256;
  const rgba = new Uint8ClampedArray(width * 2 * 4);
  for (let i = 0; i < width * 2; i++) {
    const gray = i % width;
    rgba.set([gray, gray, gray, 255], i * 4);
  }
  const bytes = encodeKap(width, 2, rgba, corners);
  assert.ok(decoder.readKapHeader(bytes).palette.size <= 127);
  const reader = decoder.openKapRows(bytes);
  const row = new Uint8Array(width);
  reader.readRow(0, row);
  let adaptiveError = 0;
  let fixedError = 0;
  for (let i = 0; i < width; i++) {
    const gray = reader.palette[row[i]] & 255;
    adaptiveError += (gray - i) ** 2;
    fixedError += (Math.round(Math.round(i * 4 / 255) * 255 / 4) - i) ** 2;
  }
  assert.ok(adaptiveError < fixedError * 0.2, `${adaptiveError} is not sufficiently below ${fixedError}`);
});

test('uses the available palette for closely spaced colours', () => {
  const rgba = new Uint8ClampedArray(128 * 2 * 4);
  for (let i = 0; i < 256; i++) {
    const color = i % 128;
    rgba.set([color % 8, Math.floor(color / 8) % 8, Math.floor(color / 64), 255], i * 4);
  }
  const header = decoder.readKapHeader(encodeKap(128, 2, rgba, corners));
  assert.equal(header.palette.size, 127);
});

test('handles images with more than 65536 distinct colours', () => {
  const width = 257;
  const height = 256;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba.set([(i >> 8) & 255, i & 255, i >> 16, 255], i * 4);
  }
  const bytes = encodeKap(width, height, rgba, corners);
  const reader = decoder.openKapRows(bytes);
  const row = new Uint8Array(width);
  reader.readRow(height - 1, row);
  assert.ok(row.every(index => index > 0 && reader.palette[index] !== 0));
  assert.ok(decoder.readKapHeader(bytes).palette.size <= 127);
});

test('preserves native dimensions above the former four-megapixel limit', () => {
  const width = 2001;
  const height = 2000;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bytes = encodeKap(width, height, rgba, corners);
  const reader = decoder.openKapRows(bytes);
  assert.equal(reader.width, width);
  assert.equal(reader.height, height);
  const row = new Uint8Array(width);
  reader.readRow(height - 1, row);
  assert.ok(row.every(index => reader.palette[index] === 0xffffffff));
});

test('validates calibration and raster bounds, including antimeridian charts', () => {
  const rgba = new Uint8ClampedArray(16);
  assert.ok(fitPixelToWorld(decoder.readKapHeader(encodeKap(2, 2, rgba,
    { north: 10, south: 9, west: 179, east: -179 })).refs));
  assert.throws(() => encodeKap(2, 2, rgba, { ...corners, north: 56 }), /valid north\/south/);
  assert.throws(() => encodeKap(2, 2, rgba, { ...corners, west: 12, east: 11 }), /valid north\/south/);
  assert.throws(() => encodeKap(1, 2, rgba, corners), /at least 2 by 2/);
  assert.throws(() => encodeKap(2, 2, rgba.subarray(1), corners), /at least 2 by 2/);
});

test('derives right corners from left coordinates and the pixel aspect ratio', () => {
  const top = { lat: worldToLatLon(0, -10).lat, lon: 170 };
  const bottom = { lat: 0, lon: 170 };
  const calculated = chartCornersFromLeft(201, 101, top, bottom);
  assert.ok(Math.abs(calculated.east - (-170)) < 1e-10);
  const header = decoder.readKapHeader(encodeKap(201, 101, new Uint8ClampedArray(201 * 101 * 4), calculated));
  assert.deepEqual(header.refs.map(({ x, y }) => [x, y]), [[0, 0], [200, 0], [200, 100], [0, 100]]);
  assert.equal(header.refs[0].lat, top.lat);
  assert.equal(header.refs[3].lat, bottom.lat);
  assert.ok(Math.abs(header.refs[1].lon - (-170)) < 1e-10);
  assert.ok(fitPixelToWorld(header.refs));
});

test('rejects invalid left-corner calibration and impossible calculated width', () => {
  const top = { lat: 58, lon: 11 };
  const bottom = { lat: 57, lon: 11 };
  assert.throws(() => chartCornersFromLeft(10, 10, top, { ...bottom, lon: 12 }), /longitudes must match/);
  assert.throws(() => chartCornersFromLeft(10, 10, bottom, top), /valid top-left/);
  assert.throws(() => chartCornersFromLeft(1000, 2, top, bottom), /calculated chart width/);
  assert.throws(() => chartCornersFromLeft(10, 1, top, bottom), /valid top-left/);
});
