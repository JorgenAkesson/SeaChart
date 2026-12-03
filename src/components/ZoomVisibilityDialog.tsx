import { useState } from 'react';
import { isZoomVisibilitySettings, type ZoomVisibilitySettings } from '../chart/zoomVisibility';

interface ZoomVisibilityDialogProps {
  settings: ZoomVisibilitySettings;
  onCancel: () => void;
  onSave: (settings: ZoomVisibilitySettings) => Promise<void>;
}

export function ZoomVisibilityDialog({ settings, onCancel, onSave }: ZoomVisibilityDialogProps) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [overview, setOverview] = useState(String(settings.overviewScale));
  const [coastal, setCoastal] = useState(String(settings.coastalScale));
  const [detail, setDetail] = useState(String(settings.detailScale));
  const [coastalNm, setCoastalNm] = useState(String(settings.coastalMaxNm));
  const [detailNm, setDetailNm] = useState(String(settings.detailMaxNm));
  const [harbourNm, setHarbourNm] = useState(String(settings.harbourMaxNm));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const proposed = {
    enabled, overviewScale: Number(overview), coastalScale: Number(coastal), detailScale: Number(detail),
    coastalMaxNm: Number(coastalNm), detailMaxNm: Number(detailNm), harbourMaxNm: Number(harbourNm),
  };
  const valid = [overview, coastal, detail, coastalNm, detailNm, harbourNm].every(value => value.trim() !== '') &&
    isZoomVisibilitySettings(proposed);

  return (
    <div className="dialog-backdrop">
      <form className="dialog zoom-visibility-dialog" role="dialog" aria-modal="true" aria-labelledby="zoom-visibility-title"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!valid || busy) return;
          setBusy(true);
          setError(undefined);
          try {
            await onSave(proposed);
          } catch (e) {
            setError(`Cannot save zoom visibility settings: ${e instanceof Error ? e.message : String(e)}`);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 id="zoom-visibility-title">Chart visibility by zoom</h2>
        <label className="zoom-visibility-toggle">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} disabled={busy} />
          Enable automatic chart visibility
        </label>
        <p>Uses each KAP chart's KNP/SC scale denominator, not its name. Charts without a valid scale
          are shown at every zoom and flagged in the chart list. Manually disabled charts remain hidden.</p>
        <label>Overview: scale denominator at least
          <input type="number" min="1" step="any" value={overview} onChange={event => setOverview(event.target.value)} disabled={busy} />
        </label>
        <p>Overview charts are always allowed.</p>
        <label>Coastal: scale denominator at least
          <input type="number" min="1" step="any" value={coastal} onChange={event => setCoastal(event.target.value)} disabled={busy} />
        </label>
        <label>Coastal maximum vertical span (NM)
          <input type="number" min="0" step="any" value={coastalNm} onChange={event => setCoastalNm(event.target.value)} disabled={busy} />
        </label>
        <label>Detail: scale denominator at least
          <input type="number" min="1" step="any" value={detail} onChange={event => setDetail(event.target.value)} disabled={busy} />
        </label>
        <label>Detail maximum vertical span (NM)
          <input type="number" min="0" step="any" value={detailNm} onChange={event => setDetailNm(event.target.value)} disabled={busy} />
        </label>
        <label>Smaller denominators: maximum vertical span (NM)
          <input type="number" min="0" step="any" value={harbourNm} onChange={event => setHarbourNm(event.target.value)} disabled={busy} />
        </label>
        <p>Charts appear when the top-to-bottom map distance is at or below their band's limit.
          Where qualifying chart outlines leave gaps, the least-detailed enabled charts fill them first.
          Without a georeferenced view, only overview charts and charts without a valid scale qualify,
          unless the fallback is needed.</p>
        {!valid && <div className="dialog-error" role="alert">Enter positive, strictly decreasing scale thresholds and NM limits.</div>}
        {error && <div className="dialog-error" role="alert">{error}</div>}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={!valid || busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
