import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { chartCornersFromLeft, type ChartCorners } from '../chart/kap/kapEncoder';
import type { EncodeRequest, EncodeResponse } from '../chart/kap/kapEncoderWorker';

type Crop = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

function encodeChart(pixels: ImageData, corners: ChartCorners, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../chart/kap/kapEncoderWorker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => { worker.terminate(); signal.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(new DOMException('Conversion cancelled.', 'AbortError')); };
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<EncodeResponse>) => {
      cleanup();
      if (event.data.ok) resolve(event.data.bytes);
      else reject(new Error(event.data.error));
    };
    worker.onerror = (event) => { cleanup(); reject(new Error(`Chart converter failed: ${event.message}`)); };
    worker.onmessageerror = () => { cleanup(); reject(new Error('Cannot read the chart converter result.')); };
    const request: EncodeRequest = { width: pixels.width, height: pixels.height, rgba: pixels.data, corners };
    try { worker.postMessage(request, [pixels.data.buffer]); }
    catch (e) { cleanup(); reject(e); }
  });
}

declare global {
  interface Window {
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<FileSystemFileHandle>;
  }
}

export function ImageChartDialog({ onClose }: { onClose: () => void }) {
  const [image, setImage] = useState<{ url: string; width: number; height: number }>();
  const [crop, setCrop] = useState<Crop>();
  const [coordinates, setCoordinates] = useState({ topLat: '', topLon: '', bottomLat: '', bottomLon: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLImageElement>(null);
  const startRef = useRef<Point>(null);
  const mountedRef = useRef(true);
  const closeRef = useRef<HTMLButtonElement>(null);
  const encodingRef = useRef<AbortController>(null);

  useEffect(() => {
    mountedRef.current = true;
    closeRef.current?.focus();
    return () => { mountedRef.current = false; encodingRef.current?.abort(); };
  }, []);

  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);

  const openImage = async (file: File) => {
    setError(undefined);
    setStatus(undefined);
    setImage(undefined);
    setCrop(undefined);
    setCoordinates({ topLat: '', topLon: '', bottomLat: '', bottomLon: '' });
    setBusy(true);
    let url: string | undefined;
    try {
      url = URL.createObjectURL(file);
      const source = new Image();
      source.src = url;
      await source.decode();
      if (!mountedRef.current) return;
      if (!source.naturalWidth || !source.naturalHeight) throw new Error('The image has no valid dimensions.');
      const canvas = canvasRef.current;
      if (!canvas) throw new Error('Image canvas is unavailable.');
      canvas.width = source.naturalWidth;
      canvas.height = source.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Cannot read the image.');
      context.drawImage(source, 0, 0);
      setImage({ url, width: canvas.width, height: canvas.height });
      url = undefined;
      setStatus('Image ready. Drag over the map to select the chart area.');
    } catch (e) {
      if (mountedRef.current) setError(`Cannot open image: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (mountedRef.current) setBusy(false);
    }
  };

  const imagePoint = (event: PointerEvent<HTMLDivElement>): Point => {
    const rect = previewRef.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(image!.width, Math.round((event.clientX - rect.left) * image!.width / rect.width))),
      y: Math.max(0, Math.min(image!.height, Math.round((event.clientY - rect.top) * image!.height / rect.height))),
    };
  };
  const updateSelection = (point: Point) => {
    const start = startRef.current;
    if (!start) return;
    setCrop({ x: Math.min(start.x, point.x), y: Math.min(start.y, point.y),
      width: Math.abs(start.x - point.x), height: Math.abs(start.y - point.y) });
  };

  const save = async () => {
    setError(undefined);
    setStatus(undefined);
    setBusy(true);
    try {
      const canvas = canvasRef.current;
      if (!canvas || !image || !crop || ![crop.x, crop.y, crop.width, crop.height].every(Number.isInteger) ||
        crop.x < 0 || crop.y < 0 || crop.width < 2 || crop.height < 2 ||
        crop.x + crop.width > image.width || crop.y + crop.height > image.height) {
        throw new Error('Select a crop within the image, at least 2 by 2 pixels.');
      }
      if (Object.values(coordinates).some((value) => !value.trim())) throw new Error('Enter latitude and longitude for both left corners.');
      const corners = chartCornersFromLeft(crop.width, crop.height,
        { lat: Number(coordinates.topLat), lon: Number(coordinates.topLon) },
        { lat: Number(coordinates.bottomLat), lon: Number(coordinates.bottomLon) });
      const handle = window.showSaveFilePicker ? await window.showSaveFilePicker({
        suggestedName: 'converted-chart.kap',
        types: [{ description: 'BSB chart', accept: { 'application/octet-stream': ['.kap'] } }],
      }) : undefined;
      if (!mountedRef.current) return;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Cannot read the image.');
      setStatus('Converting image…');
      const pixels = context.getImageData(crop.x, crop.y, crop.width, crop.height);
      const controller = new AbortController();
      encodingRef.current = controller;
      const bytes = await encodeChart(pixels, corners, controller.signal);
      encodingRef.current = null;
      if (!mountedRef.current) return;
      if (handle) {
        const writable = await handle.createWritable();
        try {
          await writable.write(bytes);
          await writable.close();
        } catch (e) {
          try { await writable.abort(); }
          catch (abortError) { throw new AggregateError([e, abortError], 'Chart write and cleanup both failed.'); }
          throw e;
        }
        if (mountedRef.current) setStatus('Chart saved.');
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'converted-chart.kap';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setStatus('Download requested. Check your browser downloads to confirm the file was saved.');
      }
    } catch (e) {
      if (mountedRef.current) setError(`Cannot save chart: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      encodingRef.current = null;
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop">
      <section className="dialog image-chart-dialog" role="dialog" aria-modal="true"
        aria-labelledby="image-chart-title" onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onClose(); }
          else if (event.key === 'Tab') {
            const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not([hidden]):not(:disabled)')];
            if (event.shiftKey && event.target === controls[0]) {
              event.preventDefault();
              controls.at(-1)?.focus();
            } else if (!event.shiftKey && event.target === controls.at(-1)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}>
        <div className="image-chart-header">
          <h2 id="image-chart-title">Convert image to chart</h2>
          <button type="button" ref={closeRef} onClick={onClose}>Close</button>
        </div>
        <p>Use only images you have permission to convert. The map must be north-up. Not for navigation.</p>
        <p>The selected area keeps its full resolution. KAP supports at most 127 colours; transparent pixels are blended with white.</p>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void openImage(file);
        }} />
        <div className="dialog-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => fileRef.current?.click()}>
            Open image…
          </button>
        </div>
        <canvas ref={canvasRef} hidden />
        {image && <>
          <p>Drag to select the map area, or use the full image and adjust its pixel bounds. Avoid controls and overlays.</p>
          <div className="image-chart-preview" style={{ width: `min(100%, ${45 * image.width / image.height}vh)` }} onPointerDown={(event) => {
            if (busy) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            startRef.current = imagePoint(event);
            updateSelection(startRef.current);
          }} onPointerMove={(event) => {
            if (startRef.current) updateSelection(imagePoint(event));
          }} onPointerUp={(event) => {
            updateSelection(imagePoint(event));
            startRef.current = null;
          }} onPointerCancel={() => { startRef.current = null; }}>
            <img ref={previewRef} src={image.url} alt="Selected image; drag to select the chart crop" draggable={false} />
            {crop && <div className="image-chart-selection" style={{
              left: `${crop.x / image.width * 100}%`, top: `${crop.y / image.height * 100}%`,
              width: `${crop.width / image.width * 100}%`, height: `${crop.height / image.height * 100}%`,
            }} />}
          </div>
          <button type="button" disabled={busy} onClick={() => setCrop({ x: 0, y: 0, width: image.width, height: image.height })}>Use full image</button>
          {crop && <div className="image-chart-fields">
            {(['x', 'y', 'width', 'height'] as const).map((field) => <label key={field}>
              Crop {field} (pixels)
              <input type="number" step="1" disabled={busy} value={Number.isNaN(crop[field]) ? '' : crop[field]} onChange={(event) =>
                setCrop({ ...crop, [field]: event.target.value === '' ? NaN : Number(event.target.value) })} />
            </label>)}
          </div>}
          <p>Enter WGS84 decimal-degree coordinates at the top-left and bottom-left corners of the crop. Longitudes must match. The remaining corners are calculated assuming a north-up Mercator map with square pixels and no tilt.</p>
          <div className="image-chart-fields">
            {([
              ['topLat', 'Top-left latitude'], ['topLon', 'Top-left longitude'],
              ['bottomLat', 'Bottom-left latitude'], ['bottomLon', 'Bottom-left longitude'],
            ] as const).map(([field, label]) => <label key={field}>
              {label}
              <input type="number" step="any" disabled={busy} value={coordinates[field]} onChange={(event) =>
                setCoordinates({ ...coordinates, [field]: event.target.value })} />
            </label>)}
          </div>
          <div className="dialog-actions"><button type="button" className="primary" disabled={busy} onClick={() => void save()}>Save KAP</button></div>
        </>}
        {error && <p className="dialog-error" role="alert">{error}</p>}
        {status && <p role="status">{status}</p>}
      </section>
    </div>
  );
}
