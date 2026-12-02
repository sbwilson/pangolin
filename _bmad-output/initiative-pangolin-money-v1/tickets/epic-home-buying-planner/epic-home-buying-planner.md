---
type: epic
title: "Home buying planner"
parent: initiative-pangolin-money-v1
covers: [CAP-19]
after: []
assignee: ""
risk: high
---

# Home buying planner

## Description

Together we estimate what we can borrow, what the repayments are and what's left to live on. Borrowing is estimated two ways, simple and a lender-style serviceability estimate with editable defaults, and can include the properties we already own, either used for equity or sold. Up to three scenarios sit side by side, and named plans are saved for both of us, built only from data both of us can see. Milestone M3, and the last epic in it, so it carries the M3 gate. The spec's CAP-19 and its home-buying companion own the detail.

## Outcome

We can sit down together and see what we can afford on our own real numbers, without either of us revealing a private account; CAP-19's hand-checked seed and the M3 gate are the signal.

## Requirements

Source: SPEC.md CAP-19 and home-buying.md. Each line maps to CAP-19.

- HB-1 (CAP-19): borrowing is estimated two ways — simple and lender-style serviceability; the headline figure is always the lender-style one, and a deposit turns it into "a place up to about $X".
- HB-2 (CAP-19): assumptions are editable, with defaults: assessment buffer +3 pp; living costs the higher of actual and HEM; rent counted at 80%; card limits at 3.8% a month; DTI cap 6× gross income.
- HB-3 (CAP-19): inputs are tagged "from Pangolin" or typed: take-home pay from pay anchors, usual spending from categorised shared splits, deposit from the shared savings pool or deposit goal, card limits from accounts; typed per scenario: rate, rate variability, term (default 30 years P&I), home costs.
- HB-4 (CAP-19): repayments show monthly and fortnightly lined to pay day; a repayment calculator turns an amount and rate into both.
- HB-5 (CAP-19): left for actual life = take-home − repayments − home costs, before usual spending.
- HB-6 (CAP-19): the rate-stress table shows a row per scenario rate plus a hatched +3 pp stress row; the stress check passes only when what's left after usual spending at the stress rate is ≥ 0.
- HB-7 (CAP-19): Use-equity adds value × 80% LVR less the loan, times ownership share, to the deposit, counts rent at 80% × share as income, and the loan repayment as a commitment; Sell-it adds value − 2.5% selling costs − loan − CGT estimate, times ownership share, to the deposit and drops rent and repayments; CGT = (sale − selling costs − cost base) halved when held > 12 months, times the CGT estimate rate, none when `kind = home`; a property or loan the other partner cannot see shows its owner "Not in shared plans" and feeds nothing.
- HB-8 (CAP-19): up to three named scenarios each hold rate, rate variability, term, and property choices; one selected drives the headline.
- HB-9 (CAP-19): saved plans store typed inputs + choices, scenarios, and a headline snapshot (borrow, repayment, left to live on) only; shared by both, no `person_id`; reopening shows the saved headline beside today's recalculation from saved inputs; inputs made private since drop out with "Some inputs are no longer shared"; saving a change creates a new plan.
- HB-10 (CAP-19): every planner read uses `sharedScope()`: a private loan or property never changes a plan's figures for either partner, and the other partner's responses stay byte-identical (AD-28).
- HB-11 (CAP-19): HEM and the CGT estimate rate are hand-entered `fy_config` keys; nothing is fetched; no outbound calls for the planner.
- HB-12 (CAP-19): all maths server-side in `domain/planner` via `shared.toCents`/`allocate`; slider changes are debounced server calls; every figure carries estimate framing — not a lender's offer or tax advice.
- HB-13 (CAP-19): the Home buying glimpse on Cash flow shows the latest saved plan or the live default at today's rate; rate pills change figures in place; "Open planner" carries the selection into the planner.

## Done when

1. One full budget cycle is tracked for both of us, and the home buying planner works on our real data. (M3 gate)
2. Against the seed, borrowing power (simple and lender-style, with the default buffer, living costs, rent, card-limit and DTI assumptions), repayments and the rate-stress row match a hand calculation, including a property used for equity and one sold, across up to three scenarios.
3. A private loan or property never changes a plan's figures for either partner and appears to its owner as "Not in shared plans"; the other partner's planner responses are byte-identical whether or not it exists (AD-28).
4. A reopened plan shows only its saved headline (borrow, repayment, left to live on) beside today's recalculation; every other figure is recomputed from its saved inputs and currently shared data, and an input made private since drops out with "Some inputs are no longer shared".
5. Deployed to the home server with `pangolin upgrade`, and CI (lint, types, unit, migration, Playwright, axe on its routes) is green on the release tag.

## Boundaries

`home_plan` in `planning`, planner maths in `domain/planner` (through `shared.toCents`/`allocate`), the `sharedScope()` read path, and the Planning › Home buying page (`/planning/home-buying`) with its Home buying glimpse on Cash flow. HEM and the CGT estimate rate are `fy_config` keys entered by hand; nothing is fetched. Every figure is an estimate, not a lender's offer or tax advice. Not loans, properties or their ownership (epic-loans-property), not pay anchors (epic-budgets-bills), not the deposit goal (epic-goals-savings). Not the post-v1 extension showing rate pressure on savings and flexible categories.

## References

- parent — _bmad-output/initiative-pangolin-money-v1/initiative-pangolin-money-v1.md
- spec — _bmad-output/specs/spec-pangolin-money/SPEC.md, CAP-19
- home buying — _bmad-output/specs/spec-pangolin-money/home-buying.md
- data model — _bmad-output/specs/spec-pangolin-money/data-model.md, Tables (Planning `home_plan`)
- milestones — _bmad-output/specs/spec-pangolin-money/deployment-and-ops.md, section Milestones (M3 gate)
- architecture — _bmad-output/v6-archive/planning-artifacts/architecture/architecture-pangolin-2026-09-27/ARCHITECTURE-SPINE.md, AD-3, AD-7, AD-10, AD-11, AD-13, AD-28
- ux — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/EXPERIENCE.md, sections Home Buying Planner, Component Patterns (Planning, Saved plan row), State Patterns (Planning), Flow 1, Flow 3
- design — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/DESIGN.md, section Components (Planning)
- mockups — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-home-buying.html, key-home-buying-phone.html
- change — _bmad-output/v6-archive/planning-artifacts/sprint-change-proposal-2026-10-05.md, sections 4.1 Decisions (D4) and E-10

## Notes

- Decision (2026-10-05, D4): `home_plan` stores typed inputs and choices plus a headline snapshot only (borrow, repayment, left to live on); everything else is recomputed from shared-visible data, the one allowed exception to AD-7 (AD-11, AD-28).
- Decision (2026-10-05, G3): the M3 gate moves here from epic-forecasting, the last M3 epic.
- Decision (2026-10-05, after approval): the M3 gate keeps both checks: one full budget cycle tracked for both of us, and the home buying planner works on our real data.
- Waits on epic-loans-property because: existing properties and loans (value, LVR, ownership, terms) feed equity, sell and debt figures.
- Waits on epic-budgets-bills because: take-home income comes from each pay_anchor's gross and net pay.
- Waits on epic-goals-savings because: the deposit comes from the shared deposit goal or the shared savings pool.
- Source conflict: home-buying.md §Inputs — rent counts as income at 80% — vs the UX Property card (DESIGN/EXPERIENCE) — usable equity, rent and sale figures scale by ownership share; settled by the 2026-12-02 Decision below.
- Decision (2026-12-02, inception): the tracer bullet is entry 1 — the simple borrowing hero through privacy (`sharedScope()`), `domain/planner`, a compute-only route, and the page; the lender-style maths, the least certain estimate, follows as entry 3.
- Decision (2026-12-02, inception): sequencing — one chain: `HomeBuyingPage.tsx`, the `/api/planning` route block in `apps/server/src/http/app.ts`, the seed world, and the scenario model are each touched by successive entries, leaving no safe parallel seam; entry 2's place behind entry 1 is that lane order, not a functional need.
- Decision (2026-12-02, inception): the M3 gate (Done when 1) runs as entry 13, after the release entry — the gate checks the planner works on real data on the home server, which needs the deploy; the full-budget-cycle check rides the same observation.
- Decision (2026-12-02, inception): `fy_config` is created in the `system` module per AD-10; this epic declares only its HEM and CGT estimate-rate keys in the shared typed registry — later epics add keys, not tables.
- Decision (2026-12-02, inception): rent scales by ownership share (rent × 80% × share), settling the source conflict above; equity and sale proceeds scale by share likewise.
- Decision (2026-12-02, inception): HEM and CGT estimate-rate hand-entry sits under Settings › Household although the UX spec does not draw it; a UX pass may re-place it later.
- Decision (2026-12-02, inception): the per-scenario typed rate-variability value (home-buying.md §Inputs) rides entry 4 as a typed field beside the rate; no mockup draws more than that.
