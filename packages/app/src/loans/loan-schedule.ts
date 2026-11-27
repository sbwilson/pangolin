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
import type {
  LoanInterestEntryRow,
  LoanInterestSource,
  LoanTermsRow,
  ReadRepos,
  RepaymentCadence,
} from "../ports/unit-of-work.ts";

/** One entered interest period with its split, oldest first (story 14.2). */
export interface LoanInterestEntryView {
  readonly id: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly interestCents: number;
  /** `max(0, repayments due in the period − interest entered)`: what the period repaid. */
  readonly principalCents: number;
  readonly source: LoanInterestSource;
}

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
  /**
   * The pure estimated schedule, month by month from `startOn`. When periods are entered the
   * figures below follow the anchor instead; the estimate rows stay as the walk computed them.
   */
  readonly rows: readonly MortgageScheduleRow[];
  readonly totalInterestCents: number;
  readonly monthsToPayoff: number;
  /** `YYYY-MM-DD`, the last scheduled row's date. With an entered period, the restart's last row. */
  readonly payoffDate: string;
  /**
   * Balance today: the last scheduled row on or before today (borrowed before the first). With
   * an entered period this follows the anchor — the pure walk before it, the anchored balance
   * through the entered period, the restart's rows after (story 14.2).
   */
  readonly stillOwedCents: number;
  /** Whole percent of the borrowed amount repaid by today, 0–100. */
  readonly repaidPercent: number;
  /**
   * Interest the projection still has to run: rows dated after today under the in-force rates.
   * With entered periods, the restart's rows after today plus any entered figure whose period
   * has not ended yet.
   */
  readonly interestStillToPayCents: number;
  /** `YYYY-MM-DD`, the next due date strictly after today for the loan's cadence. */
  readonly nextDueDate: string;
  /** Sum of entered interest figures; null until any are entered (14.2). */
  readonly interestPaidCents: number | null;
  /** The entered interest figures, oldest period first, each with its split (14.2). */
  readonly interestEntries: readonly LoanInterestEntryView[];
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
 * One cadence step from `startOn`: the `step`-th due date (step 0 is `startOn` itself). Each
 * is added from `startOn`, not the previous one, so a 31st start date does not drift through
 * short months.
 */
function cadenceDate(cadence: RepaymentCadence, startOn: PlainDate, step: number): PlainDate {
  return cadence === "weekly"
    ? startOn.add({ days: 7 * step })
    : cadence === "fortnightly"
      ? startOn.add({ days: 14 * step })
      : startOn.add({ months: step });
}

/**
 * The next repayment date: `startOn` stepped by the cadence (weekly +7d, fortnightly +14d,
 * monthly +1 calendar month) until strictly after `today`.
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
    due = cadenceDate(cadence, startOn, step);
  }
  return due;
}

/** The repayments of the cadence whose due date falls in `[from, to]`, both ends included. */
function dueDatesIn(
  cadence: RepaymentCadence,
  startOn: PlainDate,
  from: PlainDate,
  to: PlainDate,
): number {
  let count = 0;
  for (let step = 0; ; step++) {
    const due = cadenceDate(cadence, startOn, step);
    if (Temporal.PlainDate.compare(due, to) > 0) return count;
    if (Temporal.PlainDate.compare(due, from) >= 0) count += 1;
  }
}

/** The balance on `day`: the last row dated on or before it, or `beforeFirst` ahead of month 1. */
function balanceOnOrBefore(
  rows: readonly MortgageScheduleRow[],
  day: PlainDate,
  beforeFirst: number,
): number {
  let balance = beforeFirst;
  for (const row of rows) {
    if (Temporal.PlainDate.compare(row.date, day) > 0) break;
    balance = row.closingCents;
  }
  return balance;
}

/** Whole calendar months from `from` to `to`: a month counts only once its day has passed. */
function wholeMonths(from: PlainDate, to: PlainDate): number {
  const months = (to.year - from.year) * 12 + (to.month - from.month);
  return to.day < from.day ? months - 1 : months;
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

  // Story 14.2: with entered figures the projection restarts from the latest period — the
  // anchor. Entries never overlap, so the latest `periodEnd` is unique. With none entered,
  // every figure below is the pure estimate and `interestEntries` is empty.
  const anchor = entries.reduce<LoanInterestEntryRow | null>(
    (latest, entry) => (latest === null || entry.periodEnd > latest.periodEnd ? entry : latest),
    null,
  );
  let restart: ReturnType<typeof mortgageSchedule> | null = null;
  let anchorBalance = 0;
  if (anchor !== null) {
    const anchorStart = parseDate(anchor.periodStart);
    const anchorEnd = parseDate(anchor.periodEnd);
    // What the pure estimate owed when the entered period started, plus the interest the
    // statement says was charged, less the repayments that fell due inside the period.
    const estimateAtStart = balanceOnOrBefore(schedule.rows, anchorStart, terms.borrowedCents);
    const dueCents =
      dueDatesIn(terms.repaymentCadence, startDate, anchorStart, anchorEnd) * terms.repaymentCents;
    anchorBalance = Math.max(0, estimateAtStart + anchor.interestCents - dueCents);
    if (anchorBalance > 0) {
      // The walk forward re-joins the day after the entered period, on the anchored balance.
      // The rate in force on that day is the last change before it; any later change restarts
      // the series — and an empty series is omitted, as the domain's input contract requires.
      const restartStart = anchorEnd.add({ days: 1 });
      let rateInForce = rateRows[0]!.rate;
      const laterChanges: MortgageRateChange[] = [];
      for (const row of rateRows) {
        if (row.effectiveFrom >= restartStart.toString()) {
          laterChanges.push({
            effectiveFrom: parseDate(row.effectiveFrom),
            annualRatePercent: row.rate,
          });
        } else {
          rateInForce = row.rate;
        }
      }
      try {
        restart = mortgageSchedule({
          principalCents: anchorBalance,
          annualRatePercent: rateInForce,
          monthlyRepaymentCents,
          offsetCents: 0,
          startDate: restartStart,
          ...(laterChanges.length === 0 ? {} : { rateChanges: laterChanges }),
        });
      } catch (error) {
        // The same data-problem guard as the estimate walk above.
        if (error instanceof RangeError) {
          throw new AppError("Validation", error.message);
        }
        throw error;
      }
    }
  }

  // Still owed: the last scheduled row on or before today; the borrowed amount before month 1.
  // Inside the anchored period the entered facts carry; after it, the restart's rows do.
  let stillOwedCents = balanceOnOrBefore(schedule.rows, today, terms.borrowedCents);
  if (anchor !== null) {
    if (Temporal.PlainDate.compare(today, parseDate(anchor.periodEnd)) > 0) {
      stillOwedCents = restart === null ? 0 : balanceOnOrBefore(restart.rows, today, anchorBalance);
    } else if (Temporal.PlainDate.compare(today, parseDate(anchor.periodStart)) >= 0) {
      stillOwedCents = anchorBalance;
    }
    // Today before the entered period: the pure estimate still carries.
  }
  const repaidPercent = Math.min(
    100,
    Math.max(0, Math.round(((terms.borrowedCents - stillOwedCents) / terms.borrowedCents) * 100)),
  );
  // Interest still to pay: what the walk has not reached yet. Without an anchor, the pure
  // walk's rows after today. With one, the pure rows after today but behind the entered
  // period (the anchor replaces everything from its start), the entered figure whose period
  // has not ended, and the restart's rows after today — nothing runs when the anchored
  // balance has reached 0 and no restart exists.
  const interestAfterToday = (rows: readonly MortgageScheduleRow[]): number =>
    rows
      .filter((row) => Temporal.PlainDate.compare(row.date, today) > 0)
      .reduce((sum, row) => sum + row.interestCents, 0);
  let interestStillToPayCents: number;
  if (anchor === null) {
    interestStillToPayCents = interestAfterToday(schedule.rows);
  } else {
    const anchorStart = parseDate(anchor.periodStart);
    const beforeAnchor = schedule.rows.filter(
      (row) =>
        Temporal.PlainDate.compare(row.date, today) > 0 &&
        Temporal.PlainDate.compare(row.date, anchorStart) < 0,
    );
    interestStillToPayCents =
      beforeAnchor.reduce((sum, row) => sum + row.interestCents, 0) +
      (restart === null ? 0 : interestAfterToday(restart.rows));
  }
  interestStillToPayCents += entries
    .filter((entry) => entry.periodEnd > today.toString())
    .reduce((sum, entry) => sum + entry.interestCents, 0);
  // The loan's whole interest: the entered figures, plus what the walk still runs.
  const totalInterestCents =
    anchor === null
      ? schedule.totalInterestCents
      : (interestPaidCents ?? 0) + (restart === null ? 0 : restart.totalInterestCents);
  // Payoff: the last row of the walk that carries the balance — the restart's, once anchored;
  // the entered period's end when the anchored balance has already reached 0.
  const payoffDay =
    anchor === null
      ? schedule.payoffDate
      : restart === null
        ? parseDate(anchor.periodEnd)
        : restart.payoffDate;
  const monthsToPayoff =
    anchor === null ? schedule.monthsToPayoff : wholeMonths(startDate, payoffDay);
  // The rate in force today: the last change effective on or before today (never earlier than
  // the first, which starts the loan).
  let currentRate = rateRows[0]!.rate;
  for (const row of rateRows) {
    if (row.effectiveFrom > today.toString()) break;
    currentRate = row.rate;
  }

  // Each entered period carries the split its own figure implies: the repayments due inside it,
  // after the entered interest, went to principal.
  const interestEntries: LoanInterestEntryView[] = entries.map((entry) => {
    const dueCents =
      dueDatesIn(
        terms.repaymentCadence,
        startDate,
        parseDate(entry.periodStart),
        parseDate(entry.periodEnd),
      ) * terms.repaymentCents;
    return {
      id: entry.id,
      periodStart: entry.periodStart,
      periodEnd: entry.periodEnd,
      interestCents: entry.interestCents,
      principalCents: Math.max(0, dueCents - entry.interestCents),
      source: entry.source,
    };
  });

  return {
    accountId: account.id,
    accountName: account.name,
    schedule: {
      terms,
      rateChanges: rateRows.map((row) => ({ effectiveFrom: row.effectiveFrom, rate: row.rate })),
      currentRate,
      monthlyRepaymentCents,
      rows: schedule.rows,
      totalInterestCents,
      monthsToPayoff,
      payoffDate: payoffDay.toString(),
      stillOwedCents,
      repaidPercent,
      interestStillToPayCents,
      nextDueDate: nextDueDateAfter(terms.repaymentCadence, startDate, today).toString(),
      interestPaidCents,
      interestEntries,
    },
  };
}
