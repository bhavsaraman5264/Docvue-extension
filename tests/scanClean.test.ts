import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { assembleClean } from '../src/tools/engine/cleanPdf';
import { DEFAULT_FIXES, luma, otsu, packBits, paintPage, planPage, speckles, tiltOf, type CleanChoice, type CleanFix } from '../src/tools/engine/scanClean';
import { findTool, toolsForLabel } from '../src/tools/registry';

/** The same fake page as the app's ScanCleanTest.kt: paper, text lines, a finger, holes. */
const width = 450;
const height = 640;
const paper = [236, 228, 205];
const ink = [30, 30, 40];
const skin = [196, 140, 110];
/** The defaults plus white paper, the strongest cleaning. */
const everything: CleanChoice = { fixes: [...DEFAULT_FIXES, 'light'], blackWhite: false };
const defaults: CleanChoice = { fixes: [...DEFAULT_FIXES], blackWhite: false };
const only = (...fixes: CleanFix[]): CleanChoice => ({ fixes, blackWhite: false });

function set(pixels: Uint8ClampedArray, x: number, y: number, color: number[]): void {
  pixels.set(color, (y * width + x) * 4);
  pixels[(y * width + x) * 4 + 3] = 255;
}

const gray = (pixels: Uint8ClampedArray, x: number, y: number) => {
  const at = (y * width + x) * 4;
  return luma(pixels[at]!, pixels[at + 1]!, pixels[at + 2]!);
};

function page(tilt = 0): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(pixels, x, y, paper);
  const slope = Math.tan((tilt * Math.PI) / 180);
  for (let line = 0; line < 40; line++) {
    for (let x = 60; x < width - 60; x++) {
      if (Math.floor(x / 6) % 5 === 4) continue;
      const y = Math.round(60 + line * 13 + (x - width / 2) * slope);
      if (y >= 0 && y < height) set(pixels, x, y, ink);
      if (x % 3 === 0 && y + 1 < height) set(pixels, x, y + 1, ink);
    }
  }
  return pixels;
}

function withFinger(pixels: Uint8ClampedArray): Uint8ClampedArray {
  for (let y = 300; y < 330; y++) for (let x = 0; x < 110; x++) set(pixels, x, y, skin);
  for (let y = 295; y < 335; y++) for (let x = 0; x < 115; x++) if (Math.hypot(x - 100, y - 315) < 18) set(pixels, x, y, skin);
  return pixels;
}

function withHole(pixels: Uint8ClampedArray, cx: number, cy: number, radius: number): Uint8ClampedArray {
  for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++) if (Math.hypot(x - cx, y - cy) <= radius) set(pixels, x, y, [40, 40, 40]);
  return pixels;
}

function cleaned(pixels: Uint8ClampedArray, choice: CleanChoice): Uint8ClampedArray {
  const out = pixels.slice();
  paintPage(planPage(pixels, width, height, choice), out, width, height, null);
  return out;
}

describe('clean scan engine', () => {
  it('removes a finger at the edge and keeps the text', () => {
    const pixels = withFinger(page());
    expect(planPage(pixels, width, height, everything).found).toBe(true);
    const out = cleaned(pixels, everything);
    expect(gray(out, 40, 315)).toBeGreaterThan(235);
    expect(gray(out, 90, 310)).toBeGreaterThan(235);
    expect(gray(out, 61, 60)).toBeLessThan(90);
    expect(gray(out, 30, 30)).toBeGreaterThan(245);
  });

  it('finds nothing on a clean page', () => {
    const plan = planPage(page(), width, height, everything);
    expect(plan.found).toBe(false);
    expect(plan.blank).toBe(false);
    expect(plan.tilt).toBe(0);
  });

  it('keeps a dark printed block in the middle', () => {
    const pixels = page();
    for (let y = 300; y < 360; y++) for (let x = 150; x < 300; x++) set(pixels, x, y, ink);
    expect(planPage(pixels, width, height, everything).found).toBe(false);
    expect(gray(cleaned(pixels, everything), 220, 330)).toBeLessThan(90);
  });

  it('removes punch holes only when asked', () => {
    const pixels = withHole(withHole(page(), 25, 200, 7), 25, 440, 7);
    expect(planPage(pixels, width, height, everything).found).toBe(true);
    expect(planPage(pixels, width, height, only('edges', 'light')).found).toBe(false);
    expect(gray(cleaned(pixels, everything), 25, 200)).toBeGreaterThan(230);
  });

  it('leaves fingers when edges are off', () => {
    expect(planPage(withFinger(page()), width, height, only('light')).found).toBe(false);
  });

  it('finds tilted text and leaves a straight page alone', () => {
    expect(Math.abs(planPage(page(2), width, height, everything).tilt - 2)).toBeLessThan(0.3);
    expect(Math.abs(planPage(page(-1.5), width, height, everything).tilt + 1.5)).toBeLessThan(0.3);
    const points: number[] = [];
    for (let line = 0; line < 30; line++) for (let x = 0; x < 300; x += 2) points.push(x, Math.round(40 + line * 15 + x * Math.tan((3 * Math.PI) / 180)));
    expect(Math.abs(tiltOf(Int32Array.from(points), 400, 600) - 3)).toBeLessThan(0.2);
  });

  it('calls an empty page blank', () => {
    const empty = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(empty, x, y, paper);
    expect(planPage(empty, width, height, everything).blank).toBe(true);
  });

  it('keeps the paper colour without even light', () => {
    const out = cleaned(withFinger(page()), only('edges'));
    const paperGray = luma(paper[0]!, paper[1]!, paper[2]!);
    expect(Math.abs(gray(out, 30, 30) - paperGray)).toBeLessThan(6);
    expect(Math.abs(gray(out, 40, 315) - paperGray)).toBeLessThan(12);
  });

  it('removes lone specks and keeps full stops', () => {
    const w = 60;
    const dark = new Uint8Array(w * w);
    dark[10 * w + 10] = 1;
    // A lone 3x3 speck in the margin.
    for (let y = 40; y <= 42; y++) for (let x = 10; x <= 12; x++) dark[y * w + x] = 1;
    // A letter stroke with a full stop 2 pixels after it.
    for (let y = 20; y <= 34; y++) for (let x = 40; x <= 41; x++) dark[y * w + x] = 1;
    for (let y = 32; y <= 34; y++) for (let x = 44; x <= 46; x++) dark[y * w + x] = 1;
    const marks = speckles(dark, w, w);
    expect(marks[10 * w + 10]).toBe(1);
    expect(marks[41 * w + 11]).toBe(1);
    expect(marks[33 * w + 45]).toBe(0);
    expect(marks[25 * w + 40]).toBe(0);
    expect(marks.reduce((sum, value) => sum + value, 0)).toBe(10);
  });

  it('fills a light fingernail inside the finger', () => {
    const pixels = withFinger(page());
    for (let y = 308; y < 322; y++) for (let x = 90; x < 104; x++) set(pixels, x, y, [238, 226, 214]);
    for (let y = 306; y < 324; y++) for (let x = 88; x < 106; x++) if (y === 306 || y === 323 || x === 88 || x === 105) set(pixels, x, y, [150, 100, 80]);
    const out = cleaned(pixels, everything);
    const low: string[] = [];
    for (let y = 300; y < 330; y += 2) for (let x = 80; x < 110; x += 2) if (gray(out, x, y) <= 200) low.push(`${x},${y}=${gray(out, x, y)}`);
    expect(low).toEqual([]);
  });

  it('removes a finger with a light middle even when a dark table shows too', () => {
    const pixels = page();
    // Dark wood along the bottom and right.
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (y > height - 30 || x > width - 18) set(pixels, x, y, [70, 55, 40]);
    // A shaded finger: darker rim, light middle band.
    for (let y = 290; y < 340; y++) {
      for (let x = 0; x < 145; x++) {
        if (x > 120 && Math.hypot(x - 120, y - 315) > 25) continue; // round tip
        const edge = Math.min(y - 290, 339 - y, 145 - x);
        set(pixels, x, y, edge < 16 ? [168, 112, 90] : [217, 170, 145]);
      }
    }
    const out = cleaned(pixels, everything);
    for (const [x, y] of [[30, 315], [60, 315], [100, 300], [100, 330], [width - 5, 100], [200, height - 5]]) {
      expect(gray(out, x!, y!), `${x},${y}`).toBeGreaterThan(235);
    }
    expect(gray(out, 200, 60)).toBeLessThan(90);
  });

  it('turns a phone shadow smoothly into paper and keeps the text in it', () => {
    const pixels = page();
    for (let y = 250; y < 450; y++) {
      for (let x = 100; x < 350; x++) {
        const at = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) pixels[at + c] = pixels[at + c]! * 0.6;
      }
    }
    const out = cleaned(pixels, everything);
    for (const [x, y] of [[150, 300], [340, 440], [101, 258], [99, 258], [200, 452]]) expect(gray(out, x!, y!), `${x},${y}`).toBeGreaterThan(235);
    expect(gray(out, 200, 307)).toBeLessThan(110);
  });

  it('keeps text at least as dark as it was while the paper turns white', () => {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(pixels, x, y, [200, 196, 188]);
    for (let line = 0; line < 30; line++) for (let x = 60; x < 390; x++) if (Math.floor(x / 6) % 5 !== 4) for (let k = 0; k < 2; k++) set(pixels, x, 60 + line * 16 + k, [50, 50, 55]);
    const out = cleaned(pixels, everything);
    expect(gray(out, 30, 30)).toBeGreaterThan(245);
    // Never lighter than in the photo; a little darker is the aim.
    expect(gray(out, 61, 60)).toBeLessThanOrEqual(50);
    expect(gray(out, 200, 60 + 16 * 10)).toBeLessThanOrEqual(50);
  });

  it('keeps colour: a yellow bill stays yellow, a blue band stays blue', () => {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(pixels, x, y, [235, 215, 120]);
    for (let y = 200; y < 260; y++) for (let x = 40; x < 410; x++) set(pixels, x, y, [70, 110, 200]);
    for (let line = 0; line < 20; line++) for (let x = 60; x < 390; x++) if (Math.floor(x / 6) % 5 !== 4) set(pixels, x, 300 + line * 14, ink);
    const out = cleaned(pixels, everything);
    const at = (x: number, y: number) => [...out.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
    const [r, , b] = at(20, 20);
    expect(r! - b!).toBeGreaterThan(80);
    const [br, , bb] = at(220, 230);
    expect(bb! - br!).toBeGreaterThan(80);
    // Black and white still turns the paper white.
    const plain = pixels.slice();
    paintPage(planPage(pixels, width, height, { fixes: [...DEFAULT_FIXES], blackWhite: true }), plain, width, height, null);
    expect(gray(plain, 20, 20)).toBeGreaterThan(245);
  });

  it('by default only lifts a shadow to the paper colour; paper and text keep their colour', () => {
    const pixels = page();
    for (let y = 250; y < 450; y++) {
      for (let x = 100; x < 350; x++) {
        const at = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) pixels[at + c] = pixels[at + c]! * 0.6;
      }
    }
    const out = cleaned(pixels, defaults);
    const colour = (x: number, y: number) => [...out.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
    // Paper far from the shadow is as it was, not white.
    colour(30, 30).forEach((value, c) => expect(Math.abs(value - paper[c]!)).toBeLessThan(8));
    // The shadow became paper coloured.
    colour(150, 300).forEach((value, c) => expect(Math.abs(value - paper[c]!)).toBeLessThan(14));
    // Text outside the shadow is untouched; inside it stays as dark as it was.
    expect(Math.abs(gray(out, 61, 60) - gray(pixels, 61, 60))).toBeLessThan(10);
    expect(gray(out, 200, 307)).toBeLessThanOrEqual(gray(pixels, 200, 307) + 4);
  });

  it('leaves a drawing or stamp exactly as it was, even with white paper', () => {
    const pixels = page();
    // A blue ring stamp, far bigger than a line of text.
    for (let y = 380; y < 460; y++) for (let x = 250; x < 330; x++) {
      const r = Math.hypot(x - 290, y - 420);
      if (r > 30 && r < 36) set(pixels, x, y, [60, 70, 170]);
    }
    const out = cleaned(pixels, everything);
    for (const [x, y] of [[290, 386], [256, 420], [324, 420]]) {
      const at = (y! * width + x!) * 4;
      expect([...out.subarray(at, at + 3)]).toEqual([...pixels.subarray(at, at + 3)]);
    }
    // Text elsewhere still gets cleaned: the paper around it turns white.
    expect(gray(out, 30, 30)).toBeGreaterThan(245);
  });

  it('keeps a printed box at the edge', () => {
    const pixels = page();
    for (let y = 300; y < 360; y++) for (let x = 0; x < 120; x++) set(pixels, x, y, ink);
    expect(planPage(pixels, width, height, everything).found).toBe(false);
  });

  it('cleans the very edge of the page too', () => {
    const pixels = page();
    for (let y = 0; y < height; y++) for (let x = 0; x < 12; x++) set(pixels, x, y, [90, 70, 50]);
    const out = cleaned(pixels, everything);
    for (let y = 0; y < height; y += 7) expect(gray(out, 0, y)).toBeGreaterThan(230);
  });

  it('splits ink from paper and packs ink as 1 bits', () => {
    const counts = new Int32Array(256);
    counts[40] = 100;
    counts[230] = 900;
    const line = otsu(counts);
    expect(line).toBeGreaterThanOrEqual(40);
    expect(line).toBeLessThan(230);
    const row = new Uint8ClampedArray(10 * 4).fill(255);
    row.set([0, 0, 0, 255], 0);
    row.set([0, 0, 0, 255], 9 * 4);
    expect([...packBits(row, 10, 1, 128)]).toEqual([0x80, 0x40]);
  });
});

describe('clean scan PDF', () => {
  const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', name)));

  it('is a PDF tool after Scan', () => {
    expect(findTool('clean-scan')?.input).toBe('pdf');
    expect(toolsForLabel('PDF').map((tool) => tool.id)).toContain('clean-scan');
  });

  it('copies untouched pages, adds 1-bit pages at the seen size and can drop blank ones', async () => {
    const input = { name: 'rotated.pdf', bytes: fixture('rotated-pages.pdf') };
    const before = await PDFDocument.load(input.bytes);
    const count = before.getPageCount();
    const bits = new Uint8Array(((8 + 7) >> 3) * 4).fill(0xaa);
    const cut = { corners: null, turn: 0 as const };
    const preview = new Uint8Array(0);
    const pages = Array.from({ length: count }, (_, index) =>
      index === 1 ? { kind: 'bits' as const, bytes: bits, width: 8, height: 4, blank: false, found: true, source: index, cut, preview } : { kind: 'same' as const, bytes: null, width: 1, height: 1, blank: index === 0, found: false, source: index, cut, preview },
    );
    const choice: CleanChoice = { fixes: ['blank', 'light'], blackWhite: true };
    const result = await assembleClean(input, pages, choice, () => undefined);
    const after = await PDFDocument.load(result.files[0]!.bytes);
    expect(after.getPageCount()).toBe(count - 1);
    expect(result.files[0]!.name).toBe('rotated-clean.pdf');
    expect(result.notes).toEqual(['clean_found']);
    // The 1-bit page is upright at the size the reader saw the old one.
    const made = after.getPage(0);
    const old = before.getPage(1);
    const turned = old.getRotation().angle % 180 !== 0;
    expect(made.getRotation().angle).toBe(0);
    expect(made.getWidth()).toBeCloseTo(turned ? old.getHeight() : old.getWidth());
    const xobjects = made.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const image = after.context.lookup(xobjects.values()[0]) as PDFRawStream;
    expect(image.dict.get(PDFName.of('BitsPerComponent'))?.toString()).toBe('1');
    // Untouched pages keep their turn.
    expect(after.getPage(1).getRotation().angle).toBe(before.getPage(2).getRotation().angle);
  });
});
