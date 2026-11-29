import { en, type MessageKey } from './en';
import { hi } from './hi';

export type { MessageKey };
export type Language = 'en' | 'hi';

const tables: Record<Language, Record<MessageKey, string>> = { en, hi };
let active: Language = 'en';

/** `system` follows Chrome's UI language. Only Hindi and English are translated. */
export function resolveLanguage(choice: 'system' | Language): Language {
  if (choice !== 'system') return choice;
  const ui = typeof navigator === 'undefined' ? 'en' : navigator.language;
  return ui.toLowerCase().startsWith('hi') ? 'hi' : 'en';
}

export function setLanguage(language: Language): void {
  active = language;
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export function currentLanguage(): Language {
  return active;
}

/** Translated text with {0}, {1} placeholders filled in order. */
export function t(key: MessageKey, ...args: Array<string | number>): string {
  const template = tables[active][key] ?? en[key];
  if (args.length === 0) return template;
  return template.replace(/\{(\d+)\}/g, (_, index: string) => String(args[Number(index)] ?? ''));
}

/** Numbers with Indian grouping, e.g. 1,00,000 rows. */
export function formatNumber(value: number): string {
  return value.toLocaleString(active === 'hi' ? 'hi-IN' : 'en-IN');
}
