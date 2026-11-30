import { Geolocation } from '@capacitor/geolocation';
import { useEffect, useState } from 'react';
import { MAX_POSITION_AGE, validPosition, type ChartPosition } from '../chart/position';

export const GPS_UPDATE_INTERVAL_MS = 2_000;

interface GpsDiagnostics {
  receivedAt: number;
  intervalMs?: number;
  fixAgeMs?: number;
  result: 'accepted' | 'invalid' | 'error';
}

export function useDevicePosition(enabled: boolean) {
  const [position, setPosition] = useState<ChartPosition>();
  const [error, setError] = useState<string>();
  const [diagnostics, setDiagnostics] = useState<GpsDiagnostics>();
  const [foreground, setForeground] = useState(!document.hidden);

  useEffect(() => {
    const update = () => setForeground(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let watchId: string | undefined;
    let previousCallbackTime: number | undefined;
    if (!enabled || !foreground) return;

    const clearWatch = (id: string) => {
      void Geolocation.clearWatch({ id }).catch((e: unknown) => {
        console.error('Cannot stop location tracking:', e);
      });
    };
    void Geolocation.watchPosition(
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000, interval: GPS_UPDATE_INTERVAL_MS, minimumUpdateInterval: GPS_UPDATE_INTERVAL_MS },
      (fix, failure) => {
        if (cancelled) return;
        const receivedAt = Date.now();
        const callbackTime = performance.now();
        const intervalMs = previousCallbackTime === undefined ? undefined : callbackTime - previousCallbackTime;
        previousCallbackTime = callbackTime;
        if (failure || !fix) {
          setDiagnostics({ receivedAt, intervalMs, result: 'error' });
          setPosition(undefined);
          setError(`Location unavailable: ${failure?.message ?? 'No position received.'}`);
          return;
        }
        const next = {
          latitude: fix.coords.latitude,
          longitude: fix.coords.longitude,
          accuracy: fix.coords.accuracy,
          timestamp: fix.timestamp,
          speed: fix.coords.speed !== null && Number.isFinite(fix.coords.speed) && fix.coords.speed >= 0
            ? fix.coords.speed : undefined,
          course: fix.coords.speed !== null && Number.isFinite(fix.coords.speed) && fix.coords.speed > 0 &&
            fix.coords.heading !== null && Number.isFinite(fix.coords.heading) &&
            fix.coords.heading >= 0 && fix.coords.heading < 360
            ? fix.coords.heading : undefined,
        };
        const valid = validPosition(next, receivedAt);
        setDiagnostics({
          receivedAt,
          intervalMs,
          fixAgeMs: Number.isFinite(next.timestamp) ? receivedAt - next.timestamp : undefined,
          result: valid ? 'accepted' : 'invalid',
        });
        if (!valid) {
          setPosition(undefined);
          setError('Location unavailable: the position is invalid or out of date.');
          return;
        }
        setError(undefined);
        setPosition(next);
      },
    ).then((id) => {
      if (cancelled) clearWatch(id);
      else watchId = id;
    }).catch((e: unknown) => {
      if (!cancelled) setError(`Location unavailable: ${e instanceof Error ? e.message : String(e)}`);
    });

    const timer = window.setInterval(() => {
      setPosition((current) => current && validPosition(current) ? current : undefined);
    }, Math.min(MAX_POSITION_AGE, 1000));
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (watchId !== undefined) clearWatch(watchId);
      setPosition(undefined);
      setError(undefined);
      setDiagnostics(undefined);
    };
  }, [enabled, foreground]);

  return { position, error, foreground, diagnostics };
}
