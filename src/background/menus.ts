import { FILE_KINDS, fileKind, type FileLabel } from '../core/detect';
import type { MessageKey } from '../core/i18n';
import { TOOLS, toolsForLabel, type ToolGroup, type ToolId } from '../tools/registry';

/**
 * Docvue's right-click menus, kept free of Chrome calls so they are unit tested. Each item is one
 * entry below, holding where it shows and what a click does, so a new item is one new entry.
 *
 *  - On a link: "Open with Docvue", "Tools for this file…", and the tools for the kind of file the
 *    address names (PDF tools on a PDF link, Word to PDF on a Word link, ...).
 *  - On a photo: "Tools for this photo…".
 *  - Anywhere else (the page, selected text, a video): "Open Docvue", the side panel.
 *
 * Chrome builds the menu before anything is downloaded, so only an address can pick tools. Many
 * addresses say nothing ("download?id=45"): "Tools for this file…" downloads it and shows the tools
 * for what its bytes really are.
 */

/** A link names a kind of file by its ending, from the same table as the rest of Docvue. */
export type LinkLabel = FileLabel;
export const LINK_LABELS: readonly LinkLabel[] = FILE_KINDS.map((kind) => kind.label);

export interface MenuOptions {
  /**
   * Docvue in every right-click menu: any link, photo or page. Off, it shows only on links whose
   * address names a kind of file Docvue opens, and on PDF pages.
   */
  everywhere: boolean;
}

type Context = `${chrome.contextMenus.ContextType}`;
type Contexts = [Context, ...Context[]];

/** Where "Open Docvue" goes: every right-click that is not on a link or a photo. */
const ELSEWHERE: Contexts = ['page', 'frame', 'selection', 'editable', 'video', 'audio'];
const PDF_PAGES = ['*://*/*.pdf', '*://*/*.pdf?*', '*://*/*.PDF', 'file:///*.pdf', 'file:///*.PDF'];
const PARENT = 'docvue';

/** What a click asks for. `target` says which address: the link's, the photo's, or the page's. */
export type MenuAction =
  | { kind: 'view'; target: 'link' | 'page' }
  | { kind: 'tools'; target: 'link' | 'image'; tool: ToolId | null }
  | { kind: 'panel' }
  | { kind: 'home' };

/** The links an item shows on: those whose address names one of these kinds, or any link. */
type Shows = readonly LinkLabel[] | 'any';

/** One menu item. A separator has no title and no action. */
export interface MenuEntry {
  id: string;
  title?: MessageKey;
  action: MenuAction | null;
  contexts: Contexts;
  /** Links and photos only: which addresses. Left out, every one. */
  shows?: Shows;
  /** Only on pages with these addresses. */
  pages?: string[];
}

/** A line before each group of tools (PDF, Convert, Photo), drawn only where tools show on both sides. */
function toolEntries(): MenuEntry[] {
  const entries: MenuEntry[] = [];
  const lastGroup = new Map<LinkLabel, ToolGroup>();
  let separators = 0;
  for (const tool of TOOLS) {
    const labels = LINK_LABELS.filter((label) => toolsForLabel(label).some((item) => item.id === tool.id));
    if (!labels.length) continue;
    const newGroup = labels.filter((label) => lastGroup.get(label) !== tool.group);
    if (newGroup.length) entries.push({ id: `separator-${++separators}`, action: null, contexts: ['link'], shows: newGroup });
    for (const label of labels) lastGroup.set(label, tool.group);
    entries.push({ id: `tool:${tool.id}`, title: tool.title, action: { kind: 'tools', target: 'link', tool: tool.id }, contexts: ['link'], shows: labels });
  }
  return entries;
}

/** The Docvue submenu, top to bottom. */
export function menuEntries(options: MenuOptions): MenuEntry[] {
  const { everywhere } = options;
  return [
    { id: 'open-link', title: 'menu_open_link', action: { kind: 'view', target: 'link' }, contexts: ['link'], shows: everywhere ? 'any' : LINK_LABELS },
    ...(everywhere ? [{ id: 'link-tools', title: 'menu_link_tools', action: { kind: 'tools', target: 'link', tool: null }, contexts: ['link'], shows: 'any' } satisfies MenuEntry] : []),
    ...toolEntries(),
    ...(everywhere ? [{ id: 'photo-tools', title: 'menu_photo_tools', action: { kind: 'tools', target: 'image', tool: null }, contexts: ['image'] } satisfies MenuEntry] : []),
    { id: 'open-page', title: 'menu_open_page', action: { kind: 'view', target: 'page' }, contexts: ['page'], pages: PDF_PAGES },
    ...(everywhere ? [{ id: 'open-panel', title: 'menu_open_docvue', action: { kind: 'panel' }, contexts: ELSEWHERE } satisfies MenuEntry] : []),
  ];
}

/** The right-click menu of Docvue's own toolbar button. */
const TOOLBAR: MenuEntry = { id: 'open-home', title: 'menu_open_docvue', action: { kind: 'home' }, contexts: ['action'] };

/** What a link or photo of this kind shows, top to bottom. `other` names no kind of file. */
export function linkMenuFor(link: LinkLabel | 'other', options: MenuOptions, context: 'link' | 'image' = 'link'): MenuEntry[] {
  return menuEntries(options).filter(
    (entry) => entry.contexts.includes(context) && (!entry.shows || entry.shows === 'any' || (link !== 'other' && entry.shows.includes(link))),
  );
}

/** Chrome match patterns for addresses ending in these kinds of file, with or without a query. */
export function linkPatterns(labels: readonly LinkLabel[]): string[] {
  return labels.flatMap((label) =>
    fileKind(label).extensions.flatMap((extension) => [
      `*://*/*.${extension}`,
      `*://*/*.${extension}?*`,
      `*://*/*.${extension.toUpperCase()}`,
      `file:///*.${extension}`,
    ]),
  );
}

function toChrome(entry: MenuEntry, title: (key: MessageKey) => string, parentId?: string): chrome.contextMenus.CreateProperties {
  const shared = {
    id: entry.id,
    contexts: entry.contexts,
    ...(parentId ? { parentId } : {}),
    ...(entry.shows && entry.shows !== 'any' ? { targetUrlPatterns: linkPatterns(entry.shows) } : {}),
    ...(entry.pages ? { documentUrlPatterns: entry.pages } : {}),
  };
  return entry.title ? { ...shared, title: title(entry.title) } : { ...shared, type: 'separator' };
}

/**
 * Every menu Docvue adds, ready for `chrome.contextMenus.create`. Items go under one "Docvue"
 * parent; an item that can show where the parent can't (the PDF page item, when Docvue is only on
 * document links) stays on its own.
 */
export function menuItems(title: (key: MessageKey) => string, options: MenuOptions): chrome.contextMenus.CreateProperties[] {
  const entries = menuEntries(options);
  const parent: MenuEntry = options.everywhere
    ? { id: PARENT, title: 'app_name', action: null, contexts: [...new Set(entries.flatMap((entry) => entry.contexts))] as Contexts }
    : { id: PARENT, title: 'app_name', action: null, contexts: ['link'], shows: LINK_LABELS };
  const underParent = (entry: MenuEntry) => entry.contexts.every((context) => parent.contexts.includes(context));
  return [
    toChrome(parent, title),
    ...entries.map((entry) => toChrome(entry, title, underParent(entry) ? PARENT : undefined)),
    toChrome(TOOLBAR, title),
  ];
}

const ACTIONS = new Map([...menuEntries({ everywhere: true }), TOOLBAR].map((entry) => [entry.id, entry.action]));

/** What a clicked item asks for. Null for the parent, separators and unknown ids. */
export function menuAction(menuItemId: string | number): MenuAction | null {
  return ACTIONS.get(String(menuItemId)) ?? null;
}
