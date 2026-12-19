import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createTestContext, type TestContext } from '../test/context';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RouteService } from '../console-api/route.service';
import { lowerRouteMaximum } from './lower-maximum';

let t: TestContext;
beforeAll(async () => { t = await createTestContext(); });
afterAll(() => t.close());

let actor: { id: string; email: string };
beforeEach(async () => {
  await t.reset();
  actor = await t.admin('val@proxia.test');
  // An environment seeded before the change: its USD routes still allow 5,000.00 a transaction.
  // Versions are immutable; the trigger is set aside, in one transaction, only to stage that history.
  await t.db.transaction().execute(async (tx) => {
    await sql`alter table route_version disable trigger user`.execute(tx);
    await tx.updateTable('route_version').set({ maximum_amount: 500_000 }).where('route_id', 'in', tx.selectFrom('route').select('id').where('currency_code', '=', 'USD')).where('valid_to', 'is', null).execute();
    await sql`alter table route_version enable trigger user`.execute(tx);
  });
});

const run = (apply: boolean) => lowerRouteMaximum(t.db, new RouteService(t.db, t.app.get(AuditService), t.app.get(SettingsService)), {
  currency: 'USD', maximum: 100_000, actorEmail: actor.email, note: 'USD routes allow 1,000.00 a transaction', apply,
  context: { channel: 'cli', script: 'route-maximum', declared: { os_user: 'deploy' } },
});
const open = () => t.db.selectFrom('route_version as v').innerJoin('route as r', 'r.id', 'v.route_id').selectAll('v').select('r.currency_code')
  .where('v.valid_to', 'is', null).execute();

describe('lowering a route maximum on an existing environment', () => {
  it('without --apply it lists the routes above the maximum and changes nothing', async () => {
    const before = await open();
    const plan = await run(false);
    expect(plan).toHaveLength(before.filter((v) => v.currency_code === 'USD').length);
    expect(plan.length).toBeGreaterThan(0);
    for (const p of plan) expect(p).toMatchObject({ from: 500_000, to: 100_000, applied: false });
    expect(await open()).toEqual(before);
  });

  it('with --apply each route gets a new version at the maximum, everything else and its bindings unchanged, audited to the actor', async () => {
    const before = await open();
    const bindingsOf = (versionId: string) => t.db.selectFrom('route_binding').select(['provider_account_id', 'expected_fee_bps', 'expected_fee_fixed', 'terms_status', 'enabled', 'minimum_amount', 'maximum_amount', 'priority'])
      .where('route_version_id', '=', versionId).orderBy('priority').execute();
    const plan = await run(true);
    const after = await open();
    for (const p of plan) {
      const old = before.find((v) => v.route_id === p.route_id)!;
      const now = after.find((v) => v.route_id === p.route_id)!;
      expect(now.sequence).toBe(old.sequence + 1);
      expect(now.maximum_amount).toBe(100_000);
      expect(now.created_by).toBe(actor.id);
      expect(now.note).toBe('USD routes allow 1,000.00 a transaction');
      for (const f of ['minimum_amount', 'processing_fee_bps', 'processing_fee_fixed', 'platform_fee_bps', 'processing_fee_bearer', 'platform_fee_bearer', 'active', 'otp_required', 'browser_required', 'disbursement_fallback'] as const) expect(now[f], f).toEqual(old[f]);
      expect(await bindingsOf(now.id)).toEqual(await bindingsOf(old.id));
    }
    // Other currencies are untouched.
    for (const v of after.filter((x) => x.currency_code !== 'USD')) expect(v).toEqual(before.find((b) => b.id === v.id));
    const audits = await t.db.selectFrom('audit_record').select(['actor_id', 'action', 'context']).where('action', '=', 'route.open_version').execute();
    expect(audits).toHaveLength(plan.length);
    expect(audits.every((a) => a.actor_id === actor.id)).toBe(true);
    // The run says how it was made, as every CLI run on the host does.
    for (const a of audits) expect(a.context).toEqual({ channel: 'cli', script: 'route-maximum', declared: { os_user: 'deploy' } });
  });

  it('a second run finds nothing to do', async () => {
    await run(true);
    expect(await run(true)).toEqual([]);
  });

  it('refuses an actor who is not an administrator', async () => {
    await expect(lowerRouteMaximum(t.db, new RouteService(t.db, t.app.get(AuditService), t.app.get(SettingsService)), { currency: 'USD', maximum: 100_000, actorEmail: 'nobody@proxia.test', note: 'n', apply: true }))
      .rejects.toThrow(/nobody@proxia.test/);
  });
});
