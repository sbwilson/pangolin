---
title: '14.5: Add loan by hand'
type: 'feature'
ticket: '5'
created: '2026-11-28'
status: 'built'
baseline_revision: 'f54b8acaf8d3fab282f967c1a128f5aa2edd6931'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** LP-5 is missing: loans only reach the system from the seed; there is no way to add a home loan by hand. `setLoanTerms`/`addLoanRateChange` exist but have no HTTP route, and Accounts has no hand-add affordance.

**Approach:** A composite `addLoanByHand` use case atomically creates the `home_loan` account, its `loan_terms`, and its first `loan_rate_change` row (the starting rate, `effectiveFrom = startOn`), exposed as `POST /api/loans`. An "Add loan by hand" sheet on Accounts (name, lender, type, rate, term, start, balance at start, repayment + cadence, ownership split) saves, refreshes the list, and opens `/accounts/:id`, where Loan detail renders the schedule its terms imply.

## Decisions (settled at the planning checkpoint, 2026-11-28)

- **Q1-A (repayment & cadence):** the sheet carries "Repayment" and "every (week/fortnight/month)" as entered fields (10 fields total) — no derived repayment. They feed `repaymentCents`/`repaymentCadence` directly, honest for every loan type incl. interest_only and line_of_credit.
- **Q2-A (balance semantics):** the "Balance at start" field is the amount owed at `startOn`, stored as `borrowedCents`; the walk estimates what is owed today and "% repaid" follows from it; statement reality arrives later via 14.2 interest entries. No `balance_snapshot` write.

## Boundaries & Constraints

**Always:** service layer only — one `ctx.uow.transaction` nesting the existing `createAccount` → `setLoanTerms` → `addLoanRateChange` (seed precedent `apps/server/src/admin/seed.ts:560` nested writes as savepoints); three `create` audit rows (account, loan_terms, loan_rate_change), each written by its own use case (AD-1); money integer cents, rate a decimal-string percent (`ratePercentInput` reused); owners validated by the existing `validateOwners` (shares sum 10 000 bp); route behind `writable()`; use-case-level zod; button copy exactly "Add loan by hand", `variant="outline"`, in the Accounts card header (DESIGN.md :497/:692); on success invalidate `["accounts"]` + `["ledger","accounts"]` and navigate to `/accounts/:id`.

**Never:** no migrations, no table changes; no hand-written SQL; no balance_snapshot write (the projection and "% repaid" are walk-derived — `loan-schedule.ts:398–410`); no comparison-rate / yearly-extra-cap / offset / privacy fields in the sheet (nulls; privacy editable later in AccountSheet); no institution link (lender is free text); no repayment auto-splitting (D1) or lender-plan import (D6); do not change `POST /api/accounts`, `AccountSheet`, the GET loan-schedule shape, `setLoanTerms`/`addLoanRateChange` internals, or the seed world.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Happy path | valid terms, start today, sole owner | 201 `{account}`; GET loan-schedule answers a non-null schedule; sheet closes, browser lands on `/accounts/:id`; Loans row shows "% repaid" (0%) | — |
| Past start | startOn months ago | walk-derived `repaidPercent` > 0; actual line may be empty (no snapshots) — projected line answers | — |
| Ownership split | me 50 / partner 50 | two `account_owner` rows 5000/5000; partner sees the loan | shares ≠ 100% → client refusal; server Validation 400 |
| Unwalkable terms | repayment < first month's interest | use case runs `mortgageSchedule` on the parsed terms *before* writing; nothing persisted | Validation 400 (RangeError message) |
| Invalid money/rate/term | balance or repayment ≤ 0, rate "abc"/negative, term 0 or 1201 | Validation 400, nothing written | zod via error map |
| Bad owners | empty owners, or private-style 100/0 mismatch | Validation 400 via `validateOwners` | nothing written |
| Demo mode | any POST | 409 | `writable()` |

</frozen-after-approval>

## Code Map

- `packages/app/src/loans/add-loan.ts` (new) — `addLoanByHand(ctx, input)`: strict zod `{name, lender, loanType, rate: ratePercentInput, termMonths: 1–1200, startOn: dayInput, borrowedCents > 0, repaymentCents > 0, repaymentCadence, owners[]}`; currency fixed `"AUD"`; walkability pre-check via `mortgageSchedule` (`@pangolin/domain` amortise) before any write; then `ctx.uow.transaction(() => …)` nesting the three use cases; return the created account id.
- `packages/app/src/accounts/create-account.ts:44` — reused as-is; input `createAccountInput` :19–34; its `audit` :76–83 is the account row. `accounts/inputs.ts:31` `validateOwners` enforces shares.
- `packages/app/src/loans/loan-terms.ts:57` `setLoanTerms` (rate-free terms; `ratePercentInput` :18) and `loan-rate-change.ts:31` `addLoanRateChange` — reused as-is; guards (findVisible→NotFound, non-loan→Validation) already fit.
- `apps/server/src/http/app.ts` — new `POST /api/loans` beside the accounts/loans routes (:770 `POST /api/accounts`, :814–870 GET loan-schedule/what-if/interest); `writable()` :376, `objectBody` :405, respond `201 {account: getAccount(...)}` per :773.
- `apps/web/src/api.ts` — `LoanHandAdd` input type + `addLoanByHand()` via `sendJson` :656; owners shape per `NewAccount` :867–876.
- `apps/web/src/pages/AddLoanSheet.tsx` (new) — model on `pages/AccountSheet.tsx:104–441`: `Sheet` (`components/ui/sheet.tsx:14`), native inputs + `INPUT_CLASS_RING`, `NativeSelect` (loan type, repayment cadence), `DateInput` (start), text→`parseCents` money fields (`lib/money.ts:42`), client checks before submit, `busy` disable, server refusals via the `Refusal` pattern (:82–98); owners fieldset duplicated from AccountSheet :362–392 (`OwnerDraft`, `withEvenShares` :31–45) — no extraction refactor; type labels reuse `LOAN_TYPE_LABEL` (`LoanSection.tsx:38–43`); money field labels "Balance at start" and "Repayment" + "every" cadence per Decisions.
- `apps/web/src/pages/AccountsPage.tsx` — Accounts card header :152–158 gains the "Add loan by hand" `Button` beside "Add account" (stays visible in the empty state :198, covering EXPERIENCE.md :286); second sheet state; on success `refresh()` :143–147 + `useNavigate` to `/accounts/$id` (precedent `AccountPage.tsx:18`).
- Tests to mirror: `packages/app/src/loans/loans.test.ts` (memory uow fixture :44, `audits()` :117, audit-payload assertions :122–157); `apps/server/src/http/app.test.ts` (`/api/accounts` :951, create + audit-count-by-raw-SQL patterns :1032/:696); `apps/web/src/pages/AccountsPage.test.tsx` (api mock :18–27, add-flow test :185–206, share test :208–223); `e2e/accounts.spec.ts` (loan testids :193–292; dialog precedent `ledger.spec.ts:510`).
- Do not change: `POST /api/accounts`, `AccountSheet.tsx` behavior, GET loan-schedule, the two reused use cases, `tools/seed`, migrations.

## Tasks & Acceptance

**Execution:**
- [x] `packages/app/src/loans/add-loan.ts` + `packages/app/src/loans/loans.test.ts` -- composite use case per the matrix: zod, `validateOwners`, walkability pre-check, atomic nesting, returns account id; tests: happy path + three audit rows (payload JSON), rollback on each failure mode (nothing in account/loan_terms/loan_rate_change/audit_log), unwalkable → Validation.
- [x] `apps/server/src/http/app.ts` + `apps/server/src/http/app.test.ts` -- `POST /api/loans` → 201 `{account}`; tests: 201 then GET loan-schedule returns the non-null schedule; audit rows +3 (account/loan_terms/loan_rate_change); 400 on invalid body with zero new rows; demo 409.
- [x] `apps/web/src/api.ts` -- `LoanHandAdd` + `addLoanByHand()`; mirrors the server input.
- [x] `apps/web/src/pages/AddLoanSheet.tsx` (+ test) -- fields in order name, lender, type, rate, term, start, "Balance at start", "Repayment" + cadence, owners (Decisions); client validation mirrors the zod messages; submit busy state; `Refusal` on server error; test: fill, submit, assert `addLoanByHand` payload + success callback.
- [x] `apps/web/src/pages/AccountsPage.tsx` (+ test) -- "Add loan by hand" button in the Accounts card header; mount `AddLoanSheet`; on success refresh + navigate to `/accounts/:id`; test asserts button, payload, invalidation, navigation.
- [x] `e2e/accounts.spec.ts` -- full journey: fill the sheet with hand-checkable terms → land on Loan detail with tiles and the estimated schedule → back to Accounts › Loans row with "% repaid".

**Acceptance Criteria:**
- Given a signed-in user, when the sheet is saved with valid terms, then the account, `loan_terms`, and one `loan_rate_change` with `effectiveFrom = startOn` exist — each with one `create` audit row — and the browser shows `/accounts/:id` with tiles and the schedule its terms imply (ticket verify).
- Given a hand-checkable loan ($400 000 @ 6%, 20 y, P&I $2 865.75/mo start today), then Paid off and "% repaid" match a hand amortisation.
- Given a 50/50 split, then the partner sees the loan in Accounts and its Loan detail; given shares ≠ 100% or an unwalkable repayment, then the save is refused and nothing is persisted.
- Given demo mode, then the POST is refused (409).

## Design Notes

Audit/entity note: reused use cases stamp their own audit rows, so one save leaves exactly `account`+`loan_terms`+`loan_rate_change` creates; the composite adds none. Walkability pre-check mirrors the GET's RangeError→Validation guard (`loan-schedule.ts:329–336`) but runs at the write boundary so the sheet never creates a loan whose detail 400s. `addLoanRateChange` is safe right after `setLoanTerms` inside the same transaction (terms present; day = `startOn`; no duplicates on a new account).

## Plan Change Log

## Review Triage Log

| # | Finding (Quick lens) | Verdict | Route | Evidence |
|---|---|---|---|---|
| 1 | `AddLoanSheet.save()` checks the start date's shape only — a well-formed impossible date (2026-02-30) would reach the server instead of a client refusal | false | — | `DateInput` is a native `type="date"` (`components/ui/date-input.tsx:6`, "its value is `YYYY-MM-DD`, or empty"): browsers never answer with an impossible calendar date, and the empty case the shape check catches. The claimed round trip is unreachable in everyday use; the server's `dayInput` refuses anything else. |
| 2 | `route-manifest.ts` comment claims owners are "validated against the viewer", but `validateOwners` uses the viewer only in the `isPrivate` branch; `requireKnownPeople` checks all active people | low | patch | Verified: `accounts/inputs.ts:31–45` reads `viewer` only when private; the add-loan call passes `false`. Same exposure as the existing `POST /api/accounts` (`create-account.ts:47,57`), so nothing new leaks — but the privacy-manifest rationale must state the real rule. Fix: reword the comment. |
| 3 | memory-uow's rollback image stores the reference-typed dictionaries (settings, emails, enrolments, sessions, passwords, recoveryBundle) by shared reference; a future in-place mutation would survive rollback and diverge from SQLite | low | patch | Verified: every repository replaces these wholesale today (e.g. `working.sessions = { …working.sessions }`), and the reference capture is inherited from the pre-change `working` snapshot — rollback is correct now. The invariant is real, unstated, and this file is the suite's rollback oracle; the fix is a one-line invariant comment, a direct correction. |
| 4 | The `memory-uow.ts` change sits outside the plan's Code Map and the Plan Change Log was left empty — reviewability gap | false | — | The template assigns the Change Log to step-04 review loops ("Empty until the first bad_plan loopback") — empty is correct without one, and the deviation is recorded in the plan's Verification narrative. The proposed fix is to edit this build's plan, which triage rejects. |
| 5 | AC 2's "Paid off" half is pinned only as `monthsToPayoff ∈ (230, 240]` in the e2e; the "Paid off" tile is never asserted for the hand-added loan — a nine-month error would pass | low | patch | Verified from the diff: the spec pins `stillOwedCents`/`repaidPercent` exactly and the sibling seeded test asserts the tile (`e2e/accounts.spec.ts:251`), but this one does not. The payoff is hand-derivable ($400 000 @ 6%, $2 865.75/mo → −ln(1−2000/2865.75)/ln(1.005) ≈ 239.98 → the zero row falls on month 240). Fix: pin the payoff exactly and assert the tile. |

## Verification

**Commands:**
- `pnpm build && pnpm typecheck` -- exit 0.
- `pnpm lint` -- exit 0 (the former `.bmad-loop/decisions-*.json` diagnostic was fixed at f54b8ac); no findings on touched files.
- `pnpm vitest run packages/app packages/domain packages/shared packages/db tools/seed` -- green incl. new add-loan cases; seed goldens unchanged (no seed edits).
- `pnpm vitest run apps/server` -- new route cases green, suites unchanged; `pnpm vitest run apps/web` -- sheet/page tests green.
- Host e2e per `plan-dw-e2e-categorise-teardown.md` (fresh data dir + `e2e/.state`, mock-llm) -- green incl. the new add-loan spec.

Executed 2026-11-28 (logs `/tmp/e2e-run*.log`, `/tmp/e2e-server*.log`): `pnpm build` and `pnpm typecheck` exit 0. `pnpm lint` exit 0 (0 errors; the 423 warnings are the pre-existing baseline; boundaries ok). Suites: packages app+domain+shared+db+tools/seed **1635 passed** (134 files — the +7 over 14.4's run are the new `addLoanByHand` cases, and `packages/app/src/testing/memory-uow.ts`'s `transaction` now mirrors better-sqlite3 savepoint nesting, which the composite relies on in unit tests); apps/server **696 passed / 1 expected fail / 1 skipped** (37 files — 5 new `POST /api/loans` cases; `route-manifest.ts` gained the `write("POST", "/api/loans")` entry, privacy suite 81 green); apps/web **576 passed** (56 files — 4 new Add-loan-sheet cases). Host e2e per `plan-dw-e2e-categorise-teardown.md` (fresh `/tmp/pangolin-e2e`, fresh `e2e/.state`, `chmod 0700 /tmp/pangolin`, mock-llm on 4111): **136 passed, 3 skipped (CI-flag-gated), 0 failed, exit 0** — the `health.spec.ts` ✘ line is that spec's deliberate CSP negative. The new journey spec passes: the AC 2 loan typed into the sheet 201s, the browser lands on the detail showing "0% repaid" and the $399,134.25 tile, and the Accounts Loans row carries "0% repaid of $400,000.00"; the route's figures match a hand amortisation ($2,865.75 − the $2,000.00 first-month interest = $865.75 principal — the walk books month 1 on its start day, start + (m−1) months). Three spec fixes across re-runs (Playwright `getByLabel("Start")` and the "Accounts" back link are substring locators → `exact: true`; the still-owed expectation corrected to the booked-month walk figure, which is the plan's own hand-check arithmetic); the product never failed a run.

Re-executed 2026-11-28 after the review patches (logs `/tmp/145v-*.log`): the patches (manifest comment, memory-uow invariant comment, exact payoff pin) plus one lint slip caught here — an unsorted import-name pair in `loans.test.ts` that made `pnpm lint` exit 1 (fixed: `{ type AddLoanByHandInput, addLoanByHand }`). Re-run: `pnpm build` and `pnpm typecheck` exit 0; `pnpm lint` **exit 0** (0 errors; 423 pre-existing warnings; boundaries ok); suites packages app+domain+shared+db+tools/seed **1635 passed** (134 files), apps/server **696 passed / 1 expected fail / 1 skipped** (37 files), apps/web **576 passed** (56 files); host e2e per `plan-dw-e2e-categorise-teardown.md` (fresh `/tmp/pangolin-e2e`, fresh `e2e/.state`, `chmod 0700 /tmp/pangolin`, mock-llm on 4111): **136 passed, 3 skipped (CI-flag-gated), 0 failed, exit 0** — the new journey spec is test 88 ✓, pinning `monthsToPayoff 240`, `payoffDate = start + 239 months`, and the "Paid off" tile. Leftovers on the run's DB: 0 `mock-live-%` provider rows; the hand-added loan left exactly 1 `loan_terms` + 1 `loan_rate_change` row behind.
