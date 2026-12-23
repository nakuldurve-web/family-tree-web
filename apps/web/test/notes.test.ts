import { describe, expect, it } from 'vitest';
import { applyOp, authorize, emptyTree, type Note, type OpBody, type TreeState } from '@ft/core';
import { albumsOf } from '../src/domain/albums';
import { cleanLink, noteInputOf, saveNoteOp } from '../src/domain/notes';
import { viewAs } from '../src/domain/viewAs';

const NOW = Date.UTC(2026, 11, 1);
const TODAY = { year: 2026, month: 12, day: 1 };
const LINK = 'https://drive.google.com/drive/folders/abc_DEF-1';

function tree(): TreeState {
  let s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }, 'owner', NOW, 'Asha');
  for (const [userId, role] of [['ed', 'editor'], ['vi', 'viewer']] as const) s = applyOp(s, { type: 'member.put', member: { userId, role, joinedAt: NOW } }, { actor: 'owner', now: NOW }).state;
  return s;
}
const run = (s: TreeState, actor: string, op: OpBody | null): TreeState => {
  expect(op).not.toBeNull();
  expect(authorize(s, actor, op!, TODAY)).toMatchObject({ kind: 'allow' });
  return applyOp(s, op!, { actor, now: NOW }).state;
};
const note = (body: string): Note => ({ id: 'n', body, authorUserId: 'owner', createdAt: NOW });

describe('family notes', () => {
  it('splits a note into its name and link, and keeps other notes whole', () => {
    expect(noteInputOf(note(`Photo album\nWedding 1998\n${LINK}`))).toEqual({ text: 'Wedding 1998', link: LINK, audience: 'members' });
    expect(noteInputOf(note(LINK))).toMatchObject({ text: '', link: LINK });
    for (const body of ['Only words', `See ${LINK} for more`, `${LINK}\n${LINK}`]) expect(noteInputOf(note(body))).toMatchObject({ text: body, link: '' });
  });

  it('takes web addresses only', () => {
    expect(cleanLink(` ${LINK} `)).toBe(LINK);
    expect(cleanLink('drive.google.com/drive/folders/abc')).toBe('https://drive.google.com/drive/folders/abc');
    for (const bad of ['', 'wedding', 'javascript:alert(1)', 'https://a.example/x y', 'data:text/html,x']) expect(cleanLink(bad)).toBeNull();
  });

  it('adds, edits and hides a link; an editor may change another’s', () => {
    let s = tree();
    const ctx = (userId: string) => ({ state: s, userId, now: NOW, newId: () => 'n1' });
    s = run(s, 'owner', saveNoteOp(ctx('owner'), { text: 'Wedding', link: LINK, audience: 'members' }, null));
    expect(albumsOf(s)).toMatchObject([{ title: 'Wedding', href: LINK }]);
    const now = () => noteInputOf(s.notes.n1!);
    expect(saveNoteOp(ctx('ed'), now(), s.notes.n1!)).toBeNull();
    expect(saveNoteOp(ctx('ed'), { text: ' ', link: '', audience: 'members' }, s.notes.n1!)).toBeNull();
    s = run(s, 'ed', saveNoteOp(ctx('ed'), { ...now(), text: 'Wedding 1998' }, s.notes.n1!));
    expect(s.notes.n1).toMatchObject({ body: `Wedding 1998\n${LINK}`, authorUserId: 'owner' });
    s = run(s, 'owner', saveNoteOp(ctx('owner'), { ...now(), audience: 'admins' }, s.notes.n1!));
    s.persons.p = { id: 'p', sex: 'female', living: 'living', createdBy: 'owner', createdAt: NOW, claimedBy: 'vi' };
    expect(albumsOf(viewAs(s, 'p', TODAY).state)).toEqual([]);
    s = run(s, 'owner', saveNoteOp(ctx('owner'), { ...now(), audience: 'members' }, s.notes.n1!));
    expect(s.notes.n1?.audience).toBeUndefined();
    expect(albumsOf(viewAs(s, 'p', TODAY).state)).toHaveLength(1);
  });
});

describe('seeing the tree as someone else', () => {
  it('uses their membership, or a viewer’s when they have not joined', () => {
    const s = tree();
    for (const [id, claimedBy] of [['a', 'ed'], ['b', undefined]] as const) {
      s.persons[id] = { id, sex: 'female', living: 'living', createdBy: 'owner', createdAt: NOW, ...(claimedBy ? { claimedBy } : {}) };
      s.attributes[`mail-${id}`] = { id: `mail-${id}`, personId: id, key: 'contact.email', value: `${id}@example.com`, sensitivity: 'normal' };
    }
    const a = viewAs(s, 'a', TODAY);
    expect(a).toMatchObject({ joined: true, role: 'editor', userId: 'ed' });
    const b = viewAs(s, 'b', TODAY);
    expect(b).toMatchObject({ joined: false, role: 'viewer' });
    // Each sees her own address, never the other's.
    expect(Object.keys(a.state.attributes)).toEqual(['mail-a']);
    expect(Object.keys(b.state.attributes)).toEqual(['mail-b']);
    expect(s.persons.b?.claimedBy).toBeUndefined();
    expect(Object.keys(s.members)).toHaveLength(3);
  });
});
