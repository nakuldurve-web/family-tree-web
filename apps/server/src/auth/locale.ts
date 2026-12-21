import { LocaleSchema } from '@ft/api-contract';

/**
 * The most preferred valid language tag of an Accept-Language header,
 * canonicalised ("hi-in" → "hi-IN"), or `fallback`.
 */
export function preferredLocale(header: string | null | undefined, fallback = 'en'): string {
  if (!header) return fallback;
  const candidates = header
    .split(',')
    .slice(0, 32)
    .map((part, index) => {
      const [tag = '', ...params] = part.split(';');
      let q = 1;
      for (const p of params) {
        const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
        if (m) q = Number(m[1]);
      }
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((c) => c.tag !== '' && c.tag !== '*' && c.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const c of candidates) {
    try {
      const [canonical] = Intl.getCanonicalLocales(c.tag);
      if (canonical && LocaleSchema.safeParse(canonical).success) return canonical;
    } catch {
      // not a well-formed tag
    }
  }
  return fallback;
}

/** The two-letter country Cloudflare derived from the client address, if usable. */
export function requestCountry(req: Request): string | null {
  const cf = (req as Request & { cf?: { country?: unknown } }).cf;
  const country = cf?.country;
  // XX: unknown; T1: Tor.
  return typeof country === 'string' && /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1' ? country : null;
}
