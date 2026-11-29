/// <reference lib="webworker" />
import { toPayload, type ErrorPayload } from '../../core/errors';
import { evenLight, hasFix, otsu, packBits, paintPage, paperAt, PLAN_SIDE, planPage, sharpen, speckles, type CleanChoice, type CleanedPage, type CleanPlan, type SheetCut } from './scanClean';
import { findPapers, pageTurn, warpPaper, type Corners } from './scanCrop';

/**
 * Smart Page, one rendered page at a time: finds every sheet in it, cuts each out, turns it upright
 * and cleans it. It stays open for the whole PDF, so 70 pages do not start 70 workers. Two of these
 * run side by side while the next page renders. With `cut`, it redoes one sheet the way the user set.
 */
export interface CleanRequest {
  id: number;
  source: number;
  pixels: ArrayBuffer;
  width: number;
  height: number;
  choice: CleanChoice;
  cut?: SheetCut;
}

export type CleanReply = { id: number; pages: CleanedPage[] } | { id: number; error: ErrorPayload };

const JPEG_QUALITY = 0.8;
const PREVIEW_SIDE = 900;
const PREVIEW_QUALITY = 0.75;

/** The black and white line comes from Otsu, but stays sane on very light or very dark pages. */
const INK_MIN = 110;
const INK_MAX = 200;

function context(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const made = canvas.getContext('2d', { alpha: false });
  if (!made) throw new Error('no canvas');
  return made;
}

function canvasOf(image: ImageData): OffscreenCanvas {
  const canvas = new OffscreenCanvas(image.width, image.height);
  context(canvas).putImageData(image, 0, 0);
  return canvas;
}

/** A copy of the page with its long side PLAN_SIDE, for working things out quickly. */
function smallCopy(full: OffscreenCanvas): ImageData {
  const scale = PLAN_SIDE / Math.max(full.width, full.height);
  const width = Math.max(1, Math.round(full.width * scale));
  const height = Math.max(1, Math.round(full.height * scale));
  const small = context(new OffscreenCanvas(width, height));
  small.imageSmoothingQuality = 'high';
  small.drawImage(full, 0, 0, width, height);
  return small.getImageData(0, 0, width, height);
}

const toPixels = (corners: number[], width: number, height: number) => corners.map((value, index) => value * (index % 2 ? height : width)) as Corners;

/** Every sheet on the page with its turn, or the whole page when there is nothing to cut. */
function findCuts(page: OffscreenCanvas, choice: CleanChoice): SheetCut[] {
  const small = smallCopy(page);
  const sheets = hasFix(choice, 'crop') ? findPapers(small.data, small.width, small.height) : [];
  const shares: Array<number[] | null> = sheets.length ? sheets.map((c) => c.map((value, index) => value / (index % 2 ? small.height : small.width))) : [null];
  return shares.map((corners) => ({ corners, turn: hasFix(choice, 'straighten') ? turnOf(small, corners) : 0 }));
}

/**
 * Turns only a page lying on its side, and only when the margins are clear. Without a text reader
 * here, upside down is never guessed; the user can turn any page in the review.
 */
function turnOf(small: ImageData, corners: number[] | null): SheetCut['turn'] {
  const sheet = corners ? warpPaper(small.data, small.width, small.height, toPixels(corners, small.width, small.height)) : small;
  const guess = pageTurn(sheet.data, sheet.width, sheet.height);
  return guess.sideways && guess.sure ? guess.turn : 0;
}

function turned(image: ImageData, turn: SheetCut['turn']): ImageData {
  if (!turn) return image;
  const quarter = turn % 180 !== 0;
  const out = new OffscreenCanvas(quarter ? image.height : image.width, quarter ? image.width : image.height);
  const draw = context(out);
  draw.translate(out.width / 2, out.height / 2);
  draw.rotate((turn * Math.PI) / 180);
  draw.drawImage(canvasOf(image), -image.width / 2, -image.height / 2);
  return draw.getImageData(0, 0, out.width, out.height);
}

function planOf(full: OffscreenCanvas, choice: CleanChoice): CleanPlan {
  const small = smallCopy(full);
  return planPage(small.data, small.width, small.height, choice);
}

/** Lone specks turn into paper. Returns how many went. */
function clearSpecks(plan: CleanPlan, rgba: Uint8ClampedArray, width: number, height: number, dark: Uint8Array): number {
  const marks = speckles(dark, width, height);
  let count = 0;
  for (let at = 0; at < marks.length; at++) {
    if (!marks[at]) continue;
    const [red, green, blue] = paperAt(plan, at % width, Math.floor(at / width), width, height);
    rgba[at * 4] = red;
    rgba[at * 4 + 1] = green;
    rgba[at * 4 + 2] = blue;
    count++;
  }
  return count;
}

/** The page turned back by `tilt` degrees, corners filled with `fill`. */
function straightened(full: OffscreenCanvas, tilt: number, fill: [number, number, number]): OffscreenCanvas {
  const out = new OffscreenCanvas(full.width, full.height);
  const draw = context(out);
  draw.fillStyle = `rgb(${fill.join(',')})`;
  draw.fillRect(0, 0, out.width, out.height);
  draw.translate(out.width / 2, out.height / 2);
  draw.rotate((-tilt * Math.PI) / 180);
  draw.translate(-out.width / 2, -out.height / 2);
  draw.drawImage(full, 0, 0);
  return out;
}

async function jpegOf(canvas: OffscreenCanvas, side: number, quality: number): Promise<Uint8Array> {
  const scale = Math.min(1, side / Math.max(canvas.width, canvas.height));
  let source = canvas;
  if (scale < 1) {
    source = new OffscreenCanvas(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
    const draw = context(source);
    draw.imageSmoothingQuality = 'high';
    draw.drawImage(canvas, 0, 0, source.width, source.height);
  }
  const blob = await source.convertToBlob({ type: 'image/jpeg', quality });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Cuts one sheet out of the page, turns it and cleans it. The page's own pixels are not changed. */
async function cleanCut(photo: ImageData, source: number, cut: SheetCut, choice: CleanChoice): Promise<CleanedPage> {
  const cutOut = cut.corners
    ? warpPaper(photo.data, photo.width, photo.height, toPixels(cut.corners, photo.width, photo.height))
    : new ImageData(photo.data.slice(), photo.width, photo.height);
  const image = turned(cutOut, cut.turn);
  const { width, height } = image;
  const full = canvasOf(image);
  const plan = planOf(full, choice);
  const base = { width, height, blank: plan.blank, source, cut };
  const same = async (): Promise<CleanedPage> => ({ ...base, kind: 'same', bytes: null, found: false, preview: await jpegOf(full, PREVIEW_SIDE, PREVIEW_QUALITY) });
  const dots = hasFix(choice, 'dots');
  // Cutting, turning, light, dirt or a tilt always change the page. With only specks, it depends on finding any.
  const sure = cut.corners !== null || cut.turn !== 0 || evenLight(choice) || plan.found || plan.tilt !== 0;
  if (!sure && !dots) return same();
  const dark = dots ? new Uint8Array(width * height) : null;
  const counts = paintPage(plan, image.data, width, height, dark);
  const specks = dark ? clearSpecks(plan, image.data, width, height, dark) : 0;
  if (!sure && specks === 0) return same();
  sharpen(image.data, width, height, plan);
  context(full).putImageData(image, 0, 0);
  const page = plan.tilt !== 0 ? straightened(full, plan.tilt, plan.paper) : full;
  const preview = await jpegOf(page, PREVIEW_SIDE, PREVIEW_QUALITY);
  const found = plan.found;
  if (choice.blackWhite) {
    const pixels = page === full ? image.data : context(page).getImageData(0, 0, width, height).data;
    const limit = Math.min(INK_MAX, Math.max(INK_MIN, otsu(counts)));
    return { ...base, kind: 'bits', bytes: packBits(pixels, width, height, limit), found, preview };
  }
  return { ...base, kind: 'jpeg', bytes: await jpegOf(page, Infinity, JPEG_QUALITY), found, preview };
}

async function clean(request: CleanRequest): Promise<CleanedPage[]> {
  const photo = new ImageData(new Uint8ClampedArray(request.pixels), request.width, request.height);
  const cuts = request.cut ? [request.cut] : findCuts(canvasOf(photo), request.choice);
  const pages: CleanedPage[] = [];
  for (const cut of cuts) pages.push(await cleanCut(photo, request.source, cut, request.choice));
  return pages;
}

self.onmessage = async (event: MessageEvent<CleanRequest>) => {
  const { id } = event.data;
  try {
    const pages = await clean(event.data);
    const transfer = pages.flatMap((page) => [page.preview.buffer as ArrayBuffer, ...(page.bytes ? [page.bytes.buffer as ArrayBuffer] : [])]);
    self.postMessage({ id, pages } satisfies CleanReply, transfer);
  } catch (error) {
    self.postMessage({ id, error: toPayload(error) } satisfies CleanReply);
  }
};
