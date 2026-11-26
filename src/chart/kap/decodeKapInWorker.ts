import type { KapRaster, RgbaLevel } from './kapDecoder';
import type { DecodeResponse } from './kapWorker';

export interface DecodedKap {
  raster: KapRaster;
  overviews: RgbaLevel[];
  decodeMs: number;
}

/** Decodes a KAP file on a background thread. Abort the signal to cancel. */
export function decodeKapInWorker(data: Uint8Array, signal?: AbortSignal): Promise<DecodedKap> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./kapWorker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      finish();
      reject(new DOMException('Decoding cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort);

    worker.onmessage = (event: MessageEvent<DecodeResponse>) => {
      finish();
      const res = event.data;
      if (res.ok) resolve({ raster: res.raster, overviews: res.overviews, decodeMs: res.decodeMs });
      else reject(new Error(res.error));
    };
    worker.onerror = (event) => {
      finish();
      reject(new Error(event.message || 'Chart decoder crashed.'));
    };

    // Copy so the caller's buffer stays usable (the copy is transferred, not cloned).
    const copy = data.slice().buffer;
    worker.postMessage({ data: copy }, [copy]);
  });
}
