import { decodeKapTile, normalizeKapBytes, openKapRows, type KapRowReader, type KapTile } from './kapDecoder';

export interface DecodeRequest {
  chartId: string;
  data?: ArrayBuffer | Blob;
  level: number;
  tx: number;
  ty: number;
}

export type DecodeResponse =
  | { ok: true; tile: KapTile; decodeMs: number }
  | { ok: false; error: string };

let chartId: string | undefined;
let reader: KapRowReader | undefined;

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  try {
    const start = performance.now();
    const request = event.data;
    if (request.data) {
      const data = request.data instanceof Blob ? await request.data.arrayBuffer() : request.data;
      reader = openKapRows(normalizeKapBytes(new Uint8Array(data)));
      chartId = request.chartId;
    }
    if (!reader || chartId !== request.chartId) throw new Error('Chart source is unavailable for decoding.');
    const tile = decodeKapTile(reader, request.level, request.tx, request.ty);
    const response: DecodeResponse = { ok: true, tile, decodeMs: performance.now() - start };
    self.postMessage(response, { transfer: [tile.rgba.buffer] });
  } catch (e) {
    const response: DecodeResponse = { ok: false, error: e instanceof Error ? e.message : String(e) };
    self.postMessage(response);
  }
};
