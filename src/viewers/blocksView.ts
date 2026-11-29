import { h, type Child } from '../core/dom';
import type { DocBlock, Run } from '../core/docBlocks';
import { t } from '../core/i18n';
import { FontZoom } from './fontZoom';
import { DomFind } from './domFind';
import type { DocumentView, ViewHost } from './types';

function runElement(run: Run): Child {
  if (!run.bold && !run.italic && !run.underline && !run.size && !run.color) return run.text;
  const style = [
    run.bold ? 'font-weight:700' : '',
    run.italic ? 'font-style:italic' : '',
    run.underline ? 'text-decoration:underline' : '',
    run.size ? `font-size:${(run.size / 11).toFixed(2)}em` : '',
    run.color ? `color:${run.color}` : '',
  ]
    .filter(Boolean)
    .join(';');
  return h('span', { style }, run.text);
}

function runs(list: Run[]): Child[] {
  return list.map(runElement);
}

/** Draws the simple document model as readable HTML, for old Word and PowerPoint files. */
export function renderBlocks(blocks: DocBlock[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  let skipped = false;
  for (const block of blocks) {
    switch (block.kind) {
      case 'paragraph': {
        const tag = block.heading > 0 ? (`h${Math.min(6, block.heading + 1)}` as 'h2') : 'p';
        const element = h(tag, { class: 'block-p', style: `${block.align ? `text-align:${block.align};` : ''}${block.level ? `margin-left:${block.level * 1.5}em;` : ''}` });
        if (block.marker) element.append(h('span', { class: 'marker' }, block.marker));
        element.append(...runs(block.runs).map((child) => (child instanceof Node ? child : document.createTextNode(String(child)))));
        out.push(element);
        break;
      }
      case 'table':
        out.push(
          h(
            'div',
            { class: 'block-table-wrap' },
            h('table', { class: 'block-table' }, h('tbody', null, ...block.rows.map((row) => h('tr', null, ...row.map((cell) => h('td', null, ...runs(cell))))))),
          ),
        );
        break;
      case 'image': {
        const url = URL.createObjectURL(new Blob([block.bytes as BlobPart], { type: block.mime }));
        out.push(h('img', { class: 'block-image', src: url, alt: '' }));
        break;
      }
      case 'pageBreak':
        out.push(h('hr', { class: 'block-break' }));
        break;
      case 'slide':
        out.push(h('div', { class: 'block-slide' }, t('slide_number', block.number)));
        break;
      case 'skipped':
        skipped = true;
        break;
    }
  }
  if (skipped) out.push(h('p', { class: 'block-skipped' }, t('note_skipped')));
  return out;
}

export function createBlocksView(blocks: DocBlock[], host: ViewHost, noteText: string): DocumentView {
  const paper = h('article', { class: 'reading-paper' }, ...renderBlocks(blocks));
  const scroller = h('div', { class: 'doc-scroller', tabIndex: 0 }, paper);
  const zoom = new FontZoom(scroller, paper, host.onZoomChange);
  return {
    element: scroller,
    note: noteText,
    zoom,
    find: new DomFind(() => paper),
    mounted: () => scroller.focus({ preventScroll: true }),
    destroy: () => paper.querySelectorAll('img').forEach((img) => URL.revokeObjectURL(img.src)),
  };
}
