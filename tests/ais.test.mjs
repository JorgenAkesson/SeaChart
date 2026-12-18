import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

let server, ais, online, AisSettingsDialog, AisBoatDetails;
before(async () => {
  server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  ais = await server.ssrLoadModule('/src/chart/ais.ts');
  online = await server.ssrLoadModule('/src/chart/openWaters.ts');
  ({ AisSettingsDialog } = await server.ssrLoadModule('/src/components/AisSettingsDialog.tsx'));
  ({ AisBoatDetails } = await server.ssrLoadModule('/src/components/AisBoatDetails.tsx'));
});
after(async () => { await server?.close(); });

function message(type, length = 168) {
  const bits = Array(length).fill(0);
  const put = (offset, count, value) => {
    if (value < 0) value += 2 ** count;
    for (let i = 0; i < count; i++) bits[offset + i] = Math.floor(value / 2 ** (count - 1 - i)) % 2;
  };
  put(0, 6, type);
  put(8, 30, 265123456);
  return { bits, put };
}

function payload(bits) {
  const fill = (6 - bits.length % 6) % 6;
  const padded = [...bits, ...Array(fill).fill(0)];
  let value = '';
  for (let i = 0; i < padded.length; i += 6) {
    const n = padded.slice(i, i + 6).reduce((v, bit) => v * 2 + bit, 0);
    value += String.fromCharCode(n + (n < 40 ? 48 : 56));
  }
  return { value, fill };
}

function sentence(body) {
  const checksum = [...body].reduce((v, char) => v ^ char.charCodeAt(0), 0);
  return `!${body}*${checksum.toString(16).padStart(2, '0').toUpperCase()}`;
}
function line(bits) {
  const { value, fill } = payload(bits);
  return sentence(`AIVDM,1,1,,A,${value},${fill}`);
}
function named(type, offset, length, name) {
  const m = message(type, length);
  const chars = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';
  [...name.padEnd(20, '@')].forEach((c, i) => m.put(offset + i * 6, 6, chars.indexOf(c)));
  return m;
}

test('AIS decodes class A and B coordinates, speed in knots and true course', () => {
  for (const type of [1, 2, 3, 18, 19]) {
    const m = message(type, type === 19 ? 312 : 168);
    const classA = type < 4;
    m.put(classA ? 61 : 57, 28, -11.7728 * 600000);
    m.put(classA ? 89 : 85, 27, 57.6356 * 600000);
    m.put(classA ? 50 : 46, 10, 123);
    m.put(classA ? 116 : 112, 12, 2714);
    const target = new ais.AisDecoder().accept(line(m.bits), 1000);
    assert.equal(target.mmsi, '265123456');
    assert.ok(Math.abs(target.latitude - 57.6356) < 1e-6);
    assert.ok(Math.abs(target.longitude + 11.7728) < 1e-6);
    assert.equal(target.speedKnots, 12.3);
    assert.equal(target.course, 271.4);
    assert.equal(target.positionAt, 1000);
  }
});

test('unavailable coordinates and motion are not turned into real boat positions', () => {
  const m = message(1);
  m.put(61, 28, 181 * 600000); m.put(89, 27, 91 * 600000);
  const decoder = new ais.AisDecoder();
  assert.equal(decoder.accept(line(m.bits), 1000).positionAt, undefined);
  m.put(61, 28, 0); m.put(89, 27, 0);
  m.put(50, 10, 1023); m.put(116, 12, 3600);
  const target = decoder.accept(line(m.bits), 1000);
  assert.equal(target.longitude, 0);
  assert.equal(target.speedKnots, undefined);
  assert.equal(target.course, undefined);
});

test('long-range type 27 reports use the coarse coordinate and motion units', () => {
  const m = message(27, 96);
  m.put(44, 18, 12 * 600); m.put(62, 17, -30 * 600);
  m.put(79, 6, 7); m.put(85, 9, 270);
  const target = new ais.AisDecoder().accept(line(m.bits));
  assert.equal(target.longitude, 12); assert.equal(target.latitude, -30);
  assert.equal(target.speedKnots, 7); assert.equal(target.course, 270);
});

test('multipart static reports preserve the position timestamp and vessel name across dynamic updates', () => {
  const decoder = new ais.AisDecoder();
  const m = named(5, 112, 424, 'SEA TEST');
  const { value, fill } = payload(m.bits);
  const first = sentence(`AIVDM,2,1,7,B,${value.slice(0, 35)},0`);
  const second = sentence(`AIVDM,2,2,7,B,${value.slice(35)},${fill}`);
  assert.equal(decoder.accept(first, 1000), undefined);
  const staticTarget = decoder.accept(second, 1100);
  assert.equal(staticTarget.name, 'SEA TEST');
  const dynamic = decoder.accept(line(message(18).bits), 1200);
  const target = ais.mergeAisTarget(staticTarget, dynamic);
  assert.equal(target.name, 'SEA TEST'); assert.equal(target.positionAt, 1200);
  const renamed = decoder.accept(line(named(24, 40, 160, 'NEW NAME').bits), 2000);
  const next = ais.mergeAisTarget(target, renamed);
  assert.equal(next.name, 'NEW NAME'); assert.equal(next.positionAt, 1200);
  assert.equal(ais.hasFreshAisPosition(next, 1200 + 600001), false);
  assert.equal(ais.hasFreshAisPosition(next, 1200 + 600000), true);
});

test('bad checksums, truncation, missing fragments and overlapping fragments are rejected', () => {
  const decoder = new ais.AisDecoder();
  const valid = line(message(1).bits);
  assert.throws(() => decoder.accept(valid.slice(0, -2) + 'FF'), /checksum/);
  assert.throws(() => decoder.accept(sentence('AIVDM,1,1,,A,11111,0')), /Truncated/);
  assert.throws(() => decoder.accept(sentence('AIVDM,2,2,1,A,11111,0')), /fragment/);
  const first = sentence('AIVDM,2,1,,A,11111,0');
  decoder.accept(first, 1000);
  assert.throws(() => decoder.accept(first, 1100), /Overlapping/);
  decoder.accept(first, 1200);
  assert.throws(() => decoder.accept(sentence('AIVDM,2,2,,A,11111,0'), 32001), /fragment/);
  assert.equal(decoder.accept('$GPRMC,unrelated'), undefined);
  assert.equal(decoder.accept(valid.replace('VDM', 'VDO')), undefined);
});

test('AIS static reports decode vessel length and beam and retain them across position updates', () => {
  for (const [type, length, offset] of [[5, 424, 240], [19, 312, 271], [24, 168, 132]]) {
    const m = message(type, length);
    if (type === 24) m.put(38, 2, 1);
    if (type === 5 || type === 24) {
      const chars = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';
      [...'OJUC@@@'].forEach((char, i) => m.put((type === 5 ? 70 : 90) + i * 6, 6, chars.indexOf(char)));
    }
    m.put(offset, 9, 80); m.put(offset + 9, 9, 20);
    m.put(offset + 18, 6, 7); m.put(offset + 24, 6, 8);
    const decoder = new ais.AisDecoder();
    const target = decoder.accept(line(m.bits), 1000);
    assert.equal(target.lengthMeters, 100);
    assert.equal(target.beamMeters, 15);
    if (type === 5 || type === 24) assert.equal(target.callSign, 'OJUC');
    const merged = ais.mergeAisTarget(target, decoder.accept(line(message(18).bits), 2000));
    assert.equal(merged.lengthMeters, 100);
    assert.equal(merged.beamMeters, 15);
    if (type === 5 || type === 24) assert.equal(merged.callSign, 'OJUC');
    const unknown = ais.mergeAisTarget(merged, { mmsi: target.mmsi, receivedAt: 3000,
      ...ais.aisDimensions(0, 0, 0, 0) });
    assert.equal(unknown.lengthMeters, 100);
    assert.equal(unknown.beamMeters, 15);
    if (type === 24) {
      m.put(8, 30, 982651234);
      const auxiliary = decoder.accept(line(m.bits), 3000);
      assert.equal(auxiliary.lengthMeters, undefined);
      assert.equal(auxiliary.beamMeters, undefined);
    }
  }
});

test('AIS dimensions keep unavailable and capped measurements unknown and reject malformed values', () => {
  assert.deepEqual(ais.aisDimensions(0, 20, 7, 8), { lengthMeters: undefined, beamMeters: 15 });
  assert.deepEqual(ais.aisDimensions(80, 20, 0, 8), { lengthMeters: 100, beamMeters: undefined });
  assert.deepEqual(ais.aisDimensions(511, 20, 63, 8), { lengthMeters: undefined, beamMeters: undefined });
  for (const values of [[-1, 20, 7, 8], [512, 20, 7, 8], [80, 20, 64, 8], ['80', 20, 7, 8], [80.5, 20, 7, 8]]) {
    assert.throws(() => ais.aisDimensions(...values), /dimensions/);
  }
});

test('AIS settings validate endpoints, persist and report corrupt or unavailable storage', () => {
  const old = globalThis.localStorage;
  let saved = null;
  globalThis.localStorage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  try {
    const config = { enabled: true, host: 'receiver.local', port: 2000 };
    ais.saveAisSettings(config); assert.deepEqual(ais.loadAisSettings(), config);
    for (const invalid of [{ ...config, port: 0 }, { ...config, port: 65536 }, { ...config, host: 'http://receiver' }]) {
      assert.throws(() => ais.saveAisSettings(invalid), /host/);
    }
    saved = '{"enabled":true}'; assert.throws(() => ais.loadAisSettings(), /invalid/);
    globalThis.localStorage.setItem = () => { throw Error('Storage denied'); };
    assert.throws(() => ais.saveAisSettings(config), /Storage denied/);
  } finally { if (old === undefined) delete globalThis.localStorage; else globalThis.localStorage = old; }
});

test('AIS settings dialog exposes the confirmed connection controls and failures', () => {
  const html = renderToStaticMarkup(createElement(AisSettingsDialog, {
    settings: ais.DEFAULT_AIS_SETTINGS, status: 'Disconnected', error: 'Connection refused', onCancel() {}, onSave() {},
  }));
  for (const text of ['Enable AIS boats', 'TCP', 'Host / IP address', 'Port', '192.168.1.100', '2000', 'Connection refused', '10 minutes']) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /role="dialog"/); assert.match(html, /aria-modal="true"/);
  assert.match(html, /AIS debug info/);
  assert.match(html, /Waiting for AIS position data/);
  assert.doesNotMatch(html, /Online AIS data sources/);
});

test('AIS diagnostics measure received positions independently of report timestamps', () => {
  const first = ais.recordAisPosition(undefined, 1000, 5000);
  assert.deepEqual(first, { updates: 1, receivedAt: 5000, reportAt: 1000, intervalMs: undefined });
  const second = ais.recordAisPosition(first, 2000, 6500);
  assert.equal(second.updates, 2);
  assert.equal(second.intervalMs, 1500);
  const html = renderToStaticMarkup(createElement(AisSettingsDialog, {
    settings: { ...ais.DEFAULT_AIS_SETTINGS, source: 'openwaters' }, status: 'Connected',
    diagnostics: second, boatCount: 3, onCancel() {}, onSave() {},
  }));
  for (const text of ['AIS updates', 'Position updates received: 2', 'Received interval: 1.5 s',
    'Boats with fresh positions: 3', 'Snapshot refresh: 10 s', 'Last received:', 'Last position report:']) {
    assert.ok(html.includes(text), text);
  }
});

test('OpenWaters settings preserve existing TCP settings and select anonymous online access', () => {
  assert.equal(ais.isAisSettings({ enabled: true, host: '192.168.1.100', port: 2000 }), true);
  assert.equal(ais.isAisSettings({ ...ais.DEFAULT_AIS_SETTINGS, source: 'unknown' }), false);
  const html = renderToStaticMarkup(createElement(AisSettingsDialog, {
    settings: { ...ais.DEFAULT_AIS_SETTINGS, source: 'openwaters' }, status: 'Online', onCancel() {}, onSave() {},
  }));
  assert.match(html, /Online AIS \(OpenWaters\)/);
  assert.match(html, /non-commercial/);
  assert.match(html, /visible map area is sent/);
  assert.match(html, /Online AIS data sources/);
  assert.match(html, /NLOD 2\.0/);
  assert.match(html, /CC BY 4\.0/);
  assert.match(html, /ODbL 1\.0/);
  assert.doesNotMatch(html, /Host \/ IP address/);
});

test('OpenWaters subscription boxes cap area, split at the date line and reject invalid bounds', () => {
  for (const [bounds, limit] of [[[0, 0, 20, 20], 100], [[-10, 179, 10, 181], 4], [[0, -181, 2, -179], 100]]) {
    const boxes = online.openWatersBoxes(bounds, limit);
    const area = boxes.reduce((sum, box) => sum + (box[2] - box[0]) * (box[3] - box[1]), 0);
    assert.ok(area <= limit, `${area} > ${limit}`);
    assert.ok(boxes.every(box => box[1] >= -180 && box[3] <= 180 && box[0] < box[2] && box[1] < box[3]));
  }
  assert.equal(online.openWatersBoxes([57, 179, 58, 181]).length, 2);
  assert.throws(() => online.openWatersBoxes([0, 1, 0, 2]), /Invalid/);
  assert.throws(() => online.openWatersBoxes([0, 1, 2, 3], 0), /Invalid/);
});

const onlineEvent = (time, extra = {}) => ({
  type: 'event', mmsi: 265123456, msg_type: 'PositionReport', time: new Date(time).toISOString(),
  source: 'kystverket', lat: 57.6, lon: 11.7, message: { Sog: 12.3, Cog: 91 }, ...extra,
});

test('OpenWaters positions retain report time, source, unavailable motion and snapshot ordering', () => {
  const now = 1700000000000;
  const position = online.targetFromOpenWaters(onlineEvent(now - 5000), now);
  assert.equal(position.positionAt, now - 5000);
  assert.equal(position.source, 'kystverket');
  assert.equal(position.speedKnots, 12.3);
  const staticUpdate = online.targetFromOpenWaters(onlineEvent(now, {
    msg_type: 'ShipStaticData', message: { Name: 'SEA TEST@@' }, lat: 10, lon: 20,
  }), now);
  assert.equal(staticUpdate.positionAt, undefined);
  const merged = online.mergeOpenWatersTarget(position, staticUpdate);
  assert.equal(merged.name, 'SEA TEST'); assert.equal(merged.positionAt, now - 5000);
  const older = online.targetFromOpenWaters(onlineEvent(now - 10000, { lat: 58 }), now);
  assert.equal(online.mergeOpenWatersTarget(merged, older).latitude, 57.6);
  const unavailable = online.targetFromOpenWaters(onlineEvent(now, { message: { Sog: 102.3, Cog: 360 } }), now);
  assert.equal(unavailable.speedKnots, undefined); assert.equal(unavailable.course, undefined);
  assert.equal(online.targetFromOpenWaters(onlineEvent(now - 600001), now), undefined);
  assert.equal(online.targetFromOpenWaters(onlineEvent(now, { source: 'aisstream' }), now), undefined);
  assert.throws(() => online.targetFromOpenWaters(onlineEvent(now, { time: 'bad' }), now), /timestamp/);
  assert.equal(online.targetFromOpenWaters(onlineEvent(now, { msg_type: 'BaseStationReport' }), now), undefined);
  assert.equal(online.targetFromOpenWaters(onlineEvent(now, { message: { Valid: false } }), now), undefined);
});

test('OpenWaters static names and dimensions survive live positions and older snapshots', () => {
  const now = 1700000000000;
  const dimension = { A: 80, B: 20, C: 7, D: 8 };
  for (const [msg_type, message] of [
    ['ShipStaticData', { Name: 'SEA TEST@@', Dimension: dimension }],
    ['ExtendedClassBPositionReport', { Name: 'SEA TEST@@', Dimension: dimension }],
    ['StaticDataReport', { ReportA: { Name: 'SEA TEST@@' }, ReportB: { Dimension: dimension } }],
  ]) {
    const target = online.targetFromOpenWaters(onlineEvent(now - 1000, { msg_type, message }), now);
    assert.equal(target.name, 'SEA TEST');
    assert.equal(target.lengthMeters, 100);
    assert.equal(target.beamMeters, 15);
    const live = online.targetFromOpenWaters(onlineEvent(now), now);
    const merged = online.mergeOpenWatersTarget(target, live);
    const older = online.targetFromOpenWaters(onlineEvent(now - 2000, {
      msg_type: 'ShipStaticData', message: { Name: 'OLD NAME', Dimension: { A: 10, B: 10, C: 2, D: 2 } },
    }), now);
    const replayed = online.mergeOpenWatersTarget(merged, older);
    assert.equal(replayed.name, 'SEA TEST');
    assert.equal(replayed.lengthMeters, 100);
    assert.equal(replayed.beamMeters, 15);
    assert.equal(replayed.positionAt, now);
  }
  const auxiliary = online.targetFromOpenWaters(onlineEvent(now, {
    mmsi: 982651234, msg_type: 'StaticDataReport', message: { ReportB: { Dimension: dimension } },
  }), now);
  assert.equal(auxiliary.lengthMeters, undefined);
  assert.throws(() => online.targetFromOpenWaters(onlineEvent(now, {
    msg_type: 'ShipStaticData', message: { Dimension: { ...dimension, A: -1 } },
  }), now), /dimensions/);
});
test('OpenWaters socket subscribes after welcome, updates in place, expires boats and stops on policy errors', context => {
  const now = 1700000000000;
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
  const sockets = [], states = [], errors = [];
  let targets = [];
  const client = online.connectOpenWaters([57, 11, 58, 12], {
    onTargets: value => { targets = value; }, onStatus: value => states.push(value), onError: value => errors.push(value),
  }, url => {
    assert.equal(url, 'wss://ais.openwaters.io/v1/stream');
    const socket = { readyState: 1, sent: [], send(value) { this.sent.push(JSON.parse(value)); },
      close() { this.onclose?.({ code: 1000 }); } };
    sockets.push(socket); return socket;
  });
  const socket = sockets[0];
  const receive = frame => socket.onmessage({ data: JSON.stringify(frame) });
  try {
    assert.equal(socket.sent.length, 0);
    receive({ type: 'welcome', limits: { area: 0.25 } });
    assert.equal(socket.sent.length, 1);
    assert.equal(socket.sent[0].snapshot, true);
    const box = socket.sent[0].bbox[0];
    assert.ok((box[2] - box[0]) * (box[3] - box[1]) <= 0.25);
    receive(onlineEvent(now));
    assert.equal(targets.length, 1);
    receive(onlineEvent(now + 1000, { lat: 57.9, lon: 11.9 }));
    assert.ok(errors.some(error => error?.includes('improbable')));
    assert.equal(targets[0].latitude, 57.6);
    client.setBounds([58, 12, 59, 13]);
    context.mock.timers.tick(1000);
    assert.equal(sockets.length, 1); assert.equal(socket.sent.length, 2);
    assert.equal(targets.length, 0);
    receive({ type: 'error', error: 'bbox not allowed' });
    context.mock.timers.tick(120000);
    assert.equal(sockets.length, 1);
    assert.ok(errors.some(error => error?.includes('bbox not allowed')));
  } finally { client.close(); }
});

test('older OpenWaters static snapshots fill missing names and call signs without rewinding live positions', () => {
  const now = 1700000000000;
  const position = online.targetFromOpenWaters(onlineEvent(now), now);
  const staticData = online.targetFromOpenWaters(onlineEvent(now - 3600000, {
    msg_type: 'ShipStaticData', message: { Name: 'SEA TEST@@', CallSign: 'OJUC@@@',
      Dimension: { A: 80, B: 9, C: 8, D: 5 } },
  }), now);
  const target = online.mergeOpenWatersTarget(position, staticData);
  assert.equal(target.name, 'SEA TEST');
  assert.equal(target.callSign, 'OJUC');
  assert.equal(target.lengthMeters, 89);
  assert.equal(target.beamMeters, 13);
  assert.equal(target.positionAt, now);
  assert.equal(target.receivedAt, now);
  const updated = online.mergeOpenWatersTarget(target, online.targetFromOpenWaters(onlineEvent(now + 1000), now + 1000));
  assert.equal(updated.name, 'SEA TEST');
  assert.equal(updated.callSign, 'OJUC');
  const partA = online.targetFromOpenWaters(onlineEvent(now, {
    msg_type: 'StaticDataReport', message: { ReportA: { Name: 'SEA TEST' } },
  }), now);
  const partB = online.targetFromOpenWaters(onlineEvent(now - 1000, {
    msg_type: 'StaticDataReport', message: { ReportB: { CallSign: 'OJUC',
      Dimension: { A: 80, B: 9, C: 8, D: 5 } } },
  }), now);
  const parts = online.mergeOpenWatersTarget(partA, partB);
  assert.equal(parts.name, 'SEA TEST');
  assert.equal(parts.callSign, 'OJUC');
  assert.equal(parts.lengthMeters, 89);
});

test('OpenWaters vessel-detail fields map to the popup and excluded sources remain excluded', () => {
  const mmsi = '230695000';
  const feature = { type: 'Feature', properties: { mmsi: 230695000, name: 'PRIMA KING',
    callsign: 'OJUC', flag: 'FI', length: 89, beam: 13, source: 'digitraffic' } };
  const details = online.vesselDetailsFromOpenWaters(feature, mmsi);
  assert.deepEqual(details, { mmsi, name: 'PRIMA KING', callSign: 'OJUC', flag: 'FI',
    lengthMeters: 89, beamMeters: 13 });
  const html = renderToStaticMarkup(createElement(AisBoatDetails, {
    target: { ...details, receivedAt: 1700000000000, positionAt: 1700000000000 }, online: false, onClose() {},
  }));
  for (const text of ['Name: PRIMA KING', 'Call sign: OJUC', 'Flag: Finland (FI)', 'AIS dimensions: 89 m long', '13 m wide']) {
    assert.ok(html.includes(text), text);
  }
  assert.doesNotMatch(html, /Source:/);
  assert.throws(() => online.vesselDetailsFromOpenWaters(feature, '123456789'), /Invalid/);
  assert.throws(() => online.vesselDetailsFromOpenWaters({
    ...feature, properties: { ...feature.properties, source: 'aisstream' },
  }, mmsi), /excluded/);
  const unknown = online.vesselDetailsFromOpenWaters({ type: 'Feature', properties: { mmsi: 230695000 } }, mmsi);
  assert.equal(unknown.name, undefined);
  assert.equal(unknown.beamMeters, undefined);
});

test('OpenWaters vessel lookup uses the selected MMSI, supports cancellation and reports HTTP failures', async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  let receivedSignal;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://ais.openwaters.io/v1/vessels/230695000');
    receivedSignal = options.signal;
    return { ok: true, json: async () => ({ type: 'Feature', properties: {
      mmsi: 230695000, name: 'PRIMA KING', callsign: 'OJUC', flag: 'FI', length: 89, beam: 13,
    } }) };
  };
  try {
    const details = await online.loadOpenWatersVesselDetails('230695000', controller.signal);
    assert.equal(details.name, 'PRIMA KING');
    controller.abort();
    assert.equal(receivedSignal.aborted, true);
    globalThis.fetch = async () => ({ ok: false, status: 429 });
    await assert.rejects(online.loadOpenWatersVesselDetails('230695000', new AbortController().signal), /HTTP 429/);
  } finally { globalThis.fetch = original; }
});
test('OpenWaters disconnect clears boats, retries with snapshot and cleanup cancels further retries', context => {
  const now = 1700000000000;
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
  const sockets = [];
  let targets = [];
  const client = online.connectOpenWaters([57, 11, 58, 12], {
    onTargets: value => { targets = value; }, onStatus() {}, onError() {},
  }, () => {
    const socket = { readyState: 1, send() {}, close() { this.onclose?.({ code: 1000 }); } };
    sockets.push(socket); return socket;
  });
  const receive = frame => sockets.at(-1).onmessage({ data: JSON.stringify(frame) });
  receive({ type: 'welcome' }); receive(onlineEvent(now));
  assert.equal(targets.length, 1);
  context.mock.timers.tick(600001);
  assert.equal(targets.length, 0);
  sockets[0].onclose({ code: 1006 });
  context.mock.timers.tick(10000);
  assert.equal(sockets.length, 2);
  client.close();
  context.mock.timers.tick(120000);
  assert.equal(sockets.length, 2);
  receive(onlineEvent(now + 600001));
  assert.equal(targets.length, 0);
});

test('OpenWaters refreshes snapshots every 10 seconds without clearing boats or refreshing old report timestamps', context => {
  const now = 1700000000000;
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
  const sent = [];
  let targets = [], connections = 0;
  let diagnostics;
  const socket = { readyState: 1, send: value => sent.push(JSON.parse(value)),
    close() { this.onclose?.({ code: 1000 }); } };
  const client = online.connectOpenWaters([57, 11, 58, 12], {
    onTargets: value => { targets = value; }, onStatus() {}, onError() {},
    onDiagnostics: value => { diagnostics = value; },
  }, () => { connections++; return socket; });
  const receive = frame => socket.onmessage({ data: JSON.stringify(frame) });
  try {
    receive({ type: 'welcome' });
    receive(onlineEvent(now));
    assert.equal(diagnostics.updates, 1);
    assert.equal(diagnostics.receivedAt, now);
    context.mock.timers.tick(9999);
    assert.equal(sent.length, 1);
    context.mock.timers.tick(1);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(sent[1].snapshot, true);
    assert.equal(targets.length, 1);
    assert.equal(targets[0].positionAt, now);
    assert.equal(diagnostics.updates, 1);
    receive(onlineEvent(now + 10000, { lat: 57.6001 }));
    assert.equal(diagnostics.updates, 2);
    assert.equal(diagnostics.intervalMs, 10000);
    assert.equal(targets[0].latitude, 57.6001);
    receive(onlineEvent(now));
    receive(onlineEvent(now + 10000, { msg_type: 'ShipStaticData', message: { Name: 'SEA TEST' } }));
    assert.equal(targets[0].latitude, 57.6001);
    assert.equal(targets[0].positionAt, now + 10000);
    assert.equal(diagnostics.updates, 2);
    context.mock.timers.tick(10000);
    assert.equal(sent.length, 3);
    assert.equal(connections, 1);
  } finally { client.close(); }
  assert.equal(diagnostics, undefined);
  context.mock.timers.tick(120000);
  assert.equal(sent.length, 3);
});
