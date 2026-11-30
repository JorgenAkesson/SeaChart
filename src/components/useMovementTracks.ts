import { useCallback, useEffect, useRef, useState } from 'react';
import { loadMovementRecording, loadMovementTracks, removeMovementTracks, saveMovementRecording, saveTrackPoint } from '../chart/chartStorage';
import { MAX_POSITION_AGE, validPosition, type ChartPosition } from '../chart/position';
import { appendTrackPoint, type MovementTrack, type TrackSource } from '../chart/tracks';

export function useMovementTracks() {
  const [tracks, setTracks] = useState<MovementTrack[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  const recording = useRef(false);
  const available = useRef(false);
  const failed = useRef(false);
  const mutating = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const segment = useRef<{ id: string; source: TrackSource; timestamp: number } | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadMovementTracks(), loadMovementRecording()]).then(([saved, savedEnabled]) => {
      if (cancelled) return;
      setTracks(saved);
      setEnabled(savedEnabled);
      recording.current = savedEnabled;
      available.current = true;
      setReady(true);
    }).catch((e: unknown) => {
      if (!cancelled) setError(`Cannot restore movement tracks: ${e instanceof Error ? e.message : String(e)} Recording and track changes are disabled.`);
    });
    return () => { cancelled = true; available.current = false; };
  }, []);

  const recordPosition = useCallback((position: ChartPosition | undefined, source: TrackSource | undefined) => {
    if (!position || !source || !validPosition(position)) {
      segment.current = undefined;
      return;
    }
    if (!available.current || !recording.current || failed.current || mutating.current) return;
    const previous = segment.current;
    if (previous?.source === source && position.timestamp <= previous.timestamp) return;
    const current = previous?.source === source && position.timestamp - previous.timestamp <= MAX_POSITION_AGE
      ? previous : { id: crypto.randomUUID(), source, timestamp: position.timestamp };
    current.timestamp = position.timestamp;
    segment.current = current;
    const point = {
      trackId: current.id, source, timestamp: position.timestamp,
      latitude: position.latitude, longitude: position.longitude,
    };
    queue.current = queue.current.then(async () => {
      if (failed.current) return;
      try {
        await saveTrackPoint(point);
        setTracks((items) => appendTrackPoint(items, point));
      } catch (e) {
        failed.current = true;
        segment.current = undefined;
        setError(`Movement recording stopped: ${e instanceof Error ? e.message : String(e)} Turn recording off and on to retry. Previously saved tracks are kept.`);
      }
    });
  }, []);

  const changeEnabled = async (next: boolean) => {
    if (!available.current) throw new Error('Movement track storage is unavailable or still loading.');
    if (mutating.current) throw new Error('Another movement track change is still being saved.');
    mutating.current = true;
    try {
      await queue.current;
      await saveMovementRecording(next);
      recording.current = next;
      segment.current = undefined;
      failed.current = false;
      setEnabled(next);
      setError(undefined);
    } finally {
      mutating.current = false;
    }
  };

  const removeAll = async () => {
    if (!available.current) throw new Error('Movement track storage is unavailable or still loading.');
    if (mutating.current) throw new Error('Another movement track change is still being saved.');
    mutating.current = true;
    try {
      await queue.current;
      await removeMovementTracks();
      segment.current = undefined;
      failed.current = false;
      setTracks([]);
      setError(undefined);
    } finally {
      mutating.current = false;
    }
  };

  return { tracks, enabled, ready, error, recordPosition, changeEnabled, removeAll };
}
