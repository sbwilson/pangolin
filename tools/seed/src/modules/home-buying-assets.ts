// The home buying planner's owned properties (story HB-7, entry 6): the three `property.created`
// rows the "Properties you already own" card demos — an equity story (wholly person A's,
// declared rent, a loan with terms), a sale story (half the household's each, purchased more
// than a year before the seed's today with a capital gain) and person B's private flat driving
// the muted card — plus the two loan-terms rows. No transactions: the balances ride the
// catalogue's opening snapshots (see balance-snapshots.ts), so every valuation and loan figure
// is the opening cents, unchanged.
// `apps/server/src/admin/seed.ts` already covers both event types in its `EVENT_SCHEMAS`.
import type { SeedModule } from "../module.ts";
import type { LoanTermsSetEvent, PropertyCreatedEvent } from "../world.ts";
import { ACCOUNT_KEYS } from "./catalogue.ts";
import { PERSON_KEYS } from "./people-and-household.ts";

/** The equity demo: value $780,000, loan $420,000 owed, rent $600 a week, solely person A's. */
export const EQUITY_WEEKLY_RENT_CENTS = 60_000;
export const EQUITY_PURCHASE_PRICE_CENTS = 62_000_000;
export const EQUITY_PURCHASED_ON = "2020-05-01";
export const EQUITY_REPAYMENT_CENTS = 300_000;

/** The sale demo: value $650,000, loan $300,000 owed, rent $500 a week, bought $500,000 on
 *  2024-06-01 — twenty-five months before the seed's today (2026-07-15), so the estimate halves. */
export const SELL_WEEKLY_RENT_CENTS = 50_000;
export const SELL_PURCHASE_PRICE_CENTS = 50_000_000;
export const SELL_PURCHASED_ON = "2024-06-01";
export const SELL_REPAYMENT_CENTS = 260_000;

export const homeBuyingAssets: SeedModule = {
  name: "home-buying-assets",
  // After every other module: the demo properties must land last in the `property` table so the
  // planner's "oldest-first" cards keep Kestrel Lane at the head and no existing pin shifts.
  dependsOn: ["institutions-and-accounts", "investment-property"],
  generate() {
    const events: (PropertyCreatedEvent | LoanTermsSetEvent)[] = [
      {
        type: "property.created",
        key: "equity-demo",
        name: "Hawthorne Street",
        place: "Wollongong NSW",
        kind: "investment",
        valueAccount: ACCOUNT_KEYS.equityProperty,
        loanAccount: ACCOUNT_KEYS.equityLoan,
        weeklyRentCents: EQUITY_WEEKLY_RENT_CENTS,
        purchasePriceCents: EQUITY_PURCHASE_PRICE_CENTS,
        purchasedOn: EQUITY_PURCHASED_ON,
        costBaseAdjustmentsCents: 0,
      },
      {
        type: "property.created",
        key: "sell-demo",
        name: "Kiama Beach Unit",
        place: "Kiama NSW",
        kind: "investment",
        valueAccount: ACCOUNT_KEYS.sellProperty,
        loanAccount: ACCOUNT_KEYS.sellLoan,
        weeklyRentCents: SELL_WEEKLY_RENT_CENTS,
        purchasePriceCents: SELL_PURCHASE_PRICE_CENTS,
        purchasedOn: SELL_PURCHASED_ON,
        costBaseAdjustmentsCents: 0,
      },
      {
        type: "property.created",
        key: "private-flat-b",
        name: "Newtown Flat",
        place: "Sydney NSW",
        kind: "investment",
        valueAccount: ACCOUNT_KEYS.privatePropertyB,
        loanAccount: null,
        weeklyRentCents: null,
        purchasePriceCents: null,
        purchasedOn: null,
        costBaseAdjustmentsCents: null,
      },
      // Terms only — deliberately no rate series: the planner's default-rate read ("first
      // shared home_loan with terms and a rate series") must keep finding the fortnightly
      // tracer loan, so these loans stay rate-less.
      {
        type: "loan.terms.set",
        account: ACCOUNT_KEYS.equityLoan,
        lender: "Harbour Bank",
        loanType: "principal_and_interest",
        borrowedCents: 50_000_000,
        startOn: EQUITY_PURCHASED_ON,
        termMonths: 360,
        repaymentCents: EQUITY_REPAYMENT_CENTS,
        repaymentCadence: "monthly",
      },
      {
        type: "loan.terms.set",
        account: ACCOUNT_KEYS.sellLoan,
        lender: "Harbour Bank",
        loanType: "principal_and_interest",
        borrowedCents: 32_000_000,
        startOn: SELL_PURCHASED_ON,
        termMonths: 360,
        repaymentCents: SELL_REPAYMENT_CENTS,
        repaymentCadence: "monthly",
      },
    ];
    return {
      events,
      expectations: {
        propertyKeys: ["equity-demo", "sell-demo", "private-flat-b"],
        mutedPropertyKey: "private-flat-b",
        // Wholly person A's — `createAccount` insists every account's shares sum to 100 %, so a
        // "Yours" caption can name owners but never a partial share of the household.
        equityOwner: { person: PERSON_KEYS[0], shareBp: 10_000 },
        // The sale demo is the household's own: half each, summing to 100 %.
        sellOwnerSharesBp: { [PERSON_KEYS[0]]: 5000, [PERSON_KEYS[1]]: 5000 },
        // The flat belongs to person B alone, behind a private value account.
        mutedOwner: { person: PERSON_KEYS[1], privateValueAccount: ACCOUNT_KEYS.privatePropertyB },
        // The figures the planner's hand pins read: value and loan open at these cents and
        // no transactions ever move them.
        valueCents: {
          [ACCOUNT_KEYS.equityProperty]: 78_000_000,
          [ACCOUNT_KEYS.sellProperty]: 65_000_000,
        },
        loanOwedCents: {
          [ACCOUNT_KEYS.equityLoan]: 42_000_000,
          [ACCOUNT_KEYS.sellLoan]: 30_000_000,
        },
      },
    };
  },
};
