import { detectType, type DocumentType } from '../../core/detect';
import { AppError } from '../../core/errors';
import { readBytes } from '../../core/files';
import type { ToolInput } from '../registry';

/** A file the user gave a tool. Bytes are read once and kept for the run. */
export interface ToolFile {
  key: string;
  name: string;
  size: number;
  bytes: Uint8Array;
  mime: string;
  type: DocumentType;
  password?: string;
  pageCount?: number;
  /** Object URL of a preview, for photos. */
  preview?: string;
}

const ACCEPTED: Record<ToolInput, DocumentType[]> = {
  pdf: ['pdf'],
  word: ['docx', 'ole'],
  text: ['text', 'csv'],
  image: ['image'],
};

const WRONG_TYPE: Record<ToolInput, 'error_not_pdf' | 'error_not_word' | 'error_unsupported' | 'error_not_image'> = {
  pdf: 'error_not_pdf',
  word: 'error_not_word',
  text: 'error_unsupported',
  image: 'error_not_image',
};

/** Reads a picked file and checks it really is what the tool needs, by its bytes. */
export async function toToolFile(file: Blob, name: string, input: ToolInput): Promise<ToolFile> {
  const bytes = await readBytes(file);
  if (bytes.length === 0) throw new AppError('error_empty');
  const type = detectType(bytes.subarray(0, 1024), name, file.type);
  if (!ACCEPTED[input].includes(type)) throw new AppError(WRONG_TYPE[input]);
  return {
    key: crypto.randomUUID(),
    name,
    size: bytes.length,
    bytes,
    mime: file.type,
    type,
    preview: input === 'image' ? URL.createObjectURL(file) : undefined,
  };
}

export function releaseFile(file: ToolFile): void {
  if (file.preview) URL.revokeObjectURL(file.preview);
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item as T);
  return copy;
}
