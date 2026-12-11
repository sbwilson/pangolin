// `planning.homeBuying` (stories 15.1 + 15.3): the lender-style borrowing hero on shared data.
// Fixtures are hand computed in the comments; every derived cent is pinned. Partner parity — A
// and B get the same plan, and A's private rows move nothing — is asserted on the whole
// response, not on parts.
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
  PropertyRow,
  SplitRow,
  TransactionRow,
} from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { manualClock, memoryContext } from "../testing/fixtures.ts";
import { personViewer } from "../viewer.ts";
import {
  FALLBACK_ANNUAL_RATE_PERCENT,
  type HomeBuyingPropertyCard,
  homeBuying,
} from "./home-buying.ts";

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
    // The lender view (story 15.3): no shared card and no HEM here, so the assessed living cost
    // is the measured spending alone and the commitment is 0. Headroom 1 527 500 − 500 000 − 0
    // = 1 027 500 tested at 6.5 + 3 = 9.5; gross (435 000 + 370 000) × 26 = 20 930 000 a year.
    expect(plan.lender).not.toBeNull();
    const lender = plan.lender!;
    expect(lender.bufferPercentagePoints).toBe("3");
    expect(lender.rentIncludedPercent).toBe("80");
    expect(lender.cardRatePercentPerMonth).toBe("3.8");
    expect(lender.dtiMultiple).toBe("6");
    expect(lender.assessmentRatePercent).toBe("9.5");
    expect(lender.hemMonthlyCents).toBeNull();
    expect(lender.assessedLivingMonthlyCents).toBe(500_000);
    expect(lender.livingCostSource).toBe("yours");
    expect(lender.cardCommitmentMonthlyCents).toBe(0);
    expect(lender.headroomMonthlyCents).toBe(1_027_500);
    expect(lender.dtiCapCents).toBe(125_580_000); // 6 × 20 930 000
    expect(lender.dtiCapped).toBe(false);
    // The serviceable walk is the oracle: it clears 360 months at 9.5 % on the headroom and a
    // cent more principal does not.
    const clears = (principalCents: number, rate: string, repaymentCents: number): boolean => {
      try {
        return (
          mortgageSchedule({
            principalCents,
            annualRatePercent: rate,
            monthlyRepaymentCents: repaymentCents,
            startDate: Temporal.PlainDate.from("2026-07-15"),
          }).monthsToPayoff <= 360
        );
      } catch (error) {
        if (error instanceof RangeError) return false;
        throw error;
      }
    };
    expect(lender.serviceableBorrowCents).toBe(122_197_163);
    expect(clears(lender.serviceableBorrowCents, "9.5", 1_027_500)).toBe(true);
    expect(clears(lender.serviceableBorrowCents + 1, "9.5", 1_027_500)).toBe(false);
    expect(lender.borrowCents).toBe(122_197_163);
    expect(lender.dtiRatioText).toBe("5.8"); // 122 197 163 ÷ 20 930 000 = 5.84… → "5.8"

    expect(plan.hero).not.toBeNull();
    const hero = plan.hero!;
    expect(hero.borrowCents).toBe(lender.borrowCents);
    // The hero's own borrow costs 772 370 a month at the scenario rate 6.5 (the walk's answer,
    // oracle-pinned), ×12÷26 = 356 478 a fortnight; left for actual life 1 527 500 − 772 370
    // = 755 130 a month, 348 522 a fortnight.
    expect(hero.repaymentMonthlyCents).toBe(772_370);
    expect(hero.repaymentFortnightlyCents).toBe(356_478);
    expect(hero.leftForActualLifeMonthlyCents).toBe(755_130);
    expect(hero.leftForActualLifeFortnightlyCents).toBe(348_522);
    expect(hero.placeUpToCents).toBe(hero.borrowCents + 500_000);
    // The simple calculator keeps its own answer beside the hero: headroom 1 027 500 at the
    // scenario rate, the old walk, above 150 000 000 and held by the same identity.
    expect(lender.simpleBorrowCents).toBeGreaterThan(150_000_000);
    expect(clears(lender.simpleBorrowCents, "6.5", 1_027_500)).toBe(true);
    expect(clears(lender.simpleBorrowCents + 1, "6.5", 1_027_500)).toBe(false);
    // The household pay calendar: a 2026-07-01 fortnightly anchor makes today a pay day.
    expect(plan.nextPayDate).toBe("2026-07-15");
  });

  it("is byte-identical for both partners, and A's private rows move nothing", () => {
    const { ctx, uow } = seeded();
    const asA = JSON.stringify(homeBuying(ctx, {}));
    const asB = JSON.stringify(homeBuying(asPartner(ctx), {}));
    expect(asB).toBe(asA);

    // A goes private: an account with an anchor, a personal deposit goal, a private pool, and a
    // private card with a fat limit — none of it may reach the commitment sum.
    uow.state.accounts.push(
      account("secret", "transaction", true),
      account("pots", "savings", true, true),
      { ...account("secretCard", "credit_card", true), creditLimitCents: 7_000_000 },
    );
    uow.state.accountOwners.push(
      owner("secret", "person-a", 10_000),
      owner("pots", "person-a", 10_000),
      owner("secretCard", "person-a", 10_000),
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

    // The scenario rows (story HB-8 entry 4) ride the same shared-scope reads, so a scenario
    // body answers both partners with the same bytes even now that A holds private rows.
    const scenariosBody = {
      annualRatePercent: "6.5",
      termYears: 30,
      scenarios: [
        { name: "A", annualRatePercent: "6", termYears: 30 },
        { name: "B", annualRatePercent: "6.5", termYears: 30 },
        { name: "C", annualRatePercent: "7", termYears: 30 },
      ],
    };
    const asAWithScenarios = JSON.stringify(homeBuying(ctx, scenariosBody));
    expect(JSON.stringify(homeBuying(asPartner(ctx), scenariosBody))).toBe(asAWithScenarios);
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
    // The lender rides the typed inputs: assessment 5.5 + 3 = 8.5; headroom 1 408 333 − 90 000
    // = 1 318 333 walks to 163 721 890 over 300 months (oracle), and the DTI cap 6 × 20 930 000
    // = 125 580 000 trims it. The hero's own borrow then costs 771 172 a month at 5.5 %, so
    // what is left for actual life is 1 408 333 − 771 172 − 12 000 = 625 161 a month.
    expect(plan.lender!.assessmentRatePercent).toBe("8.5");
    expect(plan.lender!.headroomMonthlyCents).toBe(1_318_333);
    expect(plan.lender!.dtiCapped).toBe(true);
    expect(plan.hero!.repaymentMonthlyCents).toBe(771_172);
    expect(plan.hero!.leftForActualLifeMonthlyCents).toBe(625_161);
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
    // The lender view still answers with its workings: the assessed living cost beats the
    // take-home (433 333 − 500 000 = −66 667 a month), so the hero borrows $0, not an error.
    expect(plan.lender).not.toBeNull();
    expect(plan.lender!.headroomMonthlyCents).toBe(-66_667);
    expect(plan.lender!.serviceableBorrowCents).toBe(0);
    expect(plan.lender!.borrowCents).toBe(0);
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
    // Nothing to assess without an income: no lender view either, just the blank planner.
    expect(plan.lender).toBeNull();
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

  // ————— Lender-style serviceability with assumption chips (story 15.3) —————

  const creditCard = (id: string, limitCents: number): AccountRow => ({
    ...account(id, "credit_card", false),
    creditLimitCents: limitCents,
  });

  it("assesses living costs against the HEM — whichever is higher, yours alone when unset", () => {
    const { ctx, uow } = seeded();
    // Clock 2026-07-15 sits in FY2027. HEM 15 000 000 ÷ 12 = 1 250 000 a month beats the
    // measured 500 000; headroom 1 527 500 − 1 250 000 = 277 500 walks (oracle) to 33 002 153.
    uow.state.fyConfig.push({
      fy: 2027,
      key: "hem",
      valueJson: "15000000",
      createdAt: T,
      updatedAt: T,
    });
    const plan = homeBuying(ctx, {});
    expect(plan.lender!.hemMonthlyCents).toBe(1_250_000);
    expect(plan.lender!.assessedLivingMonthlyCents).toBe(1_250_000);
    expect(plan.lender!.livingCostSource).toBe("hem");
    expect(plan.lender!.headroomMonthlyCents).toBe(277_500);
    expect(plan.lender!.borrowCents).toBe(33_002_153);
    expect(plan.hero!.borrowCents).toBe(33_002_153);
    // Another FY's HEM is nobody's business this year: unset for FY2027 means actual-only,
    // the chip's yours-only wording, and the hero carries on — never a refusal.
    uow.state.fyConfig.length = 0;
    uow.state.fyConfig.push({
      fy: 2026,
      key: "hem",
      valueJson: "15000000",
      createdAt: T,
      updatedAt: T,
    });
    const prior = homeBuying(ctx, {});
    expect(prior.lender!.hemMonthlyCents).toBeNull();
    expect(prior.lender!.assessedLivingMonthlyCents).toBe(500_000);
    expect(prior.lender!.livingCostSource).toBe("yours");
    expect(prior.status).toBe("ok");
  });

  it("charges 3.8 % a month of the shared card limits and nothing else", () => {
    const { ctx, uow } = seeded();
    // A 10 000.00 shared limit and a closed card: 1 000 000 × 3.8 ÷ 100 = 38 000 a month;
    // the closed card's 9 000 000 and A's private limit (parity test) never join the sum.
    uow.state.accounts.push(creditCard("sharedCard", 1_000_000), {
      ...creditCard("closedCard", 9_000_000),
      closedOn: "2026-06-01",
    });
    uow.state.accountOwners.push(
      owner("sharedCard", "person-a", 5000),
      owner("sharedCard", "person-b", 5000),
      owner("closedCard", "person-a", 5000),
      owner("closedCard", "person-b", 5000),
    );
    const plan = homeBuying(ctx, {});
    expect(plan.lender!.cardCommitmentMonthlyCents).toBe(38_000);
    expect(plan.lender!.headroomMonthlyCents).toBe(989_500);
    expect(plan.lender!.borrowCents).toBe(117_677_953);
    // The card-rate chip to 0 lifts the commitment away and the hero back to 122 197 163.
    expect(homeBuying(ctx, { cardRatePercentPerMonth: "0" }).lender!.borrowCents).toBe(122_197_163);
  });

  it("moves the hero with every chip and rides the rent chip at zero", () => {
    const { ctx } = seeded();
    const base = homeBuying(ctx, {});
    expect(base.lender!.borrowCents).toBe(122_197_163);
    // Buffer → 0: tested at the scenario rate; the walk reaches 162 561 619 and the DTI cap
    // 6 × 20 930 000 = 125 580 000 catches it — the hero rises exactly to the cap.
    const noBuffer = homeBuying(ctx, { bufferPercentagePoints: "0" });
    expect(noBuffer.lender!.assessmentRatePercent).toBe("6.5");
    expect(noBuffer.lender!.serviceableBorrowCents).toBe(162_561_619);
    expect(noBuffer.lender!.dtiCapped).toBe(true);
    expect(noBuffer.hero!.borrowCents).toBe(125_580_000);
    // A living-cost override beats both sides: 1 527 500 − 400 000 = 1 127 500 headroom, past
    // the walk's 134 M-ish reach — again the cap, exactly.
    const living = homeBuying(ctx, { livingExpensesMonthlyCents: 400_000 });
    expect(living.lender!.assessedLivingMonthlyCents).toBe(400_000);
    expect(living.lender!.livingCostSource).toBe("override");
    expect(living.hero!.borrowCents).toBe(125_580_000);
    // DTI → 1×: the hero is the cap exactly, and the ratio reads one.
    const capped = homeBuying(ctx, { dtiMultiple: "1" });
    expect(capped.hero!.borrowCents).toBe(20_930_000);
    expect(capped.lender!.dtiCapCents).toBe(20_930_000);
    expect(capped.lender!.dtiCapped).toBe(true);
    expect(capped.lender!.dtiRatioText).toBe("1.0");
    // Decimal buffers ride through as strings: 6.5 + 2.75 = 9.25, no float shimmer.
    expect(homeBuying(ctx, { bufferPercentagePoints: "2.75" }).lender!.assessmentRatePercent).toBe(
      "9.25",
    );
    // There is no shared rental income this entry, so the rent chip moves no figure (entry 6
    // wires the one it will move) — only the chip's own echo changes.
    const withRent50 = homeBuying(ctx, { rentIncludedPercent: "50" });
    expect(withRent50.lender!.rentIncludedPercent).toBe("50");
    expect(withRent50.lender!.headroomMonthlyCents).toBe(base.lender!.headroomMonthlyCents);
    expect({ ...withRent50, lender: { ...withRent50.lender!, rentIncludedPercent: "80" } }).toEqual(
      base,
    );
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
    // The chip overrides keep their bounds (the plan's): buffer 0–10 pp, living costs
    // 0–10 000 000 cents, rent 0–100 %, card rate 0–10 %/mo, DTI 1–15 ×.
    expect(() => homeBuying(ctx, { bufferPercentagePoints: "-1" })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { bufferPercentagePoints: "11" })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { livingExpensesMonthlyCents: -1 })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { livingExpensesMonthlyCents: 10_000_001 })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { rentIncludedPercent: "101" })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { cardRatePercentPerMonth: "10.5" })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { dtiMultiple: "0" })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    expect(() => homeBuying(ctx, { dtiMultiple: "16" })).toThrowError(
      expect.objectContaining({ code: "Validation" }),
    );
    // The bounds are inclusive and decimal strings inside them are fine.
    expect(homeBuying(ctx, { bufferPercentagePoints: "10", dtiMultiple: "15" }).status).toBe("ok");
  });

  // ————— Scenarios A, B, C (story HB-8 entry 4) —————

  /** Does the walk clear 360 months on this principal, rate and repayment? (The oracle above.) */
  const clears = (principalCents: number, rate: string, repaymentCents: number): boolean => {
    try {
      return (
        mortgageSchedule({
          principalCents,
          annualRatePercent: rate,
          monthlyRepaymentCents: repaymentCents,
          startDate: Temporal.PlainDate.from("2026-07-15"),
        }).monthsToPayoff <= 360
      );
    } catch (error) {
      if (error instanceof RangeError) return false;
      throw error;
    }
  };

  it("answers one row per scenario in request order, the hero unchanged", () => {
    const { ctx } = seeded();
    // B is the selected scenario: its rate and term duplicate the top-level fields, exactly as
    // the page sends them (the Design Notes' deliberate duplication).
    const plan = homeBuying(ctx, {
      annualRatePercent: "6.5",
      termYears: 30,
      scenarios: [
        { name: "A", annualRatePercent: "6", termYears: 30 },
        { name: "B", annualRatePercent: "6.5", termYears: 30 },
        { name: "C", annualRatePercent: "7", termYears: 30 },
      ],
    });
    expect(plan.status).toBe("ok");
    // The hero rides the plain top-level path: the same lender figure the 15.3 pins hold.
    expect(plan.hero!.borrowCents).toBe(122_197_163);
    expect(plan.hero!.repaymentMonthlyCents).toBe(772_370);
    expect(plan.hero!.leftForActualLifeFortnightlyCents).toBe(348_522);

    expect(plan.scenarios).toBeDefined();
    expect(plan.scenarios!.length).toBe(3);
    const [a, b, c] = plan.scenarios!;
    // A at 6 %: tested at 9 %, the walk reaches 127 699 613 and the DTI cap 6 × 20 930 000 =
    // 125 580 000 trims it. The cap's own cost at 6 % is 752 916 a month — oracle-pinned both
    // ways — leaving 1 527 500 − 752 916 = 774 584 a month, 357 500 a fortnight.
    expect(a).toEqual({
      name: "A",
      annualRatePercent: "6",
      termYears: 30,
      rateVariabilityPercent: null,
      repaymentMonthlyCents: 752_916,
      leftForActualLifeFortnightlyCents: 357_500,
    });
    expect(clears(125_580_000, "6", 752_916)).toBe(true);
    expect(clears(125_580_000, "6", 752_915)).toBe(false);
    // B is the selected scenario, so its row equals the hero's own figures — the duplication
    // the Design Notes assert equal.
    expect(b).toEqual({
      name: "B",
      annualRatePercent: "6.5",
      termYears: 30,
      rateVariabilityPercent: null,
      repaymentMonthlyCents: plan.hero!.repaymentMonthlyCents,
      leftForActualLifeFortnightlyCents: plan.hero!.leftForActualLifeFortnightlyCents,
    });
    // C at 7 %: tested at 10 %, the walk answers 117 084 468 (boundary-pinned here, the same
    // identity the lender block checks); that borrow costs 778 966 a month at 7 % — again both
    // ways — leaving 748 534 a month, 345 477 a fortnight.
    expect(c).toEqual({
      name: "C",
      annualRatePercent: "7",
      termYears: 30,
      rateVariabilityPercent: null,
      repaymentMonthlyCents: 778_966,
      leftForActualLifeFortnightlyCents: 345_477,
    });
    expect(clears(117_084_468, "10", 1_027_500)).toBe(true);
    expect(clears(117_084_468 + 1, "10", 1_027_500)).toBe(false);
    expect(clears(117_084_468, "7", 778_966)).toBe(true);
    expect(clears(117_084_468, "7", 778_965)).toBe(false);
  });

  it("prices every stress row on the hero's own loan, hatched row at plan rate plus buffer", () => {
    const { ctx } = seeded();
    const plan = homeBuying(ctx, {
      annualRatePercent: "6.5",
      termYears: 30,
      scenarios: [
        { name: "A", annualRatePercent: "6", termYears: 30 },
        { name: "B", annualRatePercent: "6.5", termYears: 30 },
        { name: "C", annualRatePercent: "7", termYears: 30 },
      ],
    });
    const stress = plan.stress!;
    // The hatched row is the lender card's "tests at" figure: 6.5 + 3 = 9.5, one decimal.
    expect(stress.stressAnnualRatePercent).toBe("9.5");
    expect(stress.stressAnnualRatePercent).toBe(plan.lender!.assessmentRatePercent);
    expect(stress.bufferPercentagePoints).toBe("3");
    // Every row is the hero's own 122 197 163 (the 9.5 % walk, under the 125 580 000 cap) —
    // only the rate moves. Its minimum repayments are 732 634 / 772 370 / 812 981 / 1 027 500
    // a month (each pinned both ways below), so off 1 527 500 take-home the bars read:
    expect(stress.rows).toEqual([
      { annualRatePercent: "6", leftMonthlyCents: 794_866, isStress: false },
      { annualRatePercent: "6.5", leftMonthlyCents: 755_130, isStress: false },
      { annualRatePercent: "7", leftMonthlyCents: 714_519, isStress: false },
      { annualRatePercent: "9.5", leftMonthlyCents: 500_000, isStress: true },
    ]);
    for (const [rate, rep] of [
      ["6", 732_634],
      ["6.5", 772_370],
      ["7", 812_981],
    ] as const) {
      expect(clears(122_197_163, rate, rep)).toBe(true);
      expect(clears(122_197_163, rate, rep - 1)).toBe(false);
    }
    // The hatched row's duality: the hero is the 9.5 % walk's answer for headroom 1 027 500,
    // so this loan repaid at 9.5 % is the headroom to the cent.
    expect(clears(122_197_163, "9.5", 1_027_500)).toBe(true);
    expect(clears(122_197_163, "9.5", 1_027_499)).toBe(false);
    // The selected scenario's row is the hero's left-for-life — same loan, same rate.
    expect(stress.rows[1]!.leftMonthlyCents).toBe(plan.hero!.leftForActualLifeMonthlyCents);
    // The check: the stress row's 500 000 against 500 000 of usual spending — exactly $0
    // survives, which is a pass.
    expect(stress.leftAfterSpendingMonthlyCents).toBe(0);
    expect(stress.survivesRateJump).toBe(true);
  });

  it("keeps the hatched rate equal to the lender's tests-at figure past 20 digits", () => {
    const { ctx } = seeded();
    // The rate field caps the range, never the digits: a 22-significant-digit plan rate
    // must add the buffer the way `serviceability` does — precision 40, half even — or the
    // hatched row prices at a string the walk never used.
    const rate = "6.123456789012345678901";
    const plan = homeBuying(ctx, {
      annualRatePercent: rate,
      termYears: 30,
      scenarios: [{ name: "A", annualRatePercent: rate, termYears: 30 }],
    });
    expect(plan.status).toBe("ok");
    expect(plan.stress!.stressAnnualRatePercent).toBe("9.123456789012345678901");
    expect(plan.stress!.stressAnnualRatePercent).toBe(plan.lender!.assessmentRatePercent);
  });

  it("moves the hatched row and the check with the buffer chip", () => {
    const { ctx } = seeded();
    const plan = homeBuying(ctx, {
      annualRatePercent: "6.5",
      termYears: 30,
      bufferPercentagePoints: "2",
      scenarios: [
        { name: "A", annualRatePercent: "6", termYears: 30 },
        { name: "B", annualRatePercent: "6.5", termYears: 30 },
        { name: "C", annualRatePercent: "7", termYears: 30 },
      ],
    });
    // 6.5 + 2 = 8.5 — the hero, the lender card and the hatched row all follow the chip.
    expect(plan.stress!.stressAnnualRatePercent).toBe("8.5");
    expect(plan.stress!.bufferPercentagePoints).toBe("2");
    expect(plan.lender!.assessmentRatePercent).toBe("8.5");
    // The 8.5 % walk answers 133 630 118 and the DTI cap 6 × 20 930 000 = 125 580 000 is
    // the hero — every bar now prices the capped loan, min repayments 752 916 / 793 752 /
    // 835 487 / 965 602 (pinned both ways), so the bars come off 1 527 500 as:
    expect(plan.hero!.borrowCents).toBe(125_580_000);
    expect(plan.stress!.rows).toEqual([
      { annualRatePercent: "6", leftMonthlyCents: 774_584, isStress: false },
      { annualRatePercent: "6.5", leftMonthlyCents: 733_748, isStress: false },
      { annualRatePercent: "7", leftMonthlyCents: 692_013, isStress: false },
      { annualRatePercent: "8.5", leftMonthlyCents: 561_898, isStress: true },
    ]);
    for (const [rate, rep] of [
      ["6", 752_916],
      ["6.5", 793_752],
      ["7", 835_487],
      ["8.5", 965_602],
    ] as const) {
      expect(clears(125_580_000, rate, rep)).toBe(true);
      expect(clears(125_580_000, rate, rep - 1)).toBe(false);
    }
    expect(plan.stress!.leftAfterSpendingMonthlyCents).toBe(61_898);
    expect(plan.stress!.survivesRateJump).toBe(true);
  });

  it("flips the check the cent the after-spending figure crosses zero", () => {
    const { ctx } = seeded();
    const body = {
      annualRatePercent: "6.5",
      termYears: 30,
      // 10 × 20 930 000 = 209 300 000 keeps the walk uncapped, so the hatched row's duality
      // holds: the hero repays at 9.5 % exactly its headroom, 1 527 500 − the override.
      dtiMultiple: "10",
      scenarios: [{ name: "B", annualRatePercent: "6.5", termYears: 30 }],
    };
    // The stress row's left is the assessed living itself (duality above), so after spending
    // it reads override − 500 000: a cent above the line passes, a cent below does not.
    const above = homeBuying(ctx, { ...body, livingExpensesMonthlyCents: 500_001 });
    expect(above.stress!.leftAfterSpendingMonthlyCents).toBe(1);
    expect(above.stress!.survivesRateJump).toBe(true);
    expect(clears(above.hero!.borrowCents, "9.5", 1_027_499)).toBe(true);
    expect(clears(above.hero!.borrowCents, "9.5", 1_027_498)).toBe(false);
    const below = homeBuying(ctx, { ...body, livingExpensesMonthlyCents: 499_999 });
    expect(below.stress!.leftAfterSpendingMonthlyCents).toBe(-1);
    expect(below.stress!.survivesRateJump).toBe(false);
  });

  it("keeps stress rows at zero and never a pass on the empty planner", () => {
    const { ctx, uow } = seeded();
    uow.state.payAnchors.length = 0;
    uow.state.settings = { ...uow.state.settings, householdPayAnchorPersonId: null };
    const plan = homeBuying(ctx, {
      scenarios: [{ name: "B", annualRatePercent: "6.5", termYears: 30 }],
    });
    expect(plan.status).toBe("empty");
    // The 15.4 rows' convention: with no take-home there is nothing to leave — and with no
    // spending figure the check has nothing to subtract, so it is never a pass.
    expect(plan.stress!.rows).toEqual([
      { annualRatePercent: "6.5", leftMonthlyCents: 0, isStress: false },
      { annualRatePercent: "9.5", leftMonthlyCents: 0, isStress: true },
    ]);
    expect(plan.stress!.survivesRateJump).toBe(false);
    expect(plan.stress!.leftAfterSpendingMonthlyCents).toBeNull();
  });

  it("carries no scenarios key when the request sends none", () => {
    const { ctx } = seeded();
    const plan = homeBuying(ctx, {});
    expect("scenarios" in plan).toBe(false);
    expect(JSON.stringify(plan)).not.toContain("scenarios");
    // The stress view gates on the same array (story HB-6): no request, no key, same bytes.
    expect("stress" in plan).toBe(false);
    expect(JSON.stringify(plan)).not.toContain("stress");
  });

  it("carries the rate variability on the row and computes nothing from it", () => {
    const { ctx } = seeded();
    const body = {
      annualRatePercent: "6.5",
      termYears: 30,
      scenarios: [
        { name: "A", annualRatePercent: "6.5", termYears: 30 },
        { name: "C", annualRatePercent: "7", termYears: 30 },
      ],
    };
    const plain = homeBuying(ctx, body);
    const swung = homeBuying(ctx, {
      ...body,
      scenarios: [body.scenarios[0]!, { ...body.scenarios[1]!, rateVariabilityPercent: "1" }],
    });
    expect(swung.scenarios![1]!.rateVariabilityPercent).toBe("1");
    // Rows and hero byte-identical to the empty-variability request — the value is asserted
    // inert, the 15.3 rent chip's trick (entry 6 or a stress row will give it work).
    const strip = (plan: ReturnType<typeof homeBuying>): string =>
      JSON.stringify({
        ...plan,
        scenarios: plan.scenarios?.map(({ rateVariabilityPercent: _v, ...rest }) => rest),
      });
    expect(strip(swung)).toBe(strip(plain));
  });

  it("exposes today's shared rate for the pills, fallback applied and never typed over", () => {
    const { ctx, uow } = seeded();
    expect(homeBuying(ctx, {}).inputs.todayAnnualRatePercent).toBe("6.5");
    // Typing over the hero rate does not move today: the pills centre on the shared reading.
    const typed = homeBuying(ctx, { annualRatePercent: "5.5" });
    expect(typed.inputs.annualRatePercent).toBe("5.5");
    expect(typed.inputs.todayAnnualRatePercent).toBe("6.5");
    // No shared loan, no shared reading: the fallback stands in for both.
    uow.state.loanTerms.length = 0;
    uow.state.loanRateChanges.length = 0;
    expect(homeBuying(ctx, {}).inputs.todayAnnualRatePercent).toBe(FALLBACK_ANNUAL_RATE_PERCENT);
  });

  it("refuses malformed scenario payloads before computing a cent", () => {
    const { ctx } = seeded();
    const a = { name: "A", annualRatePercent: "6.5", termYears: 30 };
    for (const scenarios of [
      // Four is a refusal; three is the ceiling (HB-8). An empty array asks for no rows.
      [a, a, a, { ...a, name: "D" }],
      [],
      [{ ...a, name: "" }],
      [{ ...a, name: "   " }],
      [{ ...a, name: "x".repeat(41) }],
      [{ ...a, annualRatePercent: "101" }],
      [{ ...a, termYears: 0 }],
      [{ ...a, rateVariabilityPercent: "20" }],
      [{ ...a, rateVariabilityPercent: "-1" }],
      // Cards hold rate, term, variability and per-card `properties` (entry 6) only — a
      // `propertyId` key was never a field and is still refused by the strict schema.
      [{ ...a, propertyId: "prop-1" }],
      "not an array",
    ]) {
      expect(() => homeBuying(ctx, { scenarios } as never)).toThrowError(
        expect.objectContaining({ code: "Validation" }),
      );
    }
    // Bounds are inclusive, decimals inside them pass, and the name arrives trimmed.
    const ok = homeBuying(ctx, {
      scenarios: [
        { name: "  Zero  ", annualRatePercent: "0", termYears: 1, rateVariabilityPercent: "0" },
        { name: "B", annualRatePercent: "100", termYears: 50, rateVariabilityPercent: "10" },
        { name: "C", annualRatePercent: "6.75", termYears: 25, rateVariabilityPercent: "1.5" },
      ],
    });
    expect(ok.scenarios!.length).toBe(3);
    expect(ok.scenarios![0]!.name).toBe("Zero");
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

describe("homeBuying — owned properties (story HB-7 entry 6)", () => {
  /**
   * The `seeded()` world plus owned properties, all created at `T` so the shared cards sort by
   * id: `prop-eq` (value 78 000.00, loan 42 000.00 owed, weekly rent 600.00, owned 50 % by A),
   * `prop-sell` (value 65 000.00, loan 30 000.00, weekly rent 500.00, purchased 2024-06-01 for
   * 50 000.00 — a gain — owned 100 %), `prop-1yr` (identical figures, purchased exactly one year
   * before today), `prop-home` (kind `home`), `prop-nolens` (its loan has no balance snapshot),
   * `prop-noloan` (no loan link at all), `prop-uwe` (underwater: loan exceeds 80 % of value) and
   * `prop-b` — Bailey's private flat, visible to B alone. `seedCgt` registers the FY2027
   * `cgt_estimate_rate` at 39 %; unset it estimates nothing.
   */
  function owned(cgt = true) {
    const world = seeded();
    const { uow } = world;
    uow.state.accounts.push(
      account("eqValue", "property", false),
      account("eqLoan", "home_loan", false),
      account("sellValue", "property", false),
      account("sellLoan", "home_loan", false),
      account("oyValue", "property", false),
      account("oyLoan", "home_loan", false),
      account("hmValue", "property", false),
      account("hmLoan", "home_loan", false),
      account("nlValue", "property", false),
      account("nolensValue", "property", false),
      account("nolensLoan", "home_loan", false),
      account("uweValue", "property", false),
      account("uweLoan", "home_loan", false),
      account("bValue", "property", true),
    );
    uow.state.accountOwners.push(
      owner("eqValue", "person-a", 5000),
      owner("sellValue", "person-a", 10_000),
      owner("oyValue", "person-a", 10_000),
      owner("hmValue", "person-a", 10_000),
      owner("nlValue", "person-a", 10_000),
      owner("nolensValue", "person-a", 10_000),
      owner("uweValue", "person-a", 10_000),
      owner("bValue", "person-b", 10_000),
    );
    uow.state.balanceSnapshots.push(
      snapshot("eqValue", 78_000_000, "2026-07-01"),
      snapshot("eqLoan", -42_000_000, "2026-06-30"),
      snapshot("sellValue", 65_000_000),
      snapshot("sellLoan", -30_000_000),
      snapshot("oyValue", 65_000_000),
      snapshot("oyLoan", -1_000_000),
      snapshot("hmValue", 65_000_000),
      snapshot("hmLoan", -1_000_000),
      snapshot("nlValue", 20_000_000),
      snapshot("nolensValue", 30_000_000),
      snapshot("uweValue", 40_000_000),
      snapshot("uweLoan", -42_000_000),
    );
    const terms = (
      accountId: string,
      repaymentCents: number,
      cadence: "weekly" | "fortnightly" | "monthly",
    ): LoanTermsRow => ({
      accountId: accountId as Id<"Account">,
      lender: "Harbour",
      loanType: "principal_and_interest",
      borrowedCents: 40_000_000,
      startOn: "2024-03-01",
      termMonths: 360,
      repaymentCents,
      repaymentCadence: cadence,
      comparisonRate: null,
      yearlyExtraCapCents: null,
      offsetAccountId: null,
      createdAt: T,
      updatedAt: T,
    });
    uow.state.loanTerms.push(
      terms("eqLoan", 300_000, "monthly"),
      terms("sellLoan", 350_000, "monthly"),
      terms("uweLoan", 200_000, "fortnightly"),
    );
    const property = (
      id: string,
      valueAccountId: string,
      loanAccountId: string | null,
      over: Partial<PropertyRow> = {},
    ): PropertyRow => ({
      id: id as Id<"Property">,
      name: id,
      place: null,
      kind: "investment",
      valueAccountId: valueAccountId as Id<"Account">,
      loanAccountId: loanAccountId as Id<"Account"> | null,
      weeklyRentCents: null,
      purchasePriceCents: null,
      purchasedOn: null,
      costBaseAdjustmentsCents: null,
      createdAt: T,
      updatedAt: T,
      ...over,
    });
    uow.state.properties.push(
      property("prop-eq", "eqValue", "eqLoan", {
        weeklyRentCents: 60_000,
        purchasePriceCents: 40_000_000,
        purchasedOn: "2023-01-01",
      }),
      property("prop-sell", "sellValue", "sellLoan", {
        weeklyRentCents: 50_000,
        purchasePriceCents: 50_000_000,
        purchasedOn: "2024-06-01",
      }),
      property("prop-1yr", "oyValue", "oyLoan", {
        purchasePriceCents: 50_000_000,
        purchasedOn: "2025-07-15",
      }),
      property("prop-home", "hmValue", "hmLoan", {
        kind: "home",
        purchasePriceCents: 50_000_000,
        purchasedOn: "2024-06-01",
      }),
      property("prop-nolens", "nolensValue", "nolensLoan", { weeklyRentCents: 40_000 }),
      property("prop-noloan", "nlValue", null, { weeklyRentCents: 40_000 }),
      property("prop-uwe", "uweValue", "uweLoan", {
        purchasePriceCents: 50_000_000,
        purchasedOn: "2024-06-01",
      }),
      property("prop-b", "bValue", null, { name: "Bailey's Flat" }),
    );
    if (cgt) {
      uow.state.fyConfig.push({
        fy: 2027,
        key: "cgt_estimate_rate",
        valueJson: '"39"',
        createdAt: T,
        updatedAt: T,
      });
    }
    return world;
  }

  /** The listed cards (shared only, muted rows dropped). */
  type PropertyView = NonNullable<ReturnType<typeof homeBuying>["properties"]>[number];
  const cardsOf = (
    properties: readonly PropertyView[] | undefined,
  ): readonly HomeBuyingPropertyCard[] =>
    (properties ?? []).filter((p): p is HomeBuyingPropertyCard => !("muted" in p));

  it("a body without `properties` answers no `properties` key", () => {
    const { ctx } = owned();
    expect(homeBuying(ctx, {}).properties).toBeUndefined();
    expect(
      homeBuying(ctx, { scenarios: [{ name: "A", annualRatePercent: "6.5", termYears: 30 }] })
        .properties,
    ).toBeUndefined();
  });

  it("lists the usable shared cards oldest-first with hand-computed figures, muted last", () => {
    const { ctx } = owned();
    const plan = homeBuying(ctx, { properties: [] });
    // `prop-nolens` (loan without a snapshot) and `prop-noloan` (no loan link) are not listed;
    // `prop-b` is Bailey's alone — muted on her view, absent here.
    expect(plan.properties!.map((p) => p.id)).toEqual([
      "prop-1yr",
      "prop-eq",
      "prop-home",
      "prop-sell",
      "prop-uwe",
    ]);
    // prop-eq: value 78 000 000, loan 42 000 000 owed (stored negative), rent 60 000 × 52 ÷ 12
    // = 260 000; share 5 000 bp. Equity: 62 400 000 − 42 000 000 = 20 400 000 × 50 % =
    // 10 200 000. Costs 1 950 000; gain 78 000 000 − 1 950 000 − 40 000 000 = 36 050 000,
    // halved to 18 025 000, × 39 % = 7 029 750; proceeds 78 000 000 − 1 950 000 − 42 000 000
    // − 7 029 750 = 27 020 250 × 50 % = 13 510 125.
    expect(cardsOf(plan.properties)![1]).toEqual({
      id: "prop-eq",
      name: "prop-eq",
      kind: "investment",
      valueCents: 78_000_000,
      loanBalanceCents: 42_000_000,
      rentMonthlyCents: 260_000,
      shareBp: 5000,
      ownerLabel: "Alex",
      equityCents: 10_200_000,
      sellingCostsCents: 1_950_000,
      cgtCents: 7_029_750,
      saleProceedsCents: 13_510_125,
    });
    // prop-sell: costs 1 625 000; gain 13 375 000 halved (purchased 2024-06-01) to 6 687 500,
    // × 39 % = 2 608 125; proceeds 65 000 000 − 1 625 000 − 30 000 000 − 2 608_125 = 30 766 875.
    expect(cardsOf(plan.properties)![3]).toEqual({
      id: "prop-sell",
      name: "prop-sell",
      kind: "investment",
      valueCents: 65_000_000,
      loanBalanceCents: 30_000_000,
      rentMonthlyCents: 216_667,
      shareBp: 10_000,
      ownerLabel: "Alex",
      equityCents: 22_000_000,
      sellingCostsCents: 1_625_000,
      cgtCents: 2_608_125,
      saleProceedsCents: 30_766_875,
    });
  });

  it("a shared property missing its loan link or a snapshot feeds nothing", () => {
    const { ctx } = owned();
    const baseline = homeBuying(ctx, { properties: [] });
    // The matrix's "Missing value or loan" row, flipped: a choice naming a property that is
    // never listed — no loan link (`prop-noloan`), or a loan with no balance snapshot
    // (`prop-nolens`) — joins no walk figure and no deposit line.
    const plan = homeBuying(ctx, {
      properties: [
        { id: "prop-noloan", choice: "sell" },
        { id: "prop-nolens", choice: "equity" },
      ],
    });
    expect(plan.properties).toEqual(baseline.properties);
    expect(plan.lender!.headroomMonthlyCents).toBe(baseline.lender!.headroomMonthlyCents);
    expect(plan.hero!.placeUpToCents).toBe(baseline.hero!.placeUpToCents);
  });

  it("halves only strictly after one year, and never a home", () => {
    const { ctx } = owned();
    const plan = homeBuying(ctx, { properties: [] });
    // prop-1yr was purchased exactly one year before today: no half — 13 375 000 × 39 % =
    // 5 216 250. Its 65 000 000 − 1 625 000 − 1_000_000 − 5 216 250 = 57_158_750 proceeds.
    const oneYear = cardsOf(plan.properties)!.find((c) => c.id === "prop-1yr")!;
    expect(oneYear.cgtCents).toBe(5_216_250);
    expect(oneYear.saleProceedsCents).toBe(57_158_750);
    // A `home` kind estimates no CGT at all; its proceeds keep costs and loan only.
    const home = cardsOf(plan.properties)!.find((c) => c.id === "prop-home")!;
    expect(home.cgtCents).toBe(0);
    expect(home.saleProceedsCents).toBe(62_375_000);
  });

  it("estimates no CGT while the FY rate is unset", () => {
    const { ctx } = owned(false);
    const plan = homeBuying(ctx, { properties: [] });
    const sell = cardsOf(plan.properties)!.find((c) => c.id === "prop-sell")!;
    expect(sell.cgtCents).toBe(0);
    expect(sell.saleProceedsCents).toBe(33_375_000);
  });

  it("an equity pick moves the walk and the place line by hand-derived cents", () => {
    const { ctx } = owned();
    const plan = homeBuying(ctx, { properties: [{ id: "prop-eq", choice: "equity" }] });
    // Rent income = 260 000 × 50 % = 130 000; the excluded slice 130 000 × 20 % = 26 000.
    // Headroom = 1 527 500 + 130 000 − 500 000 − 0 (cards) − 300 000 (repayment) − 26 000 =
    // 831 500 — net +104 000 over the no-choice 1 027 500.
    expect(plan.lender!.headroomMonthlyCents).toBe(831_500);
    // placeUpTo = borrow + deposit 500 000 + equity 10 200 000.
    expect(plan.hero!.placeUpToCents).toBe(plan.hero!.borrowCents + 500_000 + 10_200_000);
    // The net −196 000 of headroom borrows less than the no-choice hero (borrow 122 197 163,
    // place 122 697 163), so the walk can come in under the baseline place line — the deposit
    // addition is exact, not a promise to exceed.
    // HB-5: left-for-actual-life keeps the pay-anchor take-home — rent moved the walk only.
    expect(plan.hero!.leftForActualLifeMonthlyCents).toBe(
      1_527_500 - plan.hero!.repaymentMonthlyCents,
    );
  });

  it("a sell pick counts the proceeds and drops rent and repayments", () => {
    const { ctx } = owned();
    const plan = homeBuying(ctx, { properties: [{ id: "prop-sell", choice: "sell" }] });
    // No rent income, no extra commitment — the headroom is the no-choice figure.
    expect(plan.lender!.headroomMonthlyCents).toBe(1_027_500);
    expect(plan.hero!.placeUpToCents).toBe(plan.hero!.borrowCents + 500_000 + 30_766_875);
  });

  it("both picks stack: equity walks, both contribute", () => {
    const { ctx } = owned();
    const plan = homeBuying(ctx, {
      properties: [
        { id: "prop-eq", choice: "equity" },
        { id: "prop-sell", choice: "sell" },
      ],
    });
    expect(plan.lender!.headroomMonthlyCents).toBe(831_500);
    expect(plan.hero!.placeUpToCents).toBe(
      plan.hero!.borrowCents + 500_000 + 10_200_000 + 30_766_875,
    );
  });

  it("a repeated id keeps its last choice", () => {
    const { ctx } = owned();
    const plan = homeBuying(ctx, {
      properties: [
        { id: "prop-sell", choice: "equity" },
        { id: "prop-sell", choice: "sell" },
      ],
    });
    expect(plan.lender!.headroomMonthlyCents).toBe(1_027_500);
    expect(plan.hero!.placeUpToCents).toBe(plan.hero!.borrowCents + 500_000 + 30_766_875);
  });

  it("an unknown id is ignored and feeds nothing", () => {
    const { ctx } = owned();
    const baseline = homeBuying(ctx, {}).hero!;
    const plan = homeBuying(ctx, {
      properties: [
        { id: "01JNOSUCHPROPERTY", choice: "equity" },
        { id: "prop-b", choice: "sell" },
      ],
    });
    // `prop-b` is not on A's usable shared set either — an id the planner cannot list as a card
    // contributes nothing to A.
    expect(plan.lender!.headroomMonthlyCents).toBe(1_027_500);
    expect(plan.hero!.placeUpToCents).toBe(baseline.placeUpToCents);
  });

  it("clamps an underwater property at zero in both directions", () => {
    const { ctx } = owned();
    const plan = homeBuying(ctx, { properties: [{ id: "prop-uwe", choice: "equity" }] });
    const card = cardsOf(plan.properties)!.find((c) => c.id === "prop-uwe")!;
    // 40 000 000 × 80 % = 32 000 000 < the 42 000 000 owed, and the sale figure is deep under.
    expect(card.equityCents).toBe(0);
    expect(card.saleProceedsCents).toBe(0);
    // The deposit never shrinks — only the fortnightly repayment (200 000 × 26 ÷ 12 = 433 333.33
    // … → 433 333) moves the headroom: 1 027 500 − 433 333 = 594 167.
    expect(plan.hero!.placeUpToCents).toBe(plan.hero!.borrowCents + 500_000);
    expect(plan.lender!.headroomMonthlyCents).toBe(594_167);
  });

  it("shows the muted card to its owner alone and moves nobody's figures", () => {
    const { ctx, uow } = owned();
    const asB = { ...ctx, viewer: personViewer(B, AUTH) };
    const body = { properties: [] };
    const planA = homeBuying(ctx, body);
    const planB = homeBuying(asB, body);
    // B sees the flat — name and mute only, no figures — last in the list.
    expect(planB.properties!.at(-1)).toEqual({ id: "prop-b", name: "Bailey's Flat", muted: true });
    expect(planA.properties!.some((p) => p.id === "prop-b")).toBe(false);
    // Every shared card and every figure is byte-identical; compute-only leaves no audit row.
    const strip = (plan: ReturnType<typeof homeBuying>) =>
      JSON.stringify({ ...plan, properties: undefined });
    expect(strip(planB)).toBe(strip(planA));
    expect(JSON.stringify(planB.properties!.filter((p) => !("muted" in p)))).toBe(
      JSON.stringify(planA.properties),
    );
    expect(uow.state.audit.length).toBe(0);
  });

  it("scenario rows walk each card's own choices; the hero follows the top level", () => {
    const { ctx } = owned();
    const scenario = (name: string, properties?: { id: string; choice: "equity" | "sell" }[]) => ({
      name,
      annualRatePercent: "6.5",
      termYears: 30,
      ...(properties === undefined ? {} : { properties }),
    });
    const plan = homeBuying(ctx, {
      properties: [],
      scenarios: [
        scenario("Sells", [{ id: "prop-sell", choice: "sell" }]),
        scenario("Plain"),
        scenario("Equity", [{ id: "prop-eq", choice: "equity" }]),
      ],
    });
    // Sell moves the walk not at all: the Sells row equals the Plain row at the same rate/term.
    const [sells, plain, equity] = plan.scenarios!;
    expect(sells!.repaymentMonthlyCents).toBe(plain!.repaymentMonthlyCents);
    expect(sells!.leftForActualLifeFortnightlyCents).toBe(plain!.leftForActualLifeFortnightlyCents);
    // The equity pick's net −196 000 of headroom (104 000 of rent less the 300 000 repayment)
    // borrows less and so repays less at the identical rate.
    expect(equity!.repaymentMonthlyCents).toBeLessThan(plain!.repaymentMonthlyCents);
    // And the hero followed the top level (no choices): its figures are the plain hero's.
    const hero = homeBuying(ctx, { properties: [] });
    expect(plan.hero).toEqual(hero.hero);
  });

  it("refuses malformed choice bodies before computing anything", () => {
    const { ctx, uow } = owned();
    for (const properties of [
      [{ id: "prop-eq", choice: "keep" }],
      [{ id: "", choice: "equity" }],
      [{ id: "prop-eq", choice: "equity", extra: 1 }],
      "not an array",
    ]) {
      expect(() => homeBuying(ctx, { properties } as never)).toThrowError(
        expect.objectContaining({ code: "Validation" }),
      );
    }
    // Scenario-level choices are strict too: an unknown key on the choice answers 400.
    expect(() =>
      homeBuying(ctx, {
        scenarios: [
          {
            name: "A",
            annualRatePercent: "6.5",
            termYears: 30,
            properties: [{ id: "prop-eq", choice: "equity", note: "hi" }],
          },
        ],
      } as never),
    ).toThrowError(expect.objectContaining({ code: "Validation" }));
    expect(uow.state.audit.length).toBe(0);
  });
});
