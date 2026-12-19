import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../test/context';
import { RouteResolver } from './route-resolver';
import type { Direction } from '../money/money';

let ctx: TestContext;
let resolver: RouteResolver;
beforeAll(async () => { ctx = await createTestContext(); resolver = ctx.app.get(RouteResolver); });
afterAll(async () => { await ctx.close(); });

let project: { id: string; adminId: string };
beforeEach(async () => {
  await ctx.reset();
  project = await ctx.project('caps');
});

type Caps = { count_24h: number | null; value_24h: number | null; count_30d: number | null; value_30d: number | null };
const OPEN: Caps = { count_24h: null, value_24h: null, count_30d: null, value_30d: null };

/** The project's entitlement on the CM XAF MOMO route of a direction, with its open version set to these caps. */
async function entitle(direction: Direction, caps: Caps) {
  const ent = await ctx.db.selectFrom('entitlement as e').innerJoin('route as r', 'r.id', 'e.route_id').select(['e.id', 'r.id as route_id'])
    .where('e.project_id', '=', project.id).where('r.country_code', '=', 'CM').where('r.currency_code', '=', 'XAF').where('r.payment_method_code', '=', 'MOMO').where('r.direction', '=', direction)
    .executeTakeFirstOrThrow();
  await ctx.db.updateTable('entitlement_version').set(caps).where('entitlement_id', '=', ent.id).where('valid_to', 'is', null).execute();
  return ent;
}

/** Amends the entitlement: closes the open version and opens the next with these caps, as an amendment does. */
async function amend(entitlementId: string, caps: Caps) {
  const open = await ctx.db.selectFrom('entitlement_version').selectAll().where('entitlement_id', '=', entitlementId).where('valid_to', 'is', null).executeTakeFirstOrThrow();
  await ctx.db.updateTable('entitlement_version').set({ valid_to: new Date() }).where('id', '=', open.id).execute();
  await ctx.db.insertInto('entitlement_version').values({ entitlement_id: entitlementId, sequence: open.sequence + 1, ...caps, note: 'raised', created_by: project.adminId }).execute();
}

/** `n` succeeded transactions of `amount` each in the last hour on the entitlement's route. */
async function occupy(direction: Direction, n: number, amount: number) {
  const r = await resolve(direction, amount);
  for (let i = 0; i < n; i++) {
    const ref = randomUUID();
    const common = {
      project_id: project.id, route_id: r.route.id, route_version_id: r.routeVersion.id, entitlement_version_id: r.entitlementVersion.id, direction, currency_code: 'XAF',
      reference: `tx_${ref}`, project_reference: `order-${ref}`, correlation_id: ref, requested_amount: amount, charged_amount: amount, processing_fee: 0, platform_fee: 0,
      processing_fee_bearer: 'project', platform_fee_bearer: 'project', expected_provider_fee: 0, payer_action: 'none',
      msisdn_ciphertext: Buffer.from('x'), msisdn_index: Buffer.from(ref), msisdn_masked: '+237****456', terms_snapshot: '{}', limits_snapshot: '{}',
    };
    const preview = await ctx.db.insertInto('preview').values({ ...common, reference: `prv_${ref}`, settled_amount: amount, expires_at: new Date(Date.now() + 600_000), status: 'confirmed' })
      .returning('id').executeTakeFirstOrThrow();
    await ctx.db.insertInto('transaction').values({ ...common, preview_id: preview.id, expected_settled_amount: amount, settled_amount: amount, terminal_at: new Date(), state: 'succeeded', sweep_ceiling_at: new Date(Date.now() + 86_400_000), created_at: new Date(Date.now() - 3600_000) }).execute();
  }
}

const resolve = (direction: Direction, amount: number) => resolver.resolve(ctx.db, { projectId: project.id, direction, country: 'CM', currency: 'XAF', paymentMethod: 'MOMO', amount });
const check = async (direction: Direction, amount: number) => {
  const r = await resolve(direction, amount);
  return ctx.db.transaction().execute((tx) => resolver.checkVelocity(tx, r, amount));
};
const refusal = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal'); }, (e: { code: string; options?: { details?: Record<string, unknown> } }) => ({ code: e.code, details: e.options?.details }));
const alerts = () => ctx.db.selectFrom('alert').selectAll().execute();

describe('velocity caps at payment', () => {
  it('an open cap never refuses', async () => {
    await entitle('collection', OPEN);
    await occupy('collection', 50, 5_000);
    await expect(check('collection', 5_000)).resolves.toBeUndefined();
  });

  it('an open count cap does not lift a set value cap', async () => {
    await entitle('collection', { ...OPEN, value_24h: 10_000 });
    await occupy('collection', 1, 9_000);
    const r = await refusal(check('collection', 2_000));
    expect(r.code).toBe('VELOCITY_VALUE_EXCEEDED');
    const [alert] = await alerts();
    expect(alert!.fingerprint).toMatch(/:24h$/);
  });

  it('a refusal tells the project when to retry and nothing about the cap', async () => {
    await entitle('collection', { ...OPEN, count_24h: 1 });
    await occupy('collection', 1, 1_000);
    const r = await refusal(check('collection', 1_000));
    expect(r.code).toBe('VELOCITY_COUNT_EXCEEDED');
    expect(r.details).toEqual({ resets_at: expect.any(String) });
    expect(new Date(r.details!.resets_at as string).getTime()).toBeGreaterThan(Date.now());
  });

  it('settings never carry the caps', async () => {
    await entitle('collection', { count_24h: 7, value_24h: 70_000, count_30d: 70, value_30d: 700_000 });
    const settings = await resolver.settingsForProject(project.id);
    expect(settings.routes.length).toBeGreaterThan(0);
    for (const route of settings.routes) expect(Object.keys(route)).not.toContain('velocity');
    expect(JSON.stringify(settings)).not.toMatch(/count_24h|value_24h|count_30d|value_30d/);
  });

  it('a payout cap reached raises a critical security alert', async () => {
    const ent = await entitle('disbursement', { count_24h: 1, value_24h: 1_000_000, count_30d: 100, value_30d: 10_000_000 });
    await occupy('disbursement', 1, 1_000);
    await refusal(check('disbursement', 1_000));
    const open = await alerts();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ fingerprint: `velocity:${ent.id}:24h`, category: 'security', severity: 'critical', status: 'open', project_id: project.id, action_reference: `/projects/${project.id}?tab=routes` });
    expect(open[0]!.detail).toMatchObject({ window: '24h', cap: 1, used: 1, currency: 'XAF' });
  });

  it('a payin cap reached raises a warning', async () => {
    const ent = await entitle('collection', { ...OPEN, count_30d: 1 });
    await occupy('collection', 1, 1_000);
    await refusal(check('collection', 1_000));
    expect(await alerts()).toMatchObject([{ fingerprint: `velocity:${ent.id}:30d`, category: 'service_health', severity: 'warning', status: 'open' }]);
  });

  it('a hundred refusals raise one alert', async () => {
    await entitle('collection', { ...OPEN, count_24h: 1 });
    await occupy('collection', 1, 1_000);
    for (let i = 0; i < 100; i++) await refusal(check('collection', 1_000));
    const rows = await alerts();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.occurrence_count).toBe(100);
  });

  it('the next transaction let through clears it', async () => {
    const ent = await entitle('collection', { ...OPEN, count_24h: 1 });
    await occupy('collection', 1, 1_000);
    await refusal(check('collection', 1_000));
    await amend(ent.id, { ...OPEN, count_24h: 10 });
    await check('collection', 1_000);
    expect(await alerts()).toMatchObject([{ fingerprint: `velocity:${ent.id}:24h`, status: 'cleared' }]);
  });
});
