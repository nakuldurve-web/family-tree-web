/**
 * Hybrid logical clock timestamps as sortable strings:
 *   "<physical ms, base36, 11 chars>:<counter, base36, 4 chars>:<nodeId>"
 * Fixed-width fields make plain string comparison equal to (time, counter, node) order.
 */
import type { Millis } from './model';

const TIME_WIDTH = 11;
const COUNTER_WIDTH = 4;
const MAX_COUNTER = 36 ** COUNTER_WIDTH - 1;
const MAX_TIME = 36 ** TIME_WIDTH - 1;

export interface HlcParts {
  time: number;
  counter: number;
  node: string;
}

export function formatHlc(p: HlcParts): string {
  return `${p.time.toString(36).padStart(TIME_WIDTH, '0')}:${p.counter.toString(36).padStart(COUNTER_WIDTH, '0')}:${p.node}`;
}

const FIELD = /^[0-9a-z]+$/;

export function parseHlc(s: string): HlcParts {
  if (typeof s !== 'string') throw new RangeError('HLC must be a string');
  const i = s.indexOf(':');
  const j = i < 0 ? -1 : s.indexOf(':', i + 1);
  if (i !== TIME_WIDTH || j !== TIME_WIDTH + 1 + COUNTER_WIDTH) throw new RangeError(`malformed HLC "${s}"`);
  const t = s.slice(0, i);
  const c = s.slice(i + 1, j);
  if (!FIELD.test(t) || !FIELD.test(c)) throw new RangeError(`malformed HLC "${s}"`);
  return { time: parseInt(t, 36), counter: parseInt(c, 36), node: s.slice(j + 1) };
}

function physical(nowMs: Millis): number {
  if (!Number.isFinite(nowMs) || nowMs < 0) return 0;
  return Math.min(Math.floor(nowMs), MAX_TIME);
}

function checkNode(nodeId: string): void {
  if (typeof nodeId !== 'string' || nodeId.length === 0) throw new RangeError('HLC nodeId must be a non-empty string');
}

/** Counter overflow borrows from the physical part so ordering is preserved. */
function normalise(time: number, counter: number, node: string): string {
  if (counter > MAX_COUNTER) return formatHlc({ time: time + 1, counter: 0, node });
  return formatHlc({ time, counter, node });
}

/** Timestamp for a local event or send. */
export function hlcTick(prev: string | null, nodeId: string, nowMs: Millis): string {
  checkNode(nodeId);
  const pt = physical(nowMs);
  if (prev === null) return formatHlc({ time: pt, counter: 0, node: nodeId });
  const p = parseHlc(prev);
  if (pt > p.time) return formatHlc({ time: pt, counter: 0, node: nodeId });
  return normalise(p.time, p.counter + 1, nodeId);
}

/** Timestamp after receiving `remote`; greater than both the local clock and the remote one. */
export function hlcReceive(local: string | null, remote: string, nodeId: string, nowMs: Millis): string {
  checkNode(nodeId);
  const pt = physical(nowMs);
  const r = parseHlc(remote);
  const l = local === null ? null : parseHlc(local);
  const lt = l ? l.time : -1;
  const time = Math.max(lt, r.time, pt);
  let counter: number;
  if (l && time === lt && time === r.time) counter = Math.max(l.counter, r.counter) + 1;
  else if (l && time === lt) counter = l.counter + 1;
  else if (time === r.time) counter = r.counter + 1;
  else counter = 0;
  return normalise(time, counter, nodeId);
}

export function compareHlc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
