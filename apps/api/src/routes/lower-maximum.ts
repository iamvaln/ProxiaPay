import type { Db } from '../db/database';
import type { RouteService, RouteVersionInput } from '../console-api/route.service';
import type { CliContext } from '../cli/cli-context';

export interface LoweredRoute { route_id: string; route: string; from: number; to: number; applied: boolean; sequence?: number }

/**
 * Brings existing routes of a currency down to a per-transaction maximum, as the seed now sets it for new routes: each
 * route whose open version allows more gets a new version, through the same service the console uses, with everything but
 * the maximum and its bindings copied unchanged, audited to a named platform administrator. Without `apply` it only says
 * what it would do. A route already at or below the maximum is left alone, so a second run does nothing.
 */
export async function lowerRouteMaximum(db: Db, routes: RouteService, opts: { currency: string; maximum: number; actorEmail: string; note: string; apply: boolean; context?: CliContext }): Promise<LoweredRoute[]> {
  const actor = await db.selectFrom('administrator').select('id').where('email', '=', opts.actorEmail).where('kind', '=', 'platform').where('status', '=', 'active').executeTakeFirst();
  if (!actor) throw new Error(`${opts.actorEmail} is not an active platform administrator`);
  const above = await db.selectFrom('route as r')
    .innerJoin('route_version as v', (j) => j.onRef('v.route_id', '=', 'r.id').on('v.valid_to', 'is', null))
    .selectAll('v').select(['r.country_code', 'r.payment_method_code', 'r.direction'])
    .where('r.currency_code', '=', opts.currency).where('v.maximum_amount', '>', opts.maximum)
    .orderBy('r.country_code').orderBy('r.payment_method_code').orderBy('r.direction').execute();
  const result: LoweredRoute[] = [];
  for (const v of above) {
    const label = `${v.country_code} ${v.payment_method_code} ${opts.currency} ${v.direction}`;
    if (v.minimum_amount > opts.maximum) throw new Error(`${label}: its minimum ${v.minimum_amount} is above ${opts.maximum}`);
    const lowered: LoweredRoute = { route_id: v.route_id, route: label, from: v.maximum_amount, to: opts.maximum, applied: false };
    if (opts.apply) {
      const bindings = await db.selectFrom('route_binding').selectAll().where('route_version_id', '=', v.id).orderBy('priority').execute();
      const input: RouteVersionInput = {
        processing_fee_bps: v.processing_fee_bps, processing_fee_fixed: v.processing_fee_fixed, processing_fee_floor: v.processing_fee_floor, processing_fee_ceiling: v.processing_fee_ceiling,
        platform_fee_bps: v.platform_fee_bps, platform_fee_fixed: v.platform_fee_fixed, platform_fee_floor: v.platform_fee_floor, platform_fee_ceiling: v.platform_fee_ceiling,
        processing_fee_bearer: v.processing_fee_bearer as 'counterparty' | 'project', platform_fee_bearer: v.platform_fee_bearer as 'counterparty' | 'project',
        minimum_amount: v.minimum_amount, maximum_amount: opts.maximum,
        otp_required: v.otp_required, browser_required: v.browser_required, disbursement_fallback: v.disbursement_fallback, active: v.active,
        bindings: bindings.map((b) => ({ provider_account_id: b.provider_account_id, expected_fee_bps: b.expected_fee_bps, expected_fee_fixed: b.expected_fee_fixed,
          terms_status: b.terms_status as 'indicative' | 'contracted', enabled: b.enabled, minimum_amount: b.minimum_amount, maximum_amount: b.maximum_amount })),
        note: opts.note,
        // The fees are copied unchanged: a shortfall the current version carries was accepted when it was opened.
        accept_shortfall: true,
      };
      const opened = await db.transaction().execute((tx) => routes.openVersion(tx, v.route_id, input, actor.id, { requireFeePermission: false, hasFeePermission: true, context: opts.context as Record<string, unknown> | undefined }));
      Object.assign(lowered, { applied: true, sequence: opened.sequence });
    }
    result.push(lowered);
  }
  return result;
}
