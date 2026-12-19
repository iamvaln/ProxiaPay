import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createTestContext, type TestContext } from '../test/context';
import { HealthService } from './health.service';

let ctx: TestContext;
let health: HealthService;
beforeAll(async () => { ctx = await createTestContext(); health = ctx.app.get(HealthService); });
afterAll(async () => { await ctx.close(); });

let project: { id: string };
const routes: Record<'collection' | 'disbursement', { id: string; versionId: string; entitlementVersionId: string }> = {} as never;
beforeEach(async () => {
  await ctx.reset();
  project = await ctx.project('surge');
  for (const direction of ['collection', 'disbursement'] as const) {
    const r = await ctx.db.selectFrom('route as r')
      .innerJoin('route_version as rv', (j) => j.onRef('rv.route_id', '=', 'r.id').on('rv.valid_to', 'is', null))
      .innerJoin('entitlement as e', (j) => j.onRef('e.route_id', '=', 'r.id').on('e.project_id', '=', project.id))
      .innerJoin('entitlement_version as ev', (j) => j.onRef('ev.entitlement_id', '=', 'e.id').on('ev.valid_to', 'is', null))
      .select(['r.id', 'rv.id as version_id', 'ev.id as ev_id'])
      .where('r.country_code', '=', 'CM').where('r.currency_code', '=', 'XAF').where('r.payment_method_code', '=', 'MOMO').where('r.direction', '=', direction)
      .executeTakeFirstOrThrow();
    routes[direction] = { id: r.id, versionId: r.version_id, entitlementVersionId: r.ev_id };
  }
});

/**
 * `n` transactions of `amount`, created evenly between `fromHoursAgo` and `toHoursAgo`, in flight (any state counts
 * towards volume). Inserted in bulk: a week of baseline is over a thousand rows.
 */
async function traffic(direction: 'collection' | 'disbursement', n: number, amount: number, fromHoursAgo: number, toHoursAgo: number) {
  const r = routes[direction];
  const step = (fromHoursAgo - toHoursAgo) / n;
  await sql`
    with p as (
      insert into preview (project_id, route_id, route_version_id, entitlement_version_id, direction, currency_code, reference, project_reference, correlation_id,
                           requested_amount, charged_amount, settled_amount, processing_fee, platform_fee, processing_fee_bearer, platform_fee_bearer, expected_provider_fee,
                           payer_action, msisdn_ciphertext, msisdn_index, msisdn_masked, terms_snapshot, limits_snapshot, expires_at, status, created_at)
      select ${project.id}, ${r.id}, ${r.versionId}, ${r.entitlementVersionId}, ${direction}, 'XAF', 'prv_' || u, 'order-' || u, u,
             ${amount}, ${amount}, ${amount}, 0, 0, 'project', 'project', 0,
             'none', '\\x00'::bytea, convert_to(u, 'UTF8'), '+237****456', '{}', '{}', now() + interval '10 minutes', 'confirmed',
             now() - make_interval(secs => (${toHoursAgo} + (g + 0.5) * ${step}) * 3600)
        from generate_series(0, ${n - 1}) g, lateral (select gen_random_uuid()::text || '-' || g as u) x
      returning id, project_id, route_id, route_version_id, entitlement_version_id, direction, currency_code, reference, project_reference, correlation_id,
                requested_amount, charged_amount, processing_fee, platform_fee, processing_fee_bearer, platform_fee_bearer, expected_provider_fee,
                payer_action, msisdn_ciphertext, msisdn_index, msisdn_masked, terms_snapshot, limits_snapshot, created_at
    )
    insert into transaction (preview_id, project_id, route_id, route_version_id, entitlement_version_id, direction, currency_code, reference, project_reference, correlation_id,
                             requested_amount, charged_amount, expected_settled_amount, processing_fee, platform_fee, processing_fee_bearer, platform_fee_bearer, expected_provider_fee,
                             payer_action, msisdn_ciphertext, msisdn_index, msisdn_masked, terms_snapshot, limits_snapshot, state, sweep_ceiling_at, created_at)
    select id, project_id, route_id, route_version_id, entitlement_version_id, direction, currency_code, 'tx_' || substr(reference, 5), project_reference, correlation_id,
           requested_amount, charged_amount, requested_amount, processing_fee, platform_fee, processing_fee_bearer, platform_fee_bearer, expected_provider_fee,
           payer_action, msisdn_ciphertext, msisdn_index, msisdn_masked, terms_snapshot, limits_snapshot, 'processing', now() + interval '1 day', created_at
      from p`.execute(ctx.db);
}

const measure = async () => (await health.collectionVolumes()).find((m) => m.project_id === project.id && m.route_id === routes.collection.id);

describe('collection surge', () => {
  it('twenty collections in the first hour of a new route are a surge', async () => {
    await traffic('collection', 20, 1_000, 1, 0);
    expect(await measure()).toMatchObject({ recent_count: 20, recent_value: 20_000, baseline_count_per_hour: 0, currency: 'XAF', departed: true });
  });

  it('nineteen are not', async () => {
    await traffic('collection', 19, 1_000, 1, 0);
    expect((await measure())!.departed).toBe(false);
  });

  it('a usual hour is not a surge', async () => {
    await traffic('collection', 7 * 24 * 10, 1_000, 169, 1);
    await traffic('collection', 25, 1_000, 1, 0);
    const m = (await measure())!;
    expect(m.baseline_count_per_hour).toBeCloseTo(10, 5);
    expect(m).toMatchObject({ recent_count: 25, departed: false });
  });

  it('a value surge with an ordinary count is a surge', async () => {
    await traffic('collection', 7 * 24 * 20, 1_000, 169, 1);
    await traffic('collection', 20, 10_000, 1, 0);
    const m = (await measure())!;
    expect(m.baseline_value_per_hour).toBeCloseTo(20_000, 5);
    expect(m).toMatchObject({ recent_count: 20, recent_value: 200_000, departed: true });
  });

  it('evaluate raises one alert per project and route and clears it when the hour passes', async () => {
    await traffic('collection', 20, 1_000, 1, 0);
    await health.evaluate();
    await health.evaluate();
    const fingerprint = `health:collection_volume:${project.id}:${routes.collection.id}`;
    const raised = await ctx.db.selectFrom('alert').selectAll().where('fingerprint', '=', fingerprint).execute();
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ category: 'service_health', status: 'open', project_id: project.id, action_reference: `/transactions?project=${project.id}&route=${routes.collection.id}` });
    expect(raised[0]!.title).toBe('Collection surge on surge · CM MOMO XAF');

    await ctx.db.updateTable('transaction').set({ created_at: sql`created_at - interval '2 hours'` }).execute();
    await health.evaluate();
    expect(await ctx.db.selectFrom('alert').select('status').where('fingerprint', '=', fingerprint).executeTakeFirstOrThrow()).toEqual({ status: 'cleared' });
  });

  it('disbursements are not counted', async () => {
    await traffic('disbursement', 30, 1_000, 1, 0);
    expect((await health.collectionVolumes()).filter((m) => m.route_id === routes.disbursement.id)).toEqual([]);
  });
});
