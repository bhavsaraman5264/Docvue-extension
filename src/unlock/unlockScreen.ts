import { h, replaceChildren } from '../core/dom';
import { t, type MessageKey } from '../core/i18n';
import { button, chipGroup, note, passwordField, textField } from '../ui/components';
import { icon } from '../ui/icons';
import { EMPTY_DETAILS, fieldsFor, guessDocKind, passwordCandidates, type DocKind, type UnlockDetails } from './passwordRules';

const KIND_LABELS: Record<DocKind, MessageKey> = {
  aadhaar: 'kind_aadhaar',
  'income-tax': 'kind_income_tax',
  form16: 'kind_form16',
  form26as: 'kind_26as',
  bank: 'kind_bank',
  other: 'kind_other',
};

const FIELD_LABELS: Record<keyof UnlockDetails, { label: MessageKey; inputMode?: string; maxLength?: number }> = {
  name: { label: 'unlock_name' },
  birthYear: { label: 'unlock_year', inputMode: 'numeric', maxLength: 4 },
  birthDate: { label: 'unlock_dob', inputMode: 'numeric', maxLength: 10 },
  pan: { label: 'unlock_pan', maxLength: 10 },
  mobile: { label: 'unlock_mobile', inputMode: 'tel', maxLength: 13 },
};

export interface UnlockOptions {
  fileName: string;
  /** Smart unlock from the user's details. Only for PDFs: the formats are for Indian PDF documents. */
  smart: boolean;
  /** Returns true when the password opened the file. */
  tryPassword: (password: string) => Promise<boolean>;
  /** The first attempt already failed with a typed password. */
  wrongAtStart?: boolean;
}

/**
 * The password screen, like the app's UnlockScreen: pick the document kind, type your details,
 * and Docvue tries the official formats; the plain password box is always there too.
 */
export function unlockScreen(options: UnlockOptions): HTMLElement {
  let kind = guessDocKind(options.fileName);
  const details: UnlockDetails = { ...EMPTY_DETAILS };
  const status = h('div');
  const smartFields = h('div', { class: 'field-row' });
  const smartPart = h('div', { class: 'unlock-smart' });

  const setStatus = (message: MessageKey | null) => {
    replaceChildren(status, message ? note(t(message), 'error') : null);
  };

  const busy = (on: boolean, ...buttons: HTMLButtonElement[]) => buttons.forEach((item) => (item.disabled = on));

  const password = passwordField(t('password_label'));
  const openButton = button(t('action_open_with_password'), () => void submitPassword(), { icon: 'lock_open' });
  const trySmart = button(t('unlock_try'), () => void submitDetails(), { kind: 'tonal' });

  async function submitPassword(): Promise<void> {
    if (!password.input.value) {
      password.input.focus();
      return;
    }
    busy(true, openButton, trySmart);
    setStatus(null);
    const ok = await options.tryPassword(password.input.value);
    busy(false, openButton, trySmart);
    if (!ok) {
      setStatus('error_wrong_password');
      password.input.select();
    }
  }

  async function submitDetails(): Promise<void> {
    const candidates = passwordCandidates(kind, details);
    if (candidates.length === 0) {
      (smartFields.querySelector('input') as HTMLInputElement | null)?.focus();
      return;
    }
    busy(true, openButton, trySmart);
    setStatus(null);
    for (const candidate of candidates) {
      if (await options.tryPassword(candidate)) return;
    }
    busy(false, openButton, trySmart);
    setStatus('unlock_details_failed');
  }

  password.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') void submitPassword();
  });

  const renderFields = () => {
    const names = fieldsFor(kind);
    replaceChildren(
      smartFields,
      ...names.map((name) => {
        const spec = FIELD_LABELS[name];
        const field = textField(t(spec.label), { value: details[name], inputMode: spec.inputMode, maxLength: spec.maxLength });
        field.input.addEventListener('input', () => (details[name] = field.input.value));
        field.input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') void submitDetails();
        });
        if (name === 'pan') field.input.style.textTransform = 'uppercase';
        return field.element;
      }),
    );
    trySmart.hidden = names.length === 0;
    smartFields.hidden = names.length === 0;
    const bankNote = smartPart.querySelector('.bank-note');
    if (bankNote) bankNote.toggleAttribute('hidden', kind !== 'bank');
  };

  if (options.smart) {
    replaceChildren(
      smartPart,
      h('h3', null, t('unlock_smart_title')),
      h('p', { class: 'muted' }, t('unlock_smart_hint')),
      chipGroup<DocKind>(['aadhaar', 'income-tax', 'form16', 'form26as', 'bank', 'other'], kind, (value) => t(KIND_LABELS[value]), (value) => {
        kind = value;
        renderFields();
      }),
      smartFields,
      h('div', { class: 'bank-note' }, note(t('unlock_bank_note'), 'warn')),
      h('div', null, trySmart),
      h('div', { class: 'divider' }, h('span', null, t('unlock_or'))),
    );
    renderFields();
  }

  if (options.wrongAtStart) setStatus('error_wrong_password');

  const card = h(
    'div',
    { class: 'unlock-card card' },
    h('div', { class: 'unlock-head' }, h('div', { class: 'state-icon' }, icon('lock', 32)), h('h2', null, t('password_title')), h('p', { class: 'muted' }, t('password_hint'))),
    status,
    options.smart ? smartPart : null,
    password.element,
    h('div', { class: 'dialog-actions' }, openButton),
  );
  queueMicrotask(() => (options.smart && fieldsFor(kind).length ? (smartFields.querySelector('input') as HTMLInputElement | null) : password.input)?.focus());
  return h('div', { class: 'unlock-screen' }, card);
}
