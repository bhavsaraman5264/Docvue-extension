import { PDFDocument, rgb } from '@cantoo/pdf-lib';
import { AppError } from '../../core/errors';
import { renameWith } from '../../core/format';
import { decodeImage, drawFlattened, encodeJpeg, enhanceDocument, fitInside } from './images';
import type { Progress, ToolResult } from './pdfOps';

const A4_WIDTH = 595.28;
/** PDF readers do not show pages longer than this well. */
const MAX_PAGE_POINTS = 14_400;
/** Long side in pixels: sharp when printed on A4 at about 250 DPI, and still small. */
const MAX_PHOTO_SIDE = 2480;
const PHOTO_QUALITY = 0.82;

export interface PhotoInput {
  name: string;
  bytes: Uint8Array;
  type: string;
}

/** One page per photo, as wide as A4 so it prints right, like the app's photosToPdf. */
export async function photosToPdf(photos: PhotoInput[], enhance: boolean, progress: Progress): Promise<ToolResult> {
  if (photos.length === 0) throw new AppError('error_not_image');
  const doc = await PDFDocument.create();
  doc.setProducer('Docvue');
  for (const [index, photo] of photos.entries()) {
    progress(index, photos.length);
    let bitmap: ImageBitmap;
    try {
      bitmap = await decodeImage(new Blob([photo.bytes as BlobPart], { type: photo.type }));
    } catch {
      throw new AppError('error_not_image');
    }
    const size = fitInside(bitmap.width, bitmap.height, MAX_PHOTO_SIDE);
    const canvas = drawFlattened(bitmap, size.width, size.height);
    bitmap.close();
    if (enhance) enhanceDocument(canvas);
    const jpeg = await encodeJpeg(canvas, PHOTO_QUALITY);
    const image = await doc.embedJpg(jpeg);
    let width = A4_WIDTH;
    let height = (A4_WIDTH * size.height) / size.width;
    if (height > MAX_PAGE_POINTS) {
      width *= MAX_PAGE_POINTS / height;
      height = MAX_PAGE_POINTS;
    }
    const page = doc.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
  }
  progress(photos.length, photos.length);
  const name = photos.length === 1 ? renameWith(photos[0]!.name, '', '.pdf') : `${enhance ? 'Scan' : 'Photos'} ${new Date().toISOString().slice(0, 10)}.pdf`;
  return { files: [{ name, bytes: await doc.save(), mime: 'application/pdf' }], notes: [] };
}

const POINTS_PER_MM = 72 / 25.4;
/** Aadhaar, PAN and ATM cards are ID-1: 85.6 × 54 mm. Printed, the card comes out at its real size, like a photocopy. */
const CARD_LONG_MM = 85.6;
const CARD_TOP_MM = 25;
const CARD_GAP_MM = 12;
/** About 470 DPI at 86 mm: sharp in print, not needlessly big. */
const CARD_PHOTO_SIDE = 1600;
const CARD_QUALITY = 0.9;
const A4_HEIGHT = 841.89;
export const ID_CARD_SIDES = 2;

/** Front and back of a card on one A4 page, top to bottom, each with a light line to cut along. */
export async function idCardSheet(photos: PhotoInput[], progress: Progress): Promise<ToolResult> {
  if (photos.length === 0) throw new AppError('error_not_image');
  const doc = await PDFDocument.create();
  doc.setProducer('Docvue');
  const page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
  const long = CARD_LONG_MM * POINTS_PER_MM;
  let top = CARD_TOP_MM * POINTS_PER_MM;
  const sides = photos.slice(0, ID_CARD_SIDES);
  for (const [index, photo] of sides.entries()) {
    progress(index, sides.length);
    let bitmap: ImageBitmap;
    try {
      bitmap = await decodeImage(new Blob([photo.bytes as BlobPart], { type: photo.type }));
    } catch {
      throw new AppError('error_not_image');
    }
    const size = fitInside(bitmap.width, bitmap.height, CARD_PHOTO_SIDE);
    const canvas = drawFlattened(bitmap, size.width, size.height);
    bitmap.close();
    const image = await doc.embedJpg(await encodeJpeg(canvas, CARD_QUALITY));
    const landscape = size.width >= size.height;
    const width = landscape ? long : (long * size.width) / size.height;
    const height = landscape ? (long * size.height) / size.width : long;
    const x = (A4_WIDTH - width) / 2;
    const y = A4_HEIGHT - top - height;
    page.drawImage(image, { x, y, width, height });
    page.drawRectangle({ x, y, width, height, borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 0.5 });
    top += height + CARD_GAP_MM * POINTS_PER_MM;
  }
  progress(sides.length, sides.length);
  const name = `ID card ${new Date().toISOString().slice(0, 10)}.pdf`;
  return { files: [{ name, bytes: await doc.save(), mime: 'application/pdf' }], notes: [] };
}
