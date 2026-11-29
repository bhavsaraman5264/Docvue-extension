import '../styles/home.css';
import { byId, h, replaceChildren } from '../core/dom';
import { OPENABLE_ACCEPT } from '../core/detect';
import { droppedFiles, pickFiles, type PickedFile } from '../core/files';
import { t } from '../core/i18n';
import {
  addLocalFile,
  dropOldTemporary,
  ensureAccess,
  listRecents,
  onLibraryChanged,
  removeRecent,
  toggleFavorite,
  touchRecent,
  type RecentFile,
} from '../core/library';
import { log } from '../core/log';
import { openPage, urls } from '../core/nav';
import { pruneReadingState } from '../core/readingState';
import { favoritesNewestFirst } from '../core/recentsLogic';
import { toolsForLabel } from '../tools/registry';
import { iconButton, note, stateView, toast, type MenuEntry } from '../ui/components';
import { fileRow } from '../ui/fileRow';
import { icon } from '../ui/icons';
import { setTitle, startPage } from '../ui/page';
import { openSettingsDialog } from '../ui/settingsDialog';
import { toolGrid } from '../ui/toolGrid';

type Tab = 'recent' | 'favorites' | 'tools';

const state = {
  tab: 'recent' as Tab,
  recents: [] as RecentFile[],
  filter: '',
};

const content = h('main', { class: 'home-main', id: 'main' });
const tabButtons = new Map<Tab, HTMLButtonElement>();

function selectTab(tab: Tab): void {
  state.tab = tab;
  tabButtons.forEach((button, key) => button.setAttribute('aria-selected', String(key === tab)));
  const url = new URL(location.href);
  url.searchParams.set('tab', tab);
  history.replaceState(null, '', url);
  render();
}

async function openLocal(picked: PickedFile[]): Promise<void> {
  for (const { file, handle } of picked) {
    try {
      const recent = await addLocalFile(file, handle);
      await openPage(urls.viewerForId(recent.id), 'same-tab');
    } catch (error) {
      log.error('home', error);
      toast(t('error_corrupt'));
    }
  }
}

async function chooseFiles(): Promise<void> {
  await openLocal(await pickFiles({ accept: OPENABLE_ACCEPT, multiple: true, useHandles: true }));
}

async function openRecent(file: RecentFile): Promise<void> {
  // The click is still active here, so Chrome may show its "allow access" prompt.
  await ensureAccess(file.id).catch(() => undefined);
  await touchRecent(file.id);
  await openPage(urls.viewerForId(file.id), 'same-tab');
}

function rowMenu(file: RecentFile): MenuEntry[] {
  const tools = toolsForLabel(file.label);
  const entries: MenuEntry[] = [
    { label: t('action_open'), icon: 'open_in_new', onSelect: () => void openRecent(file) },
    { label: t(file.favorite ? 'action_unfavorite' : 'action_favorite'), icon: file.favorite ? 'star' : 'star_border', onSelect: () => void toggleFavorite(file.id) },
  ];
  if (tools.length) {
    entries.push({ separator: true }, { heading: t('tools_this_file') });
    tools.forEach((tool) =>
      entries.push({
        label: t(tool.title),
        icon: tool.icon,
        onSelect: async () => {
          await ensureAccess(file.id).catch(() => undefined);
          await openPage(urls.tool(tool.id, file.id), 'same-tab');
        },
      }),
    );
  }
  entries.push({ separator: true }, { label: t('action_remove_recent'), icon: 'delete', onSelect: () => void removeRecent(file.id) });
  return entries;
}

function dropCard(): HTMLElement {
  return h(
    'div',
    {
      class: 'drop-card',
      tabIndex: 0,
      attrs: { role: 'button' },
      on: {
        click: () => void chooseFiles(),
        keydown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            void chooseFiles();
          }
        },
      },
    },
    h('div', { class: 'drop-icon' }, icon('folder_open', 32)),
    h('div', { class: 'drop-text' }, h('h2', null, t('home_drop_title')), h('p', null, t('home_drop_hint'))),
    h('span', { class: 'btn btn-filled btn-large' }, icon('upload', 20), t('action_open_file')),
  );
}

function list(files: RecentFile[], empty: HTMLElement): HTMLElement {
  if (files.length === 0) return empty;
  return h(
    'div',
    { class: 'file-list' },
    ...files.map((file) =>
      fileRow(file, {
        open: (item) => void openRecent(item),
        toggleFavorite: (item) => void toggleFavorite(item.id),
        menu: rowMenu,
      }),
    ),
  );
}

function renderRecent(): HTMLElement[] {
  const query = state.filter.trim().toLowerCase();
  const files = query ? state.recents.filter((file) => file.name.toLowerCase().includes(query)) : state.recents;
  const head = h('div', { class: 'list-head' }, h('h2', null, t('tab_recent')));
  if (state.recents.length > 6) {
    const filter = h('input', {
      class: 'input filter',
      type: 'search',
      placeholder: t('home_filter'),
      value: state.filter,
      attrs: { 'aria-label': t('home_filter') },
      on: {
        input: () => {
          state.filter = filter.value;
          const next = renderRecent();
          replaceChildren(content, ...next);
          (content.querySelector('.filter') as HTMLInputElement | null)?.focus();
          const box = content.querySelector('.filter') as HTMLInputElement | null;
          box?.setSelectionRange(box.value.length, box.value.length);
        },
      },
    });
    head.append(filter);
  }
  return [
    dropCard(),
    state.recents.length ? head : h('span'),
    list(files, stateView({ icon: 'history', title: query ? t('search_none') : t('home_empty_title'), body: query ? undefined : t('home_empty_hint') })),
  ];
}

function render(): void {
  switch (state.tab) {
    case 'recent':
      replaceChildren(content, ...renderRecent());
      break;
    case 'favorites':
      replaceChildren(
        content,
        list(favoritesNewestFirst(state.recents), stateView({ icon: 'star_border', title: t('favorites_empty'), body: t('favorites_empty_hint') })),
      );
      break;
    case 'tools':
      replaceChildren(content, toolGrid((tool) => void openPage(urls.tool(tool.id), 'same-tab')), h('div', { class: 'private-note' }, note(t('tools_private'))));
      break;
  }
}

async function refresh(): Promise<void> {
  state.recents = await listRecents();
  if (state.tab !== 'tools') render();
}

function setUpDrop(): void {
  const overlay = h('div', { class: 'drop-overlay' }, h('div', { class: 'inner' }, icon('upload', 48), t('home_drop_release')));
  document.body.append(overlay);
  let depth = 0;
  const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true;
  document.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    depth++;
    overlay.classList.add('show');
  });
  document.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) overlay.classList.remove('show');
  });
  document.addEventListener('dragover', (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  document.addEventListener('drop', (event) => {
    depth = 0;
    overlay.classList.remove('show');
    if (!event.dataTransfer || !hasFiles(event)) return;
    event.preventDefault();
    void droppedFiles(event.dataTransfer).then(openLocal);
  });
}

void startPage(async () => {
  setTitle('');
  const initial = new URLSearchParams(location.search).get('tab');
  if (initial === 'favorites' || initial === 'tools') state.tab = initial;

  const tabs = h('div', { class: 'tabs', attrs: { role: 'tablist' } });
  (['recent', 'favorites', 'tools'] as Tab[]).forEach((tab) => {
    const button = h(
      'button',
      { class: 'tab', type: 'button', attrs: { role: 'tab', 'aria-selected': String(tab === state.tab) }, on: { click: () => selectTab(tab) } },
      t(tab === 'recent' ? 'tab_recent' : tab === 'favorites' ? 'tab_favorites' : 'tab_tools'),
    );
    tabButtons.set(tab, button);
    tabs.append(button);
  });

  const header = h(
    'header',
    { class: 'home-header' },
    h(
      'div',
      { class: 'topbar' },
      h('a', { class: 'brand', href: urls.home() }, h('img', { class: 'logo-tile', src: '/icons/logo.svg', alt: '' }), t('app_name')),
      h('span', { class: 'spacer' }),
      iconButton('folder_open', t('action_open_file'), () => void chooseFiles()),
      iconButton('settings', t('action_settings'), () => void openSettingsDialog()),
    ),
    tabs,
  );
  replaceChildren(byId('app'), header, content);
  setUpDrop();
  state.recents = await listRecents();
  render();
  onLibraryChanged(() => void refresh());
  window.addEventListener('focus', () => void refresh());
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      void chooseFiles();
    }
  });
  if (new URLSearchParams(location.search).get('settings') === '1') void openSettingsDialog();
  void dropOldTemporary().catch(() => undefined);
  void pruneReadingState().catch(() => undefined);
});
