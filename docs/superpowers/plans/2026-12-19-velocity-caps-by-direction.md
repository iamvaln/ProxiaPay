# Velocity caps by direction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Velocity caps become required with per-currency defaults on disbursement routes and optional (open when empty) on collection routes; they become the platform's own (hidden from the project), a cap reached alerts the platform, and a collection-surge health measure watches open routes.

**Architecture:** The four cap columns of `entitlement_version` become nullable (null = open). The grant service enforces the direction rules and the ordering rules; the resolver skips an open cap and raises or clears a cap alert. Caps leave every project-facing surface: `GET /v1/settings`, the client route view, and the refusal's details. Default disbursement caps live in `DEFAULT_SETTINGS` (overridable through `platform_setting`) and reach the console on each route of `GET /console/configuration/routes`. The health service gains a collection volume measure that alerts on a surge.

**Tech Stack:** NestJS 11, Kysely, PostgreSQL 16 (plain SQL migrations), zod; React 19 + Vite console; Vitest (+ Testing Library, jsdom opt-in per file).

**Spec:** `docs/spec/functional-specification.md` §3.4, §8.5, §13.5, §14.7; `docs/spec/console-specification.md` §6.2 (grant form), §10.2; `docs/spec/api-reference.md` §5.8 — as changed by PR #16 (`specs/velocity-caps-by-direction`, commits 98a6e38, c701f2f and c7ebf44). This branch is cut from that one.

## Global Constraints

- A cap is the ceiling on one project's traffic on one route: `count_24h`, `value_24h`, `count_30d`, `value_30d`. Values are integers in the route currency's minor units.
- Disbursement route: all four caps required. Collection route: each cap optional; `null` means open.
- A cap that is set is a whole number `>= 1`. `count_30d >= count_24h` and `value_30d >= value_24h` when both are set. `value_24h >= ` the entitlement's effective maximum transaction amount when set.
- Default disbursement caps (§14.7): counts 200 (24 h) and 4,000 (30 d) in every currency. Values, in major units: XAF 2,000,000 / 40,000,000; XOF 2,000,000 / 40,000,000; GNF 30,000,000 / 600,000,000; CDF 10,000,000 / 200,000,000; USD 3,500 / 70,000. Store them in minor units (CDF and USD have exponent 2).
- A currency with no default value cap starts with its value fields empty and required. The platform never converts one currency's figure into another's.
- Succeeded and in-flight transactions consume a cap; failed and expired ones release it (unchanged).
- Caps are the platform's own: never shown to the project, not in its console, not in `GET /v1/settings`, not in a refusal. A `VELOCITY_*` refusal carries `details.resets_at` only.
- A refusal raises one alert per project, route and window: category `security`, severity `critical` on a disbursement route; category `service_health`, severity `warning` on a collection route. The next transaction the cap lets through clears it. Alerts reach the platform's groups only.
- Entitlement versions stay append-only: an amendment is a new version.
- Every new console string exists in English and French (`apps/console/src/lib/i18n.ts`). Client views never name a provider.
- Never stage `.claude/`, `docs/provider-integration-playbook.md`, `apps/console/vite.demo.config.mjs`.
- Run test files one or two at a time (each under 3 min): `cd apps/api && rtk proxy npx vitest run <file>`. API tests need `TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5433/proxiapay_test_links`.

## Rulings made for this plan

- **"Maximum transaction amount" for the `value_24h` rule** is the effective one: the lower of the entitlement's `maximum_amount` (when set) and the route version's. That is the largest single transaction the grant can carry.
- **The direction checks run in the service**, not in zod: zod only says "a whole number >= 1, or null". The service knows the route's direction and refuses with `fieldInvalid(<field>, …)`, naming the field.
- **Sandbox auto-entitlement keeps its own caps** (`SANDBOX_LIMITS` in `client-projects.service.ts`: 1000 / 100,000,000 on every cap, both directions). They satisfy every rule and keep the sandbox generous. Not changed.
- **Collection surge** (§8.5), with two new settings: `health.collection_surge_multiple` = 3 and `health.collection_surge_min_count` = 20. Over the last hour, per project and collection route, a surge is: at least `min_count` transactions created, and either the count above `multiple` × its hourly baseline, or (when a value baseline exists) the value above `multiple` × its hourly baseline. The baseline is the preceding 7 days' total divided by 168. A route with no history has a baseline of 0, so 20 collections in its first hour alert.
- **Amending prefills the current version**, never the defaults: defaults fill the form only when the selected route has no grant yet for this project.
- **Cap alert mechanics**: fingerprint `velocity:<entitlement_id>:<window>` (window `24h` or `30d`); raised with `this.db` (never the confirming transaction, which rolls back on the refusal) and awaited inside a try/catch so an alert failure never changes the refusal; on a passing check, both windows' fingerprints are cleared. Action reference `/projects/<project_id>?tab=routes`. Detail carries window, cap, count or value used, and currency: the platform sees the figures, the project never does.
- **Removing `velocity` from `GET /v1/settings`** is safe for MonJeton, which reads only the `VELOCITY_*` codes (checked 2026-12-19).

## Review Focus

1. Amending an existing disbursement grant: the form must show the current caps, not reset them to the defaults (Task 4 test `amending a grant starts from its current caps, not the defaults`).
2. Value fields in a currency with decimals: typing `3500` on a USD route sends `350000` (Task 4 test `a USD value cap is typed in dollars and sent in cents`).
3. Clearing a collection cap on amendment saves it open (`null`), never `0` (Task 4 test `an emptied collection cap is sent as null`; Task 1 test `a collection grant saves an empty cap as open`).
4. A route in a currency without defaults: counts prefilled, value fields empty and required (Task 3 test `a currency without default values gets counts only`; Task 4 test `a currency without default values leaves the value caps to fill`).
5. Mixed caps: an open count cap beside a set value cap still refuses on value (Task 2 test `an open count cap does not lift a set value cap`).
6. A burst of refusals on one cap: one alert, its count advancing, not one email per refusal (Task 2 test `a hundred refusals raise one alert`).

---

### Task 1: Nullable caps and the grant rules

**Files:**
- Create: `apps/api/migrations/0007_velocity_caps_by_direction.sql`
- Modify: `apps/api/src/db/schema.generated.ts` (the four columns become `number | null` / `Int8 | null`)
- Modify: `apps/api/src/console-api/entitlement.service.ts` (schema lines 14–17; `grantOrAmend` at line 83)
- Test: `apps/api/src/console-api/entitlement-caps.test.ts` (new)

**Interfaces:**
- Produces: `entitlementInputSchema` caps typed `number | null` (`z.number().int().min(1).nullable().default(null)`); `EntitlementService.grantOrAmend` refuses per the rules below with `fieldInvalid(field, message)`.

- [ ] **Step 1: Write the failing tests** in `entitlement-caps.test.ts`, on the test database, using the existing test context helpers (`apps/api/src/test/context.ts`) to create a project and one collection and one disbursement XAF route whose version maximum is 1,000,000:
  - `a collection grant saves an empty cap as open` — grant with `count_24h: null, value_24h: 5_000_000, count_30d: null, value_30d: null` → the open version has `count_24h === null`, `value_24h === 5_000_000`.
  - `a disbursement grant refuses an empty cap and names it` — `value_30d: null` → rejects with code `FIELD_INVALID`, `details.field === 'value_30d'`.
  - `a cap of zero is refused` — `count_24h: 0` on either direction → `FIELD_INVALID` (zod), field `count_24h`.
  - `a 30-day cap below its 24-hour cap is refused` — `count_24h: 10, count_30d: 5` → `FIELD_INVALID`, field `count_30d`; same for values, field `value_30d`.
  - `a 24-hour value cap below the largest transaction is refused` — disbursement, `maximum_amount: null`, `value_24h: 999_999` (route max 1,000,000) → `FIELD_INVALID`, field `value_24h`; with `maximum_amount: 500_000`, `value_24h: 500_000` is accepted.
  - `the ordering rules skip an open cap` — collection, `count_24h: null, count_30d: 3` → accepted.

- [ ] **Step 2: Run them to see them fail**

Run: `cd apps/api && TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5433/proxiapay_test_links rtk proxy npx vitest run src/console-api/entitlement-caps.test.ts`
Expected: FAIL (nulls refused by the NOT NULL columns and by zod).

- [ ] **Step 3: Write migration 0006**

For each of `count_24h`, `value_24h`, `count_30d`, `value_30d` on `entitlement_version`: `DROP NOT NULL`, drop the existing `>= 0` check, add `CHECK (<col> IS NULL OR <col> >= 1)`. Find the check names with `\d entitlement_version` on the test database (Postgres names them `entitlement_version_<col>_check`). Every current row has caps `>= 1` on production and the sandbox (checked 2026-12-19), so the new checks validate in place. Comment the migration's head in the style of 0005.

- [ ] **Step 4: Update the schema types and the service**

`schema.generated.ts`: the four columns nullable. `entitlementInputSchema`: the four caps `z.number().int().min(1).nullable().default(null)`. In `grantOrAmend`, after reading the route (direction, route version maximum): refuse an empty cap on a disbursement route; refuse `count_30d < count_24h` and `value_30d < value_24h` when both set; refuse `value_24h < min(input.maximum_amount ?? route max, route max)` when `value_24h` is set. Messages in plain English naming the rule, e.g. "A disbursement route needs all four caps." / "The 30-day cap cannot be below the 24-hour cap." / "The 24-hour value cap cannot be below the largest transaction this grant allows."

- [ ] **Step 5: Run the tests**, then `npx tsc --noEmit -p tsconfig.json` in `apps/api`. Expected: PASS; type errors elsewhere are Task 2's (note them, do not fix here unless trivial).

- [ ] **Step 6: Commit**

```bash
git add apps/api/migrations/0007_velocity_caps_by_direction.sql apps/api/src/db/schema.generated.ts apps/api/src/console-api/entitlement.service.ts apps/api/src/console-api/entitlement-caps.test.ts
git commit -m "Velocity caps: required on payouts, optional on payins, each at least one"
```

### Task 2: Open caps at payment, caps hidden from the project, a cap reached alerts the platform

**Files:**
- Modify: `apps/api/src/routes/route-resolver.ts` (`ResolvedLimits` lines 23–31, `resolveLimits` 266–276, `checkVelocity` 178–197, `settingsForProject` velocity at 238); inject `AlertService` (check the routes module imports the alerts module, or provide it)
- Modify: `apps/api/src/payment-links/links.service.ts:15-18`, `apps/api/src/payment-links/public-view.ts:117-124` (types only)
- Modify: `apps/api/src/console-api/client-views.ts:44,122` (the four caps removed from the client route view)
- Modify: `apps/api/src/docs/openapi.ts:58` (settings description), `apps/api/assets/docs.html` lines ~166 and ~188 (the guide stops listing velocity caps among what a project holds and reads)
- Test: `apps/api/src/routes/velocity-open.test.ts` (new); extend `apps/api/src/console-api/client-views.test.ts`

**Interfaces:**
- Consumes: nullable cap columns (Task 1).
- Produces: `ResolvedLimits.count24h | value24h | count30d | value30d: number | null`; `GET /v1/settings` routes without `velocity`; client route view `limits` = `{ minimum_amount, maximum_amount }` only; `VELOCITY_*` details = `{ resets_at }`.

- [ ] **Step 1: Write the failing tests** in `velocity-open.test.ts` (test DB, a collection route and a project entitled with chosen caps, transactions inserted directly in `succeeded` state as the existing velocity tests do — find them with `grep -rn VELOCITY_COUNT_EXCEEDED apps/api/src --include='*.test.ts'`):
  - `an open cap never refuses` — all four caps null, 50 succeeded transactions in the last hour → `checkVelocity` resolves.
  - `an open count cap does not lift a set value cap` — `count_24h: null, value_24h: 10_000`, existing total 9,000, new amount 2,000 → rejects `VELOCITY_VALUE_EXCEEDED`, `details.window === '24h'`.
  - `a refusal tells the project when to retry and nothing about the cap` — the error's `details` deep-equals `{ resets_at: <ISO string> }`.
  - `settings never carry the caps` — `GET /v1/settings` → no route has a `velocity` key.
  - `a payout cap reached raises a critical security alert` — disbursement route, refusal → one open alert, fingerprint `velocity:<entitlement_id>:24h`, category `security`, severity `critical`, `detail.cap` set.
  - `a payin cap reached raises a warning` — collection route → category `service_health`, severity `warning`.
  - `a hundred refusals raise one alert` — 100 refused checks → one alert row, `occurrence_count === 100`.
  - `the next transaction let through clears it` — raise the cap (new version) and pass a check → alert status `cleared`.
  In `client-views.test.ts`: `a client never sees its caps` — the route view's `limits` has exactly `minimum_amount` and `maximum_amount`.

- [ ] **Step 2: Run them to see them fail.** Expected: FAIL (null compared as 0 refuses every confirmation).

- [ ] **Step 3: Implement.** `checkVelocity` skips a comparison whose cap is `null`, and skips the window's query entirely when both its caps are `null`. Before throwing, raise the cap alert per the ruling; after both windows pass, clear both fingerprints. Refusal details become `{ resets_at }`. Thread `number | null` through `resolveLimits` and the links code. Drop `velocity` from `settingsForProject` and the caps from the client route view. In `openapi.ts` and `docs.html`, remove velocity from what the settings carry; keep the `VELOCITY_*` row ("Wait until `details.resets_at`").

- [ ] **Step 4: Run the two test files, then `npx tsc --noEmit` in `apps/api`.** Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/routes apps/api/src/payment-links/links.service.ts apps/api/src/payment-links/public-view.ts apps/api/src/console-api/client-views.ts apps/api/src/console-api/client-views.test.ts apps/api/src/docs/openapi.ts apps/api/assets/docs.html
git commit -m "Caps are the platform's own: open caps skipped, hidden from the project, a cap reached alerts"
```

### Task 3: Default disbursement caps, per currency

**Files:**
- Modify: `apps/api/src/seed/catalogue.ts` (`DEFAULT_SETTINGS`, line 83)
- Create: `apps/api/src/routes/default-caps.ts`
- Modify: `apps/api/src/console-api/route.service.ts` (`list`, line 50)
- Modify: `apps/api/src/cli/smoke.ts:80`, `apps/api/src/cli/seed-lists.ts:67`
- Test: `apps/api/src/routes/default-caps.test.ts` (new)

**Interfaces:**
- Produces:
  - setting `entitlement.default_disbursement_caps`: `{ count_24h: 200, count_30d: 4000, value_24h: { XAF: 2_000_000, XOF: 2_000_000, GNF: 30_000_000, CDF: 1_000_000_000, USD: 350_000 }, value_30d: { XAF: 40_000_000, XOF: 40_000_000, GNF: 600_000_000, CDF: 20_000_000_000, USD: 7_000_000 } }` (minor units).
  - `defaultCaps(setting: unknown, direction: 'collection' | 'disbursement', currency: string): { count_24h: number; value_24h: number | null; count_30d: number; value_30d: number | null } | null` — `null` on a collection route; a value is `null` for a currency missing from the setting.
  - each row of `GET /console/configuration/routes` gains `currency_exponent: number` and `default_caps` (the result above).

- [ ] **Step 1: Write the failing tests** in `default-caps.test.ts` (pure, no DB):
  - `a payout route in XAF starts from 200 and 2,000,000 a day, 4,000 and 40,000,000 a month` → `{ count_24h: 200, value_24h: 2_000_000, count_30d: 4000, value_30d: 40_000_000 }`.
  - `USD and CDF values are in cents` → USD `value_24h === 350_000`, CDF `value_30d === 20_000_000_000`.
  - `a payin route has no defaults` → `null`.
  - `a currency without default values gets counts only` → currency `'GHS'` → `{ count_24h: 200, value_24h: null, count_30d: 4000, value_30d: null }`.
  - `a malformed setting yields counts and values as null rather than throwing` → `defaultCaps('x', 'disbursement', 'XAF')` → all four `null`.

- [ ] **Step 2: Run to see them fail.** Expected: FAIL (module missing).

- [ ] **Step 3: Implement** `default-caps.ts` and the setting. In `route.service.ts` `list`, read the setting once through `SettingsService.all()` (inject it; the module already provides `SettingsService` — check `console-api` module providers) and add `currency_exponent` (join `currency`) and `default_caps` per row. Align `smoke.ts` and `seed-lists.ts` disbursement grants to the XAF defaults; leave their collection grants as they are.

- [ ] **Step 4: Run** `default-caps.test.ts` and the existing route list test (`grep -rln "configuration/routes" apps/api/src --include='*.test.ts'`). Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/seed/catalogue.ts apps/api/src/routes/default-caps.ts apps/api/src/routes/default-caps.test.ts apps/api/src/console-api/route.service.ts apps/api/src/cli/smoke.ts apps/api/src/cli/seed-lists.ts
git commit -m "Default payout caps per currency, carried on each route for the grant form"
```

### Task 4: The grant form, by direction

**Files:**
- Modify: `apps/console/src/pages/ProjectDetail.tsx` (`GrantForm` 233–290; entitlement summary line 76; client routes: remove the velocity column at line 314)
- Modify: `apps/console/src/lib/i18n.ts`
- Test: `apps/console/src/pages/ProjectDetail.test.tsx`

**Interfaces:**
- Consumes: route rows with `direction`, `currency_code`, `currency_exponent`, `default_caps`, `minimum_amount`, `maximum_amount` (Task 3); grants in `data.entitlements` with nullable caps (Task 2); `toMinor(text, exp)` from `lib/format.ts`.

- [ ] **Step 1: Write the failing tests** in `ProjectDetail.test.tsx` (stubbed fetch, as the file already does):
  - `a payout route fills the four caps with its defaults and requires them` — select an XAF disbursement route → inputs show `200`, `2000000`, `4000`, `40000000`, each `required`.
  - `a payin route leaves the caps empty, optional, reading open` — select a collection route → four empty inputs, not `required`, placeholder `open`.
  - `an emptied collection cap is sent as null` — submit with `value_30d` empty → POST body `value_30d === null`.
  - `a USD value cap is typed in dollars and sent in cents` — USD disbursement route (exponent 2), type `3500` in the 24 h value → body `value_24h === 350000`.
  - `a currency without default values leaves the value caps to fill` — route with `default_caps.value_24h === null` → counts `200`/`4000`, value inputs empty and `required`.
  - `amending a grant starts from its current caps, not the defaults` — project already holds a grant on the selected disbursement route with `count_24h: 50` → the input shows `50`.
  - `the form is grouped as amount limits, velocity caps, fee overrides` — the three headings render, and the caps grid has the column headers `Rolling 24 hours`, `Rolling 30 days` and row headers `Maximum transactions`, `Maximum total value`.
  - `the entitlement list reads open for an open cap` — a grant with `count_24h: null` renders `open` in the velocity cell.
  - `a client's routes show no caps` — client session, routes tab → no `Velocity` column header and no cap figures.

- [ ] **Step 2: Run to see them fail.** `cd apps/console && rtk proxy npx vitest run src/pages/ProjectDetail.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Implement the form.** Three `<fieldset>` groups with `<legend>`: *Amount limits* (minimum and maximum, each labelled with the currency and typed in major units through `toMinor`, empty → `null`), *Velocity caps* (a 2×2 table: columns Rolling 24 hours / Rolling 30 days, rows Maximum transactions / Maximum total value; value cells labelled with the currency and typed in major units), *Fee overrides* (the existing fields). On route change: if the project already holds a grant on that route, fill from its open version; else on a disbursement route fill from `default_caps` (value fields shown in major units, empty when `null`); else empty. Disbursement → all four `required`; collection → none required, placeholder `open`, empty → `null`. Beneath the grid, the rule line. Copy (EN / FR):
  - legends: "Amount limits" / "Limites de montant"; "Velocity caps" / "Plafonds de volume"; "Fee overrides" / "Frais spécifiques"
  - grid: "Rolling 24 hours" / "24 heures glissantes"; "Rolling 30 days" / "30 jours glissants"; "Maximum transactions" / "Nombre maximum de transactions"; "Maximum total value" / "Valeur totale maximum"
  - placeholder: "open" / "ouvert"
  - rule: "A transaction is refused once any ceiling set is reached. Succeeded and in-flight transactions count towards a ceiling; failed and expired ones release it." / "Une transaction est refusée dès qu'un plafond renseigné est atteint. Les transactions réussies et en cours comptent dans le plafond ; celles échouées ou expirées le libèrent."
  In the entitlement summary (line 76), a `null` cap reads `open` / `ouvert`. The client routes table loses its velocity column.

- [ ] **Step 4: Run the test file, then the whole console suite and `npx tsc --noEmit`.** Expected: PASS (316 + new).

- [ ] **Step 5: Commit**

```bash
git add apps/console/src/pages/ProjectDetail.tsx apps/console/src/pages/ProjectDetail.test.tsx apps/console/src/lib/i18n.ts
git commit -m "Grant form: amount limits, a caps grid by direction with payout defaults, fee overrides"
```

### Task 5: Collection surge, a health measure with its alert

**Files:**
- Modify: `apps/api/src/alerts/health.service.ts`
- Modify: `apps/api/src/seed/catalogue.ts` (two settings)
- Modify: `apps/api/src/console-api/oversight.controller.ts:149-152`
- Modify: `apps/console/src/pages/Oversight.tsx` (`Health`, line 116)
- Test: `apps/api/src/alerts/collection-surge.test.ts` (new); extend the Oversight health console test if one exists (`grep -rln "oversight/health" apps/console/src`)

**Interfaces:**
- Produces: `HealthService.collectionVolumes(): Promise<VolumeMeasure[]>` with `VolumeMeasure = { project_id: string; route_id: string; recent_count: number; recent_value: number; baseline_count_per_hour: number; baseline_value_per_hour: number; currency: string; departed: boolean }`; settings `health.collection_surge_multiple: 3`, `health.collection_surge_min_count: 20`; `GET /console/oversight/health` gains `collection_volume: VolumeMeasure[]`.

- [ ] **Step 1: Write the failing tests** (test DB; insert collection transactions with chosen `created_at`):
  - `twenty collections in the first hour of a new route are a surge` → `departed: true`.
  - `nineteen are not` → `departed: false` (below the minimum count).
  - `a usual hour is not a surge` — 7 days at 10 per hour, then 25 in the last hour → `departed: false` (25 < 3 × 10).
  - `a value surge with an ordinary count is a surge` — 7 days at 20 per hour of 1,000, then 20 in the last hour of 10,000 → `departed: true`.
  - `evaluate raises one alert per project and route and clears it when the hour passes` — fingerprint `health:collection_volume:<project_id>:<route_id>`, category `service_health`, action `/transactions?project=<id>&route=<id>`.
  - `disbursements are not counted` → disbursement traffic gives no row.

- [ ] **Step 2: Run to see them fail.**

- [ ] **Step 3: Implement** one SQL over `transaction` where `direction = 'collection'` and `created_at > now() - interval '8 days'`, grouped by project and route, counting all states (a surge of refused attempts is still a surge). Apply the ruling's formula with the two settings. In `evaluate`, raise or clear per row, title `Collection surge on <project code> · <route label>`. In the console `Health` view, a "Collection volume" table listing departed rows first.

- [ ] **Step 4: Run the tests and `npx tsc --noEmit` in both apps.** Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/alerts apps/api/src/seed/catalogue.ts apps/api/src/console-api/oversight.controller.ts apps/console/src/pages/Oversight.tsx
git commit -m "Health: a collection surge per project and route raises an alert"
```
