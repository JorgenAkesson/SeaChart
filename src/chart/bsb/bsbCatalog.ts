import { parseHeaderRecords, recordField, valueField } from '../kap/kapHeader';

/** One raster panel of a BSB chart (the main chart or an inset), stored in its own KAP file. */
export interface BsbPanel {
  /** Panel number from the Kxx/ record (1 = K01). */
  index: number;
  name?: string;
  /** e.g. BASE or INSET. */
  type?: string;
  /** KAP file name, e.g. 12221_1.KAP. */
  fileName: string;
}

/**
 * A .BSB file: the text catalog of a BSB chart. It holds chart-level information
 * (name, number, edition, notices to mariners) and lists the KAP files with the chart's panels.
 */
export interface BsbCatalog {
  name?: string;
  number?: string;
  /** Chart classification from CHF/, e.g. COASTAL or HARBOR. */
  classification?: string;
  /** Edition, e.g. "70 (11/22/2006)". */
  edition?: string;
  /** Latest Notice to Mariners applied, e.g. "70.00 (08/06/2011)". */
  noticeToMariners?: string;
  panels: BsbPanel[];
}

const PANEL_LINE = /(^|[\r\n])K\d\d\/[^\r\n]*FN=/i;

/** Whether the bytes look like a .BSB catalog (text with Kxx/...FN= panel records). */
export function isBsbCatalog(data: Uint8Array): boolean {
  return PANEL_LINE.test(new TextDecoder('latin1').decode(data.subarray(0, 256 * 1024)));
}

const withDate = (value?: string, date?: string) => (value && date ? `${value} (${date})` : (value ?? date));

export function parseBsbCatalog(data: Uint8Array): BsbCatalog {
  // Some files end with a DOS end-of-file character.
  let text = new TextDecoder('latin1').decode(data);
  const eof = text.indexOf('\x1a');
  if (eof >= 0) text = text.slice(0, eof);
  const records = parseHeaderRecords(text);
  const field = (record: string, key: string) => recordField(records, record, key);

  const panels: BsbPanel[] = [];
  for (const [key, values] of Object.entries(records)) {
    const m = key.match(/^K(\d\d)$/);
    if (!m) continue;
    for (const value of values) {
      const fileName = valueField(value, 'FN');
      if (fileName) {
        panels.push({ index: Number(m[1]), name: valueField(value, 'NA'), type: valueField(value, 'TY'), fileName });
      }
    }
  }
  panels.sort((a, b) => a.index - b.index);

  return {
    name: field('CHT', 'NA'),
    number: field('CHT', 'NU'),
    classification: records['CHF']?.[0],
    edition: withDate(field('CED', 'SE'), field('CED', 'ED')),
    noticeToMariners: withDate(field('NTM', 'NE'), field('NTM', 'ND')),
    panels,
  };
}

/** Case-insensitive file name comparison, ignoring any directory part. */
export function sameFileName(a: string, b: string): boolean {
  const base = (s: string) => s.split(/[\\/]/).pop()!.toLowerCase();
  return base(a) === base(b);
}
