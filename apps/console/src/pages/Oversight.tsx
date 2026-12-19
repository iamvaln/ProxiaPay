import { useState } from 'react';
import { Link, NavLink, Route, Routes, useParams } from 'react-router-dom';
import { get, post, put, readableError } from '../lib/api';
import { useSession, useT } from '../lib/session';
import { Amount, ConfirmedAction, Empty, ErrorLine, NeedsPermission, Pill, ScopeNote, Tag, When, useLoad } from '../components/common';
import { DataTable, SummaryGrid, type Column, type DataTableProps, type RowAction } from '../components/table/DataTable';
import { chip, chipBy, distinct, fetchPage, periodFilter, useAdministrators, useReload } from './list-support';
import { pct } from '../lib/format';
import { ClientDetail, Clients } from './Clients';

/** Oversight (console spec 10): alerts, health, reporting, export verification, administrators, roles, audit and authentication history. */
export function OversightPage() {
  const { has } = useSession();
  const t = useT();
  const tabs = [
    ['alerts', 'Alerts', has('oversight.alerts.read')], ['health', 'Health', has('oversight.reports')], ['reports', 'Reporting', has('oversight.reports')], ['exports', 'Export verification', has('oversight.verify_export')],
    ['administrators', 'Administrators', has('admin.administrators')], ['roles', 'Roles', has('admin.roles')], ['clients', t('cl.tab'), has('admin.clients')], ['audit', 'Audit', has('oversight.audit')], ['auth-history', 'Authentication history', has('oversight.auth_history')],
  ] as const;
  return (
    <>
      <h1>Oversight</h1>
      <div className="tabs">{tabs.filter((tab) => tab[2]).map(([k, label]) => <NavLink key={k} to={`/oversight/${k}`}>{label}</NavLink>)}</div>
      <Routes>
        <Route path="alerts" element={<Alerts />} /><Route path="alerts/:id" element={<AlertDetail />} /><Route path="health" element={<Health />} /><Route path="reports" element={<Reports />} />
        <Route path="exports" element={<Exports />} /><Route path="administrators" element={<Administrators />} /><Route path="roles" element={<Roles />} /><Route path="roles/:id" element={<Roles />} />
        <Route path="clients" element={<Clients />} /><Route path="clients/:id" element={<ClientDetail />} /><Route path="audit" element={<Audit />} /><Route path="auth-history" element={<AuthHistory />} /><Route path="*" element={<Alerts />} />
      </Routes>
    </>
  );
}

type Row = Record<string, any>;
type Tr = (k: string, v?: Record<string, string | number>) => string;
type Lists = Pick<DataTableProps<Row>, 'columns' | 'filters' | 'actions' | 'summary' | 'rowKey' | 'defaultSort' | 'defaultOrder' | 'empty' | 'filterDefaults'>;
const ALERT_CATEGORIES = ['treasury', 'service_health', 'reconciliation', 'security'];

export function exportList({ t, admins }: { t: Tr; admins: { id: string; name: string }[] }): Lists {
  const columns: Column<Row>[] = [
    { key: 'id', label: t('col.export_reference'), mono: true, render: (x) => x.id },
    { key: 'subject', label: t('col.subject'), render: (x) => x.subject },
    { key: 'by', label: t('col.requested_by'), render: (x) => x.requested_by },
    { key: 'rows', label: t('col.rows'), align: 'end', render: (x) => x.row_count },
    { key: 'created', label: t('col.created'), sortKey: 'created', render: (x) => <When value={x.created_at} /> },
  ];
  const summary = (x: Row) => (
    <SummaryGrid items={[
      { label: t('l.filters_recorded'), value: <code className="small">{JSON.stringify(x.filters)}</code> },
      { label: t('l.environment'), value: x.environment },
      { label: t('l.signature'), value: <span className="mono small">{x.signature}</span> },
    ]} />
  );
  return { columns, filters: [...chip<Row>('subject', t('col.subject'), ['transactions', 'report']), ...chip<Row>('requested_by', t('col.requested_by'), admins.map((a) => ({ value: a.id, label: a.name }))), periodFilter<Row>(t)], summary, rowKey: (x) => x.id, defaultSort: 'created', defaultOrder: 'desc', empty: { none: t('l.export_none'), why: t('l.export_why') } };
}

export function alertList({ t, has, reload }: { t: Tr; has: (p: string) => boolean; reload: () => void }): Lists {
  const columns: Column<Row>[] = [
    { key: 'severity', label: t('col.severity'), sortKey: 'severity', render: (a) => <Pill value={a.severity} /> },
    { key: 'title', label: t('col.title'), render: (a) => <Link to={`/oversight/alerts/${a.id}`}>{a.title}</Link> },
    { key: 'subject', label: t('col.subject'), render: (a) => <span className="small">{a.subject_type} {a.subject_reference}</span> },
    { key: 'raised', label: t('col.raised'), sortKey: 'raised', render: (a) => <When value={a.raised_at} /> },
    { key: 'occurrences', label: t('col.occurrences'), align: 'end', render: (a) => a.occurrence_count },
    { key: 'status', label: t('col.status'), render: (a) => <Pill value={a.status} /> },
  ];
  const actions: RowAction<Row>[] = [
    { label: t('table.open'), primary: true, to: (a) => `/oversight/alerts/${a.id}` },
    { label: t('l.acknowledge'), when: (a) => a.status === 'open' && has('oversight.alerts.acknowledge'), run: async (a) => { await post(`/oversight/alerts/${a.id}/acknowledge`); reload(); } },
    { label: t('l.close'), when: (a) => a.status !== 'cleared' && has('oversight.alerts.close'), run: async (a) => { const note = prompt(t('l.close_why')); if (note?.trim()) { await post(`/oversight/alerts/${a.id}/close`, { note: note.trim() }); reload(); } } },
    { label: t('l.act'), when: (a) => !!a.action_reference, to: (a) => a.action_reference },
  ];
  const summary = (a: Row) => (
    <SummaryGrid items={[
      { label: t('l.category'), value: a.category.replace(/_/g, ' ') },
      { label: t('l.last_seen'), value: <When value={a.last_seen_at} /> },
      { label: t('l.acknowledged_at'), value: a.acknowledged_at ? <When value={a.acknowledged_at} /> : '—' },
      { label: t('l.addresses'), value: a.action_reference ? <Link to={a.action_reference}>{a.action_reference}</Link> : '—' },
    ]} />
  );
  return {
    columns, actions, summary, rowKey: (a) => a.id, defaultSort: 'raised', defaultOrder: 'desc',
    // The live ones by default; clearing the chip shows open and acknowledged together.
    filterDefaults: { status: 'open' },
    filters: [...chip<Row>('status', t('col.status'), ['open', 'acknowledged', 'cleared']), ...chip<Row>('severity', t('col.severity'), ['informational', 'warning', 'critical']), ...chip<Row>('category', t('l.category'), ALERT_CATEGORIES), periodFilter<Row>(t)],
    empty: { none: t('l.alert_none'), why: t('l.alert_why') },
  };
}

function Alerts() {
  const t = useT();
  const { has } = useSession();
  const [rev, reload] = useReload();
  return <DataTable<Row> key={rev} search={false} {...alertList({ t, has, reload })} fetch={fetchPage<Row>('/oversight/alerts', { period: 'after' })} />;
}

export function alertDeliveryList({ t }: { t: Tr }): Lists {
  const columns: Column<Row>[] = [
    { key: 'sent', label: t('col.sent'), sortKey: 'sent', render: (d) => <When value={d.sent_at} /> },
    { key: 'kind', label: t('col.kind'), render: (d) => d.kind },
    { key: 'to', label: t('col.recipient'), render: (d) => `${d.channel} ${d.address}` },
    { key: 'status', label: t('col.status'), render: (d) => <Pill value={d.status} /> },
  ];
  const summary = (d: Row) => <SummaryGrid items={[{ label: t('l.response'), value: d.response || '—' }]} />;
  return { columns, filters: [], summary, rowKey: (d) => d.id, defaultSort: 'sent', defaultOrder: 'desc', empty: { none: t('l.alert_delivery_none'), why: t('l.alert_delivery_why') } };
}

function AlertDetail() {
  const { id } = useParams();
  const t = useT();
  const { has } = useSession();
  const [rev, reload] = useReload();
  const { data, error } = useLoad(() => get<any>(`/oversight/alerts/${id}`), [id, rev]);
  if (error) return <ErrorLine error={error} />;
  if (!data) return null;
  const a = data.alert;
  return (<div className="card"><h2>{a.title} <Pill value={a.severity} /> <Pill value={a.status} /></h2>
    <dl className="kv"><dt>Condition</dt><dd><pre>{JSON.stringify(a.detail, null, 2)}</pre></dd><dt>Occurrences</dt><dd>{a.occurrence_count} · first <When value={a.raised_at} /> · last <When value={a.last_seen_at} /></dd><dt>Acknowledged</dt><dd>{a.acknowledged_at ? <When value={a.acknowledged_at} /> : '—'}</dd><dt>Cleared</dt><dd>{a.cleared_at ? <When value={a.cleared_at} /> : '—'}</dd>{a.clearance_note && <><dt>{t('l.closed_by')}</dt><dd>{a.cleared_by_name}</dd><dt>{t('l.close_note')}</dt><dd>{a.clearance_note}</dd></>}<dt>Addresses it</dt><dd><Link to={a.action_reference}>{a.action_reference}</Link></dd></dl>
    {a.status !== 'cleared' && has('oversight.alerts.close') && <CloseAlert id={a.id} onDone={reload} />}
    <h3>{t('l.deliveries')}</h3><DataTable<Row> search={false} {...alertDeliveryList({ t })} fetch={fetchPage<Row>(`/oversight/alerts/${id}/deliveries`)} /></div>);
}

/** Closes an alert by hand with a note; the API keeps who and why, and audits it. */
function CloseAlert({ id, onDone }: { id: string; onDone: () => void }) {
  const t = useT();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setError(null);
    try { await post(`/oversight/alerts/${id}/close`, { note: note.trim() }); onDone(); } catch (e) { setError(readableError(e, t)); } finally { setBusy(false); }
  };
  return (
    <form className="close-alert" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label>{t('l.close_why')}<textarea rows={2} maxLength={512} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <p className="small muted">{t('l.close_hint')}</p>
      <button type="submit" disabled={busy || note.trim().length === 0}>{t('l.close_alert')}</button>
      <ErrorLine error={error} />
    </form>
  );
}

function Health() {
  const { data, error } = useLoad(() => get<any>('/oversight/health'));
  if (error) return <ErrorLine error={error} />;
  if (!data) return null;
  const table = (rows: any[], dim: string) => (rows.length === 0 ? <Empty /> : <table><thead><tr><th>{dim}</th><th className="num">Current hour</th><th className="num">Baseline (7 d)</th><th className="num">Sample</th><th /></tr></thead><tbody>{rows.map((m) => <tr key={m.key}><td className="small">{m.key}</td><td className={`num ${m.departed ? 'negative' : ''}`}>{pct(m.current)}</td><td className="num muted">{pct(m.baseline)}</td><td className="num">{m.sample}</td><td>{m.departed && <Link to={`/transactions?state=failed&${dim === 'project' ? 'project' : dim === 'route' ? '' : 'provider_account'}=${m.key}`}>departed → transactions</Link>}</td></tr>)}</tbody></table>);
  return (<div className="cards">
    <div className="card"><h2>Counters</h2><dl className="kv">{Object.entries(data.counters).map(([k, v]) => <><dt key={k}>{k.replace(/_/g, ' ')}</dt><dd key={`${k}v`}>{String(v)}</dd></>)}</dl></div>
    <div className="card"><h2>Success rate per route</h2>{table(data.success_rates.route, 'route')}</div>
    <div className="card"><h2>Success rate per provider account</h2>{table(data.success_rates.provider_account, 'provider_account')}</div>
    <div className="card"><h2>Success rate per project</h2>{table(data.success_rates.project, 'project')}</div>
    <div className="card"><h2>Collection volume</h2><p className="small muted">Per project and payin route: the last hour against the hourly rate of the seven days before it. A surge is at least the minimum count and three times the baseline in count or value.</p>
      {(data.collection_volume ?? []).length === 0 ? <Empty /> : <table><thead><tr><th>Project</th><th>Route</th><th className="num">Last hour</th><th className="num">Baseline per hour</th><th className="num">Value, last hour</th><th className="num">Value baseline per hour</th><th /></tr></thead>
        <tbody>{[...data.collection_volume].sort((a: any, b: any) => Number(b.departed) - Number(a.departed) || b.recent_count - a.recent_count).map((m: any) => <tr key={`${m.project_id}:${m.route_id}`}>
          <td>{m.project_code}</td><td className="small">{m.route_label}</td><td className={`num ${m.departed ? 'negative' : ''}`}>{m.recent_count}</td><td className="num muted">{Math.round(m.baseline_count_per_hour * 100) / 100}</td>
          <td className="num"><Amount minor={m.recent_value} currency={m.currency} /></td><td className="num muted"><Amount minor={Math.round(m.baseline_value_per_hour)} currency={m.currency} /></td>
          <td>{m.departed && <Link to={`/transactions?project=${m.project_id}&route=${m.route_id}`}>surge → transactions</Link>}</td></tr>)}</tbody></table>}</div>
    <div className="card"><h2>Failure reasons</h2>{data.failure_reasons.length === 0 ? <Empty /> : <table><thead><tr><th>Reason</th><th className="num">Last hour</th><th className="num">Baseline per hour</th></tr></thead><tbody>{data.failure_reasons.map((r: any) => <tr key={r.reason}><td>{r.reason}</td><td className="num">{r.recent}</td><td className="num muted">{r.baseline_per_hour}</td></tr>)}</tbody></table>}</div>
  </div>);
}

function Reports() {
  const { has } = useSession();
  const [rows, setRows] = useState('country');
  const [cols, setCols] = useState('none');
  const qs = `rows=${rows}&cols=${cols}`;
  const { data, error } = useLoad(() => get<any>(`/oversight/reports?${qs}`), [qs]);
  return (<>
    <div className="filters">
      <select value={rows} onChange={(e) => setRows(e.target.value)}>{['project', 'direction', 'country', 'payment_method', 'provider_account', 'currency', 'day', 'month'].map((r) => <option key={r} value={r}>rows: {r.replace(/_/g, ' ')}</option>)}</select>
      <select value={cols} onChange={(e) => setCols(e.target.value)}><option value="none">columns: none</option><option value="direction">columns: direction</option><option value="currency">columns: currency</option></select>
      {has('oversight.export') && <button onClick={async () => { const r = await get<{ csv: string; export_id: string }>(`/oversight/reports/export?${qs}`); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv' })); a.download = `report-${r.export_id}.csv`; a.click(); }}>Export CSV</button>}
    </div>
    <p className="small muted">Last 30 days. Figures read the terms recorded on each transaction. Margin is processing fees less actual provider fees; platform revenue is reported alongside, not within it.</p>
    <ErrorLine error={error} />
    {data && <ScopeNote scoped={data.scoped} />}
    {data && (data.data.length === 0 ? <Empty /> : <table><thead><tr><th>{rows}</th>{cols !== 'none' && <th>{cols}</th>}<th>Currency</th><th className="num">Volume</th><th className="num">Value</th><th className="num">Success</th><th className="num">Processing fees</th><th className="num">Provider fees</th><th className="num">Margin</th><th className="num">Platform revenue</th><th className="num">Refunds</th></tr></thead>
      <tbody>{data.data.map((r: any, i: number) => <tr key={i}><td>{r.row_key}</td>{cols !== 'none' && <td>{r.col_key}</td>}<td>{r.currency}</td><td className="num">{r.volume}</td><td className="num"><Amount minor={r.value} currency={r.currency} /></td><td className="num">{pct(r.success_rate)}</td><td className="num"><Amount minor={r.processing_fees} currency={r.currency} /></td><td className="num"><Amount minor={r.provider_fees} currency={r.currency} /></td><td className={`num ${r.negative_margin ? 'negative' : ''}`}><Amount minor={r.margin} currency={r.currency} /></td><td className="num"><Amount minor={r.platform_revenue} currency={r.currency} /></td><td className="num">{r.refunds}</td></tr>)}</tbody></table>)}
  </>);
}

function Exports() {
  const [exportId, setExportId] = useState('');
  const [content, setContent] = useState('');
  const [result, setResult] = useState<any>(null);
  const t = useT();
  const admins = useAdministrators();
  return (<>
  <div className="grid2">
    <div className="card"><h2>Verify an export</h2>
      <form className="stack" onSubmit={async (e) => { e.preventDefault(); setResult(await post('/oversight/exports/verify', { export_id: exportId || undefined, content: content || undefined })); }}>
        <label>Export record identifier<input value={exportId} onChange={(e) => setExportId(e.target.value)} placeholder="or upload the file" /></label>
        <label>File<input type="file" accept=".csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) f.text().then(setContent); }} /></label>
        <button className="primary">Verify</button>
      </form>
      {result && (result.known ? <div className="warnbox">Produced by <b>{result.record.requested_by}</b> on <When value={result.record.at} /> in <b>{result.record.environment}</b>, subject {result.record.subject}, {result.record.row_count} rows, filters <code>{JSON.stringify(result.record.filters)}</code>.{result.rows_unchanged === null ? ' Upload the file to check the rows.' : result.rows_unchanged ? <b className="ok"> Rows unchanged since.</b> : <b className="negative"> Rows differ from what was produced.</b>}</div> : <p className="error">No export matches.</p>)}
    </div>
  </div>
  <div className="card"><h2>{t('l.export_history')}</h2><DataTable<Row> key={admins.length} {...exportList({ t, admins })} searchLabel={t('l.search_export')} fetch={fetchPage<Row>('/oversight/exports', { period: 'after' })} /></div>
  </>);
}

/**
 * Administrators. Désactiver and Réactiver unfold the summary, where the code-confirmed change and each role's removal
 * are exactly what the table row used to hold.
 */
export function administratorList({ t, me, reload }: { t: Tr; me?: string; reload: () => void }, rows: Row[] = []): Lists {
  const columns: Column<Row>[] = [
    { key: 'name', label: t('col.name'), text: (a) => a.name, sortValue: (a) => a.name, render: (a) => <>{a.name}{a.id === me && <span className="small muted"> ({t('l.you')})</span>}</> },
    { key: 'email', label: t('col.email'), text: (a) => a.email, render: (a) => a.email },
    { key: 'status', label: t('col.status'), text: (a) => a.status, render: (a) => <><Pill value={a.status} />{!a.totp_enrolled_at && <span className="small muted"> · {t('l.no_authenticator')}</span>}{a.locked_until && new Date(a.locked_until) > new Date() && <Tag family="refused">{t('l.locked')}</Tag>}</> },
    { key: 'last', label: t('col.last_sign_in'), sortValue: (a) => (a.last_sign_in_at ? Date.parse(a.last_sign_in_at) : 0), render: (a) => <When value={a.last_sign_in_at} /> },
  ];
  const summary = (a: Row) => (
    <SummaryGrid items={[
      { label: t('l.roles_scope'), value: a.assignments.length ? a.assignments.map((x: Row) => <div key={x.id}>{x.role_name} <span className="small muted">{x.scope_type}{x.scopes.length ? `: ${x.scopes.map((s: Row) => (s.project_id ?? s.provider_account_id).slice(0, 8)).join(', ')}` : ''}</span> {a.id !== me && !x.membership_id && <ConfirmedAction operationType="role.change" values={{ kind: 'assignment_remove', assignment_id: x.id }} path="/oversight/roles/changes" label="×" onDone={reload} />}</div>) : '—' },
      { label: t('l.language'), value: a.language },
      { label: t('l.timezone'), value: a.timezone },
      // A client account's status keeps its client's owner rule, which only the Clients page applies.
      { label: t('col.status'), value: a.id === me ? <span className="small muted">{t('l.own_status_locked')}</span> : a.kind === 'client' ? <span className="small muted">{t('l.client_status_elsewhere')}</span> : <ConfirmedAction operationType="administrator.amend" values={{ id: a.id, status: a.status === 'active' ? 'disabled' : 'active' }} path={`/oversight/administrators/${a.id}`} method="PATCH" label={a.status === 'active' ? t('l.disable') : t('l.enable')} onDone={reload} /> },
    ]} />
  );
  return {
    columns, summary, rowKey: (a) => a.id, defaultSort: 'name',
    filters: [
      ...chipBy<Row>('status', t('col.status'), distinct(rows, (a) => a.status), (a) => a.status),
      ...chip<Row>('role', t('col.role'), [...new Set(rows.flatMap((a) => a.assignments.map((x: Row) => x.role_name as string)))].sort()).map((f) => ({ ...f, match: (a: Row, v: string) => a.assignments.some((x: Row) => x.role_name === v) })),
    ],
    actions: [
      { label: t('l.disable'), opens: true, when: (a) => a.id !== me && a.kind !== 'client' && a.status === 'active' },
      { label: t('l.enable'), opens: true, when: (a) => a.id !== me && a.kind !== 'client' && a.status !== 'active' },
    ],
    empty: { none: t('l.admin_none'), why: t('l.admin_why') },
  };
}

/** Roles, with who holds each and the permission list in the summary. Modifier opens the editor beside the table. */
export function roleList({ t, edit }: { t: Tr; edit: (r: Row) => void }): Lists {
  const columns: Column<Row>[] = [
    { key: 'name', label: t('col.name'), text: (r) => `${r.name} ${r.description}`, sortValue: (r) => r.name, render: (r) => <>{r.name}{r.seeded && <span className="small muted"> ({t('l.seeded')})</span>}</> },
    { key: 'members', label: t('col.members'), text: (r) => r.administrators.map((a: Row) => a.name).join(' '), sortValue: (r) => r.administrators.length, render: (r) => <span className="small">{r.administrators.map((a: Row) => a.name).join(', ') || '—'}</span> },
    { key: 'permissions', label: t('col.permissions'), align: 'end', sortValue: (r) => r.permissions.length, render: (r) => r.permissions.length },
  ];
  const summary = (r: Row) => (
    <SummaryGrid items={[
      { label: t('col.description'), value: r.description || '—' },
      { label: t('col.permissions'), value: r.permissions.length ? <ul className="small">{r.permissions.map((p: string) => <li key={p} className="mono">{p}</li>)}</ul> : '—' },
    ]} />
  );
  return {
    columns, summary, rowKey: (r) => r.id, defaultSort: 'name', filters: [],
    // A client role is fixed in code and changes with a release, never from this page.
    actions: [{ label: t('l.modify'), when: (r) => r.kind !== 'client', run: edit }],
    empty: { none: t('l.role_none'), why: t('l.role_why') },
  };
}

function Administrators() {
  const { me } = useSession();
  const t = useT();
  const { data, error, reload } = useLoad(() => get<any>('/oversight/administrators'));
  const roles = useLoad(() => get<any>('/oversight/roles').catch(() => null));
  const [form, setForm] = useState({ name: '', email: '', password: '', language: 'en' });
  const [assign, setAssign] = useState({ administrator_id: '', role_id: '', scope_type: 'all' });
  if (error) return <ErrorLine error={error} />;
  if (!data) return null;
  return (<>
    <DataTable<Row> prefix="adm_" rows={data.administrators} {...administratorList({ t, me: me?.administrator.id, reload }, data.administrators)} />
    <div className="grid2" style={{ marginTop: 16 }}>
      <div className="card"><h2>New administrator</h2>
        <ConfirmedAction operationType="administrator.create" values={{ name: form.name, email: form.email, language: form.language, password: form.password }} path="/oversight/administrators" label="Create" disabled={!form.name || !form.email || form.password.length < 12} onDone={() => { setForm({ name: '', email: '', password: '', language: 'en' }); reload(); }}
          summary={<div className="stack" style={{ display: 'grid', gap: 6 }}><input placeholder="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /><input placeholder="email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /><input placeholder="initial password (12+ characters)" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /><select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}><option value="en">English</option><option value="fr">Français</option></select></div>} />
      </div>
      <div className="card"><h2>Assign a role</h2>
        <ConfirmedAction operationType="role.change" values={{ kind: 'assignment_add', ...assign }} path="/oversight/roles/changes" label="Assign" disabled={!assign.administrator_id || !assign.role_id} onDone={reload}
          summary={<div className="row"><select value={assign.administrator_id} onChange={(e) => setAssign({ ...assign, administrator_id: e.target.value })}><option value="">administrator</option>{data.administrators.filter((a: any) => a.id !== me?.administrator.id).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</select><select value={assign.role_id} onChange={(e) => setAssign({ ...assign, role_id: e.target.value })}><option value="">role</option>{(roles.data?.roles ?? []).filter((r: any) => r.kind !== 'client').map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select><select value={assign.scope_type} onChange={(e) => setAssign({ ...assign, scope_type: e.target.value })}><option value="all">scope: all</option></select></div>} />
        <p className="small muted">Assignments carrying treasury or administration permissions go to a second approver.</p>
      </div>
    </div>
  </>);
}

export function Roles() {
  const t = useT();
  const { data, error, reload } = useLoad(() => get<any>('/oversight/roles'));
  const [editing, setEditing] = useState<any>(null);
  const [impact, setImpact] = useState<any>(null);
  if (error) return <ErrorLine error={error} />;
  if (!data) return null;
  // This editor only ever edits platform roles (client roles are fixed in code), which cannot hold a client-only permission.
  const offered = Object.entries(data.permissions).filter(([k]) => !(data.client_only_permissions ?? []).includes(k));
  const domains = [...new Set(offered.map(([k]) => k.split('.')[0]))];
  return (<div className="grid2">
    <div><DataTable<Row> prefix="role_" rows={data.roles} {...roleList({ t, edit: (r) => { setEditing({ kind: 'role_permissions', role_id: r.id, name: r.name, description: r.description, permissions: [...r.permissions] }); setImpact(null); } })} />
      <button style={{ marginTop: 8 }} onClick={() => setEditing({ kind: 'role_permissions', name: '', description: '', permissions: [] })}>New role</button></div>
    {editing && <div className="card">
      <h2>{editing.role_id ? `Edit ${editing.name}` : 'New role'}</h2>
      <input placeholder="name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /> <input placeholder="description" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} style={{ width: 300 }} />
      {domains.map((d) => <div key={d}><h3>{d}</h3>{offered.filter(([k]) => k.startsWith(`${d}.`)).map(([k, desc]) => <label key={k} className="row"><input type="checkbox" checked={editing.permissions.includes(k)} onChange={(e) => setEditing({ ...editing, permissions: e.target.checked ? [...editing.permissions, k] : editing.permissions.filter((p: string) => p !== k) })} /> <span>{desc as string} <span className="small muted">{k}</span></span></label>)}</div>)}
      <div className="row" style={{ marginTop: 8 }}><button onClick={async () => setImpact(await post('/oversight/roles/impact', editing))}>Show who this affects</button><button onClick={() => setEditing(null)}>Cancel</button></div>
      {impact && <div className="warnbox">{impact.granted?.length ? <p>Grants: {impact.granted.join(', ')}</p> : null}{impact.removed?.length ? <p>Removes: {impact.removed.join(', ')}</p> : null}<p>Affects: {impact.administrators?.map((a: any) => a.name).join(', ') || 'nobody yet'}</p>{impact.requires_approval && <p className="small">Carries treasury or administration permissions: a second approver is required.</p>}
        <ConfirmedAction operationType="role.change" values={editing} path="/oversight/roles/changes" label="Commit" onDone={() => { setEditing(null); setImpact(null); reload(); }} /></div>}
    </div>}
  </div>);
}

export function auditList({ t, admins }: { t: Tr; admins: { id: string; name: string }[] }): Lists {
  const columns: Column<Row>[] = [
    { key: 'when', label: t('col.when'), sortKey: 'when', render: (r) => <When value={r.occurred_at} /> },
    { key: 'actor', label: t('col.actor'), render: (r) => <>{r.actor_name ?? (r.context?.channel === 'cli' ? null : <span className="muted">{t('l.system')}</span>)}{r.context?.channel === 'cli' && <span className="small muted">{r.actor_name ? ' · ' : ''}{t('l.via_terminal')}</span>}</> },
    { key: 'action', label: t('col.action'), render: (r) => r.action },
    { key: 'subject', label: t('col.subject'), render: (r) => <span className="small">{r.subject_type} {r.subject_id}</span> },
  ];
  // A console change is identified by its session; a CLI run on the host says what it could of itself (cli-context.ts on the API).
  const origin = (c: Row['context']) => {
    if (c?.channel !== 'cli') return t('l.origin_console');
    const d = c.declared ?? {};
    const declared = [d.release, d.os_user && t('l.origin_account', { user: d.os_user }), d.ssh_client_ip && t('l.origin_ssh', { from: d.ssh_client_port ? `${d.ssh_client_ip}:${d.ssh_client_port}` : d.ssh_client_ip })].filter(Boolean);
    return <span className="small">{t('l.origin_terminal')} — <code>{c.script}</code>{c.bootstrap ? ` · ${t('l.origin_bootstrap')}` : ''}
      {declared.length > 0 && <><br /><span className="muted" title={t('l.origin_declared_why')}>{t('l.origin_declared')} {declared.join(' · ')}</span></>}</span>;
  };
  const diff = (v: unknown) => <pre className="small" style={{ maxWidth: 360, maxHeight: 160 }}>{v ? JSON.stringify(v, null, 1) : '—'}</pre>;
  const summary = (r: Row) => (
    <SummaryGrid items={[
      { label: t('l.origin'), value: origin(r.context) },
      { label: t('l.before'), value: diff(r.prior_state) },
      { label: t('l.after'), value: diff(r.new_state) },
      { label: t('l.approver'), value: r.approver_name ?? '—' },
    ]} />
  );
  return {
    columns, summary, rowKey: (r) => String(r.id), defaultSort: 'when', defaultOrder: 'desc',
    filters: [...chip<Row>('actor', t('col.actor'), admins.map((a) => ({ value: a.id, label: a.name }))), ...chip<Row>('subject_type', t('l.subject_type'), AUDIT_SUBJECTS), periodFilter<Row>(t)],
    empty: { none: t('l.audit_none'), why: t('l.audit_why') },
  };
}
const AUDIT_SUBJECTS = ['transaction', 'project', 'project_credential', 'operation_confirmation', 'discrepancy', 'float_account', 'provider_account', 'administrator', 'role', 'ledger_entry', 'float_transfer', 'approval_request', 'reconciliation_run', 'payer', 'entitlement', 'country', 'cashout', 'route', 'payment_method', 'currency', 'alert_policy', 'alert_group', 'adjustment'];

function Audit() {
  const t = useT();
  const admins = useAdministrators();
  return <DataTable<Row> key={admins.length} search={false} {...auditList({ t, admins })} fetch={fetchPage<Row>('/oversight/audit', { period: 'after' })} />;
}

export function authHistoryList({ t, admins }: { t: Tr; admins: { id: string; name: string }[] }): Lists {
  const columns: Column<Row>[] = [
    { key: 'when', label: t('col.when'), sortKey: 'when', render: (e) => <When value={e.occurred_at} /> },
    { key: 'administrator', label: t('col.administrator'), render: (e) => <>{e.email_presented}{!e.administrator_id && <span className="small muted"> ({t('l.no_such_admin')})</span>}</> },
    { key: 'event', label: t('col.event'), render: (e) => e.reason || '—' },
    { key: 'outcome', label: t('col.outcome'), render: (e) => <Pill value={e.outcome === 'success' ? 'succeeded' : e.outcome === 'locked' ? 'critical' : 'failed'} /> },
    { key: 'address', label: t('col.address'), mono: true, render: (e) => e.origin_address },
  ];
  const summary = (e: Row) => <SummaryGrid items={[{ label: t('l.client'), value: e.client_description || '—' }, { label: t('col.outcome'), value: e.outcome.replace(/_/g, ' ') }]} />;
  return {
    columns, summary, rowKey: (e) => String(e.id), defaultSort: 'when', defaultOrder: 'desc',
    filters: [...chip<Row>('administrator', t('col.administrator'), admins.map((a) => ({ value: a.id, label: a.name }))), ...chip<Row>('outcome', t('col.outcome'), ['success', 'failure', 'locked', 'second_factor_failure']), periodFilter<Row>(t)],
    empty: { none: t('l.auth_none'), why: t('l.auth_why') },
  };
}

function AuthHistory() {
  const t = useT();
  const admins = useAdministrators();
  return <DataTable<Row> key={admins.length} search={false} {...authHistoryList({ t, admins })} fetch={fetchPage<Row>('/oversight/authentication-history', { period: 'after' })} />;
}

export { put as _put };
