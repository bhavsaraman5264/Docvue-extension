import { dbGet, dbGetAll, dbDelete, dbPut } from './db';

/** Where the reader stopped. Keyed by file identity, never by file content. */
export interface ReadingState {
  key: string;
  page: number;
  /** A number, or a fit mode such as "page-width". */
  scale: string;
  scrollMode?: number;
  spreadMode?: number;
  rotation?: number;
  updatedAt: number;
}

const MAX_ENTRIES = 300;

export async function loadReadingState(key: string): Promise<ReadingState | undefined> {
  try {
    return await dbGet<ReadingState>('reading', key);
  } catch {
    return undefined;
  }
}

export async function saveReadingState(state: Omit<ReadingState, 'updatedAt'>): Promise<void> {
  try {
    await dbPut<ReadingState>('reading', { ...state, updatedAt: Date.now() });
  } catch {
    // Remembering the page is a nicety. A full disk must not break reading.
  }
}

export async function pruneReadingState(): Promise<void> {
  const all = await dbGetAll<ReadingState>('reading');
  if (all.length <= MAX_ENTRIES) return;
  const oldest = all.sort((a, b) => a.updatedAt - b.updatedAt).slice(0, all.length - MAX_ENTRIES);
  for (const entry of oldest) await dbDelete('reading', entry.key);
}
