import { PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFDocument } from '@cantoo/pdf-lib';
import { renameWith } from '../../core/format';
import type { MessageKey } from '../../core/i18n';
import { drawFlattened, encodeJpeg } from './images';
import { loadPdf, type PdfInput, type Progress, type ToolResult } from './pdfOps';

/**
 * Compress PDF, like the app's PdfTools.compress: photos inside the PDF are made smaller step by
 * step until the file fits the target. Text and vector drawings stay sharp because only images
 * are touched. Steps are [scale, JPEG quality], gentle first.
 */
export const COMPRESS_STEPS: Array<[number, number]> = [
  [1, 0.7],
  [0.8, 0.6],
  [0.65, 0.5],
  [0.5, 0.42],
  [0.4, 0.32],
  [0.3, 0.25],
];
const MAX_PASSES = 3;
/** Tiny images (icons, bullets) are not worth touching. */
const MIN_IMAGE_PIXELS = 10_000;

interface ImageRef {
  ref: PDFRef;
  width: number;
  height: number;
}

const name = (value: string) => PDFName.of(value);

function numberOf(dict: PDFDict, key: string): number {
  const value = dict.get(name(key));
  return value instanceof PDFNumber ? value.asNumber() : 0;
}

function filterOf(dict: PDFDict): string | null {
  const value = dict.get(name('Filter'));
  if (value instanceof PDFName) return value.decodeText();
  if (value instanceof PDFArray && value.size() === 1) {
    const only = value.get(0);
    return only instanceof PDFName ? only.decodeText() : null;
  }
  return value === undefined ? 'None' : null;
}

/** Number of colour channels for colour spaces we can decode, else 0. */
function channelsOf(doc: PDFDocument, dict: PDFDict): number {
  let space = dict.get(name('ColorSpace'));
  if (space instanceof PDFRef) space = doc.context.lookup(space);
  if (space instanceof PDFName) {
    const text = space.decodeText();
    return text === 'DeviceRGB' ? 3 : text === 'DeviceGray' ? 1 : 0;
  }
  if (space instanceof PDFArray && space.get(0) === name('ICCBased')) {
    const profile = doc.context.lookup(space.get(1));
    const n = profile instanceof PDFRawStream ? numberOf(profile.dict, 'N') : 0;
    return n === 3 || n === 1 ? n : 0;
  }
  return 0;
}

/** Images we can safely re-encode. Masks and images used as masks are left alone. */
function findImages(doc: PDFDocument): ImageRef[] {
  const masks = new Set<string>();
  const candidates: ImageRef[] = [];
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const dict = object.dict;
    if (dict.get(name('Subtype')) !== name('Image')) continue;
    for (const key of ['SMask', 'Mask']) {
      const mask = dict.get(name(key));
      if (mask instanceof PDFRef) masks.add(mask.toString());
    }
    if (dict.get(name('ImageMask')) === PDFBool.True) continue;
    const width = numberOf(dict, 'Width');
    const height = numberOf(dict, 'Height');
    if (width * height < MIN_IMAGE_PIXELS) continue;
    candidates.push({ ref, width, height });
  }
  return candidates.filter((image) => !masks.has(image.ref.toString()));
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reverses PNG row filters (Predictor 10-15), common in scanned PDFs. */
function unpredict(data: Uint8Array, width: number, channels: number): Uint8Array {
  const rowBytes = width * channels;
  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  for (let row = 0; row < rows; row++) {
    const filter = data[row * (rowBytes + 1)]!;
    const source = row * (rowBytes + 1) + 1;
    const target = row * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[source + x]!;
      const left = x >= channels ? out[target + x - channels]! : 0;
      const up = row > 0 ? out[target - rowBytes + x]! : 0;
      const upLeft = row > 0 && x >= channels ? out[target - rowBytes + x - channels]! : 0;
      let value: number;
      switch (filter) {
        case 1:
          value = raw + left;
          break;
        case 2:
          value = raw + up;
          break;
        case 3:
          value = raw + ((left + up) >> 1);
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          value = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default:
          value = raw;
      }
      out[target + x] = value & 0xff;
    }
  }
  return out;
}

async function decodeStream(doc: PDFDocument, stream: PDFRawStream, width: number, height: number): Promise<ImageBitmap | null> {
  const dict = stream.dict;
  const filter = filterOf(dict);
  if (filter === 'DCTDecode') {
    let space = dict.get(name('ColorSpace'));
    if (space instanceof PDFRef) space = doc.context.lookup(space);
    if (space === name('DeviceCMYK') || dict.has(name('Decode'))) return null;
    return createImageBitmap(new Blob([stream.contents as BlobPart], { type: 'image/jpeg' })).catch(() => null);
  }
  if (filter !== 'FlateDecode' || numberOf(dict, 'BitsPerComponent') !== 8 || dict.has(name('Decode'))) return null;
  const channels = channelsOf(doc, dict);
  if (!channels) return null;
  let data = await inflate(stream.contents).catch(() => null);
  if (!data) return null;
  let parms = dict.get(name('DecodeParms'));
  if (parms instanceof PDFRef) parms = doc.context.lookup(parms);
  const predictor = parms instanceof PDFDict ? numberOf(parms, 'Predictor') : 0;
  if (predictor >= 10) data = unpredict(data, width, channels);
  else if (predictor > 1) return null;
  if (data.length < width * height * channels) return null;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let pixel = 0, at = 0; pixel < width * height; pixel++, at += channels) {
    const out = pixel * 4;
    if (channels === 1) {
      rgba[out] = rgba[out + 1] = rgba[out + 2] = data[at]!;
    } else {
      rgba[out] = data[at]!;
      rgba[out + 1] = data[at + 1]!;
      rgba[out + 2] = data[at + 2]!;
    }
    rgba[out + 3] = 255;
  }
  return createImageBitmap(new ImageData(rgba, width, height));
}

interface Attempt {
  bytes: Uint8Array;
  touched: number;
}

async function attempt(input: PdfInput, step: [number, number], onImage: () => void): Promise<Attempt> {
  const doc = await loadPdf(input, 'modify');
  const images = findImages(doc);
  let touched = 0;
  for (const image of images) {
    onImage();
    const stream = doc.context.lookup(image.ref);
    if (!(stream instanceof PDFRawStream)) continue;
    const bitmap = await decodeStream(doc, stream, image.width, image.height).catch(() => null);
    if (!bitmap) continue;
    const width = Math.max(1, Math.round(image.width * step[0]));
    const height = Math.max(1, Math.round(image.height * step[0]));
    const jpeg = await encodeJpeg(drawFlattened(bitmap, width, height), step[1]);
    bitmap.close();
    if (jpeg.length >= stream.contents.length) continue;
    const dict: Record<string, unknown> = {
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'DCTDecode',
    };
    const smask = stream.dict.get(name('SMask'));
    if (smask) dict.SMask = smask;
    const replacement = doc.context.stream(jpeg, dict as never);
    doc.context.assign(image.ref, replacement);
    touched++;
  }
  return { bytes: await doc.save({ useObjectStreams: true }), touched };
}

export async function countImages(input: PdfInput): Promise<number> {
  return findImages(await loadPdf(input, 'none')).length;
}

/** `target` 0 means "as small as possible". */
export async function compress(input: PdfInput, target: number, progress: Progress): Promise<ToolResult> {
  const before = input.bytes.length;
  const original = () => ({ name: input.name, bytes: input.bytes, mime: 'application/pdf' });
  if (target > 0 && before <= target) return { files: [original()], notes: ['compress_already_small'], before };

  const imageCount = await countImages(input);
  const notes: MessageKey[] = [];
  const outName = renameWith(input.name, '-compressed', '.pdf');
  if (imageCount === 0) {
    // No photos: only a cleaner save, which still helps some files a little.
    const plain = await loadPdf(input, 'modify');
    const bytes = await plain.save({ useObjectStreams: true });
    notes.push('compress_no_images');
    if (bytes.length >= before) return { files: [original()], notes, before };
    return { files: [{ name: outName, bytes, mime: 'application/pdf' }], notes, before };
  }

  const totalWork = imageCount * MAX_PASSES;
  let done = 0;
  const tick = () => progress(Math.min(done++, totalWork), totalWork);

  let best: Uint8Array | null = null;
  if (target === 0) {
    best = (await attempt(input, COMPRESS_STEPS[COMPRESS_STEPS.length - 1]!, tick)).bytes;
  } else {
    // Binary search for the gentlest step that fits: at most three tries.
    let low = 0;
    let high = COMPRESS_STEPS.length - 1;
    let smallest: Uint8Array | null = null;
    for (let pass = 0; pass < MAX_PASSES && low <= high; pass++) {
      const middle = pass === MAX_PASSES - 1 && !best ? high : (low + high) >> 1;
      const result = await attempt(input, COMPRESS_STEPS[middle]!, tick);
      if (!smallest || result.bytes.length < smallest.length) smallest = result.bytes;
      if (result.bytes.length <= target) {
        best = result.bytes;
        high = middle - 1;
      } else {
        low = middle + 1;
      }
    }
    if (!best) {
      best = smallest;
      notes.push('compress_missed');
    }
  }
  progress(totalWork, totalWork);
  if (!best || best.length >= before) {
    if (!notes.includes('compress_missed')) notes.push('compress_missed');
    return { files: [original()], notes, before };
  }
  return { files: [{ name: outName, bytes: best, mime: 'application/pdf' }], notes, before };
}
