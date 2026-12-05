import { detectType, extensionForType, labelFromName, typeLabel, type DocumentType } from './detect';
import { AppError } from './errors';
import { renameWith } from './format';

/**
 * Rules for a file downloaded from a link, kept pure so they are unit tested. A link's address
 * often says nothing ("download?id=45"), so the server's headers and the file's first bytes decide.
 */

/** Bytes read before deciding whether the rest of a link is worth downloading. */
export const LINK_HEAD_BYTES = 1024;

const WEB_PAGE_TYPES = ['text/html', 'application/xhtml+xml'];

/** The last part of a path, so a server can't hand us "../../x.pdf". */
function baseName(name: string): string {
  return name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1).trim();
}

/** The file name a server gives in Content-Disposition. `filename*` (any language) wins over `filename`. */
export function nameFromDisposition(header: string | null): string {
  if (!header) return '';
  const encoded = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header);
  if (encoded) {
    try {
      return baseName(decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, '')));
    } catch {
      // Badly encoded: fall back to the plain name.
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
  if (!plain) return '';
  return baseName(plain[1] !== undefined ? plain[1].replace(/\\(.)/g, '$1') : plain[2]);
}

/** A web page, not a file: by the server's type, or by how the text starts. */
export function looksLikeWebPage(head: Uint8Array, mime: string): boolean {
  const type = mime.toLowerCase();
  if (WEB_PAGE_TYPES.some((web) => type.startsWith(web))) return true;
  // A UTF-8 byte order mark reads as "ï»¿" in latin1.
  const start = new TextDecoder('latin1').decode(head.subarray(0, 512)).replace(/^ï»¿/, '').trimStart().toLowerCase();
  return start.startsWith('<!doctype html') || start.startsWith('<html');
}

/**
 * What a link's first bytes are. Throws, so the download stops, for a web page (usually a sign-in
 * or error page), an empty file, or a file Docvue can't use (a program, a video, ...).
 * Bytes win over the server's type: a PDF sent as text/html is still a PDF.
 */
export function checkLinkHead(head: Uint8Array, name: string, mime: string): DocumentType {
  const type = detectType(head, name, mime);
  if (type === 'empty') throw new AppError('error_empty');
  if (type === 'unknown') throw new AppError('error_unsupported');
  if ((type === 'text' || type === 'csv') && looksLikeWebPage(head, mime)) throw new AppError('link_not_file');
  return type;
}

/** "download" that is really a PDF -> "download.pdf", so the name says what the file is. */
export function linkedName(name: string, type: DocumentType): string {
  const extension = extensionForType(type);
  if (!extension || (name && labelFromName(name) === typeLabel(type))) return name || 'document';
  return renameWith(name, '', `.${extension}`);
}
