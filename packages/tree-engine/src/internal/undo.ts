import { activeMember, authorize, type AuthDecision, type OpBody, type TreeState, type UserId } from '@ft/core';
import type { Today } from '../types';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The leaves of a body, through batches (depth-first, in order). */
function leaves(body: OpBody, out: OpBody[] = [], depth = 0): OpBody[] {
  if (depth > 64) return out;
  if (body.type === 'batch' && Array.isArray(body.ops)) for (const b of body.ops) leaves(b, out, depth + 1);
  else out.push(body);
  return out;
}

/** governance.restore carrying only suggestions: the inverse of a suggestion decision. */
function restoresOnlySuggestions(b: OpBody): boolean {
  if (b.type !== 'governance.restore') return false;
  const r = b as unknown as Record<string, unknown>;
  return r.members === undefined && r.claims === undefined && r.persons === undefined && Array.isArray(r.suggestions);
}

/**
 * May `requester` apply this stored inverse now? Core's authorize decides, leaf
 * by leaf against the current state, with one difference: a governance.restore
 * that only restores suggestions (the inverse of a suggestion decision) came from
 * the engine's own applyOp, so for an editor (who can only undo their own ops) it
 * is trusted for what they could do in the first place; clients sending the same
 * body still go through authorize, which reserves governance.restore for admins.
 *
 * person.unmerge is not trusted: authorize already lets an editor undo their own
 * merge, and refuses exactly when the two people became protected from them since
 * (claimed, or guarded by someone else's claimed person), which an undo must not
 * bypass. Admins and owners are judged by authorize as usual, so even a stored
 * inverse never touches the owner's member record unless the owner asks. A
 * 'suggest' verdict counts as a refusal: an undo is never turned into a suggestion.
 *
 * `ownOp` (the requester applied the op being undone) makes authorize judge each leaf as a stored
 * inverse (AuthorizeOptions.storedInverse): an editor may then take back the records hidden from
 * them that their own deletion of a person removed. It is never set for someone else's op, and
 * clients sending the same bodies are judged without it.
 */
export function authorizeUndo(state: TreeState, requester: UserId, inverse: OpBody, today: Today, ownOp: boolean): AuthDecision {
  const member = activeMember(state, requester);
  if (!member) return { kind: 'deny', reason: 'not a member of this tree' };
  for (const leaf of leaves(inverse)) {
    if (!isObj(leaf)) return { kind: 'deny', reason: 'malformed inverse' };
    const trusted = member.role === 'editor' && restoresOnlySuggestions(leaf);
    if (trusted) continue;
    // Every leaf comes from the log (fromLog: governance.restore is accepted only then).
    const d = authorize(state, requester, leaf, today, { fromLog: true, storedInverse: ownOp });
    if (d.kind === 'deny') return d;
    if (d.kind === 'suggest') return { kind: 'deny', reason: 'this undo would need review, and an undo is never turned into a suggestion' };
  }
  return { kind: 'allow' };
}
