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

/* ---------- Kinds of file ---------- */

/** The short colored labels in lists, the same as the app. Anything else is "FILE". */
export type FileLabel = 'PDF' | 'DOC' | 'XLS' | 'PPT' | 'CSV' | 'TXT' | 'JPG';

export interface FileKind {
  label: FileLabel;
  /** What `detectType` can say about this kind's bytes. */
  types: readonly DocumentType[];
  /**
   * Name endings. The first ones line up with `types`: that is the ending given to a file of that
   * type whose name doesn't say what it is ("download" that is really a .docx).
   */
  extensions: readonly string[];
  /** Server and file picker types, besides the endings. */
  mimes: readonly string[];
}

/**
 * Every kind of file Docvue knows, in one place. Labels, guesses from a name, file pickers, what
 * each tool takes, the right-click menu and the names of downloaded files are all read from here,
 * so supporting a new kind of file starts and mostly ends with one line in this table.
 */
export const FILE_KINDS: readonly FileKind[] = [
  { label: 'PDF', types: ['pdf'], extensions: ['pdf'], mimes: ['application/pdf'] },
  { label: 'DOC', types: ['docx', 'doc'], extensions: ['docx', 'doc', 'docm'], mimes: [] },
  { label: 'XLS', types: ['xlsx', 'xls'], extensions: ['xlsx', 'xls', 'xlsm'], mimes: [] },
  { label: 'PPT', types: ['pptx', 'ppt'], extensions: ['pptx', 'ppt', 'ppsx'], mimes: [] },
  { label: 'CSV', types: ['csv'], extensions: ['csv', 'tsv'], mimes: ['text/csv', 'text/tab-separated-values'] },
  { label: 'TXT', types: ['text'], extensions: ['txt', 'text', 'log', 'md', 'json', 'xml'], mimes: ['text/plain'] },
  { label: 'JPG', types: ['image'], extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'], mimes: ['image/*'] },
];

const KIND_BY_LABEL = new Map(FILE_KINDS.map((kind) => [kind.label, kind]));
const KIND_BY_EXTENSION = new Map(FILE_KINDS.flatMap((kind) => kind.extensions.map((extension) => [extension, kind] as const)));
const KIND_BY_TYPE = new Map(FILE_KINDS.flatMap((kind) => kind.types.map((type) => [type, kind] as const)));

export function fileKind(label: FileLabel): FileKind {
  return KIND_BY_LABEL.get(label)!;
}

/** For a file picker: every ending and type of these kinds. */
export function acceptFor(labels: readonly FileLabel[]): string {
  const kinds = labels.map(fileKind);
  return [...kinds.flatMap((kind) => kind.extensions.map((extension) => `.${extension}`)), ...kinds.flatMap((kind) => kind.mimes)].join(',');
}

/* ---------- What a file is ---------- */

/** Office files are ZIPs. Without the right name, the server's type can still tell them apart. */
const OFFICE_ZIPS: Array<{ label: FileLabel; type: DocumentType; mime: string }> = [
  { label: 'DOC', type: 'docx', mime: 'wordprocessingml' },
  { label: 'XLS', type: 'xlsx', mime: 'spreadsheetml' },
  { label: 'PPT', type: 'pptx', mime: 'presentationml' },
];

/** Bytes win over the name: a `.csv` that is really a PDF opens as a PDF. */
export function detectType(head: Uint8Array, name = '', mime = ''): DocumentType {
  if (head.length === 0) return 'empty';
  const named = KIND_BY_EXTENSION.get(extensionOf(name))?.label;
  if (containsWithin(head, PDF_MAGIC, PDF_HEADER_WINDOW)) return 'pdf';
  if (startsWith(head, OLE_MAGIC)) return 'ole';
  if (startsWith(head, ZIP_MAGIC)) return OFFICE_ZIPS.find((office) => named === office.label || mime.includes(office.mime))?.type ?? 'zip';
  if (IMAGE_MAGICS.some((magic) => startsWith(head, magic)) || isWebp(head)) return 'image';
  if (looksBinary(head)) return 'unknown';
  if (named === 'CSV' || fileKind('CSV').mimes.includes(mime)) return 'csv';
  return 'text';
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

/** Short colored label used in lists: PDF, DOC, XLS, PPT, CSV, TXT, JPG, or FILE. */
export function typeLabel(type: DocumentType): FileLabel | 'FILE' {
  return KIND_BY_TYPE.get(type)?.label ?? 'FILE';
}

/** Guess from the name only, when the bytes can't tell. */
export function labelFromName(name: string): FileLabel | 'FILE' {
  return KIND_BY_EXTENSION.get(extensionOf(name))?.label ?? 'FILE';
}

/** The ending Docvue gives a file of this type: "docx", "doc", "txt", ... Null when it has no kind. */
export function extensionForType(type: DocumentType): string | null {
  const kind = KIND_BY_TYPE.get(type);
  return kind ? kind.extensions[kind.types.indexOf(type)] : null;
}

/** Every file Docvue can open, for the file pickers. */
export const OPENABLE_ACCEPT = acceptFor(FILE_KINDS.map((kind) => kind.label));
