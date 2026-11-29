import JSZip from 'jszip';
import type { Align, Run } from '../core/docBlocks';

/**
 * PowerPoint (.pptx): slide text boxes, pictures and simple tables at their real positions.
 * Charts, SmartArt and effects are skipped (the view says "Text and images only").
 */
export interface SlideParagraph {
  runs: Run[];
  align: Align;
  level: number;
  bullet: boolean;
}

export type SlideItem =
  | { kind: 'text'; x: number; y: number; w: number; h: number; paragraphs: SlideParagraph[]; anchor: 'top' | 'middle' | 'bottom'; fill?: string; rotation: number }
  | { kind: 'image'; x: number; y: number; w: number; h: number; blob: Blob; rotation: number }
  | { kind: 'table'; x: number; y: number; w: number; h: number; rows: string[][] };

export interface Slide {
  background: string;
  items: SlideItem[];
  skipped: boolean;
}

export interface Presentation {
  width: number;
  height: number;
  slides: Slide[];
}

const EMU_PER_POINT = 12700;
const DEFAULT_WIDTH = 9144000;
const DEFAULT_HEIGHT = 6858000;

const xmlParser = () => new DOMParser();

function parseXml(text: string): Document {
  return xmlParser().parseFromString(text, 'application/xml');
}

function children(element: Element | null | undefined, name: string): Element[] {
  if (!element) return [];
  return [...element.children].filter((child) => child.localName === name);
}

function child(element: Element | null | undefined, name: string): Element | null {
  return children(element, name)[0] ?? null;
}

function descendant(element: Element | Document | null | undefined, name: string): Element | null {
  if (!element) return null;
  return (element.getElementsByTagNameNS('*', name)[0] as Element | undefined) ?? null;
}

function path(element: Element | null | undefined, ...names: string[]): Element | null {
  let current: Element | null | undefined = element;
  for (const name of names) current = child(current, name);
  return current ?? null;
}

function attr(element: Element | null | undefined, name: string): string | null {
  if (!element) return null;
  return element.getAttribute(name) ?? element.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', name.replace(/^r:/, ''));
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

async function readRels(zip: JSZip, partPath: string): Promise<Map<string, string>> {
  const slash = partPath.lastIndexOf('/');
  const relsPath = `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
  const file = zip.file(relsPath);
  const map = new Map<string, string>();
  if (!file) return map;
  const doc = parseXml(await file.async('text'));
  for (const rel of doc.getElementsByTagNameNS('*', 'Relationship')) {
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (id && target && rel.getAttribute('TargetMode') !== 'External') map.set(id, resolvePath(partPath, target));
  }
  return map;
}

type Theme = Map<string, string>;

function readThemeColors(doc: Document | null): Theme {
  const theme: Theme = new Map([
    ['tx1', '#000000'],
    ['bg1', '#FFFFFF'],
    ['tx2', '#44546A'],
    ['bg2', '#E7E6E6'],
  ]);
  const scheme = descendant(doc, 'clrScheme');
  for (const color of scheme ? [...scheme.children] : []) {
    const srgb = child(color, 'srgbClr')?.getAttribute('val') ?? child(color, 'sysClr')?.getAttribute('lastClr');
    if (srgb) theme.set(color.localName, `#${srgb}`);
  }
  for (const [alias, real] of [['tx1', 'dk1'], ['bg1', 'lt1'], ['tx2', 'dk2'], ['bg2', 'lt2']]) {
    const value = theme.get(real!);
    if (value) theme.set(alias!, value);
  }
  return theme;
}

function colorOf(fill: Element | null, theme: Theme): string | undefined {
  if (!fill) return undefined;
  const srgb = child(fill, 'srgbClr')?.getAttribute('val');
  if (srgb) return `#${srgb}`;
  const scheme = child(fill, 'schemeClr')?.getAttribute('val');
  if (scheme) return theme.get(scheme);
  const sys = child(fill, 'sysClr')?.getAttribute('lastClr');
  return sys ? `#${sys}` : undefined;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

function boxOf(xfrm: Element | null): Box | null {
  const off = child(xfrm, 'off');
  const ext = child(xfrm, 'ext');
  if (!off || !ext) return null;
  return {
    x: Number(off.getAttribute('x') ?? 0),
    y: Number(off.getAttribute('y') ?? 0),
    w: Number(ext.getAttribute('cx') ?? 0),
    h: Number(ext.getAttribute('cy') ?? 0),
    rotation: Number(xfrm?.getAttribute('rot') ?? 0) / 60000,
  };
}

interface Placeholder {
  type: string;
  idx: string;
}

function placeholderOf(shape: Element): Placeholder | null {
  const ph = descendant(path(shape, 'nvSpPr', 'nvPr') ?? path(shape, 'nvPicPr', 'nvPr'), 'ph');
  if (!ph) return null;
  return { type: ph.getAttribute('type') ?? 'body', idx: ph.getAttribute('idx') ?? '' };
}

/** Positions of placeholders on a layout or master, by type and by index. */
function placeholderBoxes(doc: Document | null): Map<string, Box> {
  const boxes = new Map<string, Box>();
  if (!doc) return boxes;
  for (const shape of doc.getElementsByTagNameNS('*', 'sp')) {
    const ph = placeholderOf(shape);
    const box = boxOf(path(shape, 'spPr', 'xfrm'));
    if (!ph || !box) continue;
    if (ph.idx) boxes.set(`idx:${ph.idx}`, box);
    if (!boxes.has(`type:${ph.type}`)) boxes.set(`type:${ph.type}`, box);
  }
  return boxes;
}

function defaultSize(ph: Placeholder | null): number {
  if (!ph) return 18;
  if (ph.type === 'title' || ph.type === 'ctrTitle') return 40;
  if (ph.type === 'subTitle') return 24;
  return 20;
}

function readParagraphs(body: Element | null, theme: Theme, fallbackSize: number): SlideParagraph[] {
  return children(body, 'p').map((p) => {
    const props = child(p, 'pPr');
    const algn = props?.getAttribute('algn');
    const align: Align = algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'just' ? 'justify' : 'left';
    const runs: Run[] = [];
    for (const node of [...p.children]) {
      if (node.localName === 'br') {
        runs.push({ text: '\n' });
        continue;
      }
      if (node.localName !== 'r' && node.localName !== 'fld') continue;
      const runProps = child(node, 'rPr');
      const size = runProps?.getAttribute('sz');
      runs.push({
        text: child(node, 't')?.textContent ?? '',
        bold: runProps?.getAttribute('b') === '1',
        italic: runProps?.getAttribute('i') === '1',
        underline: !!runProps?.getAttribute('u') && runProps.getAttribute('u') !== 'none',
        size: size ? Number(size) / 100 : fallbackSize,
        color: colorOf(child(runProps, 'solidFill'), theme),
      });
    }
    const bullet = !!child(props, 'buChar') || !!child(props, 'buAutoNum');
    return { runs, align, level: Number(props?.getAttribute('lvl') ?? 0), bullet };
  });
}

function readBackground(doc: Document | null, theme: Theme): string | undefined {
  const bg = descendant(doc, 'bg');
  if (!bg) return undefined;
  return colorOf(descendant(bg, 'solidFill'), theme);
}

export async function parsePptx(bytes: Uint8Array): Promise<Presentation> {
  const zip = await JSZip.loadAsync(bytes);
  const presentationPath = 'ppt/presentation.xml';
  const presentationFile = zip.file(presentationPath);
  if (!presentationFile) throw new Error('no presentation');
  const presentation = parseXml(await presentationFile.async('text'));
  const size = descendant(presentation, 'sldSz');
  const width = Number(size?.getAttribute('cx') ?? DEFAULT_WIDTH);
  const height = Number(size?.getAttribute('cy') ?? DEFAULT_HEIGHT);
  const rels = await readRels(zip, presentationPath);

  const themePath = [...rels.values()].find((target) => target.includes('theme/'));
  const themeFile = themePath ? zip.file(themePath) : null;
  const theme = readThemeColors(themeFile ? parseXml(await themeFile.async('text')) : null);

  const slidePaths = [...presentation.getElementsByTagNameNS('*', 'sldId')]
    .map((slide) => rels.get(attr(slide, 'r:id') ?? ''))
    .filter((target): target is string => !!target);

  const docCache = new Map<string, Document | null>();
  const loadDoc = async (partPath: string | undefined): Promise<Document | null> => {
    if (!partPath) return null;
    if (!docCache.has(partPath)) {
      const file = zip.file(partPath);
      docCache.set(partPath, file ? parseXml(await file.async('text')) : null);
    }
    return docCache.get(partPath) ?? null;
  };

  const slides: Slide[] = [];
  for (const slidePath of slidePaths) {
    const doc = await loadDoc(slidePath);
    if (!doc) continue;
    const slideRels = await readRels(zip, slidePath);
    const layoutPath = [...slideRels.values()].find((target) => target.includes('slideLayouts/'));
    const layout = await loadDoc(layoutPath);
    const masterPath = layoutPath ? [...(await readRels(zip, layoutPath)).values()].find((target) => target.includes('slideMasters/')) : undefined;
    const master = await loadDoc(masterPath);
    const layoutBoxes = placeholderBoxes(layout);
    const masterBoxes = placeholderBoxes(master);
    const findBox = (ph: Placeholder | null): Box | null => {
      if (!ph) return null;
      const keys = [`idx:${ph.idx}`, `type:${ph.type}`];
      for (const map of [layoutBoxes, masterBoxes]) for (const key of keys) if (map.has(key)) return map.get(key)!;
      return null;
    };

    const slide: Slide = {
      background: readBackground(doc, theme) ?? readBackground(layout, theme) ?? readBackground(master, theme) ?? '#FFFFFF',
      items: [],
      skipped: false,
    };
    // Shapes with no position anywhere (no xfrm, no layout) are stacked like a simple slide:
    // the title on top, other text below it.
    let flowY = height * 0.24;
    const fallbackBox = (ph: Placeholder | null, paragraphs: number): Box => {
      if (ph && (ph.type === 'title' || ph.type === 'ctrTitle')) {
        return { x: width * 0.06, y: ph.type === 'ctrTitle' ? height * 0.35 : height * 0.05, w: width * 0.88, h: height * 0.16, rotation: 0 };
      }
      const box = { x: width * 0.08, y: flowY, w: width * 0.84, h: Math.max(height * 0.08, paragraphs * height * 0.075), rotation: 0 };
      flowY = Math.min(height * 0.92, flowY + box.h + height * 0.02);
      return box;
    };
    const tree = descendant(doc, 'spTree');
    const walk = async (parent: Element | null, offset: { dx: number; dy: number; sx: number; sy: number }) => {
      for (const node of parent ? [...parent.children] : []) {
        const place = (box: Box): Box => ({ ...box, x: box.x * offset.sx + offset.dx, y: box.y * offset.sy + offset.dy, w: box.w * offset.sx, h: box.h * offset.sy });
        if (node.localName === 'sp') {
          const ph = placeholderOf(node);
          const body = child(node, 'txBody');
          const paragraphs = readParagraphs(body, theme, defaultSize(ph));
          const box = boxOf(path(node, 'spPr', 'xfrm')) ?? findBox(ph) ?? fallbackBox(ph, paragraphs.length);
          const hasText = paragraphs.some((p) => p.runs.some((run) => run.text.trim()));
          const fill = colorOf(path(node, 'spPr', 'solidFill'), theme);
          if (!hasText && !fill) continue;
          const anchorValue = child(body, 'bodyPr')?.getAttribute('anchor');
          const anchor = anchorValue === 'ctr' ? 'middle' : anchorValue === 'b' ? 'bottom' : ph?.type === 'ctrTitle' || ph?.type === 'title' ? 'middle' : 'top';
          slide.items.push({ kind: 'text', ...place(box), paragraphs: hasText ? paragraphs : [], anchor, fill });
        } else if (node.localName === 'pic') {
          const box = boxOf(path(node, 'spPr', 'xfrm')) ?? findBox(placeholderOf(node));
          const embed = attr(descendant(node, 'blip'), 'r:embed');
          const target = embed ? slideRels.get(embed) : undefined;
          const file = target ? zip.file(target) : null;
          if (!box || !file) {
            slide.skipped = true;
            continue;
          }
          const mime = target!.toLowerCase().endsWith('.png') ? 'image/png' : target!.toLowerCase().endsWith('.gif') ? 'image/gif' : 'image/jpeg';
          if (/\.(emf|wmf|tiff?)$/i.test(target!)) {
            slide.skipped = true;
            continue;
          }
          slide.items.push({ kind: 'image', ...place(box), blob: new Blob([(await file.async('uint8array')) as BlobPart], { type: mime }) });
        } else if (node.localName === 'grpSp') {
          const xfrm = path(node, 'grpSpPr', 'xfrm');
          const box = boxOf(xfrm);
          const childOff = child(xfrm, 'chOff');
          const childExt = child(xfrm, 'chExt');
          if (box && childOff && childExt) {
            const cw = Number(childExt.getAttribute('cx')) || box.w;
            const ch = Number(childExt.getAttribute('cy')) || box.h;
            const sx = (box.w / cw) * offset.sx;
            const sy = (box.h / ch) * offset.sy;
            await walk(node, {
              sx,
              sy,
              dx: offset.dx + box.x * offset.sx - Number(childOff.getAttribute('x')) * sx,
              dy: offset.dy + box.y * offset.sy - Number(childOff.getAttribute('y')) * sy,
            });
          } else {
            await walk(node, offset);
          }
        } else if (node.localName === 'graphicFrame') {
          const table = descendant(node, 'tbl');
          const box = boxOf(child(node, 'xfrm'));
          if (table && box) {
            const rows = children(table, 'tr').map((tr) => children(tr, 'tc').map((tc) => [...tc.getElementsByTagNameNS('*', 't')].map((t) => t.textContent).join(' ')));
            slide.items.push({ kind: 'table', ...place(box), rows });
          } else {
            slide.skipped = true;
          }
        }
      }
    };
    await walk(tree, { dx: 0, dy: 0, sx: 1, sy: 1 });
    slides.push(slide);
  }
  return { width, height, slides };
}

export const EMU = { perPoint: EMU_PER_POINT };
