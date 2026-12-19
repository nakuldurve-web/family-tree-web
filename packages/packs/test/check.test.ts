import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { checkPack, type CulturePack } from '../src/index';
import { testPack } from './fixtures';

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
