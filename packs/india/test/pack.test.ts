/** The pack as data: validation, registration, and the shape the plan asks for. */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PRIVACY } from '@ft/core';
import { checkPattern, checkRules, type KinshipWord } from '@ft/kinship';
import {
  checkPack,
  clearPacks,
  fieldAllowedIn,
  fieldKey,
  fieldsFor,
  getPack,
  groupForAttribute,
  listPacks,
  loadPack,
  mergePrivacyDefaults,
  resolvePackVariant,
  resolveVariant,
  validatePack,
} from '@ft/packs';
import packJson from '../src/pack.json';
import { INDIA_PACK_ID, INDIA_VARIANTS, REVIEW_NOTE_PREFIX, indiaPack, registerIndiaPack } from '../src/index';

/** Devanagari letters and marks, plus the separators terms use ("ताऊ/चाचा", "चचेरा भाई", "श्री."). */
const DEVANAGARI_TEXT = /^[\u0900-\u097F]+(?:[ /-][\u0900-\u097F]+)*$/;
/** English letters, plus é and the separators terms use ("fiancé(e)", "ex-fiancée", "uncle (father's brother)"). */
const ENGLISH_TEXT = /^[A-Za-z][A-Za-zé '()-]*[A-Za-zé)]$/;

describe('loading', () => {
  it('passes schema validation and the semantic checks', () => {
    expect(() => validatePack(packJson)).not.toThrow();
    expect(checkPack(indiaPack)).toEqual([]);
    expect(checkRules(indiaPack.kinship.rules)).toEqual([]);
    expect(loadPack(structuredClone(packJson))).toEqual(indiaPack);
  });

  it('is frozen all the way down', () => {
    expect(Object.isFrozen(indiaPack)).toBe(true);
    expect(Object.isFrozen(indiaPack.kinship.rules)).toBe(true);
    expect(Object.isFrozen(indiaPack.kinship.rules[0]?.terms)).toBe(true);
    expect(Object.isFrozen(indiaPack.fields[0])).toBe(true);
    expect(() => {
      (indiaPack.kinship.rules[0] as { terms: Record<string, string> }).terms.mr = 'x';
    }).toThrow(TypeError);
  });

  it('a typo in the JSON is rejected (strict schema)', () => {
    const broken = structuredClone(packJson) as unknown as { fields: Array<Record<string, unknown>> };
    (broken.fields[0] as Record<string, unknown>).inherits = 'patrilineal';
    expect(() => validatePack(broken)).toThrow(/inherits/);
  });
});

describe('registration', () => {
  afterEach(() => clearPacks());

  it('registerIndiaPack registers and returns the pack, idempotently', () => {
    expect(getPack('india')).toBeUndefined();
    expect(registerIndiaPack()).toBe(indiaPack);
    expect(registerIndiaPack()).toBe(indiaPack);
    expect(getPack(INDIA_PACK_ID)).toBe(indiaPack);
    expect(listPacks()).toEqual([indiaPack]);
  });

  it('resolves variants through the registry', () => {
    registerIndiaPack();
    expect(resolveVariant('india').variant.id).toBe('mr');
    expect(resolveVariant('india/hi')).toMatchObject({ fullId: 'india/hi', variant: { locale: 'hi-IN' } });
    // Locale-like ids fall back to the language: "mr-IN" → "mr".
    expect(resolvePackVariant(indiaPack, 'mr-IN').variant.id).toBe('mr');
    expect(() => resolveVariant('india/gu')).toThrow(/no variant "gu"/);
  });
});

describe('identity and variants', () => {
  it('is india 1.0.0 with mr, hi and en-IN, defaulting to mr', () => {
    expect(indiaPack.id).toBe('india');
    expect(indiaPack.version).toBe('1.0.0');
    expect(indiaPack.defaultVariant).toBe('mr');
    expect(indiaPack.variants.map((v) => v.id)).toEqual([...INDIA_VARIANTS]);
  });

  it.each([
    ['mr', 'mr-IN', 'hindu-amanta', 'Deva'],
    ['hi', 'hi-IN', 'hindu-purnimanta', 'Deva'],
    ['en-IN', 'en-IN', 'hindu-amanta', 'Latn'],
  ])('%s: locale %s, calendar %s, script %s, left to right', (id, locale, calendar, script) => {
    expect(indiaPack.variants.find((v) => v.id === id)).toMatchObject({ locale, calendar, script, direction: 'ltr' });
  });

  it('declares the Gregorian and both Hindu calendars', () => {
    expect(indiaPack.calendars).toEqual(['gregorian', 'hindu-amanta', 'hindu-purnimanta']);
  });

  it('exposes the link and tie kinds', () => {
    expect(indiaPack.linkKinds).toEqual(['birth', 'adoptive', 'step', 'foster', 'dattak']);
    expect(indiaPack.tieKinds).toEqual(['sworn', 'guardian', 'godparent', 'other']);
  });
});

describe('kinship terms', () => {
  const rules = indiaPack.kinship.rules;

  it('every rule has terms only for this pack\'s variants', () => {
    for (const rule of rules) for (const key of Object.keys(rule.terms)) expect(INDIA_VARIANTS).toContain(key);
  });

  it('Marathi and Hindi terms are written in Devanagari; Indian English in English', () => {
    for (const rule of rules) {
      for (const variant of ['mr', 'hi'] as const) {
        const term = rule.terms[variant];
        if (term !== undefined) expect(term, `${rule.pattern} ${variant}`).toMatch(DEVANAGARI_TEXT);
      }
      const english = rule.terms['en-IN'];
      if (english !== undefined) expect(english, rule.pattern).toMatch(ENGLISH_TEXT);
    }
  });

  it('fallback words cover every step for every variant, in the variant\'s script (plain and oblique forms)', () => {
    const { words, self } = indiaPack.kinship.fallback;
    const keys = [
      'F', 'M', 'P', 'S', 'D', 'C', 'B', 'Z', 'Sb', 'H', 'W', 'Sp', 'eB', 'yB', 'eZ', 'yZ', 'eSb', 'ySb',
      // Engagements: a fiancé(e), and the ex-fiancé(e) of a broken engagement.
      'H~engaged', 'W~engaged', 'Sp~engaged', 'H~engaged~former', 'W~engaged~former', 'Sp~engaged~former',
    ];
    const forms = (w: KinshipWord): string[] => (typeof w === 'string' ? [w] : [w.word, ...(w.oblique !== undefined ? [w.oblique] : [])]);
    for (const variant of INDIA_VARIANTS) {
      const table = words[variant] as Record<string, KinshipWord>;
      expect(Object.keys(table).sort()).toEqual([...keys].sort());
      for (const w of Object.values(table)) for (const f of forms(w)) expect(f).toMatch(variant === 'en-IN' ? /^[a-zé ()-]+$/ : DEVANAGARI_TEXT);
      expect(self[variant]).toBeTruthy();
    }
    // Indian English words have no oblique forms.
    for (const w of Object.values(words['en-IN'] ?? {})) expect(typeof w).toBe('string');
  });

  it('possessive templates agree with the possessed word in Marathi and Hindi', () => {
    const { possessive } = indiaPack.kinship.fallback;
    expect(possessive['en-IN']).toBe("{owner}'s {thing}");
    // Marathi: the suffix joins the owner's oblique form; च्या whenever the phrase owns a further possessive.
    expect(possessive.mr).toEqual({ m: '{owner}चा {thing}', f: '{owner}ची {thing}', n: '{owner}चे {thing}', oblique: '{owner}च्या {thing}' });
    // Hindi: का / की, and के for a masculine (or sex-neutral) word that owns a further possessive.
    expect(possessive.hi).toEqual({
      m: '{owner} का {thing}',
      f: '{owner} की {thing}',
      n: '{owner} के {thing}',
      oblique: { m: '{owner} के {thing}', f: '{owner} की {thing}', n: '{owner} के {thing}' },
    });
  });

  it('covers the relationships the plan lists', () => {
    const patterns = new Set(rules.map((r) => r.pattern));
    for (const p of [
      'F', 'M', 'F.F', 'F.M', 'M.F', 'M.M', 'F.F.F', 'F.F.M', 'M.F.F', 'M.F.M',
      'F.eB', 'F.yB', 'F.B', 'F.eB.W', 'F.yB.W', 'F.B.W', 'F.Z', 'F.Z.H', 'M.B', 'M.B.W', 'M.Z', 'M.Z.H',
      'eB', 'yB', 'eZ', 'yZ', 'eB.W', 'B.W', 'Z.H', 'S', 'D', 'S.W', 'D.H', 'S.S', 'S.D', 'D.S', 'D.D',
      'B.S', 'B.D', 'Z.S', 'Z.D', 'F.B.S', 'F.B.D', 'F.Z.S', 'F.Z.D', 'M.B.S', 'M.B.D', 'M.Z.S', 'M.Z.D',
      'Spo.F', 'Spo.M', 'W.B', 'W.Z', 'W.Z.H', 'H.eB', 'H.yB', 'H.Z', 'H.eB.W', 'H.yB.W', 'H.B.W',
    ]) {
      expect(patterns, p).toContain(p);
    }
  });

  it('in-law rules that assume a husband or a wife carry a viewer-sex condition', () => {
    // Every variant: Indian English co-brother/co-sister assume the viewer's sex as much as साडू/जाऊ do.
    // Qualifiers ("H~current") do not change that. Labels that name the spouse outright ("ex-husband's son",
    // "husband's ex-wife") assume nothing about the viewer, so they need no condition.
    const namesTheSpouse = /^(?:ex-)?(?:husband|wife|spouse)'s /;
    let checked = 0;
    for (const rule of rules) {
      const first = rule.pattern.split('.')[0]?.replace(/~.*$/, '');
      if ((first === 'H' || first === 'W') && rule.pattern.includes('.') && !namesTheSpouse.test(rule.terms['en-IN'] ?? '')) {
        expect(rule.when?.viewerSex, rule.pattern).toBe(first === 'H' ? 'female' : 'male');
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('qualified rules come before the unqualified rule for the same path (first match wins)', () => {
    rules.forEach((rule, i) => {
      if (!rule.pattern.includes('~')) return;
      expect(checkPattern(rule.pattern), rule.pattern).toBeNull();
      const plain = rule.pattern.replace(/~[a-z]+/g, '');
      const j = rules.findIndex((r) => r.pattern === plain && JSON.stringify(r.when ?? {}) === JSON.stringify(rule.when ?? {}));
      if (j >= 0) expect(i, `${rule.pattern} must come before ${plain}`).toBeLessThan(j);
    });
  });
});

describe('review metadata', () => {
  const rules = indiaPack.kinship.rules;

  it('every rule is a draft with a confidence for each variant it names (a describe rule: for every variant)', () => {
    for (const rule of rules) {
      expect(rule.review?.status, rule.pattern).toBe('draft');
      // A describe rule answers every variant with the description; its confidence is in that choice.
      const named = rule.describe === true ? [...INDIA_VARIANTS, ...Object.keys(rule.terms)] : Object.keys(rule.terms);
      expect(Object.keys(rule.review?.confidence ?? {}).sort(), rule.pattern).toEqual([...new Set(named)].sort());
    }
  });

  it('confidence lives in the review field, not in the note text', () => {
    for (const rule of rules) {
      if (rule.note === undefined) continue;
      expect(rule.note.toLowerCase(), rule.pattern).not.toContain(REVIEW_NOTE_PREFIX);
      expect(rule.note, rule.pattern).not.toMatch(/\((?:mr|hi|en-IN): (?:low|medium|high)/);
      // Human-readable: a sentence, not a code.
      expect(rule.note, rule.pattern).toMatch(/^[A-Z\u0900-\u097F].*[.)]$/);
    }
  });

  it('every term rated below high has a note saying why', () => {
    const unsure = rules.filter((r) => Object.values(r.review?.confidence ?? {}).some((c) => c !== 'high'));
    expect(unsure.length).toBeGreaterThan(20);
    for (const rule of unsure) expect(rule.note, rule.pattern).toBeTruthy();
  });
});

describe('names', () => {
  it('pack-level rules (hi, en-IN)', () => {
    expect(indiaPack.names).toMatchObject({
      display: { full: ['honorific', 'given', 'middle', 'father-name', 'husband-name', 'surname'], short: ['given'] },
      preferKind: ['married', 'birth'],
      preferKindBySex: { male: ['birth'] },
      scripts: ['Deva', 'Latn'],
    });
    expect(indiaPack.names.computed).toBeUndefined();
  });

  it('mr overrides with the computed Marathi pattern', () => {
    const mr = indiaPack.variants.find((v) => v.id === 'mr')?.names;
    expect(mr?.display.full).toEqual(['given', 'father-name', 'husband-name', 'surname']);
    expect(mr?.display.short).toEqual(['given']);
    // A dattak (or adopted) child's father is the adoptive one; a widow counts as married and keeps her late husband's name.
    const fatherLinks = ['dattak', 'adoptive', 'birth'];
    const married = ['current', 'widowed'];
    expect(mr?.computed).toEqual([
      { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'always', sex: 'male', linkKinds: fatherLinks },
      { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried', statuses: married, linkKinds: fatherLinks },
      { part: 'husband-name', from: 'latest-husband', sourcePart: 'given', when: 'married', sex: 'female', statuses: married },
    ]);
    expect(indiaPack.variants.filter((v) => v.names !== undefined).map((v) => v.id)).toEqual(['mr']);
  });
});

describe('fields', () => {
  const field = (key: string) => {
    const f = indiaPack.fields.find((x) => x.key === key);
    if (!f) throw new Error(`no field ${key}`);
    return f;
  };

  it('defines gotra, kuldevi, kuldevata and native place, labelled in en, mr-IN and hi-IN', () => {
    expect(indiaPack.fields.map((f) => f.key)).toEqual(['gotra', 'kuldevi', 'kuldevata', 'native-place']);
    for (const f of indiaPack.fields) expect(Object.keys(f.label).sort()).toEqual(['en', 'hi-IN', 'mr-IN']);
    expect(fieldKey(indiaPack, field('native-place'))).toBe('india.native-place');
  });

  it('gotra is special, patrilineal, kept on marriage, and not offered in the EEA, the UK or Saudi Arabia', () => {
    expect(field('gotra')).toMatchObject({ sensitivity: 'special', group: 'special', inherit: 'patrilineal', keepOnMarriage: true });
    for (const region of ['DE', 'FR', 'NO', 'EEA', 'GB', 'SA']) expect(fieldAllowedIn(field('gotra'), region), region).toBe(false);
    for (const region of ['IN', 'US', 'AE', undefined]) expect(fieldAllowedIn(field('gotra'), region)).toBe(true);
    expect(fieldsFor(indiaPack, 'DE').map((f) => f.key)).toEqual(['kuldevi', 'kuldevata', 'native-place']);
    expect(fieldsFor(indiaPack, 'IN')).toHaveLength(4);
  });

  it('kuldevi and kuldevata are special, patrilineal, and follow the husband after marriage', () => {
    for (const key of ['kuldevi', 'kuldevata']) {
      expect(field(key)).toMatchObject({ sensitivity: 'special', group: 'special', inherit: 'patrilineal', keepOnMarriage: false, type: 'text' });
    }
  });

  it('native place is a normal, patrilineal place attribute kept on marriage', () => {
    expect(field('native-place')).toMatchObject({ sensitivity: 'normal', group: 'attributes', type: 'place', inherit: 'patrilineal', keepOnMarriage: true });
  });

  it('attribute keys land in the right privacy group', () => {
    expect(groupForAttribute([indiaPack], 'india.gotra', 'special')).toBe('special');
    // A special field stored without the special flag must not become less private.
    expect(groupForAttribute([indiaPack], 'india.gotra', 'normal')).toBe('special');
    expect(groupForAttribute([indiaPack], 'india.native-place', 'normal')).toBe('attributes');
  });

  it('ships no caste or community field', () => {
    const banned = /caste|community|jati|varna|sub-?caste|जात|जाति|समाज|वर्ण/i;
    for (const f of indiaPack.fields) {
      expect(f.key).not.toMatch(banned);
      for (const label of Object.values(f.label)) expect(label).not.toMatch(banned);
    }
  });
});

describe('reminders', () => {
  const reminder = (id: string) => indiaPack.reminders.find((r) => r.id === id);

  it('offers the seven reminders with their defaults', () => {
    expect(indiaPack.reminders.map((r) => [r.id, r.defaultOn])).toEqual([
      ['birthday-gregorian', true],
      ['birthday-tithi', false],
      ['shraddha', true],
      ['death-anniversary-gregorian', false],
      ['wedding-anniversary', true],
      ['pitru-paksha', true],
      ['sarva-pitri-amavasya', true],
    ]);
  });

  it('sources, observances and lead days', () => {
    expect(reminder('birthday-gregorian')).toMatchObject({ source: { kind: 'event', eventType: 'birth', observeBy: 'gregorian' }, leadDays: [1, 0] });
    expect(reminder('birthday-tithi')).toMatchObject({ source: { kind: 'event', eventType: 'birth', observeBy: 'hindu' }, tithiObservance: 'sunrise' });
    expect(reminder('shraddha')).toMatchObject({ source: { kind: 'event', eventType: 'death', observeBy: 'hindu' }, tithiObservance: 'aparahna', leadDays: [7, 1] });
    expect(reminder('death-anniversary-gregorian')).toMatchObject({ source: { kind: 'event', eventType: 'death', observeBy: 'gregorian' } });
    expect(reminder('wedding-anniversary')).toMatchObject({ source: { kind: 'event', eventType: 'marriage', observeBy: 'gregorian' } });
    expect(reminder('pitru-paksha')).toMatchObject({ source: { kind: 'fixed', observance: 'pitru-paksha-start' }, leadDays: [7, 1] });
    expect(reminder('sarva-pitri-amavasya')).toMatchObject({ source: { kind: 'fixed', observance: 'sarva-pitri-amavasya' }, leadDays: [3, 0] });
  });

  it('labels every reminder in en, mr-IN and hi-IN', () => {
    for (const r of indiaPack.reminders) expect(Object.keys(r.label).sort()).toEqual(['en', 'hi-IN', 'mr-IN']);
  });
});

describe('privacy defaults', () => {
  it('living adults: contact to admins, special-category fields to the person', () => {
    expect(indiaPack.privacyDefaults?.livingAdult).toEqual({ contact: 'admins', special: 'self' });
  });

  it('minors: names and relationships to members, everything else narrower', () => {
    const minor = indiaPack.privacyDefaults?.minor ?? {};
    expect(minor.names).toBe('members');
    expect(minor.relationships).toBe('members');
    for (const g of ['dates', 'places', 'contact', 'attributes', 'media', 'notes'] as const) expect(minor[g]).toBe('admins');
    expect(minor.special).toBe('self');
  });

  it('merged with core defaults, the pack never widens an audience', () => {
    const merged = mergePrivacyDefaults(DEFAULT_PRIVACY, [indiaPack]);
    expect(merged.livingAdult.contact).toBe('admins');
    expect(merged.livingAdult.special).toBe('self');
    expect(merged.livingAdult.names).toBe('members');
    expect(merged.minor.dates).toBe('admins');
    expect(merged.minor.names).toBe('members');
    expect(merged.deceased).toEqual(DEFAULT_PRIVACY.deceased);
  });
});
