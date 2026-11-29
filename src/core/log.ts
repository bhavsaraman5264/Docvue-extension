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

export const log = {
  info: (tag: string, message: string) => add('info', tag, message),
  warn: (tag: string, message: string) => add('warn', tag, message),
  error: (tag: string, error: unknown) => add('error', tag, error instanceof Error ? `${error.name}: ${error.message}` : String(error)),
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

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => log.error('window', event.error ?? event.message));
  window.addEventListener('unhandledrejection', (event) => log.error('promise', event.reason));
}
