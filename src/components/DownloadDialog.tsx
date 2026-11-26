import { useState } from 'react';

interface DownloadDialogProps {
  busy: boolean;
  error?: string;
  onCancel: () => void;
  onDownload: (url: string) => void;
}

export function DownloadDialog({ busy, error, onCancel, onDownload }: DownloadDialogProps) {
  const [url, setUrl] = useState('');
  const valid = /^https?:\/\/.+/i.test(url.trim());

  return (
    <div className="dialog-backdrop">
      <form
        className="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) onDownload(url.trim());
        }}
      >
        <h2>Download sea chart</h2>
        <label htmlFor="chart-url">Chart file URL (a .kap file, or a .bsb file to get all its panels)</label>
        <input
          id="chart-url"
          type="url"
          autoFocus
          placeholder="https://example.com/charts/chart.kap"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={busy}
        />
        {error && <div className="dialog-error">{error}</div>}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!valid || busy}>
            {busy ? 'Downloading…' : 'Download'}
          </button>
        </div>
      </form>
    </div>
  );
}
