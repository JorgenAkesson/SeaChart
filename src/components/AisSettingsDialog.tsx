import { useEffect, useRef, useState } from 'react';
import { isAisSettings, type AisDiagnostics, type AisSettings } from '../chart/ais';
import { OpenWatersAttribution } from './OpenWatersAttribution';

export function AisSettingsDialog({ settings, status, error, diagnostics, boatCount = 0, onCancel, onSave }: {
  settings: AisSettings;
  status: string;
  error?: string;
  diagnostics?: AisDiagnostics;
  boatCount?: number;
  onCancel: () => void;
  onSave: (settings: AisSettings) => void;
}) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [source, setSource] = useState(settings.source ?? 'tcp');
  const [host, setHost] = useState(settings.host);
  const [port, setPort] = useState(String(settings.port));
  const [saveError, setSaveError] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const updateDot = useRef<HTMLSpanElement>(null);
  const lastUpdate = useRef(diagnostics);
  useEffect(() => { form.current?.querySelector('input')?.focus(); }, []);
  useEffect(() => {
    if (lastUpdate.current === diagnostics) return;
    lastUpdate.current = diagnostics;
    if (!diagnostics || !updateDot.current) return;
    const animation = updateDot.current.animate([
      { backgroundColor: '#16834a', transform: 'scale(1.3)' },
      { backgroundColor: '#8799a8', transform: 'scale(1)' },
    ], { duration: 500 });
    return () => animation.cancel();
  }, [diagnostics]);
  const next = { enabled, source, host: source === 'tcp' ? host.trim() : settings.host,
    port: source === 'tcp' ? Number(port) : settings.port };
  const valid = (source === 'openwaters' || /^\d+$/.test(port)) && isAisSettings(next);
  return <div className="dialog-backdrop">
    <form ref={form} className="dialog zoom-visibility-dialog" role="dialog" aria-modal="true" aria-labelledby="ais-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
        if (event.key === 'Tab') {
          const controls = [...(form.current?.querySelectorAll<HTMLElement>('input, select, button:not(:disabled)') ?? [])];
          if (event.shiftKey && event.target === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
          else if (!event.shiftKey && event.target === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        try { onSave(next); }
        catch (e) { setSaveError(`Cannot save AIS settings: ${e instanceof Error ? e.message : String(e)}`); }
      }}>
      <h2 id="ais-title">AIS connection</h2>
      <label className="zoom-visibility-toggle"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> Enable AIS boats</label>
      <label>AIS source<select value={source} onChange={event => setSource(event.target.value === 'openwaters' ? 'openwaters' : 'tcp')}>
        <option value="tcp">Local receiver (TCP)</option>
        <option value="openwaters">Online AIS (OpenWaters)</option>
      </select></label>
      {source === 'tcp' ? <>
      <p>Protocol: TCP (receive-only NMEA 0183). Connect your device to the receiver's Wi-Fi in Android settings first.
        Quark-elec defaults are 192.168.1.100, port 2000. On a router network, use your receiver's assigned address.</p>
      <label>Host / IP address<input value={host} onChange={event => setHost(event.target.value)} autoCapitalize="none" autoCorrect="off" /></label>
      <label>Port<input type="number" min="1" max="65535" step="1" value={port} onChange={event => setPort(event.target.value)} /></label>
      </> : <p>Receive online AIS from OpenWaters using an Internet connection. No token is needed for anonymous personal,
        non-commercial use. The visible map area is sent to OpenWaters; coverage is limited to 100 square degrees
        around the map centre, or a smaller service limit. Local chart files, GPS fixes and NMEA data are not uploaded.
        Open a georeferenced WGS84 chart first. Positions update as live reports arrive, with a snapshot refresh
        every 10 seconds. Online coverage may be incomplete or delayed.</p>}
      <p role="status">{status}</p>
      <fieldset>
        <legend>AIS debug info</legend>
        <span className="chart-gps-indicator" title="Flashes on received AIS position updates">
          AIS updates <span ref={updateDot} className="chart-gps-dot" aria-hidden="true" />
        </span>
        <div>Boats with fresh positions: {boatCount}</div>
        <div>Snapshot refresh: {settings.source === 'openwaters' ? '10 s' : 'Not applicable (live TCP)'}</div>
        {diagnostics ? <>
          <div>Position updates received: {diagnostics.updates}</div>
          <div>Last received: {new Date(diagnostics.receivedAt).toLocaleTimeString()}</div>
          <div>Received interval: {diagnostics.intervalMs === undefined ? 'Waiting for another update' : `${(diagnostics.intervalMs / 1000).toFixed(1)} s`}</div>
          <div>Last position report: {new Date(diagnostics.reportAt).toLocaleString()}</div>
        </> : <div>Waiting for AIS position data</div>}
        <p>Shows the saved connection. Snapshot requests, duplicate or older online reports, and static vessel data do not flash the indicator.</p>
      </fieldset>
      <p>Connects while the app is visible and retries after interruptions. Boats disappear on disconnect or after 10 minutes
        without a position report. AIS may be incomplete or inaccurate; do not use SeaChart for navigation or collision avoidance.</p>
      {!valid && <p className="dialog-error" role="alert">Enter a host name or IPv4 address and a port from 1 to 65535.</p>}
      {(saveError || error) && <p className="dialog-error" role="alert">{saveError || error}</p>}
      {source === 'openwaters' && <OpenWatersAttribution />}
      <div className="dialog-actions"><button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary" disabled={!valid}>Save</button></div>
    </form>
  </div>;
}
