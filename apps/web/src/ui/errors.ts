import { ApiError } from '../api/client';
import { localMessage, t } from '../i18n';

/** "3 minutes" / "a minute" for a Retry-After in seconds. */
export function waitText(seconds: number | undefined): string {
  if (seconds === undefined || seconds <= 60) return t('common.aMinute');
  return t('common.minutes', { n: Math.ceil(seconds / 60) });
}

/** A message to show for a failed request. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'network':
        return t('common.network');
      case 'rate-limited':
        return t('common.rateLimited', { wait: waitText(err.retryAfter) });
      case 'validation-failed':
        return localMessage(err.issues?.[0]?.message ? `${err.message}: ${err.issues[0].message}` : err.message, err.code);
      case 'internal':
      case 'bad-response':
        return t('common.error');
      default:
        return localMessage(err.message || t('common.error'), err.code);
    }
  }
  return err instanceof Error && err.message ? localMessage(err.message) : t('common.error');
}
