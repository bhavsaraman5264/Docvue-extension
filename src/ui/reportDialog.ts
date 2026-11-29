import { h, replaceChildren } from '../core/dom';
import { t, type MessageKey } from '../core/i18n';
import { log } from '../core/log';
import { extensionVersion } from '../core/nav';
import { isExtension } from '../core/platform';
import { reportSender, type FeedbackKind, type SendOutcome } from '../core/reportSender';
import { button, chipGroup, openDialog, toast } from './components';

export type { FeedbackKind };

/** Docvue Desktop can't reach the server, so its reports still go by email here. */
export const SUPPORT_EMAIL = 'docvueservice@gmail.com';

const KINDS: FeedbackKind[] = ['suggest', 'feedback', 'bug'];
const KIND_LABEL: Record<FeedbackKind, MessageKey> = { suggest: 'feedback_kind_suggest', feedback: 'feedback_kind_general', bug: 'feedback_kind_bug' };
const NOTE_LABEL: Record<FeedbackKind, MessageKey> = { suggest: 'feedback_note_suggest', feedback: 'feedback_note_general', bug: 'report_note' };
/** The app's FeedbackKind.subject words: "Docvue new tool idea", "Docvue opinion", "Docvue problem". */
const SUBJECT: Record<FeedbackKind, string> = { suggest: 'new tool idea', feedback: 'opinion', bug: 'problem' };
const AREAS: MessageKey[] = ['report_zoom', 'report_open', 'report_slow', 'report_crash', 'report_other'];
const DONE_MESSAGE: Record<SendOutcome, MessageKey> = { sent: 'report_sent', saved: 'report_saved', failed: 'report_failed' };

/** Mail apps on Windows drop a mailto link much longer than this; Copy still gives the whole text. */
const MAILTO_LIMIT = 1800;

/** The report's first line, which the server turns into the email subject, e.g. "Docvue for Chrome problem: open". */
export const subjectOf = (kind: FeedbackKind) => `${isExtension() ? 'Docvue for Chrome' : 'Docvue Desktop'} ${SUBJECT[kind]}`;

/** The app's area words in the subject ("zoom", "open", ...), the same in every language. */
export const areaCode = (area: MessageKey): string => area.replace(/^report_/, '');

/**
 * Only safe facts, like the app's BugReportBuilder: never file names, passwords or content. Only a bug
 * carries the screen, memory and event log, because only a bug needs them.
 */
export function buildReport(kind: FeedbackKind, area: string, noteText: string): string {
  const lines = [kind === 'bug' ? `${subjectOf(kind)}: ${area}` : subjectOf(kind)];
  if (noteText.trim()) lines.push(noteText.trim());
  lines.push('', `Version: ${extensionVersion()}`, `Browser: ${navigator.userAgent}`, `Language: ${navigator.language}`);
  if (kind !== 'bug') return lines.join('\n');
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (memory) lines.push(`Memory: ${memory} GB`);
  lines.push(`Screen: ${screen.width}x${screen.height} @${devicePixelRatio}x`, '', 'Events:');
  log.snapshot().forEach((event) => lines.push(`${new Date(event.time).toISOString()} ${event.level} ${event.tag} ${event.message}`));
  return lines.join('\n');
}

/**
 * "Help us improve": ideas, feedback and bugs in one dialog, like the app's ReportScreen. Starts on a kind, or on a
 * bug area like 'report_open'. In the extension, Send posts the report straight to Docvue's server; the user sees
 * every word first and never types an email address.
 */
export function openReportDialog(start: FeedbackKind | MessageKey = 'report_other'): void {
  let kind: FeedbackKind = (KINDS as string[]).includes(start) ? (start as FeedbackKind) : 'bug';
  let area: MessageKey = AREAS.includes(start as MessageKey) ? (start as MessageKey) : 'report_other';
  const direct = reportSender.enabled;
  let sending = false;
  const noteBox = h('textarea', { class: 'input', rows: 4 });
  const areaBox = h('div');
  const preview = h('pre', {
    style:
      'margin:0; max-height:180px; overflow:auto; padding:12px; border-radius:8px; background:var(--surface-container); font:12px/1.4 var(--font-mono); white-space:pre-wrap',
  });
  let closeDialog = () => {};

  const sendDirect = async () => {
    sending = true;
    refresh();
    const outcome = await reportSender.send(kind, preview.textContent ?? '').catch((): SendOutcome => 'failed');
    sending = false;
    refresh();
    toast(t(DONE_MESSAGE[outcome]), 5000);
    // Not sent: the dialog stays open so the user can try again in a little while.
    if (outcome !== 'failed') closeDialog();
  };
  const sendEmail = () => {
    const to = encodeURIComponent(SUPPORT_EMAIL);
    const subject = encodeURIComponent(subjectOf(kind));
    const body = encodeURIComponent((preview.textContent ?? '').slice(0, MAILTO_LIMIT));
    window.open(`mailto:${to}?subject=${subject}&body=${body}`);
  };
  const send = button(t(direct ? 'feedback_send' : 'report_email'), () => void (direct ? sendDirect() : sendEmail()));

  const showAreas = () =>
    replaceChildren(
      areaBox,
      kind === 'bug'
        ? chipGroup(AREAS, area, (key) => t(key), (key) => {
            area = key;
            refresh();
          })
        : null,
    );
  function refresh() {
    noteBox.placeholder = t(NOTE_LABEL[kind]);
    preview.textContent = buildReport(kind, areaCode(area), noteBox.value);
    if (direct) send.textContent = t(sending ? 'report_sending' : 'feedback_send');
    // A bug report says enough on its own; an idea or feedback needs the user's words.
    send.disabled = sending || (kind !== 'bug' && !noteBox.value.trim());
  }
  noteBox.addEventListener('input', refresh);
  showAreas();
  refresh();

  openDialog(
    (close) => {
      closeDialog = close;
      return [
        h('h2', null, t('feedback_title')),
        chipGroup(KINDS, kind, (value) => t(KIND_LABEL[value]), (value) => {
          kind = value;
          showAreas();
          refresh();
        }),
        areaBox,
        noteBox,
        h('p', { class: 'muted', style: 'margin:0; font-size:13px' }, t(direct ? 'feedback_hint_direct' : 'feedback_hint')),
        h('span', { class: 'field-label' }, t('report_preview')),
        preview,
        h(
          'div',
          { class: 'dialog-actions' },
          button(t('action_cancel'), close, { kind: 'text' }),
          direct
            ? null
            : button(t('action_copy'), async () => {
                await navigator.clipboard.writeText(preview.textContent ?? '');
                toast(t('action_copied'));
              }, { kind: 'tonal', icon: 'copy' }),
          send,
        ),
      ];
    },
    { wide: true },
  );
}
