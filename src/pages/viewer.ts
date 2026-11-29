import '../styles/viewer.css';
import '../styles/documents.css';
import { byId, h, isTyping, replaceChildren } from '../core/dom';
import { detectType, typeLabel } from '../core/detect';
import { AppError, messageKeyOf } from '../core/errors';
import { downloadBlob, pickFiles } from '../core/files';
import { formatBytes } from '../core/format';
import { t } from '../core/i18n';
import { addLocalFile, addUrl, fetchUrl, getRecent, grantAccess, nameFromUrl, NeedsPermission, resolveFile } from '../core/library';
import { log } from '../core/log';
import { openPage, urls } from '../core/nav';
import { isExtension } from '../core/platform';
import { identityOf } from '../core/recentsLogic';
import type { Settings } from '../core/settings';
import { toolsForLabel } from '../tools/registry';
import { unlockScreen } from '../unlock/unlockScreen';
import { button, iconButton, loadingView, note, openDialog, showMenu, stateView, toast, type MenuEntry } from '../ui/components';
import { FindBar } from '../ui/findBar';
import { setTitle, startPage } from '../ui/page';
import { openReportDialog } from '../ui/reportDialog';
import { openExtensionSettings, openSettingsDialog } from '../ui/settingsDialog';
import { BIG_FILE_BYTES, openDocument } from '../viewers/openDocument';
import type { DocumentView } from '../viewers/types';

interface Source {
  blob: Blob;
  name: string;
  readingKey: string;
  label: string;
  recentId?: string;
  url?: string;
}

const params = new URLSearchParams(location.search);
let settings: Settings;
let source: Source | null = null;
let view: DocumentView | null = null;

/* ---------- Shell elements ---------- */

const titleText = h('span', { class: 'title-text' });
const title = h('div', { class: 'title' }, titleText);
const extras = h('div', { class: 'toolbar-group hide-small' });
const pageInput = h('input', { type: 'text', inputMode: 'numeric', attrs: { 'aria-label': t('page_jump_title') } });
const pageTotal = h('span');
const pageBox = h('label', { class: 'page-box hide-small', hidden: true }, pageInput, pageTotal);
const zoomLabel = h('button', { class: 'zoom-label', type: 'button', title: t('action_fit_width') });
const zoomGroup = h(
  'div',
  { class: 'toolbar-group', hidden: true },
  iconButton('zoom_out', `${t('action_zoom_out')} (Ctrl −)`, () => view?.zoom?.zoomOut()),
  zoomLabel,
  iconButton('zoom_in', `${t('action_zoom_in')} (Ctrl +)`, () => view?.zoom?.zoomIn()),
  h('span', { class: 'hide-narrow' }, iconButton('fit_width', t('action_fit_width'), () => view?.zoom?.fitWidth())),
);
const searchButton = iconButton('search', `${t('action_search')} (Ctrl F)`, () => findBar.open());
const downloadButton = iconButton('download', `${t('action_download')} (Ctrl S)`, () => void download());
const printButton = iconButton('print', `${t('action_print')} (Ctrl P)`, () => void print());
const moreButton = iconButton('more_vert', t('action_more'), () => showMenu(moreButton, moreMenu()));
const findBar = new FindBar();
const noteArea = h('div', { class: 'viewer-note', hidden: true });
const body = h('main', { class: 'viewer-body' });

for (const element of [searchButton, downloadButton, printButton]) element.hidden = true;
downloadButton.classList.add('hide-small');
printButton.classList.add('hide-narrow');

const shell = h(
  'div',
  { class: 'viewer' },
  h(
    'header',
    { class: 'topbar' },
    iconButton('arrow_back', t('action_back'), () => (location.href = urls.home())),
    title,
    extras,
    pageBox,
    zoomGroup,
    searchButton,
    downloadButton,
    printButton,
    moreButton,
  ),
  findBar.element,
  noteArea,
  body,
);

zoomLabel.addEventListener('click', () => {
  const zoom = view?.zoom;
  if (!zoom) return;
  const entries: MenuEntry[] = [{ label: t('action_fit_width'), icon: 'fit_width', onSelect: () => zoom.fitWidth() }];
  if (zoom.fitPage) entries.push({ label: t('action_fit_page'), icon: 'fit', onSelect: () => zoom.fitPage?.() });
  showMenu(zoomLabel, entries);
});

pageInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  const page = Number(pageInput.value);
  if (Number.isInteger(page) && view?.pages) view.pages.goTo(page);
  else if (view?.pages) pageInput.value = String(view.pages.current());
  pageInput.blur();
});
pageInput.addEventListener('focus', () => pageInput.select());

/* ---------- Host callbacks ---------- */

const host = {
  onPageChange: (page: number, count: number) => {
    pageBox.hidden = count < 1;
    if (document.activeElement !== pageInput) pageInput.value = String(page);
    pageTotal.textContent = `/ ${count}`;
    pageInput.style.width = `${Math.max(2, String(count).length) + 3}ch`;
  },
  onZoomChange: () => {
    zoomLabel.textContent = view?.zoom?.label() ?? '';
  },
  readingKey: '',
  fileName: '',
};

/* ---------- Showing states ---------- */

function showView(next: DocumentView): void {
  view?.destroy?.();
  view = next;
  replaceChildren(body, next.element);
  replaceChildren(extras, ...(next.toolbar ?? []));
  zoomGroup.hidden = !next.zoom;
  searchButton.hidden = !next.find;
  printButton.hidden = false;
  downloadButton.hidden = false;
  pageBox.hidden = !next.pages;
  findBar.attach(next.find ?? null);
  noteArea.hidden = !next.note;
  replaceChildren(noteArea, next.note ? note(next.note) : null);
  if (next.pages) host.onPageChange(next.pages.current(), next.pages.count());
  host.onZoomChange();
  next.mounted?.();
}

function showState(element: HTMLElement): void {
  view?.destroy?.();
  view = null;
  replaceChildren(body, element);
  replaceChildren(extras);
  zoomGroup.hidden = true;
  searchButton.hidden = true;
  printButton.hidden = true;
  pageBox.hidden = true;
  noteArea.hidden = true;
  findBar.attach(null);
}

async function chooseInstead(): Promise<void> {
  const [picked] = await pickFiles({ accept: '*/*', useHandles: true });
  if (!picked) return;
  const recent = await addLocalFile(picked.file, picked.handle);
  location.replace(urls.viewerForId(recent.id));
}

function showError(error: unknown): void {
  log.error('viewer', error);
  if (error instanceof NeedsPermission) {
    showState(
      stateView({
        icon: 'lock_open',
        title: source?.name ?? t('error_needs_access'),
        body: t('error_needs_access'),
        actions: [
          button(t('action_open'), async () => {
            if (await grantAccess(error.handle)) void load();
          }, { icon: 'folder_open' }),
        ],
      }),
    );
    return;
  }
  const key = messageKeyOf(error);
  const actions: HTMLElement[] = [];
  if (key === 'error_local_blocked') {
    actions.push(button(t('settings_file_access_button'), openExtensionSettings, { icon: 'open_in_new' }));
    actions.push(button(t('action_choose_again'), () => void chooseInstead(), { kind: 'tonal', icon: 'folder_open' }));
  } else if (key === 'error_needs_access' || key === 'error_file_gone') {
    actions.push(button(t('action_choose_again'), () => void chooseInstead(), { icon: 'folder_open' }));
  } else if (key === 'error_download_failed' || key === 'error_unknown') {
    actions.push(button(t('action_retry'), () => void load(), { icon: 'refresh' }));
  }
  if (source && key !== 'error_local_blocked') {
    actions.push(button(t('action_download'), () => downloadBlob(source!.blob, source!.name), { kind: 'tonal', icon: 'download' }));
  }
  if (source?.url && key === 'error_corrupt' && isExtension()) {
    actions.push(button(t('action_open_chrome_viewer'), () => void openInChrome(), { kind: 'text', icon: 'open_in_new' }));
  }
  actions.push(button(t('action_report'), () => openReportDialog('report_open'), { kind: 'text', icon: 'feedback' }));
  showState(stateView({ icon: 'error', title: t(key), body: source?.name, actions }));
}

/* ---------- Loading ---------- */

async function resolveSource(): Promise<Source> {
  const id = params.get('id');
  const url = params.get('url');
  if (id) {
    const recent = id.startsWith('tmp-') ? undefined : await getRecent(id);
    const resolved = await resolveFile(id);
    return {
      blob: resolved.blob,
      name: resolved.name,
      readingKey: recent ? identityOf(recent) : `tmp:${id}`,
      label: recent?.label ?? '',
      recentId: recent?.id,
      url: recent?.url,
    };
  }
  if (url) {
    const blob = await fetchUrl(url);
    const name = nameFromUrl(url);
    const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
    const label = typeLabel(detectType(head, name, blob.type));
    const recent = await addUrl(url, name, blob.size, label).catch(() => undefined);
    return { blob, name, readingKey: `url:${url}`, label, recentId: recent?.id, url };
  }
  throw new AppError('error_file_gone');
}

async function load(): Promise<void> {
  showState(loadingView());
  try {
    source = await resolveSource();
    setTitle(source.name);
    titleText.textContent = source.name;
    title.title = source.name;
    host.readingKey = source.readingKey;
    host.fileName = source.name;
    if (source.blob.size > BIG_FILE_BYTES) showState(loadingView(t('loading_big')));
    const opened = await openDocument({
      blob: source.blob,
      name: source.name,
      host,
      settings,
      onView: showView,
      askPassword: (options) =>
        showState(
          unlockScreen({
            fileName: source?.name ?? '',
            smart: options.smart,
            wrongAtStart: options.wrongAtStart,
            tryPassword: async (password) => {
              try {
                return await options.tryPassword(password);
              } catch (error) {
                showError(error);
                return true;
              }
            },
          }),
        ),
    });
    if (opened) showView(opened);
    if (!source.label) source.label = typeLabel(detectType(new Uint8Array(await source.blob.slice(0, 1024).arrayBuffer()), source.name, source.blob.type));
    downloadButton.hidden = false;
  } catch (error) {
    showError(error);
  }
}

/* ---------- Actions ---------- */

async function download(): Promise<void> {
  if (!source) return;
  const edited = await view?.exportBytes?.().catch(() => null);
  downloadBlob(edited ? new Blob([edited as BlobPart], { type: 'application/pdf' }) : source.blob, source.name);
}

async function print(): Promise<void> {
  if (!view) return;
  try {
    await (view.print ? view.print() : Promise.resolve(window.print()));
  } catch (error) {
    log.error('print', error);
    toast(t('error_unknown'));
  }
}

async function openInChrome(): Promise<void> {
  if (!source?.url) return;
  await chrome.runtime.sendMessage({ type: 'skip-next', url: source.url }).catch(() => undefined);
  location.href = source.url;
}

function showDetails(): void {
  if (!source) return;
  const rows: Array<[string, string]> = [
    [t('action_file_info'), source.name],
    ['Type', source.label || '—'],
    ['Size', formatBytes(source.blob.size)],
  ];
  if (view?.pages) rows.push([t('sidebar_pages'), String(view.pages.count())]);
  if (source.url) rows.push(['URL', source.url]);
  openDialog((close) => [
    h('h2', null, t('action_file_info')),
    h(
      'dl',
      { class: 'details' },
      ...rows.flatMap(([key, value]) => [h('dt', null, key), h('dd', null, value)]),
    ),
    h('div', { class: 'dialog-actions' }, button(t('action_close'), close)),
  ]);
}

function moreMenu(): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (view?.menu) entries.push(...view.menu(), { separator: true });
  entries.push(
    { label: t('action_open_file'), icon: 'folder_open', onSelect: () => void chooseInstead() },
    { label: t('action_download'), icon: 'download', onSelect: () => void download(), disabled: !source },
    { label: t('action_print'), icon: 'print', onSelect: () => void print(), disabled: !view },
  );
  if (view?.find) entries.push({ label: t('action_search'), icon: 'search', onSelect: () => findBar.open() });
  if (document.fullscreenEnabled) {
    entries.push({
      label: t('action_fullscreen'),
      icon: 'fullscreen',
      onSelect: () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()),
    });
  }
  const tools = source ? toolsForLabel(source.label) : [];
  if (tools.length && source?.recentId) {
    entries.push({ separator: true }, { heading: t('tools_this_file') });
    tools.forEach((tool) => entries.push({ label: t(tool.title), icon: tool.icon, onSelect: () => void openPage(urls.tool(tool.id, source?.recentId), 'same-tab') }));
  }
  entries.push({ separator: true });
  if (source?.url && source.label === 'PDF' && isExtension()) entries.push({ label: t('action_open_chrome_viewer'), icon: 'open_in_new', onSelect: () => void openInChrome() });
  entries.push(
    { label: t('action_file_info'), icon: 'info', onSelect: showDetails, disabled: !source },
    { label: t('action_settings'), icon: 'settings', onSelect: () => void openSettingsDialog() },
    { label: t('action_report'), icon: 'feedback', onSelect: () => openReportDialog() },
  );
  return entries;
}

/* ---------- Keyboard ---------- */

document.addEventListener(
  'keydown',
  (event) => {
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (ctrl && key === 'f') {
      if (view?.find) {
        event.preventDefault();
        findBar.open();
      }
      return;
    }
    if (ctrl && (key === '=' || key === '+')) {
      event.preventDefault();
      view?.zoom?.zoomIn();
      return;
    }
    if (ctrl && key === '-') {
      event.preventDefault();
      view?.zoom?.zoomOut();
      return;
    }
    if (ctrl && key === '0') {
      event.preventDefault();
      view?.zoom?.fitWidth();
      return;
    }
    if (ctrl && key === 'p') {
      event.preventDefault();
      void print();
      return;
    }
    if (ctrl && key === 's') {
      event.preventDefault();
      void download();
      return;
    }
    if (ctrl && key === 'o') {
      event.preventDefault();
      void chooseInstead();
      return;
    }
    if (ctrl && key === 'g' && view?.pages) {
      event.preventDefault();
      pageInput.focus();
      return;
    }
    if (event.key === 'Escape' && findBar.isOpen) {
      findBar.close();
      return;
    }
    if (isTyping(event)) return;
    if (view?.onKey?.(event)) event.preventDefault();
  },
  true,
);

void startPage(async (loaded) => {
  settings = loaded;
  setTitle('');
  replaceChildren(byId('app'), shell);
  title.prepend(h('span', { class: 'sr-only' }, t('app_name')));
  void load();
});
