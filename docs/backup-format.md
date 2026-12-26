# The backup file

⋮ → "Save a backup" (owner and admins) gives one ZIP file, made on the user's device
(`apps/web/src/backup/`). "Import a family file" in a new, empty tree reads it back.

```
<tree name> backup 2026-12-23.zip
├── README.txt                     what this is, in plain words
├── tree.json                      the family
└── photos/<person> <media id>.jpg every photo (the id at the end links it to tree.json)
```

`tree.json` is `{ "format": "ft-tree", "version": 1, "exportedAt": "…", "state": { … } }`,
the same as `GET /trees/:id/export`. `state` holds one list per kind of record, each keyed by id
(types: `packages/core/src/model.ts`):

| List | One entry is | Points to |
| --- | --- | --- |
| `persons` | a person: sex, living or not | |
| `names` | one name of a person, in `parts` (given, middle, surname, nickname); `kind` is `birth`, `married`, … | `personId` |
| `parentLinks` | one parent of one child; `siblingRank` is the order of the children | `childId`, `parentId`, `unionId` |
| `unions` | a couple | two `partners` |
| `events` | a birth, death, marriage, home …, with its date | `personId` or `unionId`, `placeId` |
| `places` | a town or address | |
| `attributes` | another detail, such as an email address | `personId` |
| `notes` | a note or album link; without `personId` it is the whole family's | `personId` |
| `ties` | a relation that is neither by birth nor marriage | two people |
| `media` | a photo: caption, whose profile photo it is | `personIds` |
| `termOverrides` | a word for a relationship, the family's or one member's own | |
| `members`, `claims`, `suggestions`, `settings` | who joined, and the tree's settings; not imported | |

The file holds what the person who saves it may see. Restored into a new tree: people, names, links,
events, places, details, notes, photos (with caption, order, profile photo and audience), the
family's words and the importer's own words. Not restored: members, invitations, claims,
suggestions, settings, deleted records and other members' own words. Photos only linked from
Google Drive are never in the file; their links are.

A zip that was unpacked and packed again still works (compressed, or inside a folder).
## The family spreadsheet

The same dialog saves the tree as a spreadsheet, and `/family-tree-template.xlsx` is the empty one a
new family fills in (made by `pnpm template` in `apps/web`). Both have the layout in
`packages/import-export/src/sheet/columns.ts` and are read by the same import:

- **People:** one row per person: number, names, male or female, father, mother, husband or wife,
  living, dates, towns, name before marriage, phone, email, notes, names in Marathi or Hindi. A
  relative is written as their number ("12" or "12 Asha Kulkarni") or as a name only one person has.
- **Couples:** wedding date and place, and whether they are married, divorced, separated or widowed.
- **Links and notes:** the whole family's.
- **How to fill in**, and in the template an **Example** (neither is read).

Anything the import cannot be sure of (a number nobody has, a name two people share, someone who
would be their own ancestor) stops it with a list of rows to correct. A name without a row becomes a
new person and is listed in the preview. Brothers and sisters are ordered by birth date when all have
one, otherwise by their rows, eldest first.

It is a copy for reading and starting, not the full backup: photos, other life events, second
spellings, notes only some may see, and choices about who may see a detail are not in it, and the
app says how many such details were left out.

The importer also reads `tree.json` alone (without photos), GEDCOM 5.5.1 and 7, and the old
family website's spreadsheet.
