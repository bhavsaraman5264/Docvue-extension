import type { FindResult, FindTarget } from './types';

const ALL = 'docsy-find';
const CURRENT = 'docsy-find-current';
/** Enough for any real search; stops a one-letter query from building a million ranges. */
const MAX_MATCHES = 5000;

/**
 * Find for documents drawn as HTML (Word, slides, text). Uses the CSS Custom Highlight API, so
 * the page's DOM is never changed and selection keeps working.
 */
export class DomFind implements FindTarget {
  private ranges: Range[] = [];
  private index = 0;

  constructor(private readonly root: () => HTMLElement | null) {}

  find(query: string, direction: 'new' | 'next' | 'previous'): FindResult {
    if (direction === 'new' || this.ranges.length === 0) {
      this.ranges = this.collect(query);
      this.index = 0;
    } else if (direction === 'next') {
      this.index = (this.index + 1) % this.ranges.length;
    } else {
      this.index = (this.index - 1 + this.ranges.length) % this.ranges.length;
    }
    this.paint();
    return { current: this.ranges.length ? this.index + 1 : 0, total: this.ranges.length };
  }

  clear(): void {
    this.ranges = [];
    CSS.highlights?.delete(ALL);
    CSS.highlights?.delete(CURRENT);
  }

  private collect(query: string): Range[] {
    const root = this.root();
    const needle = query.toLocaleLowerCase();
    if (!root || !needle) return [];
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && ranges.length < MAX_MATCHES; node = walker.nextNode()) {
      const text = (node.nodeValue ?? '').toLocaleLowerCase();
      for (let at = text.indexOf(needle); at >= 0 && ranges.length < MAX_MATCHES; at = text.indexOf(needle, at + needle.length)) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        ranges.push(range);
      }
    }
    return ranges;
  }

  private paint(): void {
    if (!CSS.highlights) return;
    CSS.highlights.set(ALL, new Highlight(...this.ranges));
    const current = this.ranges[this.index];
    if (!current) {
      CSS.highlights.delete(CURRENT);
      return;
    }
    CSS.highlights.set(CURRENT, new Highlight(current));
    const element = current.startContainer.parentElement;
    element?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
}
