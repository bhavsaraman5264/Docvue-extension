import type { ToolId } from '../tools/registry';
import { desktop } from './platform';

function pageUrl(page: string, params: Record<string, string | undefined> = {}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, value);
  const search = query.toString();
  const base = typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL(page) : `/${page}`;
  return search ? `${base}?${search}` : base;
}

export const urls = {
  home: (tab?: 'recent' | 'favorites' | 'tools') => pageUrl('home.html', { tab }),
  settings: () => pageUrl('home.html', { settings: '1' }),
  viewerForId: (id: string) => pageUrl('viewer.html', { id }),
  viewerForUrl: (url: string) => pageUrl('viewer.html', { url }),
  tool: (tool: ToolId, id?: string) => pageUrl('tools.html', { tool, id }),
};

/**
 * The tab the user is looking at. From a Docvue tab that is the tab itself; from the side panel
 * (which is not a tab) it is the active tab of the panel's window.
 */
async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const current = await chrome.tabs.getCurrent().catch(() => undefined);
  if (current) return current;
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [] as chrome.tabs.Tab[]);
  return active;
}

/** Opens a page in a new tab right beside the one the user is on. */
export async function openBeside(url: string): Promise<void> {
  const platform = desktop();
  if (platform) {
    await platform.openWindow(url);
    return;
  }
  if (typeof chrome === 'undefined' || !chrome.tabs?.create) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  const tab = await activeTab();
  await chrome.tabs.create({ url, index: tab ? tab.index + 1 : undefined, openerTabId: tab?.id, windowId: tab?.windowId });
}

/** Opens a Docvue page in a new tab next to the current one, or in this tab. */
export async function openPage(url: string, mode: 'new-tab' | 'same-tab' = 'new-tab'): Promise<void> {
  if (mode === 'same-tab') {
    location.href = url;
    return;
  }
  await openBeside(url);
}

export function extensionVersion(): string {
  const platform = desktop();
  if (platform) return platform.version;
  return typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : 'dev';
}
