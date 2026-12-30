export interface AisSettings {
  enabled: boolean;
  source?: 'tcp' | 'openwaters';
  host: string;
  port: number;
}

export const DEFAULT_AIS_SETTINGS: AisSettings = { enabled: false, host: '192.168.1.100', port: 2000 };
export const AIS_POSITION_AGE_MS = 10 * 60_000;
const SETTINGS_KEY = 'seachart.ais';

export function isAisSettings(value: unknown): value is AisSettings {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<AisSettings>;
  return (v.source === undefined || v.source === 'tcp' || v.source === 'openwaters') &&
    typeof v.enabled === 'boolean' && typeof v.host === 'string' &&
    v.host.length <= 253 && v.host.split('.').every(label =>
      label.length <= 63 && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label)) &&
    (!/^[0-9.]+$/.test(v.host) || (v.host.split('.').length === 4 &&
      v.host.split('.').every(part => Number(part) <= 255))) &&
    Number.isInteger(v.port) && v.port! >= 1 && v.port! <= 65535;
}

export function loadAisSettings(): AisSettings {
  const saved = localStorage.getItem(SETTINGS_KEY);
  if (saved === null) return DEFAULT_AIS_SETTINGS;
  const value: unknown = JSON.parse(saved);
  if (!isAisSettings(value)) throw new Error('Saved AIS settings are invalid.');
  return value;
}

export function saveAisSettings(settings: AisSettings) {
  if (!isAisSettings(settings)) throw new Error('Enter a host name or IPv4 address and a port from 1 to 65535.');
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export interface AisTarget {
  mmsi: string;
  name?: string;
  callSign?: string;
  flag?: string;
  latitude?: number;
  longitude?: number;
  speedKnots?: number;
  course?: number;
  lengthMeters?: number;
  beamMeters?: number;
  staticAt?: number;
  positionAt?: number;
  receivedAt: number;
  source?: string;
}

export function aisDimensions(a: unknown, b: unknown, c: unknown, d: unknown): Pick<AisTarget, 'lengthMeters' | 'beamMeters'> {
  const axis = (first: unknown, second: unknown, limit: number) => {
    if (typeof first !== 'number' || typeof second !== 'number' ||
      !Number.isInteger(first) || !Number.isInteger(second) || first < 0 || second < 0 ||
      first > limit || second > limit) throw new Error('Invalid AIS vessel dimensions.');
    return first > 0 && first < limit && second > 0 && second < limit ? first + second : undefined;
  };
  return { lengthMeters: axis(a, b, 511), beamMeters: axis(c, d, 63) };
}

export interface AisDiagnostics {
  updates: number;
  receivedAt: number;
  intervalMs?: number;
  reportAt: number;
}

export function recordAisPosition(previous: AisDiagnostics | undefined, reportAt: number, now = Date.now()): AisDiagnostics {
  return { updates: (previous?.updates ?? 0) + 1, receivedAt: now,
    intervalMs: previous ? now - previous.receivedAt : undefined, reportAt };
}

export function hasFreshAisPosition(target: AisTarget, now = Date.now()): boolean {
  return target.positionAt !== undefined && now >= target.positionAt && now - target.positionAt <= AIS_POSITION_AGE_MS &&
    target.latitude !== undefined && Math.abs(target.latitude) <= 85 &&
    target.longitude !== undefined && Math.abs(target.longitude) <= 180;
}

const TEXT = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';

function decode(payload: string, fill: number, now: number): AisTarget | undefined {
  const bits: number[] = [];
  for (const char of payload) {
    const code = char.charCodeAt(0);
    if (!((code >= 48 && code <= 87) || (code >= 96 && code <= 119))) throw new Error('Invalid AIS payload character.');
    let v = code - 48;
    if (v > 40) v -= 8;
    for (let bit = 5; bit >= 0; bit--) bits.push((v >> bit) & 1);
  }
  bits.length -= fill;
  const requireBits = (length: number) => {
    if (length > bits.length) throw new Error('Truncated AIS message.');
  };
  const uint = (start: number, length: number): number => {
    if (start + length > bits.length) throw new Error('Truncated AIS message.');
    let value = 0;
    for (let i = start; i < start + length; i++) value = value * 2 + bits[i];
    return value;
  };
  const signed = (start: number, length: number) => {
    const value = uint(start, length);
    return value >= 2 ** (length - 1) ? value - 2 ** length : value;
  };
  const text = (start: number, length: number) => {
    let name = '';
    for (let i = start; i < start + length; i += 6) name += TEXT[uint(i, 6)];
    return name.replace(/@.*$/, '').trim() || undefined;
  };
  const type = uint(0, 6);
  const mmsi = uint(8, 30);
  if (!mmsi || mmsi > 999999999) throw new Error('Invalid AIS MMSI.');
  const target: AisTarget = { mmsi: String(mmsi).padStart(9, '0'), receivedAt: now };
  const dimensions = (offset: number) => Object.assign(target, aisDimensions(
    uint(offset, 9), uint(offset + 9, 9), uint(offset + 18, 6), uint(offset + 24, 6)));
  const position = (lon: number, lat: number, divisor: number, speed: number, course: number, coarse = false) => {
    const longitude = signed(lon, coarse ? 18 : 28) / divisor;
    const latitude = signed(lat, coarse ? 17 : 27) / divisor;
    if (Math.abs(longitude) > 180 || Math.abs(latitude) > 90) return;
    target.latitude = latitude;
    target.longitude = longitude;
    target.positionAt = now;
    const sog = uint(speed, coarse ? 6 : 10);
    const cog = uint(course, coarse ? 9 : 12);
    target.speedKnots = sog === (coarse ? 63 : 1023) ? undefined : sog / (coarse ? 1 : 10);
    target.course = cog < (coarse ? 360 : 3600) ? cog / (coarse ? 1 : 10) : undefined;
  };
  if ([1, 2, 3].includes(type)) {
    requireBits(168);
    position(61, 89, 600000, 50, 116);
  } else if (type === 18 || type === 19) {
    requireBits(type === 19 ? 312 : 168);
    position(57, 85, 600000, 46, 112);
    if (type === 19) { target.name = text(143, 120); dimensions(271); target.staticAt = now; }
  } else if (type === 27) {
    requireBits(96);
    position(44, 62, 600, 79, 85, true);
  } else if (type === 5) {
    requireBits(424);
    target.name = text(112, 120);
    target.callSign = text(70, 42);
    target.staticAt = now;
    dimensions(240);
  } else if (type === 24) {
    target.staticAt = now;
    const part = uint(38, 2);
    if (part === 0) target.name = text(40, 120);
    else if (part !== 1) throw new Error('Invalid AIS type 24 part.');
    else {
      requireBits(168);
      target.callSign = text(90, 42);
      // Auxiliary craft report a mother-ship MMSI here instead of dimensions.
      if (!target.mmsi.startsWith('98')) dimensions(132);
    }
  } else return undefined;
  return target;
}

/** Receives complete NMEA lines; TCP framing is handled by the native receiver. */
export class AisDecoder {
  private fragments = new Map<string, { total: number; next: number; payload: string; at: number }>();

  accept(line: string, now = Date.now()): AisTarget | undefined {
    for (const [key, value] of this.fragments) if (now - value.at > 30_000) this.fragments.delete(key);
    if (!/^![A-Z0-9]{2}VDM,/.test(line)) return undefined;
    if (line.length > 1024) throw new Error('AIS sentence exceeds the supported length.');
    const match = /^(![^*]+)\*([0-9A-Fa-f]{2})$/.exec(line.trim());
    if (!match) throw new Error('AIS sentence is missing a valid checksum.');
    let checksum = 0;
    for (const char of match[1].slice(1)) checksum ^= char.charCodeAt(0);
    if (checksum !== parseInt(match[2], 16)) throw new Error('AIS checksum mismatch.');
    const fields = match[1].split(',');
    if (fields.length !== 7 || !/^[1-9]$/.test(fields[1]) || !/^[1-9]$/.test(fields[2]) ||
      !/^[0-5]$/.test(fields[6]) || !/^[0-9]?$/.test(fields[3]) || !/^[AB12]?$/.test(fields[4])) {
      throw new Error('Invalid AIS sentence fields.');
    }
    const total = Number(fields[1]), number = Number(fields[2]), fill = Number(fields[6]);
    if (number > total || (number !== total && fill !== 0) || !fields[5]) throw new Error('Invalid AIS fragment.');
    if (total === 1) return decode(fields[5], fill, now);
    const key = `${fields[0]}:${fields[3]}:${fields[4]}`;
    if (number === 1) {
      if (this.fragments.has(key)) {
        this.fragments.delete(key);
        throw new Error('Overlapping AIS multipart messages.');
      }
      if (this.fragments.size >= 64) throw new Error('Too many incomplete AIS messages.');
      this.fragments.set(key, { total, next: 2, payload: fields[5], at: now });
      return undefined;
    }
    const previous = this.fragments.get(key);
    if (!previous || previous.total !== total || previous.next !== number) {
      this.fragments.delete(key);
      throw new Error('Missing or out-of-order AIS fragment.');
    }
    previous.payload += fields[5];
    previous.next++;
    if (previous.payload.length > 1024) {
      this.fragments.delete(key);
      throw new Error('AIS payload exceeds the supported length.');
    }
    if (number < total) return undefined;
    this.fragments.delete(key);
    return decode(previous.payload, fill, now);
  }
}

export function mergeAisTarget(previous: AisTarget | undefined, update: AisTarget): AisTarget {
  const next = { ...previous, ...update };
  if (update.name === undefined && previous?.name) next.name = previous.name;
  if (update.callSign === undefined && previous?.callSign) next.callSign = previous.callSign;
  if (update.flag === undefined && previous?.flag) next.flag = previous.flag;
  if (update.lengthMeters === undefined && previous?.lengthMeters !== undefined) next.lengthMeters = previous.lengthMeters;
  if (update.beamMeters === undefined && previous?.beamMeters !== undefined) next.beamMeters = previous.beamMeters;
  return next;
}
