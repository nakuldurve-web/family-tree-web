import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { checkRules } from '@ft/kinship';
import { checkPack, validatePack, type CulturePack } from '../src/index';
import { richPack, testPack } from './fixtures';

function withPack(edit: (p: CulturePack) => void): string[] {
  const p = testPack();
  edit(p);
  return checkPack(p);
}

describe('checkPack', () => {
  it('a clean pack has no problems', () => {
    expect(checkPack(testPack())).toEqual([]);
  });

  it('does not mutate the pack', () => {
    const p = testPack();
    p.variants.push({ ...p.variants[0]!, id: 'mr' });
    const before = JSON.stringify(p);
    checkPack(p);
    expect(JSON.stringify(p)).toBe(before);
  });

  describe('kinship patterns', () => {
    it('reports each invalid pattern with its rule index', () => {
      const problems = withPack((p) => {
        p.kinship.rules[0]!.pattern = 'F..B';
        p.kinship.rules[2]!.pattern = 'X.Y';
      });
      expect(problems).toHaveLength(2);
      expect(problems[0]).toMatch(/^kinship\.rules\[0\]\.pattern: invalid pattern "F\.\.B"/);
      expect(problems[1]).toMatch(/^kinship\.rules\[2\]\.pattern: invalid pattern "X\.Y": unknown step "X"/);
    });

    it('accepts the full grammar', () => {
      expect(
        withPack((p) => {
          p.kinship.rules = ['(F|M).eZ', 'Par.Sib.Ch', '*.Spo', 'M.eSib', ' F . yB '].map((pattern) => ({ pattern, terms: { mr: 'x' } }));
        }),
      ).toEqual([]);
    });
  });

  describe('rule terms', () => {
    it('a rule without any term can never label anything', () => {
      expect(withPack((p) => (p.kinship.rules[1]!.terms = {}))).toEqual(['kinship.rules[1].terms: the rule has no terms']);
    });

    it('a whitespace-only term is reported (kinship treats it as missing)', () => {
      expect(withPack((p) => (p.kinship.rules[0]!.terms = { mr: '  ', hi: 'pitaji' }))).toEqual([
        'kinship.rules[0].terms.mr: the term is blank',
      ]);
    });
  });

  describe('term keys', () => {
    it('rejects a term key that is not a variant', () => {
      expect(withPack((p) => (p.kinship.rules[0]!.terms = { mr: 'baba', gu: 'bapuji' }))).toEqual([
        'kinship.rules[0].terms.gu: "gu" is not a variant of this pack',
      ]);
    });

    it('accepts bare ids, language prefixes and pack-qualified ids', () => {
      expect(withPack((p) => (p.kinship.rules[0]!.terms = { mr: 'a', 'en-IN': 'b', en: 'c', 'testpack/hi': 'd' }))).toEqual([]);
    });

    it('a prefix must be a prefix of a variant, not an extension of one', () => {
      expect(withPack((p) => (p.kinship.rules[0]!.terms = { 'mr-IN': 'a' }))).toEqual([
        'kinship.rules[0].terms["mr-IN"]: "mr-IN" is not a variant of this pack',
      ]);
    });

    it('another pack’s qualified id is unknown', () => {
      expect(withPack((p) => (p.kinship.rules[0]!.terms = { 'other/mr': 'a' }))).toHaveLength(1);
    });
  });

  describe('fallback descriptions', () => {
    it('reports missing words, possessive and self per variant', () => {
      const problems = withPack((p) => {
        delete p.kinship.fallback.words.hi;
        delete p.kinship.fallback.possessive.mr;
        delete p.kinship.fallback.self.en;
      });
      expect([...problems].sort()).toEqual([
        'kinship.fallback.possessive: no possessive template for variant "mr"',
        'kinship.fallback.self: no self word for variant "en-IN"',
        'kinship.fallback.words: no fallback words for variant "hi"',
      ]);
    });

    it('a language prefix covers a regional variant ("en" for "en-IN")', () => {
      expect(withPack((p) => {
        p.kinship.fallback.self = { mr: 'a', hi: 'b', en: 'c' };
      })).toEqual([]);
    });

    it('an empty word table does not count as words for its variant', () => {
      expect(withPack((p) => (p.kinship.fallback.words.hi = {}))).toEqual(['kinship.fallback.words: no fallback words for variant "hi"']);
    });

    it('whitespace-only words, possessive and self count as missing (kinship ignores them)', () => {
      const problems = withPack((p) => {
        p.kinship.fallback.words.hi = { F: '  ', M: ' ' };
        p.kinship.fallback.possessive.hi = '   ';
        p.kinship.fallback.self.mr = ' ';
      });
      expect([...problems].sort()).toEqual([
        'kinship.fallback.possessive: no possessive template for variant "hi"',
        'kinship.fallback.self: no self word for variant "mr"',
        'kinship.fallback.words: no fallback words for variant "hi"',
      ]);
    });

    it('a possessive template must use both {owner} and {thing}', () => {
      expect(withPack((p) => {
        p.kinship.fallback.possessive.hi = '{owner} ke';
        p.kinship.fallback.possessive.en = 'of {thing}';
      })).toEqual([
        'kinship.fallback.possessive.hi: template "{owner} ke" must contain both {owner} and {thing}',
        'kinship.fallback.possessive.en: template "of {thing}" must contain both {owner} and {thing}',
      ]);
    });

    it('English does not stand in for other languages', () => {
      expect(withPack((p) => {
        p.kinship.fallback.words = { en: { F: 'father' } };
      })).toEqual([
        'kinship.fallback.words: no fallback words for variant "mr"',
        'kinship.fallback.words: no fallback words for variant "hi"',
      ]);
    });
  });

  describe('variants', () => {
    it('duplicate variant ids', () => {
      expect(withPack((p) => p.variants.push({ ...p.variants[1]! }))).toEqual(['variants: duplicate variant id "hi"']);
    });

    it('a default variant that does not exist', () => {
      expect(withPack((p) => (p.defaultVariant = 'gu'))).toEqual([
        'defaultVariant: "gu" is not one of the pack\'s variants (mr, hi, en-IN)',
      ]);
    });

    it('a variant calendar the pack does not declare', () => {
      expect(withPack((p) => (p.calendars = ['gregorian', 'hindu-amanta']))).toEqual([
        'variants[1].calendar: "hindu-purnimanta" is not declared in the pack\'s calendars',
      ]);
    });
  });

  describe('fields', () => {
    it('duplicate field keys', () => {
      expect(withPack((p) => p.fields.push({ ...p.fields[0]! }))).toEqual(['fields: duplicate field key "gotra"']);
    });

    it.each(['Gotra', '1st', 'native_place', 'a.b', '-x', ''])('rejects the key %j', (key) => {
      const problems = withPack((p) => (p.fields[1]!.key = key));
      expect(problems).toContain(`fields[1].key: "${key}" must start with a lower-case letter and contain only a-z, 0-9 and "-"`);
    });

    it.each(['birth-star', 'native-place', 'k2', 'a-b-c'])('accepts the key %j', (key) => {
      expect(withPack((p) => (p.fields[1]!.key = key))).toEqual([]);
    });

    it('a select field without options', () => {
      expect(withPack((p) => delete p.fields[2]!.options)).toEqual(['fields[2].options: a select field needs at least one option']);
      expect(withPack((p) => (p.fields[2]!.options = []))).toEqual(['fields[2].options: a select field needs at least one option']);
    });

    it('duplicate option values', () => {
      expect(withPack((p) => p.fields[2]!.options!.push({ value: 'ekvira', label: { en: 'Again' } }))).toEqual([
        'fields[2].options: duplicate option value "ekvira"',
      ]);
    });

    it('options on a non-select field', () => {
      expect(withPack((p) => (p.fields[0]!.options = [{ value: 'x', label: { en: 'X' } }]))).toEqual([
        'fields[0].options: options are only used by select fields, not "text"',
      ]);
    });

    it('a special-category field outside the special group', () => {
      expect(withPack((p) => (p.fields[0]!.group = 'attributes'))).toEqual([
        'fields[0].group: a special-category field must be in the "special" group, not "attributes"',
      ]);
    });
  });

  describe('reminders and calendars', () => {
    it('a hindu event reminder needs a hindu calendar', () => {
      const problems = withPack((p) => {
        p.calendars = ['gregorian'];
        for (const v of p.variants) v.calendar = 'gregorian';
      });
      expect(problems).toEqual([
        'reminders[1].source.observeBy: "hindu" needs one of the calendars hindu-amanta, hindu-purnimanta, which the pack does not declare',
        'reminders[4].source.observance: "pitru-paksha-start" needs one of the calendars hindu-amanta, hindu-purnimanta, which the pack does not declare',
        'reminders[5].source.observance: "sarva-pitri-amavasya" needs one of the calendars hindu-amanta, hindu-purnimanta, which the pack does not declare',
      ]);
    });

    it('either Hindu calendar satisfies a hindu reminder', () => {
      expect(withPack((p) => {
        p.calendars = ['gregorian', 'hindu-purnimanta'];
        p.variants[0]!.calendar = 'hindu-purnimanta';
      })).toEqual([]);
    });

    it('a gregorian reminder needs the gregorian calendar', () => {
      const problems = withPack((p) => {
        p.calendars = ['hindu-amanta', 'hindu-purnimanta'];
        p.variants[2]!.calendar = 'hindu-amanta';
      });
      expect(problems).toEqual([
        'reminders[0].source.observeBy: "gregorian" needs one of the calendars gregorian, which the pack does not declare',
        'reminders[2].source.observeBy: "gregorian" needs one of the calendars gregorian, which the pack does not declare',
        'reminders[3].source.observeBy: "gregorian" needs one of the calendars gregorian, which the pack does not declare',
      ]);
    });

    it('fixed observances of other cultures need their calendar', () => {
      const problems = withPack((p) => {
        p.reminders.push(
          { id: 'chuseok', label: { en: 'Chuseok' }, source: { kind: 'fixed', observance: 'chuseok' }, defaultOn: false, leadDays: [] },
          { id: 'muertos', label: { en: 'Día de Muertos' }, source: { kind: 'fixed', observance: 'dia-de-muertos' }, defaultOn: false, leadDays: [] },
        );
      });
      expect(problems).toEqual([
        'reminders[6].source.observance: "chuseok" needs one of the calendars korean-lunar, which the pack does not declare',
      ]);
    });

    it('duplicate reminder ids and lead days', () => {
      const problems = withPack((p) => {
        p.reminders.push({ ...p.reminders[0]!, leadDays: [1, 1] });
      });
      expect(problems).toEqual(['reminders: duplicate reminder id "birthday"', 'reminders[6].leadDays: duplicate lead day 1']);
    });
  });

  describe('kinship qualifiers, review metadata and gendered fallbacks', () => {
    function withRich(edit: (p: CulturePack) => void): string[] {
      const p = richPack();
      edit(p);
      return checkPack(p);
    }

    it('the rich pack is clean, and kinship agrees about its rules', () => {
      expect(checkPack(richPack())).toEqual([]);
      expect(checkPack(validatePack(JSON.parse(JSON.stringify(richPack()))))).toEqual([]);
      expect(checkRules(richPack().kinship.rules)).toEqual([]);
    });

    it.each(['F~step', 'Par~nonbirth', '(F|M)~adoptive', '(F~step|M~adoptive)', 'F.eB~half', 'Sib~full.Ch', 'Spo~widowed', 'H~former', 'W~current', 'Ch~dattak', 'eB~step', 'Sib~nonbirth'])(
      'accepts the qualified pattern %j',
      (pattern) => {
        expect(withRich((p) => (p.kinship.rules[0]!.pattern = pattern))).toEqual([]);
      },
    );

    it.each([
      // Link kinds apply to sibling steps too ("B~step" is a stepbrother), never to spouse steps.
      ['H~step', /qualifier/],
      ['B~former', /qualifier/],
      ['F~bogus', /bogus/],
      ['F~step~birth', /qualifier/],
      ['*~half', /qualifier/],
      ['H~half', /qualifier/],
      ['(F~step|M)~adoptive', /qualifier/],
      ['~F', /./],
      ['F~', /./],
    ])('reports the bad qualified pattern %j with kinship\'s message', (pattern, message) => {
      const problems = withRich((p) => (p.kinship.rules[0]!.pattern = pattern));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^kinship\.rules\[0\]\.pattern: /);
      expect(problems[0]).toMatch(message);
      // The message is kinship's own (checkRules says the same about the rule).
      const fromKinship = checkRules([{ pattern, terms: { mr: 'x' } }]);
      expect(fromKinship).toHaveLength(1);
      expect(problems[0]).toBe(`kinship.rules[0].pattern: ${fromKinship[0]!.replace(/^rule 1: /, '')}`);
    });

    it('review confidence keys must name variants of the pack', () => {
      expect(withRich((p) => (p.kinship.rules[0]!.review = { status: 'reviewed', confidence: { mr: 'high', gu: 'low', 'testpack/hi': 'low', en: 'medium' } }))).toEqual([
        'kinship.rules[0].review.confidence.gu: "gu" is not a variant of this pack',
      ]);
    });

    it('problems only kinship knows about are reported against the rule (unvalidated packs)', () => {
      const problems = withRich((p) => {
        (p.kinship.rules[1] as { review: unknown }).review = { status: 'approved', reviewer: 'x' };
      });
      expect(problems).toEqual([
        'kinship.rules[1]: review.status must be draft, reviewed or disputed',
        'kinship.rules[1]: unknown review field review.reviewer (supported: status, confidence, by, note)',
      ]);
    });

    it('a gendered possessive counts as a template for its variant; one without usable m and f does not', () => {
      expect(withRich((p) => (p.kinship.fallback.possessive = { mr: { m: '{owner}चा {thing}', f: '{owner}ची {thing}' }, hi: '{owner} के {thing}', en: "{owner}'s {thing}" }))).toEqual([]);
      const problems = withRich((p) => {
        p.kinship.fallback.possessive.mr = { m: '{owner}चा {thing}', f: '  ' };
        (p.kinship.fallback.possessive as Record<string, unknown>).hi = { m: '{owner} का {thing}' };
      });
      expect([...problems].sort()).toEqual([
        'kinship.fallback.possessive: no possessive template for variant "hi"',
        'kinship.fallback.possessive: no possessive template for variant "mr"',
      ]);
    });

    it('every template of a gendered possessive must use both {owner} and {thing}', () => {
      const problems = withRich((p) => {
        p.kinship.fallback.possessive.mr = { m: '{owner}चा', f: '{owner}ची {thing}', n: '{thing}', oblique: { m: '{owner}च्या {thing}', f: 'च्या {thing}', n: '{owner}च्या' } };
        p.kinship.fallback.possessive.hi = { m: '{owner} का {thing}', f: '{owner} की {thing}', oblique: '{owner} के' };
      });
      expect(problems).toEqual([
        'kinship.fallback.possessive.mr.m: template "{owner}चा" must contain both {owner} and {thing}',
        'kinship.fallback.possessive.mr.n: template "{thing}" must contain both {owner} and {thing}',
        'kinship.fallback.possessive.mr.oblique.f: template "च्या {thing}" must contain both {owner} and {thing}',
        'kinship.fallback.possessive.mr.oblique.n: template "{owner}च्या" must contain both {owner} and {thing}',
        'kinship.fallback.possessive.hi.oblique: template "{owner} के" must contain both {owner} and {thing}',
      ]);
    });

    it('word objects count as words; ones without usable text do not', () => {
      expect(withRich((p) => (p.kinship.fallback.words.hi = { F: { word: 'पिता' } }))).toEqual([]);
      expect(withRich((p) => (p.kinship.fallback.words.hi = { F: { word: '  ', oblique: 'पिता' }, M: ' ' }))).toEqual([
        'kinship.fallback.words: no fallback words for variant "hi"',
      ]);
    });
  });

  describe('name rules', () => {
    function withRich(edit: (p: CulturePack) => void): string[] {
      const p = richPack();
      edit(p);
      return checkPack(p);
    }

    it('linkKinds on a rule that reads no parents is reported (it would be ignored)', () => {
      expect(withRich((p) => (p.names.computed![2]!.linkKinds = ['adoptive']))).toEqual([
        'names.computed[2].linkKinds: only rules that read parents (birth-father, birth-mother, paternal-line) use linkKinds, not "latest-husband"',
      ]);
    });

    it('statuses on a rule that applies always and reads no unions is reported; variant rules are checked too', () => {
      const problems = withRich((p) => {
        p.names.computed![0]!.statuses = ['current'];
        p.variants[2]!.names!.computed = [{ part: 'husband-name', from: 'current-husband', sourcePart: 'given', when: 'married', linkKinds: ['birth'] }];
      });
      expect(problems).toEqual([
        'names.computed[0].statuses: the rule applies "always" and does not read unions, so statuses is never used',
        'variants[2].names.computed[0].linkKinds: only rules that read parents (birth-father, birth-mother, paternal-line) use linkKinds, not "current-husband"',
      ]);
    });

    it('statuses are used by married/unmarried rules and by latest-husband', () => {
      expect(withRich((p) => {
        p.names.computed![2]!.when = 'always';
        p.names.computed![1]!.statuses = ['current'];
      })).toEqual([]);
    });
  });

  it('a pack id that collides with core\'s attribute namespaces is reported', () => {
    for (const id of ['contact', 'custom']) {
      expect(withPack((p) => (p.id = id))).toEqual([`id: "${id}" is reserved: attribute keys "${id}.*" have a meaning of their own in core`]);
    }
  });

  it('a field group that cannot hold a value is reported (core rejects it on attributes)', () => {
    expect(withPack((p) => (p.fields[1]!.group = 'media'))).toEqual([
      'fields[1].group: "media" describes files or links, not a field value; use names, dates, places, contact, attributes, special or notes',
    ]);
    expect(withPack((p) => (p.fields[4]!.group = 'relationships'))).toEqual([
      'fields[4].group: "relationships" describes files or links, not a field value; use names, dates, places, contact, attributes, special or notes',
    ]);
  });

  it('collects problems from every class at once', () => {
    const problems = withPack((p) => {
      p.kinship.rules[0]!.pattern = '';
      p.kinship.rules[1]!.terms = { xx: 'y' };
      p.defaultVariant = 'nope';
      p.fields[1]!.key = 'Bad';
      p.fields[2]!.options = [];
      p.calendars = ['gregorian', 'hindu-amanta'];
      delete p.kinship.fallback.self.hi;
    });
    expect(problems.length).toBe(7);
  });

  it('reports one problem per duplicated id, however many copies (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (copies) => {
        const problems = withPack((p) => {
          for (let i = 0; i < copies; i++) p.fields.push({ ...p.fields[1]! });
        });
        expect(problems).toEqual(['fields: duplicate field key "native-place"']);
      }),
    );
  });
});
