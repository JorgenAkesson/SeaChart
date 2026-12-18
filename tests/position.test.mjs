import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import polygonClipping from 'polygon-clipping';

let server;
let position;
let ChartViewport;
let ChartLayer;
let demoPosition;
let advanceDemoPosition;
let zoomVisibility;
let chartCoverage;
let chartFiles;
let georef;
let waypoints;
let mapViewStorage;
let ChartView;
let MapScale;
let App;
let routes;
let RoutesSettings;
let SideMenu;
let ChartPickerDialog;
let tracks;
let RouteEditor;
let TrackSettings;
let HelpDialog;
let ZoomVisibilityDialog;
let WaypointsDialog;
let positionFromFix;

before(async () => {
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  position = await server.ssrLoadModule('/src/chart/position.ts');
  ({ ChartViewport } = await server.ssrLoadModule('/src/chart/ChartViewport.ts'));
  ({ ChartLayer } = await server.ssrLoadModule('/src/chart/ChartLayer.ts'));
  ({ demoPosition, advanceDemoPosition } = await server.ssrLoadModule('/src/chart/demoPosition.ts'));
  zoomVisibility = await server.ssrLoadModule('/src/chart/zoomVisibility.ts');
  chartCoverage = await server.ssrLoadModule('/src/chart/chartCoverage.ts');
  chartFiles = await server.ssrLoadModule('/src/chart/chartFile.ts');
  georef = await server.ssrLoadModule('/src/chart/georef.ts');
  waypoints = await server.ssrLoadModule('/src/chart/waypoints.ts');
  mapViewStorage = await server.ssrLoadModule('/src/chart/mapViewStorage.ts');
  ({ ChartView, MapScale } = await server.ssrLoadModule('/src/components/ChartView.tsx'));
  ({ default: App } = await server.ssrLoadModule('/src/App.tsx'));
  routes = await server.ssrLoadModule('/src/chart/routes.ts');
  ({ RoutesSettings } = await server.ssrLoadModule('/src/components/RoutesSettings.tsx'));
  ({ SideMenu } = await server.ssrLoadModule('/src/components/SideMenu.tsx'));
  ({ ChartPickerDialog } = await server.ssrLoadModule('/src/components/ChartPickerDialog.tsx'));
  tracks = await server.ssrLoadModule('/src/chart/tracks.ts');
  ({ RouteEditor } = await server.ssrLoadModule('/src/components/RouteEditor.tsx'));
  ({ TrackSettings } = await server.ssrLoadModule('/src/components/TrackSettings.tsx'));
  ({ HelpDialog } = await server.ssrLoadModule('/src/components/HelpDialog.tsx'));
  ({ ZoomVisibilityDialog } = await server.ssrLoadModule('/src/components/ZoomVisibilityDialog.tsx'));
  ({ WaypointsDialog } = await server.ssrLoadModule('/src/components/WaypointsDialog.tsx'));
  ({ positionFromFix } = await server.ssrLoadModule('/src/components/useDevicePosition.ts'));
});

after(async () => {
  await server?.close();
});

function makeViewport() {
  const viewport = Object.create(ChartViewport.prototype);
  viewport.zoomVisibility = zoomVisibility.DEFAULT_ZOOM_VISIBILITY;
  viewport.waypoints = [];
  viewport.aisTargets = [];
  viewport.routeWaypointNumbers = [];
  viewport.routePathNumbers = [];
  viewport.tracks = [];
  viewport.tileCache = { beginFrame() {}, endFrame() {}, dispose() {} };
  viewport.rotation = 0;
  viewport.pointers = new Map();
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

function scaledChart(scale, fileName = 'panel.kap') {
  const chart = catalogChart('Unrelated', fileName);
  return { ...chart, kap: { ...chart.kap, scale } };
}

function rectangle(x0, y0, x1, y1) {
  return [[[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]];
}

function coveredLayer(id, scale, bounds, visible = true) {
  const { x0, y0, x1, y1 } = bounds;
  return { id, visible, geo: true, density: 1000, chart: scaledChart(scale), bounds, coverage: rectangle(x0, y0, x1, y1) };
}

function coverageArea(multiPolygon) {
  const ringArea = (ring) => Math.abs(ring.reduce((sum, point, index) => {
    const next = ring[(index + 1) % ring.length];
    return sum + point[0] * next[1] - next[0] * point[1];
  }, 0) / 2);
  return multiPolygon.reduce((sum, polygon) => sum + ringArea(polygon[0]) -
    polygon.slice(1).reduce((holes, ring) => holes + ringArea(ring), 0), 0);
}

function layer(datum, visible = true, refs = [
  { x: 0, y: 0, lat: 1, lon: 1 },
  { x: 1, y: 0, lat: 1, lon: 2 },
  { x: 0, y: 1, lat: 0, lon: 1 },
]) {
  return { visible, chart: { kap: { datum, refs } } };
}

test('routes share waypoint references, preserve order and allow empty routes without changing waypoints', () => {
  const points = [1, 2, 3].map((number) => ({ number, name: `Point ${number}`, latitude: 0, longitude: number }));
  const snapshot = structuredClone(points);
  let store = routes.putRoute({ nextId: 1, routes: [] }, { name: ' First ', waypointNumbers: [3, 1] }, points);
  store = routes.putRoute(store, { name: 'Second', waypointNumbers: [1, 2] }, points);
  assert.equal(store.routes[0].name, 'First');
  assert.deepEqual(store.routes.map((route) => route.waypointNumbers), [[3, 1], [1, 2]]);
  store = routes.putRoute(store, { name: 'Reordered', waypointNumbers: [1, 3] }, points, 1);
  assert.equal(store.nextId, 3);
  assert.deepEqual(store.routes[0].waypointNumbers, [1, 3]);
  const remaining = routes.removeMissingRouteWaypoints(store, points.filter((point) => point.number !== 1));
  assert.deepEqual(remaining.routes.map((route) => route.waypointNumbers), [[3], [2]]);
  const empty = routes.removeMissingRouteWaypoints(remaining, []);
  assert.deepEqual(empty.routes.map((route) => route.waypointNumbers), [[], []]);
  assert.equal(empty.routes.length, 2);
  assert.deepEqual(points, snapshot);
  assert.throws(() => routes.putRoute(store, { name: 'Broken', waypointNumbers: [4] }, points), /missing waypoint/);
  assert.throws(() => routes.putRoute(store, { name: 'Duplicate', waypointNumbers: [1, 1] }, points), /only once/);
  assert.throws(() => routes.putRoute(store, { name: '', waypointNumbers: [] }, points), /route name/);
  assert.equal(routes.isRouteStore({ nextId: 1, routes: [] }), true);
  assert.equal(routes.isRouteStore({ nextId: 2, routes: [{ id: 1, name: 'Bad', waypointNumbers: [-1] }] }), false);
  assert.equal(routes.isRouteStore({ nextId: 2, routes: [store.routes[0], store.routes[0]] }), false);
});

test('route lengths sum ordered rhumb-line legs and recalculate after edits without bridging missing references', () => {
  const degreeNm = Math.PI / 180 * 6_371_008.8 / 1852;
  const points = [
    { number: 1, name: 'A', latitude: 0, longitude: 0 },
    { number: 2, name: 'B', latitude: 0, longitude: 1 },
    { number: 3, name: 'C', latitude: 1, longitude: 1 },
    { number: 4, name: 'Same as B', latitude: 0, longitude: 1 },
  ];
  assert.ok(Math.abs(routes.routeLengthNm([1, 2, 3], points) - 2 * degreeNm) < 1e-8);
  assert.equal(routes.routeLengthNm([], points), 0);
  assert.equal(routes.routeLengthNm([1], points), 0);
  assert.equal(routes.routeLengthNm([1, 2, 4, 3], points), routes.routeLengthNm([1, 2, 3], points));
  assert.ok(routes.routeLengthNm([1, 3, 2], points) > routes.routeLengthNm([1, 2, 3], points));
  assert.ok(routes.routeLengthNm([1, 2, 3], points.map(p => p.number === 2 ? { ...p, longitude: 2 } : p)) > 2 * degreeNm);
  assert.ok(routes.routeLengthNm([1, 3], points) < 2 * degreeNm);
  assert.equal(routes.routeLengthNm([1, 9, 3], points), undefined);
  assert.equal(routes.routeLengthNm([1], [{ ...points[0], latitude: 90 }]), undefined);
  const crossing = [{ ...points[0], longitude: 179.75 }, { ...points[1], longitude: -179.75 }];
  assert.ok(Math.abs(routes.routeLengthNm([1, 2], crossing) - 0.5 * degreeNm) < 1e-8);
});

test('distance to route end adds the current target distance only to subsequent legs', () => {
  const degreeNm = Math.PI / 180 * 6_371_008.8 / 1852;
  const points = [0, 1, 2].map((longitude, i) => ({ number: i + 1, name: `P${i}`, latitude: 0, longitude }));
  for (const [target, boatLon, expected] of [[1, -0.5, 2.5], [2, 0.5, 1.5], [3, 1.5, 0.5]]) {
    const reading = position.waypointNavigation(
      { latitude: 0, longitude: boatLon, accuracy: 3, timestamp: 1000 }, points[target - 1], 1000,
    );
    const remaining = reading.distanceNm + routes.routeLengthNm([1, 2, 3], points, target);
    assert.ok(Math.abs(remaining - expected * degreeNm) < 1e-8);
  }
  assert.equal(routes.routeLengthNm([1, 2, 3], points, 9), undefined);
  assert.equal(routes.routeLengthNm([1, 2, 9], points, 2), undefined);
});

test('route settings and editor show the summed length after the route name', () => {
  const points = [0, 1, 2].map((longitude, i) => ({ number: i + 1, name: `P${i}`, latitude: 0, longitude }));
  const expected = (2 * Math.PI / 180 * 6_371_008.8 / 1852).toFixed(3);
  const route = { id: 1, name: 'Trip', waypointNumbers: [1, 2, 3] };
  const settings = renderToStaticMarkup(createElement(RoutesSettings, {
    routes: [route], waypoints: points, editingRoute: false, onStart() {}, onEdit() {}, async onDelete() {},
  }));
  assert.ok(settings.includes(`<h3>Trip (${expected} NM)</h3>`));
  const editor = renderToStaticMarkup(createElement(RouteEditor, {
    draft: route, waypoints: points, onChange() {}, async onSave() {}, onCancel() {}, onHide() {},
  }));
  assert.ok(editor.indexOf(`Total length: ${expected} NM`) > editor.indexOf('Route name'));
  const invalid = renderToStaticMarkup(createElement(RoutesSettings, {
    routes: [route], waypoints: [], editingRoute: false, onStart() {}, onEdit() {}, async onDelete() {},
  }));
  assert.match(invalid, /Trip \(length unavailable\)/);
});

test('only saved waypoint edit dialogs offer removal, disabled when storage is unavailable', () => {
  const point = { number: 1, name: 'Harbour', latitude: 59.4, longitude: 17.45 };
  const props = {
    store: { nextNumber: 2, points: [point] },
    saveAvailable: true, onNavigate() {}, async onSave() {}, onClose() {},
  };
  const edit = renderToStaticMarkup(createElement(WaypointsDialog, { ...props, initialWaypoint: point }));
  assert.match(edit, /<button type="button">Remove waypoint<\/button>/);
  const unavailable = renderToStaticMarkup(createElement(WaypointsDialog, {
    ...props, initialWaypoint: point, saveAvailable: false,
  }));
  assert.match(unavailable, /<button type="button" disabled="">Remove waypoint<\/button>/);
  const create = renderToStaticMarkup(createElement(WaypointsDialog, { ...props, initialPosition: point }));
  assert.doesNotMatch(create, /Remove waypoint/);
});

test('route navigation advances once per fresh fix and completes only after its final waypoint', () => {
  const route = { id: 1, name: 'Trip', waypointNumbers: [1, 2, 3] };
  const first = { kind: 'route', routeId: 1, number: 1 };
  const second = routes.advanceRouteNavigation(first, route, 1000);
  assert.equal(second.number, 2);
  assert.equal(routes.advanceRouteNavigation(second, route, 1000), second);
  assert.equal(routes.advanceRouteNavigation(second, route, 999), second);
  const last = routes.advanceRouteNavigation(second, route, 2000);
  assert.equal(last.number, 3);
  assert.equal(routes.advanceRouteNavigation(last, route, 3000), undefined);
  assert.equal(routes.advanceRouteNavigation(first, { ...route, waypointNumbers: [1] }, 1000), undefined);
});

test('active route edits keep the target or advance to its next remaining successor', () => {
  const previous = { id: 1, name: 'Trip', waypointNumbers: [1, 2, 3, 4] };
  const active = { kind: 'route', routeId: 1, number: 2, lastArrivalTimestamp: 1000 };
  assert.equal(routes.reconcileRouteNavigation(active, previous, { ...previous, waypointNumbers: [4, 2, 1] }), active);
  assert.deepEqual(routes.reconcileRouteNavigation(active, previous, { ...previous, waypointNumbers: [1, 4] }), { ...active, number: 4 });
  assert.equal(routes.reconcileRouteNavigation(active, previous, { ...previous, waypointNumbers: [1] }), undefined);
  assert.equal(routes.reconcileRouteNavigation(active, previous, { ...previous, waypointNumbers: [] }), undefined);
  assert.equal(routes.reconcileRouteNavigation(active, previous, undefined), undefined);
});

test('route settings disable starting an empty route but keep it editable and deletable', () => {
  const html = renderToStaticMarkup(createElement(RoutesSettings, {
    routes: [{ id: 1, name: 'Empty', waypointNumbers: [] }],
    waypoints: [], editingRoute: false, onStart() {}, onEdit() {}, async onDelete() {},
  }));
  assert.match(html, /disabled="">Start/);
  assert.match(html, /<button type="button">Edit<\/button>/);
  assert.match(html, /<button type="button">Delete<\/button>/);
  assert.match(html, /Empty route/);
});

test('routes appear in an expandable side-menu section like waypoints and charts', () => {
  const html = renderToStaticMarkup(createElement(SideMenu, {
    open: true, routesReady: true, routes: [{ id: 1, name: 'Trip', waypointNumbers: [1] }],
    editingRoute: false, charts: [{ id: '1', title: 'Chart', visible: true }],
    waypointsReady: true, waypoints: [{ number: 1, name: 'Harbour', latitude: 0, longitude: 0 }],
    showZoomPanel: false, demoActive: false,
  }));
  for (const section of ['Waypoints', 'Routes', 'Charts']) {
    assert.ok(html.includes(`<details class="menu-chart-list"><summary>${section} (1)</summary>`));
  }
  assert.match(html, /class="routes-settings"/);
  assert.match(html, /aria-label="Route Trip"/);
  assert.doesNotMatch(html, /role="dialog"|Routes settings/);
});

test('demo GPS is controlled by an enable checkbox', () => {
  const render = (demoActive) => renderToStaticMarkup(createElement(SideMenu, {
    open: true, routesReady: true, routes: [], editingRoute: false, charts: [],
    waypointsReady: true, waypoints: [], showZoomPanel: false, demoActive,
    onDemoActiveChange() {},
  }));
  assert.match(render(false), /<input type="checkbox"\/>Enable demo GPS \(Varberg\)/);
  assert.match(render(true), /<input type="checkbox" checked="?"?\/>Enable demo GPS \(Varberg\)/);
});

test('chart visibility settings appear below the debug panel and above track controls', () => {
  const html = renderToStaticMarkup(createElement(SideMenu, {
    open: true, routesReady: true, routes: [], editingRoute: false, charts: [],
    waypointsReady: true, waypoints: [], showZoomPanel: false, demoActive: false,
    movementTrackSettings: createElement(TrackSettings, {
      enabled: false, ready: true, count: 0, async onChange() {}, async onRemoveAll() {},
    }),
  }));
  assert.ok(html.indexOf('Debug panel') < html.indexOf('Chart visibility by zoom'));
  assert.ok(html.indexOf('Chart visibility by zoom') < html.indexOf('Record tracks'));
});

test('inline route settings preserve the route-editing guard', () => {
  const html = renderToStaticMarkup(createElement(RoutesSettings, {
    routes: [{ id: 1, name: 'Trip', waypointNumbers: [1] }],
    waypoints: [{ number: 1, name: 'Harbour', latitude: 0, longitude: 0 }],
    editingRoute: true, onStart() {}, onEdit() {}, async onDelete() {},
  }));
  for (const action of ['Start', 'Edit', 'Delete']) {
    assert.ok(html.includes(`<button type="button" disabled="">${action}</button>`));
  }
  assert.match(html, /Save or cancel route editing before changing routes/);
});

test('stored movement tracks retain old positions in time order and separate device and demo paths', () => {
  const first = { trackId: 'trip', source: 'device', latitude: 0, longitude: 179.5, timestamp: 1000 };
  const second = { ...first, longitude: -179.5, timestamp: 2000 };
  const demo = { ...first, trackId: 'simulation', source: 'demo', timestamp: 3000 };
  const restored = tracks.restoreTracks([second, demo, first]);
  assert.deepEqual(restored.map((track) => track.points), [[first, second], [demo]]);
  const next = { ...second, timestamp: 4000 };
  const appended = tracks.appendTrackPoint(restored, next);
  assert.deepEqual(appended[0].points, [first, second, next]);
  assert.deepEqual(restored[0].points, [first, second]);
  assert.deepEqual(tracks.appendTrackPoint([], demo)[0].points, [demo]);
  for (const point of [null, { ...first, latitude: 90 }, { ...first, timestamp: NaN }, { ...first, source: 'off' }]) {
    assert.throws(() => tracks.restoreTracks([point]), /invalid/);
  }
  assert.throws(() => tracks.restoreTracks([first, { ...second, source: 'demo' }]), /mixes/);
});

test('route creation and editing float without blocking map selection and expose movement controls', () => {
  for (const id of [undefined, 1]) {
    const html = renderToStaticMarkup(createElement(RouteEditor, {
      draft: { id, name: 'Trip', waypointNumbers: [] }, waypoints: [],
      onChange() {}, async onSave() {}, onCancel() {}, onHide() {},
    }));
    assert.match(html, /role="dialog" aria-modal="false"/);
    assert.doesNotMatch(html, /class="dialog-backdrop"/);
    assert.match(html, /aria-label="Move route editor"/);
    assert.match(html, /Hide editor/);
    assert.match(html, /Tap map markers/);
    assert.match(html, /Save route/);
  }
});

test('settings drawer contains track controls while charts, waypoints and routes stay in the main menu', () => {
  const html = renderToStaticMarkup(createElement(SideMenu, {
    open: true, settingsOpen: false, routesReady: true, routes: [], editingRoute: false,
    charts: [{ id: '1', title: 'Chart', visible: true }],
    waypointsReady: true, waypoints: [], showZoomPanel: false, demoActive: false,
    movementTrackSettings: createElement(TrackSettings, {
      enabled: false, ready: true, count: 0, async onChange() {}, async onRemoveAll() {},
    }),
  }));
  const settings = html.match(/<nav id="settings-menu"[\s\S]*?<\/nav>/)?.[0];
  const main = html.match(/<nav id="main-menu"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(settings && main);
  for (const text of ['Help', 'Enable demo GPS', 'Enable GPS', 'Center map on GPS position', 'Heads up',
    'Show GPS position', 'Show GPS speed and course', 'Debug panel', 'Open charts', 'Chart visibility by zoom',
    'Record tracks', 'Tracks (0)']) {
    assert.ok(settings.includes(text), text);
    assert.ok(!main.includes(text), text);
  }
  for (const text of ['Waypoints (0)', 'Routes (0)', 'Charts (1)']) {
    assert.ok(main.includes(text), text);
    assert.ok(!settings.includes(text), text);
  }
  assert.match(settings, /aria-hidden="true"/);
  assert.match(main, /aria-hidden="false"/);
  const settingsOpen = renderToStaticMarkup(createElement(SideMenu, {
    open: false, settingsOpen: true, routesReady: true, routes: [], editingRoute: false, charts: [],
    waypointsReady: true, waypoints: [], showZoomPanel: false, demoActive: false,
  }));
  assert.match(settingsOpen, /id="settings-menu"[^>]*class="side-menu settings-menu open" aria-hidden="false"/);
  assert.match(settingsOpen, /id="main-menu"[^>]*aria-hidden="true"/);
});

test('chart list displays folder paths and unavailable paths', () => {
  const html = renderToStaticMarkup(createElement(SideMenu, {
    open: true, routes: [], waypoints: [],
    charts: [
      { id: '1', title: 'Folder chart', visible: true, relativePath: 'charts/nested/chart.kap' },
      { id: '2', title: 'Older chart', visible: true },
    ],
  }));
  assert.match(html, /Path: charts\/nested\/chart\.kap/);
  assert.match(html, /Path unavailable/);
});

test('combined chart picker presents files and folders without rendering a huge list', () => {
  const root = {
    name: 'Charts', path: 'Charts',
    fileIndexes: Array.from({ length: 201 }, (_, i) => i),
    folders: [{ name: 'nested', path: 'Charts/nested', folders: [], files: [{ name: 'deep.kap', index: 200 }], fileIndexes: [200] }],
    files: Array.from({ length: 200 }, (_, i) => ({ name: `chart-${i}.kap`, index: i })),
  };
  const html = renderToStaticMarkup(createElement(ChartPickerDialog, { root, onCancel() {}, onOpen() {} }));
  assert.match(html, /aria-label="Select folder Charts\/nested"/);
  assert.match(html, /aria-label="Select file Charts\/chart-0\.kap"/);
  assert.doesNotMatch(html, /deep\.kap/);
  assert.match(html, /Show more \(100 of 201 shown\)/);
  assert.match(html, /0 files selected/);
});

test('large chart lists limit rendered rows while selecting all filtered charts remains available', () => {
  const charts = Array.from({ length: 7000 }, (_, i) => ({ id: String(i), title: `Chart ${i}`, visible: true }));
  const html = renderToStaticMarkup(createElement(SideMenu, { open: true, routes: [], waypoints: [], charts }));
  assert.equal((html.match(/aria-label="Select chart Chart /g) ?? []).length, 100);
  assert.match(html, /Show more charts \(100 of 7000 shown\)/);
  assert.match(html, /Select all filtered charts/);
});

test('built-in help covers the app controls and safety limitations', () => {
  const html = renderToStaticMarkup(createElement(HelpDialog, { onClose() {} }));
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="help-title"/);
  for (const topic of ['Do not use SeaChart for navigation', 'Open and manage charts', 'Move, zoom and align',
    'GPS and display', 'Waypoints and distance', 'Routes', 'Tracks and storage', 'Debug panel']) {
    assert.ok(html.includes(topic), topic);
  }
  assert.match(html, />Close<\/button>/);
});

test('route editor allows saving empty routes but starts only named routes with waypoints', () => {
  for (const id of [undefined, 1]) {
    for (const [name, waypointNumbers, disabled] of [['Trip', [], true], [' ', [1], true], ['Trip', [1], false]]) {
      const html = renderToStaticMarkup(createElement(RouteEditor, {
        draft: { id, name, waypointNumbers }, waypoints: [{ number: 1, name: 'Harbour', latitude: 0, longitude: 0 }],
        onChange() {}, async onSave() {}, onCancel() {}, onHide() {},
      }));
      assert.ok(html.includes(`<button type="submit" value="start"${disabled ? ' disabled=""' : ''}>Start route</button>`));
      if (name === 'Trip') assert.match(html, /<button type="submit" class="primary">Save route<\/button>/);
    }
  }
});

test('movement paths stay separate, cross the date line correctly and hide on incompatible charts', () => {
  const operations = [];
  const ctx = {
    setTransform() {}, fillRect() {}, save() {}, restore() {}, beginPath() {}, fill() {}, arc() {},
    setLineDash(dash) { this.dash = dash; },
    moveTo: (x, y) => operations.push(['move', x, y]),
    lineTo: (x, y) => operations.push(['line', x, y]),
    stroke() { operations.push(['stroke', this.strokeStyle, this.dash]); },
  };
  const viewport = makeViewport();
  viewport.canvas = { width: 400, height: 400, getContext: () => ctx };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17_900, oy: 100 };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 179, x1: 181, y0: -1, y1: 1 }, draw: () => true,
  }];
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.requestDraw = () => {};
  const point = { trackId: 'trip', source: 'device', latitude: 0, longitude: 179.5, timestamp: 1000 };
  viewport.setTracks(tracks.restoreTracks([
    point, { ...point, longitude: -179.5, timestamp: 2000 },
    { ...point, trackId: 'demo', source: 'demo' }, { ...point, trackId: 'demo', source: 'demo', longitude: -179.5, timestamp: 2000 },
  ]));
  const previousWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    viewport.draw();
    assert.deepEqual(operations.filter((op) => op[0] === 'move').map((op) => op[1]), [50, 50]);
    assert.deepEqual(operations.filter((op) => op[0] === 'line').map((op) => op[1]), [150, 150]);
    const strokes = operations.filter((op) => op[0] === 'stroke');
    assert.notEqual(strokes[0][1], strokes[1][1]);
    assert.equal(strokes[0][2].length, 0);
    assert.ok(strokes[1][2].length > 0);
    viewport.layers[0].chart = layer('NAD27').chart;
    operations.length = 0;
    viewport.draw();
    assert.equal(operations.length, 0);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('active route paths join every waypoint in sailing order with a thin line, even without GPS', () => {
  const operations = [];
  const ctx = {
    setTransform() {}, fillRect() {}, save() {}, restore() {}, beginPath() {}, arc() {}, fill() {},
    setLineDash() {}, strokeText() {}, fillText() {},
    moveTo: (x, y) => operations.push(['move', x, y]),
    lineTo: (x, y) => operations.push(['line', x, y]),
    stroke() { if (this.lineWidth === 1) operations.push(['stroke', this.lineWidth]); },
  };
  const viewport = makeViewport();
  viewport.canvas = { width: 400, height: 400, getContext: () => ctx };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17_900, oy: 100 };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 179, x1: 182, y0: -1, y1: 1 }, draw: () => true,
  }];
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.requestDraw = () => {};
  const points = [
    { number: 1, name: 'First', latitude: 0, longitude: 179.5 },
    { number: 2, name: 'Next', latitude: 0, longitude: -179.5 },
    { number: 3, name: 'Last', latitude: 0, longitude: -178.5 },
  ];
  viewport.setWaypoints(points);
  viewport.setNavigationTarget(points[1]);
  viewport.setRoutePath([1, 2, 3]);
  const previousWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  const vertices = () => operations.filter((op) => op[0] === 'move' || op[0] === 'line').map((op) => op.slice(0, 2));
  try {
    viewport.draw();
    assert.deepEqual(vertices(), [['move', 50], ['line', 150], ['line', 250]]);
    assert.ok(operations.some((op) => op[0] === 'stroke' && op[1] === 1));
    viewport.setRoutePath([3, 1, 2]);
    operations.length = 0;
    viewport.draw();
    assert.deepEqual(vertices(), [['move', 250], ['line', 50], ['line', 150]]);

    viewport.setRoutePath([2, 1]);
    viewport.setWaypoints([{ ...points[0], longitude: 179.8 }, points[1], points[2]]);
    operations.length = 0;
    viewport.draw();
    assert.deepEqual(vertices(), [['move', 150], ['line', 80]]);
    viewport.view = { scale: 200, ox: -35_900, oy: 100 };
    operations.length = 0;
    viewport.draw();
    assert.deepEqual(vertices(), [['move', 200], ['line', 60]]);

    viewport.setRoutePath([1, 99, 2]);
    operations.length = 0;
    viewport.draw();
    assert.equal(operations.filter((op) => op[0] === 'line').length, 0, 'missing waypoints do not create an invented leg');
    for (const numbers of [[1], []]) {
      viewport.setRoutePath(numbers);
      operations.length = 0;
      viewport.draw();
      assert.deepEqual(vertices(), []);
    }
    viewport.setRoutePath([1, 2, 3]);
    viewport.layers[0].chart = layer('NAD27').chart;
    operations.length = 0;
    viewport.draw();
    assert.deepEqual(vertices(), []);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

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
    assert.doesNotMatch(hidden, /class="chart-controls"/);
    assert.match(hidden, /chart-scale-container/);
    for (const markup of [shown, hidden, tracking]) {
      assert.doesNotMatch(markup, /aria-label="(?:Chart layers|Zoom in|Zoom out|Fit charts to view|Start location tracking|Stop location tracking|Stop demo GPS)"/);
    }
    assert.match(tracking, /aria-label="Center on my position"/);
  } finally {
    globalThis.document = previous;
  }
});

test('debug panel lists only enabled charts visible at the current zoom', () => {
  const previous = globalThis.document;
  try {
    globalThis.document = { hidden: false };
    const props = {
      layers: [
        { id: '1', visible: true, chart: scaledChart(1_600_000, 'overview.kap') },
        { id: '2', visible: true, chart: scaledChart(50_000, 'detail.kap') },
        { id: '3', visible: false, chart: scaledChart(10_000, 'harbour.kap') },
      ],
      zoomVisibility: zoomVisibility.DEFAULT_ZOOM_VISIBILITY,
      positionMode: 'off', waypoints: [],
      onlineAisStatus: 'OpenWaters connected.',
    };
    const shown = renderToStaticMarkup(createElement(ChartView, { ...props, showZoomPanel: true }));
    const hidden = renderToStaticMarkup(createElement(ChartView, { ...props, showZoomPanel: false }));
    assert.match(shown, /Visible charts \(1\)/);
    assert.match(shown, /OpenWaters connected\. \(0 boats\)/);
    assert.doesNotMatch(hidden, /OpenWaters connected/);
    assert.match(shown, /<details class="chart-debug-charts"><summary>Visible charts \(1\)<\/summary>/);
    assert.match(shown, /overview\.kap\)/);
    assert.doesNotMatch(shown, /detail\.kap|harbour\.kap/);
    assert.doesNotMatch(hidden, /aria-label="Visible charts"/);
    const unfiltered = renderToStaticMarkup(createElement(ChartView, {
      ...props, zoomVisibility: { ...props.zoomVisibility, enabled: false }, showZoomPanel: true,
    }));
    assert.match(unfiltered, /Visible charts \(2\)/);
    assert.match(unfiltered, /detail\.kap\)/);
    assert.doesNotMatch(unfiltered, /harbour\.kap/);
    const disabled = renderToStaticMarkup(createElement(ChartView, {
      ...props, layers: props.layers.map((item) => ({ ...item, visible: false })), showZoomPanel: true,
    }));
    assert.match(disabled, /Visible charts \(0\)/);
    const many = renderToStaticMarkup(createElement(ChartView, {
      ...props, layers: Array.from({ length: 7000 }, (_, i) => ({
        id: String(i), visible: true, chart: props.layers[0].chart,
      })), showZoomPanel: true,
    }));
    assert.match(many, /Visible charts \(7000\)/);
    assert.match(many, /Show more visible charts \(100 of 7000 shown\)/);
    assert.equal((many.match(/overview\.kap\)/g) ?? []).length, 100);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('active route navigation offers Edit route beside Stop navigation, unlike waypoint-only navigation', () => {
  const previous = globalThis.document;
  globalThis.document = { hidden: false };
  try {
    const props = {
      layers: [], zoomVisibility: zoomVisibility.DEFAULT_ZOOM_VISIBILITY,
      positionMode: 'off', waypoints: [], showZoomPanel: false,
      navigationTarget: { number: 1, name: 'Harbour', latitude: 0, longitude: 0 },
      onStopNavigation() {},
    };
    const route = renderToStaticMarkup(createElement(ChartView, {
      ...props, routeProgress: 'Trip (60.040 NM): waypoint 1 of 2',
      activeRouteWaypointNumbers: [1, 2], onEditActiveRoute() {},
    }));
    assert.match(route, /class="navigation-actions"><button[^>]*>Stop navigation<\/button><button[^>]*>Edit route<\/button>/);
    assert.match(route, /Trip \(60\.040 NM\): waypoint 1 of 2/);
    assert.match(route, /Next waypoint: unavailable/);
    assert.match(route, /<div>Course \(COG\): —<\/div><div>Speed \(SOG\): —<\/div>/);
    assert.doesNotMatch(route, /aria-label="Course and speed"/);
    assert.match(route, /To end: unavailable/);
    const waypoint = renderToStaticMarkup(createElement(ChartView, props));
    assert.match(waypoint, /Stop navigation/);
    assert.doesNotMatch(waypoint, /Edit route/);
    assert.doesNotMatch(waypoint, /To end:/);
    const hiddenMotion = renderToStaticMarkup(createElement(ChartView, { ...props, showGpsMotion: false }));
    assert.doesNotMatch(hiddenMotion, /Course \(COG\):|Speed \(SOG\):/);
    assert.match(hiddenMotion, /Stop navigation/);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('zoom debug setting restores its saved value and reports invalid or unavailable storage', () => {
  const previous = globalThis.localStorage;
  try {
    for (const [saved, checked] of [[null, true], ['true', true], ['false', false]]) {
      globalThis.localStorage = { getItem: (key) => key === 'seachart.showZoomPanel' ? saved : null };
      const markup = renderToStaticMarkup(createElement(App));
      const input = markup.match(/<input type="checkbox"[^>]*\/>Debug panel/)?.[0];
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

test('GPS defaults on, restores its disabled setting and reports invalid or unavailable storage', () => {
  const previous = globalThis.localStorage;
  try {
    for (const [saved, enabled] of [[null, true], ['true', true], ['false', false]]) {
      globalThis.localStorage = { getItem: (key) => key === 'seachart.gpsEnabled' ? saved : null };
      const markup = renderToStaticMarkup(createElement(App));
      const input = markup.match(/<input type="checkbox"[^>]*\/>Enable GPS/)?.[0];
      assert.ok(input);
      assert.equal(input.includes('checked=""'), enabled);
    }
    for (const getItem of [() => 'invalid', () => { throw new Error('Storage unavailable'); }]) {
      globalThis.localStorage = { getItem };
      const markup = renderToStaticMarkup(createElement(App));
      assert.match(markup, /Cannot restore GPS setting/);
      assert.match(markup, /<input type="checkbox" checked=""\/>Enable GPS/);
    }
  } finally {
    globalThis.localStorage = previous;
  }
});

test('GPS view settings default off, restore independently and report invalid storage', () => {
  const previous = globalThis.localStorage;
  try {
    for (const [saved, follow, heads] of [
      [null, false, false],
      [JSON.stringify({ followGps: true, headsUp: false }), true, false],
      [JSON.stringify({ followGps: false, headsUp: true }), false, true],
    ]) {
      globalThis.localStorage = { getItem: key => key === 'seachart.positionView' ? saved : null };
      const markup = renderToStaticMarkup(createElement(App));
      for (const [label, expected] of [['Center map on GPS position', follow], ['Heads up \\(GPS direction up\\)', heads]]) {
        const input = markup.match(new RegExp(`<input type="checkbox"[^>]*\\/>${label}`))?.[0];
        assert.ok(input);
        assert.equal(input.includes('checked=""'), expected);
      }
    }
    for (const saved of ['invalid', '{"followGps":true}', '{"followGps":"true","headsUp":false}']) {
      globalThis.localStorage = { getItem: key => key === 'seachart.positionView' ? saved : null };
      assert.match(renderToStaticMarkup(createElement(App)), /Cannot restore GPS view settings/);
    }
    globalThis.localStorage = { getItem() { throw new Error('Storage unavailable'); } };
    assert.match(renderToStaticMarkup(createElement(App)), /Cannot restore GPS view settings/);
  } finally {
    globalThis.localStorage = previous;
  }
});

test('GPS readout visibility defaults on, restores independently and reports invalid storage', () => {
  const previous = globalThis.localStorage;
  try {
    for (const [saved, showPosition, showMotion] of [
      [null, true, true],
      [JSON.stringify({ showPosition: false, showMotion: true }), false, true],
      [JSON.stringify({ showPosition: true, showMotion: false }), true, false],
    ]) {
      globalThis.localStorage = { getItem: key => key === 'seachart.gpsDisplay' ? saved : null };
      const markup = renderToStaticMarkup(createElement(App));
      for (const [label, expected] of [['Show GPS position', showPosition], ['Show GPS speed and course', showMotion]]) {
        const input = markup.match(new RegExp(`<input type="checkbox"[^>]*\\/>${label}`))?.[0];
        assert.ok(input);
        assert.equal(input.includes('checked=""'), expected);
      }
    }
    for (const saved of ['invalid', '{"showPosition":true}', '{"showPosition":true,"showMotion":"false"}']) {
      globalThis.localStorage = { getItem: key => key === 'seachart.gpsDisplay' ? saved : null };
      assert.match(renderToStaticMarkup(createElement(App)), /Cannot restore GPS display settings/);
    }
    globalThis.localStorage = { getItem() { throw new Error('Storage unavailable'); } };
    assert.match(renderToStaticMarkup(createElement(App)), /Cannot restore GPS display settings/);
  } finally {
    globalThis.localStorage = previous;
  }
});

test('GPS follow recentres only on new fixes and heads up retains the last valid course', () => {
  const viewport = makeViewport();
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.size = { w: 400, h: 300 };
  viewport.view = { scale: 100, ox: 200, oy: 150 };
  viewport.layers = [{
    visible: true, geo: true, density: 100, chart: layer('WGS84').chart,
    bounds: { x0: -2, x1: 2, y0: -2, y1: 2 },
  }];
  viewport.requestDraw = () => {};
  const fix = { latitude: 0.1, longitude: 0.2, accuracy: 3, timestamp: Date.now(), course: 90 };
  viewport.setPosition(fix);
  assert.equal(viewport.view.ox, 200, 'default view does not follow');
  viewport.setPositionView(true, true);
  assert.equal(viewport.rotation, -Math.PI / 2);
  let center = viewport.getMapView().center;
  assert.ok(Math.abs(center.x - fix.longitude) < 1e-10);
  assert.equal(viewport.view.scale, 100);
  viewport.panBy(25, 30);
  const panned = { ...viewport.view };
  viewport.setPosition(fix);
  assert.deepEqual(viewport.view, panned, 'redraws with the same fix preserve manual panning');
  viewport.pointers.set(1, { x: 100, y: 100 });
  viewport.setPosition({ ...fix, course: 180 });
  assert.deepEqual(viewport.view, panned, 'GPS updates do not shift an active gesture');
  assert.equal(viewport.rotation, -Math.PI / 2);
  viewport.pointers.clear();
  viewport.setPosition({ ...fix, longitude: 4, course: undefined });
  center = viewport.getMapView().center;
  assert.ok(Math.abs(center.x - 4) < 1e-10, 'follow also works beyond chart bounds');
  assert.equal(viewport.rotation, -Math.PI, 'the course received during the gesture is retained');
  const followed = { ...viewport.view };
  viewport.setPosition({ ...fix, longitude: 1, course: 180, timestamp: Date.now() - 31_000 });
  assert.deepEqual(viewport.view, followed);
  assert.equal(viewport.rotation, -Math.PI);
  viewport.setPosition(undefined);
  assert.equal(viewport.rotation, -Math.PI);
  viewport.setPositionView(false, true);
  viewport.setPosition({ ...fix, course: 270 });
  assert.deepEqual(viewport.view, followed, 'heading mode does not imply following');
  assert.equal(viewport.rotation, -3 * Math.PI / 2);
  viewport.setPosition({ ...fix, course: NaN });
  assert.equal(viewport.rotation, -3 * Math.PI / 2);
  viewport.setPositionView(false, false);
  assert.equal(viewport.rotation, 0);
});

test('two-finger gestures do not rotate and north-up alignment disables heads up', () => {
  const previousWindow = globalThis.window;
  const previousObserver = globalThis.ResizeObserver;
  const previousCancel = globalThis.cancelAnimationFrame;
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.cancelAnimationFrame = () => {};
  const canvas = {
    getContext: () => null,
    addEventListener() {}, removeEventListener() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  };
  const viewport = new ChartViewport(canvas, { clientWidth: 400, clientHeight: 300 });
  try {
    viewport.requestDraw = () => {};
    viewport.view = { scale: 100, ox: 200, oy: 150 };
    viewport.layers = [{
      visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
      bounds: { x0: -100, x1: 100, y0: -100, y1: 100 }, destroy() {},
    }];
    viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
    const changes = [];
    viewport.onRotationChange = value => changes.push(value);
    const event = (type, id, x, y) => ({ type, pointerId: id, button: 0, clientX: x, clientY: y });
    viewport.setPosition({ latitude: 0, longitude: 0, accuracy: 3, timestamp: Date.now(), course: 90 });
    viewport.setPositionView(false, true);
    assert.equal(viewport.rotation, -Math.PI / 2);
    assert.deepEqual(changes, [true]);
    let disabled = 0;
    viewport.onDisableHeadsUp = () => { disabled++; return true; };
    viewport.onPointerDown(event('pointerdown', 1, 150, 100));
    viewport.onPointerDown(event('pointerdown', 2, 250, 100));
    const scaleBeforePinch = viewport.view.scale;
    viewport.onPointerMove(event('pointermove', 2, 300, 100));
    assert.ok(viewport.view.scale > scaleBeforePinch, 'pinching still zooms');
    assert.equal(disabled, 0, 'a straight pinch keeps heads up enabled');
    viewport.onPointerUp(event('pointerup', 1, 150, 100));
    viewport.onPointerUp(event('pointerup', 2, 300, 100));
    viewport.onPointerDown(event('pointerdown', 1, 150, 100));
    viewport.onPointerDown(event('pointerdown', 2, 250, 100));
    const anchor = viewport.screenToWorld({ x: 200, y: 100 });
    viewport.onPointerMove(event('pointermove', 2, 150, 200));
    assert.equal(viewport.rotation, -Math.PI / 2, 'twisting does not change rotation');
    assert.equal(disabled, 0, 'twisting does not disable heads up');
    const projected = viewport.worldToScreen(anchor);
    assert.ok(Math.hypot(projected.x - 150, projected.y - 150) < 1e-8);
    viewport.onPointerUp(event('pointerup', 1, 150, 100));
    viewport.onPointerUp(event('pointerup', 2, 150, 200));
    viewport.onDisableHeadsUp = () => false;
    viewport.alignNorth();
    assert.equal(viewport.rotation, -Math.PI / 2, 'failed settings save prevents alignment');
    viewport.onDisableHeadsUp = () => { disabled++; return true; };
    viewport.alignNorth();
    assert.equal(disabled, 1);
    assert.equal(viewport.rotation, 0);
    assert.deepEqual(changes, [true, false]);
    viewport.setPosition({ latitude: 0, longitude: 0, accuracy: 3, timestamp: Date.now(), course: 180 });
    assert.equal(viewport.rotation, 0, 'GPS does not override north-up alignment');
  } finally {
    viewport.destroy();
    globalThis.window = previousWindow;
    globalThis.ResizeObserver = previousObserver;
    globalThis.cancelAnimationFrame = previousCancel;
  }
});

test('rotated map selection, panning, zoom anchors and waypoint dragging agree across the date line', () => {
  const viewport = makeViewport();
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.size = { w: 400, h: 300 };
  viewport.canvas = { getBoundingClientRect: () => ({ left: 10, top: 20 }) };
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 175, x1: 185, y0: -5, y1: 5 },
  }];
  viewport.requestDraw = () => {};
  const waypoint = { number: 1, name: 'Across', latitude: 0, longitude: -179.5 };
  viewport.waypoints = [waypoint];
  for (const angle of [-Math.PI / 2, -Math.PI / 4, -3 * Math.PI / 2]) {
    viewport.view = { scale: 100, ox: 200 - 180 * 100, oy: 150 };
    viewport.rotation = angle;
    const world = georef.latLonToWorld(0, 180.5);
    const point = viewport.worldToScreen(world);
    assert.equal(viewport.waypointAt(point)?.number, 1);
    const selected = viewport.waypointPositionAt(point.x + 10, point.y + 20);
    assert.ok(Math.abs(selected.longitude + 179.5) < 1e-9);
    assert.ok(Math.abs(selected.latitude) < 1e-9);
    viewport.zoomAt(1.5, point.x, point.y);
    let projected = viewport.worldToScreen(world);
    assert.ok(Math.hypot(projected.x - point.x, projected.y - point.y) < 1e-8);
    viewport.panBy(20, -15);
    projected = viewport.worldToScreen(world);
    assert.ok(Math.hypot(projected.x - point.x - 20, projected.y - point.y + 15) < 1e-8);
    viewport.waypointDrag = { waypoint, start: projected, origin: world, position: waypoint };
    viewport.moveHeldWaypoint({ x: projected.x + 30, y: projected.y + 20 });
    const moved = viewport.positionWorld(viewport.waypointDrag.position);
    const screen = viewport.worldToScreen(moved);
    assert.ok(Math.hypot(screen.x - projected.x - 30, screen.y - projected.y - 20) < 1e-8);
    viewport.waypointDrag = undefined;
  }
  const y = georef.latLonToWorld(60, 0).y;
  const eastWestNm = georef.verticalMapSpanNm(y - 1, y + 1, Math.PI / 2);
  assert.ok(Math.abs(eastWestNm - Math.PI / 180 * 6_371_008.8 / 1852) < 1e-8);
});

test('heads-up drawing rotates chart layers, tracks, routes, prediction and boat together', () => {
  const operations = [];
  const ctx = {
    setTransform() {}, fillRect() {}, save() {}, restore() {}, setLineDash() {},
    beginPath() {}, closePath() {}, stroke() {}, fill() {}, arc() {}, translate() {},
    measureText: () => ({ width: 20 }), strokeText() {}, fillText() {},
    moveTo: (x, y) => operations.push(['move', x, y]),
    lineTo: (x, y) => operations.push(['line', x, y]),
    rotate: angle => operations.push(['rotate', angle]),
  };
  const viewport = makeViewport();
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.size = { w: 400, h: 300 };
  viewport.canvas = { width: 800, height: 600, getContext: () => ctx };
  viewport.view = { scale: 100, ox: 200, oy: 150 };
  let chartRotation;
  viewport.layers = [{
    visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: -2, x1: 2, y0: -2, y1: 2 },
    draw(_ctx, view) { chartRotation = view.rotation; return true; },
  }];
  viewport.requestDraw = () => {};
  viewport.waypoints = [0, 1].map((longitude, index) => ({ number: index + 1, name: 'P', latitude: 0, longitude }));
  viewport.routePathNumbers = [1, 2];
  viewport.tracks = [{ source: 'device', points: viewport.waypoints }];
  viewport.setPosition({ latitude: 0, longitude: 0, accuracy: 3, timestamp: Date.now(), course: 90, speed: 2 });
  viewport.setPositionView(true, true);
  const previous = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    viewport.draw();
    assert.equal(chartRotation, -Math.PI / 2);
    assert.deepEqual(operations.filter(op => op[0] === 'move').slice(0, 3), [
      ['move', 200, 150], ['move', 200, 150], ['move', 200, 150],
    ]);
    assert.ok(operations.filter(op => op[0] === 'line').slice(0, 3).every(op => Math.abs(op[1] - 200) < 1e-8 && op[2] < 150));
    assert.equal(operations.filter(op => op[0] === 'rotate').at(-1)[1], 0, 'boat points up');
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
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

test('device direction uses course over ground rather than compass heading', () => {
  const fix = {
    timestamp: Date.now(),
    coords: { latitude: 57, longitude: 12, accuracy: 5, speed: 3, course: 90, heading: 180 },
  };
  assert.equal(positionFromFix(fix).course, 90);
  assert.equal(positionFromFix({ ...fix, coords: { ...fix.coords, heading: 270 } }).course, 90);
  for (const course of [undefined, null, NaN, -1, 360]) {
    assert.equal(positionFromFix({ ...fix, coords: { ...fix.coords, course } }).course, undefined);
  }
  for (const speed of [0, null, NaN, -1]) {
    assert.equal(positionFromFix({ ...fix, coords: { ...fix.coords, speed } }).course, undefined);
  }
});

test('formats GPS course and speed independently, in true degrees and knots', () => {
  const fix = { latitude: 0, longitude: 0, accuracy: 10, timestamp: Date.now(), course: 359.9, speed: 8 * 1852 / 3600 };
  assert.deepEqual(position.formatPositionMotion(fix), { heading: '0°T', speed: '8.0 kn' });
  assert.deepEqual(position.formatPositionMotion({ ...fix, course: undefined, speed: 0 }), { heading: '—', speed: '0.0 kn' });
  assert.deepEqual(position.formatPositionMotion({ ...fix, course: 90, speed: undefined }), { heading: '90°T', speed: '—' });
  assert.deepEqual(position.formatPositionMotion({ ...fix, course: NaN, speed: -1 }), { heading: '—', speed: '—' });
  assert.deepEqual(position.formatPositionMotion(), { heading: '—', speed: '—' });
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

test('map scale shows equivalent nautical miles above and metres below the line', () => {
  for (const [nauticalMiles, nmText, meters] of [[1, '1 NM', '1852 m'], [0.1, '0.1 NM', '185.2 m'], [0.0001, '0.0001 NM', '0.1852 m']]) {
    const html = renderToStaticMarkup(createElement(MapScale, { scaleBar: { width: 100, nauticalMiles } }));
    assert.ok(html.includes(`<span>0</span><span>${nmText}</span>`));
    assert.ok(html.includes(`<span>0</span><span>${meters}</span>`));
    assert.ok(html.indexOf(`<span>${nmText}</span>`) < html.indexOf('chart-nm-scale-line'));
    assert.ok(html.indexOf('chart-nm-scale-line') < html.indexOf(`<span>${meters}</span>`));
    assert.ok(html.includes(`aria-label="Map scale: ${nauticalMiles} nautical miles, ${parseFloat(meters)} metres at map centre"`));
  }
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

test('AIS symbols and hit tests follow map rotation and date-line wrapping and hide stale or incompatible targets', () => {
  const operations = [];
  const ctx = {
    setTransform() {}, fillRect() {}, save() {}, restore() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, strokeText() {},
    rotate: angle => operations.push(['rotate', angle]),
    fillText: text => operations.push(['label', text]),
  };
  const viewport = makeViewport();
  viewport.canvas = { width: 400, height: 400, getContext: () => ctx };
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: -17900, oy: 100 };
  viewport.rotation = -Math.PI / 2;
  viewport.layers = [{ visible: true, geo: true, density: 1000, chart: layer('WGS84').chart,
    bounds: { x0: 179, x1: 181, y0: -1, y1: 1 }, draw: () => true }];
  viewport.zoomVisibility = { ...zoomVisibility.DEFAULT_ZOOM_VISIBILITY, enabled: false };
  viewport.requestDraw = () => {};
  viewport.canvas.getBoundingClientRect = () => ({ left: 0, top: 0 });
  const target = { mmsi: '265123456', name: 'Sea test', latitude: 0, longitude: -179.5,
    course: 90, positionAt: Date.now(), receivedAt: Date.now() };
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    viewport.setAisTargets([target]);
    viewport.draw();
    assert.ok(operations.some(op => op[0] === 'label' && op[1] === 'Sea test'));
    assert.ok(operations.some(op => op[0] === 'rotate' && op[1] === 0));
    const screen = viewport.worldToScreen(georef.latLonToWorld(0, 180.5));
    assert.equal(viewport.aisAt(screen)?.mmsi, target.mmsi);
    const bounds = viewport.getAisBounds();
    assert.ok(bounds[1] >= 179 && bounds[3] <= 181 && bounds[3] > 180);
    assert.ok(bounds[0] < 0 && bounds[2] > 0);
    viewport.rotation = 0;
    assert.ok(viewport.getAisBounds().every((value, index) => Math.abs(value - bounds[index]) < 1e-8));
    viewport.rotation = -Math.PI / 2;
    operations.length = 0;
    viewport.setAisTargets([{ ...target, positionAt: Date.now() - 600001 }]);
    viewport.draw();
    assert.equal(viewport.aisAt(screen), undefined);
    assert.equal(operations.some(op => op[0] === 'label'), false);
    viewport.setAisTargets([target]);
    viewport.layers[0].chart = layer('NAD83').chart;
    viewport.draw();
    assert.equal(viewport.getAisBounds(), undefined);
    assert.equal(viewport.aisAt(screen), undefined);
    assert.equal(operations.some(op => op[0] === 'label'), false);
  } finally { if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow; }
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
      assert.equal(operations.some((op) => op[0] === 'label'), false);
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
      assert.equal(operations.some((op) => op[0] === 'text' && /^(COG|SOG) /.test(op[1])), false);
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
      assert.equal(operations.some((op) => op[0] === 'text' && op[1].includes(' NM (')), false);
    }
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('visibility uses chart scale bands and includes exact scale and NM boundaries', () => {
  const { chartAllowedAtSpan: allowed, DEFAULT_ZOOM_VISIBILITY: settings } = zoomVisibility;
  const charts = [1_000_000, 200_000, 50_000, 10_000].map(scale => scaledChart(scale));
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
  }
  assert.equal(allowed(scaledChart(999_999), 31, settings), false);
  assert.equal(allowed(scaledChart(199_999), 16, settings), false);
  assert.equal(allowed(scaledChart(49_999), 6, settings), false);
  assert.equal(allowed(charts[3], 100, { ...settings, enabled: false }), true);
  assert.equal(allowed(charts[1], 20, { ...settings, coastalMaxNm: 20 }), true);
  assert.equal(allowed(scaledChart(150_000), 20, { ...settings, coastalScale: 100_000 }), true);
  assert.equal(allowed(charts[1], 30 + Number.EPSILON * 32, settings), true);
  assert.equal(allowed(charts[1], 30 + 1e-6, settings), false);
  assert.equal(allowed(charts[0], undefined, settings), true);
  for (const nm of [undefined, NaN, Infinity, 0, -1]) {
    assert.equal(allowed(charts[1], nm, settings), false);
  }
  const embedded = chartFiles.loadChartFile('L8-104-48-24-48_8.kap', new Uint8Array([
    ...new TextEncoder().encode('BSB/NA=L8-104-48-24-48\n    NU=UNKNOWN,RA=12288,6144,DU=72\nKNP/SC=1470749,GD=WGS 84,PR=MERCATOR,PP=0.00\n'),
    26, 0, 1,
  ]));
  assert.equal(embedded.kap.scale, 1470749);
  assert.equal(allowed(embedded, 1000, settings), true);
});

test('missing or invalid scale is allowed at every zoom and flagged in the chart menu', () => {
  const { chartAllowedAtSpan: allowed, DEFAULT_ZOOM_VISIBILITY: settings } = zoomVisibility;
  const charts = [
    { fileName: '1.kap' },
    ...[undefined, 0, -1, NaN, Infinity].map(scale => scaledChart(scale)),
  ];
  for (const chart of charts) {
    assert.equal(zoomVisibility.chartHasValidScale(chart), false);
    for (const nm of [undefined, 0, 1, 5, 10, 15, 100]) {
      assert.equal(allowed(chart, nm, settings), true);
    }
    assert.equal(allowed(chart, 1, { ...settings, enabled: false }), true);
  }
  const markup = renderToStaticMarkup(createElement(SideMenu, {
    open: true, charts: [{ id: '1', title: 'Unknown scale', visible: false, missingScale: true }],
    routes: [], waypoints: [],
  }));
  assert.match(markup, /Scale unavailable/);
  assert.match(markup, /aria-checked="false"/);
});

test('zoom visibility rejects invalid settings and preserves manual visibility and zoom bounds', () => {
  const { isZoomVisibilitySettings: valid, DEFAULT_ZOOM_VISIBILITY: settings } = zoomVisibility;
  assert.equal(valid(settings), true);
  for (const key of ['overviewScale', 'coastalScale', 'detailScale', 'coastalMaxNm', 'detailMaxNm', 'harbourMaxNm']) {
    for (const value of [0, -1, NaN, Infinity, '10']) assert.equal(valid({ ...settings, [key]: value }), false);
  }
  assert.equal(valid({ ...settings, coastalScale: settings.overviewScale }), false);
  assert.equal(valid({ ...settings, detailScale: settings.coastalScale }), false);
  assert.equal(valid({ ...settings, detailMaxNm: settings.coastalMaxNm }), false);
  assert.equal(valid({ ...settings, harbourMaxNm: settings.detailMaxNm }), false);
  assert.equal(valid({ ...settings, enabled: 'yes' }), false);
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: 0, oy: 0 };
  viewport.requestDraw = () => {};
  viewport.layers = ['1.kap', '12.kap', '123.kap', '1234.kap'].map((fileName, index) => ({
    visible: true, geo: true, density: 1000, chart: scaledChart([1_600_000, 250_000, 50_000, 10_000][index], fileName), bounds: { x0: 0, x1: 2, y0: 0, y1: 2 },
    coverage: rectangle(0, 0, 2, 2),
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

test('filtering falls back to the least-detailed enabled charts when none qualify', () => {
  let layers = [250_000, 250_000, 50_000, 1_600_000].map((scale, index) => ({
    id: String(index), geo: true, visible: index !== 3, chart: scaledChart(scale),
  }));
  const selected = (span) => zoomVisibility.visibleChartLayers(layers, span, zoomVisibility.DEFAULT_ZOOM_VISIBILITY).map((layer) => layer.id);
  assert.deepEqual(selected(100), ['0', '1']);
  layers[0].visible = false;
  assert.deepEqual(selected(100), ['1']);
  assert.deepEqual(selected(10), ['1', '2']);
  layers[1].visible = false;
  layers[2].visible = false;
  assert.deepEqual(selected(100), []);
  layers = [{ id: 'single', geo: true, visible: true, chart: scaledChart(10_000) }];
  assert.deepEqual(selected(100), ['single']);
  assert.deepEqual(selected(undefined), ['single']);
});

test('fallback covers only uncovered regions, choosing larger denominators before smaller ones', () => {
  const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
  const layers = [
    coveredLayer('eligible-elsewhere', 1_600_000, box(20, 0, 21, 1)),
    coveredLayer('eligible', 1_600_000, box(0, 0, 2, 4)),
    coveredLayer('coastal', 250_000, box(0, 0, 3, 4)),
    coveredLayer('detail', 50_000, box(0, 0, 4, 4)),
    coveredLayer('covered', 10_000, box(0, 0, 4, 4)),
    coveredLayer('disabled', 500_000, box(0, 0, 4, 4), false),
    coveredLayer('offscreen', 250_000, box(30, 0, 31, 1)),
  ];
  const selected = chartCoverage.selectChartCoverage(layers, rectangle(0, 0, 4, 4)[0], 100, zoomVisibility.DEFAULT_ZOOM_VISIBILITY);
  assert.deepEqual(selected.allowed.map((layer) => layer.id), ['eligible-elsewhere', 'eligible']);
  assert.deepEqual(selected.fallback.map(({ layer }) => layer.id), ['coastal', 'detail']);
  assert.deepEqual(selected.fallback.map(({ region }) => coverageArea(region)), [4, 4]);
  assert.ok(selected.fallback[0].region.flat(2).every(([x]) => x >= 2 && x <= 3));
  assert.ok(selected.fallback[1].region.flat(2).every(([x]) => x >= 3 && x <= 4));
});

test('fallback respects concave accepted PLY outlines and raster footprints across the date line', () => {
  const point = (x, y) => {
    const { lat, lon } = georef.worldToLatLon(x, y);
    return { lat, lon };
  };
  const refs = [
    { x: 0, y: 0, ...point(179, 0) },
    { x: 10, y: 0, ...point(181, 0) },
    { x: 0, y: 10, ...point(179, 2) },
  ];
  const border = [[179, 0], [181, 0], [181, 1], [180, 1], [180, 2], [179, 2]].map(([x, y]) => point(x, y));
  const chart = { data: new Uint8Array(), kap: { width: 10, height: 10, refs, border, scale: 1_600_000 } };
  const eligible = new ChartLayer({ id: 'outline', visible: true, chart }, {});
  const fallback = coveredLayer('fallback', 250_000, { x0: 179, y0: 0, x1: 181, y1: 2 });
  const selected = chartCoverage.selectChartCoverage([eligible, fallback], rectangle(179, 0, 181, 2)[0], 100, zoomVisibility.DEFAULT_ZOOM_VISIBILITY);
  assert.ok(Math.abs(coverageArea(eligible.coverage) - 3) < 1e-8);
  assert.equal(selected.fallback.length, 1);
  assert.ok(Math.abs(coverageArea(selected.fallback[0].region) - 1) < 1e-8);
  assert.ok(coverageArea(polygonClipping.difference(selected.fallback[0].region, rectangle(180, 1, 181, 2))) < 1e-8);
});

test('rotated viewport excludes charts that intersect only its bounding box', () => {
  const diamond = [[[180, -1], [181, 0], [180, 1], [179, 0], [180, -1]]];
  const layers = [
    coveredLayer('outside-diamond', 250_000, { x0: 179, y0: -1, x1: 179.4, y1: -0.6 }),
    coveredLayer('inside', 50_000, { x0: 179.8, y0: -0.2, x1: 180.2, y1: 0.2 }),
  ];
  const result = chartCoverage.selectChartCoverage(layers, diamond, 100, zoomVisibility.DEFAULT_ZOOM_VISIBILITY);
  assert.deepEqual(result.fallback.map(({ layer }) => layer.id), ['inside']);
  assert.ok(Math.abs(coverageArea(result.fallback[0].region) - 0.16) < 1e-8);
});

test('viewport clips fallback drawing to uncovered areas and reports the same selected charts', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: 100, oy: 100 };
  viewport.requestDraw = () => {};
  const operations = [];
  const ctx = {
    setTransform() {}, fillRect() {}, save() {}, restore() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, clip: (rule) => operations.push(['clip', rule]),
  };
  viewport.canvas = { width: 200, height: 200, getContext: () => ctx };
  viewport.layers = [
    coveredLayer('eligible', 1_600_000, { x0: -1, y0: -1, x1: 0, y1: 1 }),
    coveredLayer('fallback', 250_000, { x0: -1, y0: -1, x1: 1, y1: 1 }),
    coveredLayer('covered', 50_000, { x0: -1, y0: -1, x1: 1, y1: 1 }),
    coveredLayer('offscreen', 250_000, { x0: 10, y0: 10, x1: 11, y1: 11 }),
  ];
  for (const layer of viewport.layers) layer.draw = () => { operations.push(['draw', layer.id]); return true; };
  let visibleIds;
  viewport.onDraw = (_center, _geo, _zoom, _bar, ids) => { visibleIds = ids; };
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  try {
    viewport.draw();
    assert.deepEqual(operations, [['clip', 'evenodd'], ['draw', 'fallback'], ['draw', 'eligible']]);
    assert.deepEqual(visibleIds, ['eligible', 'fallback']);
    assert.ok(Math.abs(coverageArea(viewport.coverageSelection.fallback[0].region) - 2) < 1e-8);
    viewport.view = { scale: 100, ox: -1000, oy: -1000 };
    assert.deepEqual(viewport.visibleLayers.map((layer) => layer.id), ['eligible', 'offscreen']);
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('adding a BSB catalog does not change scale-based filtering or replace the layer', () => {
  const viewport = makeViewport();
  viewport.size = { w: 200, h: 200 };
  viewport.view = { scale: 100, ox: 0, oy: 0 };
  viewport.requestDraw = () => {};
  const chart = scaledChart(10_000);
  const oldChart = { ...chart, catalog: undefined };
  const existing = {
    id: 'panel', chart: oldChart, visible: true, geo: true, density: 1000,
    bounds: { x0: 0, x1: 2, y0: 0, y1: 2 },
    coverage: rectangle(0, 0, 2, 2),
    setVisible(visible) { this.visible = visible; },
  };
  viewport.layers = [existing];
  assert.equal(viewport.visibleLayers.length, 1);
  setVerticalSpan(viewport, 5);
  assert.equal(viewport.visibleLayers.length, 1);
  viewport.setLayers([{ id: 'panel', chart, visible: true }]);
  assert.equal(viewport.layers[0], existing);
  assert.equal(viewport.visibleLayers.length, 1);
  setVerticalSpan(viewport, 100);
  assert.equal(viewport.visibleLayers.length, 1);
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
  viewport.layers = [1_600_000, 250_000].map((scale) => ({
    geo: true, visible: true, density: 1000, chart: scaledChart(scale),
    bounds: { x0: -180, x1: 180, y0: -180, y1: 180 },
    coverage: rectangle(-180, -180, 180, 180),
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

test('legacy name and multiplier settings migrate to scale defaults preserving the visibility switch', () => {
  const { migrateLegacyZoomVisibility: migrate, DEFAULT_ZOOM_VISIBILITY: defaults } = zoomVisibility;
  const legacy = { enabled: false, oneDigitFrom: 0, twoDigitsFrom: 5, threeDigitsFrom: 10, fourDigitsFrom: 15 };
  assert.deepEqual(migrate(legacy), { ...defaults, enabled: false });
  const { oneDigitFrom: _one, ...older } = legacy;
  assert.deepEqual(migrate(older), { ...defaults, enabled: false });
  assert.equal(migrate({ ...legacy, twoDigitsFrom: 0 }), undefined);
  assert.equal(migrate({ ...legacy, enabled: 'false' }), undefined);
  const names = { enabled: true, oneCharacterMaxNm: null, twoCharactersMaxNm: 30, threeCharactersMaxNm: 15, fourCharactersMaxNm: 5 };
  assert.deepEqual(migrate(names), defaults);
  assert.deepEqual(migrate({ ...names, enabled: false }), { ...defaults, enabled: false });
  assert.equal(migrate({ ...names, threeCharactersMaxNm: 31 }), undefined);
  assert.equal(migrate(defaults), undefined);
});

test('scale settings dialog rejects unordered thresholds and NM limits', () => {
  const defaults = zoomVisibility.DEFAULT_ZOOM_VISIBILITY;
  const render = settings => renderToStaticMarkup(createElement(ZoomVisibilityDialog, {
    settings, onCancel() {}, async onSave() {},
  }));
  assert.doesNotMatch(render(defaults), /disabled="">Save/);
  for (const settings of [
    { ...defaults, coastalScale: defaults.overviewScale },
    { ...defaults, detailMaxNm: defaults.coastalMaxNm },
    { ...defaults, harbourMaxNm: 0 },
  ]) {
    const markup = render(settings);
    assert.match(markup, /role="alert"/);
    assert.match(markup, /disabled="">Save/);
  }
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
    viewport.setWaypoints([
      { ...point, name: 'Updated name', number: 7 },
      { ...point, longitude: -179.7, name: 'Other', number: 8 },
    ]);
    viewport.setRouteWaypoints([8, 7]);
    operations.length = 0;
    viewport.draw();
    assert.deepEqual(operations.filter((op) => op[0] === 'text').map((op) => op[1]), ['2. Updated name', '1. Other']);
    viewport.setRouteWaypoints([7, 8]);
    operations.length = 0;
    viewport.draw();
    assert.deepEqual(operations.filter((op) => op[0] === 'text').map((op) => op[1]), ['1. Updated name', '2. Other']);
    viewport.setRouteWaypoints([]);
    operations.length = 0;
    viewport.draw();
    assert.deepEqual(operations.filter((op) => op[0] === 'text').map((op) => op[1]), ['Updated name', 'Other']);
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

test('chart and waypoint taps preserve drag, pinch, double-tap and cancelled gestures', async (t) => {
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
    t.mock.timers.enable({ apis: ['setTimeout'] });
    viewport.onPointerDown(event('pointerdown', 70, 100));
    t.mock.timers.tick(999);
    viewport.onPointerUp(event('pointerup', 70, 100));
    t.mock.timers.tick(1000);
    assert.deepEqual(chartTaps, []);

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown', 70, 100));
    t.mock.timers.tick(999);
    assert.deepEqual(chartTaps, []);
    t.mock.timers.tick(1);
    assert.deepEqual(chartTaps, [[100, 150]]);
    let heldPans = 0;
    viewport.panBy = () => { heldPans++; };
    viewport.onPointerMove(event('pointermove', 100, 100));
    viewport.onPointerUp(event('pointerup', 100, 100));
    t.mock.timers.tick(1000);
    assert.equal(heldPans, 0);
    assert.equal(chartTaps.length, 1);
    viewport.panBy = () => {};

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown', 70, 100));
    viewport.onPointerMove(event('pointermove', 100, 100));
    t.mock.timers.tick(1000);
    viewport.onPointerUp(event('pointerup', 100, 100));
    assert.equal(chartTaps.length, 1);

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown', 70, 100));
    viewport.onPointerUp(event('pointercancel', 70, 100));
    t.mock.timers.tick(1000);
    assert.equal(chartTaps.length, 1);

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown', 70, 100));
    viewport.onPointerDown(event('pointerdown', 100, 100, 2));
    t.mock.timers.tick(1000);
    viewport.onPointerUp(event('pointerup', 70, 100, 1));
    viewport.onPointerUp(event('pointerup', 100, 100, 2));
    assert.equal(chartTaps.length, 1);
    t.mock.timers.reset();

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
    await delay(1050);
    assert.equal(zooms, 2);
    assert.equal(chartTaps.length, 1);

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown', 70, 100));
    viewport.onPointerUp(event('pointerup', 70, 100));
    viewport.onPointerDown(event('pointerdown', 70, 100));
    viewport.onPointerMove(event('pointermove', 100, 100));
    viewport.onPointerUp(event('pointerup', 100, 100));
    await delay(1050);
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

    const moved = [];
    const pans = [];
    canvas.style = {};
    viewport.onWaypointMove = (number, point) => moved.push({ number, point });
    viewport.panBy = (x, y) => pans.push([x, y]);
    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown'));
    viewport.onPointerMove(event('pointermove', 175));
    viewport.onPointerUp(event('pointerup', 175));
    await delay(550);
    assert.deepEqual(pans, [[25, 0]]);
    assert.equal(moved.length, 0);
    assert.equal(viewport.waypointDrag, undefined);

    viewport.cancelTap();
    viewport.onPointerDown(event('pointerdown'));
    await delay(550);
    assert.equal(canvas.style.cursor, 'grabbing');
    viewport.onPointerMove(event('pointermove', 180, 110));
    assert.equal(viewport.waypoints[0], first);
    assert.equal(pans.length, 1);
    viewport.onPointerUp(event('pointerup', 180, 110));
    assert.equal(moved.length, 1);
    assert.equal(moved[0].number, 1);
    assert.ok(Math.abs(moved[0].point.longitude - (-179.2)) < 1e-8);
    assert.ok(moved[0].point.latitude < 0);
    assert.equal(viewport.waypointDrag, undefined);
    assert.equal(canvas.style.cursor, '');

    viewport.onPointerDown(event('pointerdown'));
    await delay(550);
    viewport.onPointerMove(event('pointermove', 180, 110));
    viewport.onPointerUp(event('pointercancel', 180, 110));
    assert.equal(moved.length, 1);
    assert.equal(viewport.waypointDrag, undefined);
    assert.equal(viewport.waypoints[0], first);

    viewport.onPointerDown(event('pointerdown'));
    await delay(550);
    viewport.onPointerDown(event('pointerdown', 180, 100, 2));
    viewport.onPointerUp(event('pointerup'));
    viewport.onPointerUp(event('pointerup', 180, 100, 2));
    assert.equal(moved.length, 1);
    assert.equal(viewport.waypointDrag, undefined);
    assert.equal(chartTaps.length, 1);

    viewport.cancelTap();
    tap();
    viewport.setWaypoints([]);
    await delay(400);
    assert.deepEqual(selected, [1]);
    assert.equal(chartTaps.length, 1);
    viewport.cancelTap();
    const aisSelections = [];
    viewport.setAisTargets([{ mmsi: '265123456', latitude: 0, longitude: -179.5,
      positionAt: Date.now(), receivedAt: Date.now() }]);
    viewport.onAisTap = mmsi => aisSelections.push(mmsi);
    tap();
    await delay(400);
    assert.deepEqual(aisSelections, ['265123456']);
    let dismissals = 0;
    viewport.onMapTap = () => { dismissals++; return true; };
    const previousZooms = zooms;
    for (const x of [150, 70]) {
      viewport.onPointerDown(event('pointerdown', x));
      viewport.onPointerUp(event('pointerup', x));
    }
    await delay(400);
    assert.equal(dismissals, 2);
    assert.deepEqual(aisSelections, ['265123456']);
    assert.equal(zooms, previousZooms);
    viewport.onPointerDown(event('pointerdown', 70));
    viewport.onPointerMove(event('pointermove', 100));
    viewport.onPointerUp(event('pointerup', 100));
    viewport.onPointerDown(event('pointerdown', 70));
    viewport.onPointerUp(event('pointercancel', 70));
    assert.equal(dismissals, 2);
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
