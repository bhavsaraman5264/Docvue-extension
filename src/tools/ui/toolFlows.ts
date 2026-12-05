import { h, replaceChildren } from '../../core/dom';
import { AppError } from '../../core/errors';
import { formatBytes, renameWith } from '../../core/format';
import { t, type MessageKey } from '../../core/i18n';
import { chipGroup, note, passwordField, switchSetting, textField } from '../../ui/components';
import type { CleanSession } from '../convert/cleanScan';
import { runJob } from '../engine/client';
import type { ToolResult } from '../engine/pdfOps';
import { hasSize, type PhotoSpec } from '../engine/examPhoto';
import { CLEAN_FIXES, DEFAULT_FIXES, type CleanFix } from '../engine/scanClean';
import type { NumberPlace, NumberStyle } from '../engine/stamp';
import { COMPRESS_TARGETS, customSpec, PHOTO_PRESETS, splitParts, type ToolId } from '../registry';
import { CameraPanel } from './camera';
import { cleanReview } from './cleanReview';
import type { ToolFile } from './inputs';
import { OrganizeGrid } from './organizeGrid';

/** The PDF converters bring pdf.js and JSZip, so they load the first time one runs, not with the tool screen. */
const converters = () => import('../convert/fromPdf');

export interface FlowHost {
  files: ToolFile[];
  setReady(ready: boolean): void;
  addCaptured(blob: Blob): void;
}

export type Progress = (fraction: number | null) => void;

export interface RunOutput extends ToolResult {
  /** A short line under the result, e.g. "12 images, 3.4 MB". */
  summary?: string;
  /**
   * A step between the work and the result, like Clean scan's page review: it builds the screen and
   * calls `finish` with the real result once the user is done.
   */
  review?: (finish: (result: ToolResult) => void) => HTMLElement;
}

export interface Flow {
  runLabel: MessageKey;
  /** Options shown once files are in. Called again whenever the files change. */
  options?(host: FlowHost): HTMLElement | null;
  ready?(host: FlowHost): boolean;
  run(host: FlowHost, progress: Progress, signal: AbortSignal): Promise<RunOutput>;
  /** Shown before any file is picked (the scan camera). */
  intro?(host: FlowHost): HTMLElement | null;
  dispose?(): void;
}

const first = (host: FlowHost): ToolFile => {
  const file = host.files[0];
  if (!file) throw new AppError('error_file_gone');
  return file;
};

const pdfInput = (file: ToolFile) => ({ name: file.name, bytes: file.bytes, password: file.password });

function numberField(label: string, value: string, onInput: (value: number | null) => void): HTMLElement {
  const field = textField(label, { value, inputMode: 'numeric', maxLength: 6 });
  field.input.addEventListener('input', () => {
    field.input.value = field.input.value.replace(/\D/g, '');
    onInput(field.input.value ? Number(field.input.value) : null);
  });
  return field.element;
}

function compressFlow(): Flow {
  let target = 200 * 1024;
  return {
    runLabel: 'tool_compress',
    options: (host) =>
      h(
        'div',
        { class: 'options' },
        h('span', { class: 'field-label' }, t('tool_target_size')),
        chipGroup(COMPRESS_TARGETS.map((item) => item.bytes), target, (bytes) => t(COMPRESS_TARGETS.find((item) => item.bytes === bytes)!.label), (bytes) => (target = bytes)),
        host.files[0] ? h('p', { class: 'muted' }, `${host.files[0].name} · ${formatBytes(host.files[0].size)}`) : null,
      ),
    run: (host, progress, signal) => runJob({ op: 'compress', input: pdfInput(first(host)), target }, { onProgress: progress, signal }),
  };
}

function mergeFlow(): Flow {
  return {
    runLabel: 'tool_merge',
    ready: (host) => host.files.length >= 2,
    options: (host) => (host.files.length < 2 ? note(t('tool_merge_need_two')) : note(t('tool_merge_order'))),
    run: (host, progress, signal) => runJob({ op: 'merge', inputs: host.files.map(pdfInput) }, { onProgress: progress, signal }),
  };
}

function splitFlow(): Flow {
  let after: number | null = null;
  return {
    runLabel: 'tool_split',
    ready: (host) => {
      const count = host.files[0]?.pageCount ?? 0;
      return after !== null && splitParts(count, after) !== null;
    },
    options: (host) => {
      const count = host.files[0]?.pageCount ?? 0;
      if (count <= 1) {
        after = null;
        return note(t('tool_split_one_page'), 'warn');
      }
      after ??= Math.max(1, Math.floor(count / 2));
      const preview = h('p', { class: 'muted' });
      const refresh = () => {
        const parts = after === null ? null : splitParts(count, after);
        preview.textContent = parts ? t('tool_split_preview', 1, parts[0][1] + 1, parts[1][0] + 1, count) : t('page_jump_hint', count - 1);
        host.setReady(parts !== null);
      };
      const element = h(
        'div',
        { class: 'options' },
        numberField(t('tool_split_after'), String(after), (value) => {
          after = value;
          refresh();
        }),
        preview,
      );
      refresh();
      return element;
    },
    run: (host, progress, signal) => runJob({ op: 'split', input: pdfInput(first(host)), after: after ?? 1 }, { onProgress: progress, signal }),
  };
}

function extractFlow(): Flow {
  let from: number | null = 1;
  let to: number | null = null;
  const valid = (count: number) => from !== null && to !== null && from >= 1 && from <= to && to <= count;
  return {
    runLabel: 'tool_extract',
    ready: (host) => valid(host.files[0]?.pageCount ?? 0),
    options: (host) => {
      const count = host.files[0]?.pageCount ?? 0;
      to ??= count;
      const hint = h('p', { class: 'muted' }, t('page_jump_hint', count));
      const refresh = () => host.setReady(valid(count));
      return h(
        'div',
        { class: 'options' },
        h(
          'div',
          { class: 'field-row' },
          numberField(t('tool_from_page'), String(from ?? ''), (value) => {
            from = value;
            refresh();
          }),
          numberField(t('tool_to_page'), String(to ?? ''), (value) => {
            to = value;
            refresh();
          }),
        ),
        hint,
      );
    },
    run: (host, progress, signal) => runJob({ op: 'extract', input: pdfInput(first(host)), from: from ?? 1, to: to ?? 1 }, { onProgress: progress, signal }),
  };
}

function lockFlow(): Flow {
  let password = '';
  let repeat = '';
  return {
    runLabel: 'tool_lock',
    ready: () => password.length > 0 && password === repeat,
    options: (host) => {
      const one = passwordField(t('tool_password_new'));
      const two = passwordField(t('tool_password_repeat'));
      const mismatch = h('div', { hidden: true }, note(t('tool_password_mismatch'), 'error'));
      const refresh = () => {
        password = one.input.value;
        repeat = two.input.value;
        mismatch.hidden = !repeat || password === repeat || repeat.length < password.length;
        host.setReady(password.length > 0 && password === repeat);
      };
      one.input.addEventListener('input', refresh);
      two.input.addEventListener('input', refresh);
      queueMicrotask(() => one.input.focus());
      return h('div', { class: 'options' }, h('div', { class: 'field-row' }, one.element, two.element), mismatch);
    },
    run: (host, progress, signal) => runJob({ op: 'lock', input: pdfInput(first(host)), password }, { onProgress: progress, signal }),
  };
}

function organizeFlow(): Flow {
  let grid: OrganizeGrid | null = null;
  let loader: AbortController | null = null;
  return {
    runLabel: 'action_save',
    ready: () => (grid?.choices.length ?? 0) > 0,
    options: (host) => {
      const file = host.files[0];
      if (!file?.pageCount) return null;
      loader?.abort();
      grid?.destroy();
      grid = new OrganizeGrid(file.pageCount, () => host.setReady((grid?.choices.length ?? 0) > 0));
      loader = new AbortController();
      const signal = loader.signal;
      void converters()
        .then(({ pageThumbnails }) => pageThumbnails(pdfInput(file), 140, (index, url, landscape) => grid?.setThumb(index, url, landscape), signal))
        .catch(() => undefined);
      return h('div', { class: 'options' }, note(t('tool_organize_help')), grid.element);
    },
    run: (host, progress, signal) => runJob({ op: 'organize', input: pdfInput(first(host)), pages: grid?.choices ?? [] }, { onProgress: progress, signal }),
    dispose: () => {
      loader?.abort();
      grid?.destroy();
    },
  };
}

function photosFlow(scan: boolean): Flow {
  let enhance = scan;
  let camera: CameraPanel | null = null;
  return {
    runLabel: 'tool_make_pdf',
    ready: (host) => host.files.length > 0,
    intro: (host) => {
      if (!scan) return null;
      camera ??= new CameraPanel((blob) => host.addCaptured(blob));
      return camera.element;
    },
    options: () => (scan ? switchSetting(t('tool_scan_enhance'), null, enhance, (on) => (enhance = on)) : null),
    run: (host, progress, signal) =>
      runJob({ op: 'photos', photos: host.files.map((file) => ({ name: file.name, bytes: file.bytes, type: file.mime })), enhance }, { onProgress: progress, signal }),
    dispose: () => camera?.stop(),
  };
}

function specSummary(spec: PhotoSpec): string {
  const kb = spec.minKb > 0 ? t('photo_kb_range', spec.minKb, spec.maxKb) : t('photo_kb_max', spec.maxKb);
  return hasSize(spec) ? `${kb} · ${t('tool_photo_size', spec.width, spec.height)}` : kb;
}

/** Form date style, whatever the browser language: 21-11-2026. */
function captionDate(date = new Date()): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(date.getDate())}-${two(date.getMonth() + 1)}-${date.getFullYear()}`;
}

/**
 * An exam preset, just a KB limit, or your own size. The line under the chips always says what
 * the file will be, so it can be matched with the form's notice: the rules change every year.
 */
function examPhotoFlow(): Flow {
  const CUSTOM = 'custom';
  let chosen = 'kb-50';
  const custom = { min: '', max: '50', width: '', height: '' };
  let name = '';
  const spec = (): PhotoSpec | null =>
    chosen === CUSTOM ? customSpec(custom.min, custom.max, custom.width, custom.height) : (PHOTO_PRESETS.find((item) => item.id === chosen)?.spec ?? null);
  return {
    runLabel: 'tool_shrink_photo',
    ready: () => spec() !== null,
    options: (host) => {
      const area = h('div', { class: 'options' });
      const summary = h('p', { class: 'muted' });
      const refreshSummary = () => {
        const current = spec();
        summary.textContent = current ? specSummary(current) : '';
        host.setReady(current !== null);
      };
      const customField = (label: string, key: keyof typeof custom) => {
        const field = textField(label, { value: custom[key], inputMode: 'numeric', maxLength: 5 });
        field.input.addEventListener('input', () => {
          field.input.value = field.input.value.replace(/\D/g, '');
          custom[key] = field.input.value;
          refreshSummary();
        });
        return field.element;
      };
      const render = () => {
        const exams = PHOTO_PRESETS.filter((item) => item.forExam);
        const sizes = PHOTO_PRESETS.filter((item) => !item.forExam);
        const pick = (id: string) => {
          chosen = id;
          render();
        };
        const nameField = textField(t('photo_name'), { value: name, maxLength: 40 });
        nameField.input.addEventListener('input', () => (name = nameField.input.value));
        replaceChildren(
          area,
          h('span', { class: 'field-label' }, t('photo_for_exam')),
          chipGroup(
            exams.map((item) => item.id),
            chosen,
            (id) => t(exams.find((item) => item.id === id)!.label),
            pick,
          ),
          h('span', { class: 'field-label' }, t('photo_for_size')),
          chipGroup(
            [...sizes.map((item) => item.id), CUSTOM],
            chosen,
            (id) => (id === CUSTOM ? t('photo_custom') : t(sizes.find((item) => item.id === id)!.label)),
            pick,
          ),
          chosen === CUSTOM
            ? h(
                'div',
                { class: 'options' },
                h('div', { class: 'field-row' }, customField(t('photo_min_kb'), 'min'), customField(t('photo_max_kb'), 'max')),
                h('div', { class: 'field-row' }, customField(t('photo_width'), 'width'), customField(t('photo_height'), 'height')),
              )
            : null,
          summary,
          nameField.element,
          note(t('photo_check_notice')),
        );
        refreshSummary();
      };
      render();
      return area;
    },
    run: async (host, progress, signal) => {
      const file = first(host);
      const current = spec();
      if (!current) throw new AppError('error_unknown');
      const caption = name.trim() ? `${name.trim()}  ${captionDate()}` : null;
      const job = { op: 'examPhoto' as const, photo: { name: file.name, bytes: file.bytes, type: file.mime }, spec: current, caption };
      const result = (await runJob(job, { onProgress: progress, signal })) as RunOutput & { width?: number; height?: number };
      if (result.width && result.height) result.summary = t('tool_photo_size', result.width, result.height);
      return result;
    },
  };
}

const MARK_SUGGESTIONS: MessageKey[] = ['mark_kyc', 'mark_copy', 'mark_confidential'];

function watermarkFlow(): Flow {
  let text = '';
  return {
    runLabel: 'tool_watermark',
    ready: () => text.trim().length > 0,
    options: (host) => {
      const field = textField(t('mark_text'), { value: text, maxLength: 60 });
      field.input.addEventListener('input', () => {
        text = field.input.value;
        host.setReady(text.trim().length > 0);
      });
      const suggestions = MARK_SUGGESTIONS.map((key) => t(key));
      const chips = chipGroup(suggestions, text, (value) => value, (value) => {
        text = value;
        field.input.value = value;
        host.setReady(true);
      });
      return h('div', { class: 'options' }, field.element, chips);
    },
    run: (host, progress, signal) => runJob({ op: 'watermark', input: pdfInput(first(host)), text }, { onProgress: progress, signal }),
  };
}

function pageNumbersFlow(): Flow {
  let style: NumberStyle = 'plain';
  let place: NumberPlace = 'center';
  return {
    runLabel: 'tool_page_numbers',
    options: () =>
      h(
        'div',
        { class: 'options' },
        h('span', { class: 'field-label' }, t('number_style')),
        chipGroup<NumberStyle>(['plain', 'of-total'], style, (value) => (value === 'plain' ? '1, 2, 3' : '1 / 10'), (value) => (style = value)),
        h('span', { class: 'field-label' }, t('number_place')),
        chipGroup<NumberPlace>(['center', 'right'], place, (value) => t(value === 'center' ? 'number_center' : 'number_right'), (value) => (place = value)),
      ),
    run: (host, progress, signal) => runJob({ op: 'pageNumbers', input: pdfInput(first(host)), style, place }, { onProgress: progress, signal }),
  };
}

const CLEAN_LABELS: Record<CleanFix, MessageKey> = {
  crop: 'clean_crop',
  edges: 'clean_edges',
  holes: 'clean_holes',
  light: 'clean_light',
  straighten: 'clean_straighten',
  dots: 'clean_dots',
  blank: 'clean_blank',
};

/** Chips that each turn on and off by themselves, unlike chipGroup where one is chosen. */
function toggleChips<T>(options: readonly T[], selected: Set<T>, label: (value: T) => string, onChange: () => void): HTMLElement {
  const group = h('div', { class: 'chips', attrs: { role: 'group' } });
  for (const value of options) {
    const chip = h('button', { class: 'chip', type: 'button', attrs: { 'aria-pressed': String(selected.has(value)) } }, label(value));
    chip.addEventListener('click', () => {
      if (selected.has(value)) selected.delete(value);
      else selected.add(value);
      chip.setAttribute('aria-pressed', String(selected.has(value)));
      onChange();
    });
    group.append(chip);
  }
  return group;
}

/** What to clean (several at once) and whether the result is colour or black and white. */
function cleanScanFlow(): Flow {
  const fixes = new Set<CleanFix>(DEFAULT_FIXES);
  let blackWhite = false;
  // The pages wait here for the review; it holds the open PDF, so a new run or leaving closes it.
  let session: CleanSession | null = null;
  const ready = () => fixes.size > 0 || blackWhite;
  return {
    runLabel: 'tool_clean_scan',
    ready,
    options: (host) => {
      const hint = note(t(blackWhite ? 'clean_black_white_note' : 'clean_note'));
      return h(
        'div',
        { class: 'options' },
        h('span', { class: 'field-label' }, t('clean_what')),
        toggleChips(CLEAN_FIXES, fixes, (fix) => t(CLEAN_LABELS[fix]), () => host.setReady(ready())),
        h('span', { class: 'field-label' }, t('clean_result')),
        chipGroup([false, true], blackWhite, (value) => t(value ? 'clean_black_white' : 'clean_color'), (value) => {
          blackWhite = value;
          hint.textContent = t(value ? 'clean_black_white_note' : 'clean_note');
          host.setReady(ready());
        }),
        hint,
      );
    },
    run: async (host, progress, signal) => {
      session?.close();
      const { CleanSession } = await import('../convert/cleanScan');
      session = await CleanSession.start(pdfInput(first(host)), { fixes: [...fixes], blackWhite }, progress, signal);
      const open = session;
      return { files: [], notes: [], review: (finish) => cleanReview(open, finish) };
    },
    dispose: () => session?.close(),
  };
}

function idCardFlow(): Flow {
  return {
    runLabel: 'tool_make_pdf',
    ready: (host) => host.files.length > 0,
    options: (host) => note(t(host.files.length < 2 ? 'id_card_add_back' : 'id_card_ready')),
    run: (host, progress, signal) =>
      runJob({ op: 'idCard', photos: host.files.map((file) => ({ name: file.name, bytes: file.bytes, type: file.mime })) }, { onProgress: progress, signal }),
  };
}

function wordToPdfFlow(): Flow {
  return {
    runLabel: 'tool_word_to_pdf',
    run: async (host, progress, signal) => {
      const file = first(host);
      progress(null);
      let blocks;
      if (file.type === 'ole') {
        const { openOle } = await import('../../office/officeFile');
        const opened = await openOle(file.bytes);
        if (opened.kind !== 'ready') throw new AppError('error_word_locked');
        if (opened.content.kind !== 'blocks' || opened.content.type !== 'doc') throw new AppError('error_not_word');
        blocks = opened.content.blocks;
      } else {
        const { docxToBlocks } = await import('../convert/docxBlocks');
        blocks = await docxToBlocks(file.bytes).catch(() => {
          throw new AppError('error_not_word');
        });
      }
      return runJob({ op: 'blocksToPdf', blocks, title: file.name, outName: renameWith(file.name, '', '.pdf') }, { onProgress: progress, signal });
    },
  };
}

function textToPdfFlow(): Flow {
  return {
    runLabel: 'tool_make_pdf',
    run: async (host, progress, signal) => {
      const file = first(host);
      const { decodeText } = await import('../../viewers/textDecode');
      return runJob({ op: 'textToPdf', text: decodeText(file.bytes), title: file.name, outName: renameWith(file.name, '', '.pdf') }, { onProgress: progress, signal });
    },
  };
}

export function createFlow(id: ToolId): Flow {
  switch (id) {
    case 'compress':
      return compressFlow();
    case 'merge':
      return mergeFlow();
    case 'split':
      return splitFlow();
    case 'extract':
      return extractFlow();
    case 'lock':
      return lockFlow();
    case 'unlock':
      return { runLabel: 'tool_unlock', run: (host, progress, signal) => runJob({ op: 'unlock', input: pdfInput(first(host)) }, { onProgress: progress, signal }) };
    case 'organize':
      return organizeFlow();
    case 'pdf-to-word':
      return { runLabel: 'tool_pdf_to_word', run: async (host, progress, signal) => (await converters()).pdfToWord(pdfInput(first(host)), progress, signal) };
    case 'pdf-to-excel':
      return { runLabel: 'tool_pdf_to_excel', run: async (host, progress, signal) => (await converters()).pdfToExcel(pdfInput(first(host)), progress, signal) };
    case 'word-to-pdf':
      return wordToPdfFlow();
    case 'text-to-pdf':
      return textToPdfFlow();
    case 'pdf-to-text':
      return { runLabel: 'tool_text', run: async (host, progress, signal) => (await converters()).pdfToText(pdfInput(first(host)), progress, signal) };
    case 'scan':
      return photosFlow(true);
    case 'photos':
      return photosFlow(false);
    case 'pdf-to-jpg':
      return {
        runLabel: 'tool_pdf_to_jpg',
        run: async (host, progress, signal) => {
          const result = await (await converters()).pdfToImages(pdfInput(first(host)), progress, signal);
          return { ...result, summary: t('tool_image_count', result.count, formatBytes(result.files[0]?.bytes.length ?? 0)) };
        },
      };
    case 'shrink-photo':
      return examPhotoFlow();
    case 'watermark':
      return watermarkFlow();
    case 'page-numbers':
      return pageNumbersFlow();
    case 'id-card':
      return idCardFlow();
    case 'clean-scan':
      return cleanScanFlow();
  }
}
