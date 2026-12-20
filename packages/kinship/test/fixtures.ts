import { applyOps, emptyTree, type EntityKind, type EntityMap, type OpBody, type ParentLink, type ParentLinkKind, type Sex, type TermOverride, type TreeState, type UnionKind, type UnionStatus } from '@ft/core';
import type { KinshipRuleSet } from '../src/index';

export const NOW = 1_700_000_000_000;
export const OWNER = 'u-owner';

const put = <K extends EntityKind>(entity: K, value: EntityMap[K]): OpBody => ({ type: 'entity.put', entity, value }) as OpBody;

/** Builds a valid TreeState through core.applyOps, so fixtures obey core's invariants. */
export class TreeBuilder {
  private readonly bodies: OpBody[] = [];

  person(id: string, sex: Sex, born?: [number, number?, number?]): this {
    this.bodies.push(put('person', { id, sex, living: 'living', createdBy: OWNER, createdAt: NOW }));
    if (born) this.born(id, ...born);
    return this;
  }

  people(sex: Sex, ...ids: string[]): this {
    for (const id of ids) this.person(id, sex);
    return this;
  }

  born(id: string, year: number, month?: number, day?: number): this {
    const parts: { calendar: 'gregorian'; year: number; month?: number; day?: number } = { calendar: 'gregorian', year };
    if (month !== undefined) parts.month = month;
    if (day !== undefined) parts.day = day;
    this.bodies.push(put('event', { id: `birth-${id}`, personId: id, type: 'birth', date: { parts } }));
    return this;
  }

  /** Parent link child → parent. */
  link(childId: string, parentId: string, kind: ParentLinkKind = 'birth', extra: Partial<ParentLink> = {}): this {
    this.bodies.push(put('parentLink', { id: `l-${childId}-${parentId}`, childId, parentId, kind, ...extra }));
    return this;
  }

  /** Birth child of both parents, with an optional sibling rank on both links. */
  child(childId: string, parents: string[], rank?: number): this {
    for (const p of parents) this.link(childId, p, 'birth', rank !== undefined ? { siblingRank: rank } : {});
    return this;
  }

  marry(a: string, b: string, status: UnionStatus = 'current', id = `u-${a}-${b}`): this {
    return this.union(a, b, 'marriage', status, id);
  }

  /** A union of any kind (engagement, partnership, unknown, marriage). */
  union(a: string, b: string, kind: UnionKind, status: UnionStatus = 'current', id = `u-${a}-${b}`): this {
    this.bodies.push(put('union', { id, partners: [a, b], kind, status }));
    return this;
  }

  override(id: string, path: string, variant: string, term: string, scope: TermOverride['scope'] = 'family', deleted = false): this {
    this.bodies.push(put('termOverride', { id, path, variant, term, scope }));
    if (deleted) this.bodies.push({ type: 'entity.delete', entity: 'termOverride', id });
    return this;
  }

  build(): TreeState {
    return applyOps(emptyTree({ name: 'Kinship fixture' }, OWNER, NOW), this.bodies, { actor: OWNER, now: NOW }).state;
  }
}

/**
 * A three-generation family seen from "me" (male):
 *   paternal grandparents gf + gm → tau (rank 1), dad (rank 2), chacha (rank 3), bua (rank 4), uncleU (no rank)
 *   maternal grandparents mgf + mgm → mamaE (b. 1960), mum (b. 1965), mamaY (b. 1970), no ranks
 *   dad + mum → eb (b. 1985), sis (b. 1988), me (b. 1990), yb (b. 1993)
 *   dad + ex (divorced) → half (b. 2000); ex is not my mother
 *   me + wife; wife's parents wf + wm → wife (b. 1991), wb (b. 1995)
 *   tau + taui → cousin (b. 1992)
 */
export function bigFamily(): TreeState {
  return new TreeBuilder()
    .people('male', 'gf', 'tau', 'dad', 'chacha', 'uncleU', 'mgf', 'wf', 'wb')
    .people('female', 'gm', 'bua', 'mgm', 'ex', 'wm', 'taui')
    .person('mamaE', 'male', [1960])
    .person('mum', 'female', [1965, 3, 1])
    .person('mamaY', 'male', [1970])
    .person('eb', 'male', [1985])
    .person('sis', 'female', [1988])
    .person('me', 'male', [1990, 5, 1])
    .person('yb', 'male', [1993])
    .person('half', 'female', [2000])
    .person('wife', 'female', [1991])
    .person('cousin', 'male', [1992])
    .born('wb', 1995)
    .marry('gf', 'gm')
    .marry('mgf', 'mgm')
    .marry('dad', 'mum')
    .marry('dad', 'ex', 'divorced')
    .marry('me', 'wife')
    .marry('wf', 'wm')
    .marry('tau', 'taui')
    .child('tau', ['gf', 'gm'], 1)
    .child('dad', ['gf', 'gm'], 2)
    .child('chacha', ['gf', 'gm'], 3)
    .child('bua', ['gf', 'gm'], 4)
    .child('uncleU', ['gf', 'gm'])
    .child('mamaE', ['mgf', 'mgm'])
    .child('mum', ['mgf', 'mgm'])
    .child('mamaY', ['mgf', 'mgm'])
    .child('eb', ['dad', 'mum'])
    .child('sis', ['dad', 'mum'])
    .child('me', ['dad', 'mum'])
    .child('yb', ['dad', 'mum'])
    .child('half', ['dad', 'ex'])
    .child('wife', ['wf', 'wm'])
    .child('wb', ['wf', 'wm'])
    .child('cousin', ['tau', 'taui'])
    .build();
}

/** A small test rule set (deliberately not the India pack). */
export const RULES: KinshipRuleSet = {
  rules: [
    { pattern: 'F', terms: { en: 'father', hi: 'pita' } },
    { pattern: 'M', terms: { en: 'mother', hi: 'maa' } },
    { pattern: 'F.F', terms: { en: 'paternal grandfather', hi: 'dada' } },
    { pattern: 'F.M', terms: { en: 'paternal grandmother', hi: 'dadi' } },
    { pattern: 'M.F', terms: { en: 'maternal grandfather', hi: 'nana' } },
    { pattern: 'M.M', terms: { en: 'maternal grandmother', hi: 'nani' } },
    { pattern: 'F.eB', terms: { hi: 'tau', 'en-IN': "father's elder brother" } },
    { pattern: 'F.yB', terms: { hi: 'chacha' } },
    // Generic: age unknown, or a variant without an age-specific term.
    { pattern: 'F.B', terms: { hi: 'chacha-tau', en: 'uncle' } },
    { pattern: 'F.Z', terms: { hi: 'bua', en: 'aunt' } },
    { pattern: 'M.B', terms: { hi: 'mama', en: 'uncle' } },
    { pattern: 'F.eB.W', terms: { hi: 'tai' } },
    { pattern: 'F.W', terms: { en: 'stepmother', hi: 'sauteli maa' } },
    { pattern: 'H.yB', when: { viewerSex: 'female' }, terms: { hi: 'devar' } },
    { pattern: 'H.eB', when: { viewerSex: 'female' }, terms: { hi: 'jeth' } },
    { pattern: 'W.B', when: { viewerSex: 'male' }, terms: { hi: 'saala' } },
    { pattern: 'Spo.Sib', terms: { en: 'sibling-in-law' } },
    { pattern: 'eB', terms: { hi: 'bhaiya', en: 'elder brother' } },
    { pattern: 'eZ', terms: { hi: 'didi' } },
    { pattern: 'Sib', terms: { en: 'sibling' } },
    { pattern: 'W', terms: { en: 'wife', hi: 'patni' } },
    { pattern: 'H', terms: { en: 'husband', hi: 'pati' } },
    { pattern: 'Par.Sib.Ch', terms: { en: 'cousin', 'en-IN': 'cousin brother' }, when: { targetSex: 'male' } },
    { pattern: 'Par.Sib.Ch', terms: { en: 'cousin', 'en-IN': 'cousin sister' } },
    { pattern: '*.*.*.*.*.*', terms: { en: 'distant relative' } },
  ],
  fallback: {
    words: {
      en: {
        F: 'father',
        M: 'mother',
        P: 'parent',
        S: 'son',
        D: 'daughter',
        C: 'child',
        B: 'brother',
        Z: 'sister',
        Sb: 'sibling',
        H: 'husband',
        W: 'wife',
        Sp: 'spouse',
        eB: 'elder brother',
        yB: 'younger brother',
        eZ: 'elder sister',
        yZ: 'younger sister',
      },
      hi: { F: 'pita', M: 'maa', B: 'bhai', eB: 'bade bhai', S: 'beta', D: 'beti', W: 'patni', H: 'pati', Z: 'behen' },
    },
    possessive: { en: "{owner}'s {thing}", hi: '{owner} ke {thing}' },
    self: { en: 'you', hi: 'aap' },
  },
};
