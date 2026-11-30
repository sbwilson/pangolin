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
import { rowInterpretProposalSchema } from "../imports/row-interpret-request.ts";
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

/** One chart point (story 14.3): the day, and the balance owed then as a positive number. */
export interface LoanChartPoint {
  readonly date: string;
  readonly balanceCents: number;
}

/**
 * The loan detail's Balance-over-time lines (story 14.3), all as positive balances owed:
 * `actual` walks the ledger's month-end snapshots from the loan's start (or the first snapshot)
 * to today; `projected` follows the 14.2 corrected walk from today to payoff (empty once the
 * loan is paid off); `withExtras` assumes extras up to the terms' yearly cap and is null when
 * no cap is recorded. Both payoff dates ride the zero line.
 */
export interface LoanChart {
  readonly actual: readonly LoanChartPoint[];
  readonly projected: readonly LoanChartPoint[];
  readonly withExtras: readonly LoanChartPoint[] | null;
  readonly payoffDate: string;
  readonly payoffWithExtrasDate: string | null;
  /** What With-extras assumes, for the caption; null when the terms record no cap. */
  readonly yearlyExtraCapCents: number | null;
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
  /** The monthly-equivalent repayment in cents the projection runs on; extras never net here. */
  readonly monthlyRepaymentCents: number;
  /**
   * The linked offset account's balance in cents netted from the interest base (story 14.4);
   * 0 when the loan has no offset link. Read-model only — never on the wire.
   */
  readonly offsetCents: number;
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
  /** `YYYY-MM-DD`, the next due date strictly after today; null once the loan closes (14.11). */
  readonly nextDueDate: string | null;
  /** Sum of entered interest figures; null until any are entered (14.2). */
  readonly interestPaidCents: number | null;
  /** The entered interest figures, oldest period first, each with its split (14.2). */
  readonly interestEntries: readonly LoanInterestEntryView[];
  /** The Balance-over-time chart's lines (story 14.3). */
  readonly chart: LoanChart;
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
  /**
   * Story 14.6: open `rate_change` proposals for this loan waiting in Needs review. Loan
   * detail shows a line to `/review` while this is above zero; ordinary set-aside rows never
   * count here.
   */
  readonly pendingRateChangeProposals: number;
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
 * monthly +1 calendar month) until strictly after `today`. With a `payoff` day, a loan that
 * closes before the next due date comes around has none left, and the answer is null
 * (story 14.11).
 */
export function nextDueDateAfter(
  cadence: RepaymentCadence,
  startOn: PlainDate,
  today: PlainDate,
): PlainDate;
export function nextDueDateAfter(
  cadence: RepaymentCadence,
  startOn: PlainDate,
  today: PlainDate,
  payoff: PlainDate,
): PlainDate | null;
export function nextDueDateAfter(
  cadence: RepaymentCadence,
  startOn: PlainDate,
  today: PlainDate,
  payoff?: PlainDate,
): PlainDate | null {
  let step = 0;
  let due = startOn;
  while (Temporal.PlainDate.compare(due, today) <= 0) {
    step += 1;
    due = cadenceDate(cadence, startOn, step);
  }
  if (payoff !== undefined && Temporal.PlainDate.compare(due, payoff) > 0) return null;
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
export function balanceOnOrBefore(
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

/** The last day of a calendar month. */
function endOfMonth(month: Temporal.PlainYearMonth): PlainDate {
  return month.toPlainDate({ day: month.daysInMonth });
}

/**
 * A walk's month-end points for the chart: the balance on `fromDay`, then on every month-end
 * after it and before `payoffDay`, and finally the payoff day itself. `balanceAt` says what
 * the walk owed on a day; the line runs from `fromDay`'s figure down to zero.
 */
export function walkMonthEnds(
  balanceAt: (day: PlainDate) => number,
  fromDay: PlainDate,
  payoffDay: PlainDate,
): LoanChartPoint[] {
  const points: LoanChartPoint[] = [{ date: fromDay.toString(), balanceCents: balanceAt(fromDay) }];
  let month = fromDay.toPlainYearMonth();
  for (;;) {
    const end = endOfMonth(month);
    if (
      Temporal.PlainDate.compare(end, fromDay) > 0 &&
      Temporal.PlainDate.compare(end, payoffDay) < 0
    ) {
      points.push({ date: end.toString(), balanceCents: balanceAt(end) });
    }
    if (Temporal.PlainDate.compare(end, payoffDay) >= 0) break;
    month = month.add({ months: 1 });
  }
  const last = points[points.length - 1] as LoanChartPoint;
  if (last.date !== payoffDay.toString()) {
    points.push({ date: payoffDay.toString(), balanceCents: balanceAt(payoffDay) });
  }
  return points;
}

/**
 * The ledger's month-end balances, from the loan's start (or its first visible snapshot,
 * whichever is later) to today, negated — liabilities are stored negative and the chart plots
 * what is owed (story 14.3). The last point is today.
 */
function actualMonthEnds(
  ctx: UseCaseContext,
  repos: ReadRepos,
  accountId: string,
  loanStart: PlainDate,
  today: PlainDate,
): LoanChartPoint[] {
  const snapshots = repos.balanceSnapshots.listVisible(ctx.viewer, accountId);
  // `listVisible` answers newest first; the oldest is where the visible ledger history starts.
  const oldest = snapshots.at(-1)?.asOf;
  const firstDay = oldest === undefined ? loanStart : parseDate(oldest);
  const fromDay = Temporal.PlainDate.compare(firstDay, loanStart) > 0 ? firstDay : loanStart;
  if (Temporal.PlainDate.compare(fromDay, today) > 0) return [];
  const owedOn = (day: PlainDate): number => {
    const balanceCents = repos.balanceSnapshots.balanceAsOf(ctx.viewer, accountId, day.toString());
    return Math.max(0, -(balanceCents ?? 0));
  };
  const points: LoanChartPoint[] = [];
  let month = fromDay.toPlainYearMonth();
  for (;;) {
    const end = endOfMonth(month);
    const day = Temporal.PlainDate.compare(end, today) >= 0 ? today : end;
    points.push({ date: day.toString(), balanceCents: owedOn(day) });
    if (Temporal.PlainDate.compare(day, today) >= 0) break;
    month = month.add({ months: 1 });
  }
  return points;
}

/**
 * Story 14.6: how many of the account's open set-aside rows carry a parseable `rate_change`
 * proposal. Unreadable JSON simply does not count.
 */
function countPendingRateChangeProposals(
  ctx: UseCaseContext,
  repos: ReadRepos,
  accountId: string,
): number {
  let count = 0;
  for (const row of repos.importRows.listPendingProposalsForAccount(ctx.viewer, accountId)) {
    if (!row.proposal) continue;
    try {
      const parsed = rowInterpretProposalSchema.safeParse(JSON.parse(row.proposal));
      if (parsed.success && parsed.data.kind === "rate_change") count += 1;
    } catch {
      // A proposal that is not JSON counts as nothing.
    }
  }
  return count;
}

/** `loans.getLoanSchedule`: a visible loan's terms amortised, or a terms-absent result. */
export function getLoanSchedule(ctx: UseCaseContext, accountId: string): LoanSchedule {
  return ctx.uow.read((repos) => buildSchedule(ctx, repos, accountId, ctx.clock.today()));
}

/**
 * What `buildSchedule` leaves out with `{ chart: false }`: every figure the projection
 * walks, without the ledger-walk chart series — the shape compute-only callers answer from.
 */
export type LoanProjectionWithoutChart = Omit<LoanProjection, "chart">;

/** A schedule read built with `{ chart: false }`: `chart` is honestly null, never a lie. */
export type LoanScheduleWithoutChart = Omit<LoanSchedule, "schedule"> & {
  readonly schedule: (LoanProjectionWithoutChart & { readonly chart: null }) | null;
};

/** `{ chart: false }` skips the chart's lines; the default builds them. */
export interface BuildScheduleOptions {
  readonly chart: false;
}

/**
 * `getLoanSchedule`'s walk over one visible loan. With `{ chart: false }` the ledger-walk
 * chart series are never built — story 14.11: the what-if path computes figures on every
 * debounced keystroke and has no use for the lines.
 */
export function buildSchedule(
  ctx: UseCaseContext,
  repos: ReadRepos,
  accountId: string,
  today: PlainDate,
): LoanSchedule;
export function buildSchedule(
  ctx: UseCaseContext,
  repos: ReadRepos,
  accountId: string,
  today: PlainDate,
  options: BuildScheduleOptions,
): LoanScheduleWithoutChart;
export function buildSchedule(
  ctx: UseCaseContext,
  repos: ReadRepos,
  accountId: string,
  today: PlainDate,
  options?: BuildScheduleOptions,
): LoanSchedule | LoanScheduleWithoutChart {
  const skipChart = options?.chart === false;
  const account = repos.accounts.findVisible(ctx.viewer, accountId as Id<"Account">);
  if (account === undefined) throw new AppError("NotFound", "Account not found");
  if (account.type !== "home_loan") {
    throw new AppError("NotFound", "This account is not a loan");
  }
  const terms = repos.loans.findTerms(account.id);
  const rateRows = repos.loans.listRateChanges(account.id);
  // Story 14.6: rate-change proposals for this loan still waiting in Needs review.
  const pendingRateChangeProposals = countPendingRateChangeProposals(ctx, repos, account.id);
  // A loan whose terms — or the first rate row — are not recorded yet is offered the chance
  // to add them, not figures, and not an error.
  if (terms === undefined || rateRows.length === 0) {
    return {
      accountId: account.id,
      accountName: account.name,
      schedule: null,
      pendingRateChangeProposals,
    };
  }
  // The starting rate is the earliest row; the domain takes the series as-is and uses
  // `annualRatePercent` as the value before the first change, which never happens when the
  // series starts at `startOn`.
  const startDate = parseDate(terms.startOn);
  // Story 14.4: the linked offset account's balance today is netted from the interest base
  // for every walk below. A deposit account carries a positive balance; the walk never nets
  // a negative base, so anything odd clamps to 0.
  let offsetCents = 0;
  if (terms.offsetAccountId !== null) {
    const offsetBalance = repos.balanceSnapshots.balanceAsOf(
      ctx.viewer,
      terms.offsetAccountId,
      today.toString(),
    );
    offsetCents = Math.max(0, offsetBalance ?? 0);
  }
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
      offsetCents,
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
          offsetCents,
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
  // after the entered interest, went to principal. Story 14.11: the principal half is clamped
  // to the balance the loan still owed at the period's start — a period that runs past the
  // loan's close cannot split off repayments taller than the debt it straddles.
  const interestEntries: LoanInterestEntryView[] = entries.map((entry) => {
    const dueCents =
      dueDatesIn(
        terms.repaymentCadence,
        startDate,
        parseDate(entry.periodStart),
        parseDate(entry.periodEnd),
      ) * terms.repaymentCents;
    // The debt at the period's start means before any repayment due on that very day — the
    // walk's month row is dated `startDate` itself, so read the day ahead of the period.
    const owedAtStart = balanceOnOrBefore(
      schedule.rows,
      parseDate(entry.periodStart).subtract({ days: 1 }),
      terms.borrowedCents,
    );
    return {
      id: entry.id,
      periodStart: entry.periodStart,
      periodEnd: entry.periodEnd,
      interestCents: entry.interestCents,
      principalCents: Math.max(0, Math.min(dueCents - entry.interestCents, owedAtStart)),
      source: entry.source,
    };
  });

  const projection: LoanProjectionWithoutChart = {
    terms,
    rateChanges: rateRows.map((row) => ({ effectiveFrom: row.effectiveFrom, rate: row.rate })),
    currentRate,
    monthlyRepaymentCents,
    offsetCents,
    rows: schedule.rows,
    totalInterestCents,
    monthsToPayoff,
    payoffDate: payoffDay.toString(),
    stillOwedCents,
    repaidPercent,
    interestStillToPayCents,
    nextDueDate:
      nextDueDateAfter(terms.repaymentCadence, startDate, today, payoffDay)?.toString() ?? null,
    interestPaidCents,
    interestEntries,
  };
  const read = {
    accountId: account.id,
    accountName: account.name,
    pendingRateChangeProposals,
  };
  // Story 14.11: a compute-only caller asked for figures, not lines — nothing below runs.
  if (skipChart) {
    return { ...read, schedule: { ...projection, chart: null } };
  }

  // Story 14.3: the Balance-over-time lines. What the walk owed on `day` follows the 14.2
  // composite: the pure rows ahead of an entered period, the anchored balance held through it,
  // the restart's rows after it.
  const owedOnDay = (day: PlainDate): number => {
    if (anchor === null || Temporal.PlainDate.compare(day, parseDate(anchor.periodStart)) < 0) {
      return balanceOnOrBefore(schedule.rows, day, terms.borrowedCents);
    }
    if (Temporal.PlainDate.compare(day, parseDate(anchor.periodEnd)) > 0) {
      return balanceOnOrBefore(restart === null ? [] : restart.rows, day, anchorBalance);
    }
    return anchorBalance;
  };
  // A paid-off loan has no forward series; the day it closed is still on the line — the
  // chart keeps the payoff label at zero with an empty Projected (story 14.11).
  const projected = stillOwedCents === 0 ? [] : walkMonthEnds(owedOnDay, today, payoffDay);
  // With extras (Open Q1, cap variant): the domain walk from today's balance, paying
  // `yearlyExtraCapCents ÷ 12` (half-even) extra each month. It starts on the month after
  // today so its repayments land in the same months as the projected walk's — today's figure
  // already reflects today's scheduled payment — and stops when the terms record no cap.
  let withExtras: LoanChartPoint[] | null = null;
  let payoffWithExtrasDate: string | null = null;
  if (terms.yearlyExtraCapCents !== null && stillOwedCents > 0) {
    const extraRepaymentCents = new Decimal(terms.yearlyExtraCapCents)
      .dividedBy(12)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
      .toNumber();
    const extrasStart = today.add({ months: 1 });
    let extrasRate = currentRate;
    const extrasChanges: MortgageRateChange[] = [];
    for (const row of rateRows) {
      if (row.effectiveFrom >= extrasStart.toString()) {
        extrasChanges.push({
          effectiveFrom: parseDate(row.effectiveFrom),
          annualRatePercent: row.rate,
        });
      } else {
        extrasRate = row.rate;
      }
    }
    try {
      const extras = mortgageSchedule({
        principalCents: stillOwedCents,
        annualRatePercent: extrasRate,
        monthlyRepaymentCents,
        offsetCents,
        extraRepaymentCents,
        startDate: extrasStart,
        ...(extrasChanges.length === 0 ? {} : { rateChanges: extrasChanges }),
      });
      withExtras = walkMonthEnds(
        (day) => balanceOnOrBefore(extras.rows, day, stillOwedCents),
        today,
        extras.payoffDate,
      );
      payoffWithExtrasDate = extras.payoffDate.toString();
    } catch (error) {
      // The same data-problem guard as the walks above.
      if (error instanceof RangeError) {
        throw new AppError("Validation", error.message);
      }
      throw error;
    }
  }
  const chart: LoanChart = {
    actual: actualMonthEnds(ctx, repos, account.id, startDate, today),
    projected,
    withExtras,
    payoffDate: payoffDay.toString(),
    payoffWithExtrasDate,
    yearlyExtraCapCents: terms.yearlyExtraCapCents,
  };

  return { ...read, schedule: { ...projection, chart } };
}
