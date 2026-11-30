import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

let server;
let position;
let ChartViewport;
let demoPosition;
let advanceDemoPosition;
let zoomVisibility;
let chartFiles;
let georef;
let waypoints;
let mapViewStorage;
let ChartView;
let App;

before(async () => {
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  position = await server.ssrLoadModule('/src/chart/position.ts');
  ({ ChartViewport } = await server.ssrLoadModule('/src/chart/ChartViewport.ts'));
  ({ demoPosition, advanceDemoPosition } = await server.ssrLoadModule('/src/chart/demoPosition.ts'));
  zoomVisibility = await server.ssrLoadModule('/src/chart/zoomVisibility.ts');
  chartFiles = await server.ssrLoadModule('/src/chart/chartFile.ts');
  georef = await server.ssrLoadModule('/src/chart/georef.ts');
  waypoints = await server.ssrLoadModule('/src/chart/waypoints.ts');
  mapViewStorage = await server.ssrLoadModule('/src/chart/mapViewStorage.ts');
  ({ ChartView } = await server.ssrLoadModule('/src/components/ChartView.tsx'));
  ({ default: App } = await server.ssrLoadModule('/src/App.tsx'));
});

after(async () => {
  await server?.close();
});

function makeViewport() {
  const viewport = Object.create(ChartViewport.prototype);
  viewport.zoomVisibility = zoomVisibility.DEFAULT_ZOOM_VISIBILITY;
  viewport.waypoints = [];
  return viewport;
}

function setVerticalSpan(viewport, nm, latitude = 0) {
  const delta = nm * 1852 / 6_371_008.8 * 180 / Math.PI;
  const top = georef.latLonToWorld(latitude + delta / 2, 0).y;
  const bottom = georef.latLonToWorld(latitude - delta / 2, 0).y;
  const scale = viewport.size.h / (bottom - top);
  viewport.view = { scale, ox: viewport.size.w / 2, oy: -top * scale };
}

function catalogChart(prefix, fileName = 'panel.kap', name = 'Varberg', number = '99999') {
  const header = new TextEncoder().encode('BSB/NA=Panel,RA=2,2\nRGB/1,255,255,255\n');
  const data = new Uint8Array([...header, 26, 0, 1, 1, 65, 0, 2, 65, 0]);
  const panel = chartFiles.loadChartFile(fileName, data);
  const catalog = chartFiles.loadChartFile('catalog.bsb', new TextEncoder().encode(
    `CHT/NA=${prefix} ${name},NU=${number}\nK01/NA=Panel,FN=${fileName}\n`,
  ));
  return chartFiles.matchCatalogs([catalog, panel], []).charts[0];
}

function layer(datum, visible = true, refs = [
  { x: 0, y: 0, lat: 1, lon: 1 },
  { x: 1, y: 0, lat: 1, lon: 2 },
  { x: 0, y: 1, lat: 0, lon: 1 },
]) {
  return { visible, chart: { kap: { datum, refs } } };
}

test('zoom debug setting hides the panel without hiding other chart controls', () => {
  const props = {
    layers: [{ id: '1', visible: true, chart: catalogChart('A') }],
    zoomVisibility: zoomVisibility.DEFAULT_ZOOM_VISIBILITY,
    positionMode: 'off',
    waypoints: [],
  };
  const previous = globalThis.document;
  try {
    globalThis.document = { hidden: false };
    const shown = renderToStaticMarkup(createElement(ChartView, { ...props, showZoomPanel: true }));
    const hidden = renderToStaticMarkup(createElement(ChartView, { ...props, showZoomPanel: false }));
    const tracking = renderToStaticMarkup(createElement(ChartView, { ...props, positionMode: 'device', showZoomPanel: true }));
    assert.match(shown, /aria-label="Map zoom"/);
    assert.match(shown, /class="chart-gps-dot"/);
    assert.doesNotMatch(shown, /Waiting for GPS callback/);
    assert.match(tracking, /Waiting for GPS callback/);
    assert.doesNotMatch(hidden, /aria-label="Map zoom"/);
    assert.doesNotMatch(hidden, /class="chart-gps-dot"/);
    assert.match(hidden, /aria-label="Zoom in"/);
    assert.match(hidden, /chart-scale-container/);
  } finally {
    globalThis.document = previous;
  }
});

test('zoom debug setting restores its saved value and reports invalid or unavailable storage', () => {
  const previous = globalThis.localStorage;
  try {
    for (const [saved, checked] of [[null, true], ['true', true], ['false', false]]) {
      globalThis.localStorage = { getItem: () => saved };
      const markup = renderToStaticMarkup(createElement(App));
      const input = markup.match(/<input type="checkbox"[^>]*\/>/)?.[0];
      assert.ok(input);
      assert.equal(input.includes('checked=""'), checked);
    }
    for (const getItem of [() => 'invalid', () => { throw new Error('Storage unavailable'); }]) {
      globalThis.localStorage = { getItem };
      const markup = renderToStaticMarkup(createElement(App));
      assert.match(markup, /Cannot restore zoom debug panel setting/);
      assert.match(markup, /checked=""/);
    }
  } finally {
    globalThis.localStorage = previous;
  }
});

test('only visible georeferenced WGS84 charts permit a position overlay', () => {
  assert.equal(position.positionChartError([layer('WGS 84'), layer('NAD27', false)]), undefined);
  assert.match(position.positionChartError([layer('WGS84'), layer('NAD27')]), /WGS84/);
  assert.match(position.positionChartError([layer(undefined)]), /WGS84/);
  assert.match(position.positionChartError([layer('WGS84', true, [])]), /reference points/);
  assert.match(position.positionChartError([layer('WGS84', false)]), /Show/);
});

test('rejects stale, future and invalid device fixes', () => {
  const now = 100_000;
  const fix = { latitude: 0, longitude: 180, accuracy: 10, timestamp: now };
  assert.equal(position.validPosition(fix, now), true);
  assert.equal(position.validPosition({ ...fix, timestamp: now - 30_001 }, now), false);
  assert.equal(position.validPosition({ ...fix, timestamp: now + 5_001 }, now), false);
  assert.equal(position.validPosition({ ...fix, latitude: 90 }, now), false);
  assert.equal(position.validPosition({ ...fix, longitude: 181 }, now), false);
  assert.equal(position.validPosition({ ...fix, accuracy: NaN }, now), false);
});

test('waypoint navigation calculates true rhumb bearing and NM, including the date line and arrival boundary', () => {
  const now = 100_000;
  const fix = { latitude: 0, longitude: 0, accuracy: 10, timestamp: now };
  const distancePerDegree = Math.PI / 180 * 6_371_008.8 / 1852;
  for (const [target, bearing] of [
    [{ latitude: 1, longitude: 0 }, 0],
    [{ latitude: 0, longitude: 1 }, 90],
    [{ latitude: -1, longitude: 0 }, 180],
    [{ latitude: 0, longitude: -1 }, 270],
  ]) {
    const result = position.waypointNavigation(fix, target, now);
    assert.ok(Math.abs(result.distanceNm - distancePerDegree) < 1e-8);
    assert.ok(Math.abs(result.bearing - bearing) < 1e-8);
  }
  const across = position.waypointNavigation({ ...fix, longitude: 179.9 }, { latitude: 0, longitude: -179.9 }, now);
  assert.ok(Math.abs(across.distanceNm - 0.2 * distancePerDegree) < 1e-8);
  assert.ok(Math.abs(across.bearing - 90) < 1e-8);
  const thresholdDegrees = position.WAYPOINT_ARRIVAL_NM / distancePerDegree;
  assert.ok(position.waypointNavigation(fix, { latitude: thresholdDegrees * 0.999, longitude: 0 }, now).distanceNm < position.WAYPOINT_ARRIVAL_NM);
  assert.ok(position.waypointNavigation(fix, { latitude: thresholdDegrees * 1.001, longitude: 0 }, now).distanceNm > position.WAYPOINT_ARRIVAL_NM);
  assert.equal(position.waypointNavigation(fix, fix, now).bearing, undefined);
  assert.equal(position.formatNavigationLine({ bearing: undefined, distanceNm: 0 }), '— 0.000 NM');
  assert.equal(position.waypointNavigation({ ...fix, timestamp: now - 30_001 }, fix, now), undefined);
  assert.equal(position.waypointNavigation(fix, { latitude: 90, longitude: 0 }, now), undefined);
});

test('waypoint line uses the short date-line crossing and hides with stale fixes or incompatible charts', () => {
  const operations = [];
  const ctx = {
    setTransform() {}, fillRect() {}, save() {}, restore() {}, setLineDash() {}, beginPath() {}, stroke() {},
    moveTo: (...args) => operations.push(['move', ...args]),
    lineTo: (...args) => operations.push(['line', ...args]),
    arc: (...args) => operations.push(['arc', ...args]),
    translate: (...args) => operations.push(['translate', ...args]),
    rotate: (...args) => operations.push(['rotate', ...args]),
    fill() {},
    measureText: () => ({ width: 60 }),
    strokeText() { operations.push(['outline', this.strokeStyle, this.lineWidth]); },
    fillText(...args) { operations.push(['label', ...args, this.font, this.textBaseline]); },
  };
  const viewport = makeViewport();
  viewport.canvas = { width: 400, height: 400, getContext: () => ctx };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17_900, oy: 100 };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 180, x1: 181, y0: -1, y1: 1 }, draw: () => true,
  }];
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.requestDraw = () => {};
  const fix = { latitude: 0, longitude: 179.5, accuracy: 10, timestamp: Date.now() };
  viewport.setPosition(fix);
  viewport.setNavigationTarget({ latitude: 0, longitude: -179.5, number: 1, name: 'Target' });
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    viewport.draw();
    assert.ok(Math.abs(operations.find((op) => op[0] === 'move')[1] - 50) < 1e-8);
    const moves = operations.filter((op) => op[0] === 'move');
    const lines = operations.filter((op) => op[0] === 'line');
    assert.ok(Math.abs(lines[0][1] - 66) < 1e-8);
    assert.ok(Math.abs(moves[1][1] - 134) < 1e-8);
    assert.ok(Math.abs(lines[1][1] - 150) < 1e-8);
    const firstLabel = operations.find((op) => op[0] === 'label');
    assert.equal(firstLabel[1], '90°T 60.041 NM');
    assert.deepEqual(firstLabel.slice(2), [0, 0, '14px sans-serif', 'middle']);
    assert.deepEqual(operations.filter((op) => op[0] === 'outline'), [
      ['outline', '#fff', 2.5], ['outline', '#9b006b', 0.15],
    ]);
    assert.equal(operations.find((op) => op[0] === 'rotate')[1], 0);
    operations.length = 0;
    viewport.setPosition({ ...fix, longitude: 179.4 });
    viewport.draw();
    assert.equal(operations.find((op) => op[0] === 'label')[1], '90°T 66.045 NM');
    operations.length = 0;
    viewport.view = { ...viewport.view, scale: 400, ox: -71_900 };
    viewport.draw();
    const anchor = operations.find((op) => op[0] === 'translate');
    assert.ok(anchor && anchor[1] >= 0 && anchor[1] <= 200, 'label stays on the visible section when both endpoints are off screen');
    operations.length = 0;
    viewport.view = { scale: 100, ox: -17_900, oy: 100 };
    viewport.setPosition(fix);
    viewport.setNavigationTarget({ latitude: -0.5, longitude: -179.5, number: 1, name: 'Target' });
    viewport.draw();
    const rotation = operations.find((op) => op[0] === 'rotate')[1];
    assert.ok(rotation > 0 && rotation < Math.PI / 2, 'label follows the line while remaining upright');
    const diagonalAnchor = operations.find((op) => op[0] === 'translate');
    const diagonalEnds = [operations.find((op) => op[0] === 'line'), operations.filter((op) => op[0] === 'move')[1]];
    assert.ok(diagonalEnds.every((point) => Math.hypot(point[1] - diagonalAnchor[1], point[2] - diagonalAnchor[2]) >= 34 - 1e-8));
    operations.length = 0;
    viewport.setNavigationTarget({ latitude: 0, longitude: 179.6, number: 1, name: 'Target' });
    viewport.draw();
    assert.equal(operations.filter((op) => op[0] === 'line').length, 0, 'short lines do not cross the label');
    assert.ok(operations.some((op) => op[0] === 'label'));
    operations.length = 0;
    viewport.setPosition({ ...fix, timestamp: Date.now() - 31_000 });
    viewport.draw();
    assert.equal(operations.length, 0);
    viewport.setPosition(fix);
    viewport.layers[0].chart = layer('NAD27').chart;
    viewport.draw();
    assert.equal(operations.length, 0);
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('distance measurement follows the GPS fix, coexists with navigation and hides its line without a fix', () => {
  const operations = [];
  const ctx = {
    setTransform() {}, fillRect() {}, save() {}, restore() {}, setLineDash() {}, beginPath() {}, stroke() {},
    moveTo(...args) { operations.push(['move', ...args]); },
    lineTo(...args) { operations.push(['line', ...args]); },
    arc() { operations.push(['marker']); }, translate() {}, rotate() {}, fill() {},
    measureText: () => ({ width: 60 }), strokeText() {},
    fillText(text) { operations.push(['label', text, this.fillStyle, this.font]); },
  };
  const viewport = makeViewport();
  viewport.canvas = { width: 400, height: 400, getContext: () => ctx };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17_900, oy: 100 };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 180, x1: 181, y0: -1, y1: 1 }, draw: () => true,
  }];
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.requestDraw = () => {};
  const target = { latitude: 0, longitude: -179.5 };
  const fix = { latitude: 0, longitude: 179.5, accuracy: 10, timestamp: Date.now() };
  viewport.setDistanceTarget(target);
  viewport.setNavigationTarget({ ...target, number: 1, name: 'Target' });
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    viewport.draw();
    assert.ok(operations.some((op) => op[0] === 'marker'));
    assert.equal(operations.some((op) => op[0] === 'label'), false);
    operations.length = 0;
    viewport.setPosition(fix);
    viewport.draw();
    assert.ok(operations.some((op) => op[0] === 'label' && op[1] === '60.041 NM' && op[2] === '#006f76' && op[3] === '14px sans-serif'));
    assert.ok(operations.some((op) => op[0] === 'label' && op[1] === '90°T 60.041 NM'));
    const lines = operations.filter((op) => op[0] === 'line');
    assert.deepEqual(lines.map((op) => Math.round(op[1])), [66, 150, 66, 150]);
    operations.length = 0;
    viewport.setPosition({ ...fix, longitude: 179.4 });
    viewport.draw();
    assert.ok(operations.some((op) => op[0] === 'label' && op[1] === '66.045 NM'));
    operations.length = 0;
    viewport.setDistanceTarget(undefined);
    viewport.draw();
    assert.equal(operations.some((op) => op[0] === 'label' && op[2] === '#006f76'), false);
    assert.ok(operations.some((op) => op[0] === 'label' && op[1] === '90°T 66.045 NM'));
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('projects and centers a position across the date line without centering outside bounds', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17_900, oy: 100 };
  viewport.layers = [{ visible: true, geo: true, chart: catalogChart('1', '1.kap'), bounds: { x0: 179, x1: 181, y0: -1, y1: 1 } }];
  viewport.requestDraw = () => {};
  const fix = { latitude: 0, longitude: -179.5, accuracy: 10, timestamp: Date.now() };
  assert.equal(viewport.setPosition(fix), true);
  viewport.centerPosition();
  const world = viewport.positionWorld(fix);
  assert.equal(world.x, 180.5);
  assert.equal(world.x * viewport.view.scale + viewport.view.ox, 100);
  assert.ok(Math.abs(world.y * viewport.view.scale + viewport.view.oy - 100) < 1e-8);
  assert.equal(viewport.setPosition({ ...fix, longitude: -170 }), false);
  const before = { ...viewport.view };
  viewport.centerPosition();
  assert.deepEqual(viewport.view, before);
});

test('find waypoint centers at the current zoom, including outside charts and after restoring the view', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17_900, oy: 100 };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 179, x1: 181, y0: -1, y1: 1 },
  }];
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.requestDraw = () => {};
  const inside = { latitude: 0, longitude: -179.5 };
  assert.equal(viewport.centerWaypoint(inside), undefined);
  assert.equal(viewport.getMapView().center.x, 180.5);
  assert.equal(viewport.getMapView().scale, 100);
  assert.equal(viewport.getMapView().focus, undefined);
  const outside = { latitude: 2, longitude: -175 };
  assert.equal(viewport.centerWaypoint(outside), undefined);
  const saved = viewport.getMapView();
  const world = georef.latLonToWorld(outside.latitude, 185);
  assert.ok(Math.abs(saved.center.x - world.x) < 1e-10);
  assert.ok(Math.abs(saved.center.y - world.y) < 1e-10);
  assert.equal(saved.scale, 100);
  assert.deepEqual(saved.focus, world);
  viewport.zoomCenter(2);
  assert.ok(Math.abs(viewport.getMapView().center.x - world.x) < 1e-10);
  const restored = makeViewport();
  restored.size = { w: 400, h: 300 };
  restored.layers = viewport.layers;
  restored.requestDraw = () => {};
  assert.equal(restored.restoreMapView(saved), true);
  assert.deepEqual(restored.getMapView(), saved);
  restored.fit();
  assert.equal(restored.getMapView().focus, undefined);
  viewport.layers[0].visible = false;
  assert.match(viewport.centerWaypoint(inside), /Show/);
  viewport.layers[0].visible = true;
  viewport.layers[0].chart = layer('NAD27').chart;
  assert.match(viewport.centerWaypoint(inside), /WGS84/);
  viewport.layers = [];
  assert.match(viewport.centerWaypoint(inside), /Show/);
});

test('zoom slider sets an absolute multiplier, preserves center and respects scale limits', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: 0, oy: 0 };
  viewport.layers = [{ density: 100, bounds: { x0: 0, x1: 2, y0: 0, y1: 2 } }];
  viewport.requestDraw = () => {};
  viewport.setZoomFactor(4);
  assert.equal(viewport.view.scale, 400);
  assert.equal((100 - viewport.view.ox) / viewport.view.scale, 1);
  assert.equal((100 - viewport.view.oy) / viewport.view.scale, 1);
  viewport.setZoomFactor(2);
  assert.equal(viewport.view.scale, 200);
  viewport.setZoomFactor(1000);
  assert.equal(viewport.view.scale, 1600);
  viewport.setZoomFactor(0.01);
  assert.equal(viewport.view.scale, 50);
});

test('NM scale measures local ground distance and accounts for zoom and Mercator latitude', () => {
  for (const latitude of [0, 57.105, 60, -60]) {
    const y = georef.latLonToWorld(latitude, 12).y;
    const first = georef.nauticalScaleBar(y, 100, 160);
    const zoomed = georef.nauticalScaleBar(y, 200, 160);
    for (const [bar, scale] of [[first, 100], [zoomed, 200]]) {
      assert.ok(bar.width > 0 && bar.width <= 160);
      const meters = bar.width / scale * Math.PI / 180 * 6_371_008.8 * Math.cos(latitude * Math.PI / 180);
      assert.ok(Math.abs(meters / 1852 - bar.nauticalMiles) < 1e-9);
      const leading = bar.nauticalMiles / 10 ** Math.floor(Math.log10(bar.nauticalMiles));
      assert.ok([1, 2, 5].some((n) => Math.abs(leading - n) < 1e-9));
    }
    assert.ok(Math.abs(zoomed.nauticalMiles / zoomed.width - first.nauticalMiles / first.width / 2) < 1e-10);
  }
  assert.equal(georef.nauticalScaleBar(0, 0, 160), undefined);
  assert.equal(georef.nauticalScaleBar(0, 100, 0), undefined);
  assert.equal(georef.nauticalScaleBar(NaN, 100, 160), undefined);
});

test('viewport updates NM scale on zoom, pan and resize and suppresses it for ungeoreferenced charts', () => {
  const ctx = { setTransform() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };
  const canvas = { getContext: () => ctx, addEventListener() {} };
  const container = { clientWidth: 200, clientHeight: 200 };
  let bar;
  let resize;
  const oldWindow = globalThis.window;
  const oldObserver = globalThis.ResizeObserver;
  globalThis.window = { devicePixelRatio: 2 };
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe() {}
  };
  try {
    const viewport = new ChartViewport(canvas, container);
    viewport.view = { scale: 100, ox: 100, oy: 100 };
    viewport.requestDraw = () => {};
    viewport.layers = [{
      visible: true, geo: true, density: 1000, chart: catalogChart('A'),
      bounds: { x0: -1, x1: 1, y0: -100, y1: 100 }, draw: () => true,
    }];
    viewport.onDraw = (_center, _geo, _zoom, nextBar) => { bar = nextBar; };
    viewport.draw();
    const equator = bar;
    viewport.zoomCenter(2);
    viewport.draw();
    assert.ok(Math.abs(bar.nauticalMiles / bar.width - equator.nauticalMiles / equator.width / 2) < 1e-10);
    viewport.panBy(0, -georef.latLonToWorld(60, 0).y * viewport.view.scale);
    viewport.draw();
    assert.ok(Math.abs(bar.nauticalMiles / bar.width - equator.nauticalMiles / equator.width / 4) < 1e-10);
    container.clientWidth = 160;
    container.clientHeight = 300;
    resize();
    assert.ok(bar.width <= 32);
    viewport.layers[0].geo = false;
    viewport.draw();
    assert.equal(bar, undefined);
    viewport.layers[0].geo = true;
    viewport.layers[0].visible = false;
    viewport.draw();
    assert.equal(bar, undefined);
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
    if (oldObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = oldObserver;
  }
});

test('draws course-oriented boats at the fix, uses a dot without course, and hides invalid fixes', () => {
  const operations = [];
  const ctx = {
    canvas: { width: 400, height: 400 },
    setTransform: (...args) => operations.push(['transform', ...args]),
    beginPath() {},
    moveTo: (...args) => operations.push(['move', ...args]),
    lineTo: (...args) => operations.push(['line', ...args]),
    rotate: (angle) => operations.push(['rotate', angle]),
    closePath() {},
    fill() { operations.push(['fill', this.fillStyle]); },
    stroke() {},
    arc: (...args) => operations.push(['arc', ...args]),
    save() {},
    restore() {},
    fillRect() {},
    strokeText() {},
    fillText: (text) => operations.push(['label', text]),
  };
  const viewport = makeViewport();
  viewport.canvas = { ...ctx.canvas, getContext: () => ctx };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -50, oy: 100 };
  viewport.layers = [{ visible: true, geo: true, chart: catalogChart('1', '1.kap'), density: 100, bounds: { x0: 0, x1: 2, y0: -1, y1: 1 }, draw: () => true }];
  viewport.requestDraw = () => {};
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    const fix = { latitude: 0, longitude: 1, accuracy: 10, timestamp: Date.now(), course: 90 };
    viewport.setPosition(fix);
    viewport.draw();
    const anchor = operations.find((op) => op[0] === 'transform' && op[1] === 2);
    assert.ok(anchor && Math.abs(anchor[5] - 100) < 1e-8 && Math.abs(anchor[6] - 200) < 1e-8);
    assert.ok(operations.some((op) => op[0] === 'move' && op[1] === 0 && op[2] === -17));
    assert.ok(operations.some((op) => op[0] === 'rotate' && op[1] === Math.PI / 2));
    assert.ok(operations.some((op) => op[0] === 'fill' && op[1] === '#0068d9'));
    assert.equal(operations.some((op) => op[0] === 'label'), false);

    operations.length = 0;
    viewport.setPosition(fix, true);
    viewport.draw();
    assert.ok(operations.some((op) => op[0] === 'fill' && op[1] === '#b34300'));
    assert.ok(operations.some((op) => op[0] === 'label' && op[1] === 'DEMO'));

    for (const course of [0, 180, 270, 359]) {
      operations.length = 0;
      viewport.setPosition({ ...fix, course });
      viewport.draw();
      assert.ok(operations.some((op) => op[0] === 'rotate' && op[1] === course * Math.PI / 180));
    }
    for (const course of [undefined, NaN, -1, 360]) {
      operations.length = 0;
      viewport.setPosition({ ...fix, course });
      viewport.draw();
      assert.ok(operations.some((op) => op[0] === 'arc' && op[1] === 0 && op[2] === 0 && op[3] === 7));
      assert.equal(operations.some((op) => op[0] === 'rotate'), false);
    }
    operations.length = 0;
    viewport.setPosition({ ...fix, timestamp: Date.now() - 31_000 });
    viewport.draw();
    assert.equal(operations.some((op) => op[0] === 'move'), false);
    operations.length = 0;
    viewport.setPosition({ ...fix, longitude: 3 });
    viewport.draw();
    assert.equal(operations.some((op) => op[0] === 'move'), false);
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('demo follows a continuous eight-knot loop near Varberg', () => {
  const first = demoPosition(0, 1000);
  const next = demoPosition(1000, 2000);
  const periodMs = 2 * Math.PI * 600 / (8 * 1852 / 3600) * 1000;
  const lap = demoPosition(periodMs, 3000);
  for (const [fraction, expected] of [[0, 0], [0.25, 270], [0.5, 180], [0.75, 90]]) {
    const fix = demoPosition(periodMs * fraction, 1000);
    assert.ok(Math.abs(fix.course - expected) < 1e-8);
  }
  const bearing = Math.atan2(
    (next.longitude - first.longitude) * Math.cos(first.latitude * Math.PI / 180),
    next.latitude - first.latitude,
  ) * 180 / Math.PI;
  assert.ok(Math.abs(((first.course - bearing + 540) % 360) - 180) < 0.3);
  assert.ok(first.latitude > 57.09 && first.latitude < 57.12);
  assert.ok(first.longitude > 12.19 && first.longitude < 12.23);
  const north = (next.latitude - first.latitude) * 111_200;
  const east = (next.longitude - first.longitude) * 111_200 * Math.cos(first.latitude * Math.PI / 180);
  assert.ok(Math.abs(Math.hypot(north, east) - 8 * 1852 / 3600) < 0.01);
  assert.ok(Math.abs(first.latitude - lap.latitude) < 1e-10);
  assert.ok(Math.abs(first.longitude - lap.longitude) < 1e-10);
  assert.equal(next.timestamp, 2000);
  assert.equal(first.speed, 8 * 1852 / 3600);
});

test('demo steers with a gentle wiggle, reaches the waypoint and continues without jumping', () => {
  let fix = demoPosition(0, 1000);
  const target = { latitude: fix.latitude + 0.003, longitude: fix.longitude + 0.003 };
  const offsets = [];
  let arrived = false;
  for (let second = 1; second <= 200; second++) {
    const before = position.waypointNavigation(fix, target, fix.timestamp);
    const next = advanceDemoPosition(fix, target, 1, second, 1000 + second * 1000);
    const after = position.waypointNavigation(next, target, next.timestamp);
    assert.ok(after.distanceNm <= before.distanceNm);
    if (before.distanceNm > 0.03) {
      offsets.push(((next.course - before.bearing + 540) % 360) - 180);
    }
    fix = next;
    if (after.distanceNm <= position.WAYPOINT_ARRIVAL_NM) {
      arrived = true;
      break;
    }
  }
  assert.ok(arrived);
  assert.ok(Math.max(...offsets) > 5 && Math.min(...offsets) < -5);
  assert.ok(offsets.every((offset) => Math.abs(offset) <= 7.001));
  const held = advanceDemoPosition(fix, target, 1, 201, fix.timestamp + 1000);
  assert.equal(held.latitude, fix.latitude);
  assert.equal(held.longitude, fix.longitude);
  assert.equal(held.speed, 0);
  const continued = advanceDemoPosition(held, undefined, 1, 202, held.timestamp + 1000);
  const travel = position.waypointNavigation(continued, held, continued.timestamp).distanceNm * 1852;
  assert.ok(Math.abs(travel - 8 * 1852 / 3600) < 0.01);
  assert.equal(continued.speed, 8 * 1852 / 3600);
});

test('demo redirects from its current position and crosses the date line', () => {
  const fix = { latitude: 0, longitude: 179.99999, accuracy: 0, timestamp: 1000, course: 0, speed: 8 * 1852 / 3600 };
  const east = advanceDemoPosition(fix, { latitude: 0, longitude: -179.99 }, 1, 0, 2000);
  assert.ok(east.longitude < -179.999);
  assert.ok(Math.abs(east.course - 90) < 0.01);
  const north = advanceDemoPosition(east, { latitude: 1, longitude: east.longitude }, 1, 0, 3000);
  assert.ok(north.latitude > east.latitude);
  assert.ok(Math.abs(north.course) < 0.01);
  const moved = position.waypointNavigation(north, east, north.timestamp).distanceNm * 1852;
  assert.ok(Math.abs(moved - 8 * 1852 / 3600) < 0.01);
});

test('one-hour prediction follows constant course and nautical distance, including the date line', () => {
  for (const latitude of [0, 57.105, -60]) {
    for (const course of [0, 45, 90, 180, 270]) {
      const fix = { latitude, longitude: 179.99, accuracy: 0, timestamp: Date.now(), speed: 8 * 1852 / 3600, course };
      for (const [seconds, expectedNm] of [[300, 8 / 12], [900, 2], [1800, 4], [3600, 8]]) {
        const predicted = position.predictPosition(fix, seconds);
        assert.ok(predicted);
        const lat2 = georef.worldToLatLon(predicted.x, predicted.y).lat * Math.PI / 180;
        const lat1 = latitude * Math.PI / 180;
        const dlat = lat2 - lat1;
        const dmerc = Math.log(Math.tan(Math.PI / 4 + lat2 / 2) / Math.tan(Math.PI / 4 + lat1 / 2));
        const q = Math.abs(dmerc) > 1e-12 ? dlat / dmerc : Math.cos(lat1);
        const east = (predicted.x - fix.longitude) * Math.PI / 180 * q;
        const actualNm = Math.hypot(dlat, east) * 6_371_008.8 / 1852;
        assert.ok(Math.abs(actualNm - expectedNm) < 1e-8);
        const bearing = (Math.atan2(east, dlat) * 180 / Math.PI + 360) % 360;
        assert.ok(Math.abs(((bearing - course + 540) % 360) - 180) < 1e-8);
      }
    }
  }
  const fix = { latitude: 0, longitude: 180, accuracy: 0, timestamp: Date.now(), speed: 8 * 1852 / 3600, course: 90 };
  assert.ok(position.predictPosition(fix, 3600).x > 180);
  for (const update of [{ speed: undefined }, { speed: 0 }, { speed: -1 }, { speed: NaN }, { course: undefined }, { course: 360 }, { timestamp: Date.now() - 31_000 }]) {
    assert.equal(position.predictPosition({ ...fix, ...update }, 3600), undefined);
  }
});

test('course line renders 5, 15, 30 and 60 minute NM labels at correct distances and scales with zoom', () => {
  const operations = [];
  const ctx = {
    setTransform() {}, save() {}, restore() {}, beginPath() {}, closePath() {}, rotate() {}, fillRect() {}, fill() {}, stroke() {},
    moveTo: (x, y) => operations.push(['move', x, y]),
    lineTo: (x, y) => operations.push(['line', x, y]),
    fillText: (text, x, y) => operations.push(['text', text, x, y]),
    strokeText() {},
  };
  const viewport = makeViewport();
  viewport.canvas = { width: 400, height: 400, getContext: () => ctx };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 500, ox: 100, oy: 100 };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: catalogChart('A'),
    bounds: { x0: -180, x1: 180, y0: -180, y1: 180 }, draw: () => true,
  }];
  viewport.requestDraw = () => {};
  const fix = { latitude: 0, longitude: 0, accuracy: 0, timestamp: Date.now(), speed: 8 * 1852 / 3600, course: 90 };
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    for (const simulated of [false, true]) {
      operations.length = 0;
      viewport.setPosition(fix, simulated);
      viewport.draw();
      assert.ok(operations.some((op) => op[0] === 'text' && op[1] === '4 NM (30 min)'));
      assert.ok(operations.some((op) => op[0] === 'text' && op[1] === '8 NM (1 h)'));
      const end = operations.find((op) => op[0] === 'line');
      const start = operations.find((op) => op[0] === 'move');
      assert.ok(Math.abs(end[1] - start[1] - (8 * 1852 / 6_371_008.8 * 180 / Math.PI * 500)) < 1e-8);
      const before = end[1] - start[1];
      for (const [text, fraction] of [['0.67 NM (5 min)', 1 / 12], ['2 NM (15 min)', 1 / 4], ['4 NM (30 min)', 1 / 2], ['8 NM (1 h)', 1]]) {
        const label = operations.find((op) => op[0] === 'text' && op[1] === text);
        assert.ok(label, `Missing ${text}`);
        assert.ok(Math.abs(label[2] - start[1] - before * fraction) < 1e-8);
      }
      operations.length = 0;
      viewport.zoomCenter(2);
      viewport.draw();
      const zoomEnd = operations.find((op) => op[0] === 'line');
      const zoomStart = operations.find((op) => op[0] === 'move');
      assert.ok(Math.abs(zoomEnd[1] - zoomStart[1] - before * 2) < 1e-8);
      viewport.view = { scale: 500, ox: 100, oy: 100 };
    }
    for (const update of [{ speed: undefined }, { speed: 0 }, { course: undefined }]) {
      operations.length = 0;
      viewport.setPosition({ ...fix, ...update });
      ctx.arc = () => {};
      viewport.draw();
      assert.equal(operations.some((op) => op[0] === 'text'), false);
    }
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('visibility counts the CHT/NA prefix and includes exact maximum vertical NM limits', () => {
  const { chartAllowedAtSpan: allowed, DEFAULT_ZOOM_VISIBILITY: settings } = zoomVisibility;
  const charts = ['1', '12', '123', '1234'].map((number) => catalogChart(number));
  const letterCharts = ['A', 'A1', 'AB1', 'SE12'].map((number) => catalogChart(number));
  for (const [nm, expected] of [
    [100, [true, false, false, false]],
    [30.0001, [true, false, false, false]],
    [30, [true, true, false, false]],
    [15.0001, [true, true, false, false]],
    [15, [true, true, true, false]],
    [5.0001, [true, true, true, false]],
    [5, [true, true, true, true]],
    [1, [true, true, true, true]],
  ]) {
    assert.deepEqual(charts.map((chart) => allowed(chart, nm, settings)), expected);
    assert.deepEqual(letterCharts.map((chart) => allowed(chart, nm, settings)), expected);
  }
  assert.equal(allowed(catalogChart('0012', '1_panel.KAP'), 14, settings), false);
  assert.equal(allowed(catalogChart('12345'), 1, settings), false);
  assert.equal(allowed({ fileName: '1234.kap' }, 1, settings), false);
  assert.equal(allowed(catalogChart('1234'), 100, { ...settings, enabled: false }), true);
  assert.equal(allowed(charts[1], 20, { ...settings, twoCharactersMaxNm: 20 }), true);
  assert.equal(allowed(charts[1], 30 + Number.EPSILON * 32, settings), true);
  assert.equal(allowed(charts[1], 30 + 1e-6, settings), false);
  assert.equal(allowed(charts[0], 50.0001, { ...settings, oneCharacterMaxNm: 50 }), false);
  assert.equal(allowed(charts[0], 50, { ...settings, oneCharacterMaxNm: 50 }), true);
  assert.equal(allowed(charts[0], 100, { ...settings, oneCharacterMaxNm: 50, enabled: false }), true);
  assert.equal(allowed(charts[0], undefined, settings), true);
  for (const nm of [undefined, NaN, Infinity, 0, -1]) {
    assert.equal(allowed(charts[1], nm, settings), false);
  }
  assert.equal(allowed(catalogChart('12A'), 20, settings), false);
  assert.equal(allowed(catalogChart('12A'), 10, settings), true);
  assert.equal(allowed(catalogChart(' SE12 '), 5.0001, settings), false);
  assert.equal(allowed(catalogChart(' SE12 '), 5, settings), true);
  const conflictingNumber = catalogChart('SE12', '1.kap', 'Varberg Harbour', '1');
  assert.equal(chartFiles.chartDetailCode(conflictingNumber), 'SE12');
  assert.equal(allowed(conflictingNumber, 5.0001, settings), false);
  assert.equal(allowed(conflictingNumber, 5, settings), true);
  const embedded = chartFiles.loadChartFile('unnumbered.kap', new Uint8Array([
    ...new TextEncoder().encode('BSB/NA=Panel,RA=2,2\nCHT/NA=A12 Varberg Harbour,NU=1\n'),
    26, 0, 1,
  ]));
  assert.equal(allowed(embedded, 15.0001, settings), false);
  assert.equal(allowed(embedded, 15, settings), true);
});

test('charts with missing or unsupported-length CHT/NA prefixes stay hidden at every zoom while rules are enabled', () => {
  const { chartAllowedAtSpan: allowed, DEFAULT_ZOOM_VISIBILITY: settings } = zoomVisibility;
  const charts = [
    { fileName: '1.kap' },
    { fileName: 'unnumbered.kap' },
    catalogChart(''),
    catalogChart('   '),
    catalogChart('ABCDE'),
    catalogChart('12345'),
    catalogChart('', '1.kap', 'Varberg', '1'),
    catalogChart('SE12', 'panel.kap', ''),
  ];
  for (const chart of charts) {
    for (const factor of [0, 1, 5, 10, 15, 100]) {
      assert.equal(allowed(chart, factor, settings), false);
    }
    assert.equal(allowed(chart, 1, { ...settings, enabled: false }), true);
  }
});

test('zoom visibility rejects invalid settings and preserves manual visibility and zoom bounds', () => {
  const { isZoomVisibilitySettings: valid, DEFAULT_ZOOM_VISIBILITY: settings } = zoomVisibility;
  assert.equal(valid(settings), true);
  assert.equal(valid({ ...settings, oneCharacterMaxNm: -1 }), false);
  assert.equal(valid({ ...settings, oneCharacterMaxNm: NaN }), false);
  assert.equal(valid({ ...settings, oneCharacterMaxNm: 30 }), false);
  assert.equal(valid({ ...settings, oneCharacterMaxNm: 50 }), true);
  assert.equal(valid({ ...settings, twoCharactersMaxNm: 0 }), false);
  assert.equal(valid({ ...settings, twoCharactersMaxNm: NaN }), false);
  assert.equal(valid({ ...settings, threeCharactersMaxNm: 30 }), false);
  assert.equal(valid({ ...settings, fourCharactersMaxNm: Infinity }), false);
  assert.equal(valid({ ...settings, fourCharactersMaxNm: 0 }), false);
  assert.equal(valid({ ...settings, enabled: 'yes' }), false);
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: 0, oy: 0 };
  viewport.requestDraw = () => {};
  viewport.layers = ['1.kap', '12.kap', '123.kap', '1234.kap'].map((fileName, index) => ({
    visible: true, geo: true, density: 1000, chart: catalogChart(['A', 'A1', 'AB1', 'SE12'][index], fileName), bounds: { x0: 0, x1: 2, y0: 0, y1: 2 },
  }));
  const limits = viewport.scaleLimits();
  const fitScale = viewport.fitScale;
  assert.equal(viewport.visibleLayers.length, 1);
  viewport.layers[1].visible = false;
  setVerticalSpan(viewport, 12);
  assert.deepEqual(viewport.visibleLayers.map((layer) => layer.chart.fileName), ['1.kap', '123.kap']);
  assert.equal(viewport.fitScale, fitScale);
  assert.deepEqual(viewport.scaleLimits(), limits);
  viewport.setZoomVisibility({ ...settings, enabled: false });
  assert.equal(viewport.visibleLayers.length, 3);
  assert.equal(viewport.layers[1].visible, false);
});

test('adding a BSB catalog to a loaded panel updates renderer filtering without replacing the layer', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: 0, oy: 0 };
  viewport.requestDraw = () => {};
  const chart = catalogChart('1234', 'panel.kap');
  const oldChart = { ...chart, catalog: undefined };
  const existing = {
    id: 'panel', chart: oldChart, visible: true, geo: true, density: 1000,
    bounds: { x0: 0, x1: 2, y0: 0, y1: 2 },
    setVisible(visible) { this.visible = visible; },
  };
  viewport.layers = [existing];
  assert.equal(viewport.visibleLayers.length, 0);
  setVerticalSpan(viewport, 5);
  assert.equal(viewport.visibleLayers.length, 0);
  viewport.setLayers([{ id: 'panel', chart, visible: true }]);
  assert.equal(viewport.layers[0], existing);
  assert.equal(viewport.visibleLayers.length, 1);
  setVerticalSpan(viewport, 100);
  assert.equal(viewport.visibleLayers.length, 0);
});

test('vertical NM span measures top-to-bottom meridian distance, not a local scale approximation', () => {
  for (const [top, bottom] of [[58, 57], [80, 0], [1, -1]]) {
    const span = georef.verticalMapSpanNm(georef.latLonToWorld(top, 12).y, georef.latLonToWorld(bottom, 12).y);
    const expected = (top - bottom) * Math.PI / 180 * 6_371_008.8 / 1852;
    assert.ok(Math.abs(span - expected) < 1e-9);
  }
  assert.equal(georef.verticalMapSpanNm(0, 0), undefined);
  assert.equal(georef.verticalMapSpanNm(NaN, 0), undefined);
});

test('filtering follows screen height and latitude even when the zoom multiplier is unchanged', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 500, ox: 100, oy: 100 };
  viewport.layers = ['A', 'A1'].map((code) => ({
    geo: true, visible: true, density: 1000, chart: catalogChart(code),
    bounds: { x0: -180, x1: 180, y0: -180, y1: 180 },
  }));
  const factor = viewport.view.scale / viewport.fitScale;
  assert.ok(viewport.verticalNm < 30);
  assert.equal(viewport.visibleLayers.length, 2);
  viewport.size.h = 400;
  viewport.view.oy = 200;
  assert.equal(viewport.view.scale / viewport.fitScale, factor);
  assert.ok(viewport.verticalNm > 30);
  assert.equal(viewport.visibleLayers.length, 1);
  viewport.view.oy = 200 - georef.latLonToWorld(60, 0).y * viewport.view.scale;
  assert.equal(viewport.view.scale / viewport.fitScale, factor);
  assert.ok(viewport.verticalNm < 30);
  assert.equal(viewport.visibleLayers.length, 2);
});

test('legacy multiplier settings migrate to NM defaults while preserving the visibility switch', () => {
  const { migrateLegacyZoomVisibility: migrate, DEFAULT_ZOOM_VISIBILITY: defaults } = zoomVisibility;
  const legacy = { enabled: false, oneDigitFrom: 0, twoDigitsFrom: 5, threeDigitsFrom: 10, fourDigitsFrom: 15 };
  assert.deepEqual(migrate(legacy), { ...defaults, enabled: false });
  const { oneDigitFrom: _one, ...older } = legacy;
  assert.deepEqual(migrate(older), { ...defaults, enabled: false });
  assert.equal(migrate({ ...legacy, twoDigitsFrom: 0 }), undefined);
  assert.equal(migrate({ ...legacy, enabled: 'false' }), undefined);
  assert.equal(migrate(defaults), undefined);
});

test('waypoint numbers stay fixed through editing, deletion, and deleting every point', () => {
  const { putWaypoint, isWaypointStore } = waypoints;
  const input = { name: ' Harbour ', latitude: 57.105, longitude: 12.205 };
  const first = putWaypoint({ nextNumber: 1, points: [] }, input);
  const second = putWaypoint(first, { ...input, name: 'Anchorage' });
  assert.deepEqual(second.points.map((p) => p.number), [1, 2]);
  assert.equal(first.points[0].name, 'Harbour');
  const edited = putWaypoint(second, { name: 'New position', latitude: -30, longitude: 179.99 }, 2);
  assert.equal(edited.nextNumber, 3);
  assert.equal(edited.points[1].number, 2);
  assert.equal(edited.points[1].latitude, -30);
  assert.equal(second.points[1].latitude, input.latitude);
  const third = putWaypoint({ ...edited, points: edited.points.filter((p) => p.number !== 1) }, input);
  assert.deepEqual(third.points.map((p) => p.number), [2, 3]);
  const fourth = putWaypoint({ ...third, points: [] }, input);
  assert.equal(fourth.points[0].number, 4);
  assert.ok(isWaypointStore(structuredClone(fourth)));
  assert.throws(() => putWaypoint(fourth, input, 99), /no longer exists/);
});

test('waypoint validation rejects invalid coordinates, duplicate IDs and invalid counters', () => {
  const point = { number: 1, name: 'Harbour', latitude: 57, longitude: 12 };
  const store = { nextNumber: 2, points: [point] };
  assert.ok(waypoints.isWaypointStore(store));
  for (const update of [{ latitude: 90 }, { latitude: -90 }, { longitude: 181 }, { latitude: NaN }, { name: ' ' }]) {
    assert.equal(waypoints.isWaypointStore({ ...store, points: [{ ...point, ...update }] }), false);
    assert.throws(() => waypoints.putWaypoint({ nextNumber: 1, points: [] }, { ...point, ...update }), /valid/);
  }
  for (const invalid of [
    { ...store, points: [point, point] }, { ...store, nextNumber: 1 },
    { ...store, nextNumber: 1.5 }, { ...store, points: [{ ...point, number: -1 }] },
    { ...store, points: [null] },
  ]) assert.equal(waypoints.isWaypointStore(invalid), false);
});

test('chart coordinates and named markers follow map transforms across the date line', () => {
  const viewport = makeViewport();
  const operations = [];
  const ctx = {
    setTransform: (...args) => operations.push(['transform', ...args]),
    fillRect() {}, save() {}, restore() {}, beginPath() {}, arc() {}, fill() {}, stroke() {},
    strokeText() {}, fillText: (...args) => operations.push(['text', ...args]),
  };
  viewport.canvas = {
    width: 400, height: 400, getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 30, top: 50 }),
  };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17_900, oy: 100 };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 179, x1: 181, y0: -1, y1: 1 }, draw: () => true,
  }];
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.requestDraw = () => {};
  const point = viewport.waypointPositionAt(180, 150);
  assert.ok(Math.abs(point.latitude) < 1e-10);
  assert.equal(point.longitude, -179.5);
  viewport.setWaypoints([{ ...point, name: 'Date line', number: 7 }]);
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    viewport.draw();
    assert.ok(operations.some((op) => op[0] === 'text' && op[1] === 'Date line'));
    assert.ok(operations.some((op) => op[0] === 'transform' && Math.abs(op[5] - 300) < 1e-8 && Math.abs(op[6] - 200) < 1e-8));
    operations.length = 0;
    viewport.setWaypoints([{ ...point, name: 'Updated name', number: 7 }]);
    viewport.view.ox += 10;
    viewport.draw();
    assert.ok(operations.some((op) => op[0] === 'text' && op[1] === 'Updated name'));
    assert.ok(operations.some((op) => op[0] === 'transform' && Math.abs(op[5] - 320) < 1e-8));
    viewport.layers[0].chart = layer('NAD27').chart;
    assert.throws(() => viewport.waypointPositionAt(180, 150), /WGS84/);
    operations.length = 0;
    viewport.draw();
    assert.equal(operations.some((op) => op[0] === 'text'), false);
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('chart and waypoint taps preserve drag, pinch, double-tap and cancelled gestures', async () => {
  const ctx = { setTransform() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };
  const canvas = {
    getContext: () => ctx, addEventListener() {}, removeEventListener() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 30, top: 50 }),
  };
  const oldWindow = globalThis.window;
  const oldObserver = globalThis.ResizeObserver;
  const oldCancel = globalThis.cancelAnimationFrame;
  globalThis.window = { devicePixelRatio: 2 };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.cancelAnimationFrame = () => {};
  const viewport = new ChartViewport(canvas, { clientWidth: 200, clientHeight: 200 });
  try {
    viewport.requestDraw = () => {};
    viewport.panBy = () => {};
    let zooms = 0;
    viewport.zoomAt = () => { zooms++; };
    viewport.view = { scale: 100, ox: -17_900, oy: 100 };
    viewport.layers = [{
      visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
      bounds: { x0: 179, x1: 181, y0: -1, y1: 1 }, draw: () => true, destroy() {},
    }];
    viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
    const first = { number: 1, name: 'First', latitude: 0, longitude: -179.5 };
    const second = { ...first, number: 2, name: 'Second', longitude: -179.4 };
    viewport.setWaypoints([first, second]);
    assert.equal(viewport.waypointAt({ x: 150, y: 100 }).number, 1);
    assert.equal(viewport.waypointAt({ x: 157, y: 100 }).number, 2);
    viewport.setWaypoints([first, { ...second, longitude: first.longitude }]);
    assert.equal(viewport.waypointAt({ x: 150, y: 100 }).number, 2);
    viewport.setWaypoints([first, second]);
    assert.equal(viewport.waypointAt({ x: 100, y: 100 }), undefined);
    viewport.layers[0].visible = false;
    assert.equal(viewport.waypointAt({ x: 150, y: 100 }), undefined);
    viewport.layers[0].visible = true;
    viewport.layers[0].chart = layer('NAD27').chart;
    assert.equal(viewport.waypointAt({ x: 150, y: 100 }), undefined);
    viewport.layers[0].chart = layer('WGS84').chart;
    const selected = [];
    const chartTaps = [];
    viewport.onWaypointTap = (number) => selected.push(number);
    viewport.onChartTap = (x, y) => chartTaps.push([x, y]);
    const event = (type, x = 150, y = 100, id = 1) =>
      ({ type, pointerId: id, button: 0, clientX: x + 30, clientY: y + 50 });
    const tap = () => { viewport.onPointerDown(event('pointerdown')); viewport.onPointerUp(event('pointerup')); };
    tap();
    await delay(400);
    assert.deepEqual(selected, [1]);
    assert.deepEqual(chartTaps, []);

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown', 70, 100));
    viewport.onPointerUp(event('pointerup', 70, 100));
    await delay(400);
    assert.deepEqual(chartTaps, [[100, 150]]);

    viewport.cancelTap();
    tap(); tap();
    await delay(400);
    assert.equal(zooms, 1);
    assert.deepEqual(selected, [1]);
    assert.equal(chartTaps.length, 1);

    viewport.cancelTap();
    for (let i = 0; i < 2; i++) {
      viewport.onPointerDown(event('pointerdown', 70, 100));
      viewport.onPointerUp(event('pointerup', 70, 100));
    }
    await delay(400);
    assert.equal(zooms, 2);
    assert.equal(chartTaps.length, 1);

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown'));
    viewport.onPointerMove(event('pointermove', 175));
    viewport.onPointerUp(event('pointerup', 175));
    viewport.onPointerDown(event('pointerdown'));
    viewport.onPointerDown(event('pointerdown', 180, 100, 2));
    viewport.onPointerUp(event('pointerup', 150, 100, 1));
    viewport.onPointerUp(event('pointerup', 180, 100, 2));
    viewport.onPointerDown(event('pointerdown'));
    viewport.onPointerUp(event('pointercancel'));
    await delay(400);
    assert.deepEqual(selected, [1]);
    assert.equal(chartTaps.length, 1);

    viewport.cancelTap();
    tap();
    viewport.setWaypoints([]);
    await delay(400);
    assert.deepEqual(selected, [1]);
    assert.equal(chartTaps.length, 1);
  } finally {
    viewport.destroy();
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
    if (oldObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = oldObserver;
    if (oldCancel === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = oldCancel;
  }
});

test('saved map view restores centre and magnification across screen sizes and date line', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 500, ox: -90_150, oy: 150 };
  viewport.layers = [{ geo: true, density: 1000, bounds: { x0: 179, x1: 182, y0: -1, y1: 1 } }];
  const saved = viewport.getMapView();
  assert.deepEqual(saved, { center: { x: 180.5, y: -0.1 }, scale: 500, geo: true });
  for (const size of [{ w: 200, h: 200 }, { w: 400, h: 300 }]) {
    const restored = makeViewport();
    restored.size = size;
    restored.layers = viewport.layers;
    restored.requestDraw = () => {};
    assert.equal(restored.restoreMapView(saved), true);
    assert.deepEqual(restored.getMapView(), saved);
    restored.zoomCenter(2);
    assert.equal(restored.getMapView().scale, 1000);
    assert.deepEqual(restored.getMapView().center, saved.center);
  }
});

test('map view restoration rejects incompatible coordinates and keeps zoom within supported bounds', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.layers = [{ geo: true, density: 100, bounds: { x0: 0, x1: 2, y0: 0, y1: 2 } }];
  viewport.requestDraw = () => {};
  const saved = { center: { x: 1, y: 1 }, scale: 400, geo: true };
  assert.equal(viewport.restoreMapView({ ...saved, geo: false }), false);
  assert.equal(viewport.getMapView(), undefined);
  assert.equal(viewport.restoreMapView({ ...saved, scale: 0 }), false);
  assert.equal(viewport.restoreMapView({ ...saved, scale: 100_000 }), true);
  assert.equal(viewport.getMapView().scale, 1600);
  viewport.layers = [];
  assert.equal(viewport.restoreMapView(saved), false);
  assert.equal(viewport.getMapView(), undefined);
});

test('map view storage preserves exact values and surfaces malformed data and storage failures', () => {
  const saved = { center: { x: 12.205, y: -69.9 }, scale: 1234.56789, geo: true };
  const oldStorage = globalThis.localStorage;
  const data = new Map();
  globalThis.localStorage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  try {
    assert.equal(mapViewStorage.loadMapView(), undefined);
    mapViewStorage.saveMapView(saved);
    assert.deepEqual(mapViewStorage.loadMapView(), saved);
    for (const invalid of [{ ...saved, scale: -1 }, { ...saved, center: { x: null, y: 0 } }, { ...saved, geo: 'true' },
      { ...saved, focus: { x: null, y: 0 } }, { ...saved, geo: false, focus: { x: 1, y: 1 } }]) {
      data.set('seachart.mapView', JSON.stringify(invalid));
      assert.throws(() => mapViewStorage.loadMapView(), /invalid/);
    }
    data.set('seachart.mapView', '{broken');
    assert.throws(() => mapViewStorage.loadMapView(), SyntaxError);
    globalThis.localStorage.setItem = () => { throw new Error('Storage denied'); };
    assert.throws(() => mapViewStorage.saveMapView(saved), /Storage denied/);
  } finally {
    if (oldStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = oldStorage;
  }
});
