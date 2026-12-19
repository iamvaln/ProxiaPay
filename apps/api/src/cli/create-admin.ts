import 'reflect-metadata';
import { loadEnv } from './env';
import { NestFactory } from '@nestjs/core';
import { CoreModule } from '../core.module';
import { AdminAuthService } from '../admin-auth/admin-auth.service';
import { AuditService } from '../audit/audit.service';
import { PlatformError } from '../common/errors';
import { DB_TOKEN, type Db } from '../db/database';
import { createAdministratorFromCli } from './administrator-setup';
import { cliContext } from './cli-context';

/**
 * Creates an administrator with a role on the whole platform (Owner by default). Usage:
 *   npm run admin:create -- --name "Ada" --email ada@example.com --by owner@example.com [--role Owner]
 * --by names the administrator answering for the account, the actor of the audit trail; it is left out for the
 * first administrator only. The password comes from ADMIN_PASSWORD, which keeps it out of the process list and the
 * shell history; --password is accepted for local development.
 */
async function main() {
  const usage = 'usage: --name NAME --email EMAIL [--by ADMIN_EMAIL] [--role ROLE] [--password PASSWORD, or ADMIN_PASSWORD in the environment]';
  const argv = process.argv.slice(2);
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    if (!['--name', '--email', '--by', '--role', '--password'].includes(flag)) throw new Error(`unknown argument ${flag}; ${usage}`);
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value; ${usage}`);
    args[flag.slice(2)] = value;
  }
  loadEnv();
  const { name, email, by, role } = args;
  const password = args.password || process.env.ADMIN_PASSWORD;
  if (!name || !email || !password) throw new Error(usage);
  const app = await NestFactory.createApplicationContext(CoreModule, { logger: ['error'] });
  const db = app.get<Db>(DB_TOKEN);
  try {
    const created = await createAdministratorFromCli(db, { auth: app.get(AdminAuthService), audit: app.get(AuditService) }, { name, email, password, role, by, context: cliContext('create-admin') });
    console.log(`administrator ${email} created (${created.id}) with role ${created.role}${by ? `, on behalf of ${by}` : ''}; enrol an authenticator at first sign-in`);
  } finally {
    await app.close();
    await db.destroy();
  }
}
main().catch((e) => {
  console.error(e instanceof PlatformError ? `administrator not created: ${e.message}` : e.message);
  process.exit(1);
});
