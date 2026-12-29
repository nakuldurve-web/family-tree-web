import { afterEach, describe, expect, it } from 'vitest';
import { applyOp, emptyTree } from '@ft/core';
import { FAQ } from '../src/help/faq';
import { FAQ_MR } from '../src/locales/faq.mr';
import { mr } from '../src/locales/mr';
import { dayText, localMessage, num, setLocale, STRINGS, t } from '../src/i18n';
import { createBirthNamer, createNamer, variantLabel, variantOfLocale } from '../src/domain/culture';
import { formatDate, lifeYears, toFamilyDate } from '../src/domain/dates';
import { addSelfOp } from '../src/domain/ops';
import { summarizeOps } from '../src/domain/summary';
import { initialOf } from '../src/ui/Avatar';
import { clip } from '../src/tree/TreeView';

afterEach(() => setLocale('en'));

const vars = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
/** English words a Marathi reader meets anyway: names of products and formats, and what Google's own pages say. */
const KEPT = /\b(Google|WhatsApp|Gmail|Drive|Photos|Excel|Sheets|GEDCOM|Ancestry|MyHeritage|FamilySearch|HEIC|JPEG|iPhone|Settings|Camera|Formats|Most Compatible|Share|Copy link|Anyone with the link|Create account|Access blocked|English|Chrome|Safari|MB|Ctrl|File|Download|Microsoft|People|zip|xlsx|xls|ged|json|tree|README|txt|photos|id)\b/g;

describe('Marathi strings', () => {
  it('have every English string, with the same blanks to fill', () => {
    expect(Object.keys(mr.messages).sort()).toEqual(Object.keys(STRINGS).sort());
    for (const [k, en] of Object.entries(STRINGS)) expect([k, vars(mr.messages[k as keyof typeof STRINGS])]).toEqual([k, vars(en)]);
  });
  it('are in Devanagari, digits too', () => {
    const latin = Object.entries(mr.messages).filter(([, s]) => /[A-Za-z0-9]/.test(s.replace(/\{\w+\}/g, '').replace(KEPT, '')));
    // The keyboard key named in the canvas help.
    expect(latin.map(([k]) => k)).toEqual(['tree.canvasHelp']);
  });
});

describe('Marathi help page', () => {
  const items = (f: typeof FAQ) => f.flatMap((s) => s.items);
  it('answers the same questions in the same steps', () => {
    const shape = (f: typeof FAQ) => f.map((s) => [s.id, s.items.map((x) => [x.id, x.a?.length ?? 0, x.steps?.length ?? 0, x.notes?.length ?? 0, !!x.template])]);
    expect(shape(FAQ_MR)).toEqual(shape(FAQ));
  });
  it('names buttons exactly as the Marathi screens show them', () => {
    const shown = new Set(Object.values(mr.messages));
    const elsewhere = new Set(['मराठी', 'English', 'आमंत्रण उघडा', 'Access blocked', 'Create account']);
    const quoted = items(FAQ_MR).flatMap((f) => [...(f.a ?? []), ...(f.steps ?? []), ...(f.notes ?? [])]).flatMap((s) => [...s.matchAll(/“([^”]+)”/g)].map((m) => m[1] as string));
    expect(quoted.length).toBeGreaterThan(20);
    expect(quoted.filter((q) => !shown.has(q) && !shown.has(q.replace(/^\+ /, '')) && !elsewhere.has(q))).toEqual([]);
  });
});

describe('the site in Marathi', () => {
  it('writes numbers and dates in Devanagari, and goes back', async () => {
    await setLocale('mr');
    expect(t('home.members', { n: 12 })).toBe('१२ सदस्य');
    expect(num(305)).toBe('३०५');
    expect(formatDate(toFamilyDate({ year: 1990, month: 5, day: 12 })!)).toBe('१२ मे १९९०');
    expect(formatDate(toFamilyDate({ year: 1950, about: true })!)).toBe('अंदाजे १९५०');
    expect(dayText(Date.UTC(2026, 2, 12, 12))).not.toMatch(/[A-Za-z0-9]/);
    expect(variantLabel('india/en-IN')).toBe('इंग्रजी (भारत)');
    expect(variantOfLocale()).toBe('india/mr');
    await setLocale('en');
    expect(t('home.members', { n: 12 })).toBe('12 members');
    expect(variantOfLocale()).toBeNull();
  });

  it('shows names typed in English letters in Devanagari, with the name before marriage', async () => {
    let s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/en-IN' }, 'u', 1);
    const r = addSelfOp({ state: s, userId: 'u', now: 1 }, { given: 'Kamala', surname: 'Kulkarni', sex: 'female', living: 'living', birth: { year: 1950 }, maiden: { given: 'Sudha', middle: 'Vishnu', surname: 'Patil' } }, 'owner');
    s = applyOp(s, r.op, { actor: 'u', now: 1 }).state;
    await setLocale('mr');
    for (const v of ['india/mr', 'india/en-IN']) {
      expect(createNamer(s, v)(r.personId)).toBe('कमला कुलकर्णी');
      expect(createBirthNamer(s, v)(r.personId)).toBe('सुधा विष्णू पाटील');
    }
    expect(lifeYears(s, r.personId)).toBe('ज. १९५०');
    expect(summarizeOps([r.op], s, createNamer(s, 'india/mr')).join()).not.toMatch(/[A-Za-z]/);
  });

  it('says errors in Marathi: known ones exactly, others by their code', async () => {
    expect(localMessage('Nothing to change.')).toBe('Nothing to change.');
    await setLocale('mr');
    expect(localMessage('Nothing to change.')).toBe('बदलण्यासारखे काही नाही.');
    expect(localMessage('Some new sentence', 'forbidden')).toBe('हे करण्याची तुम्हाला परवानगी नाही.');
    expect(localMessage('Some new sentence')).toBe(t('common.error'));
  });

  it('never cuts a letter from its signs', () => {
    expect(initialOf('श्रीकांत जोशी')).toBe('श्री');
    expect(initialOf('सुधा')).toBe('सु');
    expect(clip('कुलकर्णी', 5)).toBe('कुल…');
  });
});
