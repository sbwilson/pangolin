// Lender-style serviceability (story 15.3, home-buying.md §Two calculators "true financing"):
// take-home minus assessed living costs (the higher of actual spending and the HEM monthly) minus
// commitments (a percent a month of the shared card limits), tested at the assessment rate (the
// scenario rate plus a buffer in percentage points) through the same `borrowingPower` walk as the
// simple hero, then capped at a debt-to-income multiple of annual gross income. Money is integer
// cents, rates and multiples are decimal strings (AD-13), and every division rounds once,
// half-even — no `Math.round` anywhere near the HEM monthly. Compute-only: nothing here persists.
import { Decimal } from "@pangolin/shared";
import type { PlainDate } from "@pangolin/shared/temporal";
import { borrowingPower } from "./borrowing-power.ts";

/** Private decimal context: the same one `shared/money.ts` rounds money in. */
const PlannerDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

/** Replicates the private `DECIMAL_STRING_RE` in `shared/money.ts`: plain decimal strings only. */
const DECIMAL_STRING_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** The plan's assumptions table (home-buying.md §Two calculators): what an omitted chip means. */
export const SERVICEABILITY_DEFAULTS = {
  bufferPercentagePoints: "3",
  rentIncludedPercent: "80",
  cardRatePercentPerMonth: "3.8",
  dtiMultiple: "6",
} as const;

/** A plain non-negative decimal string (AD-13, never a float). */
function requireDecimalString(where: string, name: string, value: string): string {
  if (
    typeof value !== "string" ||
    !DECIMAL_STRING_RE.test(value) ||
    new PlannerDecimal(value).isNegative() ||
    !new PlannerDecimal(value).isFinite()
  ) {
    throw new RangeError(
      `${where}: ${name} is not a non-negative decimal string: ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/** Which figure the assessed living cost ended up being, for the chip's wording. */
export type LivingCostSource = "yours" | "hem" | "override";

export interface ServiceabilityInput {
  /** Shared take-home, monthly cents. */
  readonly takeHomeMonthlyCents: number;
  /** Usual spending as measured (or typed), monthly cents — one side of the higher-of. */
  readonly usualSpendingMonthlyCents: number;
  /** The current FY's `hem` row, annual cents; null means unset — actual-only living costs. */
  readonly hemAnnualCents: number | null;
  /** Σ `creditLimitCents` over the shared-visible accounts. */
  readonly sharedCardLimitsCents: number;
  /** Shared rental income, monthly cents — the picked properties' share-scaled rent
   *  (story HB-7 entry 6); 0 when no equity choice names a rented property. */
  readonly sharedRentMonthlyCents: number;
  /**
   * Extra monthly commitments a lender counts beside the cards — the owned property's own loan
   * repayment while its equity is picked (story HB-7 entry 6). Omitted means 0: every pre-entry-6
   * caller answers byte-identical.
   */
  readonly extraCommitmentMonthlyCents?: number | undefined;
  /** Σ shared anchors' `expectedGrossCents` annualised (fortnightly ×26, monthly ×12). */
  readonly annualGrossIncomeCents: number;
  readonly annualRatePercent: string;
  readonly termMonths: number;
  readonly startDate: PlainDate;
  /** Assessment buffer in percentage points; omitted means `SERVICEABILITY_DEFAULTS`. */
  readonly bufferPercentagePoints?: string | undefined;
  /** A $/month override of the assessed living cost; omitted means the computed higher-of. */
  readonly livingExpensesMonthlyCents?: number | undefined;
  readonly rentIncludedPercent?: string | undefined;
  readonly cardRatePercentPerMonth?: string | undefined;
  readonly dtiMultiple?: string | undefined;
}

export interface ServiceabilityResult {
  /** The assumptions as applied — the effective chip values, defaults included. */
  readonly bufferPercentagePoints: string;
  readonly rentIncludedPercent: string;
  readonly cardRatePercentPerMonth: string;
  readonly dtiMultiple: string;
  /** Scenario rate plus buffer, as one decimal string ("6.5" + "3" → "9.5"). */
  readonly assessmentRatePercent: string;
  /** HEM annual ÷ 12, half-even; null beside an unset `hemAnnualCents`. */
  readonly hemMonthlyCents: number | null;
  readonly assessedLivingMonthlyCents: number;
  readonly livingCostSource: LivingCostSource;
  /** Card rate % × shared card limits, monthly cents. */
  readonly cardCommitmentMonthlyCents: number;
  /** Take-home − assessed living − commitment − extra commitment − rent × (1 − rentPct); ≤ 0 borrows nothing. */
  readonly headroomMonthlyCents: number;
  /** `borrowingPower` at the assessment rate, before the cap. */
  readonly serviceableBorrowCents: number;
  /** Multiple × annual gross; null when no gross income annualises (then nothing caps). */
  readonly dtiCapCents: number | null;
  readonly dtiCapped: boolean;
  /** The hero figure: min(serviceable, cap). */
  readonly borrowCents: number;
  /** Final borrow ÷ annual gross, 1 dp half-even ("5.1"); null beside a null cap. */
  readonly dtiRatioText: string | null;
}

/**
 * The pure lender rule. Assessed living is the higher of usual spending and the HEM monthly,
 * unless overridden; the monthly commitment is the card rate percent of the shared card limits;
 * the excluded slice of shared rent rides at (100 − rentPct) percent; the
 * headroom borrows through the `borrowingPower` walk at the assessment rate; and the DTI cap
 * trims the answer to `multiple × annual gross` when there is gross income to compare against.
 */
export function serviceability(input: ServiceabilityInput): ServiceabilityResult {
  const bufferPercentagePoints =
    input.bufferPercentagePoints ?? SERVICEABILITY_DEFAULTS.bufferPercentagePoints;
  const rentIncludedPercent =
    input.rentIncludedPercent ?? SERVICEABILITY_DEFAULTS.rentIncludedPercent;
  const cardRatePercentPerMonth =
    input.cardRatePercentPerMonth ?? SERVICEABILITY_DEFAULTS.cardRatePercentPerMonth;
  const dtiMultiple = input.dtiMultiple ?? SERVICEABILITY_DEFAULTS.dtiMultiple;
  const where = "serviceability";
  requireDecimalString(where, "bufferPercentagePoints", bufferPercentagePoints);
  requireDecimalString(where, "rentIncludedPercent", rentIncludedPercent);
  requireDecimalString(where, "cardRatePercentPerMonth", cardRatePercentPerMonth);
  requireDecimalString(where, "dtiMultiple", dtiMultiple);
  if (
    input.livingExpensesMonthlyCents !== undefined &&
    !Number.isSafeInteger(input.livingExpensesMonthlyCents)
  ) {
    throw new RangeError(
      `${where}: livingExpensesMonthlyCents must be a whole number of cents, got ${input.livingExpensesMonthlyCents}`,
    );
  }

  // Decimal string addition, never float: "6.09" + "3" is exactly "9.09".
  const assessmentRatePercent = new PlannerDecimal(input.annualRatePercent)
    .plus(bufferPercentagePoints)
    .toString();

  // The HEM monthly is annual ÷ 12 rounded once, half-even — a .5 tie goes to even, so it is
  // never `Math.round` (contrast the properties view's weekly-rent fold).
  const hemMonthlyCents =
    input.hemAnnualCents === null
      ? null
      : PlannerDecimal(input.hemAnnualCents)
          .dividedBy(12)
          .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
          .toNumber();

  let assessedLivingMonthlyCents: number;
  let livingCostSource: LivingCostSource;
  if (input.livingExpensesMonthlyCents !== undefined) {
    assessedLivingMonthlyCents = input.livingExpensesMonthlyCents;
    livingCostSource = "override";
  } else if (hemMonthlyCents !== null && hemMonthlyCents > input.usualSpendingMonthlyCents) {
    assessedLivingMonthlyCents = hemMonthlyCents;
    livingCostSource = "hem";
  } else {
    assessedLivingMonthlyCents = input.usualSpendingMonthlyCents;
    livingCostSource = "yours";
  }

  const cardCommitmentMonthlyCents = PlannerDecimal(input.sharedCardLimitsCents)
    .times(cardRatePercentPerMonth)
    .dividedBy(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();

  // The slice of shared rent the lenders do not count: the (100 − rentPct) remainder of the
  // equity picks' share-scaled rent (story HB-7 entry 6), 0 when nothing is picked.
  const rentExcludedMonthlyCents = PlannerDecimal(input.sharedRentMonthlyCents)
    .times(new PlannerDecimal(100).minus(rentIncludedPercent))
    .dividedBy(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();

  // Extra commitments a lender counts beside the cards (story HB-7 entry 6): the owned loan's
  // repayment while its equity is picked. Absent means 0 — every pre-entry-6 byte survives.
  const extraCommitmentMonthlyCents = input.extraCommitmentMonthlyCents ?? 0;
  if (!Number.isSafeInteger(extraCommitmentMonthlyCents) || extraCommitmentMonthlyCents < 0) {
    throw new RangeError(
      `${where}: extraCommitmentMonthlyCents must be a non-negative whole number of cents, got ${input.extraCommitmentMonthlyCents}`,
    );
  }

  const headroomMonthlyCents =
    input.takeHomeMonthlyCents -
    assessedLivingMonthlyCents -
    cardCommitmentMonthlyCents -
    extraCommitmentMonthlyCents -
    rentExcludedMonthlyCents;

  const serviceableBorrowCents = borrowingPower({
    headroomMonthlyCents,
    annualRatePercent: assessmentRatePercent,
    termMonths: input.termMonths,
    startDate: input.startDate,
  }).borrowCents;

  // Without a gross income to annualise (no shared anchor, or one that names no gross) there is
  // nothing to multiply: no cap, and no ratio to show. A typed take-home alone never caps.
  const hasGross = input.annualGrossIncomeCents > 0;
  const dtiCapCents = hasGross
    ? PlannerDecimal(dtiMultiple)
        .times(input.annualGrossIncomeCents)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
        .toNumber()
    : null;
  const dtiCapped = dtiCapCents !== null && dtiCapCents < serviceableBorrowCents;
  const borrowCents =
    dtiCapCents === null ? serviceableBorrowCents : Math.min(serviceableBorrowCents, dtiCapCents);
  const dtiRatioText = hasGross
    ? PlannerDecimal(borrowCents)
        .dividedBy(input.annualGrossIncomeCents)
        .toFixed(1, Decimal.ROUND_HALF_EVEN)
    : null;

  return {
    bufferPercentagePoints,
    rentIncludedPercent,
    cardRatePercentPerMonth,
    dtiMultiple,
    assessmentRatePercent,
    hemMonthlyCents,
    assessedLivingMonthlyCents,
    livingCostSource,
    cardCommitmentMonthlyCents,
    headroomMonthlyCents,
    serviceableBorrowCents,
    dtiCapCents,
    dtiCapped,
    borrowCents,
    dtiRatioText,
  };
}
