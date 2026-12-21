import { ApiError } from '../api/client';
import { t } from '../i18n';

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
        return err.issues?.[0]?.message ? `${err.message}: ${err.issues[0].message}` : err.message;
      case 'internal':
      case 'bad-response':
        return t('common.error');
      default:
        return err.message || t('common.error');
    }
  }
  return err instanceof Error && err.message ? err.message : t('common.error');
}
