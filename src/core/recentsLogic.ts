/**
 * Pure recent-list rules, ported from the Android app's RecentFile.kt. No storage here,
 * so the rules are unit tested on their own.
 */
export type RecentSource = 'handle' | 'blob' | 'url' | 'none';

export interface RecentFile {
  id: string;
  name: string;
  size: number;
  /** Short type label: PDF, DOC, XLS, PPT, TXT, CSV. */
  label: string;
  openedAt: number;
  favorite: boolean;
  favoritedAt: number;
  source: RecentSource;
  url?: string;
}

export const MAX_RECENTS = 100;

/**
 * The same file can arrive many times with new ids (drag and drop, file picker). Local files are
 * the same when name and size match. Web files are the same when the address matches.
 */
export function identityOf(file: Pick<RecentFile, 'source' | 'url' | 'name' | 'size' | 'id'>): string {
  if (file.source === 'url' && file.url) return `url:${file.url}`;
  return file.size > 0 ? `${file.name}|${file.size}` : `id:${file.id}`;
}

/** A handle keeps working after a restart; a cached copy is next best; nothing is worst. */
const SOURCE_RANK: Record<RecentSource, number> = { handle: 3, url: 2, blob: 1, none: 0 };

function mergeOlder(newest: RecentFile, older: RecentFile): RecentFile {
  const keepOlderSource = SOURCE_RANK[older.source] > SOURCE_RANK[newest.source];
  return {
    ...newest,
    id: keepOlderSource ? older.id : newest.id,
    source: keepOlderSource ? older.source : newest.source,
    url: keepOlderSource ? older.url : newest.url,
    favorite: newest.favorite || older.favorite,
    favoritedAt: Math.max(newest.favoritedAt, older.favoritedAt),
  };
}

/** Every file once, newest first. A favorite mark is never lost while merging copies. */
export function deduped(list: RecentFile[]): RecentFile[] {
  const groups = new Map<string, RecentFile[]>();
  [...list]
    .sort((a, b) => b.openedAt - a.openedAt)
    .forEach((file) => {
      const key = identityOf(file);
      const group = groups.get(key);
      if (group) group.push(file);
      else groups.set(key, [file]);
    });
  return [...groups.values()].map(([first, ...rest]) => rest.reduce(mergeOlder, first as RecentFile));
}

/** Adds or refreshes a file. Favorites are always kept; other files are capped at MAX_RECENTS. */
export function upsert(list: RecentFile[], file: RecentFile): RecentFile[] {
  const unique = deduped([...list, file]);
  const kept = [...unique.filter((item) => item.favorite), ...unique.filter((item) => !item.favorite).slice(0, MAX_RECENTS)];
  return kept.sort((a, b) => b.openedAt - a.openedAt);
}

export function toggleFavorite(list: RecentFile[], id: string, now: number): RecentFile[] {
  return list.map((file) => {
    if (file.id !== id) return file;
    return file.favorite ? { ...file, favorite: false, favoritedAt: 0 } : { ...file, favorite: true, favoritedAt: now };
  });
}

/** Favorites tab: the most recently starred file comes first. */
export function favoritesNewestFirst(list: RecentFile[]): RecentFile[] {
  return list.filter((file) => file.favorite).sort((a, b) => b.favoritedAt - a.favoritedAt);
}

/** Ids whose stored bytes or handles are no longer needed by any list entry. */
export function orphanIds(storedIds: string[], list: RecentFile[]): string[] {
  const live = new Set(list.map((file) => file.id));
  return storedIds.filter((id) => !live.has(id) && !id.startsWith('tmp-'));
}
