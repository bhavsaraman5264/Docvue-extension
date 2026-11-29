import { currentLanguage, type Language } from './i18n';
import { extensionStore, memoryStore, withLock, type KeyStore } from './keyStore';
import { extensionVersion } from './nav';
import { postJson, SERVER_URL, type Post } from './net';
import { isExtension } from './platform';

/**
 * The anonymous daily usage count, ported from the app's core/usage (UsageCounter.kt and UsagePing.kt).
 * Kept on this computer: how many times each tool finished, and whether today's count went. No file names, no IDs,
 * no times. Once a day one small report goes to Docvue's server:
 * `{"d":"2026-11-28","v":"1.0.0","l":"hi","m":true,"w":true,"t":{"Compress":3,"Merge":1},"p":"chrome"}`.
 * `m` and `w` say this is the first report this month / this week, so the server counts users without any ID.
 * `p` tells the server it came from Chrome; the app sends no `p`, and the server takes that as Android.
 */

const KEY = 'usage';
const LOCK = 'docvue-usage';
const PING_LOCK = 'docvue-usage-ping';

/** A week offline still stays in range. The server takes nothing bigger either. */
export const MAX_TOOL_COUNT = 999;
const MAX_VERSION_CHARS = 20;
/** The first page and the PDF engine get the computer first. */
const START_DELAY_MS = 4_000;

export const PLATFORM = 'chrome';

interface UsageState {
  /** Off only when the user turned it off in Settings. */
  share?: boolean;
  sentDay?: string;
  sentMonth?: string;
  sentWeek?: string;
  /** The app's ToolKind names, like "Compress". */
  tools?: Record<string, number>;
}

export interface UsageReport {
  day: string;
  version: string;
  language: Language;
  firstThisMonth: boolean;
  firstThisWeek: boolean;
  tools: Record<string, number>;
}

/** Today on this computer's calendar, like the app's LocalDate.now(). */
export function localDay(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const monthOf = (day: string): string => day.slice(0, 'yyyy-MM'.length);

/** The week starts on Monday. The server works out the same Monday. */
export function weekOf(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() + 6) % 7));
  return at.toISOString().slice(0, 10);
}

/** The exact body the server gets. Every value has a fixed shape, so nothing else can slip in. */
export function usageJson(report: UsageReport): string {
  // Exactly what the server accepts: [0-9A-Za-z.-], at most 20.
  const version = report.version.replace(/[^0-9A-Za-z.-]/g, '').slice(0, MAX_VERSION_CHARS);
  const tools: Record<string, number> = {};
  for (const [kind, count] of Object.entries(report.tools)) {
    if (count > 0) tools[kind] = Math.min(count, MAX_TOOL_COUNT);
  }
  return JSON.stringify({
    d: report.day,
    v: version,
    l: report.language === 'hi' ? 'hi' : 'en',
    m: report.firstThisMonth,
    w: report.firstThisWeek,
    t: tools,
    p: PLATFORM,
  });
}

/** Counts only, on this computer. Turning sharing off in Settings also wipes the counts not yet sent. */
export class UsageCounter {
  constructor(private readonly store: KeyStore) {}

  private async read(): Promise<UsageState> {
    return (await this.store.get<UsageState>(KEY)) ?? {};
  }

  private edit(change: (state: UsageState) => void): Promise<void> {
    return withLock(LOCK, async () => {
      const state = await this.read();
      change(state);
      await this.store.set(KEY, state);
    });
  }

  /** On by default. The user can turn it off in Settings. */
  async sharing(): Promise<boolean> {
    return (await this.read()).share ?? true;
  }

  setSharing(on: boolean): Promise<void> {
    return this.edit((state) => {
      state.share = on;
      if (!on) delete state.tools;
    });
  }

  /** When a tool finishes. Runs in the background and never holds up the result. */
  count(kind: string): void {
    void this.add(kind).catch(() => undefined);
  }

  add(kind: string): Promise<void> {
    return this.edit((state) => {
      if (state.share === false) return;
      const tools = (state.tools ??= {});
      tools[kind] = Math.min((tools[kind] ?? 0) + 1, MAX_TOOL_COUNT);
    });
  }

  /** Today's report. Null when the user turned it off or today's report already arrived. */
  async reportFor(day: string, version: string, language: Language): Promise<UsageReport | null> {
    const state = await this.read();
    if (state.share === false || state.sentDay === day) return null;
    const tools = Object.fromEntries(Object.entries(state.tools ?? {}).filter(([, count]) => count > 0));
    return {
      day,
      version,
      language,
      firstThisMonth: state.sentMonth !== monthOf(day),
      firstThisWeek: state.sentWeek !== weekOf(day),
      tools,
    };
  }

  /** The report arrived. A tool that finished while it was going stays counted and goes next time. */
  markSent(report: UsageReport): Promise<void> {
    return this.edit((state) => {
      state.sentDay = report.day;
      state.sentMonth = monthOf(report.day);
      state.sentWeek = weekOf(report.day);
      const tools = state.tools ?? {};
      for (const [kind, sent] of Object.entries(report.tools)) {
        const left = (tools[kind] ?? 0) - sent;
        if (left > 0) tools[kind] = left;
        else delete tools[kind];
      }
      state.tools = tools;
    });
  }
}

export interface UsagePingOptions {
  version?: () => string;
  language?: () => Language;
  post?: Post;
  today?: () => string;
  delayMs?: number;
  /** False for a copy loaded unpacked while developing, like the app's debug build. */
  canSend?: () => Promise<boolean>;
}

/**
 * Once a day, a few seconds after a Docvue page opens, one small report (~150 bytes) in the background.
 * Offline or server away: the counts stay here and go next time. An empty [endpoint] sends nothing.
 */
export class UsagePing {
  private busy = false;
  private doneDay: string | null = null;
  private readonly options: Required<UsagePingOptions>;

  constructor(
    private readonly counter: UsageCounter,
    private readonly endpoint: string,
    options: UsagePingOptions = {},
  ) {
    this.options = {
      version: extensionVersion,
      language: currentLanguage,
      post: postJson,
      today: localDay,
      delayMs: START_DELAY_MS,
      canSend: async () => true,
      ...options,
    };
  }

  /** On every page shown. Returns right away when today's work is done. */
  onAppShown(): void {
    if (!this.endpoint.startsWith('https://') || this.doneDay === this.options.today() || this.busy) return;
    this.busy = true;
    setTimeout(() => {
      void this.ping()
        .catch(() => undefined)
        .finally(() => {
          this.busy = false;
        });
    }, this.options.delayMs);
  }

  /** True when nothing is left to do today. One tab at a time, so two tabs never send the same day twice. */
  ping(): Promise<boolean> {
    return withLock(PING_LOCK, async () => {
      const day = this.options.today();
      if (!(await this.options.canSend())) {
        this.doneDay = day;
        return true;
      }
      const report = await this.counter.reportFor(day, this.options.version(), this.options.language());
      if (report === null) {
        this.doneDay = day;
        return true;
      }
      if ((await this.options.post(this.endpoint, usageJson(report))) !== 'done') return false;
      await this.counter.markSent(report);
      this.doneDay = report.day;
      return true;
    });
  }
}

/** An unpacked copy (Load unpacked, `npm run dev`) is a developer's, so its use stays out of the count. */
async function storeInstall(): Promise<boolean> {
  if (import.meta.env.MODE !== 'production') return false;
  try {
    const self = await chrome.management?.getSelf?.();
    return self?.installType !== 'development';
  } catch {
    return true;
  }
}

/** Only the extension sends. Docvue Desktop's pages share this code, but its window may not reach the internet. */
export const usage = new UsageCounter(extensionStore() ?? memoryStore());
export const usagePing = new UsagePing(usage, isExtension() ? SERVER_URL : '', { canSend: storeInstall });
