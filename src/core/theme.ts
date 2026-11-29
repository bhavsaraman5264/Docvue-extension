import type { ThemeMode } from './settings';

const darkQuery = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-color-scheme: dark)');
let mode: ThemeMode = 'light';

function apply(): void {
  const dark = mode === 'dark' || (mode === 'system' && darkQuery?.matches === true);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/** Sets `data-theme` on <html>. In `system` mode it follows the OS live. */
export function applyTheme(next: ThemeMode): void {
  mode = next;
  apply();
}

darkQuery?.addEventListener('change', () => {
  if (mode === 'system') apply();
});

export function isDarkTheme(): boolean {
  return document.documentElement.dataset.theme === 'dark';
}
