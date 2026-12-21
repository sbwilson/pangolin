// Simple borrowing power (story 15.1, home-buying.md §Two calculators "Simple"): the largest
// amount whose repayment is the household's monthly headroom and which `mortgageSchedule` still
// repays within the term. `mortgageSchedule` is the payoff oracle — the answer is whatever the
// same walk the loan detail shows agrees with, so the planner can never disagree with it. No
// Serviceability rules, the HEM and the stress tests live beside this walk (stories 15.3 and
// HB-6), never inside it. Money is integer cents, rates are decimal strings (AD-13), and every
// division rounds once, half-even.
import { Decimal } from "@pangolin/shared";
import type { PlainDate } from "@pangolin/shared/temporal";
import { mortgageSchedule } from "../amortise/mortgage-schedule.ts";

/** Private decimal context: the same one `shared/money.ts` rounds money in. */
const PlannerDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

/** Replicates the private `DECIMAL_STRING_RE` in `shared/money.ts`: plain decimal strings only. */
const DECIMAL_STRING_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** A rate the walk can take: a plain non-negative decimal-string percent (AD-13). */
function requireRate(where: string, value: string): string {
  if (typeof value !== "string" || !DECIMAL_STRING_RE.test(value)) {
    throw new RangeError(
      `${where}: annualRatePercent is not a decimal string: ${JSON.stringify(value)}`,
    );
  }
  if (new PlannerDecimal(value).isNegative() || !new PlannerDecimal(value).isFinite()) {
    throw new RangeError(`${where}: annualRatePercent must be non-negative, got ${value}`);
  }
  return value;
}

/**
 * A fortnightly amount from a monthly one: monthly × 12 ÷ 26, rounded once, half-even. The
 * planner's only cadence conversion (HB's "fortnightly amounts" rule).
 */
export function monthlyToFortnightlyCents(monthlyCents: number): number {
  return PlannerDecimal(monthlyCents)
    .times(12)
    .dividedBy(26)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/** A monthly amount from a fortnightly one: fortnightly × 26 ÷ 12, rounded once, half-even. */
export function fortnightlyToMonthlyCents(fortnightlyCents: number): number {
  return PlannerDecimal(fortnightlyCents)
    .times(26)
    .dividedBy(12)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/**
 * Does the loan amortise within `termMonths`? A `RangeError` from the walk means it does not:
 * either the first month's interest reaches the repayment (the balance would never fall) or the
 * term runs past the walk's 1 200-month guard. Anything else is a real bug and rethrows.
 */
function paysOffWithin(
  principalCents: number,
  annualRatePercent: string,
  monthlyRepaymentCents: number,
  termMonths: number,
  startDate: PlainDate,
): boolean {
  if (principalCents <= 0) return true;
  try {
    const { monthsToPayoff } = mortgageSchedule({
      principalCents,
      annualRatePercent,
      monthlyRepaymentCents,
      startDate,
    });
    return monthsToPayoff <= termMonths;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/**
 * The largest principal (in cents) that `repaymentCents` a month repays within `termMonths` at
 * `annualRatePercent`. Binary search on cents over `[0, repaymentCents × 400]` — 3⅓ years of
 * repayments, past where any real term reaches — and the walk decides each step. A repayment of
 * 0 or less borrows nothing; nothing here throws for a household with no headroom.
 */
export function borrowingPower(input: {
  readonly headroomMonthlyCents: number;
  readonly annualRatePercent: string;
  readonly termMonths: number;
  readonly startDate: PlainDate;
}): { readonly borrowCents: number } {
  const { annualRatePercent, termMonths, startDate } = input;
  requireRate("borrowingPower", annualRatePercent);
  const repaymentCents = Math.trunc(input.headroomMonthlyCents);
  if (repaymentCents <= 0) return { borrowCents: 0 };
  if (!Number.isSafeInteger(termMonths) || termMonths < 1) {
    throw new RangeError(`borrowingPower: termMonths must be a positive whole month count`);
  }

  const ceiling = repaymentCents * 400;
  if (paysOffWithin(ceiling, annualRatePercent, repaymentCents, termMonths, startDate)) {
    // Not a real household: even 3⅓ years of the repayment cannot outrun the term. Hand back
    // the top of the window rather than a figure it cannot justify.
    return { borrowCents: ceiling };
  }
  let feasible = 0;
  let infeasible = ceiling;
  while (feasible + 1 < infeasible) {
    const middle = feasible + Math.trunc((infeasible - feasible) / 2);
    if (paysOffWithin(middle, annualRatePercent, repaymentCents, termMonths, startDate)) {
      feasible = middle;
    } else {
      infeasible = middle;
    }
  }
  return { borrowCents: feasible };
}

/**
 * The smallest monthly repayment (in cents) that clears `amountCents` within `termMonths` at
 * `annualRatePercent` — the repayment calculator's answer. Same oracle, searched from below:
 * a repayment of 0 never repays, and doubling from the amount itself always finds one that does.
 */
export function repaymentFor(input: {
  readonly amountCents: number;
  readonly annualRatePercent: string;
  readonly termMonths: number;
  readonly startDate: PlainDate;
}): { readonly repaymentMonthlyCents: number } {
  const { amountCents, annualRatePercent, termMonths, startDate } = input;
  requireRate("repaymentFor", annualRatePercent);
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new RangeError("repaymentFor: amountCents must be a non-negative whole number of cents");
  }
  if (amountCents === 0) return { repaymentMonthlyCents: 0 };
  if (!Number.isSafeInteger(termMonths) || termMonths < 1) {
    throw new RangeError(`repaymentFor: termMonths must be a positive whole month count`);
  }

  let feasible = amountCents;
  // Doubling is unreachable in practice — repaying the principal itself clears any sane rate —
  // but the search must terminate even for a rate that eats the balance each month.
  while (!paysOffWithin(amountCents, annualRatePercent, feasible, termMonths, startDate)) {
    if (feasible > amountCents * 12) {
      throw new RangeError(
        `repaymentFor: no repayment within reach amortises ${amountCents} cents at ${annualRatePercent}%`,
      );
    }
    feasible *= 2;
  }
  let infeasible = 0;
  while (infeasible + 1 < feasible) {
    const middle = infeasible + Math.trunc((feasible - infeasible) / 2);
    if (paysOffWithin(amountCents, annualRatePercent, middle, termMonths, startDate)) {
      feasible = middle;
    } else {
      infeasible = middle;
    }
  }
  return { repaymentMonthlyCents: feasible };
}
