export interface WaypointPosition {
  latitude: number;
  longitude: number;
}

export interface WaypointInput extends WaypointPosition {
  name: string;
}

export interface Waypoint extends WaypointInput {
  number: number;
}

export interface WaypointStore {
  nextNumber: number;
  points: Waypoint[];
}

export function validWaypointPosition(value: WaypointPosition): boolean {
  return Number.isFinite(value.latitude) && Math.abs(value.latitude) < 90 &&
    Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180;
}

export function validWaypointInput(value: WaypointInput): boolean {
  return validWaypointPosition(value) && value.name.trim().length > 0 && value.name.length <= 100;
}

export function isWaypointStore(value: unknown): value is WaypointStore {
  if (!value || typeof value !== 'object' ||
    !('nextNumber' in value) || typeof value.nextNumber !== 'number' ||
    !Number.isSafeInteger(value.nextNumber) || value.nextNumber < 1 ||
    !('points' in value) || !Array.isArray(value.points)) return false;
  const numbers = new Set<number>();
  for (const point of value.points) {
    if (!point || typeof point !== 'object' ||
      typeof point.number !== 'number' || !Number.isSafeInteger(point.number) || point.number < 1 ||
      point.number >= value.nextNumber || numbers.has(point.number) ||
      typeof point.name !== 'string' || typeof point.latitude !== 'number' || typeof point.longitude !== 'number' ||
      !validWaypointInput(point)) return false;
    numbers.add(point.number);
  }
  return true;
}

export function putWaypoint(store: WaypointStore, input: WaypointInput, number?: number): WaypointStore {
  if (!validWaypointInput(input)) throw new Error('Enter a name and valid latitude/longitude coordinates.');
  const point = { ...input, name: input.name.trim(), number: number ?? store.nextNumber };
  if (number !== undefined) {
    if (!store.points.some((p) => p.number === number)) throw new Error('This waypoint no longer exists.');
    return { ...store, points: store.points.map((p) => p.number === number ? point : p) };
  }
  if (store.nextNumber >= Number.MAX_SAFE_INTEGER) throw new Error('No more waypoint numbers are available.');
  return { nextNumber: store.nextNumber + 1, points: [...store.points, point] };
}
