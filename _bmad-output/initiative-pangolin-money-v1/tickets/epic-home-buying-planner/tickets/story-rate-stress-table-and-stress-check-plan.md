---
title: 'Rate-stress table and stress check'
type: 'feature'
ticket: '5'
created: '2026-12-06'
status: 'built'
baseline_revision: '63a29f5ec4203ffa46548e4eff5cdc4255bfac2d'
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

**Problem:** HB-6 demands a "What's left if rates misbehave" table — a row per scenario rate plus a hatched +3 pp stress row, each the monthly amount left after repayments and home costs — and a stress check passing only when what's left AFTER usual spending at the stress rate is ≥ $0. Today every "left" (hero, scenario rows) is before-spending; no stress-rate row exists.

**Approach:** Additive server-computed `stress` view on the plan, gated on the request's `scenarios` array exactly like 15.4's rows: the hero's loan held constant, `repaymentFor` at each row rate (scenario rates + hatched stress rate = plan rate + buffer), left = take-home − repayment − home costs. The check subtracts usual spending from the stress row. New stress card between hero and lender cards: mockup `.sb` bar rows, hatched stress row, selected row bold, pass chip or plain warning.

## Decisions (agreed 2026-12-06)

- Buffer-linked stress rate: the hatched row = plan rate + the editable buffer chip (default 3 pp), always equal to the lender card's "tests at" figure; "+{buffer} %" and "Survives a {buffer} % rate jump" labels follow the chip.
- Full plan kept at 2,562 tokens (human accepted over the 1,600 guidance): the check's figure is the table's stress row — the two ship together or not at all.

## Boundaries & Constraints

**Always:**
- All maths server-side, integer cents + Decimal rate strings (AD-13); web never sums money (bar widths are % of the largest row — presentation only); compute-only: no persistence, audit, or outbound calls (HB-11/12).
- Every row prices the SAME loan: hero borrow clamped ≥ 0 at the top-level term; only the rate varies (mockup caption "Every row keeps the same loan").
- Row amounts are monthly, BEFORE usual spending; only the check subtracts spending, passing only when the after-spending figure at the stress rate ≥ 0. The stress rate equals the lender card's "tests at" figure (`lender.assessmentRatePercent` when the hero exists).
- `stress` present iff `scenarios` is in the request (15.4's "no request array, no response key"); empty planner follows the scenario-row convention (take-home null → 0 figures, never a pass).
- Partners byte-identical (AD-28); the manifest sample body already carries scenarios, so its replay covers the new key.

**Never:** no new request fields (derive from `scenarios` + chip overrides); no saved plans (entry 8), no property/rent reads (entry 6); no change to hero/lender/scenario figures or `serviceability.ts`/`borrowing-power.ts` maths, `privacy.ts`, scope helpers; no `<table>` or generic component — grid rows in the `.sb` idiom.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Seeded three scenarios | A/B/C 6.5/7/7.5 %, top "7", defaults | rows at 6.5/7/7.5 + hatched stress row at 10 (= 7 + buffer 3); amount = take-home − repayment(hero loan @ row rate) − home costs; hand-pinned | no error |
| Buffer chip override | `bufferPercentagePoints: "2"` | stress row moves to 9 %; label "+2 %"; survives recomputed | no error |
| Survives flips | a living-costs override below spending + card commitment − home costs, or home costs typed above the cushion (assessed living − spending + commitment), crossing after-spending at the stress rate through $0 — typed spending alone cannot flip it: it moves the walk and the check together (identity in Design Notes) | chip "Survives a 3 % rate jump (…)" → plain warning with monthly shortfall | no error |
| Spending unknown | `usualSpendingMonthlyCents` null | rows shown; no pass — warning invites sharing/typing spending | no error |
| No scenarios | request without `scenarios` | no `stress` key; response byte-identical to today's | no error |
| Empty planner | no shared pay | stress rows with 0 figures; never a pass | no error |
| Partner parity | same scenarios body as A and B | byte-identical incl. `stress`; zero audit rows | no error |

</frozen-after-approval>

## Code Map

- `packages/app/src/planning/home-buying.ts` — add `StressRow` + view types beside `ScenarioRow` (:164–174), optional `stress?:` on `HomeBuyingPlan` (:176–197). Compute after the scenario loop (:488–531) when `parsed.scenarios !== undefined`: loan = `heroBorrowCents` clamped ≥ 0, term = top-level `termMonths`; stress rate = `new Decimal(annualRatePercent).plus(buffer)` (`Decimal` imported :15; equals `lender.assessmentRatePercent` when status ok); per row `repaymentFor` (:512–517) + left formula (:518–521, 0 when take-home null); `leftAfterSpendingMonthlyCents` = stress-row left − (spending ?? 0), null when spending null; `survivesRateJump` = take-home && spending && after ≥ 0. View `{ stressAnnualRatePercent, bufferPercentagePoints, survivesRateJump, leftAfterSpendingMonthlyCents: number|null, rows: {annualRatePercent, leftMonthlyCents, isStress}[] }` — rows = request order + stress row appended, names map by index like 15.4. Append `...(stress === undefined ? {} : { stress })` at :563. No zod change.
- `packages/domain/src/planner/` — reuse `repaymentFor` (borrowing-power.ts:122); no changes.
- `apps/web/src/api.ts:2250–2399` — mirror stress types; no `HomeBuyingOverrides` change.
- `apps/web/src/pages/HomeBuyingPage.tsx` — new card `data-testid="stress-card"` after hero (:891), before lender (:893), same `mt-4 rounded-xl border border-border bg-card p-4` convention; render only when `plan.stress`. h3 "What's left if rates misbehave" + sub "Monthly, after repayments and home costs" (mock :244). Rows per `.sb` (mock :182–187): label "{name} · {rate} %" (stress "+{buffer} % · {rate} %") · 10 px rounded-full track, fill width = left ÷ max left (clamp ≥ 0) · right-aligned whole-dollar amount. Selected scenario row bold (`.sb.on`); stress row hatched — BudgetCard.tsx:194–201 arbitrary-value `repeating-linear-gradient(135deg,…)` idiom. Below: pass chip (accent fill, primary text, check path `M5 12.5l4.5 4.5L19 7.5`, "Survives a {buffer} % rate jump ({stress rate} %)") or plain warning in warning colour (DESIGN.md :362) with shortfall, or spending-unknown wording when `inputs.usualSpendingMonthlyCents` null; caption per mock :247 (hatched row = test rate, same loan every row).
- `apps/server/src/privacy/route-manifest.ts:371–390` — body already has `scenarios`; expect NO change.
- Tests — `packages/app/src/planning/home-buying.test.ts`: extend scenario fixtures (:763–823): rows, gate, buffer override, survives flip, null spending, empty zeros, absent key. `apps/server/src/http/home-buying-seed.test.ts`: extend pins (:362–371) with hand-derived stress rows at 6.5/7/7.5/10 on hero loan 30 841 966 / 360 months, survives flip, parity, zero audit — hand arithmetic in comments, never from running the code. `HomeBuyingPage.test.tsx`: rows/bold/hatch, chip ↔ warning, unknown-spending wording. `e2e/home-buying.spec.ts`: stress card visible, page↔API rows via `plan()` (:33–40), no hardcoded seed figures.

## Tasks & Acceptance

**Execution:**
- [x] `packages/app/src/planning/home-buying.ts` + `.test.ts` — stress view + rows per matrix; gate on `scenarios`.
- [x] `apps/web/src/api.ts` + `HomeBuyingPage.tsx` + `HomeBuyingPage.test.tsx` — type mirror; stress card (bars, hatch, bold, chip/warning, caption).
- [x] `apps/server/src/http/home-buying-seed.test.ts` — hand pins, survives flip, byte-parity, zero audit.
- [x] `e2e/home-buying.spec.ts` — stress card + row comparison.

**Acceptance Criteria:**
- Given the seeded page with three scenarios, then the stress card shows one row per scenario rate plus the hatched stress row, amounts equal the API rows (monthly, before spending), selected row bold, stress rate = the lender card's "tests at" figure.
- Given spending below the stress line the chip reads "Survives a 3 % rate jump (…)"; when a walk-decoupling lever (living-costs override, or home costs above the cushion) crosses after-spending at the stress rate through $0, a plain warning shows the shortfall — flipping exactly at the crossing (amended 2026-12-07: typed spending cannot be the lever, see the matrix row).
- Given a request without `scenarios`, no `stress` key appears and all existing figures are byte-identical to before this change.
- Given partners A and B, same scenarios body → byte-identical incl. `stress`; zero audit rows.

## Implementation Notes

## Plan Change Log

- 2026-12-06 (build): seed pins ride the request that actually carries them. The Code Map's
  "hero loan 30 841 966" is the DEFAULT body's hero; `scenariosBody` selects 7 %, whose hero
  is the 10 % walk's 29 551 549 — so the pinned stress rows are 1 340 714 / 1 330 892 /
  1 320 871 / 1 268 164 on 29 551 549 (matrix row "A/B/C 6.5/7/7.5 %, top 7" governs). The
  10 % row follows from the walk's duality (that loan is exactly what a 259 336 repayment
  buys at 10 %), and the check's +38 000 is the card commitment — both derived in the header.
- 2026-12-06 (build): the stress view reads the buffer chip as `serviceability` does
  (`parsed.bufferPercentagePoints ?? SERVICEABILITY_DEFAULTS`), which is what keeps
  `stressAnnualRatePercent` equal to `lender.assessmentRatePercent` byte-for-byte.
- 2026-12-07 (step-03 matrix audit, human-approved): matrix row "Survives flips" and AC2
  amended — with the buffer-linked stress rate the check's figure is
  `assessed-living + commitment − home costs − spending`, independent of typed spending once
  spending ≥ HEM (the walk sizes the loan the check prices), so the original trigger
  "spending typed past the crossing" is unreachable on the real server; no code change can
  satisfy it without breaking the frozen same-loan/buffer-linked design. The row now names
  the walk-decoupling levers. KEEP: the ±1-cent living-override crossing pins (app + seed
  tests) and the mock-server page flip test. Added: a seed test flipping by typed home
  costs — the cushion is exactly the 38 000 card payment, so 38 000 passes (≥ 0) and
  38 001 fails by the cent.

## Review Triage Log

| # | Finding (lens) | Verdict | Evidence / disposition |
|---|----------------|---------|------------------------|
| 1 | Stress rate added in `Decimal` (shared default precision 20) while `serviceability` adds in its private precision-40 clone — long rate strings diverge and the "equals `lender.assessmentRatePercent`" invariant breaks; hatched row priced at a different rate than the walk (quick) | low — patch (applied) | Verified: `packages/shared/src/money.ts:5` re-exports raw decimal.js (clone at :81 is private); `serviceability.ts:13` is `Decimal.clone({ precision: 40, ROUND_HALF_EVEN })`; `ratePercentInput` (loan-terms.ts:18-26) caps no digit count, so `"12.34567890123456789012"` + `"3"` rounds to 20 sig digits against the walk's 40. Everyday rates never reach it; API-level inputs can. Fix: compute the stress rate in a local precision-40 half-even clone (house idiom, borrowing-power.ts:12) and pin the parity with a long-rate test. |
| 2 | The "hides the stress card" page-test comment claims the mock answers without scenarios; `mockServer()` actually returns scenario rows for scenario-carrying requests — the card hides only because the mock never sets `stress` (quick) | low — patch (applied) | Verified at `HomeBuyingPage.test.tsx` `mockServer()` (:117–135): it mirrors the 15.4 rows whenever the request carries `scenarios`, and the seed effect sends one; the assertion passes via the `plan?.stress !== undefined` gate. Misleading comment could prompt a wrong "fix" of the gate. Fix: correct the comment to the real mechanism. |

## Design Notes

Rows keep the hero's loan fixed while 15.4's scenario cards re-borrow per rate — different questions ("what does MY loan cost if rates move" vs "what could I borrow there"), so non-selected rows legitimately differ from the card figures; the selected row equals the hero because loan and rate coincide. The after-spending figure never touches the walk: hero's left formula minus `usualSpendingMonthlyCents` at the stress rate — deliberately NOT the lender's assessed living (HEM, commitments), which has its own card.

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` — clean.
- `pnpm vitest run packages/app/src/planning/home-buying.test.ts` — stress rows, gate, survives green.
- `pnpm vitest run apps/server/src/privacy apps/server/src/http/home-buying-seed.test.ts` — parity replay, hand pins, zero audit green.
- `pnpm vitest run apps/web` — stress card tests green.
- `pnpm exec playwright test home-buying.spec.ts --project=reports --no-deps` on a fresh seeded server, plus `axe.spec.ts` — wait on `stress-card` in the axe branch as 15.4 did for `scenarios-card`.
