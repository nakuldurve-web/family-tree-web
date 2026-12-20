/**
 * Billing (phase 4 brings the payment providers). checkout is for the owner
 * only; until a provider is configured it answers 'unavailable' ("payments
 * are not configured"), and a tree already on the family plan gets
 * 'conflict'. When a payment succeeds, the provider's webhook will call the
 * TreeDO's setPlan RPC, which switches the tree's plan (and the directory's
 * copy) and refreshes the limits its policy enforces.
 */
import { ApiError } from './http/errors';
import type { ApiRouter } from './http/router';
import { requireListedTree, treeNotFound, treeStub } from './trees';

export function registerBillingRoutes(api: ApiRouter): void {
  api.on('checkout', async ({ env, auth, params }) => {
    await requireListedTree(env.DB, params.id);
    const summary = await treeStub(env, params.id).summary(auth.user.id);
    if (!summary) throw treeNotFound();
    if (summary.role !== 'owner') throw new ApiError('forbidden', 'only the owner can change the plan');
    if (summary.plan === 'family') throw new ApiError('conflict', 'this tree is already on the family plan');
    throw new ApiError('unavailable', 'payments are not configured yet; plans cannot be bought online for now');
  });
}
