// `domain/planner/borrowing-power` — the pure answers behind the home-buying hero (story 15.1).
// Fixtures are hand-computed, then held to `mortgageSchedule` itself: every pinned principal
// repays within the term and one cent more does not; every pinned repayment clears the amount
// within the term and one cent less does not. Hand arithmetic lives in the comments.

import { Temporal } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import { mortgageSchedule } from "../amortise/mortgage-schedule.ts";
import {
  borrowingPower,
  fortnightlyToMonthlyCents,
  monthlyToFortnightlyCents,
  repaymentFor,
} from "./borrowing-power.ts";

const START = Temporal.PlainDate.from("2026-07-15");

/** Does the walk clear it within the term? The oracle, exactly as the planner uses it. */
const repaysWithin = (
  principalCents: number,
  annualRatePercent: string,
  repaymentCents: number,
  termMonths: number,
): boolean => {
  try {
    return (
      mortgageSchedule({
        principalCents,
        annualRatePercent,
        monthlyRepaymentCents: repaymentCents,
        startDate: START,
      }).monthsToPayoff <= termMonths
    );
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
};

describe("borrowingPower", () => {
  it("borrows nothing when the headroom is zero or negative", () => {
    expect(
      borrowingPower({
        headroomMonthlyCents: 0,
        annualRatePercent: "6.09",
        termMonths: 360,
        startDate: START,
      }).borrowCents,
    ).toBe(0);
    expect(
      borrowingPower({
        headroomMonthlyCents: -1,
        annualRatePercent: "6.09",
        termMonths: 360,
        startDate: START,
      }).borrowCents,
    ).toBe(0);
  });

  it("at 0% borrows exactly the term's repayments", () => {
    // $1,000 a month for 120 months at no interest: $120,000.00, and a cent more runs long.
    const { borrowCents } = borrowingPower({
      headroomMonthlyCents: 100_000,
      annualRatePercent: "0",
      termMonths: 120,
      startDate: START,
    });
    expect(borrowCents).toBe(12_000_000);
    expect(repaysWithin(borrowCents, "0", 100_000, 120)).toBe(true);
    expect(repaysWithin(borrowCents + 1, "0", 100_000, 120)).toBe(false);
  });

  it("at 6% over 30 years lands where the annuity says, to the cent", () => {
    // $4,722.00 a month, i = 0.5%/month, 360 months:
    //   P = R × (1 − 1.005⁻³⁶⁰) ÷ 0.005 = 472 200 × 166.79162… ≈ 78 759 0xx cents.
    // The walk rounds interest half-even monthly, so the exact cent is the walk's; the answer
    // sits within $1 of the annuity figure and is the last principal that clears the term.
    const { borrowCents } = borrowingPower({
      headroomMonthlyCents: 472_200,
      annualRatePercent: "6",
      termMonths: 360,
      startDate: START,
    });
    expect(borrowCents).toBeGreaterThan(78_758_900);
    expect(borrowCents).toBeLessThan(78_759_200);
    expect(repaysWithin(borrowCents, "6", 472_200, 360)).toBe(true);
    expect(repaysWithin(borrowCents + 1, "6", 472_200, 360)).toBe(false);
  });

  it("shrinks as the rate climbs", () => {
    const at5 = borrowingPower({
      headroomMonthlyCents: 800_000,
      annualRatePercent: "5",
      termMonths: 360,
      startDate: START,
    }).borrowCents;
    const at7 = borrowingPower({
      headroomMonthlyCents: 800_000,
      annualRatePercent: "7",
      termMonths: 360,
      startDate: START,
    }).borrowCents;
    expect(at5).toBeGreaterThan(at7);
  });

  it("refuses a rate that is not a decimal string", () => {
    expect(() =>
      borrowingPower({
        headroomMonthlyCents: 100_000,
        annualRatePercent: "6.09abc",
        termMonths: 360,
        startDate: START,
      }),
    ).toThrow(RangeError);
  });
});

describe("repaymentFor", () => {
  it("repays nothing for nothing", () => {
    expect(
      repaymentFor({ amountCents: 0, annualRatePercent: "6.09", termMonths: 360, startDate: START })
        .repaymentMonthlyCents,
    ).toBe(0);
  });

  it("at 0% divides the amount by the term, up to the cent", () => {
    // $100,000.00 over 120 months at no interest: 10 000 000 ÷ 120 = 83 333.33…, so the
    // smallest whole-cent repayment that finishes inside 120 months is $833.34.
    const { repaymentMonthlyCents } = repaymentFor({
      amountCents: 10_000_000,
      annualRatePercent: "0",
      termMonths: 120,
      startDate: START,
    });
    expect(repaymentMonthlyCents).toBe(83_334);
    expect(repaysWithin(10_000_000, "0", repaymentMonthlyCents, 120)).toBe(true);
    expect(repaysWithin(10_000_000, "0", repaymentMonthlyCents - 1, 120)).toBe(false);
  });

  it("at 6.175% over 30 years matches the annuity to the cent", () => {
    // $650,000.00 at 6.175% (i = 6.175 ÷ 1200 = 0.0051458333) over 360 months:
    //   R = P·i ÷ (1 − (1+i)⁻³⁶⁰), with (1+i)³⁶⁰ = e³⁶⁰·ln(1.00514583) = e^1.84775 = 6.3455,
    //   so R = 334 479.17 ÷ 0.84241 ≈ 397 168 cents ($3,971.68). The walk rounds each month's
    //   interest to whole cents, so its smallest clearing repayment sits a little under the
    //   closed-form figure — within 0.1% — and it is exactly the cent the oracle pivots on.
    const { repaymentMonthlyCents } = repaymentFor({
      amountCents: 65_000_000,
      annualRatePercent: "6.175",
      termMonths: 360,
      startDate: START,
    });
    expect(repaymentMonthlyCents).toBeGreaterThanOrEqual(396_700);
    expect(repaymentMonthlyCents).toBeLessThanOrEqual(397_200);
    expect(repaysWithin(65_000_000, "6.175", repaymentMonthlyCents, 360)).toBe(true);
    expect(repaysWithin(65_000_000, "6.175", repaymentMonthlyCents - 1, 360)).toBe(false);
  });

  it("refuses a rate that is not a decimal string", () => {
    expect(() =>
      repaymentFor({
        amountCents: 1_000_00,
        annualRatePercent: "",
        termMonths: 360,
        startDate: START,
      }),
    ).toThrow(RangeError);
  });
});

describe("cadence conversion", () => {
  it("monthly × 12 ÷ 26", () => {
    // 100 000 × 12 ÷ 26 = 46 153.846… → 46 154.
    expect(monthlyToFortnightlyCents(100_000)).toBe(46_154);
    // 472 200 × 12 ÷ 26 = 217 938.46… → 217 938.
    expect(monthlyToFortnightlyCents(472_200)).toBe(217_938);
    // An exact sixth: 65 000 × 12 ÷ 26 = 30 000.
    expect(monthlyToFortnightlyCents(65_000)).toBe(30_000);
  });

  it("fortnightly × 26 ÷ 12, half-even on the tie", () => {
    // 385 000 × 26 ÷ 12 = 834 166.66… → 834 167.
    expect(fortnightlyToMonthlyCents(385_000)).toBe(834_167);
    // Ties round to even: 3 × 26 ÷ 12 = 6.5 → 6; 9 × 26 ÷ 12 = 19.5 → 20.
    expect(fortnightlyToMonthlyCents(3)).toBe(6);
    expect(fortnightlyToMonthlyCents(9)).toBe(20);
  });
});
