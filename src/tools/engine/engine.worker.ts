/// <reference lib="webworker" />
import { toPayload, type ErrorPayload } from '../../core/errors';
import { assembleClean } from './cleanPdf';
import { compress } from './compress';
import { extract, lock, merge, organize, pageCount, split, unlock, type ToolResult } from './pdfOps';
import { blocksToPdf, textToBlocks } from './pdfWriter';
import { examPhoto } from './examPhoto';
import { idCardSheet, photosToPdf } from './photos';
import type { EngineJob } from './protocol';
import { pageNumbers, watermark } from './stamp';

/**
 * Runs heavy PDF and photo work away from the page, so buttons and scrolling stay smooth.
 * One worker per job: stopping a job simply ends the worker.
 */
async function run(job: EngineJob, progress: (done: number, total: number) => void): Promise<ToolResult | number> {
  switch (job.op) {
    case 'pageCount':
      return pageCount(job.input);
    case 'merge':
      return merge(job.inputs, progress);
    case 'split':
      return split(job.input, job.after, progress);
    case 'extract':
      return extract(job.input, job.from, job.to);
    case 'organize':
      return organize(job.input, job.pages);
    case 'lock':
      return lock(job.input, job.password);
    case 'unlock':
      return unlock(job.input);
    case 'compress':
      return compress(job.input, job.target, progress);
    case 'photos':
      return photosToPdf(job.photos, job.enhance, progress);
    case 'examPhoto':
      return examPhoto(job.photo, job.spec, job.caption, progress);
    case 'idCard':
      return idCardSheet(job.photos, progress);
    case 'watermark':
      return watermark(job.input, job.text, progress);
    case 'pageNumbers':
      return pageNumbers(job.input, job.style, job.place, progress);
    case 'cleanAssemble':
      return assembleClean(job.input, job.pages, job.choice, progress);
    case 'blocksToPdf': {
      const result = await blocksToPdf(job.blocks, job.title, progress);
      return { files: [{ name: job.outName, bytes: result.bytes, mime: 'application/pdf' }], notes: result.notes };
    }
    case 'textToPdf': {
      const result = await blocksToPdf(textToBlocks(job.text), job.title, progress);
      return { files: [{ name: job.outName, bytes: result.bytes, mime: 'application/pdf' }], notes: result.notes };
    }
  }
}

export type WorkerMessage =
  | { kind: 'progress'; done: number; total: number }
  | { kind: 'done'; result: ToolResult | number }
  | { kind: 'error'; error: ErrorPayload };

self.onmessage = async (event: MessageEvent<EngineJob>) => {
  const post = (message: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(message, transfer);
  try {
    const result = await run(event.data, (done, total) => post({ kind: 'progress', done, total }));
    const transfer = typeof result === 'number' ? [] : result.files.map((file) => file.bytes.buffer as ArrayBuffer);
    post({ kind: 'done', result }, [...new Set(transfer)]);
  } catch (error) {
    post({ kind: 'error', error: toPayload(error) });
  }
};
