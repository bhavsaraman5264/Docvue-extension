import { h } from '../core/dom';
import { t } from '../core/i18n';
import { EMU, parsePptx, type Presentation, type SlideItem } from '../office/pptxParser';
import { CssZoom } from './cssZoom';
import { DomFind } from './domFind';
import type { DocumentView, ViewHost } from './types';

/** Slides are laid out at this width; zoom scales them. */
const SLIDE_WIDTH_PX = 960;

function percent(value: number, total: number): string {
  return `${((value / total) * 100).toFixed(4)}%`;
}

function itemElement(item: SlideItem, presentation: Presentation, urls: string[]): HTMLElement {
  const style = [
    `left:${percent(item.x, presentation.width)}`,
    `top:${percent(item.y, presentation.height)}`,
    `width:${percent(item.w, presentation.width)}`,
    `height:${percent(item.h, presentation.height)}`,
  ];
  // Points to px at the fixed slide width.
  const pxPerPoint = SLIDE_WIDTH_PX / (presentation.width / EMU.perPoint);
  if (item.kind === 'image') {
    const url = URL.createObjectURL(item.blob);
    urls.push(url);
    if (item.rotation) style.push(`transform:rotate(${item.rotation}deg)`);
    return h('img', { class: 'slide-item slide-image', src: url, alt: '', style: style.join(';'), loading: 'lazy' });
  }
  if (item.kind === 'table') {
    return h(
      'div',
      { class: 'slide-item slide-table', style: style.join(';') },
      h('table', null, h('tbody', null, ...item.rows.map((row) => h('tr', null, ...row.map((cell) => h('td', null, cell)))))),
    );
  }
  if (item.fill) style.push(`background:${item.fill}`);
  if (item.rotation) style.push(`transform:rotate(${item.rotation}deg)`);
  style.push(`justify-content:${item.anchor === 'middle' ? 'center' : item.anchor === 'bottom' ? 'flex-end' : 'flex-start'}`);
  return h(
    'div',
    { class: 'slide-item slide-text', style: style.join(';') },
    ...item.paragraphs.map((paragraph) =>
      h(
        'p',
        { style: `text-align:${paragraph.align};${paragraph.level ? `margin-left:${paragraph.level * 1.2}em;` : ''}` },
        paragraph.bullet ? h('span', { class: 'marker' }, '•') : null,
        ...paragraph.runs.map((run) =>
          run.text === '\n'
            ? h('br')
            : h(
                'span',
                {
                  style: [
                    `font-size:${((run.size ?? 18) * pxPerPoint).toFixed(1)}px`,
                    run.bold ? 'font-weight:700' : '',
                    run.italic ? 'font-style:italic' : '',
                    run.underline ? 'text-decoration:underline' : '',
                    run.color ? `color:${run.color}` : '',
                  ]
                    .filter(Boolean)
                    .join(';'),
                },
                run.text,
              ),
        ),
      ),
    ),
  );
}

export async function createPptxView(bytes: Uint8Array, host: ViewHost): Promise<DocumentView> {
  const presentation = await parsePptx(bytes);
  const urls: string[] = [];
  const ratio = presentation.height / presentation.width;
  const slides = presentation.slides.map((slide, index) =>
    h(
      'section',
      { class: 'slide', dataset: { slide: String(index + 1) }, style: `width:${SLIDE_WIDTH_PX}px;height:${Math.round(SLIDE_WIDTH_PX * ratio)}px;background:${slide.background}` },
      ...slide.items.map((item) => itemElement(item, presentation, urls)),
      h('span', { class: 'slide-number' }, t('slide_number', index + 1)),
    ),
  );
  const deck = h('div', { class: 'slide-deck' }, ...slides);
  const scroller = h('div', { class: 'doc-scroller', tabIndex: 0 }, deck);
  const zoom = new CssZoom(scroller, deck, () => SLIDE_WIDTH_PX, host.onZoomChange);
  let current = 1;
  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (!visible) return;
      current = Number((visible.target as HTMLElement).dataset.slide);
      host.onPageChange(current, slides.length);
    },
    { root: scroller, threshold: [0.25, 0.5, 0.75] },
  );
  slides.forEach((slide) => observer.observe(slide));

  return {
    element: scroller,
    note: t('note_slides'),
    zoom,
    find: new DomFind(() => deck),
    pages: {
      count: () => slides.length,
      current: () => current,
      goTo: (page) => slides[Math.min(slides.length, Math.max(1, page)) - 1]?.scrollIntoView({ block: 'start' }),
    },
    mounted: () => {
      zoom.initial();
      host.onPageChange(1, slides.length);
      scroller.focus({ preventScroll: true });
    },
    print: async () => window.print(),
    destroy: () => {
      observer.disconnect();
      zoom.destroy();
      urls.forEach((url) => URL.revokeObjectURL(url));
    },
  };
}
