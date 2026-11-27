import { worldToLatLon } from './georef';
import { predictPosition, waypointNavigation, WAYPOINT_ARRIVAL_NM, type ChartPosition } from './position';
import type { WaypointPosition } from './waypoints';

const CENTER_LAT = 57.105;
const CENTER_LON = 12.205;
const METERS_PER_DEGREE = 111_200;
const RADIUS_METERS = 600;
const SPEED_METERS_PER_SECOND = 8 * 1852 / 3600;

/** A fictional offshore loop near Varberg at approximately eight knots. */
export function demoPosition(elapsedMs: number, timestamp: number): ChartPosition {
  const angle = Math.max(0, elapsedMs) / 1000 * SPEED_METERS_PER_SECOND / RADIUS_METERS;
  const latitude = CENTER_LAT + RADIUS_METERS * Math.sin(angle) / METERS_PER_DEGREE;
  const east = -Math.sin(angle) * Math.cos(latitude * Math.PI / 180) / Math.cos(CENTER_LAT * Math.PI / 180);
  const north = Math.cos(angle);
  return {
    latitude,
    longitude: CENTER_LON + RADIUS_METERS * Math.cos(angle) /
      (METERS_PER_DEGREE * Math.cos(CENTER_LAT * Math.PI / 180)),
    accuracy: 0,
    timestamp,
    course: (Math.atan2(east, north) * 180 / Math.PI + 360) % 360,
    speed: SPEED_METERS_PER_SECOND,
  };
}

/** Advances the simulated boat without jumping when a destination changes or navigation stops. */
export function advanceDemoPosition(position: ChartPosition, target: WaypointPosition | undefined,
  seconds: number, elapsedSeconds: number, timestamp: number): ChartPosition {
  const fix = { ...position, timestamp };
  const navigation = target ? waypointNavigation(fix, target, timestamp) : undefined;
  if (target && !navigation) throw new Error('Cannot steer demo GPS to an invalid waypoint.');
  if (navigation && navigation.distanceNm <= WAYPOINT_ARRIVAL_NM) {
    return { ...fix, speed: 0, course: undefined };
  }
  const wiggle = navigation ? 7 * Math.sin(elapsedSeconds * 2 * Math.PI / 24) *
    Math.min(1, navigation.distanceNm / 0.03) : 0;
  const freeCourse = Math.abs(fix.latitude) > 89.9
    ? (fix.latitude > 0 ? 180 : 0)
    : (fix.course ?? 0) - seconds * SPEED_METERS_PER_SECOND / RADIUS_METERS * 180 / Math.PI;
  const course = (((navigation?.bearing ?? freeCourse) + wiggle) % 360 + 360) % 360;
  const duration = navigation ? Math.min(seconds, navigation.distanceNm * 1852 / SPEED_METERS_PER_SECOND) : seconds;
  if (duration <= 0) return fix;
  const moving = { ...fix, course, speed: SPEED_METERS_PER_SECOND };
  const projected = predictPosition(moving, duration, timestamp);
  if (!projected) throw new Error('Cannot advance the demo GPS position.');
  const { lat, lon } = worldToLatLon(projected.x, projected.y);
  return { ...moving, latitude: lat, longitude: lon };
}
