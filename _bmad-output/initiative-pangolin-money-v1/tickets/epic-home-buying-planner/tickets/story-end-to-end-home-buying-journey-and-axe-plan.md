---
title: 'End-to-end home buying journey and axe'
type: 'feature'
ticket: '11'
created: '2026-12-23'
status: 'built'
baseline_revision: 'd17726f8b4e04227fa62e61a34dcb6301ec0710f'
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

**Problem:** Each planner story tests its slice, but no single journey proves the whole home-buying story on the seeded world, and `/planning/home-buying` has never had a light+dark AA audit — the epic's M3 gate ("Done when 5") demands the Playwright journey and axe on both routes.

**Approach:** One narrative spec in the accounts project that drives the UI through the full story and *writes* a saved plan — sign in, tune the buffer chip to 0, build scenarios A/B/C with C at a typed 7.25 %, Use equity on a shared property, save, reopen beside today's figures, read the Cash flow glimpse — following `loans-property-journey.spec.ts`: figures compared to the API, only typed values pinned. Plus one new `/planning/home-buying` AA test in `axe.spec.ts` with caption assertions; the 320 px reflow rows already exist.

## Boundaries & Constraints

**Always:**
- e2e-only: the diff touches nothing outside `e2e/`.
- No seed pins: every figure is read from `POST /api/planning/home-buying` or `GET /api/planning/home-plans` and compared with what the page renders. The only literals are what the journey types: `0`, `7.25`, the plan name.
- Count-relative assertions: the plan is left in the world (no delete API); its name carries `Date.now().toString(36)`. Accounts runs after reports and before axe, and a saved plan must break nothing later — the new axe planner test reads the fresh default plan.
- The new AA test follows the `/cash-flow` AA test shape (`axe.spec.ts:227`): `colorScheme` + `pangolin_mode` init script + `alexSession` + `watchCsp` + `setMode` + `auditPage`, looping `MODES` light+dark, waiting the planner cards settled with the same five waits as the 320 px home-buying row (`axe.spec.ts:1023-1038`).
- Estimate captions: the h1 disclaimer "Estimates, not a lender's offer (sadly)." (exact-match unique, `HomeBuyingPage.tsx:1325`) in the planner AA test; the glimpse tail (`HomeBuyingGlimpseCard.tsx:64`, `hidden lg:inline`) in the `/cash-flow` AA test after waiting `glimpse-borrow`; the journey asserts the disclaimer, lender caption (:1517), and glimpse tail.

**Never:** no edits to `home-buying.spec.ts`, `apps/**`, the seed, or the privacy harness; no imports from other spec files (only `helpers/`); no `auditPage` tag/impact changes; no caption assertion in the 320 px rows (the glimpse tail is hidden below `lg` by design).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Chip tune | buffer → `0` + Enter | hero equals API ask `{bufferPercentagePoints:"0"}`; `changed` dot visible | — |
| Scenarios | add ×2; type `7.25` on selected C | three side-by-side cards; add disabled + "Three at most"; hero equals API ask of the composed scenario body (chip override rides top level) | — |
| Equity | "Use equity" on first non-muted property from the API | hero + `deposit-line` equal the API ask carrying that pick; `property-result-{id}` quotes "Usable equity" | — |
| Save | unique name, `save-plan` | POST ok; row is newest-first and renders `borrow ~$X at 7.25%` from the list route's own headline | — |
| Reopen | `open-plan-{id}` of the journey's plan | `compare-borrow` shows Saved and Today, both the saved borrow; hero equals it cent for cent; `compare-repayment`/`compare-left` visible; `dropped-inputs-warning` count 0; `close-comparison` clears the tiles | — |
| Glimpse | /cash-flow after the save | `glimpse-borrow` equals the API ask of the latest saved plan's inputs with the stored rate dropped (rule from `cash-flow.spec.ts:20-38`); caption visible at 1280 px; `open-planner` → `/planning/home-buying?rate=<today>` and the hero answers the API | — |
| AA light/dark | planner fully settled, both modes | `auditPage` returns zero WCAG-tag violations; disclaimer visible | — |
| 320 px reflow | both routes (existing rows `axe.spec.ts:983-996`) | zero horizontal overflow, zero violations — unchanged, must stay green | — |

</frozen-after-approval>

## Code Map

- `e2e/home-buying-journey.spec.ts` (new) — the journey. Model: `e2e/loans-property-journey.spec.ts` (self-contained, own `ORIGIN` const :107; `WHOLE` money format as `home-buying.spec.ts:16`). Redeclare in-file (never import a spec): `plan()` compute idiom (:52-63), `scenarioBody` shape (:88-101), `savedPlans` + save-through-UI (:345-364), and `computePlan`/`glimpseBody` from `cash-flow.spec.ts:20-38` verbatim. Sign in via `signInWithPassword(page, loadAccount())`.
- `e2e/axe.spec.ts` — AA describe :138 (`MODES` :57, `setMode` :116, `auditPage` :133). Add a `/planning/home-buying` test after the `/cash-flow` one (:227-266); extend that one with a `glimpse-borrow` wait + caption assert before it opens the Custom popover. 320 px table :982-999 already lists both routes — no change.
- `e2e/playwright.config.ts` — accounts project `testMatch` :89-96; add the spec with a rationale comment like the journey precedent's (:85-86). Runs after reports, before axe.
- `HomeBuyingPage.tsx` selectors: `lender-chip-buffer` :1521 → `chip-input-assessment-buffer`; `scenario-add` :1712, `scenario-card-{i}`, `rate-input` :1438; `property-entry-{id}` :676, `property-result-{id}` :712; `plan-name-input` :1921, `save-plan` :1930; `saved-plan-{id}` :1947 (text `borrow ~$X at Y%`), `open-plan-{id}` :1967; `compare-borrow/-repayment/-left` :2000-2012, `close-comparison` :2019, `dropped-inputs-warning` :1990; disclaimer :1325, lender caption :1517; `hero-borrow` :1363, `deposit-line` :1375.
- `HomeBuyingGlimpseCard.tsx` — `home-buying-glimpse` :34, `glimpse-borrow` :54, tail :64, `open-planner` :41 → `/planning/home-buying?rate={applied}`. APIs: `POST /api/planning/home-buying` (needs `Origin`), `GET`/`POST /api/planning/home-plans`.

## Tasks & Acceptance

**Execution:**
- [ ] `e2e/home-buying-journey.spec.ts` (new) — one `test()` in matrix order: sign in → planner settled → caption asserts → chip tune → scenarios ×3 with 7.25 on C → equity → save → reopen compare → `/cash-flow` glimpse + Open planner. Each beat compares the UI to a direct API ask mirroring the page's body (`scenarioBody` shape; chip override rides top level).
- [ ] `e2e/axe.spec.ts` — new `/planning/home-buying` AA test (light+dark, five settle waits, disclaimer assert); add `glimpse-borrow` + caption waits to the `/cash-flow` AA test.
- [ ] `e2e/playwright.config.ts` — register the journey in the accounts project with a rationale comment.
- [ ] The matrix's rows are proven by the journey and axe runs themselves (e2e behavior; no separate unit tests apply).

**Acceptance Criteria:**
- Given the seeded stack, when `home-buying-journey.spec.ts` runs, then the single journey test passes with only `0`, `7.25` and the plan name as literals.
- Given light and dark, when the axe AA audits run, then `/planning/home-buying` passes with its disclaimer visible and `/cash-flow` passes with the glimpse settled and its caption visible.
- Given the existing 320 px rows, when axe runs, then both routes stay overflow-free and violation-free.
- Given the journey's saved plan now exists, when the full chain (auth→chromium→reports→accounts→axe) runs, then it is green.
- Given the diff, then no file outside `e2e/` changed.

## Implementation Notes

- All three Code Map items landed: new `e2e/home-buying-journey.spec.ts` (353 lines, one journey test),
  `/planning/home-buying` AA test + `/cash-flow` glimpse/caption waits in `e2e/axe.spec.ts`, and the
  accounts registration in `e2e/playwright.config.ts`.
- One sanctioned addition beyond the Code Map letter: the spec also went into the chromium project's
  `testIgnore` — without it the `**/*.spec.ts` catch-all would run the journey before reports seed
  the world. Mirrors the `loans-property-journey.spec.ts` precedent exactly.
- Verified at this tree: `pnpm lint` exit 0 · `pnpm typecheck` clean · journey 1 pass standalone and
  in-chain (accounts, #103) · `axe.spec.ts --grep "planning/home-buying|cash-flow"` 7 pass with the
  journey's saved plan already in the world · full chain (auth→chromium→reports→accounts→axe)
  **161 pass / 3 skip** (baseline 159/2; +1 journey +2 AA modes; the third skip is the pre-existing
  runtime-conditional budgets skip, the other two env-gated). The `health.spec.ts` ✘ is the CSP
  guard's own `test.fail()` self-check, expected-fail by design (same as baseline).
- Review (quick lens): one finding — the `/cash-flow?from=…&to=…` goto range vs the literal budget —
  rejected false after checking `CashFlowPage.tsx:146,341-352` (glimpse independent of the txn range).

## Plan Change Log

## Review Triage Log

| # | Finding | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | `home-buying-journey.spec.ts` — the `/cash-flow?from=2026-04-01&to=2026-06-30` date literals exceed the three-literal budget; moved seed dates could silently read an empty range | false | Checked `CashFlowPage.tsx:146,341-352`: `HomeBuyingGlimpseCard` renders from `glimpsePlan`, computed off the latest saved plan — independent of `latestTxns` — and the journey's /cash-flow assertions (glimpse figure, caption, `open-planner` URL and hero) read nothing range-dependent, so an empty range cannot silently mis-assert. The range string is the suite-wide goto idiom (`cash-flow.spec.ts:50`, `axe.spec.ts:247`, both untouched); the AC's literal budget governs pinned seed figures, not URL strings. No code change. |

## Design Notes

- The journey's power is composition drift: each beat asks the API the body the page *should* be sending and compares figures, so page-composition bugs surface even though nothing pins cents. Reopen proves HB-9 (saved triple vs today, identical here since data did not change); the glimpse proves HB-13's latest-plan rule off the plan the journey itself saved.

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- expected: clean (e2e is typechecked).
- `pnpm exec playwright test home-buying-journey.spec.ts` (seeded stack) -- expected: 1 pass.
- `pnpm exec playwright test axe.spec.ts --grep "planning/home-buying|cash-flow"` -- expected: new AA tests + both 320 px rows green.
- Full chain `pnpm exec playwright test` on a fresh seeded stack -- expected: green (15.10 ran 159 pass / 2 skip; new tests add to that).
