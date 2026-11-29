/// <reference lib="webworker" />
import { AppError } from '../../core/errors';
import { renameWith } from '../../core/format';
import { decodeImage, drawFlattened, encodeJpeg, fitInside } from './images';
import type { Progress, ToolResult } from './pdfOps';
import type { PhotoInput } from './photos';

/**
 * Photos and signatures for exam and job forms, like the app's ExamPhoto.kt: an exact pixel size
 * when the form asks for one, the highest quality that fits the KB limit, and padding when a very
 * clean photo comes out below the form's minimum.
 */

const KB = 1024;
/** Some portals count a KB as 1000 bytes, some as 1024. The top limit uses 1000 and the bottom 1024, so both accept. */
const PORTAL_KB = 1000;
const MAX_SIDE = 2200;
/** Lightest to harshest, so a binary search finds the clearest one that fits. */
const QUALITY_STEPS = [0.95, 0.9, 0.85, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4, 0.32, 0.24];
const SHRINK_STEPS: Array<[number, number]> = [
  [1, 0.9],
  [1, 0.75],
  [0.8, 0.7],
  [0.65, 0.65],
  [0.5, 0.6],
  [0.4, 0.55],
  [0.3, 0.5],
  [0.2, 0.45],
  [0.15, 0.4],
  [0.1, 0.35],
];
const JPEG_COMMENT_MAX = 65_533;
const NAME_STRIP = 0.17;
const NAME_TEXT = 0.42;
const NAME_MARGIN = 0.94;

/** A photo may lose its edges to fit; a signature never may. */
export type PhotoFit = 'crop' | 'pad';

export interface PhotoSpec {
  minKb: number;
  maxKb: number;
  /** 0 keeps the photo's own size. */
  width: number;
  height: number;
  fit: PhotoFit;
}

export const maxBytes = (spec: PhotoSpec) => spec.maxKb * PORTAL_KB;
export const minBytes = (spec: PhotoSpec) => spec.minKb * KB;
export const hasSize = (spec: PhotoSpec) => spec.width > 0 && spec.height > 0;

/** The smallest of the steps tried, or the clearest that fits. Lightest steps first, like searchSteps in the app. */
async function searchSteps(count: number, attempt: (index: number) => Promise<Uint8Array>, limit: number): Promise<Uint8Array> {
  let best: Uint8Array | null = null;
  let low = 0;
  let high = count - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const bytes = await attempt(middle);
    best = pickBetter(best, bytes, limit);
    if (bytes.length <= limit) high = middle - 1;
    else low = middle + 1;
  }
  return best!;
}

/** A try that fits always wins; between two that fit, the bigger (clearer) one. Else the smallest. */
export function pickBetter(best: Uint8Array | null, bytes: Uint8Array, limit: number): Uint8Array {
  if (!best) return bytes;
  const bestFits = best.length <= limit;
  const fits = bytes.length <= limit;
  if (fits && !bestFits) return bytes;
  if (fits) return bytes.length > best.length ? bytes : best;
  if (!bestFits && bytes.length < best.length) return bytes;
  return best;
}

function sizedCanvas(bitmap: ImageBitmap, spec: PhotoSpec): OffscreenCanvas {
  const canvas = new OffscreenCanvas(spec.width, spec.height);
  const context = canvas.getContext('2d', { alpha: false })!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, spec.width, spec.height);
  context.imageSmoothingQuality = 'high';
  const photoRatio = bitmap.width / bitmap.height;
  const targetRatio = spec.width / spec.height;
  if (spec.fit === 'crop') {
    let sx = 0;
    let sy = 0;
    let sw = bitmap.width;
    let sh = bitmap.height;
    if (photoRatio > targetRatio) {
      sw = bitmap.height * targetRatio;
      sx = (bitmap.width - sw) / 2;
    } else {
      sh = bitmap.width / targetRatio;
      sy = (bitmap.height - sh) / 2;
    }
    context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, spec.width, spec.height);
  } else {
    const scale = Math.min(spec.width / bitmap.width, spec.height / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    context.drawImage(bitmap, (spec.width - width) / 2, (spec.height - height) / 2, width, height);
  }
  return canvas;
}

/** Old SSC style forms want the name and the photo date under the photo, inside the picture. */
function drawCaption(canvas: OffscreenCanvas, caption: string): void {
  const context = canvas.getContext('2d')!;
  const strip = canvas.height * NAME_STRIP;
  context.fillStyle = '#ffffff';
  context.fillRect(0, canvas.height - strip, canvas.width, strip);
  let size = strip * NAME_TEXT;
  context.font = `700 ${size}px system-ui, sans-serif`;
  const width = context.measureText(caption).width;
  const room = canvas.width * NAME_MARGIN;
  if (width > room) size *= room / width;
  context.font = `700 ${size}px system-ui, sans-serif`;
  context.fillStyle = '#000000';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(caption, canvas.width / 2, canvas.height - strip / 2);
}

/**
 * Makes a JPEG at least `min` bytes by adding empty comment segments right after the start
 * marker. The picture does not change at all, only the file size.
 */
export function padJpeg(jpeg: Uint8Array, min: number): Uint8Array {
  const isJpeg = jpeg.length >= 2 && jpeg[0] === 0xff && jpeg[1] === 0xd8;
  if (!isJpeg || jpeg.length >= min) return jpeg;
  const parts: Uint8Array[] = [jpeg.subarray(0, 2)];
  let missing = min - jpeg.length;
  while (missing > 0) {
    const payload = Math.max(0, Math.min(missing - 4, JPEG_COMMENT_MAX));
    // A segment's length counts its own two length bytes.
    const length = payload + 2;
    const segment = new Uint8Array(4 + payload);
    segment.set([0xff, 0xfe, length >> 8, length & 0xff]);
    parts.push(segment);
    missing -= payload + 4;
  }
  parts.push(jpeg.subarray(2));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export interface ExamPhotoResult extends ToolResult {
  width: number;
  height: number;
}

export async function examPhoto(photo: PhotoInput, spec: PhotoSpec, caption: string | null, progress: Progress): Promise<ExamPhotoResult> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await decodeImage(new Blob([photo.bytes as BlobPart], { type: photo.type }));
  } catch {
    throw new AppError('error_not_image');
  }
  const limit = maxBytes(spec);
  const isJpeg = photo.bytes[0] === 0xff && photo.bytes[1] === 0xd8;
  // Making an already fitting JPEG again only makes it worse.
  if (isJpeg && !hasSize(spec) && !caption && photo.bytes.length <= limit && photo.bytes.length >= Math.max(1, minBytes(spec))) {
    const { width, height } = bitmap;
    bitmap.close();
    return { files: [{ name: photo.name, bytes: photo.bytes, mime: 'image/jpeg' }], notes: ['compress_already_small'], before: photo.bytes.length, width, height };
  }
  progress(0, 2);
  let canvas: OffscreenCanvas;
  if (hasSize(spec)) {
    canvas = sizedCanvas(bitmap, spec);
  } else {
    const size = fitInside(bitmap.width, bitmap.height, MAX_SIDE);
    canvas = drawFlattened(bitmap, size.width, size.height);
  }
  bitmap.close();
  if (caption) drawCaption(canvas, caption);
  const best = hasSize(spec)
    ? await searchSteps(QUALITY_STEPS.length, (index) => encodeJpeg(canvas, QUALITY_STEPS[index]!), limit)
    : await searchSteps(
        SHRINK_STEPS.length,
        async (index) => {
          const [scale, quality] = SHRINK_STEPS[index]!;
          if (scale === 1) return encodeJpeg(canvas, quality);
          const smaller = drawFlattened(canvas, Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
          return encodeJpeg(smaller, quality);
        },
        limit,
      );
  progress(2, 2);
  const padded = best.length < minBytes(spec);
  const notes: ToolResult['notes'] = [];
  if (best.length > limit) notes.push('compress_missed');
  else if (padded) notes.push('photo_padded');
  const { width, height } = await jpegSize(best, canvas);
  return {
    files: [{ name: renameWith(photo.name, '-small', '.jpg'), bytes: padded ? padJpeg(best, minBytes(spec)) : best, mime: 'image/jpeg' }],
    notes,
    before: photo.bytes.length,
    width,
    height,
  };
}

/** The scaled steps change the size, so it is read back from the result. */
async function jpegSize(bytes: Uint8Array, fallback: OffscreenCanvas): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: fallback.width, height: fallback.height };
  }
}
