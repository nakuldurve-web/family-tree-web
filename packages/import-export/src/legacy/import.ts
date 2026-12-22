/**
 * Migration of the legacy single-family site (docs/implementation-plan.md §10).
 *
 * The legacy model had one parent per person and a spouse per row, so the
 * importer has to recover facts the new model stores explicitly:
 * - `parent` → a birth link; the child's second birth parent is the parent's
 *   spouse when the parent has exactly one (both links carry the union).
 * - `spouse` → a union; a spouse id that is already a person (married
 *   cousins) is linked, not duplicated.
 * - Brothers and sisters stand in seniority order in the sheet (the old site drew
 *   them left to right in row order), so rows give the sibling ranks.
 * - Generation_N rows were layout placeholders: dropped; their children
 *   become roots.
 * - A child entered once under each parent ("X" and "X2": same name, the two
 *   parents married to each other) is merged into one person.
 * - Sex is inferred from Marathi naming: a wife's middle name is her
 *   husband's given name, a child's middle name is the father's given name
 *   (plus explicit honorifics, and optionally the partner of a person whose
 *   sex is known). Everything else stays 'unknown'.
 * - A middle name equal to what the pack's naming rule computes is not stored
 *   (store facts, compute labels); any other middle name is stored as
 *   father-name / husband-name / middle.
 * - Tooltips: placeholder text and bare generation numbers are dropped,
 *   emails/phones become contact attributes, the rest a note.
 * Every judgement call is listed in the report, and every input row is
 * accounted for. Like the GEDCOM import, it does not touch its input and
 * takes time and ids only from `opts.now` / `opts.newId`.
 */
import { indiaPack } from '@ft/pack-india';
import { resolvePackVariant } from '@ft/packs';
import { computedParts, canonicalScript, detectScript } from '@ft/names';
import { createGraph, validateState, type Id, type Name, type NameKind, type NamePart, type ParentLink, type Person } from '@ft/core';
import { TreeBuilder, refusalText } from '../internal/builder';
import { enforceTextLimits } from '../internal/limits';
import { emptyReport, stateCounts } from '../internal/report';
import {
  ImportError,
  type ImportResult,
  type LegacyData,
  type LegacyImportOptions,
  type LegacyMainRow,
  type RowAccount,
  type StoredMiddleName,
} from '../types';
import { legacyParts, nameKey, parseLegacyName, sameWord, type ParsedLegacyName } from './names';
import { classifyTooltip } from './tooltip';
import { LEGACY_SHEETS } from './sheets';

export function isGenerationPlaceholder(key: string): boolean {
  return /^generation[_ ]?\d+$/i.test(key.trim());
}

interface LP {
  key: string;
  origin: 'main' | 'spouse' | 'parent-ref';
  /** First Main row that defines this person (0 when none). */
  row: number;
  name: ParsedLegacyName;
  /** Parent reference resolved to a key (main persons only). */
  parentRef?: string;
  /** After a merge: the row that listed this child under their other parent. */
  otherRow?: number;
  /** Birth parents to link: [parentRef] or, after a merge, both parents. */
  parents: string[];
  tooltips: Array<{ row: number; text: string }>;
  extras: Array<{ row: number; column: string; value: string }>;
  /** Other full names given for this person (spouse_full of rows that name them by id). */
  otherNames: Array<{ row: number; text: string }>;
  id: Id;
  sex: Person['sex'];
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

function guessMime(url: string): string {
  const path = url.split(/[?#]/)[0] ?? '';
  const ext = /\.([A-Za-z0-9]{2,5})$/.exec(path)?.[1]?.toLowerCase();
  return (ext && MIME_BY_EXT[ext]) || 'application/octet-stream';
}

export function importLegacy(data: LegacyData, opts: LegacyImportOptions): ImportResult {
  if (typeof data !== 'object' || data === null || !Array.isArray(data.main)) throw new ImportError('Legacy data must come from parseLegacyWorkbook.');
  if (opts.variant !== 'india/mr') throw new TypeError(`@ft/import-export: unsupported legacy variant ${JSON.stringify(opts.variant)}`);
  const rules = resolvePackVariant(indiaPack, opts.variant).names;
  const b = new TreeBuilder(opts);
  const report = emptyReport('legacy-xlsx');
  const warnings = report.warnings;
  const warn = (m: string): void => {
    warnings.push(m);
  };
  for (const w of data.warnings ?? []) warn(`workbook: ${w}`);
  const images = data.images ?? [];
  const links = data.links ?? [];
  const gdrives = data.gdrives ?? [];

  const people = new Map<string, LP>();
  const alias = new Map<string, string>();
  const resolve = (key: string): string => {
    let k = key;
    for (let i = 0; i < 100 && alias.has(k); i++) k = alias.get(k) as string;
    return k;
  };
  const label = (lp: LP): string => {
    const where = lp.key.startsWith('~') ? `spouse in row ${lp.row}` : lp.key;
    return lp.name.text ? `${lp.name.text} [${where}]` : `[${where}]`;
  };
  const newLP = (key: string, origin: LP['origin'], row: number, text: string): LP => {
    const lp: LP = { key, origin, row, name: parseLegacyName(text), parents: [], tooltips: [], extras: [], otherNames: [], id: '', sex: 'unknown' };
    people.set(key, lp);
    for (const o of lp.name.oddities) warn(`row ${row}: the name "${lp.name.text}" has ${o}; please check how it was split`);
    return lp;
  };

  const rowKeys = new Map<number, string[]>(); // persons created from a row (besides its own person)
  const createdFrom = (row: number, key: string): void => {
    rowKeys.set(row, [...(rowKeys.get(row) ?? []), key]);
  };
  const mainAccounts: RowAccount[] = [];
  const placeholders: LegacyMainRow[] = [];
  const MAIN = LEGACY_SHEETS.main;

  // ── A. people from Main ──
  for (const row of data.main) {
    const key = row.person.trim();
    if (!key) {
      const content = [
        row.personFull && `person_full: ${row.personFull}`,
        row.parent && `parent: ${row.parent}`,
        row.tooltip && `tooltip: ${row.tooltip}`,
        row.spouse && `spouse: ${row.spouse}`,
        row.spouseFull && `spouse_full: ${row.spouseFull}`,
        ...Object.entries(row.extra ?? {}).map(([k, v]) => `${k}: ${v}`),
      ].filter((x): x is string => !!x);
      if (content.length) {
        const ids = b.note(`Row ${row.row} of the legacy ${MAIN} sheet had no person id:\n${content.join('\n')}`);
        mainAccounts.push({ source: MAIN, row: row.row, outcome: 'skipped', ids, detail: 'no person id; kept as a tree note' });
        warn(`row ${row.row}: no person id; its content was kept in a tree-level note`);
      } else mainAccounts.push({ source: MAIN, row: row.row, outcome: 'empty', ids: [] });
      continue;
    }
    if (isGenerationPlaceholder(key)) {
      placeholders.push(row);
      continue;
    }
    const existing = people.get(key);
    if (existing) {
      if (row.personFull && nameKey(parseLegacyName(row.personFull)) !== nameKey(existing.name)) {
        warn(`row ${row.row}: person id "${key}" repeats row ${existing.row} with a different full name ("${row.personFull}"); the first name was kept and the second put in a note`);
        existing.extras.push({ row: row.row, column: 'alternative full name', value: row.personFull });
      }
      if (row.tooltip) existing.tooltips.push({ row: row.row, text: row.tooltip });
      for (const [k, v] of Object.entries(row.extra ?? {})) existing.extras.push({ row: row.row, column: k, value: v });
      continue;
    }
    if (!row.personFull) warn(`row ${row.row}: "${key}" has no full name; the id was used as the name`);
    const lp = newLP(key, 'main', row.row, row.personFull || key);
    if (row.tooltip) lp.tooltips.push({ row: row.row, text: row.tooltip });
    for (const [k, v] of Object.entries(row.extra ?? {})) lp.extras.push({ row: row.row, column: k, value: v });
  }

  // ── B. spouses and unions ──
  const pairs = new Map<string, { a: string; b: string; rows: number[] }>();
  /**
   * A spouse_full that names an existing person differently (often her married
   * name) is kept: multi-word names become alternative name records, a single
   * word a note; "Late" and sex-marking honorifics count as for the person's own row.
   */
  const keepOtherName = (sp: LP, row: number, text: string): void => {
    const parsed = parseLegacyName(text);
    if (parsed.deceased) sp.name.deceased = true;
    if (parsed.sexHint && !sp.name.sexHint) sp.name.sexHint = parsed.sexHint;
    const own = nameKey(sp.name);
    const candidates = [[...parsed.honorifics, ...parsed.tokens].join(' '), ...parsed.bracketed];
    for (const c of candidates) {
      const k = nameKey(parseLegacyName(c));
      if (!k || k === own || sp.otherNames.some((o) => nameKey(parseLegacyName(o.text)) === k)) continue;
      if (c.includes(' ')) sp.otherNames.push({ row, text: c });
      else sp.extras.push({ row, column: 'spouse_full', value: c });
    }
  };
  const addPair = (a: string, c: string, row: number): void => {
    const k = pairKey(a, c);
    const p = pairs.get(k);
    if (p) p.rows.push(row);
    else pairs.set(k, { a, b: c, rows: [row] });
  };
  for (const row of data.main) {
    const key = row.person.trim();
    if (!key || (!row.spouse && !row.spouseFull)) continue;
    const sKey = row.spouse.trim() || `~spouse:${row.row}`;
    let sp = people.get(sKey);
    if (sp) {
      if (sp.origin === 'main' && row.spouseFull && nameKey(parseLegacyName(row.spouseFull)) !== nameKey(sp.name)) {
        warn(`row ${row.row}: spouse id "${sKey}" is a person in the tree whose full name differs from "${row.spouseFull}"; they were linked, not duplicated`);
        keepOtherName(sp, row.row, row.spouseFull);
      } else if (sp.origin === 'spouse' && row.spouseFull && nameKey(parseLegacyName(row.spouseFull)) !== nameKey(sp.name)) {
        warn(`row ${row.row}: spouse id "${sKey}" was already used for "${sp.name.text}"; "${row.spouseFull}" was linked to the same person`);
        keepOtherName(sp, row.row, row.spouseFull);
      }
    } else {
      if (!row.spouseFull) warn(`row ${row.row}: spouse "${sKey}" has no full name; the id was used as the name`);
      sp = newLP(sKey, 'spouse', row.row, row.spouseFull || sKey);
      createdFrom(row.row, sKey);
    }
    if (isGenerationPlaceholder(key)) {
      warn(`row ${row.row}: placeholder "${key}" has a spouse; the spouse was imported without a partner`);
      continue;
    }
    if (sKey === key) {
      warn(`row ${row.row}: "${key}" is listed as their own spouse; ignored`);
      continue;
    }
    addPair(key, sKey, row.row);
  }
  const partnersOf = (key: string): string[] => {
    const out: string[] = [];
    for (const p of pairs.values()) {
      if (p.a === key) out.push(p.b);
      else if (p.b === key) out.push(p.a);
    }
    return out;
  };

  // ── C. parents ──
  const placeholderChildren = new Map<string, number[]>();
  for (const row of data.main) {
    const key = row.person.trim();
    const lp = people.get(key);
    const ref = row.parent.trim();
    if (!lp || lp.origin !== 'main' || !ref || isGenerationPlaceholder(key)) continue;
    if (lp.parentRef !== undefined) {
      if (resolve(ref) !== lp.parentRef) warn(`row ${row.row}: "${key}" already has parent "${lp.parentRef}"; the second parent "${ref}" was ignored`);
      continue;
    }
    if (ref === key) {
      warn(`row ${row.row}: "${key}" is listed as their own parent; ignored`);
      continue;
    }
    if (people.has(ref)) {
      lp.parentRef = ref;
    } else if (isGenerationPlaceholder(ref)) {
      placeholderChildren.set(ref, [...(placeholderChildren.get(ref) ?? []), row.row]);
    } else {
      const refName = parseLegacyName(ref);
      const matches = [...people.values()].filter((x) => nameKey(x.name) !== '' && nameKey(x.name) === nameKey(refName));
      if (matches.length === 1) {
        lp.parentRef = (matches[0] as LP).key;
        warn(`row ${row.row}: parent "${ref}" is not a person id; it was matched by name to ${label(matches[0] as LP)}`);
      } else {
        lp.parentRef = ref;
        newLP(ref, 'parent-ref', row.row, ref);
        createdFrom(row.row, ref);
        warn(
          matches.length > 1
            ? `row ${row.row}: parent "${ref}" is not a person id and matches ${matches.length} names; a separate person was created for it`
            : `row ${row.row}: parent "${ref}" is not a person id; a person was created for it`,
        );
      }
    }
    lp.parents = lp.parentRef !== undefined ? [lp.parentRef] : [];
  }

  // ── D. duplicate children entered under each parent ──
  const imageKeys = new Set(images.filter((r) => r.image.trim()).map((r) => r.person.trim()));
  const childCount = (key: string): number => [...people.values()].filter((x) => x.parentRef === key).length;
  const score = (lp: LP): number =>
    (imageKeys.has(lp.key) ? 1000 : 0) +
    lp.tooltips.filter((t) => !classifyTooltip(t.text, lp.key).dropped).length * 10 +
    links.filter((l) => l.person.trim() === lp.key).length * 10 +
    partnersOf(lp.key).length * 10 +
    childCount(lp.key) * 5 +
    lp.extras.length +
    lp.name.tokens.length +
    lp.name.bracketed.length;
  const mergedRows = new Map<number, string>(); // row → kept key
  const groups = new Map<string, LP[]>();
  for (const lp of people.values()) {
    if (lp.origin !== 'main') continue;
    const k = nameKey(lp.name);
    if (k) groups.set(k, [...(groups.get(k) ?? []), lp]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const x = group[i] as LP;
        const y = group[j] as LP;
        if (alias.has(x.key) || alias.has(y.key)) continue;
        const px = x.parentRef;
        const py = y.parentRef;
        if (px !== undefined && py !== undefined && px !== py && pairs.has(pairKey(px, py))) {
          const sx = score(x);
          const sy = score(y);
          const digits = (k: string): number => (/\d$/.test(k) ? 1 : 0);
          const keepX = sx !== sy ? sx > sy : digits(x.key) !== digits(y.key) ? digits(x.key) < digits(y.key) : x.row <= y.row;
          const [keep, drop] = keepX ? [x, y] : [y, x];
          keep.parents = [keep.parentRef as string, drop.parentRef as string];
          keep.otherRow = drop.row;
          keep.tooltips.push(...drop.tooltips.filter((t) => !keep.tooltips.some((k) => k.text === t.text)));
          keep.extras.push(...drop.extras);
          keep.otherNames.push(...drop.otherNames);
          for (const br of drop.name.bracketed) if (!keep.name.bracketed.includes(br)) keep.name.bracketed.push(br);
          for (const p of [...pairs.values()]) {
            if (p.a !== drop.key && p.b !== drop.key) continue;
            pairs.delete(pairKey(p.a, p.b));
            const a = p.a === drop.key ? keep.key : p.a;
            const c = p.b === drop.key ? keep.key : p.b;
            if (a !== c) for (const r of p.rows) addPair(a, c, r);
          }
          for (const other of people.values()) {
            if (other.parentRef === drop.key) {
              other.parentRef = keep.key;
              other.parents = other.parents.map((k) => (k === drop.key ? keep.key : k));
            }
          }
          alias.set(drop.key, keep.key);
          people.delete(drop.key);
          mergedRows.set(drop.row, keep.key);
          report.merges.push({
            keptId: '',
            label: label(keep),
            keys: [keep.key, drop.key],
            rows: [keep.row, drop.row],
            reason: `same name entered under each parent ("${keep.parentRef}" in row ${keep.row}, "${drop.parentRef}" in row ${drop.row}), and the parents are married to each other; kept row ${keep.row} (${imageKeys.has(keep.key) ? 'it has a photo' : 'more data'})`,
          });
        } else if (px !== undefined && px === py) {
          warn(`rows ${x.row} and ${y.row}: "${x.name.text}" appears twice under the same parent; not merged (they may be two people)`);
        } else {
          warn(`rows ${x.row} and ${y.row}: two people named "${x.name.text}"; not merged because their parents are not a couple`);
        }
      }
    }
  }
  // Spouses entered under a new id who carry the name of someone already in the tree.
  for (const lp of people.values()) {
    if (lp.origin !== 'spouse') continue;
    const k = nameKey(lp.name);
    const same = k ? [...people.values()].filter((x) => x.origin === 'main' && nameKey(x.name) === k) : [];
    if (same.length) warn(`row ${lp.row}: spouse ${label(lp)} has the same name as ${same.map(label).join(', ')}; not merged — please check whether they are the same person`);
  }

  // ── E. persons ──
  for (const lp of people.values()) {
    if (lp.name.deceased) warn(`row ${lp.row}: ${label(lp)} is marked "Late"; imported as deceased`);
    lp.id = b.person({ living: lp.name.deceased ? 'deceased' : 'unknown' }).id;
  }
  const byId = new Map<Id, LP>([...people.values()].map((lp) => [lp.id, lp]));
  for (const m of report.merges) m.keptId = (people.get(m.keys[0] as string) as LP).id;

  // ── F. unions ──
  const unionOf = new Map<string, Id>();
  for (const [k, p] of pairs) {
    const a = people.get(p.a);
    const c = people.get(p.b);
    if (!a || !c) continue;
    unionOf.set(k, b.union([a.id, c.id], { kind: 'marriage', status: 'current' }).id);
  }
  if (pairs.size) warn(`all ${pairs.size} spouse pairs were imported as current marriages (the legacy site did not record divorce or widowhood)`);
  const multi = [...people.values()].filter((lp) => partnersOf(lp.key).length > 1);
  for (const lp of multi) warn(`${label(lp)} has ${partnersOf(lp.key).length} spouses; their order is unknown`);

  // ── G. parent links ──
  const linkOrWarn = (child: LP, parent: LP, unionId: Id | undefined, why: string): void => {
    const res = b.link(child.id, parent.id, 'birth', unionId !== undefined ? { unionId } : {});
    if (typeof res === 'string' && res !== 'duplicate') warn(`row ${child.row}: ${label(child)} was not linked to ${label(parent)} (${why}) because ${refusalText(res)}`);
  };
  for (const lp of people.values()) {
    if (!lp.parents.length) continue;
    const ps = lp.parents.map((k) => people.get(resolve(k))).filter((x): x is LP => x !== undefined);
    if (ps.length === 2) {
      const [p, q] = ps as [LP, LP];
      const u = unionOf.get(pairKey(p.key, q.key));
      linkOrWarn(lp, p, u, 'parent column');
      linkOrWarn(lp, q, u, 'merged duplicate');
      continue;
    }
    const p = ps[0];
    if (!p) continue;
    const spouses = partnersOf(p.key).filter((k) => k !== lp.key);
    if (spouses.length === 1) {
      const s = people.get(spouses[0] as string) as LP;
      const u = unionOf.get(pairKey(p.key, s.key));
      linkOrWarn(lp, p, u, 'parent column');
      linkOrWarn(lp, s, u, "the parent's only spouse");
    } else {
      linkOrWarn(lp, p, undefined, 'parent column');
      if (spouses.length > 1) warn(`row ${lp.row}: the parent of ${label(lp)} has ${spouses.length} spouses, so the other parent is unknown`);
    }
  }

  // Seniority: the children of each parent in row order.
  const byParent = new Map<Id, Array<{ link: ParentLink; row: number }>>();
  for (const link of Object.values(b.state.parentLinks)) {
    const child = byId.get(link.childId);
    if (!child) continue;
    const under = child.otherRow !== undefined && people.get(resolve(child.parents[1] ?? ''))?.id === link.parentId ? child.otherRow : child.row;
    byParent.set(link.parentId, [...(byParent.get(link.parentId) ?? []), { link, row: under }]);
  }
  for (const kids of byParent.values()) {
    if (kids.length < 2) continue;
    kids.sort((x, y) => x.row - y.row).forEach((k, i) => (k.link.siblingRank = i + 1));
  }

  // ── H1. sex from Marathi naming ──
  const altCache = new Map<string, ParsedLegacyName[]>();
  /** Where an alternative name came from, for the report (bracketed ones are not listed). */
  const altOrigin = new Map<ParsedLegacyName, string>();
  /** Bracketed alternative full names (one bracketed word is a nickname instead), then other rows' names for the person. */
  const altNames = (lp: LP): ParsedLegacyName[] => {
    let alts = altCache.get(lp.key);
    if (!alts) {
      alts = lp.name.bracketed.filter((t) => t.includes(' ')).map((t) => parseLegacyName(t));
      const seen = new Set([nameKey(lp.name), ...alts.map(nameKey)]);
      for (const o of lp.otherNames) {
        const parsed = parseLegacyName(o.text);
        if (seen.has(nameKey(parsed))) continue;
        seen.add(nameKey(parsed));
        altOrigin.set(parsed, `(spouse_full in row ${o.row})`);
        alts.push(parsed);
      }
      altCache.set(lp.key, alts);
    }
    return alts;
  };
  const evidence = new Map<string, Array<{ sex: 'female' | 'male'; reason: string }>>();
  const addEv = (lp: LP, sex: 'female' | 'male', reason: string): void => {
    evidence.set(lp.key, [...(evidence.get(lp.key) ?? []), { sex, reason }]);
  };
  for (const p of pairs.values()) {
    const a = people.get(p.a);
    const c = people.get(p.b);
    if (!a || !c) continue;
    for (const [w, h] of [[a, c], [c, a]] as const) {
      // The bracketed alternative may be the married name (daughters of the family).
      const n = [w.name, ...altNames(w)].find((x) => sameWord(x.middle, h.name.given));
      if (n) {
        addEv(w, 'female', `her ${n === w.name ? '' : 'alternative '}middle name "${n.middle}" is the given name of her husband ${label(h)}`);
        addEv(h, 'male', `his given name is the middle name of his wife ${label(w)}`);
      }
    }
  }
  for (const l of Object.values(b.state.parentLinks)) {
    const ch = byId.get(l.childId);
    const pa = byId.get(l.parentId);
    if (ch && pa && sameWord(ch.name.middle, pa.name.given)) addEv(pa, 'male', `the middle name of child ${label(ch)} is his given name`);
  }
  for (const lp of people.values()) {
    if (lp.name.sexHint) addEv(lp, lp.name.sexHint.sex, `honorific "${lp.name.sexHint.word}"`);
  }
  const reasons = new Map<string, string[]>();
  const conflicts = new Set<string>();
  for (const lp of people.values()) {
    const ev = evidence.get(lp.key) ?? [];
    const sexes = new Set(ev.map((e) => e.sex));
    if (sexes.size === 1) {
      lp.sex = [...sexes][0] as 'female' | 'male';
      reasons.set(lp.key, [...new Set(ev.map((e) => e.reason))]);
    } else if (sexes.size > 1) {
      conflicts.add(lp.key);
      warn(`${label(lp)}: the naming evidence disagrees about sex (${ev.map((e) => `${e.sex}: ${e.reason}`).join('; ')}); left unknown`);
    }
  }
  if (opts.inferPartnerSex !== false) {
    for (let changed = true; changed; ) {
      changed = false;
      for (const p of pairs.values()) {
        const a = people.get(p.a);
        const c = people.get(p.b);
        if (!a || !c) continue;
        for (const [known, other] of [[a, c], [c, a]] as const) {
          if ((known.sex === 'male' || known.sex === 'female') && other.sex === 'unknown' && !conflicts.has(other.key)) {
            other.sex = known.sex === 'male' ? 'female' : 'male';
            reasons.set(other.key, [`partner of ${label(known)}, whose sex was inferred as ${known.sex}`]);
            changed = true;
          }
        }
      }
    }
  }
  for (const lp of people.values()) {
    (b.state.persons[lp.id] as Person).sex = lp.sex;
    if (lp.sex === 'male' || lp.sex === 'female') report.inferredSexes.push({ personId: lp.id, label: label(lp), sex: lp.sex, reasons: reasons.get(lp.key) ?? [] });
    else report.unknownSexes.push({ personId: lp.id, label: label(lp), reason: conflicts.has(lp.key) ? 'the naming evidence disagrees' : 'no naming evidence' });
  }

  // ── H2. name records (middle names decided below) ──
  interface PendingMiddle {
    name: Name;
    lp: LP;
    middle: string;
    maiden: boolean;
  }
  const pending: PendingMiddle[] = [];
  for (const lp of people.values()) {
    const script = canonicalScript(detectScript(lp.name.text));
    const nick = lp.name.bracketed.filter((t) => !t.includes(' '));
    const alts = altNames(lp);
    const partners = partnersOf(lp.key).map((k) => people.get(k)).filter((x): x is LP => x !== undefined);
    // How much a record looks like a married name: the husband's given name as middle name, his surname.
    const marriedScore = (n: ParsedLegacyName): number =>
      (partners.some((h) => sameWord(n.middle, h.name.given)) ? 2 : 0) + (partners.some((h) => sameWord(n.surname, h.name.surname)) ? 1 : 0);
    let mainKind: NameKind = 'birth';
    let maidenAlt: ParsedLegacyName | undefined;
    let marriedAlt: ParsedLegacyName | undefined;
    if (lp.sex === 'female' && partners.length) {
      const other = alts.find((a) => a.surname !== undefined && !sameWord(a.surname, lp.name.surname));
      const mainScore = marriedScore(lp.name);
      if (other) {
        const altScore = marriedScore(other);
        // On a tie, a daughter of the family is listed under her birth name, a wife who married in under her married name.
        const altIsMarried = altScore !== mainScore ? altScore > mainScore : lp.parents.length > 0;
        if (altIsMarried) marriedAlt = other;
        else {
          maidenAlt = other;
          mainKind = 'married';
        }
      } else if (mainScore >= 2) mainKind = 'married';
    }
    const mainParts: NamePart[] = [...legacyParts(lp.name), ...nick.map((v): NamePart => ({ type: 'nickname', value: v }))];
    if (!mainParts.length) {
      // Nothing usable in the full name (e.g. "()"): the legacy id is the only name there is.
      warn(`row ${lp.row}: ${label(lp)} has no usable name; ${lp.key.startsWith('~') ? 'no name was stored' : 'the id was used as the given name'}`);
      if (!lp.key.startsWith('~')) mainParts.push({ type: 'given', value: lp.key });
    }
    if (mainParts.length) {
      const main = b.name({ personId: lp.id, kind: mainKind, script, parts: mainParts, primary: true });
      if (lp.name.middle) pending.push({ name: main, lp, middle: lp.name.middle, maiden: marriedAlt !== undefined });
    }
    const primaryScripts = new Set([script]);
    for (const alt of alts) {
      const kind: NameKind = alt === maidenAlt ? 'birth' : alt === marriedAlt ? 'married' : 'alias';
      const altScript = canonicalScript(detectScript(alt.text));
      const rec = b.name({ personId: lp.id, kind, script: altScript, parts: legacyParts(alt), primary: !primaryScripts.has(altScript) });
      primaryScripts.add(altScript);
      if (alt.middle) pending.push({ name: rec, lp, middle: alt.middle, maiden: kind === 'birth' });
      const what = kind === 'birth' ? 'her birth (maiden) name' : kind === 'married' ? 'her married name' : 'an alternative name';
      warn(`${label(lp)}: "${alt.text}" ${altOrigin.get(alt) ?? 'in brackets'} was stored as ${what}`);
    }
  }

  // ── H3. middle names: computed by the naming rule, or stored ──
  const graph = createGraph(b.state);
  const parentsLP = (lp: LP): LP[] =>
    Object.values(b.state.parentLinks)
      .filter((l) => l.childId === lp.id)
      .map((l) => byId.get(l.parentId))
      .filter((x): x is LP => x !== undefined);
  for (const pm of pending) {
    const { name, lp, middle, maiden } = pm;
    const computed = computedParts(b.state, lp.id, rules, name.script, { kind: name.kind, graph }).find(
      (p) => p.type === 'father-name' || p.type === 'husband-name',
    );
    if (computed && sameWord(computed.value, middle)) {
      report.counts.computedMiddleNames++;
      continue;
    }
    const partners = partnersOf(lp.key).map((k) => people.get(k)).filter((x): x is LP => x !== undefined);
    const parents = parentsLP(lp);
    let type: StoredMiddleName['partType'];
    let why: string;
    const partner = partners.find((p) => sameWord(p.name.given, middle));
    const parent = parents.find((p) => sameWord(p.name.given, middle));
    if (partner && !maiden) {
      type = 'husband-name';
      why = `it is the given name of partner ${label(partner)}`;
    } else if (parent) {
      type = 'father-name';
      why = `it is the given name of parent ${label(parent)}`;
    } else if (maiden || lp.sex === 'male' || partners.length === 0) {
      type = 'father-name';
      const rule = maiden
        ? "a maiden name's middle name is the father's given name"
        : lp.sex === 'male'
          ? "a Marathi man's middle name is his father's given name"
          : "before marriage a Marathi middle name is the father's given name";
      why = `${rule}, ${parents.length ? 'but it does not match a parent in the tree' : 'and the father is not in the tree'}`;
    } else {
      type = 'middle';
      why = "it is neither the father's nor the husband's given name";
    }
    why += computed ? ` (the naming rule would show "${computed.value}")` : ' (the naming rule computes nothing here)';
    const at = name.parts.findIndex((p) => p.type === 'given') + 1;
    name.parts.splice(at, 0, { type, value: middle });
    report.storedMiddleNames.push({ personId: lp.id, label: label(lp), nameId: name.id, value: middle, partType: type, reason: why });
  }

  // ── I. tooltips and extra columns ──
  let placeholderTips = 0;
  let generationTips = 0;
  for (const lp of people.values()) {
    const seen = new Set<string>();
    for (const t of lp.tooltips) {
      if (seen.has(t.text)) continue;
      seen.add(t.text);
      const c = classifyTooltip(t.text, lp.key);
      if (c.hadPlaceholder) placeholderTips++;
      if (c.dropped === 'generation-number' || c.dropped === 'generation-label') generationTips++;
      if (c.dropped) continue;
      c.emails.forEach((e, i) => contact(lp, 'email', e, i));
      c.phones.forEach((p, i) => contact(lp, 'phone', p, i));
      if (c.rest) b.note(c.rest, lp.id);
    }
    for (const x of lp.extras) b.note(`${x.column}: ${x.value}`, lp.id);
  }
  function contact(lp: LP, kind: 'email' | 'phone', value: string, i: number): void {
    let n = i + 1;
    let key = `contact.${kind}${n === 1 ? '' : n}`;
    while (b.hasAttribute(lp.id, key)) key = `contact.${kind}${++n}`;
    b.attribute(lp.id, key, value, 'normal');
  }
  if (placeholderTips) warn(`${placeholderTips} tooltip(s) held only the site's placeholder sentence; dropped`);
  if (generationTips) warn(`${generationTips} tooltip(s) held only a generation number; dropped (generations are now computed)`);
  const contacts = Object.values(b.state.attributes).filter((a) => a.key.startsWith('contact.')).length;
  if (contacts) warn(`${contacts} email address(es) or phone number(s) were moved from tooltips into private contact fields`);

  // ── J. images ──
  const accounts: RowAccount[] = [];
  const seenMedia = new Map<string, Id>();
  let external = 0;
  for (const r of images) {
    const key = resolve(r.person.trim());
    const url = r.image.trim();
    const lp = people.get(key);
    if (!url) {
      accounts.push({ source: LEGACY_SHEETS.images, row: r.row, ref: r.person, outcome: 'empty', ids: [], detail: 'no image URL' });
      continue;
    }
    if (!lp) {
      const ids = b.note(`Photo of "${r.person}" (not a person in the tree): ${url}`);
      accounts.push({ source: LEGACY_SHEETS.images, row: r.row, ref: r.person, outcome: 'tree-note', ids });
      warn(`images row ${r.row}: "${r.person}" is not a person; the photo link was kept in a tree-level note`);
      continue;
    }
    const k = `${lp.id}\u0000${url}`;
    const prior = seenMedia.get(k);
    if (prior) {
      accounts.push({ source: LEGACY_SHEETS.images, row: r.row, ref: r.person, outcome: 'duplicate', ids: [prior], detail: 'same photo listed again' });
      continue;
    }
    const storageKey = `external:${url}`;
    if (storageKey.length > 1024) {
      const ids = b.note(`Photo: ${url}`, lp.id);
      accounts.push({ source: LEGACY_SHEETS.images, row: r.row, ref: r.person, outcome: 'note', ids, detail: 'URL too long for a media key' });
      warn(`images row ${r.row}: the photo URL is too long to store as media; kept as a note`);
      continue;
    }
    const m = b.media({ kind: 'photo', storageKey, mime: guessMime(url), bytes: 0, personIds: [lp.id] });
    seenMedia.set(k, m.id);
    external++;
    accounts.push({ source: LEGACY_SHEETS.images, row: r.row, ref: r.person, outcome: 'media', ids: [m.id] });
  }
  if (external) warn(`${external} photo(s) still point at their old public URLs (storage key "external:…"); copy them into private storage before the tree is shared`);

  // ── K. links ──
  for (const r of links) {
    const key = resolve(r.person.trim());
    const url = r.link.trim();
    const text = r.tooltip.trim();
    if (!url && !text) {
      accounts.push({ source: LEGACY_SHEETS.links, row: r.row, ref: r.person, outcome: 'empty', ids: [] });
      continue;
    }
    const body = [text, url].filter(Boolean).join('\n');
    const lp = people.get(key);
    if (lp) accounts.push({ source: LEGACY_SHEETS.links, row: r.row, ref: r.person, outcome: 'note', ids: b.note(body, lp.id) });
    else {
      accounts.push({ source: LEGACY_SHEETS.links, row: r.row, ref: r.person, outcome: 'tree-note', ids: b.note(`Link for "${r.person}" (not a person in the tree):\n${body}`) });
      warn(`links row ${r.row}: "${r.person}" is not a person; the link was kept in a tree-level note`);
    }
  }

  // ── L. gdrives (photo albums) ──
  for (const r of gdrives) {
    const d = r.description.trim();
    const url = r.link.trim();
    if (!d && !url) {
      accounts.push({ source: LEGACY_SHEETS.gdrives, row: r.row, outcome: 'empty', ids: [] });
      continue;
    }
    accounts.push({ source: LEGACY_SHEETS.gdrives, row: r.row, outcome: 'tree-note', ids: b.note(['Photo album', d, url].filter(Boolean).join('\n')) });
  }

  // ── M. settings ──
  b.state.settings.packs = ['india'];
  b.state.settings.defaultVariant = opts.variant;
  const founders = rootAncestors(b);
  if (founders.length) b.state.settings.founderIds = founders;

  // ── N. accounting of Main rows ──
  for (const row of placeholders) {
    const key = row.person.trim();
    const childRows = placeholderChildren.get(key) ?? [];
    report.droppedPlaceholders.push({ source: MAIN, row: row.row, key, childRows });
    const extra = classifyTooltip(row.tooltip, key);
    let ids: Id[] = [];
    if (!extra.dropped && (extra.rest || extra.emails.length || extra.phones.length)) {
      ids = b.note(`Tooltip of the legacy placeholder "${key}" (row ${row.row}): ${row.tooltip}`);
      warn(`row ${row.row}: placeholder "${key}" had a tooltip; kept in a tree-level note`);
    }
    const columns = Object.entries(row.extra ?? {});
    if (columns.length) {
      ids = [...ids, ...b.note(`Other columns of the legacy placeholder "${key}" (row ${row.row}):\n${columns.map(([k, v]) => `${k}: ${v}`).join('\n')}`)];
      warn(`row ${row.row}: placeholder "${key}" had values in other columns; kept in a tree-level note`);
    }
    const spouseIds = (rowKeys.get(row.row) ?? []).map((k) => people.get(resolve(k))?.id).filter((x): x is Id => !!x);
    mainAccounts.push({
      source: MAIN,
      row: row.row,
      ref: key,
      outcome: 'placeholder-dropped',
      ids: [...ids, ...spouseIds],
      detail: childRows.length ? `${childRows.length} child row(s) became roots` : 'no child rows',
    });
  }
  if (placeholders.length) warn(`${placeholders.length} Generation_N placeholder row(s) were dropped (generation numbers are now computed)`);
  const extraIds = (row: number): Id[] => (rowKeys.get(row) ?? []).map((k) => people.get(resolve(k))?.id).filter((x): x is Id => !!x);
  for (const row of data.main) {
    const key = row.person.trim();
    if (!key || isGenerationPlaceholder(key)) continue;
    const kept = mergedRows.get(row.row);
    if (kept !== undefined) {
      const k = people.get(resolve(kept)) as LP;
      mainAccounts.push({ source: MAIN, row: row.row, ref: key, outcome: 'merged', ids: [k.id, ...extraIds(row.row)], detail: `merged into ${label(k)}` });
      continue;
    }
    const lp = people.get(resolve(key)) as LP;
    if (lp.row === row.row) mainAccounts.push({ source: MAIN, row: row.row, ref: key, outcome: 'person', ids: [lp.id, ...extraIds(row.row)] });
    else mainAccounts.push({ source: MAIN, row: row.row, ref: key, outcome: 'duplicate-id', ids: [lp.id, ...extraIds(row.row)], detail: `same id as row ${lp.row}` });
  }
  report.rows = [...mainAccounts.sort((x, y) => x.row - y.row), ...accounts];

  enforceTextLimits(b, warn);
  const problems = validateState(b.state);
  if (problems.length) {
    throw new ImportError('The legacy data produced an inconsistent tree (this is a bug in the importer).', problems.map((p) => `${p.code}: ${p.message}`));
  }
  report.counts = {
    ...report.counts,
    ...stateCounts(b.state),
    inputRows: data.main.length + images.length + links.length + gdrives.length,
    merges: report.merges.length,
  };
  return { state: b.state, report };
}

/**
 * Founding ancestors: in the largest connected group of people, those without
 * parents whose partners have no parents either (married-in spouses of
 * descendants are not founders).
 */
function rootAncestors(b: TreeBuilder): Id[] {
  const ids = Object.keys(b.state.persons);
  const adj = new Map<Id, Id[]>(ids.map((id) => [id, []]));
  const partners = new Map<Id, Id[]>(ids.map((id) => [id, []]));
  for (const l of Object.values(b.state.parentLinks)) {
    adj.get(l.childId)?.push(l.parentId);
    adj.get(l.parentId)?.push(l.childId);
  }
  for (const u of Object.values(b.state.unions)) {
    const [x, y] = u.partners;
    adj.get(x)?.push(y);
    adj.get(y)?.push(x);
    partners.get(x)?.push(y);
    partners.get(y)?.push(x);
  }
  const seen = new Set<Id>();
  let best: Id[] = [];
  for (const start of ids) {
    if (seen.has(start)) continue;
    const comp: Id[] = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const x = queue.pop() as Id;
      comp.push(x);
      for (const y of adj.get(x) ?? []) {
        if (!seen.has(y)) {
          seen.add(y);
          queue.push(y);
        }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  const order = new Map(ids.map((id, i) => [id, i]));
  const top = (id: Id): boolean => b.parentIds(id).length === 0;
  let founders = best.filter((id) => top(id) && (partners.get(id) ?? []).every(top));
  if (!founders.length) founders = best.filter(top);
  return founders.sort((x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0));
}
