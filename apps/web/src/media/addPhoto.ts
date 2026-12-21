/**
 * The photo pipeline, loaded on first use (a photo is picked, the viewer or
 * the copy flow opens): prepare (images.ts), upload (upload.ts), and what to
 * tell the user when either fails.
 */
import { ApiError } from '../api/client';
import { t, type MessageKey } from '../i18n';
import { errorText } from '../ui/errors';
import { PhotoProblem } from './images';

export { preparePhoto, PhotoProblem } from './images';
export { fetchRemote, uploadPhoto } from './upload';

/** A sentence for a failed photo (PhotoProblem, ApiError or anything else). */
export function photoErrorText(err: unknown): string {
  if (err instanceof PhotoProblem) return t(`photos.error.${err.code}` as MessageKey);
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'quota-exceeded':
      case 'plan-required':
        return t('photos.error.quota');
      case 'unsupported-media-type':
        return t('photos.error.type');
      case 'payload-too-large':
        return t('photos.error.payload');
      case 'forbidden':
        return t('photos.error.forbidden');
      default:
        return errorText(err);
    }
  }
  return errorText(err);
}
