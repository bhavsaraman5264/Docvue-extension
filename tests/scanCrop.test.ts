import { describe, expect, it } from 'vitest';
import { findPaper, findPapers, pageToPhoto, pageTurn, paperSize, warpPaper, type Corners } from '../src/tools/engine/scanCrop';

globalThis.ImageData ??= class {
  constructor(
    public data: Uint8ClampedArray,
    public width: number,
    public height: number,
  ) {}
} as unknown as typeof ImageData;

const W = 480;
const H = 640;

/** A photo: `floor` all round, a sheet with the given corners, and text lines on the sheet. */
function photo(corners: Corners, floor: (x: number, y: number) => number[], paper = [232, 234, 244]): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(W * H * 4);
  const inside = (x: number, y: number) => {
    for (let k = 0; k < 4; k++) {
      const [px, py, qx, qy] = [corners[k * 2]!, corners[k * 2 + 1]!, corners[((k + 1) % 4) * 2]!, corners[((k + 1) % 4) * 2 + 1]!];
      if ((qx - px) * (y - py) - (qy - py) * (x - px) < 0) return false;
    }
    return true;
  };
  // Text lines follow the sheet: a point's place along the top and left sides.
  const [ax, ay, bx, by, , , dx, dy] = corners;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let color = floor(x, y);
      if (inside(x, y)) {
        color = paper;
        const ux = bx - ax;
        const uy = by - ay;
        const vx = dx - ax;
        const vy = dy - ay;
        const det = ux * vy - uy * vx;
        const s = ((x - ax) * vy - (y - ay) * vx) / det;
        const t = (ux * (y - ay) - uy * (x - ax)) / det;
        const line = Math.round(t * 40);
        if (s > 0.1 && s < 0.85 && t > 0.08 && t < 0.92 && Math.abs(t * 40 - line) < 0.06 && Math.floor(s * 60) % 7 !== 6) color = [40, 40, 50];
      }
      rgba.set([...color, 255], (y * W + x) * 4);
    }
  }
  return rgba;
}

const granite = (x: number, y: number) => {
  const n = ((x * 7919 + y * 104729) % 97) / 97;
  const v = 50 + Math.round(n * 40);
  return [v, v, v + 4];
};

const close = (found: Corners | null, expected: Corners, within: number) => {
  expect(found).not.toBeNull();
  found!.forEach((value, index) => expect(Math.abs(value - expected[index]!), `corner value ${index}`).toBeLessThan(within));
};

describe('finding the paper in a photo', () => {
  it('finds a tilted sheet on a dark grainy floor', () => {
    const sheet: Corners = [70, 90, 400, 70, 420, 560, 60, 590];
    close(findPaper(photo(sheet, granite), W, H), sheet, 9);
  });

  it('finds a sheet on a light floor that is a little darker than the paper', () => {
    const sheet: Corners = [90, 60, 410, 80, 395, 600, 75, 585];
    close(findPaper(photo(sheet, () => [196, 192, 186]), W, H), sheet, 9);
  });

  it('cuts a sheet that runs out of the bottom of the photo at the photo edge', () => {
    const sheet: Corners = [80, 120, 420, 110, 430, 700, 70, 700];
    const found = findPaper(photo(sheet, granite), W, H);
    expect(found).not.toBeNull();
    expect(found![5]).toBeGreaterThan(H - 8);
    expect(found![7]).toBeGreaterThan(H - 8);
    expect(Math.abs(found![1] - 120)).toBeLessThan(9);
  });

  it('never cuts a normal page with a printed table', () => {
    const page = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const rule = (y === 150 || y === 151 || y === 450 || y === 451) && x >= 60 && x <= 420;
        const side = (x === 60 || x === 61 || x === 420 || x === 421) && y >= 150 && y <= 451;
        const text = y % 18 < 2 && y > 170 && y < 430 && x > 80 && x < 400 && Math.floor(x / 9) % 6 !== 5;
        if (rule || side || text) page.set([20, 20, 20], (y * W + x) * 4);
      }
    }
    expect(findPaper(page, W, H)).toBeNull();
  });

  it('leaves a photo that is already just the page', () => {
    const page = new Uint8ClampedArray(W * H * 4).fill(240);
    expect(findPaper(page, W, H)).toBeNull();
  });
});

describe('several sheets and turned pages', () => {
  /** A photo with several sheets on the floor. */
  function photoOf(sheets: Corners[]): Uint8ClampedArray {
    let rgba = photo(sheets[0]!, granite);
    for (const sheet of sheets.slice(1)) {
      const next = photo(sheet, () => [0, 0, 0]);
      for (let i = 0; i < rgba.length; i += 4) if (next[i]! > 0 || next[i + 1]! > 0) rgba.set(next.subarray(i, i + 4), i);
    }
    return rgba;
  }

  it('cuts two separate bills into two pages, top one first', () => {
    const top: Corners = [120, 40, 360, 40, 360, 290, 120, 290];
    const bottom: Corners = [110, 350, 370, 345, 375, 610, 115, 615];
    const found = findPapers(photoOf([bottom, top]), W, H);
    expect(found).toHaveLength(2);
    expect(found[0]![1]).toBeLessThan(found[1]![1]);
  });

  it('keeps one sheet as one page', () => {
    const sheet: Corners = [70, 90, 400, 70, 420, 560, 60, 590];
    expect(findPapers(photo(sheet, granite), W, H)).toHaveLength(1);
  });

  it('cuts nothing from a photo without writing', () => {
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgba.set(x > 100 && x < 380 && y > 100 && y < 540 ? [235, 235, 240, 255] : [...granite(x, y), 255], (y * W + x) * 4);
    expect(findPapers(rgba, W, H)).toHaveLength(0);
  });

  /** A page of left-aligned text lines, turned by `turn` degrees clockwise. */
  function textPage(turn: 0 | 90 | 270): { rgba: Uint8ClampedArray; width: number; height: number } {
    const [w, h] = [300, 420];
    const upright = new Uint8ClampedArray(w * h * 4).fill(240);
    for (let line = 0; line < 22; line++) {
      const length = 120 + ((line * 53) % 140);
      for (let x = 30; x < 30 + length; x++) {
        if (Math.floor(x / 5) % 4 === 3) continue;
        for (let k = 0; k < 4; k++) upright.set([30, 30, 30, 255], ((30 + line * 17 + k) * w + x) * 4);
      }
    }
    if (turn === 0) return { rgba: upright, width: w, height: h };
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Turned clockwise by 90: new (x, y) = (h - 1 - y, x); by 270: (y, w - 1 - x).
        const [nx, ny] = turn === 90 ? [h - 1 - y, x] : [y, w - 1 - x];
        out.set(upright.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (ny * h + nx) * 4);
      }
    }
    return { rgba: out, width: h, height: w };
  }

  it('turns a sideways page upright and leaves an upright one', () => {
    const upright = textPage(0);
    expect(pageTurn(upright.rgba, upright.width, upright.height)).toMatchObject({ sideways: false, turn: 0 });
    const right = textPage(90);
    expect(pageTurn(right.rgba, right.width, right.height)).toMatchObject({ sideways: true, turn: 270 });
    const left = textPage(270);
    expect(pageTurn(left.rgba, left.width, left.height)).toMatchObject({ sideways: true, turn: 90 });
  });
});

describe('straightening the sheet', () => {
  it('maps the page corners onto the photo corners', () => {
    const corners: Corners = [10, 20, 300, 5, 320, 410, 0, 400];
    const [w, h] = paperSize(corners);
    const [a, b, c, d, e, f, g, k] = pageToPhoto(corners, w, h) as number[];
    const map = (u: number, v: number) => [(a! * u + b! * v + c!) / (g! * u + k! * v + 1), (d! * u + e! * v + f!) / (g! * u + k! * v + 1)];
    const ends = [map(0, 0), map(w, 0), map(w, h), map(0, h)].flat();
    ends.forEach((value, index) => expect(value).toBeCloseTo(corners[index]!, 3));
  });

  it('cuts exactly the sheet out', () => {
    const source = new Uint8ClampedArray(100 * 80 * 4);
    for (let y = 0; y < 80; y++) for (let x = 0; x < 100; x++) source.set(x >= 20 && x < 70 && y >= 10 && y < 60 ? [250, 250, 250, 255] : [0, 0, 0, 255], (y * 100 + x) * 4);
    const page = warpPaper(source, 100, 80, [20, 10, 70, 10, 70, 60, 20, 60]);
    expect([page.width, page.height]).toEqual([50, 50]);
    for (const [x, y] of [[0, 0], [49, 0], [49, 49], [0, 49], [25, 25]]) expect(page.data[(y! * 50 + x!) * 4]).toBeGreaterThan(200);
  });
});
