import '../../styles/tools.css';
import { detectType, typeLabel } from '../../core/detect';
import { h, replaceChildren } from '../../core/dom';
import { Cancelled, messageKeyOf, PasswordRequired } from '../../core/errors';
import { downloadBlob, droppedFiles, pickFiles, toBlob, type OutputFile } from '../../core/files';
import { formatBytes, sizeSavedPercent } from '../../core/format';
import { loadPdfjs } from '../../core/libraries';
import { t, type MessageKey } from '../../core/i18n';
import { ensureAccess, grantAccess, listRecents, NeedsPermission, resolveFile, type RecentFile } from '../../core/library';
import { log } from '../../core/log';
import { usage } from '../../core/usage';
import { button, iconButton, note, openDialog, progressBar, toast } from '../../ui/components';
import { icon } from '../../ui/icons';
import { toolCard } from '../../ui/toolGrid';
import { unlockScreen } from '../../unlock/unlockScreen';
import { comparesSize, TOOL_INPUTS, TOOL_KINDS, type ToolInfo } from '../registry';
import { moveItem, releaseFile, toToolFile, type ToolFile } from './inputs';
import { createFlow, type RunOutput, type Flow, type FlowHost } from './toolFlows';

/** Notes that are good news or plain facts, not warnings. */
const INFO_NOTES: MessageKey[] = ['compress_already_small', 'unlock_not_locked', 'compress_no_images'];

/** Results Docvue can show in its own viewer: by their bytes, like every other file. */
export function canViewOutput(file: OutputFile): boolean {
  return typeLabel(detectType(file.bytes.subarray(0, 1024), file.name, file.mime)) !== 'FILE';
}

function canShare(files: OutputFile[]): boolean {
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({ files: files.map((file) => new File([], file.name, { type: file.mime })) });
  } catch {
    return false;
  }
}

async function shareFiles(files: OutputFile[]): Promise<void> {
  try {
    await navigator.share({ files: files.map((file) => new File([toBlob(file)], file.name, { type: file.mime })) });
  } catch (error) {
    // Closing the share sheet is not an error.
    if (!(error instanceof DOMException && error.name === 'AbortError')) toast(t('error_share_failed'));
  }
}

export interface ToolScreenOptions {
  /** Opens a result in the viewer. The caller decides where (always a new tab today). */
  onView(file: OutputFile): Promise<void>;
  /** Smaller layout for the side panel. */
  compact?: boolean;
}

/** The tool's screen: pick files, set options, run, then view, download or share the result. */
export class ToolScreen {
  private files: ToolFile[] = [];
  private readonly flow: Flow;
  private readonly inputArea = h('section', { class: 'tool-section' });
  private readonly optionsArea = h('section', { class: 'tool-section' });
  private readonly actionArea = h('section', { class: 'tool-actions' });
  private readonly messageArea = h('div');
  private readonly runButton: HTMLButtonElement;
  private readonly listeners = new AbortController();
  private running: AbortController | null = null;
  readonly element: HTMLElement;

  constructor(
    private readonly tool: ToolInfo,
    private readonly options: ToolScreenOptions,
  ) {
    this.flow = createFlow(tool.id);
    this.runButton = button(t(this.flow.runLabel), () => void this.run(), { large: true, icon: 'check' });
    const intro = this.flow.intro?.(this.host) ?? null;
    this.element = h(
      'div',
      { class: options.compact ? 'tool-screen compact' : 'tool-screen' },
      options.compact ? null : h('div', { class: 'tool-hero' }, toolCard(tool, () => undefined), h('p', { class: 'muted private' }, icon('lock', 16), t('tools_private'))),
      intro,
      this.inputArea,
      this.messageArea,
      this.optionsArea,
      this.actionArea,
    );
    this.setUpDrop();
    this.render();
  }

  private readonly host: FlowHost = {
    files: [],
    setReady: (ready) => (this.runButton.disabled = !ready),
    addCaptured: (blob) => void this.addBlobs([{ blob, name: `Scan ${this.files.length + 1}.jpg` }]),
  };

  private get input() {
    return TOOL_INPUTS[this.tool.input];
  }

  private showMessage(text: string | null, tone: 'error' | 'warn' = 'error'): void {
    replaceChildren(this.messageArea, text ? note(text, tone) : null);
  }

  /* ---------- Adding files ---------- */

  async pick(): Promise<void> {
    const picked = await pickFiles({ accept: this.input.accept, multiple: this.tool.multiple });
    await this.addBlobs(picked.map(({ file }) => ({ blob: file, name: file.name })));
  }

  async addBlobs(items: Array<{ blob: Blob; name: string }>): Promise<void> {
    if (!items.length) return;
    this.showMessage(null);
    for (const item of this.tool.multiple ? items : items.slice(0, 1)) {
      if (this.tool.multiple && this.files.length >= (this.tool.maxFiles ?? Infinity)) break;
      try {
        const file = await toToolFile(item.blob, item.name, this.tool.input);
        if (file.type === 'pdf' && !(await this.preparePdf(file))) continue;
        if (!this.tool.multiple) this.files.forEach(releaseFile);
        this.files = this.tool.multiple ? [...this.files, file] : [file];
      } catch (error) {
        log.error('tools', error);
        this.showMessage(`${item.name}: ${t(messageKeyOf(error))}`);
      }
    }
    this.render();
  }

  /** Adds a file from the recent list. Call it from a click so Chrome can ask for access. */
  async addRecent(recent: RecentFile): Promise<void> {
    try {
      await ensureAccess(recent.id).catch(() => undefined);
      const resolved = await resolveFile(recent.id);
      await this.addBlobs([{ blob: resolved.blob, name: resolved.name }]);
    } catch (error) {
      if (error instanceof NeedsPermission && (await grantAccess(error.handle))) {
        await this.addRecent(recent);
        return;
      }
      this.showMessage(t(messageKeyOf(error)));
    }
  }

  /** Reads the page count, asking for the password first when the PDF has one. */
  private async preparePdf(file: ToolFile): Promise<boolean> {
    const { openPdf } = await loadPdfjs();
    try {
      const pdf = await openPdf(file.bytes);
      file.pageCount = pdf.numPages;
      void pdf.destroy();
      return true;
    } catch (error) {
      if (!(error instanceof PasswordRequired)) throw error;
    }
    return new Promise((resolve) => {
      let opened = false;
      const dialog = openDialog(
        () => [
          h('p', { class: 'muted', style: 'margin:0' }, file.name),
          unlockScreen({
            fileName: file.name,
            smart: true,
            tryPassword: async (password) => {
              try {
                const pdf = await openPdf(file.bytes, password);
                file.pageCount = pdf.numPages;
                file.password = password;
                void pdf.destroy();
                opened = true;
                dialog.close();
                return true;
              } catch (error) {
                if (error instanceof PasswordRequired) return false;
                throw error;
              }
            },
          }),
        ],
        { wide: true, onClose: () => resolve(opened) },
      );
    });
  }

  private setUpDrop(): void {
    const signal = this.listeners.signal;
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true;
    document.addEventListener(
      'dragover',
      (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        document.body.classList.add('dragging-file');
      },
      { signal },
    );
    document.addEventListener(
      'dragleave',
      (event) => {
        if (!event.relatedTarget) document.body.classList.remove('dragging-file');
      },
      { signal },
    );
    document.addEventListener(
      'drop',
      (event) => {
        document.body.classList.remove('dragging-file');
        if (!event.dataTransfer || !hasFiles(event)) return;
        event.preventDefault();
        void droppedFiles(event.dataTransfer).then((files) => this.addBlobs(files.map(({ file }) => ({ blob: file, name: file.name }))));
      },
      { signal },
    );
  }

  /* ---------- Rendering ---------- */

  private render(): void {
    this.host.files = this.files;
    this.renderInputs();
    replaceChildren(this.optionsArea, this.files.length ? this.flow.options?.(this.host) ?? null : null);
    this.optionsArea.hidden = !this.optionsArea.childElementCount;
    this.runButton.disabled = !(this.files.length > 0 && (this.flow.ready?.(this.host) ?? true));
    replaceChildren(this.actionArea, this.files.length ? this.runButton : null);
  }

  private dropZone(): HTMLElement {
    const label = this.tool.input === 'image' ? t('tool_pick_photos') : this.tool.multiple ? t('tool_pick_files') : t('tool_pick_file');
    return h(
      'div',
      {
        class: 'tool-drop',
        tabIndex: 0,
        attrs: { role: 'button' },
        on: {
          click: () => void this.pick(),
          keydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              void this.pick();
            }
          },
        },
      },
      icon('upload', this.options.compact ? 28 : 36),
      h('span', { class: 'btn btn-filled btn-large' }, label),
      h('span', { class: 'muted' }, t('tool_drop_hint', this.input.label)),
    );
  }

  private async recentChoices(): Promise<HTMLElement | null> {
    const label = this.input.label;
    const recents = (await listRecents()).filter((file) => file.label === label && file.source !== 'url').slice(0, 5);
    if (!recents.length) return null;
    return h(
      'div',
      { class: 'recent-picks' },
      h('span', { class: 'field-label' }, t('tool_recent_files')),
      ...recents.map((recent) =>
        h(
          'button',
          { class: 'recent-pick', type: 'button', on: { click: () => void this.addRecent(recent) } },
          h('span', { class: 'badge small', dataset: { type: recent.label } }, recent.label),
          h('span', { class: 'name' }, recent.name),
          h('span', { class: 'muted' }, formatBytes(recent.size)),
        ),
      ),
    );
  }

  private renderInputs(): void {
    if (!this.files.length) {
      replaceChildren(this.inputArea, this.dropZone());
      void this.recentChoices().then((picks) => picks && !this.files.length && this.inputArea.append(picks));
      return;
    }
    const full = this.files.length >= (this.tool.maxFiles ?? Infinity);
    const more = full
      ? null
      : this.tool.multiple
        ? button(t('tool_add_more'), () => void this.pick(), { kind: 'tonal', icon: 'add' })
      : button(t('action_change'), () => void this.pick(), { kind: 'text', icon: 'refresh' });
    if (this.tool.input === 'image' && this.tool.multiple) {
      replaceChildren(
        this.inputArea,
        h(
          'div',
          { class: 'photo-grid' },
          ...this.files.map((file, index) =>
            h(
              'div',
              { class: 'photo-tile' },
              h('img', { src: file.preview ?? '', alt: file.name }),
              h('span', { class: 'photo-number' }, String(index + 1)),
              h(
                'div',
                { class: 'page-actions' },
                iconButton('chevron_left', t('action_move_back'), () => this.reorder(index, index - 1), { small: true }),
                iconButton('delete', t('action_remove'), () => this.remove(index), { small: true }),
                iconButton('chevron_right', t('action_move_ahead'), () => this.reorder(index, index + 1), { small: true }),
              ),
            ),
          ),
        ),
        h('div', { class: 'input-actions' }, more),
      );
      return;
    }
    replaceChildren(
      this.inputArea,
      h(
        'div',
        { class: 'input-list' },
        ...this.files.map((file, index) =>
          h(
            'div',
            { class: 'input-row card' },
            h('span', { class: 'badge', dataset: { type: this.input.label } }, this.input.label),
            h(
              'div',
              { class: 'meta' },
              h('div', { class: 'name' }, file.name),
              h('div', { class: 'sub' }, [formatBytes(file.size), file.pageCount ? t('tool_total_pages', file.pageCount) : '', file.password ? '🔒' : ''].filter(Boolean).join(' · ')),
            ),
            this.tool.multiple
              ? h(
                  'div',
                  { class: 'row-actions' },
                  iconButton('arrow_up', t('action_move_back'), () => this.reorder(index, index - 1), { small: true }),
                  iconButton('arrow_down', t('action_move_ahead'), () => this.reorder(index, index + 1), { small: true }),
                  iconButton('close', t('action_remove'), () => this.remove(index), { small: true }),
                )
              : null,
          ),
        ),
      ),
      h('div', { class: 'input-actions' }, more),
    );
  }

  private reorder(from: number, to: number): void {
    this.files = moveItem(this.files, from, to);
    this.render();
  }

  private remove(index: number): void {
    const [removed] = this.files.splice(index, 1);
    if (removed) releaseFile(removed);
    this.render();
  }

  /* ---------- Running ---------- */

  private async run(): Promise<void> {
    if (this.running) return;
    this.showMessage(null);
    const controller = new AbortController();
    this.running = controller;
    const bar = progressBar();
    const label = h('span', null, t('tool_working'));
    replaceChildren(
      this.actionArea,
      h('div', { class: 'working card' }, h('div', { class: 'working-head' }, h('div', { class: 'spinner small' }), label), bar.element, button(t('action_cancel'), () => controller.abort(), { kind: 'text' })),
    );
    this.optionsArea.inert = true;
    this.inputArea.inert = true;
    try {
      const result = await this.flow.run(
        this.host,
        (fraction) => {
          bar.set(fraction);
          if (fraction !== null) label.textContent = `${t('tool_working')} ${Math.round(fraction * 100)}%`;
        },
        controller.signal,
      );
      if (result.review) this.showReview(result.review);
      else this.showResult(result.files, result.notes, result.before, result.summary);
    } catch (error) {
      if (error instanceof Cancelled) toast(t('tool_cancelled'));
      else {
        log.error('tool', error);
        this.showMessage(t(messageKeyOf(error)));
      }
      this.render();
    } finally {
      this.running = null;
      this.optionsArea.inert = false;
      this.inputArea.inert = false;
    }
  }

  private async view(file: OutputFile): Promise<void> {
    try {
      await this.options.onView(file);
    } catch (error) {
      log.error('tool', error);
      toast(t(messageKeyOf(error)));
    }
  }

  /** A review step before the result; from the result, "Change pages" comes back to it. */
  private showReview(review: NonNullable<RunOutput['review']>): void {
    const screen = review((result) => this.showResult(result.files, result.notes, result.before, undefined, () => this.showReview(review)));
    replaceChildren(this.actionArea, screen);
    this.actionArea.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  private showResult(files: OutputFile[], notes: MessageKey[], before?: number, summary?: string, back?: () => void): void {
    // Like the app: one more use each time a tool finishes, including each save after "Change pages".
    usage.count(TOOL_KINDS[this.tool.id]);
    const total = files.reduce((sum, file) => sum + file.bytes.length, 0);
    const saved = before !== undefined && comparesSize(this.tool.id) ? sizeSavedPercent(before, total) : null;
    const shareable = canShare(files);
    const rows = files.map((file) =>
      h(
        'div',
        { class: 'result-file' },
        icon(file.mime.includes('pdf') ? 'description' : file.mime.includes('image') ? 'image' : file.mime.includes('spreadsheet') ? 'grid' : 'text', 24),
        h('div', { class: 'meta' }, h('div', { class: 'name' }, file.name), h('div', { class: 'sub' }, formatBytes(file.bytes.length))),
        h(
          'div',
          { class: 'result-file-actions' },
          canViewOutput(file) ? button(t('action_view_new_tab'), () => void this.view(file), { kind: 'text', icon: 'open_in_new' }) : null,
          button(t('action_download'), () => downloadBlob(toBlob(file), file.name), { kind: files.length > 1 ? 'tonal' : 'filled', icon: 'download' }),
          shareable ? button(t('action_share'), () => void shareFiles([file]), { kind: 'text', icon: 'link' }) : null,
        ),
      ),
    );
    replaceChildren(
      this.actionArea,
      h(
        'div',
        { class: 'result card' },
        h('div', { class: 'result-head' }, h('span', { class: 'done-icon' }, icon('check', 28)), h('h2', null, t('tool_done'))),
        before !== undefined && comparesSize(this.tool.id)
          ? h('p', { class: 'size-change' }, `${formatBytes(before)} → ${formatBytes(total)}`, saved ? h('strong', null, ` · ${t('tool_smaller', saved)}`) : null)
          : null,
        summary ? h('p', { class: 'muted' }, summary) : null,
        ...notes.map((key) => note(t(key), INFO_NOTES.includes(key) ? 'info' : 'warn')),
        ...rows,
        h(
          'div',
          { class: 'result-actions' },
          files.length > 1 ? button(t('action_download_all'), () => files.forEach((file) => downloadBlob(toBlob(file), file.name)), { icon: 'download' }) : null,
          files.length > 1 && shareable ? button(t('action_share'), () => void shareFiles(files), { kind: 'tonal', icon: 'link' }) : null,
          back ? button(t('clean_edit_pages'), back, { kind: 'tonal', icon: 'image' }) : null,
          button(
            t('action_do_another'),
            () => {
              this.files.forEach(releaseFile);
              this.files = [];
              this.render();
              this.element.scrollIntoView({ behavior: 'smooth', block: 'start' });
            },
            { kind: 'text', icon: 'refresh' },
          ),
        ),
      ),
    );
    this.actionArea.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  dispose(): void {
    this.running?.abort();
    this.listeners.abort();
    this.flow.dispose?.();
    this.files.forEach(releaseFile);
    this.files = [];
  }
}
