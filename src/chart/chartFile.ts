import { isBsbCatalog, parseBsbCatalog, sameFileName, type BsbCatalog, type BsbPanel } from './bsb/bsbCatalog';
import { isKapFile, normalizeKapBytes, readKapHeader } from './kap/kapDecoder';
import { recordField, type KapHeader } from './kap/kapHeader';

export type { KapHeader } from './kap/kapHeader';
export type { BsbCatalog, BsbPanel } from './bsb/bsbCatalog';

/** kap = BSB/KAP raster panel, bsb = .BSB chart catalog (lists the chart's KAP files). */
export type ChartFormat = 'kap' | 'bsb' | 'unknown';

export interface ChartFile {
  fileName: string;
  sizeBytes: number;
  format: ChartFormat;
  /** File contents; for KAP files with NO1 obfuscation this is the de-obfuscated data. */
  data: Uint8Array;
  kap?: KapHeader;
  /** For .BSB files: the parsed catalog. */
  bsb?: BsbCatalog;
  /** For KAP files loaded together with their .BSB: the chart catalog and this file's panel. */
  catalog?: { chart: BsbCatalog; panel: BsbPanel };
}

export const chartTitle = (chart: ChartFile) =>
  chart.kap?.name ?? chart.catalog?.panel.name ?? chart.bsb?.name ?? chart.fileName;

export function chartDetailCode(chart: ChartFile): string | undefined {
  const name = chart.catalog?.chart.name ?? chart.bsb?.name ?? recordField(chart.kap?.records ?? {}, 'CHT', 'NA');
  return name?.trim().match(/^(\S+)\s+\S/)?.[1];
}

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

async function fetchChartFile(url: string): Promise<ChartFile> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  const fileName = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'chart');
  return loadChartFile(fileName, data);
}

/**
 * Downloads a chart file. For a .BSB catalog, the KAP panels it lists are downloaded from the
 * same location too (file name case varies between servers, so a few spellings are tried).
 * Panels that can't be downloaded are left out; `matchCatalogs` reports them as missing.
 */
export async function downloadChartFiles(url: string): Promise<ChartFile[]> {
  const first = await fetchChartFile(url);
  if (!first.bsb) return [first];
  const panels = await Promise.all(
    first.bsb.panels.map(async (panel) => {
      const name = panel.fileName.split(/[\\/]/).pop()!;
      const variants = [...new Set([name, name.toUpperCase(), name.toLowerCase()])];
      for (const variant of variants) {
        try {
          const file = await fetchChartFile(new URL(encodeURIComponent(variant), url).href);
          if (file.format === 'kap') return { ...file, fileName: name };
        } catch {
          // Try the next spelling.
        }
      }
      return undefined;
    }),
  );
  return [first, ...panels.filter((p) => p !== undefined)];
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
