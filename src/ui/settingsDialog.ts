import { h } from '../core/dom';
import { t } from '../core/i18n';
import { clearRecents } from '../core/library';
import { extensionVersion } from '../core/nav';
import { isExtension } from '../core/platform';
import { loadSettings, updateSettings, type Settings, type ThemeMode } from '../core/settings';
import { applyTheme } from '../core/theme';
import { button, chipGroup, confirmDialog, iconButton, openDialog, switchSetting, toast } from './components';
import { icon, type IconName } from './icons';
import { openReportDialog, type FeedbackKind } from './reportDialog';

async function fileAccessAllowed(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.extension?.isAllowedFileSchemeAccess) return false;
  return chrome.extension.isAllowedFileSchemeAccess();
}

export function openExtensionSettings(): void {
  void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
}

/** One card per group, like a phone's settings: rows inside, hairlines between them. */
function group(title: string, ...rows: Array<HTMLElement | null>): HTMLElement {
  return h('section', { class: 'settings-group' }, h('h3', { class: 'settings-group-title' }, title), h('div', { class: 'settings-card' }, ...rows));
}

/** A label with its choices (a segmented control) on the same row. */
function choiceRow(label: string, control: HTMLElement): HTMLElement {
  return h('div', { class: 'settings-choice' }, h('span', { class: 'settings-choice-label' }, label), control);
}

/** A row that opens something else, with a colored icon and a chevron. */
function linkRow(label: string, iconName: IconName, tone: string, onClick: () => void): HTMLElement {
  return h(
    'button',
    { class: 'settings-link', type: 'button', on: { click: onClick } },
    h('span', { class: 'settings-link-icon', dataset: { tone } }, icon(iconName, 18)),
    h('span', { class: 'text' }, label),
    icon('chevron_right', 18),
  );
}

/** Settings, the same choices as the app plus the browser-only ones. */
export async function openSettingsDialog(): Promise<void> {
  const settings = await loadSettings();
  const fileAccess = await fileAccessAllowed();
  const extension = isExtension();
  const save = (patch: Partial<Settings>) => void updateSettings(patch);

  const { element } = openDialog((close) => {
    const report = (kind: FeedbackKind) => () => {
      close();
      openReportDialog(kind);
    };
    return [
      h('div', { class: 'settings-head' }, h('h2', null, t('action_settings')), iconButton('close', t('action_close'), close)),
      group(
        t('settings_group_look'),
        choiceRow(
          t('settings_theme'),
          chipGroup<ThemeMode>(['system', 'light', 'dark'], settings.theme, (mode) => t(mode === 'system' ? 'same_as_system' : mode === 'light' ? 'theme_light' : 'theme_dark'), (theme) => {
            applyTheme(theme);
            save({ theme });
          }),
        ),
        choiceRow(
          t('settings_language'),
          chipGroup<Settings['language']>(['system', 'en', 'hi'], settings.language, (language) =>
            language === 'system' ? t('same_as_system') : language === 'en' ? t('language_english') : t('language_hindi'),
          (language) => save({ language })),
        ),
      ),
      group(
        t('settings_group_files'),
        // Opening web and file:// PDFs is a browser thing; Docvue Desktop opens files from the system instead.
        extension ? switchSetting(t('settings_open_web_pdfs'), t('settings_open_web_pdfs_hint'), settings.openWebPdfs, (openWebPdfs) => save({ openWebPdfs })) : null,
        extension ? switchSetting(t('settings_open_local_pdfs'), fileAccess ? t('settings_file_access_on') : t('settings_file_access_off'), settings.openLocalPdfs, (openLocalPdfs) => save({ openLocalPdfs })) : null,
        extension && !fileAccess ? h('div', { class: 'settings-extra' }, button(t('settings_file_access_button'), openExtensionSettings, { kind: 'tonal', icon: 'open_in_new' })) : null,
        extension ? switchSetting(t('settings_menu_everywhere'), t('settings_menu_everywhere_hint'), settings.menuEverywhere, (menuEverywhere) => save({ menuEverywhere })) : null,
        switchSetting(t('settings_word_page_view'), t('settings_word_page_view_hint'), settings.wordPageView, (wordPageView) => save({ wordPageView })),
        switchSetting(t('settings_remember_page'), null, settings.rememberPage, (rememberPage) => save({ rememberPage })),
      ),
      group(
        t('feedback_section'),
        linkRow(t('feedback_suggest'), 'idea', 'orange', report('suggest')),
        linkRow(t('feedback_general'), 'feedback', 'blue', report('feedback')),
        linkRow(t('feedback_bug'), 'bug', 'red', report('bug')),
      ),
      h('div', { class: 'settings-privacy' }, icon('lock', 18), h('span', null, h('strong', null, t('settings_privacy')), ' — ', t('settings_privacy_body'))),
      h(
        'div',
        { class: 'settings-foot' },
        button(t('action_clear_recent'), async () => {
          if (await confirmDialog(t('home_clear_confirm'), t('action_remove'))) {
            await clearRecents();
            toast(t('tool_done'));
          }
        }, { kind: 'text', icon: 'delete' }),
        h('span', { class: 'settings-meta' }, extension ? `${t('settings_shortcut')} · ` : '', t('settings_version', extensionVersion())),
      ),
    ];
  });
  element.classList.add('settings-dialog');
  // Start with focus on the dialog itself, not a ring on the close button. Tab still reaches every control.
  element.tabIndex = -1;
  element.focus();
}
