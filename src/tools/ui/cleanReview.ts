import { h, replaceChildren } from '../../core/dom';
import { messageKeyOf } from '../../core/errors';
import { t } from '../../core/i18n';
import { log } from '../../core/log';
import { button, chipGroup, note, openDialog, progressBar, toast } from '../../ui/components';
import type { CleanSession } from '../convert/cleanScan';
import type { ToolResult } from '../engine/pdfOps';
import type { CleanedPage } from '../engine/scanClean';

/** The whole page as corners, in shares of the page. */
const WHOLE_PAGE = [0, 0, 1, 0, 1, 1, 0, 1];
const SVG = 'http://www.w3.org/2000/svg';
const HANDLE = 0.025;

type View = 'after' | 'before' | 'edges';

/**
 * The review after cleaning, like the app's CleanReview.kt: every page at a glance; tap one to see
 * the original, drag its corners, turn it or keep it as it was. The PDF is made only on "Make PDF".
 */
export function cleanReview(session: CleanSession, finish: (result: ToolResult) => void): HTMLElement {
  const urls: string[] = [];
  const urlOf = (bytes: Uint8Array) => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
    urls.push(url);
    return url;
  };
  const grid = h('div', { class: 'clean-grid' });
  const status = h('div');
  const render = () => {
    urls.splice(0).forEach((url) => URL.revokeObjectURL(url));
    replaceChildren(
      grid,
      ...session.pages.map((page, index) =>
        h(
          'button',
          { class: page.keep ? 'clean-tile kept' : 'clean-tile', type: 'button', on: { click: () => edit(index) } },
          h('img', { attrs: { src: urlOf(page.preview), alt: '' } }),
          h('span', { class: 'clean-tile-label' }, t('clean_page', index + 1), page.keep ? h('span', { class: 'clean-badge' }, t('clean_kept')) : null),
        ),
      ),
    );
  };

  /** Runs one change with a spinner, then redraws. */
  const busy = async (work: () => Promise<void>) => {
    const bar = progressBar();
    replaceChildren(status, h('div', { class: 'working card' }, h('div', { class: 'working-head' }, h('div', { class: 'spinner small' }), t('tool_working')), bar.element));
    try {
      await work();
    } catch (error) {
      log.error('tool', error);
      toast(t(messageKeyOf(error)));
    } finally {
      replaceChildren(status);
      render();
    }
  };

  const edit = (index: number) => {
    const page = session.pages[index];
    if (!page) return;
    openDialog((close) => editor(session, page, index, close, (work) => void busy(work)), { wide: true, onClose: render });
  };

  const make = button(t('tool_make_pdf'), () => {
    make.disabled = true;
    const bar = progressBar();
    replaceChildren(status, h('div', { class: 'working card' }, h('div', { class: 'working-head' }, h('div', { class: 'spinner small' }), t('tool_working')), bar.element));
    session
      .save((fraction) => bar.set(fraction))
      .then(finish)
      .catch((error: unknown) => {
        log.error('tool', error);
        toast(t(messageKeyOf(error)));
      })
      .finally(() => {
        make.disabled = false;
        replaceChildren(status);
      });
  }, { large: true, icon: 'check' });

  render();
  return h('div', { class: 'clean-review card' }, h('h2', null, t('clean_review_title')), h('p', { class: 'muted' }, t('clean_review_hint')), grid, status, h('div', { class: 'result-actions' }, make));
}

function editor(session: CleanSession, page: CleanedPage, index: number, close: () => void, busy: (work: () => Promise<void>) => void): HTMLElement {
  let view: View = 'after';
  let corners = [...(page.cut.corners ?? WHOLE_PAGE)];
  const area = h('div', { class: 'clean-editor-view' });
  const actions = h('div', { class: 'dialog-actions' });
  const urls: string[] = [];
  const show = async () => {
    urls.splice(0).forEach((url) => URL.revokeObjectURL(url));
    const original = view !== 'after' || page.keep;
    const blob = original ? await session.original(page.source) : new Blob([page.preview as BlobPart], { type: 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    urls.push(url);
    const img = h('img', { attrs: { src: url, alt: '' } });
    replaceChildren(area, view === 'edges' ? h('div', null, note(t('clean_edges_help')), cornerEditor(img, corners, (moved) => (corners = moved))) : img);
    replaceChildren(
      actions,
      ...(view === 'edges'
        ? [
            button(t('clean_whole_page'), () => {
              corners = [...WHOLE_PAGE];
              void show();
            }, { kind: 'text' }),
            button(t('clean_apply'), () => {
              const whole = corners.every((value, at) => Math.abs(value - WHOLE_PAGE[at]!) < 1e-3);
              close();
              busy(() => session.recut(index, { corners: whole ? null : corners, turn: page.cut.turn }));
            }),
          ]
        : [
            button(t('clean_turn'), () => {
              close();
              busy(() => session.turn(index));
            }, { kind: 'tonal', icon: 'rotate_right' }),
            button(t(page.keep ? 'clean_use_cleaned' : 'clean_keep_original'), () => {
              session.keep(index, !page.keep);
              close();
            }, { kind: 'text' }),
          ]),
      button(t('action_close'), close, { kind: 'text' }),
    );
  };
  void show();
  return h(
    'div',
    { class: 'clean-editor' },
    h('h2', null, t('clean_page', index + 1)),
    chipGroup<View>(['after', 'before', 'edges'], view, (value) => t(value === 'after' ? 'clean_after' : value === 'before' ? 'clean_before' : 'clean_edges_mode'), (value) => {
      view = value;
      void show();
    }),
    area,
    actions,
  );
}

/** The original page with four corner handles to drag onto the paper's corners. Corners are shares of the page. */
function cornerEditor(img: HTMLImageElement, start: number[], onChange: (corners: number[]) => void): HTMLElement {
  const corners = [...start];
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 1 1');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.classList.add('clean-corners');
  const outline = document.createElementNS(SVG, 'polygon');
  svg.append(outline);
  const handles = [0, 1, 2, 3].map(() => {
    const circle = document.createElementNS(SVG, 'ellipse');
    svg.append(circle);
    return circle;
  });
  const draw = () => {
    outline.setAttribute('points', [0, 1, 2, 3].map((k) => `${corners[k * 2]},${corners[k * 2 + 1]}`).join(' '));
    const box = svg.getBoundingClientRect();
    const ratio = box.height ? box.width / box.height : 1;
    handles.forEach((circle, k) => {
      circle.setAttribute('cx', String(corners[k * 2]));
      circle.setAttribute('cy', String(corners[k * 2 + 1]));
      circle.setAttribute('rx', String(HANDLE));
      circle.setAttribute('ry', String(HANDLE * ratio));
    });
  };
  let active = -1;
  const pointAt = (event: PointerEvent) => {
    const box = svg.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))] as const;
  };
  svg.addEventListener('pointerdown', (event) => {
    const [x, y] = pointAt(event);
    let best = Infinity;
    active = -1;
    for (let k = 0; k < 4; k++) {
      const distance = Math.hypot(corners[k * 2]! - x, corners[k * 2 + 1]! - y);
      if (distance < best && distance < 0.12) [best, active] = [distance, k];
    }
    if (active >= 0) svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', (event) => {
    if (active < 0) return;
    const [x, y] = pointAt(event);
    corners[active * 2] = x;
    corners[active * 2 + 1] = y;
    draw();
    onChange([...corners]);
  });
  const release = () => (active = -1);
  svg.addEventListener('pointerup', release);
  svg.addEventListener('pointercancel', release);
  img.addEventListener('load', draw);
  return h('div', { class: 'clean-corner-wrap' }, img, svg as unknown as HTMLElement);
}
