import { AppError, Cancelled, PasswordRequired } from './errors';

/**
 * A ring buffer of recent events for bug reports, like the app's RingBufferTree.
 * Only safe facts go in: never file names, passwords or document text.
 */
interface LogEvent {
  time: number;
  level: 'info' | 'warn' | 'error';
  tag: string;
  message: string;
}

const MAX_EVENTS = 80;
const events: LogEvent[] = [];

function add(level: LogEvent['level'], tag: string, message: string): void {
  events.push({ time: Date.now(), level, tag, message });
  if (events.length > MAX_EVENTS) events.shift();
  if (level === 'error') console.error(`[${tag}] ${message}`);
}

/**
 * A failure the user was already shown a plain message for (a link that is a web page, a wrong
 * password, a cancel). It goes in the report as a warning; only real surprises reach console.error,
 * which Chrome lists on the extension's Errors page.
 */
function isExpected(error: unknown): boolean {
  if (error instanceof AppError) return error.key !== 'error_unknown';
  return error instanceof PasswordRequired || error instanceof Cancelled;
}

export const log = {
  info: (tag: string, message: string) => add('info', tag, message),
  warn: (tag: string, message: string) => add('warn', tag, message),
  error: (tag: string, error: unknown) =>
    add(isExpected(error) ? 'warn' : 'error', tag, error instanceof Error ? `${error.name}: ${error.message}` : String(error)),
  snapshot: (): readonly LogEvent[] => [...events],
};

/** Measures how long a step took, for the report. */
export async function timed<T>(tag: string, label: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    log.info(tag, `${label} ${Math.round(performance.now() - start)} ms`);
  }
}

/** The page was stuck this long: the user felt a freeze. Shorter long tasks are normal while a PDF opens. */
const FROZEN_MS = 1000;

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => log.error('window', event.error ?? event.message));
  window.addEventListener('unhandledrejection', (event) => log.error('promise', event.reason));
  // A freeze goes in the report too, so "the page hung" reports show where and for how long.
  if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= FROZEN_MS) add('warn', 'perf', `page froze ${Math.round(entry.duration)} ms`);
      }
    }).observe({ type: 'longtask', buffered: true });
  }
}
