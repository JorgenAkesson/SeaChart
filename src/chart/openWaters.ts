import { AIS_POSITION_AGE_MS, aisDimensions, hasFreshAisPosition, mergeAisTarget, recordAisPosition, type AisDiagnostics, type AisTarget } from './ais';
import { rhumbNavigation } from './position';

export type AisBounds = [minLat: number, minLon: number, maxLat: number, maxLon: number];
export const OPEN_WATERS_URL = 'wss://ais.openwaters.io/v1/stream';
const POSITION_TYPES = new Set(['PositionReport', 'StandardClassBPositionReport',
  'ExtendedClassBPositionReport', 'LongRangeAisBroadcastMessage']);
const STATIC_TYPES = new Set(['ShipStaticData', 'StaticDataReport']);

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** Split wrapped longitudes and cap total subscribed area without requesting the whole world. */
export function openWatersBoxes(bounds: AisBounds, area = 100): AisBounds[] {
  if (!bounds.every(Number.isFinite) || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] ||
    !Number.isFinite(area) || area <= 0) throw new Error('Invalid online AIS map area.');
  let south = Math.max(-85, bounds[0]), north = Math.min(85, bounds[2]);
  let west = bounds[1], east = bounds[3];
  if (south >= north) throw new Error('Online AIS requires a supported geographic map area.');
  const width = Math.min(east - west, 360);
  const height = north - south;
  const factor = Math.min(1, Math.sqrt(Math.min(area, 100) / (width * height)) * (1 - 1e-12));
  const midLat = (south + north) / 2, midLon = (west + east) / 2;
  south = midLat - height * factor / 2; north = midLat + height * factor / 2;
  west = midLon - width * factor / 2; east = midLon + width * factor / 2;
  const shift = Math.floor((west + 180) / 360) * 360;
  west -= shift; east -= shift;
  return east <= 180 ? [[south, west, north, east]]
    : [[south, west, north, 180], [south, -180, north, east - 360]];
}

export function targetFromOpenWaters(value: unknown, now = Date.now()): AisTarget | undefined {
  const event = record(value);
  if (!event || event.type !== 'event') return undefined;
  if (typeof event.msg_type !== 'string' ||
    (!POSITION_TYPES.has(event.msg_type) && !STATIC_TYPES.has(event.msg_type))) return undefined;
  if (!Number.isInteger(event.mmsi) || Number(event.mmsi) < 1 || Number(event.mmsi) > 999999999 ||
    typeof event.time !== 'string' || typeof event.source !== 'string' || event.source.length > 256) {
    throw new Error('Invalid OpenWaters AIS event.');
  }
  // This upstream feed has no published reuse permission.
  if (event.source === 'aisstream') return undefined;
  const at = Date.parse(event.time);
  if (!Number.isFinite(at) || at > now + 5000) throw new Error('Invalid OpenWaters AIS timestamp.');
  if (POSITION_TYPES.has(event.msg_type) && now - at > AIS_POSITION_AGE_MS) return undefined;
  const message = record(event.message);
  if (!message) throw new Error('Missing OpenWaters decoded AIS message.');
  if (message.Valid === false) return undefined;
  const target: AisTarget = {
    mmsi: String(event.mmsi).padStart(9, '0'), receivedAt: at, source: event.source,
  };
  const name = message.Name ?? record(message.ReportA)?.Name;
  if (typeof name === 'string') target.name = name.replace(/@.*$/, '').trim().slice(0, 80) || undefined;
  const callSign = message.CallSign ?? record(message.ReportB)?.CallSign;
  if (typeof callSign === 'string') target.callSign = callSign.replace(/@.*$/, '').trim().slice(0, 7) || undefined;
  if (STATIC_TYPES.has(event.msg_type) || event.msg_type === 'ExtendedClassBPositionReport') target.staticAt = at;
  const rawDimensions = message.Dimension ?? record(message.ReportB)?.Dimension;
  if (rawDimensions !== undefined && !(event.msg_type === 'StaticDataReport' && target.mmsi.startsWith('98'))) {
    const dimensions = record(rawDimensions);
    if (!dimensions) throw new Error('Invalid OpenWaters AIS vessel dimensions.');
    Object.assign(target, aisDimensions(dimensions.A, dimensions.B, dimensions.C, dimensions.D));
  }
  if (POSITION_TYPES.has(event.msg_type)) {
    if (typeof event.lat !== 'number' || !Number.isFinite(event.lat) || Math.abs(event.lat) > 85 ||
      typeof event.lon !== 'number' || !Number.isFinite(event.lon) || Math.abs(event.lon) > 180) return undefined;
    target.latitude = event.lat; target.longitude = event.lon; target.positionAt = at;
    target.speedKnots = typeof message.Sog === 'number' && Number.isFinite(message.Sog) &&
      message.Sog >= 0 && message.Sog < (event.msg_type === 'LongRangeAisBroadcastMessage' ? 63 : 102.3)
      ? message.Sog : undefined;
    target.course = typeof message.Cog === 'number' && Number.isFinite(message.Cog) &&
      message.Cog >= 0 && message.Cog < 360 ? message.Cog : undefined;
  }
  return target;
}

export function mergeOpenWatersTarget(previous: AisTarget | undefined, update: AisTarget): AisTarget {
  if (!previous) return update;
  const next = { ...update };
  if (update.positionAt !== undefined && previous.positionAt !== undefined && update.positionAt < previous.positionAt) {
    delete next.latitude; delete next.longitude; delete next.positionAt;
    delete next.speedKnots; delete next.course;
  }
  if (update.staticAt !== undefined && previous.staticAt !== undefined && update.staticAt < previous.staticAt) {
    if (previous.name !== undefined) delete next.name;
    if (previous.callSign !== undefined) delete next.callSign;
    if (previous.flag !== undefined) delete next.flag;
    if (previous.lengthMeters !== undefined) delete next.lengthMeters;
    if (previous.beamMeters !== undefined) delete next.beamMeters;
    delete next.staticAt;
  }
  if (update.receivedAt < previous.receivedAt) delete next.source;
  const merged = mergeAisTarget(previous, next);
  merged.receivedAt = Math.max(previous.receivedAt, update.receivedAt);
  return merged;
}

export type AisVesselDetails = Pick<AisTarget, 'mmsi' | 'name' | 'callSign' | 'flag' | 'lengthMeters' | 'beamMeters'>;

export function vesselDetailsFromOpenWaters(value: unknown, mmsi: string): AisVesselDetails {
  const feature = record(value);
  const properties = record(feature?.properties);
  if (feature?.type !== 'Feature' || !properties || String(properties.mmsi) !== mmsi) {
    throw new Error('Invalid OpenWaters vessel details.');
  }
  if (properties.source === 'aisstream') throw new Error('Vessel details from aisstream are excluded because published reuse permission is unavailable.');
  const text = (value: unknown, maxLength: number) =>
    typeof value === 'string' ? value.replace(/@.*$/, '').trim().slice(0, maxLength) || undefined : undefined;
  const dimension = (value: unknown, max: number) => {
    if (value === undefined || value === 0) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
      throw new Error('Invalid OpenWaters vessel dimensions.');
    }
    return value;
  };
  const dimensions = [properties.to_bow, properties.to_stern, properties.to_port, properties.to_starboard];
  const size = dimensions.every(value => value !== undefined)
    ? aisDimensions(properties.to_bow, properties.to_stern, properties.to_port, properties.to_starboard)
    : { lengthMeters: dimension(properties.length, 1020), beamMeters: dimension(properties.beam, 124) };
  return {
    mmsi, name: text(properties.name, 80), callSign: text(properties.callsign, 7),
    flag: typeof properties.flag === 'string' && /^[A-Z]{2}$/.test(properties.flag) ? properties.flag : undefined,
    ...size,
  };
}

export async function loadOpenWatersVesselDetails(mmsi: string, signal: AbortSignal): Promise<AisVesselDetails> {
  if (!/^\d{9}$/.test(mmsi)) throw new Error('Invalid AIS MMSI for vessel lookup.');
  const response = await fetch(`https://ais.openwaters.io/v1/vessels/${mmsi}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) throw new Error(`OpenWaters vessel lookup failed (HTTP ${response.status}).`);
  return vesselDetailsFromOpenWaters(await response.json(), mmsi);
}
interface OnlineCallbacks {
  onTargets: (targets: AisTarget[]) => void;
  onStatus: (status: string) => void;
  onError: (message: string | undefined) => void;
  onDiagnostics?: (diagnostics: AisDiagnostics | undefined) => void;
}

export function connectOpenWaters(initialBounds: AisBounds, callbacks: OnlineCallbacks,
  createSocket: (url: string) => WebSocket = url => new WebSocket(url)) {
  let bounds = initialBounds;
  let socket: WebSocket | undefined;
  let stopped = false;
  let blocked = false;
  let ready = false;
  let area = 100;
  let retry = 10_000;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let subscriptionTimer: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let boxes: AisBounds[] = [];
  const vessels = new Map<string, AisTarget>();
  let diagnostics: AisDiagnostics | undefined;
  const publish = () => callbacks.onTargets([...vessels.values()]);
  const clear = () => {
    vessels.clear(); callbacks.onTargets([]);
    diagnostics = undefined; callbacks.onDiagnostics?.(undefined);
  };
  const subscribe = (refresh = false) => {
    if (!ready || !socket || socket.readyState !== 1 || stopped || blocked) return;
    try {
      const next = openWatersBoxes(bounds, area);
      if (!refresh && JSON.stringify(next) === JSON.stringify(boxes)) return;
      socket.send(JSON.stringify({ type: 'subscribe', bbox: next, snapshot: true }));
      boxes = next;
      for (const [id, target] of vessels) {
        if (target.latitude !== undefined && target.longitude !== undefined && !boxes.some(box =>
          target.latitude! >= box[0] && target.latitude! <= box[2] &&
          target.longitude! >= box[1] && target.longitude! <= box[3])) vessels.delete(id);
      }
      publish();
      const limited = (bounds[2] - bounds[0]) * Math.min(360, bounds[3] - bounds[1]) > Math.min(area, 100);
      callbacks.onStatus(`OpenWaters connected${limited ? '; coverage limited to the central map area' : ''}.`);
    } catch (e) {
      blocked = true; clear();
      callbacks.onError(`Cannot subscribe to OpenWaters: ${e instanceof Error ? e.message : String(e)}`);
      socket.close();
    }
  };
  const open = () => {
    if (stopped || blocked) return;
    ready = false; boxes = []; clear();
    callbacks.onStatus('Connecting to OpenWaters…');
    callbacks.onError(undefined);
    try { socket = createSocket(OPEN_WATERS_URL); }
    catch (e) {
      callbacks.onError(`Cannot connect to OpenWaters: ${e instanceof Error ? e.message : String(e)}`);
      reconnect = setTimeout(open, retry); retry = Math.min(60_000, retry * 2);
      return;
    }
    const current = socket;
    timeout = setTimeout(() => {
      if (!ready && !stopped) { callbacks.onError('OpenWaters connection timed out.'); current.close(); }
    }, 15_000);
    current.onmessage = event => {
      if (stopped || current !== socket || blocked) return;
      try {
        if (typeof event.data !== 'string' || event.data.length > 262144) throw new Error('Invalid OpenWaters frame.');
        const frame: unknown = JSON.parse(event.data);
        const value = record(frame);
        if (!value) throw new Error('Invalid OpenWaters frame.');
        if (value.type === 'welcome') {
          const limits = record(value.limits);
          if (typeof limits?.area === 'number') area = Math.min(100, limits.area);
          ready = true; retry = 10_000; clearTimeout(timeout); subscribe();
        } else if (value.type === 'error') {
          blocked = true; clear(); callbacks.onStatus('OpenWaters subscription stopped.');
          callbacks.onError(`OpenWaters refused the request: ${typeof value.error === 'string' ? value.error.slice(0, 300) : 'Unknown service error'}. Save AIS settings again to retry.`);
          current.close();
        } else if (value.type === 'event') {
          const update = targetFromOpenWaters(value);
          if (!update) return;
          const previous = vessels.get(update.mmsi);
          if (previous && hasFreshAisPosition(previous) && update.positionAt !== undefined &&
            previous.positionAt !== undefined && update.positionAt > previous.positionAt &&
            update.latitude !== undefined && update.longitude !== undefined) {
            const reading = rhumbNavigation({ latitude: previous.latitude!, longitude: previous.longitude! },
              { latitude: update.latitude, longitude: update.longitude });
            if (reading && reading.distanceNm > 10 &&
              reading.distanceNm * 3600000 / (update.positionAt - previous.positionAt) > 120) {
              callbacks.onError(`Rejected improbable online AIS position jump for ${update.mmsi} from ${update.source}.`);
              return;
            }
          }
          const next = mergeOpenWatersTarget(previous, update);
          if (hasFreshAisPosition(next) && !boxes.some(box => next.latitude! >= box[0] && next.latitude! <= box[2] &&
            next.longitude! >= box[1] && next.longitude! <= box[3])) return;
          vessels.set(next.mmsi, next);
          if (update.positionAt !== undefined &&
            (previous?.positionAt === undefined || update.positionAt > previous.positionAt)) {
            diagnostics = recordAisPosition(diagnostics, update.positionAt);
            callbacks.onDiagnostics?.(diagnostics);
          }
          if (vessels.size > 2000) {
            const oldest = [...vessels.values()].sort((a, b) => a.receivedAt - b.receivedAt)[0];
            vessels.delete(oldest.mmsi);
            callbacks.onError('Online AIS target limit reached (2000); oldest target removed.');
          }
          publish();
        }
      } catch (e) { callbacks.onError(`Rejected OpenWaters data: ${e instanceof Error ? e.message : String(e)}`); }
    };
    current.onerror = () => {
      if (!stopped) callbacks.onError('OpenWaters network connection failed. Check Internet access.');
    };
    current.onclose = event => {
      clearTimeout(timeout);
      if (stopped || current !== socket) return;
      ready = false; clear();
      if (event.code === 1008) {
        blocked = true;
        callbacks.onError('OpenWaters access or rate limit refused the connection. Save AIS settings again to retry.');
      }
      callbacks.onStatus(blocked ? 'OpenWaters connection stopped.' : `OpenWaters disconnected; retrying in ${retry / 1000} seconds.`);
      if (!blocked) { reconnect = setTimeout(open, retry); retry = Math.min(60_000, retry * 2); }
    };
  };
  const expiry = setInterval(() => {
    const now = Date.now();
    for (const [id, target] of vessels) if (now - (target.positionAt ?? target.receivedAt) > AIS_POSITION_AGE_MS) vessels.delete(id);
    publish();
  }, 1000);
  const refresh = setInterval(() => subscribe(true), 10_000);
  open();
  return {
    setBounds(next: AisBounds) {
      bounds = next;
      clearTimeout(subscriptionTimer);
      subscriptionTimer = setTimeout(subscribe, 1000);
    },
    close() {
      stopped = true;
      clearTimeout(reconnect); clearTimeout(subscriptionTimer); clearTimeout(timeout);
      clearInterval(expiry); clearInterval(refresh);
      socket?.close(); clear();
    },
  };
}
