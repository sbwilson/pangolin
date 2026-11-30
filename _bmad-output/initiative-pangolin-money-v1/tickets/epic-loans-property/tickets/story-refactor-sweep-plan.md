---
title: 'Refactor sweep'
type: 'refactor'
ticket: '11'
created: '2026-11-30'
status: 'built'
baseline_revision: '504d372a2e5f43fc893ab8e02838d331a9e15ed0'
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

**Problem:** Entry 14.11 closes epic 14 with a hygiene sweep on a green baseline (lint, typecheck and 3,500 unit tests all pass at 504d372). Outstanding: the 14.6 strict-`json_schema` exposure — **live-proven broken** (see Decisions; mock-llm can never catch it, it ignores `response_format`) — and the 14.10 audit-log `propertyId` exposure; review rejections whose premise 14.5 invalidated — a hand-added loan can now pay off in the past, and Loan detail's next-payment caption, balance chart, what-if card, and repayment bars all mishandle that state; the recorded 14.2 future-period double-count (writable from the UI today); three stale deferred comments; and the what-if path building a full ledger-walk chart series on every debounced keystroke and discarding it.

**Approach:** Fix the concrete reachable defects with tests that pin each one, and settle every remaining deferred finding as a code fix or an explicit record (route-manifest `knownGaps` entry / deferred-work ledger decision line) per the Decisions below. For the proven strict-schema break: normalize schemas at the `packages/llm` boundary (every property required, optionality as a null-type union) and read nulls as absent, so all three strict prompts work against a strict OpenAI-compat endpoint — the ledger's prescribed fix location, not per-prompt workarounds.

## Boundaries & Constraints

**Always:**
- Every deferred finding ends resolved or recorded with evidence — nothing dropped silently.
- Correctness fixes come with a test demonstrating the defect (paid-off fixture through `addLoanByHand`→`getLoanSchedule`; double-count before/after).
- Write guards refuse with `Validation` and write nothing, the `loan-interest-entry.ts` idiom.
- `knownGaps` edits use the existing entry shape and bump the count pinned in `privacy.test.ts`.
- Strict-mode normalization lives only in the OpenAI-compatible adapter's strict path; the non-strict prompt-text path and the Anthropic adapter stay byte-identical.
- Nulls in model answers are made absent before `safeParse`, so downstream consumers see exactly today's shape (no null-chasing spread through the app).

**Never:**
- No migrations, no seed-module or golden changes, no privacy-harness scenario changes; the paid-off state is proven at the app/web layer.
- No prompt-text or zod-contract redesign for categorise/pdf_extract/row_interpret — the strict-schema fix is normalization in `packages/llm`, not per-prompt workarounds.
- No contract change to `POST /api/accounts/:id/loan-interest` beyond a new refusal.
- No perf restructure of the Accounts-list loan rows (the GET shape accepted in 14.3 triage 7 stands).
- Do not touch other epics' deferred ledger entries (DW-2, DW-3).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Paid-off loan detail | hand-added loan, payoff < today | stillOwed 0, repaid 100%; no "next $Y on …" line; no "~N … from today" caption | — |
| Paid-off loan chart | same | payoff label renders at the zero line even with an empty Projected series | — |
| Paid-off loan what-if | extras/offset typed | card states the loan is paid off honestly (never "Type an amount to see the difference.") | — |
| Entered interest straddling payoff | period covering payoffDate | principal split counts only due dates ≤ payoff; no inflated bar | — |
| Second not-yet-ended period | new entry `periodEnd > today` while one exists | refused `Validation`; nothing stored, no audit row | message: only one statement period may run past today |
| Straddling period | exactly one entry with `periodEnd > today` | accepted; today's behavior unchanged | — |
| What-if compute | `POST loan-what-if` on the seeded loan | figures byte-identical; no per-month `balanceAsOf` chart walk runs | — |
| Strict request normalization | any strict-mode prompt (`categorise`, `row_interpret`, `pdf_extract`, `ping`) | wire schema lists every property in `required`; optionals carry a `null` type union; a strict endpoint answers 200 | non-strict mode and the Anthropic adapter keep byte-identical bodies |
| Strict answer echoes nulls | model returns `null` for optional fields | parse succeeds; null keys read as absent downstream | explicit null on a **required** field → `LlmValidationError` as today |

## Decisions (settled at the planning checkpoint, 2026-11-30)

- **Strict-`json_schema` (14.6 deferred finding): live probe run on the household endpoint** (`http://strix.net5.co:18080`, model `Qwen3.8-Flash-Next-UD-Q4_K_XL`) with the exact adapter-built `row_interpret` strict body → **HTTP 400 `invalid_response_format`** ("strict schemas require every property (use null for optional values)"); capture in `evidence/strict-json-schema-probe-2026-11-30.*`. Settlement: the ledger's prescribed fix — strict-mode normalization in `packages/llm` (all-required + null unions) + read nulls as absent — and a post-fix re-probe expected to 200.
- **Audit-log `propertyId` exposure (14.10 deferred finding): recorded, not fixed** — a third `knownGaps` entry on `read("/api/system/audit")` in the route manifest (suite-pinned count 2→3) plus a ledger decision line. No change to the audit read pipeline.
- **Future-dated interest double-count (14.2 recorded limitation): write-boundary guard** — `addLoanInterestEntry` refuses with `Validation` an entry whose `periodEnd > today` when the account already has one; a single period straddling today stays accepted and read behavior is unchanged.

</frozen-after-approval>

## Code Map

- `packages/llm/src/schema-converter.ts` — `zodToJsonSchema` :8-12 is bare conversion today; add a strict-mode normalization (recursive: every object property in `required`; properties not already required get a `null` type union; keep `additionalProperties: false`; traverse `items`/nested objects). This is the ledger's named fix surface.
- `packages/llm/src/openai.ts` — :55-56 apply the normalization when `strictMode`; :69-83 unchanged body shape; before :170 `safeParse` strip object keys whose value is `null` (deep; array elements untouched) so `.optional()` zod fields read as absent. Non-strict path :59-61 byte-identical.
- `packages/llm/src/contract.test.ts` — the suite's request/response assertion pattern (:206-210 is the only other `strictJsonSchema` case); add: strict body pins required-everywhere + null-union for `row_interpret`'s all-optional items; a nulled-out answer parses to the same data as an omitted-keys answer; `ping`'s all-required `{ok}` byte-identical.
- `packages/app/src/loans/loan-schedule.ts` — `nextDueDateAfter` :160-172 stepped at :604 runs unbounded past payoff (null the next due at payoff); `dueDatesIn` :175-187 has no payoff bound (bound by payoffDate — affects the split at :499-505); `buildSchedule`'s chart section :249-276/:529/:579 gains a skip option for compute-only callers; stale comments :69 ("14.4 may net extras" — it never does) and :528 (payoff-label promise the chart now actually keeps).
- `packages/app/src/loans/loan-what-if.ts` — :172 `buildSchedule` call takes the chart-skip; :193-204 paid-off `extras: null` return stays (the web layer renders the honest state).
- `packages/app/src/loans/loan-interest-entry.ts` — guards :81-100 (overlap check :93-100); the at-most-one-`periodEnd > today` refusal joins them.
- `packages/app/src/loans/loan-terms.ts:45` — stale "the schedule does not net it until 14.4"; offset netting shipped in 14.4 (`loan-schedule.ts:334-345`).
- `apps/web/src/pages/LoanSection.tsx` — `monthsUntil` clamp :192, next-due line :223, Paid-off tile caption :234-248; the what-if card mount switches to a paid-off message when `stillOwedCents === 0` (data already on the schedule).
- `apps/web/src/components/LoanBalanceChart.tsx` — `projected.length > 0` gates :85/:325; payoff mark-point builder :127-150; aria :58-60.
- `apps/web/src/components/LoanWhatIfCard.tsx` — :148-149 idle copy.
- `apps/server/src/privacy/route-manifest.ts` — `knownGaps` type :86, live entries :498-504/:556-562, `read("/api/system/audit")` :580 (third gap goes here per Decisions), enforcement :824.
- `apps/server/src/privacy/privacy.test.ts` — knownGaps count pin :644-645 (2→3).
- `_bmad-output/initiative-pangolin-money-v1/deferred-work.md` — the two trailing epic-14 entries take resolution/decision lines per the Decisions section.
- Tests to mirror: `packages/app/src/loans/loans.test.ts` (memory-uow fixture, `seedLoan`, `audits()` helpers), `LoanSection.test.tsx`, `LoanBalanceChart.test.tsx`, `LoanWhatIfCard.test.tsx`.
- Probe evidence: `_bmad-output/initiative-pangolin-money-v1/evidence/strict-json-schema-probe-2026-11-30.{request,response}.json` — the 400 capture; a post-fix re-probe of the same body through the adapter must 200.
- Do not change: `tools/seed/**`, `apps/server/src/privacy/privacy-harness.ts` and `privacy-scenarios.ts`, `packages/db/**`, `tools/mock-llm/**`, e2e specs, the three prompts' zod schemas and prompt text, `packages/llm/src/anthropic.ts`, `packages/app/src/ports/llm-provider.ts`.

## Tasks & Acceptance

**Execution:**
^- [x] `packages/llm/src/schema-converter.ts` + `packages/llm/src/openai.ts` (+ `contract.test.ts`) — strict-mode normalization (all-required + null unions) applied only in the strict path; deep null-strip before `safeParse`; non-strict and Anthropic bodies unchanged.
^- [x] `packages/app/src/loans/loan-schedule.ts` — null the next due date at payoff; bound `dueDatesIn` by payoffDate; chart-skip option on `buildSchedule`; reword the stale comments at :69/:528.
^- [x] `packages/app/src/loans/loan-what-if.ts` — pass chart-skip; answer figures unchanged.
^- [x] `packages/app/src/loans/loan-interest-entry.ts` + `loans.test.ts` — refuse an entry with `periodEnd > today` when the account already has one (refusal test + single-straddle-still-accepted test).
^- [x] `packages/app/src/loans/loans.test.ts` — paid-off loan end-to-end (add → schedule: null nextDue, bounded principal split, zero still-owed); what-if performs no month-end snapshot loop.
^- [x] `apps/web/src/pages/LoanSection.tsx` (+test) — hide future-looking captions when paid off; honest paid-off what-if message.
^- [x] `apps/web/src/components/LoanBalanceChart.tsx` (+test) — payoff label on the zero line with empty Projected.
^- [x] `apps/server/src/privacy/route-manifest.ts` + `apps/server/src/privacy/privacy.test.ts` — third `knownGaps` on the audit read; count pin bump 2→3.
^- [x] `_bmad-output/initiative-pangolin-money-v1/deferred-work.md` — append resolution/decision lines to both epic-14 entries.

**Acceptance Criteria:**
- Given a hand-added loan paid off before today, when Loan detail renders, then no future next-payment caption shows, the chart carries the payoff label, and the what-if card states the loan is paid off.
- Given one interest period with `periodEnd > today`, when a second is entered, then the POST is refused `Validation` and nothing is written; a single straddling period still saves and reads.
- Given the seeded loan, when the what-if POST answers, then figures are byte-identical to baseline and no month-end snapshot loop runs.
- Given a strict OpenAI-compat endpoint, when any strict-mode prompt builds its request, then the body lists every schema property in `required` with null unions on optionals, and an answer echoing nulls for optionals parses to data identical to an omitted-keys answer; the household endpoint re-probe answers 200 (14.6 deferred finding resolved).
- Given the manifest check, then it passes at the new `knownGaps` count, and both epic-14 ledger entries carry an explicit resolution or decision line — ticket verify.
- `pnpm lint && pnpm typecheck && pnpm vitest run` exit 0.

## Implementation Notes

## Plan Change Log

## Review Triage Log

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 1 | `loan-schedule.ts` — the payoff bound added to `dueDatesIn` is inert; a period straddling the loan's true close still inflates the repayment split | **medium → patch** | Verified: `payoffDay` is `anchor.periodEnd` (the maximum period end) or `restart.payoffDate > anchor.periodEnd + 1 day`, so `min(periodEnd, payoffDay)` is always `periodEnd` — the bound never drops a due date. Fixture 01-15→03-31 @ 0% yields `principalCents` 150_000 on a $100k loan; the shipped test's 100_000 assertion passes without the bound. Fix: clamp each split at the pure-walk balance owed at the period's start; drop the dead argument. |
| 2 | `loan-schedule.ts`/`LoanSection.tsx` — `nextDueDate` goes null on an active weekly/fortnightly loan in its final cadence gap; caption disappears mid-life | **low → rejected** | Mechanism verified (cadence grid overshoots the monthly-grid payoff) but kept: the value it replaces was a phantom date the walk never pays, so null is more truthful; a caption absent for the last ≤13 days of a loan's life is cosmetic and everyday-unlikely, and the alternative fix reintroduces the phantom. |
| 3 | `schema-converter.ts` — `withNull` widens `type` but not `enum`; optional enums (`row_interpret` `kind`) still reject `null` on a spec-compliant strict validator | **medium → patch** | Verified at `row-interpret-request.ts:23` (`z.enum(PROPOSAL_KINDS).optional()`) and in the after-fix wire capture: `{"type":["string","null"],"enum":[…]}` — JSON Schema applies `enum` regardless of `type`. Fix: append `null` to the enum values in `withNull`; re-pin the contract test. |
| 4 | `LoanSection.tsx` — a paid-off loan with a linked offset still mounts `LoanOffsetCard`, which POSTs what-if scenarios and shows dead "—" tiles | **medium → patch** | Verified at `LoanOffsetCard.tsx:106`/`:110`: both `useLoanWhatIf` hooks run regardless of payoff; the test's "no scenario ever asked" assertion holds only because the fixture sets `offsetAccountId: null`. Fix: do not render the card when paid off; cover with the fixture variant. |
| 5 | `LoanSection.tsx` — "nothing left to pay" note can sit under a non-zero "Interest still to pay" value | **low → rejected** | Real only for a user who enters a future-dated statement period on an already-closed loan; display-only, no numeric corruption, everyday-unlikely; any fix invents copy for a self-inflicted corner. |
| 6 | Evidence file `…after-fix.response.json` is not valid JSON (bare `HTTP 200` + `parsed:` block) | **low → patch** | Verified head of file; deferred-work and the plan cite it as a `.json` capture. Direct rewrite into valid JSON. |

## Verification

**Commands:**
- `pnpm lint` -- expected: exit 0 (baseline 445 warnings, no errors)
- `pnpm typecheck` -- expected: exit 0
- `pnpm vitest run` -- expected: all files green, privacy suite pins the new knownGaps count
- `pnpm vitest run packages/app/src/loans packages/llm` -- expected: paid-off, guard, chart-skip, and strict-normalization tests green

**Manual checks:**
- Post-fix re-probe: rebuild the strict `row_interpret` body through `buildRowInterpretRequest` + the adapter's normalization and POST to `http://strix.net5.co:18080/v1/chat/completions` -- expected: HTTP 200 with a parseable proposals answer; append the capture beside the 400 in `evidence/`.


