/**
 * The family spreadsheet: one row per person on the sheet "People", couples' dates on
 * "Couples", the whole family's notes and links on "Links and notes". The same layout is the
 * downloadable template, the "save as a spreadsheet" copy and what the import reads.
 *
 * Headers are matched without case, brackets and punctuation, and by the other words listed
 * here, so a family's own list needs few changes. Column order does not matter.
 */
export type PeopleColumn =
  | 'no'
  | 'given'
  | 'middle'
  | 'surname'
  | 'sex'
  | 'father'
  | 'mother'
  | 'spouse'
  | 'living'
  | 'born'
  | 'died'
  | 'livesIn'
  | 'bornIn'
  | 'maidenGiven'
  | 'maidenMiddle'
  | 'maidenSurname'
  | 'nickname'
  | 'phone'
  | 'email'
  | 'note'
  | 'otherGiven'
  | 'otherMiddle'
  | 'otherSurname'
  | 'adoptive'
  /** Read only: a list with one column for the whole name. */
  | 'full';
export type CoupleColumn = 'a' | 'b' | 'on' | 'place' | 'status';
export type LinkColumn = 'text' | 'link' | 'who';

export interface ColumnDef<K extends string> {
  key: K;
  header: string;
  width: number;
  aliases?: readonly string[];
  /** The columns a family starts with; the rest can stay empty. */
  main?: true;
}

export const SHEETS = { help: 'How to fill in', people: 'People', couples: 'Couples', links: 'Links and notes', example: 'Example' } as const;

export const PEOPLE_COLUMNS: ReadonlyArray<ColumnDef<PeopleColumn>> = [
  { key: 'no', header: 'No.', width: 6, main: true, aliases: ['number', 'id', 'sr no', 'serial no', 'serial number', 's no'] },
  { key: 'given', header: 'First name', width: 18, main: true, aliases: ['given name', 'given names', 'firstname'] },
  { key: 'middle', header: 'Middle name', width: 16, main: true, aliases: ['middle', 'middlename'] },
  { key: 'surname', header: 'Surname', width: 16, main: true, aliases: ['last name', 'lastname', 'family name'] },
  { key: 'sex', header: 'Male or female', width: 16, main: true, aliases: ['sex', 'gender', 'm f'] },
  { key: 'father', header: 'Father', width: 22, main: true, aliases: ['father no', 'father name', 'fathers name', 'father number'] },
  { key: 'mother', header: 'Mother', width: 22, main: true, aliases: ['mother no', 'mother name', 'mothers name', 'mother number'] },
  { key: 'spouse', header: 'Husband or wife', width: 22, main: true, aliases: ['spouse', 'husband', 'wife', 'husband wife', 'spouse name', 'partner'] },
  { key: 'living', header: 'Living? (Yes or No)', width: 21, main: true, aliases: ['alive', 'living or died', 'living or deceased'] },
  { key: 'born', header: 'Born', width: 18, main: true, aliases: ['date of birth', 'birth date', 'birthdate', 'birthday', 'dob', 'born on', 'birth year', 'year of birth'] },
  { key: 'died', header: 'Died', width: 18, aliases: ['date of death', 'death date', 'died on', 'dod', 'year of death', 'death year'] },
  { key: 'livesIn', header: 'Lives in', width: 18, aliases: ['city', 'town', 'residence', 'place', 'location'] },
  { key: 'bornIn', header: 'Born in', width: 18, aliases: ['birth place', 'birthplace', 'place of birth'] },
  { key: 'maidenGiven', header: 'First name before marriage', width: 28, aliases: ['maiden first name'] },
  { key: 'maidenMiddle', header: 'Middle name before marriage', width: 30, aliases: ['maiden middle name'] },
  { key: 'maidenSurname', header: 'Surname before marriage', width: 26, aliases: ['maiden name', 'maiden surname', 'birth surname'] },
  { key: 'nickname', header: 'Nickname', width: 14, aliases: ['pet name', 'called'] },
  { key: 'phone', header: 'Phone', width: 18, aliases: ['mobile', 'phone number', 'mobile number', 'whatsapp'] },
  { key: 'email', header: 'Email', width: 24, aliases: ['email address', 'e mail', 'mail'] },
  { key: 'note', header: 'Notes', width: 36, aliases: ['note', 'remarks', 'comments', 'about'] },
  { key: 'otherGiven', header: 'First name in Marathi or Hindi', width: 32, aliases: ['first name in marathi', 'first name in hindi'] },
  { key: 'otherMiddle', header: 'Middle name in Marathi or Hindi', width: 34, aliases: ['middle name in marathi', 'middle name in hindi'] },
  { key: 'otherSurname', header: 'Surname in Marathi or Hindi', width: 30, aliases: ['surname in marathi', 'surname in hindi'] },
  { key: 'adoptive', header: 'Adoptive parents', width: 22, aliases: ['adopted by'] },
];
/** Read, never written: see PeopleColumn. */
export const FULL_NAME: ColumnDef<PeopleColumn> = { key: 'full', header: 'Full name', width: 30, aliases: ['name', 'person', 'person name'] };

export const COUPLE_COLUMNS: ReadonlyArray<ColumnDef<CoupleColumn>> = [
  { key: 'a', header: 'Person', width: 26, main: true, aliases: ['husband', 'person 1', 'partner 1'] },
  { key: 'b', header: 'Husband or wife', width: 26, main: true, aliases: ['wife', 'spouse', 'person 2', 'partner 2'] },
  { key: 'on', header: 'Married on', width: 20, aliases: ['marriage date', 'date of marriage', 'wedding date', 'anniversary', 'married'] },
  { key: 'place', header: 'Married in', width: 20, aliases: ['marriage place', 'place'] },
  { key: 'status', header: 'Now', width: 16, aliases: ['status'] },
];

export const LINK_COLUMNS: ReadonlyArray<ColumnDef<LinkColumn>> = [
  { key: 'text', header: 'Name or note', width: 44, main: true, aliases: ['name', 'note', 'description', 'title'] },
  { key: 'link', header: 'Link', width: 60, main: true, aliases: ['url', 'address'] },
  { key: 'who', header: 'Who can see it', width: 26, aliases: ['who'] },
];

export const YES = 'Yes';
export const NO = 'No';
export const SEX_WORDS = ['Male', 'Female', 'Other'] as const;
/** Written for someone whose sex the tree does not know: the import then draws no conclusion from Father or Mother. */
export const SEX_NOT_KNOWN = 'Not known';
export const STATUS_WORDS = ['Married', 'Divorced', 'Separated', 'Widowed', 'Engaged', 'Partners'] as const;
export const WHO_WORDS = ['Everyone', 'Only the owner and admins'] as const;
/** Stands for a person nobody knows the name of (the unknown father of two brothers). */
export const UNKNOWN_NAME = '?';

/** A row as text by column; empty cells are left out. */
export interface SheetRow<K extends string> {
  /** Row number in the spreadsheet (header = 1). */
  row: number;
  cells: Partial<Record<K, string>>;
}
export interface SheetData {
  people: Array<SheetRow<PeopleColumn>>;
  couples: Array<SheetRow<CoupleColumn>>;
  links: Array<SheetRow<LinkColumn>>;
  /** Problems found while reading the workbook. */
  warnings: string[];
}

/** A header as it is compared: "Living? (Yes or No)" → "living". */
export const headerKey = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();

export function columnFor<K extends string>(defs: ReadonlyArray<ColumnDef<K>>, header: string): K | undefined {
  const k = headerKey(header);
  return defs.find((d) => headerKey(d.header) === k)?.key ?? defs.find((d) => d.aliases?.includes(k))?.key;
}
