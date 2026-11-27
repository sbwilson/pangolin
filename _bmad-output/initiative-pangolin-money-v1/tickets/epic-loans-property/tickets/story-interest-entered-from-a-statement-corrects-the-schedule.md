---
id: 2
type: story
title: "Interest entered from a statement corrects the schedule"
parent: epic-loans-property
covers: [LP-1, LP-4]
after: [1]
refined: true
hitl: false
risk: medium
---

# Interest entered from a statement corrects the schedule

## Description

Adds the loan_interest_entry use case and API with the Loan detail "+ Add from a statement" period-and-amount form, corrects the estimated schedule from the entered interest, and shows interest paid and the principal/interest split only for periods with an entry.

## Requirements

Verify: Entering one statement quarter's interest redraws the schedule and the tiles, and a period without an entry shows interest as missing, never estimated.

1. **A statement period is entered and kept as entered** (LP-1)
   **Given** a loan with terms and a person who may see it
   **When** they add one statement period — start date, end date, interest amount
   **Then** the entry reads back with the loan, its dates exactly as entered and never snapped to whole months
   **And** the write goes through the service layer and leaves an audit row naming the loan account
   **And** the loan's interest paid is the sum of the entered figures

2. **Bad periods are refused, naming the problem** (LP-1)
   **Given** a loan with one entered period
   **When** a period is added that ends on or before it starts, overlaps an entered period, starts before the loan starts, or is not a plain non-negative amount
   **Then** it is refused with the problem named and nothing is written
   **And** a second statement period beside the first, not touching it, is accepted
   **And** adding to a loan with no terms is refused with the message the view already gives — "Add the loan's rate and term to see the schedule" — since there is no start to measure a period against

3. **The estimate restarts from the entered figure** (LP-4)
   **Given** a loan whose latest entered period runs from one date to a later one
   **When** its schedule is read after the entry
   **Then** the balance at the period's end is the estimated balance at its start, plus the entered interest, minus the repayments due inside the period at the contract's cadence, never below zero
   **And** the payoff date, the interest still to pay, the still owed and the "% repaid" are projected from that anchored balance rather than the pure estimate, and re-entering the period with a different amount moves them again
   **And** deleting the entry returns every figure to the pure estimate
   **And** the net-worth forecast's figures and the domain's amortisation rules do not change — the restart reuses the monthly projection

4. **Only entered periods carry interest or a split** (LP-4)
   **Given** a loan with one entered quarter and other months around it with no entry
   **When** the schedule is read
   **Then** each entered period carries its interest as entered and its principal — the repayments due inside it minus that interest, never below zero
   **And** no period without an entry carries an estimated interest or split anywhere in the answer

5. **The entry form on Loan detail** (LP-4)
   **Given** an owner opens the seeded loan's detail
   **Then** a "+ Add from a statement" control offers the period start, end and amount
   **When** they save a period
   **Then** the Interest paid tile appears and the corrected figures redraw without a page reload
   **And** the section lists the entered periods, most recent first, each removable — removing the latest entry returns every figure to the pure estimate, and removing an earlier one changes only the Interest paid sum
   **And** a list with nothing in it invites the first entry and never errors
   **And** a refused entry shows its reason in the form
   **And** an account that is not a loan, or a loan the viewer may not see, answers NotFound to adding and removing

## Boundaries

- Touch point: packages/domain/src/amortise — story 8.3's mortgageSchedule with 14.1's rate series; owner: epic-forecasting. The correction composes in the application layer by restarting the monthly projection from the anchored balance; no new domain rules.
- Must not change: story 14.1's schedule contract — the four figures, the header facts, and the terms-free loan's "Add the loan's rate and term to see the schedule" message; entered interest only changes the values, and the caption stays "Estimate: worked out from the rate and term."; story 8.3's offset, extras and rounding rules; the net-worth forecast and its tests; the account view for every non-loan account.
- An interest entry is a fact about the loan, not money moving: it creates no transaction, changes no balance ledger, and never splits an imported repayment (spec non-goal, AD-23).
- Out of scope for this ticket, later in this epic: the balance-over-time chart and the stacked principal/interest bars (14.3 — it draws one bar per entered period from this ticket's data), the what-if panel and offset slider (14.4), Add loan by hand (14.5), rate-change proposals (14.6), the property section, and the privacy-suite entries (14.10). The seeded loan carries no entered interest — the demo shows the pure estimate and the empty state, and tests enter interest through the use case.

## References

- parent — _bmad-output/initiative-pangolin-money-v1/tickets/epic-loans-property/epic-loans-property.md
- ux — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/EXPERIENCE.md, sections Loan Detail and Accounts & loans (state patterns)
- mockup — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-loan-detail.html
- data model — _bmad-output/specs/spec-pangolin-money/data-model.md, Tables (loan_interest_entry)

## Notes

- Decision (2026-11-27, periods): settles the former Unknown — periods are stored exactly as entered, months or quarters, never snapped to one another; a period may not overlap an entered period and may not start before the loan starts; the split bars (14.3) show one bar per entered period labelled with its own range, not a calendar-month grid.
- Decision (2026-11-27, correction): the latest entered period anchors the real balance — estimated balance at its start, plus the entered interest, minus the repayments due inside it at the contract cadence, floored at zero — and the estimate restarts monthly from that anchor; earlier entries only feed the Interest paid sum; deleting the latest entry reverts everything to the pure estimate.
- Decision (2026-11-27, edit): entries are added and deleted only; a mistake is deleted and re-entered; no edit-in-place in v1.
- Decision (2026-11-27, source): the form writes source `user`; `statement` stays reserved for a parsed statement import, later work as with D6's repayment-plan import.
- Decision (2026-11-27, seed): the seeded "Fortnightly home loan" carries no entered interest — the demo shows the estimate and the empty state (the user's call at refinement); 14.3 can seed entered periods when its bars need them.
- Risk (medium): these are money figures people copy from their statements — a wrong correction silently misstates interest paid, the payoff date, and the property net cash that reads entered interest downstream (LP-8, story 14.8).
