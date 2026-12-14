import { sql } from 'kysely';
import { advisoryLock, type Executor, type Tx } from '../db/database';
import { assertMinorUnits, subtract, sum } from '../money/money';
import type { Posting } from '../ledger/ledger.service';
import type { AuditService } from '../audit/audit.service';
import type { AlertService } from '../alerts/alert.service';

/**
 * Corrects payouts settled before "Deliver payouts in full" (226d49f). Those payouts sent a
 * deducted-fee provider the amount promised to the recipient, the provider took its fee out of it,
 * and the ledger still booked the amount plus the fee as leaving the float. The float is therefore
 * understated by the fee on each such payout, and the hourly float check has raised
 * "Float differs from the provider wallet" ever since it first ran.
 *
 * For each payout the over-booking is the float credit its own entries booked less the amount the
 * provider was sent. Each correction debits the float and credits fee expense by that amount, and
 * goes through the approval queue, so a second administrator posts it.
 */

export const DEFAULT_PREFIX = 'float-fix-2026-12';

export interface CorrectionCandidate {
  transactionId: string;
  /** The payout's own reference. */
  payoutReference: string;
  settledAt: Date;
  /** Net credit to the float booked by the payout's own entries (adjustments excluded). */
  floatCredit: number;
  /** What the provider was sent: the attempt's recorded sent amount, or the expected settled amount for payouts sent before it was recorded. */
  amountSent: number;
}

export interface PlannedCorrection {
  transactionId: string;
  payoutReference: string;
  reference: string;
  amount: number;
  postings: Posting[];
}

export type SkipReason = 'no_over_booking' | 'already_corrected';

export interface CorrectionPlan {
  corrections: PlannedCorrection[];
  skipped: { payoutReference: string; reason: SkipReason; overBooking: number }[];
  total: number;
  expectedTotal: number;
  matchesExpected: boolean;
}

export function correctionReference(prefix: string, payoutReference: string): string {
  return `${prefix}:${payoutReference}`;
}

/** Pure: decides which payouts get a correction and for how much. */
export function planCorrections(input: {
  candidates: CorrectionCandidate[];
  prefix: string;
  floatAccountId: string;
  feeExpenseAccountId: string;
  existingReferences: ReadonlySet<string>;
  expectedTotal: number;
}): CorrectionPlan {
  const corrections: PlannedCorrection[] = [];
  const skipped: CorrectionPlan['skipped'] = [];
  for (const c of input.candidates) {
    const overBooking = subtract(c.floatCredit, c.amountSent);
    const reference = correctionReference(input.prefix, c.payoutReference);
    if (overBooking <= 0) {
      skipped.push({ payoutReference: c.payoutReference, reason: 'no_over_booking', overBooking });
      continue;
    }
    if (input.existingReferences.has(reference)) {
      skipped.push({ payoutReference: c.payoutReference, reason: 'already_corrected', overBooking });
      continue;
    }
    corrections.push({
      transactionId: c.transactionId,
      payoutReference: c.payoutReference,
      reference,
      amount: overBooking,
      postings: [
        { accountId: input.floatAccountId, side: 'debit', amount: overBooking },
        { accountId: input.feeExpenseAccountId, side: 'credit', amount: overBooking },
      ],
    });
  }
  const total = sum(...corrections.map((c) => c.amount));
  const expectedTotal = assertMinorUnits(input.expectedTotal, 'expected total');
  return { corrections, skipped, total, expectedTotal, matchesExpected: total === expectedTotal };
}

export interface FloatAccount { id: string; currency: string; providerAccountId: string; countryCode: string }

/** The disbursement float the correction applies to; refuses anything else. */
export async function loadDisbursementFloat(exec: Executor, floatAccountId: string): Promise<FloatAccount> {
  const a = await exec.selectFrom('ledger_account').select(['id', 'type', 'direction', 'currency_code', 'provider_account_id', 'country_code']).where('id', '=', floatAccountId).executeTakeFirst();
  if (!a) throw new Error(`no ledger account ${floatAccountId}`);
  if (a.type !== 'float' || a.direction !== 'disbursement' || !a.provider_account_id || !a.country_code) throw new Error(`ledger account ${floatAccountId} is not a disbursement float`);
  return { id: a.id, currency: a.currency_code, providerAccountId: a.provider_account_id, countryCode: a.country_code };
}

/** Successful payouts whose settlement on this float was booked before the cut-off. */
export async function findCandidates(exec: Executor, args: { floatAccountId: string; before: Date }): Promise<CorrectionCandidate[]> {
  const { rows } = await sql<{ transaction_id: string; reference: string; settled_at: Date; float_credit: string | number; amount_sent: string | number }>`
    select t.id as transaction_id,
           t.reference,
           max(e.occurred_at) filter (where e.entry_type in ('disbursement_settlement', 'suspense_settlement')) as settled_at,
           sum(case when p.side = 'credit' then p.amount else -p.amount end) as float_credit,
           coalesce((a.binding_snapshot ->> 'sent_amount')::bigint, t.expected_settled_amount) as amount_sent
      from transaction t
      join ledger_entry e on e.transaction_id = t.id and e.entry_type <> 'adjustment'
      join ledger_posting p on p.entry_id = e.id and p.account_id = ${args.floatAccountId}
      left join transaction_attempt a on a.id = t.current_attempt_id
     where t.direction = 'disbursement'
       and t.state = 'succeeded'
     group by t.id, t.reference, a.binding_snapshot, t.expected_settled_amount
    having max(e.occurred_at) filter (where e.entry_type in ('disbursement_settlement', 'suspense_settlement')) < ${args.before}
     order by settled_at, t.reference`.execute(exec);
  return rows.map((r) => ({
    transactionId: r.transaction_id,
    payoutReference: r.reference,
    settledAt: r.settled_at,
    floatCredit: assertMinorUnits(Number(r.float_credit), 'float credit'),
    amountSent: assertMinorUnits(Number(r.amount_sent), 'amount sent'),
  }));
}

/**
 * References under this prefix already used by a posted adjustment or by an adjustment request
 * still pending or approved. A declined request frees its reference. The ledger has no unique
 * constraint on references, so this check is what keeps a second run from correcting twice.
 */
export async function existingReferences(exec: Executor, prefix: string): Promise<Set<string>> {
  const start = `${prefix}:`;
  const { rows } = await sql<{ reference: string }>`
    select reference from ledger_entry
     where entry_type = 'adjustment' and left(reference, ${start.length}) = ${start}
    union
    select subject ->> 'reference' from approval_request
     where type = 'adjustment' and status in ('pending', 'approved')
       and left(subject ->> 'reference', ${start.length}) = ${start}`.execute(exec);
  return new Set(rows.map((r) => r.reference).filter((r): r is string => typeof r === 'string'));
}

export function justificationFor(payoutReference: string): string {
  return `Pre-fix payout ${payoutReference}: the provider deducted its fee from the amount sent, so the float was over-credited by the fee. Restores the float and reverses the fee expense.`;
}

/**
 * Queues one adjustment request per planned correction, inside the caller's transaction, under an
 * advisory lock on the prefix. Re-reads existing references and re-plans under the lock, so two runs
 * at once cannot both queue the same payout, and refuses to queue anything unless the total still
 * matches what the caller expects.
 */
export async function queueCorrections(
  tx: Tx,
  deps: { audit: AuditService; alerts: AlertService },
  args: { float: FloatAccount; feeExpenseAccountId: string; before: Date; prefix: string; expectedTotal: number; initiatorId: string },
): Promise<{ plan: CorrectionPlan; approvalRequestIds: string[] }> {
  await advisoryLock(tx, 'fee_correction', args.prefix);
  const candidates = await findCandidates(tx, { floatAccountId: args.float.id, before: args.before });
  const plan = planCorrections({
    candidates,
    prefix: args.prefix,
    floatAccountId: args.float.id,
    feeExpenseAccountId: args.feeExpenseAccountId,
    existingReferences: await existingReferences(tx, args.prefix),
    expectedTotal: args.expectedTotal,
  });
  if (!plan.matchesExpected) throw new Error(`planned total ${plan.total} differs from the expected ${plan.expectedTotal}; nothing queued`);
  const approvalRequestIds: string[] = [];
  for (const c of plan.corrections) {
    const justification = justificationFor(c.payoutReference);
    const subject = { postings: c.postings, justification, discrepancy_id: null, reference: c.reference, transaction_id: c.transactionId };
    const r = await tx
      .insertInto('approval_request')
      .values({ type: 'adjustment', subject: JSON.stringify(subject), summary: `Adjustment of ${c.amount}`, amount: c.amount, currency_code: args.float.currency, initiated_by: args.initiatorId, justification })
      .returning('id')
      .executeTakeFirstOrThrow();
    await deps.audit.record(tx, { actorId: args.initiatorId, action: 'adjustment.queued', subjectType: 'approval_request', subjectId: r.id, next: subject });
    await deps.alerts.raise({ category: 'security', severity: 'informational', subjectType: 'adjustment', subjectReference: r.id, fingerprint: `approval:adjustment:${r.id}`, title: 'Adjustment awaiting a second approver', detail: { amount: c.amount }, actionReference: '/approvals' }, tx);
    approvalRequestIds.push(r.id);
  }
  return { plan, approvalRequestIds };
}
