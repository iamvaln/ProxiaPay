import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DB_TOKEN, type Db } from '../db/database';
import { AlertService } from './alert.service';
import { ratio } from '../money/money';
import { SettingsService } from '../settings/settings.service';

/** One project's collections on one route: the last hour against the hourly rate of the seven days before it. */
export interface VolumeMeasure {
  project_id: string; project_code: string; route_id: string; route_label: string; currency: string;
  recent_count: number; recent_value: number; baseline_count_per_hour: number; baseline_value_per_hour: number; departed: boolean;
}

export interface Measure { dimension: string; key: string; current: number; baseline: number | null; departed: boolean; sample: number }

/**
 * Service health (spec 8.5): rates against their own rolling baseline. The current window is
 * the last hour; the baseline is the same measure over the preceding seven days. A departure
 * of a third or more on a meaningful sample raises an alert naming the dimension that moved.
 */
@Injectable()
export class HealthService {
  constructor(@Inject(DB_TOKEN) private readonly db: Db, private readonly alerts: AlertService, private readonly settings: SettingsService) {}

  async successRates(dimension: 'route' | 'provider_account' | 'project'): Promise<Measure[]> {
    const column = dimension === 'route' ? sql`t.route_id` : dimension === 'project' ? sql`t.project_id` : sql`a.provider_account_id`;
    const join = dimension === 'provider_account' ? sql`join transaction_attempt a on a.id = t.current_attempt_id` : sql``;
    const { rows } = await sql<{ key: string; recent_total: number; recent_ok: number; base_total: number; base_ok: number }>`
      select ${column}::text as key,
             count(*) filter (where t.terminal_at > now() - interval '1 hour')::int as recent_total,
             count(*) filter (where t.terminal_at > now() - interval '1 hour' and t.state = 'succeeded')::int as recent_ok,
             count(*) filter (where t.terminal_at <= now() - interval '1 hour')::int as base_total,
             count(*) filter (where t.terminal_at <= now() - interval '1 hour' and t.state = 'succeeded')::int as base_ok
        from transaction t ${join}
       where t.terminal_at > now() - interval '8 days'
       group by 1`.execute(this.db);
    return rows.map((r) => {
      const current = ratio(r.recent_ok, r.recent_total) ?? 1;
      const baseline = r.base_total >= 20 ? ratio(r.base_ok, r.base_total) : null;
      return { dimension, key: r.key, current, baseline, sample: r.recent_total, departed: baseline !== null && r.recent_total >= 10 && current < baseline * (2 / 3) };
    });
  }

  async failureReasons(): Promise<{ reason: string; recent: number; baseline_per_hour: number }[]> {
    const { rows } = await sql<{ reason: string; recent: number; baseline: number }>`
      select failure_reason as reason,
             count(*) filter (where terminal_at > now() - interval '1 hour')::int as recent,
             count(*) filter (where terminal_at <= now() - interval '1 hour')::int as baseline
        from transaction where failure_reason is not null and terminal_at > now() - interval '8 days'
       group by 1 order by 2 desc`.execute(this.db);
    return rows.map((r) => ({ reason: r.reason, recent: r.recent, baseline_per_hour: Math.round((r.baseline / (7 * 24)) * 100) / 100 }));
  }

  /**
   * Collection volume per project and route (spec 8.5): a payin route's caps may be open, so a surge is watched instead.
   * Every state counts, since a surge of refused attempts is still a surge. A surge is at least the minimum count in the
   * last hour and either the count or (where a value baseline exists) the value above the multiple of its hourly baseline.
   * A route with no history has a baseline of nought, so the minimum count alone makes its first busy hour a surge.
   */
  async collectionVolumes(): Promise<VolumeMeasure[]> {
    const [multiple, minCount] = [await this.settings.number('health.collection_surge_multiple'), await this.settings.number('health.collection_surge_min_count')];
    const { rows } = await sql<{ project_id: string; project_code: string; route_id: string; route_label: string; currency: string; recent_count: number; recent_value: string; base_count: number; base_value: string }>`
      select t.project_id::text, p.code as project_code, t.route_id::text, r.country_code || ' ' || r.payment_method_code || ' ' || r.currency_code as route_label, r.currency_code as currency,
             count(*) filter (where t.created_at > now() - interval '1 hour')::int as recent_count,
             coalesce(sum(t.requested_amount) filter (where t.created_at > now() - interval '1 hour'), 0)::text as recent_value,
             count(*) filter (where t.created_at <= now() - interval '1 hour' and t.created_at > now() - interval '169 hours')::int as base_count,
             coalesce(sum(t.requested_amount) filter (where t.created_at <= now() - interval '1 hour' and t.created_at > now() - interval '169 hours'), 0)::text as base_value
        from transaction t
        join project p on p.id = t.project_id
        join route r on r.id = t.route_id
       where t.direction = 'collection' and t.created_at > now() - interval '8 days'
       group by t.project_id, p.code, t.route_id, r.country_code, r.payment_method_code, r.currency_code`.execute(this.db);
    return rows.map((r) => {
      const recentValue = Number(r.recent_value);
      const baseCount = r.base_count / 168;
      const baseValue = Number(r.base_value) / 168;
      const departed = r.recent_count >= minCount && (r.recent_count > multiple * baseCount || (baseValue > 0 && recentValue > multiple * baseValue));
      const { base_count: _c, base_value: _v, ...rest } = r;
      return { ...rest, recent_value: recentValue, baseline_count_per_hour: baseCount, baseline_value_per_hour: baseValue, departed };
    });
  }

  async counters(): Promise<Record<string, number>> {
    const { rows } = await sql<Record<string, number>>`
      select (select count(*)::int from transaction where state = 'undetermined') as undetermined_open,
             (select count(*)::int from transaction where state = 'action_required' and action_expires_at < now()) as action_required_stuck,
             (select count(*)::int from notification_delivery where status = 'exhausted' and created_at > now() - interval '24 hours') as notifications_exhausted_24h,
             (select count(*)::int from preview where status = 'expired' and created_at > now() - interval '24 hours') as previews_expired_24h,
             (select coalesce(extract(epoch from avg(terminal_at - created_at)), 0)::int from transaction where terminal_at > now() - interval '24 hours') as seconds_to_terminal_avg_24h`.execute(this.db);
    return rows[0]!;
  }

  /** Evaluates every measure and raises or clears alerts; run from the worker. */
  async evaluate(): Promise<void> {
    for (const dim of ['route', 'provider_account', 'project'] as const) {
      for (const m of await this.successRates(dim)) {
        const fp = `health:success_rate:${dim}:${m.key}`;
        if (m.departed) {
          await this.alerts.raise({
            category: 'service_health', severity: 'warning', subjectType: dim, subjectReference: m.key, fingerprint: fp,
            title: `Success rate fell on ${dim} ${m.key}`, detail: { current: m.current, baseline: m.baseline, sample: m.sample }, actionReference: `/transactions?${dim}=${m.key}&state=failed`,
          });
        } else {
          await this.alerts.clear(fp);
        }
      }
    }
    for (const m of await this.collectionVolumes()) {
      const fp = `health:collection_volume:${m.project_id}:${m.route_id}`;
      if (m.departed) {
        await this.alerts.raise({
          category: 'service_health', severity: 'warning', subjectType: 'route', subjectReference: m.route_id, projectId: m.project_id, fingerprint: fp,
          title: `Collection surge on ${m.project_code} · ${m.route_label}`,
          detail: { recent_count: m.recent_count, recent_value: m.recent_value, baseline_count_per_hour: m.baseline_count_per_hour, baseline_value_per_hour: m.baseline_value_per_hour, currency: m.currency },
          actionReference: `/transactions?project=${m.project_id}&route=${m.route_id}`,
        });
      } else {
        await this.alerts.clear(fp);
      }
    }
  }
}
