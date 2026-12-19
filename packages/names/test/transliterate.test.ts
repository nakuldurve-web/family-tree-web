import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import Sanscript from '@indic-transliteration/sanscript';
import { canTransliterate, INDIC_SCRIPTS, romanize, SCRIPT_SCHEMES, searchKeys, transliterate, type IndicScript } from '../src/index';

const SURNAMES: ReadonlyArray<readonly [string, string]> = [
  ['जोशी', 'Joshi'],
  ['कुलकर्णी', 'Kulkarni'],
  ['देशपांडे', 'Deshpande'],
  ['पाटील', 'Patil'],
  ['चिटणीस', 'Chitnis'],
  ['गडकरी', 'Gadkari'],
  ['शर्मा', 'Sharma'],
];

describe('Devanagari → Latin (casual romanisation)', () => {
  it.each(SURNAMES)('%s → %s', (deva, latin) => {
    expect(transliterate(deva, 'Deva', 'Latn')).toBe(latin);
  });

  it.each([
    ['विनायक', 'Vinayak'],
    ['आशा', 'Asha'],
    ['रवि', 'Ravi'],
    ['सचिन', 'Sachin'],
    ['अर्जुन', 'Arjun'],
    ['लक्ष्मी', 'Lakshmi'],
    ['कृष्ण', 'Krishna'],
    ['संजय', 'Sanjay'],
    ['मंगेश', 'Mangesh'],
    ['श्रीकांत', 'Shrikant'],
    ['सिंह', 'Singh'],
    ['हंसराज', 'Hansraj'],
    ['विजयकुमार', 'Vijaykumar'],
    ['मोहनदास', 'Mohandas'],
    ['अमरनाथ', 'Amarnath'],
    ['नरहरी', 'Narhari'],
    ['माधवी', 'Madhavi'],
    ['आनन्द', 'Anand'],
    ['आनंद', 'Anand'],
    ['मिश्र', 'Mishra'],
    ['रामचंद्र', 'Ramchandra'],
    ['संभाजी', 'Sambhaji'],
    ['दिनकर', 'Dinkar'],
    ['बच्चन', 'Bachchan'],
    ['तेंडुलकर', 'Tendulkar'],
    ['ज्ञानेश्वर', 'Gyaneshvar'],
    ['ऋषि', 'Rishi'],
    ['छाया', 'Chhaya'],
    ['घोरपडे', 'Ghorpade'],
    ['गोखले', 'Gokhale'],
    // Lexical exception: the open final syllable keeps the schwa before it, so
    // फडके reads "Phadake" (people write "Phadke"); search keys still match.
    ['फडके', 'Phadake'],
    ['ख़ान', 'Khan'],
    ['डॉक्टर', 'Doktar'],
  ])('%s → %s', (deva, latin) => {
    expect(transliterate(deva, 'Deva', 'Latn')).toBe(latin);
  });

  it('capitalises each word and keeps separators', () => {
    expect(transliterate('विनायक नारायण जोशी', 'Deva', 'Latn')).toBe('Vinayak Narayan Joshi');
    expect(transliterate('जोशी-कुलकर्णी', 'Deva', 'Latn')).toBe('Joshi-Kulkarni');
    expect(transliterate('१९४७ जोशी', 'Deva', 'Latn')).toBe('1947 Joshi');
  });

  it('passes through characters of other scripts', () => {
    expect(transliterate('Dr. जोशी', 'Deva', 'Latn')).toBe('Dr. Joshi');
    expect(transliterate('Joshi', 'Deva', 'Latn')).toBe('Joshi');
  });

  it('handles decomposed nukta letters and zero-width joiners', () => {
    expect(transliterate('ज़' + 'फ़र', 'Deva', 'Latn')).toBe(transliterate('ज़फ़र', 'Deva', 'Latn'));
    expect(transliterate('क्\u200Dष', 'Deva', 'Latn')).toBe(transliterate('क्ष', 'Deva', 'Latn'));
  });
});

describe('other Indic scripts → Latin', () => {
  it.each([
    ['ਸਿੰਘ', 'Guru', 'Singh'],
    ['ਗੁਰਪ੍ਰੀਤ', 'Guru', 'Gurprit'],
    ['ਕੱਕੜ', 'Guru', 'Kakkar'],
    ['ਹਰਜੀਤ', 'Guru', 'Harjit'],
    ['গঙ্গোপাধ্যায়', 'Beng', 'Gangopadhyay'],
    ['ગાંધી', 'Gujr', 'Gandhi'],
    ['પટેલ', 'Gujr', 'Patel'],
    ['શાહ', 'Gujr', 'Shah'],
    ['ପଟ୍ଟନାୟକ', 'Orya', 'Pattanayak'],
    ['முருகன்', 'Taml', 'Murugan'],
    ['செந்தில்', 'Taml', 'Senthil'],
    ['பாண்டியன்', 'Taml', 'Pandiyan'],
    ['ശ്രീനിവാസൻ', 'Mlym', 'Shrinivasan'],
    ['കോഴിക്കോട്', 'Mlym', 'Kozhikkot'],
    ['ಕನ್ನಡ', 'Knda', 'Kannada'],
    ['ಶ್ರೀಕಾಂತ್', 'Knda', 'Shrikanth'],
    ['వెంకటేష్', 'Telu', 'Venkatesh'],
  ])('%s (%s) → %s', (text, script, latin) => {
    expect(transliterate(text, script, 'Latn')).toBe(latin);
  });

  it('a Devanagari Chitnis variant still produces search keys matching "Chitnis"', () => {
    const keys = searchKeys(transliterate('चिटनिस', 'Deva', 'Latn'));
    const query = searchKeys('Chitnis');
    expect(keys.some((k) => query.includes(k))).toBe(true);
  });
});

describe('Latin → Indic (best effort ITRANS) and round trips', () => {
  it.each(SURNAMES)('%s ← %s → back to Latin', (_deva, latin) => {
    const deva = transliterate(latin, 'Latn', 'Deva');
    expect(deva).toMatch(/^[\u0900-\u097f]+$/u);
    expect(transliterate(deva, 'Deva', 'Latn')).toBe(latin);
  });

  it.each(SURNAMES)('Devanagari %s → Latin → Devanagari → Latin is stable', (deva, latin) => {
    const back = transliterate(transliterate(latin, 'Latn', 'Deva'), 'Deva', 'Latn');
    expect(back).toBe(transliterate(deva, 'Deva', 'Latn'));
  });

  it('reads ITRANS spellings and IAST letters', () => {
    expect(transliterate('Joshi', 'Latn', 'Deva')).toBe('जोशि');
    expect(transliterate('jośī', 'Latn', 'Deva')).toBe('जोशी');
    expect(transliterate('kulakarṇī', 'Latn', 'Deva')).toBe('कुलकर्णी');
    expect(transliterate('Lakshmi', 'Latn', 'Deva')).toBe('लक्ष्मि');
    expect(transliterate('Laxmi', 'Latn', 'Deva')).toBe('लक्ष्मि');
    expect(transliterate('Dnyaneshwar', 'Latn', 'Deva')).toBe('ज्ञनेश्वर');
    expect(transliterate('Pooja', 'Latn', 'Deva')).toBe('पूजा');
    expect(transliterate('Geeta', 'Latn', 'Deva')).toBe('गीता');
  });

  it('spells nasal clusters as each script does', () => {
    expect(transliterate('Deshpande', 'Latn', 'Deva')).toBe('देश्पंदे');
    expect(transliterate('Singh', 'Latn', 'Guru')).toBe('ਸਿੰਘ');
    expect(transliterate('Ganga', 'Latn', 'Beng')).toBe('গঙ্গা');
    expect(transliterate('Singh', 'Latn', 'Taml')).toBe('ஸிங்க்');
  });

  it('word-final a: long after a single consonant, inherent after a cluster', () => {
    expect(transliterate('Asha', 'Latn', 'Deva')).toBe('अशा');
    expect(transliterate('Mishra', 'Latn', 'Deva')).toBe('मिश्र');
    expect(transliterate('Ra', 'Latn', 'Deva')).toBe('र');
    // Dravidian scripts pronounce the inherent vowel, so no change there.
    expect(transliterate('Asha', 'Latn', 'Knda')).toBe('ಅಶ');
  });

  it('Malayalam uses chillu letters for word-final consonants', () => {
    expect(transliterate('Srinivasan', 'Latn', 'Mlym')).toBe('സ്രിനിവസൻ');
  });

  it('passes through characters outside the scheme', () => {
    expect(transliterate('Joshi (1947)', 'Latn', 'Deva')).toBe('जोशि (1947)');
  });
});

describe('Indic ⇄ Indic', () => {
  it('converts letter for letter through the shared layout', () => {
    expect(transliterate('कुलकर्णी', 'Deva', 'Gujr')).toBe('કુલકર્ણી');
    expect(transliterate('કુલકર્ણી', 'Gujr', 'Deva')).toBe('कुलकर्णी');
    expect(transliterate('कुलकर्णी', 'Deva', 'Knda')).toBe('ಕುಲಕರ್ಣೀ');
    expect(transliterate('जोशी', 'Deva', 'Beng')).toBe('জোশী');
  });

  it('approximates letters the target lacks', () => {
    expect(transliterate('घ', 'Deva', 'Taml')).toBe('க');
    expect(transliterate('वसंत', 'Deva', 'Beng')).toBe('বসংত');
    expect(transliterate('संजय', 'Deva', 'Taml')).toBe('ஸஞ்ஜய');
    expect(transliterate('कृष्ण', 'Deva', 'Guru')).toBe('ਕ੍ਰਿਸ਼ਣ');
    expect(transliterate('फ़', 'Deva', 'Taml')).toBe('ஃப');
  });

  it('writes Gurmukhi clusters the Punjabi way', () => {
    expect(transliterate('कुलकर्णी', 'Deva', 'Guru')).toBe('ਕੁਲਕਰਣੀ');
    expect(transliterate('श्रीकांत', 'Deva', 'Guru')).toBe('ਸ਼੍ਰੀਕਾਂਤ');
    expect(transliterate('बच्चा', 'Deva', 'Guru')).toBe('ਬੱਚਾ');
    expect(transliterate('ਕੱਕੜ', 'Guru', 'Deva')).toBe('कक्कड़');
  });

  it('Tamil aytham + pa reads as f', () => {
    expect(transliterate('ஃபாத்திமா', 'Taml', 'Deva')).toBe('फ़ात्तिमा');
  });
});

describe('agreement with @indic-transliteration/sanscript (oracle)', () => {
  const corpus = [
    'जोशी', 'कुलकर्णी', 'देशपांडे', 'पाटील', 'चिटणीस', 'गडकरी', 'शर्मा', 'विनायक', 'आशा', 'रवि', 'ज्ञानेश्वर',
    'लक्ष्मी', 'कृष्ण', 'संजय', 'श्रीकांत', 'सिंह', 'दुःख', 'ऋषि', 'ऐश्वर्या', 'औदुंबर', 'ओंकार', 'उमेश', 'ईश्वर',
    'ऊर्मिला', 'अंगद', 'पृथ्वी', '१२३', 'एकनाथ', 'छाया', 'झरना', 'ठाकरे', 'ढोले', 'फडके', 'भोसले', 'घोरपडे',
  ];

  it('IAST output matches sanscript', () => {
    for (const w of corpus) expect(romanize(w, 'iast'), w).toBe(Sanscript.t(w, 'devanagari', 'iast'));
  });

  it.each(['Beng', 'Gujr', 'Orya', 'Telu', 'Knda', 'Mlym'] as const)('Devanagari → %s matches sanscript', (script) => {
    for (const w of corpus) expect(transliterate(w, 'Deva', script), w).toBe(Sanscript.t(w, 'devanagari', SCRIPT_SCHEMES[script]));
  });

  it('every script maps to a sanscript scheme', () => {
    for (const s of INDIC_SCRIPTS) expect(Sanscript.schemes[SCRIPT_SCHEMES[s]], s).toBeDefined();
  });
});

describe('unknown pairs and identity', () => {
  it('returns the input for unknown or identical pairs', () => {
    expect(transliterate('محمد', 'Arab', 'Latn')).toBe('محمد');
    expect(transliterate('Joshi', 'Latn', 'Cyrl')).toBe('Joshi');
    expect(transliterate('जोशी', 'Deva', 'Deva')).toBe('जोशी');
    expect(transliterate('Joshi', 'Latn', 'Latn')).toBe('Joshi');
    expect(transliterate('x', 'Xxxx', 'Yyyy')).toBe('x');
    expect(transliterate('', 'Deva', 'Latn')).toBe('');
  });

  it('accepts script codes in any case', () => {
    expect(transliterate('जोशी', 'deva', 'LATN')).toBe('Joshi');
    expect(canTransliterate('deva', 'gujr')).toBe(true);
    expect(canTransliterate('Deva', 'Deva')).toBe(false);
    expect(canTransliterate('Arab', 'Latn')).toBe(false);
  });
});

// ───────────────────────────── properties ─────────────────────────────

/** Random Devanagari words built from letters every compared script has. */
const CONS = ['क', 'ख', 'ग', 'घ', 'च', 'छ', 'ज', 'झ', 'ट', 'ठ', 'ड', 'ढ', 'ण', 'त', 'थ', 'द', 'ध', 'न', 'प', 'फ', 'ब', 'भ', 'म', 'य', 'र', 'ल', 'श', 'ष', 'स', 'ह'];
const SIGNS = ['', 'ा', 'ि', 'ी', 'ु', 'ू', 'े', 'ै', 'ो', 'ौ', '्', 'ं'];
const INDEP = ['अ', 'आ', 'इ', 'ई', 'उ', 'ऊ', 'ए', 'ऐ', 'ओ', 'औ'];
const syllable = fc.oneof(
  { weight: 4, arbitrary: fc.tuple(fc.constantFrom(...CONS), fc.constantFrom(...SIGNS)).map(([c, s]) => c + s) },
  { weight: 1, arbitrary: fc.constantFrom(...INDEP) },
);
const devaWord = fc
  .array(syllable, { minLength: 1, maxLength: 6 })
  .map((xs) => xs.join(''))
  // A word may not start with a bare sign; "्ं" style junk is excluded by construction.
  .filter((w) => !/^[\u093e-\u094d\u0902]/u.test(w));

describe('properties', () => {
  it('Devanagari ⇄ Gujarati / Telugu / Kannada / Malayalam / Odia round trips exactly', () => {
    fc.assert(
      fc.property(devaWord, fc.constantFrom<IndicScript>('Gujr', 'Telu', 'Knda', 'Mlym', 'Orya'), (w, script) => {
        const there = transliterate(w, 'Deva', script);
        return transliterate(there, script, 'Deva') === w.normalize('NFC');
      }),
      { numRuns: 500 },
    );
  });

  it('Indic → Latin output is plain ASCII letters for Indic words', () => {
    fc.assert(
      fc.property(devaWord, fc.constantFrom<IndicScript>(...INDIC_SCRIPTS), (w, script) => {
        const local = transliterate(w, 'Deva', script);
        return /^[A-Za-z]*$/u.test(transliterate(local, script, 'Latn'));
      }),
      { numRuns: 500 },
    );
  });

  it('never throws and is deterministic on arbitrary input', () => {
    const codes = ['Latn', 'Arab', ...INDIC_SCRIPTS];
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 40 }), fc.constantFrom(...codes), fc.constantFrom(...codes), (text, from, to) => {
        const a = transliterate(text, from, to);
        return typeof a === 'string' && a === transliterate(text, from, to);
      }),
      { numRuns: 400 },
    );
  });

  it('Indic text with stray marks never throws', () => {
    const indicChar = fc.integer({ min: 0x0900, max: 0x0d7f }).map((cp) => String.fromCodePoint(cp));
    fc.assert(
      fc.property(fc.array(indicChar, { maxLength: 20 }), fc.constantFrom<IndicScript>(...INDIC_SCRIPTS), (chars, to) => {
        const text = chars.join('');
        transliterate(text, 'Deva', to);
        transliterate(text, 'Deva', 'Latn');
        romanize(text, 'iast');
        return true;
      }),
      { numRuns: 400 },
    );
  });

  it('Latin → Indic → Latin keeps the consonant skeleton of simple names', () => {
    const latinName = fc
      .array(fc.tuple(fc.constantFrom('k', 'g', 'j', 't', 'd', 'n', 'p', 'b', 'm', 'r', 'l', 'v', 's', 'sh', 'ch'), fc.constantFrom('a', 'i', 'u', 'e', 'o')), { minLength: 1, maxLength: 4 })
      .map((xs) => xs.map(([c, v]) => c + v).join(''));
    fc.assert(
      fc.property(latinName, (n) => {
        const back = transliterate(transliterate(n, 'Latn', 'Deva'), 'Deva', 'Latn').toLowerCase();
        const consonants = (s: string): string => s.replace(/[aeiou]/gu, '');
        return consonants(back) === consonants(n);
      }),
      { numRuns: 300 },
    );
  });
});
