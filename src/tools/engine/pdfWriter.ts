import fontkit from '@cantoo/fontkit';
import { PDFDocument, rgb, degrees, type PDFFont, type PDFPage } from '@cantoo/pdf-lib';
import type { Align, DocBlock, Run } from '../../core/docBlocks';
import type { MessageKey } from '../../core/i18n';
import { decodeImage, drawFlattened, encodeJpeg } from './images';
import type { Progress } from './pdfOps';

/**
 * Lays out the shared document model on A4 pages, like the app's DocumentPdfWriter.kt.
 * Noto Sans is embedded (only the letters used), with Noto Sans Devanagari for Hindi, so the PDF
 * looks the same everywhere and the text stays selectable.
 */
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 56;
const BODY_SIZE = 11;
const LINE_FACTOR = 1.38;
const HEADING_SIZES = [BODY_SIZE, 20, 16, 14, 13, 12, 12];
const LIST_INDENT = 18;
const CELL_PADDING = 4;
const TABLE_SIZE = 9.5;

interface FontSet {
  latin: PDFFont;
  latinBold: PDFFont;
  deva: PDFFont;
  devaBold: PDFFont;
}

async function loadFont(path: string): Promise<Uint8Array> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`font ${path}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function embedFonts(doc: PDFDocument): Promise<FontSet> {
  doc.registerFontkit(fontkit);
  const [latin, latinBold, deva, devaBold] = await Promise.all(
    ['NotoSans-Regular', 'NotoSans-Bold', 'NotoSansDevanagari-Regular', 'NotoSansDevanagari-Bold'].map((file) => loadFont(`/fonts/${file}.ttf`)),
  );
  return {
    latin: await doc.embedFont(latin!, { subset: true }),
    latinBold: await doc.embedFont(latinBold!, { subset: true }),
    deva: await doc.embedFont(deva!, { subset: true }),
    devaBold: await doc.embedFont(devaBold!, { subset: true }),
  };
}

const isDevanagari = (code: number) => (code >= 0x0900 && code <= 0x097f) || (code >= 0xa8e0 && code <= 0xa8ff) || code === 0x200c || code === 0x200d;

/** A piece of text in one font and style. */
interface Piece {
  text: string;
  font: PDFFont;
  size: number;
  color: [number, number, number];
  underline: boolean;
  italic: boolean;
  width: number;
}

function hexColor(value?: string): [number, number, number] {
  const match = value?.match(/^#?([0-9a-f]{6})$/i);
  if (!match) return [0.1, 0.1, 0.1];
  const number = parseInt(match[1]!, 16);
  return [((number >> 16) & 255) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255];
}

class Typesetter {
  private readonly charsets = new Map<PDFFont, Set<number>>();

  constructor(private readonly fonts: FontSet) {}

  /** Characters no font has become "?", so the PDF never shows empty boxes. */
  private clean(text: string, font: PDFFont): string {
    let set = this.charsets.get(font);
    if (!set) {
      set = new Set(font.getCharacterSet());
      this.charsets.set(font, set);
    }
    let out = '';
    for (const char of text.replace(/\t/g, '    ')) {
      const code = char.codePointAt(0)!;
      out += set.has(code) || code === 0x200c || code === 0x200d ? char : code < 32 ? '' : '?';
    }
    return out;
  }

  /** Splits a run into pieces by script, so Hindi uses the Devanagari font. */
  pieces(run: Run, baseSize: number, forceBold = false): Piece[] {
    const size = run.size ?? baseSize;
    const bold = forceBold || !!run.bold;
    const out: Piece[] = [];
    let current = '';
    let deva = false;
    const flush = () => {
      if (!current) return;
      const font = deva ? (bold ? this.fonts.devaBold : this.fonts.deva) : bold ? this.fonts.latinBold : this.fonts.latin;
      const text = this.clean(current, font);
      if (text) out.push({ text, font, size, color: hexColor(run.color), underline: !!run.underline, italic: !!run.italic, width: font.widthOfTextAtSize(text, size) });
      current = '';
    };
    for (const char of run.text) {
      const code = char.codePointAt(0)!;
      // Spaces and marks join whatever script they sit in.
      const script: boolean = code === 0x20 || (code >= 0x0300 && code <= 0x036f) ? deva : isDevanagari(code);
      if (script !== deva) {
        flush();
        deva = script;
      }
      current += char;
    }
    flush();
    return out;
  }

  /** Breaks pieces into lines no wider than `width`, at spaces, or inside very long words. */
  lines(runs: Run[], baseSize: number, width: number, forceBold = false): Piece[][] {
    const words: Piece[][] = [];
    let word: Piece[] = [];
    const pushWord = () => {
      if (word.length) words.push(word);
      word = [];
    };
    const newline: Piece[] = [];
    for (const run of runs) {
      for (const part of run.text.split(/(\n)/)) {
        if (part === '\n') {
          pushWord();
          words.push(newline);
          continue;
        }
        for (const piece of this.pieces({ ...run, text: part }, baseSize, forceBold)) {
          for (const token of piece.text.split(/( +)/)) {
            if (!token) continue;
            const sized = { ...piece, text: token, width: piece.font.widthOfTextAtSize(token, piece.size) };
            if (token.startsWith(' ')) {
              pushWord();
              words.push([sized]);
            } else {
              word.push(sized);
            }
          }
        }
      }
    }
    pushWord();

    const lines: Piece[][] = [];
    let line: Piece[] = [];
    let lineWidth = 0;
    const endLine = () => {
      while (line.length && line[line.length - 1]!.text.trim() === '') line.pop();
      lines.push(line);
      line = [];
      lineWidth = 0;
    };
    for (const item of words) {
      if (item === newline) {
        endLine();
        continue;
      }
      const itemWidth = item.reduce((sum, piece) => sum + piece.width, 0);
      const isSpace = item.length === 1 && item[0]!.text.trim() === '';
      if (isSpace && line.length === 0) continue;
      if (lineWidth + itemWidth > width && line.length > 0 && !isSpace) endLine();
      if (itemWidth > width && !isSpace) {
        // A word longer than the line (a URL, a long number) is cut by characters.
        for (const piece of item) {
          for (const char of piece.text) {
            const charWidth = piece.font.widthOfTextAtSize(char, piece.size);
            if (lineWidth + charWidth > width && line.length) endLine();
            line.push({ ...piece, text: char, width: charWidth });
            lineWidth += charWidth;
          }
        }
        continue;
      }
      line.push(...item);
      lineWidth += itemWidth;
    }
    if (line.length || lines.length === 0) endLine();
    return lines;
  }
}

class Writer {
  page!: PDFPage;
  y = 0;
  private pages = 0;

  constructor(
    readonly doc: PDFDocument,
    readonly type: Typesetter,
  ) {
    this.newPage();
  }

  get contentWidth(): number {
    return PAGE_WIDTH - 2 * MARGIN;
  }

  newPage(): void {
    this.page = this.doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    this.y = PAGE_HEIGHT - MARGIN;
    this.pages++;
  }

  /** Starts a new page when `height` does not fit, unless the page is still empty. */
  ensure(height: number): void {
    if (this.y - height < MARGIN && this.y < PAGE_HEIGHT - MARGIN - 1) this.newPage();
  }

  drawLine(line: Piece[], x: number, width: number, align: Align, lineHeight: number): void {
    const lineWidth = line.reduce((sum, piece) => sum + piece.width, 0);
    let cursor = x;
    if (align === 'center') cursor += (width - lineWidth) / 2;
    else if (align === 'right') cursor += width - lineWidth;
    const maxSize = line.reduce((max, piece) => Math.max(max, piece.size), BODY_SIZE * 0.5);
    const baseline = this.y - maxSize * 0.95 - (lineHeight - maxSize * LINE_FACTOR) / 2;
    for (const piece of line) {
      const color = rgb(...piece.color);
      if (piece.text.trim()) {
        this.page.drawText(piece.text, { x: cursor, y: baseline, size: piece.size, font: piece.font, color, ySkew: piece.italic ? degrees(12) : undefined });
      }
      if (piece.underline) {
        this.page.drawLine({ start: { x: cursor, y: baseline - 1.5 }, end: { x: cursor + piece.width, y: baseline - 1.5 }, thickness: 0.6, color });
      }
      cursor += piece.width;
    }
  }

  paragraph(runs: Run[], options: { heading: number; marker?: string; level: number; align: Align; spaceAfter: number }): void {
    const size = HEADING_SIZES[options.heading] ?? BODY_SIZE;
    const indent = options.marker ? LIST_INDENT * (options.level + 1) : options.level * LIST_INDENT;
    const width = this.contentWidth - indent;
    const lines = this.type.lines(runs, size, width, options.heading > 0);
    if (options.heading > 0) this.ensure(size * LINE_FACTOR * 3);
    lines.forEach((line, index) => {
      const lineSize = line.reduce((max, piece) => Math.max(max, piece.size), size);
      const lineHeight = lineSize * LINE_FACTOR;
      this.ensure(lineHeight);
      if (index === 0 && options.marker) {
        const marker = this.type.pieces({ text: options.marker }, size);
        this.drawLine(marker, MARGIN + indent - LIST_INDENT * 0.8, LIST_INDENT, 'left', lineHeight);
      }
      this.drawLine(line, MARGIN + indent, width, options.align === 'justify' ? 'left' : options.align, lineHeight);
      this.y -= lineHeight;
    });
    this.y -= options.spaceAfter;
  }

  table(rows: Run[][][]): void {
    const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
    if (columns === 0) return;
    const cellWidth = this.contentWidth / columns;
    const lineHeight = TABLE_SIZE * LINE_FACTOR;
    for (const row of rows) {
      const cells = Array.from({ length: columns }, (_, index) => this.type.lines(row[index] ?? [{ text: '' }], TABLE_SIZE, cellWidth - 2 * CELL_PADDING));
      const height = Math.max(...cells.map((lines) => lines.length)) * lineHeight + 2 * CELL_PADDING;
      this.ensure(Math.min(height, PAGE_HEIGHT - 2 * MARGIN));
      const top = this.y;
      cells.forEach((lines, index) => {
        const x = MARGIN + index * cellWidth;
        this.page.drawRectangle({ x, y: top - height, width: cellWidth, height, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.6 });
        this.y = top - CELL_PADDING;
        for (const line of lines) {
          if (this.y - lineHeight < MARGIN) break;
          this.drawLine(line, x + CELL_PADDING, cellWidth - 2 * CELL_PADDING, 'left', lineHeight);
          this.y -= lineHeight;
        }
      });
      this.y = top - height;
    }
    this.y -= 8;
  }

  async image(bytes: Uint8Array, mime: string, width?: number, height?: number): Promise<boolean> {
    let embedded;
    try {
      if (mime === 'image/png') embedded = await this.doc.embedPng(bytes);
      else if (mime === 'image/jpeg') embedded = await this.doc.embedJpg(bytes);
      else {
        const bitmap = await decodeImage(new Blob([bytes as BlobPart], { type: mime }));
        const jpeg = await encodeJpeg(drawFlattened(bitmap, bitmap.width, bitmap.height), 0.85);
        bitmap.close();
        embedded = await this.doc.embedJpg(jpeg);
      }
    } catch {
      return false;
    }
    let drawWidth = width ?? embedded.width * 0.75;
    let drawHeight = height ?? embedded.height * 0.75;
    const maxHeight = PAGE_HEIGHT - 2 * MARGIN;
    const scale = Math.min(1, this.contentWidth / drawWidth, maxHeight / drawHeight);
    drawWidth *= scale;
    drawHeight *= scale;
    this.ensure(drawHeight);
    this.page.drawImage(embedded, { x: MARGIN + (this.contentWidth - drawWidth) / 2, y: this.y - drawHeight, width: drawWidth, height: drawHeight });
    this.y -= drawHeight + 8;
    return true;
  }
}

export interface WriteResult {
  bytes: Uint8Array;
  notes: MessageKey[];
}

export async function blocksToPdf(blocks: DocBlock[], title: string, progress: Progress): Promise<WriteResult> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setProducer('Docvue');
  const writer = new Writer(doc, new Typesetter(await embedFonts(doc)));
  const notes = new Set<MessageKey>();
  for (const [index, block] of blocks.entries()) {
    if (index % 50 === 0) progress(index, blocks.length);
    switch (block.kind) {
      case 'paragraph':
        writer.paragraph(block.runs.length ? block.runs : [{ text: '' }], {
          heading: block.heading,
          marker: block.marker,
          level: block.level ?? 0,
          align: block.align ?? 'left',
          spaceAfter: block.spaceAfter ?? (block.heading > 0 ? 8 : 6),
        });
        break;
      case 'table':
        writer.table(block.rows);
        break;
      case 'image':
        if (!(await writer.image(block.bytes, block.mime, block.width, block.height))) notes.add('convert_some_skipped');
        break;
      case 'pageBreak':
        writer.newPage();
        break;
      case 'slide':
        writer.ensure(80);
        writer.paragraph([{ text: `Slide ${block.number}`, bold: true }], { heading: 2, level: 0, align: 'left', spaceAfter: 6 });
        break;
      case 'skipped':
        notes.add('convert_some_skipped');
        break;
    }
  }
  progress(blocks.length, blocks.length);
  return { bytes: await doc.save(), notes: [...notes] };
}

/** Plain text keeps its lines exactly; empty lines become paragraph gaps. */
export function textToBlocks(text: string): DocBlock[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => ({ kind: 'paragraph' as const, runs: [{ text: line || ' ' }], heading: 0, spaceAfter: 0 }));
}
