import { encodeKap, type ChartCorners } from './kapEncoder';

export interface EncodeRequest {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
  corners: ChartCorners;
}

export type EncodeResponse = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; error: string };

self.onmessage = (event: MessageEvent<EncodeRequest>) => {
  try {
    const { width, height, rgba, corners } = event.data;
    const bytes = encodeKap(width, height, rgba, corners);
    const response: EncodeResponse = { ok: true, bytes };
    self.postMessage(response, { transfer: [bytes.buffer] });
  } catch (e) {
    const response: EncodeResponse = { ok: false, error: e instanceof Error ? e.message : String(e) };
    self.postMessage(response);
  }
};
