import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { checkPack, formatIssuePath, loadPack, validatePack, type CulturePack } from '../src/index';
import { testPack } from './fixtures';

type Json = Record<string, unknown>;

/** A JSON copy of the test pack with `edit` applied. */
function mutated(edit: (p: Json) => void): Json {
  const p = JSON.parse(JSON.stringify(testPack())) as Json;
  edit(p);
  return p;
}

function errorOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected a throw');
}

const variants = (p: Json) => p.variants as Json[];
const fields = (p: Json) => p.fields as Json[];
const reminders = (p: Json) => p.reminders as Json[];
const kinship = (p: Json) => p.kinship as { rules: Json[]; fallback: { words: Record<string, Json> } };

describe('validatePack: accepts', () => {
  it('a complete pack and returns an equal, independent value', () => {
    const input = testPack();
    const out = validatePack(JSON.parse(JSON.stringify(input)));
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });

  it('does not mutate its input', () => {
    const input = testPack();
    const before = JSON.stringify(input);
    validatePack(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('optional parts may be omitted', () => {
    const p = mutated((p) => {
      delete p.description;
      delete p.privacyDefaults;
      p.fields = [];
      p.reminders = [];
      kinship(p).rules = [];
    });
    expect(() => validatePack(p)).not.toThrow();
  });

  it('LocalText takes any BCP 47 keys besides en', () => {
    const p = mutated((p) => {
      p.name = { en: 'X', 'mr-IN': 'क्ष', 'zh-Hant-TW': '某' };
    });
    expect(validatePack(p).name).toEqual({ en: 'X', 'mr-IN': 'क्ष', 'zh-Hant-TW': '某' });
  });

  it('pre-release and build semver', () => {
    expect(validatePack(mutated((p) => (p.version = '2.0.0-beta.1+build.5'))).version).toBe('2.0.0-beta.1+build.5');
  });

  it('audiences including { only }', () => {
    const p = mutated((p) => (p.privacyDefaults = { minor: { media: { only: ['p1', 'p2'] }, notes: 'editors' } }));
    expect(validatePack(p).privacyDefaults?.minor?.media).toEqual({ only: ['p1', 'p2'] });
  });
});

describe('validatePack: rejects with paths', () => {
  const cases: Array<[string, (p: Json) => void, string]> = [
    ['a missing English label', (p) => (variants(p)[0]!.label = { mr: 'मराठी' }), 'variants[0].label.en'],
    ['an empty label', (p) => (p.name = { en: '' }), 'name.en: must not be empty'],
    ['a non-BCP-47 label key', (p) => (p.name = { en: 'x', 'not a locale': 'y' }), 'name["not a locale"]: "not a locale" is not a BCP 47 locale tag'],
    ['an unknown calendar', (p) => (variants(p)[1]!.calendar = 'hindu'), 'variants[1].calendar'],
    ['an unknown top-level key', (p) => (p.colour = 'blue'), "(root): Unrecognized key(s) in object: 'colour'"],
    ['an unknown nested key', (p) => (fields(p)[0]!.inheritance = 'x'), "fields[0]: Unrecognized key(s) in object: 'inheritance'"],
    ['a bad version', (p) => (p.version = 'v1'), 'version: must be a semantic version'],
    ['an upper-case pack id', (p) => (p.id = 'India'), 'id: must start with a lower-case letter'],
    ['a pack id with a dot', (p) => (p.id = 'in.dia'), 'id:'],
    ['a variant id with a slash', (p) => (variants(p)[0]!.id = 'india/mr'), 'variants[0].id'],
    ['a bad script code', (p) => (variants(p)[0]!.script = 'deva'), 'variants[0].script: must be an ISO 15924 script code'],
    ['no variants', (p) => (p.variants = []), 'variants: a pack needs at least one variant'],
    ['a bad direction', (p) => (variants(p)[0]!.direction = 'ttb'), 'variants[0].direction'],
    ['an unknown fallback word key', (p) => (kinship(p).fallback.words.en!.X = 'x'), "kinship.fallback.words.en: Unrecognized key(s) in object: 'X'"],
    ['an empty kinship term', (p) => (kinship(p).rules[0]!.terms = { mr: '' }), 'kinship.rules[0].terms.mr: must not be empty'],
    ['a bad viewer sex', (p) => (kinship(p).rules[2]!.when = { viewerSex: 'woman' }), 'kinship.rules[2].when.viewerSex'],
    ['a bad field type', (p) => (fields(p)[1]!.type = 'date'), 'fields[1].type'],
    ['a lower-case region', (p) => (fields(p)[0]!.disabledIn = ['de']), 'fields[0].disabledIn[0]: must be an ISO 3166-1 alpha-2 code'],
    ['a bad reminder source kind', (p) => (reminders(p)[0]!.source = { kind: 'weekly' }), 'reminders[0].source.kind'],
    ['an unknown fixed observance', (p) => (reminders(p)[4]!.source = { kind: 'fixed', observance: 'diwali' }), 'reminders[4].source.observance'],
    ['a negative lead day', (p) => (reminders(p)[0]!.leadDays = [-1]), 'reminders[0].leadDays[0]: must be 0 or more'],
    ['a fractional lead day', (p) => (reminders(p)[0]!.leadDays = [1.5]), 'reminders[0].leadDays[0]'],
    ['a bad tithi observance', (p) => (reminders(p)[1]!.tithiObservance = 'noon'), 'reminders[1].tithiObservance'],
    ['a bad audience', (p) => (p.privacyDefaults = { livingAdult: { contact: 'everyone' } }), 'privacyDefaults.livingAdult.contact: must be "members", "editors", "admins", "self" or { "only": [person ids] }'],
    ['an unknown privacy group', (p) => (p.privacyDefaults = { livingAdult: { secrets: 'self' } }), 'privacyDefaults.livingAdult'],
    ['an unknown link kind', (p) => (p.linkKinds = ['birth', 'foster-ish']), 'linkKinds[1]'],
    ['an unknown name part', (p) => ((p.names as { display: { full: string[] } }).display.full = ['given', 'clan']), 'names.display.full[1]'],
    ['a missing display context', (p) => delete (p.names as { display: Json }).display.initials, 'names.display.initials'],
  ];
  it.each(cases)('%s', (_name, edit, expected) => {
    const msg = errorOf(() => validatePack(mutated(edit)));
    expect(msg).toMatch(/^Invalid culture pack \(\d+ problems?\):/);
    expect(msg).toContain(expected);
  });

  it('lists every problem, one per line', () => {
    const p = mutated((p) => {
      p.version = 'one';
      variants(p)[0]!.calendar = 'lunar';
      fields(p)[2]!.group = 'secret';
    });
    const msg = errorOf(() => validatePack(p));
    expect(msg).toContain('(3 problems)');
    expect(msg.split('\n').filter((l) => l.startsWith('  - '))).toHaveLength(3);
    expect(msg).toContain('version:');
    expect(msg).toContain('variants[0].calendar:');
    expect(msg).toContain('fields[2].group:');
  });

  it('reports bad locale keys even when a value in the same text is also wrong', () => {
    const p = mutated((p) => {
      p.name = { en: 'x', 'bad key': 5 };
      fields(p)[0]!.label = { en: 5, 'bad key3': 'y' };
    });
    const msg = errorOf(() => validatePack(p));
    expect(msg).toContain('(4 problems)');
    expect(msg).toContain('name["bad key"]: Expected string, received number');
    expect(msg).toContain('name["bad key"]: "bad key" is not a BCP 47 locale tag');
    expect(msg).toContain('fields[0].label.en: Expected string, received number');
    expect(msg).toContain('fields[0].label["bad key3"]: "bad key3" is not a BCP 47 locale tag');
  });

  it('non-objects', () => {
    expect(errorOf(() => validatePack(null))).toContain('(root)');
    expect(errorOf(() => validatePack('india'))).toContain('(root)');
    expect(errorOf(() => validatePack([]))).toContain('(root)');
  });

  it('adding an unknown key to any object fails, naming that object (property)', () => {
    const objectPaths: Array<Array<string | number>> = [];
    const walk = (v: unknown, path: Array<string | number>): void => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
      else if (typeof v === 'object' && v !== null) {
        objectPaths.push(path);
        for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
      }
    };
    walk(JSON.parse(JSON.stringify(testPack())), []);
    // Records keyed by variant or locale (terms, words tables, possessive, self, LocalText) accept extra keys by design.
    const strictPaths = objectPaths.filter((path) => {
      const last = path[path.length - 1];
      const parent = path[path.length - 2];
      const isLocalText = ['label', 'name', 'help', 'description'].includes(String(last));
      const isRecord = ['terms', 'words', 'possessive', 'self'].includes(String(last));
      return !isLocalText && !isRecord && parent !== 'words';
    });
    fc.assert(
      fc.property(fc.constantFrom(...strictPaths), (path) => {
        const p = JSON.parse(JSON.stringify(testPack())) as Json;
        let target: Json = p;
        for (const k of path) target = target[k as string] as Json;
        target.zzUnexpected = 1;
        const msg = errorOf(() => validatePack(p));
        expect(msg).toContain(`${formatIssuePath(path)}: Unrecognized key(s) in object: 'zzUnexpected'`);
      }),
    );
  });
});

describe('formatIssuePath', () => {
  it('formats paths readably', () => {
    expect(formatIssuePath([])).toBe('(root)');
    expect(formatIssuePath(['variants', 0, 'label', 'en'])).toBe('variants[0].label.en');
    expect(formatIssuePath(['kinship', 'fallback', 'words', 'en-IN', 'eB'])).toBe('kinship.fallback.words["en-IN"].eB');
    expect(formatIssuePath([3])).toBe('[3]');
  });
});

describe('loadPack', () => {
  it('returns a valid pack', () => {
    expect(loadPack(testPack()).id).toBe('testpack');
  });
  it('throws on semantic problems after the schema passes', () => {
    const p = mutated((p) => (p.defaultVariant = 'gu'));
    expect(() => validatePack(p)).not.toThrow();
    const msg = errorOf(() => loadPack(p));
    expect(msg).toContain('Culture pack "testpack" has 1 problem:');
    expect(msg).toContain('defaultVariant: "gu" is not one of the pack\'s variants');
  });
  it('throws schema errors first', () => {
    expect(errorOf(() => loadPack({}))).toMatch(/^Invalid culture pack/);
  });
  it('the fixture pack is clean', () => {
    const pack: CulturePack = validatePack(testPack());
    expect(checkPack(pack)).toEqual([]);
  });
});
