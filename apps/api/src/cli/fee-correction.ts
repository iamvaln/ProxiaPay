import 'reflect-metadata';
import { loadEnv } from './env';
import { NestFactory } from '@nestjs/core';
import { CoreModule } from '../core.module';
import { DB_TOKEN, type Db } from '../db/database';
import { LedgerService } from '../ledger/ledger.service';
import { AuditService } from '../audit/audit.service';
import { AlertService } from '../alerts/alert.service';
import { DEFAULT_PREFIX, existingReferences, findCandidates, loadDisbursementFloat, planCorrections, queueCorrections, type CorrectionPlan } from '../treasury/pre-fix-fee-correction';

/**
 * Queues the corrections for payouts settled before "Deliver payouts in full" on one disbursement
 * float. Prints the plan and changes nothing unless --apply is given; with --apply it queues one
 * adjustment request per payout for a second administrator to approve, and posts nothing itself.
 *
 *   npm run fee:correct -- --float-account UUID --before 2026-10-06T14:26:47Z --initiator ada@example.com --expect-total 24
 *   npm run fee:correct -- ... --apply
 *
 * --prefix sets the correction reference prefix (default float-fix-2026-12). A payout whose
 * reference under that prefix already has a posted adjustment, or a pending or approved request,
 * is skipped, so a second run queues nothing new.
 */
async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const args = Object.fromEntries(argv.map((a, i, all) => (a.startsWith('--') && a !== '--apply' ? [a.slice(2), all[i + 1] ?? ''] : [])).filter((p) => p.length)) as Record<string, string>;
  const usage = 'usage: --float-account UUID --before ISO-TIME --initiator EMAIL --expect-total N [--prefix P] [--apply]';
  const floatAccountId = args['float-account'];
  const initiatorEmail = args.initiator;
  const before = new Date(args.before ?? '');
  const expectedTotal = Number(args['expect-total']);
  const prefix = args.prefix || DEFAULT_PREFIX;
  if (!floatAccountId || !initiatorEmail || Number.isNaN(before.getTime()) || !Number.isInteger(expectedTotal)) throw new Error(usage);

  const app = await NestFactory.createApplicationContext(CoreModule, { logger: ['error'] });
  const db = app.get<Db>(DB_TOKEN);
  const ledger = app.get(LedgerService);
  try {
    const float = await loadDisbursementFloat(db, floatAccountId);
    const initiator = await db.selectFrom('administrator').select('id').where('email', '=', initiatorEmail).executeTakeFirst();
    if (!initiator) throw new Error(`no administrator ${initiatorEmail}`);
    console.log(`float ${float.id} (${float.countryCode} ${float.currency}, provider account ${float.providerAccountId}); payouts settled before ${before.toISOString()}; prefix ${prefix}`);

    if (!apply) {
      const feeExpenseAccountId = (await ledger.findAccount(db, { type: 'fee_expense', currency: float.currency })) ?? '(fee expense account, created on --apply)';
      const plan = planCorrections({
        candidates: await findCandidates(db, { floatAccountId: float.id, before }),
        prefix,
        floatAccountId: float.id,
        feeExpenseAccountId,
        existingReferences: await existingReferences(db, prefix),
        expectedTotal,
      });
      print(plan);
      console.log(plan.matchesExpected ? 'dry run: nothing written. Re-run with --apply to queue these for a second approver.' : 'dry run: the total differs from --expect-total, so --apply would refuse. Reconcile line by line first.');
      return;
    }

    const { plan, approvalRequestIds } = await db.transaction().execute(async (tx) => {
      const feeExpenseAccountId = await ledger.getOrCreateAccount(tx, { type: 'fee_expense', currency: float.currency });
      return queueCorrections(tx, { audit: app.get(AuditService), alerts: app.get(AlertService) }, { float, feeExpenseAccountId, before, prefix, expectedTotal, initiatorId: initiator.id });
    });
    print(plan);
    console.log(`queued ${approvalRequestIds.length} adjustment request(s) for a second approver: ${approvalRequestIds.join(', ') || 'none'}`);
  } finally {
    await app.close();
    await db.destroy();
  }
}

function print(plan: CorrectionPlan): void {
  for (const c of plan.corrections) console.log(`  correct  ${c.payoutReference}  ${c.amount}  (${c.reference})`);
  for (const s of plan.skipped) console.log(`  skip     ${s.payoutReference}  ${s.overBooking}  ${s.reason}`);
  console.log(`total ${plan.total}, expected ${plan.expectedTotal}: ${plan.matchesExpected ? 'match' : 'MISMATCH'}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
