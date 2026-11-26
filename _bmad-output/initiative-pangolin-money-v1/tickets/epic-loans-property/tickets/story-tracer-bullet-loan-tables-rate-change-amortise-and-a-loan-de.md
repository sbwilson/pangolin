---
id: 1
type: story
title: "Tracer bullet: loan tables, rate-change amortise, and a Loan detail from a seed"
parent: epic-loans-property
covers: [LP-1, LP-2]
after: [8.3, 2.4, 2.8]
refined: true
hitl: false
risk: high
---

# Tracer bullet: loan tables, rate-change amortise, and a Loan detail from a seed

## Description

Creates the loan_terms, loan_rate_change, and loan_interest_entry tables scoped per AD-3 and written through the service layer with audit rows (AD-1), extends packages/domain/src/amortise from its single fixed rate with a rate-change series while keeping projectNetWorth green, reads a loan's schedule through a read-only use case and GET API, and renders the /accounts/:id loan view — header line, repayment progress, and the four KPI tiles with the "Estimate: worked out from the rate and term." caption — for a hand-checked seeded loan repaid fortnightly, with the "% repaid" caption on the Accounts › Loans row. It advances the epic by proving the riskiest seam — a monthly projection engine carrying a fortnightly household with rate changes — before any editing or charting is built on top.

## Requirements

Verify: The seeded loan's payoff date and balance curve match a hand-checkable fortnightly amortisation, the rate-change schedule is pinned by unit tests, while the forecast's existing amortise tests still pass.

1. **A loan records its terms** (LP-1)
   **Given** the seed world's loan with its lender, loan type, borrowed amount, start date, term months, repayment with a fortnightly cadence, comparison rate, yearly extra cap, and offset account
   **When** the loan is read back
   **Then** the terms come back as entered and the starting rate is the loan's first loan_rate_change row effective from the start date — the terms carry no separate rate
   **And** every write to the three tables goes through the service layer and leaves an audit row

2. **Rate changes bend the schedule** (LP-2)
   **Given** a loan whose rate starts with the loan and changes on a later date
   **When** its schedule is projected
   **Then** each period's interest uses the rate in force that period and the payoff date and total interest match a hand amortisation
   **And** the offset nets against the balance before interest accrues, and extra repayments shorten the term and never the per-period payment — the behavior story 8.3 set
   **And** a repayment that cannot cover the first period's interest is refused

3. **A non-monthly cadence projects as a monthly schedule** (LP-2)
   **Given** loan terms whose repayment cadence is fortnightly or weekly
   **When** the schedule is projected
   **Then** the repayment is converted to its monthly equivalent for the projection (fortnightly × 26 ÷ 12, weekly × 52 ÷ 12, rounded half-even to cents) and the projection stays monthly
   **And** the conversion is pinned by unit tests, and the seeded fortnightly loan exercises it end to end

4. **The schedule reads through an API that writes nothing** (LP-1, LP-2)
   **Given** the seeded loan
   **When** its schedule is fetched
   **Then** the answer carries the header facts (lender, loan type, the rate in force and the comparison rate, term and start, ownership share) and the four figures: still owed of borrowed, payoff date, interest paid as the sum of entered figures — none are entered yet, so it reads as absent — and interest still to pay as an estimate
   **And** the fetch leaves no audit row and changes no stored value
   **And** an account that is not a loan, or a loan the viewer may not see, answers NotFound

5. **Loan detail for the seeded loan** (LP-1, LP-2)
   **Given** an owner opens /accounts/:id on the seeded loan
   **Then** the header line shows lender · loan type · in-force and comparison rate · term and start · ownership share, as in the mockup's header, with "X% repaid · next $Y on <date>" naming the real fortnightly repayment amount and its next due date, never a monthly-equivalent figure
   **And** the four KPI tiles render with the caption "Estimate: worked out from the rate and term."
   **And** the Accounts › Loans row carries that loan's "% repaid" caption
   **And** **when** an owner opens a loan account with no terms — the long-seeded Joint home loan — **then** the view reads "Add the loan's rate and term to see the schedule", shows no figures, and never fails

## Boundaries

- Touch point: packages/domain/src/amortise — story 8.3's mortgageSchedule, extended here for rate changes; owner: epic-forecasting. The extension stays additive and introduces no cadence parameter to the domain maths.
- Must not change: the net-worth projection's figures and its existing amortise and forecast tests; story 8.3's rules (offset netting, extras shorten the term, half-even rounding); the account view for every non-loan account type.
- Out of scope for this ticket, later in this epic: the balance-over-time chart and repayment bars (14.3), the what-if panel and offset slider (14.4), Add loan by hand (14.5), rate-change proposals (14.6), the property section, and the privacy-suite entries (14.10). loan_interest_entry is created here and used by no one until 14.2.

## References

- parent — _bmad-output/initiative-pangolin-money-v1/tickets/epic-loans-property/epic-loans-property.md
- amortise consumer — packages/domain/src/planning/forecast-networth.ts, which must keep passing
- ux — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/EXPERIENCE.md, sections Loan Detail and Accounts & loans (state patterns)
- mockup — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-loan-detail.html
- data model — _bmad-output/specs/spec-pangolin-money/data-model.md, Tables (loan_terms, loan_rate_change, loan_interest_entry)

## Notes

- Decision (2026-11-27, cadence): the terms keep weekly, fortnightly and monthly; the projection converts the repayment to its monthly equivalent and the domain maths stays monthly; the seeded loan is fortnightly because that is how the household pays its loan and is paid; the header line shows the real repayment per the cadence. The approximation — banks accrue interest per repayment period, the model projects monthly from the converted repayment — is bounded by the independent-calculator check below and corrected by entered interest (14.2, LP-4). This settles the entry's former Unknown.
- Risk (beyond criteria, high-risk tracer): check the seeded payoff date against an independent bank amortisation calculator set to the same fortnightly repayment, and record the gap between per-period accrual and the monthly-equivalent model. The caption tells the person it is an estimate, but the estimate must be defensible.
