import { dbDelete, dbGet, dbGetAll, dbKeys, dbPut, dbReplaceAll } from './db';
import { detectType, labelFromName, typeLabel } from './detect';
import { AppError } from './errors';
import { checkLinkHead, LINK_HEAD_BYTES, linkedName, nameFromDisposition } from './linkFile';
import {
  deduped,
  identityOf,
  orphanIds,
  toggleFavorite as toggle,
  upsert,
  type RecentFile,
  type RecentSource,
} from './recentsLogic';

export type { RecentFile };

interface StoredBlob {
  id: string;
  blob?: Blob;
  name: string;
  savedAt: number;
  bytes?: ArrayBuffer;
  type?: string;
}

interface StoredHandle {
  id: string;
  handle: FileSystemFileHandle;
}

/** Temporary files (tool results opened in the viewer) are dropped after a day. */
const TEMP_LIFETIME_MS = 24 * 60 * 60 * 1000;

const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('docsy-library');

/** The viewer needs a click before Chrome lets it read a file handle again. */
export class NeedsPermission extends Error {
  constructor(readonly handle: FileSystemFileHandle) {
    super('needs permission');
    this.name = 'NeedsPermission';
  }
}

function newId(prefix = 'f'): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

async function readLabel(file: Blob, name: string): Promise<string> {
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const label = typeLabel(detectType(head, name, file.type));
  return label === 'FILE' ? labelFromName(name) : label;
}

async function saveList(list: RecentFile[]): Promise<void> {
  await dbReplaceAll('recents', list);
  channel?.postMessage('changed');
}

/** Called whenever another tab changes the recent list. */
export function onLibraryChanged(listener: () => void): void {
  channel?.addEventListener('message', listener);
}

export async function listRecents(): Promise<RecentFile[]> {
  const list = await dbGetAll<RecentFile>('recents');
  return deduped(list);
}

async function addRecent(entry: RecentFile): Promise<RecentFile> {
  const list = upsert(await listRecents(), entry);
  await saveList(list);
  const saved = list.find((file) => identityOf(file) === identityOf(entry)) ?? entry;
  await removeOrphans(list);
  return saved;
}

/** A file chosen from the computer. With a handle it reopens later without a copy. */
export async function addLocalFile(file: File, handle?: FileSystemFileHandle | null): Promise<RecentFile> {
  const id = newId();
  const source: RecentSource = handle ? 'handle' : 'blob';
  if (handle) await dbPut<StoredHandle>('handles', { id, handle });
  else await dbPut<StoredBlob>('files', { id, blob: file, name: file.name, savedAt: Date.now() });
  const entry: RecentFile = {
    id,
    name: file.name,
    size: file.size,
    label: await readLabel(file, file.name),
    openedAt: Date.now(),
    favorite: false,
    favoritedAt: 0,
    source,
  };
  const saved = await addRecent(entry);
  // An older copy of the same file may have won the merge. Keep only what the list points to.
  if (saved.id !== id) {
    await dbDelete('handles', id);
    await dbDelete('files', id);
  }
  return saved;
}

/** A web address. The bytes are fetched again each time it opens. */
export async function addUrl(url: string, name: string, size: number, label: string): Promise<RecentFile> {
  return addRecent({
    id: newId(),
    name,
    size,
    label,
    openedAt: Date.now(),
    favorite: false,
    favoritedAt: 0,
    source: 'url',
    url,
  });
}

/** Refresh "opened at" when a file from the list is opened again. */
export async function touchRecent(id: string): Promise<void> {
  const list = await listRecents();
  const file = list.find((item) => item.id === id);
  if (file) await saveList(upsert(list, { ...file, openedAt: Date.now() }));
}

export async function getRecent(id: string): Promise<RecentFile | undefined> {
  return (await listRecents()).find((file) => file.id === id);
}

export async function toggleFavorite(id: string): Promise<void> {
  await saveList(toggle(await listRecents(), id, Date.now()));
}

export async function removeRecent(id: string): Promise<void> {
  const list = (await listRecents()).filter((file) => file.id !== id);
  await saveList(list);
  await removeOrphans(list);
}

/** Clears the recent list but keeps favorites, like the app. */
export async function clearRecents(): Promise<void> {
  const list = (await listRecents()).filter((file) => file.favorite);
  await saveList(list);
  await removeOrphans(list);
}

async function removeOrphans(list: RecentFile[]): Promise<void> {
  for (const id of orphanIds(await dbKeys('files'), list)) await dbDelete('files', id);
  for (const id of orphanIds(await dbKeys('handles'), list)) await dbDelete('handles', id);
}

/** A tool result shown in the viewer. Not added to the recent list. */
export async function addTemporary(blob: Blob, name: string): Promise<string> {
  const id = newId('tmp');
  const bytes = await blob.arrayBuffer();
  if (!bytes.byteLength) throw new AppError('error_empty');
  await dbPut<StoredBlob>('files', { id, bytes, name, type: blob.type, savedAt: Date.now() });
  return id;
}

export async function dropOldTemporary(): Promise<void> {
  const now = Date.now();
  for (const id of await dbKeys('files')) {
    if (!id.startsWith('tmp-')) continue;
    const stored = await dbGet<StoredBlob>('files', id);
    if (!stored || now - stored.savedAt > TEMP_LIFETIME_MS) await dbDelete('files', id);
  }
}

export interface ResolvedFile {
  blob: Blob;
  name: string;
}

/** Ask for read access again. Must run inside a click handler. */
export async function grantAccess(handle: FileSystemFileHandle): Promise<boolean> {
  return (await handle.requestPermission({ mode: 'read' })) === 'granted';
}

/** Asks for access to a recent file while the user's click is still active. */
export async function ensureAccess(id: string): Promise<void> {
  const stored = await dbGet<StoredHandle>('handles', id);
  if (!stored) return;
  if ((await stored.handle.queryPermission({ mode: 'read' })) !== 'granted') await grantAccess(stored.handle);
}

/** Gets the bytes of a recent or temporary file, wherever they live. */
export async function resolveFile(id: string): Promise<ResolvedFile> {
  if (id.startsWith('tmp-')) {
    const stored = await dbGet<StoredBlob>('files', id);
    if (!stored) throw new AppError('error_file_gone');
    if (stored.bytes) {
      const blob = new Blob([stored.bytes], { type: stored.type });
      return { blob, name: stored.name };
    }
    if (stored.blob?.size) return { blob: stored.blob, name: stored.name };
    throw new AppError('error_empty');
  }
  const recent = await getRecent(id);
  if (!recent) throw new AppError('error_file_gone');
  switch (recent.source) {
    case 'handle': {
      const stored = await dbGet<StoredHandle>('handles', id);
      if (!stored) throw new AppError('error_needs_access');
      if ((await stored.handle.queryPermission({ mode: 'read' })) !== 'granted') throw new NeedsPermission(stored.handle);
      try {
        return { blob: await stored.handle.getFile(), name: recent.name };
      } catch {
        throw new AppError('error_file_gone');
      }
    }
    case 'blob': {
      const stored = await dbGet<StoredBlob>('files', id);
      if (!stored?.blob) throw new AppError('error_needs_access');
      return { blob: stored.blob, name: recent.name };
    }
    case 'url':
      return { blob: await fetchUrl(recent.url ?? ''), name: recent.name };
    default:
      throw new AppError('error_needs_access');
  }
}

/** Starts downloading a web or local (file://) address. Extension pages may fetch any origin. */
async function openUrl(url: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'include' });
  } catch {
    throw new AppError(url.startsWith('file:') ? 'error_local_blocked' : 'error_download_failed');
  }
  if (!response.ok && !url.startsWith('file:')) throw new AppError('error_download_failed');
  return response;
}

/** Downloads a web or local (file://) address. */
export async function fetchUrl(url: string): Promise<Blob> {
  return (await openUrl(url)).blob();
}

function firstBytes(parts: Uint8Array[], count: number): Uint8Array {
  const head = new Uint8Array(Math.min(count, parts.reduce((sum, part) => sum + part.byteLength, 0)));
  let at = 0;
  for (const part of parts) {
    if (at >= head.length) break;
    const take = part.subarray(0, head.length - at);
    head.set(take, at);
    at += take.length;
  }
  return head;
}

/** Reads a response, calling `check` on its first bytes before the rest. A throwing check stops the download. */
async function readChecked<T>(response: Response, check: (head: Uint8Array) => T): Promise<{ blob: Blob; checked: T }> {
  const type = response.headers.get('content-type') ?? '';
  if (!response.body) {
    const blob = await response.blob();
    return { blob, checked: check(new Uint8Array(await blob.slice(0, LINK_HEAD_BYTES).arrayBuffer())) };
  }
  const reader = response.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  let checked: { value: T } | null = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        parts.push(value);
        size += value.byteLength;
      }
      if (!checked && (done || size >= LINK_HEAD_BYTES)) checked = { value: check(firstBytes(parts, LINK_HEAD_BYTES)) };
      if (done) break;
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error instanceof AppError ? error : new AppError('error_download_failed');
  }
  return { blob: new Blob(parts, { type }), checked: checked!.value };
}

export interface LinkedFile {
  blob: Blob;
  /** The server's name for it, or the address's, ending in what the file really is. */
  name: string;
  /** From the bytes, like every other file in Docvue: PDF, DOC, TXT, ... or FILE. */
  label: string;
}

/**
 * Downloads a link and reads what it really is. A link's address often says nothing, so this works
 * for any link: a web page, or a file Docvue can't use, is stopped after its first bytes.
 */
export async function fetchLinked(url: string): Promise<LinkedFile> {
  const response = await openUrl(url);
  const mime = response.headers.get('content-type') ?? '';
  const name = nameFromDisposition(response.headers.get('content-disposition')) || nameFromUrl(url);
  const { blob, checked: type } = await readChecked(response, (head) => checkLinkHead(head, name, mime));
  return { blob, name: linkedName(name, type), label: typeLabel(type) };
}

/** "https://x.com/a/Report%202024.pdf?x=1" -> "Report 2024.pdf". */
export function nameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname;
    const last = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
    return last || new URL(url).hostname;
  } catch {
    return 'document';
  }
}
