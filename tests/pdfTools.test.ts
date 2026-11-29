import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError, PasswordRequired } from '../src/core/errors';
import { extract, isEncrypted, lock, merge, organize, pageCount, split, unlock } from '../src/tools/engine/pdfOps';
import { blocksToPdf, textToBlocks } from '../src/tools/engine/pdfWriter';
import { passwordCandidates } from '../src/unlock/passwordRules';

const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', name)));
const noProgress = () => undefined;

describe('PDF tools on real files from the Android app tests', () => {
  it('counts, splits and extracts pages without losing any', async () => {
    const input = { name: 'mixed.pdf', bytes: fixture('mixed-sizes.pdf') };
    const count = await pageCount(input);
    expect(count).toBeGreaterThan(1);
    const parts = await split(input, 1, noProgress);
    const sizes = await Promise.all(parts.files.map(async (file) => (await PDFDocument.load(file.bytes)).getPageCount()));
    expect(sizes).toEqual([1, count - 1]);
    expect(parts.files.map((file) => file.name)).toEqual(['mixed-part1.pdf', 'mixed-part2.pdf']);
    const one = await extract(input, count, count);
    expect((await PDFDocument.load(one.files[0]!.bytes)).getPageCount()).toBe(1);
  });

  it('merges in order and organizes with rotation', async () => {
    const a = { name: 'simple.pdf', bytes: fixture('simple.pdf') };
    const b = { name: 'rotated.pdf', bytes: fixture('rotated-pages.pdf') };
    const total = (await pageCount(a)) + (await pageCount(b));
    const merged = await merge([a, b], noProgress);
    expect((await PDFDocument.load(merged.files[0]!.bytes)).getPageCount()).toBe(total);

    const organized = await organize(b, [{ index: 0, rotation: 90 }]);
    const doc = await PDFDocument.load(organized.files[0]!.bytes);
    expect(doc.getPageCount()).toBe(1);
    const original = (await PDFDocument.load(b.bytes)).getPage(0).getRotation().angle;
    expect(doc.getPage(0).getRotation().angle).toBe((original + 90) % 360);
  });

  it('adds a password and removes it again', async () => {
    const plain = { name: 'simple.pdf', bytes: fixture('simple.pdf') };
    const locked = await lock(plain, 'secret');
    const lockedBytes = locked.files[0]!.bytes;
    expect(await isEncrypted(lockedBytes)).toBe(true);
    await expect(unlock({ name: 'x.pdf', bytes: lockedBytes, password: 'wrong' })).rejects.toBeInstanceOf(PasswordRequired);
    const unlocked = await unlock({ name: 'x.pdf', bytes: lockedBytes, password: 'secret' });
    expect(await isEncrypted(unlocked.files[0]!.bytes)).toBe(false);
    expect(await pageCount({ name: 'u', bytes: unlocked.files[0]!.bytes })).toBe(await pageCount(plain));
  });

  it('says so when a PDF had no password', async () => {
    const result = await unlock({ name: 'simple.pdf', bytes: fixture('simple.pdf') });
    expect(result.notes).toEqual(['unlock_not_locked']);
  });

  it('opens the fake Aadhaar with the smart-unlock guess', async () => {
    const bytes = fixture('Aadhaar_fake_ASHA1990.pdf');
    expect(await isEncrypted(bytes)).toBe(true);
    await expect(pageCount({ name: 'a.pdf', bytes })).rejects.toBeInstanceOf(PasswordRequired);
    const guesses = passwordCandidates('aadhaar', { name: 'Asha Devi', birthYear: '1990', birthDate: '', pan: '', mobile: '' });
    const opened = await unlock({ name: 'a.pdf', bytes, password: guesses[0] });
    expect(await isEncrypted(opened.files[0]!.bytes)).toBe(false);
  });

  it('rejects files that are not PDFs', async () => {
    await expect(pageCount({ name: 'x.pdf', bytes: new TextEncoder().encode('not a pdf') })).rejects.toBeInstanceOf(AppError);
  });
});

describe('Word and text to PDF writer', () => {
  beforeAll(() => {
    // The writer loads fonts by URL inside the extension; here they come from the public folder.
    vi.stubGlobal('fetch', async (path: string) => {
      const bytes = readFileSync(join(__dirname, '..', 'public', path));
      return new Response(bytes);
    });
  });

  it('writes Hindi and English text with embedded fonts', async () => {
    const result = await blocksToPdf(
      [
        { kind: 'paragraph', runs: [{ text: 'Docvue test', bold: true }], heading: 1 },
        { kind: 'paragraph', runs: [{ text: 'नमस्ते दुनिया, यह एक परीक्षण है। Mixed English text that is long enough to wrap onto a second line in the PDF.' }], heading: 0 },
        { kind: 'paragraph', runs: [{ text: 'First point' }], heading: 0, marker: '•' },
        { kind: 'table', rows: [[[{ text: 'Name' }], [{ text: 'नाम' }]], [[{ text: 'Asha' }], [{ text: 'आशा' }]]] },
        { kind: 'pageBreak' },
        { kind: 'paragraph', runs: [{ text: '漢字 has no font, so it becomes question marks' }], heading: 0 },
      ],
      'test',
      noProgress,
    );
    const doc = await PDFDocument.load(result.bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(result.bytes.length).toBeLessThan(400_000);
  });

  it('keeps plain text lines', async () => {
    const blocks = textToBlocks('one\r\ntwo\n\nfour');
    expect(blocks).toHaveLength(4);
    const result = await blocksToPdf(blocks, 'plain', noProgress);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  });
});
