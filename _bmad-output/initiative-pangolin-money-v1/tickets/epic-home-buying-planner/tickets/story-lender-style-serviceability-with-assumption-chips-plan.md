---
title: 'Lender-style serviceability with assumption chips'
type: 'feature'
ticket: '3'
created: '2026-12-04'
status: 'built'
baseline_revision: '598c26d89063f4ed1c717681af7869aaecd8e12a'
route: 'full'
route_source: 'auto'
risk: 'high'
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

**Problem:** HB-1 demands the headline is *always* the lender-style estimate, but the hero still shows the simple figure — entry 15.1 deferred the lender maths, HEM, and card-limit UI to this entry.

**Approach:** A pure `domain/planner` serviceability rule (higher-of living costs, card-limit commitments, assessment-rate test, DTI cap) wired into the existing `homeBuying` use case; the page switches the hero to the lender figure and gains a "Lender-style estimate" card with five editable assumption chips plus Simple / Lender-style / Debt-to-income tiles.

## Decisions (agreed 2026-12-05)

- Living-expenses chip editor: a $/month override of the assessed living cost; default = the computed higher-of (editor prefills the effective value; once changed the chip shows the override figure).
- HEM unset for the current FY: fall back to actual-only living costs, chip shows yours-only wording; the hero never refuses.
- DTI annual gross: Σ shared anchors' `expectedGrossCents` × periods/year (fortnightly ×26, monthly ×12) — mirrors the net-pay annualising idiom.
- Override validation bounds (server zod): buffer 0–10 pp; living costs 0–10_000_000 cents/mo; rent 0–100%; card rate 0–10 %/mo; DTI 1–15×.

## Boundaries & Constraints

**Always:**
- All maths server-side in `packages/domain` on integer cents + Decimal-string rates (AD-13); the web never sums money; compute-only — nothing persisted, no audit rows, no outbound calls (HB-11/12). Chip overrides live in page state + the request body only.
- Reads through the existing shared paths (AD-28): `accounts.listShared()` sums `creditLimitCents` (rows already loaded); `payAnchor.listShared()` `expectedGrossCents` annualises to gross income; `fyConfig.get(currentFy, "hem")`. Partners byte-identical.
- Lender rule: assessed living = max(usual spending, HEM monthly); monthly commitment = cardRate% × Σ shared card limits; headroom = take-home − assessed living − commitment − rent×(1−rentPct) (shared rent is 0 this entry); serviceable borrow = the existing `borrowingPower` oracle at assessment rate = scenario rate + buffer pp; hero borrow = min(serviceable, dtiMultiple × annual gross).
- Hero "place up to about $X", repayments, and left-for-actual-life derive from the FINAL hero borrow at the *scenario* rate via the existing machinery; the simple figure survives only in the "Simple calculator" tile; plan `status` keys off the final borrow.
- Overrides are optional zod fields; absent = default (buffer "3", rent "80", card rate "3.8", DTI "6", living = computed higher-of). A changed chip shows a 6px primary dot + reset; reset drops the override; "Reset all" appears when any chip is changed.
- Estimate framing kept; the card sub is exactly mockup :249 ("What a bank is likely to say, using rules lenders use. Estimates, not a lender's offer (sadly). Click any assumption to change it.").

**Never:** no `home_plan` writes or saved plans (entry 8); no property/rent income reads (the rent chip rides, changes no figure — asserted in entry 6); no rate-stress table, scenarios, or pills (later entries); do not change the simple-borrowing maths, `privacy.ts`, or `visibleScope`; no generic Chip component — inline class constants are the house style.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Seeded defaults | POST default body | hero + "place up to" use the hand-calculated lender figure; Simple tile stays 47_041_773; Lender tile = hero (primary); DTI tile under cap | no error |
| HEM higher than actual | spending below HEM monthly | assessed living = HEM monthly; hero matches hand calc | no error |
| HEM unset | `hem` row null | assessed living = actual only; chip shows yours-only wording | no error |
| Buffer chip → 0 | `bufferPercentagePoints: "0"` | hero rises to the scenario-rate hand calc; dot + "Reset all" visible | no error |
| Card rate chip → 0 | card rate `"0"` | commitment 0; hero rises by hand calc | no error |
| DTI cap binds | dti multiple below the hand-calc ratio | hero = multiple × annual gross exactly; DTI tile reads the cap | no error |
| Invalid override | negative value, float cents, rate > 100 | nothing computed | 400 Validation, `parseInput` AppError idiom |
| Partner parity | same body as A and B | byte-identical responses; a private card limit never counts | no error |

</frozen-after-approval>

## Code Map

- `packages/domain/src/planner/borrowing-power.ts` — reuse `borrowingPower` (:84 binary-search oracle), `repaymentFor` (:122), `monthlyToFortnightlyCents` (:34); semantics unchanged.
- `packages/domain/src/planner/serviceability.ts` (new + `.test.ts`, export via `packages/domain/src/index.ts`) — pure lender rule: higher-of living (HEM annual cents ÷ 12, Decimal half-even), card commitment, assessment rate = rate + buffer pp (Decimal), oracle borrow, DTI cap + displayed DTI multiple; test style: hand arithmetic in comments then oracle pins (borrowing-power.test.ts:19-38).
- `packages/app/src/planning/home-buying.ts` — extend `homeBuyingInput` (:30-48 `.strict()`) with the five optional assumption fields (reuse `ratePercentInput`); gross-income annualising helper beside the net one (:111-125); sum `creditLimitCents` from accounts already read at :147; HEM via `repos.fyConfig.get(Number(fyOf(today).label.slice(2)), "hem")` (registry packages/shared/src/fy-config.ts:35-38; numeric-FY derivation like `FyConfigCard.tsx:174`; `fyConfig` is in ReadRepos); hero block :282-311 consumes the final lender borrow; add a lender view (chip defaults + effective values, three tile figures) to `HomeBuyingPlan` (:94-107).
- `apps/server/src/http/app.ts:675` + `apps/server/src/privacy/route-manifest.ts:368-375` — same compute-only route; extend the manifest sample body; completeness gate `privacy.test.ts:546`.
- `apps/web/src/api.ts:2250-2320` — extend `HomeBuyingOverrides` and the plan mirror types. `hooks/useHomeBuying.ts` unchanged (300 ms debounce + keepPreviousData already in place).
- `apps/web/src/pages/HomeBuyingPage.tsx` — hero shows the lender figure (mockup strings :234-237 unchanged); NEW "Lender-style estimate" card between hero and inputs card (:249-260): five chips `.achip` anatomy :188-193 (label, value, pencil; value texts per chip incl. "(tests at …)" and "$10,000 → $380" style), click → inline editor, changed → dot + reset, "Reset all" (key-forecast.html:176 shows the pattern); three tiles via `Tile` (:126-140), lender figure primary + "Used for the number above", DTI caption compares with the cap. Precedents: chip classes `ForecastContextChips.tsx:38-39`, `aria-pressed` interactivity `TransactionList.tsx:235`, inline editor + dirty diff `FyConfigCard.tsx:115-147`.
- Tests: `packages/app/src/planning/home-buying.test.ts` memory fixtures per matrix row; `apps/server/src/http/home-buying-seed.test.ts` hand-calc block — takeHome 1_527_500/mo, spending 1_230_164/mo, HEM FY2027 5_800_000/yr (seed today 2026-07-15 → fyOf FY2027), card 1_000_000 @ 3.8% → 38_000/mo, rate 6.5 → tests at 9.5, gross 950_000/fn → 24_700_000/yr, cap 6× = 148_200_000; pin hero/tile/DTI cents in comments, derived by hand, never by running the code. `HomeBuyingPage.test.tsx` chip edit/reset/reset-all interactions.

## Tasks & Acceptance

**Execution:**
- [ ] `packages/domain/src/planner/serviceability.ts` + `.test.ts` + `index.ts` export — pure lender rule with hand-computed cent fixtures.
- [ ] `packages/app/src/planning/home-buying.ts` + `.test.ts` — overrides zod, gross annualising, card-limit sum, HEM read, lender view in `HomeBuyingPlan`, hero/status driven by the final borrow.
- [ ] `apps/server/src/http/app.ts` + `apps/server/src/privacy/route-manifest.ts` — pass-through of new optional fields + sample body update.
- [ ] `apps/web/src/api.ts` + `apps/web/src/pages/HomeBuyingPage.tsx` + `HomeBuyingPage.test.tsx` — hero swap, Lender-style card, five chips (editor/dot/reset/Reset all), three tiles.
- [ ] `apps/server/src/http/home-buying-seed.test.ts` — hand-calc lender pins, each override chip moves the hero (buffer, living, card, DTI), DTI binds at a hand-derived multiple, partner byte-parity, zero audit.
- [ ] `e2e/home-buying.spec.ts` — update any pinned hero figures to the lender result; page↔API comparison stays.

**Acceptance Criteria:**
- Given the seeded world with defaults, when POSTing `/api/planning/home-buying`, then hero, deposit line, repayment tiles, and the primary Lender tile use the hand-calculated lender figure, while the Simple tile keeps 47_041_773.
- Given the page, when editing the buffer, living-costs, card-limit, or DTI chip, then the hero moves to that override's hand-derived figure, a changed dot appears, "Reset all" appears, and reset/Reset all restore defaults. (Rent chip asserted in entry 6.)
- Given a DTI override below the hand-calc ratio, when recalculating, then the hero equals multiple × annual gross exactly and the DTI tile reads the capped multiple.
- Given `hem` unset for the current FY, then assessed living is actual spending alone.
- Given partners A and B, same body → byte-identical responses; A's private card never feeds a figure. Invalid overrides → 400 with nothing computed.

## Implementation Notes

## Plan Change Log

## Review Triage Log

| # | Finding (lens) | Verdict | Evidence / disposition |
|---|----------------|---------|------------------------|
| 1 | ChipEditor blur-commits without comparing to the prefill: open-and-click-away marks a chip changed; the living chip's whole-dollar prefill becomes a real cents override (seed 1_230_164 → 1_230_200) drifting the hero (quick) | medium — patch (applied) | Verified at HomeBuyingPage.tsx ChipEditor.commit + echoDollars/formatWholeDollars + parseMoney: blur commits any parseable text and `changed` is key-existence, contradicting "once a value differs from its default". Fix: an edit whose text equals `initial` cancels without recording an override; page test pins the untouched-blur no-op. |
| 2 | `.serena/memories/memory_maintenance.md` tool artifact rides the changeset (quick) | low — disposed at commit | Pre-existing untracked Serena note, present before the story began; included only because diffs include untracked files. Disposition: excluded from the feature commit (never staged); left in the working tree. |
| 3 | `boundedPercent` message calls the DTI multiple a "percent" (quick) | low — patch (applied) | Verified at home-buying.ts boundedPercent message applied to `dtiMultiple`. Fix: `Expected a decimal string between ${min} and ${max}` — accurate for every guarded field. |
| 4 | "Reset all" hidden while any chip editor is open, contradicting "appears when any chip is changed" (quick) | low — patch (applied) | Verified at HomeBuyingPage.tsx render condition `editingChip === null`; clicking it mid-edit is harmless (blur commits, then the reset clears). Fix: condition dropped from the Reset-all render (now `Object.keys(chipEdits).length > 0` alone); page test pins it visible while an editor is open. |

## Design Notes

DTI: annual gross = Σ per shared anchor `expectedGrossCents` annualised like the net helper (:111-125 — fortnightly ×26, monthly ×12); displayed ratio = final borrow ÷ annual gross, 1 dp half-even. Buffer addition is Decimal string pp ("6.5" + "3" → "9.5") into the same oracle. Rent chip is a no-op today: `properties` has only viewer-scoped `listVisible` and seeded rent splits are beneficiary-A, so the inclusion ratio multiplies 0 — entry 6 wires shared rent. HEM monthly must use Decimal ÷ 12 half-even, not `Math.round` (contrast properties/view.ts:132).

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- clean.
- `pnpm vitest run packages/domain/src/planner packages/app/src/planning/home-buying.test.ts` -- lender rule + use case green.
- `pnpm vitest run apps/server/src/privacy apps/server/src/http/home-buying-seed.test.ts` -- manifest, hand pins, parity green.
- `pnpm vitest run apps/web` -- page/chip tests green.
- `pnpm vitest run e2e/home-buying.spec.ts` (live-server gate) -- hero shows lender figure.

Post-push CI follow-up (run 47577701545, pushed `c3b6311`; 15.1 and 15.2 failed identically): Lint/types/tests/STRICT and the Secret scan passed; **Container and end-to-end failed** -- all three `home-buying.spec.ts` tests (`hero-borrow` never visible; the plan API answered `"status":"empty"`) while `health.spec.ts:22`'s CSP-guard ✘ line is that spec's deliberate `test.fail()` negative control and also shows ✘ in green runs. Root cause: on a fresh CI stack the demo ledger is only seeded by `ledger.spec`, which runs later inside the chromium project -- `home-buying.spec` runs before it against an empty database and the hero card renders "We can't see shared pay yet". Local runs masked the defect (present since 15.1) because the dev stack already carried seeded data. Fix `e73d58a`: `home-buying.spec.ts` moves to the `reports` project, which runs after `ledger.spec` has seeded and before `import.spec` mutates -- the same reason net-worth/goals/forecast live there. Verified (run 47578896393): **153 passed**, the CSP negative the only expected ✘; home-buying green as tests 80-83 under `[reports]`, and the axe audit of `/planning/home-buying` passes on the seeded page now that the reports/accounts/axe chain is no longer skipped.
