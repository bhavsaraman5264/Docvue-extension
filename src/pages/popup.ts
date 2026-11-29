import '../styles/tools.css';
import '../styles/popup.css';
import { byId, h, replaceChildren } from '../core/dom';
import { messageKeyOf } from '../core/errors';
import { droppedFiles, pickFiles, toBlob, type PickedFile } from '../core/files';
import { formatBytes, formatWhen } from '../core/format';
import { t } from '../core/i18n';
import { addLocalFile, addTemporary, ensureAccess, getRecent, listRecents, onLibraryChanged, toggleFavorite, touchRecent, type RecentFile } from '../core/library';
import { log } from '../core/log';
import { openBeside, urls } from '../core/nav';
import { updateSettings, type Settings } from '../core/settings';
import { findTool, TOOLS, toolsForLabel, type ToolId, type ToolInfo } from '../tools/registry';
import { ToolScreen } from '../tools/ui/toolScreen';
import { iconButton, note, toast } from '../ui/components';
import { icon } from '../ui/icons';
import { startPage } from '../ui/page';

/**
 * Docvue's side panel (the toolbar button opens it). Everything happens here: pick a file, choose
 * what to do with it, run a tool, then download, share or view the result. Only "View" opens a
 * new tab, right beside the current one, and the panel stays open until the user closes it.
 */
const QUICK_TOOLS: ToolId[] = ['pdf-to-word', 'pdf-to-excel', 'compress', 'merge', 'photos', 'split'];
const OPEN_ACCEPT = '.pdf,.doc,.docx,.docm,.xls,.xlsx,.xlsm,.ppt,.pptx,.ppsx,.txt,.log,.md,.csv,.tsv,image/*';

type Screen = 'home' | 'file' | 'tool' | 'all-tools';

let settings: Settings;
let screen: Screen = 'home';
let disposeScreen: (() => void) | null = null;

function show(next: Screen, ...children: Array<HTMLElement | null>): void {
  disposeScreen?.();
  disposeScreen = null;
  screen = next;
  const app = byId('app');
  replaceChildren(app, ...children);
  app.scrollTop = 0;
}

function header(title: string, onBack: () => void): HTMLElement {
  return h('header', { class: 'popup-head popup-sub-head' }, iconButton('arrow_back', t('action_back'), onBack), h('strong', { class: 'popup-title' }, title));
}

function toolButton(tool: ToolInfo, onClick: () => void): HTMLElement {
  return h(
    'button',
    { class: 'quick-tool', type: 'button', dataset: { tone: tool.tone }, on: { click: onClick } },
    h('span', { class: 'tool-icon' }, icon(tool.icon, 20)),
    h('span', { class: 'quick-tool-text' }, h('span', null, t(tool.title)), tool.flow ? h('small', null, tool.flow.join(' → ')) : null),
  );
}

async function viewRecent(file: RecentFile): Promise<void> {
  // Still inside the click, so Chrome may show its "allow access" prompt.
  await ensureAccess(file.id).catch(() => undefined);
  await touchRecent(file.id);
  await openBeside(urls.viewerForId(file.id));
}

/* ---------- Picking files ---------- */

async function addPicked(picked: PickedFile[]): Promise<void> {
  const first = picked[0];
  if (!first) return;
  try {
    showFile(await addLocalFile(first.file, first.handle));
  } catch (error) {
    log.error('panel', error);
    toast(t(messageKeyOf(error)));
  }
}

async function chooseFile(): Promise<void> {
  await addPicked(await pickFiles({ accept: OPEN_ACCEPT, useHandles: true }));
}

function setUpDrop(): void {
  const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true;
  document.addEventListener('dragover', (event) => {
    if (screen !== 'home' || !hasFiles(event)) return;
    event.preventDefault();
    document.body.classList.add('dragging-file');
  });
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) document.body.classList.remove('dragging-file');
  });
  document.addEventListener('drop', (event) => {
    document.body.classList.remove('dragging-file');
    // On a tool screen the tool itself takes the drop.
    if (screen !== 'home' || !event.dataTransfer || !hasFiles(event)) return;
    event.preventDefault();
    void droppedFiles(event.dataTransfer).then(addPicked);
  });
}

/* ---------- Screens ---------- */

/** A file was chosen: offer viewing it and every tool that takes it, right here. */
function showFile(file: RecentFile): void {
  const tools = toolsForLabel(file.label);
  const star = iconButton(file.favorite ? 'star' : 'star_border', t(file.favorite ? 'action_unfavorite' : 'action_favorite'), async () => {
    await toggleFavorite(file.id);
    const fresh = await getRecent(file.id);
    if (fresh) showFile(fresh);
  });
  show(
    'file',
    header(t('popup_file_ready'), showHome),
    h(
      'div',
      { class: 'popup-file-card' },
      h('span', { class: 'badge', dataset: { type: file.label } }, file.label),
      h('div', { class: 'row-text' }, h('span', { class: 'name', title: file.name }, file.name), h('span', { class: 'sub' }, `${formatBytes(file.size)} · ${formatWhen(file.openedAt)}`)),
      star,
    ),
    h(
      'button',
      { class: 'btn btn-filled btn-large btn-block', type: 'button', on: { click: () => void viewRecent(file).catch(() => toast(t('error_needs_access'))) } },
      icon('open_in_new', 20),
      t('action_view_browser'),
    ),
    tools.length
      ? h('section', null, h('h3', null, t('tools_this_file')), h('div', { class: 'quick-tools' }, ...tools.map((tool) => toolButton(tool, () => showTool(tool.id, file)))))
      : note(t('popup_no_tools'), 'info'),
  );
}

/** A tool, run inside the panel. With `file`, that file is already added. */
function showTool(id: ToolId, file?: RecentFile): void {
  const tool = findTool(id)!;
  const toolScreen = new ToolScreen(tool, {
    compact: true,
    onView: async (output) => openBeside(urls.viewerForId(await addTemporary(toBlob(output), output.name))),
  });
  show('tool', header(t(tool.title), () => (file ? showFile(file) : showHome())), toolScreen.element);
  disposeScreen = () => toolScreen.dispose();
  if (file) void toolScreen.addRecent(file);
}

function showAllTools(): void {
  show('all-tools', header(t('tab_tools'), showHome), h('div', { class: 'quick-tools' }, ...TOOLS.map((tool) => toolButton(tool, () => showTool(tool.id)))));
}

async function showHome(): Promise<void> {
  const recents = (await listRecents()).slice(0, 5);
  const toggle = h('input', { type: 'checkbox', class: 'switch', checked: settings.openWebPdfs, on: { change: () => { settings = { ...settings, openWebPdfs: toggle.checked }; void updateSettings({ openWebPdfs: toggle.checked }); } } });
  show(
    'home',
    h(
      'header',
      { class: 'popup-head' },
      h('img', { class: 'logo-tile', src: '/icons/logo.svg', alt: '' }),
      h('strong', null, t('app_name')),
      h('span', { class: 'spacer' }),
      iconButton('open_in_new', t('popup_open_home'), () => void openBeside(urls.home())),
      iconButton('settings', t('action_settings'), () => void openBeside(urls.settings())),
    ),
    h(
      'button',
      { class: 'popup-drop', type: 'button', on: { click: () => void chooseFile() } },
      h('span', { class: 'popup-drop-icon' }, icon('folder_open', 24)),
      h('span', { class: 'row-text' }, h('span', { class: 'name' }, t('action_open_file')), h('span', { class: 'sub' }, t('home_drop_hint'))),
    ),
    recents.length
      ? h(
          'section',
          null,
          h('h3', null, t('popup_recent')),
          ...recents.map((file) =>
            h(
              'button',
              { class: 'popup-row', type: 'button', on: { click: () => showFile(file) } },
              h('span', { class: 'badge small', dataset: { type: file.label } }, file.label),
              h('span', { class: 'row-text' }, h('span', { class: 'name' }, file.name), h('span', { class: 'sub' }, formatWhen(file.openedAt))),
              file.favorite ? h('span', { class: 'popup-fav' }, icon('star', 16)) : null,
            ),
          ),
        )
      : null,
    h(
      'section',
      null,
      h('h3', null, t('tab_tools')),
      h('div', { class: 'quick-tools' }, ...QUICK_TOOLS.map((id) => toolButton(findTool(id)!, () => showTool(id)))),
      h('button', { class: 'btn btn-text btn-block', type: 'button', on: { click: showAllTools } }, t('popup_all_tools'), icon('chevron_right', 18)),
    ),
    h('label', { class: 'setting popup-setting' }, h('span', { class: 'text' }, t('popup_web_pdfs')), toggle),
    h('p', { class: 'popup-hint' }, t('popup_panel_hint')),
  );
}

void startPage(async (loaded) => {
  settings = loaded;
  setUpDrop();
  await showHome();
  // Keep the recent list fresh when files are opened or starred in other tabs.
  onLibraryChanged(() => {
    if (screen === 'home') void showHome();
  });
});
