import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../test/context';
import { EntitlementService, entitlementInputSchema, type EntitlementInput } from './entitlement.service';
import { parseBody } from '../http/validation';
import { AuditService } from '../audit/audit.service';

let ctx: TestContext;
let service: EntitlementService;
beforeAll(async () => { ctx = await createTestContext(); service = new EntitlementService(ctx.db, ctx.app.get(AuditService)); });
afterAll(async () => { await ctx.close(); });

let projectId: string;
let collection: { id: string; max: number };
let disbursement: { id: string; max: number };
beforeEach(async () => {
  await ctx.reset();
  const admin = await ctx.admin();
  projectId = (await ctx.db.insertInto('project').values({ code: 'caps', name: 'caps', created_by: admin.id }).returning('id').executeTakeFirstOrThrow()).id;
  const route = async (direction: 'collection' | 'disbursement') => {
    const r = await ctx.db.selectFrom('route as r').innerJoin('route_version as rv', (j) => j.onRef('rv.route_id', '=', 'r.id').on('rv.valid_to', 'is', null))
      .select(['r.id', 'rv.maximum_amount']).where('r.country_code', '=', 'CM').where('r.currency_code', '=', 'XAF').where('r.payment_method_code', '=', 'MOMO').where('r.direction', '=', direction).executeTakeFirstOrThrow();
    return { id: r.id, max: Number(r.maximum_amount) };
  };
  collection = await route('collection');
  disbursement = await route('disbursement');
});

const input = (route_id: string, caps: Partial<Pick<EntitlementInput, 'count_24h' | 'value_24h' | 'count_30d' | 'value_30d' | 'maximum_amount'>>): EntitlementInput =>
  entitlementInputSchema.parse({ route_id, note: 'test', count_24h: null, value_24h: null, count_30d: null, value_30d: null, ...caps });
const refusal = async (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal'); }, (e: { code: string; options?: { field?: string } }) => ({ code: e.code, field: e.options?.field }));
const openVersion = (entitlementId: string) => ctx.db.selectFrom('entitlement_version').selectAll().where('entitlement_id', '=', entitlementId).where('valid_to', 'is', null).executeTakeFirstOrThrow();

describe('velocity caps by direction', () => {
  it('a collection grant saves an empty cap as open', async () => {
    const r = await service.grantOrAmend(projectId, input(collection.id, { value_24h: Math.max(5_000_000, collection.max) }), null);
    const v = await openVersion(r.entitlement_id);
    expect(v.count_24h).toBeNull();
    expect(Number(v.value_24h)).toBe(Math.max(5_000_000, collection.max));
    expect(v.count_30d).toBeNull();
    expect(v.value_30d).toBeNull();
  });

  it('a disbursement grant refuses an empty cap and names it', async () => {
    const caps = { count_24h: 200, value_24h: 2_000_000, count_30d: 4000, value_30d: null };
    expect(await refusal(service.grantOrAmend(projectId, input(disbursement.id, caps), null))).toEqual({ code: 'FIELD_INVALID', field: 'value_30d' });
  });

  it('a cap of zero is refused', () => {
    for (const route_id of [collection.id, disbursement.id]) {
      let caught: { code?: string; options?: { field?: string } } = {};
      try { parseBody(entitlementInputSchema, { route_id, note: 'n', count_24h: 0, value_24h: 2_000_000, count_30d: 4000, value_30d: 40_000_000 }); } catch (e) { caught = e as typeof caught; }
      expect(caught.code).toBe('FIELD_INVALID');
      expect(caught.options?.field).toBe('count_24h');
    }
  });

  it('a 30-day cap below its 24-hour cap is refused', async () => {
    expect(await refusal(service.grantOrAmend(projectId, input(collection.id, { count_24h: 10, count_30d: 5 }), null))).toEqual({ code: 'FIELD_INVALID', field: 'count_30d' });
    expect(await refusal(service.grantOrAmend(projectId, input(collection.id, { value_24h: collection.max * 2, value_30d: collection.max }), null))).toEqual({ code: 'FIELD_INVALID', field: 'value_30d' });
  });

  it('a 24-hour value cap below the largest transaction is refused', async () => {
    const full = { count_24h: 200, count_30d: 4000, value_30d: disbursement.max * 40 };
    expect(await refusal(service.grantOrAmend(projectId, input(disbursement.id, { ...full, value_24h: disbursement.max - 1 }), null))).toEqual({ code: 'FIELD_INVALID', field: 'value_24h' });
    const narrowed = Math.floor(disbursement.max / 2);
    const r = await service.grantOrAmend(projectId, input(disbursement.id, { ...full, maximum_amount: narrowed, value_24h: narrowed }), null);
    expect(Number((await openVersion(r.entitlement_id)).value_24h)).toBe(narrowed);
  });

  it('the ordering rules skip an open cap', async () => {
    const r = await service.grantOrAmend(projectId, input(collection.id, { count_24h: null, count_30d: 3 }), null);
    expect((await openVersion(r.entitlement_id)).count_30d).toBe(3);
  });
});
