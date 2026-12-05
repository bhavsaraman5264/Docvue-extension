import { describe, expect, it } from 'vitest';
import { LINK_LABELS, linkMenuFor, linkPatterns, menuAction, menuEntries, menuItems, type LinkLabel, type MenuEntry, type MenuOptions } from '../src/background/menus';
import { AppError } from '../src/core/errors';
import { checkLinkHead, linkedName, looksLikeWebPage, nameFromDisposition } from '../src/core/linkFile';
import { isRequestFor, PANEL_REQUEST_LIFETIME_MS, type PanelRequest } from '../src/core/panelRequest';
import { TOOLS, toolsForLabel, toolTakes } from '../src/tools/registry';

const everywhere: MenuOptions = { everywhere: true };
const documentLinks: MenuOptions = { everywhere: false };

/** An entry as a short name: "open", "tools…", "photo…", "|" for a line, or the tool id. */
function short(entry: MenuEntry): string {
  const action = entry.action;
  if (!action) return '|';
  if (action.kind === 'view') return action.target === 'link' ? 'open' : 'open page';
  if (action.kind === 'tools') return action.tool ?? (action.target === 'image' ? 'photo…' : 'tools…');
  return action.kind;
}

/** What a link (or photo) shows, as short names. */
function shown(link: LinkLabel | 'other', options = everywhere, context: 'link' | 'image' = 'link'): string[] {
  return linkMenuFor(link, options, context).map(short);
}

const bytes = (text: string) => new TextEncoder().encode(text);
const PDF_HEAD = bytes('%PDF-1.7\n%âãÏÓ\n1 0 obj');
const EXE_HEAD = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

function errorKey(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof AppError ? error.key : 'not an AppError';
  }
}

describe('right-click menu on links', () => {
  it('shows every PDF tool on a PDF link, in Tools tab order, with a line between groups', () => {
    const pdfTools = toolsForLabel('PDF');
    const groups = pdfTools.map((tool) => tool.group).filter((group, index, all) => all.indexOf(group) === index);
    for (const options of [everywhere, documentLinks]) {
      const items = shown('PDF', options);
      expect(items.filter((item) => item !== 'open' && item !== 'tools…' && item !== '|')).toEqual(pdfTools.map((tool) => tool.id));
      expect(items.filter((item) => item === '|')).toHaveLength(groups.length);
    }
    expect(shown('PDF').slice(0, 4)).toEqual(['open', 'tools…', '|', 'compress']);
    expect(shown('PDF', documentLinks).slice(0, 3)).toEqual(['open', '|', 'compress']);
  });

  it('shows only the tools that take each kind of link', () => {
    expect(shown('DOC')).toEqual(['open', 'tools…', '|', 'word-to-pdf']);
    expect(shown('TXT')).toEqual(['open', 'tools…', '|', 'text-to-pdf']);
    expect(shown('CSV', documentLinks)).toEqual(['open', '|', 'text-to-pdf']);
    expect(shown('JPG', documentLinks)).toEqual(['open', '|', 'photos', 'shrink-photo']);
    expect(shown('XLS', documentLinks)).toEqual(['open']);
    expect(shown('PPT', documentLinks)).toEqual(['open']);
  });

  it('offers to open and check any other link, unless turned off', () => {
    expect(shown('other')).toEqual(['open', 'tools…']);
    expect(shown('other', documentLinks)).toEqual([]);
  });

  it('offers the photo tools on any photo, unless turned off', () => {
    expect(shown('other', everywhere, 'image')).toEqual(['photo…']);
    expect(shown('other', documentLinks, 'image')).toEqual([]);
  });

  it('never draws two lines in a row or a line at the end', () => {
    for (const options of [everywhere, documentLinks]) {
      for (const link of [...LINK_LABELS, 'other'] as const) {
        const items = shown(link, options);
        expect(items.at(-1)).not.toBe('|');
        items.forEach((item, index) => expect(item === '|' && items[index + 1] === '|').toBe(false));
      }
    }
  });

  it('leaves out the camera scan and the two-sided card', () => {
    const ids = menuEntries(everywhere).map((entry) => entry.id);
    expect(ids).not.toContain('tool:scan');
    expect(ids).not.toContain('tool:id-card');
  });

  it('gives every item a title and an action, and lines neither', () => {
    for (const entry of menuEntries(everywhere)) expect(Boolean(entry.title)).toBe(Boolean(entry.action));
  });
});

describe('right-click menu everywhere else', () => {
  const items = menuItems((key) => key, everywhere);
  const item = (id: string) => items.find((each) => each.id === id)!;

  it('puts Docvue in every right-click menu: links, photos, the page, selected text, video', () => {
    expect(item('docvue').contexts).toEqual(expect.arrayContaining(['link', 'image', 'page', 'frame', 'selection', 'editable', 'video', 'audio']));
    expect(item('docvue').contexts).not.toContain('action');
    expect(item('docvue').targetUrlPatterns).toBeUndefined();
  });

  it('opens the side panel from anywhere that is not a link or a photo', () => {
    expect(item('open-panel').contexts).toEqual(['page', 'frame', 'selection', 'editable', 'video', 'audio']);
    expect(menuAction('open-panel')).toEqual({ kind: 'panel' });
  });

  it('keeps everything under the one Docvue item, and the toolbar menu apart', () => {
    for (const each of items) {
      if (each.id === 'docvue') continue;
      expect(each.parentId).toBe(each.id === 'open-home' ? undefined : 'docvue');
    }
    expect(item('open-home').contexts).toEqual(['action']);
  });

  it('shows the PDF page item on its own when Docvue is only on document links', () => {
    const some = menuItems((key) => key, documentLinks);
    expect(some.find((each) => each.id === 'docvue')!.contexts).toEqual(['link']);
    expect(some.find((each) => each.id === 'docvue')!.targetUrlPatterns).toEqual(linkPatterns(LINK_LABELS));
    expect(some.find((each) => each.id === 'open-page')!.parentId).toBeUndefined();
    for (const id of ['link-tools', 'photo-tools', 'open-panel']) expect(some.find((each) => each.id === id)).toBeUndefined();
  });

  it('keeps tools to their own kind of link, inside the parent', () => {
    for (const options of [everywhere, documentLinks]) {
      const all = menuItems((key) => key, options);
      const parent = all.find((each) => each.id === 'docvue')!;
      for (const each of all.filter((child) => child.parentId === 'docvue')) {
        if (parent.targetUrlPatterns) for (const pattern of each.targetUrlPatterns ?? []) expect(parent.targetUrlPatterns).toContain(pattern);
      }
      expect(all.find((each) => each.id === 'tool:compress')!.targetUrlPatterns).toEqual(linkPatterns(['PDF']));
      expect(all.find((each) => each.id === 'tool:word-to-pdf')!.targetUrlPatterns).toEqual(linkPatterns(['DOC']));
      expect(new Set(all.map((each) => each.id)).size).toBe(all.length);
    }
  });

  it('matches addresses with a query and in capitals', () => {
    expect(linkPatterns(['PDF'])).toEqual(['*://*/*.pdf', '*://*/*.pdf?*', '*://*/*.PDF', 'file:///*.pdf']);
  });

  it('turns clicked ids back into actions', () => {
    expect(menuAction('open-link')).toEqual({ kind: 'view', target: 'link' });
    expect(menuAction('open-page')).toEqual({ kind: 'view', target: 'page' });
    expect(menuAction('link-tools')).toEqual({ kind: 'tools', target: 'link', tool: null });
    expect(menuAction('photo-tools')).toEqual({ kind: 'tools', target: 'image', tool: null });
    expect(menuAction('open-home')).toEqual({ kind: 'home' });
    for (const tool of TOOLS.filter((each) => each.forOneFile)) expect(menuAction(`tool:${tool.id}`)).toEqual({ kind: 'tools', target: 'link', tool: tool.id });
    for (const id of ['docvue', 'separator-1', 'tool:scan', 'tool:nope', 7]) expect(menuAction(id)).toBeNull();
  });

  it('knows which tools take which files', () => {
    expect(toolTakes('compress', 'PDF')).toBe(true);
    expect(toolTakes('word-to-pdf', 'DOC')).toBe(true);
    expect(toolTakes('text-to-pdf', 'CSV')).toBe(true);
    expect(toolTakes('compress', 'DOC')).toBe(false);
    expect(toolTakes('compress', 'FILE')).toBe(false);
  });
});

describe('a file downloaded from a link', () => {
  it('reads the name the server gives', () => {
    expect(nameFromDisposition('attachment; filename="Report 2024.pdf"')).toBe('Report 2024.pdf');
    expect(nameFromDisposition('attachment; filename=report.pdf')).toBe('report.pdf');
    expect(nameFromDisposition("attachment; filename*=UTF-8''%E0%A4%AB%E0%A4%BE%E0%A4%87%E0%A4%B2.pdf")).toBe('फाइल.pdf');
    expect(nameFromDisposition(`attachment; filename="plain.pdf"; filename*=UTF-8''real%20name.pdf`)).toBe('real name.pdf');
    expect(nameFromDisposition('attachment; filename="say \\"hi\\".pdf"')).toBe('say "hi".pdf');
    expect(nameFromDisposition('attachment; filename="..\\\\..\\\\x.pdf"')).toBe('x.pdf');
    expect(nameFromDisposition('attachment; filename="../../x.pdf"')).toBe('x.pdf');
    expect(nameFromDisposition('inline')).toBe('');
    expect(nameFromDisposition(null)).toBe('');
  });

  it('gives a name the right ending when the address had none or a wrong one', () => {
    expect(linkedName('download', 'pdf')).toBe('download.pdf');
    expect(linkedName('view.php', 'pdf')).toBe('view.pdf');
    expect(linkedName('', 'docx')).toBe('document.docx');
    expect(linkedName('report.pdf', 'pdf')).toBe('report.pdf');
    expect(linkedName('notes.md', 'text')).toBe('notes.md');
    expect(linkedName('page', 'text')).toBe('page.txt');
    expect(linkedName('photo', 'image')).toBe('photo.jpg');
    expect(linkedName('logo.png', 'image')).toBe('logo.png');
    expect(linkedName('', 'zip')).toBe('document');
  });

  it('keeps real files, trusting bytes over the server', () => {
    expect(checkLinkHead(PDF_HEAD, 'download', 'application/octet-stream')).toBe('pdf');
    expect(checkLinkHead(PDF_HEAD, 'download', 'text/html')).toBe('pdf');
    expect(checkLinkHead(bytes('name,city\nAsha,Pune\n'), 'list.csv', 'text/csv')).toBe('csv');
    expect(checkLinkHead(bytes('Just some notes'), 'notes', 'text/plain')).toBe('text');
  });

  it('stops at a web page, an empty file or a program', () => {
    expect(errorKey(() => checkLinkHead(bytes('<!DOCTYPE html><html>Sign in</html>'), 'file.pdf', 'text/html; charset=utf-8'))).toBe('link_not_file');
    expect(errorKey(() => checkLinkHead(bytes('﻿  <html><body>Login</body></html>'), 'file.pdf', 'text/plain'))).toBe('link_not_file');
    expect(errorKey(() => checkLinkHead(bytes('Some text'), 'notes', 'application/xhtml+xml'))).toBe('link_not_file');
    expect(errorKey(() => checkLinkHead(new Uint8Array(), 'file.pdf', 'application/pdf'))).toBe('error_empty');
    expect(errorKey(() => checkLinkHead(EXE_HEAD, 'setup', 'application/octet-stream'))).toBe('error_unsupported');
  });

  it('tells a web page by its start even without the right type', () => {
    expect(looksLikeWebPage(bytes('  <!doctype HTML>'), '')).toBe(true);
    expect(looksLikeWebPage(bytes('Hello <html> later'), 'text/plain')).toBe(false);
  });
});

describe('handing a file to the side panel', () => {
  const now = 1_000_000;
  const request: PanelRequest = { id: 'r1', tool: 'compress', url: 'https://x.com/a.pdf', windowId: 3, at: now - 500 };

  it('takes a fresh request for its own window, with or without a tool', () => {
    expect(isRequestFor(request, 3, now)).toBe(true);
    expect(isRequestFor({ ...request, tool: null }, 3, now)).toBe(true);
  });

  it('ignores other windows, stale requests and broken ones', () => {
    expect(isRequestFor(request, 4, now)).toBe(false);
    expect(isRequestFor({ ...request, at: now - PANEL_REQUEST_LIFETIME_MS }, 3, now)).toBe(false);
    expect(isRequestFor({ ...request, at: now + 1 }, 3, now)).toBe(false);
    expect(isRequestFor({ ...request, tool: 'nope' }, 3, now)).toBe(false);
    expect(isRequestFor({ ...request, tool: undefined }, 3, now)).toBe(false);
    expect(isRequestFor({ ...request, url: undefined }, 3, now)).toBe(false);
    expect(isRequestFor(undefined, 3, now)).toBe(false);
    expect(isRequestFor('compress', 3, now)).toBe(false);
  });
});
