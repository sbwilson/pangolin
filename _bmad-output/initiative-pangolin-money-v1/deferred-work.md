# Deferred Work

### DW-1: pnpm lint fails at baseline 240d5fb with 5 biome errors no ticket owns

origin: migrated from legacy ledger ("story-pdf-statement-upload-encrypted-attachment-storage-and-visual-plan.md"), 2026-11-26
location: apps/web/src/pages/ReviewPage.test.tsx; packages/app/src/imports/set-aside.test.ts; packages/app/src/classify/llm-provider-use-cases.ts; packages/importers/src/index.ts
reason: `pnpm lint` fails at baseline 240d5fb with 5 biome errors (format in `apps/web/src/pages/ReviewPage.test.tsx` and `packages/app/src/imports/set-aside.test.ts`; organizeImports in `packages/app/src/classify/llm-provider-use-cases.ts`, `packages/app/src/imports/set-aside.test.ts`, `packages/importers/src/index.ts`) that no ticket owns.
status: done 2026-11-26
resolution: already resolved: `pnpm lint` exits 0 at HEAD (biome check . --diagnostic-level=error reports nothing; boundaries ok); the five baseline-240d5fb errors were cleared by 754d7c5 (ticket 5.10 hygiene sweep, 'biome 0/0 repo-wide'), which touched ReviewPage.test.tsx and packages/importers/src/index.ts after 240d5fb

Evidence recorded at migration: verified on the baseline commit itself (`biome check` on a worktree at 240d5fb reports the errors — 7 there, 5 remain after story 5.8's own edits); story 5.8 touches none of these files and every file in its diff is biome-clean. All are auto-fixable (`biome check --write`), but fixing them adds four unrelated files to an unrelated ticket's diff.

### DW-2: SPLIT_SOURCES lacks an "import" member, so domain-link's source: "import" branch is unreachable in production

origin: migrated from legacy ledger ("story-merchant-domain-extraction-local-logo-proxy-and-privacy-guar-plan.md"), 2026-11-26
location: packages/app/src/ports/unit-of-work.ts:407
reason: The `classify/domain-link.ts` listener honors `source: "import"` for domain-link + logo-enqueue, but `SPLIT_SOURCES` (`packages/app/src/ports/unit-of-work.ts:407`) has no `"import"` member, so no production write can reach that branch; only a typed-cast direct-listener test covers it. When the import-confirmation flow starts writing through `setSplitField` with an `import` source, land a real end-to-end accept test (link + enqueue) and drop the cast.
status: open
decision: 2026-11-26 Keep open until the import-confirmation flow lands
decision: 2026-11-26 Add import source now — Add "import" to SPLIT_SOURCES (packages/app/src/ports/unit-of-work.ts:410), give it an explicit AD-10 precedence slot in packages/app/src/ledger/provenance.ts (proposed between rule and payee: machine-confirmed import beats payee/activity defaults but loses to user edits and explicit rules), route the import-confirmation payee write through setSplitField with source "import", land a real end-to-end accept test in packages/app/src/classify/domain-link.test.ts (link + logo-enqueue in one transaction) and drop the cast at line 335.

Evidence recorded at migration: Loop-1 review finding 8 (plan Review Triage Log) — `setSplitField` validates `source: z.enum(SPLIT_SOURCES)`; `imports/pdf-review.ts` never writes payees via setSplitField; `domain-link.test.ts:324` casts `source: "import" as unknown as SplitSource`. Suite green 2026-10-28 (186 files / 2712 passed).

### DW-3: e2e/categorise.spec.ts leaves its provider row and the categorise purpose assignment in the e2e database

origin: migrated from legacy ledger ("story-milestone-m2-gate-verification-end-to-end-journey-and-releas-plan.md"), 2026-11-26
location: e2e/categorise.spec.ts
reason: `e2e/categorise.spec.ts` deletes its mock-llm fixture in `afterAll` but leaves its provider row and the `categorise` purpose assignment in the e2e database. Add teardown (DELETE the provider; `PUT /api/llm/purposes/categorise` with `providerId: null` clears the assignment, llm-provider-use-cases.ts:342) once the accounts/axe projects stop sharing mutable provider state.
status: open

Evidence recorded at migration: Quick-lens review finding 7 (plan Review Triage Log). Left deliberately for this release — the axe project's memoized `ensureLlmProvider` reads the same stack-wide provider state, and clearing it mid-suite risks cross-project flakes; the compose e2e DB is disposable.

### DW-4: Cash-flow walk double-counts same-day recorded movements at day 0

origin: migrated from legacy ledger ("story-tracer-bullet-planning-forecast-cash-flow-projection-with-lo-plan.md"), 2026-11-26
location: packages/app/src/accounts/balance.ts:96
reason: Entry 8.2 must reconcile recorded vs projected same-day movements — the walk opens at `balanceAsOf(today)` (already includes today's recorded transactions) and adds projected movements dated today on top, so a same-day recorded pay/bill double-counts the first chart point.
status: done 2026-11-26
resolution: already resolved: packages/app/src/planning/forecast.ts:200-201 — day 0 is balanceAsOf(today) and projected movements run from tomorrow; header comment at forecast.ts:3 states nothing due today is re-projected; fixed by e63edca ('day-0 exact'), verified green via apps/server/src/http/forecast-seed.test.ts:206-208 day-0 mirror walk

Evidence recorded at migration: Loop-1 review triage #1 (plan Review Triage Log); human decision 2026-11-11 accepted the behavior for the tracer (self-corrects next day) and assigned reconciliation to the full cash-flow model. `balanceAsOf` verified = snapshot + transactions through the date (`packages/app/src/accounts/balance.ts:96`).

Resolution claimed in the legacy ledger (carried verbatim; status kept open per the migration manifest — verify against code before trusting): RESOLVED 2026-11-15 by ticket 8.2 — commit e63edca77d069543b4dceb300efb90e3502fa97a ("feat(forecast): funding accounts, series-covered exclusions, allocation debits, day-0 exact"; its body ends day-0 double counting — day 0 carries `balanceAsOf(today)`, projections run from tomorrow) plus migration 0030; `apps/server/src/http/forecast-seed.test.ts` walks every projected point against the seed's day-0-plus-deltas mirror.

### DW-5: Shared-budget household scoping asymmetry can overstate dips (funding-account rules)

origin: migrated from legacy ledger ("story-tracer-bullet-planning-forecast-cash-flow-projection-with-lo-plan.md"), 2026-11-26
location: packages/db/src/repositories/pay-anchor.ts
reason: Shared-budget household scoping — deposits project only from the viewer's own pay anchors while a shared budget is charged to the household anchor's deposit account (possibly the partner's), an asymmetry that can overstate dips; funding-account rules belong to entry 8.2.
status: done 2026-11-26
resolution: already resolved: commit e63edca landed funding-account rules: packages/app/src/planning/forecast.ts:296 charges budget.fundingAccountId ?? scope.accountId; packages/app/src/planning/budgets.ts:200-201 validates fundingAccountId via tx.accounts.findVisible; migration 0030_budget_funding_account.sql exists

Evidence recorded at migration: Loop-1 review triage #2 (plan Review Triage Log, low). `packages/db/src/repositories/pay-anchor.ts` `listVisible` filters to `viewer.personId`; the behavior matches AD-25's default rule and the intent decomposition assigns funding-account rules to entry 8.2.

Resolution claimed in the legacy ledger (carried verbatim; status kept open per the migration manifest — verify against code before trusting): RESOLVED 2026-11-15 by ticket 8.2 — commit e63edca77d069543b4dceb300efb90e3502fa97a landed the assigned funding-account rules (migration 0030_budget_funding_account.sql; each budget charges a `fundingAccountId` validated via `findVisible`), and the walk projects movements only into accounts visible to the viewer, so a shared budget no longer silently overstates a partner's dips.

### DW-6: Merchant-domain-extraction plan frontmatter ticket 9 disagrees with signature entry 5.9

origin: migrated from legacy ledger ("story-tracer-bullet-planning-forecast-cash-flow-projection-with-lo-plan.md"), 2026-11-26
location: _bmad-output/initiative-pangolin-money-v1/tickets/epic-llm-categorisation-pdf/tickets/story-merchant-domain-extraction-local-logo-proxy-and-privacy-guar-plan.md
reason: `_bmad-output/initiative-pangolin-money-v1/tickets/epic-llm-categorisation-pdf/tickets/story-merchant-domain-extraction-local-logo-proxy-and-privacy-guar-plan.md` carries frontmatter `ticket: 9` alongside `signature: '5.9::…'` — the id and the signature's entry disagree; the board owner should reconcile them.
status: done 2026-11-26
resolution: already resolved: plan frontmatter now reads ticket: 9, epic: 5, signature: '5.9::…' (lines 8-14) — the ids agree; commit f2e1895 corrected epic: 11 to epic: 5 per tickets.toml (epic-llm-categorisation-pdf is id 5)

Evidence recorded at migration: Loop-1 review triage #6 (plan Review Triage Log, low). Pre-existing board bookkeeping unrelated to the forecast change; not produced by this build.

Resolution claimed in the legacy ledger (carried verbatim; status kept open per the migration manifest — verify against code before trusting): RESOLVED 2026-11-15 by the ticket-10 sweep — commit f2e1895c873feecec309cb2e4151ebc7c5d7cdec corrected the merchant plan's frontmatter `epic: 11` to `epic: 5` (`tickets.toml` lists epic-llm-categorisation-pdf as id 5; the plan's `ticket: 9` and `signature: '5.9::…'` already agree and stay as they were). No tool reads the `epic:` key — tickets.py reads tickets.toml.

### DW-7: packages/db/src/migrate.test.ts migration list stops at 0031, missing 0032_forecast_assumption_mortgage_terms

origin: migrated from legacy ledger ("story-assumption-chips-with-inline-edit-changed-state-and-reset-plan.md"), 2026-11-26
location: packages/db/src/migrate.test.ts
reason: `packages/db/src/migrate.test.ts` hardcodes the migration list ending at `0031_forecast_assumption` while `0032_forecast_assumption_mortgage_terms.sql` (added in commit 7f2091e, ticket 8.5) exists, so the full-suite test fails on any tree from `7f2091e` onward — a one-line list addition fixes it.
status: done 2026-11-26
resolution: already resolved: packages/db/src/migrate.test.ts:81 lists "0032_forecast_assumption_mortgage_terms"; added by commit 60236f9; `pnpm vitest run packages/db/src/migrate.test.ts` at HEAD passes 35/35

Evidence recorded at migration: reproduced at baseline ac7805f during ticket 8.7's step-03 audit (`pnpm vitest run packages/db/src/migrate.test.ts` → 1 failed | 34 passed); pre-existing, and 8.7's plan forbids touching `packages/db`.

Resolution claimed in the legacy ledger (carried verbatim; status kept open per the migration manifest — verify against code before trusting): RESOLVED 2026-11-14 — added `0032_forecast_assumption_mortgage_terms` to the list in commit 60236f9 (human instruction "push and fix CI"); full `packages/db` suite green locally (328/328).

### DW-8: ledger-perf report-route budget tests measured cold first requests; warm-up fix landed in 0cfd377

origin: migrated from legacy ledger ("story-assumption-chips-with-inline-edit-changed-state-and-reset-plan.md"), 2026-11-26
location: apps/server/src/http/ledger-perf.test.ts
reason: `apps/server/src/http/ledger-perf.test.ts` report-route budget tests (300 ms, story 12.8) measured the first-ever request to each route, so one-off compile/query-plan costs counted against the budget and CI failed at 305–351 ms on runners across three runs while passing locally; a warm request now precedes the timed one in commit 0cfd377, keeping `BUDGET_MS` at 300.
status: done 2026-11-26
resolution: already resolved: apps/server/src/http/ledger-perf.test.ts:245-250 — one untimed warm request precedes each timed budget check, BUDGET_MS stays 300; landed in commit 0cfd377 ('warm report routes before the 300 ms budget check')

Evidence recorded at migration: Run 43569484285 (and its `--failed` rerun) failed only these two tests; both existed and passed at ac7805f, and every commit since is web-only or test-only — runner cold-path variance, not a regression from 8.7. Local: file green 3/3 after the warm request.

Resolution claimed in the legacy ledger (carried verbatim; status kept open per the migration manifest — verify against code before trusting): RESOLVED 2026-11-15 — the warm request landed in commit 0cfd377e1ff91d0eded7c4ccefff7f16dd70af77 ("warm report routes before the 300 ms budget check"), keeping `BUDGET_MS` at 300 with a timed request that no longer pays one-off compile/query-plan costs.

### DW-9: Web bundle ships 1.1 MB of echarts on first load — lazy-import charts or modular echarts/core

origin: migrated from legacy ledger ("story-assumption-chips-with-inline-edit-changed-state-and-reset-plan.md"), 2026-11-26
location: apps/web/src/router.tsx; ForecastCashFlowChart.tsx; ForecastNetWorthChart.tsx; NetWorthTrendChart.tsx; SankeyCard.tsx
reason: The web bundle is one eager entry chunk (router.tsx imports every page statically) and crossed workbox's 2 MiB precache cap; commit 9f056ab splits echarts into its own chunk (entry 989 KB, echarts 1.12 MB), but the real fix is to stop shipping 1.1 MB of echarts on first load — lazy-import the chart components (`React.lazy` + Suspense) or switch to modular `echarts/core` with only the line/bar/sankey renderers, then re-check precache totals.
status: done 2026-11-26
resolution: already resolved: commit f2e1895 lazy-mounts all four charts: apps/web/src/pages/CashFlowPage.tsx:18 (SankeyCard), ForecastPage.tsx:29+34 (ForecastCashFlowChart, ForecastNetWorthChart), NetWorthPage.tsx:17 (NetWorthTrendChart) via lazy(() => …), so echarts is no longer a static entry import

Evidence recorded at migration: Container CI "Build the image" failed at run 43571366519 (`assets/index-B2xdTzvh.js is 2.11 MB, and won't be precached`); last green container build was ticket 8.5 (run 43300471915) before the echarts-backed net-worth charts; `import * as echarts from "echarts"` in `ForecastCashFlowChart.tsx`, `ForecastNetWorthChart.tsx`, `NetWorthTrendChart.tsx`, `SankeyCard.tsx`. After the split, `pnpm --filter @pangolin/web build` succeeds (precache 7 entries, 2.5 MB total) and apps/web is green 506/506.

Resolution claimed in the legacy ledger (carried verbatim; status kept open per the migration manifest — verify against code before trusting): RESOLVED 2026-11-15 by the ticket-10 sweep — commit f2e1895c873feecec309cb2e4151ebc7c5d7cdec lazy-mounts all four chart components at their page mount points (`React.lazy` + `Suspense`, the `PdfStatementCard` idiom) and moves `shortDayLabel` to `lib/forecast-labels.ts` so the cash-flow table and page no longer pull echarts. `pnpm --filter @pangolin/web build`: the entry `index-*.js` has no static echarts import (its only static import is the rolldown runtime; the echarts filename appears solely in the lazy-chunk URL map), echarts emits as its own async chunk that no route fetches on the critical path; workbox still precaches that chunk (globPatterns deliberately unchanged), and every precached file stays under 2 MiB. The `advancedChunks` group is kept — it now shapes that async chunk.

### DW-10: pnpm lint red at baseline from biome diagnostics in apps/server seed tests

origin: migrated from legacy ledger ("story-re-address-an-installed-host-without-editing-env-by-hand-plan.md"), 2026-11-26
location: apps/server/src/http/forecast-seed.test.ts; apps/server/src/http/forecast-assumptions-seed.test.ts
reason: `pnpm lint` is red at the baseline from biome `noNonNullAssertion` errors in apps/server seed tests (`forecast-seed.test.ts`, `forecast-assumptions-seed.test.ts`); clear them so the repo-wide lint gate is green for later tickets (the 8.15 AC1 "all green" only fails on these).
status: done 2026-11-26
resolution: already resolved: commit 7cde9c9 ('chore(lint): clear biome errors and seed-test non-null assertions') cleared the gate: `pnpm lint` exits 0 at HEAD and forecast-seed.test.ts uses the one() guard (e.g. apps/server/src/http/forecast-seed.test.ts:185); remaining noNonNullAssertion hits are warnings, which do not fail the gate

Evidence recorded at migration: The 8.15 diff touches no `apps/server` file (`git diff --name-only 30d2654`), yet `pnpm exec biome lint` on the two untouched seed-test files still reports the `lint/style/noNonNullAssertion` diagnostics — they predate the build; raised by the ticket-15 quick-lens review.

Resolution claimed in the legacy ledger (carried verbatim; status kept open per the migration manifest — verify against code before trusting): RESOLVED 2026-11-18 by ticket 8.12's pre-flight, on human instruction to clear the gate. Correction to the record: what fails `pnpm lint` is two biome FORMAT errors — `deploy/install.test.ts` and `deploy/pangolin.test.ts`, whose hand-written shell snippets from 8.13/8.15 biome wants double-quoted (`biome check . --diagnostic-level=error` at 477d955 reports exactly those two; `biome lint` reports none). `biome check --write` formats them. The `noNonNullAssertion` diagnostics this entry names are warnings (19 in `apps/server/src/http/forecast-seed.test.ts`, 1 in `forecast-assumptions-seed.test.ts`); all 20 are rewritten as a `one()` guard plus the repo's existing `if (x === undefined) throw new Error(...)` idiom, so no assertion is weakened. Verified at this commit: `pnpm lint` green (302 warnings, of which 78 `noNonNullAssertion` remain in files 8.12 does not own — `packages/app`, `packages/domain`, `apps/web`, `goals-seed.test.ts`); `pnpm typecheck` clean; `pnpm exec vitest run deploy/install.test.ts deploy/pangolin.test.ts` 202 passed and the two seed files 11 passed.

- source_plan: `_bmad-output/initiative-pangolin-money-v1/tickets/epic-loans-property/tickets/story-rate-change-proposals-from-set-aside-rows-plan.md`
  summary: `row_interpret` (and its sibling prompts) send JSON schemas with optional properties to `OpenAiAdapter` while it defaults `strictJsonSchema` to `true`, which OpenAI's structured-output mode rejects; nothing in the repo proves a live strict endpoint ever accepted these calls.
  evidence: Pre-existing, not introduced by story 14.6. `packages/llm/src/openai.ts:56` defaults `strictMode` to true and `apps/server/src/llm/create-provider.ts:18` never opts out; `z.toJSONSchema` (verified by dumping `rowInterpretOutputSchema`) leaves `index`, `rowId`, `confidence` and `explanation` out of `required`, exactly as at baseline `c650d5c`. Settle it by one live call to a strict `response_format.json_schema` endpoint (or a recorded wire capture) — if it 400s, the fix belongs in `packages/llm` (express optionality as a `null` type union and list every property in `required`), not in one prompt's schema.
  status: done 2026-11-30 (story 14.11 sweep)
  resolution: The live probe 400ed as feared (`evidence/strict-json-schema-probe-2026-11-30.*`), and the ledger's prescribed fix landed in `packages/llm`: `normalizeSchemaForStrictMode` (`schema-converter.ts`) makes the strict path's wire schema all-required with null-type unions on optionals, and `openai.ts` strips nulls to absent before `safeParse`, so an answer echoing nulls parses identical to an omitted-keys answer. The non-strict prompt-text path and the Anthropic adapter are byte-identical (contract-pinned). Post-fix re-probe of the same `row_interpret` body against `http://strix.net5.co:18080/v1/chat/completions` answered 200 with a parseable answer — capture in `evidence/strict-json-schema-probe-2026-11-30-after-fix.*`.

- source_plan: `_bmad-output/initiative-pangolin-money-v1/tickets/epic-loans-property/tickets/story-privacy-suite-loans-and-properties-plan.md`
  summary: Audit-log before/after JSON can expose a raw split `propertyId` for a property the reader may not see — the audit scrubbing renders names only.
  evidence: Pre-existing, not introduced by ticket 10: `auditSnapshot` snapshots the stored split (viewerless `findStored`), `visibleAudit` admits shared-account rows to the partner, and `setSplits` only required the link visible to the editor at edit time — none of these changed. So a property hidden after the edit still appears by id in older audit JSON that B reads at `GET /api/system/audit`. Settle it with a paired-world step where A edits a B-visible transaction carrying a since-hidden link and B's audit read is asserted, or record it as an accepted decision in the manifest's `knownGaps`.
  status: recorded 2026-11-30 (story 14.11 sweep) — accepted, not fixed
  resolution: Recorded as an accepted decision per the evidence's second option: a third `knownGaps` entry on `read("/api/system/audit")` in `apps/server/src/privacy/route-manifest.ts` (gap: raw split `propertyId` for a since-hidden property in before/after JSON; reason: scrubbing ids out of past audit rows is a product decision). The suite-pinned count in `privacy.test.ts` moved 2→3. No change to the audit read pipeline; a paired-world step remains the path if the product later rejects the acceptance.
- source_plan: `_bmad-output/initiative-pangolin-money-v1/tickets/epic-loans-property/tickets/story-release-and-deploy-plan.md`
  summary: release driver's double cleanup can end a fully green release with exit 1 and a tag-deletion prompt
  evidence: v0.2.11 ran all 12 phases green, then the EXIT-trap's second cleanup pass hit `[ -n "$SUDO_KEEPALIVE_PID" ] && kill ...` (scripts/release.sh:153) with an already-dead pid; under set -Eeuo pipefail the && list returned 1 and fired the ERR trap, asking the operator to delete a healthy release's tag. Fix: `|| true` or an idempotency guard in cleanup; see docs/release-v0.2.11.md Deviation 1.
  status: done 2026-12-24 (v0.2.12 release, driver fix `c8538ac`)
  resolution: Recurred exactly as recorded — v0.2.12 ran all twelve phases green and the second cleanup pass fired the ERR trap after the close-out push (docs/release-v0.2.12.md Deviation 1; the operator answered no and the tag stood). `c8538ac` guards every cleanup() command with `|| true`/`continue`, reaps the keepalive, and clears its PID so the second pass is a no-op.
- source_plan: `_bmad-output/initiative-pangolin-money-v1/tickets/epic-loans-property/tickets/story-release-and-deploy-plan.md`
  summary: v1 has no user-facing property-creation path, so live households cannot populate the Properties card
  evidence: the only writes to the property table are the admin seed (apps/server/src/admin/seed.ts:984); the API exposes GET /api/properties and GET /api/accounts/:id/property only, and the empty Properties card deliberately offers no affordance (apps/web/src/pages/AccountsPage.test.tsx:145). Property detail on the home server is provable only at its empty state (docs/release-v0.2.11.md Deviation 5).
- source_plan: `_bmad-output/initiative-pangolin-money-v1/tickets/epic-home-buying-planner/tickets/story-rate-stress-table-and-stress-check-plan.md`
  summary: axe.spec's `alexSession` trusts an existing `.state/first-session.json` without validating it, so reusing the e2e state dir against a freshly restarted server audits the sign-in page and fails with a confusing "heading not found".
  evidence: Reproduced 2026-12-07 during ticket 15.5's verification: with a session file from the previous evening, `/planning/home-buying` at 320 px found only the Sign-in screen; deleting the file (fresh sign-in) turned the same run green. Fix direction: probe the stored session (GET /api/accounts) before returning it, or have the spec treat an anonymous landing as a sign to refresh and retry once.
  status: done 2026-12-21 (refactor sweep, ticket 10)
  resolution: `e2e/helpers/account.ts` `alexSession` now probes the stored file through `firstSessionValid` (loads it into a fresh context, `GET /api/accounts`; any non-200 or error → delete the file and run the full password+TOTP sign-in), so no consumer can trust a stale session; `e2e/axe.spec.ts` deleted its local copy's trust branch and rides the shared helper, keeping its demo-mode `undefined` return when the server answers an anonymous probe with 200.
- source_plan: `_bmad-output/initiative-pangolin-money-v1/tickets/epic-home-buying-planner/tickets/story-tracer-bullet-borrowing-power-hero-on-shared-data-plan.md`
  summary: The deposit default silently picks the FIRST shared goal whose name matches /deposit/i (15.1 finding 10) — with several deposit goals, or a named one that is not first, the chosen goal (and its name in the `depositSource` tag) is an undocumented ordering accident; no goal picker exists.
  evidence: 15.1 review finding 10, surfaced as an intent gap; `packages/app/src/planning/home-buying.ts` matches `repos.goals.listShared().find((g) => /deposit/i.test(g.name))` and `listShared` (`packages/db/src/repositories/goal.ts`) orders `(priority asc, createdAt asc)` and includes completed goals.
  status: recorded 2026-12-21 (refactor sweep, ticket 10) — accepted, not fixed
  resolution: Accepted as the shipped heuristic and documented at the match site (`home-buying.ts` deposit-default comment): the first `listShared` row matching /deposit/i wins — that is priority-then-creation order, completed goals included. Building a goal picker is a product decision for a future ticket; the heuristic itself stays untouched.
