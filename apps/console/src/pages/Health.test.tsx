// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../lib/session';
import { OversightPage } from './Oversight';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const ME = {
  administrator: { id: 'a1', name: 'Valentine', email: 'v@proxiapay.test', language: 'en', timezone: 'UTC' }, second_factor_complete: true, environment: 'production', permission_catalogue: {},
  permissions: ['oversight.reports'],
};
const volume = (code: string, departed: boolean, recent: number) => ({
  project_id: `p-${code}`, project_code: code, route_id: `r-${code}`, route_label: 'CM MOMO XAF', currency: 'XAF',
  recent_count: recent, recent_value: recent * 1000, baseline_count_per_hour: 2.5, baseline_value_per_hour: 2500, departed,
});
const HEALTH = {
  success_rates: { route: [], provider_account: [], project: [] }, failure_reasons: [], counters: {},
  collection_volume: [volume('calm', false, 3), volume('busy', true, 40)],
};

describe('the health view', () => {
  it('lists collection volume per project and route, surges first, each leading to its transactions', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.replace(/^\/console/, '').split('?')[0]!;
      const reads: Record<string, unknown> = { '/auth/me': ME, '/oversight/health': HEALTH };
      return new Response(JSON.stringify(reads[path] ?? { data: [], total: 0, page: 1, page_size: 25 }), { status: 200 });
    }));
    render(<SessionProvider><MemoryRouter initialEntries={['/oversight/health']}><Routes><Route path="/oversight/*" element={<OversightPage />} /></Routes></MemoryRouter></SessionProvider>);
    const card = (await screen.findByRole('heading', { name: 'Collection volume' })).closest('.card') as HTMLElement;
    const rows = within(card).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('busy'), expect.stringContaining('calm')]);
    expect(within(rows[0]!).getByRole('link').getAttribute('href')).toBe('/transactions?project=p-busy&route=r-busy');
    expect(within(rows[1]!).queryByRole('link')).toBeNull();
  });
});
