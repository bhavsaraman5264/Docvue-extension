import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { maxBytes, minBytes, padJpeg, pickBetter } from '../src/tools/engine/examPhoto';
import { numberLabel, pageNumbers, visiblePage } from '../src/tools/engine/stamp';
import { customSpec, findTool, PHOTO_PRESETS, toolsForLabel } from '../src/tools/registry';

const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', name)));
const noProgress = () => undefined;
const fakeJpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);

describe('exam photo', () => {
  it('pads a small JPEG to the form minimum without touching the picture', () => {
    for (const min of [4 * 1024, 20 * 1024, 70_000, 300_000]) {
      const padded = padJpeg(fakeJpeg, min);
      expect(padded.length).toBeGreaterThanOrEqual(min);
      expect(padded.length).toBeLessThanOrEqual(min + 4);
      expect([padded[0], padded[1], padded[2], padded[3]]).toEqual([0xff, 0xd8, 0xff, 0xfe]);
      expect([...padded.subarray(padded.length - 5)]).toEqual([1, 2, 3, 0xff, 0xd9]);
    }
  });

  it('leaves big enough files and other formats alone', () => {
    expect(padJpeg(fakeJpeg, 3)).toBe(fakeJpeg);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    expect(padJpeg(png, 10_000)).toBe(png);
  });

  it('keeps every comment segment inside the JPEG length limit', () => {
    const padded = padJpeg(fakeJpeg, 300_000);
    let at = 2;
    while (padded[at] === 0xff && padded[at + 1] === 0xfe) {
      const length = (padded[at + 2]! << 8) | padded[at + 3]!;
      expect(length).toBeGreaterThanOrEqual(2);
      expect(length).toBeLessThanOrEqual(65_535);
      at += 2 + length;
    }
    expect(padded[at]).toBe(1);
  });

  it('prefers the clearest try that fits, else the smallest', () => {
    const size = (n: number) => new Uint8Array(n);
    const limit = 100;
    expect(pickBetter(size(150), size(90), limit).length).toBe(90);
    expect(pickBetter(size(60), size(90), limit).length).toBe(90);
    expect(pickBetter(size(90), size(150), limit).length).toBe(90);
    expect(pickBetter(size(200), size(150), limit).length).toBe(150);
  });

  it('uses limits that portals counting 1000 or 1024 bytes a KB both accept', () => {
    const ibps = PHOTO_PRESETS.find((item) => item.id === 'ibps-photo')!.spec;
    expect(maxBytes(ibps)).toBe(50_000);
    expect(minBytes(ibps)).toBe(20 * 1024);
    for (const preset of PHOTO_PRESETS) expect(preset.spec.minKb).toBeLessThan(preset.spec.maxKb);
  });

  it('checks the user own size', () => {
    expect(customSpec('', '50', '', '')).toEqual({ minKb: 0, maxKb: 50, width: 0, height: 0, fit: 'crop' });
    expect(customSpec('10', '30', '200', '230')?.width).toBe(200);
    expect(customSpec('', '', '', '')).toBeNull();
    expect(customSpec('60', '50', '', '')).toBeNull();
    expect(customSpec('', '50', '200', '')).toBeNull();
    expect(customSpec('', '50', '99999', '100')).toBeNull();
  });
});

describe('ID card copy', () => {
  it('takes two sides and is not offered for a single photo from the viewer', () => {
    expect(findTool('id-card')?.maxFiles).toBe(2);
    expect(toolsForLabel('JPG').map((tool) => tool.id)).not.toContain('id-card');
    expect(toolsForLabel('PDF').map((tool) => tool.id)).toEqual(expect.arrayContaining(['watermark', 'page-numbers']));
  });
});

describe('page numbers and watermark placement', () => {
  const map = (m: number[], x: number, y: number) => [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];
  const box = { x: 10, y: 20, width: 600, height: 800 };

  it('follows a turned page so numbers sit at the bottom the reader sees', () => {
    const upright = visiblePage(box, 0);
    expect(map(upright.matrix, 0, 0)).toEqual([10, 20]);
    const turned = visiblePage(box, 90);
    expect([turned.width, turned.height]).toEqual([800, 600]);
    expect(map(turned.matrix, 0, 0)).toEqual([610, 20]);
    expect(map(turned.matrix, turned.width, turned.height)).toEqual([10, 820]);
    expect(map(visiblePage(box, 180).matrix, 0, 0)).toEqual([610, 820]);
    expect(map(visiblePage(box, -90).matrix, 0, 0)).toEqual([10, 820]);
  });

  it('labels pages', () => {
    expect(numberLabel(0, 9, 'plain')).toBe('1');
    expect(numberLabel(8, 9, 'of-total')).toBe('9 / 9');
  });

  it('numbers every page of a real PDF with turned pages and keeps them all', async () => {
    const input = { name: 'rotated.pdf', bytes: fixture('rotated-pages.pdf') };
    const before = await PDFDocument.load(input.bytes);
    const result = await pageNumbers(input, 'of-total', 'right', noProgress);
    const after = await PDFDocument.load(result.files[0]!.bytes);
    expect(after.getPageCount()).toBe(before.getPageCount());
    expect(after.getPages().map((page) => page.getRotation().angle)).toEqual(before.getPages().map((page) => page.getRotation().angle));
    expect(result.files[0]!.name).toBe('rotated-numbered.pdf');
  });
});
