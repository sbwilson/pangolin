---
title: 'M3 gate: the planner on our real data'
type: 'chore'
ticket: '13'
created: '2026-12-24'
status: 'in-progress'
baseline_revision: '7c202c1b32e514d5126a7dfe3d1e8bea5b9e26d1'
route: 'oneshot'
route_source: 'auto'
risk: 'medium'
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The M3 gate (epic-home-buying-planner Done when 1) is the epic's last open item: one full budget cycle tracked for both of us, and the home buying planner working on our real data. Everything shipped and deployed today as v0.2.12, but nothing in the repo yet records the gate as observed and passed.

**Approach:** One person checks both gate criteria on the deployed app at `https://money-dev.net5.co` and the session records the outcome as a dated `Decision:` line in the epic's Notes — the format this ticket's verify names. Check 1 already has evidence: the signed-in proof in `docs/release-v0.2.12.md` (2026-12-24) records the planner rendering in full on real data — hero, stress card, scenarios, calculator, saved plans — so it needs only the person's confirmation that the figures reflected the household's real numbers. Check 2 is a fresh observation on Planning › Budgets: at least one budget per partner has completed a full cycle (fortnight or month cadence, anchored to a payday) with real spending tracked through it. If either check does not hold, the record says so truthfully and the gate stays open — no pass is written.

</frozen-after-approval>

## Implementation Notes

Oneshot: zero production code. The implementation is two human observations on the deployed app plus one dated `Decision:` line appended to `## Notes` in the epic file, committed. The epic's Notes is the ticket's own verify target — writing that line is the deliverable, not a ticket-state mutation; no `pull`/`mark` runs.

Gate vocabulary for the observations (from investigation):

- Planner: `https://money-dev.net5.co/planning/home-buying` (`HomeBuyingPage.tsx`) — proof recorded at `docs/release-v0.2.12.md` §"Signed-in proof (home buying planner)".
- Budgets: `https://money-dev.net5.co/planning/budgets` (`BudgetsPage.tsx`, `BudgetCard.tsx` — spent/pace/projected, cadence "Fortnight"/"Month"). Budgets are household-or-person scope (`packages/app/src/planning/budgets.ts`, `getBudgetSummary` computes live from splits); an over-limit period raises one "Over budget" review item per budget per period (`/review`), so completed-cycle artifacts may also appear there.
- Record format precedent: epic Notes lines like `- Decision (2026-12-02, inception): …`; the human-signed gate precedent is `docs/m1-gate.md` §Decision. The M1 gate got a dedicated doc because it needed machine-checked reconciliation; this ticket's verify names only the epic Notes line, so no `docs/m3-gate.md` is written.

Gate observation 2026-12-24 (the person, asked both checks):

- Check 2 — full budget cycle tracked for both: **NOT MET.** "Budgets not tracked yet" — no real-data budgets are running on the deployed app. The gate cannot pass; no `Decision:` line is written to the epic. To close it later: create real budgets for both partners at `/planning/budgets` (household or person scope, cadence fortnight or month anchored to each pay anchor), let real imported spending flow through them, and once a full cycle has elapsed (≤14 days for fortnight) re-run this entry.
- Check 1 — planner on real data: rendering on real data is proven by the 2026-12-24 signed-in proof (`docs/release-v0.2.12.md`); the person asked how to *prove* the figures are their real numbers, so the observation was handed this checklist rather than taken as a pass: inputs tagged "From Pangolin" match reality (take-home pay per pay anchor, usual spending from real categorised splits, card limits from real cards, deposit from the shared pool/goal — HB-3); repayments match the page's own repayment calculator at the headline amount, rate, and 30-yr P&I (HB-4); left-to-live = take-home − repayments − home costs (HB-5); the +3 pp stress row lowers what's left and the check flips on sign (HB-6); rate pills and scenario switches recalculate the figures in place (HB-8, HB-13); a private property or loan shows "Not in shared plans" and feeds nothing (HB-7, HB-10). Outcome of this walkthrough not yet reported.
- Held state: plan left `in-progress`, epic untouched. Resume = re-run `/bmad-build story 15.13` once both facts hold; the Decision line is then written with the date of the *passing* observation.

## Verification

**Manual checks (no CLI applies):**

- The person confirms check 1: the planner's figures on `https://money-dev.net5.co/planning/home-buying` are the household's real numbers, per the HB-3/4/5/6/8/13 walkthrough in Implementation Notes.
- The person confirms check 2: on `/planning/budgets`, a full budget cycle (from period start through period end) is tracked for both partners with real spending in it — naming the budgets and their cadence.
- After recording: the epic's `## Notes` holds one dated `Decision:` line naming both gate checks and their outcome; `git log -1` shows the commit carrying it; nothing else in the epic or tree changed.
