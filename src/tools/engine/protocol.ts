import type { DocBlock } from '../../core/docBlocks';
import type { PhotoSpec } from './examPhoto';
import type { CleanChoice, CleanedPage } from './scanClean';
import type { PageChoice, PdfInput } from './pdfOps';
import type { PhotoInput } from './photos';
import type { NumberPlace, NumberStyle } from './stamp';

/** Every job the engine worker understands. */
export type EngineJob =
  | { op: 'pageCount'; input: PdfInput }
  | { op: 'merge'; inputs: PdfInput[] }
  | { op: 'split'; input: PdfInput; after: number }
  | { op: 'extract'; input: PdfInput; from: number; to: number }
  | { op: 'organize'; input: PdfInput; pages: PageChoice[] }
  | { op: 'lock'; input: PdfInput; password: string }
  | { op: 'unlock'; input: PdfInput }
  | { op: 'compress'; input: PdfInput; target: number }
  | { op: 'photos'; photos: PhotoInput[]; enhance: boolean }
  | { op: 'examPhoto'; photo: PhotoInput; spec: PhotoSpec; caption: string | null }
  | { op: 'idCard'; photos: PhotoInput[] }
  | { op: 'watermark'; input: PdfInput; text: string }
  | { op: 'pageNumbers'; input: PdfInput; style: NumberStyle; place: NumberPlace }
  | { op: 'cleanAssemble'; input: PdfInput; pages: CleanedPage[]; choice: CleanChoice }
  | { op: 'blocksToPdf'; blocks: DocBlock[]; title: string; outName: string }
  | { op: 'textToPdf'; text: string; title: string; outName: string };
