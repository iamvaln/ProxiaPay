import type { AdminAuthService } from '../admin-auth/admin-auth.service';
import { AuthorisationService } from '../admin-auth/authorisation.service';
import type { AuditService } from '../audit/audit.service';
import { PlatformError, fieldInvalid } from '../common/errors';
import type { Db } from '../db/database';
import type { CliContext } from './cli-context';

export interface CliAdministratorInput {
  name: string;
  email: string;
  password: string;
  /** Defaults to Owner. */
  role?: string;
  /** The administrator answering for this account: required once any administrator exists. */
  by?: string;
  context: CliContext;
}

/**
 * Creates an administrator with a role on the whole platform, from the host. The console asks a second approver to
 * give a role carrying administration or treasury permissions; with a single Owner nobody could approve, so this is
 * the way in. What the console would record is recorded here too, both steps with the named actor and the operator
 * context: the creation and the role assignment. One transaction: a refusal keeps nothing.
 */
export async function createAdministratorFromCli(db: Db, services: { auth: AdminAuthService; audit: AuditService }, input: CliAdministratorInput): Promise<{ id: string; role: string }> {
  const roleName = input.role ?? 'Owner';
  return db.transaction().execute(async (tx) => {
    const anyone = await tx.selectFrom('administrator').select('id').limit(1).executeTakeFirst();
    let actorId: string | null = null;
    let context: CliContext = input.context;
    if (!anyone) {
      if (input.by) throw new PlatformError('NOT_FOUND', `No administrator ${input.by}: there is none yet; leave --by out for the first one.`);
      context = { ...context, bootstrap: true };
    } else {
      if (!input.by) throw fieldInvalid('by', 'Administrators exist: name with --by the one answering for this account.');
      const by = await tx.selectFrom('administrator').select(['id', 'kind', 'status']).where('email', '=', input.by.trim().toLowerCase()).executeTakeFirst();
      if (!by) throw new PlatformError('NOT_FOUND', `No administrator ${input.by}.`);
      if (by.kind !== 'platform' || by.status !== 'active') throw new PlatformError('PERMISSION_DENIED', `${input.by} is not an active platform administrator.`);
      (await new AuthorisationService(db).load(by.id, null, 'platform')).require('admin.administrators');
      actorId = by.id;
    }
    const role = await tx.selectFrom('role').select(['id', 'kind']).where('name', '=', roleName).executeTakeFirst();
    if (!role) throw new PlatformError('NOT_FOUND', `No role ${roleName}; run the seed first.`);
    if (role.kind === 'client') throw new PlatformError('PERMISSION_DENIED', 'Client roles are given through the client\'s team.');

    const created = await services.auth.createAdministrator(tx, { name: input.name, email: input.email, password: input.password, createdBy: actorId, context: { ...context } });
    const assignment = await tx.insertInto('role_assignment').values({ administrator_id: created.id, role_id: role.id, scope_type: 'all' }).returning('id').executeTakeFirstOrThrow();
    await services.audit.record(tx, { actorId, action: 'role_assignment.add', subjectType: 'administrator', subjectId: created.id, next: { assignment_id: assignment.id, role_id: role.id, role: roleName, scope_type: 'all' }, context: { ...context } });
    return { id: created.id, role: roleName };
  });
}
