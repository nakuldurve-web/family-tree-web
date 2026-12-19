import { beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  clearPacks, comparePackVersions, getPack, listPacks, registerPack, resolvePackVariant, resolveVariant, unregisterPack,
  type CulturePack,
} from '../src/index';
import { testPack } from './fixtures';

const packWith = (id: string, version = '1.0.0'): CulturePack => ({ ...testPack(), id, version });

/** The precedence chain from semver.org §11, oldest first, plus numeric-versus-text cases. */
const SEMVER_CHAIN = [
  '0.9.9', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11',
  '1.0.0-rc.1', '1.0.0', '1.0.1', '1.2.0', '1.10.0', '2.0.0',
];

beforeEach(() => clearPacks());

describe('registry', () => {
  it('starts empty and stores packs by id', () => {
    expect(listPacks()).toEqual([]);
    expect(getPack('testpack')).toBeUndefined();
    const p = testPack();
    registerPack(p);
    expect(getPack('testpack')).toBe(p);
    expect(listPacks()).toEqual([p]);
  });

  it('re-registering the same id and version is a no-op (the first object stays)', () => {
    const first = testPack();
    const again = { ...testPack(), name: { en: 'Changed' } };
    registerPack(first);
    registerPack(again);
    expect(getPack('testpack')).toBe(first);
    expect(listPacks()).toHaveLength(1);
  });

  it('a higher version replaces the registered one; a lower one does not', () => {
    registerPack(packWith('testpack', '1.0.0'));
    const newer = packWith('testpack', '1.1.0');
    registerPack(newer);
    expect(getPack('testpack')).toBe(newer);
    // Registering the bundled (older) pack must not downgrade a newer fetched one.
    registerPack(packWith('testpack', '0.9.0'));
    expect(getPack('testpack')).toBe(newer);
    expect(listPacks()).toHaveLength(1);
  });

  it('returns the pack in effect', () => {
    const newer = packWith('testpack', '2.0.0');
    expect(registerPack(newer)).toBe(newer);
    expect(registerPack(packWith('testpack', '1.0.0'))).toBe(newer);
    const same = packWith('testpack', '2.0.0');
    expect(registerPack(same)).toBe(newer);
  });

  it('orders pre-releases by semver precedence, whichever is registered first', () => {
    for (let i = 0; i < SEMVER_CHAIN.length; i++) {
      for (let j = i + 1; j < SEMVER_CHAIN.length; j++) {
        const older = packWith('testpack', SEMVER_CHAIN[i]!);
        const newer = packWith('testpack', SEMVER_CHAIN[j]!);
        clearPacks();
        registerPack(newer);
        registerPack(older);
        expect(getPack('testpack')).toBe(newer);
        clearPacks();
        registerPack(older);
        registerPack(newer);
        expect(getPack('testpack')).toBe(newer);
      }
    }
  });

  it('versions that differ only in build metadata rank equal: the first stays', () => {
    const first = packWith('testpack', '1.0.0+build.1');
    registerPack(first);
    registerPack(packWith('testpack', '1.0.0+build.2'));
    expect(getPack('testpack')).toBe(first);
  });

  it('{ replace: true } registers the given pack whatever its version', () => {
    registerPack(packWith('testpack', '2.0.0'));
    const older = packWith('testpack', '1.0.0');
    expect(registerPack(older, { replace: true })).toBe(older);
    expect(getPack('testpack')).toBe(older);
    const sameAgain = packWith('testpack', '1.0.0');
    registerPack(sameAgain, { replace: true });
    expect(getPack('testpack')).toBe(sameAgain);
    registerPack(packWith('testpack', '1.0.0'), { replace: false });
    expect(getPack('testpack')).toBe(sameAgain);
  });

  it('a registered version that is not semver gives way; a new one that is not semver does not replace a semver one', () => {
    registerPack(packWith('testpack', 'latest'));
    const real = packWith('testpack', '0.1.0');
    registerPack(real);
    expect(getPack('testpack')).toBe(real);
    registerPack(packWith('testpack', 'nightly'));
    expect(getPack('testpack')).toBe(real);
    clearPacks();
    registerPack(packWith('testpack', 'a'));
    const b = packWith('testpack', 'b');
    registerPack(b);
    expect(getPack('testpack')).toBe(b);
  });

  it('ends with the highest version of any registration order (property)', () => {
    const versionArb = fc
      .tuple(fc.nat({ max: 3 }), fc.nat({ max: 3 }), fc.nat({ max: 3 }), fc.option(fc.constantFrom('alpha', 'alpha.1', 'beta.2', 'beta.11', 'rc.1'), { nil: undefined }))
      .map(([a, b, c, pre]) => `${a}.${b}.${c}${pre ? `-${pre}` : ''}`);
    fc.assert(
      fc.property(fc.array(versionArb, { minLength: 1, maxLength: 8 }), (versions) => {
        clearPacks();
        for (const v of versions) registerPack(packWith('testpack', v));
        const got = getPack('testpack')!.version;
        for (const v of versions) expect(comparePackVersions(got, v)).toBeGreaterThanOrEqual(0);
        expect(versions).toContain(got);
      }),
    );
  });

  it('lists packs sorted by id', () => {
    registerPack(packWith('zulu'));
    registerPack(packWith('alpha'));
    registerPack(packWith('india'));
    expect(listPacks().map((p) => p.id)).toEqual(['alpha', 'india', 'zulu']);
  });

  it('listPacks returns a fresh array', () => {
    registerPack(testPack());
    listPacks().pop();
    expect(listPacks()).toHaveLength(1);
  });

  it('unregisters and clears', () => {
    registerPack(packWith('a'));
    registerPack(packWith('b'));
    expect(unregisterPack('a')).toBe(true);
    expect(unregisterPack('a')).toBe(false);
    expect(listPacks().map((p) => p.id)).toEqual(['b']);
    clearPacks();
    expect(listPacks()).toEqual([]);
  });

  it('rejects things that are not packs', () => {
    expect(() => registerPack(null as unknown as CulturePack)).toThrow(TypeError);
    expect(() => registerPack({ id: '', version: '1.0.0' } as unknown as CulturePack)).toThrow(TypeError);
    expect(() => registerPack({ id: 'x' } as unknown as CulturePack)).toThrow(TypeError);
  });
});

describe('resolveVariant', () => {
  beforeEach(() => registerPack(testPack()));

  it('resolves "<pack>/<variant>"', () => {
    const r = resolveVariant('testpack/hi');
    expect(r.fullId).toBe('testpack/hi');
    expect(r.variant.id).toBe('hi');
    expect(r.pack).toBe(getPack('testpack'));
  });

  it('"<pack>" alone gives the default variant', () => {
    const r = resolveVariant('testpack');
    expect(r.variant.id).toBe('mr');
    expect(r.fullId).toBe('testpack/mr');
  });

  it('names come from the variant when it has them, else from the pack', () => {
    const pack = getPack('testpack')!;
    expect(resolveVariant('testpack/mr').names).toBe(pack.names);
    const en = resolveVariant('testpack/en-IN');
    expect(en.names).toBe(pack.variants[2]!.names);
    expect(en.names).not.toBe(pack.names);
  });

  it('a locale-like id falls back to shorter language tags', () => {
    expect(resolveVariant('testpack/mr-IN').fullId).toBe('testpack/mr');
    expect(resolveVariant('testpack/en-IN-x-family').fullId).toBe('testpack/en-IN');
  });

  it('throws for unknown packs and variants', () => {
    expect(() => resolveVariant('nopack/mr')).toThrow('unknown pack "nopack"');
    expect(() => resolveVariant('nopack')).toThrow('unknown pack "nopack"');
    expect(() => resolveVariant('testpack/gu')).toThrow('pack "testpack" has no variant "gu" (variants: mr, hi, en-IN)');
    expect(() => resolveVariant('testpack/en')).toThrow('no variant "en"');
    expect(() => resolveVariant('testpack/')).toThrow('empty variant');
    expect(() => resolveVariant('testpack/mr/extra')).toThrow('is not "<pack>/<variant>"');
    expect(() => resolveVariant('')).toThrow();
  });

  it('throws when the default variant is missing', () => {
    clearPacks();
    registerPack({ ...testPack(), defaultVariant: 'gu' });
    expect(() => resolveVariant('testpack')).toThrow('has no default variant "gu"');
  });

  it('resolvePackVariant accepts this pack’s qualified id but not another pack’s', () => {
    const p = testPack();
    expect(resolvePackVariant(p, 'testpack/hi').fullId).toBe('testpack/hi');
    expect(() => resolvePackVariant(p, 'other/mr')).toThrow('"other/mr" names another pack');
  });

  it('resolvePackVariant works on unregistered packs', () => {
    clearPacks();
    const p = packWith('loose');
    expect(resolvePackVariant(p).fullId).toBe('loose/mr');
    expect(resolvePackVariant(p, 'hi').variant.id).toBe('hi');
  });
});

describe('comparePackVersions', () => {
  it('follows semver precedence', () => {
    for (let i = 0; i < SEMVER_CHAIN.length; i++) {
      for (let j = 0; j < SEMVER_CHAIN.length; j++) {
        expect(Math.sign(comparePackVersions(SEMVER_CHAIN[i]!, SEMVER_CHAIN[j]!)!)).toBe(Math.sign(i - j));
      }
    }
  });

  it('ignores build metadata and compares long numbers exactly', () => {
    expect(comparePackVersions('1.0.0+a', '1.0.0+b')).toBe(0);
    expect(comparePackVersions('1.0.0-rc.1+x', '1.0.0-rc.1')).toBe(0);
    expect(comparePackVersions('1.0.90071992547409931', '1.0.90071992547409930')).toBe(1);
    expect(comparePackVersions('1.0.0-12345678901234567891', '1.0.0-12345678901234567890')).toBe(1);
  });

  it('is null when either is not a semantic version', () => {
    expect(comparePackVersions('latest', '1.0.0')).toBeNull();
    expect(comparePackVersions('1.0.0', '1.0')).toBeNull();
    expect(comparePackVersions('01.0.0', '1.0.0')).toBeNull();
    expect(comparePackVersions('1.0.0-', '1.0.0')).toBeNull();
    expect(comparePackVersions('1.0.0-01', '1.0.0')).toBeNull();
    expect(comparePackVersions(5 as unknown as string, '1.0.0')).toBeNull();
  });
});
