// The loan schedule read model (story 14.1): one visible `home_loan`'s terms and rate series
// amortised into a projection, plus the money facts the loan detail page shows. A read: it
// joins nothing outside the account's own rows and answers NotFound through findVisible (AD-3).
// The cadence-to-monthly conversion (× 26 ÷ 12, × 52 ÷ 12) lives here in the app layer — the
// domain projection stays monthly-only.

import {
  type MortgageRateChange,
  type MortgageScheduleRow,
  mortgageSchedule,
} from "@pangolin/domain";
import { Decimal, type Id } from "@pangolin/shared";
import { type PlainDate, parseDate, Temporal } from "@pangolin/shared/temporal";
import type { UseCaseContext } from "../context.ts";
import { AppError } from "../errors.ts";
import type { LoanTermsRow, ReadRepos, RepaymentCadence } from "../ports/unit-of-work.ts";

/** The loan's projected figures, present only when its terms and starting rate are recorded. */
export interface LoanProjection {
  readonly terms: LoanTermsRow;
  /** The rate series, oldest first; the first row is the starting rate. */
  readonly rateChanges: readonly {
    readonly effectiveFrom: string;
    readonly rate: string;
  }[];
  /** The nominal rate in force today, the last change on or before today. */
  readonly currentRate: string;
  /** The monthly-equivalent repayment in cents the projection runs on (14.4 may net extras). */
  readonly monthlyRepaymentCents: number;
  /** The full estimated schedule, month by month from `startOn`. */
  readonly rows: readonly MortgageScheduleRow[];
  readonly totalInterestCents: number;
  readonly monthsToPayoff: number;
  /** `YYYY-MM-DD`, the last scheduled row's date. */
  readonly payoffDate: string;
  /** Balance today: the last scheduled row on or before today (borrowed before the first). */
  readonly stillOwedCents: number;
  /** Whole percent of the borrowed amount repaid by today, 0–100. */
  readonly repaidPercent: number;
  /** Interest the schedule still has to run: rows dated after today, under the in-force rates. */
  readonly interestStillToPayCents: number;
  /** `YYYY-MM-DD`, the next due date strictly after today for the loan's cadence. */
  readonly nextDueDate: string;
  /** Sum of entered interest figures; null until any are entered (14.2). */
  readonly interestPaidCents: number | null;
}

/**
 * What one loan's schedule read returns. A visible `home_loan` whose terms or starting rate
 * are not recorded yet carries no `schedule`: that is not an error — the view offers to add
 * them. A non-loan or an account the viewer cannot see is `NotFound` instead.
 */
export interface LoanSchedule {
  readonly accountId: Id<"Account">;
  readonly accountName: string;
  readonly schedule: LoanProjection | null;
}

/** The number of repayments a cadence makes in a year. */
const PER_PERIODS_PER_YEAR: Record<RepaymentCadence, number> = {
  weekly: 52,
  fortnightly: 26,
  monthly: 12,
};

/** The monthly-equivalent repayment for a cadence, half-even to the cent. */
export function monthlyEquivalentCents(cadence: RepaymentCadence, perPeriodCents: number): number {
  if (cadence === "monthly") return perPeriodCents;
  return new Decimal(perPeriodCents)
    .times(PER_PERIODS_PER_YEAR[cadence])
    .dividedBy(12)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

/**
 * The next repayment date: `startOn` stepped by the cadence (weekly +7d, fortnightly +14d,
 * monthly +1 calendar month) until strictly after `today`. Each candidate is added from
 * `startOn`, not the previous one, so a 31st start date does not drift through short months.
 */
export function nextDueDateAfter(
  cadence: RepaymentCadence,
  startOn: PlainDate,
  today: PlainDate,
): PlainDate {
  let step = 0;
  let due = startOn;
  while (Temporal.PlainDate.compare(due, today) <= 0) {
    step += 1;
    due =
      cadence === "weekly"
        ? startOn.add({ days: 7 * step })
        : cadence === "fortnightly"
          ? startOn.add({ days: 14 * step })
          : startOn.add({ months: step });
  }
  return due;
}

/** `loans.getLoanSchedule`: a visible loan's terms amortised, or a terms-absent result. */
export function getLoanSchedule(ctx: UseCaseContext, accountId: string): LoanSchedule {
  return ctx.uow.read((repos) => buildSchedule(ctx, repos, accountId, ctx.clock.today()));
}

function buildSchedule(
  ctx: UseCaseContext,
  repos: ReadRepos,
  accountId: string,
  today: PlainDate,
): LoanSchedule {
  const account = repos.accounts.findVisible(ctx.viewer, accountId as Id<"Account">);
  if (account === undefined) throw new AppError("NotFound", "Account not found");
  if (account.type !== "home_loan") {
    throw new AppError("NotFound", "This account is not a loan");
  }
  const terms = repos.loans.findTerms(account.id);
  const rateRows = repos.loans.listRateChanges(account.id);
  // A loan whose terms — or the first rate row — are not recorded yet is offered the chance
  // to add them, not figures, and not an error.
  if (terms === undefined || rateRows.length === 0) {
    return { accountId: account.id, accountName: account.name, schedule: null };
  }
  // The starting rate is the earliest row; the domain takes the series as-is and uses
  // `annualRatePercent` as the value before the first change, which never happens when the
  // series starts at `startOn`.
  const startDate = parseDate(terms.startOn);
  const rateChanges: MortgageRateChange[] = rateRows.map((row) => ({
    effectiveFrom: parseDate(row.effectiveFrom),
    annualRatePercent: row.rate,
  }));
  const monthlyRepaymentCents = monthlyEquivalentCents(
    terms.repaymentCadence,
    terms.repaymentCents,
  );

  let schedule: ReturnType<typeof mortgageSchedule>;
  try {
    schedule = mortgageSchedule({
      principalCents: terms.borrowedCents,
      annualRatePercent: rateRows[0]!.rate,
      monthlyRepaymentCents,
      // Offsets are netted from story 14.4; the terms' link is carried but not applied yet.
      offsetCents: 0,
      startDate,
      rateChanges,
    });
  } catch (error) {
    // A stored loan the projection cannot walk (repayment below the first month's interest, a
    // series out of order) is a data problem to fix, not a server fault.
    if (error instanceof RangeError) {
      throw new AppError("Validation", error.message);
    }
    throw error;
  }

  const entries = repos.loans.listInterestEntries(account.id);
  const interestPaidCents =
    entries.length === 0 ? null : entries.reduce((sum, e) => sum + e.interestCents, 0);

  // Still owed: the last scheduled row on or before today; the borrowed amount before month 1.
  let stillOwedCents = terms.borrowedCents;
  for (const row of schedule.rows) {
    if (Temporal.PlainDate.compare(row.date, today) > 0) break;
    stillOwedCents = row.closingCents;
  }
  const repaidPercent = Math.min(
    100,
    Math.max(0, Math.round(((terms.borrowedCents - stillOwedCents) / terms.borrowedCents) * 100)),
  );
  // Interest still to pay: the rows the schedule has not reached yet.
  const interestStillToPayCents = schedule.rows
    .filter((row) => Temporal.PlainDate.compare(row.date, today) > 0)
    .reduce((sum, row) => sum + row.interestCents, 0);
  const lastRow = schedule.rows.at(-1)!;
  // The rate in force today: the last change effective on or before today (never earlier than
  // the first, which starts the loan).
  let currentRate = rateRows[0]!.rate;
  for (const row of rateRows) {
    if (row.effectiveFrom > today.toString()) break;
    currentRate = row.rate;
  }

  return {
    accountId: account.id,
    accountName: account.name,
    schedule: {
      terms,
      rateChanges: rateRows.map((row) => ({ effectiveFrom: row.effectiveFrom, rate: row.rate })),
      currentRate,
      monthlyRepaymentCents,
      rows: schedule.rows,
      totalInterestCents: schedule.totalInterestCents,
      monthsToPayoff: schedule.monthsToPayoff,
      payoffDate: lastRow.date.toString(),
      stillOwedCents,
      repaidPercent,
      interestStillToPayCents,
      nextDueDate: nextDueDateAfter(terms.repaymentCadence, startDate, today).toString(),
      interestPaidCents,
    },
  };
}
