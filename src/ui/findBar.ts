import { debounce, h } from '../core/dom';
import { t } from '../core/i18n';
import type { FindResult, FindTarget } from '../viewers/types';
import { iconButton } from './components';

/** The find bar, like the app's FindBar: type, see "3 of 12", step with Enter or arrows. */
export class FindBar {
  readonly element: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly count: HTMLSpanElement;
  private target: FindTarget | null = null;
  private query = '';
  private searchId = 0;

  constructor() {
    this.input = h('input', {
      class: 'input find-input',
      type: 'search',
      placeholder: t('search_placeholder'),
      attrs: { 'aria-label': t('action_search') },
    });
    this.count = h('span', { class: 'find-count', attrs: { 'aria-live': 'polite' } });
    const run = debounce(() => void this.search('new'), 220);
    this.input.addEventListener('input', run);
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.search(event.shiftKey ? 'previous' : this.input.value === this.query ? 'next' : 'new');
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
    this.element = h(
      'div',
      { class: 'find-bar', hidden: true, attrs: { role: 'search' } },
      this.input,
      this.count,
      iconButton('arrow_up', t('action_previous'), () => void this.search('previous')),
      iconButton('arrow_down', t('action_next'), () => void this.search('next')),
      iconButton('close', t('action_close'), () => this.close()),
    );
  }

  attach(target: FindTarget | null): void {
    this.target = target;
    if (!target) this.close();
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  open(): void {
    if (!this.target) return;
    this.element.hidden = false;
    const selection = window.getSelection()?.toString().trim();
    if (selection && selection.length < 80 && !selection.includes('\n')) this.input.value = selection;
    this.input.focus();
    this.input.select();
    if (this.input.value) void this.search('new');
  }

  close(): void {
    this.element.hidden = true;
    this.query = '';
    this.count.textContent = '';
    this.target?.clear();
  }

  private async search(direction: 'new' | 'next' | 'previous'): Promise<void> {
    if (!this.target) return;
    const query = this.input.value.trim();
    if (!query) {
      this.query = '';
      this.count.textContent = '';
      this.target.clear();
      return;
    }
    const id = ++this.searchId;
    const fresh = direction === 'new' || query !== this.query;
    this.query = query;
    const result: FindResult = await this.target.find(query, fresh ? 'new' : direction);
    if (id !== this.searchId) return;
    this.count.textContent = result.total === 0 ? t('search_none') : t('search_count', Math.max(1, result.current), result.total);
    this.count.classList.toggle('none', result.total === 0);
  }
}
