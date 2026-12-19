import type { Direction } from '../money/money';

export interface DefaultCaps {
  count_24h: number | null;
  value_24h: number | null;
  count_30d: number | null;
  value_30d: number | null;
}

const cap = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : null);
const valueIn = (v: unknown, currency: string): number | null => (v && typeof v === 'object' ? cap((v as Record<string, unknown>)[currency]) : null);

/**
 * The caps a new grant on a payout route starts from (spec 14.7, `entitlement.default_disbursement_caps`): counts for every
 * currency, values in the route's own currency in minor units and never converted. A payin route has none; a currency the
 * setting does not price starts with its value caps empty; a malformed setting prefills nothing rather than failing the form.
 * A value below the route's maximum transaction is raised to it (and the 30-day value to at least the 24-hour one), since
 * the grant refuses a day that cannot carry the largest transaction it allows.
 */
export function defaultCaps(setting: unknown, direction: Direction, currency: string, routeMaximum = 0): DefaultCaps | null {
  if (direction !== 'disbursement') return null;
  const s = setting && typeof setting === 'object' ? (setting as Record<string, unknown>) : {};
  const day = valueIn(s.value_24h, currency);
  const month = valueIn(s.value_30d, currency);
  const value24h = day == null ? null : Math.max(day, routeMaximum);
  const value30d = month == null ? null : Math.max(month, value24h ?? 0);
  return { count_24h: cap(s.count_24h), value_24h: value24h, count_30d: cap(s.count_30d), value_30d: value30d };
}
