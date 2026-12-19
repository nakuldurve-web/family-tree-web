/**
 * The reference server's fallback snapshots and its verifyProjection option, with a simulated
 * closure gap in core's projectOp (none is known now): a marked put projects to nothing, so the
 * viewer's copy would miss the record.
 */
import { describe, expect, it, vi } from 'vitest';
import type * as Core from '@ft/core';
import { formatHlc, type Op, type OpBody } from '@ft/core';
import { PROTOCOL_VERSION, type ServerMessage } from '@ft/api-contract';
import { ReferenceServer, type ReferenceServerOptions } from '../src/testing';
import { NOW, OWNER, TODAY, TREE, initialTree, putName, uuidGen } from './helpers';

vi.mock('@ft/core', async (importOriginal) => {
  const real = await importOriginal<typeof Core>();
  const projectOp: typeof real.projectOp = (body, after, viewer, today, before) =>
    body.type === 'entity.put' && body.value.id === 'n-gap' ? null : real.projectOp(body, after, viewer, today, before);
  return { ...real, projectOp };
});

const ids = uuidGen(0xfa11);
const op = (body: OpBody): Op => ({ ...body, opId: ids(), actor: OWNER, hlc: formatHlc({ time: NOW, counter: 0, node: 'n' }) }) as Op;

function owner(opts: ReferenceServerOptions = {}): { server: ReferenceServer; inbox: ServerMessage[] } {
  const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0xdef), ...opts });
  server.createTree(TREE, initialTree());
  const inbox: ServerMessage[] = [];
  const conn = server.connect(TREE, OWNER, (m) => inbox.push(structuredClone(m)));
  conn.receive({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'c-owner' });
  inbox.length = 0;
  conn.receive({ t: 'ops', ops: [op(putName('n-gap', 'p1', 'Nina'))] });
  return { server, inbox };
}

describe('reference server: simulated closure gap', () => {
  it('falls back to a snapshot when the projected op would not reproduce the projection', () => {
    const { server, inbox } = owner();
    expect(inbox[0]).toEqual({ t: 'snapshot', seq: 1, state: server.projectedState(TREE, OWNER) });
    expect(server.stats.snapshots.fallback).toBe(1);
  });

  it('without verification, sends the projected op as is', () => {
    const { server, inbox } = owner({ verifyProjection: false });
    expect(inbox[0]).toMatchObject({ t: 'ops', ops: [{ type: 'batch', ops: [], seq: 1 }] });
    expect(server.stats.snapshots.fallback).toBe(0);
  });
});
