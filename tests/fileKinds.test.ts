import { describe, expect, it } from 'vitest';
import { acceptFor, detectType, extensionForType, FILE_KINDS, labelFromName, OPENABLE_ACCEPT, typeLabel } from '../src/core/detect';
import { canViewOutput } from '../src/tools/ui/toolScreen';
import { TOOL_INPUTS, TOOLS, toolsForLabel } from '../src/tools/registry';

const ZIP_HEAD = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj');

describe('the one table of file kinds', () => {
  it('has an ending lined up with every type', () => {
    for (const kind of FILE_KINDS) expect(kind.extensions.length).toBeGreaterThanOrEqual(kind.types.length);
  });

  it('gives every ending to exactly one kind', () => {
    const endings = FILE_KINDS.flatMap((kind) => kind.extensions);
    expect(new Set(endings).size).toBe(endings.length);
    const types = FILE_KINDS.flatMap((kind) => kind.types);
    expect(new Set(types).size).toBe(types.length);
  });

  it('names and bytes agree on the label for every kind', () => {
    for (const kind of FILE_KINDS) {
      for (const extension of kind.extensions) expect(labelFromName(`file.${extension.toUpperCase()}`)).toBe(kind.label);
      for (const type of kind.types) expect(typeLabel(type)).toBe(kind.label);
    }
    expect(labelFromName('setup.exe')).toBe('FILE');
    expect(typeLabel('zip')).toBe('FILE');
  });

  it('gives a nameless file the ending its bytes call for', () => {
    expect(extensionForType('docx')).toBe('docx');
    expect(extensionForType('doc')).toBe('doc');
    expect(extensionForType('text')).toBe('txt');
    expect(extensionForType('image')).toBe('jpg');
    expect(extensionForType('zip')).toBeNull();
  });

  it('builds the file pickers from the table', () => {
    expect(acceptFor(['PDF'])).toBe('.pdf,application/pdf');
    expect(TOOL_INPUTS.word.accept).toBe('.docx,.doc,.docm');
    for (const kind of FILE_KINDS) for (const extension of kind.extensions) expect(OPENABLE_ACCEPT).toContain(`.${extension}`);
  });

  it('tells Office files apart by name or by server type', () => {
    expect(detectType(ZIP_HEAD, 'report.docm')).toBe('docx');
    expect(detectType(ZIP_HEAD, 'download', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('xlsx');
    expect(detectType(ZIP_HEAD, 'slides.ppsx')).toBe('pptx');
    expect(detectType(ZIP_HEAD, 'photos.zip')).toBe('zip');
    expect(detectType(new TextEncoder().encode('a\tb'), 'data.tsv')).toBe('csv');
    expect(detectType(new TextEncoder().encode('a,b'), 'data', 'text/csv')).toBe('csv');
  });
});

describe('tools offered for a file', () => {
  it('offers each tool for the kinds its input takes', () => {
    expect(toolsForLabel('PDF').map((tool) => tool.input)).toEqual(toolsForLabel('PDF').map(() => 'pdf'));
    expect(toolsForLabel('DOC').map((tool) => tool.id)).toEqual(['word-to-pdf']);
    expect(toolsForLabel('TXT').map((tool) => tool.id)).toEqual(['text-to-pdf']);
    expect(toolsForLabel('CSV').map((tool) => tool.id)).toEqual(['text-to-pdf']);
    expect(toolsForLabel('XLS')).toEqual([]);
    expect(toolsForLabel('FILE')).toEqual([]);
  });

  it('never offers the camera scan or the two-sided card for one photo', () => {
    const forPhoto = toolsForLabel('JPG').map((tool) => tool.id);
    expect(forPhoto).toEqual(['photos', 'shrink-photo']);
    expect(TOOLS.filter((tool) => !tool.forOneFile).map((tool) => tool.id)).toEqual(['scan', 'id-card']);
  });

  it('opens a result in the viewer by its bytes, even with a bare name', () => {
    expect(canViewOutput({ name: 'scan', bytes: PDF_BYTES, mime: 'application/pdf' })).toBe(true);
    expect(canViewOutput({ name: 'pages.zip', bytes: ZIP_HEAD, mime: 'application/zip' })).toBe(false);
    expect(canViewOutput({ name: 'notes.txt', bytes: new TextEncoder().encode('hello'), mime: 'text/plain' })).toBe(true);
  });
});
