// The story-14.7 investment property (AD-15): a `property`-type value account wholly owned by
// person A, a dedicated `home_loan` with hand-checkable terms and its two rate changes (the
// starting rate at `startOn`, today's rate from 2026-01-15), and monthly
// rent (income) plus cost transactions whose splits link to the property. The walk is pinned:
// rent $2,500.00 a month, repayment $3,500.00 a month, interest balance × rate ÷ 1200 rounded
// half-even — the same arithmetic as `mortgageSchedule`, which the seed package cannot import.
import { Decimal } from "@pangolin/shared";
import { Temporal } from "@pangolin/shared/temporal";
import type { SeedModule } from "../module.ts";
import type {
  LoanInterestEntryCreatedEvent,
  LoanRateChangeCreatedEvent,
  LoanTermsSetEvent,
  PropertyCreatedEvent,
  TransactionCreatedEvent,
} from "../world.ts";
import { ACCOUNT_KEYS, cat, OPENING_CENTS } from "./catalogue.ts";
import { inWindow, iso, monthlyOn, windowOf } from "./dates.ts";
import { PERSON_KEYS } from "./people-and-household.ts";

/** The property's stable key; every linked split names it. */
export const PROPERTY_KEYS = {
  kestrelLane: "kestrel-lane",
} as const;

/** The property is wholly person A's (story 14.7): every split is theirs, so the household's
 * shared-apportionment sums, which follow `shared` beneficiaries only, never see them. */
const [OWNER] = PERSON_KEYS;

/** Bought 2025-06-20 for $840,000.00, with $540,000.00 drawn — before the 12-month window, so
 * both accounts open at exactly those figures and the first repayment (2025-07-20) is inside. */
export const PURCHASE_PRICE_CENTS = 84_000_000;
export const DRAWN_CENTS = 54_000_000;
export const PURCHASED_ON = "2025-06-20";
/** $2,500.00 a month, which the row's $575.00 weekly figure is the monthly equivalent of. */
export const MONTHLY_RENT_CENTS = 250_000;
export const WEEKLY_RENT_CENTS = 57_500;
/** $3,500.00 a month, 6.20% from the purchase, 6.70% from 2026-01-15. */
export const MONTHLY_REPAYMENT_CENTS = 350_000;
export const START_RATE = "6.20";
export const RATE_CHANGE_ON = "2026-01-15";
export const TODAY_RATE = "6.70";
/** The costs, all hand-pinned: an agent fee monthly, rates and insurance quarterly, one repair. */
export const AGENT_FEE_CENTS = 32_500;
export const COUNCIL_RATES_CENTS = 41_000;
export const INSURANCE_CENTS = 26_000;
export const REPAIRS_ON = "2025-11-12";
export const REPAIRS_CENTS = 184_500;

/** One month of the loan's walk, as the ledger sees it. */
interface LoanStep {
  readonly postedOn: string;
  readonly repaymentCents: number;
  readonly interestCents: number;
}

/**
 * Walks the loan from purchase to `today`: interest on the balance at the rate in force, then
 * the repayment. Mirrors `mortgageSchedule` (balance × rate ÷ 1200, half-even cents) and stops
 * with the schedule does. `balanceCents` is the balance after the step.
 */
export function loanWalk(today: Temporal.PlainDate): {
  readonly steps: readonly LoanStep[];
  readonly balanceCents: number;
} {
  const start = Temporal.PlainDate.from(PURCHASED_ON);
  const change = Temporal.PlainDate.from(RATE_CHANGE_ON);
  let balance = DRAWN_CENTS;
  const steps: LoanStep[] = [];
  for (let month = 1; ; month++) {
    const due = start.add({ months: month });
    if (Temporal.PlainDate.compare(due, today) > 0) break;
    const rate = Temporal.PlainDate.compare(due, change) >= 0 ? TODAY_RATE : START_RATE;
    const interestCents = new Decimal(balance)
      .times(rate)
      .dividedBy(1200)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
      .toNumber();
    balance -= MONTHLY_REPAYMENT_CENTS - interestCents;
    steps.push({ postedOn: iso(due), repaymentCents: MONTHLY_REPAYMENT_CENTS, interestCents });
  }
  return { steps, balanceCents: balance };
}

export const investmentProperty: SeedModule = {
  name: "investment-property",
  dependsOn: ["institutions-and-accounts"],
  generate(world) {
    const w = windowOf(world.today);
    const propertyKey = PROPERTY_KEYS.kestrelLane;
    const events: (
      | PropertyCreatedEvent
      | LoanTermsSetEvent
      | LoanRateChangeCreatedEvent
      | LoanInterestEntryCreatedEvent
      | TransactionCreatedEvent
    )[] = [
      {
        type: "property.created",
        key: propertyKey,
        name: "Kestrel Lane",
        place: "Newcastle NSW",
        kind: "investment",
        valueAccount: ACCOUNT_KEYS.investmentProperty,
        loanAccount: ACCOUNT_KEYS.investmentLoan,
        weeklyRentCents: WEEKLY_RENT_CENTS,
        purchasePriceCents: PURCHASE_PRICE_CENTS,
        purchasedOn: PURCHASED_ON,
        costBaseAdjustmentsCents: 0,
      },
      {
        type: "loan.terms.set",
        account: ACCOUNT_KEYS.investmentLoan,
        lender: "Harbour Bank",
        loanType: "principal_and_interest",
        borrowedCents: DRAWN_CENTS,
        startOn: PURCHASED_ON,
        termMonths: 360,
        repaymentCents: MONTHLY_REPAYMENT_CENTS,
        repaymentCadence: "monthly",
      },
      // The convention (loans/loan-schedule.ts, and the tracer in home-loan.ts): the starting
      // rate is itself a rate change at `startOn`. Without it the schedule would project the
      // 6.70% from day one and contradict the statements entered below, half of which the
      // walk computes at 6.20%.
      {
        type: "loan.rate-change.created",
        account: ACCOUNT_KEYS.investmentLoan,
        effectiveFrom: PURCHASED_ON,
        rate: START_RATE,
      },
      {
        type: "loan.rate-change.created",
        account: ACCOUNT_KEYS.investmentLoan,
        effectiveFrom: RATE_CHANGE_ON,
        rate: TODAY_RATE,
      },
      // The statement figures the property view reads (story 14.8): one entered period per
      // walk step, the calendar month of the step, so the loan's entered interest matches its
      // ledger to the cent. They ride right after the terms and rate, which the use case
      // demands first, and share the ledger rows' `inWindow` gate: a step whose rows dropped
      // out of the window ships no statement either.
      ...loanWalk(world.today)
        .steps.filter((step) => inWindow(w, Temporal.PlainDate.from(step.postedOn)))
        .map((step): LoanInterestEntryCreatedEvent => {
          const month = Temporal.PlainDate.from(step.postedOn).with({ day: 1 });
          return {
            type: "loan.interest-entry.created",
            account: ACCOUNT_KEYS.investmentLoan,
            periodStart: iso(month),
            periodEnd: iso(month.add({ months: 1 }).subtract({ days: 1 })),
            interestCents: step.interestCents,
          };
        }),
    ];

    let seq = 0;
    const tx = (event: Omit<TransactionCreatedEvent, "type" | "key">): void => {
      seq += 1;
      events.push({
        type: "transaction.created",
        key: `ip-${String(seq).padStart(3, "0")}`,
        ...event,
      });
    };

    // Rent in on the first of each month the window touches after the purchase, linked to
    // the property.
    const purchasedOn = Temporal.PlainDate.from(PURCHASED_ON);
    for (const date of monthlyOn(w, 1)) {
      if (Temporal.PlainDate.compare(date, purchasedOn) <= 0) continue;
      tx({
        account: ACCOUNT_KEYS.investmentProperty,
        postedOn: iso(date),
        amountCents: MONTHLY_RENT_CENTS,
        description: "Rent received",
        splits: [
          {
            amountCents: MONTHLY_RENT_CENTS,
            category: cat("Income", "Rental income"),
            property: propertyKey,
            beneficiary: OWNER,
          },
        ],
      });
    }
    // The loan's walk, same months and figures as the schedule: a repayment row and an
    // interest row, both linked to the property.
    for (const step of loanWalk(world.today).steps) {
      const date = Temporal.PlainDate.from(step.postedOn);
      if (!inWindow(w, date)) continue;
      tx({
        account: ACCOUNT_KEYS.investmentLoan,
        postedOn: step.postedOn,
        amountCents: step.repaymentCents,
        description: "Repayment received",
        splits: [
          {
            amountCents: step.repaymentCents,
            category: cat("Investment property", "Loan repayments"),
            property: propertyKey,
            beneficiary: OWNER,
          },
        ],
      });
      tx({
        account: ACCOUNT_KEYS.investmentLoan,
        postedOn: step.postedOn,
        amountCents: -step.interestCents,
        description: "Interest charged",
        splits: [
          {
            amountCents: -step.interestCents,
            category: cat("Investment property", "Loan repayments"),
            property: propertyKey,
            beneficiary: OWNER,
          },
        ],
      });
    }
    // Costs on the value account: an agent fee monthly, rates and insurance quarterly on
    // fixed months, one repair. Every split links to the property.
    for (const date of monthlyOn(w, 2)) {
      tx({
        account: ACCOUNT_KEYS.investmentProperty,
        postedOn: iso(date),
        amountCents: -AGENT_FEE_CENTS,
        description: "Agent management fee",
        splits: [
          {
            amountCents: -AGENT_FEE_CENTS,
            category: cat("Investment property", "Agent fees"),
            property: propertyKey,
            beneficiary: OWNER,
          },
        ],
      });
    }
    for (const month of [9, 12, 3, 6]) {
      const date = Temporal.PlainDate.from("2025-01-01").with({
        year: month >= 9 ? 2025 : 2026,
        month,
        day: 3,
      });
      if (!inWindow(w, date)) continue;
      tx({
        account: ACCOUNT_KEYS.investmentProperty,
        postedOn: iso(date),
        amountCents: -COUNCIL_RATES_CENTS,
        description: "Council rates",
        splits: [
          {
            amountCents: -COUNCIL_RATES_CENTS,
            category: cat("Investment property", "Council rates"),
            property: propertyKey,
            beneficiary: OWNER,
          },
        ],
      });
    }
    for (const month of [8, 11, 2, 5]) {
      const date = Temporal.PlainDate.from(`2025-01-01`).with({
        year: month >= 8 ? 2025 : 2026,
        month,
      });
      if (!inWindow(w, date)) continue;
      tx({
        account: ACCOUNT_KEYS.investmentProperty,
        postedOn: iso(date),
        amountCents: -INSURANCE_CENTS,
        description: "Landlord insurance",
        splits: [
          {
            amountCents: -INSURANCE_CENTS,
            category: cat("Investment property", "Insurance"),
            property: propertyKey,
            beneficiary: OWNER,
          },
        ],
      });
    }
    const repairs = Temporal.PlainDate.from(REPAIRS_ON);
    if (inWindow(w, repairs)) {
      tx({
        account: ACCOUNT_KEYS.investmentProperty,
        postedOn: REPAIRS_ON,
        amountCents: -REPAIRS_CENTS,
        description: "Repairs — hot water system",
        splits: [
          {
            amountCents: -REPAIRS_CENTS,
            category: cat("Investment property", "Repairs"),
            property: propertyKey,
            beneficiary: OWNER,
          },
        ],
      });
    }

    const txns = events.filter(
      (e): e is TransactionCreatedEvent => e.type === "transaction.created",
    );
    const entries = events.filter(
      (e): e is LoanInterestEntryCreatedEvent => e.type === "loan.interest-entry.created",
    );
    const movementOn = (account: string, where?: (t: TransactionCreatedEvent) => boolean): number =>
      txns
        .filter((t) => t.account === account && (where === undefined || where(t)))
        .reduce((sum, t) => sum + t.amountCents, 0);
    const rentRows = txns.filter((t) => t.description === "Rent received");
    const walk = loanWalk(world.today);
    return {
      events,
      expectations: {
        propertyKeys: [propertyKey],
        // Wholly person A's: B is a non-owner viewer of the property.
        ownerPerson: PERSON_KEYS[0],
        rentMonths: rentRows.length,
        rentTotalCents: rentRows.length * MONTHLY_RENT_CENTS,
        costsTotalCents: movementOn(ACCOUNT_KEYS.investmentProperty, (t) => t.amountCents < 0),
        interestTotalCents: -movementOn(ACCOUNT_KEYS.investmentLoan, (t) => t.amountCents < 0),
        repaymentTotalCents: movementOn(ACCOUNT_KEYS.investmentLoan, (t) => t.amountCents > 0),
        // The entered statement periods (story 14.8): one per walk step, summing to exactly
        // the ledger's own interest, so the property figures read every month of the window.
        interestEntryMonths: entries.length,
        interestEnteredTotalCents: entries.reduce((sum, e) => sum + e.interestCents, 0),
        // What each account's snapshot chain ends at today: its opening plus this window's
        // movement (the snapshot module's own rule, restated here so the test can pin totals).
        valueClosingCents:
          (OPENING_CENTS[ACCOUNT_KEYS.investmentProperty] ?? 0) +
          movementOn(ACCOUNT_KEYS.investmentProperty),
        loanClosingCents:
          (OPENING_CENTS[ACCOUNT_KEYS.investmentLoan] ?? 0) +
          movementOn(ACCOUNT_KEYS.investmentLoan),
        // The pure schedule: while every walk step falls inside the window, it agrees with
        // the ledger to the cent.
        scheduleBalanceCents: walk.balanceCents,
      },
    };
  },
};
