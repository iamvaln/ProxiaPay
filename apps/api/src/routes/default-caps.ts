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
 * The figures are shown as the setting has them: each currency's default day is sized above its routes' largest
 * transaction, which the grant requires.
 */
export function defaultCaps(setting: unknown, direction: Direction, currency: string): DefaultCaps | null {
  if (direction !== 'disbursement') return null;
  const s = setting && typeof setting === 'object' ? (setting as Record<string, unknown>) : {};
  return { count_24h: cap(s.count_24h), value_24h: valueIn(s.value_24h, currency), count_30d: cap(s.count_30d), value_30d: valueIn(s.value_30d, currency) };
}
