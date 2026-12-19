import 'reflect-metadata';
import { loadEnv } from './env';
import { NestFactory } from '@nestjs/core';
import { CoreModule } from '../core.module';
import { DB_TOKEN, type Db } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RouteService } from '../console-api/route.service';
import { lowerRouteMaximum } from '../routes/lower-maximum';
import { cliContext } from './cli-context';

/**
 * Lowers the per-transaction maximum of a currency's existing routes, one new route version each, as the console would.
 * Prints the plan and changes nothing unless --apply is given; a second run finds nothing to do.
 *
 *   npm run route:maximum -- --currency USD --maximum 100000 --actor ada@example.com --note "USD routes allow 1,000.00 a transaction"
 *   npm run route:maximum -- ... --apply
 *
 * --maximum is in the currency's minor units (100000 = 1,000.00 USD).
 */
async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const args = Object.fromEntries(argv.map((a, i, all) => (a.startsWith('--') && a !== '--apply' ? [a.slice(2), all[i + 1] ?? ''] : [])).filter((p) => p.length)) as Record<string, string>;
  const maximum = Number(args.maximum);
  if (!args.currency || !Number.isSafeInteger(maximum) || maximum < 1 || !args.actor || !args.note) {
    throw new Error('usage: --currency CODE --maximum MINOR_UNITS --actor EMAIL --note TEXT [--apply]');
  }
  const app = await NestFactory.createApplicationContext(CoreModule, { logger: ['error'] });
  const db = app.get<Db>(DB_TOKEN);
  try {
    const routes = new RouteService(db, app.get(AuditService), app.get(SettingsService));
    const result = await lowerRouteMaximum(db, routes, { currency: args.currency, maximum, actorEmail: args.actor, note: args.note, apply, context: cliContext('route-maximum') });
    if (result.length === 0) console.log(`nothing to do: no ${args.currency} route allows more than ${maximum}`);
    for (const r of result) console.log(`${r.applied ? 'opened' : 'would open'} ${r.route}: maximum ${r.from} -> ${r.to}${r.sequence ? ` (version #${r.sequence})` : ''}`);
    if (!apply && result.length) console.log('dry run: nothing changed; add --apply to open these versions');
  } finally {
    await app.close();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
