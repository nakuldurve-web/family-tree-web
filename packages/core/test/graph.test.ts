import { describe, expect, it } from 'vitest';
import type { FamilyDate } from '@ft/dates';
import {
  ancestorsOf,
  childrenOf,
  createGraph,
  descendantsOf,
  findPaths,
  generationOf,
  getPerson,
  isMinor,
  memberForPerson,
  parentsOf,
  relativeAge,
  resolveAttribute,
  roleOf,
  siblingsOf,
  spousesOf,
  unionsOf,
  type TreeState,
} from '../src/index';
import { TODAY, apply, attr, base, event, family, gdate, link, person, put, union, withMember } from './helpers';

describe('selectors', () => {
  it('getPerson / roleOf / memberForPerson', () => {
    let s = withMember(family(), 'u1', 'editor', 'me');
    expect(getPerson(s, 'me')?.id).toBe('me');
    expect(getPerson(s, 'ghost')).toBeUndefined();
    expect(roleOf(s, 'u-owner')).toBe('owner');
    expect(roleOf(s, 'u1')).toBe('editor');
    expect(roleOf(s, 'nobody')).toBeNull();
    expect(memberForPerson(s, 'me')?.userId).toBe('u1');
    expect(memberForPerson(s, 'bro')).toBeUndefined();
    s = apply(s, put('person', person('x')), { type: 'entity.delete', entity: 'person', id: 'x' }, { type: 'member.remove', userId: 'u1' });
    expect(getPerson(s, 'x')).toBeUndefined();
    expect(roleOf(s, 'u1')).toBeNull();
    expect(memberForPerson(s, 'me')).toBeUndefined();
  });
});

describe('parents, children, unions', () => {
  it('lists active links only, with kind filter and birth order', () => {
    const s = apply(family(), put('person', person('step')), put('parentLink', link('l-step', 'me', 'step', 'step')), put('person', person('gone')), put('parentLink', link('l-gone', 'gone', 'dad')), { type: 'entity.delete', entity: 'person', id: 'gone' });
    expect(parentsOf(s, 'me').map((p) => p.personId)).toEqual(['dad', 'mum', 'step']);
    expect(parentsOf(s, 'me', ['step']).map((p) => p.personId)).toEqual(['step']);
    expect(childrenOf(s, 'dad').map((c) => c.personId)).toEqual(['bro', 'me']);
    expect(childrenOf(s, 'dad', ['adoptive'])).toEqual([]);
  });

  it('unions and spouses with currentOnly', () => {
    const s = apply(family(), put('person', person('ex')), put('union', union('u-ex', 'dad', 'ex', { status: 'divorced', order: { dad: 1 } })), put('union', union('u-p2', 'dad', 'mum', { kind: 'marriage' })), { type: 'entity.patch', entity: 'union', id: 'u-p', patch: { order: { dad: 2 } } });
    expect(unionsOf(s, 'dad').map((u) => u.id)).toEqual(['u-ex', 'u-p', 'u-p2']);
    expect(spousesOf(s, 'dad').map((x) => x.personId)).toEqual(['ex', 'mum', 'mum']);
    expect(spousesOf(s, 'dad', { currentOnly: true }).map((x) => x.union.id)).toEqual(['u-p', 'u-p2']);
  });
});

describe('relativeAge', () => {
  it('uses birth dates when precise enough, then sibling rank', () => {
    const s = family();
    expect(relativeAge(s, 'bro', 'me')).toBe('elder'); // 1988 vs 1990-05-01
    expect(relativeAge(s, 'me', 'bro')).toBe('younger');
    expect(relativeAge(s, 'me', 'me')).toBe('same');
    // Same year: dates cannot separate; falls back to rank.
    const s2 = apply(s, { type: 'entity.patch', entity: 'event', id: 'e-bro-birth', patch: { date: gdate(1990) } });
    expect(relativeAge(s2, 'bro', 'me')).toBe('elder');
    // No ranks and overlapping dates: unknown.
    const s3 = apply(s2, { type: 'entity.patch', entity: 'parentLink', id: 'l-bro-dad', patch: {}, unset: ['siblingRank'] }, { type: 'entity.patch', entity: 'parentLink', id: 'l-bro-mum', patch: {}, unset: ['siblingRank'] });
    expect(relativeAge(s3, 'bro', 'me')).toBe('unknown');
  });

  it('treats about/before/after conservatively and same-day births as same unless ranked', () => {
    const base = apply(family(), put('person', person('a')), put('person', person('b')));
    const withDates = (da: FamilyDate, db: FamilyDate): TreeState =>
      apply(base, put('event', event('ea', 'a', 'birth', da)), put('event', event('eb', 'b', 'birth', db)));
    const q = (year: number, qualifier: FamilyDate['qualifier']): FamilyDate => gdate(year, undefined, undefined, { qualifier });
    expect(relativeAge(withDates(q(1950, 'about'), gdate(1952)), 'a', 'b')).toBe('unknown');
    expect(relativeAge(withDates(q(1950, 'about'), gdate(1960)), 'a', 'b')).toBe('elder');
    expect(relativeAge(withDates(q(1950, 'before'), gdate(1951)), 'a', 'b')).toBe('elder');
    expect(relativeAge(withDates(q(1950, 'after'), gdate(1949)), 'a', 'b')).toBe('younger');
    expect(relativeAge(withDates(q(1950, 'after'), gdate(1951)), 'a', 'b')).toBe('unknown');
    expect(relativeAge(withDates(gdate(1950, 1, 1, { rangeEnd: { calendar: 'gregorian', year: 1960 } }), gdate(1955)), 'a', 'b')).toBe('unknown');
    expect(relativeAge(withDates(gdate(1950, 1, 1, { rangeEnd: { calendar: 'gregorian', year: 1960 } }), gdate(1961)), 'a', 'b')).toBe('elder');
    const twins = withDates(gdate(1990, 1, 1), gdate(1990, 1, 1));
    expect(relativeAge(twins, 'a', 'b')).toBe('same');
    const ranked = apply(twins, put('parentLink', link('la', 'a', 'dad', 'birth', { siblingRank: 4 })), put('parentLink', link('lb', 'b', 'dad', 'birth', { siblingRank: 3 })));
    expect(relativeAge(ranked, 'a', 'b')).toBe('younger');
    const approxOnly = apply(base, put('event', event('ea', 'a', 'birth', { parts: { calendar: 'hindu-amanta', masa: 'chaitra' }, approx: { year: 1940 } })), put('event', event('eb', 'b', 'birth', gdate(1941))));
    expect(relativeAge(approxOnly, 'a', 'b')).toBe('elder');
  });
});

describe('siblingsOf', () => {
  it('classifies full, half, step and adoptive siblings', () => {
    const s = apply(
      family(),
      put('person', person('half')),
      put('person', person('other-mum')),
      put('parentLink', link('l-half-dad', 'half', 'dad')),
      put('parentLink', link('l-half-om', 'half', 'other-mum')),
      put('person', person('stepkid')),
      put('parentLink', link('l-sk', 'stepkid', 'mum', 'step')),
      put('person', person('adopted')),
      put('parentLink', link('l-ad', 'adopted', 'dad', 'adoptive')),
      put('person', person('fostered')),
      put('parentLink', link('l-fo', 'fostered', 'dad', 'foster')),
    );
    const sib = Object.fromEntries(siblingsOf(s, 'me').map((x) => [x.personId, x]));
    expect(sib.bro).toEqual({ personId: 'bro', relation: 'full', relativeAge: 'elder' });
    expect(sib.half?.relation).toBe('half');
    expect(sib.stepkid?.relation).toBe('step');
    expect(sib.adopted?.relation).toBe('adoptive');
    expect(sib.fostered?.relation).toBe('other');
    expect(siblingsOf(s, 'me')[0]?.personId).toBe('bro');
    expect(siblingsOf(s, 'ghost')).toEqual([]);
  });

  it("is only 'half' when a different second birth parent is recorded (as @ft/kinship decides)", () => {
    // Two brothers with only their father entered are not provably half-siblings.
    const s = apply(
      base(),
      put('person', person('f', { sex: 'male' })),
      put('person', person('m1', { sex: 'female' })),
      put('person', person('b1', { sex: 'male' })),
      put('person', person('b2', { sex: 'male' })),
      put('parentLink', link('l-b1', 'b1', 'f')),
      put('parentLink', link('l-b2', 'b2', 'f')),
    );
    expect(siblingsOf(s, 'b1').map((x) => x.relation)).toEqual(['full']);
    expect(siblingsOf(s, 'b2').map((x) => x.relation)).toEqual(['full']);
    // Recording b1's mother makes them provably half-siblings, seen from either side.
    const t = apply(s, put('parentLink', link('l-b1-m', 'b1', 'm1')));
    expect(siblingsOf(t, 'b1').map((x) => x.relation)).toEqual(['half']);
    expect(siblingsOf(t, 'b2').map((x) => x.relation)).toEqual(['half']);
    // Non-birth parents do not count as the second birth parent.
    const u = apply(s, put('parentLink', link('l-b1-m', 'b1', 'm1', 'adoptive')));
    expect(siblingsOf(u, 'b2').map((x) => x.relation)).toEqual(['full']);
  });
});

describe('ancestors and descendants', () => {
  it('BFS with depth, de-duplicated across pedigree collapse', () => {
    // cousin marriage: kid's parents share grandparents gf/gm
    const s = apply(
      family(),
      put('person', person('aunt')),
      put('parentLink', link('l-aunt-gf', 'aunt', 'gf')),
      put('person', person('cousin', { sex: 'male' })),
      put('parentLink', link('l-cousin', 'cousin', 'aunt')),
      put('union', union('u-c', 'me', 'cousin')),
      put('person', person('kid')),
      put('parentLink', link('l-kid-me', 'kid', 'me')),
      put('parentLink', link('l-kid-c', 'kid', 'cousin')),
    );
    const anc = ancestorsOf(s, 'kid');
    expect(anc.filter((a) => a.personId === 'gf')).toEqual([{ personId: 'gf', depth: 3 }]);
    expect(anc.map((a) => a.personId).sort()).toEqual(['aunt', 'cousin', 'dad', 'gf', 'gm', 'me', 'mum'].sort());
    expect(ancestorsOf(s, 'kid', 1).map((a) => a.personId).sort()).toEqual(['cousin', 'me']);
    expect(ancestorsOf(s, 'kid', 0)).toEqual([]);
    const desc = descendantsOf(s, 'gf');
    expect(desc.find((d) => d.personId === 'kid')).toEqual({ personId: 'kid', depth: 3 });
    expect(new Set(desc.map((d) => d.personId)).size).toBe(desc.length);

    const paths = findPaths(s, 'kid', 'gf', { includeSpouses: false });
    const shortest = paths.filter((p) => p.steps.length === 3);
    expect(shortest.map((p) => p.steps.map((st) => st.personId).join('>'))).toEqual(['cousin>aunt>gf', 'me>dad>gf']);
    expect(paths.slice(0, 2)).toEqual(shortest);
    expect(paths.slice(2).every((p) => p.steps.length > 3)).toBe(true);
  });
});

describe('findPaths', () => {
  it('returns shortest paths first, deterministic, capped', () => {
    const s = family();
    const p = findPaths(s, 'me', 'dad');
    expect(p[0]?.steps).toEqual([{ kind: 'parent', personId: 'dad', linkKind: 'birth' }]);
    expect(p[1]?.steps).toEqual([
      { kind: 'parent', personId: 'mum', linkKind: 'birth' },
      { kind: 'spouse', personId: 'dad', unionId: 'u-p' },
    ]);
    expect(p.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < p.length; i++) expect((p[i]?.steps.length ?? 0) >= (p[i - 1]?.steps.length ?? 0)).toBe(true);
    expect(findPaths(s, 'me', 'dad')).toEqual(p);
    expect(findPaths(s, 'me', 'dad', { maxPaths: 1 })).toHaveLength(1);
    expect(findPaths(s, 'me', 'me')).toEqual([{ from: 'me', to: 'me', steps: [] }]);
    expect(findPaths(s, 'me', 'ghost')).toEqual([]);
    const sib = findPaths(s, 'me', 'bro', { maxPaths: 2, includeSpouses: false });
    expect(sib.map((x) => x.steps.map((st) => `${st.kind}:${st.personId}`).join(' '))).toEqual(['parent:dad child:bro', 'parent:mum child:bro']);
    expect(findPaths(s, 'me', 'gm', { maxDepth: 1 })).toEqual([]);
    expect(findPaths(s, 'me', 'mum', { linkKinds: ['adoptive'], includeSpouses: false })).toEqual([]);
  });

  it('paths are simple and every step follows a real edge', () => {
    const s = family();
    const g = createGraph(s);
    for (const p of findPaths(s, 'bro', 'gm', { maxPaths: 20, maxDepth: 6 })) {
      const ids = [p.from, ...p.steps.map((x) => x.personId)];
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids[ids.length - 1]).toBe('gm');
      let cur = p.from;
      for (const st of p.steps) {
        if (st.kind === 'parent') expect(g.parentsOf(cur).some((x) => x.personId === st.personId)).toBe(true);
        if (st.kind === 'child') expect(g.childrenOf(cur).some((x) => x.personId === st.personId)).toBe(true);
        if (st.kind === 'spouse') expect(g.spousesOf(cur).some((x) => x.personId === st.personId && x.union.id === st.unionId)).toBe(true);
        cur = st.personId;
      }
    }
  });
});

describe('generationOf', () => {
  it('counts from the founder, takes a spouse generation for in-laws, else null', () => {
    const s = apply(family(), { type: 'settings.patch', patch: { founderIds: ['gf'] } }, put('person', person('stranger')));
    expect(generationOf(s, 'gf')).toBe(1);
    expect(generationOf(s, 'dad')).toBe(2);
    expect(generationOf(s, 'me')).toBe(3);
    expect(generationOf(s, 'mum')).toBe(2);
    expect(generationOf(s, 'gm')).toBe(1);
    expect(generationOf(s, 'stranger')).toBeNull();
    expect(generationOf(s, 'me', 'dad')).toBe(2);
    expect(generationOf(family(), 'me')).toBeNull();
  });
});

describe('isMinor', () => {
  it('managedBy, conservative age, deceased never minor', () => {
    const s = apply(
      family(),
      put('person', person('kid', { managedBy: ['me'] })),
      put('person', person('teen')),
      put('event', event('e-teen', 'teen', 'birth', gdate(2008))), // could be 17 on 2026-12-19
      put('person', person('adult')),
      put('event', event('e-adult', 'adult', 'birth', gdate(2008, 12, 1))),
      put('person', person('dead', { living: 'deceased', managedBy: ['me'] })),
      put('person', person('vague')),
      put('event', event('e-vague', 'vague', 'birth', gdate(2000, undefined, undefined, { qualifier: 'after' }))),
      put('person', person('abt')),
      put('event', event('e-abt', 'abt', 'birth', gdate(2006, undefined, undefined, { qualifier: 'about' }))),
    );
    expect(isMinor(s, 'kid', TODAY)).toBe(true);
    expect(isMinor(s, 'teen', TODAY)).toBe(true);
    expect(isMinor(s, 'adult', TODAY)).toBe(false);
    expect(isMinor(s, 'dead', TODAY)).toBe(false);
    expect(isMinor(s, 'vague', TODAY)).toBe(false);
    expect(isMinor(s, 'abt', TODAY)).toBe(true);
    expect(isMinor(s, 'me', TODAY)).toBe(false);
    expect(isMinor(s, 'ghost', TODAY)).toBe(false);
    expect(isMinor(apply(s, { type: 'settings.patch', patch: { minorAge: 21 } }), 'adult', TODAY)).toBe(true);
  });
});

describe('resolveAttribute', () => {
  function clan(): TreeState {
    return apply(
      family(),
      put('attribute', attr('g-gf', 'gf', 'india.gotra', 'Kashyap', { sensitivity: 'special' })),
      put('attribute', attr('m-gm', 'gm', 'clan', 'Moon')),
      put('person', person('wife', { sex: 'female' })),
      put('person', person('wdad', { sex: 'male' })),
      put('parentLink', link('l-w', 'wife', 'wdad')),
      put('attribute', attr('g-wdad', 'wdad', 'india.gotra', 'Bharadwaj')),
      put('union', union('u-bw', 'bro', 'wife')),
    );
  }
  it('own value first, then the father line', () => {
    const s = clan();
    const rule = { inherit: 'patrilineal' as const, keepOnMarriage: true };
    expect(resolveAttribute(s, 'gf', 'india.gotra', rule)).toEqual({ value: 'Kashyap', sourcePersonId: 'gf', inherited: false, attributeId: 'g-gf' });
    expect(resolveAttribute(s, 'me', 'india.gotra', rule)).toEqual({ value: 'Kashyap', sourcePersonId: 'gf', inherited: true, attributeId: 'g-gf' });
    expect(resolveAttribute(s, 'wife', 'india.gotra', rule)?.value).toBe('Bharadwaj');
    expect(resolveAttribute(s, 'me', 'india.gotra', { inherit: 'none', keepOnMarriage: true })).toBeNull();
    expect(resolveAttribute(s, 'mum', 'india.gotra', rule)).toBeNull();
  });
  it('married women take the husband line when keepOnMarriage is false', () => {
    const s = clan();
    const rule = { inherit: 'patrilineal' as const, keepOnMarriage: false };
    expect(resolveAttribute(s, 'wife', 'india.gotra', rule)?.sourcePersonId).toBe('gf');
    const divorced = apply(s, { type: 'entity.patch', entity: 'union', id: 'u-bw', patch: { status: 'divorced' } });
    expect(resolveAttribute(divorced, 'wife', 'india.gotra', rule)?.value).toBe('Bharadwaj');
  });
  it('matrilineal walks the mother line; married men take the wife line', () => {
    const s = clan();
    expect(resolveAttribute(s, 'dad', 'clan', { inherit: 'matrilineal', keepOnMarriage: true })?.value).toBe('Moon');
    expect(resolveAttribute(s, 'me', 'clan', { inherit: 'matrilineal', keepOnMarriage: true })).toBeNull();
    const s2 = apply(s, put('attribute', attr('m-mum', 'mum', 'clan', 'Sun')));
    expect(resolveAttribute(s2, 'me', 'clan', { inherit: 'matrilineal', keepOnMarriage: true })?.value).toBe('Sun');
    expect(resolveAttribute(s2, 'dad', 'clan', { inherit: 'matrilineal', keepOnMarriage: false })?.value).toBe('Sun');
  });
});
