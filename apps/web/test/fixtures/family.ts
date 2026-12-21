/** Fictional families for the tree explorer tests (deterministic; no real people). */
import { emptyTree, type Id, type ParentLinkKind, type Sex, type TreeState } from '@ft/core';

export const NOW = Date.UTC(2026, 0, 1);

export class Fam {
  readonly state: TreeState = emptyTree({ name: 'Fictional family', packs: ['india'], defaultVariant: 'india/en-IN' }, 'u-owner', NOW, 'Owner');
  private n = 0;

  person(id: Id, sex: Sex = 'unknown', given = id, extra: { placeholder?: boolean } = {}): this {
    this.state.persons[id] = { id, sex, living: 'living', createdBy: 'u-owner', createdAt: NOW + this.n++, ...extra };
    const nid = `n-${id}`;
    this.state.names[nid] = { id: nid, personId: id, kind: 'birth', script: 'Latn', primary: true, parts: [{ type: 'given', value: given }, { type: 'surname', value: 'Fictionalkar' }] };
    return this;
  }

  link(child: Id, parent: Id, kind: ParentLinkKind = 'birth', unionId?: Id): this {
    const id = `l${this.n++}`;
    this.state.parentLinks[id] = { id, childId: child, parentId: parent, kind, ...(unionId ? { unionId } : {}) };
    return this;
  }

  union(id: Id, a: Id, b: Id): this {
    this.state.unions[id] = { id, partners: [a, b], kind: 'marriage', status: 'current' };
    return this;
  }

  /** A couple and their children (persons created when missing). */
  family(unionId: Id, father: Id, mother: Id, kids: Array<[Id, Sex]>): this {
    if (!this.state.persons[father]) this.person(father, 'male');
    if (!this.state.persons[mother]) this.person(mother, 'female');
    this.union(unionId, father, mother);
    for (const [k, sex] of kids) {
      if (!this.state.persons[k]) this.person(k, sex);
      this.link(k, father, 'birth', unionId).link(k, mother, 'birth', unionId);
    }
    return this;
  }
}

/**
 * Two founder families (A and B) and a small in-law family (W):
 *
 *   A1 + A2 → A3 (m), A4 (f)
 *   A3 + W3 (W3 is the daughter of W1 + W2, sister of W4) → ME (m), SIS (f)
 *   A4 + X1 (married in, no parents) → C1
 *   ME + B3 (B3 is from family B) → K1, K2
 *   B1 + B2 → B3 (f), B4 (m); B4 + Y1 → B5
 *   Z1 + Z2 → Z3 (an unrelated family too small to be a founder tree)
 */
export function sample(): Fam {
  return new Fam()
    .family('uA', 'A1', 'A2', [
      ['A3', 'male'],
      ['A4', 'female'],
    ])
    .family('uW', 'W1', 'W2', [
      ['W3', 'female'],
      ['W4', 'male'],
    ])
    .family('uME', 'A3', 'W3', [
      ['ME', 'male'],
      ['SIS', 'female'],
    ])
    .family('uC', 'X1', 'A4', [['C1', 'female']])
    .family('uB', 'B1', 'B2', [
      ['B3', 'female'],
      ['B4', 'male'],
    ])
    .family('uK', 'ME', 'B3', [
      ['K1', 'male'],
      ['K2', 'female'],
    ])
    .family('uB5', 'B4', 'Y1', [['B5', 'male']])
    .family('uZ', 'Z1', 'Z2', [['Z3', 'male']]);
}

/** Deterministic pseudo-random numbers (LCG). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * A big fictional family of about `size` people: `founders` founder couples, each line
 * person marries someone from outside (about a quarter of them with their own parents and
 * a sibling), 0–4 children per couple.
 */
export function bigFamily(size: number, founders = 2, seed = 11): { fam: Fam; ids: Id[] } {
  const rand = rng(seed);
  const fam = new Fam();
  const ids: Id[] = [];
  let n = 0;
  const next = (sex: Sex): Id => {
    const id = `p${n++}`;
    fam.person(id, sex, `Person${n}`);
    ids.push(id);
    return id;
  };
  const queue: Id[] = [];
  for (let f = 0; f < founders; f++) {
    const a = next('male');
    const b = next('female');
    const kids: Array<[Id, Sex]> = [];
    for (let k = 0; k < 3; k++) {
      const sex: Sex = rand() < 0.5 ? 'male' : 'female';
      const c = next(sex);
      kids.push([c, sex]);
      queue.push(c);
    }
    fam.family(`uf${f}`, a, b, kids);
  }
  let u = 0;
  while (queue.length && n < size) {
    const p = queue.shift() as Id;
    if (rand() < 0.2) continue;
    const pSex = fam.state.persons[p]!.sex;
    const spouse = next(pSex === 'male' ? 'female' : 'male');
    if (rand() < 0.25 && n < size - 3) {
      // The spouse's parents and a sibling (an in-law family).
      const f1 = next('male');
      const f2 = next('female');
      const sib = next('male');
      fam.family(`ui${u++}`, f1, f2, [
        [spouse, fam.state.persons[spouse]!.sex],
        [sib, 'male'],
      ]);
    }
    const kids: Array<[Id, Sex]> = [];
    const count = Math.floor(rand() * 5);
    for (let k = 0; k < count && n < size; k++) {
      const sex: Sex = rand() < 0.5 ? 'male' : 'female';
      const c = next(sex);
      kids.push([c, sex]);
      queue.push(c);
    }
    const [father, mother] = pSex === 'male' ? [p, spouse] : [spouse, p];
    fam.family(`u${u++}`, father, mother, kids);
    if (queue.length === 0 && n < size) queue.push(ids[Math.floor(rand() * ids.length)] as Id);
  }
  return { fam, ids };
}
