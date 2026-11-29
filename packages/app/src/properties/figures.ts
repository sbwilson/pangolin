// The property figures read model (story 14.8): what one visible property earns and owes, as
// person A's detail page will show it. Money folds from `propertyMonths` — every split linked
// to the property that the viewer may see — and interest only from the loan's entered
// `loan_interest_entry` figures, never from ledger "Interest charged" rows (D1/AD-23): a month
// without an entry reads missing, never estimated. The valuation is the value account's latest
// valuation snapshot (AD-19); the loan balance is `balanceAsOf` at today — a home loan is a
// cash type — negated like the schedule's chart. Whole-property figures; share lines are entry 9 (U-4/G2).

import type { Id } from "@pangolin/shared";
import { fyOf } from "@pangolin/shared/period";
import { Temporal } from "@pangolin/shared/temporal";
import type { UseCaseContext } from "../context.ts";
import { AppError } from "../errors.ts";
import type { ReadRepos } from "../ports/unit-of-work.ts";

/** The property's valuation: the latest snapshot's own cents, and the snapshot month it reads. */
export interface PropertyValuation {
  readonly cents: number;
  /** `YYYY-MM` of the newest snapshot dated on or before today. */
  readonly asOfMonth: string;
}

/** One expense category's share of a month's costs, positive cents. */
export interface PropertyMonthCost {
  readonly categoryId: string | null;
  readonly name: string | null;
  readonly cents: number;
}

/** One calendar month of the property's cash picture. */
export interface PropertyMonthFigures {
  /** `YYYY-MM`. */
  readonly month: string;
  /** The `income` splits off the value account (and any non-loan account), positive. */
  readonly rentCents: number;
  /** The `expense` splits off non-loan accounts, positive. */
  readonly costsCents: number;
  readonly costsByCategory: readonly PropertyMonthCost[];
  /**
   * The entered interest whose `periodEnd` falls in this month; null when none does — a gap,
   * never zero (unless the property has no loan at all, where it is zero).
   */
  readonly enteredInterestCents: number | null;
  /** rent − entered interest − costs; null whenever the interest is. */
  readonly netCashCents: number | null;
  /**
   * Money in on the property's loan account: repayments reduce the balance and are never a
   * cost. The loan ledger's own interest rows sit on that account too, as money out —
   * ignored here, because interest reads only from the entered figures.
   */
  readonly principalCents: number;
}

/** One financial year (July–June): the totals of the months it holds. */
export interface PropertyFyFigures {
  readonly fy: string;
  readonly rentCents: number;
  readonly costsCents: number;
  /** Null while `monthsWithoutInterest` is non-empty — a partial sum would estimate. */
  readonly enteredInterestCents: number | null;
  /** Null whenever `monthsWithoutInterest` is non-empty (Decisions Q1, strict null). */
  readonly netCashCents: number | null;
  readonly principalCents: number;
  /** The months of this FY in the window that no entered period ends in, oldest first. */
  readonly monthsWithoutInterest: readonly string[];
}

export type PropertyGearingLabel = "negative" | "positive" | "neutral";

/** The gearing verdict on the last completed financial year. */
export interface PropertyGearing {
  readonly label: PropertyGearingLabel;
  readonly netCashCents: number;
}

/** What `properties.propertyFigures` returns for one visible property. */
export interface PropertyFigures {
  /** Null when the value account has no snapshot dated on or before today. */
  readonly valuation: PropertyValuation | null;
  /** What the loan owes today, positive; null with no loan or no snapshot to read. */
  readonly loanBalanceCents: number | null;
  /** valuation − loan; null when either is. */
  readonly equityCents: number | null;
  /** loan ÷ valuation in thousandths; null when either is, or the valuation is not positive. */
  readonly lvrPermille: number | null;
  /** The months of the window, newest first. */
  readonly months: readonly PropertyMonthFigures[];
  /** The financial years the window touches, newest first. */
  readonly fys: readonly PropertyFyFigures[];
  /** The FY before today's; null when it is absent or its net cash is missing. */
  readonly gearing: PropertyGearing | null;
}

/**
 * numerator ÷ denominator in thousandths, rounded half away from zero (a ratio, not money —
 * the `savingsRatePermille` pattern, exact integer arithmetic); null when the denominator is
 * zero or less.
 */
export function ratioPermille(numeratorCents: number, denominatorCents: number): number | null {
  if (denominatorCents <= 0) return null;
  const n = BigInt(numeratorCents) * 1000n;
  const d = BigInt(denominatorCents);
  const magnitude = ((n < 0n ? -n : n) * 2n + d) / (2n * d);
  return Number(n < 0n ? -magnitude : magnitude) || 0;
}

/** The newest visible snapshot dated on or before `today`, or undefined. */
function latestSnapshotOnOrBefore(
  ctx: UseCaseContext,
  repos: ReadRepos,
  accountId: string,
  today: string,
) {
  // `listVisible` answers newest first, so the first hit is the latest.
  return repos.balanceSnapshots
    .listVisible(ctx.viewer, accountId)
    .find((snapshot) => snapshot.asOf <= today);
}

/**
 * The valuation (AD-19): the value account's latest snapshot dated on or before today, read as
 * the snapshot's own cents — property figures read the valuation itself, not a cash-style
 * running balance, because rent posted after the snapshot is cash flow, not a revaluation.
 * No snapshot dated on or before today is no valuation — `balanceAsOf` would answer 0, and
 * 0 is not a valuation, it is an absence of one.
 */
function valuationOf(
  ctx: UseCaseContext,
  repos: ReadRepos,
  valueAccountId: string,
  today: string,
): PropertyValuation | null {
  const latest = latestSnapshotOnOrBefore(ctx, repos, valueAccountId, today);
  if (latest === undefined) return null;
  return {
    cents: latest.balanceCents,
    asOfMonth: latest.asOf.slice(0, 7),
  };
}

/** What the loan owes today, positive (liabilities are stored negative, like the 14.3 chart);
 * null when it has no snapshot dated on or before today to read from. */
function loanBalanceOf(
  ctx: UseCaseContext,
  repos: ReadRepos,
  loanAccountId: string,
  today: string,
): number | null {
  if (latestSnapshotOnOrBefore(ctx, repos, loanAccountId, today) === undefined) return null;
  const balance = repos.balanceSnapshots.balanceAsOf(ctx.viewer, loanAccountId, today) ?? 0;
  return Math.max(0, -balance);
}

/** One month's fold totals before the entered interest meets them. */
interface MonthFold {
  rentCents: number;
  costsCents: number;
  costs: Map<string | null, { name: string | null; cents: number }>;
  principalCents: number;
}

/**
 * `properties.propertyFigures`: one visible property's net cash per month and per FY, its
 * valuation, loan balance, equity and LVR, and the gearing of the last completed FY. Visibility
 * first (AD-3): what the viewer cannot see is NotFound, then every read is viewer-scoped.
 */
export function propertyFigures(ctx: UseCaseContext, propertyId: string): PropertyFigures {
  return ctx.uow.read((repos) => {
    const property = repos.properties.get(ctx.viewer, propertyId as Id<"Property">);
    if (property === undefined) throw new AppError("NotFound", "Property not found");
    const today = ctx.clock.today().toString();

    const valuation = valuationOf(ctx, repos, property.valueAccountId, today);
    const loanBalanceCents =
      property.loanAccountId === null
        ? null
        : loanBalanceOf(ctx, repos, property.loanAccountId, today);
    const equityCents =
      valuation !== null && loanBalanceCents !== null ? valuation.cents - loanBalanceCents : null;
    const lvrPermille =
      valuation !== null && loanBalanceCents !== null
        ? ratioPermille(loanBalanceCents, valuation.cents)
        : null;

    // The month fold. Rows on the loan account are principal (in) or its ledger interest (out,
    // ignored); rows anywhere else are rent (income) or running costs (expense).
    const folds = new Map<string, MonthFold>();
    const foldFor = (month: string): MonthFold => {
      const existing = folds.get(month);
      if (existing !== undefined) return existing;
      const fresh: MonthFold = {
        rentCents: 0,
        costsCents: 0,
        costs: new Map(),
        principalCents: 0,
      };
      folds.set(month, fresh);
      return fresh;
    };
    for (const row of repos.transactions.propertyMonths(ctx.viewer, property.id)) {
      const fold = foldFor(row.month);
      if (row.accountId === property.loanAccountId) {
        if (row.cents > 0) fold.principalCents += row.cents;
      } else if (row.flowKind === "income") {
        fold.rentCents += row.cents;
      } else if (row.flowKind === "expense") {
        fold.costsCents -= row.cents;
        const cost = fold.costs.get(row.categoryId) ?? { name: row.categoryName, cents: 0 };
        cost.cents -= row.cents;
        fold.costs.set(row.categoryId, cost);
      }
    }

    // Entered interest by the month its period ends in (the 14.3 bars precedent). The loan's
    // visibility rode on `properties.get` — a property whose loan is hidden is not visible.
    const interestByMonth = new Map<string, number>();
    if (property.loanAccountId !== null) {
      for (const entry of repos.loans.listInterestEntries(
        property.loanAccountId as Id<"Account">,
      )) {
        const month = entry.periodEnd.slice(0, 7);
        interestByMonth.set(month, (interestByMonth.get(month) ?? 0) + entry.interestCents);
      }
    }

    // The window: first property-linked activity to today's month. With no activity there are
    // no months and no FYs — the balance figures above stand on their own.
    const windowMonths: string[] = [];
    if (folds.size > 0) {
      const first = [...folds.keys()].sort()[0] as string;
      const last = today.slice(0, 7);
      let month = Temporal.PlainYearMonth.from(first);
      const lastMonth = Temporal.PlainYearMonth.from(last);
      while (Temporal.PlainYearMonth.compare(month, lastMonth) <= 0) {
        windowMonths.push(month.toString());
        month = month.add({ months: 1 });
      }
    }

    const months: PropertyMonthFigures[] = windowMonths.map((month) => {
      const fold = foldFor(month);
      // No loan means no statement to wait for: its interest is zero, not missing.
      const enteredInterestCents =
        property.loanAccountId === null ? 0 : (interestByMonth.get(month) ?? null);
      return {
        month,
        rentCents: fold.rentCents,
        costsCents: fold.costsCents,
        costsByCategory: [...fold.costs.entries()]
          .sort(([x], [y]) => (x === y ? 0 : x === null ? -1 : y === null ? 1 : x < y ? -1 : 1))
          .map(([categoryId, cost]) => ({
            categoryId,
            name: cost.name,
            cents: cost.cents,
          })),
        enteredInterestCents,
        netCashCents:
          enteredInterestCents === null
            ? null
            : fold.rentCents - enteredInterestCents - fold.costsCents,
        principalCents: fold.principalCents,
      };
    });

    // FY totals over the months the window touches, newest first.
    interface FyFold {
      rentCents: number;
      costsCents: number;
      interestCents: number;
      principalCents: number;
      monthsWithoutInterest: string[];
    }
    const fyFolds = new Map<string, FyFold>();
    for (const m of months) {
      const label = fyOf(Temporal.PlainDate.from(`${m.month}-01`)).label;
      const fold = fyFolds.get(label) ?? {
        rentCents: 0,
        costsCents: 0,
        interestCents: 0,
        principalCents: 0,
        monthsWithoutInterest: [],
      };
      fold.rentCents += m.rentCents;
      fold.costsCents += m.costsCents;
      fold.principalCents += m.principalCents;
      if (m.enteredInterestCents === null) {
        fold.monthsWithoutInterest.push(m.month);
      } else {
        fold.interestCents += m.enteredInterestCents;
      }
      fyFolds.set(label, fold);
    }
    const fys: PropertyFyFigures[] = [...fyFolds.entries()]
      .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
      .map(([fy, fold]) => ({
        fy,
        rentCents: fold.rentCents,
        costsCents: fold.costsCents,
        // Strict null (Decisions Q1): a gap month means the FY total cannot be summed without
        // estimating the months it is missing.
        enteredInterestCents: fold.monthsWithoutInterest.length === 0 ? fold.interestCents : null,
        netCashCents:
          fold.monthsWithoutInterest.length === 0
            ? fold.rentCents - fold.interestCents - fold.costsCents
            : null,
        principalCents: fold.principalCents,
        monthsWithoutInterest: fold.monthsWithoutInterest,
      }));

    // Gearing reads the FY before today's — the last completed one. A missing FY or a nulled
    // total answers null; entry 9 owns the display copy.
    const previousFyLabel = fyOf(
      fyOf(Temporal.PlainDate.from(today)).start.subtract({ days: 1 }),
    ).label;
    const gearingFy = fys.find((row) => row.fy === previousFyLabel);
    const gearing: PropertyGearing | null =
      gearingFy?.netCashCents === null || gearingFy === undefined
        ? null
        : {
            label:
              gearingFy.netCashCents < 0
                ? "negative"
                : gearingFy.netCashCents > 0
                  ? "positive"
                  : "neutral",
            netCashCents: gearingFy.netCashCents,
          };

    return {
      valuation,
      loanBalanceCents,
      equityCents,
      lvrPermille,
      months: months.toReversed(),
      fys,
      gearing,
    };
  });
}
