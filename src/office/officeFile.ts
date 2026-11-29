import type { DocBlock } from '../core/docBlocks';
import { AppError } from '../core/errors';
import { u16, UnsupportedOffice } from './bytes';
import { legacyKey } from './legacyCrypto';
import { packageKey } from './ooxmlCrypto';
import { parsePpt } from './pptParser';
import { parseWord, WordHeader } from './wordParser';

/**
 * Looks inside an OLE2 file and makes it readable, like the app's OfficeFile.kt:
 * old Word and PowerPoint become text blocks, old Excel goes to the sheet reader, and a
 * password-protected DOCX/XLSX/PPTX becomes its plain ZIP after the password is given.
 */
export type OfficeContent =
  | { kind: 'blocks'; type: 'doc' | 'ppt'; blocks: DocBlock[] }
  | { kind: 'sheet'; bytes: Uint8Array; password?: string }
  | { kind: 'package'; bytes: Uint8Array };

export type OleResult =
  | { kind: 'ready'; content: OfficeContent }
  | { kind: 'locked'; unlock: (password: string) => Promise<OfficeContent | null> }
  | { kind: 'password-unsupported' };

const WORD_BLOCK = 512;
const WORD_PLAIN_HEAD = 0x44;

interface CfbEntry {
  content: Uint8Array | number[];
  size: number;
}

interface CfbApi {
  read(data: Uint8Array, options: { type: 'array' }): unknown;
  find(container: unknown, path: string): CfbEntry | null;
}

async function cfb(): Promise<CfbApi> {
  const xlsx = await import('xlsx');
  return xlsx.CFB as CfbApi;
}

export async function openOle(bytes: Uint8Array): Promise<OleResult> {
  const api = await cfb();
  let container: unknown;
  try {
    container = api.read(bytes, { type: 'array' });
  } catch (error) {
    throw new AppError('error_corrupt', error);
  }
  const stream = (name: string): Uint8Array | null => {
    const entry = api.find(container, name);
    if (!entry?.content) return null;
    return entry.content instanceof Uint8Array ? entry.content : Uint8Array.from(entry.content);
  };
  try {
    const info = stream('EncryptionInfo');
    const encrypted = stream('EncryptedPackage');
    if (info && encrypted) return lockedPackage(info, encrypted);

    const word = stream('WordDocument');
    if (word) return openWord(word, stream);
    const workbook = stream('Workbook') ?? stream('Book');
    if (workbook) return openExcel(bytes);
    const slides = stream('PowerPoint Document');
    if (slides) {
      if (stream('EncryptedSummary')) return { kind: 'password-unsupported' };
      return { kind: 'ready', content: { kind: 'blocks', type: 'ppt', blocks: parsePpt(slides) } };
    }
  } catch (error) {
    if (error instanceof UnsupportedOffice) throw new AppError('error_unsupported', error);
    if (error instanceof AppError) throw error;
    throw new AppError('error_corrupt', error);
  }
  throw new AppError('error_unsupported');
}

function openWord(document: Uint8Array, stream: (name: string) => Uint8Array | null): OleResult {
  const header = new WordHeader(document);
  const table = stream(header.tableName);
  if (!table) throw new AppError('error_corrupt');
  if (!header.encrypted) return { kind: 'ready', content: { kind: 'blocks', type: 'doc', blocks: parseWord(document, table) } };
  if (header.obfuscated) return { kind: 'password-unsupported' };
  return {
    kind: 'locked',
    unlock: async (password) => {
      const key = legacyKey(table, 0, password);
      if (!key) return null;
      const plainDocument = document.slice();
      const plainTable = table.slice();
      key.decrypt(plainDocument, WORD_BLOCK);
      // The FIB at the start is never encrypted.
      plainDocument.set(document.subarray(0, WORD_PLAIN_HEAD));
      key.decrypt(plainTable, WORD_BLOCK);
      return { kind: 'blocks', type: 'doc', blocks: parseWord(plainDocument, plainTable) };
    },
  };
}

/** SheetJS reads old Excel itself, including the "VelvetSweatshop" read-only password. */
function openExcel(bytes: Uint8Array): OleResult {
  return { kind: 'ready', content: { kind: 'sheet', bytes } };
}

function lockedPackage(info: Uint8Array, encrypted: Uint8Array): OleResult {
  // Fail early on certificate encryption so the user is not asked for a useless password.
  const major = u16(info, 0);
  const minor = u16(info, 2);
  if (!(major === 4 && minor === 4) && minor !== 2) return { kind: 'password-unsupported' };
  return {
    kind: 'locked',
    unlock: async (password) => {
      // Key derivation takes a moment (100,000 hash rounds); let the "working" state paint first.
      await new Promise((resolve) => setTimeout(resolve, 30));
      try {
        const key = packageKey(info, password);
        return key ? { kind: 'package', bytes: key(encrypted) } : null;
      } catch (error) {
        if (error instanceof UnsupportedOffice) throw new AppError('error_office_password', error);
        throw new AppError('error_corrupt', error);
      }
    },
  };
}
