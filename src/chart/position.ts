import { isGeoreferenced, type LayerSpec } from './ChartLayer';
import { latLonToWorld, type Point } from './georef';
import { validWaypointPosition, type WaypointPosition } from './waypoints';

export type PositionMode = 'off' | 'device' | 'demo';

export interface ChartPosition {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
  /** Course over ground, clockwise from true north; absent when unknown or stationary. */
  course?: number;
  /** Speed over ground in metres per second. */
  speed?: number;
}

export const MAX_POSITION_AGE = 30_000;
export const WAYPOINT_ARRIVAL_NM = 0.005;

export interface NavigationReading {
  distanceNm: number;
  bearing: number | undefined;
}

function formatBearing(bearing: number | undefined): string {
  return bearing === undefined ? '—' : `${Math.round(bearing) % 360}°`;
}

export function formatPositionMotion(position?: ChartPosition): { heading: string; speed: string } {
  const course = position?.course;
  const speed = position?.speed;
  const knots = speed !== undefined ? speed / (1852 / 3600) : undefined;
  return {
    heading: course !== undefined && Number.isFinite(course) && course >= 0 && course < 360
      ? `${formatBearing(course)}T` : '—',
    speed: speed !== undefined && speed >= 0 && knots !== undefined && Number.isFinite(knots)
      ? `${knots.toFixed(1)} kn` : '—',
  };
}

export function formatNavigation(reading: NavigationReading, distanceLabel = 'Distance'): string {
  const bearing = `${formatBearing(reading.bearing)}${reading.bearing === undefined ? '' : ' true'}`;
  return `Course ${bearing} · ${distanceLabel} ${reading.distanceNm.toFixed(3)} NM`;
}

export function formatNavigationLine(reading: NavigationReading): string {
  return `${formatBearing(reading.bearing)}${reading.bearing === undefined ? '' : 'T'} ${reading.distanceNm.toFixed(3)} NM`;
}

/** Distance and constant true bearing along the shortest rhumb line. */
export function waypointNavigation(position: ChartPosition, waypoint: WaypointPosition, now = Date.now()):
  NavigationReading | undefined {
  return validPosition(position, now) ? rhumbNavigation(position, waypoint) : undefined;
}

export function rhumbNavigation(position: WaypointPosition, waypoint: WaypointPosition): NavigationReading | undefined {
  if (!validWaypointPosition(position) || !validWaypointPosition(waypoint)) return undefined;
  const radians = Math.PI / 180;
  const lat1 = position.latitude * radians;
  const lat2 = waypoint.latitude * radians;
  const deltaLat = lat2 - lat1;
  const deltaLon = ((((waypoint.longitude - position.longitude) + 540) % 360) - 180) * radians;
  const deltaMerc = Math.log(Math.tan(Math.PI / 4 + lat2 / 2) / Math.tan(Math.PI / 4 + lat1 / 2));
  const q = Math.abs(deltaMerc) > 1e-12 ? deltaLat / deltaMerc : Math.cos(lat1);
  const distanceNm = Math.hypot(deltaLat, q * deltaLon) * 6_371_008.8 / 1852;
  const bearing = distanceNm === 0 ? undefined : (Math.atan2(deltaLon, deltaMerc) / radians + 360) % 360;
  return { distanceNm, bearing };
}

export function validPosition(position: ChartPosition, now = Date.now()): boolean {
  return Number.isFinite(position.latitude) && Math.abs(position.latitude) < 90 &&
    Number.isFinite(position.longitude) && Math.abs(position.longitude) <= 180 &&
    Number.isFinite(position.accuracy) && position.accuracy >= 0 &&
    Number.isFinite(position.timestamp) && position.timestamp <= now + 5_000 &&
    now - position.timestamp <= MAX_POSITION_AGE;
}

/** Constant-course (rhumb line) prediction, retaining unwrapped longitude across the date line. */
export function predictPosition(position: ChartPosition, seconds: number, now = Date.now()): Point | undefined {
  const { course, speed } = position;
  if (!validPosition(position, now) || course === undefined || !Number.isFinite(course) || course < 0 || course >= 360 ||
    speed === undefined || !Number.isFinite(speed) || speed <= 0 ||
    !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const heading = course * Math.PI / 180;
  const distance = speed * seconds / 6_371_008.8;
  const lat1 = position.latitude * Math.PI / 180;
  const deltaLat = distance * Math.cos(heading);
  const lat2 = lat1 + deltaLat;
  if (Math.abs(lat2) >= Math.PI / 2) return undefined;
  const deltaMerc = Math.log(Math.tan(Math.PI / 4 + lat2 / 2) / Math.tan(Math.PI / 4 + lat1 / 2));
  const q = Math.abs(deltaMerc) > 1e-12 ? deltaLat / deltaMerc : Math.cos(lat1);
  return latLonToWorld(lat2 * 180 / Math.PI, position.longitude + distance * Math.sin(heading) / q * 180 / Math.PI);
}

export function positionChartError(layers: LayerSpec[]): string | undefined {
  const visible = layers.filter((layer) => layer.visible);
  if (!visible.length) return 'Show a georeferenced WGS84 chart to plot your position.';
  if (visible.some((layer) => !isGeoreferenced(layer.chart))) {
    return 'Position cannot be plotted: a visible chart has no usable reference points.';
  }
  if (visible.some((layer) => !/^WGS[\s-]*84$/i.test(layer.chart.kap?.datum?.trim() ?? ''))) {
    return 'Position cannot be plotted: every visible chart must specify the WGS84 datum.';
  }
  return undefined;
}
