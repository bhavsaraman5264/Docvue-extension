/**
 * One small IndexedDB for everything that must survive a restart: the recent list, file handles,
 * cached file bytes and where the user stopped reading. chrome.storage is too small for file bytes.
 */
const NAME = 'docsy';
const VERSION = 1;

export type StoreName = 'recents' | 'files' | 'handles' | 'reading';

const KEY_PATHS: Record<StoreName, string> = {
  recents: 'id',
  files: 'id',
  handles: 'id',
  reading: 'key',
};

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [store, keyPath] of Object.entries(KEY_PATHS)) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  });
  return opening;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function store(name: StoreName, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await open()).transaction(name, mode).objectStore(name);
}

export async function dbGet<T>(name: StoreName, key: string): Promise<T | undefined> {
  return done((await store(name, 'readonly')).get(key)) as Promise<T | undefined>;
}

export async function dbGetAll<T>(name: StoreName): Promise<T[]> {
  return done((await store(name, 'readonly')).getAll()) as Promise<T[]>;
}

export async function dbPut<T>(name: StoreName, value: T): Promise<void> {
  await done((await store(name, 'readwrite')).put(value));
}

export async function dbDelete(name: StoreName, key: string): Promise<void> {
  await done((await store(name, 'readwrite')).delete(key));
}

export async function dbKeys(name: StoreName): Promise<string[]> {
  return done((await store(name, 'readonly')).getAllKeys()) as Promise<string[]>;
}

/** Replaces the whole store in one transaction, so readers never see half a list. */
export async function dbReplaceAll<T>(name: StoreName, values: T[]): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(name, 'readwrite');
    const target = transaction.objectStore(name);
    target.clear();
    values.forEach((value) => target.put(value));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
