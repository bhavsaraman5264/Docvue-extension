/// <reference lib="webworker" />
import { concatTransformationMatrix, popGraphicsState, pushGraphicsState, rgb, StandardFonts, type PDFPage } from '@cantoo/pdf-lib';
import { renameWith } from '../../core/format';
import { loadPdf, type PdfInput, type Progress, type ToolResult } from './pdfOps';

/**
 * Watermark and page numbers, like the app's PdfStamp.kt. Both draw on top of the old content;
 * nothing on the page is removed or moved.
 */

const MARK_TEXT_PX = 160;
const MARK_MAX_PX = 4000;
const MARK_COLOR = 'rgba(110, 110, 110, 0.31)';
const MARK_PAD = 0.3;
const MARK_LENGTH = 0.75;
const MARK_MAX_HEIGHT = 0.16;
const NUMBER_SIZE = 11;
const NUMBER_GAP = 24;
const NUMBER_SIDE = 36;
const NUMBER_GREY = 0.2;

export type NumberStyle = 'plain' | 'of-total';
export type NumberPlace = 'center' | 'right';

/** A page as the reader sees it, turned or not. After `matrix`, (0,0) is the bottom-left corner they see. */
export interface VisiblePage {
  width: number;
  height: number;
  matrix: [number, number, number, number, number, number];
}

/** PDF /Rotate turns the page clockwise when shown. */
export function visiblePage(box: { x: number; y: number; width: number; height: number }, rotation: number): VisiblePage {
  const { x, y, width: w, height: h } = box;
  switch (((rotation % 360) + 360) % 360) {
    case 90:
      return { width: h, height: w, matrix: [0, 1, -1, 0, x + w, y] };
    case 180:
      return { width: w, height: h, matrix: [-1, 0, 0, -1, x + w, y + h] };
    case 270:
      return { width: h, height: w, matrix: [0, -1, 1, 0, x, y + h] };
    default:
      return { width: w, height: h, matrix: [1, 0, 0, 1, x, y] };
  }
}

function drawOn(page: PDFPage, draw: (visible: VisiblePage) => void): void {
  const visible = visiblePage(page.getCropBox(), page.getRotation().angle);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...visible.matrix));
  draw(visible);
  page.pushOperators(popGraphicsState());
}

/**
 * The text is drawn by the browser and placed as a picture, so Hindi joins letters correctly and no
 * font has to ship with the extension. The picture is stored in the PDF only once.
 */
async function watermarkPng(text: string): Promise<Uint8Array> {
  const font = (size: number) => `700 ${size}px system-ui, sans-serif`;
  const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
  let size = MARK_TEXT_PX;
  measure.font = font(size);
  const first = measure.measureText(text).width;
  if (first > MARK_MAX_PX) size *= MARK_MAX_PX / first;
  measure.font = font(size);
  const metrics = measure.measureText(text);
  const pad = size * MARK_PAD;
  const ascent = metrics.fontBoundingBoxAscent || size * 0.9;
  const descent = metrics.fontBoundingBoxDescent || size * 0.3;
  const canvas = new OffscreenCanvas(Math.ceil(metrics.width + pad * 2), Math.ceil(ascent + descent + pad));
  const context = canvas.getContext('2d')!;
  context.font = font(size);
  context.fillStyle = MARK_COLOR;
  context.textBaseline = 'alphabetic';
  context.fillText(text, pad, pad / 2 + ascent);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

export async function watermark(input: PdfInput, text: string, progress: Progress): Promise<ToolResult> {
  const doc = await loadPdf(input, 'modify');
  const image = await doc.embedPng(await watermarkPng(text.trim()));
  const pages = doc.getPages();
  pages.forEach((page, index) => {
    progress(index, pages.length);
    drawOn(page, ({ width: pageWidth, height: pageHeight }) => {
      let width = Math.hypot(pageWidth, pageHeight) * MARK_LENGTH;
      let height = (width * image.height) / image.width;
      const maxHeight = Math.min(pageWidth, pageHeight) * MARK_MAX_HEIGHT;
      if (height > maxHeight) {
        width *= maxHeight / height;
        height = maxHeight;
      }
      const angle = Math.atan2(pageHeight, pageWidth);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // Centre the turned picture: pdf-lib turns it around its own bottom-left corner.
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(cos, sin, -sin, cos, pageWidth / 2, pageHeight / 2));
      page.drawImage(image, { x: -width / 2, y: -height / 2, width, height });
      page.pushOperators(popGraphicsState());
    });
  });
  progress(pages.length, pages.length);
  return { files: [{ name: renameWith(input.name, '-watermark', '.pdf'), bytes: await doc.save(), mime: 'application/pdf' }], notes: [] };
}

export function numberLabel(index: number, count: number, style: NumberStyle): string {
  return style === 'of-total' ? `${index + 1} / ${count}` : `${index + 1}`;
}

/** Only digits, so the PDF's built-in font is enough. */
export async function pageNumbers(input: PdfInput, style: NumberStyle, place: NumberPlace, progress: Progress): Promise<ToolResult> {
  const doc = await loadPdf(input, 'modify');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  pages.forEach((page, index) => {
    progress(index, pages.length);
    const label = numberLabel(index, pages.length, style);
    drawOn(page, ({ width, height }) => {
      const textWidth = font.widthOfTextAtSize(label, NUMBER_SIZE);
      // Small pages like receipts get a smaller margin.
      const side = Math.min(NUMBER_SIDE, width / 10);
      const x = place === 'right' ? width - side - textWidth : (width - textWidth) / 2;
      const y = Math.min(NUMBER_GAP, height / 10);
      page.drawText(label, { x, y, size: NUMBER_SIZE, font, color: rgb(NUMBER_GREY, NUMBER_GREY, NUMBER_GREY) });
    });
  });
  progress(pages.length, pages.length);
  return { files: [{ name: renameWith(input.name, '-numbered', '.pdf'), bytes: await doc.save(), mime: 'application/pdf' }], notes: [] };
}
