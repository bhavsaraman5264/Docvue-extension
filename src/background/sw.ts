/// <reference lib="webworker" />
import { loadSettings } from '../core/settings';
import { shouldOpenInDocsy } from './intercept';

/**
 * Docvue's background worker:
 *  - opens PDFs from websites (and local PDFs, when allowed) in Docvue instead of Chrome's viewer,
 *  - adds "Open with Docvue" to the right-click menu,
 *  - opens Docvue with Alt+Shift+D.
 * It never reads page content and keeps no data of its own.
 */
const VIEWER = 'viewer.html';
const SKIP_KEY = 'skipUrls';
const SKIP_LIFETIME_MS = 60_000;

const DOCUMENT_LINKS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt'].flatMap((extension) => [
  `*://*/*.${extension}`,
  `*://*/*.${extension}?*`,
  `*://*/*.${extension.toUpperCase()}`,
  `file:///*.${extension}`,
]);

const viewerUrl = (url: string) => `${chrome.runtime.getURL(VIEWER)}?url=${encodeURIComponent(url)}`;
const homeUrl = () => chrome.runtime.getURL('home.html');
const message = (key: string) => chrome.i18n.getMessage(key) || key;

/* ---------- Toolbar button ---------- */

// The toolbar button opens Docvue's side panel. Unlike a popup, the panel stays open while the user
// switches tabs, picks files or views results, until they close it themselves.
void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

/* ---------- Install and menus ---------- */

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'open-link', title: message('menuOpenLink'), contexts: ['link'], targetUrlPatterns: DOCUMENT_LINKS });
    chrome.contextMenus.create({
      id: 'open-page',
      title: message('menuOpenPage'),
      contexts: ['page'],
      documentUrlPatterns: ['*://*/*.pdf', '*://*/*.pdf?*', '*://*/*.PDF', 'file:///*.pdf', 'file:///*.PDF'],
    });
    chrome.contextMenus.create({ id: 'open-home', title: message('menuOpenHome'), contexts: ['action'] });
  });
  if (details.reason === 'install') void chrome.tabs.create({ url: homeUrl() });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'open-link' && info.linkUrl) {
    void chrome.tabs.create({ url: viewerUrl(info.linkUrl), index: tab ? tab.index + 1 : undefined, openerTabId: tab?.id });
  } else if (info.menuItemId === 'open-page' && tab?.id && (info.pageUrl || tab.url)) {
    void chrome.tabs.update(tab.id, { url: viewerUrl(info.pageUrl ?? tab.url!) });
  } else if (info.menuItemId === 'open-home') {
    void chrome.tabs.create({ url: homeUrl() });
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'open-docsy') return;
  // The shortcut opens the same side panel as the toolbar button. It must be called right away,
  // while Chrome still counts the key press as a user gesture.
  if (tab?.windowId !== undefined && chrome.sidePanel?.open) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => void chrome.tabs.create({ url: homeUrl() }));
  } else {
    void chrome.tabs.create({ url: homeUrl() });
  }
});

/* ---------- "Open in Chrome's viewer" opt-out ---------- */

async function skipList(): Promise<Record<string, number>> {
  const stored = (await chrome.storage.session.get(SKIP_KEY))[SKIP_KEY] as Record<string, number> | undefined;
  const now = Date.now();
  return Object.fromEntries(Object.entries(stored ?? {}).filter(([, until]) => until > now));
}

/** True once for a URL the user chose to open in Chrome's own viewer. */
async function consumeSkip(url: string): Promise<boolean> {
  const list = await skipList();
  if (!list[url]) return false;
  delete list[url];
  await chrome.storage.session.set({ [SKIP_KEY]: list });
  return true;
}

chrome.runtime.onMessage.addListener((request: { type?: string; url?: string }, _sender, reply) => {
  if (request?.type === 'skip-next' && request.url) {
    void skipList().then(async (list) => {
      list[request.url!] = Date.now() + SKIP_LIFETIME_MS;
      await chrome.storage.session.set({ [SKIP_KEY]: list });
      reply({ ok: true });
    });
    return true;
  }
  return false;
});

/* ---------- Opening web PDFs in Docvue ---------- */

chrome.webRequest.onHeadersReceived.addListener(
  (details): undefined => {
    if (details.tabId < 0 || details.method !== 'GET') return;
    if (!shouldOpenInDocsy(details.url, details.responseHeaders ?? [])) return;
    void (async () => {
      const settings = await loadSettings();
      if (!settings.openWebPdfs || (await consumeSkip(details.url))) return;
      await chrome.tabs.update(details.tabId, { url: viewerUrl(details.url) }).catch(() => undefined);
    })();
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  ['responseHeaders'],
);

/* ---------- Opening local PDFs in Docvue ---------- */

chrome.webNavigation.onBeforeNavigate.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    void (async () => {
      const settings = await loadSettings();
      if (!settings.openLocalPdfs || !(await chrome.extension.isAllowedFileSchemeAccess())) return;
      if (await consumeSkip(details.url)) return;
      await chrome.tabs.update(details.tabId, { url: viewerUrl(details.url) }).catch(() => undefined);
    })();
  },
  { url: [{ schemes: ['file'], pathSuffix: '.pdf' }, { schemes: ['file'], pathSuffix: '.PDF' }] },
);
