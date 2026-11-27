---
title: '14.4: What-if extras and offset, capped'
type: 'feature'
ticket: '4'
created: '2026-11-27'
status: 'built'
baseline_revision: '77f2c3da354b7fb22dbc52ce5efb9aa49d7c359f'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context: ['_bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-loan-detail.html']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** LP-3 is missing: Loan detail can't answer "What if I pay extra?" or "what if my offset were bigger?". The projection never nets the linked offset account (`loan-schedule.ts:308` defers it to 14.4) and nothing computes the payoff/interest effect of typed extras or an offset balance.

**Approach:** Extend `mortgageSchedule` with a dated one-off extra; net the linked offset into the baseline projection; add a compute-only `POST /api/accounts/:id/loan-what-if` (read-only, zod-validated, no audit — precedent `/api/planning/drawdowns/propose`) that re-runs the corrected walk from today with typed extras and/or a slider offset and answers payoff date, time sooner, and interest saved. Render "What if I pay extra?" beside "Your offset" in Loan detail, debounced live, nothing persisted.

## Boundaries & Constraints

**Always:** read-only — zero writes, zero audit rows, nothing persisted; same visibility guard as the GET (`findVisible` → NotFound); money integer cents, half-even rounding; extras capped at `yearlyExtraCapCents` when entered with the financial-year caption; UX copy per Design Notes; slider = `type=range` + paired `$` input per `CoverExpenseSheet` ($100 steps).

**Never:** no migrations, no tables, no persistence of what-if inputs; baseline GET response shape unchanged; no combined extras-plus-offset answer (each answers independently vs the baseline); no touching the 14.2 InterestEntries form; schedule rows stay off the wire — the what-if POST carries only month-end scenario points.

## Decisions (settled at the planning checkpoint, 2026-11-27)

- **Cap rule (Q1-A):** usedThisFy = monthly extra × months from the current month through 30 Jun (inclusive) + the one-off when its date falls in the current FY (`fyOf`). Over cap: keep the one-off, lower the monthly to `(cap − one-off) ÷ months left in FY` (half-even); the scenario walks with the capped figures. A one-off dated in a later FY consumes none of this FY's cap.
- **What-if drives existing UI (Q2-B):** the typed extras also redraw the chart's thin "With extras" line (the POST returns scenario month-end points that override it) and the Paid off tile gains "· {date} with your extras". Honors UX Flow 2's climax and 14.3's handoff. The slider answers stay within the "Your offset" card.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Extras only | `extraPerPeriodCents: 50_000` | answer = payoff date, "N years M months sooner than {baseline}", interest saved vs baseline; hand amortisation reproduces it | — |
| One-off | `{oneOffCents: 500_000, oneOffDate: 2026-12-01}` | applied once in the walk month containing the date, clamped to balance | date before today → Validation 400 |
| Over cap | inputs use more than `yearlyExtraCapCents` this FY | inputs capped per Decisions; `capped: true`; caption "Your contract caps extras at $X a year. This uses $Y of it this financial year." | — |
| Cap null | terms without cap | no cap, no cap line | — |
| One-off next FY | date in the next FY | current-FY counter excludes it (counter counts current-FY inputs only) | — |
| Offset slider | `offsetCents: 60_000_00` | "At $X: paid off {date}, N months sooner, and another $Y of interest saved." vs current offset | loan has no offset account → Validation 400 |
| No offset account | `offsetAccountId: null` | "Your offset" card not rendered | — |
| Invisible / non-loan / terms-free | as GET | 404 / schedule null | NotFound |
| Zero inputs | `{}` | baseline echo only (payoff, interest still to pay) | — |

</frozen-after-approval>

## Code Map

- `packages/domain/src/amortise/mortgage-schedule.ts` — `mortgageSchedule` :141; `offsetCents?` :36 (interest on `max(0, opening−offset)` :192) and monthly `extraRepaymentCents?` clamped :209–212 exist; add one-off support; half-even `ScheduleDecimal` :12; `MAX_MONTHS` 1200. Tests: `mortgage-schedule.test.ts` exact per-row fixtures.
- `packages/app/src/loans/loan-schedule.ts` — `LoanProjection` :59–101; `getLoanSchedule` :267 guard style; :308–309 `offsetCents: 0` + "netted from story 14.4" comment — net here; 14.3 with-extras run :503–511 is the what-if walk template (principal `stillOwedCents`, start today+1mo, rateChanges > today); `monthlyEquivalentCents` :122.
- `packages/app/src/planning/goal-drawdown.ts:194` — compute-only use case precedent: `ctx.uow.read` + zod `parseInput`.
- `packages/shared/src/period/index.ts` — `fyOf` :158, `fyRange` :146 (Jul–Jun).
- `packages/app/src/ports/unit-of-work.ts` — `LoanTermsRow` :1413–1433 (`yearlyExtraCapCents` :1428, `offsetAccountId` :1430); `balanceSnapshots.balanceAsOf` :949 for the offset's today balance.
- `apps/server/src/http/app.ts` — GET loan-schedule :813–848 whitelist; POST style :849 (`objectBody`); compute-only POST precedent :616; use-case-level zod (:395 comment).
- `tools/seed/src/modules/home-loan.ts:44` — `offsetAccount: null` → link `joint-offset` (catalogue.ts :16,:29, $18,500); goldens in `ledger.test.ts` and `apps/server/src/http/loan-schedule-seed.test.ts` shift with offset netting.
- `apps/web/src/api.ts` — `LoanScheduleTerms` :920–932 already carries cap + `offsetAccountId`; `sendJson` :656; `fetchLoanSchedule` :990; key `["accounts","loan-schedule",accountId]`.
- `apps/web/src/pages/LoanSection.tsx` — mount the two cards between the charts `<Suspense>` :191–194 and `InterestEntries` :195; form pattern :205–357; test mock :10–15 of `LoanSection.test.tsx`.
- `apps/web/src/components/CoverExpenseSheet.tsx:709–729` — range slider (cents, step 100, `accent-primary`) + paired `$` decimal input; `components/ui/date-input.tsx` `DateInput`; `lib/money.ts` `parseCents`/`formatWholeDollars`.
- `e2e/accounts.spec.ts:190–259` — seeded-loan test pattern, `loan-*` testids.

## Tasks & Acceptance

**Execution:**
- [x] `packages/domain/src/amortise/mortgage-schedule.ts` (+test) -- add `oneOffExtra?: {effectiveFrom, cents}`: applied once on the row containing the date, clamped to remaining balance, folded into that row's `extraPrincipalCents`; exact-row fixtures.
- [x] `packages/app/src/loans/loan-schedule.ts` (+`loans.test.ts`) -- baseline netting: when `terms.offsetAccountId`, walk with `offsetCents = balanceAsOf(viewer, offsetAccountId, today)`; drop the :308 deferral comment; update affected goldens.
- [x] `packages/app/src/loans/loan-what-if.ts` (new) + `loans.test.ts` -- zod input `{extraPerPeriodCents?, oneOffCents?, oneOffDate?, offsetCents?}`; GET's guard; baseline = corrected walk from today with current offset; extras answer (cap rule per Decisions) and offset answer (vs baseline) computed independently; FY counter via `fyOf`; extras answer carries month-end scenario points for the chart line; read-only via `ctx.uow.read`.
- [x] `apps/server/src/http/app.ts` + `loan-schedule-seed.test.ts` -- POST `/api/accounts/:id/loan-what-if`; seed pins: hand-checked extras and offset answers on the seeded loan; zero audit rows from the POST.
- [x] `tools/seed/src/modules/home-loan.ts` + goldens -- link tracer loan to `joint-offset`; update `ledger.test.ts` and seed-schedule pins.
- [x] `apps/web/src/api.ts` -- `LoanWhatIfAnswer` types + `fetchLoanWhatIf` via `sendJson("POST", …)`.
- [x] `apps/web/src/components/LoanWhatIfCard.tsx` (+test) -- "What if I pay extra?" / sub "Try it out. Nothing here is saved."; fields "Extra every month", "One-off extra", "One-off on" (`DateInput`); outputs "Paid off {date}" + "{y} years {m} months sooner than {baseline}" and "Interest saved $X / over the life of the loan"; cap caption; debounced (~300 ms) POST; `aria-live` on outputs.
- [x] `apps/web/src/components/LoanOffsetCard.tsx` (+test) -- "Your offset" / sub "Offset · {institution} · {balance} today"; tiles "Interest it saves / vs no offset, if the balance stays put" and "Time it saves / off the end of the loan"; "What if the offset held" slider (max = 4× today's balance rounded up to $10k; tick at today) + paired input, `role=slider` aria; polite caption "At $X: paid off {date}, N months sooner, and another $Y of interest saved."; slider starting at today's balance shows no caption.
- [x] `apps/web/src/pages/LoanSection.tsx` -- mount the two cards side-by-side (`grid lg:grid-cols-2`) after the charts; offset card only when `terms.offsetAccountId`; lift the debounced what-if extras answer to the section: it overrides `LoanBalanceChart`'s "With extras" line and appends "· {date} with your extras" to the Paid off tile (cleared when inputs empty).
- [x] `apps/web/src/components/LoanBalanceChart.tsx` (+test) -- accept an optional extras-series override prop replacing the GET's cap-assumption thin line, keeping the legend/payoff label wired to the override.
- [x] `e2e/accounts.spec.ts` -- extend the seeded-loan test: type $500/mo + $5,000 one-off → outputs and cap caption appear; move offset slider → caption updates; reload → nothing persisted.

**Acceptance Criteria:**
- Given the seeded loan, when the what-if POST answers extras and offset inputs, then payoff and interest figures equal a hand amortisation (ticket `verify`), and no table row changes (`audit_log` included).
- Given an over-cap entry, then the scenario uses the capped figure and the card shows the cap caption with the used-this-FY amount.
- Given a loan without an offset account, then "Your offset" never renders; given the partner cannot see the loan, the POST 404s.
- Given the seeded loan with its linked offset, then the Paid off tile and chart reflect the netted projection.
- Given extras typed in the what-if card, then the chart's thin "With extras" line follows the typed amount and the Paid off tile shows the extras payoff; clearing the inputs restores 14.3's cap-assumption line.

## Design Notes

Cap/FY worked example (Decision Q1-A): in Nov 2026, $500/mo × 8 months to 30 Jun + a $5,000 Dec one-off = $9,000 used of a $10,000 cap. Caption: "Your contract caps extras at $10,000 a year. This uses $9,000 of it this financial year." — second sentence only at/over cap (mockup line 264). Interest saved = baseline `interestStillToPayCents` − scenario total; time saved in months → "4 years 5 months". Input is per month ("Extra every month") regardless of loan cadence; the domain walk is monthly. What-if walks: principal = `stillOwedCents`, start today+1mo, rateChanges > today, current offset (extras run) / zero offset for the tile's "vs no offset". The two answers never combine.

## Plan Change Log

## Review Triage Log

| # | Finding (Quick lens) | Verdict | Route | Evidence |
|---|---|---|---|---|
| 1 | `loan-what-if.ts` `capped` uses strict `>` while the Design Notes and the card's own comment freeze the caption as "at/over cap" — a scenario landing exactly on the cap ($1,250×8 = $10,000 in Nov) shows only the first sentence; no test pins `used == cap` | low | patch | Verified: `capped = used > capCents`; the card's second sentence rides `capped`. The trim's `>` stays correct under frozen Q1-A (only over-cap trims); the *display* condition must include equality. Fix: second sentence when `capCents !== null && usedThisFyCents >= capCents`. |
| 2 | `useLoanWhatIf` answers `null` while each new scenario round-trips (fresh queryKey, no data) — the thin line, tile row, and card outputs flicker back to baseline between updates; AC 5 scopes baseline restore to clearing the inputs | low | patch | Verified: `answer: query.data ?? null` on a fresh key drops `extrasOverride` to null mid-request. Fix: `placeholderData: (prev) => prev`; the `!asking` early-return keeps the clear-on-empty behavior. |
| 3 | `LoanBalanceChart` hides the cap-assumption caption while the override is active, but `LoanBalanceTable` (table mode and the phone default) still draws the GET's cap-run extras column and "with extras" footnote — one card silently shows two different extras runs | medium | patch | Verified: the table receives only `chart` (`LoanBalanceChart.tsx:367`); `LoanBalanceTable.tsx:109,119–120` cite `chart.withExtras`/`payoffWithExtrasDate`. Fix: thread `extrasOverride` into the table's extras column and footnote so chart and table present the same numbers. |
| 4 | A paid-off loan (`stillOwedCents === 0`) answers typed extras with "Type an amount to see the difference." — copy lies for that state | low | rejected | Verified at the code, but unreachable in everyday v1 use — the same basis as 14.3 triage 2: seed payoff 2040-09-15, no terms-write surface until 14.5, the ledger cannot zero the projection. The fix adds a copy branch for a state nobody can produce. |

## Verification

**Commands:**
- `pnpm build && pnpm typecheck` -- exit 0.
- `pnpm lint` -- exit 1 equals baseline (the pre-existing `.bmad-loop/decisions-*.json` format diagnostic only; no findings on loan files).
- `pnpm vitest run packages/domain packages/app packages/db packages/shared tools/seed` -- green incl. one-off, offset-netting, and what-if tests.
- `pnpm vitest run apps/server` -- seed + 14.4 what-if suites green; `pnpm vitest run apps/web` -- card/chart/section tests green.
- Host e2e per `plan-dw-e2e-categorise-teardown.md` (fresh data dir + fresh `e2e/.state`, mock-llm) -- green, incl. the new what-if accounts spec.

Executed 2026-11-27 post-review-patch (logs `/tmp/144v-*.log`, `/tmp/144e2-*.log`): `pnpm build` and `pnpm typecheck` exit 0. `pnpm lint` exit 1 equals baseline (the single error is the pre-existing `.bmad-loop/decisions-*.json` format diagnostic; no loan-file findings). Suites: packages domain+app+db+shared+tools/seed 1628 passed (134 files); apps/server 691 passed / 1 expected fail / 1 skipped; apps/web 572 passed (the +22 over 14.3's 550 are the what-if cards, offset card, chart-override and section cases). Host e2e per the commands in `plan-dw-e2e-categorise-teardown.md` (fresh `/tmp/pangolin-e2e`, fresh `e2e/.state`, `chmod 0700 /tmp/pangolin`, mock-llm on 4111): first attempt failed on the new spec only -- `page.request.post` sends no `Origin` header and the story 1.5 write guard refused it 403 (the page itself answered every figure correctly in the failure snapshot: product fine, spec bug). Fix: `ask()` now sends `headers: { Origin: ORIGIN }` per the `auth.spec.ts`/`recovery.spec.ts` precedent and asserts `res.ok()`. Re-run on a fresh stack: **135 passed, 3 skipped (CI-flag-gated), 0 failed, exit 0** -- the `health.spec.ts` ✘ line is that spec's own deliberate CSP negative. Leftovers on the run's DB: 0 `mock-live-%` provider rows, assignments hold only `pdf_extract`; audit `loan%` rows are the same set as 14.1/14.2 runs (terms 1 + rate changes 2 from the tracer job, interest-entry create+delete from 14.2's round trip) -- the what-if asking wrote nothing.
