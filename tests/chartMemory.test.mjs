import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

let server;
let decoder;
let ChartTileCache;
let ChartLayer;
let chartFiles;
let chartStorage;
let tileStorage;
let chartFolder;

before(async () => {
  server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  decoder = await server.ssrLoadModule('/src/chart/kap/kapDecoder.ts');
  ({ ChartTileCache } = await server.ssrLoadModule('/src/chart/ChartTileCache.ts'));
  ({ ChartLayer } = await server.ssrLoadModule('/src/chart/ChartLayer.ts'));
  chartFiles = await server.ssrLoadModule('/src/chart/chartFile.ts');
  chartStorage = await server.ssrLoadModule('/src/chart/chartStorage.ts');
  tileStorage = await server.ssrLoadModule('/src/chart/chartTileStorage.ts');
  chartFolder = await server.ssrLoadModule('/src/chart/chartFolder.ts');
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

test('importing many charts reads headers without reading entire chart files', async () => {
  const header = chartBytes([[1]], false);
  const body = new Blob([new Uint8Array(2 * 1024 * 1024)]);
  let bytesRead = 0;
  const files = Array.from({ length: 500 }, (_, i) => {
    const blob = new Blob([header, body]);
    const slice = blob.slice.bind(blob);
    return Object.assign(blob, {
      name: `${i}.kap`,
      slice(start, end) {
        const part = slice(start, end);
        bytesRead += part.size;
        return part;
      },
      arrayBuffer() { throw new Error('The entire chart must not be read during import'); },
    });
  });
  for (const file of files) {
    const chart = await chartFiles.loadLocalChartFile(file);
    assert.equal(chart.format, 'kap');
    assert.equal(chart.data, file);
    assert.equal(chart.kap.width, 1);
  }
  assert.equal(bytesRead, 500 * 4096);
});

test('file-backed imports handle longer and obfuscated headers and BSB catalogs', async () => {
  const bytes = chartBytes([[1]], false);
  const firstLineEnd = bytes.indexOf(10) + 1;
  const longBytes = new Uint8Array([
    ...bytes.subarray(0, firstLineEnd), ...new TextEncoder().encode(`!${'x'.repeat(5000)}\n`),
    ...bytes.subarray(firstLineEnd),
  ]);
  const no1 = Uint8Array.from(longBytes, value => (value + 9) & 255);
  const file = (name, data) => Object.assign(new Blob([data]), { name });
  const plain = await chartFiles.loadLocalChartFile(file('plain.kap', longBytes));
  assert.equal(plain.kap.width, 1);
  const encoded = await chartFiles.loadLocalChartFile(file('encoded.kap', no1));
  assert.equal(encoded.kap.width, 1);
  const catalog = await chartFiles.loadLocalChartFile(file('catalog.bsb', new TextEncoder().encode(
    'CHT/NA=Test,NU=1\nK01/NA=Panel,FN=plain.kap\n',
  )));
  assert.equal(catalog.bsb.panels[0].fileName, 'plain.kap');
  assert.equal(chartFiles.matchCatalogs([catalog, plain], []).charts[0].catalog.chart.name, 'Test');
});

test('Android folder entries become files and reject failed or incomplete reads', async () => {
  const originalFetch = globalThis.fetch;
  const originalFile = globalThis.File;
  globalThis.File = class extends Blob {
    constructor(parts, name) { super(parts); this.name = name; }
  };
  const requests = [];
  globalThis.fetch = async (uri) => {
    requests.push(uri);
    if (uri.endsWith('missing')) return new Response(null, { status: 404 });
    return new Response(new Uint8Array([1, 2, 3]));
  };
  try {
    const files = await chartFolder.folderEntriesToFiles([
      { name: 'one.kap', relativePath: 'charts/one.kap', uri: 'content://root/one', size: 3 },
      { name: 'two.bsb', relativePath: 'charts/nested/two.bsb', uri: 'content://root/nested/two' },
    ]);
    assert.deepEqual(files.map(({ file, relativePath }) => [file.name, file.size, relativePath]), [
      ['one.kap', 3, 'charts/one.kap'], ['two.bsb', 3, 'charts/nested/two.bsb'],
    ]);
    assert.deepEqual(requests, ['content://root/one', 'content://root/nested/two']);
    await assert.rejects(chartFolder.folderEntriesToFiles([{ name: 'missing.kap', uri: 'content://root/missing' }]), /HTTP 404/);
    await assert.rejects(chartFolder.folderEntriesToFiles([{ name: 'short.kap', uri: 'content://root/short', size: 4 }]), /Cannot read all of short.kap/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalFile === undefined) delete globalThis.File;
    else globalThis.File = originalFile;
  }
});

test('canceled Android folder imports stop before reading the next file', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    controller.abort();
    return new Response(new Uint8Array([1]));
  };
  try {
    await assert.rejects(chartFolder.folderEntriesToFiles([
      { name: 'one.kap', uri: 'content://root/one', relativePath: 'root/one.kap' },
      { name: 'two.kap', uri: 'content://root/two', relativePath: 'root/two.kap' },
    ], controller.signal), { name: 'AbortError' });
    assert.equal(requests, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('combined chart picker builds nested folders and retains distinct file indexes', () => {
  const tree = chartFolder.buildChartFolderTree('Charts', ['Charts/empty'], [
    { name: 'one.kap', relativePath: 'Charts/one.kap' },
    { name: 'two.kap', relativePath: 'Charts/nested/two.kap' },
    { name: 'one.kap', relativePath: 'Charts/nested/deeper/one.kap' },
  ]);
  assert.deepEqual(tree.fileIndexes, [0, 1, 2]);
  assert.deepEqual(tree.folders.map(folder => folder.name), ['empty', 'nested']);
  assert.deepEqual(tree.folders[0].fileIndexes, []);
  assert.deepEqual(tree.folders[1].fileIndexes, [1, 2]);
  assert.deepEqual(tree.folders[1].folders[0].fileIndexes, [2]);
  assert.throws(() => chartFolder.buildChartFolderTree('Charts', [], [
    { name: 'one.kap', relativePath: 'Other/one.kap' },
  ]), /Invalid folder path/);
});

test('folder paths survive chart import and saved-session restoration', async () => {
  const original = globalThis.indexedDB;
  globalThis.indexedDB = new IDBFactory();
  try {
    const bytes = chartBytes([[1]], false);
    const browserFile = Object.assign(new Blob([bytes]), { name: 'chart.kap', webkitRelativePath: 'charts/nested/chart.kap' });
    const chart = await chartFiles.loadLocalChartFile(browserFile);
    const androidChart = await chartFiles.loadLocalChartFile(browserFile, 'android/deeper/chart.kap');
    const singleFile = Object.assign(new Blob([bytes]), { name: 'single.kap', webkitRelativePath: '' });
    assert.equal((await chartFiles.loadLocalChartFile(singleFile)).relativePath, undefined);
    assert.equal(chart.relativePath, 'charts/nested/chart.kap');
    assert.equal(androidChart.relativePath, 'android/deeper/chart.kap');
    await chartStorage.saveLayers([{ id: '1', visible: true, chart }]);
    assert.equal((await chartStorage.loadSavedLayers())[0].chart.relativePath, 'charts/nested/chart.kap');
  } finally {
    if (original === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = original;
  }
});

test('worker reads file-backed charts only on request, including obfuscated KAPs', async () => {
  const original = globalThis.self;
  const messages = [];
  globalThis.self = { postMessage(message) { messages.push(message); } };
  try {
    await server.ssrLoadModule('/src/chart/kap/kapWorker.ts');
    const bytes = chartBytes([[1]], false);
    for (const [id, source] of [
      ['plain', bytes],
      ['encoded', Uint8Array.from(bytes, value => (value + 9) & 255)],
    ]) {
      await globalThis.self.onmessage({ data: {
        chartId: id, data: new Blob([source]), level: 0, tx: 0, ty: 0,
      } });
      assert.equal(messages.at(-1).ok, true);
      assert.deepEqual([...messages.at(-1).tile.rgba], [255, 0, 0, 255]);
    }
    await globalThis.self.onmessage({ data: {
      chartId: 'invalid', data: new Blob([new Uint8Array([0])]), level: 0, tx: 0, ty: 0,
    } });
    assert.equal(messages.at(-1).ok, false);
    assert.match(messages.at(-1).error, /no end-of-header marker/);
  } finally {
    if (original === undefined) delete globalThis.self;
    else globalThis.self = original;
  }
});

test('legacy saved chart bytes restore as blobs without changing saved metadata', async () => {
  const original = globalThis.indexedDB;
  const data = chartBytes([[1]], false);
  let saved = [{ id: 'legacy', visible: false, chart: chartFiles.loadChartFile('legacy.kap', data) }];
  const db = {
    close() {},
    transaction() {
      const tx = {
        objectStore() {
          return {
            get() {
              const request = { result: structuredClone(saved) };
              queueMicrotask(() => tx.oncomplete());
              return request;
            },
            put(value) {
              saved = structuredClone(value);
              queueMicrotask(() => tx.oncomplete());
            },
          };
        },
      };
      return tx;
    },
  };
  globalThis.indexedDB = {
    open() {
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  try {
    let migrated = false;
    const restored = await chartStorage.loadSavedLayers(() => { migrated = true; });
    assert.equal(migrated, true);
    assert.equal(restored[0].id, 'legacy');
    assert.equal(restored[0].visible, false);
    assert.ok(restored[0].chart.data instanceof Blob);
    assert.deepEqual(new Uint8Array(await restored[0].chart.data.arrayBuffer()), data);
    assert.ok(saved[0].chart.data instanceof Uint8Array);
    await chartStorage.saveLayers(restored);
    const reopened = await chartStorage.loadSavedLayers();
    assert.equal(reopened[0].chart.cacheId, restored[0].chart.cacheId);
    assert.equal(reopened[0].visible, false);
    assert.ok(reopened[0].chart.data instanceof Blob);
    assert.deepEqual(new Uint8Array(await reopened[0].chart.data.arrayBuffer()), data);
  } finally {
    if (original === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = original;
  }
});

test('persistent tile cache restores exact pixels and evicts old tiles within its budget', async () => {
  const original = globalThis.indexedDB;
  globalThis.indexedDB = new IDBFactory();
  const tile = color => ({ width: 1, height: 1, rgba: new Uint8ClampedArray(color) });
  try {
    await tileStorage.saveCachedTile('chart-a:0', tile([1, 2, 3, 4]), 8);
    await tileStorage.saveCachedTile('chart-b:0', tile([5, 6, 7, 8]), 8);
    assert.deepEqual([...((await tileStorage.readCachedTile('chart-a:0')).rgba)], [1, 2, 3, 4]);
    await tileStorage.saveCachedTile('chart-b:0', tile([9, 10, 11, 12]), 8);
    assert.deepEqual([...((await tileStorage.readCachedTile('chart-b:0')).rgba)], [9, 10, 11, 12]);
    await tileStorage.saveCachedTile('chart-c:0', tile([13, 14, 15, 16]), 8);
    assert.equal(await tileStorage.readCachedTile('chart-a:0'), undefined);
    assert.deepEqual([...((await tileStorage.readCachedTile('chart-c:0')).rgba)], [13, 14, 15, 16]);
  } finally {
    if (original === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = original;
  }
});

test('removing a chart removes its cached tiles without affecting other charts', async () => {
  const original = { indexedDB: globalThis.indexedDB, IDBKeyRange: globalThis.IDBKeyRange };
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  const tile = { width: 1, height: 1, rgba: new Uint8ClampedArray([1, 2, 3, 4]) };
  try {
    await tileStorage.saveCachedTile('v1:chart-a:0:0:0', tile, 8);
    await tileStorage.saveCachedTile('v1:chart-b:0:0:0', tile, 8);
    await tileStorage.removeCachedChart('chart-a');
    assert.equal(await tileStorage.readCachedTile('v1:chart-a:0:0:0'), undefined);
    assert.ok(await tileStorage.readCachedTile('v1:chart-b:0:0:0'));
    await tileStorage.saveCachedTile('v1:chart-c:0:0:0', tile, 8);
    assert.ok(await tileStorage.readCachedTile('v1:chart-b:0:0:0'));
  } finally {
    Object.assign(globalThis, original);
  }
});

test('removing thousands of chart caches uses one transaction and preserves other tiles', async () => {
  const original = globalThis.indexedDB;
  const db = new IDBFactory();
  let opens = 0;
  globalThis.indexedDB = { open(...args) { opens++; return db.open(...args); } };
  const tile = { width: 1, height: 1, rgba: new Uint8ClampedArray([1, 2, 3, 4]) };
  try {
    await tileStorage.saveCachedTile('v1:chart-1:0:0:0', tile, 12);
    await tileStorage.saveCachedTile('v1:chart-2:1:0:0', tile, 12);
    await tileStorage.saveCachedTile('v1:keep:0:0:0', tile, 12);
    opens = 0;
    await tileStorage.removeCachedCharts(Array.from({ length: 7000 }, (_, i) => `chart-${i}`));
    assert.equal(opens, 1);
    assert.equal(await tileStorage.readCachedTile('v1:chart-1:0:0:0'), undefined);
    assert.equal(await tileStorage.readCachedTile('v1:chart-2:1:0:0'), undefined);
    assert.ok(await tileStorage.readCachedTile('v1:keep:0:0:0'));
    await tileStorage.saveCachedTile('v1:new:0:0:0', tile, 12);
    assert.ok(await tileStorage.readCachedTile('v1:keep:0:0:0'));
  } finally {
    if (original === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = original;
  }
});

test('bulk removal stops all pending decoding without starting replacement workers', () => fakeBrowser(({ workers, alive }) => {
  const loading = [];
  const cache = new ChartTileCache(() => {}, () => {}, () => {}, count => loading.push(count));
  cache.beginFrame();
  for (let i = 0; i < 7000; i++) cache.get(String(i), new Blob(), 1, 1, 0, 0, 0, i);
  cache.endFrame();
  assert.equal(loading.at(-1), 7000);
  assert.equal(workers.length, 1);
  cache.removeCharts(Array.from({ length: 7000 }, (_, i) => ({ id: String(i) })));
  assert.equal(loading.at(-1), 0);
  assert.equal(alive(), 0);
  assert.equal(workers.length, 1);
  cache.dispose();
}));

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
  const cleanup = () => Object.assign(globalThis, original);
  try {
    const result = run({ workers, maximum: () => maximum, alive: () => alive });
    if (result instanceof Promise) return result.finally(cleanup);
    cleanup();
    return result;
  } catch (error) {
    cleanup();
    throw error;
  }
}

test('rendered tiles are reused across cache instances without starting a decoder', async () => {
  const original = globalThis.indexedDB;
  const originalKeyRange = globalThis.IDBKeyRange;
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  const waitFor = async (condition) => {
    for (let i = 0; i < 200; i++) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('Timed out waiting for tile cache');
  };
  try {
    await fakeBrowser(async ({ workers }) => {
      const failures = [];
      const data = new Blob([new Uint8Array([1])]);
      const first = new ChartTileCache(() => {}, () => {}, () => {}, () => {}, 1024, message => failures.push(message));
      first.beginFrame();
      first.get('temporary-a', data, 8, 8, 0, 0, 0, 0, false, 'stable-chart');
      first.endFrame();
      await waitFor(() => workers.length === 1);
      workers[0].reply();
      await waitFor(async () => !!(await tileStorage.readCachedTile('v1:stable-chart:0:0:0')));
      first.dispose();
      const second = new ChartTileCache(() => {}, () => {}, () => {}, () => {}, 1024, message => failures.push(message));
      second.beginFrame();
      second.get('temporary-b', data, 8, 8, 0, 0, 0, 0, false, 'stable-chart');
      second.endFrame();
      await waitFor(() => second.tiles.size === 1);
      assert.equal(workers.length, 1);
      assert.deepEqual(failures, []);
      second.removeChart('temporary-b', 'stable-chart');
      await waitFor(async () => !(await tileStorage.readCachedTile('v1:stable-chart:0:0:0')));
      second.dispose();
    });
  } finally {
    if (original === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = original;
    if (originalKeyRange === undefined) delete globalThis.IDBKeyRange;
    else globalThis.IDBKeyRange = originalKeyRange;
  }
});

test('cache access failures are reported and fall back to decoding', async () => {
  const original = globalThis.indexedDB;
  globalThis.indexedDB = { open() { throw new Error('storage unavailable'); } };
  try {
    await fakeBrowser(async ({ workers }) => {
      const failures = [];
      const cache = new ChartTileCache(() => {}, () => {}, () => {}, () => {}, 1024, message => failures.push(message));
      cache.beginFrame();
      cache.get('chart', new Blob(), 8, 8, 0, 0, 0, 0, false, 'stable-chart');
      cache.endFrame();
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.match(failures[0], /storage unavailable/);
      assert.equal(workers.length, 1);
      workers[0].reply();
      cache.dispose();
    });
  } finally {
    if (original === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = original;
  }
});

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

test('visible chart data is passed to the decoder as a blob without a main-thread copy', () => fakeBrowser(({ workers }) => {
  const cache = new ChartTileCache(() => {}, () => {}, () => {}, () => {});
  const data = new Blob([new Uint8Array(1024)]);
  cache.beginFrame();
  cache.get('visible', data, 8, 8, 0, 0, 0, 0);
  assert.equal(workers.length, 0);
  cache.endFrame();
  assert.equal(workers[0].request.data, data);
  workers[0].reply();
  cache.dispose();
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

test('worker crashes report browser diagnostics and do not retry in a loop', () => fakeBrowser(({ workers }) => {
  const errors = [];
  const original = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);
  try {
    const cache = new ChartTileCache(() => {}, () => {}, (...args) => errors.push(args), () => {}, 1024);
    const data = new Uint8Array([1]);
    cache.beginFrame();
    cache.get('chart', data, 8, 8, 0, 0, 0, 0);
    cache.endFrame();
    const event = { message: '', filename: 'worker.js', lineno: 12 };
    workers[0].onerror(event);
    assert.match(errors[0][1], /without details.*browser console/);
    assert.equal(logged[0][1], event);
    cache.beginFrame();
    cache.get('chart', data, 8, 8, 0, 0, 0, 0);
    cache.endFrame();
    assert.equal(workers.length, 1);
    cache.beginFrame();
    cache.get('other', data, 8, 8, 0, 0, 0, 0);
    cache.endFrame();
    workers[1].onerror({ message: 'Worker script failed to load' });
    assert.deepEqual(errors[1], ['other', 'Worker script failed to load']);
    cache.dispose();
  } finally {
    console.error = original;
  }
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
