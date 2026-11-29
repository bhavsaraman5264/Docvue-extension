import { h, replaceChildren } from '../../core/dom';
import { t } from '../../core/i18n';
import { iconButton } from '../../ui/components';
import type { PageChoice } from '../engine/pdfOps';
import { moveItem } from './inputs';

interface Tile {
  index: number;
  rotation: number;
}

/**
 * The Organize tool's page board: drag to reorder, or use the buttons to move, rotate and remove,
 * like the app's ToolPages. Removed pages simply leave the board.
 */
export class OrganizeGrid {
  readonly element: HTMLElement;
  private tiles: Tile[] = [];
  private readonly thumbs = new Map<number, { url: string; landscape: boolean }>();
  private dragFrom = -1;

  constructor(
    pageCount: number,
    private readonly onChange: () => void,
  ) {
    this.tiles = Array.from({ length: pageCount }, (_, index) => ({ index, rotation: 0 }));
    this.element = h('div', { class: 'page-board' });
    this.render();
  }

  setThumb(index: number, url: string, landscape: boolean): void {
    this.thumbs.set(index, { url, landscape });
    const image = this.element.querySelector(`img[data-page="${index}"]`) as HTMLImageElement | null;
    if (image) {
      image.src = url;
      image.classList.toggle('landscape', landscape);
    }
  }

  get choices(): PageChoice[] {
    return this.tiles.map((tile) => ({ index: tile.index, rotation: tile.rotation }));
  }

  private update(tiles: Tile[]): void {
    this.tiles = tiles;
    this.render();
    this.onChange();
  }

  private render(): void {
    replaceChildren(
      this.element,
      ...this.tiles.map((tile, position) => {
        const thumb = this.thumbs.get(tile.index);
        const image = h('img', {
          src: thumb?.url ?? '',
          alt: t('tool_page', tile.index + 1),
          class: thumb?.landscape ? 'landscape' : '',
          dataset: { page: String(tile.index) },
          style: `transform: rotate(${tile.rotation}deg)`,
          draggable: false,
        });
        const card = h(
          'div',
          {
            class: 'page-tile',
            draggable: true,
            on: {
              dragstart: (event) => {
                this.dragFrom = position;
                event.dataTransfer?.setData('text/plain', String(position));
                card.classList.add('dragging');
              },
              dragend: () => card.classList.remove('dragging'),
              dragover: (event) => {
                event.preventDefault();
                card.classList.add('drop-target');
              },
              dragleave: () => card.classList.remove('drop-target'),
              drop: (event) => {
                event.preventDefault();
                card.classList.remove('drop-target');
                if (this.dragFrom >= 0) this.update(moveItem(this.tiles, this.dragFrom, position));
                this.dragFrom = -1;
              },
            },
          },
          h('div', { class: 'page-image' }, image),
          h('div', { class: 'page-label' }, `${position + 1}`, tile.index !== position ? h('span', { class: 'was' }, ` (${t('tool_page', tile.index + 1)})`) : null),
          h(
            'div',
            { class: 'page-actions' },
            iconButton('chevron_left', t('action_move_back'), () => this.update(moveItem(this.tiles, position, position - 1)), { small: true }),
            iconButton('rotate_right', t('action_rotate_right'), () => this.update(this.tiles.map((item, at) => (at === position ? { ...item, rotation: (item.rotation + 90) % 360 } : item))), { small: true }),
            iconButton('delete', t('action_remove'), () => this.update(this.tiles.filter((_, at) => at !== position)), { small: true }),
            iconButton('chevron_right', t('action_move_ahead'), () => this.update(moveItem(this.tiles, position, position + 1)), { small: true }),
          ),
        );
        return card;
      }),
    );
  }

  destroy(): void {
    this.thumbs.forEach((thumb) => URL.revokeObjectURL(thumb.url));
  }
}
