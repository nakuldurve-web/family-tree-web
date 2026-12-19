/**
 * Defects found in review, each pinned by a test written before the fix.
 */
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { applyOps, createGraph, type Sex } from '@ft/core';
import { computeKinship, termForPath, type KinPath, type KinStep, type StepCode } from '@ft/kinship';
import { clearPacks, getPack, registerPack, type CulturePack } from '@ft/packs';
import { INDIA_VARIANTS, indiaPack, registerIndiaPack } from '../src/index';
import { compareVersions } from '../src/pack';
import { NOW, OWNER, joshiFamily } from './fixture';

const rules = indiaPack.kinship;

const SIBLING: ReadonlySet<StepCode> = new Set(['B', 'Z', 'Sb']);
const SPOUSE: ReadonlySet<StepCode> = new Set(['H', 'W', 'Sp']);

/** A concrete path from codes such as "eB.S" (sibling ages as written, unknown when unmarked). */
function path(key: string, viewerSex: Sex, targetSex: Sex = 'unknown'): KinPath {
  const steps = key.split('.').map((token, i): KinStep => {
    const aged = /^([ey])(B|Z|Sb)$/.exec(token);
    const code = (aged ? aged[2] : token) as StepCode;
    const personId = `p${i}`;
    if (SIBLING.has(code)) return { code, age: aged ? (aged[1] as 'e' | 'y') : 'u', link: 'birth', personId };
    return { code, link: SPOUSE.has(code) ? 'union' : 'birth', personId };
  });
  return { viewerId: 'v', targetId: steps.at(-1)?.personId ?? 'v', viewerSex, targetSex, steps };
}

const term = (key: string, viewerSex: Sex, variant: string): string | null => termForPath(path(key, viewerSex), rules, variant)?.term ?? null;

describe("a husband's other wife is a co-wife only while both marriages are current", () => {
  // H.W is mostly an ex-wife, a late wife or her successor; सवत / सौतन / "co-wife" assert concurrent
  // marriages, so the co-wife rule needs both unions recorded as current (H~current.W~current).
  const state = joshiFamily();
  const graph = createGraph(state);
  const COWIFE = new Set(['सवत', 'सौतन', 'co-wife']);

  it.each(INDIA_VARIANTS)('the divorced first wife and the current wife are not co-wives (%s)', (variant) => {
    // Changed deliberately: they used to see the description; now the divorce is named ("ex-husband's wife").
    for (const [a, b] of [['leela', 'swati'], ['swati', 'leela']] as const) {
      const r = computeKinship(state, a, b, rules, variant, { graph });
      expect(r.pathKey).toBe('H.W');
      expect(r.source).toBe('rule');
      expect(COWIFE.has(r.label), r.label).toBe(false);
    }
  });

  it.each(INDIA_VARIANTS)('two current wives of one husband are co-wives (%s)', (variant) => {
    const r = computeKinship(state, 'godavari', 'parvati', rules, variant, { graph });
    expect(COWIFE.has(r.label), r.label).toBe(true);
  });

  it.each(INDIA_VARIANTS)('no rule names H.W when the union statuses are not recorded, for any viewer (%s)', (variant) => {
    for (const sex of ['female', 'male', 'other', 'unknown'] as const) expect(term('H.W', sex, variant)).toBeNull();
  });
});

describe('Marathi पुतण्या/पुतणी need a known male viewer', () => {
  // A woman's brother's son is her भाचा, a man's his पुतण्या: when the viewer's sex is not recorded the
  // pack shows the description, as it does for every other viewer-sex-dependent Hindi/Marathi term.
  it.each([
    ['B.S', 'पुतण्या', 'भाचा', 'भतीजा', "nephew (brother's son)"],
    ['eB.S', 'पुतण्या', 'भाचा', 'भतीजा', "nephew (brother's son)"],
    ['B.D', 'पुतणी', 'भाची', 'भतीजी', "niece (brother's daughter)"],
    ['yB.D', 'पुतणी', 'भाची', 'भतीजी', "niece (brother's daughter)"],
  ])('%s', (key, male, female, hi, en) => {
    expect(term(key, 'male', 'mr')).toBe(male);
    expect(term(key, 'female', 'mr')).toBe(female);
    for (const sex of ['other', 'unknown'] as const) {
      expect(term(key, sex, 'mr'), `${key} ${sex}`).toBeNull();
      // Hindi and Indian English do not depend on the viewer's sex here.
      expect(term(key, sex, 'hi')).toBe(hi);
      expect(term(key, sex, 'en-IN')).toBe(en);
    }
  });

  it('on the fixture: Anita with no recorded sex gets the description for her brother\'s son', () => {
    const state = applyOps(joshiFamily(), [{ type: 'entity.patch', entity: 'person', id: 'anita', patch: { sex: 'unknown' } }], { actor: OWNER, now: NOW }).state;
    const r = computeKinship(state, 'anita', 'arjun', rules, 'mr');
    expect(r).toMatchObject({ pathKey: 'eB.S', source: 'fallback', label: 'मोठ्या भावाचा मुलगा' });
    expect(computeKinship(state, 'anita', 'arjun', rules, 'hi').label).toBe('भतीजा');
  });
});

describe('co-brother and co-sister are for the viewer sex they assume', () => {
  it('a man\'s wife\'s sister\'s husband is his co-brother; a woman\'s is her brother-in-law', () => {
    expect(term('W.Z.H', 'male', 'en-IN')).toBe('co-brother');
    expect(term('W.Z.H', 'female', 'en-IN')).toBe('brother-in-law');
    expect(term('W.Z.H', 'unknown', 'en-IN')).toBe('brother-in-law');
  });

  it('a woman\'s husband\'s brother\'s wife is her co-sister; a man\'s is his sister-in-law', () => {
    expect(term('H.B.W', 'female', 'en-IN')).toBe('co-sister');
    expect(term('H.eB.W', 'female', 'en-IN')).toBe('co-sister');
    expect(term('H.B.W', 'male', 'en-IN')).toBe('sister-in-law');
    expect(term('H.B.W', 'unknown', 'en-IN')).toBe('sister-in-law');
  });
});

describe('registerIndiaPack never downgrades a newer registered India pack', () => {
  afterEach(() => clearPacks());
  const withVersion = (version: string): CulturePack => ({ ...indiaPack, version });

  it('keeps a newer fetched version and returns it', () => {
    const fetched = withVersion('1.0.1');
    registerPack(fetched);
    expect(registerIndiaPack()).toBe(fetched);
    expect(getPack('india')).toBe(fetched);
  });

  it('a pre-release of a later version is newer; a pre-release of this version is older', () => {
    const beta = withVersion('1.1.0-beta.1');
    registerPack(beta);
    expect(registerIndiaPack()).toBe(beta);
    clearPacks();
    registerPack(withVersion('1.0.0-rc.1'));
    expect(registerIndiaPack()).toBe(indiaPack);
    expect(getPack('india')).toBe(indiaPack);
  });

  it('replaces an older version, or one whose version cannot be compared', () => {
    registerPack(withVersion('0.9.12'));
    expect(registerIndiaPack()).toBe(indiaPack);
    expect(getPack('india')).toBe(indiaPack);
    clearPacks();
    registerPack(withVersion('latest'));
    expect(registerIndiaPack()).toBe(indiaPack);
    expect(getPack('india')).toBe(indiaPack);
  });

  it('compares versions numerically, not as text', () => {
    const v10 = withVersion('1.10.0');
    registerPack(v10);
    expect(registerIndiaPack()).toBe(v10);
    clearPacks();
    registerPack(withVersion('0.10.0'));
    expect(registerIndiaPack()).toBe(indiaPack);
  });

  it('the same version registered from another copy stays, and is what is returned', () => {
    const copy = withVersion(indiaPack.version);
    registerPack(copy);
    expect(registerIndiaPack()).toBe(copy);
    expect(getPack('india')).toBe(copy);
  });
});

describe('compareVersions (semver precedence)', () => {
  // The precedence chain from semver.org §11, oldest first.
  const CHAIN = [
    '0.9.9', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11',
    '1.0.0-rc.1', '1.0.0', '1.0.1', '1.2.0', '1.10.0', '2.0.0',
  ];

  it('orders the semver.org chain', () => {
    CHAIN.forEach((a, i) => {
      CHAIN.forEach((b, j) => expect(compareVersions(a, b), `${a} vs ${b}`).toBe(Math.sign(i - j)));
    });
  });

  it('ignores build metadata and rejects non-versions', () => {
    expect(compareVersions('1.0.0+build.7', '1.0.0')).toBe(0);
    expect(compareVersions('1.0', '1.0.0')).toBeNull();
    expect(compareVersions('1.0.0', 'v1.0.0')).toBeNull();
    // Beyond 2^53 two different numbers must not compare equal.
    expect(compareVersions('1.0.90071992547409931', '1.0.90071992547409930')).toBe(1);
    expect(compareVersions('1.0.0-rc.90071992547409931', '1.0.0-rc.90071992547409930')).toBe(1);
  });

  it('is antisymmetric and reflexive', () => {
    const ident = fc.oneof(fc.nat(30).map(String), fc.constantFrom('alpha', 'beta', 'rc', 'x-1'));
    const version = fc
      .record({ core: fc.tuple(fc.nat(12), fc.nat(12), fc.nat(12)), pre: fc.option(fc.array(ident, { minLength: 1, maxLength: 3 }), { nil: undefined }) })
      .map(({ core, pre }) => `${core.join('.')}${pre ? `-${pre.join('.')}` : ''}`);
    fc.assert(
      fc.property(version, version, (a, b) => {
        expect(compareVersions(a, a)).toBe(0);
        expect(compareVersions(a, b)).toBe(-(compareVersions(b, a) as number) || 0);
      }),
    );
  });
});
