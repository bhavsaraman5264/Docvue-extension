import { degrees, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from '@cantoo/pdf-lib';
import { AppError, PasswordRequired } from '../../core/errors';
import type { OutputFile } from '../../core/files';
import { renameWith } from '../../core/format';
import type { MessageKey } from '../../core/i18n';

/**
 * All PDF page tools, on pdf-lib. Like the app's PdfTools.kt, the original file is never changed:
 * every result is a new file.
 */
export interface ToolResult {
  files: OutputFile[];
  notes: MessageKey[];
  /** Size before, for tools that shrink files. */
  before?: number;
}

export type Progress = (done: number, total: number) => void;

export interface PdfInput {
  name: string;
  bytes: Uint8Array;
  password?: string;
}

/** Permission bits from the PDF spec (table 22). */
const PERMISSION_MODIFY = 1 << 3;
const PERMISSION_ASSEMBLE = 1 << 10;

type Need = 'assemble' | 'modify' | 'none';

const PDF_MIME = 'application/pdf';

function pdfFile(name: string, bytes: Uint8Array): OutputFile {
  return { name, bytes, mime: PDF_MIME };
}

function encryptDictOf(doc: PDFDocument): PDFDict | null {
  const ref = doc.context.trailerInfo.Encrypt;
  const value = ref ? doc.context.lookup(ref) : null;
  return value instanceof PDFDict ? value : null;
}

/** The /P value of an encrypted PDF, read without decrypting. */
async function permissionsOf(bytes: Uint8Array): Promise<number | null> {
  const raw = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const dict = encryptDictOf(raw);
  const value = dict?.get(PDFName.of('P'));
  return value instanceof PDFNumber ? value.asNumber() : null;
}

/**
 * After decryption the old /Encrypt dictionary is still in the file, and pdf-lib would write it
 * back, making the saved file look encrypted again. It is removed here.
 */
function removeEncryptionLeftovers(doc: PDFDocument): void {
  delete (doc.context.trailerInfo as { Encrypt?: unknown }).Encrypt;
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    const dict = object instanceof PDFDict ? object : object instanceof PDFRawStream ? object.dict : null;
    if (!dict) continue;
    const filter = dict.get(PDFName.of('Filter'));
    const isSecurityHandler = filter === PDFName.of('Standard') && dict.has(PDFName.of('O')) && dict.has(PDFName.of('U'));
    if (isSecurityHandler || dict.get(PDFName.of('Type')) === PDFName.of('XRef')) doc.context.delete(ref);
  }
}

function isEncryptedError(error: unknown): boolean {
  return (error as Error)?.name === 'EncryptedPDFError' || /encrypted/i.test(String((error as Error)?.message));
}

function isPasswordError(error: unknown): boolean {
  return /password/i.test(String((error as Error)?.message));
}

/**
 * Opens a PDF for editing. Bank statements often open without a password but are encrypted
 * (an "owner" password only). Those are decrypted with the empty password, unless the owner
 * blocked the change asked for, like the app's `allow` check.
 */
export async function loadPdf(input: PdfInput, need: Need): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(input.bytes, { updateMetadata: false });
  } catch (error) {
    if (!isEncryptedError(error)) throw new AppError('error_corrupt', error);
  }
  const password = input.password ?? '';
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input.bytes, { password, updateMetadata: false });
  } catch (error) {
    if (isPasswordError(error)) throw new PasswordRequired(password !== '');
    throw new AppError('error_corrupt', error);
  }
  if (password === '' && need !== 'none') {
    const permissions = await permissionsOf(input.bytes).catch(() => null);
    const bit = need === 'assemble' ? PERMISSION_ASSEMBLE : PERMISSION_MODIFY;
    if (permissions !== null && (permissions & bit) === 0) throw new AppError('error_pdf_restricted');
  }
  removeEncryptionLeftovers(doc);
  return doc;
}

export async function isEncrypted(bytes: Uint8Array): Promise<boolean> {
  try {
    await PDFDocument.load(bytes, { updateMetadata: false });
    return false;
  } catch (error) {
    if (isEncryptedError(error)) return true;
    throw new AppError('error_corrupt', error);
  }
}

export async function pageCount(input: PdfInput): Promise<number> {
  const doc = await loadPdf(input, 'none');
  const count = doc.getPageCount();
  if (count <= 0) throw new AppError('error_corrupt');
  return count;
}

export async function newDocument(): Promise<PDFDocument> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setProducer('Docvue');
  doc.setCreator('Docvue');
  return doc;
}

async function copyRange(source: PDFDocument, indices: number[]): Promise<PDFDocument> {
  const out = await newDocument();
  const pages = await out.copyPages(source, indices);
  pages.forEach((page) => out.addPage(page));
  return out;
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

export async function merge(inputs: PdfInput[], progress: Progress): Promise<ToolResult> {
  const out = await newDocument();
  for (const [index, input] of inputs.entries()) {
    progress(index, inputs.length);
    const source = await loadPdf(input, 'assemble');
    const pages = await out.copyPages(source, source.getPageIndices());
    pages.forEach((page) => out.addPage(page));
  }
  progress(inputs.length, inputs.length);
  return { files: [pdfFile(renameWith(inputs[0]!.name, '-merged', '.pdf'), await out.save())], notes: [] };
}

/** Cuts after page `after` (1-based) into two files. No page is lost. */
export async function split(input: PdfInput, after: number, progress: Progress): Promise<ToolResult> {
  const source = await loadPdf(input, 'assemble');
  const count = source.getPageCount();
  if (after < 1 || after >= count) throw new AppError('tool_split_one_page');
  progress(0, 2);
  const first = await (await copyRange(source, range(0, after - 1))).save();
  progress(1, 2);
  const second = await (await copyRange(source, range(after, count - 1))).save();
  progress(2, 2);
  return {
    files: [pdfFile(renameWith(input.name, '-part1', '.pdf'), first), pdfFile(renameWith(input.name, '-part2', '.pdf'), second)],
    notes: [],
  };
}

/** Pages `from` to `to`, 1-based and inclusive. */
export async function extract(input: PdfInput, from: number, to: number): Promise<ToolResult> {
  const source = await loadPdf(input, 'assemble');
  const count = source.getPageCount();
  if (from < 1 || to > count || from > to) throw new AppError('error_unknown');
  const out = await copyRange(source, range(from - 1, to - 1));
  const suffix = from === to ? `-page${from}` : `-pages${from}-${to}`;
  return { files: [pdfFile(renameWith(input.name, suffix, '.pdf'), await out.save())], notes: [] };
}

export interface PageChoice {
  /** 0-based page in the original. */
  index: number;
  /** Extra clockwise rotation in degrees. */
  rotation: number;
}

/** Reorder, rotate and remove pages: the result has exactly `pages`, in that order. */
export async function organize(input: PdfInput, pages: PageChoice[]): Promise<ToolResult> {
  if (pages.length === 0) throw new AppError('tool_organize_all_removed');
  const source = await loadPdf(input, 'assemble');
  const out = await newDocument();
  const copied = await out.copyPages(
    source,
    pages.map((page) => page.index),
  );
  copied.forEach((page, at) => {
    const extra = pages[at]!.rotation;
    if (extra) page.setRotation(degrees((((page.getRotation().angle + extra) % 360) + 360) % 360));
    out.addPage(page);
  });
  return { files: [pdfFile(renameWith(input.name, '-organized', '.pdf'), await out.save())], notes: [] };
}

/** AES-256 with the same password for opening and for changes. */
export async function lock(input: PdfInput, newPassword: string): Promise<ToolResult> {
  const doc = await loadPdf(input, 'modify');
  doc.encrypt({
    userPassword: newPassword,
    ownerPassword: newPassword,
    permissions: { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true },
  });
  return { files: [pdfFile(renameWith(input.name, '-locked', '.pdf'), await doc.save())], notes: [] };
}

export async function unlock(input: PdfInput): Promise<ToolResult> {
  if (!(await isEncrypted(input.bytes))) {
    return { files: [pdfFile(input.name, input.bytes)], notes: ['unlock_not_locked'] };
  }
  // Files that open without a password (only "owner" protected) unlock straight away.
  const doc = await loadPdf(input, 'none');
  return { files: [pdfFile(renameWith(input.name, '-unlocked', '.pdf'), await doc.save())], notes: [] };
}
