import { t } from './i18n';

const UNITS = ['B', 'KB', 'MB', 'GB'];

/** 1536 -> "1.5 KB". One decimal under 10, none above. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** "Just now", "5 min ago", "Yesterday", or a short date. */
export function formatWhen(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return t('time_just_now');
  if (minutes < 60) return t('time_minutes', minutes);
  const today = new Date(now);
  const then = new Date(time);
  if (today.toDateString() === then.toDateString()) return t('time_hours', Math.floor(minutes / 60));
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  if (yesterday.toDateString() === then.toDateString()) return t('time_yesterday');
  return then.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: then.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
}

/** How much smaller a file got, or null when it did not shrink. */
export function sizeSavedPercent(before: number, after: number): number | null {
  if (before <= 0 || after >= before) return null;
  const percent = Math.floor(((before - after) * 100) / before);
  return percent > 0 ? percent : null;
}

/** "report.pdf" + "-small" + ".pdf" -> "report-small.pdf". */
export function renameWith(name: string, suffix: string, extension: string): string {
  const dot = name.lastIndexOf('.');
  const base = (dot > 0 ? name.slice(0, dot) : name) || 'document';
  return `${base}${suffix}${extension}`;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}
