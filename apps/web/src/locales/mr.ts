/** Marathi. Written with care but not by a native speaker: corrections are welcome in mr1.ts, mr2.ts and faq.mr.ts. */
import type { LocaleData, Messages } from '../i18n';
import { FAQ_MR } from './faq.mr';
import { mr1 } from './mr1';
import { mr2 } from './mr2';

const more = {
  'lang.switch': 'English मध्ये पाहा',
  'lang.failed': 'दुसरी भाषा उघडता आली नाही. इंटरनेट तपासा आणि पुन्हा प्रयत्न करा.',
  'lang.name.mr': 'मराठी',
  'lang.name.hi': 'हिंदी',
  'lang.name.en-IN': 'इंग्रजी (भारत)',

  'date.month.1': 'जानेवारी',
  'date.month.2': 'फेब्रुवारी',
  'date.month.3': 'मार्च',
  'date.month.4': 'एप्रिल',
  'date.month.5': 'मे',
  'date.month.6': 'जून',
  'date.month.7': 'जुलै',
  'date.month.8': 'ऑगस्ट',
  'date.month.9': 'सप्टेंबर',
  'date.month.10': 'ऑक्टोबर',
  'date.month.11': 'नोव्हेंबर',
  'date.month.12': 'डिसेंबर',
  'date.about': 'अंदाजे {date}',
  'date.born': 'ज. {year}',
  'date.died': 'मृ. {year}',

  'sum.someone': 'कोणीतरी',
  'sum.unknownParent': 'अज्ञात पालक',
  'sum.addUnknownParent': 'अज्ञात पालक जोडा',
  'sum.add': '{name} यांना जोडा',
  'sum.parent': '{parent} हे {child} यांचे पालक आहेत',
  'sum.couple': '{a} आणि {b} हे जोडपे आहे',
  'sum.addDate': '{name}: {event} तारीख जोडा',
  'sum.addName': '{name} यांच्यासाठी नाव जोडा',
  'sum.word': '“{word}” हा शब्द वापरा',
  'sum.wordFor': '{relation}: “{word}” हा शब्द वापरा',
  'sum.addThing': '{thing} जोडा',
  'sum.changePerson': '{name} यांची माहिती बदला',
  'sum.changeThing': '{thing} बदला',
  'sum.remove': '{name} यांना काढा',
  'sum.removeThing': '{thing} काढा',
  'sum.restore': '{name} यांना परत आणा',
  'sum.restoreThing': '{thing} परत आणा',
  'sum.order': '{name} यांच्या मुलांचा जन्मक्रम ठरवा',
  'sum.merge': '{from} आणि {into} या दोन नोंदी एकत्र करा',
  'sum.claim': '{name}: ही व्यक्ती म्हणजे मी',
  'sum.other': 'इतर बदल',
  'sum.thing.person': 'व्यक्ती',
  'sum.thing.name': 'नाव',
  'sum.thing.parentLink': 'पालकांचे नाते',
  'sum.thing.union': 'जोडपे',
  'sum.thing.tie': 'नाते',
  'sum.thing.event': 'घटना',
  'sum.thing.attribute': 'तपशील',
  'sum.thing.place': 'ठिकाण',
  'sum.thing.media': 'फोटो किंवा फाइल',
  'sum.thing.note': 'टीप',
  'sum.thing.termOverride': 'नात्याचा शब्द',
  'sum.event.birth': 'जन्माची',
  'sum.event.death': 'मृत्यूची',
  'sum.event.burial': 'दफनाची',
  'sum.event.cremation': 'अंत्यसंस्काराची',
  'sum.event.marriage': 'लग्नाची',
  'sum.event.divorce': 'घटस्फोटाची',
  'sum.event.naming': 'बारशाची',
  'sum.event.thread-ceremony': 'मुंजीची',
  'sum.event.graduation': 'पदवीची',
  'sum.event.migration': 'स्थलांतराची',
  'sum.event.residence': 'राहण्याची',
  'sum.event.occupation': 'कामाची',
  'sum.event.custom': 'इतर',
} as const;

const messages: Messages = { ...mr1, ...mr2, ...more };

/** Sentences the app's own checks write in English (domain/ops.ts and tidy.ts). */
const SENTENCES: Readonly<Record<string, string>> = {
  'Every name needs a given name or a surname.': 'प्रत्येक नावात नाव किंवा आडनाव हवे.',
  'The first name needs a given name or a surname.': 'पहिल्या नावात नाव किंवा आडनाव हवे.',
  'Nothing to change.': 'बदलण्यासारखे काही नाही.',
  'That date is not valid.': 'ही तारीख योग्य नाही.',
  'That year is not valid.': 'हे वर्ष योग्य नाही.',
  'This name is no longer in the tree.': 'हे नाव आता वंशवृक्षात नाही.',
  'This note is no longer in the tree.': 'ही टीप आता वंशवृक्षात नाही.',
  'This person is no longer in the tree.': 'ही व्यक्ती आता वंशवृक्षात नाही.',
  'This person already has two parents.': 'या व्यक्तीचे आई-वडील दोन्ही आधीच नोंदलेले आहेत.',
  'This name was just changed by someone else. Close this and try again.': 'हे नाव आत्ताच दुसऱ्या कोणीतरी बदलले. हे बंद करा आणि पुन्हा प्रयत्न करा.',
};

/** By the error codes of @ft/api-contract. */
const CODES: Readonly<Record<string, string>> = {
  'bad-request': 'ही विनंती समजली नाही. पान पुन्हा उघडून प्रयत्न करा.',
  'validation-failed': 'भरलेली माहिती योग्य नाही. तपासून पुन्हा प्रयत्न करा.',
  unauthorized: 'तुमचे साइन इन संपले आहे. कृपया पुन्हा साइन इन करा.',
  'invalid-code': 'हा कोड चुकीचा आहे किंवा त्याची मुदत संपली आहे.',
  forbidden: 'हे करण्याची तुम्हाला परवानगी नाही.',
  'not-found': 'हे सापडले नाही.',
  conflict: 'दुसऱ्या कोणीतरी हे आत्ताच बदलले. पुन्हा प्रयत्न करा.',
  gone: 'हे आता उपलब्ध नाही.',
  'payload-too-large': 'ही फाइल खूप मोठी आहे.',
  'unsupported-media-type': 'या प्रकारची फाइल चालत नाही.',
  'plan-required': 'यासाठी वंशवृक्षाची वेगळी योजना लागते.',
  'quota-exceeded': 'वंशवृक्षाची मर्यादा पूर्ण झाली आहे.',
  unavailable: 'ही सोय सध्या उपलब्ध नाही. नंतर पुन्हा प्रयत्न करा.',
};

export const mr: LocaleData = { messages, faq: FAQ_MR, translate: (m) => SENTENCES[m] ?? null, forCode: (c) => CODES[c] ?? null };
