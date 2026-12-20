import { MAX_REQUEST_BODY_BYTES } from '@ft/api-contract';
import { ApiError } from './errors';

const JSON_TYPE = /^application\/json\s*(;|$)/i;

/**
 * Reads a JSON request body: requires Content-Type application/json (415),
 * stops reading past `max` bytes (413), and refuses empty, non-UTF-8 or
 * malformed bodies (400).
 */
export async function readJsonBody(req: Request, max = MAX_REQUEST_BODY_BYTES): Promise<unknown> {
  const type = req.headers.get('Content-Type');
  if (type === null || !JSON_TYPE.test(type.trim())) throw new ApiError('unsupported-media-type', 'send the body as application/json');
  if (!req.body) throw new ApiError('bad-request', 'a JSON body is required');
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new ApiError('payload-too-large', `request bodies are limited to ${max} bytes`);
    }
    chunks.push(value);
  }
  if (total === 0) throw new ApiError('bad-request', 'a JSON body is required');
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ApiError('bad-request', 'the body is not valid UTF-8');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError('bad-request', 'the body is not valid JSON');
  }
}
