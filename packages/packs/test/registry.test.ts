import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPacks, getPack, listPacks, registerPack, resolvePackVariant, resolveVariant, unregisterPack, type CulturePack,
} from '../src/index';
import { testPack } from './fixtures';

const packWith = (id: string, version = '1.0.0'): CulturePack => ({ ...testPack(), id, version });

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

  it('a different version replaces the registered one', () => {
    registerPack(packWith('testpack', '1.0.0'));
    const newer = packWith('testpack', '1.1.0');
    registerPack(newer);
    expect(getPack('testpack')).toBe(newer);
    // Downgrades also replace: the registry holds whatever was registered last.
    const older = packWith('testpack', '0.9.0');
    registerPack(older);
    expect(getPack('testpack')).toBe(older);
    expect(listPacks()).toHaveLength(1);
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
