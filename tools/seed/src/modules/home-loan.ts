// The story-14.1 tracer loan (AD-15): the account "Fortnightly home loan" gets hand-checkable
// fortnightly terms and a two-row rate series — 6% from the start, 6.5% from today. Every
// figure is round: $600,000.00 borrowed, $2,000.00 a fortnight (monthly equivalent $4,333.33),
// first-month interest $3,000.00. The Joint home loan stays terms-free on purpose: the web's
// "% repaid" caption must show only where terms exist.
import type { SeedModule } from "../module.ts";
import type { LoanRateChangeCreatedEvent, LoanTermsSetEvent } from "../world.ts";
import { ACCOUNT_KEYS } from "./catalogue.ts";
import { iso } from "./dates.ts";

/** The loan starts half a year before the seed's today, so the change to 6.5% is in force. */
const START_BEFORE_MONTHS = 6;

export const homeLoan: SeedModule = {
  name: "home-loan",
  dependsOn: ["institutions-and-accounts"],
  generate(world) {
    const startOn = world.today.subtract({ months: START_BEFORE_MONTHS });
    const terms: LoanTermsSetEvent = {
      type: "loan.terms.set",
      account: ACCOUNT_KEYS.fortnightlyLoan,
      lender: "Harbour Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: iso(startOn),
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      comparisonRate: "6.42",
      yearlyExtraCapCents: null,
      offsetAccount: null,
    };
    const rateChanges: LoanRateChangeCreatedEvent[] = [
      {
        type: "loan.rate-change.created",
        account: terms.account,
        effectiveFrom: iso(startOn),
        rate: "6",
      },
      {
        type: "loan.rate-change.created",
        account: terms.account,
        effectiveFrom: iso(world.today),
        rate: "6.5",
      },
    ];
    return {
      events: [terms, ...rateChanges],
      expectations: {
        account: terms.account,
        startOn: terms.startOn,
        borrowedCents: terms.borrowedCents,
        repaymentCents: terms.repaymentCents,
        repaymentCadence: terms.repaymentCadence,
        /** 200000 × 26 ÷ 12 = 433333.33… → half-even → 433333. */
        monthlyEquivalentCents: 433_333,
        /** 60000000 × 6 ÷ 1200: the first month's interest, below the repayment. */
        firstMonthInterestCents: 300_000,
        /** The change effective today (inclusive), so the detail page shows 6.5% now. */
        currentRate: "6.5",
        rateChanges: rateChanges.map((r) => ({ effectiveFrom: r.effectiveFrom, rate: r.rate })),
      },
    };
  },
};
