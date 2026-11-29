/** A small key-value store for the usage count and the report outbox. Tests pass a memory store. */
export interface KeyStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

/** chrome.storage.local, shared by every Docvue tab and the side panel. Null outside the extension. */
export function extensionStore(): KeyStore | null {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const area = chrome.storage.local;
  return {
    get: async <T>(key: string) => (await area.get(key))[key] as T | undefined,
    set: (key, value) => area.set({ [key]: value }),
  };
}

export function memoryStore(): KeyStore {
  const values = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => structuredClone(values.get(key)) as T | undefined,
    set: async (key, value) => void values.set(key, structuredClone(value)),
  };
}

const chains = new Map<string, Promise<unknown>>();

/**
 * Runs [work] alone: one at a time in this page, and across Docvue tabs too where the browser has Web Locks.
 * Two tabs counting a tool at once must not both read 3 and write 4.
 */
export function withLock<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  const run = (): Promise<T> => (locks ? (locks.request(name, work) as Promise<T>) : work());
  const next = (chains.get(name) ?? Promise.resolve()).then(run, run);
  chains.set(name, next.catch(() => undefined));
  return next;
}
