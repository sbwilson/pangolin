// `planning.homeBuying` (story 15.1): the borrowing hero on shared data. Fixtures are hand
// computed in the comments; every derived cent is pinned. Partner parity — A and B get the same
// plan, and A's private rows move nothing — is asserted on the whole response, not on parts.
import { mortgageSchedule } from "@pangolin/domain";
import type { Id } from "@pangolin/shared";
import { Temporal } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import type {
  AccountOwnerRow,
  AccountRow,
  BalanceSnapshotRow,
  CategoryGroupRow,
  CategoryRow,
  GoalAdjustmentRow,
  GoalAllocationRow,
  GoalDrawdownRow,
  GoalRow,
  LoanRateChangeRow,
  LoanTermsRow,
  PayAnchorRow,
  PersonRow,
  SplitRow,
  TransactionRow,
} from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { manualClock, memoryContext } from "../testing/fixtures.ts";
import { personViewer } from "../viewer.ts";
import { homeBuying } from "./home-buying.ts";

const T = "2026-01-01T09:00:00Z";
const AUTH = Temporal.Instant.from(T);
const A = "person-a" as Id<"Person">;
const B = "person-b" as Id<"Person">;

const account = (
  id: string,
  type: AccountRow["type"],
  isPrivate: boolean,
  isSavings = false,
): AccountRow => ({
  id: id as Id<"Account">,
  name: id,
  type,
  currency: "AUD",
  isPrivate,
  institutionId: null,
  openedOn: null,
  closedOn: null,
  isSavings,
  lowBalanceThresholdCents: 0,
  creditLimitCents: null,
  createdAt: T,
  updatedAt: T,
});

const owner = (accountId: string, personId: string, shareBp: number): AccountOwnerRow => ({
  accountId: accountId as Id<"Account">,
  personId: personId as Id<"Person">,
  shareBp,
  createdAt: T,
  updatedAt: T,
});

const payAnchor = (
  personId: Id<"Person">,
  accountId: string,
  expectedNetCents: number,
): PayAnchorRow => ({
  id: `anchor-${personId}` as Id<"PayAnchor">,
  personId,
  accountId: accountId as Id<"Account">,
  cadence: "fortnightly",
  dayOfMonth: null,
  anchorDate: "2026-07-01",
  alignment: "calendar",
  expectedNetCents,
  expectedGrossCents: expectedNetCents + 50_000,
  createdAt: T,
  updatedAt: T,
});

const snapshot = (
  accountId: string,
  balanceCents: number,
  asOf = "2026-07-15",
): BalanceSnapshotRow => ({
  id: `snap-${accountId}-${asOf}` as Id<"BalanceSnapshot">,
  accountId: accountId as Id<"Account">,
  asOf,
  balanceCents,
  source: "manual",
  importBatchId: null,
  createdAt: T,
  updatedAt: T,
});

/** One spend on "everyday": a single shared-beneficiary outflow (negative, expense). Uncategorised
 * ones exist on purpose — the usual-spending read ignores them. */
let txnN = 0;
const spend = (
  postedOn: string,
  amountCents: number,
  categorised = true,
): [TransactionRow, SplitRow] => {
  txnN += 1;
  const id = `txn-${txnN}` as Id<"Transaction">;
  const row: TransactionRow = {
    id,
    accountId: "everyday" as Id<"Account">,
    postedOn,
    amountCents: -amountCents,
    descriptionRaw: `spend ${txnN}`,
    payeeId: null,
    status: "posted",
    externalId: null,
    fingerprint: `fp:${txnN}`,
    fingerprintVersion: 1,
    importId: null,
    performedBy: null,
    transferGroupId: null,
    needsReview: false,
    isHidden: false,
    nameHiddenBy: null,
    nameHiddenUntil: null,
    notes: null,
    createdAt: T,
    updatedAt: T,
  };
  const split: SplitRow = {
    id: `split-${txnN}` as Id<"Split">,
    transactionId: id,
    amountCents: -amountCents,
    categoryId: categorised ? ("groceries" as Id<"Category">) : null,
    activityId: null,
    beneficiary: "shared",
    propertyId: null,
    taxCategoryId: null,
    deductibleBp: null,
    memo: null,
    categorySource: null,
    activitySource: null,
    taxCategorySource: null,
    beneficiarySource: null,
    deductibleBpSource: null,
    createdAt: T,
    updatedAt: T,
  };
  return [row, split];
};

/**
 * The world: both partners paid fortnightly ($3,850 + $3,200 net) into "everyday"; $30,000 of
 * *categorised* shared spend across two months inside Jan–Jun 2026, plus decoys the usual-spending
 * read must ignore — $2,500 uncategorised in April and $9,999.99 in the open July; a shared
 * "House deposit" goal at $6,000 less a $1,000 active drawdown = $5,000; a $9,000 shared
 * savings pool; and "homeLoan", the shared loan whose rate series reads 6.5% today (7% is
 * future-dated). Clock: 2026-07-15.
 */
function seeded() {
  const clock = manualClock("2026-07-15T10:00:00Z");
  const { ctx, uow } = memoryContext(personViewer(A, AUTH), clock);
  const people: PersonRow[] = [
    {
      id: A,
      displayName: "Alex",
      colour: "#2563eb",
      createdAt: T,
      updatedAt: T,
      deletedAt: null,
      userId: "user-a",
    },
    {
      id: B,
      displayName: "Bailey",
      colour: "#9c4277",
      createdAt: T,
      updatedAt: T,
      deletedAt: null,
      userId: "user-b",
    },
  ];
  const goal: GoalRow = {
    id: "goal-deposit" as Id<"Goal">,
    personId: null,
    name: "House deposit",
    targetCents: 10_000_000,
    targetDate: null,
    priority: 1,
    kind: "flexible",
    isEmergencyFund: false,
    completedAt: null,
    createdAt: T,
    updatedAt: T,
  };
  uow.state.people = people;
  uow.state.settings = { ...uow.state.settings, householdPayAnchorPersonId: A };
  uow.state.accounts.push(
    account("everyday", "transaction", false),
    account("savings", "savings", false, true),
    account("homeLoan", "home_loan", false),
  );
  uow.state.accountOwners.push(
    owner("everyday", "person-a", 5000),
    owner("everyday", "person-b", 5000),
    owner("savings", "person-a", 5000),
    owner("savings", "person-b", 5000),
    owner("homeLoan", "person-a", 5000),
    owner("homeLoan", "person-b", 5000),
  );
  uow.state.categoryGroups.push({
    id: "grp-food" as Id<"CategoryGroup">,
    name: "Food",
    kind: "expense",
    sort: 1,
    createdAt: T,
    updatedAt: T,
  });
  uow.state.categories.push({
    id: "groceries" as Id<"Category">,
    groupId: "grp-food" as Id<"CategoryGroup">,
    name: "Groceries",
    isFixedCost: false,
    createdAt: T,
    updatedAt: T,
  });
  uow.state.payAnchors.push(payAnchor(A, "everyday", 385_000), payAnchor(B, "everyday", 320_000));
  uow.state.balanceSnapshots.push(snapshot("savings", 900_000), snapshot("everyday", 400_000));
  uow.state.goals.push(goal);
  const allocation: GoalAllocationRow = {
    id: "alloc-1" as Id<"GoalAllocation">,
    goalId: goal.id,
    periodStart: "2026-01-01",
    allocatedCents: 600_000,
    createdAt: T,
  };
  const drawdown: GoalDrawdownRow = {
    id: "dd-1" as Id<"GoalDrawdown">,
    personId: null,
    reason: "large_purchase",
    label: "Car repair",
    amountCents: 100_000,
    transactionId: null,
    createdBy: A,
    createdAt: T,
    undoneAt: null,
  };
  const adjustment: GoalAdjustmentRow = {
    id: "adj-1" as Id<"GoalAdjustment">,
    drawdownId: drawdown.id,
    goalId: goal.id,
    amountCents: 100_000,
  };
  uow.state.goalAllocations.push(allocation);
  uow.state.goalDrawdowns.push(drawdown);
  uow.state.goalAdjustments.push(adjustment);
  const terms: LoanTermsRow = {
    accountId: "homeLoan" as Id<"Account">,
    lender: "Harbour",
    loanType: "principal_and_interest",
    borrowedCents: 60_000_000,
    startOn: "2024-03-01",
    termMonths: 360,
    repaymentCents: 400_000,
    repaymentCadence: "monthly",
    comparisonRate: null,
    yearlyExtraCapCents: null,
    offsetAccountId: null,
    createdAt: T,
    updatedAt: T,
  };
  uow.state.loanTerms.push(terms);
  const rate = (effectiveFrom: string, ratePercent: string): LoanRateChangeRow => ({
    id: `rate-${effectiveFrom}` as Id<"LoanRateChange">,
    accountId: "homeLoan" as Id<"Account">,
    effectiveFrom,
    rate: ratePercent,
    createdAt: T,
    updatedAt: T,
  });
  uow.state.loanRateChanges.push(
    rate("2024-03-01", "6"),
    rate("2026-01-01", "6.5"),
    rate("2026-09-01", "7"),
  );
  const [t1, s1] = spend("2026-03-10", 1_500_000);
  const [t2, s2] = spend("2026-05-10", 1_500_000);
  const [t3, s3] = spend("2026-07-10", 999_999); // July is open — outside the six closed months
  const [t4, s4] = spend("2026-04-10", 250_000, false); // uncategorised — never spending
  uow.state.transactions.push(t1, t2, t3, t4);
  uow.state.splits.push(s1, s2, s3, s4);
  return { ctx, uow };
}

/** The same chair as the other partner: one clock, one id source, one uow, a second viewer. */
function asPartner(ctx: ReturnType<typeof seeded>["ctx"]) {
  return { ...ctx, viewer: personViewer(B, AUTH) };
}

describe("homeBuying", () => {
  it("derives take-home, spending, deposit and rate from the shared data", () => {
    const { ctx } = seeded();
    const plan = homeBuying(ctx, {});
    expect(plan.asOf).toBe("2026-07-15");
    expect(plan.status).toBe("ok");
    // (385 000 + 320 000) × 26 ÷ 12 = 18 330 000 ÷ 12 = 1 527 500 exactly.
    expect(plan.inputs.takeHomeMonthlyCents).toBe(1_527_500);
    // The field's fortnight: 1 527 500 × 12 ÷ 26 = 705 000 exactly.
    expect(plan.inputs.takeHomeFortnightlyCents).toBe(705_000);
    // 3 000 000 of categorised spend over the six closed months Jan–Jun 2026 = 500 000 a month.
    // The uncategorised April spend and the open July spend never enter the measurement.
    expect(plan.inputs.usualSpendingMonthlyCents).toBe(500_000);
    // Goal path: 600 000 allocated − 100 000 active drawdown.
    expect(plan.inputs.depositCents).toBe(500_000);
    expect(plan.inputs.depositSource).toBe("House deposit");
    expect(plan.inputs.homeCostsMonthlyCents).toBe(0);
    expect(plan.inputs.termYears).toBe(30);
    // Rate in force on 2026-07-15: 6.5 (the 7% change is future-dated).
    expect(plan.inputs.annualRatePercent).toBe("6.5");
    expect(plan.inputs.tags).toEqual({
      takeHome: "fromPangolin",
      usualSpending: "fromPangolin",
      deposit: "fromPangolin",
      rate: "fromPangolin",
    });
    // Headroom 1 527 500 − 500 000 − 0 = 1 027 500; the fortnight is ×12÷26 = 474 230.77 → 474 231.
    expect(plan.hero).not.toBeNull();
    const hero = plan.hero!;
    expect(hero.repaymentMonthlyCents).toBe(1_027_500);
    expect(hero.repaymentFortnightlyCents).toBe(474_231);
    // Left for actual life, before usual spending: 1 527 500 − 1 027 500 = 500 000 a month,
    // ×12÷26 = 230 769.23 → 230 769 a fortnight.
    expect(hero.leftForActualLifeMonthlyCents).toBe(500_000);
    expect(hero.leftForActualLifeFortnightlyCents).toBe(230_769);
    expect(hero.placeUpToCents).toBe(hero.borrowCents + 500_000);
    // The walk itself is the oracle: the pinned borrow clears 360 months, one cent more does not.
    expect(hero.borrowCents).toBeGreaterThan(150_000_000);
    const clears = (principalCents: number): boolean => {
      try {
        return (
          mortgageSchedule({
            principalCents,
            annualRatePercent: "6.5",
            monthlyRepaymentCents: 1_027_500,
            startDate: Temporal.PlainDate.from("2026-07-15"),
          }).monthsToPayoff <= 360
        );
      } catch (error) {
        if (error instanceof RangeError) return false;
        throw error;
      }
    };
    expect(clears(hero.borrowCents)).toBe(true);
    expect(clears(hero.borrowCents + 1)).toBe(false);
    // The household pay calendar: a 2026-07-01 fortnightly anchor makes today a pay day.
    expect(plan.nextPayDate).toBe("2026-07-15");
  });

  it("is byte-identical for both partners, and A's private rows move nothing", () => {
    const { ctx, uow } = seeded();
    const asA = JSON.stringify(homeBuying(ctx, {}));
    const asB = JSON.stringify(homeBuying(asPartner(ctx), {}));
    expect(asB).toBe(asA);

    // A goes private: an account with an anchor, a personal deposit goal, and a private pool.
    uow.state.accounts.push(
      account("secret", "transaction", true),
      account("pots", "savings", true, true),
    );
    uow.state.accountOwners.push(
      owner("secret", "person-a", 10_000),
      owner("pots", "person-a", 10_000),
    );
    uow.state.payAnchors.push(payAnchor(A, "secret", 9_999_900));
    uow.state.goals.push({
      id: "goal-secret" as Id<"Goal">,
      personId: A,
      name: "Secret deposit fund",
      targetCents: 50_000_000,
      targetDate: null,
      priority: 0,
      kind: "flexible",
      isEmergencyFund: false,
      completedAt: null,
      createdAt: T,
      updatedAt: T,
    });
    uow.state.balanceSnapshots.push(snapshot("pots", 7_000_000));

    expect(JSON.stringify(homeBuying(ctx, {}))).toBe(asA);
    expect(JSON.stringify(homeBuying(asPartner(ctx), {}))).toBe(asA);
  });

  it("typed inputs beat the derived values and relabel themselves", () => {
    const { ctx } = seeded();
    const plan = homeBuying(ctx, {
      takeHomeFortnightlyCents: 650_000,
      usualSpendingMonthlyCents: 90_000,
      depositCents: 250_000,
      homeCostsMonthlyCents: 12_000,
      termYears: 25,
      annualRatePercent: "5.5",
    });
    // 650 000 × 26 ÷ 12 = 1 408 333.33… → 1 408 333.
    expect(plan.inputs.takeHomeMonthlyCents).toBe(1_408_333);
    // …and the echo back to the field lands on 650 000 again: 1 408 333 × 12 ÷ 26 = 649 999.85.
    expect(plan.inputs.takeHomeFortnightlyCents).toBe(650_000);
    expect(plan.inputs.usualSpendingMonthlyCents).toBe(90_000);
    expect(plan.inputs.depositCents).toBe(250_000);
    expect(plan.inputs.depositSource).toBeNull();
    expect(plan.inputs.homeCostsMonthlyCents).toBe(12_000);
    expect(plan.inputs.termYears).toBe(25);
    expect(plan.inputs.annualRatePercent).toBe("5.5");
    expect(plan.inputs.tags).toEqual({
      takeHome: "typed",
      usualSpending: "typed",
      deposit: "typed",
      rate: "typed",
    });
    // Headroom 1 408 333 − 90 000 − 12 000 = 1 306 333; what is left for actual life, before
    // spending, is 1 408 333 − 1 306 333 − 12 000 = 90 000 a month.
    expect(plan.hero!.repaymentMonthlyCents).toBe(1_306_333);
    expect(plan.hero!.leftForActualLifeMonthlyCents).toBe(90_000);
  });

  it("falls back to the constant rate when no shared loan names one", () => {
    const { ctx, uow } = seeded();
    uow.state.loanTerms.length = 0;
    uow.state.loanRateChanges.length = 0;
    const plan = homeBuying(ctx, {});
    expect(plan.inputs.annualRatePercent).toBe("6.09");
    expect(plan.inputs.tags.rate).toBe("typed");
  });

  it("no headroom borrows nothing and shows no hero", () => {
    const { ctx } = seeded();
    const plan = homeBuying(ctx, {
      takeHomeFortnightlyCents: 200_000, // ×26÷12 = 433 333 a month
      usualSpendingMonthlyCents: 500_000,
    });
    expect(plan.status).toBe("noHeadroom");
    expect(plan.hero).toBeNull();
    expect(plan.inputs.depositCents).toBe(500_000);
    expect(plan.calculator.amountCents).toBe(0);
    expect(plan.calculator.repaymentMonthlyCents).toBe(0);
  });

  it("names no current rate when every rate row is future-dated", () => {
    const { ctx, uow } = seeded();
    // A series that starts after today is not a rate the loan carries now, so the loan is
    // passed over and the fallback answers, tagged "typed".
    uow.state.loanRateChanges.length = 0;
    uow.state.loanRateChanges.push({
      id: "rate-future" as Id<"LoanRateChange">,
      accountId: "homeLoan" as Id<"Account">,
      effectiveFrom: "2026-09-01",
      rate: "7",
      createdAt: T,
      updatedAt: T,
    });
    const plan = homeBuying(ctx, {});
    expect(plan.inputs.annualRatePercent).toBe("6.09");
    expect(plan.inputs.tags.rate).toBe("typed");
  });

  it("skips a pay anchor whose deposit account has closed", () => {
    const { ctx, uow } = seeded();
    // Both anchors pay into "everyday"; close it and the take-home has nothing to stand on.
    const accounts = uow.state.accounts.map((a) =>
      a.id === "everyday" ? { ...a, closedOn: "2026-06-30" } : a,
    );
    uow.state.accounts.length = 0;
    uow.state.accounts.push(...accounts);
    const plan = homeBuying(ctx, {});
    expect(plan.status).toBe("empty");
    expect(plan.inputs.takeHomeMonthlyCents).toBeNull();
    // Typing an income starts it again — the closed account is only out of the derived read.
    expect(homeBuying(ctx, { takeHomeFortnightlyCents: 650_000 }).status).toBe("ok");
  });

  it("leaves the deposit blank with neither a goal nor a savings pool", () => {
    const { ctx, uow } = seeded();
    uow.state.goals.length = 0;
    uow.state.goalAllocations.length = 0;
    uow.state.goalAdjustments.length = 0;
    uow.state.balanceSnapshots.length = 0; // a $0 pool is no deposit to echo
    const plan = homeBuying(ctx, {});
    expect(plan.status).toBe("ok");
    expect(plan.inputs.depositCents).toBeNull();
    expect(plan.inputs.tags.deposit).toBeNull();
    expect(plan.inputs.depositSource).toBeNull();
    // The place is the borrow alone: nothing backs it until someone types.
    expect(plan.hero!.placeUpToCents).toBe(plan.hero!.borrowCents);
    // A typed deposit starts the deposit line again.
    const typed = homeBuying(ctx, { depositCents: 100_000 });
    expect(typed.inputs.depositCents).toBe(100_000);
    expect(typed.inputs.tags.deposit).toBe("typed");
  });

  it("no shared pay and nothing typed is the empty planner", () => {
    const { ctx, uow } = seeded();
    uow.state.payAnchors.length = 0;
    uow.state.settings = { ...uow.state.settings, householdPayAnchorPersonId: null };
    const plan = homeBuying(ctx, {});
    expect(plan.status).toBe("empty");
    expect(plan.inputs.takeHomeMonthlyCents).toBeNull();
    expect(plan.inputs.takeHomeFortnightlyCents).toBeNull();
    // With no income there is nothing to spend against: the spending field is blank and tagless.
    expect(plan.inputs.usualSpendingMonthlyCents).toBeNull();
    expect(plan.inputs.tags).toEqual({
      takeHome: null,
      usualSpending: null,
      deposit: "fromPangolin",
      rate: "fromPangolin",
    });
    expect(plan.hero).toBeNull();
    expect(plan.nextPayDate).toBeNull();
    // Typing the income starts the planner working.
    const typed = homeBuying(ctx, { takeHomeFortnightlyCents: 650_000 });
    expect(typed.status).toBe("ok");
    expect(typed.inputs.takeHomeMonthlyCents).toBe(1_408_333);
    expect(typed.inputs.usualSpendingMonthlyCents).toBe(500_000);
  });

  it("answers the repayment calculator, defaulting to the hero's borrow", () => {
    const { ctx } = seeded();
    const base = homeBuying(ctx, {});
    expect(base.calculator.amountCents).toBe(base.hero!.borrowCents);
    expect(base.calculator.repaymentMonthlyCents).toBeGreaterThan(0);

    // $120,000.00 over 10 years at 0%: 12 000 000 ÷ 120 = 100 000 cents a month; fortnightly
    // 100 000 × 12 ÷ 26 = 46 153.85 → 46 154.
    const calc = homeBuying(ctx, {
      annualRatePercent: "0",
      termYears: 10,
      calculatorAmountCents: 12_000_000,
    });
    expect(calc.calculator.repaymentMonthlyCents).toBe(100_000);
    expect(calc.calculator.repaymentFortnightlyCents).toBe(46_154);
  });

  it("rejects malformed bodies with Validation", () => {
    const { ctx } = seeded();
    expect(() => homeBuying(ctx, { annualRatePercent: "6.09abc" })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { depositCents: 12.5 })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { homeCostsMonthlyCents: -1 })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { lenderBuffer: 3 } as never)).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
  });

  it("asks non-people to sign in first", () => {
    const { ctx, uow } = seeded();
    const system = { ...ctx, viewer: systemViewer("cli:test") };
    expect(() => homeBuying(system, {})).toThrowError(
      expect.objectContaining({ code: "Unauthenticated" }),
    );
    expect(uow.state.audit.length).toBe(0);
  });
});
