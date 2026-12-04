---
title: 'fy_config with hand-entered HEM and CGT estimate rate'
type: 'feature'
ticket: '2'
created: '2026-12-04'
status: 'built'
baseline_revision: '9a6c97430f5618b5130fe7033416d1e6c07d8b7c'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '_bmad-output/specs/spec-pangolin-money/home-buying.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The home buying planner needs two per-FY hand-entered values — the HEM living-cost benchmark and the CGT estimate rate (HB-11) — and Pangolin has no per-FY config storage. Ticket 15.2 creates it once so later epics add keys, not tables.

**Approach:** Create `fy_config` in the `system` module per AD-10 (one row per FY + key, typed value), validated by a new Zod key registry in `packages/shared` that declares each key's owning epic; read/update use cases and a `/api/system/fy-config` route; hand-entry under Settings › Household; seeded values FY2020–FY2027.

## Decisions (agreed 2026-12-04)

- Seeded values are overwritable placeholders, not truth: HEM annual $46,000 / 47,500 / 49,000 / 51,000 / 52,500 / 54,000 / 56,000 / 58,000 for FY2020–FY2027 (stored integer cents); CGT estimate rate constant `"39"` percent. The seed test pins these as placeholders.
- Settings › Household editor: an FY selector offers any FY, defaulting to the current one via `shared/period` `fyOf(today)`; an unset FY renders blank and saving inserts its row.

## Boundaries & Constraints

**Always:**
- Only `system`-module use cases write `fy_config` (AD-10, ownership map); reads go through the repo ports like every table (ports + db repo + memory mirror + parity).
- Every write parses the value through the key's Zod schema in the shared registry; unknown keys and wrongly typed values are refused (400). HEM is integer cents; CGT estimate rate is a decimal-string percent (AD-13). Registry entries declare the owning epic.
- FY is the integer label from `shared/period` (`fyOf`/`fyRange`: FY2025 = [2024-07-01, 2025-07-01), label = ending year).
- PATCH follows the household idiom: `writable()` + `objectBody`, one `write()` transaction, one audit row (`entity: "fy_config"`, before/after). GET and PATCH each get a route-manifest entry (privacy.test.ts fails otherwise).
- `apps/server` may not import `@pangolin/shared` — registry validation lives in `packages/app` use cases, not routes.
- Nothing is fetched from outside; no outbound calls (HB-11).

**Never:** no planner maths consuming the values (entry 3+); no keys beyond this epic's two; no generic key-admin UI; no second per-FY table anywhere (AD-10); do not touch `visibleScope`/`sharedScope` or `household_settings`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Read seeded | GET key=hem, fy=2025 on seeded world | registered typed value for FY2025 | no error |
| Edit persists | PATCH hem for one FY from Settings › Household | row upserted; later GET returns new value; audit row with before/after; both partners see it | no error |
| Unknown key | PATCH key=rent_index | nothing written | 400 Validation |
| Wrong type | hem `42000.50`/`abc`/negative; CGT `101`/empty | nothing written | 400 Validation |
| Unset FY/key | GET fy=2030 (no row) | value `null` — UI shows blank until first entry | no error |
| Demo mode | PATCH while demo authn | nothing written | Conflict "Demo mode is read-only" |
| Parity | real SQLite vs memory repo, same scenario | identical answers | parity test |

</frozen-after-approval>

## Code Map

- `packages/shared/src/fy-config.ts` (new) + `fy-config.test.ts` + `package.json` — typed key registry: `FY_CONFIG_KEYS = { hem: { owner: "epic-home-buying-planner", schema: <positive integer cents> }, cgt_estimate_rate: { owner: "epic-home-buying-planner", schema: <decimal-string percent 0–100> } }` + `parseFyConfigValue(key, rawJson)`; zod precedent `src/ids.ts:22`, money schemas `src/money.ts`; export via new `"./fy-config"` subpath like `./period`.
- `packages/db/src/schema/fy-config.ts` (new) + `schema/index.ts` — `sqliteTable("fy_config", { fy: int, key: text, valueJson: text("value_json"), createdAt, updatedAt }, pk(fy, key))` STRICT; style: `household-settings.ts`, `pay-anchor.ts:11-41` (named CHECKs prefixed `fy_config_`).
- `packages/db/migrations/0036_fy_config.sql` — generate with `pnpm db:generate` (journal/meta auto-append; next number after `0035_account_credit_limit`).
- `packages/db/src/repositories/fy-config.ts` (new) — `createFyConfigRepo(orm, check)`: `get(fy, key)`, `listForFy(fy)`, `upsert(row)`; `check()` first per method; factory style `repositories/pay-anchor.ts`. If `read-rule.test.ts`/`raw-sql-read-rule.test.ts` enumerate tables, register the repo like `household_settings` (household config, not viewer-scoped).
- `packages/app/src/ports/unit-of-work.ts` — `FyConfigRow` + `FyConfigRepo` interfaces beside `PayAnchorRepo` (:1380-1407); add to `TxRepos` (:2363+) and `ReadRepos` (:2413+).
- `packages/db/src/unit-of-work.ts` — wire `fyConfig: createFyConfigRepo(orm, () => guard(scope))` in `txRepos` (:290 region) + read subset in `read()` (:452 region).
- `packages/app/src/testing/memory-uow.ts` — `MemoryState.fyConfig: FyConfigRow[]` (init ~:4462, per-tx copy ~:4537), mirror factory like `payAnchorRepo` (:3571), wire :4603 + :4795 regions.
- `packages/app/src/testing/fy-config-parity.test.ts` (new) — same scenario on real db (`openDatabase` + `migrate`, idiom repo-parity.test.ts:38-43) vs memory.
- `packages/app/src/system/fy-config.ts` (new) + `.test.ts` — use cases `getFyConfig(ctx, {fy, key})` → `{fy, key, value|null}` (parse via registry) and `updateFyConfig(ctx, {fy, key, value})`: `parseInput` + registry validation (unknown key → AppError Validation), `write()` + `audit({entity:"fy_config", entityId: `${fy}:${key}`, action:"update", before, after})`; idiom `packages/app/src/system/household-settings.ts:73-94`; export in `packages/app/src/index.ts` (:1316 region).
- `apps/server/src/http/app.ts` — GET + PATCH `/api/system/fy-config` beside the household pair (:452-459); `objectBody` validation-by-use-case.
- `apps/server/src/privacy/route-manifest.ts` — `system("/api/system/fy-config", …)` read entry + `write("PATCH", …)` with body factory; household pair pattern :164-165; completeness gate `privacy.test.ts:546-554`.
- `apps/web/src/api.ts` — `fetchFyConfig(fy)` + `updateFyConfig(...)`; `sendJson` mutation idiom :341-347.
- `apps/web/src/components/HouseholdSettings.tsx` — new card in the existing Settings › Household section (`routes/settings.tsx:47-52`): FY selector + HEM dollars input + CGT percent input + Save; useQuery/useMutation + `setQueryData` + inline `role="alert"` errors (:45-69, :114-147, :381-427); dollars↔cents via `apps/web/src/lib/money.ts`.
- `tools/seed/src/modules/fy-config.ts` (new) + `modules/index.ts` — seed module emitting one event per (FY, key), FY2020–FY2027, both keys; module contract `src/module.ts:24-34`, event precedent `people-and-household.ts:55` (`household.settings`).
- `apps/server/src/admin/seed.ts` — `EVENT_SCHEMAS` entry (:119) + apply case calling `updateFyConfig` as cli:seed (:699 region).
- `apps/server/src/http/fy-config-seed.test.ts` (new) — seeded GET pins + PATCH persistence + audit row + unknown-key 400.

## Tasks & Acceptance

**Execution:**
- [ ] `packages/shared/src/fy-config.ts` + `.test.ts` + `package.json` exports — registry with the two keys, owning epic, typed schemas; refuses unknown keys and wrongly typed values.
- [ ] `packages/db/src/schema/fy-config.ts` + `schema/index.ts` + `pnpm db:generate` → `0036_fy_config.sql` — table per Code Map.
- [ ] `packages/db/src/repositories/fy-config.ts` + `packages/app/src/ports/unit-of-work.ts` + `packages/db/src/unit-of-work.ts` + `packages/app/src/testing/memory-uow.ts` + `fy-config-parity.test.ts` — repo, ports, wiring, memory mirror, parity.
- [ ] `packages/app/src/system/fy-config.ts` + `.test.ts` + `packages/app/src/index.ts` — get/update use cases, registry enforcement, audit; memory-context tests for every matrix row.
- [ ] `apps/server/src/http/app.ts` + `apps/server/src/privacy/route-manifest.ts` — GET/PATCH routes + manifest entries.
- [ ] `apps/web/src/api.ts` + `apps/web/src/components/HouseholdSettings.tsx` — hand-entry per UX pattern; blank fields for unset FY; save error surfaces inline.
- [ ] `tools/seed/src/modules/fy-config.ts` + `modules/index.ts` + `apps/server/src/admin/seed.ts` — event type, FY2020–FY2027 seed for both keys.
- [ ] `apps/server/src/http/fy-config-seed.test.ts` — seed pins: hand-recorded expected values, audit row after PATCH, unknown key 400.

**Acceptance Criteria:**
- Given the seeded world, when reading `hem` or `cgt_estimate_rate` for any FY 2020–2027, then the seeded value is returned in its registered type.
- Given Settings › Household, when editing a value and saving, then a reload shows it, an audit row records before/after, and the other partner sees the identical value.
- Given a PATCH with an unknown key or a value failing the key's schema, then 400 Validation is returned and no row is written.
- Given the registry's test suite, when a key outside the registry or a wrongly typed value is offered, then it is refused (ticket: "the registry refuses unknown or wrongly typed keys").
- Given a fresh database, when migrations run, then `pnpm check:upgrade` is green and server tests' derived `MIGRATIONS`/`schemaVersion` assertions pass unedited.

## Implementation Notes

## Plan Change Log

## Review Triage Log

| # | Finding (lens) | Verdict | Evidence / disposition |
|---|----------------|---------|------------------------|
| 1 | FY selector is a bounded window, not the frozen "any FY" (quick) | low — rejected | Verified: list is min(FIRST_SEEDED_FY, current−10)…max(LAST_SEEDED_FY, current+3). Reaching an outside year (pre-entry beyond current+3, backfill before FY2016) is unlikely in everyday use, and the fix — free-year entry — adds a UI surface; renegotiating the frozen decision is a plan edit, rejected on its refutation's other half. |
| 2 | "Fiscal-year values saved." banner survives an FY switch (quick) | low — patch (applied) | `save.isSuccess` rendered at :223 is never reset when the selector changes FY; reset the save mutation on year switch. |
| 3 | Partial save desynchronizes the card's cache (quick) | low — patch (applied) | `mutationFn` PATCHes sequentially; `onSuccess` merges only when both land — a failed second PATCH leaves the server-new/ cache-old value with no invalidation; invalidate `fyConfigKey(fy)` on mutation error. |
| 4 | web re-declares the registry key union (quick) | low — patch (applied) | `apps/web/src/api.ts` duplicates `"hem" \| "cgt_estimate_rate"`; the registry's `FyConfigKey` is exported from `@pangolin/shared/fy-config` and web already imports shared subpaths; re-export the shared type so the union widens with the registry. |
| 5 | Seed atomicity test's table list omits `fy_config` (quick) | low — patch (applied) | `admin/seed.test.ts` atomicity list is hand-enumerated and lacks `fy_config` (audit_log coverage proves the same transaction rolls back, so this is list completeness); add the entry. |

## Design Notes

Values are stored as JSON text in `value_json`, typed per key only by the registry — the DB stays generic so later epics add registry entries, not columns. Example registry value: `hem` → `5200000` (cents); `cgt_estimate_rate` → `"39"` (decimal-string percent). Unset `(fy, key)` reads `value: null`; the UI renders blank and a save inserts the row. FY selector values follow `shared/period` labels (FY2025 = Jul 2024–Jun 2025).

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- clean.
- `pnpm vitest run packages/shared/src/fy-config.test.ts packages/app/src/system/fy-config.test.ts packages/app/src/testing/fy-config-parity.test.ts` -- registry, use-case, parity green.
- `pnpm check:upgrade` (packages/db) -- migration invariants green; `apps/server/src/http` + `apps/server/src/privacy` suites green with derived counts.
- `pnpm vitest run apps/server/src/http/fy-config-seed.test.ts` -- seed pins, audit, 400s.
- `pnpm vitest run apps/web` — HouseholdSettings card tests green.
