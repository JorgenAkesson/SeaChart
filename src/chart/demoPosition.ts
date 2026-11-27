import type { ChartPosition } from './position';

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
