import { detectType, typeFromZipEntries, type DocumentType } from '../core/detect';
import { AppError, PasswordRequired } from '../core/errors';
import { readBytes } from '../core/files';
import { t } from '../core/i18n';
import { loadOffice, loadPdfjs, loadZip } from '../core/libraries';
import { timed } from '../core/log';
import type { Settings } from '../core/settings';
import type { OfficeContent } from '../office/officeFile';
import type { DocumentView, ViewHost } from './types';

/** The kind of Office file a ZIP is, from the folders inside. */
async function zipType(bytes: Uint8Array): Promise<DocumentType> {
  const JSZip = await loadZip();
  return typeFromZipEntries(Object.keys((await JSZip.loadAsync(bytes)).files));
}

/** How the shell asks the user for a password. Resolves with the view once it opens. */
export type AskPassword = (options: { smart: boolean; wrongAtStart: boolean; tryPassword: (password: string) => Promise<boolean> }) => void;

export interface OpenContext {
  blob: Blob;
  name: string;
  host: ViewHost;
  settings: Settings;
  askPassword: AskPassword;
  /** Called with the view when a password screen finishes. */
  onView: (view: DocumentView) => void;
}

/** Large files get a "large file" message while they load. */
export const BIG_FILE_BYTES = 30 * 1024 * 1024;

export async function detectBlob(blob: Blob, name: string): Promise<{ type: DocumentType; bytes: Uint8Array }> {
  const bytes = await readBytes(blob);
  let type = detectType(bytes.subarray(0, 1024), name, blob.type);
  if (type === 'zip') {
    try {
      type = await zipType(bytes);
    } catch {
      type = 'unknown';
    }
  }
  return { type, bytes };
}

/**
 * Picks the right view for a file. Returns null when a password screen was shown instead; the
 * view then arrives later through `onView`.
 */
export async function openDocument(context: OpenContext): Promise<DocumentView | null> {
  const { type, bytes } = await timed('open', 'detect', () => detectBlob(context.blob, context.name));
  return openTyped(type, bytes, context);
}

async function openTyped(type: DocumentType, bytes: Uint8Array, context: OpenContext): Promise<DocumentView | null> {
  const { host, settings } = context;
  switch (type) {
    case 'pdf':
      return openPdfView(bytes, context);
    case 'docx': {
      const { createDocxView } = await import('./docxView');
      return createDocxView(new Blob([bytes as BlobPart]), host, settings);
    }
    case 'pptx': {
      const { createPptxView } = await import('./pptxView');
      return createPptxView(bytes, host);
    }
    case 'xlsx':
    case 'xls':
    case 'csv':
      return openSheet(bytes, type, context);
    case 'text': {
      const { createTextView } = await import('./textView');
      return createTextView(bytes, host);
    }
    case 'image': {
      const { createImageView } = await import('./imageView');
      return createImageView(new Blob([bytes as BlobPart]), host);
    }
    case 'ole':
      return openOleView(bytes, context);
    case 'empty':
      throw new AppError('error_empty');
    default:
      throw new AppError('error_unsupported');
  }
}

async function openPdfView(bytes: Uint8Array, context: OpenContext): Promise<DocumentView | null> {
  // Both download at once.
  const [{ createPdfView }, { openPdf }] = await Promise.all([import('./pdfView'), loadPdfjs()]);
  try {
    const pdf = await timed('open', 'pdf', () => openPdf(bytes));
    return await createPdfView(pdf, context.host, context.settings);
  } catch (error) {
    if (!(error instanceof PasswordRequired)) throw error;
  }
  context.askPassword({
    smart: true,
    wrongAtStart: false,
    tryPassword: async (password) => {
      try {
        const pdf = await openPdf(bytes, password);
        context.onView(await createPdfView(pdf, context.host, context.settings));
        return true;
      } catch (error) {
        if (error instanceof PasswordRequired) return false;
        throw error;
      }
    },
  });
  return null;
}

async function openSheet(bytes: Uint8Array, type: 'xlsx' | 'xls' | 'csv', context: OpenContext, password?: string): Promise<DocumentView | null> {
  const { createSheetView, readSheets } = await import('./sheetView');
  try {
    const sheets = await timed('open', 'sheet', () => readSheets({ bytes, kind: type, password }));
    return createSheetView(sheets, context.host);
  } catch (error) {
    if (!(error instanceof PasswordRequired)) throw error;
  }
  context.askPassword({
    smart: false,
    wrongAtStart: false,
    tryPassword: async (typed) => {
      try {
        const sheets = await readSheets({ bytes, kind: type, password: typed });
        context.onView(createSheetView(sheets, context.host));
        return true;
      } catch (error) {
        if (error instanceof PasswordRequired) return false;
        throw error;
      }
    },
  });
  return null;
}

async function viewForOffice(content: OfficeContent, context: OpenContext): Promise<DocumentView | null> {
  switch (content.kind) {
    case 'blocks': {
      const { createBlocksView } = await import('./blocksView');
      return createBlocksView(content.blocks, context.host, t('note_text_only'));
    }
    case 'sheet':
      return openSheet(content.bytes, 'xls', context, content.password);
    case 'package':
      return openTyped(await zipType(content.bytes), content.bytes, context);
  }
}

async function openOleView(bytes: Uint8Array, context: OpenContext): Promise<DocumentView | null> {
  const { openOle } = await loadOffice();
  const result = await openOle(bytes);
  if (result.kind === 'ready') return viewForOffice(result.content, context);
  if (result.kind === 'password-unsupported') throw new AppError('error_office_password');
  context.askPassword({
    smart: false,
    wrongAtStart: false,
    tryPassword: async (password) => {
      const content = await result.unlock(password);
      if (!content) return false;
      const view = await viewForOffice(content, context);
      if (view) context.onView(view);
      return true;
    },
  });
  return null;
}
