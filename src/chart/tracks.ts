import { validWaypointPosition, type WaypointPosition } from './waypoints';

export type TrackSource = 'device' | 'demo';

export interface TrackPoint extends WaypointPosition {
  trackId: string;
  source: TrackSource;
  timestamp: number;
}

export interface MovementTrack {
  id: string;
  source: TrackSource;
  points: TrackPoint[];
}

export function isTrackPoint(value: unknown): value is TrackPoint {
  if (!value || typeof value !== 'object') return false;
  return 'trackId' in value && typeof value.trackId === 'string' && value.trackId.length > 0 &&
    'source' in value && (value.source === 'device' || value.source === 'demo') &&
    'timestamp' in value && typeof value.timestamp === 'number' && Number.isFinite(value.timestamp) && value.timestamp >= 0 &&
    'latitude' in value && typeof value.latitude === 'number' &&
    'longitude' in value && typeof value.longitude === 'number' &&
    validWaypointPosition({ latitude: value.latitude, longitude: value.longitude });
}

export function restoreTracks(values: unknown[]): MovementTrack[] {
  const tracks = new Map<string, MovementTrack>();
  for (const point of values) {
    if (!isTrackPoint(point)) throw new Error('Saved movement track data is invalid.');
    let track = tracks.get(point.trackId);
    if (!track) {
      track = { id: point.trackId, source: point.source, points: [] };
      tracks.set(track.id, track);
    }
    if (track.source !== point.source) throw new Error('A saved movement track mixes device and demo positions.');
    track.points.push(point);
  }
  for (const track of tracks.values()) track.points.sort((a, b) => a.timestamp - b.timestamp);
  return [...tracks.values()].sort((a, b) => a.points[0].timestamp - b.points[0].timestamp);
}

export function appendTrackPoint(tracks: MovementTrack[], point: TrackPoint): MovementTrack[] {
  const track = tracks.find((item) => item.id === point.trackId);
  if (!track) return [...tracks, { id: point.trackId, source: point.source, points: [point] }];
  return tracks.map((item) => item === track ? { ...item, points: [...item.points, point] } : item);
}
