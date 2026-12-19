import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../test/context';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from './entitlement.service';
import { amendEntitlements, parseSets } from './amend-entitlements';

let t: TestContext;
beforeAll(async () => { t = await createTestContext(); });
afterAll(() => t.close());

let actor: { id: string; email: string };
let project: { id: string };
/** The open versions of the project's CM XAF payin grants (MOMO and OM), MonJeton's shape in production. */
const payins = () => t.db.selectFrom('entitlement as e').innerJoin('route as r', 'r.id', 'e.route_id')
  .innerJoin('entitlement_version as v', (j) => j.onRef('v.entitlement_id', '=', 'e.id').on('v.valid_to', 'is', null))
  .selectAll('v').select(['r.payment_method_code'])
  .where('e.project_id', '=', project.id).where('r.country_code', '=', 'CM').where('r.currency_code', '=', 'XAF').where('r.direction', '=', 'collection')
  .where('r.payment_method_code', 'in', ['MOMO', 'OM']).orderBy('r.payment_method_code').execute();

beforeEach(async () => {
  await t.reset();
  actor = await t.admin('val@proxia.test');
  project = await t.project('monjeton');
  const ids = (await payins()).map((v) => v.id);
  await t.db.updateTable('entitlement_version').set({ count_24h: 100, value_24h: 500_000, count_30d: 2000, value_30d: 5_000_000, processing_fee_bps: 300, processing_fee_fixed: 0, processing_fee_bearer: 'counterparty' })
    .where('id', 'in', ids).execute();
});

const CONTEXT = { channel: 'cli' as const, script: 'entitlement-amend', declared: { os_user: 'deploy' } };
const run = (apply: boolean, set: Record<string, number | null> = { maximum_amount: 500_000 }, filter: Record<string, string> = { country: 'CM', currency: 'XAF', direction: 'collection' }) =>
  amendEntitlements(t.db, new EntitlementService(t.db, t.app.get(AuditService)), {
    projectCode: 'monjeton', filter, set, actorEmail: actor.email, note: 'Largest transaction 500,000, within the 24-hour cap', apply, context: CONTEXT,
  });

describe('amending grants from the command line', () => {
  it('without --apply it lists each grant and what would change, checked against the grant rules, and changes nothing', async () => {
    const before = await payins();
    const plan = await run(false);
    // Every CM XAF payin route of the project is held; MonJeton's two are among them.
    expect(plan.map((p) => p.route)).toEqual(expect.arrayContaining(['CM MOMO XAF collection', 'CM OM XAF collection']));
    for (const p of plan) expect(p).toMatchObject({ applied: false, changes: { maximum_amount: { from: null, to: 500_000 } } });
    expect(await payins()).toEqual(before);
  });

  it('with --apply each grant gets a new version: the change, everything else copied, audited with how it was made', async () => {
    const before = await payins();
    await run(true, { maximum_amount: 500_000 }, { country: 'CM', currency: 'XAF', direction: 'collection', method: 'MOMO,OM' });
    const after = await payins();
    for (const [i, now] of after.entries()) {
      const old = before[i]!;
      expect(now.sequence).toBe(old.sequence + 1);
      expect(now.maximum_amount).toBe(500_000);
      expect(now).toMatchObject({ created_by: actor.id, active: true, note: 'Largest transaction 500,000, within the 24-hour cap' });
      for (const f of ['minimum_amount', 'count_24h', 'value_24h', 'count_30d', 'value_30d', 'processing_fee_bps', 'processing_fee_fixed', 'processing_fee_bearer', 'platform_fee_bps', 'platform_fee_fixed', 'platform_fee_bearer'] as const) expect(now[f], f).toEqual(old[f]);
    }
    const audits = await t.db.selectFrom('audit_record').select(['actor_id', 'action', 'context']).where('action', '=', 'entitlement.amend').execute();
    expect(audits).toHaveLength(2);
    for (const a of audits) expect(a).toEqual({ actor_id: actor.id, action: 'entitlement.amend', context: CONTEXT });
  });

  it('a second run finds nothing to do', async () => {
    await run(true);
    expect(await run(true)).toEqual([]);
  });

  it('a change the grant rules refuse is refused in the dry run already, naming the field', async () => {
    const before = await payins();
    // A 900,000 largest transaction does not fit the 500,000 day.
    await expect(run(false, { maximum_amount: 900_000 })).rejects.toThrow(/24-hour value cap/);
    expect(await payins()).toEqual(before);
  });

  it('leaves a deactivated grant alone rather than reactivating it', async () => {
    const om = (await payins()).find((v) => v.payment_method_code === 'OM')!;
    await t.db.updateTable('entitlement_version').set({ active: false }).where('id', '=', om.id).execute();
    const plan = await run(true);
    expect(plan.map((p) => p.route)).not.toContain('CM OM XAF collection');
    expect((await payins()).find((v) => v.payment_method_code === 'OM')).toMatchObject({ id: om.id, active: false });
  });

  it('a filter that matches no active grant is an error, not a silent nothing', async () => {
    await expect(run(false, { maximum_amount: 500_000 }, { country: 'ZZ' })).rejects.toThrow(/no active grant/);
  });

  it('refuses an actor who is not an active platform administrator', async () => {
    await expect(amendEntitlements(t.db, new EntitlementService(t.db, t.app.get(AuditService)), { projectCode: 'monjeton', filter: {}, set: { maximum_amount: 1 }, actorEmail: 'nobody@proxia.test', note: 'n', apply: false }))
      .rejects.toThrow(/nobody@proxia.test/);
  });
});

describe('the --set values', () => {
  it('reads limits and caps in minor units, and open as an empty cap', () => {
    expect(parseSets(['maximum_amount=500000', 'value_30d=open', 'count_24h=null'])).toEqual({ maximum_amount: 500_000, value_30d: null, count_24h: null });
  });

  it('refuses a field it does not amend, and a value that is not a whole number', () => {
    expect(() => parseSets(['processing_fee_bps=100'])).toThrow(/processing_fee_bps/);
    expect(() => parseSets(['maximum_amount=12.5'])).toThrow(/maximum_amount/);
    expect(() => parseSets(['maximum_amount'])).toThrow(/maximum_amount/);
  });
});
