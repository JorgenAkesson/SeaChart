import { useEffect, useRef, useState } from 'react';
import { connectOpenWaters, type AisBounds } from '../chart/openWaters';
import type { AisDiagnostics, AisSettings, AisTarget } from '../chart/ais';

const EMPTY: AisTarget[] = [];

export function useOpenWaters(settings: AisSettings, foreground: boolean, bounds?: AisBounds) {
  const [targets, setTargets] = useState<AisTarget[]>(EMPTY);
  const [status, setStatus] = useState('Connecting to OpenWaters…');
  const [error, setError] = useState<string>();
  const [diagnostics, setDiagnostics] = useState<AisDiagnostics>();
  const latestBounds = useRef(bounds);
  const client = useRef<ReturnType<typeof connectOpenWaters> | undefined>(undefined);
  const enabled = settings.enabled && settings.source === 'openwaters';
  const hasBounds = bounds !== undefined;
  useEffect(() => {
    latestBounds.current = bounds;
    if (bounds) client.current?.setBounds(bounds);
  }, [bounds]);
  useEffect(() => {
    if (!enabled || !foreground || !latestBounds.current) return;
    let canceled = false;
    const current = connectOpenWaters(latestBounds.current, {
      onTargets: value => { if (!canceled) setTargets(value); },
      onStatus: value => { if (!canceled) setStatus(value); },
      onError: value => { if (!canceled) setError(value); },
      onDiagnostics: value => { if (!canceled) setDiagnostics(value); },
    });
    client.current = current;
    return () => {
      canceled = true;
      current.close();
      client.current = undefined;
      setTargets(EMPTY);
      setDiagnostics(undefined);
    };
  }, [settings, enabled, foreground, hasBounds]);
  if (!enabled) return { targets: EMPTY, status: 'Online AIS is off.', error: undefined };
  if (!foreground) return { targets: EMPTY, status: 'OpenWaters paused while the app is in the background.', error: undefined };
  if (!hasBounds) return { targets: EMPTY, status: 'Open a georeferenced WGS84 chart to receive online AIS for the map area.', error: undefined };
  return { targets, status, error, diagnostics };
}
