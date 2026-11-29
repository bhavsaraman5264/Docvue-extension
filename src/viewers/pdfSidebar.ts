import { h, replaceChildren } from '../core/dom';
import { t } from '../core/i18n';
import { renderPageToCanvas, type PDFDocumentProxy } from '../pdf/pdfjs';

const THUMB_WIDTH = 120;

interface OutlineItem {
  title: string;
  dest: string | unknown[] | null;
  url?: string | null;
  items: OutlineItem[];
}

/** Page thumbnails and the table of contents. Thumbnails draw only when scrolled into view. */
export class PdfSidebar {
  readonly element: HTMLElement;
  private readonly thumbs: HTMLButtonElement[] = [];
  private readonly list: HTMLDivElement;
  private readonly outline: HTMLDivElement;
  private observer: IntersectionObserver | null = null;
  private built = false;
  private current = 1;
  isOpen = false;

  constructor(
    private readonly pdf: PDFDocumentProxy,
    private readonly goTo: (page: number) => void,
    private readonly goToDest?: (dest: string | unknown[]) => void,
  ) {
    this.list = h('div', { class: 'thumb-list' });
    this.outline = h('div', { class: 'outline-list', hidden: true });
    const pagesTab = h('button', { class: 'side-tab', type: 'button', attrs: { 'aria-selected': 'true' } }, t('sidebar_pages'));
    const contentsTab = h('button', { class: 'side-tab', type: 'button', attrs: { 'aria-selected': 'false' } }, t('sidebar_contents'));
    pagesTab.addEventListener('click', () => this.showTab(true, pagesTab, contentsTab));
    contentsTab.addEventListener('click', () => this.showTab(false, pagesTab, contentsTab));
    this.element = h('aside', { class: 'pdf-sidebar', hidden: true }, h('div', { class: 'side-tabs' }, pagesTab, contentsTab), this.list, this.outline);
  }

  toggle(): void {
    this.isOpen = !this.isOpen;
    this.element.hidden = !this.isOpen;
    if (this.isOpen && !this.built) this.build();
    if (this.isOpen) this.scrollToCurrent();
  }

  setCurrent(page: number): void {
    this.thumbs[this.current - 1]?.classList.remove('current');
    this.current = page;
    this.thumbs[page - 1]?.classList.add('current');
    if (this.isOpen) this.scrollToCurrent();
  }

  private scrollToCurrent(): void {
    this.thumbs[this.current - 1]?.scrollIntoView({ block: 'nearest' });
  }

  private showTab(pages: boolean, pagesTab: HTMLElement, contentsTab: HTMLElement): void {
    pagesTab.setAttribute('aria-selected', String(pages));
    contentsTab.setAttribute('aria-selected', String(!pages));
    this.list.hidden = !pages;
    this.outline.hidden = pages;
    if (!pages && !this.outline.dataset.loaded) void this.buildOutline();
  }

  private async build(): Promise<void> {
    this.built = true;
    const first = await this.pdf.getPage(1);
    const viewport = first.getViewport({ scale: 1 });
    const ratio = viewport.height / viewport.width;
    this.observer = new IntersectionObserver((entries) => entries.forEach((entry) => entry.isIntersecting && this.draw(entry.target as HTMLButtonElement)), {
      root: this.list,
      rootMargin: '300px 0px',
    });
    for (let page = 1; page <= this.pdf.numPages; page++) {
      const holder = h('div', { class: 'thumb-image', style: `width:${THUMB_WIDTH}px;height:${Math.round(THUMB_WIDTH * ratio)}px` });
      const thumb = h(
        'button',
        { class: `thumb${page === this.current ? ' current' : ''}`, type: 'button', dataset: { page: String(page) }, title: t('tool_page', page), on: { click: () => this.goTo(page) } },
        holder,
        h('span', { class: 'thumb-number' }, String(page)),
      );
      this.thumbs.push(thumb);
      this.list.append(thumb);
      this.observer.observe(thumb);
    }
    this.scrollToCurrent();
  }

  private async draw(thumb: HTMLButtonElement): Promise<void> {
    if (thumb.dataset.drawn) return;
    thumb.dataset.drawn = '1';
    this.observer?.unobserve(thumb);
    try {
      const canvas = await renderPageToCanvas(this.pdf, Number(thumb.dataset.page), { width: THUMB_WIDTH * Math.min(2, devicePixelRatio) });
      canvas.style.width = `${THUMB_WIDTH}px`;
      canvas.style.height = 'auto';
      const holder = thumb.querySelector('.thumb-image') as HTMLElement;
      holder.style.height = 'auto';
      replaceChildren(holder, canvas);
    } catch {
      // A page that fails to draw keeps its blank placeholder.
    }
  }

  private async buildOutline(): Promise<void> {
    this.outline.dataset.loaded = '1';
    const items = (await this.pdf.getOutline().catch(() => null)) as OutlineItem[] | null;
    if (!items?.length) {
      replaceChildren(this.outline, h('p', { class: 'side-empty' }, t('sidebar_no_contents')));
      return;
    }
    const tree = (list: OutlineItem[]): HTMLElement =>
      h(
        'ul',
        null,
        ...list.map((item) =>
          h(
            'li',
            null,
            h('button', { class: 'outline-item', type: 'button', on: { click: () => void this.open(item) } }, item.title || '—'),
            item.items?.length ? tree(item.items) : null,
          ),
        ),
      );
    replaceChildren(this.outline, tree(items));
  }

  private async open(item: OutlineItem): Promise<void> {
    if (item.url) {
      window.open(item.url, '_blank', 'noopener');
      return;
    }
    if (!item.dest) return;
    if (this.goToDest) {
      this.goToDest(item.dest);
      return;
    }
    const dest = typeof item.dest === 'string' ? await this.pdf.getDestination(item.dest) : item.dest;
    const ref = Array.isArray(dest) ? dest[0] : null;
    if (ref && typeof ref === 'object') {
      const index = await this.pdf.getPageIndex(ref as { num: number; gen: number });
      this.goTo(index + 1);
    } else if (typeof ref === 'number') {
      this.goTo(ref + 1);
    }
  }

  destroy(): void {
    this.observer?.disconnect();
  }
}
