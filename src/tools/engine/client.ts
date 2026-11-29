import { Cancelled, fromPayload } from '../../core/errors';
import type { WorkerMessage } from './engine.worker';
import type { ToolResult } from './pdfOps';
import type { EngineJob } from './protocol';

export interface JobOptions {
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

function start<T>(job: EngineJob, options: JobOptions): Promise<T> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Cancelled());
      return;
    }
    const worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      worker.terminate();
      options.signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      finish();
      reject(new Cancelled());
    };
    options.signal?.addEventListener('abort', abort);
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.kind === 'progress') {
        if (message.total > 0) options.onProgress?.(message.done / message.total);
        return;
      }
      finish();
      if (message.kind === 'done') resolve(message.result as T);
      else reject(fromPayload(message.error));
    };
    worker.onerror = (event) => {
      finish();
      reject(fromPayload({ kind: 'other', message: event.message }));
    };
    worker.postMessage(job);
  });
}

/** Runs a tool job in its own worker. Aborting the signal stops the work at once. */
export function runJob(job: EngineJob, options: JobOptions = {}): Promise<ToolResult> {
  return start<ToolResult>(job, options);
}

export function countPages(job: Extract<EngineJob, { op: 'pageCount' }>, options: JobOptions = {}): Promise<number> {
  return start<number>(job, options);
}
