// What-if scenarios on a loan (story 14.4): "What if I pay extra?" and "what if my offset
// held more?" answered from the corrected walk re-run from today. An answer, not a fact:
// like `proposeDrawdown` this is compute-only — one `ctx.uow.read`, zero writes, zero audit
// rows, nothing persisted. The extras answer and the offset answer each stand on their own
// against the same baseline and never combine into one scenario.
import { type MortgageRateChange, mortgageSchedule } from "@pangolin/domain";
import { Decimal } from "@pangolin/shared";
import { fyOf } from "@pangolin/shared/period";
import { type PlainDate, parseDate, Temporal } from "@pangolin/shared/temporal";
import { z } from "zod";
import type { UseCaseContext } from "../context.ts";
import { AppError, parseInput } from "../errors.ts";
import { dayInput, idInput } from "../inputs.ts";
import type { ReadRepos } from "../ports/unit-of-work.ts";
import { LOAN_TERMS_REQUIRED_MESSAGE } from "./loan-interest-entry.ts";
import {
  balanceOnOrBefore,
  buildSchedule,
  type LoanChartPoint,
  type LoanProjectionWithoutChart,
  walkMonthEnds,
} from "./loan-schedule.ts";

/** What one walk answers: the day the loan closes, its months, and the interest it runs. */
export interface LoanWhatIfRun {
  readonly payoffDate: string;
  readonly monthsToPayoff: number;
  readonly interestStillToPayCents: number;
}

/** The extras answer, over the baseline: plus the cap state and the chart's scenario line. */
export interface LoanWhatIfExtras extends LoanWhatIfRun {
  /** Whole months the scenario saves off the end; the baseline paid off later by this much. */
  readonly monthsSooner: number;
  readonly interestSavedCents: number;
  /** True when the inputs used more than the terms' yearly cap and were trimmed (Q1-A). */
  readonly capped: boolean;
  /** What the scenario spends of this financial year's cap, after any trim. */
  readonly usedThisFyCents: number;
  /** The contract's yearly cap; null when the terms record none, so no cap line applies. */
  readonly capCents: number | null;
  /** Month-end points (Q2-B): replace the chart's thin "With extras" line; rows stay here. */
  readonly points: readonly LoanChartPoint[];
}

/** The offset slider's answer, over the baseline; both may be negative — a smaller offset. */
export interface LoanWhatIfOffset extends LoanWhatIfRun {
  readonly monthsSooner: number;
  readonly interestSavedCents: number;
}

/** What `loans.loanWhatIf` returns for one visible loan. */
export interface LoanWhatIfAnswer {
  readonly accountId: string;
  /** The current projection from today: what a `{}` input echoes back. */
  readonly baseline: LoanWhatIfRun;
  /** The extras answer; null when nothing extra was typed. */
  readonly extras: LoanWhatIfExtras | null;
  /** The offset answer; null when no offset balance was typed. */
  readonly offset: LoanWhatIfOffset | null;
}

/** A plain non-negative integer of cents, as every what-if amount arrives. */
const centsInput = z.int().nonnegative();

export const loanWhatIfInput = z
  .object({
    accountId: idInput,
    /** Extra principal every month, cents; per month whatever the loan's cadence (AD-14 walk). */
    extraPerPeriodCents: centsInput.optional(),
    /** A one-off extra, cents; needs `oneOffDate` and is applied once, in its month. */
    oneOffCents: centsInput.optional(),
    /** `YYYY-MM-DD`, never before today. */
    oneOffDate: dayInput.optional(),
    /** The offset balance to assume, cents; only for a loan with a linked offset account. */
    offsetCents: centsInput.optional(),
  })
  .strict();
export type LoanWhatIfInput = z.input<typeof loanWhatIfInput>;

/** Half-even to the cent, the money rounding every figure here takes. */
function halfEvenCents(numerator: number, denominator: number): number {
  return new Decimal(numerator)
    .dividedBy(denominator)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/**
 * Re-run the corrected walk from today (the 14.3 with-extras template): the balance owed
 * today as principal, the first repayment a month out, and only the rate changes from then
 * on. `extraRepaymentCents` and `oneOffExtra` are the scenario's; the baseline passes none.
 */
function runFromToday(
  projection: LoanProjectionWithoutChart,
  today: PlainDate,
  offsetCents: number,
  extraRepaymentCents: number,
  oneOff: { effectiveFrom: PlainDate; cents: number } | undefined,
) {
  const startDate = today.add({ months: 1 });
  let annualRatePercent = projection.currentRate;
  const rateChanges: MortgageRateChange[] = [];
  for (const row of projection.rateChanges) {
    if (row.effectiveFrom >= startDate.toString()) {
      rateChanges.push({
        effectiveFrom: parseDate(row.effectiveFrom),
        annualRatePercent: row.rate,
      });
    } else {
      annualRatePercent = row.rate;
    }
  }
  // The walk's rows start next month; a one-off inside the month that is running lands on
  // the first row, the same month's payment the scenario makes.
  const oneOffExtra =
    oneOff === undefined
      ? undefined
      : {
          effectiveFrom:
            Temporal.PlainDate.compare(oneOff.effectiveFrom, startDate) < 0
              ? startDate
              : oneOff.effectiveFrom,
          cents: oneOff.cents,
        };
  try {
    return mortgageSchedule({
      principalCents: projection.stillOwedCents,
      annualRatePercent,
      monthlyRepaymentCents: projection.monthlyRepaymentCents,
      offsetCents,
      ...(extraRepaymentCents === 0 ? {} : { extraRepaymentCents }),
      ...(oneOffExtra === undefined ? {} : { oneOffExtra }),
      startDate,
      ...(rateChanges.length === 0 ? {} : { rateChanges }),
    });
  } catch (error) {
    // A scenario the projection cannot walk is the same data problem the GET guards.
    if (error instanceof RangeError) {
      throw new AppError("Validation", error.message);
    }
    throw error;
  }
}

function runView(run: {
  payoffDate: PlainDate;
  monthsToPayoff: number;
  totalInterestCents: number;
}): LoanWhatIfRun {
  return {
    payoffDate: run.payoffDate.toString(),
    monthsToPayoff: run.monthsToPayoff,
    interestStillToPayCents: run.totalInterestCents,
  };
}

/** `loans.loanWhatIf`: the baseline echo, plus extras and offset answers, all computed. */
export function loanWhatIf(ctx: UseCaseContext, input: LoanWhatIfInput): LoanWhatIfAnswer {
  const parsed = parseInput(loanWhatIfInput, input);
  return ctx.uow.read((repos) => answer(ctx, repos, parsed, ctx.clock.today()));
}

function answer(
  ctx: UseCaseContext,
  repos: ReadRepos,
  input: z.output<typeof loanWhatIfInput>,
  today: PlainDate,
): LoanWhatIfAnswer {
  // The GET's guard exactly: invisible and non-loan are NotFound; a loan without its terms
  // gets the same refusal the 14.2 writes give. Story 14.11: the chart's lines are never
  // built here — every debounced keystroke re-answers figures, and no line of it.
  const { accountId, schedule } = buildSchedule(ctx, repos, input.accountId, today, {
    chart: false,
  });
  if (schedule === null) {
    throw new AppError("Validation", LOAN_TERMS_REQUIRED_MESSAGE);
  }
  const terms = schedule.terms;

  const oneOffCents = input.oneOffCents ?? 0;
  if (oneOffCents > 0) {
    if (input.oneOffDate === undefined) {
      throw new AppError("Validation", "A one-off extra needs the date it is paid on");
    }
    if (input.oneOffDate < today.toString()) {
      throw new AppError("Validation", `A one-off extra cannot be dated before ${today}`);
    }
  }
  const oneOffDate = input.oneOffDate;
  if (input.offsetCents !== undefined && terms.offsetAccountId === null) {
    throw new AppError("Validation", "This loan has no offset account");
  }

  // A paid-off loan has no forward walk: the echo is the payoff fact, and scenarios are off.
  if (schedule.stillOwedCents === 0) {
    return {
      accountId,
      baseline: {
        payoffDate: schedule.payoffDate,
        monthsToPayoff: 0,
        interestStillToPayCents: schedule.interestStillToPayCents,
      },
      extras: null,
      offset: null,
    };
  }

  const baselineRun = runFromToday(schedule, today, schedule.offsetCents, 0, undefined);
  const baseline = runView(baselineRun);

  // Extras answer: the cap rule (Q1-A) first, then the walk with the trimmed figures. The
  // current offset carries; the typed offset never joins in here.
  const monthly = input.extraPerPeriodCents ?? 0;
  let extras: LoanWhatIfExtras | null = null;
  if (monthly > 0 || oneOffCents > 0) {
    const fy = fyOf(today);
    const monthsLeftInFy = (fy.end.year - today.year) * 12 + (fy.end.month - today.month);
    const oneOffThisFy =
      oneOffCents > 0 && oneOffDate !== undefined && fyOf(parseDate(oneOffDate)).label === fy.label;
    const capCents = terms.yearlyExtraCapCents;
    let used = monthly * monthsLeftInFy + (oneOffThisFy ? oneOffCents : 0);
    let effectiveMonthly = monthly;
    const capped = capCents !== null && used > capCents;
    if (capped && capCents !== null) {
      // The one-off keeps its place; the monthly falls to what is left of the cap (Q1-A).
      const leftForMonthly = Math.max(0, capCents - (oneOffThisFy ? oneOffCents : 0));
      effectiveMonthly = halfEvenCents(leftForMonthly, monthsLeftInFy);
      used = effectiveMonthly * monthsLeftInFy + (oneOffThisFy ? oneOffCents : 0);
    }
    const extrasRun = runFromToday(
      schedule,
      today,
      schedule.offsetCents,
      effectiveMonthly,
      oneOffCents > 0 && oneOffDate !== undefined
        ? { effectiveFrom: parseDate(oneOffDate), cents: oneOffCents }
        : undefined,
    );
    const points = walkMonthEnds(
      (day) => balanceOnOrBefore(extrasRun.rows, day, schedule.stillOwedCents),
      today,
      extrasRun.payoffDate,
    );
    extras = {
      ...runView(extrasRun),
      monthsSooner: baseline.monthsToPayoff - extrasRun.monthsToPayoff,
      interestSavedCents: baseline.interestStillToPayCents - extrasRun.totalInterestCents,
      capped,
      usedThisFyCents: used,
      capCents,
      points,
    };
  }

  // Offset answer: the same walk with the typed balance instead of today's, extras aside.
  let offsetAnswer: LoanWhatIfOffset | null = null;
  if (input.offsetCents !== undefined) {
    const offsetRun = runFromToday(schedule, today, input.offsetCents, 0, undefined);
    offsetAnswer = {
      ...runView(offsetRun),
      monthsSooner: baseline.monthsToPayoff - offsetRun.monthsToPayoff,
      interestSavedCents: baseline.interestStillToPayCents - offsetRun.totalInterestCents,
    };
  }

  return { accountId, baseline, extras, offset: offsetAnswer };
}
