// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../lib/session';
import { ProjectDetailPage } from './ProjectDetail';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const ME = {
  administrator: { id: 'a1', name: 'Valentine', email: 'v@proxiapay.test', language: 'en', timezone: 'UTC' }, second_factor_complete: true, environment: 'production', permission_catalogue: {},
  permissions: ['projects.credentials', 'projects.notifications', 'projects.entitlements', 'projects.origins', 'transactions.read'],
};
const PROJECT = {
  project: { id: 'p1', code: 'monjeton', name: 'MonJeton', status: 'active', created_at: '2026-11-01T10:00:00Z' },
  balances: [{ currency: 'XAF', available: 125000, reserved: 0 }], credentials: [], origins: [], entitlements: [], notification_endpoint: null,
};
const ROUTE = { country_code: 'CM', payment_method_code: 'MOMO', currency_code: 'XAF', currency_exponent: 0, minimum_amount: 100, maximum_amount: 1_000_000, processing_fee_bps: 250, platform_fee_bps: 50, processing_fee_bearer: 'counterparty', platform_fee_bearer: 'project' };
const XAF_CAPS = { count_24h: 200, value_24h: 2_000_000, count_30d: 4000, value_30d: 40_000_000 };
const ROUTES = { routes: [
  { ...ROUTE, id: 'r1', direction: 'collection', default_caps: null },
  { ...ROUTE, id: 'r2', direction: 'disbursement', default_caps: XAF_CAPS },
  { ...ROUTE, id: 'r3', country_code: 'CD', currency_code: 'USD', currency_exponent: 2, direction: 'disbursement', minimum_amount: 100, maximum_amount: 100_000, default_caps: { count_24h: 200, value_24h: 350_000, count_30d: 4000, value_30d: 7_000_000 } },
  { ...ROUTE, id: 'r4', country_code: 'GH', currency_code: 'GHS', currency_exponent: 2, direction: 'disbursement', default_caps: { count_24h: 200, value_24h: null, count_30d: 4000, value_30d: null } },
] };
/** A grant the project already holds on the XAF payout route. */
const GRANT = { id: 'e9', route_id: 'r2', country_code: 'CM', payment_method_code: 'MOMO', direction: 'disbursement', currency_code: 'XAF', sequence: 3, active: true, minimum_amount: null, maximum_amount: null,
  count_24h: 50, value_24h: 1_500_000, count_30d: 1000, value_30d: 30_000_000, processing_fee_bps: null, platform_fee_bps: null, processing_fee_bearer: null, platform_fee_bearer: null,
  route_minimum: 100, route_maximum: 1_000_000, route_processing_fee_bps: 250, route_platform_fee_bps: 50, route_processing_fee_bearer: 'counterparty', route_platform_fee_bearer: 'project', history: [] };
const EMPTY_PAGE = { data: [], total: 0, page: 1, page_size: 25 };

/** A console API: answers by method and path, records every call; an unknown read is an empty list page. */
const server = (writes: Record<string, (body: any) => unknown> = {}, project: object = PROJECT, me: object = ME) => {
  const calls: { method: string; path: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    const path = url.replace(/^\/console/, '').split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const reads: Record<string, unknown> = { '/auth/me': me, '/projects/p1': project, '/configuration/routes': ROUTES };
    const answer = method === 'GET' ? (reads[path] ?? EMPTY_PAGE) : (writes[`${method} ${path}`]?.(body) ?? {});
    return new Response(JSON.stringify(answer), { status: 200 });
  }));
  return calls;
};

const Where = () => <span data-testid="where">{useLocation().search}</span>;
const page = (url: string) => render(
  <SessionProvider><MemoryRouter initialEntries={[url]}><Routes><Route path="/projects/:id" element={<><ProjectDetailPage /><Where /></>} /></Routes></MemoryRouter></SessionProvider>,
);
const where = () => screen.getByTestId('where').textContent;
const card = (id: string) => within(document.getElementById(id)!);

describe('the project page', () => {
  it('switching tabs shows each section and keeps the tab in the URL', async () => {
    server();
    page('/projects/p1');
    expect(await screen.findByText('monjeton')).toBeTruthy();
    expect(screen.getByText('Balances')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Credentials' })).toBeNull();
    const sections: [string, string[]][] = [
      ['keys', ['Credentials', 'Notification endpoint']],
      ['origins', ['Declared origins', 'Recent refusals on origin']],
      ['routes', ['Entitlements']],
      ['deliveries', ['Deliveries']],
      ['activity', ['Activity']],
    ];
    for (const [tab, headings] of sections) {
      fireEvent.click(screen.getByRole('link', { name: tab }));
      for (const h of headings) expect(await screen.findByRole('heading', { name: h })).toBeTruthy();
      expect(screen.queryByText('monjeton')).toBeNull();
      expect(where()).toBe(`?tab=${tab}`);
    }
    fireEvent.click(screen.getByRole('link', { name: 'overview' }));
    expect(await screen.findByText('monjeton')).toBeTruthy();
    expect(where()).toBe('');
  });

  it('opens on the tab the URL names', async () => {
    server();
    page('/projects/p1?tab=routes');
    expect(await screen.findByRole('heading', { name: 'Entitlements' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Credentials' })).toBeNull();
  });

  it('issuing a credential then setting the webhook keeps both secrets, each in its own card', async () => {
    const calls = server({
      'POST /auth/confirmations': () => ({ confirmation_id: 'c1', expires_at: '' }),
      'POST /projects/p1/credentials': () => ({ key: 'pk_live_new', secret: 'sk_live_new' }),
      'PUT /projects/p1/notification-endpoint': () => ({ url: 'https://monjeton.cm/hook', signing_secret: 'whsec_new' }),
    });
    page('/projects/p1?tab=keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Issue credential' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Confirmation code' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await card('credentials').findByText('sk_live_new')).toBeTruthy();
    expect(card('credentials').getByText('pk_live_new')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('https://…'), { target: { value: 'https://monjeton.cm/hook' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set address' }));
    expect(await card('notifications').findByText('whsec_new')).toBeTruthy();
    expect(card('credentials').getByText('sk_live_new')).toBeTruthy();
    expect(card('credentials').queryByText('whsec_new')).toBeNull();
    expect(card('notifications').queryByText('sk_live_new')).toBeNull();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ url: 'https://monjeton.cm/hook' });

    // Each panel goes only when its own value is acknowledged.
    fireEvent.click(card('notifications').getByRole('button', { name: 'I’ve copied it' }));
    expect(card('notifications').queryByText('whsec_new')).toBeNull();
    expect(card('credentials').getByText('sk_live_new')).toBeTruthy();
  });

  it('the grant form keeps the inherited fee placeholders and sends what was typed', async () => {
    const calls = server({ 'POST /projects/p1/entitlements': () => ({ entitlement_id: 'e1', version_id: 'v1', sequence: 1 }) });
    page('/projects/p1?tab=routes');
    fireEvent.change(await screen.findByLabelText('Route'), { target: { value: 'r1' } });
    expect((screen.getByLabelText('Processing fee override') as HTMLInputElement).placeholder).toBe('inherit: 250 bps (2.5 %)');
    expect((screen.getByLabelText('Platform fee override') as HTMLInputElement).placeholder).toBe('inherit: 50 bps (0.5 %)');
    expect((screen.getByLabelText('Processing fee bearer') as HTMLSelectElement).options[0]!.textContent).toBe('inherit: counterparty');
    expect((screen.getByLabelText('Platform fee bearer') as HTMLSelectElement).options[0]!.textContent).toBe('inherit: project');

    caps().forEach((input, i) => fireEvent.change(input, { target: { value: String([5000, 20000000, 100000, 400000000][i]) } }));
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'MonJeton go-live' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit new version' }));
    expect((await screen.findByRole('status')).textContent).toBe('✓ Version #1 committed.');
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/projects/p1/entitlements')).toBe(true));
    expect(calls.find((c) => c.path === '/projects/p1/entitlements')!.body).toMatchObject({
      route_id: 'r1', count_24h: 5000, value_24h: 20000000, count_30d: 100000, value_30d: 400000000, minimum_amount: null, maximum_amount: null,
      processing_fee_bps: null, platform_fee_bps: null, processing_fee_bearer: null, platform_fee_bearer: null, note: 'MonJeton go-live', accept_shortfall: false,
    });
  });
});

/** The four cap inputs, in the order count 24 h, value 24 h, count 30 d, value 30 d. */
const caps = () => [screen.getByLabelText(/^Maximum transactions, rolling 24 hours/), screen.getByLabelText(/^Maximum total value, rolling 24 hours/),
  screen.getByLabelText(/^Maximum transactions, rolling 30 days/), screen.getByLabelText(/^Maximum total value, rolling 30 days/)] as HTMLInputElement[];
const chooseRoute = async (id: string) => fireEvent.change(await screen.findByLabelText('Route'), { target: { value: id } });
const commit = async (calls: { method: string; path: string; body: any }[]) => {
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'caps' } });
  fireEvent.click(screen.getByRole('button', { name: 'Commit new version' }));
  await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/projects/p1/entitlements')).toBe(true));
  return calls.find((c) => c.method === 'POST' && c.path === '/projects/p1/entitlements')!.body;
};
const granted = () => ({ 'POST /projects/p1/entitlements': () => ({ entitlement_id: 'e1', version_id: 'v1', sequence: 1 }) });

describe('the grant form, by direction', () => {
  it('a payout route fills the four caps with its defaults and requires them', async () => {
    server();
    page('/projects/p1?tab=routes');
    await chooseRoute('r2');
    expect(caps().map((i) => i.value)).toEqual(['200', '2000000', '4000', '40000000']);
    for (const i of caps()) expect(i.required).toBe(true);
  });

  it('a payin route leaves the caps empty, optional, reading open', async () => {
    server();
    page('/projects/p1?tab=routes');
    await chooseRoute('r1');
    for (const i of caps()) {
      expect(i.value).toBe('');
      expect(i.required).toBe(false);
      expect(i.placeholder).toBe('open');
    }
  });

  it('an emptied collection cap is sent as null', async () => {
    const calls = server(granted());
    page('/projects/p1?tab=routes');
    await chooseRoute('r1');
    fireEvent.change(caps()[1]!, { target: { value: '5000000' } });
    const body = await commit(calls);
    expect(body).toMatchObject({ count_24h: null, value_24h: 5_000_000, count_30d: null, value_30d: null });
  });

  it('a USD value cap is typed in dollars and sent in cents', async () => {
    const calls = server(granted());
    page('/projects/p1?tab=routes');
    await chooseRoute('r3');
    expect(screen.getByLabelText(/^Maximum total value, rolling 24 hours/).getAttribute('aria-label')).toContain('USD');
    expect(caps()[1]!.value).toBe('3500');
    fireEvent.change(caps()[1]!, { target: { value: '3500' } });
    fireEvent.change(screen.getByLabelText(/^Maximum amount/), { target: { value: '12.50' } });
    const body = await commit(calls);
    expect(body).toMatchObject({ value_24h: 350_000, value_30d: 7_000_000, maximum_amount: 1250 });
  });

  it('a currency without default values leaves the value caps to fill', async () => {
    server();
    page('/projects/p1?tab=routes');
    await chooseRoute('r4');
    expect(caps().map((i) => i.value)).toEqual(['200', '', '4000', '']);
    for (const i of caps()) expect(i.required).toBe(true);
  });

  it('amending a grant starts from its current caps, not the defaults', async () => {
    server({}, { ...PROJECT, entitlements: [GRANT] });
    page('/projects/p1?tab=routes');
    await chooseRoute('r2');
    expect(caps().map((i) => i.value)).toEqual(['50', '1500000', '1000', '30000000']);
  });

  it('the form is grouped as amount limits, velocity caps, fee overrides', async () => {
    server();
    page('/projects/p1?tab=routes');
    await chooseRoute('r2');
    for (const legend of ['Amount limits', 'Velocity caps', 'Fee overrides']) expect(screen.getByRole('group', { name: legend })).toBeTruthy();
    const grid = within(screen.getByRole('group', { name: 'Velocity caps' })).getByRole('table');
    for (const h of ['Rolling 24 hours', 'Rolling 30 days']) expect(within(grid).getByRole('columnheader', { name: h })).toBeTruthy();
    for (const h of [/^Maximum transactions/, /^Maximum total value/]) expect(within(grid).getByRole('rowheader', { name: h })).toBeTruthy();
    expect(screen.getByText(/A transaction is refused once any ceiling set is reached/)).toBeTruthy();
  });

  it('the entitlement list reads open for an open cap', async () => {
    server({}, { ...PROJECT, entitlements: [{ ...GRANT, direction: 'collection', route_id: 'r1', count_24h: null, value_24h: null, count_30d: 10, value_30d: null }] });
    page('/projects/p1?tab=routes');
    await screen.findByText(/CM · MOMO · collection/);
    fireEvent.click(card('entitlements').getByRole('button', { name: 'Details' }));
    const velocity = (await card('entitlements').findByText('Velocity caps', { selector: '.sumgrid span' })).parentElement!;
    expect(velocity.textContent).toMatch(/open/);
    expect(velocity.textContent).toMatch(/10/);
  });

  it('a client\'s routes show no caps', async () => {
    const client = { ...PROJECT, waiting_for_routes: false, routes: [{ country: 'CM', payment_method: 'MOMO', payment_method_name: 'MTN MoMo', direction: 'collection', currency: 'XAF', active: true,
      fees: { processing_bps: 250, processing_fixed: 0, processing_bearer: 'counterparty', platform_bps: 50, platform_fixed: 0, platform_bearer: 'project' }, limits: { minimum_amount: 100, maximum_amount: 1_000_000 } }] };
    server({}, client, { ...ME, kind: 'client' });
    page('/projects/p1?tab=routes');
    expect(await screen.findByText(/MTN MoMo/)).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: /Velocity|Volume caps/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/\/24h|\/30d/);
  });
});

describe('attaching a project to a client', () => {
  const stub = (project: object) => {
    const calls: { method: string; path: string; body: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      const path = url.replace(/^\/console/, '').split('?')[0]!;
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const reads: Record<string, unknown> = {
        '/auth/me': { ...ME, kind: 'platform', permissions: ['admin.clients'] }, '/projects/p1': { ...PROJECT, project }, '/configuration/routes': ROUTES,
        '/oversight/clients': { clients: [{ id: 'c1', name: 'Acme', status: 'active' }, { id: 'c2', name: 'Gone', status: 'disabled' }] },
        '/projects/p1/reach': { platform_accounts: [{ id: 'a9', name: 'Awa Staff' }] },
      };
      const answer = method === 'GET' ? (reads[path] ?? EMPTY_PAGE) : path === '/auth/confirmations' ? { confirmation_id: 'cf1', expires_at: '' } : { project_id: 'p1', client_id: 'c1', platform_accounts: [] };
      return new Response(JSON.stringify(answer), { status: 200 });
    }));
    return calls;
  };

  it('names who still reaches the project before the code is asked for, then attaches', async () => {
    const calls = stub({ ...PROJECT.project, client_id: null });
    page('/projects/p1');
    await screen.findByRole('option', { name: 'Acme' });
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c1' } });
    expect(await screen.findByText('Awa Staff')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(screen.queryByRole('option', { name: 'Gone' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Attach to client' }));
    const input = await screen.findByRole('textbox');
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/projects/p1/client')?.body).toEqual({ project_id: 'p1', client_id: 'c1', confirmation: { id: 'cf1', code: '123456' } }));
  });

  it('offers nothing once the project belongs to a client', async () => {
    stub({ ...PROJECT.project, client_id: 'c1' });
    page('/projects/p1');
    await screen.findByText('monjeton');
    expect(screen.queryByLabelText('Client')).toBeNull();
  });
});
