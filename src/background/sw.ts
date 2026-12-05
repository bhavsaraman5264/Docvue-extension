/// <reference lib="webworker" />
import { resolveLanguage, setLanguage, t } from '../core/i18n';
import { dropPanelRequest, sendPanelRequest } from '../core/panelRequest';
import { loadSettings, onSettingsChanged, type Settings } from '../core/settings';
import type { ToolId } from '../tools/registry';
import { shouldOpenInDocsy } from './intercept';
import { menuAction, menuItems } from './menus';

/**
 * Docvue's background worker:
 *  - opens PDFs from websites (and local PDFs, when allowed) in Docvue instead of Chrome's viewer,
 *  - adds the "Docvue ▸" menu to links: open it, or use its tools in the side panel,
 *  - opens Docvue with Alt+Shift+D.
 * It never reads page content and keeps no data of its own.
 */
const VIEWER = 'viewer.html';
const SKIP_KEY = 'skipUrls';
const SKIP_LIFETIME_MS = 60_000;

const viewerUrl = (url: string) => `${chrome.runtime.getURL(VIEWER)}?url=${encodeURIComponent(url)}`;
const homeUrl = () => chrome.runtime.getURL('home.html');

/* ---------- Toolbar button ---------- */

// The toolbar button opens Docvue's side panel. Unlike a popup, the panel stays open while the user
// switches tabs, picks files or views results, until they close it themselves.
void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

/* ---------- Install and menus ---------- */

/** What the menus were last built for, so unrelated settings changes don't rebuild them. */
let builtFor = '';
/** Rebuilds run one after another, or a second removeAll could land between the first one's creates. */
let menuWork: Promise<void> = Promise.resolve();

/** Menus use Docvue's own language, so the tool names match the rest of Docvue. */
function rebuildMenus(settings: Settings): void {
  const language = resolveLanguage(settings.language);
  const options = { everywhere: settings.menuEverywhere };
  builtFor = `${language}|${options.everywhere}`;
  menuWork = menuWork.then(
    () =>
      new Promise<void>((done) => {
        chrome.contextMenus.removeAll(() => {
          setLanguage(language);
          // Reading lastError marks it handled, so a failed create doesn't log "Unchecked runtime.lastError".
          for (const item of menuItems(t, options)) chrome.contextMenus.create(item, () => void chrome.runtime.lastError);
          done();
        });
      }),
  );
}

async function rebuildMenusFromSettings(): Promise<void> {
  rebuildMenus(await loadSettings());
}

chrome.runtime.onInstalled.addListener((details) => {
  void rebuildMenusFromSettings();
  if (details.reason === 'install') void chrome.tabs.create({ url: homeUrl() });
});

// With the "system" language, Chrome's own language may have changed since the last start.
chrome.runtime.onStartup.addListener(() => void rebuildMenusFromSettings());

onSettingsChanged((settings) => {
  if (`${resolveLanguage(settings.language)}|${settings.menuEverywhere}` !== builtFor) rebuildMenus(settings);
});

function openViewerBeside(url: string, tab?: chrome.tabs.Tab): void {
  void chrome.tabs.create({ url: viewerUrl(url), index: tab ? tab.index + 1 : undefined, openerTabId: tab?.id });
}

/**
 * Opens Docvue's side panel in the tab's window, or runs `fallback` where it can't open. Chrome
 * opens the panel only while it still counts the click or key press, so callers call this first,
 * before any await.
 */
function openPanel(tab: chrome.tabs.Tab | undefined, fallback: () => void): void {
  if (tab?.windowId === undefined || !chrome.sidePanel?.open) {
    fallback();
    return;
  }
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(fallback);
}

/**
 * Opens the side panel on a link's or photo's file: on `tool`, or with null on the file and every
 * tool that takes it. Where the panel can't open, the file opens in Docvue's viewer instead, which
 * has the same tools in its menu.
 */
function openFileInPanel(tool: ToolId | null, url: string, tab?: chrome.tabs.Tab): void {
  const id = crypto.randomUUID();
  openPanel(tab, () => {
    void dropPanelRequest(id);
    openViewerBeside(url, tab);
  });
  if (tab?.windowId !== undefined) void sendPanelRequest({ id, tool, url, windowId: tab.windowId, at: Date.now() });
}

const openHome = () => void chrome.tabs.create({ url: homeUrl() });

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const action = menuAction(info.menuItemId);
  switch (action?.kind) {
    case 'view': {
      const url = action.target === 'link' ? info.linkUrl : (info.pageUrl ?? tab?.url);
      if (!url) return;
      // A link opens beside the page; a PDF page itself is replaced by Docvue.
      if (action.target === 'page' && tab?.id !== undefined) void chrome.tabs.update(tab.id, { url: viewerUrl(url) });
      else openViewerBeside(url, tab);
      break;
    }
    case 'tools': {
      const url = action.target === 'link' ? info.linkUrl : info.srcUrl;
      if (url) openFileInPanel(action.tool, url, tab);
      break;
    }
    case 'panel':
      openPanel(tab, openHome);
      break;
    case 'home':
      openHome();
      break;
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  // The shortcut opens the same side panel as the toolbar button.
  if (command === 'open-docsy') openPanel(tab, openHome);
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
