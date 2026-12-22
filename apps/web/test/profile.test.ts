/**
 * What people bring from their own account: their name for the "add yourself"
 * form, their email on their own card (who may add it, who sees it), and the
 * Google picture's in-memory cache. Fictional people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyOp, authorize, emptyTree, projectState, validateState, type OpBody, type Role, type TreeState } from '@ft/core';
import { ClientOpBodySchema, DEFAULT_DISPLAY_NAME } from '@ft/api-contract';
import { addSelfOp } from '../src/domain/ops';
import { addEmailOp, contactAudienceOf, emailOnCard, emailsOf, mailtoHref, nameFromAccount, removeAttributeOp } from '../src/domain/profile';
import { emptyPerson } from '../src/tree/PersonForm';

const OWNER = 'u-owner';
const NOW = Date.UTC(2026, 11, 1);
const DAY = { year: 2026, month: 12, day: 1 };
const EMAIL = 'Asha.Fictional@example.com';

function apply(state: TreeState, body: OpBody, actor: string): TreeState {
  const parsed = ClientOpBodySchema.safeParse(body);
  expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  return applyOp(state, body, { actor, now: NOW }).state;
}

/** A tree whose viewer "u-asha" has claimed their own card "p-asha". */
function tree(): TreeState {
  const s = emptyTree({ name: 'Fictional' }, OWNER, NOW, 'Owner');
  const member = (userId: string, role: Role) => ({ ...s.members[OWNER]!, userId, role, displayName: userId });
  s.members = { ...s.members, 'u-asha': { ...member('u-asha', 'viewer'), personId: 'p-asha' }, 'u-ed': member('u-ed', 'editor') };
  const person = (id: string, claimedBy?: string) => ({ id, sex: 'unknown' as const, living: 'living' as const, createdBy: OWNER, createdAt: NOW, ...(claimedBy ? { claimedBy } : {}) });
  s.persons = { 'p-asha': person('p-asha', 'u-asha'), 'p-other': person('p-other') };
  s.claims = { c1: { id: 'c1', userId: 'u-asha', personId: 'p-asha', status: 'approved', requestedAt: NOW, decidedBy: OWNER, decidedAt: NOW } };
  return s;
}

describe('name from the account', () => {
  it('fills given name(s) and surname, and nothing for the placeholder name', () => {
    expect(nameFromAccount('Asha Joshi')).toEqual({ given: 'Asha', surname: 'Joshi' });
    expect(nameFromAccount(' Asha  Suresh Joshi ')).toEqual({ given: 'Asha Suresh', surname: 'Joshi' });
    expect(nameFromAccount('Asha')).toEqual({ given: 'Asha', surname: '' });
    expect(nameFromAccount('आशा जोशी')).toEqual({ given: 'आशा', surname: 'जोशी' });
    expect(nameFromAccount(DEFAULT_DISPLAY_NAME)).toEqual({ given: '', surname: '' });
    expect(nameFromAccount('')).toEqual({ given: '', surname: '' });
  });

  it('is a starting point the form can submit as it is', () => {
    const s = emptyTree({ name: 'Fictional' }, OWNER, NOW, 'Owner');
    const r = addSelfOp({ state: s, userId: OWNER, now: NOW }, { ...emptyPerson(), ...nameFromAccount('Asha Joshi') }, 'owner');
    const after = apply(s, r.op, OWNER);
    expect(Object.values(after.names).map((n) => n.parts.map((p) => p.value).join(' '))).toEqual(['Asha Joshi']);
  });
});

describe('email on one’s own card', () => {
  it('anyone may add theirs to their own card only; the person and admins see it, editors do not', () => {
    const s = tree();
    const body = addEmailOp({ state: s, userId: 'u-asha', now: NOW }, 'p-asha', EMAIL)!;
    expect(authorize(s, 'u-asha', body, DAY as never)).toMatchObject({ kind: 'allow' });
    const elsewhere = addEmailOp({ state: s, userId: 'u-asha', now: NOW }, 'p-other', EMAIL)!;
    expect(authorize(s, 'u-asha', elsewhere, DAY as never).kind).not.toBe('allow');

    const after = apply(s, body, 'u-asha');
    expect(validateState(after)).toEqual([]);
    expect(contactAudienceOf(after, 'p-asha', new Date(NOW))).toBe('admins');
    const seenBy = (user: string) => emailsOf(projectState(after, user, DAY), 'p-asha').map((a) => a.value);
    expect(seenBy('u-asha')).toEqual([EMAIL]);
    expect(seenBy(OWNER)).toEqual([EMAIL]);
    expect(seenBy('u-ed')).toEqual([]);
  });

  it('is not added twice, and can be taken off again', () => {
    const s = tree();
    const ctx = { state: s, userId: 'u-asha', now: NOW, newId: () => 'a1' };
    const after = apply(s, addEmailOp(ctx, 'p-asha', EMAIL)!, 'u-asha');
    expect(addEmailOp({ ...ctx, state: after }, 'p-asha', EMAIL.toLowerCase())).toBeNull();
    expect(emailOnCard(after, 'p-asha', EMAIL.toLowerCase())?.id).toBe('a1');
    expect(emailOnCard(after, 'p-asha', 'other@example.com')).toBeNull();
    const gone = apply(after, removeAttributeOp('a1'), 'u-asha');
    expect(emailsOf(gone, 'p-asha')).toEqual([]);
  });

  it('says who sees it when the person or the tree changed the setting', () => {
    const s = tree();
    s.persons['p-asha'] = { ...s.persons['p-asha']!, privacy: { contact: 'members' } };
    expect(contactAudienceOf(s, 'p-asha', new Date(NOW))).toBe('members');
    s.persons['p-asha'] = { ...s.persons['p-asha']!, privacy: { contact: { only: ['p-other'] } } };
    expect(contactAudienceOf(s, 'p-asha', new Date(NOW))).toBe('custom');
  });

  it('links only what is plainly one address', () => {
    expect(mailtoHref(' asha@example.com ')).toBe('mailto:asha@example.com');
    expect(mailtoHref('asha+tree@example.com')).toBe('mailto:asha%2Btree@example.com');
    for (const bad of ['asha', 'a@b', 'a@example.com?bcc=x@example.com', 'a@example.com,b@example.com', 'javascript:alert(1)', '']) expect(mailtoHref(bad), bad).toBeNull();
  });
});

describe('the Google picture', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is fetched once per user, tried again after a failure, and dropped at sign-out', async () => {
    const { loadGooglePhoto, clearGooglePhoto } = await import('../src/media/googlePhoto');
    const ok = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    fetchMock.mockImplementation(async () => ok());
    expect((await loadGooglePhoto('u1')).size).toBe(3);
    await loadGooglePhoto('u1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/me/google-photo');
    await loadGooglePhoto('u2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    clearGooglePhoto();
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 503 }));
    expect((await loadGooglePhoto('u2')).size).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
