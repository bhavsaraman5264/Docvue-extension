import '../styles/base.css';
import '../styles/components.css';
import { resolveLanguage, setLanguage, t } from '../core/i18n';
import { reportSender } from '../core/reportSender';
import { loadSettings, onSettingsChanged, type Settings } from '../core/settings';
import { applyTheme } from '../core/theme';
import { usagePing } from '../core/usage';

/**
 * Shared start for every Docvue page: applies theme and language before the first paint and
 * reloads text when the language changes in another tab.
 */
export async function startPage(render: (settings: Settings) => void | Promise<void>): Promise<Settings> {
  const settings = await loadSettings();
  applyTheme(settings.theme);
  setLanguage(resolveLanguage(settings.language));
  await render(settings);
  document.body.classList.add('ready');
  // Like the app's ScreenShown: any Docvue page (home, viewer, tools, side panel) is the moment for the day's
  // count, and for a report that couldn't go last time. Both wait a few seconds and run in the background.
  usagePing.onAppShown();
  reportSender.sendPending();

  let language = settings.language;
  onSettingsChanged((next) => {
    applyTheme(next.theme);
    if (next.language !== language) {
      language = next.language;
      // Text is built once at render time; a reload is the simplest correct way to switch.
      location.reload();
    }
  });
  return settings;
}

export function setTitle(text: string): void {
  document.title = text ? `${text} · ${t('app_name')}` : t('app_name');
}
