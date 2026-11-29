import { h, type Child } from '../core/dom';
import { t } from '../core/i18n';
import { icon, type IconName } from './icons';

export type ButtonKind = 'filled' | 'tonal' | 'outlined' | 'text';

export function button(
  label: string,
  onClick: (event: MouseEvent) => void,
  options: { kind?: ButtonKind; icon?: IconName; large?: boolean; block?: boolean; disabled?: boolean; type?: 'button' | 'submit' } = {},
): HTMLButtonElement {
  const classes = ['btn', `btn-${options.kind ?? 'filled'}`];
  if (options.large) classes.push('btn-large');
  if (options.block) classes.push('btn-block');
  return h(
    'button',
    { class: classes.join(' '), type: options.type ?? 'button', disabled: options.disabled ?? false, on: { click: onClick } },
    options.icon ? icon(options.icon, 20) : null,
    label,
  );
}

export function iconButton(
  name: IconName,
  label: string,
  onClick: (event: MouseEvent) => void,
  options: { small?: boolean; pressed?: boolean; className?: string } = {},
): HTMLButtonElement {
  const button = h(
    'button',
    {
      class: ['icon-btn', options.small ? 'small' : '', options.className ?? ''].join(' ').trim(),
      type: 'button',
      title: label,
      attrs: { 'aria-label': label, 'aria-pressed': options.pressed === undefined ? undefined : String(options.pressed) },
      on: { click: onClick },
    },
    icon(name, options.small ? 18 : 22),
  );
  return button;
}

export function setPressed(button: HTMLElement, pressed: boolean): void {
  button.setAttribute('aria-pressed', String(pressed));
}

/** Single-choice chips, like the app's ChoiceChips. */
export function chipGroup<T>(options: T[], selected: T, label: (value: T) => string, onSelect: (value: T) => void): HTMLDivElement {
  const group = h('div', { class: 'chips', attrs: { role: 'radiogroup' } });
  const chips = options.map((value) =>
    h(
      'button',
      {
        class: 'chip',
        type: 'button',
        attrs: { 'aria-pressed': String(value === selected), role: 'radio', 'aria-checked': String(value === selected) },
        on: {
          click: () => {
            chips.forEach((chip, index) => {
              const on = options[index] === value;
              chip.setAttribute('aria-pressed', String(on));
              chip.setAttribute('aria-checked', String(on));
            });
            onSelect(value);
          },
        },
      },
      label(value),
    ),
  );
  group.append(...chips);
  return group;
}

export function stateView(options: { icon: IconName; title: string; body?: string; actions?: Child[] }): HTMLDivElement {
  return h(
    'div',
    { class: 'state' },
    h('div', { class: 'state-icon' }, icon(options.icon, 36)),
    h('h2', null, options.title),
    options.body ? h('p', null, options.body) : null,
    options.actions?.length ? h('div', { class: 'actions' }, ...options.actions) : null,
  );
}

export function loadingView(text = t('loading')): HTMLDivElement {
  return h('div', { class: 'state' }, h('div', { class: 'spinner' }), h('p', null, text));
}

export function note(text: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info'): HTMLDivElement {
  const iconName: IconName = tone === 'error' ? 'error' : tone === 'success' ? 'check' : 'info';
  return h('div', { class: `note ${tone === 'info' ? '' : tone}`.trim(), attrs: { role: tone === 'error' ? 'alert' : 'status' } }, icon(iconName, 20), h('span', null, text));
}

export function progressBar(): { element: HTMLDivElement; set: (fraction: number | null) => void } {
  const fill = h('div');
  const element = h('div', { class: 'progress indeterminate', attrs: { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100 } }, fill);
  return {
    element,
    set: (fraction) => {
      element.classList.toggle('indeterminate', fraction === null);
      if (fraction !== null) {
        const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
        fill.style.width = `${percent}%`;
        element.setAttribute('aria-valuenow', String(percent));
      } else {
        fill.style.width = '';
      }
    },
  };
}

export function switchSetting(title: string, hint: string | null, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const input = h('input', { type: 'checkbox', class: 'switch', checked, on: { change: () => onChange(input.checked) } });
  return h('label', { class: 'setting' }, h('span', { class: 'text' }, title, hint ? h('span', { class: 'hint' }, hint) : null), input);
}

export function textField(label: string, options: { value?: string; type?: string; inputMode?: string; placeholder?: string; autocomplete?: string; maxLength?: number } = {}): {
  element: HTMLDivElement;
  input: HTMLInputElement;
} {
  const id = `f-${Math.random().toString(36).slice(2, 9)}`;
  const input = h('input', {
    id,
    class: 'input',
    type: options.type ?? 'text',
    value: options.value ?? '',
    placeholder: options.placeholder ?? '',
    autocomplete: options.autocomplete ?? 'off',
    attrs: { inputmode: options.inputMode, maxlength: options.maxLength, spellcheck: 'false' },
  });
  return { element: h('div', { class: 'field' }, h('label', { htmlFor: id }, label), input), input };
}

/** Password box with Show/Hide, like the app's PasswordOption. Never autocompleted or saved. */
export function passwordField(label: string): { element: HTMLDivElement; input: HTMLInputElement } {
  const id = `p-${Math.random().toString(36).slice(2, 9)}`;
  const input = h('input', { id, class: 'input', type: 'password', autocomplete: 'new-password', attrs: { spellcheck: 'false' } });
  const toggle = h(
    'button',
    {
      class: 'btn btn-text',
      type: 'button',
      on: {
        click: () => {
          const shown = input.type === 'text';
          input.type = shown ? 'password' : 'text';
          toggle.textContent = shown ? t('action_show') : t('action_hide');
        },
      },
    },
    t('action_show'),
  );
  return {
    element: h('div', { class: 'field' }, h('label', { htmlFor: id }, label), h('div', { class: 'input-with-action' }, input, toggle)),
    input,
  };
}

/* ---------- Toast ---------- */

let toastHost: HTMLDivElement | null = null;

export function toast(message: string, duration = 3200): void {
  if (!toastHost) {
    toastHost = h('div', { class: 'toast-host', attrs: { 'aria-live': 'polite' } });
    document.body.appendChild(toastHost);
  }
  const item = h('div', { class: 'toast' }, message);
  toastHost.appendChild(item);
  setTimeout(() => item.remove(), duration);
}

/* ---------- Dialog ---------- */

export interface DialogHandle {
  element: HTMLDialogElement;
  close: () => void;
}

/** A modal dialog. Closes on Escape and on a click outside. */
export function openDialog(build: (close: () => void) => Child, options: { onClose?: () => void; wide?: boolean } = {}): DialogHandle {
  const element = h('dialog', { class: 'dialog' });
  if (options.wide) element.style.width = 'min(760px, calc(100vw - 32px))';
  const close = () => {
    if (element.open) element.close();
  };
  element.addEventListener('close', () => {
    element.remove();
    options.onClose?.();
  });
  element.addEventListener('mousedown', (event) => {
    if (event.target === element) close();
  });
  element.append(h('div', { class: 'dialog-body' }, build(close)));
  document.body.appendChild(element);
  element.showModal();
  return { element, close };
}

export function confirmDialog(message: string, confirmLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    openDialog(
      (close) => [
        h('p', { style: 'margin:0' }, message),
        h(
          'div',
          { class: 'dialog-actions' },
          button(t('action_cancel'), close, { kind: 'text' }),
          button(confirmLabel, () => {
            answer = true;
            close();
          }),
        ),
      ],
      { onClose: () => resolve(answer) },
    );
  });
}

/* ---------- Menu ---------- */

export type MenuEntry =
  | { label: string; icon?: IconName; onSelect: () => void; checked?: boolean; disabled?: boolean }
  | { separator: true }
  | { heading: string };

let openMenu: (() => void) | null = null;

/** A popup menu under (or above) the anchor. Arrow keys move, Escape closes. */
export function showMenu(anchor: HTMLElement, entries: MenuEntry[]): void {
  openMenu?.();
  const menu = h('div', { class: 'menu', attrs: { role: 'menu' } });
  const items: HTMLButtonElement[] = [];
  for (const entry of entries) {
    if ('separator' in entry) {
      menu.append(h('div', { class: 'menu-sep', attrs: { role: 'separator' } }));
    } else if ('heading' in entry) {
      menu.append(h('div', { class: 'menu-label' }, entry.heading));
    } else {
      const item = h(
        'button',
        {
          class: 'menu-item',
          type: 'button',
          disabled: entry.disabled ?? false,
          attrs: {
            role: entry.checked === undefined ? 'menuitem' : 'menuitemradio',
            'aria-checked': entry.checked === undefined ? undefined : String(entry.checked),
          },
          on: {
            click: () => {
              close();
              entry.onSelect();
            },
          },
        },
        entry.icon ? icon(entry.icon, 20) : null,
        h('span', null, entry.label),
      );
      items.push(item);
      menu.append(item);
    }
  }
  document.body.appendChild(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
  const below = rect.bottom + 4 + height <= window.innerHeight;
  menu.style.left = `${left}px`;
  menu.style.top = `${below ? rect.bottom + 4 : Math.max(8, rect.top - height - 4)}px`;
  menu.style.maxHeight = `${window.innerHeight - 16}px`;
  menu.style.overflowY = 'auto';

  const onKey = (event: KeyboardEvent) => {
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      close();
      anchor.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length]?.focus();
    }
  };
  const onDown = (event: Event) => {
    if (!menu.contains(event.target as Node)) close();
  };
  function close() {
    menu.remove();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    openMenu = null;
  }
  openMenu = close;
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onDown, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  items.find((item) => !item.disabled)?.focus();
}
