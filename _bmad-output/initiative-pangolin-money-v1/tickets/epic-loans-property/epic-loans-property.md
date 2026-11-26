---
type: epic
title: "Loans and property"
parent: initiative-pangolin-money-v1
covers: [CAP-20, CAP-11]
after: []
assignee: ""
risk: medium
---

# Loans and property

## Description

Every loan gets its terms, rate changes and user-entered interest per period, a balance over time (actual, projected, with extras), interest paid and still to pay, a payoff date, and the effect of capped extra repayments and of the offset balance; its schedule is estimated from its terms and corrected by the entered interest. A property links its value account, loan account, rental income and costs, and shows value, equity, LVR, net cash per month and per FY (rent − entered interest − running costs, with principal shown apart) and a gearing label. Loans can be added by hand. Milestone M3. The spec's CAP-20 and CAP-11 own the detail.

## Outcome

Each of us sees what our loans cost and what our properties really earn, from figures we entered off our own statements; CAP-20's and CAP-11's hand-checked seeds are the signal.

## Requirements

Source: SPEC.md CAP-20 and CAP-11, with investments-super-tax.md §Investment property, data-model.md, and the 2026-10-05 change proposal (D1, D6, U-4). Each line maps to CAP-20 or CAP-11.

- LP-1 (CAP-20): a loan records its terms (lender, loan type, borrowed amount, start, term months, repayment and cadence, comparison rate, yearly extra cap, offset account), its rate changes, and user-entered interest per period; the first `loan_rate_change` row is the starting rate.
- LP-2 (CAP-20): the loan shows its balance over time (actual, projected, with extras), interest paid and still to pay, and payoff date; the Accounts › Loans row carries the "% repaid" caption.
- LP-3 (CAP-20): the loan shows the effect of extra repayments, capped yearly, and of the offset balance.
- LP-4 (CAP-20): the schedule is estimated from terms and corrected by entered interest; principal and interest are shown only for periods with entered interest.
- LP-5 (CAP-20): loans can be added by hand.
- LP-6 (CAP-11): a property links its value account, loan account, rental income and costs through `split.property_id`; ownership comes from the value account's owners.
- LP-7 (CAP-11): the property shows value, equity, and LVR = loan balance ÷ latest valuation.
- LP-8 (CAP-11): net cash per month and per financial year (July–June) is rent − entered loan interest − running costs, principal shown apart as out of pocket and never counted as a cost; months without entered interest show interest as missing, never estimated; the gearing label follows last FY's net cash.
- LP-9 (CAP-11): the property is hidden from the partner when its value or loan account is private; money shows for the whole property, with a "Your share (X%)" line for part-owners and whole-property figures only for non-owners (U-4).

## Done when

1. A seeded loan's projected payoff, and the interest saved by a given extra repayment (capped at the yearly limit) and by a larger offset, match a hand amortisation. Principal and interest are shown only for periods with entered interest.
2. A loan is added by hand (name, lender, type, rate, term, start, balance, ownership split), its rate changes and per-period interest are entered from a statement, and Loan detail redraws its estimated schedule from them.
3. A seeded property's rent, entered interest and costs produce the documented net cash (this FY to date, last FY), LVR and gearing label. Months without entered interest show interest as missing, never estimated, and principal is never counted in net cash. A part-owner sees whole-property figures with a "Your share (X%)" line; a non-owner sees whole-property figures only.
4. A property is hidden from the partner when its value or loan account is private, and the loan and property routes join the server-side privacy suite.
5. Deployed to the home server with `pangolin upgrade`, and CI (lint, types, unit, migration, Playwright, axe on its routes) is green on the release tag.

## Boundaries

`loan_terms`, `loan_rate_change` and `loan_interest_entry` in `accounts`; the `property` table and the foreign key on `split.property_id`; loan schedule maths in `domain/amortise`, extending what epic-forecasting builds there; Add loan ("Add loan by hand"), Loan detail, Property detail, the "% repaid" caption on the Accounts › Loans row, and the Properties card on Accounts (epic-ledger-workspace leaves a placeholder). Not automatic interest/principal splitting of imported repayments (a spec non-goal; repayments stay a simple expense in cash flow, AD-23). Not the home buying planner's equity and sell maths (epic-home-buying-planner). Not the rental schedule in the tax pack (epic-tax-activities-property reads this epic's net cash). Not importing a lender's repayment plan (later work, see Notes).

## References

- parent — _bmad-output/initiative-pangolin-money-v1/initiative-pangolin-money-v1.md
- spec — _bmad-output/specs/spec-pangolin-money/SPEC.md, CAP-11, CAP-20, and Non-goals (automatic interest/principal splitting)
- property — _bmad-output/specs/spec-pangolin-money/investments-super-tax.md, section Investment property
- data model — _bmad-output/specs/spec-pangolin-money/data-model.md, Tables (Accounts `loan_terms`, `loan_rate_change`, `loan_interest_entry`; Property `property`)
- architecture — _bmad-output/v6-archive/planning-artifacts/architecture/architecture-pangolin-2026-09-27/ARCHITECTURE-SPINE.md, AD-3, AD-5, AD-11, AD-13, AD-19, AD-22, AD-23, and Capability → Architecture Map (CAP-11, CAP-20)
- ux — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/EXPERIENCE.md, sections Loan Detail, Property Detail, State Patterns (Accounts & loans), Flow 2
- design — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/DESIGN.md, section Components (Accounts & loans)
- mockups — _bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-loan-detail.html, key-property-detail.html, key-accounts.html
- change — _bmad-output/v6-archive/planning-artifacts/sprint-change-proposal-2026-10-05.md, sections 4.1 Decisions (D1, D3, D6) and E-10

## Notes

- Decision (2026-10-05, D3): CAP-11 property view moves here from epic-tax-activities-property, alongside CAP-20; reverses the 2026-09-27 placement.
- Decision (2026-10-05, D1): only automatic interest/principal splitting is a non-goal; interest is user-entered per period, and property net cash takes it from `loan_interest_entry`, not from repayment splits (AD-23).
- Decision (2026-10-05, D6): no lender repayment-plan import in v1 and no `loan_plan_row` table; the schedule is estimated from terms and corrected by entered interest.
- Decision (2026-10-05, G2): a non-owner sees whole-property figures; a part-owner also sees a "Your share (X%)" line.
- Later work (beyond v1): import a lender's repayment plan to replace the estimated schedule (no file format defined; D6, 2026-10-05).
- Handoff (2026-10-04, epic 2 inception; moved from epic-tax-activities-property 2026-10-05): `split.property_id` is created nullable with no foreign key by epic-ledger-accounts-privacy; this epic adds the `property` table and the foreign key.
- Handoff (2026-10-05, epic 2 retro): epic-ledger-accounts-privacy entry 16 makes setSplits refuse a non-null propertyId; lift that refusal when this epic adds the foreign key.
- Assumption: epic-llm-categorisation-pdf's `row_interpret` ships transaction proposals only; the loan rate-change proposal target is wired here, once `loan_rate_change` exists.
- Waits on epic-spending-insight because: the net-worth page and report queries carry loans and properties.
- Waits on epic-ledger-accounts-privacy because: loans and properties hang off accounts and their owners and shares.
- Waits on epic-forecasting because: it builds `domain/amortise`, which this epic extends for the loan schedule.
- Waits on epic-llm-categorisation-pdf because: it builds `row_interpret` purpose, to which this epic adds the loan rate-change target.
- Handoff (2026-10-06, from epic-ledger-accounts-privacy entry 20): an account (a home loan, say) can be transferred to the other person by adding them as an owner and removing oneself, with its history kept; a property takes the most restrictive scope of its value and loan accounts (AD-22), so transferring either account changes who can see the property: this epic checks that and decides whether a property's ownership moves with its loan account.
- Decision (2026-11-22, inception): the 2.20 handoff is settled — a property's ownership does not move with its loan account; ownership follows the value account's `account_owner` (data model), and transferring either account changes only who can see the property, through AD-3's most-restrictive-scope rule; entry 10 verifies it.
- Decision (2026-11-22, inception): the tracer bullet is entry 1 — a seeded loan through the three loan tables, `domain/amortise` extended with a rate-change series, a read-only schedule use case and API, and the `/accounts/:id` loan view; the schedule is corrected by entered interest in entry 2.
- Decision (2026-11-22, inception): sequencing — entry 1 is the tracer; the whole set then runs as one chain (2 → 3 → 4 → 5 → 6 → 7 → 8 → 9), because `AccountPage.tsx`, `AccountsPage.tsx`, `apps/server/src/http/app.ts`, the `unit-of-work.ts` ports, `domain/amortise`, and the seed world are each touched by several entries and give the lanes no safe parallel seam; the rate-change proposal target (6) is kept in v1 against the epic's stated assumption; closing sweep 11, end-to-end journey 12, release 13.
- Decision (2026-11-22, inception): every new write path — entered interest, add loan, confirmed rate-change proposal, ownership edits, value updates — goes through the service layer with audit rows per AD-1; each entry's builder owns the audit rows its own writes produce.
- Decision (2026-11-22, inception): deferred scope — the review-inbox confirm action stays as epic-llm-categorisation-pdf built it (only the rate-change target is added here); usable equity and sell maths stay in epic-home-buying-planner; the rental schedule in the tax pack reads this epic's net cash (epic-tax-activities-property).
- Source conflict: investments-super-tax.md §Investment property — ownership shares "scale equity, rent, costs and sale figures" vs the approved U-4/G2 (change proposal 2026-10-05): whole-property figures with a "Your share (X%)" line beneath; the epic follows U-4.
