import { extensionStore, memoryStore, withLock, type KeyStore } from './keyStore';
import { extensionVersion } from './nav';
import { postJson, SERVER_URL, type Post } from './net';
import { isExtension } from './platform';

/**
 * Ideas, feedback and bug reports straight to Docvue's server, which mails them to support. Ported from the app's
 * report/ReportSender.kt. The user only presses Send: no email app, no email address. No password or secret here,
 * only the server's address. The report is exactly what the user sees in the dialog.
 */

/** "suggest", "feedback" and "bug", the same words the app's Settings rows open the report screen with. */
export type FeedbackKind = 'suggest' | 'feedback' | 'bug';

/** What the server gets, the app's FeedbackKind.code. Must match `KINDS` in the server's `src/report.js`. */
export const FEEDBACK_CODE: Record<FeedbackKind, string> = { suggest: 'idea', feedback: 'feedback', bug: 'bug' };

/** The server takes nothing longer. Events and all, a report is usually a few thousand characters. */
export const MAX_REPORT_CHARS = 30_000;
/** No more reports than this wait here; the oldest goes. */
export const MAX_PENDING = 5;
const OUTBOX_KEY = 'reportOutbox';
const LOCK = 'docvue-report-outbox';
/** The first page and the PDF engine get the computer first. */
const START_DELAY_MS = 5_000;

/** What happened after Send. */
export type SendOutcome =
  /** It reached the server. */
  | 'sent'
  /** Not now (offline, or the server is busy): kept here and sent by itself the next time Docvue opens. */
  | 'saved'
  /** The server said no, or it couldn't even be kept. The user sees "try again in a little while". */
  | 'failed';

/** Only three keys: k = which kind, v = version, b = the report. */
export function reportPayload(kind: FeedbackKind, version: string, report: string): string {
  return JSON.stringify({ k: FEEDBACK_CODE[kind], v: version, b: report.slice(0, MAX_REPORT_CHARS) });
}

export class ReportSender {
  /** False with an empty endpoint: Send falls back to email, and kept reports wait. */
  readonly enabled: boolean;
  private busy = false;
  private mayHavePending = true;

  constructor(
    private readonly store: KeyStore,
    private readonly endpoint: string,
    private readonly version: () => string = extensionVersion,
    private readonly post: Post = postJson,
    private readonly delayMs = START_DELAY_MS,
  ) {
    this.enabled = endpoint.startsWith('https://');
  }

  /** Offline: the report is kept here and goes later. */
  async send(kind: FeedbackKind, report: string): Promise<SendOutcome> {
    const json = reportPayload(kind, this.version(), report);
    const result = await this.post(this.endpoint, json);
    if (result === 'done') return 'sent';
    if (result === 'rejected') return 'failed';
    return (await this.save(json)) ? 'saved' : 'failed';
  }

  /** On every page shown. Sends kept reports in the background; returns right away when none are left. */
  sendPending(): void {
    if (!this.enabled || !this.mayHavePending || this.busy) return;
    this.busy = true;
    setTimeout(() => {
      void this.flush()
        .then((empty) => {
          this.mayHavePending = !empty;
        })
        .catch(() => undefined)
        .finally(() => {
          this.busy = false;
        });
    }, this.delayMs);
  }

  /** True when no report is left here. Still offline: the rest go next time. One tab at a time. */
  flush(): Promise<boolean> {
    return withLock(LOCK, async () => {
      const left = await this.pending();
      while (left.length) {
        const result = await this.post(this.endpoint, left[0]!);
        if (result === 'retry') return false;
        // Arrived, or the server will never take it: either way it leaves the outbox.
        left.shift();
        await this.store.set(OUTBOX_KEY, left);
      }
      return true;
    });
  }

  /** Kept reports, oldest first. */
  async pending(): Promise<string[]> {
    const list = await this.store.get<unknown>(OUTBOX_KEY);
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
  }

  private save(json: string): Promise<boolean> {
    return withLock(LOCK, async () => {
      try {
        const list = [...(await this.pending()), json].slice(-MAX_PENDING);
        await this.store.set(OUTBOX_KEY, list);
        this.mayHavePending = true;
        return true;
      } catch {
        return false;
      }
    });
  }
}

/** Only the extension sends. Docvue Desktop's pages share this code but keep the email way. */
export const reportSender = new ReportSender(extensionStore() ?? memoryStore(), isExtension() ? `${SERVER_URL}/report` : '');
