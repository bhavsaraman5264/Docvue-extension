import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { AppError, PasswordRequired } from '../core/errors';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjsLib };
export type { PDFDocumentProxy };

/** pdf.js PasswordException codes. */
const NEED_PASSWORD = 1;
const INCORRECT_PASSWORD = 2;

/**
 * Opens PDF bytes with pdf.js. Extension pages forbid eval, so pdf.js must not compile fonts
 * to functions. The bytes are copied because pdf.js moves the buffer to its worker.
 */
export async function openPdf(bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    password,
    isEvalSupported: false,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    enableXfa: true,
  });
  try {
    return await task.promise;
  } catch (error) {
    throw mapPdfError(error, password !== undefined && password !== '');
  }
}

export function mapPdfError(error: unknown, triedPassword: boolean): Error {
  const named = error as { name?: string; code?: number };
  if (named?.name === 'PasswordException') {
    return new PasswordRequired(named.code === INCORRECT_PASSWORD || (named.code === NEED_PASSWORD && triedPassword));
  }
  if (named?.name === 'InvalidPDFException') return new AppError('error_corrupt', error);
  if (named?.name === 'MissingPDFException') return new AppError('error_file_gone', error);
  return new AppError('error_corrupt', error);
}

let viewerModule: Promise<typeof import('pdfjs-dist/web/pdf_viewer.mjs')> | null = null;

/** The viewer components read pdf.js from a global, so it is set before they load. */
export function loadViewerComponents(): Promise<typeof import('pdfjs-dist/web/pdf_viewer.mjs')> {
  (globalThis as unknown as { pdfjsLib: typeof pdfjsLib }).pdfjsLib = pdfjsLib;
  viewerModule ??= import('pdfjs-dist/web/pdf_viewer.mjs');
  return viewerModule;
}

/** Renders one page into a canvas at the given CSS width, for thumbnails and exports. */
export async function renderPageToCanvas(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  options: { width?: number; scale?: number; rotation?: number; background?: string },
): Promise<HTMLCanvasElement> {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation: (page.rotate + (options.rotation ?? 0)) % 360 });
  const scale = options.scale ?? (options.width ?? base.width) / base.width;
  const viewport = page.getViewport({ scale, rotation: (page.rotate + (options.rotation ?? 0)) % 360 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new AppError('error_unknown');
  context.fillStyle = options.background ?? '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  page.cleanup();
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/jpeg', quality = 0.9): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new AppError('error_unknown'))), type, quality);
  });
}
