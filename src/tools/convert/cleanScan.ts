import { AppError, Cancelled, fromPayload } from '../../core/errors';
import { canvasToBlob, openPdf, renderPageToCanvas, type PDFDocumentProxy } from '../../pdf/pdfjs';
import type { CleanReply, CleanRequest } from '../engine/clean.worker';
import { runJob } from '../engine/client';
import type { ToolResult } from '../engine/pdfOps';
import type { CleanChoice, CleanedPage, SheetCut } from '../engine/scanClean';
import type { PdfSource } from './fromPdf';

/**
 * Smart Page: pdf.js draws each page here (it parses in its own worker), two clean workers find the
 * sheets in it, cut, turn and clean them while the next page draws. The pages wait in a
 * CleanSession for the review; the PDF is made only when the user says so. At most two pages are in
 * memory at once, so a 70-page scan does not fill the RAM.
 */

/** Scans are usually 150–300 DPI. At 200 text stays sharp and an A4 page is about 15 MB of pixels. */
const CLEAN_DPI = 200;
const POINTS_PER_INCH = 72;
const MAX_SIDE = 4096;
const WORKERS = 2;

/** The review's "original" view: sharp enough to place corners on. */
const ORIGINAL_SIDE = 1400;

class CleanPool {
  private readonly workers: Worker[];
  private readonly waiting = new Map<number, { resolve: (pages: CleanedPage[]) => void; reject: (error: unknown) => void }>();
  private next = 0;

  constructor(count: number) {
    this.workers = Array.from({ length: count }, () => {
      const worker = new Worker(new URL('../engine/clean.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<CleanReply>) => this.reply(event.data);
      worker.onerror = (event) => this.failAll(fromPayload({ kind: 'other', message: event.message }));
      return worker;
    });
  }

  /** Sends the page's pixels away (they move, not copy) and waits for its sheets. */
  clean(image: ImageData, source: number, choice: CleanChoice, cut?: SheetCut): Promise<CleanedPage[]> {
    const id = this.next++;
    const worker = this.workers[id % this.workers.length]!;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      const request: CleanRequest = { id, source, pixels: image.data.buffer as ArrayBuffer, width: image.width, height: image.height, choice, cut };
      worker.postMessage(request, [request.pixels]);
    });
  }

  close(): void {
    this.workers.forEach((worker) => worker.terminate());
    this.failAll(new Cancelled());
  }

  private reply(reply: CleanReply): void {
    const waiter = this.waiting.get(reply.id);
    if (!waiter) return;
    this.waiting.delete(reply.id);
    if ('pages' in reply) waiter.resolve(reply.pages);
    else waiter.reject(fromPayload(reply.error));
  }

  private failAll(error: unknown): void {
    for (const waiter of this.waiting.values()) waiter.reject(error);
    this.waiting.clear();
  }
}

async function pagePixels(pdf: PDFDocumentProxy, number: number): Promise<ImageData> {
  let canvas = await renderPageToCanvas(pdf, number, { scale: CLEAN_DPI / POINTS_PER_INCH });
  // A huge page (a poster, a long receipt) is drawn again smaller, so it fits in memory.
  const longest = Math.max(canvas.width, canvas.height);
  if (longest > MAX_SIDE) {
    canvas.width = canvas.height = 0;
    canvas = await renderPageToCanvas(pdf, number, { scale: ((CLEAN_DPI / POINTS_PER_INCH) * MAX_SIDE) / longest });
  }
  const context = canvas.getContext('2d');
  if (!context) throw new AppError('error_unknown');
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  return image;
}

/** The cleaned pages of one PDF, waiting for the review. Close it when done; it holds the open PDF. */
export class CleanSession {
  private readonly originals = new Map<number, Promise<Blob>>();

  private constructor(
    private readonly source: PdfSource,
    private readonly pdf: PDFDocumentProxy,
    readonly choice: CleanChoice,
    public pages: CleanedPage[],
  ) {}

  /** Cleans every page. Sheets cut from one page stay together, in place, in reading order. */
  static async start(source: PdfSource, choice: CleanChoice, progress: (fraction: number) => void, signal?: AbortSignal): Promise<CleanSession> {
    const pdf = await openPdf(source.bytes, source.password);
    const pool = new CleanPool(WORKERS);
    const stop = () => pool.close();
    signal?.addEventListener('abort', stop);
    try {
      const total = pdf.numPages;
      const pages: CleanedPage[] = [];
      const pending: Array<Promise<CleanedPage[]>> = [];
      let done = 0;
      const collect = async () => {
        pages.push(...(await pending.shift()!));
        progress(++done / total);
      };
      for (let number = 1; number <= total; number++) {
        if (signal?.aborted) throw new Cancelled();
        const job = pool.clean(await pagePixels(pdf, number), number - 1, choice);
        // A cancel rejects pages nobody waits for yet; that must not show up as an error.
        job.catch(() => undefined);
        pending.push(job);
        if (pending.length >= WORKERS) await collect();
      }
      while (pending.length) await collect();
      return new CleanSession(source, pdf, choice, pages);
    } catch (error) {
      void pdf.destroy();
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
      pool.close();
    }
  }

  /** Redoes one sheet with the corners and turn the user set. */
  async recut(index: number, cut: SheetCut): Promise<void> {
    const old = this.pages[index];
    if (!old) return;
    const pool = new CleanPool(1);
    try {
      const [page] = await pool.clean(await pagePixels(this.pdf, old.source + 1), old.source, this.choice, cut);
      if (page) this.pages[index] = { ...page, keep: old.keep };
    } finally {
      pool.close();
    }
  }

  /** A quarter turn more, clockwise. */
  turn(index: number): Promise<void> {
    const old = this.pages[index];
    if (!old) return Promise.resolve();
    return this.recut(index, { corners: old.cut.corners, turn: (((old.cut.turn + 90) % 360) as SheetCut['turn']) });
  }

  keep(index: number, keep: boolean): void {
    const old = this.pages[index];
    if (old) this.pages[index] = { ...old, keep };
  }

  /** The page as it was in the PDF, for the review's "original" view and for placing corners. */
  original(source: number): Promise<Blob> {
    let made = this.originals.get(source);
    if (!made) {
      made = (async () => {
        const page = await this.pdf.getPage(source + 1);
        const view = page.getViewport({ scale: 1, rotation: page.rotate });
        const canvas = await renderPageToCanvas(this.pdf, source + 1, { scale: ORIGINAL_SIDE / Math.max(view.width, view.height) });
        const blob = await canvasToBlob(canvas, 'image/jpeg', 0.85);
        canvas.width = canvas.height = 0;
        return blob;
      })();
      this.originals.set(source, made);
    }
    return made;
  }

  /** The PDF, pages in the order shown, one after another. */
  save(progress: (fraction: number) => void, signal?: AbortSignal): Promise<ToolResult> {
    return runJob({ op: 'cleanAssemble', input: this.source, pages: this.pages, choice: this.choice }, { onProgress: progress, signal });
  }

  close(): void {
    void this.pdf.destroy();
  }
}
