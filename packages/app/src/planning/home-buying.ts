// `planning.homeBuying` (story 15.1 + 15.3, home-buying.md): the lender-style borrowing hero,
// built only from data both partners see. Every read goes through the shared scope (AD-28) —
// live non-private accounts, the both-partners intersection — so the two people get
// byte-identical figures whatever private data either holds. Compute-only (HB-11): nothing here
// persists or audits. All money is integer cents and every rate a decimal string (AD-13); the
// maths is the pure `domain/planner` rules, and the web never sums a thing (HB-12).
import {
  borrowingPower,
  fortnightlyToMonthlyCents,
  monthlyToFortnightlyCents,
  repaymentFor,
  SERVICEABILITY_DEFAULTS,
  type ServiceabilityResult,
  serviceability,
} from "@pangolin/domain";
import { Decimal } from "@pangolin/shared";
import { parseFyConfigValue } from "@pangolin/shared/fy-config";
import { fyOf } from "@pangolin/shared/period";
import { Temporal } from "@pangolin/shared/temporal";
import { z } from "zod";
import type { UseCaseContext } from "../context.ts";
import { AppError, parseInput } from "../errors.ts";
import { ratePercentInput } from "../loans/loan-terms.ts";
import { resolvePayCalendar } from "./pay-calendar.ts";

/** The mockup's "today" rate: what the planner falls back to with no shared loan terms to read. */
export const FALLBACK_ANNUAL_RATE_PERCENT = "6.09";

/** The default loan term, in years, principal & interest — the mockup's "30 years". */
export const DEFAULT_TERM_YEARS = 30;

/** Private decimal context: the precision-40 half-even clone `serviceability` adds the
 *  assessment buffer in, so a >20-significant-digit rate still yields the same
 *  "tests at" string here as the lender view does. */
const StressDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

/** Where an input's number came from: pulled off the shared data, or typed over it. */
export type HomeBuyingSource = "fromPangolin" | "typed";

/** A decimal string clamped to `[min, max]` — the lender-override idiom (story 15.3). */
function boundedPercent(min: string, max: string) {
  return ratePercentInput.refine(
    (value) =>
      !new Decimal(value).minus(min).isNegative() && !new Decimal(max).minus(value).isNegative(),
    { message: `Expected a decimal string between ${min} and ${max}` },
  );
}

/**
 * One named scenario (story HB-8 entry 4): the rate, term and variability a card holds. The
 * rate is bounded to 0–100 % — the plan's matrix makes a "101" % a refusal, not a figure; the
 * variability is the epic decision of 2026-12-02's typed field beside the rate, 0–10 pp.
 */
const homeBuyingScenarioInput = z
  .object({
    /** The card's name, 1–40 characters. */
    name: z.string().trim().min(1, { message: "Enter the scenario name" }).max(40),
    /** Annual rate as a decimal-string percent, 0–100. */
    annualRatePercent: boundedPercent("0", "100"),
    /** Loan term in whole years — the same bounds as the top-level field. */
    termYears: z.int().min(1).max(50),
    /** Rate variability in percentage points, 0–10 — carried and echoed, inert this entry. */
    rateVariabilityPercent: boundedPercent("0", "10").optional(),
  })
  .strict();

export const homeBuyingInput = z
  .object({
    /** Typed take-home in cents a fortnight — the cadence the field shows. */
    takeHomeFortnightlyCents: z.int().nonnegative().optional(),
    /** Typed usual spending in cents a month. */
    usualSpendingMonthlyCents: z.int().nonnegative().optional(),
    /** Typed deposit in cents; beats the shared deposit goal and the shared savings pool. */
    depositCents: z.int().nonnegative().optional(),
    /** Typed home costs in cents a month (rates and insurance). */
    homeCostsMonthlyCents: z.int().nonnegative().optional(),
    /** Loan term in whole years; omitted means 30, principal & interest. */
    termYears: z.int().min(1).max(50).optional(),
    /** Annual rate as a decimal-string percent (never a float, AD-13). */
    annualRatePercent: ratePercentInput.optional(),
    /** The repayment calculator's loan amount in cents; omitted means the hero's borrow. */
    calculatorAmountCents: z.int().nonnegative().optional(),
    // The lender-style assumption chips (story 15.3): all optional, absent = the domain's
    // default (buffer "3", rent "80", card rate "3.8", DTI "6", living = the computed
    // higher-of). Bounds are the plan's; anything else answers 400 before a cent is computed.
    /** Assessment buffer in percentage points, 0–10. */
    bufferPercentagePoints: boundedPercent("0", "10").optional(),
    /** A $/month override of the assessed living cost: 0–10,000,000 cents. */
    livingExpensesMonthlyCents: z.int().min(0).max(10_000_000).optional(),
    /** Share of shared rental income a lender counts, 0–100 % (no shared rent exists yet). */
    rentIncludedPercent: boundedPercent("0", "100").optional(),
    /** Monthly percent charged on the shared card limits, 0–10. */
    cardRatePercentPerMonth: boundedPercent("0", "10").optional(),
    /** Debt-to-income ceiling, 1–15 ×. */
    dtiMultiple: boundedPercent("1", "15").optional(),
    // The named scenarios (story HB-8 entry 4): additive — they drive only the response rows;
    // the hero still rides the selected scenario's top-level `annualRatePercent`/`termYears`.
    scenarios: z.array(homeBuyingScenarioInput).min(1).max(3).optional(),
  })
  .strict();
export type HomeBuyingInput = z.input<typeof homeBuyingInput>;

export interface HomeBuyingInputsView {
  /** Both pays, monthly; null when no usable pay anchor exists and none was typed (the empty planner). */
  readonly takeHomeMonthlyCents: number | null;
  /** The same take-home the field shows, a fortnight; null beside the monthly null. */
  readonly takeHomeFortnightlyCents: number | null;
  /** Null in the empty planner — with no income there is nothing to spend against; blank field. */
  readonly usualSpendingMonthlyCents: number | null;
  /** Null when no typed deposit, no deposit goal and no savings pool backs it; blank field. */
  readonly depositCents: number | null;
  readonly homeCostsMonthlyCents: number;
  readonly termYears: number;
  readonly annualRatePercent: string;
  /**
   * The shared "today" rate with the fallback applied — never the typed override, so the
   * hero's quick-rate pills keep centring on today while a typed rate drives the hero.
   */
  readonly todayAnnualRatePercent: string;
  readonly tags: {
    /** Null beside a null figure: nothing was measured and nothing was typed. */
    readonly takeHome: HomeBuyingSource | null;
    readonly usualSpending: HomeBuyingSource | null;
    readonly deposit: HomeBuyingSource | null;
    /** `typed` also covers the fallback rate: it came from no shared loan. */
    readonly rate: HomeBuyingSource;
  };
  /** What the deposit default is: a shared goal's name, `"savings pool"`, or null when typed or blank. */
  readonly depositSource: string | null;
}

export interface HomeBuyingHero {
  /** The hero's borrow: the lender-style figure — min(serviceable, DTI cap); whole cents. */
  readonly borrowCents: number;
  /** What the hero's own borrow costs a month at the *scenario* rate. */
  readonly repaymentMonthlyCents: number;
  readonly repaymentFortnightlyCents: number;
  /** Take-home − repayments − home costs, before usual spending: the hero sentence (HB-5). */
  readonly leftForActualLifeFortnightlyCents: number;
  /** The same figure monthly, for the tile. */
  readonly leftForActualLifeMonthlyCents: number;
  /** The "place up to about $X": hero borrow plus deposit. */
  readonly placeUpToCents: number;
}

/**
 * The lender view (story 15.3): every effective chip value the page shows — defaults included —
 * beside the workings behind them. `serviceability` answers the assumptions and the walk; the
 * tile's third figure beside them is the simple calculator's own borrow.
 */
export interface HomeBuyingLenderView extends ServiceabilityResult {
  /** Σ `creditLimitCents` over the shared open cards — the chip's "$10,000 → $380" left side. */
  readonly sharedCardLimitsCents: number;
  /** The simple calculator's borrow — the "Simple calculator" tile; the hero is the lender one. */
  readonly simpleBorrowCents: number;
}

export interface HomeBuyingCalculator {
  readonly amountCents: number;
  readonly annualRatePercent: string;
  readonly repaymentMonthlyCents: number;
  readonly repaymentFortnightlyCents: number;
}

/**
 * One scenario row (story HB-8 entry 4): the hero's own maths re-run at that scenario's rate
 * and term — the lender-style borrow there, the repayment it costs, and what is left for
 * actual life. `rateVariabilityPercent` is carried and echoed; it moves no figure this entry.
 */
export interface ScenarioRow {
  readonly name: string;
  readonly annualRatePercent: string;
  readonly termYears: number;
  /** `null` when the scenario carries none; the card hides the caption slice then. */
  readonly rateVariabilityPercent: string | null;
  /** What the scenario's own borrow costs a month at its rate — the card's "$X / mo". */
  readonly repaymentMonthlyCents: number;
  /** Take-home − repayment − home costs, fortnightly — the card's "$Y / fn" (HB-4). */
  readonly leftForActualLifeFortnightlyCents: number;
}

/**
 * One bar of the rate-stress table (story HB-6 entry 5, HB-6 "What's left if rates
 * misbehave"): the hero's own loan re-priced at one row rate — only the rate moves, every
 * row keeps the same loan (mockup caption). `leftMonthlyCents` is monthly and BEFORE usual
 * spending; the hatched stress row (`isStress`) prices the plan rate plus the buffer chip.
 */
export interface StressRow {
  readonly annualRatePercent: string;
  /** Take-home − repayment(hero loan @ this rate) − home costs; 0 in the empty planner. */
  readonly leftMonthlyCents: number;
  readonly isStress: boolean;
}

/**
 * The "What's left if rates misbehave" view (story HB-6 entry 5): the bars above plus the
 * stress check. The check subtracts usual spending from the stress row's left and passes
 * only when what survives is ≥ 0 — with spending unknown (or the empty planner) never a
 * pass. The stress rate equals the lender card's "tests at" figure whenever the hero exists.
 */
export interface HomeBuyingStressView {
  /** Plan rate plus the buffer chip, one decimal string — "6.5" + "3" → "9.5". */
  readonly stressAnnualRatePercent: string;
  /** The effective assessment-buffer chip value — "3" unless the body overrides it. */
  readonly bufferPercentagePoints: string;
  readonly survivesRateJump: boolean;
  /** The stress row's left − usual spending; null when spending is unknown. */
  readonly leftAfterSpendingMonthlyCents: number | null;
  /** Request-order scenario rows with the hatched stress row appended last. */
  readonly rows: readonly StressRow[];
}

export interface HomeBuyingPlan {
  /** `YYYY-MM-DD`: today by the clock. */
  readonly asOf: string;
  /**
   * `empty`: no shared take-home and none typed — blank inputs prompting to type.
   * `noHeadroom`: take-home covers neither the assessed living costs and commitments — the
   * lender-style hero borrows $0, a warning, not a hero.
   */
  readonly status: "empty" | "noHeadroom" | "ok";
  readonly inputs: HomeBuyingInputsView;
  readonly hero: HomeBuyingHero | null;
  /** The lender assumptions and workings; `null` only in the empty planner. */
  readonly lender: HomeBuyingLenderView | null;
  readonly calculator: HomeBuyingCalculator;
  /** The household pay calendar's next pay date (`YYYY-MM-DD`); null with no shared anchor. */
  readonly nextPayDate: string | null;
  /**
   * One row per requested scenario, in request order (story HB-8 entry 4). The key is absent
   * when the request carried no `scenarios` — the 15.1/15.3 response stays byte-identical.
   */
  readonly scenarios?: readonly ScenarioRow[];
  /**
   * The rate-stress bars and check (story HB-6 entry 5). Like the scenario rows, the key is
   * present exactly when the request carried `scenarios`; a body without them answers the
   * same bytes as before this view existed.
   */
  readonly stress?: HomeBuyingStressView;
}

/** The monthly figure from shared pay anchors: each net annualised (fortnightly ×26, monthly
 * ×12 — the forecast's idiom) over 12, rounded once, half-even. */
function monthlyTakeHomeCents(
  anchors: readonly {
    readonly cadence: "fortnightly" | "monthly";
    readonly expectedNetCents: number | null;
  }[],
): number {
  let annualIncomeCents = new Decimal(0);
  for (const anchor of anchors) {
    if (anchor.expectedNetCents === null) continue;
    annualIncomeCents = annualIncomeCents.plus(
      new Decimal(anchor.expectedNetCents).times(anchor.cadence === "fortnightly" ? 26 : 12),
    );
  }
  return annualIncomeCents.dividedBy(12).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber();
}

/** The DTI base (story 15.3): each usable anchor's *gross* annualised — fortnightly ×26,
 * monthly ×12, the idiom above — summed in whole cents, no division to round. */
function annualGrossIncomeCents(
  anchors: readonly {
    readonly cadence: "fortnightly" | "monthly";
    readonly expectedGrossCents: number | null;
  }[],
): number {
  let annualIncomeCents = new Decimal(0);
  for (const anchor of anchors) {
    if (anchor.expectedGrossCents === null) continue;
    annualIncomeCents = annualIncomeCents.plus(
      new Decimal(anchor.expectedGrossCents).times(anchor.cadence === "fortnightly" ? 26 : 12),
    );
  }
  return annualIncomeCents.toNumber();
}

/**
 * `planning.homeBuying`: the borrowing hero on shared data. Take-home is the usable pay anchors
 * annualised to the month; usual spending is categorised shared-visible expense over the last
 * 6 closed calendar months ÷ 6; the deposit is the shared deposit goal, else the shared savings
 * pool; the default rate is the first shared home loan with terms and a rate series, current as
 * of today. Each typed input beats its default and relabels itself "typed". The hero is the
 * lender-style estimate (story 15.3, HB-1): assessed living is the higher of usual spending and
 * this FY's HEM monthly, commitments are a percent a month of the shared card limits, the
 * headroom is tested at the scenario rate plus a buffer, and the answer is capped at a multiple
 * of annual gross income — all overridable by the assumption chips. The simple borrowing answer
 * survives beside it for the "Simple calculator" tile. Compute-only; nothing persists.
 */
export function homeBuying(ctx: UseCaseContext, input: HomeBuyingInput = {}): HomeBuyingPlan {
  const parsed = parseInput(homeBuyingInput, input);
  const viewer = ctx.viewer;
  if (viewer.kind !== "person") throw new AppError("Unauthenticated", "Sign in first");

  const today = ctx.clock.today();
  const todayStr = today.toString();
  const reads = ctx.uow.read((repos) => {
    // Every gate is the shared scope (AD-28): these rows are the both-partners intersection,
    // so the viewer below only picks the SQL clause it never varies on.
    const accounts = repos.accounts.listShared();
    const sharedIds = new Set<string>(accounts.map((a) => a.id));
    // A pay anchor whose deposit account has closed brings no money in (HB-5's take-home reads
    // only live accounts); the shared accounts are already loaded, so gate on them here.
    const openIds = new Set<string>(accounts.filter((a) => a.closedOn === null).map((a) => a.id));
    const anchors = repos.payAnchors.listShared().filter((a) => openIds.has(a.accountId));
    const householdAnchor = repos.payAnchors.findHouseholdAnchor();
    // The deposit default: the shared goal whose name says deposit, else the shared pool.
    const depositGoal = repos.goals.listShared().find((g) => /deposit/i.test(g.name)) ?? null;
    const goalCurrentCents = depositGoal
      ? repos.goalAllocations.sumForGoal(viewer, depositGoal.id) -
        repos.goalAdjustments.sumActiveForGoal(viewer, depositGoal.id)
      : null;
    let poolCents = 0;
    for (const a of accounts) {
      if (!a.isSavings || a.closedOn !== null) continue;
      poolCents += repos.balanceSnapshots.balanceAsOf(viewer, a.id, todayStr) ?? 0;
    }
    // Usual spending: categorised shared-beneficiary expense over the last six closed calendar
    // months, today's month excluded (the budget suggestion's "closed periods" and shared-budget
    // reads). The split's own category and `shared` beneficiary gate it, not the header.
    const range = {
      from: today.with({ day: 1 }).subtract({ months: 6 }).toString(),
      to: today.with({ day: 1 }).subtract({ days: 1 }).toString(),
    };
    const sharedSpendCents = repos.transactions.sharedCategorisedSpendCents(
      viewer,
      todayStr,
      range,
    );
    // The default rate: the first shared home loan (oldest, in list order) that has terms, on
    // its rate series as of today — the loan schedule's current-rate idiom. A series whose rows
    // all start in the future names no current rate, so try the next loan.
    let sharedRate: string | null = null;
    for (const a of accounts) {
      if (a.type !== "home_loan" || a.closedOn !== null) continue;
      if (repos.loans.findTerms(a.id) === undefined) continue;
      let current: string | null = null;
      for (const row of repos.loans.listRateChanges(a.id)) {
        if (row.effectiveFrom > todayStr) break;
        current = row.rate;
      }
      if (current === null) continue;
      sharedRate = current;
      break;
    }
    // The lender reads (story 15.3): the open shared credit-card limits a lender would count,
    // and the current FY's hand-entered HEM benchmark (annual cents, null while unset). A
    // private card's limit is not in the shared rows, so it never counts.
    let sharedCardLimitsCents = 0;
    for (const a of accounts) {
      if (a.type !== "credit_card" || a.closedOn !== null || a.creditLimitCents === null) continue;
      sharedCardLimitsCents += a.creditLimitCents;
    }
    const fyYear = Number(fyOf(today).label.slice(2));
    const hemRow = repos.fyConfig.get(fyYear, "hem");
    const hemValue = hemRow === undefined ? undefined : parseFyConfigValue("hem", hemRow.valueJson);
    const hemAnnualCents = typeof hemValue === "number" ? hemValue : null;
    return {
      anchors,
      householdAnchor,
      sharedIds,
      depositGoal,
      goalCurrentCents,
      poolCents,
      sharedSpendCents,
      sharedRate,
      sharedCardLimitsCents,
      hemAnnualCents,
    };
  });

  // Resolved inputs: typed beats pulled, and the tag records which it was. A null figure has no
  // tag — nothing was measured and nothing was typed, so the page shows a blank field.
  // No usable pay anchor and no typed figure leaves the take-home null — the empty planner.
  let takeHomeMonthlyCents: number | null;
  let takeHomeTag: HomeBuyingSource | null;
  if (parsed.takeHomeFortnightlyCents !== undefined) {
    takeHomeMonthlyCents = fortnightlyToMonthlyCents(parsed.takeHomeFortnightlyCents);
    takeHomeTag = "typed";
  } else if (reads.anchors.length === 0) {
    takeHomeMonthlyCents = null;
    takeHomeTag = null;
  } else {
    takeHomeMonthlyCents = monthlyTakeHomeCents(reads.anchors);
    takeHomeTag = "fromPangolin";
  }
  const empty = takeHomeMonthlyCents === null;
  // With no income there is nothing to spend against: the spending field stays blank too, and
  // the page prompts for both (the empty planner).
  let usualSpendingMonthlyCents: number | null;
  let usualSpendingTag: HomeBuyingSource | null;
  if (parsed.usualSpendingMonthlyCents !== undefined) {
    usualSpendingMonthlyCents = parsed.usualSpendingMonthlyCents;
    usualSpendingTag = "typed";
  } else if (empty) {
    usualSpendingMonthlyCents = null;
    usualSpendingTag = null;
  } else {
    usualSpendingMonthlyCents = new Decimal(reads.sharedSpendCents)
      .dividedBy(6)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
      .toNumber();
    usualSpendingTag = "fromPangolin";
  }
  // The deposit default: the goal when one exists (even at zero), else a pool that holds money;
  // with neither the field is blank and asks to be typed.
  let depositCents: number | null;
  let depositTag: HomeBuyingSource | null;
  if (parsed.depositCents !== undefined) {
    depositCents = parsed.depositCents;
    depositTag = "typed";
  } else if (reads.goalCurrentCents !== null) {
    depositCents = reads.goalCurrentCents;
    depositTag = "fromPangolin";
  } else if (reads.poolCents > 0) {
    depositCents = reads.poolCents;
    depositTag = "fromPangolin";
  } else {
    depositCents = null;
    depositTag = null;
  }
  const depositSource =
    parsed.depositCents !== undefined
      ? null
      : (reads.depositGoal?.name ?? (reads.poolCents > 0 ? "savings pool" : null));
  const homeCostsMonthlyCents = parsed.homeCostsMonthlyCents ?? 0;
  const termYears = parsed.termYears ?? DEFAULT_TERM_YEARS;
  const termMonths = termYears * 12;
  const annualRatePercent =
    parsed.annualRatePercent ?? reads.sharedRate ?? FALLBACK_ANNUAL_RATE_PERCENT;
  const rateTag: HomeBuyingSource =
    parsed.annualRatePercent !== undefined || reads.sharedRate === null ? "typed" : "fromPangolin";

  // The next pay date, lined to the household pay calendar: the designated household anchor
  // when its deposit account is shared, else the first shared anchor.
  const payAnchor =
    reads.householdAnchor !== undefined && reads.sharedIds.has(reads.householdAnchor.accountId)
      ? reads.householdAnchor
      : reads.anchors[0];
  let nextPayDate: string | null = null;
  if (payAnchor !== undefined) {
    const calendar = resolvePayCalendar(ctx, payAnchor);
    const upcoming = calendar
      .periodsBetween(today, today.add({ days: 59 }))
      .find((period) => Temporal.PlainDate.compare(period.expectedPayDate, today) >= 0);
    if (upcoming !== undefined) nextPayDate = upcoming.expectedPayDate.toString();
  }

  // The hero (story 15.3, HB-1): the lender-style figure always headlines. The simple walk
  // survives beside it for the "Simple calculator" tile. The assessment rate only ever tests the
  // headroom; repayments, the place line and left-for-actual-life ride the FINAL borrow at the
  // scenario rate through the same machinery as before. Status keys off the final borrow.
  let status: HomeBuyingPlan["status"] = "ok";
  let hero: HomeBuyingHero | null = null;
  let heroBorrowCents = 0;
  let simpleBorrowCents = 0;
  let lender: HomeBuyingLenderView | null = null;
  if (takeHomeMonthlyCents === null) {
    status = "empty";
  } else {
    simpleBorrowCents = borrowingPower({
      headroomMonthlyCents:
        takeHomeMonthlyCents - (usualSpendingMonthlyCents ?? 0) - homeCostsMonthlyCents,
      annualRatePercent,
      termMonths,
      startDate: today,
    }).borrowCents;
    lender = {
      ...serviceability({
        takeHomeMonthlyCents,
        usualSpendingMonthlyCents: usualSpendingMonthlyCents ?? 0,
        hemAnnualCents: reads.hemAnnualCents,
        sharedCardLimitsCents: reads.sharedCardLimitsCents,
        // No shared rental income exists yet — entry 6 wires it, and the rent chip rides at 0.
        sharedRentMonthlyCents: 0,
        // The DTI base is the anchors' gross, never the typed take-home: typing an income
        // changes what the household spends from, not what the ATO figures say it earns.
        annualGrossIncomeCents: annualGrossIncomeCents(reads.anchors),
        annualRatePercent,
        termMonths,
        startDate: today,
        bufferPercentagePoints: parsed.bufferPercentagePoints,
        livingExpensesMonthlyCents: parsed.livingExpensesMonthlyCents,
        rentIncludedPercent: parsed.rentIncludedPercent,
        cardRatePercentPerMonth: parsed.cardRatePercentPerMonth,
        dtiMultiple: parsed.dtiMultiple,
      }),
      sharedCardLimitsCents: reads.sharedCardLimitsCents,
      simpleBorrowCents,
    };
    heroBorrowCents = lender.borrowCents;
    if (heroBorrowCents <= 0) {
      status = "noHeadroom";
    } else {
      const repaymentMonthlyCents = repaymentFor({
        amountCents: heroBorrowCents,
        annualRatePercent,
        termMonths,
        startDate: today,
      }).repaymentMonthlyCents;
      const leftForActualLifeMonthlyCents =
        takeHomeMonthlyCents - repaymentMonthlyCents - homeCostsMonthlyCents;
      hero = {
        borrowCents: heroBorrowCents,
        repaymentMonthlyCents,
        repaymentFortnightlyCents: monthlyToFortnightlyCents(repaymentMonthlyCents),
        leftForActualLifeFortnightlyCents: monthlyToFortnightlyCents(leftForActualLifeMonthlyCents),
        leftForActualLifeMonthlyCents,
        placeUpToCents: heroBorrowCents + (depositCents ?? 0),
      };
    }
  }

  // The repayment calculator: any amount, any rate — default to the hero's own borrow.
  const calculatorAmountCents = parsed.calculatorAmountCents ?? heroBorrowCents;
  const calculatorRepaymentMonthlyCents = repaymentFor({
    amountCents: calculatorAmountCents,
    annualRatePercent,
    termMonths,
    startDate: today,
  }).repaymentMonthlyCents;

  // The scenario rows (story HB-8 entry 4, HB-8 "up to three named scenarios side by side"):
  // each card re-runs the hero's own maths at its rate and term — the lender walk (the shared
  // reads, the chips' buffer and DTI cap included) hands the borrow, `repaymentFor` its cost,
  // and left-for-actual-life is the same subtraction as the hero's. The selected scenario
  // duplicates its rate/term top-level, so its row equals the hero — asserted in the tests.
  // `rateVariabilityPercent` rides the row untouched and moves nothing, the 15.3 rent chip's
  // trick. No request array, no response key; the empty planner has nothing to assess, so its
  // rows cost and leave nothing.
  let scenarioRows: ScenarioRow[] | undefined;
  if (parsed.scenarios !== undefined) {
    scenarioRows = parsed.scenarios.map((scenario) => {
      const scenarioTermMonths = scenario.termYears * 12;
      const scenarioBorrowCents =
        takeHomeMonthlyCents === null
          ? 0
          : serviceability({
              takeHomeMonthlyCents,
              usualSpendingMonthlyCents: usualSpendingMonthlyCents ?? 0,
              hemAnnualCents: reads.hemAnnualCents,
              sharedCardLimitsCents: reads.sharedCardLimitsCents,
              // Shared rent is entry 6's story — 0 here, exactly as in the hero call.
              sharedRentMonthlyCents: 0,
              annualGrossIncomeCents: annualGrossIncomeCents(reads.anchors),
              annualRatePercent: scenario.annualRatePercent,
              termMonths: scenarioTermMonths,
              startDate: today,
              bufferPercentagePoints: parsed.bufferPercentagePoints,
              livingExpensesMonthlyCents: parsed.livingExpensesMonthlyCents,
              rentIncludedPercent: parsed.rentIncludedPercent,
              cardRatePercentPerMonth: parsed.cardRatePercentPerMonth,
              dtiMultiple: parsed.dtiMultiple,
            }).borrowCents;
      const scenarioRepaymentMonthlyCents = repaymentFor({
        amountCents: scenarioBorrowCents,
        annualRatePercent: scenario.annualRatePercent,
        termMonths: scenarioTermMonths,
        startDate: today,
      }).repaymentMonthlyCents;
      const scenarioLeftMonthlyCents =
        takeHomeMonthlyCents === null
          ? 0
          : takeHomeMonthlyCents - scenarioRepaymentMonthlyCents - homeCostsMonthlyCents;
      return {
        name: scenario.name,
        annualRatePercent: scenario.annualRatePercent,
        termYears: scenario.termYears,
        rateVariabilityPercent: scenario.rateVariabilityPercent ?? null,
        repaymentMonthlyCents: scenarioRepaymentMonthlyCents,
        leftForActualLifeFortnightlyCents: monthlyToFortnightlyCents(scenarioLeftMonthlyCents),
      };
    });
  }

  // The rate-stress table (story HB-6 entry 5, HB-6 "What's left if rates misbehave" +
  // "Stress check"): one bar per scenario rate plus the hatched stress row, every bar the
  // SAME loan — the hero's borrow clamped ≥ 0 over the top-level term — so only the rate
  // moves ("Every row keeps the same loan"). Row figures are monthly and BEFORE usual
  // spending; only the check subtracts spending, and it passes only when what is left at
  // the stress rate is ≥ 0. The stress rate is the plan rate plus the buffer chip in the
  // same precision-40 half-even context `serviceability` adds the buffer in, so it equals
  // the lender card's "tests at" figure whenever the hero exists. Gated on `scenarios`
  // exactly like 15.4's rows; the
  // empty planner keeps the scenario-row convention (take-home null → 0 figures, never a
  // pass). `repaymentFor` is 15.1's oracle — nothing new is computed here, and nothing
  // persists.
  let stress: HomeBuyingStressView | undefined;
  if (parsed.scenarios !== undefined) {
    const bufferPercentagePoints =
      parsed.bufferPercentagePoints ?? SERVICEABILITY_DEFAULTS.bufferPercentagePoints;
    const stressAnnualRatePercent = new StressDecimal(annualRatePercent)
      .plus(bufferPercentagePoints)
      .toString();
    const stressLoanCents = Math.max(heroBorrowCents, 0);
    const leftAtRate = (rowRate: string): number => {
      if (takeHomeMonthlyCents === null) return 0;
      return (
        takeHomeMonthlyCents -
        repaymentFor({
          amountCents: stressLoanCents,
          annualRatePercent: rowRate,
          termMonths,
          startDate: today,
        }).repaymentMonthlyCents -
        homeCostsMonthlyCents
      );
    };
    const stressLeftMonthlyCents = leftAtRate(stressAnnualRatePercent);
    const leftAfterSpendingMonthlyCents =
      usualSpendingMonthlyCents === null
        ? null
        : stressLeftMonthlyCents - usualSpendingMonthlyCents;
    stress = {
      stressAnnualRatePercent,
      bufferPercentagePoints,
      survivesRateJump:
        takeHomeMonthlyCents !== null &&
        leftAfterSpendingMonthlyCents !== null &&
        leftAfterSpendingMonthlyCents >= 0,
      leftAfterSpendingMonthlyCents,
      rows: [
        ...parsed.scenarios.map((scenario) => ({
          annualRatePercent: scenario.annualRatePercent,
          leftMonthlyCents: leftAtRate(scenario.annualRatePercent),
          isStress: false,
        })),
        {
          annualRatePercent: stressAnnualRatePercent,
          leftMonthlyCents: stressLeftMonthlyCents,
          isStress: true,
        },
      ],
    };
  }

  return {
    asOf: todayStr,
    status,
    inputs: {
      takeHomeMonthlyCents,
      takeHomeFortnightlyCents:
        takeHomeMonthlyCents === null ? null : monthlyToFortnightlyCents(takeHomeMonthlyCents),
      usualSpendingMonthlyCents,
      depositCents,
      homeCostsMonthlyCents,
      termYears,
      annualRatePercent,
      todayAnnualRatePercent: reads.sharedRate ?? FALLBACK_ANNUAL_RATE_PERCENT,
      tags: {
        takeHome: takeHomeTag,
        usualSpending: usualSpendingTag,
        deposit: depositTag,
        rate: rateTag,
      },
      depositSource,
    },
    hero,
    lender,
    calculator: {
      amountCents: calculatorAmountCents,
      annualRatePercent,
      repaymentMonthlyCents: calculatorRepaymentMonthlyCents,
      repaymentFortnightlyCents: monthlyToFortnightlyCents(calculatorRepaymentMonthlyCents),
    },
    nextPayDate,
    ...(scenarioRows === undefined ? {} : { scenarios: scenarioRows }),
    ...(stress === undefined ? {} : { stress }),
  };
}
