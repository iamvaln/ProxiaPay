// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../lib/session';
import { OversightPage } from './Oversight';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const me = (permissions: string[]) => ({
  administrator: { id: 'a1', name: 'Valentine', email: 'v@proxiapay.test', language: 'en', timezone: 'UTC' }, second_factor_complete: true, environment: 'production', permission_catalogue: {},
  kind: 'platform', account_kind: 'platform', clients: [], permissions,
});
const ALERT = {
  id: 'al1', category: 'security', severity: 'warning', subject_type: 'project', subject_reference: 'p1', title: 'Calls refused on origin',
  detail: { address: '172.18.0.1' }, action_reference: '/projects/p1#origins', raised_at: '2026-11-06T16:33:19Z', last_seen_at: '2026-11-06T16:33:19Z',
  occurrence_count: 1, status: 'open', acknowledged_at: null, cleared_at: null, cleared_by_name: null, clearance_note: null,
};

const server = (permissions: string[], alert: object = ALERT) => {
  const posts: { path: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^\/console/, '').split('?')[0]!;
    if ((init.method ?? 'GET') === 'POST') { posts.push({ path, body: JSON.parse(String(init.body)) }); return new Response('{"ok":true}', { status: 200 }); }
    const reads: Record<string, unknown> = { '/auth/me': me(permissions), '/oversight/alerts/al1': { alert } };
    return new Response(JSON.stringify(reads[path] ?? { data: [], total: 0, page: 1, page_size: 25 }), { status: 200 });
  }));
  return posts;
};
const page = () => render(<SessionProvider><MemoryRouter initialEntries={['/oversight/alerts/al1']}><Routes><Route path="/oversight/*" element={<OversightPage />} /></Routes></MemoryRouter></SessionProvider>);

describe('closing an alert from its page', () => {
  it('closes it with the note given, and not before a note is written', async () => {
    const posts = server(['oversight.alerts.read', 'oversight.alerts.close']);
    page();
    const button = await screen.findByRole('button', { name: 'Close the alert' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Why close it'), { target: { value: 'A test call from the VPS on 6 November' } });
    fireEvent.click(button);
    await waitFor(() => expect(posts).toEqual([{ path: '/oversight/alerts/al1/close', body: { note: 'A test call from the VPS on 6 November' } }]));
  });

  it('is not offered without the permission', async () => {
    server(['oversight.alerts.read']);
    page();
    await screen.findByText('Calls refused on origin', { selector: 'h2 *, h2' });
    expect(screen.queryByRole('button', { name: 'Close the alert' })).toBeNull();
  });

  it('a closed alert says who closed it and why, and offers nothing more', async () => {
    server(['oversight.alerts.read', 'oversight.alerts.close'], { ...ALERT, status: 'cleared', cleared_at: '2026-12-19T15:00:00Z', cleared_by_name: 'Valentine', clearance_note: 'A test call from the VPS' });
    page();
    expect(await screen.findByText('A test call from the VPS')).toBeTruthy();
    expect(screen.getByText(/Valentine/, { selector: 'dd' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close the alert' })).toBeNull();
  });
});
