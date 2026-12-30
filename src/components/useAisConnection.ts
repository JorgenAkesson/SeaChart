import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { useEffect, useState } from 'react';
import { AisDecoder, AIS_POSITION_AGE_MS, mergeAisTarget, recordAisPosition, type AisDiagnostics, type AisSettings, type AisTarget } from '../chart/ais';
import type { AisBounds } from '../chart/openWaters';
import { useOpenWaters } from './useOpenWaters';

interface ConnectionEvent { session: string; state: string; message: string }
interface SentenceEvent { session: string; lines: string[] }
interface AisConnectionPlugin {
  start(options: { session: string; host: string; port: number }): Promise<void>;
  stop(options: { session: string }): Promise<void>;
  addListener(event: 'status', listener: (event: ConnectionEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: 'sentences', listener: (event: SentenceEvent) => void): Promise<PluginListenerHandle>;
}
const connection = registerPlugin<AisConnectionPlugin>('AisConnection');
const NO_TARGETS: AisTarget[] = [];

export function useAisConnection(settings: AisSettings, bounds?: AisBounds): {
  targets: AisTarget[]; status: string; error?: string; diagnostics?: AisDiagnostics;
} {
  const [snapshot, setSnapshot] = useState<{ key: string; targets: AisTarget[]; diagnostics?: AisDiagnostics }>({ key: '', targets: NO_TARGETS });
  const [status, setStatus] = useState('AIS is off.');
  const [error, setError] = useState<string>();
  const [foreground, setForeground] = useState(typeof document !== 'undefined' && !document.hidden);
  const online = useOpenWaters(settings, foreground, bounds);
  useEffect(() => {
    const change = () => setForeground(!document.hidden);
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);

  useEffect(() => {
    if (!settings.enabled || settings.source === 'openwaters' || !foreground || Capacitor.getPlatform() !== 'android') return;
    const key = `${settings.host}:${settings.port}`;
    let diagnostics: AisDiagnostics | undefined;
    const setTargets = (targets: AisTarget[]) => setSnapshot({ key, targets, diagnostics });
    let canceled = false;
    const session = crypto.randomUUID();
    let decoder = new AisDecoder();
    const vessels = new Map<string, AisTarget>();
    const handles: PluginListenerHandle[] = [];
    const clear = () => { vessels.clear(); decoder = new AisDecoder(); diagnostics = undefined; setTargets([]); };
    const failure = (e: unknown) => {
      if (!canceled) { clear(); setStatus('AIS unavailable.'); setError(`AIS connection failed: ${e instanceof Error ? e.message : String(e)}`); }
      else console.error('Cannot clean up AIS connection:', e);
    };
    void (async () => {
      try {
        await Promise.resolve();
        if (canceled) return;
        clear();
        setError(undefined);
        setStatus('Connecting to AIS receiver…');
        handles.push(await connection.addListener('status', (event) => {
          if (canceled || event.session !== session) return;
          setStatus(event.message);
          if (event.state !== 'connected') clear();
        }));
        handles.push(await connection.addListener('sentences', (event) => {
          if (canceled || event.session !== session) return;
          const now = Date.now();
          for (const line of event.lines) {
            try {
              const update = decoder.accept(line, now);
              if (update) {
                vessels.set(update.mmsi, mergeAisTarget(vessels.get(update.mmsi), update));
                if (update.positionAt !== undefined) diagnostics = recordAisPosition(diagnostics, update.positionAt, now);
                if (vessels.size > 2000) {
                  const oldest = [...vessels.values()].sort((a, b) => a.receivedAt - b.receivedAt)[0];
                  vessels.delete(oldest.mmsi);
                  setError('AIS target limit reached (2000); the oldest target was removed.');
                }
              }
            } catch (e) {
              setError(`Rejected AIS data: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
          setTargets([...vessels.values()]);
        }));
        if (!canceled) await connection.start({ session, host: settings.host, port: settings.port });
      } catch (e) { failure(e); }
      finally {
        if (canceled) {
          await connection.stop({ session }).catch(failure);
          for (const handle of handles.splice(0)) await handle.remove().catch(failure);
        }
      }
    })();
    const timer = window.setInterval(() => {
      const now = Date.now();
      for (const [id, target] of vessels) {
        if (now - (target.positionAt ?? target.receivedAt) > AIS_POSITION_AGE_MS) vessels.delete(id);
      }
      setTargets([...vessels.values()]);
    }, 1000);
    return () => {
      canceled = true;
      window.clearInterval(timer);
      void connection.stop({ session }).catch(failure);
      for (const handle of handles.splice(0)) void handle.remove().catch(failure);
    };
  }, [settings.enabled, settings.source, settings.host, settings.port, foreground]);
  if (settings.source === 'openwaters') return online;
  if (!settings.enabled) return { targets: NO_TARGETS, status: 'AIS is off.', error: undefined };
  if (!foreground) return { targets: NO_TARGETS, status: 'AIS paused while the app is in the background.', error: undefined };
  if (Capacitor.getPlatform() !== 'android') return {
    targets: NO_TARGETS, status: 'AIS unavailable.',
    error: 'Raw TCP AIS connections require the Android app. Browsers cannot connect directly to NMEA TCP receivers.',
  };
  return { targets: snapshot.key === `${settings.host}:${settings.port}` ? snapshot.targets : NO_TARGETS,
    diagnostics: snapshot.key === `${settings.host}:${settings.port}` ? snapshot.diagnostics : undefined, status, error };
}
