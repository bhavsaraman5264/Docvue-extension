import { acceptFor, type FileLabel } from '../core/detect';
import type { MessageKey } from '../core/i18n';
import type { IconName } from '../ui/icons';
import type { PhotoSpec } from './engine/examPhoto';

/** Ported from the app's ToolKind.kt. The order here is the order on the Tools tab. */
export type ToolId =
  | 'compress'
  | 'merge'
  | 'split'
  | 'extract'
  | 'lock'
  | 'unlock'
  | 'organize'
  | 'watermark'
  | 'page-numbers'
  | 'pdf-to-word'
  | 'pdf-to-excel'
  | 'word-to-pdf'
  | 'text-to-pdf'
  | 'pdf-to-text'
  | 'scan'
  | 'clean-scan'
  | 'id-card'
  | 'photos'
  | 'pdf-to-jpg'
  | 'shrink-photo';

export type ToolGroup = 'pdf' | 'convert' | 'photo';
export type ToolInput = 'pdf' | 'word' | 'text' | 'image';
export type ToolTone = 'red' | 'blue' | 'green' | 'orange' | 'plum' | 'teal';

export interface ToolInfo {
  id: ToolId;
  title: MessageKey;
  hint: MessageKey;
  icon: IconName;
  group: ToolGroup;
  input: ToolInput;
  multiple: boolean;
  tone: ToolTone;
  /** Convert tools show "PDF → DOC" instead of an icon. */
  flow?: [string, string];
  /** The most files the tool takes, e.g. a card has two sides. */
  maxFiles?: number;
  /**
   * Offered for a file the user already has: the viewer's menu, the side panel, the right-click menu.
   * Off for tools that start from the camera or need both sides of a card.
   */
  forOneFile: boolean;
}

export interface ToolInputInfo {
  /** Shown on the tool screen, e.g. "Drop a PDF here". */
  label: FileLabel;
  /** The kinds of file it takes (see FILE_KINDS). */
  takes: readonly FileLabel[];
  /** For the file picker. */
  accept: string;
}

function input(...takes: [FileLabel, ...FileLabel[]]): ToolInputInfo {
  return { label: takes[0], takes, accept: acceptFor(takes) };
}

export const TOOL_INPUTS: Record<ToolInput, ToolInputInfo> = {
  pdf: input('PDF'),
  word: input('DOC'),
  text: input('TXT', 'CSV'),
  image: input('JPG'),
};

export const TOOL_GROUP_TITLES: Record<ToolGroup, MessageKey> = {
  pdf: 'tools_group_pdf',
  convert: 'tools_group_convert',
  photo: 'tools_group_photo',
};

function tool(info: Omit<ToolInfo, 'multiple' | 'input' | 'forOneFile'> & Partial<Pick<ToolInfo, 'multiple' | 'input' | 'forOneFile'>>): ToolInfo {
  return { input: 'pdf', multiple: false, forOneFile: true, ...info };
}

export const TOOLS: readonly ToolInfo[] = [
  tool({ id: 'compress', title: 'tool_compress', hint: 'tool_compress_hint', icon: 'compress', group: 'pdf', tone: 'orange' }),
  tool({ id: 'merge', title: 'tool_merge', hint: 'tool_merge_hint', icon: 'merge', group: 'pdf', tone: 'blue', multiple: true }),
  tool({ id: 'split', title: 'tool_split', hint: 'tool_split_hint', icon: 'cut', group: 'pdf', tone: 'teal' }),
  tool({ id: 'extract', title: 'tool_extract', hint: 'tool_extract_hint', icon: 'extract', group: 'pdf', tone: 'orange' }),
  tool({ id: 'lock', title: 'tool_lock', hint: 'tool_lock_hint', icon: 'lock', group: 'pdf', tone: 'red' }),
  tool({ id: 'unlock', title: 'tool_unlock', hint: 'tool_unlock_hint', icon: 'lock_open', group: 'pdf', tone: 'green' }),
  tool({ id: 'organize', title: 'tool_organize', hint: 'tool_organize_hint', icon: 'swap', group: 'pdf', tone: 'plum' }),
  tool({ id: 'watermark', title: 'tool_watermark', hint: 'tool_watermark_hint', icon: 'watermark', group: 'pdf', tone: 'blue' }),
  tool({ id: 'page-numbers', title: 'tool_page_numbers', hint: 'tool_page_numbers_hint', icon: 'numbers', group: 'pdf', tone: 'blue' }),
  tool({ id: 'pdf-to-word', title: 'tool_pdf_to_word', hint: 'tool_pdf_to_word_hint', icon: 'description', group: 'convert', tone: 'teal', flow: ['PDF', 'DOC'] }),
  tool({ id: 'pdf-to-excel', title: 'tool_pdf_to_excel', hint: 'tool_pdf_to_excel_hint', icon: 'grid', group: 'convert', tone: 'green', flow: ['PDF', 'XLS'] }),
  tool({ id: 'word-to-pdf', title: 'tool_word_to_pdf', hint: 'tool_word_to_pdf_hint', icon: 'description', group: 'convert', tone: 'teal', input: 'word', flow: ['DOC', 'PDF'] }),
  tool({ id: 'text-to-pdf', title: 'tool_text_to_pdf', hint: 'tool_text_to_pdf_hint', icon: 'description', group: 'convert', tone: 'teal', input: 'text', flow: ['TXT', 'PDF'] }),
  tool({ id: 'pdf-to-text', title: 'tool_text', hint: 'tool_text_hint', icon: 'description', group: 'convert', tone: 'teal', flow: ['PDF', 'TXT'] }),
  tool({ id: 'scan', title: 'tool_scan', hint: 'tool_scan_hint', icon: 'camera', group: 'photo', tone: 'green', input: 'image', multiple: true, forOneFile: false }),
  tool({ id: 'clean-scan', title: 'tool_clean_scan', hint: 'tool_clean_scan_hint', icon: 'clean', group: 'photo', tone: 'green' }),
  tool({ id: 'id-card', title: 'tool_id_card', hint: 'tool_id_card_hint', icon: 'id_card', group: 'photo', tone: 'plum', input: 'image', multiple: true, maxFiles: 2, forOneFile: false }),
  tool({ id: 'photos', title: 'tool_photos', hint: 'tool_photos_hint', icon: 'image', group: 'photo', tone: 'teal', input: 'image', multiple: true, flow: ['JPG', 'PDF'] }),
  tool({ id: 'pdf-to-jpg', title: 'tool_pdf_to_jpg', hint: 'tool_pdf_to_jpg_hint', icon: 'image', group: 'photo', tone: 'teal', flow: ['PDF', 'JPG'] }),
  tool({ id: 'shrink-photo', title: 'tool_shrink_photo', hint: 'tool_shrink_photo_hint', icon: 'compress', group: 'photo', tone: 'orange', input: 'image' }),
];

/**
 * Each tool's name in the app's ToolKind, which is what the usage count sends, so one name means the same tool from
 * Android and Chrome. PDF to Excel is only in the extension. A new name must also go into `TOOLS` in the server's
 * `src/index.js`, or its count is quietly dropped.
 */
export const TOOL_KINDS: Record<ToolId, string> = {
  compress: 'Compress',
  merge: 'Merge',
  split: 'Split',
  extract: 'Extract',
  lock: 'Lock',
  unlock: 'Unlock',
  organize: 'Organize',
  watermark: 'Watermark',
  'page-numbers': 'PageNumbers',
  'pdf-to-word': 'PdfToWord',
  'pdf-to-excel': 'PdfToExcel',
  'word-to-pdf': 'WordToPdf',
  'text-to-pdf': 'TextToPdf',
  'pdf-to-text': 'Text',
  scan: 'Scan',
  'clean-scan': 'CleanScan',
  'id-card': 'IdCard',
  photos: 'Photos',
  'pdf-to-jpg': 'PdfToImages',
  'shrink-photo': 'ShrinkPhoto',
};

export function findTool(id: string | null): ToolInfo | undefined {
  return TOOLS.find((item) => item.id === id);
}

/** Only the shrinking tools compare sizes before and after. */
export function comparesSize(id: ToolId): boolean {
  return id === 'compress' || id === 'shrink-photo';
}

/** Tools offered for a file of this label: in the viewer's menu, the side panel and the right-click menu. */
export function toolsForLabel(label: string): ToolInfo[] {
  return TOOLS.filter((item) => item.forOneFile && (TOOL_INPUTS[item.input].takes as readonly string[]).includes(label));
}

/**
 * Whether a tool takes a file of this label. A tool picked from a link's right-click menu only knew
 * the link's address; once the file is downloaded, its bytes may say it is something else.
 */
export function toolTakes(id: ToolId, label: string): boolean {
  return toolsForLabel(label).some((item) => item.id === id);
}

const BYTES_KB = 1024;
export const COMPRESS_TARGETS: Array<{ bytes: number; label: MessageKey }> = [
  { bytes: 0, label: 'compress_smallest' },
  { bytes: 100 * BYTES_KB, label: 'compress_100' },
  { bytes: 200 * BYTES_KB, label: 'compress_200' },
  { bytes: 500 * BYTES_KB, label: 'compress_500' },
  { bytes: 1024 * BYTES_KB, label: 'compress_1000' },
];

/**
 * Only exams whose rules matched across several 2026 sources. SSC and UPSC now take a live photo
 * while filling the form, so they have no photo preset. Everything else: a KB limit or your own size.
 */
export const PHOTO_PRESETS: Array<{ id: string; label: MessageKey; spec: PhotoSpec; forExam: boolean }> = [
  { id: 'ibps-photo', label: 'preset_ibps_photo', spec: { minKb: 20, maxKb: 50, width: 200, height: 230, fit: 'crop' }, forExam: true },
  { id: 'ibps-sign', label: 'preset_ibps_sign', spec: { minKb: 10, maxKb: 20, width: 140, height: 60, fit: 'pad' }, forExam: true },
  { id: 'ssc-sign', label: 'preset_ssc_sign', spec: { minKb: 10, maxKb: 20, width: 0, height: 0, fit: 'crop' }, forExam: true },
  { id: 'neet-photo', label: 'preset_neet_photo', spec: { minKb: 10, maxKb: 200, width: 0, height: 0, fit: 'crop' }, forExam: true },
  { id: 'neet-sign', label: 'preset_neet_sign', spec: { minKb: 4, maxKb: 30, width: 0, height: 0, fit: 'crop' }, forExam: true },
  ...[10, 20, 50, 100, 200].map((kb) => ({
    id: `kb-${kb}`,
    label: `compress_${kb}` as MessageKey,
    spec: { minKb: 0, maxKb: kb, width: 0, height: 0, fit: 'crop' as const },
    forExam: false,
  })),
];

const MAX_PHOTO_PX = 4000;
const MAX_PHOTO_KB = 5000;

/** The user's own size. Blank or wrong values give null, which keeps the button off. */
export function customSpec(min: string, max: string, width: string, height: string): PhotoSpec | null {
  const maxKb = Number(max);
  const minKb = min ? Number(min) : 0;
  const w = width ? Number(width) : 0;
  const h = height ? Number(height) : 0;
  const rangeOk = Number.isInteger(maxKb) && maxKb >= 1 && maxKb <= MAX_PHOTO_KB && minKb < maxKb;
  const noSize = w === 0 && h === 0;
  const sized = w >= 1 && w <= MAX_PHOTO_PX && h >= 1 && h <= MAX_PHOTO_PX;
  return rangeOk && (noSize || sized) ? { minKb, maxKb, width: w, height: h, fit: 'crop' } : null;
}

/** The two parts made by cutting after page `after` (1-based), as 0-based inclusive ranges. */
export function splitParts(pageCount: number, after: number): [[number, number], [number, number]] | null {
  if (!Number.isInteger(after) || after < 1 || after >= pageCount) return null;
  return [
    [0, after - 1],
    [after, pageCount - 1],
  ];
}
