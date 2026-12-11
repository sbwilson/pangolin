// `domain/planner/property-choice` — the pure money behind the owned-property card (story HB-7
// entry 6). Every fixture is hand-computed in the comment above it; the rounding is the
// planner's single half-even division per figure.
import { describe, expect, it } from "vitest";
import {
  capitalGainTaxCents,
  monthlyRentCents,
  monthlyRepaymentCents,
  saleProceedsCents,
  scaleByShare,
  sellingCostsCents,
  usableEquityCents,
} from "./property-choice.ts";

describe("monthlyRentCents", () => {
  it("annualises the declared weekly rent: × 52 ÷ 12, half-even", () => {
    // Kestrel Lane's 57 500 × 52 = 2 990 000 ÷ 12 = 249 166.66… → 249 167.
    expect(monthlyRentCents(57_500)).toBe(249_167);
    // 60 000 × 52 = 3 120 000 ÷ 12 = 260 000 exactly.
    expect(monthlyRentCents(60_000)).toBe(260_000);
    expect(monthlyRentCents(0)).toBe(0);
    // 100 × 52 = 5 200 ÷ 12 = 433.33… → 433.
    expect(monthlyRentCents(100)).toBe(433);
  });

  it("refuses a non-integer or negative rent", () => {
    expect(() => monthlyRentCents(100.5)).toThrow(RangeError);
    expect(() => monthlyRentCents(-1)).toThrow(RangeError);
  });
});

describe("monthlyRepaymentCents", () => {
  it("normalises each cadence to the month, half-even", () => {
    // Monthly rides untouched.
    expect(monthlyRepaymentCents(3_000_00, "monthly")).toBe(3_000_00);
    // Fortnightly: 1 500 00 × 26 = 39 000 00 ÷ 12 = 3 250 00 exactly.
    expect(monthlyRepaymentCents(1_500_00, "fortnightly")).toBe(3_250_00);
    // Weekly: 70 00 × 52 = 36 400 ÷ 12 = 30 333.33… → 30 333.
    expect(monthlyRepaymentCents(70_00, "weekly")).toBe(30_333);
    // The half-even tie: 3 × 26 = 78 ÷ 12 = 6.5 → 6, ties to even.
    expect(monthlyRepaymentCents(3, "fortnightly")).toBe(6);
  });

  it("refuses a negative or fractional repayment", () => {
    expect(() => monthlyRepaymentCents(-1, "monthly")).toThrow(RangeError);
    expect(() => monthlyRepaymentCents(1.5, "monthly")).toThrow(RangeError);
  });
});

describe("sellingCostsCents", () => {
  it("takes the flat 2.5 %, half-even", () => {
    // 65 000 000 × 2.5 % = 1 625 000 exactly.
    expect(sellingCostsCents(65_000_000)).toBe(1_625_000);
    expect(sellingCostsCents(0)).toBe(0);
    // 20 × 0.025 = 0.5 → 0, ties to even; 60 × 0.025 = 1.5 → 2.
    expect(sellingCostsCents(20)).toBe(0);
    expect(sellingCostsCents(60)).toBe(2);
  });
});

describe("capitalGainTaxCents", () => {
  it("halves the post-costs gain after 12 months and taxes it at the FY rate", () => {
    // value 65 000 000 − costs 1 625 000 − cost base 50 000 000 = 13 375 000 gain;
    // held > 12 months halves it to 6 687 500; × 39 % = 2 608 125 exactly.
    expect(
      capitalGainTaxCents({
        valueCents: 65_000_000,
        costBaseCents: 50_000_000,
        heldOver12Months: true,
        ratePercent: "39",
        kind: "investment",
      }),
    ).toBe(2_608_125);
  });

  it("takes no half when held 12 months or less", () => {
    // 13 375 000 gain uncut × 39 % = 5 216 250.
    expect(
      capitalGainTaxCents({
        valueCents: 65_000_000,
        costBaseCents: 50_000_000,
        heldOver12Months: false,
        ratePercent: "39",
        kind: "investment",
      }),
    ).toBe(5_216_250);
  });

  it("answers nothing for a home-kind property, a nil rate or a nil gain", () => {
    expect(
      capitalGainTaxCents({
        valueCents: 65_000_000,
        costBaseCents: 50_000_000,
        heldOver12Months: true,
        ratePercent: "39",
        kind: "home",
      }),
    ).toBe(0);
    expect(
      capitalGainTaxCents({
        valueCents: 65_000_000,
        costBaseCents: 50_000_000,
        heldOver12Months: true,
        ratePercent: "0",
        kind: "investment",
      }),
    ).toBe(0);
    // 10 000 000 − 250 000 costs − 12 000 000 base: no gain, no tax.
    expect(
      capitalGainTaxCents({
        valueCents: 10_000_000,
        costBaseCents: 12_000_000,
        heldOver12Months: true,
        ratePercent: "39",
        kind: "investment",
      }),
    ).toBe(0);
  });

  it("halves an odd gain half-even and keeps the rate maths decimal-string", () => {
    // value 10 250 001 − costs 256 250 (= 256 250.025 → 256 250) − 9 000 000 = 993 751 gain;
    // half = 496 875.5 → 496 876 (ties to even); × 39 % = 193 781.64 → 193 782.
    expect(
      capitalGainTaxCents({
        valueCents: 10_250_001,
        costBaseCents: 9_000_000,
        heldOver12Months: true,
        ratePercent: "39",
        kind: "investment",
      }),
    ).toBe(193_782);
  });

  it("refuses a malformed rate or cents", () => {
    expect(() =>
      capitalGainTaxCents({
        valueCents: 1,
        costBaseCents: 0,
        heldOver12Months: false,
        ratePercent: "3e2",
        kind: "investment",
      }),
    ).toThrow(RangeError);
    expect(() =>
      capitalGainTaxCents({
        valueCents: -1,
        costBaseCents: 0,
        heldOver12Months: false,
        ratePercent: "39",
        kind: "investment",
      }),
    ).toThrow(RangeError);
  });
});

describe("usableEquityCents", () => {
  it("lends against 80 % of value less the loan", () => {
    // 78 000 000 × 80 % = 62 400 000 − 42 000 000 = 20 400 000.
    expect(usableEquityCents(78_000_000, 42_000_000)).toBe(20_400_000);
    // 80 % of an odd value rounds once, half-even: 1 000 001 × 0.8 = 800 000.8 → 800 001.
    expect(usableEquityCents(1_000_001, 0)).toBe(800_001);
  });

  it("clamps an underwater property at zero — the deposit never shrinks", () => {
    // 40 000 000 × 80 % = 32 000 000 − 42 000 000 < 0 → 0.
    expect(usableEquityCents(40_000_000, 42_000_000)).toBe(0);
    expect(usableEquityCents(52_500_000, 42_000_000)).toBe(0);
  });
});

describe("saleProceedsCents", () => {
  it("takes costs, loan and CGT off the value", () => {
    // 65 000 000 − 1 625 000 costs − 0 loan − 2 608 125 CGT = 60 766 875.
    expect(
      saleProceedsCents({ valueCents: 65_000_000, loanBalanceCents: 0, cgtCents: 2_608_125 }),
    ).toBe(60_766_875);
    // With the loan: 65 000 000 − 1 625 000 − 30 000 000 − 2 608 125 = 30 766 875.
    expect(
      saleProceedsCents({
        valueCents: 65_000_000,
        loanBalanceCents: 30_000_000,
        cgtCents: 2_608_125,
      }),
    ).toBe(30_766_875);
  });

  it("clamps at zero when costs, loan and CGT eat the value", () => {
    // 40 000 000 − 1 000 000 − 45 000 000 − 0 < 0 → 0.
    expect(
      saleProceedsCents({ valueCents: 40_000_000, loanBalanceCents: 45_000_000, cgtCents: 0 }),
    ).toBe(0);
  });
});

describe("scaleByShare", () => {
  it("scales a whole-property figure by basis points, half-even", () => {
    // 20 400 000 × 50 % = 10 200 000.
    expect(scaleByShare(20_400_000, 5000)).toBe(10_200_000);
    // A whole share rides untouched.
    expect(scaleByShare(20_400_000, 10_000)).toBe(20_400_000);
    // No share, no figure.
    expect(scaleByShare(20_400_000, 0)).toBe(0);
    // The tie: 1 × 50 % = 0.5 → 0; 3 × 50 % = 1.5 → 2.
    expect(scaleByShare(1, 5000)).toBe(0);
    expect(scaleByShare(3, 5000)).toBe(2);
  });

  it("refuses a negative figure or share", () => {
    expect(() => scaleByShare(-1, 5000)).toThrow(RangeError);
    expect(() => scaleByShare(100, -1)).toThrow(RangeError);
  });
});
