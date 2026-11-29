import type { MessageKey } from './i18n';

/**
 * Every failure the user can see is an AppError with a message key. Low-level errors are mapped
 * once, at the edge, so screens never show raw library messages.
 */
export class AppError extends Error {
  constructor(
    readonly key: MessageKey,
    readonly detail?: unknown,
  ) {
    super(key);
    this.name = 'AppError';
  }
}

/** The file needs a password. `wrong` is true when one was given and failed. */
export class PasswordRequired extends Error {
  constructor(readonly wrong: boolean) {
    super(wrong ? 'wrong password' : 'password required');
    this.name = 'PasswordRequired';
  }
}

export class Cancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'Cancelled';
  }
}

export function messageKeyOf(error: unknown): MessageKey {
  if (error instanceof AppError) return error.key;
  if (error instanceof PasswordRequired) return error.wrong ? 'error_wrong_password' : 'password_title';
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return 'error_too_large';
  if (error instanceof RangeError) return 'error_too_large';
  return 'error_unknown';
}

/** Errors cross the worker boundary as plain objects. */
export interface ErrorPayload {
  kind: 'app' | 'password' | 'cancelled' | 'other';
  key?: MessageKey;
  wrong?: boolean;
  message?: string;
}

export function toPayload(error: unknown): ErrorPayload {
  if (error instanceof AppError) return { kind: 'app', key: error.key };
  if (error instanceof PasswordRequired) return { kind: 'password', wrong: error.wrong };
  if (error instanceof Cancelled) return { kind: 'cancelled' };
  return { kind: 'other', message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
}

export function fromPayload(payload: ErrorPayload): Error {
  switch (payload.kind) {
    case 'app':
      return new AppError(payload.key ?? 'error_unknown');
    case 'password':
      return new PasswordRequired(payload.wrong === true);
    case 'cancelled':
      return new Cancelled();
    default:
      return new AppError('error_unknown', payload.message);
  }
}
