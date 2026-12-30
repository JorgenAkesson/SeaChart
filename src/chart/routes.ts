import { validWaypointPosition, type Waypoint } from './waypoints';
import { rhumbNavigation } from './position';

export interface Route {
  id: number;
  name: string;
  waypointNumbers: number[];
}

export interface RouteStore {
  nextId: number;
  routes: Route[];
}

export interface RouteNavigation {
  kind: 'route';
  routeId: number;
  number: number;
  lastArrivalTimestamp?: number;
}

export type NavigationSelection = { kind: 'waypoint'; number: number } | RouteNavigation;

/** Sums ordered legs, optionally starting at the current target rather than the first waypoint. */
export function routeLengthNm(numbers: number[], waypoints: Waypoint[], fromNumber?: number): number | undefined {
  const start = fromNumber === undefined ? 0 : numbers.indexOf(fromNumber);
  if (start < 0) return undefined;
  const byNumber = new Map(waypoints.map((point) => [point.number, point]));
  let total = 0;
  let previous: Waypoint | undefined;
  for (const number of numbers.slice(start)) {
    const point = byNumber.get(number);
    if (!point || !validWaypointPosition(point)) return undefined;
    if (previous) {
      const leg = rhumbNavigation(previous, point);
      if (!leg) return undefined;
      total += leg.distanceNm;
    }
    previous = point;
  }
  return total;
}

export function formatRouteLength(numbers: number[], waypoints: Waypoint[]): string {
  const length = routeLengthNm(numbers, waypoints);
  return length === undefined ? 'length unavailable' : `${length.toFixed(3)} NM`;
}

export function isRouteStore(value: unknown): value is RouteStore {
  if (!value || typeof value !== 'object' ||
    !('nextId' in value) || typeof value.nextId !== 'number' || !Number.isSafeInteger(value.nextId) || value.nextId < 1 ||
    !('routes' in value) || !Array.isArray(value.routes)) return false;
  const ids = new Set<number>();
  for (const route of value.routes) {
    if (!route || typeof route !== 'object' ||
      !Number.isSafeInteger(route.id) || route.id < 1 || route.id >= value.nextId || ids.has(route.id) ||
      typeof route.name !== 'string' || !route.name.trim() || route.name.length > 100 ||
      !Array.isArray(route.waypointNumbers) ||
      !route.waypointNumbers.every((number: unknown) => typeof number === 'number' && Number.isSafeInteger(number) && number > 0) ||
      new Set(route.waypointNumbers).size !== route.waypointNumbers.length) return false;
    ids.add(route.id);
  }
  return true;
}

export function validateRouteWaypoints(store: RouteStore, waypoints: Waypoint[]): void {
  const numbers = new Set(waypoints.map((point) => point.number));
  if (store.routes.some((route) => route.waypointNumbers.some((number) => !numbers.has(number)))) {
    throw new Error('A route refers to a missing waypoint.');
  }
}

export function putRoute(store: RouteStore, input: Pick<Route, 'name' | 'waypointNumbers'>, waypoints: Waypoint[], id?: number): RouteStore {
  if (id !== undefined && !store.routes.some((route) => route.id === id)) throw new Error('This route no longer exists.');
  if (id === undefined && store.nextId >= Number.MAX_SAFE_INTEGER) throw new Error('No more route numbers are available.');
  const route = { id: id ?? store.nextId, name: input.name.trim(), waypointNumbers: [...input.waypointNumbers] };
  const next = {
    nextId: id === undefined ? store.nextId + 1 : store.nextId,
    routes: id === undefined ? [...store.routes, route] : store.routes.map((item) => item.id === id ? route : item),
  };
  if (!isRouteStore(next)) throw new Error('Enter a route name of at most 100 characters and select each waypoint only once.');
  validateRouteWaypoints(next, waypoints);
  return next;
}

export function removeMissingRouteWaypoints(store: RouteStore, waypoints: Waypoint[]): RouteStore {
  const numbers = new Set(waypoints.map((point) => point.number));
  return { ...store, routes: store.routes.map((route) => ({
    ...route, waypointNumbers: route.waypointNumbers.filter((number) => numbers.has(number)),
  })) };
}

export function reconcileRouteNavigation(active: RouteNavigation, previous: Route, next: Route | undefined): RouteNavigation | undefined {
  if (!next) return undefined;
  if (next.waypointNumbers.includes(active.number)) return active;
  const index = previous.waypointNumbers.indexOf(active.number);
  const number = previous.waypointNumbers.slice(index + 1).find((candidate) => next.waypointNumbers.includes(candidate));
  return number === undefined ? undefined : { ...active, number };
}

export function advanceRouteNavigation(active: RouteNavigation, route: Route, timestamp: number): RouteNavigation | undefined {
  if (!Number.isFinite(timestamp) || (active.lastArrivalTimestamp !== undefined && timestamp <= active.lastArrivalTimestamp)) return active;
  const index = route.waypointNumbers.indexOf(active.number);
  if (index < 0) throw new Error('The active waypoint is not in this route.');
  const number = route.waypointNumbers[index + 1];
  return number === undefined ? undefined : { ...active, number, lastArrivalTimestamp: timestamp };
}
