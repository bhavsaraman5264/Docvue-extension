import '../styles/tools.css';
import '../styles/popup.css';
import { OPENABLE_ACCEPT } from '../core/detect';
import { byId, h, replaceChildren } from '../core/dom';
import { messageKeyOf } from '../core/errors';
import { droppedFiles, pickFiles, toBlob, type PickedFile } from '../core/files';
import { formatBytes, formatWhen } from '../core/format';
import { t } from '../core/i18n';
import {
  addLocalFile,
  addTemporary,
  addUrl,
  ensureAccess,
  fetchLinked,
  getRecent,
  listRecents,
  onLibraryChanged,
  toggleFavorite,
  touchRecent,
  type RecentFile,
} from '../core/library';
import { log } from '../core/log';
import { openBeside, urls } from '../core/nav';
import { onPanelRequest, takePanelRequest, type PanelRequest } from '../core/panelRequest';
import { isExtension } from '../core/platform';
import { updateSettings, type Settings } from '../core/settings';
import { findTool, TOOL_INPUTS, TOOLS, toolsForLabel, toolTakes, type ToolId, type ToolInfo } from '../tools/registry';
import { ToolScreen } from '../tools/ui/toolScreen';
import { iconButton, loadingView, note, stateView, toast } from '../ui/components';
import { icon } from '../ui/icons';
import { startPage } from '../ui/page';

/**
 * Docvue's side panel (the toolbar button opens it). Everything happens here: pick a file, choose
 * what to do with it, run a tool, then download, share or view the result. Only "View" opens a
 * new tab, right beside the current one, and the panel stays open until the user closes it.
 */
const QUICK_TOOLS: ToolId[] = ['pdf-to-word', 'pdf-to-excel', 'compress', 'merge', 'photos', 'split'];

type Screen = 'home' | 'file' | 'tool' | 'all-tools';

let settings: Settings;
let screen: Screen = 'home';
let disposeScreen: (() => void) | null = null;
/** Goes up on every screen change, so slow work can tell the user has moved on. */
let shownCount = 0;

function show(next: Screen, ...children: Array<HTMLElement | null>): void {
  disposeScreen?.();
  disposeScreen = null;
  screen = next;
  shownCount++;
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
  await addPicked(await pickFiles({ accept: OPENABLE_ACCEPT, useHandles: true }));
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
      ? h('section', null, h('h3', null, t('tools_this_file')), h('div', { class: 'quick-tools' }, ...tools.map((tool) => toolButton(tool, () => void showTool(tool.id, file).addRecent(file)))))
      : note(t('popup_no_tools'), 'info'),
  );
}

/** A tool, run inside the panel. Back returns to `from` when the tool was picked for that file. */
function showTool(id: ToolId, from?: RecentFile): ToolScreen {
  const tool = findTool(id)!;
  const toolScreen = new ToolScreen(tool, {
    compact: true,
    onView: async (output) => openBeside(urls.viewerForId(await addTemporary(toBlob(output), output.name))),
  });
  show('tool', header(t(tool.title), () => (from ? showFile(from) : showHome())), toolScreen.element);
  disposeScreen = () => toolScreen.dispose();
  return toolScreen;
}

/* ---------- A link picked from the right-click menu ---------- */

/**
 * Downloads the link and checks what the file really is (a web page, or a file Docvue can't use,
 * stops with a plain message). Then: the picked tool with the file in it, or, with no tool or one
 * that doesn't take this kind of file, the file with every tool that does.
 */
async function openLinked(request: PanelRequest): Promise<void> {
  const tool = request.tool ? findTool(request.tool)! : null;
  const title = tool ? t(tool.title) : t('popup_file_ready');
  const kind: Screen = tool ? 'tool' : 'file';
  const back = () => void showHome();
  show(kind, header(title, back), loadingView(t('panel_link_loading')));
  const loadingScreen = shownCount;
  try {
    const linked = await fetchLinked(request.url);
    // Like the viewer: a link the user opened goes on the recent list. Failing that is no reason to stop.
    const recent = await addUrl(request.url, linked.name, linked.blob.size, linked.label).catch(() => undefined);
    // The user went somewhere else while it downloaded: leave them there.
    if (shownCount !== loadingScreen) return;
    if (tool && toolTakes(tool.id, linked.label)) {
      await showTool(tool.id, recent).addBlobs([{ blob: linked.blob, name: linked.name }]);
      return;
    }
    if (recent) showFile(recent);
    else await showHome();
    if (tool && linked.label !== 'FILE') toast(t('panel_link_other_type', TOOL_INPUTS[tool.input].label, linked.label));
  } catch (error) {
    log.error('panel', error);
    if (shownCount !== loadingScreen) return;
    show(kind, header(title, back), stateView({ icon: 'error', title: t(messageKeyOf(error)) }));
  }
}

/** Requests are handled once, even if the start-up read and a storage change both see one. */
const handledRequests = new Set<string>();

/** True when a request was found. Its download runs on, so the panel shows its loading screen at once. */
async function takeRequest(windowId: number): Promise<boolean> {
  const request = await takePanelRequest(windowId);
  if (!request || handledRequests.has(request.id)) return false;
  handledRequests.add(request.id);
  void openLinked(request);
  return true;
}

/** Listens for tools picked from the right-click menu. True when one is already waiting. */
async function listenForRequests(): Promise<boolean> {
  if (!isExtension() || !chrome.windows?.getCurrent) return false;
  const windowId = (await chrome.windows.getCurrent()).id;
  if (windowId === undefined) return false;
  onPanelRequest(() => void takeRequest(windowId));
  return takeRequest(windowId);
}

function showAllTools(): void {
  show('all-tools', header(t('tab_tools'), showHome), h('div', { class: 'quick-tools' }, ...TOOLS.map((tool) => toolButton(tool, () => showTool(tool.id)))));
}

async function showHome(): Promise<void> {
  const before = shownCount;
  const recents = (await listRecents()).slice(0, 5);
  // Another screen opened while the list loaded, e.g. a tool from the right-click menu: keep it.
  if (shownCount !== before) return;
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
  // Opened by a right-click on a link: go straight to that tool instead of the home screen.
  if (!(await listenForRequests())) await showHome();
  // Keep the recent list fresh when files are opened or starred in other tabs.
  onLibraryChanged(() => {
    if (screen === 'home') void showHome();
  });
});
