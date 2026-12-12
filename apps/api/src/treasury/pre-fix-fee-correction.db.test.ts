import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../test/context';
import { LedgerService } from '../ledger/ledger.service';
import { existingReferences } from './pre-fix-fee-correction';

let t: TestContext;

beforeAll(async () => { t = await createTestContext(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

async function request(initiatedBy: string, reference: string, status: 'pending' | 'approved' | 'declined', decidedBy?: string) {
  await t.db.insertInto('approval_request').values({
    type: 'adjustment',
    subject: JSON.stringify({ postings: [], justification: 'test', discrepancy_id: null, reference }),
    summary: 'Adjustment of 8',
    amount: 8,
    initiated_by: initiatedBy,
    justification: 'test',
    status,
    decided_by: status === 'pending' ? null : decidedBy ?? null,
    decided_at: status === 'pending' ? null : new Date(),
  }).execute();
}

describe('existingReferences', () => {
  it('counts posted adjustments and pending or approved requests under the prefix, and frees declined ones', async () => {
    const initiator = await t.admin();
    const approver = await t.admin();
    const ledger = t.app.get(LedgerService);
    await t.db.transaction().execute(async (tx) => {
      const fee = await ledger.getOrCreateAccount(tx, { type: 'fee_expense', currency: 'XAF' });
      const capital = await ledger.getOrCreateAccount(tx, { type: 'business_capital', currency: 'XAF' });
      await ledger.postAdjustment(tx, { postings: [{ accountId: fee, side: 'credit', amount: 8 }, { accountId: capital, side: 'debit', amount: 8 }], authorId: initiator.id, justification: 'test', reference: 'float-fix-2026-12:P1' });
    });
    await request(initiator.id, 'float-fix-2026-12:P2', 'pending');
    await request(initiator.id, 'float-fix-2026-12:P3', 'approved', approver.id);
    await request(initiator.id, 'float-fix-2026-12:P4', 'declined', approver.id);
    await request(initiator.id, 'another-fix:P5', 'pending');

    const refs = await existingReferences(t.db, 'float-fix-2026-12');
    expect([...refs].sort()).toEqual(['float-fix-2026-12:P1', 'float-fix-2026-12:P2', 'float-fix-2026-12:P3']);
  });
});
