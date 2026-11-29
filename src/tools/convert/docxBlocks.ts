import JSZip from 'jszip';
import type { Align, DocBlock, ParagraphBlock, Run } from '../../core/docBlocks';

/**
 * Reads a .docx into the shared document model for Word to PDF: paragraphs with bold, italic,
 * underline, size and colour, headings, lists, tables, pictures and page breaks. Text boxes,
 * charts and shapes are reported as skipped, like the app's DocxParser.
 */
const EMU_PER_POINT = 12700;

function kids(element: Element | null | undefined, name?: string): Element[] {
  if (!element) return [];
  return [...element.children].filter((child) => !name || child.localName === name);
}

function kid(element: Element | null | undefined, name: string): Element | null {
  return kids(element, name)[0] ?? null;
}

function val(element: Element | null | undefined): string | null {
  if (!element) return null;
  for (const attribute of [...element.attributes]) if (attribute.localName === 'val') return attribute.value;
  return null;
}

function attrNamed(element: Element | null | undefined, local: string): string | null {
  if (!element) return null;
  for (const attribute of [...element.attributes]) if (attribute.localName === local) return attribute.value;
  return null;
}

/** w:b with no value, or val true/1/on, means bold. */
function flag(element: Element | null): boolean {
  if (!element) return false;
  const value = val(element);
  return value === null || !['0', 'false', 'off', 'none'].includes(value);
}

interface Context {
  zip: JSZip;
  rels: Map<string, string>;
  headingOf: Map<string, number>;
  numbering: Map<string, string>;
  counters: Map<string, number>;
  skipped: boolean;
}

async function readXml(zip: JSZip, path: string): Promise<Document | null> {
  const file = zip.file(path);
  return file ? new DOMParser().parseFromString(await file.async('text'), 'application/xml') : null;
}

/** Style id to heading level, from styles.xml names like "heading 1" and "Title". */
function headingStyles(styles: Document | null): Map<string, number> {
  const map = new Map<string, number>();
  for (const style of styles ? [...styles.getElementsByTagNameNS('*', 'style')] : []) {
    const id = attrNamed(style, 'styleId');
    const name = val(kid(style, 'name'))?.toLowerCase() ?? '';
    const match = name.match(/^heading\s*(\d)$/);
    if (id && match) map.set(id, Number(match[1]));
    else if (id && name === 'title') map.set(id, 1);
    else if (id && name === 'subtitle') map.set(id, 2);
  }
  return map;
}

/** Word's own style ids, for files that have no styles part. */
function builtInHeading(styleId: string): number {
  const match = styleId.match(/^heading\s*(\d)$/i);
  if (match) return Number(match[1]);
  if (/^title$/i.test(styleId)) return 1;
  if (/^subtitle$/i.test(styleId)) return 2;
  return 0;
}

/** numId:level to number format ("decimal", "bullet", ...). */
function numberingFormats(numbering: Document | null): Map<string, string> {
  const formats = new Map<string, string>();
  if (!numbering) return formats;
  const abstract = new Map<string, Element>();
  for (const item of numbering.getElementsByTagNameNS('*', 'abstractNum')) abstract.set(attrNamed(item, 'abstractNumId') ?? '', item);
  for (const num of numbering.getElementsByTagNameNS('*', 'num')) {
    const id = attrNamed(num, 'numId');
    const target = abstract.get(val(kid(num, 'abstractNumId')) ?? '');
    if (!id || !target) continue;
    for (const level of kids(target, 'lvl')) formats.set(`${id}:${attrNamed(level, 'ilvl')}`, val(kid(level, 'numFmt')) ?? 'bullet');
  }
  return formats;
}

function runStyle(props: Element | null): Omit<Run, 'text'> {
  const size = val(kid(props, 'sz'));
  const color = val(kid(props, 'color'));
  const underline = val(kid(props, 'u'));
  return {
    bold: flag(kid(props, 'b')),
    italic: flag(kid(props, 'i')),
    underline: !!kid(props, 'u') && underline !== 'none',
    size: size ? Number(size) / 2 : undefined,
    color: color && color !== 'auto' ? `#${color}` : undefined,
  };
}

async function imageBlock(drawing: Element, context: Context): Promise<DocBlock | null> {
  const blip = drawing.getElementsByTagNameNS('*', 'blip')[0];
  const target = context.rels.get(attrNamed(blip, 'embed') ?? '');
  const file = target ? context.zip.file(target) : null;
  if (!file) return null;
  const extent = drawing.getElementsByTagNameNS('*', 'extent')[0];
  const lower = target!.toLowerCase();
  const mime = lower.endsWith('.png') ? 'image/png' : lower.endsWith('.jpg') || lower.endsWith('.jpeg') ? 'image/jpeg' : lower.endsWith('.gif') ? 'image/gif' : lower.endsWith('.bmp') ? 'image/bmp' : '';
  if (!mime) return null;
  return {
    kind: 'image',
    bytes: await file.async('uint8array'),
    mime,
    width: extent ? Number(attrNamed(extent, 'cx')) / EMU_PER_POINT : undefined,
    height: extent ? Number(attrNamed(extent, 'cy')) / EMU_PER_POINT : undefined,
  };
}

/** Collects the runs of a paragraph; pictures and page breaks become separate blocks after it. */
async function paragraphRuns(paragraph: Element, context: Context, after: DocBlock[]): Promise<Run[]> {
  const runs: Run[] = [];
  const visit = async (node: Element) => {
    for (const child of kids(node)) {
      switch (child.localName) {
        case 'r': {
          const style = runStyle(kid(child, 'rPr'));
          for (const part of kids(child)) {
            if (part.localName === 't') runs.push({ ...style, text: part.textContent ?? '' });
            else if (part.localName === 'tab') runs.push({ ...style, text: '    ' });
            else if (part.localName === 'br') {
              if (attrNamed(part, 'type') === 'page') after.push({ kind: 'pageBreak' });
              else runs.push({ text: '\n' });
            } else if (part.localName === 'drawing' || part.localName === 'pict') {
              const image = part.localName === 'drawing' ? await imageBlock(part, context) : null;
              if (image) after.push(image);
              else context.skipped = true;
            } else if (part.localName === 'sym') {
              runs.push({ ...style, text: '•' });
            }
          }
          break;
        }
        case 'hyperlink':
        case 'smartTag':
        case 'ins':
        case 'fldSimple':
          await visit(child);
          break;
        case 'sdt':
          await visit(kid(child, 'sdtContent') ?? child);
          break;
      }
    }
  };
  await visit(paragraph);
  return runs;
}

async function readParagraph(paragraph: Element, context: Context): Promise<DocBlock[]> {
  const props = kid(paragraph, 'pPr');
  const styleId = val(kid(props, 'pStyle')) ?? '';
  const heading = Math.min(6, context.headingOf.get(styleId) ?? builtInHeading(styleId));
  const jc = val(kid(props, 'jc'));
  const align: Align = jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : jc === 'both' ? 'justify' : 'left';
  const numPr = kid(props, 'numPr');
  const after: DocBlock[] = [];
  const runs = await paragraphRuns(paragraph, context, after);
  const block: ParagraphBlock = { kind: 'paragraph', runs, heading, align };
  if (numPr) {
    const numId = val(kid(numPr, 'numId')) ?? '';
    const level = Number(val(kid(numPr, 'ilvl')) ?? 0);
    const format = context.numbering.get(`${numId}:${level}`) ?? 'bullet';
    block.level = level;
    if (format === 'bullet' || format === 'none') {
      block.marker = level % 2 === 0 ? '•' : '◦';
    } else {
      const key = `${numId}:${level}`;
      const count = (context.counters.get(key) ?? 0) + 1;
      context.counters.set(key, count);
      // Deeper levels restart when a higher level moves on.
      for (const other of [...context.counters.keys()]) if (other.startsWith(`${numId}:`) && Number(other.split(':')[1]) > level) context.counters.delete(other);
      block.marker = format === 'lowerLetter' ? `${String.fromCharCode(96 + ((count - 1) % 26) + 1)}.` : format === 'upperLetter' ? `${String.fromCharCode(64 + ((count - 1) % 26) + 1)}.` : `${count}.`;
    }
  }
  if (heading > 0) block.runs = runs.map((run) => ({ ...run, bold: true }));
  const hasText = runs.some((run) => run.text.trim());
  const blocks: DocBlock[] = [];
  if (hasText || !after.length) blocks.push(hasText ? block : { ...block, runs: [{ text: ' ' }], spaceAfter: 2 });
  if (props && kid(props, 'pageBreakBefore')) blocks.unshift({ kind: 'pageBreak' });
  return [...blocks, ...after];
}

async function readTable(table: Element, context: Context): Promise<DocBlock> {
  const rows: Run[][][] = [];
  for (const row of kids(table, 'tr')) {
    const cells: Run[][] = [];
    for (const cell of kids(row, 'tc')) {
      const runs: Run[] = [];
      for (const paragraph of kids(cell, 'p')) {
        if (runs.length) runs.push({ text: '\n' });
        runs.push(...(await paragraphRuns(paragraph, context, [])));
      }
      cells.push(runs);
    }
    rows.push(cells);
  }
  return { kind: 'table', rows };
}

export async function docxToBlocks(bytes: Uint8Array): Promise<DocBlock[]> {
  const zip = await JSZip.loadAsync(bytes);
  const document = await readXml(zip, 'word/document.xml');
  if (!document) throw new Error('not a docx');
  const relsDoc = await readXml(zip, 'word/_rels/document.xml.rels');
  const rels = new Map<string, string>();
  for (const rel of relsDoc ? [...relsDoc.getElementsByTagNameNS('*', 'Relationship')] : []) {
    const target = rel.getAttribute('Target') ?? '';
    rels.set(rel.getAttribute('Id') ?? '', target.startsWith('/') ? target.slice(1) : `word/${target}`);
  }
  const context: Context = {
    zip,
    rels,
    headingOf: headingStyles(await readXml(zip, 'word/styles.xml')),
    numbering: numberingFormats(await readXml(zip, 'word/numbering.xml')),
    counters: new Map(),
    skipped: false,
  };
  const body = document.getElementsByTagNameNS('*', 'body')[0];
  const blocks: DocBlock[] = [];
  const walk = async (parent: Element | undefined) => {
    for (const child of kids(parent)) {
      if (child.localName === 'p') blocks.push(...(await readParagraph(child, context)));
      else if (child.localName === 'tbl') blocks.push(await readTable(child, context));
      else if (child.localName === 'sdt') await walk(kid(child, 'sdtContent') ?? undefined);
    }
  };
  await walk(body);
  if (context.skipped) blocks.push({ kind: 'skipped' });
  return blocks;
}
