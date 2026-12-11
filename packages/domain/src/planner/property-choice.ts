// Owned-property choices (story HB-7 entry 6, home-buying.md §"Use the equity or sell"): the
// pure money behind the "Properties you already own" card. Every figure is integer cents and
// every rate a decimal string (AD-13); each division rounds once, half-even, in the same
// precision-40 context the planner's other rules use. Compute-only: nothing here persists.
import { Decimal } from "@pangolin/shared";

/** Private decimal context: the same one `serviceability` and `shared/money.ts` fold money in. */
const PlannerDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

/** A plain non-negative integer of cents, the guard idiom `serviceability` uses. */
function requireCents(where: string, name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${where}: ${name} must be a whole number of cents, got ${value}`);
  }
  return value;
}

/** A plain non-negative decimal string (AD-13, never a float), the serviceability test. */
function requireDecimalString(where: string, name: string, value: string): string {
  if (
    typeof value !== "string" ||
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ||
    new PlannerDecimal(value).isNegative() ||
    !new PlannerDecimal(value).isFinite()
  ) {
    throw new RangeError(
      `${where}: ${name} is not a non-negative decimal string: ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/**
 * The declared weekly rent as a monthly figure: × 52 ÷ 12, half-even (the property row is the
 * basis — spec §Inputs reads rent off the row, not off rent transactions).
 */
export function monthlyRentCents(weeklyRentCents: number): number {
  requireCents("monthlyRentCents", "weeklyRentCents", weeklyRentCents);
  return PlannerDecimal(weeklyRentCents)
    .times(52)
    .dividedBy(12)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/** A loan's per-period repayment normalised to the month: weekly ×52÷12, fortnightly ×26÷12,
 *  monthly ×1 — one division, half-even. */
export function monthlyRepaymentCents(
  repaymentCents: number,
  cadence: "weekly" | "fortnightly" | "monthly",
): number {
  requireCents("monthlyRepaymentCents", "repaymentCents", repaymentCents);
  if (cadence === "monthly") return repaymentCents;
  return PlannerDecimal(repaymentCents)
    .times(cadence === "weekly" ? 52 : 26)
    .dividedBy(12)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/** The flat 2.5% selling-cost estimate deducted before the CGT figure (mockup caption). */
export function sellingCostsCents(valueCents: number): number {
  requireCents("sellingCostsCents", "valueCents", valueCents);
  return PlannerDecimal(valueCents)
    .times("2.5")
    .dividedBy(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/**
 * The CGT estimate on selling (estimate, not tax advice): the gain over the cost base *after*
 * the 2.5% selling costs — `max(0, value − sellingCosts − costBase)` — halved when the property
 * has been held more than 12 months (the caller answers that flag from the calendar), times the
 * current FY's `cgt_estimate_rate` percent. A `kind = "home"` main residence answers 0 — the
 * estimate pretends the CGT discount the household would claim anyway.
 */
export function capitalGainTaxCents(input: {
  /** The property's valuation, positive cents. */
  readonly valueCents: number;
  /** `purchasePriceCents + costBaseAdjustmentsCents`, positive cents. */
  readonly costBaseCents: number;
  /** `asOf` strictly after `purchasedOn` + 1 year; false when either date is missing. */
  readonly heldOver12Months: boolean;
  /** The current FY's `cgt_estimate_rate` percent, e.g. "39"; "0" when unset. */
  readonly ratePercent: string;
  readonly kind: "investment" | "home";
}): number {
  const where = "capitalGainTaxCents";
  requireCents(where, "valueCents", input.valueCents);
  requireCents(where, "costBaseCents", input.costBaseCents);
  requireDecimalString(where, "ratePercent", input.ratePercent);
  if (input.kind === "home") return 0;
  const gainCents = Math.max(
    0,
    input.valueCents - sellingCostsCents(input.valueCents) - input.costBaseCents,
  );
  const taxableCents = input.heldOver12Months
    ? PlannerDecimal(gainCents).dividedBy(2).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber()
    : gainCents;
  return PlannerDecimal(taxableCents)
    .times(input.ratePercent)
    .dividedBy(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/**
 * Usable equity for the deposit: `max(0, value × 80% − loan)` — an underwater property never
 * shrinks the deposit (the frozen clamp). The 80% is the lender's borrowing ceiling, the same
 * figure the hero's walk implies; the rent chip percent is a different thing and never moves it.
 */
export function usableEquityCents(valueCents: number, loanBalanceCents: number): number {
  const where = "usableEquityCents";
  requireCents(where, "valueCents", valueCents);
  requireCents(where, "loanBalanceCents", loanBalanceCents);
  const eightyCents = PlannerDecimal(valueCents)
    .times(80)
    .dividedBy(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
  return Math.max(0, eightyCents - loanBalanceCents);
}

/**
 * Sale proceeds for the deposit: `max(0, value − sellingCosts − loan − CGT)` — the mirror of
 * `usableEquityCents` with the selling costs and the CGT estimate taken off too; the same clamp
 * means a deeply-underwater sale adds nothing rather than subtracting.
 */
export function saleProceedsCents(input: {
  readonly valueCents: number;
  readonly loanBalanceCents: number;
  /** The CGT estimate; the 2.5% selling costs are computed here, not passed in. */
  readonly cgtCents: number;
}): number {
  const where = "saleProceedsCents";
  requireCents(where, "valueCents", input.valueCents);
  requireCents(where, "loanBalanceCents", input.loanBalanceCents);
  requireCents(where, "cgtCents", input.cgtCents);
  return Math.max(
    0,
    input.valueCents -
      sellingCostsCents(input.valueCents) -
      input.loanBalanceCents -
      input.cgtCents,
  );
}

/** Scale a whole-property figure by an ownership share in basis points, half-even. */
export function scaleByShare(cents: number, shareBp: number): number {
  const where = "scaleByShare";
  requireCents(where, "cents", cents);
  requireCents(where, "shareBp", shareBp);
  return PlannerDecimal(cents)
    .times(shareBp)
    .dividedBy(10_000)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}
