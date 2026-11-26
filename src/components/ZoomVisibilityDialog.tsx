import { useState } from 'react';
import { isZoomVisibilitySettings, type ZoomVisibilitySettings } from '../chart/zoomVisibility';

interface ZoomVisibilityDialogProps {
  settings: ZoomVisibilitySettings;
  onCancel: () => void;
  onSave: (settings: ZoomVisibilitySettings) => Promise<void>;
}

export function ZoomVisibilityDialog({ settings, onCancel, onSave }: ZoomVisibilityDialogProps) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [oneAlways, setOneAlways] = useState(settings.oneCharacterMaxNm === null);
  const [one, setOne] = useState(settings.oneCharacterMaxNm === null ? '' : String(settings.oneCharacterMaxNm));
  const [two, setTwo] = useState(String(settings.twoCharactersMaxNm));
  const [three, setThree] = useState(String(settings.threeCharactersMaxNm));
  const [four, setFour] = useState(String(settings.fourCharactersMaxNm));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const proposed = {
    enabled, oneCharacterMaxNm: oneAlways ? null : Number(one),
    twoCharactersMaxNm: Number(two), threeCharactersMaxNm: Number(three), fourCharactersMaxNm: Number(four),
  };
  const valid = (oneAlways || one.trim() !== '') && isZoomVisibilitySettings(proposed);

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
        <p>Counts only the prefix before the first blank in CHT/NA (for example, SE12 Varberg uses SE12: 4 characters). Letters and digits both count; the name, NU and filename are ignored. Open the BSB catalog with its KAP panels. Charts without a 1–4 character prefix followed by a name stay hidden while these rules are enabled. Manually hidden charts stay hidden.</p>
        <label>
          1-character maximum vertical span (NM)
          <input type="number" min="0" step="any" required={!oneAlways} value={one} onChange={(event) => setOne(event.target.value)} disabled={busy || oneAlways} />
        </label>
        <label className="zoom-visibility-toggle">
          <input type="checkbox" checked={oneAlways} onChange={(event) => setOneAlways(event.target.checked)} disabled={busy} />
          Always allow 1-character charts
        </label>
        <label>
          2-character maximum vertical span (NM)
          <input type="number" min="0" step="any" required value={two} onChange={(event) => setTwo(event.target.value)} disabled={busy} />
        </label>
        <label>
          3-character maximum vertical span (NM)
          <input type="number" min="0" step="any" required value={three} onChange={(event) => setThree(event.target.value)} disabled={busy} />
        </label>
        <label>
          4-character maximum vertical span (NM)
          <input type="number" min="0" step="any" required value={four} onChange={(event) => setFour(event.target.value)} disabled={busy} />
        </label>
        <p>Charts appear when the top-to-bottom map distance is at or below their limit. Smaller NM spans mean closer zoom. The distance follows latitude and screen height, not the × multiplier. Without georeferencing, only the always-allowed group can be shown.</p>
        {!valid && <div className="dialog-error" role="alert">Enter positive NM limits in strictly decreasing order. The 1-character group can be always allowed.</div>}
        {error && <div className="dialog-error" role="alert">{error}</div>}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={!valid || busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
