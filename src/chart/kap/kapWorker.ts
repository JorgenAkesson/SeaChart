import { buildOverviews, decodeKap, type KapRaster, type RgbaLevel } from './kapDecoder';

export interface DecodeRequest {
  data: ArrayBuffer;
}

export type DecodeResponse =
  | { ok: true; raster: KapRaster; overviews: RgbaLevel[]; decodeMs: number }
  | { ok: false; error: string };

self.onmessage = (event: MessageEvent<DecodeRequest>) => {
  try {
    const start = performance.now();
    const raster = decodeKap(new Uint8Array(event.data.data));
    const overviews = buildOverviews(raster);
    const response: DecodeResponse = { ok: true, raster, overviews, decodeMs: performance.now() - start };
    const transfer = [raster.indices.buffer, raster.palette.buffer, ...overviews.map((l) => l.rgba.buffer)];
    self.postMessage(response, { transfer });
  } catch (e) {
    const response: DecodeResponse = { ok: false, error: e instanceof Error ? e.message : String(e) };
    self.postMessage(response);
  }
};
