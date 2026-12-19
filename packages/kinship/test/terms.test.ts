import { describe, expect, it } from 'vitest';
import {
  bareVariant,
  describePath,
  overridesFromState,
  stepWords,
  termForPath,
  variantCandidates,
  variantsMatch,
  type KinPath,
  type KinStep,
  type KinTermOverride,
  type KinshipFallback,
  type KinshipRuleSet,
} from '../src/index';
import { RULES, TreeBuilder } from './fixtures';

function path(key: string, viewerSex: KinPath['viewerSex'] = 'male', targetSex: KinPath['targetSex'] = 'male'): KinPath {
  const steps: KinStep[] =
    key === ''
      ? []
      : key.split('.').map((tok, i) => {
          const m = /^([eyu]?)(.+)$/.exec(tok) as RegExpExecArray;
          const code = m[2] as KinStep['code'];
          return code === 'B' || code === 'Z' || code === 'Sb' ? { code, age: (m[1] || 'u') as KinStep['age'], personId: `p${i}` } : { code, personId: `p${i}` };
        });
  return { viewerId: 'v', targetId: 't', viewerSex, targetSex, steps };
}

describe('variants', () => {
  it('lists candidates from most to least specific', () => {
    expect(variantCandidates('en-IN')).toEqual(['en-IN', 'en']);
    expect(variantCandidates('india/en-IN')).toEqual(['india/en-IN', 'en-IN', 'en']);
    expect(variantCandidates('zh-Hant-TW')).toEqual(['zh-Hant-TW', 'zh-Hant', 'zh']);
    expect(variantCandidates('mr')).toEqual(['mr']);
    expect(variantCandidates('')).toEqual([]);
  });

  it('matches variants with or without the pack prefix', () => {
    expect(variantsMatch('india/mr', 'mr')).toBe(true);
    expect(variantsMatch('mr', 'india/mr')).toBe(true);
    expect(variantsMatch('mr', 'mr')).toBe(true);
    expect(variantsMatch('india/mr', 'other/mr')).toBe(false);
    expect(variantsMatch('mr', 'hi')).toBe(false);
    expect(variantsMatch('en-IN', 'en')).toBe(false);
    expect(bareVariant('india/en-IN')).toBe('en-IN');
  });
});

describe('termForPath', () => {
  it('returns the first matching rule with a term for the variant', () => {
    expect(termForPath(path('F.eB'), RULES, 'hi')).toEqual({ term: 'tau', source: 'rule' });
    expect(termForPath(path('F.B'), RULES, 'hi')).toEqual({ term: 'chacha-tau', source: 'rule' });
  });

  it('skips a matching rule without the variant and keeps looking', () => {
    expect(termForPath(path('F.yB'), RULES, 'en')).toEqual({ term: 'uncle', source: 'rule' });
  });

  it('tries the exact variant, then the language prefix, per rule', () => {
    expect(termForPath(path('F.eB'), RULES, 'en-IN')).toEqual({ term: "father's elder brother", source: 'rule' });
    expect(termForPath(path('F.F'), RULES, 'en-GB')).toEqual({ term: 'paternal grandfather', source: 'rule' });
    expect(termForPath(path('F.F'), RULES, 'india/hi')).toEqual({ term: 'dada', source: 'rule' });
  });

  it('applies when conditions', () => {
    expect(termForPath(path('H.yB', 'female'), RULES, 'hi')).toEqual({ term: 'devar', source: 'rule' });
    expect(termForPath(path('H.yB', 'male'), RULES, 'hi')).toBeNull();
    expect(termForPath(path('W.eB', 'male'), RULES, 'hi')).toEqual({ term: 'saala', source: 'rule' });
    expect(termForPath(path('W.eB', 'female'), RULES, 'hi')).toBeNull();
  });

  it('returns null when nothing matches', () => {
    expect(termForPath(path('S.S'), RULES, 'en')).toBeNull();
    expect(termForPath(path(''), RULES, 'en')).toBeNull();
    expect(termForPath(path('F'), RULES, 'fr')).toBeNull();
  });

  it('skips invalid rules and empty terms rather than failing', () => {
    const rules: KinshipRuleSet = {
      rules: [
        { pattern: 'F..', terms: { en: 'broken' } },
        { pattern: 'F', terms: { en: '' } },
        { pattern: 'F', terms: { en: 'dad' } },
      ],
      fallback: RULES.fallback,
    };
    expect(termForPath(path('F'), rules, 'en')).toEqual({ term: 'dad', source: 'rule' });
  });

  it('does not read inherited keys as terms', () => {
    const rules: KinshipRuleSet = { rules: [{ pattern: 'F', terms: { en: 'father' } }], fallback: RULES.fallback };
    expect(termForPath(path('F'), rules, 'constructor')).toBeNull();
    expect(termForPath(path('F'), rules, 'toString')).toBeNull();
  });

  describe('overrides', () => {
    const o = (scope: KinTermOverride['scope'], p: string, variant: string, term: string): KinTermOverride => ({ scope, path: p, variant, term });

    it('user beats family beats rules', () => {
      const overrides = [o('family', 'F.eB', 'hi', 'Bade Papa'), o('user', 'F.eB', 'hi', 'Tauji')];
      expect(termForPath(path('F.eB'), RULES, 'hi', overrides)).toEqual({ term: 'Tauji', source: 'override-user' });
      expect(termForPath(path('F.eB'), RULES, 'hi', overrides.slice(0, 1))).toEqual({ term: 'Bade Papa', source: 'override-family' });
    });

    it('needs the path key, except that an unknown-age override also names the elder and younger forms', () => {
      // Before age-generalized overrides, "F.B" did not apply to "F.eB" (see overrides.test.ts).
      const overrides = [o('family', 'F.B', 'hi', 'Kaka')];
      expect(termForPath(path('F.eB'), RULES, 'hi', overrides)).toEqual({ term: 'Kaka', source: 'override-family', overridePath: 'F.B' });
      expect(termForPath(path('F.B'), RULES, 'hi', overrides)).toEqual({ term: 'Kaka', source: 'override-family' });
      expect(termForPath(path('F.B'), RULES, 'hi', [o('family', 'F.eB', 'hi', 'Tauji')])).toEqual({ term: 'chacha-tau', source: 'rule' });
      expect(termForPath(path('M.B'), RULES, 'hi', overrides)).toEqual({ term: 'mama', source: 'rule' });
    });

    it('needs the same variant (pack prefix optional), with no language fallback', () => {
      expect(termForPath(path('F'), RULES, 'hi', [o('user', 'F', 'india/hi', 'Papa')])).toEqual({ term: 'Papa', source: 'override-user' });
      expect(termForPath(path('F'), RULES, 'india/hi', [o('user', 'F', 'hi', 'Papa')])).toEqual({ term: 'Papa', source: 'override-user' });
      expect(termForPath(path('F'), RULES, 'mr', [o('user', 'F', 'hi', 'Papa')])).toBeNull();
      expect(termForPath(path('F'), RULES, 'en-IN', [o('user', 'F', 'en', 'Pops')])).toEqual({ term: 'father', source: 'rule' });
      expect(termForPath(path('F'), RULES, 'india/hi', [o('user', 'F', 'nepal/hi', 'Buwa')])).toEqual({ term: 'pita', source: 'rule' });
    });

    it('prefers an exact variant match over a pack-prefix match in the same scope', () => {
      const overrides = [o('family', 'F', 'india/hi', 'A'), o('family', 'F', 'hi', 'B')];
      expect(termForPath(path('F'), RULES, 'hi', overrides)?.term).toBe('B');
      expect(termForPath(path('F'), RULES, 'india/hi', overrides)?.term).toBe('A');
    });

    it('ignores overrides with empty terms', () => {
      expect(termForPath(path('F'), RULES, 'hi', [o('user', 'F', 'hi', '')])).toEqual({ term: 'pita', source: 'rule' });
    });

    it('an override can name the empty (self) path', () => {
      expect(termForPath(path(''), RULES, 'hi', [o('user', '', 'hi', 'main')])).toEqual({ term: 'main', source: 'override-user' });
    });
  });
});

describe('overridesFromState', () => {
  const s = new TreeBuilder()
    .override('a', 'F', 'india/mr', 'Baba')
    .override('b', 'M', 'mr', 'Aai')
    .override('c', 'F.Z', 'india/mr', 'Akka', { userId: 'u1' })
    .override('d', 'F.Z', 'mr', 'Atya-mine', { userId: 'u2' })
    .override('e', 'F', 'india/hi', 'Papa')
    .override('f', 'F', 'other/mr', 'X')
    .override('g', 'M.B', 'mr', 'Mama', 'family', true)
    .build();

  it('returns family records plus the user’s own, user first', () => {
    expect(overridesFromState(s, 'u1', 'india/mr')).toEqual([
      { path: 'F.Z', variant: 'india/mr', term: 'Akka', scope: 'user' },
      { path: 'F', variant: 'india/mr', term: 'Baba', scope: 'family' },
      { path: 'M', variant: 'mr', term: 'Aai', scope: 'family' },
    ]);
  });

  it('accepts the bare variant and matches any pack prefix', () => {
    const r = overridesFromState(s, 'u2', 'mr');
    expect(r.map((x) => x.term)).toEqual(['Atya-mine', 'Aai', 'Baba', 'X']);
  });

  it('without a user, only family records', () => {
    expect(overridesFromState(s, null, 'india/mr').every((x) => x.scope === 'family')).toBe(true);
    expect(overridesFromState(s, null, 'india/hi')).toEqual([{ path: 'F', variant: 'india/hi', term: 'Papa', scope: 'family' }]);
  });

  it('skips deleted records', () => {
    expect(overridesFromState(s, 'u1', 'mr').some((x) => x.path === 'M.B')).toBe(false);
  });
});

describe('describePath', () => {
  const fb = RULES.fallback;

  it('composes left to right with the possessive template', () => {
    expect(describePath(path('F.eB.S'), fb, 'en')).toBe("father's elder brother's son");
    expect(describePath(path('M'), fb, 'en')).toBe('mother');
    expect(describePath(path('W.F'), fb, 'en')).toBe("wife's father");
    expect(describePath(path('F.eB'), fb, 'hi')).toBe('pita ke bade bhai');
  });

  it('prefers age-qualified sibling words, falls back to the plain word', () => {
    expect(describePath(path('yB'), fb, 'en')).toBe('younger brother');
    expect(describePath(path('B'), fb, 'en')).toBe('brother');
    expect(describePath(path('ySb'), fb, 'en')).toBe('sibling');
    // hi has "eB" but no "yB": the plain hi word wins over the English qualified one.
    expect(describePath(path('yB'), fb, 'hi')).toBe('bhai');
  });

  it('falls back by language tag, then to English, then to the code', () => {
    expect(describePath(path('F.S'), fb, 'en-IN')).toBe("father's son");
    expect(describePath(path('F.S'), fb, 'fr')).toBe("father's son");
    // hi has no word for P: the English word is used, with the hi template.
    expect(describePath(path('P.S'), fb, 'hi')).toBe('parent ke beta');
    const bare: KinshipFallback = { words: {}, possessive: {}, self: {} };
    expect(describePath(path('F.eB'), bare, 'en')).toBe("F's B");
    expect(describePath(path(''), bare, 'en')).toBe('self');
    expect(stepWords(path('M.yZ'), bare, 'xx')).toEqual(['M', 'Z']);
  });

  it('uses the self word for the empty path', () => {
    expect(describePath(path(''), fb, 'hi')).toBe('aap');
    expect(describePath(path(''), fb, 'en-US')).toBe('you');
  });

  it('tolerates a rule set loaded without a fallback or rule list', () => {
    const broken = { rules: null, fallback: undefined } as unknown as KinshipRuleSet;
    expect(termForPath(path('F'), broken, 'en')).toBeNull();
    expect(describePath(path('F.yB'), broken.fallback, 'en')).toBe("F's B");
    expect(describePath(path(''), broken.fallback, 'en')).toBe('self');
  });

  it('treats "$" in words and templates literally', () => {
    const odd: KinshipFallback = { words: { en: { F: '$&', S: "$'" } }, possessive: { en: '{thing} of {owner} ({owner})' }, self: {} };
    expect(describePath(path('F.S'), odd, 'en')).toBe("$' of $& ($&)");
  });
});
