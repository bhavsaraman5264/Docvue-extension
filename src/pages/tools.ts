import '../styles/tools.css';
import { byId, h, replaceChildren } from '../core/dom';
import { AppError, messageKeyOf } from '../core/errors';
import { toBlob } from '../core/files';
import { t } from '../core/i18n';
import { addTemporary, grantAccess, NeedsPermission, resolveFile } from '../core/library';
import { openPage, urls } from '../core/nav';
import { findTool } from '../tools/registry';
import { ToolScreen } from '../tools/ui/toolScreen';
import { button, iconButton, note, stateView, toast } from '../ui/components';
import { setTitle, startPage } from '../ui/page';
import { openSettingsDialog } from '../ui/settingsDialog';
import { toolGrid } from '../ui/toolGrid';

const params = new URLSearchParams(location.search);

void startPage(async () => {
  const tool = findTool(params.get('tool'));
  const main = h('main', { class: 'tools-main' });
  const header = h(
    'header',
    { class: 'topbar' },
    iconButton('arrow_back', t('action_back'), () => (location.href = urls.home('tools'))),
    h('div', { class: 'title' }, tool ? t(tool.title) : t('tab_tools')),
    iconButton('settings', t('action_settings'), () => void openSettingsDialog()),
  );
  replaceChildren(byId('app'), header, main);
  if (!tool) {
    setTitle(t('tab_tools'));
    replaceChildren(main, toolGrid((item) => (location.href = urls.tool(item.id)), true), h('div', { class: 'private-note' }, note(t('tools_private'))));
    return;
  }
  setTitle(t(tool.title));
  const screen = new ToolScreen(tool, {
    // The tool stays on this tab; only the result opens in a new tab beside it.
    onView: async (file) => openPage(urls.viewerForId(await addTemporary(toBlob(file), file.name)), 'new-tab'),
  });
  replaceChildren(main, screen.element);
  window.addEventListener('pagehide', () => screen.dispose());

  const id = params.get('id');
  if (id) {
    try {
      const resolved = await resolveFile(id);
      await screen.addBlobs([{ blob: resolved.blob, name: resolved.name }]);
    } catch (error) {
      if (error instanceof NeedsPermission) {
        main.prepend(
          stateView({
            icon: 'lock_open',
            title: t('error_needs_access'),
            actions: [
              button(t('action_open'), async (event) => {
                if (await grantAccess(error.handle)) {
                  (event.target as HTMLElement).closest('.state')?.remove();
                  const resolved = await resolveFile(id);
                  await screen.addBlobs([{ blob: resolved.blob, name: resolved.name }]);
                }
              }),
            ],
          }),
        );
      } else if (!(error instanceof AppError && error.key === 'error_file_gone')) {
        toast(t(messageKeyOf(error)));
      }
    }
  }
});
