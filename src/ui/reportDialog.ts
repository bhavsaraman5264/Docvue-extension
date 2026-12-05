import { h, replaceChildren } from '../core/dom';
import { currentLanguage, t, type MessageKey } from '../core/i18n';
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
/** Email subject words, like the app's: "Docvue for Chrome new tool idea", "... feedback", "... problem: <area>". */
const SUBJECT: Record<FeedbackKind, string> = { suggest: 'new tool idea', feedback: 'feedback', bug: 'problem' };
const AREAS: MessageKey[] = ['report_zoom', 'report_open', 'report_slow', 'report_crash', 'report_other'];
/** The problem the user picked, in plain English for the email, the same words as the Android app. */
const AREA_TITLE: Record<string, string> = {
  report_zoom: 'Zoom (pages look wrong while zooming)',
  report_open: 'A file would not open',
  report_slow: 'It is slow',
  report_crash: 'It closed or stopped working',
  report_other: 'Something else',
};
const LEVEL_NAME = { info: 'Info', warn: 'Warning', error: 'Error' } as const;
const DONE_MESSAGE: Record<SendOutcome, MessageKey> = { sent: 'report_sent', saved: 'report_saved', failed: 'report_failed' };
/** The email stays short: only the last steps before the report. */
const MAX_EVENTS = 30;

/** Mail apps on Windows drop a mailto link much longer than this; Copy still gives the whole text. */
const MAILTO_LIMIT = 1800;

const product = () => (isExtension() ? 'Docvue for Chrome' : 'Docvue Desktop');

/** "Chrome 131 on Windows", without the rest of the long user agent. */
function browserName(): string {
  const agent = navigator.userAgent;
  const [, engine = 'Browser', major = ''] = /(Edg|OPR|Chrome|Firefox)\/(\d+)/.exec(agent) ?? [];
  const name = { Edg: 'Edge', OPR: 'Opera' }[engine] ?? engine;
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const system = data?.platform || (/Windows|Mac OS|CrOS|Android|Linux/.exec(agent)?.[0] ?? 'unknown system');
  return `${name} ${major} on ${system.replace('CrOS', 'ChromeOS').replace('Mac OS', 'macOS')}`.replace('  ', ' ');
}

/** "5 Dec 2026, 10:15 GMT+5:30", in the computer's time zone. */
const sentTime = () =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'shortOffset',
  }).format(new Date());

/**
 * The short email that reaches support, like the app's BugReportBuilder. The first line is the subject. Idea and
 * feedback carry the message and who sent it; a problem adds the screen, memory and the last steps. Always English.
 * Only safe facts: never file names, passwords or content. The user never sees this text.
 */
export function buildReport(kind: FeedbackKind, area: MessageKey, noteText: string): string {
  const message = noteText.trim();
  const lines = [
    kind === 'bug' ? `${product()} ${SUBJECT.bug}: ${AREA_TITLE[area] ?? AREA_TITLE.report_other}` : `${product()} ${SUBJECT[kind]}`,
    '',
    message ? `Message: ${message}` : 'No message from the user.',
    '',
    `Version ${extensionVersion()} · ${browserName()} · ${currentLanguage() === 'hi' ? 'Hindi' : 'English'}`,
  ];
  if (kind === 'bug') {
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    lines.push(`Screen ${screen.width}x${screen.height} at ${devicePixelRatio}x${memory ? ` · ${memory} GB memory` : ''}`);
  }
  lines.push(`Sent ${sentTime()}`);
  if (kind !== 'bug') return lines.join('\n');
  lines.push('', 'Last steps (oldest first):');
  const events = log.snapshot().slice(-MAX_EVENTS);
  if (events.length === 0) lines.push('(nothing recorded)');
  events.forEach((event) => {
    const at = new Date(event.time).toLocaleTimeString('en-GB', { hour12: false });
    lines.push(`${at}  ${LEVEL_NAME[event.level].padEnd(7)}  ${event.tag.padEnd(8)}  ${event.message}`);
  });
  return lines.join('\n');
}

/**
 * "Help us improve": ideas, feedback and bugs in one dialog, like the app's ReportScreen. Starts on a kind, or on a
 * bug area like 'report_open'. In the extension, Send posts the report straight to Docvue's server. The technical
 * part (version, browser, last steps) is added quietly and not shown: users found it scary.
 */
export function openReportDialog(start: FeedbackKind | MessageKey = 'report_other'): void {
  let kind: FeedbackKind = (KINDS as string[]).includes(start) ? (start as FeedbackKind) : 'bug';
  let area: MessageKey = AREAS.includes(start as MessageKey) ? (start as MessageKey) : 'report_other';
  const direct = reportSender.enabled;
  let sending = false;
  const noteBox = h('textarea', { class: 'input', rows: 4 });
  const areaBox = h('div');
  let closeDialog = () => {};
  // Built at the moment of sending, so "Sent" is the real time.
  const report = () => buildReport(kind, area, noteBox.value);

  const sendDirect = async () => {
    sending = true;
    refresh();
    const outcome = await reportSender.send(kind, report()).catch((): SendOutcome => 'failed');
    sending = false;
    refresh();
    toast(t(DONE_MESSAGE[outcome]), 5000);
    // Not sent: the dialog stays open so the user can try again in a little while.
    if (outcome !== 'failed') closeDialog();
  };
  const sendEmail = () => {
    const text = report();
    const to = encodeURIComponent(SUPPORT_EMAIL);
    const subject = encodeURIComponent(text.split('\n', 1)[0] ?? product());
    const body = encodeURIComponent(text.slice(0, MAILTO_LIMIT));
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
        h(
          'div',
          { class: 'dialog-actions' },
          button(t('action_cancel'), close, { kind: 'text' }),
          direct
            ? null
            : button(t('action_copy'), async () => {
                await navigator.clipboard.writeText(report());
                toast(t('action_copied'));
              }, { kind: 'tonal', icon: 'copy' }),
          send,
        ),
      ];
    },
    { wide: true },
  );
}
