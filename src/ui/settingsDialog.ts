import { h } from '../core/dom';
import { t } from '../core/i18n';
import { clearRecents } from '../core/library';
import { extensionVersion } from '../core/nav';
import { isExtension } from '../core/platform';
import { loadSettings, updateSettings, type Settings, type ThemeMode } from '../core/settings';
import { applyTheme } from '../core/theme';
import { usage } from '../core/usage';
import { button, chipGroup, confirmDialog, openDialog, switchSetting, toast } from './components';
import { openReportDialog } from './reportDialog';

async function fileAccessAllowed(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.extension?.isAllowedFileSchemeAccess) return false;
  return chrome.extension.isAllowedFileSchemeAccess();
}

export function openExtensionSettings(): void {
  void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
}

/** Settings, the same choices as the app plus the browser-only ones. */
export async function openSettingsDialog(): Promise<void> {
  const settings = await loadSettings();
  const fileAccess = await fileAccessAllowed();
  const extension = isExtension();
  const sharing = await usage.sharing();
  const save = (patch: Partial<Settings>) => void updateSettings(patch);

  openDialog((close) => [
    h('h2', null, t('action_settings')),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, t('settings_theme')),
      chipGroup<ThemeMode>(['system', 'light', 'dark'], settings.theme, (mode) => t(mode === 'system' ? 'same_as_system' : mode === 'light' ? 'theme_light' : 'theme_dark'), (theme) => {
        applyTheme(theme);
        save({ theme });
      }),
    ),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, t('settings_language')),
      chipGroup<Settings['language']>(['system', 'en', 'hi'], settings.language, (language) =>
        language === 'system' ? t('same_as_system') : language === 'en' ? t('language_english') : t('language_hindi'),
      (language) => save({ language })),
    ),
    h(
      'div',
      null,
      // Opening web and file:// PDFs is a browser thing; Docvue Desktop opens files from the system instead.
      extension ? switchSetting(t('settings_open_web_pdfs'), t('settings_open_web_pdfs_hint'), settings.openWebPdfs, (openWebPdfs) => save({ openWebPdfs })) : null,
      extension ? switchSetting(t('settings_open_local_pdfs'), fileAccess ? t('settings_file_access_on') : t('settings_file_access_off'), settings.openLocalPdfs, (openLocalPdfs) => save({ openLocalPdfs })) : null,
      extension && !fileAccess ? h('div', { style: 'margin: -4px 0 8px' }, button(t('settings_file_access_button'), openExtensionSettings, { kind: 'tonal', icon: 'open_in_new' })) : null,
      switchSetting(t('settings_word_page_view'), t('settings_word_page_view_hint'), settings.wordPageView, (wordPageView) => save({ wordPageView })),
      switchSetting(t('settings_remember_page'), null, settings.rememberPage, (rememberPage) => save({ rememberPage })),
    ),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, t('feedback_section')),
      h(
        'div',
        { style: 'display:flex; gap:8px; flex-wrap:wrap' },
        ...(
          [
            ['suggest', 'feedback_suggest', 'idea'],
            ['feedback', 'feedback_general', 'feedback'],
            ['bug', 'feedback_bug', 'bug'],
          ] as const
        ).map(([kind, label, icon]) =>
          button(t(label), () => {
            close();
            openReportDialog(kind);
          }, { kind: 'tonal', icon }),
        ),
      ),
    ),
    // Like the app's Settings: the daily count's off switch sits right under "Help make Docvue better". Only the
    // extension sends a count; Docvue Desktop never does, so it has no switch.
    extension ? h('div', null, switchSetting(t('usage_share'), t('usage_share_detail'), sharing, (on) => void usage.setSharing(on))) : null,
    h('div', { class: 'note' }, h('span', null, h('strong', null, t('settings_privacy')), ' — ', t('settings_privacy_body'))),
    h('p', { style: 'margin:0; font-size:13px; color:var(--on-surface-variant)' }, extension ? `${t('settings_shortcut')} · ` : '', t('settings_version', extensionVersion())),
    h(
      'div',
      { class: 'dialog-actions', style: 'justify-content: space-between' },
      h(
        'div',
        { style: 'display:flex; gap:8px; flex-wrap:wrap' },
        button(t('action_clear_recent'), async () => {
          if (await confirmDialog(t('home_clear_confirm'), t('action_remove'))) {
            await clearRecents();
            toast(t('tool_done'));
          }
        }, { kind: 'text', icon: 'delete' }),
      ),
      button(t('action_close'), close),
    ),
  ]);
}
