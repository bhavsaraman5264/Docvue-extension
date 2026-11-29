/// <reference lib="webworker" />
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { decodeText } from '../viewers/textDecode';
import { sniffDelimiter } from './csv';

/**
 * Reads spreadsheets off the main thread, so a 100,000-row file never freezes the page.
 * Every cell comes back as the text Excel would show (dates, money, percent formatted).
 */
export interface SheetRequest {
  bytes: Uint8Array;
  kind: 'xlsx' | 'xls' | 'csv';
  password?: string;
}

export interface SheetData {
  name: string;
  rows: string[][];
  columns: number;
}

export type SheetResponse = { ok: true; sheets: SheetData[] } | { ok: false; error: 'password' | 'wrong-password' | 'corrupt' | 'empty' };

function readWorkbook(request: SheetRequest): XLSX.WorkBook {
  if (request.kind === 'csv') {
    const text = decodeText(request.bytes);
    return XLSX.read(text, { type: 'string', FS: sniffDelimiter(text.slice(0, 20_000)), raw: false, dense: true, cellDates: true });
  }
  return XLSX.read(request.bytes, { type: 'array', dense: true, cellDates: true, cellStyles: false, password: request.password });
}

const MAIN = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/**
 * Some programs write XLSX files without listing the sheets in [Content_Types].xml. Excel and the
 * Android app open them anyway; SheetJS then sees sheet names but no sheets. The list is rebuilt.
 */
async function repairContentTypes(bytes: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const path = '[Content_Types].xml';
  let types = (await zip.file(path)?.async('text')) ?? '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>';
  const parts: Record<string, string> = {};
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) parts[name] = `${MAIN}.worksheet+xml`;
    else if (name === 'xl/workbook.xml') parts[name] = `${MAIN}.sheet.main+xml`;
    else if (name === 'xl/sharedStrings.xml') parts[name] = `${MAIN}.sharedStrings+xml`;
    else if (name === 'xl/styles.xml') parts[name] = `${MAIN}.styles+xml`;
  }
  const extra = Object.entries(parts)
    .filter(([name]) => !types.includes(`/${name}"`))
    .map(([name, type]) => `<Override PartName="/${name}" ContentType="${type}"/>`)
    .join('');
  if (!types.includes('Extension="rels"')) types = types.replace('</Types>', '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>');
  if (!types.includes('Extension="xml"')) types = types.replace('</Types>', '<Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file(path, types.replace('</Types>', `${extra}</Types>`));
  return zip.generateAsync({ type: 'uint8array' });
}

self.onmessage = async (event: MessageEvent<SheetRequest>) => {
  let response: SheetResponse;
  try {
    let book = readWorkbook(event.data);
    if (event.data.kind === 'xlsx' && book.SheetNames.some((name) => !book.Sheets[name])) {
      book = readWorkbook({ ...event.data, bytes: await repairContentTypes(event.data.bytes) });
    }
    const sheets = book.SheetNames.map((name) => {
      const sheet = book.Sheets[name];
      const rows = sheet ? (XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true }) as string[][]) : [];
      // Trailing empty rows add nothing but scrolling.
      while (rows.length && rows[rows.length - 1]!.every((cell) => cell === '')) rows.pop();
      const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
      return { name, rows, columns };
    });
    response = { ok: true, sheets };
  } catch (error) {
    const message = String((error as Error)?.message ?? error).toLowerCase();
    if (message.includes('password')) response = { ok: false, error: event.data.password ? 'wrong-password' : 'password' };
    else response = { ok: false, error: 'corrupt' };
  }
  self.postMessage(response);
};
