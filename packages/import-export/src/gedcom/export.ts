/**
 * GEDCOM export (7.0 or 5.5.1) of a tree state.
 *
 * Mapping:
 * - Person → INDI (UID / _UID keeps our id), Name → NAME with pieces
 *   (GIVN, SURN, NICK, NPFX, NSFX; extension tags for our other part types);
 *   a name in another script that is a variant of a record → TRAN + LANG
 *   (7.0) or _TRAN (5.5.1) under that record's NAME.
 * - Union → FAM (HUSB/WIFE, MARR/DIV, _KIND, _STAT, _START/_END). Parent
 *   links without a union are grouped into extra FAMs marked _SYNTH (no
 *   union is created when read back).
 * - ParentLink → FAMC with PEDI; sibling rank → _SIBRANK. When the links of
 *   one child in one family differ (kind, rank, or only one partner is a
 *   parent) each link is spelled out with _PARENT.
 * - Tie → _TIE, Attribute → _ATTR (TYPE key, _VTYPE, _SENS, _GROUP privacy
 *   group, _CONSENT), Note → NOTE (tree-level notes → shared notes),
 *   MediaItem → OBJE.
 * - Dates: see dates.ts.
 *
 * With `nameRules`, the NAME line shows computed parts too (e.g. the Marathi
 * father's/husband's name) so other tools display the full name; the pieces
 * stay the stored parts.
 *
 * Pure: reads `state`, returns text; `now` only dates the header.
 */
import {
  createGraph,
  type Attribute,
  type Id,
  type LifeEvent,
  type MediaItem,
  type Millis,
  type Name,
  type NamePart,
  type Note,
  type ParentLink,
  type Person,
  type Place,
  type Tie,
  type TreeState,
  type Union,
} from '@ft/core';
import { compareFamilyDates } from '@ft/dates';
import { computedParts, detectScript, orderParts, type NameRules } from '@ft/names';
import { assertMillis, byString } from '../internal/util';
import type { GedcomVersion } from '../types';
import { formatGedcomDate } from './dates';
import { node, pointerNode, writeGedcom, type OutNode } from './lines';
import { NAME_TYPE_OUT, PART_TAG, PEDI_OUT, PRODUCT_ID, PRODUCT_NAME, PRODUCT_VERSION, SCHEMA_BASE } from './tags';

export interface GedcomExportOptions {
  version: GedcomVersion;
  /** Naming rules (e.g. a pack variant's) used to show computed parts in NAME lines. */
  nameRules?: NameRules;
  now: Millis;
}

const active = <T extends { deletedAt?: number }>(r: T | undefined): r is T => r !== undefined && r !== null && r.deletedAt === undefined;

const KIND_ORDER: Record<Name['kind'], number> = { birth: 0, married: 1, alias: 2, religious: 3, nickname: 4 };

const EVENT_TAG: Partial<Record<LifeEvent['type'], string>> = {
  birth: 'BIRT',
  death: 'DEAT',
  burial: 'BURI',
  cremation: 'CREM',
  graduation: 'GRAD',
  residence: 'RESI',
  occupation: 'OCCU',
};
const UNION_EVENT_TAG: Partial<Record<LifeEvent['type'], string>> = { marriage: 'MARR', divorce: 'DIV' };
const EVENT_ORDER: LifeEvent['type'][] = [
  'birth', 'naming', 'thread-ceremony', 'graduation', 'marriage', 'divorce', 'migration', 'residence', 'occupation', 'custom', 'death', 'burial', 'cremation',
];
const EVENT_TYPE_WORDS = new Set<string>(EVENT_ORDER.filter((t) => t !== 'custom'));

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Name values in a NAME line: one line, no slashes (they delimit the surname). */
const lineValue = (v: string): string => v.replace(/[/\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The NAME line: prefixes, then the other parts in order, the surname between
 * slashes, then suffixes. Nicknames are left out (they go to NICK).
 */
export function nameLine(parts: readonly NamePart[]): string {
  const pre: string[] = [];
  const main: string[] = [];
  const sur: string[] = [];
  const post: string[] = [];
  for (const p of parts) {
    const v = lineValue(p.value);
    if (!v || p.type === 'nickname') continue;
    if (p.type === 'honorific' || p.type === 'title') pre.push(v);
    else if (p.type === 'surname') sur.push(v);
    else if (p.type === 'suffix') post.push(v);
    else main.push(v);
  }
  const head = [...pre, ...main].join(' ');
  if (!sur.length) return [head, ...post].filter(Boolean).join(' ');
  return [head, `/${sur.join(' ')}/`, ...post].filter(Boolean).join(' ');
}

/** Stored parts plus computed parts, in the rules' full display order (unknown types keep their place at the end). */
function withComputed(stored: readonly NamePart[], computed: readonly NamePart[], order: readonly NamePart['type'][]): NamePart[] {
  const storedTypes = new Set(stored.map((p) => p.type));
  const extra = computed.filter((p) => !storedTypes.has(p.type));
  if (!extra.length) return [...stored];
  const all = [...stored, ...extra];
  const shown = orderParts(all, order);
  const inOrder = new Set(order);
  return [...shown, ...stored.filter((p) => !inOrder.has(p.type))];
}

function langTag(script: string, defaultVariant: string): string {
  const m = /\/([a-z]{2,3})(?:-|$)/.exec(defaultVariant);
  return `${m ? m[1] : 'und'}-${script}`;
}

function coord(v: number, pos: string, neg: string): string {
  return `${v >= 0 ? pos : neg}${String(Math.abs(v))}`;
}

interface Family {
  xref: string;
  union?: Union;
  partners: Id[];
  synthetic: boolean;
  /** childId → that child's links to this family's parents. */
  children: Map<Id, ParentLink[]>;
}

export function exportGedcom(state: TreeState, opts: GedcomExportOptions): string {
  assertMillis(opts.now);
  const version = opts.version;
  if (version !== '7.0' && version !== '5.5.1') throw new TypeError(`@ft/import-export: unsupported GEDCOM version ${JSON.stringify(version)}`);
  const v7 = version === '7.0';

  // ── collect active records ──
  const persons = Object.values(state.persons)
    .filter(active)
    .sort((a, b) => a.createdAt - b.createdAt || byString(a.id, b.id));
  const pxref = new Map<Id, string>(persons.map((p, i) => [p.id, `@I${i + 1}@`]));
  const pindex = new Map<Id, number>(persons.map((p, i) => [p.id, i]));
  const isLive = (id: Id | undefined): id is Id => id !== undefined && pxref.has(id);

  const namesByPerson = new Map<Id, Name[]>();
  for (const n of Object.values(state.names)) {
    if (!active(n) || !isLive(n.personId)) continue;
    const list = namesByPerson.get(n.personId) ?? [];
    list.push(n);
    namesByPerson.set(n.personId, list);
  }

  const unions = Object.values(state.unions)
    .filter((u) => active(u) && isLive(u.partners[0]) && isLive(u.partners[1]) && u.partners[0] !== u.partners[1])
    .sort((a, b) => {
      const ka = Math.min(...a.partners.map((p) => pindex.get(p) ?? Infinity));
      const kb = Math.min(...b.partners.map((p) => pindex.get(p) ?? Infinity));
      return ka - kb || byString(a.id, b.id);
    });
  const sexOf = (id: Id): Person['sex'] => state.persons[id]?.sex ?? 'unknown';
  // HUSB/WIFE are partner slots; put a woman in WIFE when we can so other tools label them as expected.
  const slots = (ids: Id[]): Id[] => (ids.length === 2 && sexOf(ids[0] as Id) === 'female' && sexOf(ids[1] as Id) !== 'female' ? [ids[1] as Id, ids[0] as Id] : ids);

  const families: Family[] = [];
  const famByUnion = new Map<Id, Family>();
  for (const u of unions) {
    const f: Family = { xref: '', union: u, partners: slots([...u.partners]), synthetic: false, children: new Map() };
    families.push(f);
    famByUnion.set(u.id, f);
  }

  const links = Object.values(state.parentLinks)
    .filter((l) => active(l) && isLive(l.childId) && isLive(l.parentId) && l.childId !== l.parentId)
    .sort((a, b) => byString(a.id, b.id));
  const looseByChild = new Map<Id, ParentLink[]>();
  for (const l of links) {
    const f = l.unionId !== undefined ? famByUnion.get(l.unionId) : undefined;
    if (f && f.partners.includes(l.parentId)) {
      const list = f.children.get(l.childId) ?? [];
      list.push(l);
      f.children.set(l.childId, list);
    } else {
      const list = looseByChild.get(l.childId) ?? [];
      list.push(l);
      looseByChild.set(l.childId, list);
    }
  }
  // Links outside any union: group a child's birth parents together, other links one parent per family,
  // and share families between children with the same parents (siblings stay siblings in other tools).
  const synthByKey = new Map<string, Family>();
  for (const [childId, ls] of looseByChild) {
    const births = ls.filter((l) => l.kind === 'birth');
    const groups: ParentLink[][] = births.length ? [births.slice(0, 2)] : [];
    for (const l of ls) if (!groups[0]?.includes(l)) groups.push([l]);
    for (const g of groups) {
      const parents = g.map((l) => l.parentId).sort(byString);
      const key = parents.join('\u0000');
      let f = synthByKey.get(key);
      if (!f) {
        f = { xref: '', partners: slots(parents), synthetic: true, children: new Map() };
        synthByKey.set(key, f);
        families.push(f);
      }
      f.children.set(childId, [...(f.children.get(childId) ?? []), ...g]);
    }
  }
  families.forEach((f, i) => (f.xref = `@F${i + 1}@`));
  // Per-person indexes (in family order), so writing each INDI does not scan every family.
  const famIndex = new Map<Family, number>(families.map((f, i) => [f, i]));
  const famsOfChild = new Map<Id, Family[]>();
  const famsOfPartner = new Map<Id, Family[]>();
  for (const f of families) {
    for (const c of f.children.keys()) famsOfChild.set(c, [...(famsOfChild.get(c) ?? []), f]);
    for (const p of new Set(f.partners)) famsOfPartner.set(p, [...(famsOfPartner.get(p) ?? []), f]);
  }

  const places = new Map<Id, Place>(Object.values(state.places).filter(active).map((p) => [p.id, p]));
  const eventsByPerson = new Map<Id, LifeEvent[]>();
  const eventsByUnion = new Map<Id, LifeEvent[]>();
  for (const e of Object.values(state.events)) {
    if (!active(e)) continue;
    if (e.personId !== undefined && isLive(e.personId)) eventsByPerson.set(e.personId, [...(eventsByPerson.get(e.personId) ?? []), e]);
    else if (e.unionId !== undefined && famByUnion.has(e.unionId)) eventsByUnion.set(e.unionId, [...(eventsByUnion.get(e.unionId) ?? []), e]);
  }
  const eventSort = (a: LifeEvent, b: LifeEvent): number =>
    EVENT_ORDER.indexOf(a.type) - EVENT_ORDER.indexOf(b.type) || compareFamilyDates(a.date, b.date) || byString(a.id, b.id);

  const media = Object.values(state.media)
    .filter(active)
    .sort((a, b) => a.createdAt - b.createdAt || byString(a.id, b.id));
  const mxref = new Map<Id, string>(media.map((m, i) => [m.id, `@O${i + 1}@`]));
  const mediaByPerson = new Map<Id, MediaItem[]>();
  for (const m of media) for (const pid of m.personIds) if (isLive(pid)) mediaByPerson.set(pid, [...(mediaByPerson.get(pid) ?? []), m]);

  const notes = Object.values(state.notes)
    .filter(active)
    .sort((a, b) => a.createdAt - b.createdAt || byString(a.id, b.id));
  const notesByPerson = new Map<Id, Note[]>();
  const treeNotes: Note[] = [];
  for (const n of notes) {
    if (n.personId === undefined) treeNotes.push(n);
    else if (isLive(n.personId)) notesByPerson.set(n.personId, [...(notesByPerson.get(n.personId) ?? []), n]);
  }
  const ties = new Map<Id, Tie[]>();
  for (const t of Object.values(state.ties).sort((a, b) => byString(a.id, b.id))) {
    if (active(t) && isLive(t.fromId) && isLive(t.toId)) ties.set(t.fromId, [...(ties.get(t.fromId) ?? []), t]);
  }
  const attrs = new Map<Id, Attribute[]>();
  for (const a of Object.values(state.attributes).sort((x, y) => byString(x.key, y.key) || byString(x.id, y.id))) {
    if (active(a) && isLive(a.personId)) attrs.set(a.personId, [...(attrs.get(a.personId) ?? []), a]);
  }
  const birthDate = new Map<Id, LifeEvent['date']>();
  for (const [pid, es] of eventsByPerson) {
    const b = es.find((e) => e.type === 'birth' && e.date);
    if (b) birthDate.set(pid, b.date);
  }

  const graph = opts.nameRules ? createGraph(state) : undefined;
  const audienceText = (a: Note['audience']): string | undefined =>
    a === undefined ? undefined : typeof a === 'string' ? a : `only:${a.only.join(',')}`;

  // ── builders ──
  const dateNode = (tag: string, d: LifeEvent['date']): OutNode | undefined => {
    if (!d) return undefined;
    const f = formatGedcomDate(d, version);
    return node(tag, f.value, f.children);
  };

  const placeNode = (placeId: Id | undefined): OutNode | undefined => {
    const p = placeId !== undefined ? places.get(placeId) : undefined;
    if (!p) return undefined;
    const tran = Object.entries(p.names ?? {})
      .sort(([a], [b]) => byString(a, b))
      .map(([script, name]) => node(v7 ? 'TRAN' : '_TRAN', name, [node('LANG', langTag(script, state.settings.defaultVariant))]));
    const loc = p.location;
    return node('PLAC', p.name, [
      ...tran,
      loc && node('MAP', undefined, [node('LATI', coord(loc.lat, 'N', 'S')), node('LONG', coord(loc.lng, 'E', 'W'))]),
      loc && node('_TZ', loc.tz),
      loc?.elevation !== undefined && node('_ELEV', String(loc.elevation)),
      loc?.label !== undefined && node('_LABEL', loc.label),
    ]);
  };

  const eventNode = (e: LifeEvent, onUnion: boolean): OutNode => {
    const std = onUnion ? UNION_EVENT_TAG[e.type] : EVENT_TAG[e.type];
    const tag = std ?? 'EVEN';
    const typeText = e.type === 'custom' ? (e.customType ?? 'custom') : e.type;
    const description = e.description !== undefined && e.description !== '' ? e.description : undefined;
    const kids: Array<OutNode | undefined | false> = [
      tag === 'EVEN' && node('TYPE', typeText),
      tag === 'EVEN' && e.type === 'custom' && e.customType === undefined && node('_NOTYPE', 'Y'),
      tag === 'EVEN' && e.type === 'custom' && e.customType !== undefined && EVENT_TYPE_WORDS.has(e.customType) && node('_CUSTOM', 'Y'),
      dateNode('DATE', e.date),
      placeNode(e.placeId),
      tag !== 'OCCU' && description !== undefined && node('NOTE', description),
      e.observeBy !== undefined && node('_OBSERVE', e.observeBy),
      e.observedParts !== undefined && node('_OBSERVED', Object.entries(e.observedParts).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${String(v)}`).join(' ')),
    ];
    const built = node(tag, undefined, kids);
    if (tag === 'OCCU' && description !== undefined) built.value = description;
    // "Y" says a bare event happened; OCCU and RESI payloads are descriptions, so they stay empty.
    else if (!built.children && tag !== 'EVEN' && tag !== 'OCCU' && tag !== 'RESI') built.value = 'Y';
    return built;
  };

  const pieceNodes = (parts: readonly NamePart[]): OutNode[] =>
    parts.filter((p) => p.value !== '').map((p) => node(PART_TAG[p.type] ?? '_OTHN', p.value));

  const lineFor = (n: Name): string => {
    if (!opts.nameRules || !graph) return nameLine(n.parts);
    const computed = computedParts(state, n.personId, opts.nameRules, n.script, { kind: n.kind, graph });
    return nameLine(withComputed(n.parts, computed, opts.nameRules.display.full ?? []));
  };

  const nameNodes = (pid: Id): OutNode[] => {
    const list = namesByPerson.get(pid) ?? [];
    const byId = new Map(list.map((n) => [n.id, n]));
    const rootOf = (n: Name): Name | undefined => {
      let cur: Name | undefined = n;
      const seen = new Set<Id>();
      while (cur?.variantOf !== undefined && !seen.has(cur.id)) {
        seen.add(cur.id);
        const next = byId.get(cur.variantOf);
        if (!next) break;
        cur = next;
      }
      return cur && cur.id !== n.id ? cur : undefined;
    };
    const variants = new Map<Id, Name[]>();
    const roots: Name[] = [];
    for (const n of list) {
      const r = rootOf(n);
      if (r) variants.set(r.id, [...(variants.get(r.id) ?? []), n]);
      else roots.push(n);
    }
    roots.sort((a, b) => Number(b.primary) - Number(a.primary) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || byString(a.script, b.script) || byString(a.id, b.id));
    return roots.map((n) => {
      const line = lineFor(n);
      const t = NAME_TYPE_OUT[n.kind];
      const scriptText = n.parts.map((p) => p.value).join(' ');
      const tran = (variants.get(n.id) ?? [])
        .sort((a, b) => byString(a.script, b.script) || byString(a.id, b.id))
        .map((vn) =>
          node(v7 ? 'TRAN' : '_TRAN', lineFor(vn), [
            node('LANG', langTag(vn.script, state.settings.defaultVariant)),
            ...pieceNodes(vn.parts),
            !vn.primary && node('_PRIM', 'N'),
            vn.kind !== n.kind && node('_KIND', vn.kind),
          ]),
        );
      return node('NAME', line, [
        node('TYPE', v7 ? t.v7 : t.v551, [v7 && t.phrase !== undefined && node('PHRASE', t.phrase)]),
        ...pieceNodes(n.parts),
        detectScript(scriptText) !== n.script && node('_SCRIPT', n.script),
        !n.primary && node('_PRIM', 'N'),
        ...tran,
      ]);
    });
  };

  const famcNodes = (pid: Id): OutNode[] => {
    const out: OutNode[] = [];
    for (const f of famsOfChild.get(pid) ?? []) {
      const ls = f.children.get(pid);
      if (!ls?.length) continue;
      const kinds = new Set(ls.map((l) => l.kind));
      const ranks = new Set(ls.map((l) => l.siblingRank));
      const uniform = kinds.size === 1 && ranks.size === 1 && f.partners.every((p) => ls.some((l) => l.parentId === p));
      const main = ls.find((l) => l.kind === 'birth') ?? (ls[0] as ParentLink);
      const pedi = (kind: ParentLink['kind'], level: 'std' | 'ext'): Array<OutNode | false> => {
        const m = PEDI_OUT[kind];
        if (level === 'ext') return [node('_PEDI', kind)];
        return [
          m.std !== undefined ? node('PEDI', v7 ? m.std : m.std.toLowerCase()) : v7 && node('PEDI', 'OTHER', [node('PHRASE', kind)]),
          m.ext !== undefined && node('_PEDI', m.ext),
        ];
      };
      const kids: Array<OutNode | false | undefined> = [...pedi(main.kind, 'std')];
      if (uniform) {
        if (main.siblingRank !== undefined) kids.push(node('_SIBRANK', String(main.siblingRank)));
      } else {
        for (const l of ls) {
          const px = pxref.get(l.parentId) as string;
          kids.push(pointerNode('_PARENT', px, [...pedi(l.kind, 'ext'), l.siblingRank !== undefined && node('_SIBRANK', String(l.siblingRank))]));
        }
      }
      out.push(pointerNode('FAMC', f.xref, kids));
    }
    return out;
  };

  const famsNodes = (pid: Id): OutNode[] => {
    const mine = famsOfPartner.get(pid) ?? [];
    return mine
      .filter((f) => !f.synthetic)
      .map((f) => ({ f, ord: f.union?.order?.[pid] }))
      .sort((a, b) => (a.ord ?? Infinity) - (b.ord ?? Infinity) || (famIndex.get(a.f) ?? 0) - (famIndex.get(b.f) ?? 0))
      .map(({ f, ord }) => pointerNode('FAMS', f.xref, [ord !== undefined && node('_ORDER', String(ord))]))
      .concat(mine.filter((f) => f.synthetic).map((f) => pointerNode('FAMS', f.xref)));
  };

  const sexNodes = (p: Person): OutNode[] => {
    switch (p.sex) {
      case 'male':
        return [node('SEX', 'M')];
      case 'female':
        return [node('SEX', 'F')];
      case 'other':
        return v7 ? [node('SEX', 'X')] : [node('SEX', 'U'), node('_SEX', 'OTHER')];
      default:
        return [node('SEX', 'U')];
    }
  };

  const attrNode = (a: Attribute): OutNode => {
    const vtype = a.value === null ? 'null' : typeof a.value;
    return node('_ATTR', a.value === null ? '' : String(a.value), [
      node('TYPE', a.key),
      vtype !== 'string' && node('_VTYPE', vtype),
      a.sensitivity !== 'normal' && node('_SENS', a.sensitivity),
      a.group !== undefined && node('_GROUP', a.group),
      a.consent && node('_CONSENT', a.consent.grantedBy, [node('_AT', String(a.consent.at))]),
    ]);
  };

  const noteNode = (tag: string, n: Note, xref?: string): OutNode => {
    const aud = audienceText(n.audience);
    const built = node(tag, n.body, [aud !== undefined && node('_AUD', aud)]);
    if (xref) built.xref = xref;
    return built;
  };

  const records: OutNode[] = [];

  // ── INDI ──
  for (const p of persons) {
    const evs = (eventsByPerson.get(p.id) ?? []).sort(eventSort);
    const hasDeath = evs.some((e) => e.type === 'death');
    const deathLike = evs.some((e) => e.type === 'death' || e.type === 'burial' || e.type === 'cremation');
    const indi = node('INDI', undefined, [
      node(v7 ? 'UID' : '_UID', p.id),
      ...nameNodes(p.id),
      ...sexNodes(p),
      p.placeholder === true && node('_PLACEHOLDER', 'Y'),
      // _LIVING states the status where the events would suggest another one (readers infer 'deceased' from DEAT/BURI/CREM).
      p.living === 'living' && node('_LIVING', 'Y'),
      p.living === 'unknown' && deathLike && node('_LIVING', 'U'),
      ...evs.map((e) => eventNode(e, false)),
      p.living === 'deceased' && !hasDeath && node('DEAT', 'Y', [node('_IMPLIED', 'Y')]),
      ...famcNodes(p.id),
      ...famsNodes(p.id),
      ...(ties.get(p.id) ?? []).map((t) =>
        pointerNode('_TIE', pxref.get(t.toId) as string, [
          node('TYPE', t.kind),
          t.occasion !== undefined && node('_OCCASION', t.occasion),
          t.label !== undefined && node('_LABEL', t.label),
        ]),
      ),
      ...(attrs.get(p.id) ?? []).map(attrNode),
      ...(notesByPerson.get(p.id) ?? []).map((n) => noteNode('NOTE', n)),
      ...(mediaByPerson.get(p.id) ?? []).map((m) => pointerNode('OBJE', mxref.get(m.id) as string)),
    ]);
    indi.xref = pxref.get(p.id) as string;
    records.push(indi);
  }

  // ── FAM ──
  for (const f of families) {
    const u = f.union;
    const evs = u ? (eventsByUnion.get(u.id) ?? []).sort(eventSort) : [];
    const hasMarriage = evs.some((e) => e.type === 'marriage');
    const childIds = [...f.children.keys()].sort((a, b) => {
      const rank = (id: Id): number => Math.min(...(f.children.get(id) ?? []).map((l) => l.siblingRank ?? Infinity));
      return rank(a) - rank(b) || compareFamilyDates(birthDate.get(a), birthDate.get(b)) || (pindex.get(a) ?? 0) - (pindex.get(b) ?? 0);
    });
    const startAsMarr = u?.start !== undefined && !hasMarriage;
    // A lone mother goes in WIFE.
    const [husb, wife] = f.partners.length === 1 && sexOf(f.partners[0] as Id) === 'female' ? [undefined, f.partners[0]] : [f.partners[0], f.partners[1]];
    const fam = node('FAM', undefined, [
      u && node(v7 ? 'UID' : '_UID', u.id),
      husb !== undefined && pointerNode('HUSB', pxref.get(husb) as string),
      wife !== undefined && pointerNode('WIFE', pxref.get(wife) as string),
      u && node('_KIND', u.kind),
      u && node('_STAT', u.status),
      // A start date without a marriage event still shows as the marriage date in other tools.
      startAsMarr && node('MARR', undefined, [dateNode('DATE', u.start), node('_FROMSTART', 'Y')]),
      u?.start !== undefined && !startAsMarr && node('_START', undefined, [dateNode('DATE', u.start)]),
      u?.end !== undefined && node('_END', undefined, [dateNode('DATE', u.end)]),
      ...evs.map((e) => eventNode(e, true)),
      ...childIds.map((c) => pointerNode('CHIL', pxref.get(c) as string)),
      f.synthetic && node('_SYNTH', 'Y'),
    ]);
    fam.xref = f.xref;
    records.push(fam);
  }

  // ── OBJE ──
  for (const m of media) {
    const sub = m.mime.split('/')[1] ?? '';
    const form = v7 ? m.mime : sub === 'jpeg' ? 'jpg' : sub || 'unknown';
    const obje = node('OBJE', undefined, [
      node('FILE', m.storageKey, [node('FORM', form), m.caption !== undefined && node('TITL', m.caption)]),
      node('_KIND', m.kind),
    ]);
    obje.xref = mxref.get(m.id) as string;
    records.push(obje);
  }

  // ── shared (tree-level) notes ──
  treeNotes.forEach((n, i) => records.push(noteNode(v7 ? 'SNOTE' : 'NOTE', n, `@N${i + 1}@`)));

  // ── HEAD ──
  const d = new Date(opts.now);
  const s = state.settings;
  const refloc = s.referenceLocation;
  const headExt: Array<OutNode | false | undefined> = [
    ...s.packs.map((p) => node('_PACK', p)),
    s.defaultVariant !== '' && node('_VARIANT', s.defaultVariant),
    ...(s.founderIds ?? []).filter(isLive).map((id) => pointerNode('_FOUNDER', pxref.get(id) as string)),
    refloc &&
      node('_REFLOC', undefined, [
        node('MAP', undefined, [node('LATI', coord(refloc.lat, 'N', 'S')), node('LONG', coord(refloc.lng, 'E', 'W'))]),
        node('_TZ', refloc.tz),
        refloc.elevation !== undefined && node('_ELEV', String(refloc.elevation)),
        refloc.label !== undefined && node('_LABEL', refloc.label),
      ]),
  ];
  const date = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  const time = d.toISOString().slice(11, 19);
  const ownerName = Object.values(state.members).find((m) => m.role === 'owner' && m.removedAt === undefined)?.displayName;

  const extTags = new Set<string>();
  const collect = (n: OutNode): void => {
    if (n.tag.startsWith('_')) extTags.add(n.tag);
    n.children?.forEach(collect);
  };
  records.forEach(collect);
  headExt.forEach((n) => n && collect(n));

  const head = node('HEAD', undefined, [
    node('GEDC', undefined, [node('VERS', version), !v7 && node('FORM', 'LINEAGE-LINKED')]),
    v7 && extTags.size > 0 && node('SCHMA', undefined, [...extTags].sort(byString).map((t) => node('TAG', `${t} ${SCHEMA_BASE}${t.slice(1)}`))),
    node('SOUR', PRODUCT_ID, [node('VERS', PRODUCT_VERSION), node('NAME', PRODUCT_NAME)]),
    node('DATE', date, [node('TIME', time)]),
    !v7 && node('CHAR', 'UTF-8'),
    !v7 && pointerNode('SUBM', '@U1@'),
    ...headExt,
  ]);
  const out: OutNode[] = [head, ...records];
  if (!v7) {
    const subm = node('SUBM', undefined, [node('NAME', ownerName ?? 'Unknown')]);
    subm.xref = '@U1@';
    out.push(subm);
  }
  out.push(node('TRLR'));
  return writeGedcom(out, version);
}
