import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, ROUTE_LIMITS } from '../seed/catalogue';
import { defaultCaps } from './default-caps';
import { createTestContext, type TestContext } from '../test/context';
import { RouteService } from '../console-api/route.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';

const setting = DEFAULT_SETTINGS['entitlement.default_disbursement_caps'];

describe('default payout caps', () => {
  it('a payout route in XAF starts from 200 and 2,000,000 a day, 4,000 and 40,000,000 a month', () => {
    expect(defaultCaps(setting, 'disbursement', 'XAF')).toEqual({ count_24h: 200, value_24h: 2_000_000, count_30d: 4000, value_30d: 40_000_000 });
  });

  it('USD and CDF values are in cents', () => {
    expect(defaultCaps(setting, 'disbursement', 'USD')!.value_24h).toBe(350_000);
    expect(defaultCaps(setting, 'disbursement', 'CDF')!.value_30d).toBe(20_000_000_000);
  });

  it('a payin route has no defaults', () => {
    expect(defaultCaps(setting, 'collection', 'XAF')).toBeNull();
  });

  it('a currency without default values gets counts only', () => {
    expect(defaultCaps(setting, 'disbursement', 'GHS')).toEqual({ count_24h: 200, value_24h: null, count_30d: 4000, value_30d: null });
  });

  it('every currency\'s payout defaults let its largest transaction through, so the form shows them as they are', () => {
    for (const [currency, { max }] of Object.entries(ROUTE_LIMITS)) {
      const caps = defaultCaps(setting, 'disbursement', currency)!;
      expect(caps.value_24h, currency).toBeGreaterThanOrEqual(max);
      expect(caps.value_30d!, currency).toBeGreaterThanOrEqual(caps.value_24h!);
    }
  });

  it('a malformed setting yields counts and values as null rather than throwing', () => {
    expect(defaultCaps('x', 'disbursement', 'XAF')).toEqual({ count_24h: null, value_24h: null, count_30d: null, value_30d: null });
    expect(defaultCaps({ count_24h: -3, value_24h: { XAF: 'lots' } }, 'disbursement', 'XAF')).toEqual({ count_24h: null, value_24h: null, count_30d: null, value_30d: null });
  });
});

describe('the route list carries what the grant form needs', () => {
  let t: TestContext;
  beforeAll(async () => { t = await createTestContext(); await t.reset(); });
  afterAll(async () => { await t.close(); });

  it('each route carries its currency exponent and its default caps', async () => {
    const routes = await new RouteService(t.db, t.app.get(AuditService), t.app.get(SettingsService)).list({ country: 'CM', currency: 'XAF', payment_method: 'MOMO' });
    const payout = routes.find((r) => r.direction === 'disbursement')!;
    const payin = routes.find((r) => r.direction === 'collection')!;
    expect(payout).toMatchObject({ currency_exponent: 0, default_caps: { count_24h: 200, value_24h: 2_000_000, count_30d: 4000, value_30d: 40_000_000 } });
    expect(payin).toMatchObject({ currency_exponent: 0, default_caps: null });
    const usd = await new RouteService(t.db, t.app.get(AuditService), t.app.get(SettingsService)).list({ currency: 'USD', direction: 'disbursement' });
    for (const r of usd) expect(r.default_caps!.value_24h).toBeGreaterThanOrEqual(Number(r.maximum_amount));
  });
});
