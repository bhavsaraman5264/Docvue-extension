import type { Language } from './i18n';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface Settings {
  theme: ThemeMode;
  language: 'system' | Language;
  /** Web PDFs open in Docvue instead of Chrome's built-in viewer. */
  openWebPdfs: boolean;
  /** file:// PDFs open in Docvue (needs "Allow access to file URLs"). */
  openLocalPdfs: boolean;
  /** Docvue in every right-click menu (any link, photo or page), not only on links to documents. */
  menuEverywhere: boolean;
  /** Word files open as pages (true) or as flowing text (false). */
  wordPageView: boolean;
  rememberPage: boolean;
  /** Night mode for PDF pages. */
  pdfNight: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'light',
  language: 'system',
  openWebPdfs: true,
  openLocalPdfs: true,
  menuEverywhere: true,
  wordPageView: true,
  rememberPage: true,
  pdfNight: false,
};

const KEY = 'settings';
/** Outside the extension (Docvue Desktop, or a plain browser while developing). */
const LOCAL_KEY = 'docsy-settings';

function storage(): chrome.storage.StorageArea | null {
  return typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null;
}

function readLocal(): Partial<Settings> | undefined {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? (JSON.parse(raw) as Partial<Settings>) : undefined;
  } catch {
    return undefined;
  }
}

/** Settings live in chrome.storage so every Docvue tab and the background worker see the same values. */
export async function loadSettings(): Promise<Settings> {
  const area = storage();
  if (!area) return { ...DEFAULT_SETTINGS, ...readLocal() };
  const stored = (await area.get(KEY))[KEY] as Partial<Settings> | undefined;
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await loadSettings()), ...patch };
  const area = storage();
  if (area) {
    await area.set({ [KEY]: next });
  } else {
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the choice still applies to this window.
    }
  }
  return next;
}

/** Calls back whenever settings change in any tab. Returns an unsubscribe function. */
export function onSettingsChanged(listener: (settings: Settings) => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    // Other windows' changes arrive as storage events; this window already applied its own.
    const onStorage = (event: StorageEvent) => {
      if (event.key === LOCAL_KEY) listener({ ...DEFAULT_SETTINGS, ...readLocal() });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    const change = changes[KEY];
    if (area === 'local' && change) listener({ ...DEFAULT_SETTINGS, ...(change.newValue as Partial<Settings>) });
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}
