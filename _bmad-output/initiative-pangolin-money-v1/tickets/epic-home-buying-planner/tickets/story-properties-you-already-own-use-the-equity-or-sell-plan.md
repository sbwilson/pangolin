---
title: 'Properties you already own: use the equity or sell'
type: 'feature'
ticket: '6'
created: '2026-12-10'
status: 'built'
baseline_revision: 'acb281c3056083a81298e27c30468e0f052cd4a4'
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

**Problem:** HB-7 — the planner ignores properties the household already owns. The rent chip and `sharedRentMonthlyCents` have been inert since 15.3 pending this entry; neither deposit nor serviceability can use a property's equity or its sale.

**Approach:** The request gains property choices (top-level, mirroring the active scenario, plus per-scenario arrays); the server computes per-property equity/sale figures — deposit addition, rent as income at 80% × share, repayment as commitment, CGT estimate — and returns a `properties` view driving a "Properties you already own" card with a Use equity | Sell it segment per active scenario. A property the other partner cannot see shows its owner a muted "Not in shared plans" card and feeds nothing.

## Decisions (agreed 2026-12-11)

- Rent basis: declared `property.weeklyRentCents` × 52 ÷ 12 (half-even), not actual rent transactions — spec §Inputs reads rent off the property row.
- Ownership share = Σ `account_owner.shareBp` on the value account, viewer-independent: both partners see the same share figure (AD-28 byte-parity).
- Property choices are page-local, stored per scenario like 15.4's rate/term — nothing persists (saved plans are entry 8).
- Seed (human-chosen A; renegotiated 2026-12-12): two new SHARED properties — an equity demo named wholly to A (`shareBp` 10 000 — `createAccount` requires owner shares to sum to 100 %, so an external partial owner is unrepresentable) with weekly rent and loan terms — and a sell demo shared half-each by A and B (Σ 10 000 bp) purchased > 12 months ago with a capital gain — plus one new property private to B (value account `isPrivate`) driving the muted card. Kestrel Lane stays shared (a third card, 100% share). Share scaling below 100 % is hand-checked in the unit and matrix tests.
- Actual-life take-home (human-chosen): rent never enters hero "left for actual life" or stress-row take-home — those keep the pay-anchor figure (HB-5); rent moves the walk (borrow → repayment → left) and the deposit only. 15.1/15.5 pins survive untouched.
- Negative clamp (human-chosen): equity and sale-proceeds contributions clamp at $0 — an underwater property never shrinks the deposit.

## Boundaries & Constraints

**Always:**
- All maths server-side: new pure helpers in `packages/domain/src/planner` on integer cents + Decimal rate strings (AD-13, precision-40 half-even clone idiom); web never sums money; compute-only — no persistence, audit, or outbound calls (HB-11/12).
- Cards listed from `properties.listVisible(viewer)`; a property is shared iff its `valueAccountId` and (when set) `loanAccountId` are in the `accounts.listShared` set (mirrors `visibleProperty` AD-22). Usable requires a valuation snapshot ≤ today on the value account AND a loan link with a balance snapshot (spec "both are needed").
- Equity: deposit += `max(0, value×80% − loan)` × share; rent income += rent × share; the loan's repayment (cadence-normalised: weekly×52÷12, fortnightly×26÷12, monthly×1, half-even) += commitments.
- Sell: deposit += `max(0, value − 2.5% selling costs − loan − CGT)` × share; rent and repayment do not count. CGT = `max(0, value − selling costs − purchasePriceCents − costBaseAdjustmentsCents)` halved when held > 12 months (vs `asOf`), × the current-FY `cgt_estimate_rate` percent (fy_config; unset → 0); `kind = "home"` → 0.
- Backward compatible: no top-level `properties` key in the request → no `properties` key in the response, every existing figure byte-identical (15.1–15.5 pins survive); scenario-level `properties` affect only that scenario's rows.
- Rent/commitments feed the lender walk only (headroom → borrow → repayment/left/placeUpTo); hero and stress rows keep the pay-anchor take-home (HB-5).
- Muted entries ("Not in shared plans", lock, name only, no figures) are the only viewer-dependent content in the response; shared cards and every figure are byte-identical for both partners (AD-28); zero audit rows.
- Estimate framing — "…estimate, not tax advice" — on the sell caption quoting the CGT estimate; the equity line keeps the mockup's formula copy, which states its own arithmetic (renegotiated 2026-12-12).

**Never:** no persisted choices or `home_plan` writes (entry 8); no change to the `borrowingPower` walk or `serviceability` formulas beyond one optional default-0 commitments input (existing tests pin byte-identity); no changes to `privacy.ts`, `visibleScope`/`sharedScope`, or the properties repo; rent or property choices never touch the stress table's take-home base — stress rows keep the pay-anchor figure and follow the hero's loan like every other hero input (renegotiated 2026-12-12); no "Add a property" button (property creation lives in epic-loans-property); no rate-variability calculation.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Equity pick (seeded) | shared property, choice equity | deposit + hand-derived (value×80% − balance) × share — 50 % in the unit fixtures, 100 % on the renegotiated seed cards; walk gains +80%×rent×share income and the monthly-normalised repayment; placeUpTo = hero + deposit | no error |
| Sell pick (seeded) | choice sell | deposit += hand-derived proceeds incl. CGT halving (held > 12 mo, 39% rate); rent/repayment not counted | no error |
| Scenarios diverge | A sells, C equity, B neither (top level) | rows re-run serviceability with each scenario's own choices; hero follows top-level; cards show both result figures, segment per active scenario | no error |
| No choices | `properties: []` | cards listed, neither choice active, zero contribution; request without the key → no response key | no error |
| Missing value or loan | shared property with no loan link or no snapshot | not listed; feeds nothing | no error |
| One-side-private | property visible to owner only | owner's response: muted card "Not in shared plans", no figures; other partner's response byte-identical to a world without it; neither partner's figures move | no error |
| Underwater | loan > 80% of value (and > sale proceeds for sell) | contribution clamps to 0; deposit never shrinks | no error |
| Unknown id | choice names a nonexistent/foreign property | ignored — feeds nothing | Malformed body (bad id/choice) → 400 Validation, nothing computed |
| Partner parity | same body incl. `properties` as A and B | shared cards + all figures byte-identical; zero audit rows | no error |

</frozen-after-approval>

## Code Map

- `packages/domain/src/planner/property-choice.ts` (new + `.test.ts`, export in `packages/domain/src/index.ts`) — pure helpers: `monthlyRentCents(weeklyCents)`, `monthlyRepaymentCents(cents, cadence)`, `sellingCostsCents(value)` (2.5%), `capitalGainTaxCents({valueCents, costBaseCents, heldOver12Months, ratePercent, kind})`, `usableEquityCents(value, loan)` and `saleProceedsCents(...)` (both clamped ≥ 0), `scaleByShare(cents, shareBp)`; `PlannerDecimal` p40 half-even clone idiom (serviceability.ts:13); hand-arithmetic-in-comments test style (borrowing-power.test.ts:19-38).
- `packages/domain/src/planner/serviceability.ts` — add-only: optional `extraCommitmentMonthlyCents` (default 0) subtracted after `cardCommitmentMonthlyCents` (:171); no formula changes.
- `packages/app/src/planning/home-buying.ts` — zod: `propertyChoicesInput` array of `{id, choice: "equity"|"sell"}`; top-level on `homeBuyingInput` (:67-100) and optional on `homeBuyingScenarioInput` (:54-65; strict — the propertyId-rejection test at home-buying.test.ts:1028 stays valid). Reads inside the existing `ctx.uow.read` (:297-370): `properties.listVisible(viewer)`; `accounts.owners(valueAccountId)` (already in ReadRepos :2458); per property `loans.findTerms` + `balanceSnapshots.balanceAsOf` ×2. Shared set = ids of accounts.listShared (:300). View builder gated on `parsed.properties !== undefined`: `{id, name, kind, valueCents, loanBalanceCents, rentMonthlyCents, shareBp, ownerLabel, equityCents, sellingCostsCents, cgtCents, saleProceedsCents}` shared cards oldest-first + muted (`{id, name, muted: true}`) last; serviceability call (:475) passes rent income into take-home and repayment via the new commitments input (Design Notes); `placeUpToCents` (:509) += Σ active contributions; scenario loop (:531-574) per-scenario choices; append the view beside `scenarios`/`stress` (:667-668). No route change (`app.ts:675` passes the body whole).
- `apps/server/src/privacy/route-manifest.ts:377-389` — sample body gains `properties`; completeness gate `privacy.test.ts:546`.
- `apps/web/src/api.ts:2250-2399` — mirror `HomeBuyingPropertyView` (incl. muted shape), choice types, `HomeBuyingOverrides.properties`, scenario choice field.
- `apps/web/src/pages/HomeBuyingPage.tsx` — scenario state (:316-325 idiom) gains `propertyChoices: Record<id, "equity"|"sell"|undefined>`; `buildOverrides` sends the active scenario's map top-level + per-scenario arrays; NEW card after the scenarios card: h3 "Properties you already own" + sub "Use the equity or model selling. The big number updates as you flip." (mockup); per-property `.prop` anatomy (DESIGN.md:605): name + segmented control `role="group" aria-label="<property> in this plan"` (Use equity | Sell it, `aria-pressed` like the scenario disc), dl Value/Loan/Rent/Yours (Yours = "{owner} {share}%"), result line per active choice — equity: "Usable equity $X (80% of value, less the loan) goes to the deposit. Rent counts as income at 80%."; sell: "About $X to the deposit; rent and repayments drop out." + caption "After 2.5% selling costs ($Y) and a CGT estimate ($Z) — estimate, not tax advice."; muted card: lock + "Not in shared plans", controls disabled. Scenario card captions gain "· {name}: use equity"/"sell it".
- `tools/seed/src/modules/institutions-and-accounts.ts` — catalogue (ACCOUNT_KEYS :14-27, OPENING_CENTS :30-45) gains the new value/loan accounts: equity pair (value account owners [{A, 5000}] — the 50% outside the household is simply no owner row), sell pair (100%), and the private pair (value account `isPrivate`, owner B) following the :143-159 owners block. New accounts are created after all existing ones, so the default-rate "first shared home_loan with terms" read and every existing pin stay untouched.
- `tools/seed/src/modules/home-buying-assets.ts` (new) + `modules/index.ts` — template `investment-property.ts`: `property.created` ×3 + `loan.terms.set` ×2 (the private property needs no loan; balances come from opening snapshots — no transactions required); the sell property's `purchasedOn` is > 12 months before `DEFAULT_TODAY` (2026-07-15) with a gain over `purchasePriceCents`; expectations block like :312-338. `apps/server/src/admin/seed.ts` unchanged (EVENT_SCHEMAS :330-345 already cover the event types).
- Tests — `packages/app/src/planning/home-buying.test.ts` (matrix rows on memory fixtures; memory-uow mirrors properties :1164 and owners :1252); `apps/server/src/http/home-buying-seed.test.ts` hand pins in the header block idiom (equity + sell + CGT halving + share scaling, muted card per owner, parity: shared figures byte-identical, partner's response byte-equal to pre-seed baseline, zero audit; existing no-`properties` pins and the 15.3 rent-chip-inert test :337-345 must stay green unedited); `HomeBuyingPage.test.tsx` (`mockServer()` :117-135 mirrors `properties` conditionally; toggle/different-scenario-persistence/muted coverage); `e2e/home-buying.spec.ts` (card visible under `reports` project, page↔API figure comparison via `plan()`, flip updates placeUpTo in place; axe waits for the properties card).

## Tasks & Acceptance

**Execution:**
- [x] `packages/domain/src/planner/property-choice.ts` + `.test.ts` + `index.ts` — pure helpers, hand-computed cent fixtures; `serviceability.ts` gains the optional default-0 commitments field.
- [x] `packages/app/src/planning/home-buying.ts` + `.test.ts` — zod choices, reads, shared/muted view, walk wiring, placeUpTo, per-scenario rows; every matrix row proven on memory fixtures.
- [x] `apps/server/src/privacy/route-manifest.ts` — sample body `properties`.
- [x] `tools/seed/src/modules/institutions-and-accounts.ts` + `home-buying-assets.ts` + `modules/index.ts` — seed properties per decision (equity, sell, one-side-private).
- [x] `apps/server/src/http/home-buying-seed.test.ts` — hand-derived pins incl. CGT halving + share scaling; toggle persists per scenario; muted card + byte-parity; zero audit.
- [x] `apps/web/src/api.ts` + `HomeBuyingPage.tsx` + `HomeBuyingPage.test.tsx` — card, segmented control per scenario, result lines, muted state, captions.
- [x] `e2e/home-buying.spec.ts` — properties card, flip-moves-placeUpTo, page↔API parity.

**Acceptance Criteria:**
- Given the seeded world, scenario 1 picks the equity property and scenario 2 sells the other, then deposit, placeUpTo, walk income/commitments and both scenario rows match hand calculations including CGT halving and share scaling; each scenario keeps its own choice (flipping back restores it).
- Given a property private to one partner, then only its owner sees a muted "Not in shared plans" card with no figures; neither partner's figures change, and the other partner's response is byte-identical as if the property did not exist (AD-28).
- Given a request without `properties`, every response byte (15.1–15.5) including the inert rent chip is unchanged.
- Given an underwater property, contributions clamp to 0. Malformed choices → 400 with nothing computed; unknown ids ignored with nothing computed.

## Implementation Notes

All shipped as designed; two deviations worth recording.

**Owner-share pivot for the seeded demos.** The plan's equity demo had person A holding 5 000 bp;
`createAccount` enforces "Owner shares must add up to 100 %", so no account owner set ever holds a
partial share at app level. The equity demo (Hawthorne Street) is now wholly A's ("Alex 100 %") and
the sale demo (Kiama Beach Unit) is half each ("Alex & Sam 100 %" — Σ still 10 000 bp). Share
scaling below 10 000 bp stays exercised in the unit and matrix tests (`scaleByShare` on memory
fixtures).

**New seed module ordering.** `home-buying-assets` had to declare `dependsOn:
["institutions-and-accounts", "investment-property"]`: `runSeed` orders modules by dependency
depth, and without it the demo property rows were created before Kestrel Lane and broke the
oldest-first property order the list views pin.

**Existing pins updated for the five new seed rows** (behaviour unchanged, counts widened):
`admin/seed.test.ts` (private set + sole-owner-shared set + visible-property lists),
`loan-schedule-seed.test.ts` (4 `loan_terms` rows — the demo loans deliberately carry no rate
series, so `loan_rate_change` stays 4), `privacy.test.ts` (Kestrel "hides the property" now checks
the board, since `/api/properties` answers 200 with the two other shared cards),
`property-view-seed.test.ts` (name lists + Kiama `viewerShareBp` 5 000), `ledger.test.ts`
(`HB7_NO_TRANSACTIONS` exclusion on the two "every account has transactions" pins) and
`investment-property.test.ts` (`property.created` filtered to its own module).
`route-manifest.ts` gains `properties: []` in the home-buying sample body so the privacy probe
exercises the view; muted rows stay viewer-dependent by design and the privacy-world parity holds
because B's flat exists in both.

**Rent-source note.** The card's `rentMonthlyCents` is the declared weekly rent × 52 ÷ 12
(Kestrel 249 167); the property view's rent is transaction-measured (250 000). Different sources,
both intentional.

Verification: all plan commands green — `pnpm lint`/`pnpm typecheck` clean; planner + use-case
tests (163), full `apps/server` + `tools/seed` sweep (827 pass, 1 expected-fail, 1 skipped),
`apps/web`
(658 incl. 6 new entry-6 page tests), and `pnpm exec playwright test home-buying.spec.ts
--project=reports --no-deps` 7/7 on a freshly seeded server (local run needed `PANGOLIN_DATA_DIR`
chmod 700 + `PANGOLIN_ADMIN_SOCKET` outside `/run` — macOS), plus the targeted axe audit of
`/planning/home-buying` (passes with the properties card waited in at 320 px). Two e2e hiccups
were environmental, not product: auth.spec's lockout test bleeding into the `--no-deps` fast run
(cleared by restart) and a stale saved session file after restart (removed).

## Plan Change Log

### 2026-12-12 — human renegotiation after review (three frozen items)

- Triggered by: the quick-lens findings on the seed share pivot, the estimate-framing bullet, and the stress-table "Never" clause (see Review Triage Log rows 2, 5, 1).
- Amended (all human-approved 2026-12-12, so the frozen block changed with its owner's consent): the seed Decision bullet now names the equity demo wholly to A and the sell demo half-each — `createAccount` requires owner shares to sum to 100 %, so an external half-owner was never implementable — and matrix row 1's share note follows; the framing bullet is scoped to the sell/CGT caption, keeping the mockup's equity-line copy; the stress-table clause now reads "never touch the stress table's take-home base", which is what the implementation does.
- Known-bad avoided: re-deriving code the human has already approved; and the frozen text contradicting itself (50 % seed vs 100 %-sum validation; framing-everywhere vs mockup copy; stress-follows-hero vs never-touch).
- KEEP: everything as shipped — the seed module and its pins, the walk wiring (rent→take-home+chip, repayment→`extraCommitmentMonthlyCents`, proceeds/equity→`placeUpTo`), the per-scenario page state, the card copy, and the 15.1–15.5 byte-identity pins.

## Review Triage Log

| # | Finding (lens: quick) | Verdict | Evidence / resolution |
|---|---|---|---|
| 1 | Walk wiring moves stress rows under an equity pick — `stressLoanCents = Math.max(heroBorrowCents, 0)` (home-buying.ts) vs the "Never: …never touch the stress table" bullet | false | The cited mechanism is real but harmless: `leftAtRate` computes from the raw pay-anchor `takeHomeMonthlyCents` — rent is never added — and following the hero's loan is story 15.5's frozen definition of the stress card (every existing hero input moves the rows the same channel). The companion Always bullet ("stress rows keep the pay-anchor take-home") states the constraint's actual intent; the human renegotiated the clause on 2026-12-12 and a seed pin for the relation was added in triage. |
| 2 | Frozen seed decision (equity demo 50 % A) not shipped; seeded pins exercise `scaleByShare` only ×100 % | low | Verified: Hawthorne is `[{A, 10 000}]`, Kiama 5000/5000, pins read `shareBp: 10_000`. Root cause sits inside the frozen block — `validateOwners` (`packages/app/src/accounts/inputs.ts:44`, via `create-account.ts:49`, which the seed replays in `admin/seed.ts`) rejects owner sets not summing to 100 %, so the Code Map's "50 % outside the household is simply no owner row" was unimplementable. Human approved as-shipped 2026-12-12; the frozen seed bullet and matrix row 1 amended (see Plan Change Log); < 100 % scaling stays proven on memory fixtures (`prop-eq` 5 000 bp). |
| 3 | Muted private-property names leak to the other partner via the shared `properties` list; and the Code Map's "every existing pin untouched" broke (six pin files widened, privacy board assertion weakened) | false | The leak cannot occur: `visibleProperty` (`packages/db/src/repositories/properties.ts:32-37`) requires the value account to be visible, so `listVisible(A)` never returns B's private flat and `MutedPropertyEntry` can only render names the viewer already sees — pinned by `home-buying.test.ts` (A sees no `prop-b`) and `home-buying-seed.test.ts` (A sees no Newtown Flat). The claim's other half is plan prose, and its fix would be editing this build's plan (rejected on that rule); the pin widening was verified behaviour-preserving — the privacy test still asserts Kestrel's card and id absent from the board and every read. |
| 4 | Stale comments: `home-buying-assets.ts:2-3` ("sale story (wholly owned"), `:20` ("thirteen months"), `institutions-and-accounts.ts:164` ("Alex & Bailey") | low | Verified against the shipped seed (Kiama half-each; 2024-06-01 → 2026-07-15 ≈ 25 months; person B is "Sam" per `people-and-household.ts`). Patched in triage — comments corrected. |
| 5 | Frozen "Estimate framing on every string" unmet on the equity result line | low | Verified: the sell caption carries "— estimate, not tax advice", the equity line does not — but the plan contradicts itself (its own Code Map copy and the approved mockup omit it there). Human ruled 2026-12-12: keep the mockup copy; the framing bullet amended to the sell/CGT caption. |

## Design Notes

Rent wiring reuses the frozen 15.3 formula untouched: pass take-home as `anchorTakeHome + rent×share` and `sharedRentMonthlyCents` as `rent×share`, so headroom deducts the excluded 20% slice and lands net +80%×rent×share (serviceability.ts:161-171). The old loan's repayment enters commitments via the new `extraCommitmentMonthlyCents`; the card-limit figure and `cardCommitmentMonthlyCents` stay honest. Sale is the mirror: no rent, no repayment, proceeds into deposit. Muted cards make the planner response viewer-aware for the first time — allowed by HB-7, fenced so only the `properties` list varies; the seed parity test compares shared figures across partners and the partner's full response against a pre-property baseline. Held > 12 months: `asOf` strictly after `purchasedOn` + 1 year (PlainDate).

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` — clean.
- `pnpm vitest run packages/domain/src/planner packages/app/src/planning/home-buying.test.ts` — helpers + use case green.
- `pnpm vitest run apps/server/src/privacy apps/server/src/http/home-buying-seed.test.ts` — manifest gate, hand pins, muted/parity, zero audit.
- `pnpm vitest run apps/web` — property card tests green.
- `pnpm exec playwright test home-buying.spec.ts --project=reports --no-deps` on a fresh seeded server, plus `axe.spec.ts` waiting on the properties card.
