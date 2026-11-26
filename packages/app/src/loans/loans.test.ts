// `loans.*` (story 14.1): terms and rate changes written only through audited use cases, and
// the read-only schedule projection. Guards: an account the viewer cannot see is `NotFound`,
// a non-loan account is `Validation`, a rate change without terms or before `start_on` is
// `Validation`, a second change on one day is `Conflict`. The cadence conversion (× 26 ÷ 12)
// and the still-owed/next-due picks are pinned here on the memory uow.
import type { Id } from "@pangolin/shared";
import { parseDate } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import { AppError } from "../errors.ts";
import type { AccountRow } from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { manualClock, memoryContext } from "../testing/fixtures.ts";
import type { MemoryUnitOfWork } from "../testing/memory-uow.ts";
import { personViewer } from "../viewer.ts";
import { addLoanRateChange } from "./loan-rate-change.ts";
import { getLoanSchedule, monthlyEquivalentCents, nextDueDateAfter } from "./loan-schedule.ts";
import { setLoanTerms } from "./loan-terms.ts";

const STAMP = "2026-07-15T09:00:00Z";

function account(id: string, type: AccountRow["type"], isPrivate = false): AccountRow {
  return {
    id: id as Id<"Account">,
    name: id,
    type,
    currency: "AUD",
    isPrivate,
    institutionId: null,
    openedOn: "2026-01-01",
    closedOn: null,
    isSavings: false,
    lowBalanceThresholdCents: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** A clock fixed at the seed's today, so schedule picks are deterministic. */
function setup() {
  const clock = manualClock("2026-07-15T09:00:00Z");
  const { ctx, uow } = memoryContext(systemViewer("cli:test"), clock);
  const a = "person-a" as Id<"Person">;
  const b = "person-b" as Id<"Person">;
  uow.state.people = [
    {
      id: a,
      displayName: "Alex",
      colour: "#2563eb",
      createdAt: STAMP,
      updatedAt: STAMP,
      deletedAt: null,
      userId: "user-a",
    },
    {
      id: b,
      displayName: "Sam",
      colour: "#9c4277",
      createdAt: STAMP,
      updatedAt: STAMP,
      deletedAt: null,
      userId: "user-b",
    },
  ];
  uow.state.accounts = [
    account("loan-1", "home_loan"),
    account("loan-hidden", "home_loan", true),
    account("offset-1", "offset"),
    account("acc-main", "transaction"),
  ];
  // The hidden loan belongs to Sam alone; Alex cannot see it.
  uow.state.accountOwners = [
    {
      accountId: "loan-hidden" as Id<"Account">,
      personId: b,
      shareBp: 10_000,
      createdAt: STAMP,
      updatedAt: STAMP,
    },
  ];
  const viewerA = { ...ctx, viewer: personViewer(a, clock.now()) };
  return { ctx, uow, viewerA };
}

/** The story's demo loan: $600,000 from 15 Jan, $2,000 fortnightly, 6% then 6.5% from 15 Jul. */
function seedLoan(ctx: ReturnType<typeof setup>["ctx"]) {
  setLoanTerms(ctx, {
    accountId: "loan-1",
    lender: "Demo Bank",
    loanType: "principal_and_interest",
    borrowedCents: 60_000_000,
    startOn: "2026-01-15",
    termMonths: 360,
    repaymentCents: 200_000,
    repaymentCadence: "fortnightly",
    comparisonRate: "6.42",
  });
  addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
  addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6.5" });
}

function expectAppError(fn: () => unknown, code: AppError["code"]) {
  expect(fn).toThrow(AppError);
  try {
    fn();
  } catch (error) {
    expect((error as AppError).code).toBe(code);
  }
}

function audits(uow: MemoryUnitOfWork, entity: string) {
  return uow.state.audit.filter((a) => a.entity === entity);
}

describe("setLoanTerms", () => {
  it("stores the terms and audits one create", () => {
    const { ctx, uow } = setup();
    const row = setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      comparisonRate: "6.42",
    });
    expect(row).toEqual({
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      comparisonRate: "6.42",
      yearlyExtraCapCents: null,
      offsetAccountId: null,
      createdAt: "2026-07-15T09:00:00.000Z",
      updatedAt: "2026-07-15T09:00:00.000Z",
    });
    expect(uow.state.loanTerms).toEqual([row]);
    const audit = audits(uow, "loan_terms");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action).toBe("create");
    expect(audit[0]?.accountId).toBe("loan-1");
    expect(audit[0]?.before).toBeNull();
    expect(JSON.parse(audit[0]?.after ?? "null")).toEqual(row);
  });

  it("replacing terms audits an update with the previous row as before", () => {
    const { ctx, uow } = setup();
    const input = {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
    } as const;
    const first = setLoanTerms(ctx, input);
    const second = setLoanTerms(ctx, { ...input, lender: "Second Bank" });
    expect(second.lender).toBe("Second Bank");
    expect(second.createdAt).toBe(first.createdAt);
    const audit = audits(uow, "loan_terms");
    expect(audit).toHaveLength(2);
    expect(audit[1]?.action).toBe("update");
    expect(JSON.parse(audit[1]?.before ?? "null")).toEqual(first);
  });

  it("guards: hidden account NotFound, non-loan Validation, unknown NotFound, bad offset Validation", () => {
    const { ctx, viewerA } = setup();
    const base = {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
    } as const;
    expectAppError(() => setLoanTerms(viewerA, { ...base, accountId: "loan-hidden" }), "NotFound");
    expectAppError(() => setLoanTerms(ctx, { ...base, accountId: "acc-main" }), "Validation");
    expectAppError(() => setLoanTerms(ctx, { ...base, accountId: "missing" }), "NotFound");
    expectAppError(() => setLoanTerms(ctx, { ...base, offsetAccountId: "acc-main" }), "Validation");
    // A visible offset account links fine.
    expect(setLoanTerms(ctx, { ...base, offsetAccountId: "offset-1" }).offsetAccountId).toBe(
      "offset-1",
    );
  });

  it("rejects a float rate, a zero repayment and an over-long term", () => {
    const { ctx } = setup();
    const base = {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
    } as const;
    expectAppError(() => setLoanTerms(ctx, { ...base, comparisonRate: "6e2" }), "Validation");
    expectAppError(() => setLoanTerms(ctx, { ...base, repaymentCents: 0 }), "Validation");
    expectAppError(() => setLoanTerms(ctx, { ...base, termMonths: 1201 }), "Validation");
  });
});

describe("addLoanRateChange", () => {
  it("stores a change and audits one create", () => {
    const { ctx, uow } = setup();
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
    });
    const row = addLoanRateChange(ctx, {
      accountId: "loan-1",
      effectiveFrom: "2026-07-15",
      rate: "6.5",
    });
    expect(row.effectiveFrom).toBe("2026-07-15");
    expect(row.rate).toBe("6.5");
    const audit = audits(uow, "loan_rate_change");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action).toBe("create");
    expect(JSON.parse(audit[0]?.after ?? "null")).toEqual(row);
  });

  it("guards: no terms, before start_on, a second change on one day, hidden account", () => {
    const { ctx, viewerA } = setup();
    expectAppError(
      () => addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6" }),
      "Validation",
    );
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
    });
    expectAppError(
      () => addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2025-12-15", rate: "6" }),
      "Validation",
    );
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6.5" });
    expectAppError(
      () => addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "7" }),
      "Conflict",
    );
    expectAppError(
      () =>
        addLoanRateChange(viewerA, {
          accountId: "loan-hidden",
          effectiveFrom: "2026-07-15",
          rate: "6",
        }),
      "NotFound",
    );
  });
});

describe("monthlyEquivalentCents", () => {
  it("converts cadences to a monthly equivalent, half-even to the cent", () => {
    expect(monthlyEquivalentCents("monthly", 433_333)).toBe(433_333);
    expect(monthlyEquivalentCents("fortnightly", 200_000)).toBe(433_333); // 200000×26÷12 = 433333.33…
    expect(monthlyEquivalentCents("fortnightly", 100_001)).toBe(216_669); // 216669.5 → half-even down
    expect(monthlyEquivalentCents("weekly", 100_000)).toBe(433_333); // 100000×52÷12 = 433333.33…
  });
});

describe("nextDueDateAfter", () => {
  it("steps by the cadence until strictly after today", () => {
    const due = (cadence: "weekly" | "fortnightly" | "monthly", start: string, today: string) =>
      nextDueDateAfter(cadence, parseDate(start), parseDate(today)).toString();
    expect(due("fortnightly", "2026-01-15", "2026-07-15")).toBe("2026-07-16");
    expect(due("fortnightly", "2026-01-15", "2026-07-16")).toBe("2026-07-30");
    expect(due("weekly", "2026-01-15", "2026-07-16")).toBe("2026-07-23");
    expect(due("monthly", "2026-01-31", "2026-02-28")).toBe("2026-03-31");
  });
});

describe("getLoanSchedule", () => {
  it("projects the seeded fortnightly loan for today", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    const result = getLoanSchedule(ctx, "loan-1").schedule;
    expect(result).not.toBeNull();

    expect(result!.terms.lender).toBe("Demo Bank");
    expect(result!.currentRate).toBe("6.5");
    expect(result!.monthlyRepaymentCents).toBe(433_333);

    // First month: 60000000 × 6 ÷ 1200 = 300000 cents = $3,000.00.
    expect(result!.rows[0]).toMatchObject({ month: 1, date: { year: 2026, month: 1 } });
    expect(result!.rows[0]?.interestCents).toBe(300_000);

    // Still owed = closing balance of the July row (rate 6.5 in force from the 15th):
    // hand-walk of the first seven months below in the domain tests; here pinned in cents.
    expect(result!.stillOwedCents).toBe(59_077_213);
    expect(result!.repaidPercent).toBe(2);
    expect(result!.nextDueDate).toBe("2026-07-16");
    expect(result!.interestPaidCents).toBeNull();
    // Interest still to pay: everything the walk has not reached; the whole walk's interest is
    // the rows' sum, so the estimate is internally consistent.
    expect(result!.rows.reduce((sum, r) => sum + r.interestCents, 0)).toBe(
      result!.totalInterestCents,
    );
    expect(result!.interestStillToPayCents).toBeLessThan(result!.totalInterestCents);
    expect(result!.interestStillToPayCents).toBeGreaterThan(400_000_00);
    expect(result!.payoffDate).toBe("2047-04-15");
  });

  it("sums entered interest figures once any exist", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    uow.state.loanInterestEntries.push(
      {
        id: "i1" as Id<"LoanInterestEntry">,
        accountId: "loan-1" as Id<"Account">,
        periodStart: "2026-01-15",
        periodEnd: "2026-01-31",
        interestCents: 77_000,
        source: "statement",
        createdAt: STAMP,
        updatedAt: STAMP,
      },
      {
        id: "i2" as Id<"LoanInterestEntry">,
        accountId: "loan-1" as Id<"Account">,
        periodStart: "2026-02-01",
        periodEnd: "2026-02-28",
        interestCents: 69_000,
        source: "user",
        createdAt: STAMP,
        updatedAt: STAMP,
      },
    );
    expect(getLoanSchedule(ctx, "loan-1").schedule?.interestPaidCents).toBe(146_000);
  });

  it("NotFound for a hidden account, a non-loan and a missing id; terms-absent for a bare loan", () => {
    const { ctx, viewerA } = setup();
    expectAppError(() => getLoanSchedule(viewerA, "loan-hidden"), "NotFound");
    expectAppError(() => getLoanSchedule(ctx, "acc-main"), "NotFound");
    expectAppError(() => getLoanSchedule(ctx, "missing"), "NotFound");
    // A terms-free loan is not an error: it answers with no figures, so the view can offer
    // "Add the loan's rate and term to see the schedule".
    expect(getLoanSchedule(ctx, "loan-1").schedule).toBeNull();
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
    });
    // Terms without the starting rate row are still terms-absent.
    expect(getLoanSchedule(ctx, "loan-1").schedule).toBeNull();
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    expect(getLoanSchedule(ctx, "loan-1").schedule?.currentRate).toBe("6");
  });

  it("a repayment below the first month's interest surfaces as Validation, not a crash", () => {
    const { ctx } = setup();
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "interest_only",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 120,
      repaymentCents: 1,
      repaymentCadence: "monthly",
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    expectAppError(() => getLoanSchedule(ctx, "loan-1"), "Validation");
  });
});
