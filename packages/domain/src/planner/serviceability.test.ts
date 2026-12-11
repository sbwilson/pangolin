// Lender-style serviceability (story 15.3). Hand-asserted arithmetic in comments; where the
// 360-month walk is too much for a hand, the pin is an oracle — and it is cross-checked against
// the amortisation identity (the hero repays its own assessment-rate repayment and a cent more
// does not), the same check `borrowing-power.test.ts` uses.

import { Temporal } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import { mortgageSchedule } from "../amortise/mortgage-schedule.ts";
import { SERVICEABILITY_DEFAULTS, serviceability } from "./serviceability.ts";

const START = Temporal.PlainDate.from("2026-08-01");

/** The seeded-world shape: take-home 152,750, spending 123,016.40, card limit 10,000, HEM unset. */
const base = {
  takeHomeMonthlyCents: 1_527_500,
  usualSpendingMonthlyCents: 1_230_164,
  hemAnnualCents: null,
  sharedCardLimitsCents: 1_000_000,
  sharedRentMonthlyCents: 0,
  annualGrossIncomeCents: 0,
  annualRatePercent: "6.5",
  termMonths: 360,
  startDate: START,
};

describe("serviceability — the higher-of living costs", () => {
  it("uses actual spending when it beats the HEM monthly", () => {
    // HEM 5,800,000 ÷ 12 = 483,333.33 → 483,333; spending 1,230,164 is higher.
    const result = serviceability({ ...base, hemAnnualCents: 5_800_000 });
    expect(result.hemMonthlyCents).toBe(483_333);
    expect(result.assessedLivingMonthlyCents).toBe(1_230_164);
    expect(result.livingCostSource).toBe("yours");
  });

  it("uses the HEM monthly when it beats actual spending", () => {
    // HEM 25,200,120 ÷ 12 = 2,100,010; spending 1,230,164 is lower.
    const result = serviceability({ ...base, hemAnnualCents: 25_200_120 });
    expect(result.hemMonthlyCents).toBe(2_100_010);
    expect(result.assessedLivingMonthlyCents).toBe(2_100_010);
    expect(result.livingCostSource).toBe("hem");
  });

  it("rounds the HEM monthly half-even, not `Math.round`", () => {
    // 5,800,020 ÷ 12 = 483,335.0 exactly — and a .5 tie goes to the even cent:
    //   5,800,026 ÷ 12 = 483,335.5 → 483,336 (even)
    //   5,800,014 ÷ 12 = 483,334.5 → 483,334 (even); Math.round would give 483,335.
    expect(serviceability({ ...base, hemAnnualCents: 5_800_026 }).hemMonthlyCents).toBe(483_336);
    expect(serviceability({ ...base, hemAnnualCents: 5_800_014 }).hemMonthlyCents).toBe(483_334);
  });

  it("is actual-only with no HEM set (hero never refuses for it)", () => {
    const result = serviceability(base);
    expect(result.hemMonthlyCents).toBeNull();
    expect(result.assessedLivingMonthlyCents).toBe(1_230_164);
    expect(result.livingCostSource).toBe("yours");
    expect(result.borrowCents).toBeGreaterThan(0);
  });

  it("takes a typed living-cost override over both sides", () => {
    const result = serviceability({
      ...base,
      hemAnnualCents: 25_200_120,
      livingExpensesMonthlyCents: 900_000,
    });
    expect(result.assessedLivingMonthlyCents).toBe(900_000);
    expect(result.livingCostSource).toBe("override");
  });
});

describe("serviceability — commitments and headroom", () => {
  it("counts 3.8 % of the card limits as the monthly commitment", () => {
    // 1,000,000 × 3.8 ÷ 100 = 38,000.
    const result = serviceability(base);
    expect(result.cardCommitmentMonthlyCents).toBe(38_000);
    // headroom = 1,527,500 − 1,230,164 − 38,000 − 0 = 259,336.
    expect(result.headroomMonthlyCents).toBe(259_336);
  });

  it("rounds a fractional commitment half-even", () => {
    // 101 × 3.8 ÷ 100 = 3.838 → 4.
    expect(serviceability({ ...base, sharedCardLimitsCents: 101 }).cardCommitmentMonthlyCents).toBe(
      4,
    );
    // 49 × 3.8 ÷ 100 = 1.862 → 2; 25 × 3.8 ÷ 100 = 0.95 → 1.
    expect(serviceability({ ...base, sharedCardLimitsCents: 49 }).cardCommitmentMonthlyCents).toBe(
      2,
    );
  });

  it("keeps a zero-limit or limit-free card out of the commitment", () => {
    expect(serviceability({ ...base, sharedCardLimitsCents: 0 }).cardCommitmentMonthlyCents).toBe(
      0,
    );
  });

  it("subtracts an owned property's extra commitments after the cards (story HB-7 entry 6)", () => {
    // An old loan repaying 162,500 a month: headroom = 259,336 − 162,500 = 96,836.
    const result = serviceability({ ...base, extraCommitmentMonthlyCents: 162_500 });
    expect(result.headroomMonthlyCents).toBe(96_836);
    expect(result.borrowCents).toBeLessThan(serviceability(base).borrowCents);
    // Zero and omitted are the bytes the pre-entry-6 callers already answer.
    expect(serviceability({ ...base, extraCommitmentMonthlyCents: 0 }).headroomMonthlyCents).toBe(
      259_336,
    );
    expect(
      serviceability({ ...base, extraCommitmentMonthlyCents: undefined }).headroomMonthlyCents,
    ).toBe(259_336);
    // Fractional or negative commitments are refused before a cent is computed.
    expect(() => serviceability({ ...base, extraCommitmentMonthlyCents: 1.5 })).toThrow(RangeError);
    expect(() => serviceability({ ...base, extraCommitmentMonthlyCents: -1 })).toThrow(RangeError);
  });

  it("holds shared rent at 0 so the rent percent changes no figure", () => {
    // Rent is 0 this entry: the excluded slice is 0 × (100 − 80) ÷ 100 = 0 either way.
    const at80 = serviceability({ ...base, rentIncludedPercent: "80" });
    const at50 = serviceability({ ...base, rentIncludedPercent: "50" });
    expect(at80.headroomMonthlyCents).toBe(259_336);
    expect(at50.headroomMonthlyCents).toBe(259_336);
    expect(at50.borrowCents).toBe(at80.borrowCents);
  });

  it("borrows nothing once the headroom is not positive", () => {
    // Living override 1,600,000 > take-home 1,527,500: headroom −110,500.
    const result = serviceability({ ...base, livingExpensesMonthlyCents: 1_600_000 });
    expect(result.headroomMonthlyCents).toBe(-110_500);
    expect(result.serviceableBorrowCents).toBe(0);
    expect(result.borrowCents).toBe(0);
    expect(result.livingCostSource).toBe("override");
  });
});

describe("serviceability — the assessment rate", () => {
  it("adds the buffer as decimal strings", () => {
    // "6.09" + "3" = "9.09", never a float rounding.
    const result = serviceability({ ...base, annualRatePercent: "6.09" });
    expect(result.assessmentRatePercent).toBe("9.09");
    expect(serviceability({ ...base, bufferPercentagePoints: "0" }).assessmentRatePercent).toBe(
      "6.5",
    );
    expect(
      serviceability({ ...base, annualRatePercent: "6.5", bufferPercentagePoints: "2.75" })
        .assessmentRatePercent,
    ).toBe("9.25");
  });
});

describe("serviceability — the serviceable walk (oracle)", () => {
  // headroom 259,336 at 9.5 % over 360 months from 2026-08-01. The walk answers the same
  // question as the simple hero at a harsher rate; the oracle is pinned once, then held by the
  // amortisation identity below: the borrow's first-month repayment equals the headroom and a
  // cent more does not.
  const result = serviceability(base);

  it("walks the serviceable borrow at the assessment rate", () => {
    expect(result.assessmentRatePercent).toBe("9.5");
    expect(result.serviceableBorrowCents).toBe(30_841_966);
  });

  it("repays exactly at the assessment rate and fails a cent higher", () => {
    // The oracle's boundary: the walk clears the principal within 360 months at the headroom
    // repayment, and a cent more principal does not — the binary search's invariant.
    const repays = (principal: number): boolean => {
      try {
        const { monthsToPayoff } = mortgageSchedule({
          principalCents: principal,
          annualRatePercent: "9.5",
          monthlyRepaymentCents: 259_336,
          startDate: START,
        });
        return monthsToPayoff <= 360;
      } catch {
        return false;
      }
    };
    expect(repays(result.serviceableBorrowCents)).toBe(true);
    expect(repays(result.serviceableBorrowCents + 1)).toBe(false);
  });
});

describe("serviceability — the DTI cap", () => {
  // 950,000 a fortnight → 24,700,000 a year; the walk at 9.5 % above gives 30,841,966.
  const withGross = { ...base, annualGrossIncomeCents: 24_700_000 };

  it("caps the hero at multiple × annual gross", () => {
    // 6 × 24,700,000 = 148,200,000 > 30,841,966 → no clamp. 2 × 24,700,000 = 49,400,000 — still
    // above; 1 × 24,700,000 = 24,700,000 < 30,841,966 → clamped.
    expect(serviceability(withGross).borrowCents).toBe(30_841_966);
    expect(serviceability(withGross).dtiCapped).toBe(false);
    expect(serviceability({ ...withGross, dtiMultiple: "1" }).borrowCents).toBe(24_700_000);
    expect(serviceability({ ...withGross, dtiMultiple: "1" }).dtiCapped).toBe(true);
    expect(serviceability({ ...withGross, dtiMultiple: "1" }).dtiCapCents).toBe(24_700_000);
  });

  it("raises the cap with the multiple and moves the hero off it", () => {
    const capped = serviceability({ ...withGross, dtiMultiple: "1" });
    const raised = serviceability({ ...withGross, dtiMultiple: "2" });
    expect(raised.borrowCents).toBe(30_841_966);
    expect(raised.borrowCents).toBeGreaterThan(capped.borrowCents);
  });

  it("has no cap and no ratio without gross income", () => {
    const result = serviceability(base);
    expect(result.dtiCapCents).toBeNull();
    expect(result.dtiCapped).toBe(false);
    expect(result.dtiRatioText).toBeNull();
  });

  it("reports the ratio to one decimal place, half-even", () => {
    // 24,700,000 ÷ 24,700,000 = exactly 1.0.
    expect(serviceability({ ...withGross, dtiMultiple: "1" }).dtiRatioText).toBe("1.0");
    // 30,841,966 ÷ 24,700,000 = 1.2487… → "1.2".
    expect(serviceability(withGross).dtiRatioText).toBe("1.2");
  });
});

describe("serviceability — defaults and validation", () => {
  it("omits everything and lands on the plan's defaults", () => {
    const result = serviceability(base);
    expect(result.bufferPercentagePoints).toBe(SERVICEABILITY_DEFAULTS.bufferPercentagePoints);
    expect(result.rentIncludedPercent).toBe(SERVICEABILITY_DEFAULTS.rentIncludedPercent);
    expect(result.cardRatePercentPerMonth).toBe(SERVICEABILITY_DEFAULTS.cardRatePercentPerMonth);
    expect(result.dtiMultiple).toBe(SERVICEABILITY_DEFAULTS.dtiMultiple);
  });

  it("refuses a float or garbage rate-like override", () => {
    expect(() => serviceability({ ...base, bufferPercentagePoints: "3.5.5" })).toThrow(RangeError);
    expect(() => serviceability({ ...base, dtiMultiple: "" })).toThrow(RangeError);
    // @ts-expect-error a number is not a decimal string.
    expect(() => serviceability({ ...base, cardRatePercentPerMonth: 3.8 })).toThrow(RangeError);
  });

  it("refuses a fractional living-cost override", () => {
    // Cents are integers — the runtime check, not a type error.
    expect(() => serviceability({ ...base, livingExpensesMonthlyCents: 100.5 })).toThrow(
      RangeError,
    );
  });
});
