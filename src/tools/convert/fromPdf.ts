import JSZip from 'jszip';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import type { DocBlock } from '../../core/docBlocks';
import { AppError, Cancelled } from '../../core/errors';
import type { OutputFile } from '../../core/files';
import { renameWith } from '../../core/format';
import type { MessageKey } from '../../core/i18n';
import { canvasToBlob, openPdf, renderPageToCanvas, type PDFDocumentProxy } from '../../pdf/pdfjs';
import type { ToolResult } from '../engine/pdfOps';
import { blocksToDocx } from './docxWriter';

/** PDF to text, images and Word. These use pdf.js, which already runs its own worker. */
export interface PdfSource {
  name: string;
  bytes: Uint8Array;
  password?: string;
}

type Progress = (fraction: number) => void;

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Cancelled();
}

async function withPdf<T>(source: PdfSource, work: (pdf: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const pdf = await openPdf(source.bytes, source.password);
  try {
    return await work(pdf);
  } finally {
    void pdf.destroy();
  }
}

interface Line {
  text: string;
  x: number;
  endX: number;
  y: number;
  size: number;
}

/** Puts a page's text pieces back into lines, in reading order. */
async function pageLines(pdf: PDFDocumentProxy, pageNumber: number): Promise<{ lines: Line[]; width: number; height: number }> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const lines: Line[] = [];
  let current: Line | null = null;
  for (const raw of content.items) {
    const item = raw as TextItem;
    if (typeof item.str !== 'string') continue;
    const [a, b, , , x, y] = item.transform as number[];
    const size = Math.hypot(a!, b!) || item.height || 10;
    const sameLine = current && Math.abs(current.y - y!) < size * 0.6 && x! >= current.x - size;
    if (!current || !sameLine) {
      if (current && current.text.trim()) lines.push(current);
      current = { text: '', x: x!, endX: x!, y: y!, size };
    }
    const gap = x! - current.endX;
    if (current.text && gap > size * 0.22 && !current.text.endsWith(' ') && !item.str.startsWith(' ')) current.text += ' ';
    current.text += item.str;
    current.endX = Math.max(current.endX, x! + item.width);
    current.size = Math.max(current.size, size);
    if (item.hasEOL) {
      if (current.text.trim()) lines.push(current);
      current = null;
    }
  }
  if (current && current.text.trim()) lines.push(current);
  page.cleanup();
  return { lines, width: viewport.width, height: viewport.height };
}

export async function pdfToText(source: PdfSource, progress: Progress, signal?: AbortSignal): Promise<ToolResult> {
  return withPdf(source, async (pdf) => {
    const pages: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      checkAbort(signal);
      progress((number - 1) / pdf.numPages);
      const { lines } = await pageLines(pdf, number);
      pages.push(lines.map((line) => line.text.trimEnd()).join('\n'));
    }
    const text = pages.join('\n\n').trim();
    if (!text) throw new AppError('text_none_found');
    // A byte-order mark makes Windows Notepad show Hindi correctly.
    const bytes = new TextEncoder().encode(`﻿${text}\n`);
    return { files: [{ name: renameWith(source.name, '', '.txt'), bytes, mime: 'text/plain;charset=utf-8' }], notes: [] };
  });
}

/** Every page as a JPEG: one file, or a ZIP when there are several pages. */
export async function pdfToImages(source: PdfSource, progress: Progress, signal?: AbortSignal): Promise<ToolResult & { count: number }> {
  return withPdf(source, async (pdf) => {
    const images: OutputFile[] = [];
    const pad = String(pdf.numPages).length;
    for (let number = 1; number <= pdf.numPages; number++) {
      checkAbort(signal);
      progress((number - 1) / pdf.numPages);
      const canvas = await renderPageToCanvas(pdf, number, { scale: 2 });
      const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
      canvas.width = canvas.height = 0;
      images.push({ name: renameWith(source.name, `-page${String(number).padStart(pad, '0')}`, '.jpg'), bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' });
    }
    if (images.length === 1) return { files: images, notes: [], count: 1 };
    const zip = new JSZip();
    images.forEach((image) => zip.file(image.name, image.bytes));
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
    return { files: [{ name: renameWith(source.name, '-images', '.zip'), bytes, mime: 'application/zip' }], notes: [], count: images.length };
  });
}

function median(values: number[]): number {
  if (!values.length) return 11;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/**
 * PDF to Word: lines join into paragraphs by spacing; bigger text becomes headings; centred lines
 * stay centred. Pages without text (scans) go in as pictures, like the app's PdfToWord.kt.
 */
export async function pdfToWord(source: PdfSource, progress: Progress, signal?: AbortSignal): Promise<ToolResult> {
  return withPdf(source, async (pdf) => {
    const blocks: DocBlock[] = [];
    const notes = new Set<MessageKey>();
    const pages: Array<{ lines: Line[]; width: number; height: number }> = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      checkAbort(signal);
      progress(((number - 1) / pdf.numPages) * 0.5);
      pages.push(await pageLines(pdf, number));
    }
    const body = median(pages.flatMap((page) => page.lines.flatMap((line) => Array(Math.min(50, line.text.length)).fill(Math.round(line.size)) as number[])));

    for (const [index, page] of pages.entries()) {
      checkAbort(signal);
      progress(0.5 + (index / pages.length) * 0.5);
      if (index > 0) blocks.push({ kind: 'pageBreak' });
      const textChars = page.lines.reduce((sum, line) => sum + line.text.trim().length, 0);
      if (textChars < 3) {
        const canvas = await renderPageToCanvas(pdf, index + 1, { scale: 1.6 });
        const blob = await canvasToBlob(canvas, 'image/jpeg', 0.85);
        canvas.width = canvas.height = 0;
        blocks.push({ kind: 'image', bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg', width: page.width, height: page.height });
        notes.add('word_some_pictures');
        continue;
      }
      let paragraph: Line[] = [];
      const flush = () => {
        if (!paragraph.length) return;
        const size = median(paragraph.map((line) => line.size));
        const heading = size >= body * 1.6 ? 1 : size >= body * 1.22 ? 2 : 0;
        const centred = paragraph.every((line) => Math.abs((line.x + line.endX) / 2 - page.width / 2) < page.width * 0.06 && line.endX - line.x < page.width * 0.75 && line.x > page.width * 0.12);
        const text = paragraph
          .map((line) => line.text.trim())
          .reduce((joined, line) => (joined.endsWith('-') && /^[a-z]/.test(line) ? joined.slice(0, -1) + line : joined ? `${joined} ${line}` : line), '');
        blocks.push({
          kind: 'paragraph',
          runs: [{ text, bold: heading > 0, size: heading ? Math.round(size) : undefined }],
          heading,
          align: centred ? 'center' : 'left',
        });
        paragraph = [];
      };
      // The right edge of the text column, assuming margins of equal size. A line that stops well
      // short of it ends its paragraph (short lines, lists, addresses stay on their own lines).
      const left = Math.min(...page.lines.map((line) => line.x));
      const right = Math.max(page.width - left, ...page.lines.map((line) => line.endX));
      const column = Math.max(1, right - left);
      for (const line of page.lines) {
        const previous = paragraph[paragraph.length - 1];
        const gap = previous ? previous.y - line.y : 0;
        const breaks =
          previous &&
          (gap > previous.size * 1.75 ||
            gap < 0 ||
            Math.abs(line.size - previous.size) > 1.5 ||
            line.x > previous.x + previous.size * 2.5 ||
            previous.endX < right - column * 0.2 ||
            /^[•\-–▪●◦]\s/.test(line.text.trim()));
        if (breaks) flush();
        paragraph.push(line);
      }
      flush();
    }
    progress(1);
    const bytes = await blocksToDocx(blocks, source.name);
    return {
      files: [{ name: renameWith(source.name, '', '.docx'), bytes, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }],
      notes: [...notes],
    };
  });
}

interface Cell {
  text: string;
  x: number;
  endX: number;
}

/**
 * A page's text as table rows. Pieces on the same baseline form a row; a wide gap between two
 * pieces starts a new cell. Cells are then put into columns by where they start on the page.
 */
async function pageTable(pdf: PDFDocumentProxy, pageNumber: number): Promise<string[][]> {
  const page = await pdf.getPage(pageNumber);
  const content = await page.getTextContent();
  page.cleanup();
  const pieces = content.items
    .map((raw) => raw as TextItem)
    .filter((item) => typeof item.str === 'string' && item.str.trim())
    .map((item) => {
      const [a, b, , , x, y] = item.transform as number[];
      return { text: item.str, x: x!, endX: x! + item.width, y: y!, size: Math.hypot(a!, b!) || item.height || 10 };
    })
    .sort((one, two) => two.y - one.y || one.x - two.x);

  // Rows, top to bottom.
  const rows: Array<{ y: number; size: number; pieces: typeof pieces }> = [];
  for (const piece of pieces) {
    const row = rows.find((candidate) => Math.abs(candidate.y - piece.y) < Math.min(candidate.size, piece.size) * 0.5);
    if (row) row.pieces.push(piece);
    else rows.push({ y: piece.y, size: piece.size, pieces: [piece] });
  }
  rows.sort((one, two) => two.y - one.y);

  // Cells inside each row.
  const cellRows: Cell[][] = rows.map((row) => {
    const cells: Cell[] = [];
    for (const piece of row.pieces.sort((one, two) => one.x - two.x)) {
      const last = cells[cells.length - 1];
      const gap = last ? piece.x - last.endX : Infinity;
      if (last && gap < row.size * 0.9) {
        if (gap > row.size * 0.15 && !last.text.endsWith(' ') && !piece.text.startsWith(' ')) last.text += ' ';
        last.text += piece.text;
        last.endX = Math.max(last.endX, piece.endX);
      } else {
        cells.push({ text: piece.text, x: piece.x, endX: piece.endX });
      }
    }
    return cells;
  });

  // Columns: cluster the left edges of all cells.
  const starts = cellRows.flat().map((cell) => cell.x).sort((one, two) => one - two);
  const columns: number[] = [];
  for (const x of starts) {
    if (!columns.length || x - columns[columns.length - 1]! > 8) columns.push(x);
  }
  const columnOf = (x: number) => {
    let best = 0;
    for (let index = 0; index < columns.length; index++) if (columns[index]! <= x + 8) best = index;
    return best;
  };
  return cellRows.map((cells) => {
    const out: string[] = [];
    for (const cell of cells) {
      let index = columnOf(cell.x);
      // Never overwrite: a cell that lands on a filled column moves one to the right.
      while (out[index] !== undefined) index++;
      out[index] = cell.text.trim();
    }
    return Array.from(out, (value) => value ?? '');
  });
}

/** "1,234.50" -> 1234.5. Codes with leading zeros, dates and phone numbers stay text. */
function asNumber(text: string): string | number {
  const plain = text.replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(plain) || /^-?0\d/.test(plain) || plain.replace(/\D/g, '').length > 15) return text;
  return Number(plain);
}

/** PDF to Excel: one sheet per page, with text placed in rows and columns. */
export async function pdfToExcel(source: PdfSource, progress: Progress, signal?: AbortSignal): Promise<ToolResult> {
  const XLSX = await import('xlsx');
  return withPdf(source, async (pdf) => {
    const book = XLSX.utils.book_new();
    const notes = new Set<MessageKey>();
    let anyText = false;
    for (let number = 1; number <= pdf.numPages; number++) {
      checkAbort(signal);
      progress((number - 1) / pdf.numPages);
      const table = await pageTable(pdf, number);
      if (table.length) anyText = true;
      else notes.add('excel_some_empty');
      const sheet = XLSX.utils.aoa_to_sheet(table.map((row) => row.map(asNumber)));
      const widths: number[] = [];
      table.forEach((row) => row.forEach((value, index) => (widths[index] = Math.max(widths[index] ?? 6, Math.min(60, value.length + 2)))));
      sheet['!cols'] = widths.map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(book, sheet, `Page ${number}`);
    }
    if (!anyText) throw new AppError('error_excel_no_text');
    progress(1);
    const bytes = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer);
    return {
      files: [{ name: renameWith(source.name, '', '.xlsx'), bytes, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
      notes: [...notes],
    };
  });
}

/** Small page pictures for the Organize tool. */
export async function pageThumbnails(source: PdfSource, width: number, onPage: (index: number, url: string, landscape: boolean) => void, signal?: AbortSignal): Promise<number> {
  return withPdf(source, async (pdf) => {
    for (let number = 1; number <= pdf.numPages; number++) {
      if (signal?.aborted) break;
      const canvas = await renderPageToCanvas(pdf, number, { width });
      const blob = await canvasToBlob(canvas, 'image/jpeg', 0.8);
      onPage(number - 1, URL.createObjectURL(blob), canvas.width > canvas.height);
      canvas.width = canvas.height = 0;
    }
    return pdf.numPages;
  });
}

export async function pdfPageCount(source: PdfSource): Promise<number> {
  return withPdf(source, async (pdf) => pdf.numPages);
}
