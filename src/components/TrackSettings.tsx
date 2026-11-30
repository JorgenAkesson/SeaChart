import { useRef, useState } from "react";

interface TrackSettingsProps {
  enabled: boolean;
  ready: boolean;
  count: number;
  error?: string;
  onChange: (enabled: boolean) => Promise<void>;
  onRemoveAll: () => Promise<void>;
}

export function TrackSettings({
  enabled,
  ready,
  count,
  error,
  onChange,
  onRemoveAll,
}: TrackSettingsProps) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string>();
  const writing = useRef(false);
  const save = async (action: () => Promise<void>) => {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setWriteError(undefined);
    try {
      await action();
      setConfirm(false);
    } catch (e) {
      setWriteError(
        `Cannot change movement tracks: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <label className="menu-item menu-debug-toggle">
        <input
          type="checkbox"
          checked={enabled}
          disabled={!ready || busy}
          onChange={(event) => {
            const checked = event.target.checked;
            void save(() => onChange(checked));
          }}
        />
        Record movement on map
      </label>
      {(error || writeError) && (
        <p className="menu-setting-error" role="alert">
          {error}
          {error && writeError && " "}
          {writeError}
        </p>
      )}
      <details className="menu-chart-list">
        <summary>Movement tracks ({count})</summary>
        <div className="track-settings">
          <p>
            Records device GPS and demo GPS while the app is open and visible,
            with a compatible chart shown. GPS is enabled by default and can be disabled in Settings. Blue lines are
            device tracks; orange dashed lines are demo tracks.
          </p>
          {!ready && !error && <p>Loading movement tracks...</p>}
          <button
            type="button"
            className="menu-item"
            disabled={!ready || busy || count === 0}
            onClick={() => setConfirm(true)}
          >
            Remove all tracks
          </button>
          {confirm && (
            <div role="group" aria-label="Remove all movement tracks">
              <p>
                Remove all saved tracks? This cannot be undone. If recording is
                enabled, the next position starts a new track.
              </p>
              <div className="dialog-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm(false)}
                >
                  Keep tracks
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void save(onRemoveAll);
                  }}
                >
                  Confirm remove all tracks
                </button>
              </div>
            </div>
          )}
        </div>
      </details>
    </>
  );
}
