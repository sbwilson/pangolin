---
title: 'Scenarios A, B, C'
type: 'feature'
ticket: '4'
created: '2026-12-06'
status: 'built'
baseline_revision: '9f8d41fcd5c84d21cbe8bf932ab6d04ba751c6b0'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '_bmad-output/specs/spec-pangolin-money/home-buying.md'
  - '_bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-home-buying.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** HB-8 demands up to three named scenarios side by side, one selected driving the headline; today one rate/term drives everything and there is no scenario model, no rate pills, and no rate-variability field anywhere.

**Approach:** Scenarios are page-local state (name, rate, rate variability, term); the selected one feeds the existing hero path via the top-level rate/term overrides it already sends. The request gains an optional `scenarios` array and the response gains per-scenario Repayments / Left-for-actual-life rows; a new Scenarios card handles select, add-duplicate, inline rename, and remove with Undo. Rate pills join the hero's rate controls.

**Decisions (agreed 2026-12-06):**
- Nothing persisted — scenarios live in page state only (saved plans are entry 8). Compute-only.
- Hero path unchanged: the page always sends the selected scenario's rate/term as top-level `annualRatePercent`/`termYears`; `scenarios` is additive and drives only the rows.
- Row math mirrors the hero per scenario: serviceability borrow at that rate (+buffer, DTI cap), repayment via `repaymentFor` at its rate/term, left = take-home − repayment − home costs. Card shows "$X / mo" repayments and "$Y / fn" left (HB-4 fortnightly).
- `rateVariabilityPercent`: typed decimal string, bounds 0–10 pp (epic decision 2026-12-02: typed field beside the rate). Carried per scenario, shown in the card caption when non-zero; NO calculation effect this entry — asserted, like 15.3's rent chip.
- Initial state: one scenario named "Today's rate" seeded once from the first plan's effective rate/term. Add duplicates all inputs of the selected scenario, named by position letter (B, C). A fourth is impossible: dashed "Add scenario" tile with "Three at most" caption, disabled at 3.
- Remove: minimum one scenario; no confirmation; Undo toast (~10 s) restores the card at its old index and selection; removing the selected card selects its neighbour.
- Rate pills (`aria-label="Quick rates"`): today−0.5 / today / +0.5 / +1 pp around a new `inputs.todayAnnualRatePercent` (the shared rate even when typed over); the pill equal to today carries a small "today" tag; clicking sets the selected scenario's rate.

## Boundaries & Constraints

**Always:**
- All maths server-side in packages/app on integer cents + Decimal rate strings (AD-13); web never sums money; compute-only — no persistence, no audit rows, no outbound calls (HB-11/12).
- Reads through existing shared paths; partners byte-identical (AD-28).
- zod validates the scenarios payload; invalid → 400 Validation via the existing parseInput idiom, nothing computed.
- Response stays backward-compatible: no `scenarios` in the request → no `scenarios` key in the response; existing hero/lender/calculator figures and status semantics unchanged.

**Never:** no `home_plan` writes or saved plans (entry 8); no property choices on cards (entry 6 — captions show term and variability only); no rate-stress table (later entry); do not change `serviceability.ts`/`borrowing-power.ts` maths, `privacy.ts`, `visibleScope`/`sharedScope`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Three scenarios, B selected | POST scenarios A/B/C + top-level B rate/term | hero at B; `scenarios` rows in request order with per-rate repayment/left | no error |
| Fourth add | 3 cards exist | add tile disabled, caption "Three at most" | client-side |
| Add duplicates | click Add | new card inherits selected rate/variability/term, name = position letter | no error |
| Rename inline | pencil → editor; Enter/blur commits; Esc cancels | new name shown; untouched text is not an edit | no error |
| Remove → Undo | remove a card, click Undo in window | card restored at original index with selection; toast dismissed | no error |
| Variability typed "1" on C | C caption shows ±1%; response rows + hero byte-identical to empty variability | inert | no error |
| Invalid payload | 4 scenarios, empty name, rate "101", term 0, variability "20" | nothing computed | 400 Validation |
| Partner parity | same body as A and B | byte-identical responses; a private card never feeds a figure | no error |

</frozen-after-approval>

## Code Map

- `packages/app/src/planning/home-buying.ts` — extend `homeBuyingInput` (:43–73, `.strict()`) with optional `scenarios` array (1–3 items: `name` 1–40 chars, `annualRatePercent` via `ratePercentInput`, `termYears` int 1–50, optional `rateVariabilityPercent` decimal string 0–10 via `boundedPercent` :35–41); add `todayAnnualRatePercent` (shared rate read :242–254 with `FALLBACK_ANNUAL_RATE_PERCENT` :26 applied, exposed as string) to `HomeBuyingInputsView` (:76–98); add optional `scenarios?: ScenarioRow[]` to `HomeBuyingPlan` (:133–149) — {name, annualRatePercent, termYears, rateVariabilityPercent|null, repaymentMonthlyCents, leftForActualLifeFortnightlyCents} — computed per scenario by reusing the serviceability call (:377–399) + `repaymentFor` + the left formula (:404–417); hero block :358–421 untouched.
- `packages/domain/src/planner/` — reuse `serviceability()` (serviceability.ts:103), `repaymentFor`/`monthlyToFortnightlyCents` (borrowing-power.ts:122/:34); no domain changes.
- `apps/server/src/http/app.ts:675–681` — body passes whole, no change expected; `apps/server/src/privacy/route-manifest.ts:369–383` — add `scenarios` + selected values to the sample body; completeness gate `apps/server/src/privacy/privacy.test.ts:546`.
- `apps/web/src/api.ts:2250–2365` — mirror `ScenarioRow`, add `scenarios` to `HomeBuyingOverrides`; `hooks/useHomeBuying.ts` unchanged (JSON.stringify query key handles arrays).
- `apps/web/src/pages/HomeBuyingPage.tsx` — scenario state beside the overrides memo (:316–325): `{id, name, rate, variability, term}[]` + `selectedId`; seed once from the first plan (`inputs.annualRatePercent`/`termYears`); `buildOverrides` derives top-level rate/term from the selected scenario; hero rate controls (:442–472) edit the selected scenario; NEW Quick-rates pill row above the slider (pill precedent `ForecastPage.tsx:49–56`, `SEGMENT` classes); NEW Scenarios card after the Lender card (:644), before Inputs (:646): mockup `.scen` grid + `.sc` cards — letter disc (positional A/B/C), name + pencil, dl Rate/Repayments/Left from `plan.scenarios[i]`, caption "{term} years" + "±{v}% rate swing" when set, `.drv` "Drives the number above" on selected (2px primary border + filled disc), dashed "Add scenario"/"Three at most" tile disabled at 3 (mock :262–280); inline rename reuses the `ChipEditor` idiom (:204–251, untouched-text ≠ edit); remove + Undo toast copying `GoalsPage.tsx:216–227/769–806` (role="status", data-testid="undo-toast", ~10 s timer); remove hidden at 1 scenario.
- Tests: `packages/app/src/planning/home-buying.test.ts` (rows per matrix row, absent→no key, 400s; fixture style :36–101, loan rate series 6/6.5/7% :257–285); `apps/server/src/http/home-buying-seed.test.ts` (hand-pinned rows for scenarios at 6.5/7/7.5%, variability inert, parity, zero audit; header pins :1–29); `HomeBuyingPage.test.tsx` (select moves hero + pill/slider echo, add/dup/max-3/rename/remove+Undo); `e2e/home-buying.spec.ts` (3 cards side by side; page↔API row comparison via `plan()` helper :25–32; existing hero pins stay valid).

## Tasks & Acceptance

**Execution:**
- [x] `packages/app/src/planning/home-buying.ts` + `.test.ts` — scenarios zod, `todayAnnualRatePercent`, per-scenario rows.
- [x] `apps/server/src/privacy/route-manifest.ts` — sample body gains `scenarios`.
- [x] `apps/web/src/api.ts` + `apps/web/src/pages/HomeBuyingPage.tsx` — scenario state + seed, overrides from selection, Quick-rates pills, Scenarios card (select/add/rename/remove/Undo, max 3).
- [x] `apps/web/src/pages/HomeBuyingPage.test.tsx` — scenario interaction coverage.
- [x] `apps/server/src/http/home-buying-seed.test.ts` — hand-derived row pins, variability-inert assertion, partner byte-parity with scenarios.
- [x] `e2e/home-buying.spec.ts` — scenarios side-by-side + rendered-vs-API row comparison.

**Acceptance Criteria:**
- Given the seeded page, when it loads, then one card "Today's rate" shows today's rate and 30 years; Add duplicates until 3 cards sit side by side; the add tile is then disabled with "Three at most" and a fourth cannot be added.
- Given three scenarios with different rates/terms, when selecting another card, then the hero, repayment tiles, rate pills/slider/typed field and term input move to that scenario's values and "Drives the number above" follows the selection.
- Given a card removed, when Undo is clicked within the window, then it returns at its original index with its inputs and the selection is restored.
- Given any scenarios body, then each card's Repayments/Left equal the server rows, hand-derived and pinned in the seed test; `rateVariabilityPercent` changes no figure.
- Given partners A and B with the same scenarios body → byte-identical responses; invalid payloads → 400 with nothing computed.

## Implementation Notes

- Per-scenario `annualRatePercent` uses `boundedPercent("0", "100")` (which wraps `ratePercentInput`):
  the frozen matrix rates a "101" % rate a 400, and plain `ratePercentInput` sets no ceiling (the
  top-level field stays unbounded — "12.5" above the slider is still valid, asserted in the page test).
- Card selection is the letter disc (`aria-pressed` button), not a `role="button"` card: the rename
  and remove buttons would nest interactive controls inside an interactive role, which axe rejects
  (the home-buying route is audited in `axe.spec.ts`); a bare `onClick` on the card div is rejected
  by biome's a11y rules.
- The ± swing gets its own pencil on the caption row reusing `ChipEditor` — the matrix row "Variability
  typed '1' on C" needs a typing affordance the static mockup caption does not draw. Clearing it to
  empty or "0" sends nothing.
- Web sanitizes scenario junk client-side (rate outside 0–100, non-integer term): the card keeps the
  mid-typing text but the wire carries the last valid text, so no partial input can 400 the page.

## Plan Change Log

## Review Triage Log

| # | Finding (lens) | Verdict | Evidence / disposition |
|---|----------------|---------|------------------------|
| 1 | `removeScenario` reselects a neighbour even when a NON-selected card is removed, moving the hero off the card the user didn't touch (quick) | medium — patch (applied) | Verified at HomeBuyingPage.tsx `removeScenario`: `setSelectedId(neighbour?.id ?? null)` is unconditional, contradicting the frozen "removing the selected card selects its neighbour". Fix: reselect only when the removed card was the selected one; page test pins it. |
| 2 | `undoRemove` restores `selectedId` even when the re-insert was skipped (3 cards by then), leaving the id dangling — no disc pressed, no driver line, rate/term editors silently drop input (quick) | medium — patch (applied) | Verified at HomeBuyingPage.tsx `undoRemove`: the `>= 3` guard returns the list unchanged but `setSelectedId(removal.selectedId)` still runs with the removed card's id. Fix: restore the selection only when the card was actually re-inserted; page test pins it. |
| 3 | Quick-rate pills render below the slider, plan's Code Map said above (quick) | false — rejected | Checked the mockup the plan cites: `key-home-buying.html` puts the `.rate` slider row before the `.pills` group — the implementation matches the mockup; the Code Map's "above" was a loose parenthetical, not intent. |
| 4 | AC2's pill/slider echo with the selection is asserted by no test — the `appliedRate`→pill-highlight wiring at selection change has zero coverage (quick) | low — patch (applied) | Verified in HomeBuyingPage.test.tsx: the selection test asserts hero/rate-input/term/driver line only; no `rate-pill-*` `aria-pressed` or slider value read. A refactor could silently mis-highlight which rate is applied. Fix: selection test extended to assert both follow the chosen card. |
| 5 | Swing editor clears only the exact text "0" — "0.0"/"0.00" are refused as invalid instead of clearing (quick) | low — patch (applied) | Verified at `parseSwing`: `text === "0"` plus `scenarioVariability`'s `> 0` gate rejects every other zero form, so clearing a swing by typing 0.00 fails. Fix: compare numerically — any parseable zero clears. |
| 6 | axe/overflow audit of /planning/home-buying races the scenario seed, so the new cards may never be audited (quick) | low — patch (applied) | Verified at axe.spec.ts: the route waits only for `hero-borrow` (first, no-scenarios plan) then immediately checks overflow and audits; the cards need the seed + a second debounced ask (~300 ms). The two-phase page is new in this change, so its cards' 320 px/axe coverage was introduced uncovered. Fix: the home-buying branch also waits for `scenarios-card` visible before overflow + audit. |

## Design Notes

Rows are keyed by request order — the client maps `plan.scenarios[i]` to its card by index; rename/reorder never re-sorts the request. Keeping the hero driven by top-level rate/term (not a server selected-index) means every 15.1/15.3 pin and the calculator default-to-hero-borrow behavior survive untouched; the duplication of the selected rate/term (top-level + in the array) is deliberate and asserted equal in app tests. `todayAnnualRatePercent` exists because pills must center today's shared rate even while a typed rate overrides the hero value. Scenario array round-trips through the existing `JSON.stringify` debounce key — order is array order, so the 300 ms debounce needs no changes.

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` — clean.
- `pnpm vitest run packages/app/src/planning/home-buying.test.ts` — rows, absent-key, 400 cases green.
- `pnpm vitest run apps/server/src/privacy apps/server/src/http/home-buying-seed.test.ts` — manifest gate, hand pins, variability-inert, parity green.
- `pnpm vitest run apps/web` — scenario/pill/rename/undo tests green.
- `pnpm vitest run e2e/home-buying.spec.ts` (live-server gate) — three cards, selection, row comparison green.
  (Run as Playwright: vitest does not collect `e2e/*.spec.ts`; the gate was
  `pnpm exec playwright test home-buying.spec.ts --project=reports --no-deps` against a fresh
  seeded server, plus `axe.spec.ts` — 5/5 and 53/53 respectively.)
