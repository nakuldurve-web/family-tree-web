/**
 * Our GEDCOM extension tags. Other tools ignore them; we read them back so an
 * export/import round trip keeps what GEDCOM itself cannot say.
 */
import type { NamePartType, NameKind, ParentLinkKind } from '@ft/core';

/** HEAD.SOUR of files we write; tells the importer that unknown-to-GEDCOM conventions are ours. */
export const PRODUCT_ID = 'FT-FAMILY-TREE';
export const PRODUCT_NAME = 'Family tree';
export const PRODUCT_VERSION = '1';

/**
 * Base of the URIs declared in GEDCOM 7 HEAD.SCHMA. The service's domain is
 * still an open decision, so this uses the reserved .invalid TLD.
 */
export const SCHEMA_BASE = 'https://family-tree.invalid/gedcom/v1/';

/** Name piece tags. Standard GEDCOM pieces where they exist, extension tags for the rest. */
export const PART_TAG: Readonly<Record<NamePartType, string>> = {
  given: 'GIVN',
  surname: 'SURN',
  nickname: 'NICK',
  honorific: 'NPFX',
  suffix: 'NSFX',
  title: '_NTITL',
  'father-name': '_FATHN',
  'husband-name': '_HUSBN',
  patronymic: '_PATRN',
  nasab: '_NASAB',
  kunya: '_KUNYA',
  laqab: '_LAQAB',
  middle: '_MIDN',
  'day-name': '_DAYN',
  'praise-name': '_PRAISE',
  generation: '_GENER',
  other: '_OTHN',
};

export const TAG_PART: ReadonlyMap<string, NamePartType> = new Map(
  (Object.entries(PART_TAG) as Array<[NamePartType, string]>).map(([type, tag]) => [tag, type]),
);

export const NAME_TYPE_OUT: Readonly<Record<NameKind, { v7: string; v551: string; phrase?: string }>> = {
  birth: { v7: 'BIRTH', v551: 'birth' },
  married: { v7: 'MARRIED', v551: 'married' },
  alias: { v7: 'AKA', v551: 'aka' },
  religious: { v7: 'OTHER', v551: 'religious', phrase: 'religious' },
  nickname: { v7: 'OTHER', v551: 'nickname', phrase: 'nickname' },
};

/** GEDCOM PEDI values: 7.0 is upper case, 5.5.1 lower case. Kinds GEDCOM lacks also get _PEDI. */
export const PEDI_OUT: Readonly<Record<ParentLinkKind, { std?: string; ext?: string }>> = {
  birth: { std: 'BIRTH' },
  adoptive: { std: 'ADOPTED' },
  foster: { std: 'FOSTER' },
  dattak: { std: 'ADOPTED', ext: 'dattak' },
  step: { ext: 'step' },
  unknown: { ext: 'unknown' },
};

export function pediIn(value: string | undefined): ParentLinkKind | undefined {
  switch ((value ?? '').trim().toLowerCase()) {
    case 'birth':
    case 'natural':
    case 'biological':
      return 'birth';
    case 'adopted':
    case 'adoptive':
      return 'adoptive';
    case 'foster':
      return 'foster';
    case 'step':
    case 'stepchild':
      return 'step';
    case 'dattak':
      return 'dattak';
    case 'unknown':
    case 'other':
    case 'sealing':
    case 'private':
      return 'unknown';
    default:
      return undefined;
  }
}

export const LINK_KINDS: readonly ParentLinkKind[] = ['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown'];
