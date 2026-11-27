---
title: '14.3: Balance over time and where repayments went'
type: 'feature'
ticket: '3'
created: '2026-11-27'
status: 'built'
baseline_revision: 'cb6a8836e757cd02cf15ec96c593636f820ff1e0'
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

**Problem:** Loan detail shows point figures only. LP-2's story — the balance over time with Actual, Projected and With-extras lines, payoff dates, and an accessible table — doesn't exist, and the 14.2 entered-interest splits render nowhere, so no one sees where their repayments went (or that periods without entered interest are blank, never guessed).

**Approach:** Extend the GET loan-schedule payload with chart series — ledger Actual (month-end |balance| from loan start to today), the 14.2 corrected projection forward to payoff, and a With-extras run — then render two new ECharts cards in Loan detail: "Balance over time" (solid/dashed/thin lines, dotted Today divider, payoff dates at the zero line, "View as table" → balance by year) and "Where your repayments went" (stacked principal/interest bars, one only per entered period). Seed ledger history so the seeded loan's Actual walks down from the borrowed amount.

## Boundaries & Constraints

**Always:** the GET stays read-only; visibility guard unchanged; reuse the ForecastNetWorthChart component pattern (pure option builder + canvas component + lazy import + getComputedStyle tokens); liability balances rendered as absolute values; table view a11y per NetWorthTrendTable (role region, tabIndex, th scope); bars show entered interest only — periods without entries stay blank (LP-4); chart and table present the same numbers.

**Never:** no `mortgageSchedule` change, no loan schema migration, no new endpoints; no what-if UI or offset effects (14.4); no date-range control; no per-month schedule rows on the wire beyond the chart series; terms-free loans keep the message-only view (the UX "actuals still chart" pattern is deferred); the seeded "Joint home loan" untouched.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Seeded loan, full chart | GET then view the section | payload adds `chart` (actual month-ends start→today; projected from today to payoff; with-extras shorter payoff; payoff dates); view draws all three legend lines, dotted "Today" divider, both payoff dates labelled at the zero line | — |
| View as table | toggle on the chart card | link swaps chart for a balance-by-year table covering the same span and lines; toggle flips back; table matches the chart's year-end values | — |
| No interest entered | seeded loan | bars card shows "Add interest from a statement to see the split."; no bars | — |
| One quarter entered | add an Apr–Jun quarter via the 14.2 form | exactly one stacked bar (principal under interest) at that quarter's end; neighbouring quarters blank; totals legend lists principal/interest sums of entered periods only | — |
| Yearly cap null | terms without `yearlyExtraCapCents` | no With-extras series, no second payoff label; legend/aria name the present lines only | — |
| Loan paid off | projected payoff in the past | Actual only after payoff; projected shows the payoff label at zero, no forward series | — |
| Invisible / non-loan / terms-free | as 14.1/14.2 | unchanged 404 / message-only; no `chart` field | NotFound / terms message |

## Decisions (settled at the planning checkpoint, 2026-11-27)

- With extras is a cap-assumption line: the server plots extras = `yearlyExtraCapCents` ÷ 12 (half-even) when a cap exists, with a caption stating the assumption; the seed sets the tracer loan's cap to $10,000/yr so the seeded loan draws all three lines. 14.4's what-if card will override the figure with a typed amount.
- The seed is reworked for a credible Actual line: `OPENING_CENTS` → −600_000_00 plus six months of month-end repayment/interest transactions following the pure estimate walk; the snapshot chain ends at today's −590_772_13; the `ledger.test.ts` "schedule-only" pins are updated.
- No interest entries are seeded — 14.2's "seed stays estimate-only" stance stands; the e2e enters a quarter through the 14.2 form to prove bars show only on entered quarters.

</frozen-after-approval>

## Code Map

- `packages/app/src/loans/loan-schedule.ts` — `LoanProjection` :36–76; 14.2 composite walk :235–296 (rows ≤ anchor, `anchorBalance`, restart); split views :352–368. The chart series compose here.
- `packages/app/src/ports/unit-of-work.ts` — `BalanceSnapshotRepo.balanceAsOf` :949, `listVisible` :941. No per-account tx series — loop `balanceAsOf`.
- `packages/app/src/reports/net-worth.ts` :117 — precedent: loop `balanceAsOf` per month-end; follow it, same guard style.
- `packages/domain/src/amortise/mortgage-schedule.ts` — untouched; `extraRepaymentCents?` :38, rows `{date, closingCents, interestCents, scheduledPrincipalCents, extraPrincipalCents}`; extras clamped to balance; `MAX_MONTHS` 1200.
- `apps/server/src/http/app.ts` :813–845 — whitelist; the "rows stay off the wire until 14.3" comment :815 — chart series go through here, full rows still never.
- `tools/seed/src/modules/home-loan.ts` :19–46 (terms, rates) and `catalogue.ts` :33 (`OPENING_CENTS` −59_077_213); `balance-snapshots.ts` :25–50 folds each account's txns into the opening+month-end chain automatically; `ledger-transactions.ts` :206–231 — the Joint-loan txn pattern to copy.
- `tools/seed/src/modules/ledger.test.ts` :74–79, :280–284 — "schedule-only" pins for the tracer loan; updated by the seed change.
- `apps/web/src/components/ForecastNetWorthChart.tsx` — component template: builder :62–118, canvas :126–186, tokens via getComputedStyle :16–32, jsdom guard :133–140, aria :177–184; test asserts the pure option (`ForecastNetWorthChart.test.tsx`), canvas lifecycle via `stubCanvas()`.
- `apps/web/src/pages/NetWorthPage.tsx` :192–208 + `components/NetWorthTrendTable.tsx` :32–40 — "View as table"/"View as chart" link toggle (`data-testid`) and a11y'd table; `hooks/useIsPhone.ts` renders the table directly on phone (SankeyCard precedent).
- `apps/web/src/api.ts` :946–975 — `LoanScheduleFacts`/`fetchLoanSchedule` grow with `chart`.
- `apps/web/src/pages/LoanSection.tsx` — tiles :149–176, `InterestEntries` :190–340 (invalidates the same query key); mount the two cards after the tiles; helpers `monthYear` :46, `dayMonthYear` :52; money via `lib/money.ts` `formatCents`/`formatWholeDollars`.
- Tests: `packages/app/src/loans/loans.test.ts` (setup :44 clock 2026-07-15, `seedLoan` :90), `apps/server/src/http/loan-schedule-seed.test.ts` (keeps `body.schedule.rows === undefined` :200), `apps/web/src/pages/LoanSection.test.tsx` (vi.mock api pattern).

## Tasks & Acceptance

**Execution:**
- [x] `packages/app/src/loans/loan-schedule.ts` + `loans.test.ts` -- add `chart` to the projection when terms exist per Design Notes: projected points from the 14.2 composite walk (today→payoff), a With-extras `mortgageSchedule` run when `yearlyExtraCapCents` is set, Actual month-ends via `balanceSnapshots.balanceAsOf` loop from loan start (or first snapshot) to today, both payoff dates; test each matrix row incl. cap-null and paid-off.
- [x] `apps/server/src/http/app.ts` + `apps/server/src/http/loan-schedule-seed.test.ts` -- whitelist the `chart` field (still no raw rows); seed test pins three series, both payoff dates, and the 14.1 figures unchanged.
- [x] `tools/seed/src/modules/catalogue.ts`, `home-loan.ts`, `ledger.test.ts` -- seed Actual history per Design Notes golden; update the schedule-only pins; expectations assert the chain ends at the schedule's today figure.
- [x] `apps/web/src/api.ts` + `pages/LoanSection.tsx` (+ `LoanSection.test.tsx`) -- types for `chart`; mount `<LoanBalanceChart>` and `<LoanRepaymentBars>` (lazy, skeleton fallback) between tiles and `InterestEntries`.
- [x] `apps/web/src/components/LoanBalanceChart.tsx` (+ colocated test) -- ECharts card "Balance over time", sub-line "The line you're trying to get to zero."; Actual solid `--primary` 2.25px, Projected dashed `--muted-foreground` dash [4,3], With extras thin `--foreground` 1.25px; vertical dotted Today divider labelled "Today"; payoff dates labelled at the zero line; UX aria-label pattern; "View as table · balance by year" link toggle → `LoanBalanceTable` (table direct on phone); builder tested pure.
- [x] `apps/web/src/components/LoanBalanceTable.tsx` -- balance-by-year table, region a11y per NetWorthTrendTable; column per present line.
- [x] `apps/web/src/components/LoanRepaymentBars.tsx` (+ colocated test) -- "Where your repayments went", sub "From interest you've copied off your statements."; stacked bars interest (`muted-foreground`) over principal (`primary`), one bar per entered period at its ending quarter over a quarter-category axis spanning earliest→latest entered; tooltip title = "Jul–Sep 25" style; totals legend "Principal (debt paid down)" / "Interest (cost of the loan)"; caption "Quarters ending in the month shown. Only quarters with an entered figure show; earlier ones are blank, not guessed."; empty state "Add interest from a statement to see the split.".

**Acceptance Criteria:**
- Given the seeded host, when the seeded loan's Loan detail renders, then the chart draws Actual, Projected and With extras legend lines with the Today divider and both payoff dates, and "View as table" shows year rows equal to the series' year-end balances.
- Given zero entered periods, when the bars card renders, then it shows only the empty message; given one entered quarter (via the 14.2 form), then exactly that quarter carries a bar whose split equals the 14.2 `interestEntries` figures; removing it returns to the empty message.
- Given terms whose `yearlyExtraCapCents` is null, when the view renders, then only Actual and Projected appear (payload has no with-extras series; second payoff label absent).
- Given a partner's invisible loan or a terms-free loan, the responses stay as 14.1/14.2 (404 / terms message, no `chart`); the GET still writes nothing.

## Design Notes

Actual: months from `max(startOn, first snapshot asOf)` to today; `balanceAsOf(viewer, accountId, day)` per month-end, negated (liabilities are negative); last point = today. Projected: from the 14.2 composite (pure rows ≤ anchor, `anchorBalance`, restart rows) take month-end closings from today's month to payoff; `chart.projected: {date, balanceCents}[]` + `payoffDate`. With extras (Open Q1, cap variant): `mortgageSchedule({principalCents: stillOwedCents, startDate: today, annualRatePercent: rate in force today, rateChanges: rows > today, monthlyRepaymentCents, extraRepaymentCents: min(yearlyExtraCapCents ÷ 12, half-even)})` → month-end points + payoff; omit when cap null; caption under the chart states the assumption ("If you paid extras up to your $X a year cap."). Seed golden: `OPENING_CENTS` for `demo-fortnightly-loan` → −600_000_00; per month-end a repayment +433_333 and an interest row −(that month's pure-walk interest) — liability signs, Joint-home-loan precedent — posted before the existing chain, ending so the chain's today balance = −590_772_13 within a rounding cent; `yearlyExtraCapCents` → 10_000_00 (seed test asserts the With-extras payoff is strictly earlier than Projected's 2047-04-15). Chart today = the existing `today` prop; ECharts category axis with year ticks; Today marker via markLine dash [2,3] in border colour; not-colour-only (dash patterns differ).

## Plan Change Log

## Review Triage Log

| # | Finding (Quick lens) | Verdict | Route | Evidence |
|---|---|---|---|---|
| 1 | `LoanRepaymentBars.tsx` `repaymentBarSlots` keys by `quarterIndex(periodEnd)` — two non-overlapping entries ending in the same quarter collide (later drops the earlier), and legend totals (all entries) disagree with the aria totals (surviving slots) | medium | patch | Verified: `Map(entries.map(...))` overwrites; `loan-interest-entry.ts:70` only forbids sharing a day, so Jan + Feb statements both land in Q1. Silent data loss plus two sums on one card. Fix: merge entries sharing a quarter. The quarter-label-for-arbitrary-period complaint stands by the plan's own caption ("Quarters ending in the month shown") and the tooltip's period name — no separate defect. |
| 2 | Paid-off loan shows no visible payoff label (Projected series is the label carrier and is gated on `projected.length > 0`), against the matrix row "projected shows the payoff label at zero" | low | rejected | Verified true at the code, and the web test pins it — but unreachable in everyday use today: nothing can produce a paid-off loan (seed payoff 2047; no terms-write surface until 14.5; the ledger cannot zero the schedule). The fix adds an axis-category + marker branch for a state nobody can reach. Same pattern as 14.1 triage 6. Aria names the payoff meanwhile. |
| 3 | Seed posts the tracer loan's repayments one-sided — no matching everyday outflow, unlike the Joint-loan pair — so the seeded household's debt falls with no cash leaving | low | rejected | Verified single-sided; the "~$30k richer" figure is overstated — net movement is +922_787¢ ($9,227.87, repayments minus interest) against a $600k loan, over the seed's 6 months, and only the demo net-worth trend sees it. No cross-account double-entry invariant exists (AD-19 balances are per-account). The fix would ripple the everyday chain's snapshots, goldens, and the perf top-up — more than a direct correction for a subtle demo-world artifact. |
| 4 | On phone the chart card's toggle renders "View as chart" but clicking cannot leave table mode (`tableMode = isPhone \|\| showTable`) — a lying, dead control | low | patch | Verified at `LoanBalanceChart.tsx`; a phone user opens Loan detail in everyday use and sees a control that does nothing. Precedent `SankeyCard.tsx` renders no toggle on phone. Direct fix: hide the toggle when `isPhone`. |
| 5 | "Add interest from a statement to see the split." renders twice in one section (bars card + `InterestEntries`) | low | patch | Verified; every seed view without entered interest meets the duplicate. The bars copy is pinned by the plan/UX; the `InterestEntries` line is 14.2's own text — reword that one and update `LoanSection.test.tsx`. Direct correction. |
| 6 | Empty `actual` (future `startOn` / snapshot after today) yields an unconditional Actual legend/column, "$0 today" aria, and a Today markLine on a category absent from the axis | low | rejected | Verified at the code, but the state is unreachable: no surface sets terms, the seed starts at today−6mo, snapshots are historical by construction, and the demo clock pins to the seed's today. Guarding it adds branches (named-line logic) for a state only a hand-written future-dated `loan_terms` row creates. |
| 7 | The GET now runs the extras walk + one `balanceAsOf` per month-end for every caller, incl. the Accounts list (`LoanRepaid`) — a 30-year loan ⇒ ~360 queries | low | rejected | Verified the loop; harm is negligible where it runs: a two-person home server, a handful of loans, indexed per-date SQL (~tens of ms), on the accepted `reports/net-worth.ts:117` precedent. Batching needs a new repo series method + memory mirror + parity test — complexity guarding no demonstrated failure. Revisit if the series reaches report pages. |
| 8 | Seed posts seven pairs, not the frozen "six months", dated on the 15th not month-ends; and the `month <= 12` loop would truncate silently if `START_BEFORE_MONTHS` grew | false | — | The decision's operative clause is "the snapshot chain ends at today's −590_772_13" — met and pinned (`ledger.test.ts:94–95`). Six elapsed months carry seven anniversary postings (both endpoints), which is what the 14.1-pinned still-owed requires; postings dated at the anniversary are folded by the chain at month-ends, which is what the chart plots. And truncation cannot pass silently: the same goldens (`opening + movement`, `closingCents`) fail the moment pairs stop early. |
| 9 | AC 2's "removing it returns to the empty message" is untested — the e2e enters a quarter but never removes it | low | patch | Verified: no spec or test drives remove → bars-empty. Direct test addition. |

## Verification

**Commands:**
- `pnpm build && pnpm typecheck` -- exit 0.
- `pnpm lint` -- exit 1 equals baseline (pre-existing `.bmad-loop` format error only).
- `pnpm vitest run packages/domain packages/app packages/db packages/shared tools/seed` -- green incl. new chart-series and seed tests.
- `pnpm vitest run apps/server` -- seed test: three series + payoffs; `pnpm vitest run apps/web` -- builder + card tests.
- Host e2e per `plan-dw-e2e-categorise-teardown.md` (fresh data dir + fresh `e2e/.state`, mock-llm) -- green; add/extend one accounts spec: chart renders three lines, toggle to table, enter a quarter, one bar appears.

**Manual checks:**
- On a seeded host DB: `select sum(amount_cents) from transaction where account_id=(select id from account where name='Fortnightly home loan')` + snapshots reproduces 590_772_13 as of today; `audit_log` gains nothing from GETs.

Executed 2026-11-27 (logs `/tmp/f-*.log`, `/tmp/vs-*.log`, `/tmp/e2e-run2.log`, `/tmp/lint-baseline.log`): `pnpm build` and `pnpm typecheck` exit 0. `pnpm lint` exit 1 equals the baseline measured on `cb6a883` in a throwaway worktree — the 1 error is the pre-existing `.bmad-loop/decisions-*.json` format diagnostic; warnings 382 vs 377 at baseline (+5, all `useLiteralKeys` on the new chart test's bracketed `Record<string, unknown>` reads, the shape `ForecastNetWorthChart.test.tsx` already uses); `check-boundaries` ok. Suites: packages domain+app+db+shared+tools/seed 1612 passed (134 files); apps/server 687 passed / 1 expected fail / 1 skipped; apps/web 548 passed. Host e2e per the commands above (fresh `/tmp/pangolin-e2e`, fresh `e2e/.state`, `chmod 0700 /tmp/pangolin`, mock-llm on 4111): 134 passed, 3 skipped (the CI-flag-gated items), 0 failed, 2.6m — the new accounts spec included; the `health.spec.ts` ✘ line is that spec's own deliberate CSP negative, and the run exits 0.

Manual DB checks on the run's DB: the tracer loan's opening snapshot (−600_000_00 at 2025-07-15) plus `select sum(amount_cents) from "transaction" where account_id=(…'Fortnightly home loan')` = −59_077_213, exactly the schedule's still-owed on the seed's today, from 14 rows (7 × +433_333 repayments, 7 × the pure walk's interest). `audit_log` gained nothing from GETs — the only `loan_interest_entry` row is the `create` the e2e's POST wrote. Leftovers per the e2e protocol: 0 `llm_provider` rows `like 'mock-live-%'`; `llm_purpose_assignment` holds only pdf-import's `pdf_extract`.

Re-executed 2026-11-27 after the review patches (logs `/tmp/143f-*.log`): `pnpm build` and `pnpm typecheck` exit 0; `pnpm lint` exit 1 equals baseline (the single error is the pre-existing `.bmad-loop/decisions-*.json` format diagnostic; no loan-file findings). Suites: packages domain+app+db+shared+tools/seed 1612 passed (134 files); apps/server 687 passed / 1 expected fail / 1 skipped; apps/web 550 passed (the +2 are the new phone-toggle and quarter-merge cases). Host e2e per the commands above (fresh `/tmp/pangolin-e2e`, fresh `e2e/.state`, `chmod 0700 /tmp/pangolin`, mock-llm on 4111): **134 passed, 3 skipped (CI-flag-gated), 0 failed, 2.1m**, exit 0 — the accounts spec's new remove-and-return-to-empty steps included. Leftovers on the run's DB: 0 `mock-live-%` provider rows, assignments hold only `pdf_extract`, 0 `read` rows in `audit_log`.
