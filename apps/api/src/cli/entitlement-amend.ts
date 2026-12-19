import 'reflect-metadata';
import { loadEnv } from './env';
import { NestFactory } from '@nestjs/core';
import { CoreModule } from '../core.module';
import { DB_TOKEN, type Db } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from '../console-api/entitlement.service';
import { amendEntitlements, parseSets } from '../console-api/amend-entitlements';
import { cliContext } from './cli-context';

/**
 * Amends a project's active grants: per-transaction limits and caps, one new grant version each, as the console would,
 * audited to the named administrator with how the change was made. Prints the plan, checked against the grant rules, and
 * changes nothing unless --apply is given; a second run finds nothing to do.
 *
 *   npm run entitlement:amend -- --project monjeton --country CM --currency XAF --direction collection \
 *     --set maximum_amount=500000 --actor ada@example.com --note "Largest transaction within the 24-hour cap"
 *   npm run entitlement:amend -- ... --apply
 *
 * --set takes field=value, repeatable: minimum_amount, maximum_amount, count_24h, value_24h, count_30d, value_30d, in the
 * currency's minor units (counts as numbers), or open to leave one empty. --method takes a comma-separated list.
 */
async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const sets: string[] = [];
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--apply' || !a.startsWith('--')) continue;
    const value = argv[++i] ?? '';
    if (a === '--set') sets.push(value); else args[a.slice(2)] = value;
  }
  if (!args.project || sets.length === 0 || !args.actor || !args.note) {
    throw new Error('usage: --project CODE [--country CC] [--method M1,M2] [--currency CUR] [--direction collection|disbursement] --set FIELD=VALUE [--set ...] --actor EMAIL --note TEXT [--apply]');
  }
  const set = parseSets(sets);
  const app = await NestFactory.createApplicationContext(CoreModule, { logger: ['error'] });
  const db = app.get<Db>(DB_TOKEN);
  try {
    const entitlements = new EntitlementService(db, app.get(AuditService));
    const result = await amendEntitlements(db, entitlements, {
      projectCode: args.project, filter: { country: args.country, method: args.method, currency: args.currency, direction: args.direction },
      set, actorEmail: args.actor, note: args.note, apply, context: cliContext('entitlement-amend'),
    });
    if (result.length === 0) console.log(`nothing to do: every matching ${args.project} grant already has these values`);
    for (const r of result) {
      const changes = Object.entries(r.changes).map(([f, c]) => `${f} ${c.from ?? 'open'} -> ${c.to ?? 'open'}`).join(', ');
      console.log(`${r.applied ? 'amended' : 'would amend'} ${r.route}: ${changes}${r.sequence ? ` (version #${r.sequence})` : ''}`);
    }
    if (!apply && result.length) console.log('dry run: checked against the grant rules, nothing changed; add --apply to open these versions');
  } finally {
    await app.close();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
