/** Header checks for web PDFs, kept pure so they are unit tested. */
export interface Header {
  name: string;
  value?: string;
}

function header(headers: Header[], name: string): string {
  return headers.find((item) => item.name.toLowerCase() === name)?.value?.toLowerCase() ?? '';
}

/**
 * A main-frame response that Chrome would show in its PDF viewer. Downloads that the site marked
 * as attachments are left alone: the user asked to save, not to read.
 */
export function shouldOpenInDocsy(url: string, headers: Header[]): boolean {
  const type = header(headers, 'content-type');
  const disposition = header(headers, 'content-disposition');
  if (disposition.startsWith('attachment')) return false;
  if (type.startsWith('application/pdf') || type.startsWith('application/x-pdf')) return true;
  // Some servers send PDFs as a generic binary type; trust the address then.
  if (type.startsWith('application/octet-stream') || type === 'binary/octet-stream') {
    try {
      return new URL(url).pathname.toLowerCase().endsWith('.pdf');
    } catch {
      return false;
    }
  }
  return false;
}
