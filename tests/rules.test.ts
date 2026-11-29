import { describe, expect, it } from 'vitest';
import { shouldOpenInDocsy } from '../src/background/intercept';
import { detectType, labelFromName, typeFromZipEntries } from '../src/core/detect';
import { formatBytes, renameWith, sizeSavedPercent } from '../src/core/format';
import { deduped, favoritesNewestFirst, MAX_RECENTS, orphanIds, toggleFavorite, upsert, type RecentFile } from '../src/core/recentsLogic';
import { sniffDelimiter } from '../src/office/csv';
import { clampScale, fitScale, isAtFit, scaleAfterResize, shouldSnapToFit, wheelZoomFactor } from '../src/pdf/zoomRules';
import { splitParts, TOOLS } from '../src/tools/registry';
import { guessDocKind, passwordCandidates, type UnlockDetails } from '../src/unlock/passwordRules';

const details = (patch: Partial<UnlockDetails>): UnlockDetails => ({ name: '', birthYear: '', birthDate: '', pan: '', mobile: '', ...patch });

describe('password rules (same as the app)', () => {
  it('builds the Aadhaar password from name and birth year', () => {
    expect(passwordCandidates('aadhaar', details({ name: 'Asha Verma', birthYear: '1990' }))).toContain('ASHA1990');
    // Short first names: with and without the space.
    expect(passwordCandidates('aadhaar', details({ name: 'Om Prakash', birthYear: '1985' }))).toEqual(['OMPR1985', 'OM P1985']);
  });

  it('builds income tax and Form 16 passwords from PAN and date of birth', () => {
    const pan = details({ pan: 'ABCDE1234F', birthDate: '01/02/1990' });
    expect(passwordCandidates('income-tax', pan)).toEqual(['abcde1234f01021990']);
    expect(passwordCandidates('form16', pan)).toEqual(['ABCDE01021990']);
    expect(passwordCandidates('form26as', pan)).toEqual(['01021990']);
  });

  it('never makes more than eight bank guesses and needs details', () => {
    const list = passwordCandidates('bank', details({ name: 'Ravi Kumar', birthDate: '15081992', mobile: '9876543210' }));
    expect(list.length).toBeLessThanOrEqual(8);
    expect(list).toContain('RAVI1508');
    expect(passwordCandidates('bank', details({}))).toEqual([]);
    expect(passwordCandidates('other', details({ name: 'x', birthDate: '1' }))).toEqual([]);
  });

  it('guesses the document kind from the file name', () => {
    expect(guessDocKind('EAadhaar_1234.pdf')).toBe('aadhaar');
    expect(guessDocKind('Form16_2024.pdf')).toBe('form16');
    expect(guessDocKind('26AS-2023.pdf')).toBe('form26as');
    expect(guessDocKind('ITR-V.pdf')).toBe('income-tax');
    expect(guessDocKind('HDFC statement.pdf')).toBe('bank');
    expect(guessDocKind('notes.pdf')).toBe('other');
  });
});

const recent = (patch: Partial<RecentFile>): RecentFile => ({
  id: 'a',
  name: 'a.pdf',
  size: 10,
  label: 'PDF',
  openedAt: 1,
  favorite: false,
  favoritedAt: 0,
  source: 'blob',
  ...patch,
});

describe('recent list rules (same as the app)', () => {
  it('keeps one entry per file and the newest time', () => {
    const list = upsert([recent({ id: 'old', openedAt: 1 })], recent({ id: 'new', openedAt: 5 }));
    expect(list).toHaveLength(1);
    expect(list[0]!.openedAt).toBe(5);
  });

  it('never loses a favorite when merging copies', () => {
    const list = deduped([recent({ id: 'x', favorite: true, favoritedAt: 3, openedAt: 1 }), recent({ id: 'y', openedAt: 9 })]);
    expect(list[0]!.favorite).toBe(true);
    expect(list[0]!.favoritedAt).toBe(3);
  });

  it('prefers a reusable file handle over a cached copy', () => {
    const list = deduped([recent({ id: 'h', source: 'handle', openedAt: 1 }), recent({ id: 'b', source: 'blob', openedAt: 2 })]);
    expect(list[0]!.id).toBe('h');
    expect(list[0]!.openedAt).toBe(2);
  });

  it('caps plain recents but keeps every favorite', () => {
    let list: RecentFile[] = [recent({ id: 'fav', name: 'fav.pdf', favorite: true, favoritedAt: 1, openedAt: 0 })];
    for (let index = 0; index < MAX_RECENTS + 20; index++) list = upsert(list, recent({ id: `f${index}`, name: `f${index}.pdf`, openedAt: index + 1 }));
    expect(list.filter((file) => !file.favorite)).toHaveLength(MAX_RECENTS);
    expect(list.some((file) => file.id === 'fav')).toBe(true);
  });

  it('sorts favorites by when they were starred and finds orphans', () => {
    let list = [recent({ id: '1', name: '1' }), recent({ id: '2', name: '2' })];
    list = toggleFavorite(list, '1', 10);
    list = toggleFavorite(list, '2', 20);
    expect(favoritesNewestFirst(list).map((file) => file.id)).toEqual(['2', '1']);
    expect(orphanIds(['1', '3', 'tmp-x'], list)).toEqual(['3']);
  });
});

describe('zoom rules (same as the app)', () => {
  it('fits, snaps and clamps', () => {
    expect(fitScale(800, 400)).toBe(2);
    expect(isAtFit(2.01, 2)).toBe(true);
    expect(shouldSnapToFit(1.9, 2)).toBe(true);
    expect(shouldSnapToFit(1.5, 2)).toBe(false);
    expect(clampScale(100)).toBe(8);
    expect(clampScale(0.01)).toBe(0.25);
  });

  it('keeps fit readers at fit and others relative after a resize', () => {
    expect(scaleAfterResize(2, 800, 1200, 400)).toBe(3);
    expect(scaleAfterResize(4, 800, 1200, 400)).toBe(6);
  });

  it('treats mouse wheels in steps and trackpad pinches smoothly', () => {
    expect(wheelZoomFactor(-100, 0)).toBeCloseTo(1.1);
    expect(wheelZoomFactor(100, 0)).toBeCloseTo(1 / 1.1);
    expect(wheelZoomFactor(-3.5, 0)).toBeCloseTo(Math.exp(0.035));
  });
});

describe('file detection', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('trusts bytes over names', () => {
    expect(detectType(bytes('%PDF-1.7 ...'), 'report.csv')).toBe('pdf');
    expect(detectType(new Uint8Array([0x50, 0x4b, 3, 4]), 'a.docx')).toBe('docx');
    expect(detectType(new Uint8Array([0x50, 0x4b, 3, 4]), 'a.zip')).toBe('zip');
    expect(detectType(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'a.doc')).toBe('ole');
    expect(detectType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'photo')).toBe('image');
    expect(detectType(bytes('a,b\n1,2'), 'x.csv')).toBe('csv');
    expect(detectType(bytes('hello'), 'x.log')).toBe('text');
    expect(detectType(new Uint8Array([1, 0, 2]), 'x.bin')).toBe('unknown');
    expect(detectType(new Uint8Array(), 'x')).toBe('empty');
  });

  it('reads Office type from zip folders and labels names', () => {
    expect(typeFromZipEntries(['[Content_Types].xml', 'xl/workbook.xml'])).toBe('xlsx');
    expect(labelFromName('Deck.PPTX')).toBe('PPT');
  });
});

describe('tools', () => {
  it('lists all app tools in the app order', () => {
    expect(TOOLS.map((tool) => tool.id)).toEqual([
      'compress',
      'merge',
      'split',
      'extract',
      'lock',
      'unlock',
      'organize',
      'watermark',
      'page-numbers',
      'pdf-to-word',
      'pdf-to-excel',
      'word-to-pdf',
      'text-to-pdf',
      'pdf-to-text',
      'scan',
      'clean-scan',
      'id-card',
      'photos',
      'pdf-to-jpg',
      'shrink-photo',
    ]);
  });

  it('splits without losing pages', () => {
    expect(splitParts(10, 4)).toEqual([
      [0, 3],
      [4, 9],
    ]);
    expect(splitParts(1, 1)).toBeNull();
    expect(splitParts(10, 10)).toBeNull();
  });

  it('formats sizes and names', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(20 * 1024 * 1024)).toBe('20 MB');
    expect(sizeSavedPercent(1000, 250)).toBe(75);
    expect(sizeSavedPercent(1000, 1200)).toBeNull();
    expect(renameWith('report.final.pdf', '-small', '.pdf')).toBe('report.final-small.pdf');
  });

  it('sniffs CSV delimiters', () => {
    expect(sniffDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(sniffDelimiter('a\tb\n1\t2')).toBe('\t');
    expect(sniffDelimiter('name,amount\n"Asha, Verma",100\nRavi,200')).toBe(',');
  });
});

describe('web PDF interception', () => {
  it('opens viewable PDFs and leaves downloads alone', () => {
    expect(shouldOpenInDocsy('https://x.in/a', [{ name: 'Content-Type', value: 'application/pdf' }])).toBe(true);
    expect(shouldOpenInDocsy('https://x.in/a.pdf', [{ name: 'content-type', value: 'application/octet-stream' }])).toBe(true);
    expect(shouldOpenInDocsy('https://x.in/a', [{ name: 'content-type', value: 'application/octet-stream' }])).toBe(false);
    expect(
      shouldOpenInDocsy('https://x.in/a.pdf', [
        { name: 'content-type', value: 'application/pdf' },
        { name: 'content-disposition', value: 'attachment; filename=a.pdf' },
      ]),
    ).toBe(false);
    expect(shouldOpenInDocsy('https://x.in/', [{ name: 'content-type', value: 'text/html' }])).toBe(false);
  });
});
