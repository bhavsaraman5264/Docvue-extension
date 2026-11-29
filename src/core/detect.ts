import { extensionOf } from './format';

/** What a file really is. Decided from its bytes first, then its name, like the Android app. */
export type DocumentType =
  | 'pdf'
  | 'text'
  | 'csv'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'doc'
  | 'xls'
  | 'ppt'
  /** OLE2 container: old DOC/XLS/PPT or a password-protected DOCX/XLSX/PPTX. Looked inside later. */
  | 'ole'
  /** ZIP that is not an Office file we know from its name. Looked inside later. */
  | 'zip'
  | 'image'
  | 'empty'
  | 'unknown';

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
/** A PDF header may sit anywhere in the first 1024 bytes. */
const PDF_HEADER_WINDOW = 1024;

const IMAGE_MAGICS: number[][] = [
  [0xff, 0xd8, 0xff], // JPEG
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0x47, 0x49, 0x46, 0x38], // GIF
  [0x42, 0x4d], // BMP
];

function startsWith(head: Uint8Array, prefix: number[], at = 0): boolean {
  if (head.length < at + prefix.length) return false;
  return prefix.every((byte, index) => head[at + index] === byte);
}

function containsWithin(head: Uint8Array, needle: number[], window: number): boolean {
  const last = Math.min(head.length - needle.length, window - needle.length);
  for (let start = 0; start <= last; start++) if (startsWith(head, needle, start)) return true;
  return false;
}

/** NUL bytes never appear in text files, except UTF-16, which has its own BOM. */
function looksBinary(head: Uint8Array): boolean {
  const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
  return !utf16 && head.includes(0);
}

function isWebp(head: Uint8Array): boolean {
  return startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8);
}

/** Bytes win over the name: a `.csv` that is really a PDF opens as a PDF. */
export function detectType(head: Uint8Array, name = '', mime = ''): DocumentType {
  if (head.length === 0) return 'empty';
  const extension = extensionOf(name);
  if (containsWithin(head, PDF_MAGIC, PDF_HEADER_WINDOW)) return 'pdf';
  if (startsWith(head, OLE_MAGIC)) return 'ole';
  if (startsWith(head, ZIP_MAGIC)) return zipType(extension, mime);
  if (IMAGE_MAGICS.some((magic) => startsWith(head, magic)) || isWebp(head)) return 'image';
  if (looksBinary(head)) return 'unknown';
  if (extension === 'csv' || extension === 'tsv' || mime === 'text/csv' || mime === 'text/tab-separated-values') return 'csv';
  return 'text';
}

function zipType(extension: string, mime: string): DocumentType {
  if (extension === 'docx' || extension === 'docm' || mime.includes('wordprocessingml')) return 'docx';
  if (extension === 'xlsx' || extension === 'xlsm' || mime.includes('spreadsheetml')) return 'xlsx';
  if (extension === 'pptx' || extension === 'ppsx' || mime.includes('presentationml')) return 'pptx';
  return 'zip';
}

/** Office ZIP with no useful name or MIME: the folder inside tells the type. */
export function typeFromZipEntries(names: Iterable<string>): DocumentType {
  for (const name of names) {
    if (name.startsWith('word/')) return 'docx';
    if (name.startsWith('xl/')) return 'xlsx';
    if (name.startsWith('ppt/')) return 'pptx';
  }
  return 'unknown';
}

/** Short colored label used in lists, same as the app: PDF, DOC, XLS, PPT, TXT, CSV, JPG. */
export function typeLabel(type: DocumentType): string {
  switch (type) {
    case 'pdf':
      return 'PDF';
    case 'docx':
    case 'doc':
      return 'DOC';
    case 'xlsx':
    case 'xls':
      return 'XLS';
    case 'pptx':
    case 'ppt':
      return 'PPT';
    case 'csv':
      return 'CSV';
    case 'text':
      return 'TXT';
    case 'image':
      return 'JPG';
    default:
      return 'FILE';
  }
}

/** Guess from the name only, for links we have not downloaded yet. */
export function labelFromName(name: string): string {
  const extension = extensionOf(name);
  if (extension === 'pdf') return 'PDF';
  if (['doc', 'docx', 'docm', 'rtf'].includes(extension)) return 'DOC';
  if (['xls', 'xlsx', 'xlsm'].includes(extension)) return 'XLS';
  if (['ppt', 'pptx', 'ppsx'].includes(extension)) return 'PPT';
  if (['csv', 'tsv'].includes(extension)) return 'CSV';
  if (['txt', 'log', 'md', 'json', 'xml'].includes(extension)) return 'TXT';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].includes(extension)) return 'JPG';
  return 'FILE';
}

export const OPENABLE_ACCEPT =
  '.pdf,.doc,.docx,.docm,.xls,.xlsx,.xlsm,.csv,.tsv,.ppt,.pptx,.ppsx,.txt,.log,.md,.json,.xml,application/pdf,text/*';
