import { isBsbCatalog, parseBsbCatalog, sameFileName, type BsbCatalog, type BsbPanel } from './bsb/bsbCatalog';
import { findKapDataMarker, isKapFile, normalizeKapBytes, readKapHeader } from './kap/kapDecoder';
import type { KapHeader } from './kap/kapHeader';

export type { KapHeader } from './kap/kapHeader';
export type { BsbCatalog, BsbPanel } from './bsb/bsbCatalog';

/** kap = BSB/KAP raster panel, bsb = .BSB chart catalog (lists the chart's KAP files). */
export type ChartFormat = 'kap' | 'bsb' | 'unknown';

export interface ChartFile {
  fileName: string;
  relativePath?: string;
  sizeBytes: number;
  format: ChartFormat;
  /** File-backed KAP data, or normalized bytes from older saved charts and in-memory callers. */
  data: Blob | Uint8Array;
  /** Stable identity for this chart's disposable rendered-tile cache. */
  cacheId?: string;
  kap?: KapHeader;
  /** For .BSB files: the parsed catalog. */
  bsb?: BsbCatalog;
  /** For KAP files loaded together with their .BSB: the chart catalog and this file's panel. */
  catalog?: { chart: BsbCatalog; panel: BsbPanel };
}

export const chartTitle = (chart: ChartFile) =>
  chart.kap?.name ?? chart.catalog?.panel.name ?? chart.bsb?.name ?? chart.fileName;

export function loadChartFile(fileName: string, raw: Uint8Array): ChartFile {
  if (isKapFile(raw)) {
    const data = normalizeKapBytes(raw);
    const kap = readKapHeader(data);
    if (kap) return { fileName, sizeBytes: raw.length, format: 'kap', data, kap };
  }
  if (isBsbCatalog(raw)) {
    return { fileName, sizeBytes: raw.length, format: 'bsb', data: raw, bsb: parseBsbCatalog(raw) };
  }
  return { fileName, sizeBytes: raw.length, format: 'unknown', data: raw };
}

export async function loadLocalChartFile(file: File, folderPath?: string): Promise<ChartFile> {
  const relativePath = folderPath || file.webkitRelativePath || undefined;
  let length = Math.min(file.size, 4096);
  let raw = new Uint8Array(await file.slice(0, length).arrayBuffer());
  if (isKapFile(raw)) {
    while (true) {
      const header = normalizeKapBytes(raw);
      if (findKapDataMarker(header) >= 0) {
        const kap = readKapHeader(header);
        if (kap) return { fileName: file.name, relativePath, sizeBytes: file.size, format: 'kap', data: file, kap, cacheId: crypto.randomUUID() };
        break;
      }
      if (length === file.size) break;
      length = Math.min(file.size, length * 2);
      raw = new Uint8Array(await file.slice(0, length).arrayBuffer());
    }
  } else {
    const catalogBytes = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    if (isBsbCatalog(catalogBytes)) {
      const catalog = new Uint8Array(await file.arrayBuffer());
      return { fileName: file.name, relativePath, sizeBytes: file.size, format: 'bsb', data: file, bsb: parseBsbCatalog(catalog) };
    }
  }
  return { fileName: file.name, relativePath, sizeBytes: file.size, format: 'unknown', data: file };
}

/**
 * Links .BSB catalogs to their KAP panels among `files` and `loaded` (charts that are already
 * shown). Returns the files without the catalogs (KAP panels get `catalog` set), the loaded
 * charts that got catalog info, and messages for catalogs with missing panels.
 */
export function matchCatalogs(
  files: ChartFile[],
  loaded: ChartFile[],
): { charts: ChartFile[]; updated: Map<ChartFile, ChartFile>; messages: string[] } {
  const catalogs = files.filter((f) => f.bsb);
  const charts = files.filter((f) => !f.bsb);
  const updated = new Map<ChartFile, ChartFile>();
  const messages: string[] = [];

  for (const file of catalogs) {
    const chart = file.bsb!;
    const missing: string[] = [];
    for (const panel of chart.panels) {
      const i = charts.findIndex((c) => c.format === 'kap' && sameFileName(c.fileName, panel.fileName));
      if (i >= 0) {
        charts[i] = { ...charts[i], catalog: { chart, panel } };
        continue;
      }
      const old = loaded.find((c) => sameFileName(c.fileName, panel.fileName));
      if (old) updated.set(old, { ...old, catalog: { chart, panel } });
      else missing.push(panel.fileName);
    }
    const title = chart.number ? `${chart.name ?? file.fileName} (${chart.number})` : (chart.name ?? file.fileName);
    if (!chart.panels.length) {
      messages.push(`${file.fileName} doesn't list any KAP files.`);
    } else if (missing.length) {
      messages.push(
        `Chart ${title}: missing ${missing.join(', ')}. Open the .BSB file together with its KAP files.`,
      );
    }
  }
  return { charts, updated, messages };
}
