import type { Db } from '../db/database';
import type { CliContext } from '../cli/cli-context';
import { PlatformError } from '../common/errors';
import { entitlementInputSchema, type EntitlementService, type EntitlementInput } from './entitlement.service';

/** The grant fields this command changes: the per-transaction limits and the four caps. Fees go through the console. */
export const AMENDABLE = ['minimum_amount', 'maximum_amount', 'count_24h', 'value_24h', 'count_30d', 'value_30d'] as const;
export type Amendable = (typeof AMENDABLE)[number];
export type AmendSet = Partial<Record<Amendable, number | null>>;

/** Narrows the grants to amend; every field is optional, and `method` takes a comma-separated list. */
export interface AmendFilter { country?: string; method?: string; currency?: string; direction?: string }

export interface AmendedGrant { entitlement_id: string; route: string; changes: Partial<Record<Amendable, { from: number | null; to: number | null }>>; applied: boolean; sequence?: number }

/** Reads `field=value` pairs: a whole number in minor units, or `open` / `null` to leave a limit or cap empty. */
export function parseSets(pairs: string[]): AmendSet {
  const set: AmendSet = {};
  for (const pair of pairs) {
    const [field, raw] = pair.split('=', 2) as [string, string | undefined];
    if (!(AMENDABLE as readonly string[]).includes(field)) throw new Error(`--set ${field}: only ${AMENDABLE.join(', ')} can be amended here`);
    if (raw === 'open' || raw === 'null') { set[field as Amendable] = null; continue; }
    const value = Number(raw);
    if (raw === undefined || raw === '' || !Number.isSafeInteger(value) || value < 0) throw new Error(`--set ${field}: expected a whole number in minor units, or open`);
    set[field as Amendable] = value;
  }
  return set;
}

class DryRun extends Error {}

/**
 * Amends a project's active grants from the command line, through the same service the console uses: each matching grant
 * gets a new version with the given limits or caps and everything else copied, audited to a named platform administrator
 * with how the change was made. Without `apply` each change is still run through the grant rules, in a transaction rolled
 * back, so a refusal shows before anything is written. A grant already at the values is left alone, so a second run does
 * nothing; a deactivated grant is never touched, since a new version would make it active again.
 */
export async function amendEntitlements(db: Db, entitlements: EntitlementService, opts: { projectCode: string; filter: AmendFilter; set: AmendSet; actorEmail: string; note: string; apply: boolean; context?: CliContext }): Promise<AmendedGrant[]> {
  const actor = await db.selectFrom('administrator').select('id').where('email', '=', opts.actorEmail).where('kind', '=', 'platform').where('status', '=', 'active').executeTakeFirst();
  if (!actor) throw new Error(`${opts.actorEmail} is not an active platform administrator`);
  const fields = Object.keys(opts.set) as Amendable[];
  if (fields.length === 0) throw new Error('nothing to set');
  const project = await db.selectFrom('project').select('id').where('code', '=', opts.projectCode).executeTakeFirst();
  if (!project) throw new Error(`no project ${opts.projectCode}`);

  const { country, method, currency, direction } = opts.filter;
  let query = db.selectFrom('entitlement as e').innerJoin('route as r', 'r.id', 'e.route_id')
    .innerJoin('entitlement_version as v', (j) => j.onRef('v.entitlement_id', '=', 'e.id').on('v.valid_to', 'is', null))
    .selectAll('v').select(['e.route_id', 'r.country_code', 'r.payment_method_code', 'r.currency_code', 'r.direction'])
    .where('e.project_id', '=', project.id).where('v.active', '=', true);
  if (country) query = query.where('r.country_code', '=', country);
  if (method) query = query.where('r.payment_method_code', 'in', method.split(','));
  if (currency) query = query.where('r.currency_code', '=', currency);
  if (direction) query = query.where('r.direction', '=', direction as 'collection' | 'disbursement');
  const held = await query.orderBy('r.country_code').orderBy('r.payment_method_code').orderBy('r.currency_code').orderBy('r.direction').execute();
  if (held.length === 0) throw new Error(`${opts.projectCode} holds no active grant matching ${JSON.stringify(opts.filter)}`);

  const result: AmendedGrant[] = [];
  for (const v of held) {
    const label = `${v.country_code} ${v.payment_method_code} ${v.currency_code} ${v.direction}`;
    const changes: AmendedGrant['changes'] = {};
    for (const f of fields) if (v[f] !== opts.set[f]) changes[f] = { from: v[f], to: opts.set[f]! };
    if (Object.keys(changes).length === 0) continue;
    const input: EntitlementInput = entitlementInputSchema.parse({
      route_id: v.route_id,
      minimum_amount: v.minimum_amount, maximum_amount: v.maximum_amount,
      count_24h: v.count_24h, value_24h: v.value_24h, count_30d: v.count_30d, value_30d: v.value_30d,
      processing_fee_bps: v.processing_fee_bps, processing_fee_fixed: v.processing_fee_fixed, processing_fee_bearer: v.processing_fee_bearer,
      platform_fee_bps: v.platform_fee_bps, platform_fee_fixed: v.platform_fee_fixed, platform_fee_bearer: v.platform_fee_bearer,
      ...opts.set,
      note: opts.note,
      // The fees are copied unchanged: a shortfall the current version carries was accepted when it was granted.
      accept_shortfall: true,
    });
    const amended: AmendedGrant = { entitlement_id: v.entitlement_id, route: label, changes, applied: false };
    try {
      const context = opts.context as Record<string, unknown> | undefined;
      if (opts.apply) {
        const version = await entitlements.grantOrAmend(project.id, input, actor.id, { context });
        Object.assign(amended, { applied: true, sequence: version.sequence });
      } else {
        await db.transaction().execute(async (tx) => { await entitlements.grantOrAmend(project.id, { ...input }, actor.id, { tx, context }); throw new DryRun(); }).catch((e) => { if (!(e instanceof DryRun)) throw e; });
      }
    } catch (e) {
      if (e instanceof PlatformError) throw new Error(`${label}: ${e.options.field ? `${e.options.field}: ` : ''}${e.message}`);
      throw e;
    }
    result.push(amended);
  }
  return result;
}
