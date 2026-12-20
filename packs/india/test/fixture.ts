/**
 * A Marathi joint family built through core.applyOps, so the fixture obeys
 * core's invariants. Seen from Sanjay (male, b. 1990):
 *
 * Paternal side
 *   Govind (d. 1978) + Gangubai (deceased, widowed) → Vinayak
 *   Vinayak + Kamala → Prakash (rank 1), Suresh (rank 2, father), Mahesh (rank 3), Shobha (rank 4), Dilip (no rank)
 *   Prakash + Sunanda → Rahul, Pooja
 *   Mahesh + Vandana, childless → Aditya by dattak adoption (no birth parents recorded)
 *   Shobha + Anil → Amit, Neha
 * Maternal side
 *   Hari + Godavari → Ramchandra;  Hari + Parvati, childless (two current marriages: co-wives)
 *   Ramchandra + Sarala → Ravi (b. 1962), Asha (b. 1965, mother), Usha (b. 1968)
 *   Ravi + Meena → Sameer, Kavita
 *   Usha + Vijay → Rohan, Sneha
 * Sanjay's generation: Suresh + Asha → Ajay (1985), Smita (1987), Sanjay (1990), Anita (1993), Vikram (1995)
 *   Ajay + Priya → Arjun, Isha;  Smita + Nitin → Tanvi, Tanmay;  Vikram + Rekha
 *   Sanjay + Madhuri → Aarav, Diya
 * Madhuri's side
 *   Shrikant + Jyoti → Swati (1989), Madhuri (1992), Kunal (1996)
 *   Swati + Rajesh → Yash;  Rajesh + Leela (divorced) → Om  (Om and Yash are half-brothers)
 *   Pallavi + Sachin (d. 2014, widowed) → Ishaan (2012);  Kunal + Pallavi (her second marriage) → Riya (2021)
 *   Ishaan is linked to Kunal by a step link; Ishaan and Riya are half-siblings
 */
import {
  applyOps,
  emptyTree,
  type EntityKind,
  type EntityMap,
  type LivingStatus,
  type NameKind,
  type NamePart,
  type NamePartType,
  type OpBody,
  type ParentLink,
  type ParentLinkKind,
  type Sex,
  type TreeState,
  type UnionKind,
  type UnionStatus,
} from '@ft/core';

export const NOW = 1_766_000_000_000;
export const OWNER = 'u-owner';

const put = <K extends EntityKind>(entity: K, value: EntityMap[K]): OpBody => ({ type: 'entity.put', entity, value }) as OpBody;

type Ymd = [number, number?, number?];

const gregorian = ([year, month, day]: Ymd) => ({
  parts: {
    calendar: 'gregorian' as const,
    year,
    ...(month !== undefined ? { month } : {}),
    ...(day !== undefined ? { day } : {}),
  },
});

/** Shorthand for name parts: [type, value] pairs. */
export type PartSpec = Array<[NamePartType, string]>;

export class FamilyBuilder {
  private readonly bodies: OpBody[] = [];
  private nameSeq = 0;

  person(id: string, sex: Sex, opts: { born?: Ymd; died?: Ymd; living?: LivingStatus } = {}): this {
    const living: LivingStatus = opts.living ?? (opts.died ? 'deceased' : 'living');
    this.bodies.push(put('person', { id, sex, living, createdBy: OWNER, createdAt: NOW }));
    if (opts.born) this.bodies.push(put('event', { id: `birth-${id}`, personId: id, type: 'birth', date: gregorian(opts.born) }));
    if (opts.died) this.bodies.push(put('event', { id: `death-${id}`, personId: id, type: 'death', date: gregorian(opts.died) }));
    return this;
  }

  people(sex: Sex, ...ids: string[]): this {
    for (const id of ids) this.person(id, sex);
    return this;
  }

  /** Parent link child → parent. */
  link(childId: string, parentId: string, kind: ParentLinkKind = 'birth', extra: Partial<ParentLink> = {}): this {
    this.bodies.push(put('parentLink', { id: `l-${childId}-${parentId}`, childId, parentId, kind, ...extra }));
    return this;
  }

  /** Child of both parents through `kind` links, with an optional sibling rank on both links. */
  child(childId: string, parents: [string, string], rank?: number, kind: ParentLinkKind = 'birth'): this {
    for (const p of parents) this.link(childId, p, kind, rank !== undefined ? { siblingRank: rank } : {});
    return this;
  }

  /**
   * `order`: the union's place among each partner's unions (1 = first), keyed by person id.
   * `kind` (default marriage) and `id` (default "u-<a>-<b>") let a couple have an engagement and a marriage.
   */
  marry(a: string, b: string, opts: { status?: UnionStatus; on?: Ymd; order?: Record<string, number>; kind?: UnionKind; id?: string } = {}): this {
    const id = opts.id ?? `u-${a}-${b}`;
    this.bodies.push(
      put('union', { id, partners: [a, b], kind: opts.kind ?? 'marriage', status: opts.status ?? 'current', ...(opts.order ? { order: opts.order } : {}) }),
    );
    if (opts.on) this.bodies.push(put('event', { id: `marriage-${a}-${b}`, unionId: id, type: 'marriage', date: gregorian(opts.on) }));
    return this;
  }

  name(personId: string, script: 'Deva' | 'Latn', parts: PartSpec, kind: NameKind = 'birth', primary = true): this {
    const namedParts: NamePart[] = parts.map(([type, value]) => ({ type, value }));
    this.bodies.push(put('name', { id: `n${++this.nameSeq}-${personId}`, personId, kind, script, parts: namedParts, primary }));
    return this;
  }

  attribute(personId: string, key: string, value: string, special: boolean): this {
    this.bodies.push(
      put('attribute', {
        // Core ids are [A-Za-z0-9_-]: the dot of a pack key ("india.gotra") is not allowed.
        id: `a-${personId}-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`,
        personId,
        key,
        value,
        sensitivity: special ? 'special' : 'normal',
        ...(special ? { consent: { grantedBy: OWNER, at: NOW } } : {}),
      }),
    );
    return this;
  }

  build(): TreeState {
    const base = emptyTree({ name: 'Joshi family', packs: ['india'], defaultVariant: 'india/mr' }, OWNER, NOW);
    return applyOps(base, this.bodies, { actor: OWNER, now: NOW }).state;
  }
}

const G = (given: string, surname: string, extra: PartSpec = []): PartSpec => [['given', given], ...extra, ['surname', surname]];

export function joshiFamily(): TreeState {
  const b = new FamilyBuilder();

  // Paternal great-grandparents and grandparents.
  b.person('govind', 'male', { born: [1905], died: [1978, 9, 14] })
    .person('gangubai', 'female', { born: [1910], died: [1985] })
    .person('vinayak', 'male', { born: [1932] })
    .person('kamala', 'female', { born: [1938] })
    // Govind died first: Gangubai was his widow.
    .marry('govind', 'gangubai', { status: 'widowed' })
    .child('vinayak', ['govind', 'gangubai'])
    .marry('vinayak', 'kamala');

  // Father's generation: ranks decide elder/younger (no birth dates), Dilip's order is unknown.
  b.people('male', 'prakash', 'suresh', 'mahesh', 'dilip', 'anil')
    .people('female', 'shobha', 'sunanda', 'vandana')
    .child('prakash', ['vinayak', 'kamala'], 1)
    .child('suresh', ['vinayak', 'kamala'], 2)
    .child('mahesh', ['vinayak', 'kamala'], 3)
    .child('shobha', ['vinayak', 'kamala'], 4)
    .child('dilip', ['vinayak', 'kamala'])
    .marry('prakash', 'sunanda')
    .marry('mahesh', 'vandana')
    .marry('shobha', 'anil');
  b.person('rahul', 'male').person('pooja', 'female').child('rahul', ['prakash', 'sunanda']).child('pooja', ['prakash', 'sunanda']);
  // Dattak: the childless couple adopts Aditya; his birth parents are not in the tree.
  b.person('aditya', 'male', { born: [1994] }).child('aditya', ['mahesh', 'vandana'], undefined, 'dattak');
  b.person('amit', 'male').person('neha', 'female').child('amit', ['shobha', 'anil']).child('neha', ['shobha', 'anil']);

  // Maternal side: birth dates decide elder/younger.
  b.person('hari', 'male', { born: [1908], died: [1980] })
    .person('godavari', 'female', { born: [1912], died: [1990] })
    .person('ramchandra', 'male', { born: [1935] })
    .person('sarala', 'female', { born: [1940] })
    .marry('hari', 'godavari')
    .child('ramchandra', ['hari', 'godavari'])
    // A second wife while the first marriage still stood: both unions are current (co-wives).
    .person('parvati', 'female', { born: [1915], died: [1995] })
    .marry('hari', 'parvati')
    .marry('ramchandra', 'sarala')
    .person('ravi', 'male', { born: [1962] })
    .person('asha', 'female', { born: [1965] })
    .person('usha', 'female', { born: [1968] })
    .child('ravi', ['ramchandra', 'sarala'])
    .child('asha', ['ramchandra', 'sarala'])
    .child('usha', ['ramchandra', 'sarala'])
    .people('female', 'meena')
    .people('male', 'vijay')
    .marry('ravi', 'meena')
    .marry('usha', 'vijay');
  b.person('sameer', 'male').person('kavita', 'female').child('sameer', ['ravi', 'meena']).child('kavita', ['ravi', 'meena']);
  b.person('rohan', 'male').person('sneha', 'female').child('rohan', ['usha', 'vijay']).child('sneha', ['usha', 'vijay']);

  // Sanjay's generation.
  b.marry('suresh', 'asha', { on: [1983, 5, 10] })
    .person('ajay', 'male', { born: [1985] })
    .person('smita', 'female', { born: [1987] })
    .person('sanjay', 'male', { born: [1990, 3, 12] })
    .person('anita', 'female', { born: [1993] })
    .person('vikram', 'male', { born: [1995] });
  for (const c of ['ajay', 'smita', 'sanjay', 'anita', 'vikram']) b.child(c, ['suresh', 'asha']);
  b.people('female', 'priya', 'rekha')
    .people('male', 'nitin')
    .marry('ajay', 'priya')
    .marry('smita', 'nitin')
    .marry('vikram', 'rekha')
    .person('arjun', 'male', { born: [2012] })
    .person('isha', 'female', { born: [2015] })
    .child('arjun', ['ajay', 'priya'])
    .child('isha', ['ajay', 'priya'])
    .person('tanvi', 'female', { born: [2014] })
    .person('tanmay', 'male', { born: [2016] })
    .child('tanvi', ['smita', 'nitin'])
    .child('tanmay', ['smita', 'nitin']);

  // Madhuri's family.
  b.person('shrikant', 'male', { born: [1960] })
    .person('jyoti', 'female', { born: [1964] })
    .marry('shrikant', 'jyoti')
    .person('swati', 'female', { born: [1989] })
    .person('madhuri', 'female', { born: [1992, 7, 4] })
    .person('kunal', 'male', { born: [1996] })
    .child('swati', ['shrikant', 'jyoti'])
    .child('madhuri', ['shrikant', 'jyoti'])
    .child('kunal', ['shrikant', 'jyoti'])
    .people('male', 'rajesh')
    .people('female', 'leela', 'pallavi')
    .marry('swati', 'rajesh')
    .marry('rajesh', 'leela', { status: 'divorced' })
    // Pallavi was widowed, then married Kunal; her son Ishaan is Kunal's stepson by a step link.
    .person('sachin', 'male', { born: [1985], died: [2014] })
    .person('ishaan', 'male', { born: [2012] })
    .marry('pallavi', 'sachin', { status: 'widowed', order: { pallavi: 1, sachin: 1 } })
    .child('ishaan', ['pallavi', 'sachin'])
    .marry('kunal', 'pallavi', { order: { kunal: 1, pallavi: 2 } })
    .link('ishaan', 'kunal', 'step')
    .person('riya', 'female', { born: [2021] })
    .child('riya', ['kunal', 'pallavi'])
    .person('om', 'male', { born: [2008] })
    .child('om', ['rajesh', 'leela'])
    .person('yash', 'male', { born: [2015] })
    .child('yash', ['swati', 'rajesh']);

  b.marry('sanjay', 'madhuri', { on: [2016, 12, 24] })
    .person('aarav', 'male', { born: [2018, 1, 9] })
    .person('diya', 'female', { born: [2020, 12, 25] })
    .child('aarav', ['sanjay', 'madhuri'])
    .child('diya', ['sanjay', 'madhuri']);

  // Names (Devanagari, some also Latin). Married women carry a separate married record.
  b.name('govind', 'Deva', G('गोविंद', 'जोशी'))
    .name('gangubai', 'Deva', G('गंगूबाई', 'खरे'), 'birth', false)
    .name('gangubai', 'Deva', G('गंगूबाई', 'जोशी'), 'married')
    .name('vinayak', 'Deva', [['honorific', 'श्री.'], ['given', 'विनायक'], ['surname', 'जोशी']])
    .name('suresh', 'Deva', G('सुरेश', 'जोशी'))
    .name('suresh', 'Latn', G('Suresh', 'Joshi'))
    .name('mahesh', 'Deva', G('महेश', 'जोशी'))
    // A dattak son's middle name is computed from his adoptive father (linkKinds), never stored.
    .name('aditya', 'Deva', G('आदित्य', 'जोशी'))
    .name('ramchandra', 'Deva', G('रामचंद्र', 'देशपांडे'))
    .name('asha', 'Deva', G('आशा', 'देशपांडे'), 'birth', false)
    .name('asha', 'Deva', G('आशा', 'जोशी'), 'married')
    .name('ajay', 'Deva', G('अजय', 'जोशी'))
    .name('smita', 'Deva', G('स्मिता', 'जोशी'), 'birth', false)
    .name('smita', 'Deva', G('स्मिता', 'पाटील'), 'married')
    .name('nitin', 'Deva', G('नितीन', 'पाटील'))
    .name('sanjay', 'Deva', G('संजय', 'जोशी'))
    .name('sanjay', 'Latn', G('Sanjay', 'Joshi'))
    .name('anita', 'Deva', G('अनिता', 'जोशी'))
    .name('shrikant', 'Deva', G('श्रीकांत', 'देशमुख'))
    .name('madhuri', 'Deva', G('माधुरी', 'देशमुख'), 'birth', false)
    .name('madhuri', 'Deva', G('माधुरी', 'जोशी'), 'married')
    .name('aarav', 'Deva', G('आरव', 'जोशी'))
    .name('diya', 'Deva', G('दिया', 'जोशी'))
    .name('kunal', 'Deva', G('कुणाल', 'देशमुख'))
    .name('pallavi', 'Deva', G('पल्लवी', 'कर्वे'), 'birth', false)
    .name('pallavi', 'Deva', G('पल्लवी', 'देशमुख'), 'married')
    .name('sachin', 'Deva', G('सचिन', 'गोखले'))
    .name('ishaan', 'Deva', G('ईशान', 'गोखले'))
    .name('riya', 'Deva', G('रिया', 'देशमुख'));

  // Pack fields: set once at the top of each line, inherited by everyone below.
  b.attribute('vinayak', 'india.gotra', 'भारद्वाज', true)
    .attribute('vinayak', 'india.kuldevi', 'तुळजाभवानी', true)
    .attribute('vinayak', 'india.native-place', 'कोल्हापूर', false)
    .attribute('shrikant', 'india.gotra', 'कश्यप', true)
    .attribute('shrikant', 'india.kuldevi', 'एकवीरा', true)
    .attribute('shrikant', 'india.native-place', 'रत्नागिरी', false);

  return b.build();
}
