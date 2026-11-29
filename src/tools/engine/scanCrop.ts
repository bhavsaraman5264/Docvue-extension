/**
 * Finds the sheet of paper in a phone photo and cuts it out straight, like a scanner app. Ported to
 * the app as ScanCrop.kt; change both together.
 *
 * On a small copy, edges are found where brightness jumps. Paper is brighter than what it lies on, so
 * each paper edge has its bright side facing into the sheet. Straight lines are pulled out of those
 * edges (a Hough transform), and every set of four lines that makes a sheet-like shape is scored by
 * how much of its outline is really edge. The photo's own border also counts, a little, so a sheet
 * that runs out of the photo is still found. The best four are then fitted exactly to their edge
 * pixels, and `warpPaper` turns that shape into a straight page.
 */

/** Corners as x0, y0, ... x3, y3: top left, top right, bottom right, bottom left, in the given image's pixels. */
export type Corners = [number, number, number, number, number, number, number, number];

/** Smaller than this share of the photo is not the page; it is safer to keep the whole photo. */
const MIN_PAPER_SHARE = 0.2;

/** Corners all this close to the photo's corners mean the photo is already just the page. */
const WHOLE_PHOTO = 0.03;

/** An edge pixel: brightness changes at least this much (Sobel), and among the strongest in the photo. */
const MIN_EDGE = 24;
const EDGE_PART = 0.7;

/** An edge pixel belongs to a line when it faces the same way, give or take this many degrees. */
const FACING = 20;

/** Hough steps: one degree, one pixel. Lines are this much apart at least. */
const ANGLES = 360;
const APART_ANGLE = 6;
const APART_DISTANCE = 0.04;
const MAX_LINES = 28;

/** A line needs edge along this share of the photo's short side. */
const MIN_LINE = 0.15;

/** Next sides turn about a quarter, give or take. */
const MIN_TURN = 55;
const MAX_TURN = 125;

/**
 * Opposite sides of a sheet are nearly parallel, even seen at a slant. A shape with a side much off
 * that is a sheet behind this one or the floor's edge.
 */
const MAX_SKEW = 12;

/**
 * At least this share of the outline must be real paper edge with floor beyond it. A printed table
 * on a plain PDF page has paper on both sides of its lines, so a normal page is never cut.
 */
const MIN_REAL = 0.25;

/**
 * Cutting off writing is the worst mistake, so the shape must hold most of the photo's ink: dark
 * marks on a bright ground. Pages with almost no ink skip this check.
 */
const MIN_INK_INSIDE = 0.75;
const MIN_INK_POINTS = 200;
const MAX_INK_POINTS = 20_000;
const INK_SHARE = 0.65;
const INK_REACH = 3;

/** Ink sits on paper: its surroundings are nearly as bright as the paper, unlike grainy dark stone. */
const INK_GROUND = 0.7;

/** The paper's brightness is learnt from this much of the photo around its middle. */
const MIDDLE = 0.2;
const BRIGHT_PART = 0.9;
const MAX_TRIES = 80;

/**
 * Several separate sheets in one photo (two bills side by side) each become a page. Each must be a
 * clear sheet of its own: this much of its outline real edge, this big, holding this share of the
 * ink, and hardly overlapping the others. A book or copy whose pages are joined stays one page: its
 * outer outline is one sheet, and the halves together fill it.
 */
const MAX_SHEETS = 4;
const MIN_SHEET_SHARE = 0.06;
const EXTRA_REAL = 0.45;
const MIN_SHEET_INK = 0.08;
const MAX_OVERLAP = 0.15;
const CONTAINER_SHARE = 0.8;

/** Between separate sheets lies the floor: clearly darker than the paper of the sheets. */
const FLOOR_SHARE = 0.75;
const OVERLAP_GRID = 16;

/** Between two shapes with about the same outline, the bigger one wins: half a fold is not the sheet. */
const AREA_BONUS = 0.5;

/** Corners may be this far outside the photo (a sheet running out of it), as a share of its size. */
const OUTSIDE = 0.08;

/** The photo's border stands in for a side that runs out of the photo, but counts less than a real edge. */
const BORDER_SUPPORT = 0.2;

/**
 * A real paper edge has floor beyond it for a good way; a printed line or a fold has paper again just
 * past it. Brightness is compared this far in and out, as shares of the photo's short side.
 */
const LOOK_IN = 0.02;
const LOOK_OUT = 0.035;
const MIN_CONTRAST = 10;
const SIDE_SAMPLES = 24;

/** A side whose far side is as bright as the paper counts for this much only. */
const WEAK_SIDE = 0.15;

/** A side's edge pixels are looked for this many pixels either side of it. */
const NEAR = 2;

const FIT_ROUNDS = 3;
const MIN_FIT_POINTS = 12;

/** The cut moves this far inside the edge found, so no floor shows along the sides. */
const INSET = 0.004;

const DEGREE = Math.PI / 180;

const luma = (red: number, green: number, blue: number): number => (red * 77 + green * 150 + blue * 29) >> 8;

/** A line where n·p = rho, with n = (cos, sin) pointing to its bright side, into the sheet. */
interface Line {
  cos: number;
  sin: number;
  rho: number;
  angle: number;
  border: boolean;
  /** Running totals of edge support along the line, from t = -reach. */
  support: Float32Array;
}

/** Edge strength and the direction brightness grows, per pixel. */
interface Edges {
  width: number;
  height: number;
  /** Brightness, lightly blurred. */
  gray: Float32Array;
  /** Ink pixels as x, y pairs: dark marks on a bright ground, a few thousand at most. */
  ink: Int32Array;
  strength: Float32Array;
  /** Degrees, 0 to 360. */
  facing: Float32Array;
  limit: number;
}

/**
 * The paper's four corners in this small image, or null when there is nothing to cut: no clear
 * sheet, or the photo is already just the sheet.
 */
export function findPaper(rgba: Uint8ClampedArray, width: number, height: number): Corners | null {
  return findPapers(rgba, width, height)[0] ?? null;
}

/**
 * Every separate sheet in the photo, in reading order (rows top to bottom, each left to right). Empty
 * when there is nothing to cut. Joined pages (an open book) come back as one sheet.
 */
export function findPapers(rgba: Uint8ClampedArray, width: number, height: number): Corners[] {
  const edges = edgesOf(rgba, width, height);
  const shapes = sheetShapes([...houghLines(edges), ...borders(width, height)], edges);
  const chosen = chooseSheets(shapes, edges);
  const several = chosen.length > 1;
  const found: Corners[] = [];
  for (const shape of chosen) {
    const fitted = shape.four.map((line) => (line.border ? line : (refit(line, edges) ?? line)));
    const corners = cornersOf(fitted, width, height);
    if (corners && looksLikeSheet(corners, width, height, several ? MIN_SHEET_SHARE : MIN_PAPER_SHARE)) {
      found.push(inset(corners, Math.min(width, height) * INSET));
    }
  }
  return readingOrder(found);
}

/** Rows by their top, then left to right within a row. */
function readingOrder(sheets: Corners[]): Corners[] {
  const box = (c: Corners) => ({ top: Math.min(c[1], c[3], c[5], c[7]), bottom: Math.max(c[1], c[3], c[5], c[7]), left: Math.min(c[0], c[2], c[4], c[6]) });
  return [...sheets].sort((a, b) => {
    const [p, q] = [box(a), box(b)];
    const sameRow = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5 * Math.min(p.bottom - p.top, q.bottom - q.top);
    return sameRow ? p.left - q.left : p.top - q.top;
  });
}

function edgesOf(rgba: Uint8ClampedArray, width: number, height: number): Edges {
  const size = width * height;
  let gray: Float32Array = new Float32Array(size);
  for (let i = 0; i < size; i++) gray[i] = luma(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
  const ink = inkOf(gray, width, height);
  // Two light blurs: grain and JPEG blocks fade, a paper edge stays.
  gray = blur(blur(gray, width, height), width, height);
  const strength = new Float32Array(size);
  const facing = new Float32Array(size);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x;
      const gx = gray[at - width + 1]! + 2 * gray[at + 1]! + gray[at + width + 1]! - gray[at - width - 1]! - 2 * gray[at - 1]! - gray[at + width - 1]!;
      const gy = gray[at + width - 1]! + 2 * gray[at + width]! + gray[at + width + 1]! - gray[at - width - 1]! - 2 * gray[at - width]! - gray[at - width + 1]!;
      strength[at] = Math.hypot(gx, gy);
      facing[at] = (Math.atan2(gy, gx) / DEGREE + 360) % 360;
    }
  }
  const sorted = Float32Array.from(strength).sort();
  const limit = Math.max(MIN_EDGE, sorted[Math.floor(sorted.length * EDGE_PART)]!);
  return { width, height, gray, ink, strength, facing, limit };
}

/**
 * Writing on paper: pixels much darker than the brightest one near them, in a patch that is on the
 * whole nearly as bright as the paper. Bright grains in dark stone do not count.
 */
function inkOf(gray: Float32Array, width: number, height: number): Int32Array {
  const paper = paperGray(gray, width, height);
  const brightest = new Float32Array(gray.length);
  const mean = new Float32Array(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let best = 0;
      let sum = 0;
      const from = Math.max(0, x - INK_REACH);
      const to = Math.min(width - 1, x + INK_REACH);
      for (let k = from; k <= to; k++) {
        const value = gray[y * width + k]!;
        best = Math.max(best, value);
        sum += value;
      }
      brightest[y * width + x] = best;
      mean[y * width + x] = sum / (to - from + 1);
    }
  }
  const points: number[] = [];
  const every = Math.max(1, Math.floor((width * height) / (MAX_INK_POINTS * 4)));
  for (let at = 0; at < gray.length; at += every) {
    const x = at % width;
    const y = Math.floor(at / width);
    let ground = 0;
    let sum = 0;
    const from = Math.max(0, y - INK_REACH);
    const to = Math.min(height - 1, y + INK_REACH);
    for (let k = from; k <= to; k++) {
      ground = Math.max(ground, brightest[k * width + x]!);
      sum += mean[k * width + x]!;
    }
    if (sum / (to - from + 1) >= paper * INK_GROUND && gray[at]! < ground * INK_SHARE) points.push(x, y);
    if (points.length >= MAX_INK_POINTS * 2) break;
  }
  return Int32Array.from(points);
}

/** How bright the paper is: the bright end of the middle of the photo, where the sheet almost always is. */
function paperGray(gray: Float32Array, width: number, height: number): number {
  const values: number[] = [];
  for (let y = Math.floor(height * (0.5 - MIDDLE)); y < height * (0.5 + MIDDLE); y++) {
    for (let x = Math.floor(width * (0.5 - MIDDLE)); x < width * (0.5 + MIDDLE); x++) values.push(gray[y * width + x]!);
  }
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length * BRIGHT_PART)] ?? 255;
}

/** Share of the ink inside the shape with these corners, in order round it. */
function inkInside(corners: Array<[number, number]>, ink: Int32Array): number {
  let inside = 0;
  for (let k = 0; k < ink.length; k += 2) {
    const [x, y] = [ink[k]!, ink[k + 1]!];
    let positive = 0;
    let negative = 0;
    for (let at = 0; at < 4; at++) {
      const [p, q] = [corners[at]!, corners[(at + 1) % 4]!];
      const cross = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
      if (cross > 0) positive++;
      else if (cross < 0) negative++;
    }
    if (positive === 0 || negative === 0) inside++;
  }
  return inside / Math.max(1, ink.length / 2);
}

function blur(values: Float32Array, width: number, height: number): Float32Array {
  const across = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      across[at] = (values[x > 0 ? at - 1 : at]! + values[at]! + values[x < width - 1 ? at + 1 : at]!) / 3;
    }
  }
  const out = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      out[at] = (across[y > 0 ? at - width : at]! + across[at]! + across[y < height - 1 ? at + width : at]!) / 3;
    }
  }
  return out;
}

/** The smaller angle between two directions, in degrees. */
const turn = (a: number, b: number) => {
  const difference = Math.abs(a - b) % 360;
  return difference > 180 ? 360 - difference : difference;
};

/** Strong straight lines, each edge pixel voting only for lines it faces. */
function houghLines(edges: Edges): Line[] {
  const { width, height, strength, facing, limit } = edges;
  const reach = Math.ceil(Math.hypot(width, height));
  const span = 2 * reach + 1;
  const votes = new Float32Array(ANGLES * span);
  const cos = Float32Array.from({ length: ANGLES }, (_, a) => Math.cos(a * DEGREE));
  const sin = Float32Array.from({ length: ANGLES }, (_, a) => Math.sin(a * DEGREE));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (strength[at]! < limit) continue;
      const centre = Math.round(facing[at]!);
      for (let d = -3; d <= 3; d++) {
        const a = (centre + d + ANGLES) % ANGLES;
        votes[a * span + Math.round(x * cos[a]! + y * sin[a]!) + reach]! += 1;
      }
    }
  }
  const minVotes = Math.min(width, height) * MIN_LINE;
  const apart = Math.max(width, height) * APART_DISTANCE;
  const peaks: Array<{ angle: number; rho: number; votes: number }> = [];
  for (let a = 0; a < ANGLES; a++) {
    for (let r = 0; r < span; r++) {
      const count = votes[a * span + r]!;
      if (count >= minVotes) peaks.push({ angle: a, rho: r - reach, votes: count });
    }
  }
  peaks.sort((p, q) => q.votes - p.votes);
  const chosen: typeof peaks = [];
  for (const peak of peaks) {
    if (chosen.some((other) => turn(other.angle, peak.angle) < APART_ANGLE && Math.abs(other.rho - peak.rho) < apart)) continue;
    chosen.push(peak);
    if (chosen.length >= MAX_LINES) break;
  }
  return chosen.map((peak) => lineOf(peak.angle, peak.rho, false, edges, width, height));
}

/** The photo's four borders, facing inwards. */
function borders(width: number, height: number): Line[] {
  const sides: Array<[number, number]> = [
    [0, 0],
    [90, 0],
    [180, -(width - 1)],
    [270, -(height - 1)],
  ];
  return sides.map(([angle, rho]) => lineOf(angle, rho, true, null, width, height));
}

/**
 * A line with its support worked out once: for each step along it, is there an edge pixel near it,
 * facing its way. Any piece of the line can then be scored at once.
 */
function lineOf(angle: number, rho: number, border: boolean, edges: Edges | null, width: number, height: number): Line {
  const cos = Math.cos(angle * DEGREE);
  const sin = Math.sin(angle * DEGREE);
  const reach = Math.ceil(Math.hypot(width, height));
  const support = new Float32Array(2 * reach + 2);
  for (let t = -reach; t <= reach; t++) {
    const x = rho * cos - t * sin;
    const y = rho * sin + t * cos;
    let found = 0;
    if (x >= -0.5 && y >= -0.5 && x <= width - 0.5 && y <= height - 0.5) {
      if (border) found = BORDER_SUPPORT;
      else if (edges && edgeNear(edges, x, y, cos, sin, angle) !== null) found = 1;
    }
    support[t + reach + 1] = support[t + reach]! + found;
  }
  return { cos, sin, rho, angle, border, support };
}

/** The strongest fitting edge pixel within NEAR pixels across the line at (x, y), as its index, or null. */
function edgeNear(edges: Edges, x: number, y: number, cos: number, sin: number, angle: number): number | null {
  let best: number | null = null;
  let bestStrength = 0;
  for (let k = -NEAR; k <= NEAR; k++) {
    const px = Math.round(x + k * cos);
    const py = Math.round(y + k * sin);
    if (px < 0 || py < 0 || px >= edges.width || py >= edges.height) continue;
    const at = py * edges.width + px;
    const value = edges.strength[at]!;
    if (value >= edges.limit && value > bestStrength && turn(edges.facing[at]!, angle) <= FACING) {
      best = at;
      bestStrength = value;
    }
  }
  return best;
}

/** How far along the line point (x, y) is. */
const along = (line: Line, x: number, y: number) => -x * line.sin + y * line.cos;

function meet(a: Line, b: Line): [number, number] | null {
  const det = a.cos * b.sin - a.sin * b.cos;
  if (Math.abs(det) < 1e-6) return null;
  return [(a.rho * b.sin - b.rho * a.sin) / det, (a.cos * b.rho - b.cos * a.rho) / det];
}

/** Edge support of the piece of `line` between two points. */
function supportBetween(line: Line, from: [number, number], to: [number, number]): number {
  const last = line.support.length - 1;
  const reach = (last - 1) / 2;
  const index = (t: number) => Math.min(last, Math.max(0, Math.round(t) + reach + 1));
  return Math.abs(line.support[index(along(line, ...to))]! - line.support[index(along(line, ...from))]!);
}

/** True when, along the side from p to q, it is clearly brighter just inside than a little way outside. */
function paperInside(line: Line, p: [number, number], q: [number, number], edges: Edges): boolean {
  const short = Math.min(edges.width, edges.height);
  const inside = short * LOOK_IN;
  const outside = short * LOOK_OUT;
  const gaps: number[] = [];
  const sample = (x: number, y: number) => {
    const px = Math.round(x);
    const py = Math.round(y);
    return px < 0 || py < 0 || px >= edges.width || py >= edges.height ? null : edges.gray[py * edges.width + px]!;
  };
  for (let k = 1; k < SIDE_SAMPLES; k++) {
    const x = p[0] + ((q[0] - p[0]) * k) / SIDE_SAMPLES;
    const y = p[1] + ((q[1] - p[1]) * k) / SIDE_SAMPLES;
    const near = sample(x + line.cos * inside, y + line.sin * inside);
    const far = sample(x - line.cos * outside, y - line.sin * outside);
    if (near !== null && far !== null) gaps.push(near - far);
  }
  // Running out of the photo is fine: nothing outside to compare with.
  if (gaps.length < SIDE_SAMPLES / 4) return true;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]! >= MIN_CONTRAST;
}

/** The next side of a sheet faces about a quarter turn further round. */
const turnsRight = (a: Line, b: Line) => {
  const step = (b.angle - a.angle + 360) % 360;
  return step >= MIN_TURN && step <= MAX_TURN;
};

/** A possible sheet: four lines, its corners, how good it is. */
interface Shape {
  score: number;
  four: Line[];
  corners: Array<[number, number]>;
  area: number;
  /** Share of the outline that is real paper edge with floor beyond. */
  realShare: number;
}

/** Every four lines that face round in a circle and make a sheet-like shape, best first. */
function sheetShapes(lines: Line[], edges: Edges): Shape[] {
  const { width, height } = edges;
  const sorted = [...lines].sort((a, b) => a.angle - b.angle);
  const n = sorted.length;
  const shapes: Shape[] = [];
  const outside = Math.max(width, height) * OUTSIDE;
  const minArea = width * height * MIN_SHEET_SHARE;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (!turnsRight(sorted[i]!, sorted[j]!)) continue;
      for (let k = j + 1; k < n; k++) {
        if (!turnsRight(sorted[j]!, sorted[k]!)) continue;
        for (let l = k + 1; l < n; l++) {
          const four = [sorted[i]!, sorted[j]!, sorted[k]!, sorted[l]!];
          if (!turnsRight(four[2]!, four[3]!) || !turnsRight(four[3]!, four[0]!)) continue;
          if (four.every((line) => line.border)) continue;
          if (turn(four[0]!.angle, four[2]!.angle) < 180 - MAX_SKEW || turn(four[1]!.angle, four[3]!.angle) < 180 - MAX_SKEW) continue;
          const corners = four.map((line, at) => meet(line, four[(at + 1) % 4]!));
          if (corners.some((c) => !c || c[0] < -outside || c[1] < -outside || c[0] > width + outside || c[1] > height + outside)) continue;
          const points = corners as Array<[number, number]>;
          let area = 0;
          let score = 0;
          let real = 0;
          let outline = 0;
          for (let at = 0; at < 4; at++) {
            // Side `at` runs from the corner before it to the corner after it.
            const [p, q] = [points[(at + 3) % 4]!, points[at]!];
            area += p[0] * q[1] - q[0] * p[1];
            outline += Math.hypot(q[0] - p[0], q[1] - p[1]);
            const support = supportBetween(four[at]!, p, q);
            if (four[at]!.border) score += support;
            else if (paperInside(four[at]!, p, q, edges)) {
              score += support;
              real += support;
            } else score += support * WEAK_SIDE;
          }
          if (Math.abs(area) / 2 < minArea || real < outline * MIN_REAL) continue;
          score += AREA_BONUS * Math.sqrt(Math.abs(area) / 2);
          shapes.push({ score, four, corners: points, area: Math.abs(area) / 2, realShare: real / Math.max(1, outline) });
        }
      }
    }
  }
  shapes.sort((a, b) => b.score - a.score);
  return shapes.slice(0, MAX_TRIES);
}

/**
 * One sheet, or several when the photo holds separate sheets. One sheet is the best shape holding most
 * of the ink. Several win only when, together, they hold most of the ink and are not just the halves
 * of that one sheet (an open book): they must leave a good part of it uncovered, like the floor
 * between two bills.
 */
function chooseSheets(shapes: Shape[], edges: Edges): Shape[] {
  // A photo with hardly any writing is not a document photo: nothing is cut.
  const checkInk = edges.ink.length / 2 >= MIN_INK_POINTS;
  if (!checkInk) return [];
  const inkShare = (shape: Shape) => (checkInk ? inkInside(shape.corners, edges.ink) : 1);
  const photo = edges.width * edges.height;
  const single = shapes.find((shape) => shape.area >= photo * MIN_PAPER_SHARE && inkShare(shape) >= MIN_INK_INSIDE) ?? null;
  const several: Shape[] = [];
  for (const shape of shapes) {
    if (several.length >= MAX_SHEETS) break;
    if (shape.realShare < EXTRA_REAL || shape.area < photo * MIN_SHEET_SHARE) continue;
    // The one-sheet answer and shapes as big as it are what several sheets compete against.
    if (single && coverage(single.corners, shape.corners) > CONTAINER_SHARE) continue;
    if (checkInk && inkShare(shape) < MIN_SHEET_INK) continue;
    if (several.some((other) => overlap(shape.corners, other.corners) > MAX_OVERLAP)) continue;
    several.push(shape);
  }
  const together = checkInk ? inkInsideAny(several.map((shape) => shape.corners), edges.ink) : 1;
  const area = several.reduce((sum, shape) => sum + shape.area, 0);
  const container = single && several.length >= 2 && (area < single.area * CONTAINER_SHARE || floorBetween(single, several, edges));
  const separate = several.length >= 2 && together >= MIN_INK_INSIDE && (!single || container);
  if (separate) return several;
  return single ? [single] : [];
}

/**
 * True when the part of the big shape not covered by the sheets is clearly darker than the sheets:
 * floor between separate bills, not the paper between the halves of an open book.
 */
function floorBetween(big: Shape, sheets: Shape[], edges: Edges): boolean {
  const xs = big.corners.map((c) => c[0]);
  const ys = big.corners.map((c) => c[1]);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const covered: number[] = [];
  const open: number[] = [];
  for (let i = 0; i < OVERLAP_GRID * 2; i++) {
    for (let j = 0; j < OVERLAP_GRID * 2; j++) {
      const x = left + ((i + 0.5) * (right - left)) / (OVERLAP_GRID * 2);
      const y = top + ((j + 0.5) * (bottom - top)) / (OVERLAP_GRID * 2);
      if (!insideQuad(big.corners, x, y)) continue;
      const value = edges.gray[Math.min(edges.height - 1, Math.round(y)) * edges.width + Math.min(edges.width - 1, Math.round(x))]!;
      (sheets.some((sheet) => insideQuad(sheet.corners, x, y)) ? covered : open).push(value);
    }
  }
  if (open.length < covered.length * 0.05 || !covered.length) return false;
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  return median(open) < median(covered) * FLOOR_SHARE;
}

function insideQuad(corners: Array<[number, number]>, x: number, y: number): boolean {
  let positive = 0;
  let negative = 0;
  for (let at = 0; at < 4; at++) {
    const [p, q] = [corners[at]!, corners[(at + 1) % 4]!];
    const cross = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    if (cross > 0) positive++;
    else if (cross < 0) negative++;
  }
  return positive === 0 || negative === 0;
}

/** How much two shapes overlap, as the larger share of either one covered by the other. */
function overlap(a: Array<[number, number]>, b: Array<[number, number]>): number {
  return Math.max(coverage(a, b), coverage(b, a));
}

/** Share of shape p that lies inside shape q. */
function coverage(p: Array<[number, number]>, q: Array<[number, number]>): number {
  {
    const xs = p.map((c) => c[0]);
    const ys = p.map((c) => c[1]);
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    let inP = 0;
    let inBoth = 0;
    for (let i = 0; i < OVERLAP_GRID; i++) {
      for (let j = 0; j < OVERLAP_GRID; j++) {
        const x = left + ((i + 0.5) * (right - left)) / OVERLAP_GRID;
        const y = top + ((j + 0.5) * (bottom - top)) / OVERLAP_GRID;
        if (!insideQuad(p, x, y)) continue;
        inP++;
        if (insideQuad(q, x, y)) inBoth++;
      }
    }
    return inP ? inBoth / inP : 0;
  }
}

/** Share of the ink inside any of the shapes. */
function inkInsideAny(shapes: Array<Array<[number, number]>>, ink: Int32Array): number {
  let inside = 0;
  for (let k = 0; k < ink.length; k += 2) if (shapes.some((corners) => insideQuad(corners, ink[k]!, ink[k + 1]!))) inside++;
  return inside / Math.max(1, ink.length / 2);
}

/** Fits the line exactly to its edge pixels, leaving out ones far off it (a finger, a curl). */
function refit(line: Line, edges: Edges): Line | null {
  const reach = Math.ceil(Math.hypot(edges.width, edges.height));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let t = -reach; t <= reach; t++) {
    const at = edgeNear(edges, line.rho * line.cos - t * line.sin, line.rho * line.sin + t * line.cos, line.cos, line.sin, line.angle);
    if (at === null) continue;
    xs.push(at % edges.width);
    ys.push(Math.floor(at / edges.width));
  }
  let keep = xs.map((_, index) => index);
  let fitted: { cos: number; sin: number; rho: number } | null = null;
  for (let round = 0; round < FIT_ROUNDS && keep.length >= MIN_FIT_POINTS; round++) {
    let mx = 0;
    let my = 0;
    for (const index of keep) {
      mx += xs[index]!;
      my += ys[index]!;
    }
    mx /= keep.length;
    my /= keep.length;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const index of keep) {
      const dx = xs[index]! - mx;
      const dy = ys[index]! - my;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    // The line runs along the direction of most spread; its normal is a quarter turn from that.
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy) + Math.PI / 2;
    let cos = Math.cos(theta);
    let sin = Math.sin(theta);
    if (cos * line.cos + sin * line.sin < 0) [cos, sin] = [-cos, -sin];
    const rho = mx * cos + my * sin;
    fitted = { cos, sin, rho };
    const misses = keep.map((index) => Math.abs(xs[index]! * cos + ys[index]! * sin - rho));
    const typical = [...misses].sort((a, b) => a - b)[Math.floor(misses.length / 2)]!;
    const allowed = Math.max(1, typical * 2.5);
    keep = keep.filter((_, at) => misses[at]! <= allowed);
  }
  if (!fitted) return null;
  return { ...line, ...fitted, angle: (Math.atan2(fitted.sin, fitted.cos) / DEGREE + 360) % 360 };
}

/** Corners in reading order: the one nearest the photo's top left first, then round clockwise. */
function cornersOf(four: Line[], width: number, height: number): Corners | null {
  const points: Array<[number, number]> = [];
  for (let at = 0; at < 4; at++) {
    const point = meet(four[(at + 3) % 4]!, four[at]!);
    if (!point) return null;
    points.push([Math.min(width, Math.max(0, point[0])), Math.min(height, Math.max(0, point[1]))]);
  }
  let area = 0;
  for (let at = 0; at < 4; at++) area += points[at]![0] * points[(at + 1) % 4]![1] - points[(at + 1) % 4]![0] * points[at]![1];
  // y grows downwards, so going round clockwise on screen gives a positive area here.
  if (area < 0) points.reverse();
  let first = 0;
  for (let at = 1; at < 4; at++) if (points[at]![0] + points[at]![1] < points[first]![0] + points[first]![1]) first = at;
  return [0, 1, 2, 3].flatMap((k) => points[(first + k) % 4]!) as Corners;
}

function looksLikeSheet(c: Corners, width: number, height: number, minShare: number): boolean {
  const near = Math.min(width, height) * WHOLE_PHOTO;
  const photo = [0, 0, width, 0, width, height, 0, height];
  if (photo.every((value, index) => Math.abs(value - c[index]!) <= near)) return false;
  let area = 0;
  for (let k = 0; k < 4; k++) area += c[k * 2]! * c[((k + 1) % 4) * 2 + 1]! - c[((k + 1) % 4) * 2]! * c[k * 2 + 1]!;
  return area / 2 >= width * height * minShare;
}

/** Moves each corner towards the middle by `by` pixels. */
function inset(c: Corners, by: number): Corners {
  const cx = (c[0] + c[2] + c[4] + c[6]) / 4;
  const cy = (c[1] + c[3] + c[5] + c[7]) / 4;
  return c.map((value, index) => {
    const centre = index % 2 ? cy : cx;
    return value + (value > centre ? -by : by);
  }) as Corners;
}

/** Width and height of the straight page: the longer of each pair of opposite sides. */
export function paperSize(c: Corners): [number, number] {
  const side = (a: number, b: number) => Math.hypot(c[b * 2]! - c[a * 2]!, c[b * 2 + 1]! - c[a * 2 + 1]!);
  return [Math.max(1, Math.round(Math.max(side(0, 1), side(3, 2)))), Math.max(1, Math.round(Math.max(side(0, 3), side(1, 2))))];
}

/**
 * The perspective map from the straight page (0..width, 0..height) to the photo's corners, as the
 * first 8 numbers of a 3x3 matrix whose last number is 1.
 */
export function pageToPhoto(c: Corners, width: number, height: number): number[] {
  const from = [0, 0, width, 0, width, height, 0, height];
  const rows: number[][] = [];
  for (let k = 0; k < 4; k++) {
    const [u, v, x, y] = [from[k * 2]!, from[k * 2 + 1]!, c[k * 2]!, c[k * 2 + 1]!];
    rows.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
    rows.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let row = col + 1; row < 8; row++) if (Math.abs(rows[row]![col]!) > Math.abs(rows[pivot]![col]!)) pivot = row;
    [rows[col], rows[pivot]] = [rows[pivot]!, rows[col]!];
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const factor = rows[row]![col]! / rows[col]![col]!;
      for (let k = col; k < 9; k++) rows[row]![k]! -= factor * rows[col]![k]!;
    }
  }
  return rows.map((row, index) => row[8]! / row[index]!);
}

/** Cuts the sheet out of the full photo as a straight page. Corners are in the full photo's pixels. */
export function warpPaper(source: Uint8ClampedArray, sourceWidth: number, sourceHeight: number, c: Corners): ImageData {
  const [width, height] = paperSize(c);
  const [a, b, cc, d, e, f, g, h] = pageToPhoto(c, width, height) as [number, number, number, number, number, number, number, number];
  const out = new Uint8ClampedArray(width * height * 4);
  const maxX = sourceWidth - 1;
  const maxY = sourceHeight - 1;
  for (let v = 0; v < height; v++) {
    const pv = v + 0.5;
    for (let u = 0; u < width; u++) {
      const pu = u + 0.5;
      const w = g * pu + h * pv + 1;
      const x = Math.min(maxX, Math.max(0, (a * pu + b * pv + cc) / w - 0.5));
      const y = Math.min(maxY, Math.max(0, (d * pu + e * pv + f) / w - 0.5));
      const x0 = x | 0;
      const y0 = y | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const tx = x - x0;
      const ty = y - y0;
      const i00 = (y0 * sourceWidth + x0) * 4;
      const i10 = (y0 * sourceWidth + x1) * 4;
      const i01 = (y1 * sourceWidth + x0) * 4;
      const i11 = (y1 * sourceWidth + x1) * 4;
      const at = (v * width + u) * 4;
      for (let k = 0; k < 3; k++) {
        const top = source[i00 + k]! + (source[i10 + k]! - source[i00 + k]!) * tx;
        const bottom = source[i01 + k]! + (source[i11 + k]! - source[i01 + k]!) * tx;
        out[at + k] = top + (bottom - top) * ty;
      }
      out[at + 3] = 255;
    }
  }
  return new ImageData(out, width, height);
}

/** The side where lines start is straight; the other side is ragged. It must be this much straighter. */
const ALIGN_GAIN = 2;

/** Text pieces (letters, words) are smaller than this share of the page's short side. */
const PIECE_MAX = 0.05;
const MIN_PIECES = 30;

/** Nearest neighbours of text pieces lie along the line: this many more one way than the other. */
const NEIGHBOUR_GAIN = 1.5;
const NEIGHBOUR_REACH = 0.06;
const MIN_TEXT_LINES = 4;
const TURN_INK = 0.6;
const TURN_REACH = 4;
const TURN_MIN_GROUND = 90;

export type Turn = 0 | 90 | 180 | 270;

/** Which way the text lines run, and the clockwise turn that would make the page upright, if sure. */
export interface TurnGuess {
  /** Text lines run up and down: the page lies on its side. Null when there is too little text to tell. */
  sideways: boolean | null;
  turn: Turn;
  /** The heuristic could not tell this way from upside down; a text reader can decide. */
  sure: boolean;
}

/**
 * How the cut page should be turned to be upright. Text lines give the axis: counts of ink along rows
 * peak at each line when lines run across. Which end is up comes from where lines start: printed and
 * written lines start at a straight margin and end ragged.
 */
export function pageTurn(rgba: Uint8ClampedArray, width: number, height: number): TurnGuess {
  const ink = turnInk(rgba, width, height);
  const rows = new Float64Array(height);
  const cols = new Float64Array(width);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (ink[y * width + x]) (rows[y]!++, cols[x]!++);
  const sideways = lineAxis(ink, width, height);
  if (sideways === null) return { sideways: null, turn: 0, sure: false };
  const [start, end] = sideways ? lineEnds(ink, width, height, cols, true) : lineEnds(ink, width, height, rows, false);
  if (start === null || end === null) return { sideways, turn: 0, sure: false };
  const startsFirst = start * ALIGN_GAIN < end;
  const startsLast = end * ALIGN_GAIN < start;
  // Upside down is never guessed from margins: bills with right-aligned amounts fool it. A text reader
  // (or the user) decides that.
  if (!sideways) return { sideways, turn: 0, sure: startsFirst };
  // Lines running down that start at the top read top to bottom: the page was turned a quarter clockwise.
  if (startsFirst) return { sideways, turn: 270, sure: true };
  if (startsLast) return { sideways, turn: 90, sure: true };
  return { sideways, turn: 270, sure: false };
}

/** Ink: pixels well darker than the brightest one nearby, where that is paper. */
function turnInk(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const gray = new Int32Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = luma(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
  const across = new Int32Array(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let best = 0;
      for (let k = Math.max(0, x - TURN_REACH); k <= Math.min(width - 1, x + TURN_REACH); k++) best = Math.max(best, gray[y * width + k]!);
      across[y * width + x] = best;
    }
  }
  const ink = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let ground = 0;
      for (let k = Math.max(0, y - TURN_REACH); k <= Math.min(height - 1, y + TURN_REACH); k++) ground = Math.max(ground, across[k * width + x]!);
      const at = y * width + x;
      ink[at] = ground >= TURN_MIN_GROUND && gray[at]! < ground * TURN_INK ? 1 : 0;
    }
  }
  return ink;
}

/**
 * Which way text lines run: each letter or word sits closest to its neighbour on the same line, as the
 * gap between letters is smaller than the gap between lines. Gaps are measured edge to edge, between
 * pieces side by side or one above the other. True for lines running up and down, null when unclear.
 */
function lineAxis(ink: Uint8Array, width: number, height: number): boolean | null {
  const short = Math.min(width, height);
  const boxes: number[] = [];
  const seen = new Uint8Array(ink.length);
  const queue = new Int32Array(ink.length);
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || seen[start]) continue;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let [left, right, top, bottom] = [width, 0, height, 0];
    for (let head = 0; head < tail; head++) {
      const at = queue[head]!;
      const x = at % width;
      const y = Math.floor(at / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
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
    if (tail >= 3 && Math.max(right - left, bottom - top) + 1 <= short * PIECE_MAX) boxes.push(left, top, right, bottom);
  }
  if (boxes.length / 4 < MIN_PIECES) return null;
  const reach = short * NEIGHBOUR_REACH;
  const cell = Math.max(1, Math.ceil(reach));
  const cols = Math.ceil(width / cell);
  const grid = new Map<number, number[]>();
  const keyOf = (k: number) => Math.floor((boxes[k + 1]! + boxes[k + 3]!) / 2 / cell) * cols + Math.floor((boxes[k]! + boxes[k + 2]!) / 2 / cell);
  for (let k = 0; k < boxes.length; k += 4) (grid.get(keyOf(k)) ?? grid.set(keyOf(k), []).get(keyOf(k))!).push(k);
  let across = 0;
  let down = 0;
  for (let k = 0; k < boxes.length; k += 4) {
    const [left, top, right, bottom] = [boxes[k]!, boxes[k + 1]!, boxes[k + 2]!, boxes[k + 3]!];
    const gx = Math.floor((left + right) / 2 / cell);
    const gy = Math.floor((top + bottom) / 2 / cell);
    let best = reach;
    let way = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const other of grid.get((gy + dy) * cols + gx + dx) ?? []) {
          if (other === k) continue;
          const gapX = Math.max(boxes[other]!, left) - Math.min(boxes[other + 2]!, right);
          const gapY = Math.max(boxes[other + 1]!, top) - Math.min(boxes[other + 3]!, bottom);
          // Side by side: they share rows. One above the other: they share columns.
          if (gapY < 0 && gapX >= 0 && gapX < best) [best, way] = [gapX, 1];
          else if (gapX < 0 && gapY >= 0 && gapY < best) [best, way] = [gapY, 2];
        }
      }
    }
    if (way === 1) across++;
    else if (way === 2) down++;
  }
  if (across >= down * NEIGHBOUR_GAIN) return false;
  if (down >= across * NEIGHBOUR_GAIN) return true;
  return null;
}

/**
 * For each text line, where its ink starts and ends along the line; returns how much the starts and
 * the ends wander (median distance from their median). [start, end], or nulls with too few lines.
 */
function lineEnds(ink: Uint8Array, width: number, height: number, profile: Float64Array, sideways: boolean): [number | null, number | null] {
  let mean = 0;
  for (const value of profile) mean += value;
  mean /= Math.max(1, profile.length);
  const starts: number[] = [];
  const ends: number[] = [];
  const length = sideways ? height : width;
  let from = -1;
  for (let at = 0; at <= profile.length; at++) {
    const inLine = at < profile.length && profile[at]! > mean * 0.5;
    if (inLine && from < 0) from = at;
    if (!inLine && from >= 0) {
      let first = length;
      let last = -1;
      for (let band = from; band < at; band++) {
        for (let along = 0; along < length; along++) {
          const lit = sideways ? ink[along * width + band] : ink[band * width + along];
          if (!lit) continue;
          first = Math.min(first, along);
          last = Math.max(last, along);
        }
      }
      if (last >= 0 && at - from >= 2) {
        starts.push(first);
        ends.push(last);
      }
      from = -1;
    }
  }
  if (starts.length < MIN_TEXT_LINES) return [null, null];
  return [wander(starts), wander(ends)];
}

function wander(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted[Math.floor(sorted.length / 2)]!;
  const gaps = sorted.map((value) => Math.abs(value - middle)).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]! + 1;
}
