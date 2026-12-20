/**
 * Live sync over real WebSockets: @ft/sync SyncClients (WebSocketTransport)
 * through the Worker to the TreeDO, and the handshake's security rules
 * (authentication, cross-site WebSocket hijacking, probing). Fictional data.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OpBody } from '@ft/core';
import { API_ERROR_STATUS, SYNC_PROTOCOL, syncProtocols } from '@ft/api-contract';
import { jsonEqual } from '@ft/sync/testing';
import { EVIL_ORIGIN, call, signIn } from './helpers';
import {
  RawSocket,
  WAIT,
  addMember,
  createTree,
  engineOf,
  headSeq,
  liveClient,
  projectedFor,
  rawOp,
  settled,
  upgrade,
} from './tree-helpers';

const person = (id: string, by: string): OpBody => ({ type: 'entity.put', entity: 'person', value: { id, sex: 'unknown', living: 'living', createdBy: by, createdAt: Date.now() } });
const name = (id: string, personId: string, given: string): OpBody => ({
  type: 'entity.put',
  entity: 'name',
  value: { id, personId, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: given }], primary: true },
});

async function errorOf(res: Response): Promise<{ status: number; code: string }> {
  const body = (await res.json()) as { error: { code: string } };
  return { status: res.status, code: body.error.code };
}

describe('live sync', () => {
  it('two signed-in users edit live and converge; a third joins late and catches up', async () => {
    const owner = await signIn();
    const editor = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, editor, 'editor');
    await addMember(id, viewer, 'viewer');

    const a = await liveClient(id, owner);
    const b = await liveClient(id, editor, { as: 'native' });
    await settled(a);
    await settled(b);
    expect(a.client.role).toBe('owner');
    expect(b.client.role).toBe('editor');

    a.client.submit(person('p-ravi', owner.user.id));
    a.client.submit(name('n-ravi', 'p-ravi', 'Ravi'));
    b.client.submit(person('p-asha', editor.user.id));
    b.client.submit(name('n-asha', 'p-asha', 'Asha'));
    // Concurrent edits of the same record: the server's order decides.
    a.client.submit({ type: 'entity.patch', entity: 'person', id: 'p-ravi', patch: { sex: 'male' } });
    const head = 7; // 2 members + 5 ops
    await vi.waitFor(async () => expect(await headSeq(id)).toBe(head), WAIT);
    await settled(a, head);
    await settled(b, head);
    expect(jsonEqual(a.client.confirmed, await projectedFor(id, owner.user.id))).toBe(true);
    expect(jsonEqual(b.client.confirmed, await projectedFor(id, editor.user.id))).toBe(true);
    expect(Object.keys(b.client.state.persons).sort()).toEqual(['p-asha', 'p-ravi']);

    const c = await liveClient(id, viewer);
    await settled(c, head);
    expect(c.client.role).toBe('viewer');
    expect(jsonEqual(c.client.confirmed, await projectedFor(id, viewer.user.id))).toBe(true);
    // A viewer's edit of someone else is refused, and the others never see it.
    const events: string[] = [];
    c.client.subscribe((e) => {
      if (e.type === 'rejected') events.push(e.code);
    });
    c.client.submit({ type: 'entity.patch', entity: 'person', id: 'p-asha', patch: { sex: 'female' } });
    await vi.waitFor(() => expect(events).toEqual(['forbidden']), WAIT);
    expect(await headSeq(id)).toBe(head);

    for (const x of [a, b, c]) x.stop();
    expect(await engineOf(id, (e) => e.internalErrors)).toEqual([]);
  });

  it('the actor of every op is the authenticated user, whatever the op says', async () => {
    const owner = await signIn();
    const editor = await signIn();
    const id = await createTree(owner);
    await addMember(id, editor, 'editor');
    const sock = await RawSocket.open(id, editor);
    await sock.hello();
    const opId = crypto.randomUUID();
    sock.send({ t: 'ops', ops: [rawOp(person('p-x', owner.user.id), owner.user.id, opId)] });
    const reply = await sock.next((m) => (m.t === 'reject' || m.t === 'ack') && m.opId === opId);
    expect(reply).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(await engineOf(id, (e) => e.state.persons['p-x'])).toBeUndefined();
    sock.close();
  });
});

describe('sync handshake', () => {
  it('selects the plain subprotocol and never echoes the bearer token', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const native = await upgrade(id, owner, { as: 'native' });
    expect(native.status).toBe(101);
    expect(native.headers.get('Sec-WebSocket-Protocol')).toBe(SYNC_PROTOCOL);
    native.webSocket?.accept();
    native.webSocket?.close();
    const web = await upgrade(id, owner, { as: 'web' });
    expect(web.status).toBe(101);
    expect(web.headers.get('Sec-WebSocket-Protocol')).toBe(SYNC_PROTOCOL);
    web.webSocket?.accept();
    web.webSocket?.close();
    // A browser that offers no subprotocol gets none.
    const bare = await upgrade(id, owner, { as: 'web', protocols: null });
    expect(bare.status).toBe(101);
    expect(bare.headers.get('Sec-WebSocket-Protocol')).toBeNull();
    bare.webSocket?.accept();
    bare.webSocket?.close();
  });

  it('authenticates natives by the bearer subprotocol and identifies them in welcome', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const sock = await RawSocket.open(id, owner, { as: 'native' });
    const { welcome } = await sock.hello();
    expect(welcome).toMatchObject({ userId: owner.user.id, role: 'owner', seq: 0 });
    sock.close();
  });

  it('refuses unauthenticated handshakes, and never reads a token from the URL', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    expect(await errorOf(await upgrade(id, null))).toEqual({ status: 401, code: 'unauthorized' });
    expect(await errorOf(await upgrade(id, null, { query: `?token=${owner.token}&access_token=${owner.token}` }))).toEqual({ status: 401, code: 'unauthorized' });
    expect(await errorOf(await upgrade(id, null, { protocols: syncProtocols('x'.repeat(43)) }))).toEqual({ status: 401, code: 'unauthorized' });
    const badCookie = await upgrade(id, null, { headers: { Cookie: '__Host-ft_session=' + 'y'.repeat(43), Origin: 'http://localhost:5173' } });
    expect(await errorOf(badCookie)).toEqual({ status: 401, code: 'unauthorized' });
  });

  it('refuses cross-site handshakes (WebSocket hijacking) and cookie handshakes without Origin', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    expect(await errorOf(await upgrade(id, owner, { as: 'web', origin: EVIL_ORIGIN }))).toEqual({ status: 403, code: 'forbidden' });
    expect(await errorOf(await upgrade(id, owner, { as: 'web', origin: null }))).toEqual({ status: 403, code: 'forbidden' });
    expect(await errorOf(await upgrade(id, owner, { as: 'native', origin: EVIL_ORIGIN }))).toEqual({ status: 403, code: 'forbidden' });
    // The Worker's own origin is trusted, like for REST.
    const self = await upgrade(id, owner, { as: 'web', origin: 'http://localhost:8787' });
    expect(self.status).toBe(101);
    self.webSocket?.accept();
    self.webSocket?.close();
  });

  it('refuses malformed handshakes', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    // A bearer subprotocol needs the plain one beside it.
    expect(await errorOf(await upgrade(id, owner, { as: 'native', protocols: [`ft.bearer.${owner.token}`] }))).toEqual({ status: 400, code: 'bad-request' });
    // Not a WebSocket upgrade.
    const plain = await upgrade(id, owner, { headers: { Upgrade: '' } });
    expect(await errorOf(plain)).toEqual({ status: 400, code: 'bad-request' });
  });

  it('answers not-found alike for a missing tree, a non-member and a deleted tree', async () => {
    const owner = await signIn();
    const outsider = await signIn();
    const id = await createTree(owner);
    const missing = await upgrade(crypto.randomUUID(), outsider);
    const probe = await upgrade(id, outsider);
    const a = await missing.text();
    const b = await probe.text();
    expect(missing.status).toBe(API_ERROR_STATUS['not-found']);
    expect(probe.status).toBe(404);
    expect(b).toBe(a);
    (await call('deleteTree', { auth: owner.web, params: { id } })).ok();
    expect(await errorOf(await upgrade(id, owner))).toEqual({ status: 404, code: 'not-found' });
  });

  it('ignores an internal identity header sent by a client', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const outsider = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    for (const header of ['X-FT-Internal-User', 'x-ft-internal-user']) {
      const probe = await upgrade(id, outsider, { headers: { [header]: owner.user.id } });
      expect(await errorOf(probe)).toEqual({ status: 404, code: 'not-found' });
      const sock = await RawSocket.open(id, viewer, { headers: { [header]: owner.user.id } });
      const { welcome } = await sock.hello();
      expect(welcome).toMatchObject({ userId: viewer.user.id, role: 'viewer' });
      sock.close();
    }
  });

  it('limits concurrent sockets per user', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const socks: RawSocket[] = [];
    for (let i = 0; i < 16; i++) socks.push(await RawSocket.open(id, owner));
    expect(await errorOf(await upgrade(id, owner))).toEqual({ status: 429, code: 'rate-limited' });
    socks.pop()?.close();
    await vi.waitFor(async () => {
      const res = await upgrade(id, owner);
      expect(res.status).toBe(101);
      res.webSocket?.accept();
      res.webSocket?.close();
    }, WAIT);
    for (const s of socks) s.close();
  });

  it('answers keep-alive pings', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const sock = await RawSocket.open(id, owner);
    sock.ws.send('{"t":"ping"}');
    expect(await sock.next()).toEqual({ t: 'pong' });
    sock.close();
  });

  it('closes a member removed while connected', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    const sock = await RawSocket.open(id, viewer);
    await sock.hello();
    const admin = await RawSocket.open(id, owner);
    await admin.hello();
    const opId = crypto.randomUUID();
    admin.send({ t: 'ops', ops: [rawOp({ type: 'member.remove', userId: viewer.user.id }, owner.user.id, opId)] });
    expect(await admin.next((m) => m.t === 'ack' || m.t === 'reject')).toMatchObject({ t: 'ack' });
    expect(await sock.next((m) => m.t === 'error')).toMatchObject({ code: 'forbidden' });
    expect((await sock.waitClosed()).code).toBe(4403);
    expect(await errorOf(await upgrade(id, viewer))).toEqual({ status: 404, code: 'not-found' });
    admin.close();
  });
});
