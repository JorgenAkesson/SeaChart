import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

let server;
let decoder;
let ChartTileCache;
let ChartLayer;

before(async () => {
  server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  decoder = await server.ssrLoadModule('/src/chart/kap/kapDecoder.ts');
  ({ ChartTileCache } = await server.ssrLoadModule('/src/chart/ChartTileCache.ts'));
  ({ ChartLayer } = await server.ssrLoadModule('/src/chart/ChartLayer.ts'));
});

after(async () => { await server?.close(); });

function chartBytes(rows, indexed) {
  const header = new TextEncoder().encode(`BSB/NA=Test,RA=${rows[0].length},${rows.length}\nRGB/1,255,0,0\nRGB/2,0,0,255\n`);
  const bytes = [...header, 26, 0, 2];
  const offsets = [];
  for (const [y, row] of rows.entries()) {
    offsets.push(bytes.length);
    bytes.push(y + 1);
    for (let x = 0; x < row.length;) {
      let end = x + 1;
      while (end < row.length && row[end] === row[x] && end - x < 32) end++;
      const value = (row[x] << 5) | (end - x - 1);
      if (value) bytes.push(value);
      else bytes.push(128, 0);
      x = end;
    }
    bytes.push(0);
  }
  if (indexed) {
    const table = bytes.length;
    const u32 = n => bytes.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
    offsets.forEach(u32);
    u32(table);
  }
  return new Uint8Array(bytes);
}

test('streamed KAP tiles preserve pixels and filtered edges with and without row indexes', () => {
  const rows = Array.from({ length: 35 }, (_, y) => Array.from({ length: 40 }, (_, x) => (x + y * 3) % 3));
  for (const indexed of [false, true]) {
    const bytes = chartBytes(rows, indexed);
    assert.deepEqual([...decoder.decodeKap(bytes).indices], rows.flat());
    const reader = decoder.openKapRows(bytes);
    const scratch = new Uint8Array(40);
    for (const y of [34, 0, 17, 1]) {
      reader.readRow(y, scratch);
      assert.deepEqual([...scratch], rows[y]);
    }
    for (const level of [0, 1, 2, 3]) {
      const f = 2 ** level;
      for (let ty = 0; ty * 8 < Math.ceil(35 / f); ty++) {
        for (let tx = 0; tx * 8 < Math.ceil(40 / f); tx++) {
          const tile = decoder.decodeKapTile(reader, level, tx, ty, 8);
          for (let y = 0; y < tile.height; y++) {
            for (let x = 0; x < tile.width; x++) {
              const pixels = [];
              for (let sy = (ty * 8 + y) * f; sy < Math.min(35, (ty * 8 + y + 1) * f); sy++) {
                for (let sx = (tx * 8 + x) * f; sx < Math.min(40, (tx * 8 + x + 1) * f); sx++) pixels.push(rows[sy][sx]);
              }
              const red = pixels.filter(v => v === 1).length;
              const blue = pixels.filter(v => v === 2).length;
              const opaque = red + blue;
              const expected = new Uint8ClampedArray(opaque
                ? [255 * red / opaque, 0, 255 * blue / opaque, 255 * opaque / pixels.length]
                : [0, 0, 0, 0]);
              const i = (y * tile.width + x) * 4;
              assert.deepEqual(tile.rgba.slice(i, i + 4), expected);
            }
          }
        }
      }
    }
    assert.throws(() => decoder.decodeKapTile(reader, 0, 50, 0), /outside/);
  }
});

test('a large chart tile uses a source-row buffer, not a whole-chart raster', () => {
  const Original = globalThis.Uint8Array;
  const allocations = [];
  let rowsRead = 0;
  try {
    globalThis.Uint8Array = new Proxy(Original, {
      construct(target, args) {
        allocations.push(args[0]);
        return Reflect.construct(target, args);
      },
    });
    const palette = new Uint32Array(256);
    palette[1] = 0xff0000ff;
    const reader = {
      width: 12000, height: 9000, palette,
      readRow(y, output) { assert.ok(y >= 0 && y < 9000); output.fill(1); rowsRead++; },
    };
    const tile = decoder.decodeKapTile(reader, 0, 23, 17);
    assert.equal(tile.width, 224);
    assert.equal(tile.height, 296);
    assert.equal(tile.rgba.byteLength, 224 * 296 * 4);
    assert.deepEqual(allocations, [12000]);
    assert.equal(rowsRead, 296);
    assert.deepEqual([...tile.rgba.slice(-4)], [255, 0, 0, 255]);
  } finally {
    globalThis.Uint8Array = Original;
  }
});

function fakeBrowser(run) {
  const original = { Worker: globalThis.Worker, document: globalThis.document, ImageData: globalThis.ImageData };
  const workers = [];
  let alive = 0;
  let maximum = 0;
  class Worker {
    constructor() { alive++; maximum = Math.max(maximum, alive); workers.push(this); }
    postMessage(request) { this.request = request; }
    terminate() { if (!this.terminated) { this.terminated = true; alive--; } }
    reply(width = 8, height = 8) {
      this.onmessage({ data: { ok: true, tile: { width, height, rgba: new Uint8ClampedArray(width * height * 4) }, decodeMs: 1 } });
    }
  }
  globalThis.Worker = Worker;
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ putImageData() {} }) }) };
  globalThis.ImageData = class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  try { run({ workers, maximum: () => maximum, alive: () => alive }); }
  finally { Object.assign(globalThis, original); }
}

test('shared tile cache bounds total bytes, serializes workers and prioritizes chart coverage', () => fakeBrowser(({ workers, maximum, alive }) => {
  const errors = [];
  const loading = [];
  const cache = new ChartTileCache(() => {}, () => {}, (...e) => errors.push(e), count => loading.push(count), 512);
  const data = new Uint8Array([1]);
  cache.beginFrame();
  cache.get('detail', data, 8, 8, 0, 0, 0, 1);
  cache.get('overview-a', data, 8, 8, 0, 0, 0, 2, true);
  cache.get('overview-b', data, 8, 8, 0, 0, 0, 3, true);
  assert.equal(workers.length, 0);
  cache.endFrame();
  assert.equal(workers[0].request.chartId, 'overview-a');
  workers[0].reply();
  assert.equal(workers[0].request.chartId, 'overview-b');
  workers[0].reply();
  assert.equal(cache.bytes, 512);
  assert.equal(maximum(), 1);
  assert.equal(alive(), 0);
  const old = [...cache.tiles.values()].map(tile => tile.canvas);
  cache.beginFrame();
  cache.get('next-view', data, 8, 8, 0, 0, 0, 0);
  cache.endFrame();
  workers.at(-1).reply();
  assert.ok(cache.bytes <= 512);
  assert.ok(old.some(canvas => canvas.width === 0 && canvas.height === 0));
  assert.deepEqual(errors, []);
  assert.equal(loading.at(-1), 0);
  cache.dispose();
  assert.equal(cache.bytes, 0);
  assert.equal(alive(), 0);
}));

test('obsolete decoding is cancelled and tile failures surface without retry loops', () => fakeBrowser(({ workers, maximum }) => {
  const errors = [];
  const cache = new ChartTileCache(() => {}, () => {}, (...e) => errors.push(e), () => {}, 1024);
  const data = new Uint8Array([1]);
  cache.beginFrame();
  cache.get('old', data, 8, 8, 0, 0, 0, 0);
  cache.endFrame();
  const old = workers[0];
  cache.beginFrame();
  cache.get('current', data, 8, 8, 0, 0, 0, 0);
  cache.endFrame();
  assert.equal(old.terminated, true);
  assert.equal(old.onmessage, null);
  workers.at(-1).onmessage({ data: { ok: false, error: 'Cannot decode chart row' } });
  assert.deepEqual(errors, [['current', 'Cannot decode chart row']]);
  cache.beginFrame();
  cache.get('current', data, 8, 8, 0, 0, 0, 0);
  cache.endFrame();
  assert.equal(workers.length, 2);
  assert.equal(maximum(), 1);
  cache.removeChart('current');
  cache.dispose();
}));

test('many charts share the 32 MiB cache without evict-and-redecode loops', () => fakeBrowser(({ workers, maximum, alive }) => {
  const errors = [];
  const cache = new ChartTileCache(() => {}, () => {}, (...e) => errors.push(e), () => {});
  const data = new Uint8Array([1]);
  const frame = () => {
    cache.beginFrame();
    for (let i = 0; i < 80; i++) cache.get(String(i), data, 512, 512, 0, 0, 0, 1);
    cache.endFrame();
  };
  frame();
  let completed = 0;
  while (cache.active) {
    workers.at(-1).reply(512, 512);
    assert.ok(cache.bytes <= 32 * 1024 * 1024);
    completed++;
  }
  assert.equal(completed, 32);
  assert.equal(cache.bytes, 32 * 1024 * 1024);
  const count = workers.length;
  for (let i = 0; i < 10; i++) frame();
  assert.equal(workers.length, count);
  assert.equal(maximum(), 1);
  assert.equal(alive(), 0);
  assert.deepEqual(errors, []);
  cache.dispose();
}));

test('hidden and off-screen charts do not request decoding, and on-screen charts retain their transform', () => {
  const requests = [];
  const removed = [];
  const cache = { get(...args) { requests.push(args); }, removeChart(id) { removed.push(id); } };
  const spec = { id: 'chart', visible: true, chart: { data: new Uint8Array(), kap: { width: 40, height: 35, refs: [], border: [] } } };
  const chart = new ChartLayer(spec, cache);
  assert.deepEqual(requests, []);
  const ctx = { canvas: { width: 100, height: 100 }, save() {}, restore() {}, setTransform() {} };
  chart.setVisible(false);
  chart.draw(ctx, { scale: 1, ox: 0, oy: 0 }, 1, 0);
  chart.setVisible(true);
  chart.draw(ctx, { scale: 1, ox: 200, oy: 200 }, 1, 0);
  assert.deepEqual(requests, []);
  chart.draw(ctx, { scale: 1, ox: 0, oy: 0 }, 1, 0);
  assert.ok(requests.length > 0);
  assert.ok(requests.every(args => args[0] === 'chart' && args[2] === 40 && args[3] === 35));
  requests.length = 0;
  chart.draw(ctx, { scale: 1, ox: 105, oy: 40, rotation: Math.PI / 4 }, 1, 0);
  assert.ok(requests.length > 0, 'a rotated chart corner inside the view must not be culled');
  chart.destroy();
  assert.deepEqual(removed, ['chart']);
});
