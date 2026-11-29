---
title: '14.8: Property figures: net cash, LVR, gearing'
type: 'feature'
ticket: '8'
created: '2026-11-29'
status: 'built'
baseline_revision: 'a39a33ca5216688d50e7d3bea8ffd390d8a8009c'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 2
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 14.7 linked money to properties and seeded a full investment property, but nothing computes what it earns: LP-7's value/equity/LVR and LP-8's net cash per month and per July–June FY, months without entered interest reading missing, never estimated. Entry 9's Property detail has no figures source.

**Approach:** Read-only use case `propertyFigures(ctx, propertyId)` folds property-linked splits (rent, running costs, principal) with the loan account's `loan_interest_entry` rows per month and FY; the valuation is the value account's **latest valuation snapshot** (AD-19's property rule — renegotiated at the review checkpoint 2026-11-29: the cash-type `balanceAsOf` would let rent posted after a valuation drift the reported value, equity and LVR), while the loan balance uses `balanceSnapshots.balanceAsOf` at today (home loan is a cash type). The seed enters statement interest for the investment loan's twelve walk months, so the seeded world shows a complete last FY and a gap in the current month.

## Boundaries & Constraints

**Always:** visibility first — `properties.get(ctx.viewer, id)` else NotFound, then only viewer-scoped reads (AD-3). Interest only from `loan_interest_entry`, never ledger "Interest charged" rows (D1/AD-23). Net cash = rent − entered interest − running costs; principal separate, never a cost. Entry maps to the month its `periodEnd` falls in (14.3 bars precedent). FY via `fyOf`/`fyRange` from `@pangolin/shared`. Whole-property figures; share lines are entry 9 (U-4/G2). Ratios BigInt half-away-from-zero (`savingsRatePermille` pattern), money integer cents. Seed event applies through `addLoanInterestEntry` so its audit row rides along (AD-1); seed stays deterministic.

**Never:** no HTTP routes or manifest entries (routes land with entry 9, suite with 14.10); no UI; no schema/migration; don't touch net-worth's `ASSET/LIABILITY_ACCOUNT_TYPES`; no entered interest for the tracer `demo-fortnightly-loan`; never estimate missing months; cost folds exclude splits on the property's `loanAccountId` (its ledger rows would double-count interest and pull principal into costs).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Seeded property, person A | `propertyFigures` | FY2026: 2,750,000 − 3,458,706 − 810,000 = **−1,518,706**; FY2027-to-date: rent 250,000, costs 32,500, interest missing → net missing; gearing negative from FY2026 | — |
| No entry ends in month | Jul 2026 | `enteredInterestCents` null, `netCashCents` null — never zero | — |
| FY with gap month | any window month lacks an entered period | FY `netCashCents` null; `monthsWithoutInterest` lists them | — |
| LVR | 53,258,706 ÷ 86,157,500 | ~618‰ | — |
| No valuation / no loan | no snapshots / `loanAccountId` null | valuation/equity/LVR null; rent/costs/net still fold | — |
| Loan ledger rows (linked) | +350,000×12, −interest×12 | `principalCents` 4,200,000 FY2026; rent/costs/net untouched | — |
| Interest-only month | Jul 2025 entry, rent before window | rent 0, interest 279,000; counts in FY totals | — |
| Invisible property | partner B; value/loan account private | absent | NotFound |

## Decisions (settled at the planning checkpoint, 2026-11-29)

- **Q1 (FY gap months): strict null.** FY `netCashCents` is null while any month in the window (first property-linked activity → today) lacks an entered-interest entry — **empty months included** (renegotiated at the review checkpoint 2026-11-29: a loan's balance accrues interest whether rent flowed or not, so counting only activity months would estimate the empty ones at zero); `monthsWithoutInterest` names the gaps and entry 9 renders the missing state. Chosen over partial-sum-with-flag to honor "never estimate".
- **Length gate:** 2,439 tokens, above the 1,600 guideline — kept whole by the user; one cohesive goal, the seed half alone ships nothing.

</frozen-after-approval>

## Code Map

Paths under `packages/app/src/` unless noted.

- `properties/figures.ts` (new) — `propertyFigures(ctx, propertyId)` in `ctx.uow.read`; returns `{ valuation: {cents, asOfMonth}|null, loanBalanceCents|null, equityCents|null, lvrPermille|null, months[], fys[], gearing: {label: "negative"|"positive"|"neutral", netCashCents}|null }`; `PropertyMonth {month: "YYYY-MM", rentCents, costsCents, costsByCategory {categoryId,name,cents}[], enteredInterestCents|null, netCashCents|null, principalCents}`; FY rows total the months. Re-export from `index.ts` (~:1021).
- `ports/unit-of-work.ts` — `TransactionRepo.propertyMonths(viewer, propertyId): {month, accountId, flowKind, categoryId, categoryName, cents}[]`, following `flowBreakdown` (:746).
- `packages/db/src/ledger-repos.ts` — SQL beside `flowBreakdown` :537: splits⋈transaction⋈category, `WHERE split.property_id=?` + `visibleTxn` (`privacy.ts:98`), `flowKindSql` (:218), GROUP BY month/account/kind/category.
- `testing/memory-uow.ts` + `ports/repo-parity.test.ts` — mirror + parity scenario: property-linked rows on two accounts across an FY boundary.
- `packages/db/src/balance.ts` — loan balance via `balanceSnapshots.balanceAsOf(viewer, id, today)` (AD-19's cash-type rule; negate via `Math.max(0,-b)` like `loans/loan-schedule.ts:249-276`). Valuation via the latest snapshot from `balanceSnapshots.listVisible` (AD-19's property rule — net-worth never values property accounts, so its convention does not extend there).
- `shared/src/period/index.ts:146,158` — `fyRange`/`fyOf`; `loans/loan-schedule.ts:374-384` + port `listInterestEntries(accountId)` (:1474) — safe after the property visibility check, as `getLoanSchedule` does.
- `tools/seed/src/world.ts` — `loan.interest-entry.created {account, periodStart, periodEnd, interestCents}` in the `SeedEvent` union (style `loan.rate-change.created` :426).
- `tools/seed/src/modules/investment-property.ts` — emit twelve calendar-month events (2025-07-01…2026-06-30) using each `loanWalk` step's interest; publish `interestEntryMonths: 12`, `interestEnteredTotalCents: 3,458,706`; all existing expectations byte-identical. Module test pins them.
- `apps/server/src/admin/seed.ts` — `EVENT_SCHEMAS` + `applyEvents` (call `addLoanInterestEntry`, SystemViewer; terms precede) + `checkReferences` account case mirroring `loan.rate-change.created`; matching case in `packages/shared/src/seed-references.ts` (~:389); `admin/seed.test.ts` audit counts gain `loan_interest_entry` (:165-185).
- `apps/server/src/http/loan-schedule-seed.test.ts:295-298` — `interestAuditRows()==[]` probe breaks; scope to the tracer loan.
- New `apps/server/src/http/property-figures-seed.test.ts` — apply seed, call `propertyFigures` as person A, pin the ticket-verify figures.
- Do not change: `apps/web/**`, `privacy/route-manifest.ts`, privacy suite, migrations, tracer-loan goldens.

## Tasks & Acceptance

**Execution:**
- [x] `ports/unit-of-work.ts` + `packages/db/src/ledger-repos.ts` + `testing/memory-uow.ts` + parity test — `propertyMonths`, both impls.
- [x] `properties/figures.ts` + `index.ts` export + colocated `figures.test.ts` (describe.each SQLite/memory, hand-built world) — fold, strict-null gap handling, LVR/equity, valuation-missing, null loan, gearing three labels, invisible → NotFound.
- [x] `tools/seed/src/world.ts` + `investment-property.ts` + module test — twelve events + published totals.
- [x] `apps/server/src/admin/seed.ts` + `packages/shared/src/seed-references.ts` + `admin/seed.test.ts` — schema, apply via use case, checks, audit pins.
- [x] Re-scope `loan-schedule-seed.test.ts` probe; new `property-figures-seed.test.ts`.

**Acceptance Criteria:**
- Given the seeded world, when `propertyFigures` runs as person A, then FY-to-date, last-FY net cash, LVR and gearing match the hand-computed figures above and July 2026 reads interest missing — ticket verify.
- Given identical property data, memory and SQLite repos and the use case answer identically (parity scenario).
- Seed serialises byte-identically; every pre-existing seed pin (rent/cost/interest totals, closings, `scheduleBalanceCents`) and tracer-loan schedule output unchanged (entries touch `investment-loan` only).
- `pnpm vitest run apps/server` green: privacy replay and demo-loan probes unaffected apart from the deliberate re-scope.

## Design Notes

Goldens from module-published inputs: FY2026 = 11×250,000 − 3,458,706 − (fees 357,500 + rates 164,000 + insurance 104,000 + repair 184,500) = **−1,518,706** → negative; LVR = 53,258,706÷86,157,500 ≈ **618‰**; equity 32,898,794; FY2027-to-date 250,000−32,500, net null.

Months span first property-linked activity → today; each touched FY returned, newest first. FY totals: rent/costs over all months, interest over months with an entry ending; `monthsWithoutInterest` = window months with no entered period (empty months too, per the renegotiated Q1); FY `netCashCents` null whenever it is non-empty (strict null, Decisions). Gearing reads the FY before today's: negative/positive/zero → the three labels; null FY or nulled total → label null. Entry 9 owns display copy.

## Implementation Notes

- `monthsWithoutInterest` counts **every** window month (first property-linked activity → today) that no entered period ends in, not only months with rent/cost activity — the plan's Design Notes said "activity months". For a property with a loan this reads as: until statements are caught up, the FY-to-date stays null, which is the strict-null stance taken to its consistent end. The frozen matrix conditional (activity month lacking an entry → FY null) holds; the empty-month extension is pinned by the fixture test's FY2027 rows.
- No loan account means interest is 0, not a gap: there is no statement to wait for (fixture: B's loanless flat).
- A valuation requires at least one snapshot dated on or before today; absence of one is no valuation ("Add a valuation" state, UX Property Detail). The figure is the snapshot's own cents (AD-19), never snapshot-plus-transactions.
- The seeded investment loan records its starting rate: `loan.rate-change.created` 6.20 effective `PURCHASED_ON` before the 6.70 change, matching the walk and the tracer's convention (`home-loan.ts` records the start rate at `startOn`), so the loan-schedule projection agrees with the twelve entered statement figures.
- The `loan-schedule-seed.test.ts` interest probes scope by `audit_log JOIN account ON account_id` on the loan's name (default the tracer "Fortnightly home loan"), not a hardcoded id.
- Step-03 audit additions: `admin/seed.test.ts` pins `entities("loan_interest_entry")` = row count (the AD-1 trail); `property-figures-seed.test.ts` pins the July-2025 interest-only month row (rent 0, interest 279,000, net −279,000, principal 350,000) for matrix row 7.

## Plan Change Log

2026-11-29 — loopback 1 (review finding 4, intent_gap). `monthsWithoutInterest` counted every window month while the frozen Decisions said "activity month". The user renegotiated the frozen text to keep the wider rule (an active loan accrues interest in empty months; the narrow rule would estimate them at zero). Amended: Decisions Q1, the matrix "FY with gap month" row, and the Design Notes wording. **KEEP:** the entire figures + seed implementation — the code already implements the wider rule and its tests pin it; no code change comes from this entry.

2026-11-29 — loopback 2 (review finding 5, intent_gap). The frozen Approach said the valuation comes from `balanceSnapshots.balanceAsOf` at today; AD-19 binds "Property → the latest valuation snapshot", and because the value account carries the rent/cost flows, that formula let every post-valuation transaction drift the reported valuation, equity and LVR (known-bad: seeded goldens only passed because the snapshot chain closes exactly at today). The user renegotiated the frozen line to AD-19. Amended: the frozen Approach sentence, the Design Notes balance bullet, and the Implementation Notes valuation bullet. **KEEP:** everything else — the fold (`propertyMonths`, both adapters, zero-group filters), strict-null gap semantics (loopback 1), LVR/equity arithmetic and BigInt ratios, loan-side `balanceAsOf` (cash type — correct), visibility gating, the twelve interest entries and their checker (loopback 1 patches), audit pins. Only two code changes come from this review round: `valuationOf` reads the latest snapshot's own cents, and the seed records the loan's 6.20 start rate.

## Review Triage Log

_Pass 1 ran 2026-11-29, lens `quick` (single pinned lens), diff `/private/var/folders/6_/llr_w_yj49g486v1ht4gcglh0000gn/T/opencode/148-diff-review.patch` against `a39a33c`. Verdicts: 0 high, 0 medium, 3 low, 1 intent_gap. All four fixed/renegotiated before pass 2._

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 1 | `seed-references.ts` interest-entry case shares-a-day overlap passes validation but fails at apply; flagged-invalid periods are still recorded | **low** → patch (grouped with 2) | Verified: checker overlap is strict `<`, the use case (`loan-interest-entry.ts:93-100`) is `<=` — touching counts; `bad()` pushes into `problems` (does not throw), so a `periodEnd <= periodStart` period still lands in `known.loanInterestEntries` and can cascade spurious overlaps. `linkSeed` would abort mid-transaction on a validator-clean seed. |
| 2 | Checker omits the "loan has at least one rate change" precondition of `addLoanInterestEntry` | **low** → patch (grouped with 1) | Verified: `guardedLoan` (`loan-interest-entry.ts:60-63`) requires `findTerms` **and** `listRateChanges().length > 0`; the checker tests only `known.loanTerms.get`. `terms.rates` (fed by `loan.rate-change.created` :419-) can mirror it. |
| 3 | Zero-cent / net-zero property-linked splits fold: phantom window month, zero `costsByCategory` rows | **low** → patch | Verified: `flowBreakdown` filters `amount <> 0` (`ledger-repos.ts:582`); `propertyMonths` and the memory mirror do not. Same-month fee + refund in one category sums to a 0-cent row; `foldFor` runs before any amount check, so that month opens the window and, under strict null, nulls its FY (possibly the gearing FY). Rare trigger, conservative (null) outcome. |
| 4 | `monthsWithoutInterest` counts every window month, wider than frozen Decisions Q1 ("any **activity** month") | **intent_gap** → HALT for the human | Verified deviation: fixture FY2027 (no activity months at all) reads `netCashCents: null` with `monthsWithoutInterest: ["2026-07","2026-08","2026-09"]`; under the frozen wording that FY has no qualifying month and would read a number (0 net, interest 0) — which itself reads as estimating an active loan's interest at zero. Presented to the user 2026-11-29. |

_Pass 2 ran 2026-11-29 over the patched tree (same lens, rewritten diff). Verdicts: 1 high, 1 low — all three pass-1 patches held; nothing carried or repeated. The three previously verified boundaries (no routes/manifest/UI/migration, privacy suite, tracer goldens) re-confirmed._

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 5 | `valuationOf` reads the value account via `balanceSnapshots.balanceAsOf` (snapshot + post-snapshot transactions) while AD-19 binds Property = latest valuation snapshot; rent posted after a valuation drifts valuation/equity/LVR | **high** → intent_gap → HALT; user renegotiated 2026-11-29 to AD-19 → patch | Verified: `BALANCE_AS_OF_SQL` adds transactions after the snapshot; the value account carries rent/cost flows; `accounts/balance.ts` restricts the cash-type reading to cash types; net-worth filters to cash types so it never valued property. Seeded/fixture goldens dodge it only because snapshots close at the last transaction. Resolved in Plan Change Log loopback 2; fix = latest snapshot's own cents. |
| 6 | Seeded investment loan records only the 6.70 change (2026-01-15); the 6.20 rate the twelve entered entries were computed at exists nowhere in the loan data, so the schedule projection contradicts the statements | **low** → patch | Verified: `loanWalk` line 72 uses `START_RATE` 6.20 before `RATE_CHANGE_ON`; the module emits one rate event; `loan-schedule.ts:62` convention "first row is the starting rate"; `home-loan.ts:47-58` precedent records start rate at `startOn`. Fix: add `loan.rate-change.created` 6.20 @ 2025-06-20 before the entries; update `investment-property.test.ts` "one rate change" pin and `loan-schedule-seed.test.ts` audit count 3→4. |

_Pass 3 ran 2026-11-29 over the loopback-2 patched tree (same lens, rewritten diff). Verdicts: 0 high, 0 medium, 3 low, 2 false. Pass 1–2 fixes all held; nothing carried or repeated._

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 7 | `seed-references.ts` records a rejected interest period for any guard (no terms, before `startOn`, no rate, negative cents) as long as `periodEnd > periodStart` — rejected periods still cascade spurious overlaps onto later events | **low** → patch | Verified at :438-477: only the reversed-period path is unrecorded; every other `bad()` still falls through to the `known.loanInterestEntries.set`. Diagnostic-only (invalid seeds fail on first error; apply is one savepoint) but inconsistent with the fix's own stated rule. |
| 8 | Seed's valuation snapshot chain accumulates rent/costs, so 86,157,500 "contains rent booked before the snapshot day" | **false** — rejected | Checked: AD-19 binds the *formula* (snapshot's own cents), now implemented; a snapshot's contents are the writer's fact — the 14.7 chain records the value account's balance and a real "Add a valuation" writes a manual figure. The frozen matrix pins exactly this valuation (53,258,706 ÷ 86,157,500 = 618‰), so the intent itself endorses the number; a "rent-free snapshot" fix would contradict the human-ratified golden. |
| 9 | Entered-interest events aren't `inWindow`-gated while the walk's ledger rows are — a non-default `--today` ships a statement month whose ledger rows dropped; it contributes nothing to the figures silently | **low** → patch | Verified: the spread (:142-151) maps every `loanWalk` step; the ledger loops gate on `inWindow` (:188, :242). Default 2026-07-15 keeps all twelve in window, so pins are untouched. Fix is direct: apply the same `inWindow` gate; published expectations derive from the emitted events (:322-323) so they follow automatically. |
| 10 | `propertyMonths`' HAVING comment claims `flowBreakdown` equivalence that doesn't exist (`flowBreakdown` filters row-level `amount <> 0` in WHERE, keeps zero-sum groups; `propertyMonths` drops them) | **low** → patch | Verified: `ledger-repos.ts:582` vs :635-638, and the `repo-parity.test.ts` scenario comment. Fold math is right; the comment will mislead the next reader who "aligns" one query to the other. Comment-only correction. |
| 11 | Valuation (`listVisible`, id tie-break) and loan cents (`BALANCE_AS_OF_SQL`, created_at tie-break) resolve same-day duplicate snapshots differently | **false** — rejected | Checked: no rendering path mixes the two rules. `loanBalanceOf` uses `listVisible` for existence only (tie-invariant: same-day rows share `asOf`) and `balanceAsOf` for cents; `valuationOf` reads cents and `asOfMonth` from the one `listVisible` row. No consumer compares the two, and the seed writes one snapshot per account-day. |

## Verification

**Commands:**
- `pnpm build && pnpm typecheck && pnpm lint` -- exit 0 (lint vs known baseline).
- `pnpm vitest run packages/app packages/db packages/shared tools/seed` -- green incl. new parity, figures, seed cases.
- `pnpm vitest run apps/server` -- apply, audit pins, re-scoped probe, seeded figures test.
- `pnpm --filter @pangolin/db db:generate && git diff --exit-code -- packages/db/migrations` -- no drift (no migration added).
