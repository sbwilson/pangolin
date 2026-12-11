import { describe, expect, it } from "vitest";
import { runSeed } from "../run.ts";
import { serialize } from "../serialize.ts";
import type { EmittedEvent } from "../world.ts";
import { ACCOUNT_KEYS, OPENING_CENTS } from "./catalogue.ts";
import { defaultModules } from "./index.ts";
import {
  AGENT_FEE_CENTS,
  COUNCIL_RATES_CENTS,
  DRAWN_CENTS,
  INSURANCE_CENTS,
  MONTHLY_RENT_CENTS,
  MONTHLY_REPAYMENT_CENTS,
  PROPERTY_KEYS,
  PURCHASE_PRICE_CENTS,
  REPAIRS_CENTS,
} from "./investment-property.ts";

const out = runSeed({ modules: defaultModules });
const of = <T extends EmittedEvent["type"]>(type: T) =>
  out.events.filter((e): e is Extract<EmittedEvent, { type: T }> => e.type === type);
const own = of("transaction.created").filter((e) => e.module === "investment-property");

describe("investment-property", () => {
  it("states the property once, on its own value and loan accounts", () => {
    // Story HB-7 adds three more properties elsewhere — this pin is about *this* module's.
    const properties = of("property.created").filter((e) => e.module === "investment-property");
    expect(properties).toHaveLength(1);
    expect(properties[0]).toEqual({
      type: "property.created",
      module: "investment-property",
      key: PROPERTY_KEYS.kestrelLane,
      name: "Kestrel Lane",
      place: "Newcastle NSW",
      kind: "investment",
      valueAccount: ACCOUNT_KEYS.investmentProperty,
      loanAccount: ACCOUNT_KEYS.investmentLoan,
      weeklyRentCents: 57_500,
      purchasePriceCents: PURCHASE_PRICE_CENTS,
      purchasedOn: "2025-06-20",
      costBaseAdjustmentsCents: 0,
    });
    expect(out.expectations["investment-property.ownerPerson"]).toBe("person-a");
  });

  it("links every split it writes to the property", () => {
    expect(own.length).toBeGreaterThan(40);
    for (const t of own) {
      expect(t.splits).toBeDefined();
      for (const s of t.splits ?? []) expect(s.property).toBe(PROPERTY_KEYS.kestrelLane);
      expect([ACCOUNT_KEYS.investmentProperty, ACCOUNT_KEYS.investmentLoan]).toContain(t.account);
    }
  });

  it("pays rent and costs on the value account, hand-computed to the cent", () => {
    // The window (2025-07-16..2026-07-15) holds twelve rents, twelve agent fees, four rates,
    // four insurances and one repair: twelve × 250000 in, 12×32500 + 4×41000 + 4×26000 +
    // 184500 out, so the value account walks 84000000 to 86157500.
    const value = own.filter((t) => t.account === ACCOUNT_KEYS.investmentProperty);
    const rents = value.filter((t) => t.amountCents > 0);
    expect(rents).toHaveLength(12);
    for (const t of rents) expect(t.amountCents).toBe(MONTHLY_RENT_CENTS);
    const costs = value.filter((t) => t.amountCents < 0);
    expect(costs.reduce((sum, t) => sum + t.amountCents, 0)).toBe(
      -(12 * AGENT_FEE_CENTS + 4 * COUNCIL_RATES_CENTS + 4 * INSURANCE_CENTS + REPAIRS_CENTS),
    );
    expect(out.expectations["investment-property.rentTotalCents"]).toBe(12 * MONTHLY_RENT_CENTS);
    expect(out.expectations["investment-property.valueClosingCents"]).toBe(
      (OPENING_CENTS[ACCOUNT_KEYS.investmentProperty] ?? 0) +
        value.reduce((sum, t) => sum + t.amountCents, 0),
    );
    expect(out.expectations["investment-property.valueClosingCents"]).toBe(86_157_500);
  });

  it("walks the loan by hand: $3,500.00 a month at 6.20%, 6.70% from 2026-01-15", () => {
    const loan = own.filter((t) => t.account === ACCOUNT_KEYS.investmentLoan);
    const repayments = loan.filter((t) => t.amountCents > 0);
    const interests = loan.filter((t) => t.amountCents < 0);
    // Purchase 2025-06-20: the twelve due dates 2025-07-20 .. 2026-06-20 are all in the window.
    expect(repayments).toHaveLength(12);
    expect(interests).toHaveLength(12);
    for (const t of repayments) expect(t.amountCents).toBe(MONTHLY_REPAYMENT_CENTS);
    // The first month is 54000000 × 6.20 ÷ 1200 = 279000; the 2026-01-20 step (the change to
    // 6.70% bites on 2026-01-15) is 53568459 × 6.70 ÷ 1200 = 299090.55 → 299091; the last
    // (2026-06-20) 297653. Summed over the twelve months: 3_458_706.
    expect(interests[0]?.amountCents).toBe(-279_000);
    expect(interests[6]?.amountCents).toBe(-299_091);
    expect(interests.at(-1)?.amountCents).toBe(-297_653);
    expect(out.expectations["investment-property.interestTotalCents"]).toBe(3_458_706);
    expect(out.expectations["investment-property.repaymentTotalCents"]).toBe(12 * 350_000);
    // The ledger and the pure schedule agree to the cent: opening −54000000 plus 3458706 of
    // interest minus 4200000 of repayments.
    expect(out.expectations["investment-property.loanClosingCents"]).toBe(-53_258_706);
    expect(out.expectations["investment-property.scheduleBalanceCents"]).toBe(53_258_706);
  });

  it("sets its own terms on the investment loan, with both rate changes", () => {
    const terms = of("loan.terms.set").filter((e) => e.account === ACCOUNT_KEYS.investmentLoan);
    expect(terms).toHaveLength(1);
    expect(terms[0]?.borrowedCents).toBe(DRAWN_CENTS);
    expect(terms[0]?.startOn).toBe("2025-06-20");
    const changes = of("loan.rate-change.created").filter(
      (e) => e.account === ACCOUNT_KEYS.investmentLoan,
    );
    // The starting rate rides at `startOn` (the schedule's convention), so the projection
    // reads 6.20% until 2026-01-15 — the rates the entered statements were walked at.
    expect(changes).toEqual([
      {
        type: "loan.rate-change.created",
        module: "investment-property",
        account: ACCOUNT_KEYS.investmentLoan,
        effectiveFrom: "2025-06-20",
        rate: "6.20",
      },
      {
        type: "loan.rate-change.created",
        module: "investment-property",
        account: ACCOUNT_KEYS.investmentLoan,
        effectiveFrom: "2026-01-15",
        rate: "6.70",
      },
    ]);
  });

  it("enters one statement period per walk step, matching the ledger to the cent", () => {
    // Story 14.8: the property figures read entered interest only, so the seed enters the
    // walk's twelve in-window months, each period the calendar month of its step.
    const entries = of("loan.interest-entry.created").filter(
      (e) => e.account === ACCOUNT_KEYS.investmentLoan,
    );
    expect(entries).toHaveLength(12);
    expect(entries[0]).toEqual({
      type: "loan.interest-entry.created",
      module: "investment-property",
      account: ACCOUNT_KEYS.investmentLoan,
      periodStart: "2025-07-01",
      periodEnd: "2025-07-31",
      interestCents: 279_000,
    });
    expect(entries.at(-1)).toMatchObject({
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
      interestCents: 297_653,
    });
    expect(out.expectations["investment-property.interestEntryMonths"]).toBe(12);
    expect(out.expectations["investment-property.interestEnteredTotalCents"]).toBe(3_458_706);
  });

  it("serialises identically on every run", () => {
    expect(serialize(runSeed({ modules: defaultModules }))).toBe(serialize(out));
  });
});
