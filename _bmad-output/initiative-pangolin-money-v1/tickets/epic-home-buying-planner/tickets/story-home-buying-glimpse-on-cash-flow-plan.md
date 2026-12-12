---
title: 'Home buying glimpse on Cash flow'
type: 'feature'
ticket: '8'
created: '2026-12-12'
status: 'built'
baseline_revision: '41dece3dc8e5cc01b05d7b9e05f42213c75bade9'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '_bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-cash-flow.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** HB-13 — the planner's answer lives only at `/planning/home-buying`; the couple looking at `/cash-flow` cannot see the borrowing picture beside latest transactions, at today's rate, from their latest saved plan.

**Approach:** A Home buying glimpse card beside LatestTransactionsCard on `/cash-flow`, composed entirely from existing endpoints: `fetchHomePlans()` newest-first (its `plans[0]` is the latest saved plan), replayed into the existing compute POST `useHomeBuying` with the stored rate stripped, so figures answer at today's rate; the live default (`{}` ask) when nothing is saved. `quickRatePills(todayAnnualRatePercent)` pills re-ask with the pill's rate and swap figures in place; "Open planner" navigates to `/planning/home-buying` carrying the selection as URL search params. No new server route, domain, or manifest change.

## Decisions (agreed 2026-12-13)

- Open planner carries the **rate only** (option a): `/planning/home-buying?rate=<pill>` — the planner opens its fresh Pangolin estimate at the chosen rate; no `?plan=` replay, no comparison tiles at landing. "Same scenario selected" is read as the same pill rate applied.
- Empty/no-headroom (hero null): **render no glimpse card** (option a) — silent; no invented copy. The card appears only when the compute answers `status: "ok"` with a hero.

## Boundaries & Constraints

**Always:**
- Figures only from `POST /api/planning/home-buying` and `GET /api/planning/home-plans` — both already manifest-registered and `sharedScope()`-pinned, so HB-10 byte-identity is inherited (entry 9 adds the privacy-scenario legs). Client sends rate strings and picks bodies; every cent stays server-side (HB-12).
- Glimpse compute body: latest saved plan's `inputs` minus `annualRatePercent` and `selectedScenarioName` (`properties` kept), or `{}` when no plan; plus `annualRatePercent: <pill>` only when a non-today pill is selected. Never send `scenarios` or `calculatorAmountCents`.
- Pills: `quickRatePills(plan.inputs.todayAnnualRatePercent)`; the pill equal to today carries the small "today" tag; the pill matching the applied rate sits pressed (`aria-pressed`, mirroring HomeBuyingPage.tsx:1453-1476 incl. local PILL/PILL_ON classes).
- Copy verbatim from key-cash-flow.html: header "Home buying" + link "Open planner →"; lead "At today&#8217;s {rate}%, without living on two-minute noodles, you could borrow" (the "today&#8217;s " prefix and the noodles clause render only at the today pill / on `lg` — phone reads "At {rate} you could borrow"); figure `formatWholeDollars(hero.borrowCents)`; sub-line "and still have {formatWholeDollars(leftForActualLifeFortnightlyCents)} a fortnight for actual life." + on `lg` only " Estimates, not a lender&#8217;s offer (sadly)."; tiles "Repayments" `{mo} / mo` note "{fn} a fortnight" and "Left for actual life" `{mo} / mo` note "Room for the odd smashed avo" — tiles `hidden` below `lg` (phone mock has none).
- Failed plan ask or failed list read: render nothing (15.7's silent-degradation precedent); last good figures survive a refetch failure via `useHomeBuying`.
- Cross-page handoff via URL search params only (the established idiom — never router state).

**Never:** no new server route, no change to `packages/app`, `apps/server` (incl. route-manifest — no new routes to register), `api.ts`, or `useHomeBuying`; no change to `HomeBuyingPlan`'s shape or any 15.1–15.7 byte pin; no saving, deleting, or mentioning plans beyond the glimpse (no save UI); no "Some inputs are no longer shared" banner on the glimpse (planner-reopen only — glimpse figures silently recompute from today's shared data); no client-side money math.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Saved plan | list non-empty, stored rate 7.5, today 6.5 | card computes from stored inputs **at today's rate** (POST body = stored inputs minus `annualRatePercent`/`selectedScenarioName`); today pill pressed | — |
| No saved plan | list `[]` | live default: POST body `{}`; today pill pressed | — |
| Pill click | pick today+1 | debounced re-ask with `annualRatePercent: <pill>`; figures swap in place; no navigation; pill pressed moves | 300 ms debounce, keepPreviousData |
| Saved input now private | a stored property choice's account flipped | `homeBuying` ignores the id; figures recompute without it; no glimpse message | — |
| Planner empty / no headroom | `status` ≠ ok (hero null) | no glimpse card rendered (Decision 2026-12-13) | — |
| List fetch fails | GET home-plans errors | default figures still render; no error UI | silent |
| Compute fails | POST errors | last figures held (`useHomeBuying`); if never landed, no card | silent |
| Open planner | click link at pill today+1 | navigate `/planning/home-buying?rate=<pill>`; planner hero computes at that rate, matching pill lit | — |
| Partner parity | both partners, shared data | byte-identical responses on both routes (existing pins + manifest gate) | — |

</frozen-after-approval>

## Code Map

- `apps/web/src/pages/CashFlowPage.tsx` — wrap :259-265 (LatestTransactionsCard) and the new card in `<div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1.25fr_1fr]">` (DESIGN.md:492); drop `mt-6` from LatestTransactionsCard's root (only used here + its own test) and add `mt-6` to the wrapper. Data: `useQuery(["home-plans"], fetchHomePlans)` + `useHomeBuying(body)` where `body` derives per the frozen rule from `plans[0]` + selected pill state; render `{plan ? <HomeBuyingGlimpseCard/> : null}` inside the regular-content branch only.
- `apps/web/src/components/HomeBuyingGlimpseCard.tsx` (new) — presentational: header + `<Link to="/planning/home-buying" search={{ rate: appliedRate }}>`; lead/figure/sub-line with the responsive spans above; pills (mirror HomeBuyingPage.tsx:1453-1476: fieldset, `aria-pressed`, `rate-pill-<value>` testids, local PILL/PILL_ON strings from :214-216); two tiles (mirror CashFlowPage.tsx:135-140 tile pattern), `hidden lg:`. Props: `{ plan, savedName, pickedRate, onPickRate }`; lead rate = `plan.inputs.annualRatePercent` (the server echo), today word when it equals `inputs.todayAnnualRatePercent`; `savedName` shown as a muted "From “{name}”" line when present [ASSUMPTION copy].
- `apps/web/src/routes/search.ts` — `HomeBuyingSearch { rate?: string }` + `validateHomeBuyingSearch` (per validateForecastSearch's drop-invalid idiom): `rate` must match RATE_RE's exact shape `/^(?:\d+(?:\.\d*)?|\.\d+)$/` — the pill set inherits the shared rate's precision, which `ratePercentInput` does not cap (review finding 1); any other name dropped.
- `apps/web/src/routes/home-buying.tsx` — add `validateSearch: validateHomeBuyingSearch`.
- `apps/web/src/pages/HomeBuyingPage.tsx` — intake once per mount: `useSearch({ from: "/planning/home-buying" })`; `rate` → same-mount `applyRateToSelected(rate)` (runs before the 300 ms debounce fires; with a seeded card it edits the card, matching the pill flow).
- Tests — `CashFlowPage.test.tsx`: add `fetchHomePlans`/`fetchHomeBuying` to the `vi.mock("../api.ts")` factory; cover the matrix rows (stored-inputs-minus-rate body via the mocked fetch's call args; pill click re-ask; hidden on hero null / error; copy strings). `HomeBuyingPage.test.tsx`: `renderPage` gains a url arg; `?rate=7.09` opens with the hero asked at 7.09 and that pill pressed. `e2e/cash-flow.spec.ts`: glimpse visible; pill click changes the figure without leaving `/cash-flow`; Open planner lands on `?rate=` and the hero matches. `e2e/axe.spec.ts` needs no change (`/cash-flow` already audited).

## Tasks & Acceptance

**Execution:**
- [x] `HomeBuyingGlimpseCard.tsx` (new) — card, lead/figure/sub-line, pills, tiles, Open planner link — the HB-13 surface.
- [x] `CashFlowPage.tsx` + `LatestTransactionsCard.tsx` — grid wrap + data queries + body derivation — layout DESIGN.md:492, composition per frozen rule.
- [x] `routes/search.ts` + `routes/home-buying.tsx` — validator + `validateSearch` — URL contract for the handoff.
- [x] `HomeBuyingPage.tsx` — mount intake of `?rate=` — the landing side of the handoff.
- [x] `CashFlowPage.test.tsx` + `HomeBuyingPage.test.tsx` + `e2e/cash-flow.spec.ts` — matrix coverage incl. POST-body-shape assertions — proves the composition rule and the handoff.

**Acceptance Criteria:**
- Given a saved plan stored at 7.5% and today's rate 6.5%, when /cash-flow renders the glimpse, then the figures are the stored inputs computed at 6.5% (POST body carries stored inputs without `annualRatePercent`) and the today pill is pressed.
- Given the glimpse, when a pill is clicked, then figures update in place with no navigation and no change to any saved plan.
- Given a pill selected, when "Open planner →" is clicked, then `/planning/home-buying` opens with `?rate=<pill>` and its hero computes at that rate with the same pill pressed.
- Given either partner with the same shared data, both partners' home-plans and home-buying responses are byte-identical (existing privacy gate green; no manifest diff).
- Given nothing changed on the server, `pnpm vitest run apps/server` (all 15.1–15.7 pins + privacy gate) is green unedited.

## Implementation Notes

- **Deviation (verified necessary):** `?rate=` intake seeds `fields` via the `useState` initializer instead of the plan's once-per-mount effect — `useHomeBuying`'s *first* ask fires immediately (its debounce only delays later edits), and a test proved the effect loses the race (a `{}` ask went out first). The initializer guarantees the first ask carries the rate: strictly stronger acceptance behavior, same landing state the plan described.
- The grid wrapper renders only when at least one of the two cards has data — avoids an empty `mt-6` spacer when neither landed.
- Known transient: with a saved plan, the immediate `{}` ask can flash live-default figures until the list read lands and the saved-inputs re-ask replaces them (the hook has no `enabled` flag and modifying it is a frozen Never; the pill state and final figures are always the composed body's).
- Review patch (2026-12-13, triage rows 1–3): `validateHomeBuyingSearch` takes RATE_RE verbatim so long-precision pills survive `?rate=`; pills and the handoff link light/derive from the applied echo only (`pickedRate` prop gone); the `[ASSUMPTION]` "From “{name}”" line was removed with its prop — it could misattribute live-default figures to a named plan.
- **Matrix Test Audit mapping** — row 1 → `CashFlowPage.test` "computes the glimpse from the latest saved plan with the stored rate stripped"; row 2 → "renders the home buying glimpse … at today's rate" (`{}` ask + today pill); row 3 → "re-asks at a pill's rate and swaps the figures in place, saving nothing"; row 4 → the 15.7 seed flip legs in `home-buying-seed.test.ts` (compute ignores the unshared id) — ran green, and the glimpse card structurally renders no message (sub-line asserted to exact textContent); row 5 → "renders no glimpse when the compute answers without a hero"; row 6 → "keeps asking the live default silently when the saved-plans read fails"; row 7 → "renders no glimpse and no error UI when the compute never lands"; row 8 → "carries the pressed pill's rate to the planner" + `HomeBuyingPage.test` "?rate=7.09" intake; row 9 → privacy gate + 15.1–15.7 pins green, zero server diff.
- e2e legs (`e2e/cash-flow.spec.ts`) are written but were **not executed** here — no Docker/seeded stack in this environment. Needs `--project=reports` + axe `/cash-flow` on a freshly seeded server before release.
## Plan Change Log

## Review Triage Log

| # | Finding (lens: quick) | Verdict | Evidence / resolution |
|---|---|---|---|
| 1 | Handoff regex silently drops >2-decimal pill rates (`search.ts` `PILL_RATE` vs the Link) | medium | Verified: `ratePercentInput` (loan-terms.ts:18-26) sets no decimal cap, so a shared today rate like `6.075` yields pills `5.575…7.075`; `PILL_RATE` drops `6.575` from `?rate=` and the planner opens at today — AC3 fails silently. The plan's pinned regex carried a wrong premise: RATE_RE (HomeBuyingPage.tsx:44) deliberately takes arbitrary decimals. Patch: validator takes RATE_RE's shape; Code Map amended. |
| 2 | Pressed pill follows the pending pick, not the applied echo; picking today back leaves the old pill pressed while the `{}` ask is in flight | low | Verified: `pressed = pickedRate ?? applied` in the card vs the planner's applied-only lighting (`appliedRate`, HomeBuyingPage.tsx:1320-1321,1460). The frozen rule says "the pill matching the applied rate sits pressed" — the fix restores it. Patch: light from `applied` alone; drop the `pickedRate` prop. |
| 3 | `From “{name}”` attributes figures to the saved plan when they are the live-default ones — transiently before the saved-inputs echo, and indefinitely if that ask fails while `keepPreviousData`/`lastPlan` hold the `{}` figures | medium | Verified: `savedName` rides list-read state, figures ride `useHomeBuying`'s last plan (useHomeBuying.ts:36-45); the hook cannot say which ask produced the echo and changing it is a frozen Never. Patch: remove the `[ASSUMPTION]` From line and the `savedName` prop — pure deletion; the mock never drew it. |
## Design Notes

- The glimpse is deliberately stateless composition: "latest saved plan at today's rate" = `plans[0]`'s stored inputs with the stored rate stripped — the server's default rate read (`reads.sharedRate ?? FALLBACK`, home-buying.ts:704) *is* today's rate, so no rate value needs to round-trip before first figures land.
- Dropping `annualRatePercent` from stored inputs is display intent, not math: it's the same choice the pill makes; every figure still comes from the pinned compute.
- Quick-rate rule duplication (web `quickRatePills` vs any future need) stays web-only — the server never needs the pill set.

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- expected: clean.
- `pnpm vitest run apps/web` -- expected: glimpse card cases, CashFlowPage matrix rows, HomeBuyingPage `?rate=` intake green; existing suites untouched-green.
- `pnpm vitest run apps/server/src/privacy apps/server/src/http` -- expected: manifest gate and all 15.1–15.7 pins green unedited (no server diff).
- `pnpm exec playwright test cash-flow.spec.ts --project=reports --no-deps` on a freshly seeded server + axe `/cash-flow` -- expected: pill-in-place and Open planner legs green; phone layout hides tiles, no h-scroll.
