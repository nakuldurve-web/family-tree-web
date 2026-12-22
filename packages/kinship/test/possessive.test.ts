/**
 * Gender-aware possessive templates and oblique word forms in fallback descriptions.
 * The Hindi-like and Marathi-like tables are small test fixtures, not the India pack.
 */
import { describe, expect, it } from 'vitest';
import { describePath, isFallbackWord, isPossessiveTemplate, stepWords, type KinPath, type KinStep, type KinshipFallback } from '../src/index';
import { RULES } from './fixtures';

function path(key: string): KinPath {
  const steps: KinStep[] =
    key === ''
      ? []
      : key.split('.').map((tok, i) => {
          const m = /^([eyu]?)(.+)$/.exec(tok) as RegExpExecArray;
          const code = m[2] as KinStep['code'];
          return code === 'B' || code === 'Z' || code === 'Sb' ? { code, age: (m[1] || 'u') as KinStep['age'], personId: `p${i}` } : { code, personId: `p${i}` };
        });
  return { viewerId: 'v', targetId: 't', viewerSex: 'male', targetSex: 'male', steps };
}

/** Hindi-like: का (m), की (f); a masculine possessed noun that owns a further possessive takes के. */
const HI: KinshipFallback = {
  words: {
    hi: {
      F: 'पिता',
      M: 'माँ',
      P: 'अभिभावक',
      B: 'भाई',
      Z: 'बहन',
      Sb: 'सहोदर',
      S: { word: 'बेटा', oblique: 'बेटे' },
      D: 'बेटी',
      C: 'संतान',
      H: 'पति',
      W: 'पत्नी',
      eB: { word: 'बड़ा भाई', oblique: 'बड़े भाई' },
    },
  },
  possessive: { hi: { m: '{owner} का {thing}', f: '{owner} की {thing}', oblique: { m: '{owner} के {thing}', f: '{owner} की {thing}' } } },
  self: { hi: 'आप' },
};

/** Marathi-like: चा / ची / चे by gender; च्या whenever the possessed noun owns a further possessive. */
const MR: KinshipFallback = {
  words: {
    mr: {
      F: { word: 'वडील', oblique: 'वडिलां' },
      M: 'आई',
      B: { word: 'भाऊ', oblique: 'भावा' },
      Z: { word: 'बहीण', oblique: 'बहिणी' },
      S: { word: 'मुलगा', oblique: 'मुला' },
      D: { word: 'मुलगी', oblique: 'मुली' },
      C: { word: 'मूल', oblique: 'मुला' },
    },
  },
  possessive: { mr: { m: '{owner}चा {thing}', f: '{owner}ची {thing}', n: '{owner}चे {thing}', oblique: '{owner}च्या {thing}' } },
  self: { mr: 'तुम्ही' },
};

describe('gender-aware possessives', () => {
  it('English and other plain string templates are unchanged', () => {
    expect(describePath(path('F.eB.S'), RULES.fallback, 'en')).toBe("father's elder brother's son");
    expect(describePath(path('M.Z.D'), RULES.fallback, 'en')).toBe("mother's sister's daughter");
    expect(describePath(path('F.eB'), RULES.fallback, 'hi')).toBe('pita ke bade bhai');
  });

  it('chooses the template by the grammatical gender of the possessed step (Hindi-like)', () => {
    expect(describePath(path('F.B'), HI, 'hi')).toBe('पिता का भाई');
    expect(describePath(path('F.Z'), HI, 'hi')).toBe('पिता की बहन');
    expect(describePath(path('M.H'), HI, 'hi')).toBe('माँ का पति');
    expect(describePath(path('B.W'), HI, 'hi')).toBe('भाई की पत्नी');
  });

  it('sex-neutral steps (P, C, Sb, Sp) use the n template, falling back to m', () => {
    expect(describePath(path('M.Sb'), HI, 'hi')).toBe('माँ का सहोदर');
    expect(describePath(path('F.C'), HI, 'hi')).toBe('पिता का संतान');
    expect(describePath(path('F.C'), MR, 'mr')).toBe('वडिलांचे मूल');
  });

  it('uses the oblique word for an owner (Hindi-like बेटा → बेटे, Marathi-like वडील → वडिलां)', () => {
    expect(describePath(path('S.D'), HI, 'hi')).toBe('बेटे की बेटी');
    expect(describePath(path('S.S'), HI, 'hi')).toBe('बेटे का बेटा');
    expect(describePath(path('eB.S'), HI, 'hi')).toBe('बड़े भाई का बेटा');
    expect(describePath(path('F.B'), MR, 'mr')).toBe('वडिलांचा भाऊ');
    expect(describePath(path('F.Z'), MR, 'mr')).toBe('वडिलांची बहीण');
    expect(describePath(path('M.B'), MR, 'mr')).toBe('आईचा भाऊ');
  });

  it('never uses the oblique form for the last word or a one-step path', () => {
    expect(describePath(path('S'), HI, 'hi')).toBe('बेटा');
    expect(describePath(path('F'), MR, 'mr')).toBe('वडील');
    expect(stepWords(path('F.B.S'), MR, 'mr')).toEqual(['वडील', 'भाऊ', 'मुलगा']);
  });

  it('a possessed phrase that owns a further possessive takes the oblique template', () => {
    expect(describePath(path('F.B.S'), HI, 'hi')).toBe('पिता के भाई का बेटा');
    expect(describePath(path('F.Z.S'), HI, 'hi')).toBe('पिता की बहन का बेटा');
    expect(describePath(path('S.S.D'), HI, 'hi')).toBe('बेटे के बेटे की बेटी');
    expect(describePath(path('F.B.S'), MR, 'mr')).toBe('वडिलांच्या भावाचा मुलगा');
    expect(describePath(path('F.Z.D'), MR, 'mr')).toBe('वडिलांच्या बहिणीची मुलगी');
  });

  it('without an oblique template, the gender template is used at every level', () => {
    const plain: KinshipFallback = { ...HI, possessive: { hi: { m: '{owner} का {thing}', f: '{owner} की {thing}' } } };
    expect(describePath(path('F.Z'), plain, 'hi')).toBe('पिता की बहन');
    expect(describePath(path('F.B.S'), plain, 'hi')).toBe('पिता का भाई का बेटा');
    expect(describePath(path('S.D'), plain, 'hi')).toBe('बेटे की बेटी');
  });

  it('oblique words also work with a plain string template', () => {
    const str: KinshipFallback = { words: { hi: { S: { word: 'beta', oblique: 'bete' }, D: 'beti' } }, possessive: { hi: '{owner} ke {thing}' }, self: {} };
    expect(describePath(path('S.D'), str, 'hi')).toBe('bete ke beti');
    expect(describePath(path('D.S'), str, 'hi')).toBe('beti ke beta');
  });

  it('looks up object words and templates with the usual variant fallback', () => {
    expect(describePath(path('F.B'), MR, 'india/mr')).toBe('वडिलांचा भाऊ');
    expect(describePath(path('F.B'), MR, 'mr-IN')).toBe('वडिलांचा भाऊ');
    // No mr word for H: the English word, with the mr template and its oblique.
    expect(describePath(path('Z.H'), { ...MR, words: { ...MR.words, en: RULES.fallback.words.en ?? {} } }, 'mr')).toBe('बहिणीचा husband');
  });

  it('treats unusable entries as missing', () => {
    const odd: KinshipFallback = {
      words: { xx: { F: { word: '  ' }, M: { word: 'ma', oblique: ' ' }, B: { oblique: 'x' } as never, Z: 7 as never }, en: { F: 'father', B: 'brother', Z: 'sister' } },
      possessive: { xx: { m: '{owner} m {thing}', f: ' ', n: '' } as never },
      self: {},
    };
    // A blank word falls back to English; a blank oblique to the word itself.
    expect(stepWords(path('F.M.B.Z'), odd, 'xx')).toEqual(['father', 'ma', 'brother', 'sister']);
    // A gendered template without a usable f is unusable: the English template is used.
    expect(describePath(path('M.B'), odd, 'xx')).toBe("ma's brother");
    const blankN: KinshipFallback = { words: {}, possessive: { xx: { m: '{owner} m {thing}', f: '{owner} f {thing}', n: ' ', oblique: ' ' } }, self: {} };
    expect(describePath(path('F.C.S'), blankN, 'xx')).toBe('F m C m S');
    const badOblique: KinshipFallback = { words: {}, possessive: { xx: { m: '{owner} m {thing}', f: '{owner} f {thing}', oblique: { m: '{owner} om {thing}' } as never } }, self: {} };
    expect(describePath(path('F.Z.S'), badOblique, 'xx')).toBe('F f Z m S');
  });

  it('treats "$" literally in object words and gendered templates', () => {
    const odd: KinshipFallback = { words: { en: { F: { word: '$&', oblique: "$'" }, M: '$1' } }, possessive: { en: { m: '{owner} m {thing}', f: '{thing} of {owner}' } }, self: {} };
    expect(describePath(path('F.M'), odd, 'en')).toBe("$1 of $'");
  });

  it('exposes the usability checks packs need to mirror the engine', () => {
    expect(isPossessiveTemplate('{owner} ke {thing}')).toBe(true);
    expect(isPossessiveTemplate('  ')).toBe(false);
    expect(isPossessiveTemplate({ m: 'a', f: 'b' })).toBe(true);
    expect(isPossessiveTemplate({ m: 'a', f: 'b', n: 'c', oblique: 'd' })).toBe(true);
    expect(isPossessiveTemplate({ m: 'a' })).toBe(false);
    expect(isPossessiveTemplate({ m: 'a', f: '' })).toBe(false);
    expect(isPossessiveTemplate(null)).toBe(false);
    expect(isFallbackWord('pita')).toBe(true);
    expect(isFallbackWord({ word: 'वडील', oblique: 'वडिलां' })).toBe(true);
    expect(isFallbackWord({ word: ' ' })).toBe(false);
    expect(isFallbackWord({ oblique: 'x' })).toBe(false);
    expect(isFallbackWord(['x'])).toBe(false);
  });
});

describe('one word for several steps (compounds)', () => {
  const EN: KinshipFallback = {
    words: { en: { F: 'father', M: 'mother', B: 'brother', Z: 'sister', S: 'son', D: 'daughter', W: 'wife' } },
    compounds: { en: { 'F.F': 'grandfather', 'F.F.F': 'great-grandfather', 'S.S': 'grandson' } },
    possessive: { en: "{owner}'s {thing}" },
    self: { en: 'you' },
  };

  it.each([
    ['F.F.Z.S', "grandfather's sister's son"],
    ['F.F.F.B', "great-grandfather's brother"], // the longest run
    ['F.F.F.F.B', "great-grandfather's father's brother"],
    ['W.F.F', "wife's grandfather"],
    ['B.S.S.W', "brother's grandson's wife"],
    ['F.M.B', "father's mother's brother"], // no word given
    ['F.B.S', "father's brother's son"],
    ['F.F', "father's father"], // the whole path explains the term
    ['F.F.F', "grandfather's father"],
  ])('%s → %s', (key, en) => {
    expect(describePath(path(key), EN, 'en')).toBe(en);
  });

  it('spells every step out when asked, and without a table', () => {
    expect(describePath(path('F.F.Z.S'), EN, 'en', { literal: true })).toBe("father's father's sister's son");
    const { compounds: _none, ...plain } = EN;
    expect(describePath(path('F.F.Z.S'), plain, 'en')).toBe("father's father's sister's son");
  });

  it('takes the oblique form and agreement of the compound word, and never mixes languages', () => {
    const mr: KinshipFallback = { ...MR, compounds: { mr: { 'F.F': { word: 'आजोबा', oblique: 'आजोबां', gender: 'n' }, 'S.D': { word: 'नात', oblique: 'नाती' } }, en: { 'F.M': 'grandmother' } } };
    expect(describePath(path('F.F.Z.S'), mr, 'mr')).toBe('आजोबांच्या बहिणीचा मुलगा');
    expect(describePath(path('M.F.F'), mr, 'mr')).toBe('आईचे आजोबा');
    expect(describePath(path('B.S.D'), mr, 'mr')).toBe('भावाची नात'); // the last step's gender
    expect(describePath(path('F.M.B'), mr, 'mr')).toBe('वडिलांच्या आईचा भाऊ');
  });

  it('takes wildcard keys (Par, Sib, Ch) after exact ones, whatever the ages', () => {
    const f = { ...EN, compounds: { en: { 'Par.Sib.Ch': 'cousin', 'F.B.S': "uncle's boy" } } };
    expect(describePath(path('F.B.S.S'), f, 'en')).toBe("uncle's boy's son");
    expect(describePath(path('F.eB.S.S'), f, 'en')).toBe("uncle's boy's son");
    expect(describePath(path('M.yZ.D.S'), f, 'en')).toBe("cousin's son");
    expect(describePath(path('M.B.W.S'), f, 'en')).toBe("mother's brother's wife's son");
  });

  it('ignores unusable entries and keys inherited from Object', () => {
    const bad = { ...EN, compounds: { en: { 'F.F': ' ' } } } as KinshipFallback;
    expect(describePath(path('F.F.Z'), bad, 'en')).toBe("father's father's sister");
    expect(describePath(path('F.F.Z'), { ...EN, compounds: null } as never, 'en')).toBe("father's father's sister");
  });
});
