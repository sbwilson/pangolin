// The story-14.1 tracer loan (AD-15): the account "Fortnightly home loan" gets hand-checkable
// fortnightly terms and a two-row rate series — 6% from the start, 6.5% from today. Every
// figure is round: $600,000.00 borrowed, $2,000.00 a fortnight (monthly equivalent $4,333.33),
// first-month interest $3,000.00. The Joint home loan stays terms-free on purpose: the web's
// "% repaid" caption must show only where terms exist. The terms constants are exported because
// story 14.3's ledger history replays this same pure walk as transactions.
import type { SeedModule } from "../module.ts";
import type { LoanRateChangeCreatedEvent, LoanTermsSetEvent } from "../world.ts";
import { ACCOUNT_KEYS } from "./catalogue.ts";
import { iso } from "./dates.ts";

/** The loan starts half a year before the seed's today, so the change to 6.5% is in force. */
export const HOME_LOAN_START_BEFORE_MONTHS = 6;

/** $600,000.00 borrowed. */
export const HOME_LOAN_BORROWED_CENTS = 60_000_000;
/** $2,000.00 a fortnight. */
export const HOME_LOAN_REPAYMENT_CENTS = 200_000;
/** 200000 × 26 ÷ 12 = 433333.33… → half-even → 433333: the walk's monthly step. */
export const HOME_LOAN_MONTHLY_EQUIVALENT_CENTS = 433_333;
/** The starting rate, and the change effective on the seed's today. */
export const HOME_LOAN_START_RATE = "6";
export const HOME_LOAN_TODAY_RATE = "6.5";
/** $10,000.00 a year (story 14.3): what the With-extras chart line assumes. */
export const HOME_LOAN_YEARLY_EXTRA_CAP_CENTS = 10_000_00;

export const homeLoan: SeedModule = {
  name: "home-loan",
  dependsOn: ["institutions-and-accounts"],
  generate(world) {
    const startOn = world.today.subtract({ months: HOME_LOAN_START_BEFORE_MONTHS });
    const terms: LoanTermsSetEvent = {
      type: "loan.terms.set",
      account: ACCOUNT_KEYS.fortnightlyLoan,
      lender: "Harbour Bank",
      loanType: "principal_and_interest",
      borrowedCents: HOME_LOAN_BORROWED_CENTS,
      startOn: iso(startOn),
      termMonths: 360,
      repaymentCents: HOME_LOAN_REPAYMENT_CENTS,
      repaymentCadence: "fortnightly",
      comparisonRate: "6.42",
      yearlyExtraCapCents: HOME_LOAN_YEARLY_EXTRA_CAP_CENTS,
      // Story 14.4: the tracer loan's balance is netted against the Joint offset, whose
      // ledger history the ledger module writes — so the projection carries a real offset.
      offsetAccount: ACCOUNT_KEYS.offset,
    };
    const rateChanges: LoanRateChangeCreatedEvent[] = [
      {
        type: "loan.rate-change.created",
        account: terms.account,
        effectiveFrom: iso(startOn),
        rate: HOME_LOAN_START_RATE,
      },
      {
        type: "loan.rate-change.created",
        account: terms.account,
        effectiveFrom: iso(world.today),
        rate: HOME_LOAN_TODAY_RATE,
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
        monthlyEquivalentCents: HOME_LOAN_MONTHLY_EQUIVALENT_CENTS,
        /** 60000000 × 6 ÷ 1200: the first month's interest, below the repayment. */
        firstMonthInterestCents: 300_000,
        /** The change effective today (inclusive), so the detail page shows 6.5% now. */
        currentRate: HOME_LOAN_TODAY_RATE,
        rateChanges: rateChanges.map((r) => ({ effectiveFrom: r.effectiveFrom, rate: r.rate })),
        /** The With-extras assumption the loan detail's chart states (story 14.3). */
        yearlyExtraCapCents: HOME_LOAN_YEARLY_EXTRA_CAP_CENTS,
      },
    };
  },
};
