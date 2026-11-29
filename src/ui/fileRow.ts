import { h } from '../core/dom';
import { formatBytes, formatWhen } from '../core/format';
import { t } from '../core/i18n';
import type { RecentFile } from '../core/recentsLogic';
import { iconButton, showMenu, type MenuEntry } from './components';

export interface FileRowActions {
  open: (file: RecentFile) => void;
  toggleFavorite?: (file: RecentFile) => void;
  menu?: (file: RecentFile) => MenuEntry[];
}

/** One row of the recent or favorites list: colored type badge, name, size and time, star. */
export function fileRow(file: RecentFile, actions: FileRowActions): HTMLDivElement {
  const details = [file.size > 0 ? formatBytes(file.size) : '', formatWhen(file.openedAt), file.source === 'url' && file.url ? hostOf(file.url) : '']
    .filter(Boolean)
    .join(' · ');
  const row = h(
    'div',
    {
      class: 'file-row',
      tabIndex: 0,
      attrs: { role: 'button', 'aria-label': `${t('action_open')} ${file.name}` },
      on: {
        click: () => actions.open(file),
        keydown: (event) => {
          if (event.key === 'Enter' && event.target === row) actions.open(file);
        },
      },
    },
    h('span', { class: 'badge', dataset: { type: file.label } }, file.label),
    h('div', { class: 'meta' }, h('div', { class: 'name', title: file.name }, file.name), h('div', { class: 'sub' }, details)),
  );
  const buttons = h('div', { class: 'row-actions' });
  if (actions.toggleFavorite) {
    const star = iconButton(file.favorite ? 'star' : 'star_border', t(file.favorite ? 'action_unfavorite' : 'action_favorite'), (event) => {
      event.stopPropagation();
      actions.toggleFavorite?.(file);
    }, { pressed: file.favorite, className: 'star' });
    buttons.append(star);
  }
  if (actions.menu) {
    const more = iconButton('more_vert', t('action_more'), (event) => {
      event.stopPropagation();
      showMenu(more, actions.menu?.(file) ?? []);
    });
    buttons.append(more);
  }
  row.append(buttons);
  return row;
}

function hostOf(url: string): string {
  try {
    return url.startsWith('file:') ? '' : new URL(url).hostname;
  } catch {
    return '';
  }
}
