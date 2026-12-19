/**
 * Renderers from phones to an Indic script, to IAST, and to the casual
 * romanisation people actually use for Indian names.
 */
import type { IndicScript } from '../scripts';
import { isLetter, type Phone } from './phones';
import {
  CONS_FALLBACK,
  consText,
  hasCons,
  homorganicNasal,
  LABIALS,
  MLYM_CHILLU,
  NASALS,
  OFF,
  scriptInfo,
  UNASPIRATED,
  VOWEL_LETTER,
  VOWEL_SIGN,
  vowelFallback,
  type Cons,
  type Mod,
  type ScriptInfo,
  type Vowel,
} from './tables';

/** Scripts whose readers drop the unwritten inherent vowel at the end of a word (and often medially). */
export const SCHWA_SCRIPTS: ReadonlySet<IndicScript> = new Set<IndicScript>(['Deva', 'Beng', 'Guru', 'Gujr', 'Orya']);

/**
 * Scripts where a nasal before a consonant is normally written as an
 * anusvara (देशपांडे, ਸਿੰਘ, ವೆಂಕಟ). Used only for Latin input, which has no
 * way to say which spelling is meant.
 */
const ANUSVARA_FROM_LATIN: ReadonlySet<IndicScript> = new Set<IndicScript>(['Deva', 'Gujr', 'Guru', 'Orya', 'Telu', 'Knda']);

/** Consonants that join a preceding consonant as a subjoined/half form even in Gurmukhi. */
const GURMUKHI_SUBJOINED: ReadonlySet<Cons> = new Set<Cons>(['r', 'h', 'v', 'y']);
/**
 * Before a semivowel, sibilant or h the anusvara spelling is lexical (संस्कृत
 * but अन्वय), so Latin n/m there stays a plain conjunct.
 */
const NO_ANUSVARA_BEFORE: ReadonlySet<Cons> = new Set<Cons>(['y', 'r', 'l', 'v', 'h', 'ś', 'ṣ', 's']);

export interface RenderOptions {
  /** The phones came from Latin input (enables Latin-specific spelling choices). */
  fromLatin?: boolean;
}

function resolveCons(info: ScriptInfo, k: Cons): Cons {
  let cur = k;
  for (let guard = 0; guard < 8 && !hasCons(info, cur); guard++) {
    const next = CONS_FALLBACK[cur];
    if (!next) break;
    cur = next;
  }
  return cur;
}

/** Whether the consonant at `j` follows another consonant (a nasal + consonant pair does not count). */
function isClusterTail(ps: readonly Phone[], j: number): boolean {
  const prev = ps[j - 1];
  return prev?.t === 'C' && !NASALS.has(prev.k);
}

/**
 * Latin input does not mark vowel length or the nasal's place, so guess the
 * way Indian names are spelled:
 * - schwa-dropping scripts: a word-final "a" after a single consonant is the
 *   long ā (Asha → आशा; a short final a would be silent), while after a
 *   cluster it stays the inherent vowel (Mishra → मिश्र, Krishna → कृष्ण); a
 *   nasal + consonant is not a cluster here (Ganga → গঙ্গা);
 * - scripts that spell nasal clusters out: "n" before a velar or palatal is
 *   ṅ / ñ (Ganga → গঙ্গা, Singh → ஸிங்).
 */
function latinSpellingHints(src: readonly Phone[], script: IndicScript): Phone[] {
  const out = src.map((p) => ({ ...p }));
  // Vowels seen so far in the current word: a one-syllable word ("Ra") keeps its short a.
  let wordVowels = 0;
  for (let i = 0; i < out.length; i++) {
    const p = out[i]!;
    const nx = out[i + 1];
    if (
      SCHWA_SCRIPTS.has(script) &&
      p.t === 'V' &&
      p.k === 'a' &&
      !isLetter(nx) &&
      out[i - 1]?.t === 'C' &&
      // Gurmukhi does not write clusters, so a short final a there would read as silent (ਸ਼ਰਮਾ, not ਸ਼ਰਮ).
      (script === 'Guru' || !isClusterTail(out, i - 1)) &&
      wordVowels > 0
    ) {
      out[i] = { ...p, k: 'A' };
    }
    if (!ANUSVARA_FROM_LATIN.has(script) && p.t === 'C' && p.k === 'n' && nx?.t === 'C') {
      const h = homorganicNasal(nx.k);
      if (h === 'ṅ' || h === 'ñ') out[i] = { ...p, k: h };
    }
    if (!isLetter(p)) wordVowels = 0;
    else if (p.t === 'V') wordVowels++;
  }
  return out;
}

/** Replace everything the target script cannot write with its nearest equivalent. */
function adapt(phones: readonly Phone[], script: IndicScript, fromLatin: boolean): Phone[] {
  const info = scriptInfo(script);
  // Latin "n"/"m" before a consonant → anusvara, as these scripts spell it.
  let src: Phone[] = phones.map((p) => ({ ...p }));
  if (fromLatin && ANUSVARA_FROM_LATIN.has(script)) {
    const next: Phone[] = [];
    for (let i = 0; i < src.length; i++) {
      const p = src[i]!;
      const nx = src[i + 1];
      const prev = next[next.length - 1];
      if (
        p.t === 'C' &&
        NASALS.has(p.k) &&
        prev?.t === 'V' &&
        nx?.t === 'C' &&
        nx.k !== p.k &&
        !NASALS.has(nx.k) &&
        !NO_ANUSVARA_BEFORE.has(nx.k)
      ) {
        next.push({ t: 'M', k: 'anusvara' });
      } else next.push(p);
    }
    src = next;
  }
  if (fromLatin) src = latinSpellingHints(src, script);

  const out: Phone[] = [];
  const pushMod = (k: Mod, i: number): void => {
    let mod: Mod = k;
    if (mod === 'om' && info.missingMods.has('om')) {
      out.push({ t: 'V', k: 'O' });
      mod = 'anusvara';
    }
    if (mod === 'candrabindu' && info.missingMods.has('candrabindu')) mod = 'anusvara';
    if (mod === 'avagraha' && info.missingMods.has('avagraha')) return;
    if (mod === 'anusvara' && info.missingMods.has('anusvara')) {
      const nx = src.slice(i + 1).find((q) => q.t !== 'M');
      out.push({ t: 'C', k: homorganicNasal(nx?.t === 'C' ? nx.k : undefined), bare: true });
      return;
    }
    out.push({ t: 'M', k: mod });
  };
  for (let i = 0; i < src.length; i++) {
    const p = src[i]!;
    if (p.t === 'C') out.push({ ...p, k: resolveCons(info, p.k) });
    else if (p.t === 'V') {
      let v: Vowel = p.k;
      let expanded = false;
      for (let guard = 0; guard < 4 && info.missingVowels.has(v); guard++) {
        const fb = vowelFallback(script, v);
        if (typeof fb === 'string') v = fb;
        else {
          out.push({ t: 'C', k: resolveCons(info, fb[0]) }, { t: 'V', k: fb[1] });
          expanded = true;
          break;
        }
      }
      if (!expanded) out.push({ ...p, k: v });
    } else if (p.t === 'M') pushMod(p.k, i);
    else out.push(p);
  }
  return out;
}

function ch(info: ScriptInfo, offset: number): string {
  return String.fromCodePoint(info.base + offset);
}

/** Render phones in an Indic script. Letters the script lacks are approximated. */
export function renderIndic(phones: readonly Phone[], script: IndicScript, opts: RenderOptions = {}): string {
  const fromLatin = opts.fromLatin === true;
  const info = scriptInfo(script);
  const ps = adapt(phones, script, fromLatin);
  const virama = ch(info, OFF.virama);
  let out = '';
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    switch (p.t) {
      case 'C': {
        const nx = ps[i + 1];
        if (!p.bare && nx?.t === 'V' && !nx.ind) {
          out += consText(info, p.k);
          if (nx.k !== 'a') out += ch(info, VOWEL_SIGN.get(nx.k)!);
          i++;
          break;
        }
        if (nx?.t === 'C') {
          if (script === 'Guru') {
            // Gurmukhi doubles with addak and writes other clusters without a virama,
            // except the subjoined r, h, v, y (ਪ੍ਰ).
            if ((UNASPIRATED[nx.k] ?? nx.k) === p.k) {
              out += '\u0a71';
              break;
            }
            out += consText(info, p.k) + (GURMUKHI_SUBJOINED.has(nx.k) ? virama : '');
            break;
          }
          out += consText(info, p.k) + virama;
          break;
        }
        // Vowel-less consonant at the end of a word (or before a sign / non-letter).
        if (script === 'Mlym' && !isLetter(nx) && MLYM_CHILLU[p.k]) {
          out += MLYM_CHILLU[p.k];
          break;
        }
        if (script === 'Guru' && !p.bare) {
          out += consText(info, p.k);
          break;
        }
        // Latin has no inherent vowel, so a final consonant in "Patil" is pāṭīl:
        // schwa-dropping scripts spell that without a virama (पाटील).
        if (fromLatin && SCHWA_SCRIPTS.has(script) && !p.bare) {
          out += consText(info, p.k);
          break;
        }
        out += consText(info, p.k) + virama;
        break;
      }
      case 'V':
        out += ch(info, VOWEL_LETTER.get(p.k)!);
        break;
      case 'M': {
        if (p.k === 'anusvara' && script === 'Guru') {
          // Tippi after short vowels and the inherent a, bindi otherwise.
          const prev = ps[i - 1];
          const short = prev?.t === 'V' && (prev.k === 'a' || prev.k === 'i' || prev.k === 'u' || prev.k === 'U');
          out += short ? '\u0a70' : '\u0a02';
        } else out += ch(info, OFF[p.k]);
        break;
      }
      case 'D':
        out += ch(info, OFF.digit0 + p.d);
        break;
      case 'X':
        out += p.text;
        break;
    }
  }
  return out;
}

// ───────────────────────────── IAST ─────────────────────────────

const IAST_CONS: Readonly<Record<Cons, string>> = {
  k: 'k', kh: 'kh', g: 'g', gh: 'gh', ṅ: 'ṅ', c: 'c', ch: 'ch', j: 'j', jh: 'jh', ñ: 'ñ',
  ṭ: 'ṭ', ṭh: 'ṭh', ḍ: 'ḍ', ḍh: 'ḍh', ṇ: 'ṇ', t: 't', th: 'th', d: 'd', dh: 'dh', n: 'n', ṉ: 'ṉ',
  p: 'p', ph: 'ph', b: 'b', bh: 'bh', m: 'm', y: 'y', r: 'r', ṟ: 'ṟ', l: 'l', ḷ: 'ḻ', ḻ: 'l̤', v: 'v',
  ś: 'ś', ṣ: 'ṣ', s: 's', h: 'h',
  q: 'q', 'k͟h': 'k͟h', ġ: 'ġ', z: 'z', ṛ: 'r̤', ṛh: 'r̤h', f: 'f', ẏ: 'ẏ',
};

const IAST_VOWEL: Readonly<Record<Vowel, string>> = {
  a: 'a', A: 'ā', i: 'i', I: 'ī', u: 'u', U: 'ū', R: 'ṛ', RR: 'ṝ', L: 'ḷ', LL: 'ḹ',
  e: 'è', E: 'e', ai: 'ai', o: 'ò', O: 'o', au: 'au', ae: 'ê', aw: 'ô',
};

const IAST_MOD: Readonly<Record<Mod, string>> = { anusvara: 'ṃ', candrabindu: 'm̐', visarga: 'ḥ', avagraha: "'", om: 'oṃ' };

/**
 * Render phones as IAST (the conventions of `@indic-transliteration/sanscript`'s
 * "iast" scheme: ळ → ḻ, short Dravidian e/o → è/ò). No schwa deletion.
 */
export function renderIast(phones: readonly Phone[]): string {
  let out = '';
  for (const p of phones) {
    if (p.t === 'C') out += IAST_CONS[p.k];
    else if (p.t === 'V') out += IAST_VOWEL[p.k];
    else if (p.t === 'M') out += IAST_MOD[p.k];
    else if (p.t === 'D') out += String(p.d);
    else out += p.latin ?? p.text;
  }
  return out;
}

// ───────────────────────────── Casual romanisation ─────────────────────────────

const CASUAL_CONS: Readonly<Record<Cons, string>> = {
  k: 'k', kh: 'kh', g: 'g', gh: 'gh', ṅ: 'n', c: 'ch', ch: 'chh', j: 'j', jh: 'jh', ñ: 'n',
  ṭ: 't', ṭh: 'th', ḍ: 'd', ḍh: 'dh', ṇ: 'n', t: 't', th: 'th', d: 'd', dh: 'dh', n: 'n', ṉ: 'n',
  p: 'p', ph: 'ph', b: 'b', bh: 'bh', m: 'm', y: 'y', r: 'r', ṟ: 'r', l: 'l', ḷ: 'l', ḻ: 'l', v: 'v',
  ś: 'sh', ṣ: 'sh', s: 's', h: 'h',
  q: 'q', 'k͟h': 'kh', ġ: 'gh', z: 'z', ṛ: 'r', ṛh: 'rh', f: 'f', ẏ: 'y',
};

const CASUAL_VOWEL: Readonly<Record<Vowel, string>> = {
  a: 'a', A: 'a', i: 'i', I: 'i', u: 'u', U: 'u', R: 'ri', RR: 'ri', L: 'li', LL: 'li',
  e: 'e', E: 'e', ai: 'ai', o: 'o', O: 'o', au: 'au', ae: 'e', aw: 'o',
};

/** South Indian convention: the dental t is written "th" (Geetha, Ananth, Senthil). */
const DENTAL_TH: ReadonlySet<IndicScript> = new Set<IndicScript>(['Taml', 'Telu', 'Knda', 'Mlym']);
/** ழ / ഴ are written "zh" (Tamizh, Kozhikode). */
const ZH: ReadonlySet<IndicScript> = new Set<IndicScript>(['Taml', 'Mlym']);

interface Slot {
  p: Phone;
  dropped: boolean;
}

const isC = (s: Slot | undefined): s is Slot & { p: { t: 'C'; k: Cons } } => s !== undefined && s.p.t === 'C';
const isLiveV = (s: Slot | undefined): boolean => s !== undefined && s.p.t === 'V' && !s.dropped;
const isNasalMod = (s: Slot | undefined): boolean =>
  s !== undefined && s.p.t === 'M' && (s.p.k === 'anusvara' || s.p.k === 'candrabindu');

/** A vowel, or a vowel followed by a nasalisation sign (the "aṃ" of saṃjay counts as one nucleus). */
function nucleusEndsAt(w: readonly Slot[], j: number): boolean {
  return isLiveV(w[j]) || (isNasalMod(w[j]) && isLiveV(w[j - 1]));
}

/**
 * Hindi/Marathi-style schwa deletion on one word, marking dropped inherent vowels.
 *
 * 1. A word-final inherent a after a single consonant is dropped (पाटील →
 *    pāṭīl) but kept after a cluster (मिश्र → mishra) and in one-syllable words.
 *    A nasal + consonant pair does not count as a cluster (आनन्द → ānand).
 * 2. Then, right to left, an inherent a in the pattern V C _ C V is dropped
 *    (चिटणीस → chiṭṇīs, विजयकुमार → vijaykumār), where the right-hand C may be
 *    a consonant + r onset (गुरप्रीत → gurprīt).
 *    Exception: not when that C V is the open final syllable (गडकरी keeps
 *    the "ka" and drops the "ḍa" instead → gaḍkarī; माधवी → mādhavī).
 *    Gurmukhi writes most clusters without a virama, so this exception does
 *    not apply there (ਸ਼ਰਮਾ → sharmā, ਕੁਲਕਰਣੀ → kulkarṇī).
 * Without a lexicon some names come out differently from their usual
 * spelling (फडके → phaḍake, not Phadke); search keys still match them.
 */
function deleteSchwas(w: Slot[], script: IndicScript): void {
  const letters = w.map((s, i) => (isLetter(s.p) ? i : -1)).filter((i) => i >= 0);
  if (letters.length === 0) return;
  const vowels = w.filter((s) => s.p.t === 'V').length;
  const last = letters[letters.length - 1]!;
  const lastSlot = w[last]!;
  // A nasal + consonant "cluster" (आनन्द, गोविन्द) behaves like an anusvara, not a cluster.
  const beforeOnset = w[last - 2];
  const cluster = isC(beforeOnset) && !NASALS.has(beforeOnset.p.k);
  if (lastSlot.p.t === 'V' && lastSlot.p.inh && vowels >= 2 && isC(w[last - 1]) && !cluster) {
    lastSlot.dropped = true;
  }
  const firstV = w.findIndex((s) => s.p.t === 'V');
  for (let i = last; i > firstV; i--) {
    const s = w[i]!;
    if (s.p.t !== 'V' || !s.p.inh || s.dropped || i === last) continue;
    if (!isC(w[i - 1]) || !nucleusEndsAt(w, i - 2)) continue;
    const c1 = w[i + 1];
    const c2 = w[i + 2];
    let vAt: number;
    if (isC(c1) && isLiveV(c2)) vAt = i + 2;
    else if (isC(c1) && isC(c2) && c2.p.k === 'r' && isLiveV(w[i + 3])) vAt = i + 3;
    else continue;
    if (vAt === last && script !== 'Guru') continue; // open final syllable
    s.dropped = true;
  }
}

function scriptOfWord(w: readonly Slot[]): IndicScript | undefined {
  for (const s of w) if ((s.p.t === 'C' || s.p.t === 'V' || s.p.t === 'M') && s.p.s) return s.p.s;
  return undefined;
}

/** Casual spelling of one consonant in context (index i of the word's live slots). */
function casualCons(k: Cons, live: readonly Phone[], i: number, script: IndicScript | undefined): string {
  const prev = live[i - 1];
  const next = live[i + 1];
  const prevK = prev?.t === 'C' ? prev.k : undefined;
  const nextK = next?.t === 'C' ? next.k : undefined;
  // ज्ञ: "gy" (Gyan, Pragya); Marathi "dny" and South "jn" are unified by the loose search key.
  if (k === 'j' && nextK === 'ñ') return 'g';
  if (k === 'ñ' && prevK === 'j') return 'y';
  // च्छ: "chh", not "chchh".
  if (k === 'c' && nextK === 'ch') return '';
  // A doubled aspirate (विठ्ठल) is spelt unaspirated + aspirated: "Vitthal", not "Viththal".
  const plain = UNASPIRATED[k];
  if (plain !== undefined && nextK === k) return plain === 'c' ? '' : CASUAL_CONS[plain];
  if (script === 'Taml' || script === 'Mlym') {
    if (k === 'ṟ' && prevK === 'ṟ') return script === 'Taml' ? 'r' : 't';
    if (k === 'ṟ' && nextK === 'ṟ') return 't';
    if (k === 'ṟ' && (prevK === 'n' || prevK === 'ṉ')) return script === 'Taml' ? 'dr' : 't';
  }
  if (script === 'Taml') {
    // One Tamil letter stands for a voiced and a voiceless stop. It is voiced
    // between vowels and after a nasal, voiceless when doubled (அக்கா → akka),
    // before a consonant (லக்ஷ்மி → lakshmi) and at the end of a word.
    const geminate = prevK === k || nextK === k;
    const afterNasal = prevK !== undefined && NASALS.has(prevK);
    const afterVowel = prev?.t === 'V' || prev?.t === 'M';
    const voiced = !geminate && next?.t === 'V' && (afterVowel || afterNasal);
    if (k === 'k') return voiced ? 'g' : 'k';
    if (k === 'c') {
      if (afterNasal) return 'j';
      return geminate ? 'ch' : 's';
    }
    if (k === 'ṭ') return voiced ? 'd' : 't';
    if (k === 'p') return voiced && afterNasal ? 'b' : 'p';
  }
  // South Indian dental t is "th"; doubled it is still written once (முத்து → Muthu, கார்த்திக் → Karthik).
  if (k === 't' && script && DENTAL_TH.has(script)) return nextK === 't' || nextK === 'th' ? '' : 'th';
  if (k === 'ḻ' && script && ZH.has(script)) return 'zh';
  if (k === 'y' && script === 'Orya') return 'j'; // ଯ is read "ja"; "ya" is ୟ (ẏ)
  return CASUAL_CONS[k];
}

function casualWord(w: Slot[]): string {
  const script = scriptOfWord(w);
  if (script && SCHWA_SCRIPTS.has(script)) deleteSchwas(w, script);
  const live = w.filter((s) => !s.dropped).map((s) => s.p);
  // सिंह is conventionally "Singh".
  const iast = renderIast(live);
  if (iast === 'siṃh') return 'singh';
  let out = '';
  for (let i = 0; i < live.length; i++) {
    const p = live[i]!;
    if (p.t === 'C') out += casualCons(p.k, live, i, script);
    else if (p.t === 'V') out += CASUAL_VOWEL[p.k];
    else if (p.t === 'M') {
      const nx = live.slice(i + 1).find((q) => q.t !== 'M');
      if (p.k === 'anusvara') out += nx === undefined || (nx.t === 'C' && LABIALS.has(nx.k)) ? 'm' : 'n';
      else if (p.k === 'candrabindu') out += 'n';
      else if (p.k === 'visarga') out += 'h';
      else if (p.k === 'om') out += 'om';
    } else if (p.t === 'D') out += String(p.d);
  }
  return out;
}

function capitalise(word: string): string {
  return word.length === 0 ? word : word[0]!.toUpperCase() + word.slice(1);
}

/**
 * Casual Latin spelling of phones, the way Indian names are commonly written:
 * no diacritics, c → ch, ś/ṣ → sh, long vowels shortened, schwa deletion for
 * North Indian scripts, words capitalised. Non-Indic text passes through.
 */
export function renderCasual(phones: readonly Phone[], opts: { capitalise?: boolean } = {}): string {
  const cap = opts.capitalise !== false;
  let out = '';
  let word: Slot[] = [];
  const flush = (): void => {
    if (word.length) {
      const w = casualWord(word);
      out += cap ? capitalise(w) : w;
      word = [];
    }
  };
  for (const p of phones) {
    if (p.t === 'C' || p.t === 'V' || p.t === 'M') word.push({ p, dropped: false });
    else {
      flush();
      out += p.t === 'D' ? String(p.d) : (p.latin ?? p.text);
    }
  }
  flush();
  return out;
}
