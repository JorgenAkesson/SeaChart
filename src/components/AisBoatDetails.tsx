import { useEffect, useState } from 'react';
import type { AisTarget } from '../chart/ais';
import { loadOpenWatersVesselDetails, type AisVesselDetails } from '../chart/openWaters';

export function AisBoatDetails({ target, online, onClose }: {
  target: AisTarget;
  online: boolean;
  onClose: () => void;
}) {
  const [lookup, setLookup] = useState<{ mmsi: string; details?: AisVesselDetails; error?: string }>();
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    void loadOpenWatersVesselDetails(target.mmsi, controller.signal).then(
      details => { if (!controller.signal.aborted) setLookup({ mmsi: target.mmsi, details }); },
      error => {
        if (!controller.signal.aborted) setLookup({ mmsi: target.mmsi,
          error: `Cannot load vessel details: ${error instanceof Error ? error.message : String(error)}` });
      },
    );
    return () => controller.abort();
  }, [online, target.mmsi]);
  const current = online && lookup?.mmsi === target.mmsi ? lookup : undefined;
  const name = current?.details?.name ?? target.name;
  const callSign = current?.details?.callSign ?? target.callSign;
  const flag = current?.details?.flag ?? target.flag;
  const length = current?.details?.lengthMeters ?? target.lengthMeters;
  const beam = current?.details?.beamMeters ?? target.beamMeters;
  return <section className="ais-target-card" aria-label="AIS boat details">
    <button type="button" aria-label="Close AIS boat details" onClick={onClose}>Close</button>
    <strong>{name ?? target.mmsi}</strong>
    <div>Name: {name ?? 'Unavailable'}</div>
    <div>MMSI: {target.mmsi}</div>
    <div>Call sign: {callSign ?? 'Unavailable'}</div>
    <div>Flag: {flag ? `${new Intl.DisplayNames(['en'], { type: 'region' }).of(flag)} (${flag})` : 'Unavailable'}</div>
    <div>AIS dimensions: {length === undefined ? 'Length unavailable' : `${length} m long`} × {beam === undefined ? 'Width unavailable' : `${beam} m wide`}</div>
    <div>Speed: {target.speedKnots === undefined ? 'Unavailable' : `${target.speedKnots.toFixed(1)} kn`}</div>
    <div>Course: {target.course === undefined ? 'Unavailable' : `${target.course.toFixed(1)}° true`}</div>
    <div>Last position: {target.positionAt === undefined ? 'Unavailable' : new Date(target.positionAt).toLocaleTimeString()}</div>
    {online && !current && <div role="status">Loading vessel details…</div>}
    {current?.error && <div role="alert">{current.error}</div>}
  </section>;
}
