/**
 * The scan cleaning engine, ported from the app's ScanClean.kt. No model, just arithmetic, so it
 * adds only a few KB.
 *
 * On a small copy of the page it first works out what the paper should look like everywhere. Large
 * things that are not paper (a finger, the table, an edge shadow, punch holes) are found and divided
 * by their own colour, so they turn into paper while thin text on top of them stays. The rest of the
 * page is divided by the paper colour, which evens out the light. `paintPage` then spreads this map
 * over the full-size page.
 */

export type CleanFix = 'crop' | 'edges' | 'holes' | 'light' | 'straighten' | 'dots' | 'blank';

/** In the order the chips show. Blank page removal is off unless asked for. */
export const CLEAN_FIXES: readonly CleanFix[] = ['crop', 'edges', 'holes', 'light', 'straighten', 'dots', 'blank'];
/** Colours stay as they were unless asked: white paper and darker ink only with 'light' or black and white. */
export const DEFAULT_FIXES: readonly CleanFix[] = ['crop', 'edges', 'holes', 'straighten', 'dots'];

export interface CleanChoice {
  fixes: CleanFix[];
  blackWhite: boolean;
}

export const hasFix = (choice: CleanChoice, fix: CleanFix): boolean => choice.fixes.includes(fix);

/** Black and white without evening the light gives black blotches, so it always comes along. */
export const evenLight = (choice: CleanChoice): boolean => hasFix(choice, 'light') || choice.blackWhite;

/**
 * How a sheet was cut from a page: `corners` as shares of the rendered page (0 to 1; x0, y0 ... x3, y3,
 * top left first, clockwise), null for the whole page; `turn` clockwise degrees to make it upright.
 */
export interface SheetCut {
  corners: number[] | null;
  turn: 0 | 90 | 180 | 270;
}

/**
 * One page for the review and the PDF. `same` keeps the original page untouched; `bits` is packed
 * 1-bit black and white. `source` is the page it came from; one page can give several sheets.
 * `keep` is the user's "keep as it was".
 */
export interface CleanedPage {
  kind: 'same' | 'jpeg' | 'bits';
  bytes: Uint8Array | null;
  width: number;
  height: number;
  blank: boolean;
  found: boolean;
  source: number;
  cut: SheetCut;
  /** A small JPEG for the review screen. */
  preview: Uint8Array;
  keep?: boolean;
}

/** Long side of the small copy the page is studied on: about 2 pixels per mm on A4, enough for a finger. */
export const PLAN_SIDE = 640;

export interface CleanPlan {
  width: number;
  height: number;
  /** R G B in a row: the colour each pixel is divided by. */
  divide: Float32Array;
  /** R G B in a row: the colour after dividing. Null means white paper. */
  target: Float32Array | null;
  /**
   * How much of each pixel stays exactly as it was, 0 to 1: drawings, logos, stamps and signatures.
   * Null when there are none.
   */
  protect: Float32Array | null;
  /**
   * How much of each pixel is painted over with paper, 0 to 1. Fingers, holes and the table hide
   * the page completely, so nothing under them can be kept. Null when there are none.
   */
  fill: Float32Array | null;
  /** Text lines slope by this many degrees; turning back by it straightens the page. */
  tilt: number;
  /** A finger, edge or hole was found and filled. */
  found: boolean;
  /** Almost nothing is written on the page. */
  blank: boolean;
  /** Ink gets darker than in the photo (white paper results only); otherwise it keeps its own darkness. */
  deepenInk: boolean;
  /** The colour the paper ends up: white, its own colour evenly lit, or as it was. For the corners left after turning. */
  paper: [number, number, number];
}

const CHANNELS = 3;
const LEVELS = 256;

/** Wider than a text stroke: anything thinner is left out of the paper map. Share of the short side. */
const TEXT_REACH = 0.007;

/** Paper colour is measured in cells this big, then taken from the brightest cell nearby. */
const PAPER_BLOCKS = 48;
const PAPER_REACH = 3;

/** Paper's tint is learnt from this brightest share of the page, sampled every few pixels. */
const BRIGHT_SHARE = 0.25;
const PAPER_SAMPLE_STEP = 7;

/** A pixel whose tint is this close to the paper's (as shares of r+g+b) can be paper. */
const PAPER_TINT = 0.04;

/** This much darker than paper is "not paper". Otsu picks the line within these bounds. */
const MIN_DIFF = 28;
const MAX_DIFF = 90;
const COLOR_WEIGHT = 1;

/** Weaker not-paper touching a sure piece belongs to it, like the light middle of a finger. */
const WEAK_SHARE = 0.6;
const MIN_WEAK = 20;

/** Grow the found area a little and soften its edge, so no outline is left. */
/**
 * Shading (a phone's or hand's shadow, uneven light) is anything darker than the paper but not much:
 * between these shares of the paper's brightness it is divided by its own colour and turns smoothly
 * into paper, text on it kept. Darker than that (logo, thick ink) is real content and stays.
 */
const SHADE_FLOOR = 0.3;
const SHADE_FULL = 0.45;

/**
 * A shadow keeps the paper's tint and is only darker. Something with its own colour (a blue band, a
 * pink ticket, a photo) is content, keeps its colour and is not treated as shade.
 */
const TINT_MIN = 0.03;
const TINT_MAX = 0.06;

/** Paper this colourful (yellow bill, pink ticket) keeps its colour in a colour result, just evenly lit. */
const COLOURED_PAPER = 0.15;

const NOISE_GROW = 2;

/**
 * Drawings, logos, stamps and signatures are ink pieces bigger than a line of text both ways (share
 * of the short side), unlike a table, which is mostly long straight ruled lines.
 */
const PROTECT_INK = 0.7;
const TEXT_SIZE = 0.035;
const RULE_LENGTH = 0.1;
const RULE_SHARE = 0.5;
const PROTECT_PAD = 2;

/** Only real edges are sharpened, not flat paper grain: this far from the 3x3 average at least. */
const SHARPEN_EDGE = 4;
const FILL_GROW = 1;
const FEATHER = 2;
const EDGE_DARKEN = 2;

/** A pixel this much darker than the paper under it is ink. */
export const DARK_SHARE = 0.55;

/** Anything within this band of the edge touches the page edge. */
const EDGE_MARGIN = 0.01;

/** Anything bigger is part of the page, like a full-page photo. */
const MAX_NOISE_SHARE = 0.6;

/** Coming in no deeper than this from the edge makes a strip: table, shadow, black border. */
const STRIP_DEPTH = 0.12;

/**
 * A finger: this deep from the edge at most, this big at most, far thicker than text, and with a
 * round tip. A printed box has all four corners full.
 */
const FINGER_DEPTH = 0.45;
const FINGER_SHARE = 0.25;
const FINGER_THICKNESS = 0.012;
const CORNER_SIDE = 4;
const CORNER_FULL = 0.8;
const BOX_CORNERS = 4;

/** A table showing on all sides makes a frame that does not reach the middle. */
const FRAME_EDGES = 2;
const FRAME_FILL = 0.6;

/** Punch holes: round, a set size, near an edge. */
const HOLE_BAND = 0.15;
const HOLE_MIN = 0.015;
const HOLE_MAX = 0.07;
const HOLE_ROUND_MIN = 0.6;
const HOLE_ROUND_MAX = 1.8;
const HOLE_ASPECT = 1.7;

/**
 * Dirt with less ink-like pixels than this hides the page fully. Inside a deep shadow text is faint,
 * so here anything a little darker than its surroundings counts: a finger is smooth, shadowed text is not.
 */
const SOLID_INK = 0.03;
const SOLID_TEXTURE = 0.8;

/** A hole closed in by dirt up to this share of the dirt's size is filled too. */
const HOLE_FILL = 0.3;

/** Chamfer distance: 3 for a straight step, 4 for a diagonal one. */
const STEP = 3;
const DIAGONAL = 4;

const MAX_TILT = 5;
const TILT_STEP = 0.25;
const FINE_STEP = 0.05;
const MIN_TILT = 0.3;
const TILT_GAIN = 1.04;
const MIN_TEXT_POINTS = 300;
const MAX_TEXT_POINTS = 40_000;

/** A page with less ink than this is blank. */
const BLANK_SHARE = 0.0015;

/**
 * Evening the light lifts the paper to white and would lift the text to grey with it. So ink goes
 * through a curve that makes it a little darker than in the photo, faint print included; never
 * lighter. Below INK_FULL of the paper's brightness a pixel is fully ink, above INK_NONE it is paper,
 * and between them it blends, so letter edges stay smooth.
 */
const INK_FULL = 0.62;
const INK_NONE = 0.86;
const INK_GAMMA = 2;
const INK_CURVE = Float32Array.from({ length: 256 }, (_, value) => 255 * (value / 255) ** INK_GAMMA);

/** A light unsharp mask, so letters stay crisp after the page is straightened. */
const SHARPEN = 0.6;

/** After evening the light, faint paper stains turn white and text gets a little darker. */
const LEVEL_SCALE = 255 / 238;

export const luma = (red: number, green: number, blue: number): number => (red * 77 + green * 150 + blue * 29) >> 8;

/** `rgba` is the small copy, `width` x `height`, as canvas ImageData gives it. */
export function planPage(rgba: Uint8ClampedArray, width: number, height: number, choice: CleanChoice): CleanPlan {
  const size = width * height;
  const shortSide = Math.min(width, height);
  const reach = Math.max(1, Math.round(shortSide * TEXT_REACH));
  const block = Math.max(1, Math.floor(shortSide / PAPER_BLOCKS));
  const closed = [0, 1, 2].map((c) => closing(channel(rgba, c), width, height, reach));
  const { mask: paperish, look } = paperTint(closed, size);
  const paper = closed.map((values) => paperOf(values, paperish, width, height, block));

  const diff = new Int32Array(size);
  const [pr, pg, pb] = paper as [Int32Array, Int32Array, Int32Array];
  const [cr, cg, cb] = closed as [Int32Array, Int32Array, Int32Array];
  for (let i = 0; i < size; i++) {
    // Darker counts fully; a different colour (skin, wood) a little less.
    const darker = luma(pr[i]!, pg[i]!, pb[i]!) - luma(cr[i]!, cg[i]!, cb[i]!);
    const color = Math.max(Math.abs(pr[i]! - cr[i]!), Math.abs(pg[i]! - cg[i]!), Math.abs(pb[i]! - cb[i]!));
    diff[i] = Math.max(darker, Math.floor(color * COLOR_WEIGHT));
  }
  const limit = Math.min(MAX_DIFF, Math.max(MIN_DIFF, otsu(histogram(diff))));
  const big = new Uint8Array(size);
  for (let i = 0; i < size; i++) big[i] = diff[i]! > limit ? 1 : 0;
  const noise = new Uint8Array(size);
  const solid = new Uint8Array(size);
  const ground = new Int32Array(size);
  for (let i = 0; i < size; i++) ground[i] = luma(cr[i]!, cg[i]!, cb[i]!);
  const found = markNoise({ big, width, height, rgba, ground }, choice, noise, solid);
  // Dirt is told by its dark core alone, so a shadow joined to a finger cannot hide the finger.
  // Then it spreads into the lighter rest of itself, like the middle of a finger.
  if (found) growWeak(noise, diff, width, height, Math.max(MIN_WEAK, limit * WEAK_SHARE));

  const divide = new Float32Array(size * CHANNELS);
  const alpha = found ? feather(noise, width, height, NOISE_GROW) : null;
  const fill = found && solid.includes(1) ? feather(solid, width, height, FILL_GROW) : null;
  const near = found ? closed.map((values) => extreme(values, width, height, EDGE_DARKEN, false)) : null;
  for (let i = 0; i < size; i++) {
    const a = alpha ? alpha[i]! : 0;
    const ratio = ground[i]! / Math.max(1, luma(pr[i]!, pg[i]!, pb[i]!));
    const sumP = pr[i]! + pg[i]! + pb[i]! + 1;
    const sumC = cr[i]! + cg[i]! + cb[i]! + 1;
    const tint = Math.max(Math.abs(cr[i]! / sumC - pr[i]! / sumP), Math.abs(cg[i]! / sumC - pg[i]! / sumP), Math.abs(cb[i]! / sumC - pb[i]! / sumP));
    const neutral = Math.min(1, Math.max(0, (TINT_MAX - tint) / (TINT_MAX - TINT_MIN)));
    const shade = Math.min(1, Math.max(0, (ratio - SHADE_FLOOR) / (SHADE_FULL - SHADE_FLOOR))) * neutral;
    for (let c = 0; c < CHANNELS; c++) {
      const flat = paper[c]![i]!;
      const keep = flat + (Math.min(flat, closed[c]![i]!) - flat) * shade;
      divide[i * CHANNELS + c] = near ? keep + (near[c]![i]! - keep) * a : keep;
    }
  }
  const bright = choice.blackWhite ? null : brightPaper(averageColor(paper));
  // Without even light, shadows and fingers turn into the paper's own colour and the rest stays.
  const tone = evenLight(choice) ? bright : look;
  let target: Float32Array | null = null;
  if (tone) {
    target = new Float32Array(size * CHANNELS);
    for (let i = 0; i < size * CHANNELS; i++) target[i] = tone[i % CHANNELS]!;
  }
  const result: [number, number, number] = tone ?? [255, 255, 255];

  const every = Math.max(1, Math.floor(size / MAX_TEXT_POINTS));
  const text = textPoints(rgba, closed, big, width, every);
  const tilt = hasFix(choice, 'straighten') ? tiltOf(text, width, height) : 0;
  const blank = (text.length / 2) * every < size * BLANK_SHARE;
  const protect = protectedContent(rgba, ground, width, height, noise);
  if (protect && alpha) for (let i = 0; i < size; i++) protect[i]! *= 1 - Math.min(1, alpha[i]!);
  return { width, height, divide, target, protect, fill, tilt, found, blank, deepenInk: evenLight(choice), paper: result };
}

/** Spreads `big` into touching pixels that differ from paper by more than `weak`. */
function growWeak(big: Uint8Array, diff: Int32Array, width: number, height: number, weak: number): void {
  const queue = new Int32Array(big.length);
  let tail = 0;
  for (let at = 0; at < big.length; at++) if (big[at]) queue[tail++] = at;
  const visit = (at: number) => {
    if (!big[at] && diff[at]! > weak) {
      big[at] = 1;
      queue[tail++] = at;
    }
  };
  for (let head = 0; head < tail; head++) {
    const at = queue[head]!;
    const x = at % width;
    if (x > 0) visit(at - 1);
    if (x < width - 1) visit(at + 1);
    if (at >= width) visit(at - width);
    if (at < (height - 1) * width) visit(at + width);
  }
}

function channel(rgba: Uint8ClampedArray, c: number): Int32Array {
  const out = new Int32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4 + c]!;
  return out;
}

/** Thin dark things (text) vanish; big dark things (finger, table) keep their shape. */
function closing(values: Int32Array, width: number, height: number, reach: number): Int32Array {
  return extreme(extreme(values, width, height, reach, true), width, height, reach, false);
}

/**
 * Largest or smallest value in a square `reach` pixels around. Rows first, then whole rows at a time
 * for the columns, so memory is read in order and it stays fast.
 */
export function extreme(values: Int32Array, width: number, height: number, reach: number, max: boolean): Int32Array {
  const across = new Int32Array(values.length);
  for (let y = 0; y < height; y++) {
    const base = y * width;
    for (let x = 0; x < width; x++) {
      const to = base + Math.min(width - 1, x + reach);
      let k = base + Math.max(0, x - reach);
      let best = values[k]!;
      if (max) for (k++; k <= to; k++) best = values[k]! > best ? values[k]! : best;
      else for (k++; k <= to; k++) best = values[k]! < best ? values[k]! : best;
      across[base + x] = best;
    }
  }
  const out = new Int32Array(values.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const from = Math.max(0, y - reach);
    const to = Math.min(height - 1, y + reach);
    out.set(across.subarray(from * width, from * width + width), row);
    for (let k = from + 1; k <= to; k++) {
      const src = k * width;
      if (max) for (let x = 0; x < width; x++) out[row + x] = across[src + x]! > out[row + x]! ? across[src + x]! : out[row + x]!;
      else for (let x = 0; x < width; x++) out[row + x] = across[src + x]! < out[row + x]! ? across[src + x]! : out[row + x]!;
    }
  }
  return out;
}

/**
 * Drawings, logos, stamps and signatures, which stay exactly as they were: pieces of ink bigger than a
 * line of text both ways that are not mostly long straight lines (a table). Dirt is never protected.
 */
function protectedContent(rgba: Uint8ClampedArray, ground: Int32Array, width: number, height: number, noise: Uint8Array): Float32Array | null {
  const size = width * height;
  const ink = new Uint8Array(size);
  for (let i = 0; i < size; i++) ink[i] = !noise[i] && luma(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!) < ground[i]! * PROTECT_INK ? 1 : 0;
  const short = Math.min(width, height);
  const rule = short * RULE_LENGTH;
  const onRule = ruledLines(ink, width, height, rule);
  const textMax = short * TEXT_SIZE;
  const mark = new Uint8Array(size);
  const seen = new Uint8Array(size);
  const queue = new Int32Array(size);
  let any = false;
  for (let start = 0; start < size; start++) {
    if (!ink[start] || seen[start]) continue;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let [left, right, top, bottom, ruled] = [width, 0, height, 0, 0];
    for (let head = 0; head < tail; head++) {
      const at = queue[head]!;
      const x = at % width;
      const y = Math.floor(at / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      ruled += onRule[at]!;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const near = ny * width + nx;
          if (ink[near] && !seen[near]) {
            seen[near] = 1;
            queue[tail++] = near;
          }
        }
      }
    }
    const big = right - left + 1 > textMax && bottom - top + 1 > textMax;
    if (!big || ruled > tail * RULE_SHARE) continue;
    any = true;
    for (let y = Math.max(0, top - PROTECT_PAD); y <= Math.min(height - 1, bottom + PROTECT_PAD); y++) {
      mark.fill(1, y * width + Math.max(0, left - PROTECT_PAD), y * width + Math.min(width - 1, right + PROTECT_PAD) + 1);
    }
  }
  return any ? feather(mark, width, height, 0) : null;
}

/** 1 where a pixel lies on a straight run of ink at least `length` long, across or down. */
function ruledLines(ink: Uint8Array, width: number, height: number, length: number): Uint8Array {
  const out = new Uint8Array(ink.length);
  for (let y = 0; y < height; y++) {
    let from = -1;
    for (let x = 0; x <= width; x++) {
      const lit = x < width && ink[y * width + x];
      if (lit && from < 0) from = x;
      if (!lit && from >= 0) {
        if (x - from >= length) out.fill(1, y * width + from, y * width + x);
        from = -1;
      }
    }
  }
  for (let x = 0; x < width; x++) {
    let from = -1;
    for (let y = 0; y <= height; y++) {
      const lit = y < height && ink[y * width + x];
      if (lit && from < 0) from = y;
      if (!lit && from >= 0) {
        if (y - from >= length) for (let k = from; k < y; k++) out[k * width + x] = 1;
        from = -1;
      }
    }
  }
  return out;
}

/**
 * Which pixels have the paper's tint: the tint of the brighter quarter of the page, give or take
 * PAPER_TINT. A blue band, a skin-coloured finger or a photo do not, so they never pass for paper.
 */
function paperTint(closed: Int32Array[], size: number): { mask: Uint8Array; look: [number, number, number] } {
  const [r, g, b] = closed as [Int32Array, Int32Array, Int32Array];
  const counts = new Int32Array(LEVELS);
  for (let i = 0; i < size; i++) counts[luma(r[i]!, g[i]!, b[i]!)]!++;
  let level = LEVELS - 1;
  for (let seen = 0; level > 0 && seen < size * BRIGHT_SHARE; level--) seen += counts[level]!;
  const reds: number[] = [];
  const greens: number[] = [];
  const looks: [number[], number[], number[]] = [[], [], []];
  for (let i = 0; i < size; i += PAPER_SAMPLE_STEP) {
    if (luma(r[i]!, g[i]!, b[i]!) < level) continue;
    const sum = r[i]! + g[i]! + b[i]! + 1;
    reds.push(r[i]! / sum);
    greens.push(g[i]! / sum);
    looks[0].push(r[i]!);
    looks[1].push(g[i]!);
    looks[2].push(b[i]!);
  }
  const median = (values: number[]) => values.sort((p, q) => p - q)[Math.floor(values.length / 2)] ?? 1 / 3;
  const red = median(reds);
  const green = median(greens);
  const mask = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const sum = r[i]! + g[i]! + b[i]! + 1;
    mask[i] = Math.abs(r[i]! / sum - red) < PAPER_TINT && Math.abs(g[i]! / sum - green) < PAPER_TINT ? 1 : 0;
  }
  // The paper's own colour where it is lit best: what shadows and fingers turn into in a colour result.
  const look = looks.map((values) => median(values) ?? 255) as [number, number, number];
  return { mask, look };
}

/**
 * The paper colour everywhere: brightest paper-tinted pixel in each cell, cells with none filled from
 * their neighbours, then brightest nearby (so the paper under a finger is known too), then smoothed.
 * Slow changes in light stay in, so dividing removes them; coloured blocks stay out, so keep their colour.
 */
function paperOf(closed: Int32Array, paperish: Uint8Array, width: number, height: number, block: number): Int32Array {
  const cols = Math.ceil(width / block);
  const rows = Math.ceil(height / block);
  const coarse = new Int32Array(cols * rows).fill(-1);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / block) * cols;
    for (let x = 0; x < width; x++) {
      if (!paperish[y * width + x]) continue;
      const cell = row + Math.floor(x / block);
      coarse[cell] = Math.max(coarse[cell]!, closed[y * width + x]!);
    }
  }
  fillEmpty(coarse, cols, rows);
  const bright = extreme(coarse, cols, rows, PAPER_REACH, true);
  return upsample(boxBlur(boxBlur(bright, cols, rows), cols, rows), cols, rows, width, height, block);
}

/** Cells with no paper (-1) take the average of filled neighbours, round after round. */
function fillEmpty(cells: Int32Array, cols: number, rows: number): void {
  if (!cells.some((value) => value >= 0)) {
    cells.fill(255);
    return;
  }
  while (cells.some((value) => value < 0)) {
    const before = cells.slice();
    for (let at = 0; at < cells.length; at++) {
      if (before[at]! >= 0) continue;
      const x = at % cols;
      const y = Math.floor(at / cols);
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const value = before[ny * cols + nx]!;
          if (value >= 0) {
            sum += value;
            count++;
          }
        }
      }
      if (count) cells[at] = Math.round(sum / count);
    }
  }
}

function boxBlur(values: Int32Array, width: number, height: number): Int32Array {
  const out = new Int32Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
            sum += values[ny * width + nx]!;
            count++;
          }
        }
      }
      out[y * width + x] = Math.floor(sum / count);
    }
  }
  return out;
}

/** Straight-line fill between cells. A cell's colour belongs at its middle. */
function upsample(coarse: Int32Array, cols: number, rows: number, width: number, height: number, block: number): Int32Array {
  const out = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    const fy = Math.min(rows - 1, Math.max(0, (y + 0.5) / block - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, rows - 1);
    const ty = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(cols - 1, Math.max(0, (x + 0.5) / block - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(x0 + 1, cols - 1);
      const tx = fx - x0;
      const top = coarse[y0 * cols + x0]! + (coarse[y0 * cols + x1]! - coarse[y0 * cols + x0]!) * tx;
      const bottom = coarse[y1 * cols + x0]! + (coarse[y1 * cols + x1]! - coarse[y1 * cols + x0]!) * tx;
      out[y * width + x] = Math.round(top + (bottom - top) * ty);
    }
  }
  return out;
}

function histogram(values: Int32Array): Int32Array {
  const counts = new Int32Array(LEVELS);
  for (const value of values) counts[Math.min(LEVELS - 1, Math.max(0, value))]!++;
  return counts;
}

/** The best line to split counts into two groups. */
export function otsu(counts: ArrayLike<number>): number {
  let total = 0;
  let sumAll = 0;
  for (let level = 0; level < counts.length; level++) {
    total += counts[level]!;
    sumAll += level * counts[level]!;
  }
  if (total === 0) return 0;
  let sumLow = 0;
  let low = 0;
  let best = 0;
  let limit = 0;
  for (let level = 0; level < counts.length; level++) {
    low += counts[level]!;
    if (low === 0) continue;
    const high = total - low;
    if (high === 0) break;
    sumLow += level * counts[level]!;
    const gap = sumLow / low - (sumAll - sumLow) / high;
    const between = low * high * gap * gap;
    if (between > best) {
      best = between;
      limit = level;
    }
  }
  return limit;
}

/** One "not paper" piece and what it looks like. */
interface Blob {
  pixels: Int32Array;
  count: number;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  thickness: number;
}

/** The small page as markNoise needs it. `ground` is the brightness of the page with the text taken out. */
interface Sheet {
  big: Uint8Array;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  ground: Int32Array;
}

/**
 * Finds the not-paper pieces and marks the dirt among them in `noise`. Dirt that hides the page
 * fully (no text shows through it) also goes in `solid`. True if any dirt was found.
 */
function markNoise(sheet: Sheet, choice: CleanChoice, noise: Uint8Array, solid: Uint8Array): boolean {
  const { big, width, height } = sheet;
  const edges = hasFix(choice, 'edges');
  const holes = hasFix(choice, 'holes');
  if (!edges && !holes) return false;
  const distance = chamfer(big, width, height);
  const seen = new Uint8Array(big.length);
  const queue = new Int32Array(big.length);
  let found = false;
  for (let start = 0; start < big.length; start++) {
    if (!big[start] || seen[start]) continue;
    const count = flood(big, width, height, start, seen, queue);
    const blob = blobOf(queue, count, width, height, distance);
    const bad = touchedEdges(blob) > 0 ? edges && isEdgeNoise(blob) : holes && isHole(blob);
    if (!bad) continue;
    const targets = inkShare(sheet, blob) < SOLID_INK ? [noise, solid] : [noise];
    for (const mask of targets) for (let k = 0; k < count; k++) mask[queue[k]!] = 1;
    fillHoles(blob, targets);
    found = true;
  }
  return found;
}

/** Share of a piece that looks like ink. Text shows through a shadow; nothing shows through a finger. */
function inkShare(sheet: Sheet, blob: Blob): number {
  let ink = 0;
  for (let k = 0; k < blob.count; k++) {
    const at = blob.pixels[k]!;
    const value = luma(sheet.rgba[at * 4]!, sheet.rgba[at * 4 + 1]!, sheet.rgba[at * 4 + 2]!);
    if (value < sheet.ground[at]! * SOLID_TEXTURE) ink++;
  }
  return ink / blob.count;
}

/**
 * Lighter spots closed in by a dirt piece, like a fingernail, belong to it too. A big one (the page
 * inside a table showing all round) does not.
 */
function fillHoles(blob: Blob, masks: Uint8Array[]): void {
  const boxWidth = blob.right - blob.left + 1;
  const boxHeight = blob.bottom - blob.top + 1;
  const open = new Uint8Array(boxWidth * boxHeight).fill(1);
  for (let k = 0; k < blob.count; k++) {
    const at = blob.pixels[k]!;
    open[(Math.floor(at / blob.width) - blob.top) * boxWidth + (at % blob.width) - blob.left] = 0;
  }
  const seen = new Uint8Array(open.length);
  const queue = new Int32Array(open.length);
  const last = open.length - 1;
  for (let at = 0; at <= last; at++) {
    const x = at % boxWidth;
    const border = at < boxWidth || at > last - boxWidth || x === 0 || x === boxWidth - 1;
    if (border && open[at] && !seen[at]) flood(open, boxWidth, boxHeight, at, seen, queue);
  }
  for (let at = 0; at <= last; at++) {
    if (!open[at] || seen[at]) continue;
    const count = flood(open, boxWidth, boxHeight, at, seen, queue);
    if (count > blob.count * HOLE_FILL) continue;
    for (let k = 0; k < count; k++) {
      const local = queue[k]!;
      const at = (Math.floor(local / boxWidth) + blob.top) * blob.width + (local % boxWidth) + blob.left;
      for (const mask of masks) mask[at] = 1;
    }
  }
}

/** A connected piece, four ways. Its pixels land at the start of `queue`. */
function flood(mask: Uint8Array, width: number, height: number, start: number, seen: Uint8Array, queue: Int32Array): number {
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = 1;
  const visit = (at: number) => {
    if (mask[at] && !seen[at]) {
      seen[at] = 1;
      queue[tail++] = at;
    }
  };
  while (head < tail) {
    const at = queue[head++]!;
    const x = at % width;
    if (x > 0) visit(at - 1);
    if (x < width - 1) visit(at + 1);
    if (at >= width) visit(at - width);
    if (at < (height - 1) * width) visit(at + width);
  }
  return tail;
}

function blobOf(pixels: Int32Array, count: number, width: number, height: number, distance: Int32Array): Blob {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  let deepest = 0;
  for (let k = 0; k < count; k++) {
    const at = pixels[k]!;
    const x = at % width;
    const y = Math.floor(at / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    deepest = Math.max(deepest, distance[at]!);
  }
  return { pixels, count, width, height, left, top, right, bottom, thickness: deepest / STEP };
}

const shareOf = (blob: Blob) => blob.count / (blob.width * blob.height);
const boxFill = (blob: Blob) => blob.count / ((blob.right - blob.left + 1) * (blob.bottom - blob.top + 1));
const edgeMargin = (blob: Blob) => Math.max(1, Math.floor(Math.min(blob.width, blob.height) * EDGE_MARGIN));
const touchesLeft = (blob: Blob) => blob.left < edgeMargin(blob);
const touchesTop = (blob: Blob) => blob.top < edgeMargin(blob);
const touchesRight = (blob: Blob) => blob.right >= blob.width - edgeMargin(blob);
const touchesBottom = (blob: Blob) => blob.bottom >= blob.height - edgeMargin(blob);
const touchedEdges = (blob: Blob) => [touchesLeft(blob), touchesTop(blob), touchesRight(blob), touchesBottom(blob)].filter(Boolean).length;

/** How far into the page from the edge it came from. With several edges, the least. */
function depth(blob: Blob): number {
  let value = 1;
  if (touchesLeft(blob)) value = Math.min(value, (blob.right + 1) / blob.width);
  if (touchesRight(blob)) value = Math.min(value, (blob.width - blob.left) / blob.width);
  if (touchesTop(blob)) value = Math.min(value, (blob.bottom + 1) / blob.height);
  if (touchesBottom(blob)) value = Math.min(value, (blob.height - blob.top) / blob.height);
  return value;
}

function coversCenter(blob: Blob): boolean {
  const center = Math.floor(blob.height / 2) * blob.width + Math.floor(blob.width / 2);
  for (let k = 0; k < blob.count; k++) if (blob.pixels[k] === center) return true;
  return false;
}

/** How many corners of the piece's box are full. A rectangle has 4; a finger's round tip leaves two empty. */
function fullCorners(blob: Blob): number {
  const boxWidth = blob.right - blob.left + 1;
  const boxHeight = blob.bottom - blob.top + 1;
  const side = Math.max(2, Math.floor(Math.min(boxWidth, boxHeight) / CORNER_SIDE));
  const counts = [0, 0, 0, 0];
  for (let k = 0; k < blob.count; k++) {
    const x = (blob.pixels[k]! % blob.width) - blob.left;
    const y = Math.floor(blob.pixels[k]! / blob.width) - blob.top;
    const left = x < side;
    const right = x >= boxWidth - side;
    const top = y < side;
    const bottom = y >= boxHeight - side;
    if (top && left) counts[0]!++;
    if (top && right) counts[1]!++;
    if (bottom && left) counts[2]!++;
    if (bottom && right) counts[3]!++;
  }
  return counts.filter((count) => count >= side * side * CORNER_FULL).length;
}

/** From the edge: a strip (table, shadow, border), a frame, or a finger. Not a printed box or photo. */
function isEdgeNoise(blob: Blob): boolean {
  if (shareOf(blob) > MAX_NOISE_SHARE) return false;
  const reach = depth(blob);
  const strip = reach <= STRIP_DEPTH;
  const frame = touchedEdges(blob) >= FRAME_EDGES && boxFill(blob) < FRAME_FILL && !coversCenter(blob);
  const thick = blob.thickness >= Math.min(blob.width, blob.height) * FINGER_THICKNESS;
  const finger = reach <= FINGER_DEPTH && shareOf(blob) <= FINGER_SHARE && thick && fullCorners(blob) < BOX_CORNERS;
  return strip || frame || finger;
}

/** A punch hole: round, the right size, near an edge. */
function isHole(blob: Blob): boolean {
  const shortSide = Math.min(blob.width, blob.height);
  const across = (2 * blob.thickness) / shortSide;
  if (across < HOLE_MIN || across > HOLE_MAX) return false;
  const round = blob.count / (Math.PI * blob.thickness * blob.thickness);
  const boxWidth = blob.right - blob.left + 1;
  const boxHeight = blob.bottom - blob.top + 1;
  const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
  const centerX = (blob.left + blob.right) / 2 / blob.width;
  const centerY = (blob.top + blob.bottom) / 2 / blob.height;
  const nearEdge = Math.min(centerX, 1 - centerX) <= HOLE_BAND || Math.min(centerY, 1 - centerY) <= HOLE_BAND;
  return round >= HOLE_ROUND_MIN && round <= HOLE_ROUND_MAX && aspect <= HOLE_ASPECT && nearEdge;
}

/** Each pixel's distance to the edge of its piece, times STEP. Tells how thick a thing is. */
function chamfer(mask: Uint8Array, width: number, height: number): Int32Array {
  const far = 1 << 29;
  const distance = new Int32Array(mask.length);
  for (let i = 0; i < mask.length; i++) distance[i] = mask[i] ? far : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (!distance[at]) continue;
      let best = distance[at]!;
      if (x > 0) best = Math.min(best, distance[at - 1]! + STEP);
      if (y > 0) {
        best = Math.min(best, distance[at - width]! + STEP);
        if (x > 0) best = Math.min(best, distance[at - width - 1]! + DIAGONAL);
        if (x < width - 1) best = Math.min(best, distance[at - width + 1]! + DIAGONAL);
      }
      distance[at] = best;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const at = y * width + x;
      if (!distance[at]) continue;
      let best = distance[at]!;
      if (x < width - 1) best = Math.min(best, distance[at + 1]! + STEP);
      if (y < height - 1) {
        best = Math.min(best, distance[at + width]! + STEP);
        if (x < width - 1) best = Math.min(best, distance[at + width + 1]! + DIAGONAL);
        if (x > 0) best = Math.min(best, distance[at + width - 1]! + DIAGONAL);
      }
      distance[at] = best;
    }
  }
  return distance;
}

/** Dirt grown by `grow` with a soft edge: 0 is paper, 1 is fully dirt. At the page edge only real neighbours count. */
function feather(mask: Uint8Array, width: number, height: number, grow: number): Float32Array {
  const grown = grow > 0 ? extreme(Int32Array.from(mask), width, height, grow, true) : Int32Array.from(mask);
  const across = new Float32Array(grown.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = Math.max(0, x - FEATHER);
      const to = Math.min(width - 1, x + FEATHER);
      let sum = 0;
      for (let k = from; k <= to; k++) sum += grown[y * width + k]!;
      across[y * width + x] = sum / (to - from + 1);
    }
  }
  const out = new Float32Array(grown.length);
  for (let y = 0; y < height; y++) {
    const from = Math.max(0, y - FEATHER);
    const to = Math.min(height - 1, y + FEATHER);
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = from; k <= to; k++) sum += across[k * width + x]!;
      out[y * width + x] = sum / (to - from + 1);
    }
  }
  return out;
}

/** Every `every`th pixel checked; ink pixels (x, y in a row) that are not part of a big thing. */
function textPoints(rgba: Uint8ClampedArray, closed: Int32Array[], big: Uint8Array, width: number, every: number): Int32Array {
  const points: number[] = [];
  for (let at = 0; at < big.length; at += every) {
    if (big[at]) continue;
    const value = luma(rgba[at * 4]!, rgba[at * 4 + 1]!, rgba[at * 4 + 2]!);
    const ground = luma(closed[0]![at]!, closed[1]![at]!, closed[2]![at]!);
    if (value < ground * DARK_SHARE) points.push(at % width, Math.floor(at / width));
  }
  return Int32Array.from(points);
}

/**
 * How much the text lines slope: turned by the right angle, each line falls into one row and the
 * row counts get the tallest peaks. Without a clear gain the answer is 0, so a straight page stays.
 */
export function tiltOf(points: Int32Array, width: number, height: number): number {
  if (points.length / 2 < MIN_TEXT_POINTS) return 0;
  const bins = new Int32Array(width + height + 2);
  const flat = peakiness(points, 0, bins, width);
  let best = 0;
  let bestScore = flat;
  const scan = (from: number, to: number, step: number) => {
    for (let angle = from; angle <= to + step / 2; angle += step) {
      const score = peakiness(points, angle, bins, width);
      if (score > bestScore) {
        bestScore = score;
        best = angle;
      }
    }
  };
  scan(-MAX_TILT, MAX_TILT, TILT_STEP);
  scan(best - TILT_STEP, best + TILT_STEP, FINE_STEP);
  return Math.abs(best) >= MIN_TILT && bestScore >= flat * TILT_GAIN ? best : 0;
}

function peakiness(points: Int32Array, degrees: number, bins: Int32Array, width: number): number {
  bins.fill(0);
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  for (let k = 0; k < points.length; k += 2) {
    const row = Math.round(points[k + 1]! * cos - points[k]! * sin) + width;
    bins[Math.min(bins.length - 1, Math.max(0, row))]!++;
  }
  let score = 0;
  for (const count of bins) score += count * count;
  return score;
}

/** A colourful paper's colour at full brightness, or null for white-ish paper. */
function brightPaper([red, green, blue]: [number, number, number]): [number, number, number] | null {
  const top = Math.max(red, green, blue);
  if (top <= 0 || (top - Math.min(red, green, blue)) / top < COLOURED_PAPER) return null;
  return [(red * 255) / top, (green * 255) / top, (blue * 255) / top];
}

function averageColor(paper: Int32Array[]): [number, number, number] {
  const mean = (values: Int32Array) => {
    let sum = 0;
    for (const value of values) sum += value;
    return Math.round(sum / Math.max(1, values.length));
  };
  return [mean(paper[0]!), mean(paper[1]!), mean(paper[2]!)];
}

/**
 * Spreads the plan over the full-size page, in place. Each pixel is multiplied by a gain: paper
 * colour (or white) over its local colour. The gain is worked out once per row of the small plan
 * and blended, so the full page needs no division. Ink pixels are marked in `dark` when given.
 * Returns the brightness counts of the cleaned page, for the black and white line.
 */
export function paintPage(plan: CleanPlan, rgba: Uint8ClampedArray, width: number, height: number, dark: Uint8Array | null): Int32Array {
  const counts = new Int32Array(LEVELS);
  const data = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.length);
  const stride = plan.width * CHANNELS;
  const gains = new Float32Array(plan.height * stride);
  const grounds = new Float32Array(plan.height * plan.width);
  for (let k = 0; k < gains.length; k++) {
    const target = plan.target ? plan.target[k]! : 255 * LEVEL_SCALE;
    gains[k] = target / Math.max(1, plan.divide[k]!);
  }
  for (let k = 0; k < grounds.length; k++) {
    grounds[k] = plan.target ? luma(plan.target[k * 3]!, plan.target[k * 3 + 1]!, plan.target[k * 3 + 2]!) * DARK_SHARE : 255 * DARK_SHARE;
  }
  const x0 = new Int32Array(width);
  const x1 = new Int32Array(width);
  const tx = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const fx = Math.min(plan.width - 1, Math.max(0, ((x + 0.5) * plan.width) / width - 0.5));
    x0[x] = Math.floor(fx);
    x1[x] = Math.min(x0[x]! + 1, plan.width - 1);
    tx[x] = fx - x0[x]!;
  }
  const gainRow = new Float32Array(stride);
  const groundRow = new Float32Array(plan.width);
  const fillRow = plan.fill ? new Float32Array(plan.width) : null;
  const protectRow = plan.protect ? new Float32Array(plan.width) : null;
  const paperRow = new Float32Array(stride).fill(255);
  for (let y = 0; y < height; y++) {
    const fy = Math.min(plan.height - 1, Math.max(0, ((y + 0.5) * plan.height) / height - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, plan.height - 1);
    const ty = fy - y0;
    for (let k = 0; k < stride; k++) gainRow[k] = gains[y0 * stride + k]! + (gains[y1 * stride + k]! - gains[y0 * stride + k]!) * ty;
    for (let k = 0; k < plan.width; k++) groundRow[k] = grounds[y0 * plan.width + k]! + (grounds[y1 * plan.width + k]! - grounds[y0 * plan.width + k]!) * ty;
    let protecting = false;
    if (protectRow) {
      for (let k = 0; k < plan.width; k++) {
        protectRow[k] = plan.protect![y0 * plan.width + k]! + (plan.protect![y1 * plan.width + k]! - plan.protect![y0 * plan.width + k]!) * ty;
        protecting ||= protectRow[k]! > 0;
      }
    }
    let filling = false;
    if (fillRow) {
      for (let k = 0; k < plan.width; k++) {
        fillRow[k] = plan.fill![y0 * plan.width + k]! + (plan.fill![y1 * plan.width + k]! - plan.fill![y0 * plan.width + k]!) * ty;
        filling ||= fillRow[k]! > 0;
      }
      if (filling && plan.target) {
        for (let k = 0; k < stride; k++) paperRow[k] = plan.target[y0 * stride + k]! + (plan.target[y1 * stride + k]! - plan.target[y0 * stride + k]!) * ty;
      }
    }
    let at = y * width * 4;
    for (let x = 0; x < width; x++, at += 4) {
      const a = x0[x]!;
      const b = x1[x]!;
      const t = tx[x]!;
      const a3 = a * 3;
      const b3 = b * 3;
      let red = Math.min(255, data[at]! * (gainRow[a3]! + (gainRow[b3]! - gainRow[a3]!) * t));
      let green = Math.min(255, data[at + 1]! * (gainRow[a3 + 1]! + (gainRow[b3 + 1]! - gainRow[a3 + 1]!) * t));
      let blue = Math.min(255, data[at + 2]! * (gainRow[a3 + 2]! + (gainRow[b3 + 2]! - gainRow[a3 + 2]!) * t));
      const ground = groundRow[a]! + (groundRow[b]! - groundRow[a]!) * t;
      const paperLevel = ground / DARK_SHARE;
      const lifted = (red * 77 + green * 150 + blue * 29) / 256;
      const ink = Math.min(1, Math.max(0, (paperLevel * INK_NONE - lifted) / (paperLevel * (INK_NONE - INK_FULL))));
      if (ink > 0) {
        const deepen = plan.deepenInk;
        red += (Math.min(data[at]!, deepen ? INK_CURVE[red | 0]! : red) - red) * ink;
        green += (Math.min(data[at + 1]!, deepen ? INK_CURVE[green | 0]! : green) - green) * ink;
        blue += (Math.min(data[at + 2]!, deepen ? INK_CURVE[blue | 0]! : blue) - blue) * ink;
      }
      if (filling) {
        const f = fillRow![a]! + (fillRow![b]! - fillRow![a]!) * t;
        red += (paperRow[a3]! - red) * f;
        green += (paperRow[a3 + 1]! - green) * f;
        blue += (paperRow[a3 + 2]! - blue) * f;
      }
      if (protecting) {
        const keep = protectRow![a]! + (protectRow![b]! - protectRow![a]!) * t;
        red += (data[at]! - red) * keep;
        green += (data[at + 1]! - green) * keep;
        blue += (data[at + 2]! - blue) * keep;
      }
      red |= 0;
      green |= 0;
      blue |= 0;
      data[at] = red;
      data[at + 1] = green;
      data[at + 2] = blue;
      const value = (red * 77 + green * 150 + blue * 29) >> 8;
      counts[value]!++;
      if (dark && value < ground) dark[y * width + x] = 1;
    }
  }
  return counts;
}

/**
 * Makes letters a little crisper: each colour moves away from the average of its 3x3 square. Plain
 * white paper, most of a cleaned page, is skipped, so this is quick.
 */
export function sharpen(rgba: Uint8ClampedArray, width: number, height: number, plan: CleanPlan | null = null): void {
  const source = rgba.slice();
  const row = width * 4;
  for (let y = 1; y < height - 1; y++) {
    const py = plan ? Math.min(plan.height - 1, Math.floor((y * plan.height) / height)) * plan.width : 0;
    for (let x = 1; x < width - 1; x++) {
      const at = y * row + x * 4;
      if (source[at] === 255 && source[at + 1] === 255 && source[at + 2] === 255) continue;
      // Protected drawings and stamps are left alone.
      if (plan?.protect && plan.protect[py + Math.min(plan.width - 1, Math.floor((x * plan.width) / width))]! > 0.5) continue;
      const mean = (source[at - row]! + source[at - 4]! + source[at + 4]! + source[at + row]!) / 4;
      if (Math.abs(source[at]! - mean) < SHARPEN_EDGE) continue;
      for (let c = 0; c < 3; c++) {
        const i = at + c;
        const sum =
          source[i - row - 4]! + source[i - row]! + source[i - row + 4]! + source[i - 4]! + source[i]! + source[i + 4]! + source[i + row - 4]! + source[i + row]! + source[i + row + 4]!;
        rgba[i] = source[i]! + SHARPEN * (source[i]! - sum / 9);
      }
    }
  }
}

/** The paper colour at pixel (x, y) of the full page, for painting over specks. */
export function paperAt(plan: CleanPlan, x: number, y: number, width: number, height: number): [number, number, number] {
  if (!plan.target) return [255, 255, 255];
  const px = Math.min(plan.width - 1, Math.floor(((x + 0.5) * plan.width) / width));
  const py = Math.min(plan.height - 1, Math.floor(((y + 0.5) * plan.height) / height));
  const at = (py * plan.width + px) * CHANNELS;
  return [plan.target[at]!, plan.target[at + 1]!, plan.target[at + 2]!];
}

/**
 * A speck: up to about half a millimetre of ink at 200 DPI, with nothing else within another half
 * millimetre. A full stop is as big, but always sits next to a letter, and so do the dots on i and
 * the Hindi bindu.
 */
const SPECK_MAX = 12;
const SPECK_NEAR = 3;
const SPECK_FAR = 7;

/**
 * Finds lone specks. Pixels set to 1 in `dark` are ink; in the answer, speck pixels are 1. A speck
 * has few ink pixels in its 7x7 square and no more in the 15x15 one, so nothing else is near. The 15x15
 * count is only made for the few pixels that pass the first test.
 */
export function speckles(dark: Uint8Array, width: number, height: number): Uint8Array {
  const near = boxCount(dark, width, height, SPECK_NEAR, new Uint8Array(dark.length), new Uint8Array(dark.length));
  for (let at = 0; at < dark.length; at++) {
    const count = near[at]!;
    near[at] = dark[at] && count <= SPECK_MAX && countAround(dark, width, height, at, SPECK_FAR) === count ? 1 : 0;
  }
  return near;
}

function countAround(dark: Uint8Array, width: number, height: number, at: number, reach: number): number {
  const x = at % width;
  const y = Math.floor(at / width);
  let count = 0;
  for (let ny = Math.max(0, y - reach); ny <= Math.min(height - 1, y + reach); ny++) {
    for (let nx = Math.max(0, x - reach); nx <= Math.min(width - 1, x + reach); nx++) count += dark[ny * width + nx]!;
  }
  return count;
}

/** How many 1s in each pixel's (2r+1) square. At most 81, so bytes are enough. Read in row order. */
function boxCount(src: Uint8Array, width: number, height: number, reach: number, scratch: Uint8Array, out: Uint8Array): Uint8Array {
  for (let y = 0; y < height; y++) {
    const base = y * width;
    let sum = 0;
    for (let x = 0; x <= Math.min(reach, width - 1); x++) sum += src[base + x]!;
    for (let x = 0; x < width; x++) {
      scratch[base + x] = sum;
      if (x + reach + 1 < width) sum += src[base + x + reach + 1]!;
      if (x - reach >= 0) sum -= src[base + x - reach]!;
    }
  }
  const column = new Int32Array(width);
  for (let y = 0; y <= Math.min(reach, height - 1); y++) for (let x = 0; x < width; x++) column[x]! += scratch[y * width + x]!;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) out[row + x] = column[x]!;
    if (y + reach + 1 < height) for (let x = 0, add = (y + reach + 1) * width; x < width; x++) column[x]! += scratch[add + x]!;
    if (y - reach >= 0) for (let x = 0, drop = (y - reach) * width; x < width; x++) column[x]! -= scratch[drop + x]!;
  }
  return out;
}

/** Black and white rows packed 8 pixels a byte, ink as 1, for a 1-bit PDF image. */
export function packBits(rgba: Uint8ClampedArray, width: number, height: number, limit: number): Uint8Array {
  const rowBytes = (width + 7) >> 3;
  const packed = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (luma(rgba[at]!, rgba[at + 1]!, rgba[at + 2]!) < limit) packed[y * rowBytes + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return packed;
}
