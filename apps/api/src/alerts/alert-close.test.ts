import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../test/context';
import { AlertService } from './alert.service';
import { HomeService } from '../console-api/home.service';
import { PERMISSIONS, SEEDED_ROLES, SENSITIVE_PERMISSIONS } from '../permissions/permissions';

let t: TestContext;
beforeAll(async () => { t = await createTestContext(); });
afterAll(() => t.close());

let admin: { id: string };
const alerts = () => t.app.get(AlertService);
const raise = (fingerprint = 'origin_refused:p1') => alerts().raise({
  category: 'security', severity: 'warning', subjectType: 'project', subjectReference: 'p1', projectId: null,
  fingerprint, title: 'Calls refused on origin', detail: { address: '172.18.0.1' }, actionReference: '/projects/p1#origins',
});
const row = (id: string) => t.db.selectFrom('alert').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

beforeEach(async () => {
  await t.reset();
  admin = await t.admin('val@proxia.test');
});

describe('closing an alert by hand', () => {
  it('clears it with who closed it and why, and audits the closure', async () => {
    const { id } = await raise();
    await alerts().close(id, admin.id, '  A test call from the VPS on 6 November  ');
    expect(await row(id)).toMatchObject({ status: 'cleared', cleared_by: admin.id, clearance_note: 'A test call from the VPS on 6 November' });
    expect((await row(id)).cleared_at).toBeTruthy();
    const audit = await t.db.selectFrom('audit_record').select(['actor_id', 'subject_type', 'subject_id', 'prior_state', 'new_state']).where('action', '=', 'alert.close').executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actor_id: admin.id, subject_type: 'alert', subject_id: id, prior_state: { status: 'open' }, new_state: { status: 'cleared', note: 'A test call from the VPS on 6 November' } });
  });

  it('closes an acknowledged alert too', async () => {
    const { id } = await raise();
    await alerts().acknowledge(id, admin.id);
    await alerts().close(id, admin.id, 'Seen and handled');
    expect((await row(id)).status).toBe('cleared');
  });

  it('takes it off the home', async () => {
    const { id } = await raise();
    const home = () => new HomeService(t.db).problems({ alerts: true, providers: false });
    expect(await home()).toHaveLength(1);
    await alerts().close(id, admin.id, 'Handled');
    expect(await home()).toEqual([]);
  });

  it('a condition seen again afterwards raises a new alert', async () => {
    const first = await raise();
    await alerts().close(first.id, admin.id, 'Handled');
    const again = await raise();
    expect(again).toMatchObject({ created: true });
    expect(again.id).not.toBe(first.id);
  });

  it('needs a note', async () => {
    const { id } = await raise();
    await expect(alerts().close(id, admin.id, '   ')).rejects.toMatchObject({ code: 'FIELD_INVALID', options: { field: 'note' } });
    expect((await row(id)).status).toBe('open');
  });

  it('refuses an alert already cleared, and one that does not exist', async () => {
    const { id } = await raise();
    await alerts().close(id, admin.id, 'Handled');
    await expect(alerts().close(id, admin.id, 'Again')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(alerts().close('00000000-0000-0000-0000-000000000000', admin.id, 'Nothing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the close permission', () => {
  it('exists, sits with the Owner only among the seeded roles, and is not one that needs a second approver', () => {
    expect(PERMISSIONS['oversight.alerts.close']).toBeTruthy();
    expect(SEEDED_ROLES.filter((r) => r.permissions.includes('oversight.alerts.close')).map((r) => r.name)).toEqual(['Owner']);
    expect(SENSITIVE_PERMISSIONS).not.toContain('oversight.alerts.close');
  });

  it('is granted to the Owner role in the database', async () => {
    const owner = await t.db.selectFrom('role_permission as rp').innerJoin('role as r', 'r.id', 'rp.role_id').select('rp.permission_key')
      .where('r.name', '=', 'Owner').where('rp.permission_key', '=', 'oversight.alerts.close').executeTakeFirst();
    expect(owner).toBeTruthy();
  });
});
