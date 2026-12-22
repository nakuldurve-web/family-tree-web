/**
 * Culture-neutral family-tree domain model.
 *
 * Rule: store facts, compute labels. The core stores neutral facts (who is
 * whose parent, birth order, sex, link types, a date's original calendar,
 * typed name parts). Culture packs turn those facts into kinship terms, field
 * sets, naming patterns and reminders.
 *
 * All records are plain JSON-serialisable objects. Soft deletion uses
 * `deletedAt` (epoch ms) so every change is reversible.
 */
import type { DateParts, FamilyDate, GeoLocation } from '@ft/dates';

/**
 * Record id: 1 to 64 characters of [A-Za-z0-9_-], never "__proto__" (see `RECORD_LIMITS`).
 * `newId()` UUIDs qualify. The wire contract (@ft/api-contract) accepts at least these.
 */
export type Id = string;
/** Member user id; same rule as `Id`. */
export type UserId = string;

/** Epoch milliseconds: an integer from 0 to 8,640,000,000,000,000 (the largest value a Date can hold). */
export type Millis = number;

/**
 * Size limits core enforces on records (applyOp rejects violations with OpError 'invalid',
 * validateState reports them), so that every core-valid state also passes the wire schema.
 * The numbers are copies of @ft/api-contract's limits (core does not depend on the wire
 * contract); keep them equal.
 */
export const RECORD_LIMITS = {
  /** Record and user ids (api-contract MAX_ID). */
  id: 64,
  /** Free text: notes, descriptions, captions, labels, name parts, place names, string attribute values (MAX_STRING). */
  text: 10_000,
  /** Display names: the tree name and member display names (MAX_NAME). */
  displayName: 200,
  /** Machine tokens: attribute keys, kinship paths, pack ids and variants, MIME types (MAX_TOKEN). */
  token: 256,
  /** Media storage keys. */
  storageKey: 1024,
  /** Largest Millis (a Date holds ±8.64e15 ms; record timestamps are never before 1970). */
  millis: 8_640_000_000_000_000,
  /** Deepest nesting of op bodies below a top-level body, counting batch.ops and Suggestion.ops (wire MAX_OP_DEPTH is looser). */
  opDepth: 16,
} as const;

// ───────────────────────────── People ─────────────────────────────

export type Sex = 'female' | 'male' | 'other' | 'unknown';
export type LivingStatus = 'living' | 'deceased' | 'unknown';

export interface Person {
  id: Id;
  sex: Sex;
  living: LivingStatus;
  /**
   * A structural stand-in (e.g. the unknown father of two known brothers),
   * created so sibling relationships and relative age can be represented.
   */
  placeholder?: boolean;
  /** User who has claimed this node as themselves (set by an approved claim). */
  claimedBy?: UserId;
  /** Person ids of guardians who manage this profile (used for minors). */
  managedBy?: Id[];
  /** Per-field-group visibility overrides; falls back to tree defaults. */
  privacy?: Partial<Record<FieldGroup, Audience>>;
  /** Authorship: the user who created the node (see `AUTHORSHIP_FIELDS`). */
  createdBy: UserId;
  createdAt: Millis;
  deletedAt?: Millis;
}

// ───────────────────────────── Names ─────────────────────────────

export type NamePartType =
  | 'given'
  | 'surname'
  | 'father-name' // e.g. Marathi middle name before marriage (usually computed)
  | 'husband-name' // e.g. Marathi middle name after marriage (usually computed)
  | 'patronymic'
  | 'nasab' // Arabic chain: ibn/bint …
  | 'kunya' // Abu/Umm …
  | 'laqab' // epithet
  | 'middle'
  | 'nickname'
  | 'day-name' // Akan
  | 'praise-name' // Yoruba oriki etc.
  | 'generation' // Chinese zibei / Korean dollimja character
  | 'honorific'
  | 'title'
  | 'suffix'
  | 'other';

export interface NamePart {
  type: NamePartType;
  value: string;
}

export type NameKind = 'birth' | 'married' | 'alias' | 'religious' | 'nickname';

export interface Name {
  id: Id;
  personId: Id;
  kind: NameKind;
  /** ISO 15924 script code, e.g. "Latn", "Deva", "Gujr", "Arab", "Hang". */
  script: string;
  /** Ordered parts as the person writes them. Computed parts are NOT stored here. */
  parts: NamePart[];
  /** The person's main name of this script. At most one primary per (person, script). */
  primary: boolean;
  /** When this record is the same name in another script, the id of the original record. */
  variantOf?: Id;
  deletedAt?: Millis;
}

// ───────────────────────────── Relationships ─────────────────────────────

export type ParentLinkKind = 'birth' | 'adoptive' | 'step' | 'foster' | 'dattak' | 'unknown';

/**
 * One edge from a child to one parent. A child has at most two active `birth`
 * links. Other kinds (adoptive, step, foster, dattak) add parents without
 * removing birth lineage.
 */
export interface ParentLink {
  id: Id;
  childId: Id;
  parentId: Id;
  kind: ParentLinkKind;
  /** The union this child belongs to (ties a child to a specific mother/father pair). */
  unionId?: Id;
  /**
   * Order among this parent's children (1 = eldest). Undefined = unknown.
   * Relative age is taken from birth dates when both are known, otherwise from this.
   */
  siblingRank?: number;
  deletedAt?: Millis;
}

export type UnionKind = 'marriage' | 'partnership' | 'engagement' | 'unknown';
export type UnionStatus = 'current' | 'divorced' | 'separated' | 'widowed' | 'annulled' | 'ended' | 'unknown';

/**
 * A couple. Concurrent unions sharing one partner are allowed (polygyny);
 * children link to the specific union via ParentLink.unionId.
 */
export interface Union {
  id: Id;
  partners: [Id, Id];
  kind: UnionKind;
  status: UnionStatus;
  start?: FamilyDate;
  end?: FamilyDate;
  /** Order of this union among each partner's unions (1 = first). Keyed by person id. */
  order?: Record<Id, number>;
  deletedAt?: Millis;
}

/** Ties that never change lineage. */
export type TieKind =
  | 'godparent' // from = godparent, to = godchild
  | 'co-parent' // compadre/comadre: between a parent and the godparent
  | 'kafala' // from = guardian, to = child (child keeps own nasab)
  | 'milk' // from = milk-mother, to = child
  | 'guardian'
  | 'sworn' // sworn/adopted sibling
  | 'other';

export interface Tie {
  id: Id;
  fromId: Id;
  toId: Id;
  kind: TieKind;
  /** e.g. "baptism", "wedding", "quinceañera". */
  occasion?: string;
  label?: string;
  deletedAt?: Millis;
}

// ───────────────────────────── Events, attributes, places ─────────────────────────────

export type EventType =
  | 'birth'
  | 'death'
  | 'burial'
  | 'cremation'
  | 'marriage'
  | 'divorce'
  | 'naming'
  | 'thread-ceremony'
  | 'graduation'
  | 'migration'
  | 'residence'
  | 'occupation'
  | 'custom';

/** How an anniversary of this event is observed each year. */
export type ObserveBy = 'gregorian' | 'hindu' | 'east-asian-lunar' | 'hijri' | 'hebrew';

export interface LifeEvent {
  id: Id;
  /** Person-level event (birth, death, …). Exactly one of personId / unionId is set. */
  personId?: Id;
  /** Couple-level event (marriage, divorce). */
  unionId?: Id;
  type: EventType;
  /** Free label when type = 'custom'. */
  customType?: string;
  date?: FamilyDate;
  placeId?: Id;
  description?: string;
  /** Calendar used for the yearly reminder. Default 'gregorian'. */
  observeBy?: ObserveBy;
  /** Manual correction of the computed observance date parts (e.g. the family's own tithi). */
  observedParts?: DateParts;
  deletedAt?: Millis;
}

export type AttributeValue = string | number | boolean | null;
export type Sensitivity = 'normal' | 'special';

/**
 * A pack-defined (or free) field on a person, e.g. "india.gotra", "contact.email".
 * Special-category values (religion, caste, clan-like fields in some regimes)
 * must carry consent.
 */
export interface Attribute {
  id: Id;
  personId: Id;
  /** Namespaced key: "<pack>.<field>" or "contact.<kind>" or "custom.<slug>". */
  key: string;
  value: AttributeValue;
  sensitivity: Sensitivity;
  /**
   * Privacy field group of the value, set by pack-aware clients from the pack's
   * `FieldDef.group`. It can only narrow visibility: the privacy projection shows the
   * attribute when this group AND the groups implied by the key and sensitivity
   * ("contact.*" → 'contact', special → 'special', otherwise 'attributes') are all visible.
   * One of `ATTRIBUTE_GROUPS`: 'media' and 'relationships' describe files and links, never a
   * field value, and are rejected.
   */
  group?: AttributeGroup;
  /** Who consented to storing a special-category value; only ever recorded in the writer's own name (see `AUTHORSHIP_FIELDS`). */
  consent?: { grantedBy: UserId; at: Millis };
  deletedAt?: Millis;
}

export interface Place {
  id: Id;
  name: string;
  /** The place name in other scripts, keyed by ISO 15924 code. */
  names?: Record<string, string>;
  location?: GeoLocation;
  deletedAt?: Millis;
}

export type MediaKind = 'photo' | 'document' | 'audio' | 'video';

/**
 * A smaller copy of a media item's file (a photo's thumbnail), stored as a file of its own.
 * It is part of the item's record, so it is shown exactly to whoever sees the item and never
 * to anyone else. Hosts decide what the key may be (the server binds it to an upload).
 */
export interface MediaThumb {
  /** Object key in private storage. Never a public URL. */
  storageKey: string;
  mime: string;
  bytes: number;
}

/** Format of `MediaItem.sourceHash`: "sha256:" and 64 lower-case hex digits. */
export const SOURCE_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

export interface MediaItem {
  id: Id;
  kind: MediaKind;
  /** Object key in private storage. Never a public URL. */
  storageKey: string;
  mime: string;
  bytes: number;
  personIds: Id[];
  caption?: string;
  /** Overrides the people's 'media' audience when set. */
  audience?: Audience;
  /** A small copy of the file for lists and avatars (see `MediaThumb`). */
  thumb?: MediaThumb;
  /**
   * The people this item is the profile photo of; each must also be in `personIds`
   * (validateState). Kept on the item rather than on the person so that it is visible exactly
   * when the item is: a viewer who cannot see the photo cannot learn it was chosen. When
   * several visible items name a person, clients use the newest.
   */
  profileFor?: Id[];
  /**
   * Where the file was copied from, as "sha256:<hex>" of the source URL (see
   * `SOURCE_HASH_PATTERN`), so a copy is never made twice. A hash, never the URL: the old
   * address may still serve the file publicly.
   */
  sourceHash?: string;
  /** Authorship (see `AUTHORSHIP_FIELDS`); the uploader always sees the item. */
  uploadedBy: UserId;
  createdAt: Millis;
  deletedAt?: Millis;
}

export interface Note {
  id: Id;
  personId?: Id;
  body: string;
  /** Authorship (see `AUTHORSHIP_FIELDS`); the author always sees the note. */
  authorUserId: UserId;
  audience?: Audience;
  createdAt: Millis;
  deletedAt?: Millis;
}

// ───────────────────────────── Membership & governance ─────────────────────────────

export type Role = 'owner' | 'admin' | 'editor' | 'contributor' | 'viewer';

export interface Member {
  userId: UserId;
  role: Role;
  /** The person node this member has claimed (mirror of the approved claim). */
  personId?: Id;
  displayName?: string;
  joinedAt: Millis;
  removedAt?: Millis;
}

/**
 * 'revoked' marks an approved claim that ended: revoked by an admin, ended by `member.remove`
 * (which releases the member's approved claims) or by the account's deletion. A person with a
 * revoked claim and no current claimant is *formerly claimed*: their 'self' audience no longer
 * falls back to the admins (see `Audience`). Pending and rejected claims never count.
 */
export type ClaimStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

/**
 * The generic message of a claim.request refused because the person does not exist, is
 * deleted or is already claimed (the error code still differs). Requesters may not be able to
 * see which applies (claimants are shown to admins only; tombstones to editors only), so the
 * message never tells them apart. Hosts that refuse claims for reasons of their own (a minor's
 * node, say) should use it too.
 */
export const CLAIM_UNAVAILABLE = 'this person cannot be claimed; ask a tree admin for an invite to your own node';

export interface Claim {
  id: Id;
  personId: Id;
  userId: UserId;
  status: ClaimStatus;
  inviteCode?: string;
  requestedAt: Millis;
  decidedBy?: UserId;
  decidedAt?: Millis;
}

export type SuggestionStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

/** Ops proposed by a contributor, applied atomically when approved. */
export interface Suggestion {
  id: Id;
  /**
   * Authorship: always the user who created the suggestion (`authorize`). Its ops are authored
   * by this user, so their own authorship fields must name them, also when approved by another.
   */
  authorUserId: UserId;
  /** Never empty in a full tree; a projected copy may hold none when all were redacted (see `hiddenOps`). */
  ops: OpBody[];
  /**
   * Set only by the privacy projection: how many of the suggestion's top-level ops were
   * redacted entirely for this viewer (partially redacted ops stay in `ops`). Approving a
   * projected suggestion locally applies only `ops`; the server applies the full list.
   * Servers refuse new suggestions that carry it (see `authorize`).
   */
  hiddenOps?: number;
  status: SuggestionStatus;
  comment?: string;
  createdAt: Millis;
  decidedBy?: UserId;
  decidedAt?: Millis;
}

/** Path of a term override that names one person (`personId`): it stands for no relationship. */
export const PERSON_TERM_PATH = 'person';

/**
 * A family's or a user's own term for a kinship path, e.g. "Akka" for F.Z; or, with `personId`,
 * what one user calls that one person, however they are related.
 */
export interface TermOverride {
  id: Id;
  /** A personal scope is fixed at creation and names its author (see `AUTHORSHIP_FIELDS`). */
  scope: 'family' | { userId: UserId };
  /**
   * Only this person, not everyone related in the same way; personal scope only, fixed at
   * creation. A loose reference: the word stays when the person is deleted (and is there again
   * when they are restored), and moves along when they are merged into someone else.
   */
  personId?: Id;
  /** Kinship path key as produced by @ft/kinship, e.g. "F.eB.W" (`PERSON_TERM_PATH` with `personId`). */
  path: string;
  /** Pack variant, e.g. "india/mr". */
  variant: string;
  term: string;
  deletedAt?: Millis;
}

// ───────────────────────────── Privacy ─────────────────────────────

/** Groups of fields that share one visibility setting. */
export type FieldGroup =
  | 'names'
  | 'dates' // birth/death and other event dates
  | 'places'
  | 'contact' // attributes with key "contact.*"
  | 'attributes' // normal-sensitivity attributes
  | 'special' // special-category attributes (religion, gotra-like clan fields, caste)
  | 'media'
  | 'notes'
  | 'relationships';

export const FIELD_GROUPS: readonly FieldGroup[] = [
  'names',
  'dates',
  'places',
  'contact',
  'attributes',
  'special',
  'media',
  'notes',
  'relationships',
] as const;

/**
 * Field groups an `Attribute.group` may name. 'media' (files, whose audience is set per item)
 * and 'relationships' (which governs whether links and unions exist) never describe a field value.
 */
export type AttributeGroup = Exclude<FieldGroup, 'media' | 'relationships'>;
export const ATTRIBUTE_GROUPS: readonly AttributeGroup[] = ['names', 'dates', 'places', 'contact', 'attributes', 'special', 'notes'] as const;

/**
 * Who may see something. Widest to narrowest: members ⊃ editors ⊃ admins.
 * 'self' = the member who claimed the node plus the claimants of its guardians (managedBy).
 *          If nobody has claimed the node or its guardians:
 *          - a node that was never claimed falls back to admins (stewards), so data about
 *            unclaimed relatives is never orphaned;
 *          - a *formerly claimed* node (its approved claim ended: revoked, the member removed or
 *            the account deleted; see `ClaimStatus`) admits nobody, admins included, so what the
 *            claimant kept to themselves stays private until a new claim on the node is approved
 *            (the new claimant is then 'self'). While the node has guardians with claimants,
 *            those claimants are its 'self', as for any node. The same holds for a ward whose
 *            guardian is formerly claimed (the guardian's claimant was the ward's 'self' too), so
 *            removing a member never hands their children's 'self' data to the admins.
 *          An audience judged for several people (a media item's people) falls back to admins
 *          only when none of them has a claimant (or claimed guardian) and none is formerly claimed.
 * `{ only }` = the claimants of the listed person nodes, plus everyone 'self' covers.
 * Owners and admins always see structure (that a person and their links exist) but not 'self' fields of claimed
 * (or formerly claimed) people.
 */
export type Audience = 'members' | 'editors' | 'admins' | 'self' | { only: Id[] };

export interface PrivacyDefaults {
  livingAdult: Record<FieldGroup, Audience>;
  minor: Record<FieldGroup, Audience>;
  deceased: Record<FieldGroup, Audience>;
}

// ───────────────────────────── Tree ─────────────────────────────

export interface TreeSettings {
  name: string;
  /** Enabled culture packs, e.g. ["india"]. */
  packs: string[];
  /** Default "<pack>/<variant>", e.g. "india/mr". Viewers may choose their own. */
  defaultVariant: string;
  /** Location used for tithi / lunar computations. */
  referenceLocation?: GeoLocation;
  privacy: PrivacyDefaults;
  /** Founding ancestors used for generation numbering. */
  founderIds?: Id[];
  /** Age below which a living person is treated as a minor (jurisdiction-dependent, default 18). */
  minorAge: number;
  createdAt: Millis;
}

/** Complete state of one tree. Records keyed by id (members keyed by userId). */
export interface TreeState {
  persons: Record<Id, Person>;
  names: Record<Id, Name>;
  parentLinks: Record<Id, ParentLink>;
  unions: Record<Id, Union>;
  ties: Record<Id, Tie>;
  events: Record<Id, LifeEvent>;
  attributes: Record<Id, Attribute>;
  places: Record<Id, Place>;
  media: Record<Id, MediaItem>;
  notes: Record<Id, Note>;
  termOverrides: Record<Id, TermOverride>;
  members: Record<UserId, Member>;
  claims: Record<Id, Claim>;
  suggestions: Record<Id, Suggestion>;
  settings: TreeSettings;
}

// ───────────────────────────── Operations ─────────────────────────────

/** Entities edited through the generic put/patch/delete/restore ops. */
export type EntityKind =
  | 'person'
  | 'name'
  | 'parentLink'
  | 'union'
  | 'tie'
  | 'event'
  | 'attribute'
  | 'place'
  | 'media'
  | 'note'
  | 'termOverride';

export interface EntityMap {
  person: Person;
  name: Name;
  parentLink: ParentLink;
  union: Union;
  tie: Tie;
  event: LifeEvent;
  attribute: Attribute;
  place: Place;
  media: MediaItem;
  note: Note;
  termOverride: TermOverride;
}

/** The payload of a change. */
export type OpBody =
  // generic entity ops
  | { [K in EntityKind]: { type: 'entity.put'; entity: K; value: EntityMap[K] } }[EntityKind]
  | {
      [K in EntityKind]: {
        type: 'entity.patch';
        entity: K;
        id: Id;
        /**
         * Shallow merge. Cannot change `id`, `deletedAt` (use delete/restore), `Person.claimedBy`
         * (use claims) or authorship (`AUTHORSHIP_FIELDS`, fixed when the record is created).
         */
        patch: Partial<Omit<EntityMap[K], 'id'>>;
        /** Optional keys to remove. */
        unset?: Array<Exclude<keyof EntityMap[K], 'id'> & string>;
      };
    }[EntityKind]
  | {
      type: 'entity.delete';
      entity: EntityKind;
      id: Id;
      /**
       * Soft-delete timestamp to record instead of the apply context's `now`.
       * Set by applyOp on the inverse of `entity.restore` so undo restores the original `deletedAt` exactly.
       */
      at?: Millis;
    }
  | { type: 'entity.restore'; entity: EntityKind; id: Id }
  /**
   * Server-to-client only: produced by `projectOp` for records that left the viewer's
   * projection (e.g. a tombstone a non-editor never keeps, or a place no visible event uses
   * any more). Removes the record outright (no tombstone), does nothing when it is missing,
   * fails with 'conflict' while another record still references it, and has no inverse.
   * `authorize` always denies it, so clients can never submit it.
   */
  | { type: 'entity.forget'; entity: EntityKind; id: Id }
  // structural ops
  | { type: 'siblings.reorder'; parentId: Id; childIds: Id[] }
  | {
      type: 'person.merge';
      keepId: Id;
      mergeId: Id;
    }
  | {
      /** Inverse of person.merge; carries the exact records to restore. Produced by applyOp, not by users. */
      type: 'person.unmerge';
      keepId: Id;
      mergeId: Id;
      restore: Partial<{ [K in EntityKind]: EntityMap[K][] }>;
      /** Governance records the merge re-pointed (claims on mergeId, the claimant's member record), verbatim. */
      claims?: Claim[];
      members?: Member[];
      /** Previous `settings.founderIds` when the merge replaced mergeId in it. */
      founderIds?: Id[];
    }
  // governance ops
  | {
      type: 'settings.patch';
      /** Shallow merge. An `undefined` value removes the key (same as listing it in `unset`). */
      patch: Partial<TreeSettings>;
      /** Optional keys to remove (only optional settings may be removed). */
      unset?: Array<keyof TreeSettings>;
    }
  | { type: 'member.put'; member: Member }
  | {
      type: 'member.patch';
      userId: UserId;
      patch: Partial<Omit<Member, 'userId'>>;
      /** Optional keys to remove. */
      unset?: Array<'personId' | 'displayName' | 'removedAt'>;
    }
  /**
   * Removes a member and releases their approved claims in the same step: each becomes
   * 'revoked' (decided by the actor, now) and `Person.claimedBy` / `Member.personId` are
   * cleared, so the node can be invited or claimed again while its 'self' data stays private
   * (formerly claimed, see `Audience`). The inverse restores the member, claims and persons exactly.
   */
  | { type: 'member.remove'; userId: UserId }
  | { type: 'claim.request'; claim: Claim }
  | { type: 'claim.decide'; id: Id; status: 'approved' | 'rejected' | 'revoked' }
  | { type: 'suggestion.create'; suggestion: Suggestion }
  | { type: 'suggestion.decide'; id: Id; status: 'approved' | 'rejected' | 'withdrawn'; comment?: string }
  /** Restores a governance record verbatim; produced by applyOp as an inverse. */
  | { type: 'governance.restore'; members?: Member[]; claims?: Claim[]; suggestions?: Suggestion[]; persons?: Person[] }
  /** Several bodies applied atomically (all or nothing). */
  | { type: 'batch'; ops: OpBody[] };

export type OpType = OpBody['type'];

/**
 * Authorship fields: who created a record. `authorize` requires a new record (entity.put) to
 * name its author, which is the actor or, for the ops of a suggestion being approved, the
 * suggestion's author; applyOp refuses to change them with entity.patch, whoever asks. Ops
 * applied by the server and stored inverses (verbatim restores) keep the recorded authors.
 * `Attribute.consent.grantedBy` follows the same rule whenever a consent is written (put or
 * patch): consent is only ever recorded in the writer's own name; removing it is allowed.
 * A personal `TermOverride.scope.userId` is its owner the same way: an override is created
 * personal only for its author, and applyOp never changes a personal scope (nor makes a family
 * override personal).
 */
export const AUTHORSHIP_FIELDS: Readonly<Partial<Record<EntityKind, readonly string[]>>> = {
  person: ['createdBy'],
  media: ['uploadedBy'],
  note: ['authorUserId'],
};

/** A change as authored: body plus identity and causality metadata. */
export type Op = OpBody & {
  /** Globally unique, client-generated (UUID). Used for idempotency. */
  opId: string;
  actor: UserId;
  /** Hybrid logical clock timestamp (see hlc.ts); lexicographically sortable. */
  hlc: string;
};

/** An op as stored by the server, with its position in the tree's log. */
export type SeqOp = Op & { seq: number };

export type OpErrorCode =
  | 'not-found'
  | 'deleted'
  | 'already-exists'
  | 'invalid'
  | 'cycle'
  | 'too-many-birth-parents'
  | 'duplicate-link'
  | 'self-link'
  | 'forbidden'
  | 'conflict';

export class OpError extends Error {
  constructor(
    public readonly code: OpErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OpError';
  }
}

export interface ApplyResult {
  state: TreeState;
  /** Bodies that undo this op when applied to the resulting state, in order. */
  inverse: OpBody[];
}

/** Result of a permission check. 'suggest' = must go through the review queue. */
export type AuthDecision = { kind: 'allow' } | { kind: 'suggest' } | { kind: 'deny'; reason: string };

// ───────────────────────────── Graph queries ─────────────────────────────

export type RelativeAge = 'elder' | 'younger' | 'same' | 'unknown';

/** One raw step in a relationship path between two people. */
export interface GraphStep {
  /** Direction of travel from the previous person. */
  kind: 'parent' | 'child' | 'spouse';
  /** The person reached by this step. */
  personId: Id;
  /** For parent/child steps: the link kind. */
  linkKind?: ParentLinkKind;
  /** For spouse steps: the union id. */
  unionId?: Id;
}

export interface GraphPath {
  from: Id;
  to: Id;
  steps: GraphStep[];
}

export interface SiblingInfo {
  personId: Id;
  /**
   * 'full' when both birth parents are shared, or when exactly one is shared and neither has
   * a second birth parent recorded (two brothers with only their father entered are not
   * provably half-siblings); 'half' when exactly one birth parent is shared and a different
   * second birth parent is recorded for at least one of them (the rule of @ft/kinship's
   * isHalfSibling); 'step'/'adoptive' when only through such links.
   */
  relation: 'full' | 'half' | 'step' | 'adoptive' | 'other';
  /** Age of the sibling relative to the subject. */
  relativeAge: RelativeAge;
}
