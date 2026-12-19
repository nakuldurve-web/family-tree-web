/**
 * GEDCOM import (5.5.1 and 7.0; other 5.x files are read as 5.5.1).
 *
 * Reads what export.ts writes, plus the common structures of other tools:
 * INDI (NAME with pieces, TRAN/ROMN/FONE, SEX, events and attributes, FAMC
 * with PEDI, FAMS, NOTE, OBJE, ASSO), FAM (HUSB, WIFE, CHIL with
 * _FREL/_MREL, MARR, DIV and other family events), shared NOTE/SNOTE and OBJE
 * records. Events GEDCOM defines but our model lacks (christening,
 * census …) become custom events; media objects become notes. Structures
 * that are not imported (sources, repositories, change dates …) are counted
 * in the report's warnings.
 *
 * Judgement calls (an extra birth parent, a link that would make a cycle, a
 * family without parents …) are reported, never silently dropped.
 *
 * The import reads neither the clock nor randomness of its own: `opts.now`
 * stamps the records and `opts.newId` names them (random UUIDs by default),
 * so a deterministic id factory gives a deterministic result.
 */
import {
  ATTRIBUTE_GROUPS,
  validateState,
  type AttributeGroup,
  type Audience,
  type AttributeValue,
  type EventType,
  type Id,
  type LifeEvent,
  type Name,
  type NameKind,
  type NamePart,
  type ParentLinkKind,
  type Person,
  type Sex,
  type TieKind,
  type UnionKind,
  type UnionStatus,
} from '@ft/core';
import type { GeoLocation } from '@ft/dates';
import { canonicalScript, detectScript } from '@ft/names';
import { MAX_TOKEN, MillisSchema } from '@ft/api-contract';
import { TreeBuilder, refusalText } from '../internal/builder';
import { enforceTextLimits } from '../internal/limits';
import { emptyReport, stateCounts } from '../internal/report';
import { collapse, isValidId } from '../internal/util';
import { ImportError, type GedcomImportOptions, type ImportResult, type RowAccount } from '../types';
import { decodeParts, readGedcomDate } from './dates';
import { child, childValue, childrenOf, parseGedcomLines, pointerOf, type GedNode } from './lines';
import { LINK_KINDS, PRODUCT_ID, TAG_PART, pediIn } from './tags';

const EVENT_TYPES: readonly EventType[] = [
  'birth', 'death', 'burial', 'cremation', 'marriage', 'divorce', 'naming', 'thread-ceremony', 'graduation', 'migration', 'residence', 'occupation', 'custom',
];
const UNION_KINDS: readonly UnionKind[] = ['marriage', 'partnership', 'engagement', 'unknown'];
const UNION_STATUSES: readonly UnionStatus[] = ['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown'];
const TIE_KINDS: readonly TieKind[] = ['godparent', 'co-parent', 'kafala', 'milk', 'guardian', 'sworn', 'other'];
const NAME_KINDS: readonly NameKind[] = ['birth', 'married', 'alias', 'religious', 'nickname'];
const OBSERVE_BY = ['gregorian', 'hindu', 'east-asian-lunar', 'hijri', 'hebrew'] as const;

/** GEDCOM event tags with a direct counterpart. */
const DIRECT_EVENTS = new Map<string, EventType>([
  ['BIRT', 'birth'],
  ['DEAT', 'death'],
  ['BURI', 'burial'],
  ['CREM', 'cremation'],
  ['GRAD', 'graduation'],
  ['RESI', 'residence'],
  ['OCCU', 'occupation'],
  ['MARR', 'marriage'],
  ['DIV', 'divorce'],
]);

/** GEDCOM events and attributes without a counterpart: custom events with these labels. */
const CUSTOM_EVENTS = new Map<string, string>([
  ['ADOP', 'adoption'],
  ['BAPM', 'baptism'],
  ['BARM', 'bar mitzvah'],
  ['BASM', 'bat mitzvah'],
  ['BLES', 'blessing'],
  ['CHR', 'christening'],
  ['CHRA', 'adult christening'],
  ['CONF', 'confirmation'],
  ['FCOM', 'first communion'],
  ['ORDN', 'ordination'],
  ['NATU', 'naturalization'],
  ['CENS', 'census'],
  ['PROB', 'probate'],
  ['WILL', 'will'],
  ['RETI', 'retirement'],
  ['EDUC', 'education'],
  ['RELI', 'religion'],
  ['NATI', 'nationality'],
  ['TITL', 'title'],
  ['DSCR', 'physical description'],
  ['IDNO', 'identification number'],
  ['NCHI', 'number of children'],
  ['NMR', 'number of marriages'],
  ['PROP', 'property'],
  ['SSN', 'social security number'],
  ['CAST', 'caste'],
  ['ENGA', 'engagement'],
  ['MARB', 'marriage banns'],
  ['MARC', 'marriage contract'],
  ['MARL', 'marriage licence'],
  ['MARS', 'marriage settlement'],
  ['ANUL', 'annulment'],
  ['DIVF', 'divorce filed'],
]);
const MIGRATION_EVENTS = new Map<string, string>([
  ['EMIG', 'emigration'],
  ['IMMI', 'immigration'],
]);

/** Structures that carry nothing we keep and need no warning. */
const SILENT = new Set(['CHAN', 'CREA', 'RIN', '_UID', 'UID']);

const EVENT_SUBS = new Set(['TYPE', 'DATE', 'PLAC', 'NOTE', 'SNOTE', 'CAUS', 'AGE', 'AGNC', '_OBSERVE', '_OBSERVED', '_CUSTOM', '_NOTYPE', '_IMPLIED', '_FROMSTART', 'HUSB', 'WIFE']);

function isEventTag(tag: string): boolean {
  return DIRECT_EVENTS.has(tag) || CUSTOM_EVENTS.has(tag) || MIGRATION_EVENTS.has(tag) || tag === 'EVEN' || tag === 'FACT';
}

function scriptFromLang(lang: string | undefined): string | undefined {
  const m = /^[A-Za-z]{2,3}(?:-[A-Za-z]{3})?-([A-Za-z]{4})(?:-|$)/.exec(lang ?? '');
  return m ? canonicalScript(m[1] as string) : undefined;
}

function parseCoord(text: string | undefined, pos: string, neg: string): number | undefined {
  if (text === undefined) return undefined;
  const m = /^\s*([NSEW])?\s*(-?\d+(?:\.\d+)?)\s*$/i.exec(text);
  if (!m) return undefined;
  const v = Number(m[2]);
  const h = m[1]?.toUpperCase();
  if (h === neg) return -Math.abs(v);
  if (h === pos) return Math.abs(v);
  return v;
}

function readLocation(n: GedNode, warn: (m: string) => void): GeoLocation | undefined {
  const map = child(n, 'MAP');
  if (!map) return undefined;
  const lat = parseCoord(childValue(map, 'LATI'), 'N', 'S');
  const lng = parseCoord(childValue(map, 'LONG'), 'E', 'W');
  if (lat === undefined || lng === undefined || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    warn(`line ${map.line}: unreadable map coordinates were skipped`);
    return undefined;
  }
  let tz = childValue(n, '_TZ')?.trim();
  if (!tz || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(tz)) {
    warn(`line ${map.line}: coordinates without a time zone; the time zone was set to UTC and should be checked`);
    tz = 'UTC';
  }
  const loc: GeoLocation = { lat, lng, tz };
  const elev = Number(childValue(n, '_ELEV'));
  if (childValue(n, '_ELEV') !== undefined && Number.isFinite(elev)) loc.elevation = elev;
  const label = childValue(n, '_LABEL');
  if (label !== undefined) loc.label = label;
  return loc;
}

/** Splits a NAME line into the text before the surname, the surname and the text after it. */
function splitNameLine(line: string): { before: string; surname?: string; after: string } {
  const m = /^(.*?)\/(.*?)\/(.*)$/.exec(line);
  if (!m) return { before: collapse(line), after: '' };
  return { before: collapse(m[1] as string), surname: collapse(m[2] as string), after: collapse(m[3] as string) };
}

const tokensOf = (s: string): string[] => s.toLowerCase().split(/[\s/,]+/).filter(Boolean);

export function importGedcom(text: string, opts: GedcomImportOptions): ImportResult {
  if (typeof text !== 'string') throw new ImportError('The GEDCOM file must be text.');
  const b = new TreeBuilder(opts);
  const report = emptyReport('gedcom');
  const warnings = report.warnings;
  const warn = (m: string): void => {
    warnings.push(m);
  };

  const parsed = parseGedcomLines(text);
  parsed.warnings.forEach(warn);
  const records = parsed.records;
  if (!records.length) throw new ImportError('The file contains no GEDCOM records.');
  const head = records.find((r) => r.tag === 'HEAD');
  if (!head) warn('the file has no HEAD record');
  else if (records[0] !== head) warn('HEAD is not the first record');
  const ours = head !== undefined && childValue(head, 'SOUR')?.trim() === PRODUCT_ID;
  const charset = head ? childValue(head, 'CHAR')?.trim().toUpperCase() : undefined;
  if (charset && !['UTF-8', 'UTF8', 'UNICODE', 'ASCII'].includes(charset)) {
    warn(`the file declares character set ${charset}; it was read as already-decoded text, so accented letters may be wrong`);
  }
  if (parsed.versionText !== undefined && !/^(5\.5(\.\d)?|7(\.\d+)*)$/.test(parsed.versionText)) {
    warn(`GEDCOM version ${parsed.versionText} is not 5.5.1 or 7.0; the file was read as ${parsed.version}`);
  }

  const byXref = new Map<string, GedNode>();
  for (const r of records) {
    if (r.xref === undefined) continue;
    if (byXref.has(r.xref)) warn(`record ${r.xref} appears more than once; the first was used`);
    else byXref.set(r.xref, r);
  }

  const unhandled = new Map<string, number>();
  const skip = (path: string): void => {
    unhandled.set(path, (unhandled.get(path) ?? 0) + 1);
  };

  const accounts: RowAccount[] = [];
  const account = (r: GedNode, outcome: RowAccount['outcome'], ids: Id[], detail?: string): void => {
    const a: RowAccount = { source: r.tag, row: r.line, outcome, ids };
    if (r.xref !== undefined) a.ref = r.xref;
    if (detail !== undefined) a.detail = detail;
    accounts.push(a);
  };

  const referencedNotes = new Map<string, number>();
  const referencedObjects = new Map<string, number>();

  const noteText = (n: GedNode): string | undefined => {
    if (pointerOf(n) !== undefined) {
      const rec = byXref.get(n.value);
      if (!rec || (rec.tag !== 'NOTE' && rec.tag !== 'SNOTE')) {
        warn(`line ${n.line}: note ${n.value} does not exist`);
        return undefined;
      }
      referencedNotes.set(n.value, (referencedNotes.get(n.value) ?? 0) + 1);
      return rec.value;
    }
    return n.value;
  };

  const objeText = (n: GedNode): string | undefined => {
    let rec = n;
    if (pointerOf(n) !== undefined) {
      const r = byXref.get(n.value);
      if (!r || r.tag !== 'OBJE') {
        warn(`line ${n.line}: media object ${n.value} does not exist`);
        return undefined;
      }
      referencedObjects.set(n.value, (referencedObjects.get(n.value) ?? 0) + 1);
      rec = r;
    }
    const lines: string[] = [];
    const recTitle = childValue(rec, 'TITL');
    for (const f of childrenOf(rec, 'FILE')) {
      const title = childValue(f, 'TITL') ?? recTitle;
      const form = childValue(f, 'FORM') ?? childValue(rec, 'FORM');
      lines.push(`Media file: ${f.value}${title ? ` — ${title}` : ''}${form ? ` (${form})` : ''}`);
    }
    if (!lines.length && recTitle) lines.push(`Media: ${recTitle}`);
    for (const nn of childrenOf(rec, 'NOTE')) {
      const t = noteText(nn);
      if (t) lines.push(t);
    }
    return lines.length ? lines.join('\n') : undefined;
  };

  const audienceOf = (n: GedNode): Audience | undefined => {
    const v = childValue(n, '_AUD')?.trim();
    if (v === undefined) return undefined;
    if (v === 'members' || v === 'editors' || v === 'admins' || v === 'self') return v;
    if (v.startsWith('only:')) {
      const ids = v.slice(5).split(',').filter((id) => isValidId(id) && b.state.persons[id] !== undefined);
      return { only: ids };
    }
    warn(`line ${n.line}: unknown audience "${v}" was ignored`);
    return undefined;
  };

  // ── pass 1: people ──
  const personOf = new Map<string, Id>();
  const indis = records.filter((r) => r.tag === 'INDI');
  const indiIds: Id[] = [];
  for (const r of indis) {
    const sexText = childValue(r, 'SEX')?.trim().toUpperCase();
    let sex: Sex = sexText === 'M' ? 'male' : sexText === 'F' ? 'female' : sexText === 'X' ? 'other' : 'unknown';
    if (childValue(r, '_SEX')?.trim().toUpperCase() === 'OTHER') sex = 'other';
    const dead = r.children.some((c) => c.tag === 'DEAT' || c.tag === 'BURI' || c.tag === 'CREM');
    const livingTag = childValue(r, '_LIVING')?.trim().toUpperCase();
    const living: Person['living'] =
      livingTag === 'Y' ? 'living' : livingTag === 'U' ? 'unknown' : livingTag === 'N' || dead ? 'deceased' : 'unknown';
    const uid = (childValue(r, 'UID') ?? childValue(r, '_UID'))?.trim();
    const p = b.person({ sex, living, placeholder: childValue(r, '_PLACEHOLDER')?.trim().toUpperCase() === 'Y' }, uid);
    indiIds.push(p.id);
    if (r.xref !== undefined) {
      if (personOf.has(r.xref)) warn(`person ${r.xref} appears more than once; the copies were imported as separate people`);
      else personOf.set(r.xref, p.id);
    }
    account(r, 'person', [p.id]);
  }
  const pid = (pointer: string, line: number, what: string): Id | undefined => {
    const id = personOf.get(pointer);
    if (id === undefined && pointer !== '@VOID@') warn(`line ${line}: ${what} ${pointer} is not a person in this file`);
    return id;
  };

  // ── names ──
  const readPieces = (n: GedNode): NamePart[] => {
    const parts: NamePart[] = [];
    let spfx: string | undefined;
    for (const c of n.children) {
      const v = c.value;
      switch (c.tag) {
        case 'GIVN':
          parts.push({ type: 'given', value: v });
          break;
        case 'SURN':
          parts.push({ type: 'surname', value: spfx ? `${spfx} ${v}` : v });
          spfx = undefined;
          break;
        case 'SPFX':
          spfx = v;
          break;
        case 'NPFX':
          parts.push({ type: 'honorific', value: v });
          break;
        case 'NSFX':
          parts.push({ type: 'suffix', value: v });
          break;
        case 'NICK':
          parts.push({ type: 'nickname', value: v });
          break;
        default: {
          const t = TAG_PART.get(c.tag);
          if (t) parts.push({ type: t, value: v });
        }
      }
    }
    if (spfx) parts.push({ type: 'other', value: spfx });
    return parts.filter((p) => p.value.trim() !== '');
  };

  const partsFor = (n: GedNode): NamePart[] => {
    const pieces = readPieces(n);
    const line = splitNameLine(n.value);
    if (!pieces.length) {
      const parts: NamePart[] = [];
      if (line.before) parts.push({ type: 'given', value: line.before });
      if (line.surname) parts.push({ type: 'surname', value: line.surname });
      if (line.after) parts.push({ type: 'suffix', value: line.after });
      return parts;
    }
    if (ours) return pieces; // the line may show computed parts; the pieces are what was stored
    // Words on the NAME line that no piece holds (often middle names): keep them as a middle name.
    const have = pieces.flatMap((p) => tokensOf(p.value));
    const left: string[] = [];
    for (const w of [line.before, line.surname ?? '', line.after].join(' ').split(/\s+/).filter(Boolean)) {
      const i = have.indexOf(w.toLowerCase());
      if (i >= 0) have.splice(i, 1);
      else left.push(w);
    }
    if (!left.length) return pieces;
    const at = pieces.map((p) => p.type).lastIndexOf('given') + 1;
    return [...pieces.slice(0, at), { type: 'middle', value: left.join(' ') }, ...pieces.slice(at)];
  };

  const nameKind = (n: GedNode): NameKind => {
    const t = child(n, 'TYPE');
    if (!t) return 'birth';
    const v = t.value.trim().toLowerCase();
    const phrase = childValue(t, 'PHRASE')?.trim().toLowerCase();
    switch (v) {
      case 'birth':
      case 'maiden':
        return 'birth';
      case 'married':
        return 'married';
      case 'aka':
      case 'immigrant':
      case 'professional':
        return 'alias';
      case 'religious':
        return 'religious';
      case 'nickname':
        return 'nickname';
      case 'other':
        return phrase === 'religious' ? 'religious' : phrase === 'nickname' ? 'nickname' : 'alias';
      default:
        return 'alias';
    }
  };

  const scriptOf = (n: GedNode, parts: NamePart[], lang?: string): string => {
    const declared = childValue(n, '_SCRIPT')?.trim();
    if (declared && /^[A-Za-z]{4}$/.test(declared)) return canonicalScript(declared);
    return scriptFromLang(lang) ?? canonicalScript(detectScript(parts.map((p) => p.value).join(' ')));
  };

  const NAME_KNOWN = new Set(['TYPE', 'GIVN', 'SURN', 'SPFX', 'NPFX', 'NSFX', 'NICK', 'TRAN', '_TRAN', 'ROMN', 'FONE', '_SCRIPT', '_PRIM', ...TAG_PART.keys()]);
  indis.forEach((r, index) => {
    const id = indiIds[index] as Id;
    const created: Name[] = [];
    const nameNodes = childrenOf(r, 'NAME');
    // Placeholders (structural stand-ins) are nameless by design.
    if (!nameNodes.length && !b.state.persons[id]?.placeholder) warn(`line ${r.line}: person ${r.xref ?? ''} has no name`);
    for (const nn of nameNodes) {
      for (const c of nn.children) if (!NAME_KNOWN.has(c.tag) && !SILENT.has(c.tag)) skip(`INDI.NAME.${c.tag}`);
      const parts = partsFor(nn);
      const kind = nameKind(nn);
      const main = b.name({ personId: id, kind, script: scriptOf(nn, parts), parts, primary: childValue(nn, '_PRIM')?.trim().toUpperCase() !== 'N' });
      created.push(main);
      for (const tn of nn.children.filter((c) => c.tag === 'TRAN' || c.tag === '_TRAN' || c.tag === 'ROMN' || c.tag === 'FONE')) {
        const tparts = partsFor(tn);
        const lang = childValue(tn, 'LANG')?.trim();
        const tkind = childValue(tn, '_KIND')?.trim() as NameKind | undefined;
        const variant = b.name({
          personId: id,
          kind: tkind && NAME_KINDS.includes(tkind) ? tkind : kind,
          script: tn.tag === 'ROMN' ? 'Latn' : scriptOf(tn, tparts, lang),
          parts: tparts,
          primary: childValue(tn, '_PRIM')?.trim().toUpperCase() !== 'N',
          variantOf: main.id,
        });
        created.push(variant);
      }
    }
    // At most one primary name per script: the first one listed wins.
    const seenScripts = new Set<string>();
    for (const n of created) {
      if (!n.primary) continue;
      if (seenScripts.has(n.script)) n.primary = false;
      else seenScripts.add(n.script);
    }
  });

  // ── places, dates, events ──
  const readPlace = (n: GedNode): Id | undefined => {
    const name = n.value.trim();
    const names: Record<string, string> = {};
    for (const t of n.children.filter((c) => c.tag === 'TRAN' || c.tag === '_TRAN' || c.tag === 'ROMN' || c.tag === 'FONE')) {
      const script = scriptFromLang(childValue(t, 'LANG')) ?? canonicalScript(detectScript(t.value));
      if (/^[A-Z][a-z]{3}$/.test(script)) names[script] = t.value;
    }
    const loc = readLocation(n, warn);
    if (!name && !loc && !Object.keys(names).length) return undefined;
    return b.place(name, Object.keys(names).length ? names : undefined, loc);
  };

  const readEvent = (n: GedNode, owner: { personId: Id } | { unionId: Id }, ctx: string): LifeEvent | undefined => {
    let type: EventType;
    let customType: string | undefined;
    const desc: string[] = [];
    const typeNode = child(n, 'TYPE');
    if (DIRECT_EVENTS.has(n.tag)) {
      type = DIRECT_EVENTS.get(n.tag) as EventType;
      if (child(n, '_CUSTOM')) {
        customType = type;
        type = 'custom';
      }
      if (typeNode && typeNode.value.trim()) desc.push(`Type: ${typeNode.value.trim()}`);
    } else if (MIGRATION_EVENTS.has(n.tag)) {
      type = 'migration';
      desc.push(MIGRATION_EVENTS.get(n.tag) as string);
      if (typeNode && typeNode.value.trim()) desc.push(`Type: ${typeNode.value.trim()}`);
    } else if (CUSTOM_EVENTS.has(n.tag)) {
      type = 'custom';
      customType = CUSTOM_EVENTS.get(n.tag) as string;
      if (typeNode && typeNode.value.trim()) desc.push(`Type: ${typeNode.value.trim()}`);
    } else {
      // EVEN / FACT: TYPE names the event.
      const label = typeNode?.value.trim();
      if (label && (EVENT_TYPES as readonly string[]).includes(label) && label !== 'custom' && !child(n, '_CUSTOM')) type = label as EventType;
      else {
        type = 'custom';
        if (!child(n, '_NOTYPE')) customType = label || (n.tag === 'FACT' ? 'fact' : 'event');
      }
    }
    const payload = n.value.trim();
    if (payload && !(payload.toUpperCase() === 'Y' && !['OCCU', 'RESI', 'EVEN', 'FACT'].includes(n.tag))) desc.push(n.value);
    const cause = childValue(n, 'CAUS');
    if (cause) desc.push(`Cause: ${cause}`);
    const age = childValue(n, 'AGE');
    if (age) desc.push(`Age: ${age}`);
    const agency = childValue(n, 'AGNC');
    if (agency) desc.push(`Agency: ${agency}`);
    for (const nn of n.children.filter((c) => c.tag === 'NOTE' || c.tag === 'SNOTE')) {
      const t = noteText(nn);
      if (t) desc.push(t);
    }
    const e: Omit<LifeEvent, 'id'> = { ...owner, type };
    if (customType !== undefined) e.customType = customType;
    const dn = child(n, 'DATE');
    if (dn) {
      const r = readGedcomDate(dn);
      r.warnings.forEach(warn);
      if (r.date) e.date = r.date;
    }
    const pn = child(n, 'PLAC');
    if (pn) {
      const placeId = readPlace(pn);
      if (placeId) e.placeId = placeId;
    }
    if (desc.length) e.description = desc.join('\n');
    const ob = childValue(n, '_OBSERVE')?.trim();
    if (ob && (OBSERVE_BY as readonly string[]).includes(ob)) e.observeBy = ob as LifeEvent['observeBy'];
    const op = childValue(n, '_OBSERVED');
    if (op !== undefined) {
      const parts = decodeParts(op);
      if (parts) e.observedParts = parts;
      else warn(`line ${n.line}: unreadable observed date parts were skipped`);
    }
    for (const c of n.children) if (!EVENT_SUBS.has(c.tag) && !SILENT.has(c.tag)) skip(`${ctx}.${n.tag}.${c.tag}`);
    return b.event(e);
  };

  // ── pass 2: families ──
  interface FamInfo {
    node: GedNode;
    partners: Id[];
    husb?: Id;
    wife?: Id;
    unionId?: Id;
    /** Child pointers from CHIL, with any FTM-style _FREL/_MREL kinds. */
    chil: Array<{ childId: Id; frel?: ParentLinkKind; mrel?: ParentLinkKind }>;
  }
  const fams = new Map<string, FamInfo>();
  const famList: FamInfo[] = [];
  const FAM_KNOWN = new Set(['HUSB', 'WIFE', 'CHIL', '_KIND', '_STAT', '_START', '_END', '_SYNTH', 'NOTE', 'SNOTE', 'OBJE', ...SILENT]);
  for (const r of records.filter((x) => x.tag === 'FAM')) {
    const hv = pointerOf(child(r, 'HUSB'));
    const wv = pointerOf(child(r, 'WIFE'));
    const husb = hv !== undefined ? pid(hv, r.line, 'HUSB') : undefined;
    const wife = wv !== undefined ? pid(wv, r.line, 'WIFE') : undefined;
    const partners = [...new Set([husb, wife].filter((x): x is Id => x !== undefined))];
    if (husb !== undefined && husb === wife) warn(`line ${r.line}: family ${r.xref ?? ''} lists the same person as both partners`);
    const info: FamInfo = { node: r, partners, chil: [] };
    if (husb !== undefined) info.husb = husb;
    if (wife !== undefined) info.wife = wife;
    const synthetic = childValue(r, '_SYNTH')?.trim().toUpperCase() === 'Y';
    const marr = childrenOf(r, 'MARR');
    if (partners.length === 2 && !synthetic) {
      const kindText = childValue(r, '_KIND')?.trim() as UnionKind | undefined;
      const statText = childValue(r, '_STAT')?.trim() as UnionStatus | undefined;
      const kind: UnionKind =
        kindText && UNION_KINDS.includes(kindText)
          ? kindText
          : // A divorce, annulment or marriage banns/contract/licence/settlement imply a marriage.
            marr.length || ['DIV', 'DIVF', 'ANUL', 'MARB', 'MARC', 'MARL', 'MARS'].some((t) => child(r, t))
            ? 'marriage'
            : child(r, 'ENGA')
              ? 'engagement'
              : 'unknown';
      const status: UnionStatus =
        statText && UNION_STATUSES.includes(statText) ? statText : child(r, 'DIV') ? 'divorced' : child(r, 'ANUL') ? 'annulled' : 'current';
      const fields: Parameters<TreeBuilder['union']>[1] = { kind, status };
      const startNode = child(r, '_START') ?? marr.find((m) => child(m, '_FROMSTART'));
      const endNode = child(r, '_END');
      for (const [key, sn] of [['start', startNode], ['end', endNode]] as const) {
        const dn = sn ? child(sn, 'DATE') : undefined;
        if (!dn) continue;
        const res = readGedcomDate(dn);
        res.warnings.forEach(warn);
        if (res.date) fields[key] = res.date;
      }
      const uid = (childValue(r, 'UID') ?? childValue(r, '_UID'))?.trim();
      const u = b.union([partners[0] as Id, partners[1] as Id], fields, uid);
      info.unionId = u.id;
      account(r, 'union', [u.id]);
    } else {
      account(r, 'family', [], partners.length === 2 ? 'family without a union (_SYNTH)' : `family with ${partners.length} partner(s)`);
    }
    for (const c of childrenOf(r, 'CHIL')) {
      if (pointerOf(c) === undefined) continue;
      const cid = pid(c.value, c.line, 'child');
      if (cid === undefined) continue;
      const entry: FamInfo['chil'][number] = { childId: cid };
      const frel = pediIn(childValue(c, '_FREL'));
      const mrel = pediIn(childValue(c, '_MREL'));
      if (frel) entry.frel = frel;
      if (mrel) entry.mrel = mrel;
      info.chil.push(entry);
    }
    // Family events, notes and media.
    for (const c of r.children) {
      if (isEventTag(c.tag)) {
        if (c.tag === 'MARR' && child(c, '_FROMSTART') && info.unionId) continue;
        if (info.unionId) readEvent(c, { unionId: info.unionId }, 'FAM');
        else if (info.partners.length) for (const p of info.partners) readEvent(c, { personId: p }, 'FAM');
        else warn(`line ${c.line}: ${c.tag} of a family without partners was not imported`);
      } else if (c.tag === 'NOTE' || c.tag === 'SNOTE' || c.tag === 'OBJE') {
        const t = c.tag === 'OBJE' ? objeText(c) : noteText(c);
        if (!t) continue;
        if (info.partners.length) for (const p of info.partners) b.note(`Family note: ${t}`, p, audienceOf(c));
        else b.note(`Family note: ${t}`, undefined, audienceOf(c));
      } else if (!FAM_KNOWN.has(c.tag) && !(c.tag === 'UID' || c.tag === '_UID')) {
        skip(`FAM.${c.tag}`);
      }
    }
    // A repeated xref was already reported; pointers resolve to the first record, as for byXref.
    if (r.xref !== undefined && !fams.has(r.xref)) fams.set(r.xref, info);
    famList.push(info);
  }

  // ── pass 3: the rest of each person ──
  interface LinkRequest {
    childId: Id;
    fam: FamInfo;
    famc?: GedNode;
    chil?: FamInfo['chil'][number];
  }
  const requests: LinkRequest[] = [];
  /** childId + family xref → request (a Map, so files with many children stay linear). */
  const requestKey = new Map<string, LinkRequest>();
  const FAMC_KNOWN = new Set(['PEDI', '_PEDI', '_SIBRANK', '_PARENT']);
  const INDI_KNOWN = new Set(['NAME', 'SEX', '_SEX', '_PLACEHOLDER', '_LIVING', 'FAMC', 'FAMS', '_TIE', 'ASSO', '_ATTR', 'NOTE', 'SNOTE', 'OBJE', ...SILENT]);
  indis.forEach((r, index) => {
    const id = indiIds[index] as Id;
    const unionFams: Array<{ fam: FamInfo; order?: number }> = [];
    for (const c of r.children) {
      if (isEventTag(c.tag)) {
        if (c.tag === 'DEAT' && child(c, '_IMPLIED')) continue;
        readEvent(c, { personId: id }, 'INDI');
      } else if (c.tag === 'FAMC') {
        const fam = pointerOf(c) !== undefined ? fams.get(c.value) : undefined;
        if (!fam) {
          warn(`line ${c.line}: family ${c.value} does not exist`);
          continue;
        }
        for (const x of c.children) if (!FAMC_KNOWN.has(x.tag)) skip(`INDI.FAMC.${x.tag}`);
        const key = `${id}\u0000${c.value}`;
        if (requestKey.has(key)) continue;
        const req: LinkRequest = { childId: id, fam, famc: c };
        requestKey.set(key, req);
        requests.push(req);
      } else if (c.tag === 'FAMS') {
        const fam = pointerOf(c) !== undefined ? fams.get(c.value) : undefined;
        if (!fam) {
          warn(`line ${c.line}: family ${c.value} does not exist`);
          continue;
        }
        if (!fam.partners.includes(id)) {
          // A union order keyed by someone outside the couple would break the union record.
          warn(`line ${c.line}: person is not a partner of family ${c.value}; the link was ignored`);
          continue;
        }
        if (fam.unionId) {
          const o = Number(childValue(c, '_ORDER'));
          unionFams.push(childValue(c, '_ORDER') !== undefined && Number.isSafeInteger(o) && o >= 1 ? { fam, order: o } : { fam });
        }
      } else if (c.tag === '_TIE') {
        const to = pointerOf(c) !== undefined ? pid(c.value, c.line, 'tie target') : undefined;
        if (to === undefined) continue;
        if (to === id) {
          warn(`line ${c.line}: a tie from a person to themselves was skipped`);
          continue;
        }
        const k = childValue(c, 'TYPE')?.trim() as TieKind | undefined;
        const tie: Parameters<TreeBuilder['tie']>[0] = { fromId: id, toId: to, kind: k && TIE_KINDS.includes(k) ? k : 'other' };
        const occ = childValue(c, '_OCCASION');
        const label = childValue(c, '_LABEL') ?? (k && !TIE_KINDS.includes(k) ? k : undefined);
        if (occ !== undefined) tie.occasion = occ;
        if (label !== undefined) tie.label = label;
        b.tie(tie);
      } else if (c.tag === 'ASSO') {
        const other = pointerOf(c) !== undefined ? pid(c.value, c.line, 'associate') : undefined;
        if (other === undefined || other === id) continue;
        const roleNode = child(c, 'ROLE');
        const role = (roleNode?.value ?? childValue(c, 'RELA') ?? '').trim();
        const phrase = roleNode ? childValue(roleNode, 'PHRASE') : undefined;
        if (/^(GODP|godparent|godfather|godmother)$/i.test(role)) b.tie({ fromId: other, toId: id, kind: 'godparent' });
        else b.tie({ fromId: id, toId: other, kind: 'other', label: phrase ?? (role || 'associate') });
      } else if (c.tag === '_ATTR') {
        const key = childValue(c, 'TYPE')?.trim() || 'custom.attribute';
        const vtype = childValue(c, '_VTYPE')?.trim();
        let value: AttributeValue = c.value;
        if (vtype === 'number' && Number.isFinite(Number(c.value))) value = Number(c.value);
        else if (vtype === 'boolean') value = c.value.trim() === 'true';
        else if (vtype === 'null') value = null;
        const consentNode = child(c, '_CONSENT');
        const at = consentNode ? Number(childValue(consentNode, '_AT')) : NaN;
        const grantedBy = consentNode?.value.trim() ?? '';
        let consent: { grantedBy: string; at: number } | undefined;
        if (consentNode && isValidId(grantedBy) && MillisSchema.safeParse(at).success) consent = { grantedBy, at };
        else if (consentNode) {
          warn(`line ${consentNode.line}: an unreadable consent record was kept as a note`);
          b.note(`Consent for "${key}": granted by ${grantedBy || '(unknown)'} at ${childValue(consentNode, '_AT') ?? '(unknown time)'}`, id);
        }
        const sens = childValue(c, '_SENS')?.trim() === 'special' ? 'special' : 'normal';
        // _GROUP narrows who sees the value; one we do not know is kept as narrow as possible.
        const groupNode = child(c, '_GROUP');
        let group: AttributeGroup | undefined;
        if (groupNode) {
          const g = groupNode.value.trim();
          if ((ATTRIBUTE_GROUPS as readonly string[]).includes(g)) group = g as AttributeGroup;
          else {
            group = 'special';
            warn(`line ${groupNode.line}: an unknown privacy group for "${key}" was stored as 'special'`);
          }
        }
        if (key.length > MAX_TOKEN) {
          warn(`line ${c.line}: an attribute name longer than ${MAX_TOKEN} characters was kept as a note`);
          b.note(`${key}: ${String(value)}`, id);
          continue;
        }
        if (!b.attribute(id, key, value, sens, consent, group)) {
          warn(`line ${c.line}: a second "${key}" value was kept as a note`);
          b.note(`${key}: ${String(value)}`, id);
        }
      } else if (c.tag === 'NOTE' || c.tag === 'SNOTE') {
        const t = noteText(c);
        if (t) b.note(t, id, audienceOf(c));
      } else if (c.tag === 'OBJE') {
        const t = objeText(c);
        if (t) b.note(t, id);
      } else if (!INDI_KNOWN.has(c.tag)) {
        skip(`INDI.${c.tag}`);
      }
    }
    // Union order: _ORDER when given; for other tools' files the FAMS order is the marriage order.
    const union = (f: FamInfo) => b.state.unions[f.unionId as Id];
    if (unionFams.some((u) => u.order !== undefined)) {
      for (const u of unionFams) if (u.order !== undefined) union(u.fam)!.order = { ...(union(u.fam)!.order ?? {}), [id]: u.order };
    } else if (!ours && unionFams.length >= 2) {
      unionFams.forEach((u, i) => (union(u.fam)!.order = { ...(union(u.fam)!.order ?? {}), [id]: i + 1 }));
    }
  });

  // Children listed only in FAM.CHIL (no FAMC in the INDI record) count too.
  for (const fam of famList) {
    for (const ch of fam.chil) {
      const xref = fam.node.xref ?? `#${fam.node.line}`;
      const key = `${ch.childId}\u0000${xref}`;
      const existing = requestKey.get(key);
      if (existing) {
        if (existing.fam === fam) existing.chil = ch;
      } else {
        const req: LinkRequest = { childId: ch.childId, fam, chil: ch };
        requestKey.set(key, req);
        requests.push(req);
      }
    }
  }

  // ── parent links ──
  const kindFrom = (n: GedNode | undefined): ParentLinkKind | undefined => {
    if (!n) return undefined;
    const ext = childValue(n, '_PEDI')?.trim() as ParentLinkKind | undefined;
    if (ext && LINK_KINDS.includes(ext)) return ext;
    const pedi = child(n, 'PEDI');
    if (!pedi) return undefined;
    if (pedi.value.trim().toUpperCase() === 'OTHER') return pediIn(childValue(pedi, 'PHRASE')) ?? 'unknown';
    const k = pediIn(pedi.value);
    if (!k) warn(`line ${pedi.line}: unknown pedigree "${pedi.value}" read as unknown`);
    return k ?? 'unknown';
  };
  const rankFrom = (n: GedNode | undefined): number | undefined => {
    const v = n ? childValue(n, '_SIBRANK') : undefined;
    const r = v !== undefined ? Number(v) : NaN;
    return Number.isSafeInteger(r) && r >= 1 ? r : undefined;
  };
  // Each FAMC's kind is read once: kindFrom reports unknown pedigrees.
  const famcKind = new Map<LinkRequest, ParentLinkKind | undefined>(requests.map((r) => [r, kindFrom(r.famc)]));
  const isBirthFamily = (r: LinkRequest): number => {
    const k = famcKind.get(r);
    return k === undefined || k === 'birth' ? 1 : 0;
  };
  // Birth links first, so a child listed in several families keeps its birth parents.
  const ordered = [...requests].sort((x, y) => isBirthFamily(y) - isBirthFamily(x));
  for (const req of ordered) {
    const { fam, famc, chil, childId } = req;
    const famKind = famcKind.get(req) ?? 'birth';
    const famRank = rankFrom(famc);
    const details = famc ? childrenOf(famc, '_PARENT') : [];
    const wanted: Array<{ parentId: Id; kind: ParentLinkKind; rank?: number }> = [];
    if (details.length) {
      for (const d of details) {
        const parentId = pointerOf(d) !== undefined ? pid(d.value, d.line, 'parent') : undefined;
        if (parentId === undefined) continue;
        const w: (typeof wanted)[number] = { parentId, kind: kindFrom(d) ?? famKind };
        const rk = rankFrom(d);
        if (rk !== undefined) w.rank = rk;
        wanted.push(w);
      }
    } else {
      if (!fam.partners.length) {
        continue; // handled below (placeholder parent for siblings)
      }
      for (const p of fam.partners) {
        let kind = famKind;
        if (!famc?.children.some((c) => c.tag === 'PEDI' || c.tag === '_PEDI')) {
          if (p === fam.husb && chil?.frel) kind = chil.frel;
          if (p === fam.wife && chil?.mrel) kind = chil.mrel;
        }
        const w: (typeof wanted)[number] = { parentId: p, kind };
        if (famRank !== undefined) w.rank = famRank;
        wanted.push(w);
      }
    }
    for (const w of wanted) {
      let kind = w.kind;
      const extra: { unionId?: Id; siblingRank?: number } = {};
      if (fam.unionId && fam.partners.includes(w.parentId)) extra.unionId = fam.unionId;
      if (w.rank !== undefined) extra.siblingRank = w.rank;
      if (kind === 'birth' && b.birthParentCount(childId) >= 2 && !b.hasLink(childId, w.parentId)) {
        warn(`line ${(famc ?? fam.node).line}: a third birth parent was linked with kind "unknown"`);
        kind = 'unknown';
      }
      const res = b.link(childId, w.parentId, kind, extra);
      if (typeof res === 'string' && res !== 'duplicate') warn(`line ${(famc ?? fam.node).line}: a parent link was skipped because ${refusalText(res)}`);
    }
  }

  // Families with children but no partners: a placeholder parent keeps the children siblings.
  for (const fam of famList) {
    if (fam.partners.length) continue;
    const kids = [...new Set([...fam.chil.map((c) => c.childId), ...requests.filter((r) => r.fam === fam).map((r) => r.childId)])];
    if (kids.length < 2) continue;
    const ph = b.person({ placeholder: true });
    for (const k of kids) b.link(k, ph.id, 'unknown');
    warn(`line ${fam.node.line}: family ${fam.node.xref ?? ''} has children but no parents; a placeholder parent keeps them siblings`);
    const acc = accounts.find((a) => a.row === fam.node.line);
    acc?.ids.push(ph.id);
  }

  // ── header extensions, shared notes and media, other records ──
  if (head) {
    const packs = childrenOf(head, '_PACK')
      .map((n) => n.value.trim())
      .filter((p) => /^[a-z0-9][a-z0-9-]{0,31}$/.test(p));
    if (packs.length) b.state.settings.packs = [...new Set(packs)];
    const variant = childValue(head, '_VARIANT')?.trim();
    if (variant && variant.length <= 256) b.state.settings.defaultVariant = variant;
    const founders = childrenOf(head, '_FOUNDER')
      .map((n) => (pointerOf(n) !== undefined ? personOf.get(n.value) : undefined))
      .filter((x): x is Id => x !== undefined);
    if (founders.length) b.state.settings.founderIds = [...new Set(founders)];
    const ref = child(head, '_REFLOC');
    if (ref) {
      const loc = readLocation(ref, warn);
      if (loc) b.state.settings.referenceLocation = loc;
    }
    account(head, 'record', [], 'header');
  }
  const notImported = new Map<string, number>();
  for (const r of records) {
    switch (r.tag) {
      case 'HEAD':
      case 'INDI':
      case 'FAM':
      case 'TRLR':
        break;
      case 'NOTE':
      case 'SNOTE': {
        const uses = r.xref !== undefined ? (referencedNotes.get(r.xref) ?? 0) : 0;
        if (uses > 0) account(r, 'record', [], `shared note attached ${uses} time(s)`);
        else if (r.value.trim()) account(r, 'tree-note', b.note(r.value, undefined, audienceOf(r)));
        else account(r, 'empty', []);
        break;
      }
      case 'OBJE': {
        const uses = r.xref !== undefined ? (referencedObjects.get(r.xref) ?? 0) : 0;
        if (uses > 0) account(r, 'record', [], `media object kept as a note ${uses} time(s)`);
        else {
          const t = objeText(r);
          account(r, t ? 'tree-note' : 'empty', t ? b.note(t) : []);
        }
        break;
      }
      default:
        notImported.set(r.tag, (notImported.get(r.tag) ?? 0) + 1);
        account(r, 'record', [], `${r.tag} record not imported`);
    }
  }
  for (const [tag, count] of notImported) {
    if (tag !== 'SUBM' && tag !== 'SUBN') warn(`${count} ${tag} record(s) were not imported (not supported yet)`);
  }
  for (const [path, count] of [...unhandled].sort(([a], [b2]) => (a < b2 ? -1 : 1))) {
    warn(`${count} ${path} structure(s) were not imported`);
  }

  enforceTextLimits(b, warn);
  const problems = validateState(b.state);
  if (problems.length) {
    throw new ImportError('The GEDCOM file produced an inconsistent tree (this is a bug in the importer).', problems.map((p) => `${p.code}: ${p.message}`));
  }
  report.rows = accounts.sort((x, y) => x.row - y.row);
  report.counts = { ...report.counts, ...stateCounts(b.state), inputRows: records.filter((r) => r.tag !== 'TRLR').length };
  return { state: b.state, report };
}
