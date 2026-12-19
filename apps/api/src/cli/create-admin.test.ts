import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../test/context';
import { AdminAuthService } from '../admin-auth/admin-auth.service';
import { AuditService } from '../audit/audit.service';
import { createAdministratorFromCli } from './administrator-setup';
import { cliContext } from './cli-context';

let t: TestContext;
beforeAll(async () => { t = await createTestContext(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const password = 'a-long-enough-passphrase';
const context = cliContext('create-admin', { PROXIAPAY_RELEASE: 'v1.2.1', OPERATOR_USER: 'deploy', OPERATOR_SSH: '41.202.10.20 51234 77.237.234.91 22' });
const run = (input: { email: string; by?: string; role?: string }) =>
  createAdministratorFromCli(t.db, { auth: t.app.get(AdminAuthService), audit: t.app.get(AuditService) }, { name: 'Franck', password, context, ...input });
const auditOf = (subjectId: string) =>
  t.db.selectFrom('audit_record').select(['action', 'actor_id', 'context', 'new_state']).where('subject_id', '=', subjectId).orderBy('id').execute();

describe('the operator context of a CLI', () => {
  it('names the script, and keeps apart as declared the release, the account on the host and where the SSH session comes from', () => {
    expect(context).toEqual({ channel: 'cli', script: 'create-admin', declared: { release: 'v1.2.1', os_user: 'deploy', ssh_client_ip: '41.202.10.20', ssh_client_port: 51234 } });
  });

  it('falls back on the shell variables when run outside a container, and leaves out what it does not know', () => {
    expect(cliContext('create-admin', { USER: 'valentine' })).toEqual({ channel: 'cli', script: 'create-admin', declared: { os_user: 'valentine' } });
    expect(cliContext('create-admin', { SSH_CONNECTION: '10.0.0.5 40000 10.0.0.1 22', OPERATOR_SSH: '' })).toEqual({ channel: 'cli', script: 'create-admin', declared: { ssh_client_ip: '10.0.0.5', ssh_client_port: 40000 } });
    expect(cliContext('create-admin', {})).toEqual({ channel: 'cli', script: 'create-admin' });
  });
});

describe('creating an administrator from the CLI', () => {
  it('the first administrator needs no --by: no actor, but the context and the role are in the audit trail', async () => {
    const { id } = await run({ email: 'val@proxia.test' });
    const audit = await auditOf(id);
    expect(audit.map((a) => a.action)).toEqual(['administrator.create', 'role_assignment.add']);
    expect(audit.every((a) => a.actor_id === null)).toBe(true);
    expect(audit.every((a) => (a.context as { bootstrap?: boolean }).bootstrap === true && (a.context as { channel: string }).channel === 'cli')).toBe(true);
    expect(audit[1]!.new_state).toMatchObject({ role: 'Owner', scope_type: 'all' });
  });

  it('once an administrator exists, --by is required', async () => {
    await t.admin('val@proxia.test');
    await expect(run({ email: 'franck@proxia.test' })).rejects.toMatchObject({ code: 'FIELD_INVALID' });
    expect(await t.db.selectFrom('administrator').select('id').where('email', '=', 'franck@proxia.test').execute()).toEqual([]);
  });

  it('names the administrator given by --by as the actor of both records, with the operator context', async () => {
    const val = await t.admin('val@proxia.test');
    const { id } = await run({ email: 'franck@proxia.test', by: 'VAL@proxia.test ' });
    const audit = await auditOf(id);
    expect(audit.map((a) => a.action)).toEqual(['administrator.create', 'role_assignment.add']);
    expect(audit.every((a) => a.actor_id === val.id)).toBe(true);
    expect(audit.map((a) => a.context)).toEqual([context, context]);
    const roles = await t.db.selectFrom('role_assignment as ra').innerJoin('role as r', 'r.id', 'ra.role_id').select(['r.name', 'ra.scope_type']).where('ra.administrator_id', '=', id).execute();
    expect(roles).toEqual([{ name: 'Owner', scope_type: 'all' }]);
  });

  it('refuses a --by that is unknown, disabled or not allowed to manage administrators, and keeps nothing', async () => {
    const val = await t.admin('val@proxia.test');
    await expect(run({ email: 'franck@proxia.test', by: 'nobody@proxia.test' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await t.db.updateTable('administrator').set({ status: 'disabled' }).where('id', '=', val.id).execute();
    await expect(run({ email: 'franck@proxia.test', by: val.email })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await t.db.updateTable('administrator').set({ status: 'active' }).where('id', '=', val.id).execute();
    await t.db.deleteFrom('role_assignment').where('administrator_id', '=', val.id).execute();
    await expect(run({ email: 'franck@proxia.test', by: val.email })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await t.db.selectFrom('administrator').select('id').where('email', '=', 'franck@proxia.test').execute()).toEqual([]);
  });

  it('refuses an unknown role and keeps nothing', async () => {
    const val = await t.admin('val@proxia.test');
    await expect(run({ email: 'franck@proxia.test', by: val.email, role: 'Emperor' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await t.db.selectFrom('administrator').select('id').where('email', '=', 'franck@proxia.test').execute()).toEqual([]);
  });
});
