import { describe, expect, it } from 'vitest';
import { correctionReference, planCorrections, type CorrectionCandidate } from './pre-fix-fee-correction';

const FLOAT = 'float-account';
const FEE = 'fee-expense-account';
const PREFIX = 'float-fix-2026-12';

function payout(reference: string, floatCredit: number, amountSent: number): CorrectionCandidate {
  return { transactionId: `txn-${reference}`, payoutReference: reference, settledAt: new Date('2026-10-01T10:00:00Z'), floatCredit, amountSent };
}

function plan(candidates: CorrectionCandidate[], expectedTotal: number, existing: string[] = []) {
  return planCorrections({ candidates, prefix: PREFIX, floatAccountId: FLOAT, feeExpenseAccountId: FEE, existingReferences: new Set(existing), expectedTotal });
}

describe('planCorrections', () => {
  it('corrects each pre-fix payout by the float credit booked less the amount sent', () => {
    // Three payouts of 520 sent in full: the ledger booked 528 leaving the float, the provider took 8 out of the 520.
    const p = plan([payout('P1', 528, 520), payout('P2', 528, 520), payout('P3', 528, 520)], 24);
    expect(p.corrections.map((c) => c.amount)).toEqual([8, 8, 8]);
    expect(p.total).toBe(24);
    expect(p.matchesExpected).toBe(true);
  });

  it('debits the float and credits fee expense, balanced, under the prefixed payout reference', () => {
    const [c] = plan([payout('P1', 528, 520)], 8).corrections;
    expect(c).toEqual({
      transactionId: 'txn-P1',
      payoutReference: 'P1',
      reference: correctionReference(PREFIX, 'P1'),
      amount: 8,
      postings: [
        { accountId: FLOAT, side: 'debit', amount: 8 },
        { accountId: FEE, side: 'credit', amount: 8 },
      ],
    });
    expect(c!.reference).toBe('float-fix-2026-12:P1');
  });

  it('measures against the amount sent, so a fee borne by the recipient is left alone', () => {
    // The recipient bore 5 of the fee: the float was credited 523 for 520 sent, so only 3 is over-booked.
    expect(plan([payout('P1', 523, 520)], 3).corrections[0]!.amount).toBe(3);
  });

  it('skips payouts whose float credit does not exceed what was sent', () => {
    const p = plan([payout('P1', 520, 520), payout('P2', 512, 520)], 0);
    expect(p.corrections).toEqual([]);
    expect(p.skipped).toEqual([
      { payoutReference: 'P1', reason: 'no_over_booking', overBooking: 0 },
      { payoutReference: 'P2', reason: 'no_over_booking', overBooking: -8 },
    ]);
    expect(p.matchesExpected).toBe(true);
  });

  it('skips a payout whose correction reference is already used, so a second run queues nothing new', () => {
    const p = plan([payout('P1', 528, 520), payout('P2', 528, 520)], 8, ['float-fix-2026-12:P1']);
    expect(p.corrections.map((c) => c.payoutReference)).toEqual(['P2']);
    expect(p.skipped).toEqual([{ payoutReference: 'P1', reason: 'already_corrected', overBooking: 8 }]);
    expect(p.total).toBe(8);
  });

  it('only treats references under its own prefix as already corrected', () => {
    const p = plan([payout('P1', 528, 520)], 8, ['another-fix:P1']);
    expect(p.corrections).toHaveLength(1);
  });

  it('reports a mismatch when the total differs from the expected total', () => {
    const p = plan([payout('P1', 528, 520), payout('P2', 528, 520)], 24);
    expect(p.total).toBe(16);
    expect(p.matchesExpected).toBe(false);
  });

  it('refuses an expected total that is not whole minor units', () => {
    expect(() => plan([], 2.5)).toThrow();
  });
});
