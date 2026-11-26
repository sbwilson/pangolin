---
title: '14.1: Loan tables, rate-change amortise, and a Loan detail from a seed'
type: 'feature'
ticket: '1'
created: '2026-11-27'
status: 'built'
baseline_revision: '744abbf8b1428edbb709222e37e721b8af5faaf2'
route: 'full'
route_source: 'auto'
risk: 'high'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Loans have no home in pangolin: the loan tables don't exist, `domain/amortise` (8.3) knows one fixed rate and months only, and `/accounts/:id` has no loan detail. This tracer proves the riskiest seam — a monthly projection engine carrying a fortnightly household with rate changes — before editing and charting build on it.

**Approach:** Create `loan_terms`, `loan_rate_change`, `loan_interest_entry` per the data model (no rate on terms: the first rate-change row is the starting rate). Extend `mortgageSchedule` additively with an optional rate-change series. A read-only use case converts cadence to a monthly equivalent (fortnightly × 26 ÷ 12, weekly × 52 ÷ 12, half-even cents) and serves GET `/api/accounts/:id/loan-schedule`. A new seed module gives a new loan account hand-checkable fortnightly terms with one rate change; the web adds a loan section at `/accounts/:id` and the "% repaid" caption on the Accounts › Loans row.

## Boundaries & Constraints

**Always:** Writes through app use cases with audit rows (AD-1); reads reuse the account visibility guard (`findVisible` → NotFound, AD-3). The domain extension is additive — existing callers behave exactly as today, and the domain gains no cadence parameter. The new GET route registers in the privacy manifest in the same change.

**Never:** No interest-entry UI or writes (14.2), charts (14.3), what-if/offset (14.4), add-loan (14.5), proposals (14.6), property (14.7+). Do not change `forecast-networth`, 8.3's rounding/offset/extra rules, or the seeded "Joint home loan" (stays terms-free).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Seeded fortnightly loan | GET schedule for the new seeded loan | 200: header facts incl. in-force + comparison rate; still owed, payoff date, interest paid absent (none entered), interest still to pay estimated | — |
| Rate change mid-term | 6.0 from start, 6.5 from +6 months | Interest uses the rate in force per period; payoff and total interest match a hand amortisation | Series not ascending, or change before start → RangeError |
| Loan without terms | "Joint home loan" | 200 with terms absent → "Add the loan's rate and term to see the schedule", no figures | Not an error |
| Not a loan / unseen | savings account; partner's private loan | 404 NotFound | AppError NotFound |
| Repayment below first interest | monthly-equivalent repayment ≤ first month's interest | Schedule refused; view shows the terms message | existing RangeError guard |

</frozen-after-approval>

## Code Map

- `packages/domain/src/amortise/mortgage-schedule.ts` — input validated :78–98, loop :103–149, rate applied :112–116; slot `rateChanges` here; rounding/offset/extra untouched
- `packages/domain/src/planning/forecast-networth.ts` :133–139 — builds `MortgageScheduleInput`; zero changes
- `packages/db` — new `src/schema/loan.ts` (+ index entry); `migrations/0033_loan_tables.sql` (drizzle-generate, hand-add STRICT); columns per `specs/spec-pangolin-money/data-model.md` :27–29; cadence CHECK weekly|fortnightly|monthly
- `packages/db/src/repositories/forecast-assumption.ts` — repo-factory pattern to copy → `repositories/loans.ts`
- `packages/db/src/unit-of-work.ts` — `txRepos` :288–298 style, read pick :326–496; mirror in `packages/app/src/ports/unit-of-work.ts` (:2126/:2175)
- `packages/app/src/accounts/list-accounts.ts` + `balance.ts` — read-use-case and NotFound-guard shape
- `apps/server/src/http/app.ts` — GET goes beside the balance route :804–809
- `apps/server/src/privacy/route-manifest.ts` — add `read("/api/accounts/:id/loan-schedule", { params: { id: "account" } })` (pattern :432); `privacy.test.ts:549` fails otherwise
- `tools/seed/src/modules/` — new loan module; contract `module.ts:24–34`; keys `catalogue.ts:14–22`; register `modules/index.ts:12–21`
- `apps/server/src/admin/seed.ts` — new events need a zod schema (EVENT_SCHEMAS :110–285), a `checkReferences` case, and apply via the write use case as `systemViewer("cli:seed")` (audited)
- `apps/web/src/pages/AccountPage.tsx` :20–37 — fetch + 404 branch; loan section is a sibling block with its own query
- `apps/web/src/pages/AccountsPage.tsx` — `AccountRow` :67–117, caption slot :96–99, per-row query precedent :55–57
- `apps/web/src/pages/NetWorthPage.tsx` :145–181 — KPI tile markup to copy (no shared component)

## Tasks & Acceptance

**Execution:**
- [x] `packages/db` — loan schema, migration 0033 (STRICT), loans repo, unit-of-work + ports wiring
- [x] `packages/domain/src/amortise/mortgage-schedule.ts` (+ tests) — optional `rateChanges: { effectiveFrom: PlainDate; annualRatePercent: string }[]`; per-period rate = last change with `effectiveFrom` ≤ period date; validate ascending and ≥ start; absent → today's behavior
- [x] `packages/app/src/loans/loan-schedule.ts` (+ test) — `getLoanSchedule`: guard, terms-absent result, cadence conversion, still owed, payoff, percent repaid, next due date, interest paid null when no entries; audited write use cases for terms + rate change that the seed uses
- [x] `tools/seed` + `apps/server/src/admin/seed.ts` — new `home_loan` account under its own key (NOT Joint home loan) with the Design-Notes terms and one rate change; expectations assert readback
- [x] `apps/server/src/http/app.ts` + `privacy/route-manifest.ts` — GET route + manifest entry
- [x] `apps/web` (+ colocated test) — loan section: header line (lender · type · in-force and comparison rate · term/start · share), "X% repaid · next $Y on <date>" with the real fortnightly figure, four KPI tiles + "Estimate: worked out from the rate and term." caption, terms-free message; AccountsPage Loans rows show "% repaid" only where terms exist

**Acceptance Criteria:**
- Given the seed applied, when the loan is read, terms round-trip and the starting rate equals the first `loan_rate_change` row; each seeded write left an audit row
- Given a rate-change series, per-period rates follow the series and payoff/total interest match a hand amortisation; bad series input refused
- Given fortnightly terms, projection uses the half-even monthly equivalent; the seeded loan exercises conversion end to end
- Given the terms-free Joint home loan, the view shows the terms message; non-loan or unseen → 404; the GET writes nothing
- Accounts › Loans shows "% repaid" for the seeded loan only; all existing tests pass

## Design Notes

- Rate lookup: month date = `startDate.add({ months: m - 1 })`; effective = last series row with `effectiveFrom` ≤ date; single-rate = one-row series.
- Still owed / "% repaid" come from the schedule's current-month closing, not the ledger balance — 14.2 redraws the same figures from entered interest; the ledger's Actual line arrives in 14.3.
- Next due date = `start_on` stepped by cadence (+7 d / +14 d / +1 month) until strictly after today.
- Seed example (hand-checkable): borrowed 600000_00, fortnightly 2000_00 (monthly equivalent 4333_33), "6" from start → "6.5" at +6 months, comparison "6.42", offset null. First-month interest 3000_00 < repayment.
- Risk check beyond criteria: confirm the seeded payoff against an independent bank calculator at the same fortnightly repayment; record the per-period-vs-monthly gap in the completion summary.

## Implementation Notes

- Risk check (from the ticket, beyond criteria): an independent per-period walk of the seed terms (26 × $2,000.00 a fortnight at nominal ÷ 26) pays off at period 553 = **2047-03-28** with total interest **$505,014.84**; the monthly-equivalent model the app runs pays off **2047-04-15** (18 days later) with **$506,190.12** — the model overstates interest by $1,175.28 (≈ 0.23%). The caption says estimate; 14.2's entered interest corrects it against statements.
- Deviations settled during implementation (all matrix-conformant): a terms-free `home_loan` answers 200 with `schedule: null` (never 404); terms recorded but no starting-rate row returns the same terms-absent result; a `RangeError` from the projection surfaces as `Validation` (400), which the view renders as the terms message. `interestStillToPayCents` was computed but not returned by the route summary initially — found and fixed before verification.

## Plan Change Log

## Review Triage Log

| # | Finding (Quick lens) | Verdict | Route | Evidence |
|---|---|---|---|---|
| 1 | `leave-household.ts` `deleteAccountRows` never deletes `loan_terms`/`loan_rate_change`/`loan_interest_entry`; FKs are `ON DELETE no action` with `foreign_keys = ON` | low | patch | Cascade lines 248–299 delete every other account-scoped table before `accounts.deleteRows`; loan rows would abort the leave. Unreachable through the UI today (no terms-write route; the seeded terms live on a shared account that survives leave) — harm is named for 14.5+, and the fix completes the cascade this change opened. Grouped with 2. |
| 2 | `memory-uow.ts` `deleteRows` FK mirror omits loan rows | low | patch | Lines 1227–1248 refuse deletes while transactions/snapshots/review-items/origins point at the account; loan rows absent → memory accepts what SQLite refuses. Same root cause as 1. |
| 3 | Replacing terms can strand rate rows before the new `startOn` → route 400s | low | rejected | Claim verified true at the code, but unreachable: no surface replaces terms (only the seed loader, against a fresh DB). Fix is a new guard branch for a state nobody can create until 14.5/14.6 define terms-editing. |
| 4 | `LoanSection` renders the terms message on any fetch failure (500/401/network) | low | rejected | The matrix prescribes that message for refused schedules (400), and the ticket demands the view "never fails"; distinguishing 400 from 500/network means new error UI and a retry affordance — more than a direct correction for a transient condition. |
| 5 | `LoanSection.test.tsx` / `AccountsPage.test.tsx` fixture numbers (249 / 600_000_000 / 500_000_000) are not what the route returns; real walk: 256 rows, total interest 50_619_012 | low | patch | Independent reproduction confirms; fixture is documented "as the route answers" and pins a contract the server never sends. Nothing renders those fields today, so tests pass — direct correction of fixture values + pinning the real values in the server seed test. |
| 6 | `nextDueDateAfter` ignores payoff — repaid loans claim a future "next $Y" | low | rejected | Unreachable: no loan can be paid off today (seed payoff 2047; no terms-write surface). Fix is a nullable contract field + branch; paid-off loan semantics belong to 14.5's add-loan story. |
| 7 | No CHECK constraints on `rate`/`comparison_rate` decimal strings; no `period_end > period_start` | false | — | Precedent checked: migration 0032 has zero CHECKs; no decimal-string CHECK exists anywhere in the repo — format invariants live at the use-case boundary (AD-1/AD-13), and 0033 already exceeds precedent. `loan_interest_entry` has no writer until 14.2. |
| 8 | Seed loader `rate: z.string().min(1)` defers format refusal to apply time | false | — | Loader convention is exactly this: forecast-assumption mortgages' `annualRatePercent` is a loose `z.string()` (seed.ts:224). The `checkReferences` doc the finding quotes is scoped to bad *references*; apply runs in one transaction, and the finding concedes nothing is written. |
| 9 | New seed reference rules (5 refusals) have no tests; `home-loan` module has no colocated test | low | patch | Verified: `seed-references.test.ts` carries rule-family tests (13 blocks) with zero loan mentions; three sibling seed modules have colocated tests. Direct test additions. |
| 10 | Route test never 404s a partner's private **loan**; "the GET writes nothing" unasserted | false | — | The matrix row is covered: `loans.test.ts` proves `NotFound` for a hidden `home_loan` (person viewer). Write-nothing is enforced by file order — the audit-count test (exactly 1 + 2 rows) runs after every GET in the file, so any audit-producing fetch fails it. |
| 11 | `loan_terms`/`loan_rate_change` not added to `privacy.test.ts` `ACCOUNT_SCOPED`/`AUDITED` | false | — | The invoked convention doesn't exist as stated: other audited account-scoped entities (`budget`, `recurring_series`) are equally absent from both lists, and `review_item` needed a bespoke clause. The rule this change's writes follow (audits carry `accountId`) is asserted in `loans.test.ts`. Extending the two-world suite is separate work with no violated invariant here. |
| 12 | Browser `today` vs server clock drift in LoanSection notes | false | — | Runtime clock is `systemClock` (`apps/server/src/cli.ts:19`), not pinned to the seed's today — the "demo world" premise is wrong. Server and browser read the same wall clock; the "~N years" note is whole-month rounded, immune to a day's TZ edge. |
| 13 | Risk-check outcome recorded nowhere in the plan | low | patch | True; recorded in Implementation Notes above (numbers from the implementer's independent walk) and repeated in the step-5 completion summary. |

## Verification

**Commands:**
- `pnpm build && pnpm typecheck && pnpm lint` -- expected: exit 0 (lint: baseline diagnostics only)
- `pnpm vitest run packages/domain packages/app packages/db` -- expected: amortise series, loan use-case, fresh-migrate green
- `pnpm vitest run apps/server/src/privacy apps/server/src/http` -- expected: manifest green with the new route
- `pnpm vitest run apps/web` -- expected: loan section tests pass
- Host e2e flow (precedent: plan-dw-e2e-categorise-teardown.md): fresh data dir, mock-llm :4111, full `pnpm e2e` -- expected: green; accounts/axe specs tolerate the new seeded loan

**Manual checks:**
- Run DB: `select a.name, t.repayment_cadence from loan_terms t join account a on a.id=t.account_id;` → the new loan only; none for "Joint home loan"

Executed 2026-11-27 post-review-patch (logs `/tmp/141f-*.log`): `pnpm build` and `pnpm typecheck` exit 0 (the patch's new parity test needed one `as const` on `loanType` — fixed); `pnpm lint` exit 1 = the baseline only (1 biome format error on the orchestrator-owned `.bmad-loop/decisions-*.json`, identical at baseline per the DW-3 record; 325 warnings vs 323 baseline — the +2 are `any` in the new seed tests, the sibling-file pattern). Suites: packages domain+app+db+shared+tools/seed 1593 passed (134 files); apps/server 680 passed / 1 expected fail / 1 skipped; apps/web 520 passed. Host e2e per the commands above (fresh `/tmp/pangolin-e2e`, mock-llm :4111, sequence auth → chromium → reports → accounts → axe): 133 passed, 3 skipped (the same CI-flag-gated items), 0 failed, 2.1m. Manual DB check on the run's DB: terms on exactly `Fortnightly home loan | fortnightly`; rates `6 @ 2026-01-15`, `6.5 @ 2026-07-15`; audit rows `loan_terms` 1, `loan_rate_change` 2; none for "Joint home loan"; leftover `mock-live-%` providers 0.
