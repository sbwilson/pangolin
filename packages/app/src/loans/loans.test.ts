// `loans.*` (story 14.1): terms and rate changes written only through audited use cases, and
// the read-only schedule projection. Guards: an account the viewer cannot see is `NotFound`,
// a non-loan account is `Validation`, a rate change without terms or before `start_on` is
// `Validation`, a second change on one day is `Conflict`. The cadence conversion (× 26 ÷ 12)
// and the still-owed/next-due picks are pinned here on the memory uow.
import { mortgageSchedule } from "@pangolin/domain";
import type { Id } from "@pangolin/shared";
import { parseDate } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import { AppError } from "../errors.ts";
import type { AccountRow, ReadRepos } from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { manualClock, memoryContext } from "../testing/fixtures.ts";
import type { MemoryUnitOfWork } from "../testing/memory-uow.ts";
import { personViewer } from "../viewer.ts";
import { type AddLoanByHandInput, addLoanByHand } from "./add-loan.ts";
import {
  addLoanInterestEntry,
  deleteLoanInterestEntry,
  LOAN_TERMS_REQUIRED_MESSAGE,
} from "./loan-interest-entry.ts";
import { addLoanRateChange } from "./loan-rate-change.ts";
import {
  buildSchedule,
  getLoanSchedule,
  monthlyEquivalentCents,
  nextDueDateAfter,
} from "./loan-schedule.ts";
import { setLoanTerms } from "./loan-terms.ts";
import { loanWhatIf } from "./loan-what-if.ts";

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
    creditLimitCents: null,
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
  return { ctx, uow, viewerA, clock };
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

  it("answers null once the loan closes before the next due date", () => {
    const start = parseDate("2026-01-15");
    const today = parseDate("2026-07-15");
    // A payoff past the next due date leaves the date standing…
    expect(nextDueDateAfter("monthly", start, today, parseDate("2026-08-20"))?.toString()).toBe(
      "2026-08-15",
    );
    // …the due day itself is not past the payoff…
    expect(nextDueDateAfter("monthly", start, today, parseDate("2026-08-15"))?.toString()).toBe(
      "2026-08-15",
    );
    // …and a loan closed before it (story 14.11) has no next payment left.
    expect(nextDueDateAfter("monthly", start, today, parseDate("2026-08-14"))).toBeNull();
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
    expect(result!.interestEntries).toEqual([]);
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

  // Story 14.6: Loan detail counts the rate-change proposals waiting in Needs review.
  it("counts open rate-change proposals, not ordinary rows; also without terms", () => {
    const pushBatch = (
      uow: MemoryUnitOfWork,
      id: string,
      accountId: string,
      undoneAt: string | null = null,
    ) => {
      uow.state.importBatches.push({
        id: id as never,
        accountId: accountId as never,
        source: "commbank_csv",
        fileSha256: "a".repeat(64),
        rowCount: 1,
        newCount: 0,
        dupCount: 0,
        status: "committed",
        importedByPersonId: "person-a" as never,
        undoneAt,
        reconcileStatus: null,
        reconcileGapCents: null,
        openingBalanceCents: null,
        closingBalanceCents: null,
        firstPostedOn: null,
        lastPostedOn: null,
        attachmentId: null,
        statementMeta: null,
        createdAt: STAMP,
        updatedAt: STAMP,
      });
    };
    const pushRow = (
      uow: MemoryUnitOfWork,
      batchId: string,
      id: string,
      status: "set_aside" | "committed",
      proposal: string | null,
    ) => {
      uow.state.importRows.push({
        id: id as never,
        batchId: batchId as never,
        rowNumber: uow.state.importRows.length + 1,
        rawLine: "VARIABLE RATE CHANGE 5.99% EFF 01/11",
        status,
        reason: null,
        proposal,
        pdfPage: null,
        createdAt: STAMP,
        updatedAt: STAMP,
      });
    };
    const rateChange = JSON.stringify({
      kind: "rate_change",
      ratePercent: "5.99",
      effectiveFrom: "2026-11-01",
    });

    const { ctx, uow } = setup();
    seedLoan(ctx);
    expect(getLoanSchedule(ctx, "loan-1").pendingRateChangeProposals).toBe(0);

    pushBatch(uow, "batch-1", "loan-1");
    pushRow(uow, "batch-1", "row-rate", "set_aside", rateChange);
    pushRow(uow, "batch-1", "row-legacy-rate", "set_aside", rateChange);
    pushRow(
      uow,
      "batch-1",
      "row-txn",
      "set_aside",
      JSON.stringify({
        kind: "transaction",
        postedOn: "2026-09-02",
        amountCents: -1200,
        description: "BOOKSTORE",
      }),
    );
    // A stored proposal without `kind` is a transaction, and junk counts as nothing.
    pushRow(
      uow,
      "batch-1",
      "row-legacy",
      "set_aside",
      JSON.stringify({
        postedOn: "2026-09-03",
        amountCents: -900,
        description: "CAFE",
      }),
    );
    pushRow(uow, "batch-1", "row-junk", "set_aside", "{not json");
    // Already terminal, so no longer waiting.
    pushRow(uow, "batch-1", "row-done", "committed", rateChange);
    // Another account's batch never counts here.
    pushBatch(uow, "batch-2", "acc-main");
    pushRow(uow, "batch-2", "row-other", "set_aside", rateChange);
    // An undone batch is history: `undoImportBatch` resolves the item but leaves the rows
    // `set_aside` with their proposals, so nothing may still wait there (Q2-A).
    pushBatch(uow, "batch-undone", "loan-1", "2026-10-21T00:00:00.000Z");
    pushRow(uow, "batch-undone", "row-undone", "set_aside", rateChange);
    expect(getLoanSchedule(ctx, "loan-1").pendingRateChangeProposals).toBe(2);

    // Terms absent too — the count rides the terms-free answer.
    const { ctx: bare, uow: bareUow } = setup();
    pushBatch(bareUow, "batch-1", "loan-1");
    pushRow(bareUow, "batch-1", "row-rate", "set_aside", rateChange);
    const bareResult = getLoanSchedule(bare, "loan-1");
    expect(bareResult.schedule).toBeNull();
    expect(bareResult.pendingRateChangeProposals).toBe(1);
  });
});

// Story 14.2: entering a statement's interest figure corrects the schedule. The two write
// use cases first, then the anchored projection they feed.
describe("addLoanInterestEntry", () => {
  it("stores the period exactly as typed and audits one create", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    const row = addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-04-09",
      periodEnd: "2026-07-05",
      interestCents: 900_000,
    });
    // The period is stored exactly as typed — never snapped to whole months — and the source
    // is always `user`; the strict input schema leaves no way to type anything else.
    expect(row).toEqual({
      id: row.id,
      accountId: "loan-1",
      periodStart: "2026-04-09",
      periodEnd: "2026-07-05",
      interestCents: 900_000,
      source: "user",
      createdAt: "2026-07-15T09:00:00.000Z",
      updatedAt: "2026-07-15T09:00:00.000Z",
    });
    expect(uow.state.loanInterestEntries).toEqual([row]);
    const audit = audits(uow, "loan_interest_entry");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action).toBe("create");
    expect(audit[0]?.accountId).toBe("loan-1");
    expect(audit[0]?.before).toBeNull();
    expect(JSON.parse(audit[0]?.after ?? "null")).toEqual(row);
  });

  it("guards: hidden, missing and non-loan are NotFound; terms-free is the terms message", () => {
    const { ctx, viewerA } = setup();
    const draft = {
      accountId: "loan-1",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      interestCents: 900_000,
    };
    // A terms-free loan is refused with the very words the view offers, and a loan with
    // terms but no starting rate row reads the same — the view shows no schedule either.
    expect(() => addLoanInterestEntry(ctx, draft)).toThrow(LOAN_TERMS_REQUIRED_MESSAGE);
    expectAppError(() => addLoanInterestEntry(ctx, draft), "Validation");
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
    expectAppError(() => addLoanInterestEntry(ctx, draft), "Validation");
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    addLoanInterestEntry(ctx, draft);
    // Invisible, unknown and not-a-loan all answer NotFound: silent on existence.
    expectAppError(
      () => addLoanInterestEntry(viewerA, { ...draft, accountId: "loan-hidden" }),
      "NotFound",
    );
    expectAppError(() => addLoanInterestEntry(ctx, { ...draft, accountId: "missing" }), "NotFound");
    expectAppError(
      () => addLoanInterestEntry(ctx, { ...draft, accountId: "acc-main" }),
      "NotFound",
    );
  });

  it("refuses an impossible or overlapping period, and writes nothing", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    const draft = { accountId: "loan-1", interestCents: 100 };
    expect(() =>
      addLoanInterestEntry(ctx, { ...draft, periodStart: "2026-06-30", periodEnd: "2026-04-01" }),
    ).toThrow("must end after it starts");
    expect(() =>
      addLoanInterestEntry(ctx, { ...draft, periodStart: "2025-12-01", periodEnd: "2026-01-01" }),
    ).toThrow("cannot start before the loan starts on 2026-01-15");
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      interestCents: 900_000,
    });
    // Any period sharing even one day with an entered one is refused by name…
    for (const [start, end] of [
      ["2026-04-01", "2026-06-30"],
      ["2026-05-01", "2026-05-31"],
      ["2026-03-01", "2026-04-01"],
      ["2026-06-30", "2026-08-01"],
      ["2026-02-01", "2026-12-31"],
    ] as const) {
      expect(() =>
        addLoanInterestEntry(ctx, {
          accountId: "loan-1",
          periodStart: start,
          periodEnd: end,
          interestCents: 100,
        }),
      ).toThrow("overlaps the entered period 2026-04-01 to 2026-06-30");
    }
    // …while a period that only touches its neighbour from the next day is fine.
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-07-01",
      periodEnd: "2026-09-30",
      interestCents: 100,
    });
    expect(uow.state.loanInterestEntries).toHaveLength(2);
    // The refusals wrote nothing: two entries, and one audit create each.
    expect(audits(uow, "loan_interest_entry")).toHaveLength(2);
  });

  it("refuses a second period running past today, and writes nothing (story 14.11)", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-07-01",
      periodEnd: "2026-08-31",
      interestCents: 450_000,
    });
    // The 14.2 double-count, writable: a second open period would have the projection run
    // the same stretch of future interest twice. The write boundary now refuses it.
    try {
      addLoanInterestEntry(ctx, {
        accountId: "loan-1",
        periodStart: "2026-09-01",
        periodEnd: "2026-11-30",
        interestCents: 460_000,
      });
      expect.unreachable("the second open period should be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("Validation");
      expect((error as AppError).message).toBe("only one statement period may run past today");
    }
    expect(uow.state.loanInterestEntries).toHaveLength(1);
    expect(audits(uow, "loan_interest_entry")).toHaveLength(1);
  });

  it("a single period straddling today stays accepted and reads unchanged (story 14.11)", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    const straddling = addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-07-01",
      periodEnd: "2026-08-31",
      interestCents: 450_000,
    });
    // A period that closed before today does not compete for the one open slot.
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
      interestCents: 440_000,
    });
    // Today's read is the same shape as before: the next payment still stands, and the
    // open period is entered like any other.
    const facts = getLoanSchedule(ctx, "loan-1").schedule!;
    expect(facts.nextDueDate).toBe("2026-07-16");
    expect(facts.interestEntries).toHaveLength(2);
    // Freeing the open slot lets the next statement period be entered again.
    deleteLoanInterestEntry(ctx, { accountId: "loan-1", entryId: straddling.id });
    expect(() =>
      addLoanInterestEntry(ctx, {
        accountId: "loan-1",
        periodStart: "2026-07-01",
        periodEnd: "2026-10-31",
        interestCents: 455_000,
      }),
    ).not.toThrow();
    expect(uow.state.loanInterestEntries).toHaveLength(2);
  });

  it("refuses amounts that are not plain non-negative integers, and foreign fields", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    for (const interestCents of [-1, 1.5, "100"]) {
      expect(() =>
        addLoanInterestEntry(ctx, {
          accountId: "loan-1",
          periodStart: "2026-04-01",
          periodEnd: "2026-06-30",
          interestCents,
        } as never),
      ).toThrow();
    }
    expect(() =>
      addLoanInterestEntry(ctx, {
        accountId: "loan-1",
        periodStart: "2026-04-01",
        periodEnd: "2026-06-30",
        interestCents: 1,
        source: "statement",
      } as never),
    ).toThrow();
    expect(uow.state.loanInterestEntries).toEqual([]);
    expect(audits(uow, "loan_interest_entry")).toEqual([]);
  });
});

describe("deleteLoanInterestEntry", () => {
  it("removes the entry and audits one delete carrying the row", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    const entry = addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      interestCents: 900_000,
    });
    deleteLoanInterestEntry(ctx, { accountId: "loan-1", entryId: entry.id });
    expect(uow.state.loanInterestEntries).toEqual([]);
    const audit = audits(uow, "loan_interest_entry");
    expect(audit).toHaveLength(2);
    expect(audit[1]?.action).toBe("delete");
    expect(audit[1]?.accountId).toBe("loan-1");
    expect(JSON.parse(audit[1]?.before ?? "null")).toEqual(entry);
    expect(audit[1]?.after).toBeNull();
  });

  it("NotFound for an unknown id, an entry of another account, a hidden loan and a non-loan", () => {
    const { ctx, uow, viewerA } = setup();
    seedLoan(ctx);
    const entry = addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      interestCents: 900_000,
    });
    expectAppError(
      () =>
        deleteLoanInterestEntry(ctx, {
          accountId: "loan-1",
          entryId: "no-such-entry" as Id<"LoanInterestEntry">,
        }),
      "NotFound",
    );
    // A second visible `home_loan` with its own terms: the first loan's entry reads as
    // absent there, so the delete answers NotFound like any unknown id.
    uow.state.accounts.push(account("loan-2", "home_loan"));
    setLoanTerms(ctx, {
      accountId: "loan-2",
      lender: "Second Bank",
      loanType: "principal_and_interest",
      borrowedCents: 100_000_00,
      startOn: "2026-01-15",
      termMonths: 120,
      repaymentCents: 100_000,
      repaymentCadence: "monthly",
    });
    addLoanRateChange(ctx, { accountId: "loan-2", effectiveFrom: "2026-01-15", rate: "5" });
    expectAppError(
      () => deleteLoanInterestEntry(ctx, { accountId: "loan-2", entryId: entry.id }),
      "NotFound",
    );
    // A terms-free loan refuses with the terms message, like the add.
    uow.state.accounts.push(account("loan-3", "home_loan"));
    expect(() => deleteLoanInterestEntry(ctx, { accountId: "loan-3", entryId: entry.id })).toThrow(
      LOAN_TERMS_REQUIRED_MESSAGE,
    );
    expectAppError(
      () => deleteLoanInterestEntry(viewerA, { accountId: "loan-hidden", entryId: entry.id }),
      "NotFound",
    );
    expectAppError(
      () => deleteLoanInterestEntry(ctx, { accountId: "acc-main", entryId: entry.id }),
      "NotFound",
    );
  });
});

describe("getLoanSchedule with entered interest (story 14.2)", () => {
  const quarter = { periodStart: "2026-04-01", periodEnd: "2026-06-30", interestCents: 900_000 };

  it("restarts the walk from the anchored balance and re-projects every figure", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    addLoanInterestEntry(ctx, { accountId: "loan-1", ...quarter });
    const facts = getLoanSchedule(ctx, "loan-1").schedule;
    expect(facts).not.toBeNull();
    // The anchor: the pure estimate owed 59,597,997 when the quarter started; six fortnightly
    // repayments of $2,000.00 fell due inside it and $9,000.00 of interest was entered, so
    // 59,297,997 is carried and the walk restarts on 1 July from there at 6% (6.5% from the
    // 15th, still ahead of the restart).
    expect(facts!.interestPaidCents).toBe(900_000);
    expect(facts!.stillOwedCents).toBe(59_161_154);
    expect(facts!.repaidPercent).toBe(1);
    expect(facts!.payoffDate).toBe("2047-05-01");
    expect(facts!.monthsToPayoff).toBe(255);
    expect(facts!.totalInterestCents).toBe(49_943_279);
    expect(facts!.interestStillToPayCents).toBe(48_746_789);
    // The entry carries its own split: $1,200,000 due, $900,000 of it interest.
    expect(facts!.interestEntries).toEqual([
      {
        id: expect.any(String),
        periodStart: "2026-04-01",
        periodEnd: "2026-06-30",
        interestCents: 900_000,
        principalCents: 300_000,
        source: "user",
      },
    ]);
    // The rows stay the pure estimate — only the projected figures re-anchor.
    expect(facts!.rows[0]?.interestCents).toBe(300_000);
    expect(facts!.nextDueDate).toBe("2026-07-16");
  });

  it("follows today through the pure estimate, the anchor and the restart", () => {
    const { ctx, clock } = setup();
    seedLoan(ctx);
    addLoanInterestEntry(ctx, { accountId: "loan-1", ...quarter });
    const plain = setup();
    seedLoan(plain.ctx);
    // Before the entered period the pure estimate still carries, figure for figure.
    clock.set("2026-02-15T09:00:00Z");
    plain.clock.set("2026-02-15T09:00:00Z");
    const early = getLoanSchedule(ctx, "loan-1").schedule;
    const earlyPlain = getLoanSchedule(plain.ctx, "loan-1").schedule;
    expect(early!.stillOwedCents).toBe(earlyPlain!.stillOwedCents);
    // Inside the period the anchored balance carries, and the entered quarter's interest is
    // still among what is owed forward.
    clock.set("2026-05-15T09:00:00Z");
    const inside = getLoanSchedule(ctx, "loan-1").schedule;
    expect(inside!.stillOwedCents).toBe(59_297_997);
    expect(inside!.interestStillToPayCents).toBe(inside!.totalInterestCents);
    // After the period the restart's rows carry (today sits here once the clock is back).
    clock.set("2026-07-15T09:00:00Z");
    const after = getLoanSchedule(ctx, "loan-1").schedule;
    expect(after!.stillOwedCents).toBe(59_161_154);
  });

  it("removing the entry returns every pure figure", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    const entry = addLoanInterestEntry(ctx, { accountId: "loan-1", ...quarter });
    deleteLoanInterestEntry(ctx, { accountId: "loan-1", entryId: entry.id });
    const facts = getLoanSchedule(ctx, "loan-1").schedule;
    expect(facts!.interestPaidCents).toBeNull();
    expect(facts!.interestEntries).toEqual([]);
    expect(facts!.stillOwedCents).toBe(59_077_213);
    expect(facts!.repaidPercent).toBe(2);
    expect(facts!.payoffDate).toBe("2047-04-15");
    expect(facts!.monthsToPayoff).toBe(256);
    expect(facts!.totalInterestCents).toBe(50_619_012);
    expect(facts!.interestStillToPayCents).toBe(48_508_468);
  });

  it("periods beside each other each carry their split; removing the earlier moves only Interest paid", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    const jan = addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-01-15",
      periodEnd: "2026-01-31",
      interestCents: 85_000,
    });
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-02-01",
      periodEnd: "2026-02-28",
      interestCents: 80_000,
    });
    let facts = getLoanSchedule(ctx, "loan-1").schedule;
    // Fortnightlies fell due on the 15th, 29th, 12th and 26th: two per period, $400,000 each.
    expect(
      facts!.interestEntries.map((e) => [e.periodStart, e.interestCents, e.principalCents]),
    ).toEqual([
      ["2026-01-15", 85_000, 315_000],
      ["2026-02-01", 80_000, 320_000],
    ]);
    expect(facts!.interestPaidCents).toBe(165_000);
    const anchored = [facts!.stillOwedCents, facts!.payoffDate, facts!.monthsToPayoff];
    deleteLoanInterestEntry(ctx, { accountId: "loan-1", entryId: jan.id });
    facts = getLoanSchedule(ctx, "loan-1").schedule;
    // February stays the anchor: the anchor-derived figures do not move.
    expect(facts!.interestPaidCents).toBe(80_000);
    expect([facts!.stillOwedCents, facts!.payoffDate, facts!.monthsToPayoff]).toEqual(anchored);
    expect(facts!.interestEntries.map((e) => e.periodStart)).toEqual(["2026-02-01"]);
  });

  it("an anchored balance of 0 pays the loan off at the entered period’s end", () => {
    const { ctx } = setup();
    // $1,000.00 at 0% with $5,000.00 a month: the first row of the pure walk closes the loan.
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 1_000_00,
      startOn: "2026-01-15",
      termMonths: 12,
      repaymentCents: 500_000,
      repaymentCadence: "monthly",
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "0" });
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-03-16",
      periodEnd: "2026-04-30",
      interestCents: 0,
    });
    const facts = getLoanSchedule(ctx, "loan-1").schedule;
    // estimateAtStart is already 0 and the April due date exceeds it: nothing restarts, and
    // the loan reads paid off on the entered period's last day.
    expect(facts!.stillOwedCents).toBe(0);
    expect(facts!.repaidPercent).toBe(100);
    expect(facts!.payoffDate).toBe("2026-04-30");
    expect(facts!.monthsToPayoff).toBe(3);
    expect(facts!.interestStillToPayCents).toBe(0);
    expect(facts!.totalInterestCents).toBe(0);
    // Story 14.11: the period starts after the walk already owes 0, so its principal split
    // clamps to the debt at its start — nothing left to pay off.
    expect(facts!.interestEntries[0]?.principalCents).toBe(0);
  });

  it("a zero anchored balance leaves no phantom interest while the pure walk still runs", () => {
    const { ctx, clock } = setup();
    // $1,000.00 at 12% with $100.00 a month: the pure walk runs to early 2027, but a period
    // entered over all of 2026 has 12 × $100.00 due inside it — enough to close the loan, so
    // nothing restarts and the pure rows after today must not be counted either.
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 100_000,
      startOn: "2026-01-15",
      termMonths: 24,
      repaymentCents: 10_000,
      repaymentCadence: "monthly",
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "12" });
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-01-15",
      periodEnd: "2026-12-31",
      interestCents: 0,
    });
    // Today sits inside the entered period, well before the pure payoff.
    clock.set("2026-03-15T09:00:00Z");
    const facts = getLoanSchedule(ctx, "loan-1").schedule;
    expect(facts!.payoffDate).toBe("2026-12-31");
    expect(facts!.interestPaidCents).toBe(0);
    expect(facts!.totalInterestCents).toBe(0);
    // No restart exists: nothing is owed forward — no phantom rows from the replaced walk.
    expect(facts!.interestStillToPayCents).toBe(0);
    expect(facts!.interestStillToPayCents).toBeLessThanOrEqual(facts!.totalInterestCents);
  });

  it("counts the pure rows still to run before a future entered period", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2027-04-01",
      periodEnd: "2027-06-30",
      interestCents: 900_000,
    });
    const facts = getLoanSchedule(ctx, "loan-1").schedule;
    const plain = setup();
    seedLoan(plain.ctx);
    // What the pure estimate still has to run between today and the entered period: the
    // stretch the anchor has not replaced yet, so it belongs in the sum.
    const between = getLoanSchedule(plain.ctx, "loan-1")
      .schedule!.rows.filter(
        (row) => row.date.toString() > "2026-07-15" && row.date.toString() < "2027-04-01",
      )
      .reduce((sum, row) => sum + row.interestCents, 0);
    expect(between).toBeGreaterThan(0);
    // The whole total (entered + restart) plus that pure stretch, with nothing double-counted.
    expect(facts!.interestStillToPayCents).toBe(facts!.totalInterestCents + between);
  });
});

// Story 14.3: the Balance-over-time chart series on the memory uow. The Actual line walks the
// ledger's month-end snapshots; Projected follows the 14.2 composite from today; With-extras
// runs the cap assumption when the terms record one.
describe("getLoanSchedule chart (story 14.3)", () => {
  /** The tracer loan's ledger: opening at the borrowed amount, then the pure walk's month-ends. */
  const ledgerMonthEnds = [
    { asOf: "2025-07-15", balanceCents: -60_000_000 },
    { asOf: "2026-01-31", balanceCents: -59_866_667 },
    { asOf: "2026-02-28", balanceCents: -59_732_667 },
    { asOf: "2026-03-31", balanceCents: -59_597_997 },
    { asOf: "2026-04-30", balanceCents: -59_462_654 },
    { asOf: "2026-05-31", balanceCents: -59_326_634 },
    { asOf: "2026-06-30", balanceCents: -59_189_934 },
    { asOf: "2026-07-15", balanceCents: -59_077_213 },
  ] as const;

  function seedSnapshots(
    uow: MemoryUnitOfWork,
    accountId: string,
    balances: readonly { readonly asOf: string; readonly balanceCents: number }[],
  ) {
    uow.state.balanceSnapshots.push(
      ...balances.map((b, i) => ({
        id: `snap-${accountId}-${i}` as Id<"BalanceSnapshot">,
        accountId: accountId as Id<"Account">,
        asOf: b.asOf,
        balanceCents: b.balanceCents,
        source: "statement" as const,
        importBatchId: null,
        createdAt: STAMP,
        updatedAt: STAMP,
      })),
    );
  }

  it("walks the ledger month-ends and meets the projection at today", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    seedSnapshots(uow, "loan-1", ledgerMonthEnds);
    const chart = getLoanSchedule(ctx, "loan-1").schedule!.chart;
    // The snapshot history starts before the loan; the line starts at the loan's start month,
    // at each month-end, with liabilities negated, and ends today.
    expect(chart.actual).toEqual([
      { date: "2026-01-31", balanceCents: 59_866_667 },
      { date: "2026-02-28", balanceCents: 59_732_667 },
      { date: "2026-03-31", balanceCents: 59_597_997 },
      { date: "2026-04-30", balanceCents: 59_462_654 },
      { date: "2026-05-31", balanceCents: 59_326_634 },
      { date: "2026-06-30", balanceCents: 59_189_934 },
      { date: "2026-07-15", balanceCents: 59_077_213 },
    ]);
    // Projected starts where the ledger ends and runs month-ends to the payoff at zero.
    expect(chart.projected[0]).toEqual({ date: "2026-07-15", balanceCents: 59_077_213 });
    expect(chart.projected[1]).toEqual({ date: "2026-07-31", balanceCents: 59_077_213 });
    expect(chart.projected.at(-1)).toEqual({ date: "2047-04-15", balanceCents: 0 });
    for (let i = 1; i < chart.projected.length; i++) {
      expect(chart.projected[i]?.balanceCents).toBeLessThanOrEqual(
        chart.projected[i - 1]?.balanceCents ?? 0,
      );
    }
    expect(chart.payoffDate).toBe("2047-04-15");
    // No cap recorded: no With-extras series and no second payoff date.
    expect(chart.withExtras).toBeNull();
    expect(chart.payoffWithExtrasDate).toBeNull();
    expect(chart.yearlyExtraCapCents).toBeNull();
  });

  it("adds the With-extras line and an earlier payoff when a yearly cap is recorded", () => {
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
      comparisonRate: "6.42",
      yearlyExtraCapCents: 10_000_00,
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6.5" });
    seedSnapshots(uow, "loan-1", ledgerMonthEnds);
    const chart = getLoanSchedule(ctx, "loan-1").schedule!.chart;
    expect(chart.yearlyExtraCapCents).toBe(10_000_00);
    expect(chart.withExtras).not.toBeNull();
    // Same starting point as Projected — the balance owed today — and it ends at zero,
    // strictly earlier than the no-extras payoff of 2047-04-15.
    expect(chart.withExtras?.[0]).toEqual({ date: "2026-07-15", balanceCents: 59_077_213 });
    expect(chart.withExtras?.at(-1)).toEqual({
      date: chart.payoffWithExtrasDate,
      balanceCents: 0,
    });
    expect((chart.payoffWithExtrasDate ?? "9999") < "2047-04-15").toBe(true);
    for (let i = 1; i < (chart.withExtras?.length ?? 0); i++) {
      expect(chart.withExtras?.[i]?.balanceCents).toBeLessThanOrEqual(
        chart.withExtras?.[i - 1]?.balanceCents ?? 0,
      );
    }
    // A year in, the extras line already owes less than the plain projection.
    const extrasAfter = chart.withExtras?.find((p) => p.date === "2027-07-31");
    const plainAfter = chart.projected.find((p) => p.date === "2027-07-31");
    expect(extrasAfter?.balanceCents).toBeLessThan(plainAfter?.balanceCents ?? 0);
  });

  it("projects from the anchored figures once a quarter is entered", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    addLoanInterestEntry(ctx, {
      accountId: "loan-1",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      interestCents: 900_000,
    });
    seedSnapshots(uow, "loan-1", ledgerMonthEnds);
    const chart = getLoanSchedule(ctx, "loan-1").schedule!.chart;
    // The ledger still plots the ledger; the projection restarts from the corrected balance
    // (59,161,154¢, the 14.2 pin) and pays off on the restart's date.
    expect(chart.actual.at(-1)).toEqual({ date: "2026-07-15", balanceCents: 59_077_213 });
    expect(chart.projected[0]).toEqual({ date: "2026-07-15", balanceCents: 59_161_154 });
    expect(chart.projected.at(-1)).toEqual({ date: "2047-05-01", balanceCents: 0 });
  });

  it("shows the ledger only once the loan is paid off", () => {
    const { ctx, uow } = setup();
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 30_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 20_000,
      repaymentCadence: "monthly",
      // A cap cannot draw a With-extras line for a debt that no longer exists.
      yearlyExtraCapCents: 10_000_00,
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    seedSnapshots(uow, "loan-1", [
      { asOf: "2025-07-15", balanceCents: -30_000 },
      { asOf: "2026-01-31", balanceCents: -10_150 },
      { asOf: "2026-02-28", balanceCents: 0 },
    ]);
    const chart = getLoanSchedule(ctx, "loan-1").schedule!.chart;
    expect(chart.actual.map((p) => p.balanceCents)).toEqual([10_150, 0, 0, 0, 0, 0, 0]);
    // Payoff (2026-02-15) is in the past: no forward series, and the label rides the zero line.
    expect(chart.projected).toEqual([]);
    expect(chart.payoffDate).toBe("2026-02-15");
    expect(chart.withExtras).toBeNull();
    expect(chart.payoffWithExtrasDate).toBeNull();
  });

  it("plots zeros where the ledger has no snapshots yet", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    const chart = getLoanSchedule(ctx, "loan-1").schedule!.chart;
    // Port contract: no snapshot means the balance starts at 0 — the line exists, at 0.
    expect(chart.actual.map((p) => p.balanceCents)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});

// Story 14.4: the linked offset is netted into every baseline walk, and `loanWhatIf` answers
// "what if I pay extra?" and "what if my offset held more?" as pure reads — the domain walk
// re-run from today reproduces each answer cent for cent, and nothing is ever written.
describe("getLoanSchedule with a linked offset (story 14.4)", () => {
  function seedOffsetBalance(uow: MemoryUnitOfWork, balanceCents: number) {
    uow.state.balanceSnapshots.push({
      id: "snap-offset-1" as Id<"BalanceSnapshot">,
      accountId: "offset-1" as Id<"Account">,
      asOf: "2025-07-15",
      balanceCents,
      source: "statement",
      importBatchId: null,
      createdAt: STAMP,
      updatedAt: STAMP,
    });
  }

  function seedLoanWithOffset(ctx: ReturnType<typeof setup>["ctx"]) {
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      yearlyExtraCapCents: 10_000_00,
      offsetAccountId: "offset-1",
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6.5" });
  }

  it("nets the offset balance out of the interest base of every walk", () => {
    const { ctx, uow } = setup();
    seedLoanWithOffset(ctx);
    seedOffsetBalance(uow, 1_850_000);
    const result = getLoanSchedule(ctx, "loan-1").schedule!;
    expect(result.offsetCents).toBe(1_850_000);
    // First month: (60000000 − 1850000) × 6 ÷ 1200 = 290,750¢ — $92.50 of interest gone.
    expect(result.rows[0]?.interestCents).toBe(290_750);
    // Every month repays more principal: below the unlinked pin, and paid off earlier.
    expect(result.stillOwedCents).toBeLessThan(59_077_213);
    expect(result.payoffDate < "2047-04-15").toBe(true);
    // The With-extras run and the chart's forward lines net the same offset.
    expect(result.chart.withExtras).not.toBeNull();
    expect(result.chart.projected[0]?.balanceCents).toBe(result.stillOwedCents);
  });

  it("nets nothing without a link, and clamps an odd negative balance to zero", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    expect(getLoanSchedule(ctx, "loan-1").schedule!.offsetCents).toBe(0);

    const linked = setup();
    seedLoanWithOffset(linked.ctx);
    seedOffsetBalance(linked.uow, -500_000);
    const odd = getLoanSchedule(linked.ctx, "loan-1").schedule!;
    expect(odd.offsetCents).toBe(0);
    // With nothing netted the walk is exactly the unlinked one.
    expect(odd.stillOwedCents).toBe(59_077_213);
    expect(odd.payoffDate).toBe("2047-04-15");
  });
});

describe("loanWhatIf (story 14.4)", () => {
  /** The 14.3 template handed: today's balance, current rate, first repayment a month out. */
  function handWalk(
    principalCents: number,
    startDate: string,
    over: {
      offsetCents?: number;
      extraRepaymentCents?: number;
      oneOffExtra?: { effectiveFrom: string; cents: number };
    } = {},
  ) {
    return mortgageSchedule({
      principalCents,
      annualRatePercent: "6.5",
      monthlyRepaymentCents: 433_333,
      offsetCents: over.offsetCents ?? 0,
      ...(over.extraRepaymentCents === undefined
        ? {}
        : { extraRepaymentCents: over.extraRepaymentCents }),
      ...(over.oneOffExtra === undefined
        ? {}
        : {
            oneOffExtra: {
              effectiveFrom: parseDate(over.oneOffExtra.effectiveFrom),
              cents: over.oneOffExtra.cents,
            },
          }),
      startDate: parseDate(startDate),
    });
  }

  function seedLoanWithOffset(
    ctx: ReturnType<typeof setup>["ctx"],
    uow: MemoryUnitOfWork,
    offsetCents: number,
  ) {
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      offsetAccountId: "offset-1",
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6.5" });
    uow.state.balanceSnapshots.push({
      id: "snap-offset-1" as Id<"BalanceSnapshot">,
      accountId: "offset-1" as Id<"Account">,
      asOf: "2025-07-15",
      balanceCents: offsetCents,
      source: "statement",
      importBatchId: null,
      createdAt: STAMP,
      updatedAt: STAMP,
    });
  }

  it("echoes the baseline for `{}` and writes nothing at all", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    const facts = getLoanSchedule(ctx, "loan-1").schedule!;
    const auditBefore = uow.state.audit.length;

    const answer = loanWhatIf(ctx, { accountId: "loan-1" });
    expect(Object.keys(answer).sort()).toEqual(["accountId", "baseline", "extras", "offset"]);
    expect(answer.accountId).toBe("loan-1");
    expect(answer.extras).toBeNull();
    expect(answer.offset).toBeNull();
    // The echo is the corrected walk from today: same payoff and interest the GET reports.
    expect(answer.baseline.payoffDate).toBe(facts.payoffDate);
    expect(answer.baseline.interestStillToPayCents).toBe(facts.interestStillToPayCents);
    const hand = handWalk(59_077_213, "2026-08-15");
    expect(answer.baseline.payoffDate).toBe(hand.payoffDate.toString());
    expect(answer.baseline.monthsToPayoff).toBe(hand.monthsToPayoff);
    expect(answer.baseline.interestStillToPayCents).toBe(hand.totalInterestCents);

    // Nothing is persisted: no audit row, no ledger, snapshot or entry row.
    expect(uow.state.audit.length).toBe(auditBefore);
    expect(uow.state.transactions).toHaveLength(0);
    expect(uow.state.balanceSnapshots).toHaveLength(0);
    expect(uow.state.loanInterestEntries).toHaveLength(0);
  });

  it("answers monthly extras over the baseline, and hands the chart its points", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    const answer = loanWhatIf(ctx, { accountId: "loan-1", extraPerPeriodCents: 50_000 });
    const hand = handWalk(59_077_213, "2026-08-15", { extraRepaymentCents: 50_000 });
    expect(answer.extras).not.toBeNull();
    expect(answer.extras!.payoffDate).toBe(hand.payoffDate.toString());
    expect(answer.extras!.monthsToPayoff).toBe(hand.monthsToPayoff);
    expect(answer.extras!.interestStillToPayCents).toBe(hand.totalInterestCents);
    expect(answer.extras!.monthsSooner).toBe(answer.baseline.monthsToPayoff - hand.monthsToPayoff);
    expect(answer.extras!.monthsSooner).toBeGreaterThan(0);
    expect(answer.extras!.interestSavedCents).toBe(
      answer.baseline.interestStillToPayCents - hand.totalInterestCents,
    );
    expect(answer.extras!.interestSavedCents).toBeGreaterThan(0);
    // No cap recorded: the cap rule never trims and the card would show no cap line.
    expect(answer.extras!.capped).toBe(false);
    expect(answer.extras!.capCents).toBeNull();
    expect(answer.extras!.usedThisFyCents).toBe(50_000 * 12);
    // Scenario month-end points: from today's balance, down to zero at the scenario payoff.
    expect(answer.extras!.points[0]).toEqual({ date: "2026-07-15", balanceCents: 59_077_213 });
    expect(answer.extras!.points.at(-1)).toEqual({
      date: hand.payoffDate.toString(),
      balanceCents: 0,
    });
    // Points carry only what the chart line needs — the walk's rows never come through.
    for (const point of answer.extras!.points) {
      expect(Object.keys(point).sort()).toEqual(["balanceCents", "date"]);
    }
  });

  it("applies a one-off once in its month; a date before today is refused", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    const answer = loanWhatIf(ctx, {
      accountId: "loan-1",
      oneOffCents: 500_000,
      oneOffDate: "2026-12-01",
    });
    const hand = handWalk(59_077_213, "2026-08-15", {
      oneOffExtra: { effectiveFrom: "2026-12-01", cents: 500_000 },
    });
    expect(answer.extras!.payoffDate).toBe(hand.payoffDate.toString());
    expect(answer.extras!.monthsSooner).toBeGreaterThan(0);

    // A date inside the month that is running lands on the walk's first row.
    const now = loanWhatIf(ctx, {
      accountId: "loan-1",
      oneOffCents: 500_000,
      oneOffDate: "2026-07-20",
    });
    const first = handWalk(59_077_213, "2026-08-15", {
      oneOffExtra: { effectiveFrom: "2026-08-15", cents: 500_000 },
    });
    expect(now.extras!.payoffDate).toBe(first.payoffDate.toString());

    // Refusals, each writing nothing.
    const auditBefore = uow.state.audit.length;
    expectAppError(
      () => loanWhatIf(ctx, { accountId: "loan-1", oneOffCents: 500_000 }),
      "Validation",
    );
    expectAppError(
      () =>
        loanWhatIf(ctx, {
          accountId: "loan-1",
          oneOffCents: 500_000,
          oneOffDate: "2026-07-14",
        }),
      "Validation",
    );
    expect(uow.state.audit.length).toBe(auditBefore);
  });

  it("trims to the yearly cap per the design-note example, half-even", () => {
    const { ctx, clock } = setup();
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      yearlyExtraCapCents: 10_000_00,
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6.5" });
    clock.set("2026-11-20T09:00:00Z");
    const stillOwed = getLoanSchedule(ctx, "loan-1").schedule!.stillOwedCents;

    // Nov 2026: $500/mo × 8 months to 30 Jun + a $5,000 Dec one-off = $9,000 of $10,000.
    const under = loanWhatIf(ctx, {
      accountId: "loan-1",
      extraPerPeriodCents: 50_000,
      oneOffCents: 500_000,
      oneOffDate: "2026-12-10",
    });
    expect(under.extras!.capped).toBe(false);
    expect(under.extras!.capCents).toBe(10_000_00);
    expect(under.extras!.usedThisFyCents).toBe(50_000 * 8 + 500_000);

    // $1,500/mo busts the cap: the one-off stays, the monthly falls to (cap − one-off) ÷ 8.
    const over = loanWhatIf(ctx, {
      accountId: "loan-1",
      extraPerPeriodCents: 150_000,
      oneOffCents: 500_000,
      oneOffDate: "2026-12-10",
    });
    expect(over.extras!.capped).toBe(true);
    expect(over.extras!.usedThisFyCents).toBe(1_000_000);
    const hand = handWalk(stillOwed, "2026-12-20", {
      extraRepaymentCents: 62_500,
      oneOffExtra: { effectiveFrom: "2026-12-10", cents: 500_000 },
    });
    expect(over.extras!.payoffDate).toBe(hand.payoffDate.toString());
    expect(over.extras!.monthsToPayoff).toBe(hand.monthsToPayoff);
  });

  it("excludes a one-off dated in the next financial year from the counter", () => {
    const { ctx, clock } = setup();
    setLoanTerms(ctx, {
      accountId: "loan-1",
      lender: "Demo Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      yearlyExtraCapCents: 10_000_00,
    });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-01-15", rate: "6" });
    addLoanRateChange(ctx, { accountId: "loan-1", effectiveFrom: "2026-07-15", rate: "6.5" });
    clock.set("2026-11-20T09:00:00Z");
    const stillOwed = getLoanSchedule(ctx, "loan-1").schedule!.stillOwedCents;

    // Aug 2027 sits in FY2028: this FY only counts the $100 monthly × 8 months.
    const answer = loanWhatIf(ctx, {
      accountId: "loan-1",
      extraPerPeriodCents: 10_000,
      oneOffCents: 900_000,
      oneOffDate: "2027-08-01",
    });
    expect(answer.extras!.usedThisFyCents).toBe(10_000 * 8);
    expect(answer.extras!.capped).toBe(false);
    // The one-off still walks: it lands next FY, later than this FY's cap ever cares.
    const hand = handWalk(stillOwed, "2026-12-20", {
      extraRepaymentCents: 10_000,
      oneOffExtra: { effectiveFrom: "2027-08-01", cents: 900_000 },
    });
    expect(answer.extras!.payoffDate).toBe(hand.payoffDate.toString());
  });

  it("answers the offset slider against the netted baseline, both directions", () => {
    const { ctx, uow } = setup();
    seedLoanWithOffset(ctx, uow, 1_850_000);
    const facts = getLoanSchedule(ctx, "loan-1").schedule!;
    // The baseline the slider compares against already nets today's offset balance.
    const handBase = handWalk(facts.stillOwedCents, "2026-08-15", { offsetCents: 1_850_000 });
    const answer = loanWhatIf(ctx, { accountId: "loan-1", offsetCents: 6_000_000 });
    expect(answer.baseline.payoffDate).toBe(handBase.payoffDate.toString());
    const handBigger = handWalk(facts.stillOwedCents, "2026-08-15", { offsetCents: 6_000_000 });
    expect(answer.offset!.payoffDate).toBe(handBigger.payoffDate.toString());
    expect(answer.offset!.monthsSooner).toBe(
      answer.baseline.monthsToPayoff - handBigger.monthsToPayoff,
    );
    expect(answer.offset!.monthsSooner).toBeGreaterThan(0);
    expect(answer.offset!.interestSavedCents).toBeGreaterThan(0);

    // A smaller offset — down to zero, the tile's "vs no offset" run — runs and costs more.
    const zero = loanWhatIf(ctx, { accountId: "loan-1", offsetCents: 0 });
    expect(zero.offset!.monthsSooner).toBeLessThan(0);
    expect(zero.offset!.interestSavedCents).toBeLessThan(0);
    const handZero = handWalk(facts.stillOwedCents, "2026-08-15", { offsetCents: 0 });
    expect(zero.offset!.payoffDate).toBe(handZero.payoffDate.toString());
    // The extras answer never joins in: with or without extras typed, the offset answer is
    // the same, and the extras answer ignores the slider too.
    const both = loanWhatIf(ctx, {
      accountId: "loan-1",
      extraPerPeriodCents: 50_000,
      offsetCents: 6_000_000,
    });
    expect(both.offset).toEqual(answer.offset);
    const extrasOnly = loanWhatIf(ctx, { accountId: "loan-1", extraPerPeriodCents: 50_000 });
    expect(both.extras).toEqual(extrasOnly.extras);
  });

  it("refuses an offset scenario on a loan with no offset account", () => {
    const { ctx } = setup();
    seedLoan(ctx);
    expectAppError(
      () => loanWhatIf(ctx, { accountId: "loan-1", offsetCents: 6_000_000 }),
      "Validation",
    );
    expectAppError(() => loanWhatIf(ctx, { accountId: "loan-1", offsetCents: 0 }), "Validation");
  });

  it("guards like the GET and refuses malformed input before reading", () => {
    const { ctx, uow, viewerA } = setup();
    seedLoan(ctx);
    expectAppError(() => loanWhatIf(viewerA, { accountId: "loan-hidden" }), "NotFound");
    expectAppError(() => loanWhatIf(ctx, { accountId: "acc-main" }), "NotFound");
    expectAppError(() => loanWhatIf(ctx, { accountId: "missing" }), "NotFound");
    // A terms-free loan answers with the very message the writes give.
    const bare = setup();
    expect(() => loanWhatIf(bare.ctx, { accountId: "loan-1" })).toThrow(
      LOAN_TERMS_REQUIRED_MESSAGE,
    );
    // Malformed amounts and shapes die in the schema: negative, fractional, unknown fields.
    for (const body of [
      { accountId: "loan-1", extraPerPeriodCents: -1 },
      { accountId: "loan-1", extraPerPeriodCents: 1.5 },
      { accountId: "loan-1", oneOffCents: "500000" },
      { accountId: "loan-1", oneOffDate: "2026-13-45" },
      { accountId: "loan-1", bogus: 1 },
    ]) {
      expect(() => loanWhatIf(ctx, body as never), JSON.stringify(body)).toThrow();
    }
    expect(uow.state.audit).toHaveLength(3); // only seedLoan's terms + two rate changes
  });
});

// Story 14.11 (the epic 14 sweep): a hand-added loan that has already paid off reads closed
// — zero owed, no next due, a split bounded by the payoff; `buildSchedule` answers figures
// without the chart for compute-only callers; and the what-if path walks no month-end
// snapshots.
describe("story 14.11: paid-off reads closed, chart-less what-if", () => {
  const a = "person-a" as Id<"Person">;

  it("a hand-added loan paid off before today reads closed end to end", () => {
    const { ctx } = setup();
    // $1,000.00 at 0% with $500.00 a month from 15 Jan: the walk closes the loan on
    // 15 Mar, four months before today.
    const id = addLoanByHand(ctx, {
      name: "Closed loan",
      lender: "Hand Bank",
      loanType: "principal_and_interest",
      rate: "0",
      termMonths: 12,
      startOn: "2026-01-15",
      borrowedCents: 100_000,
      repaymentCents: 50_000,
      repaymentCadence: "monthly",
      owners: [{ personId: a, shareBp: 10_000 }],
    });
    const facts = getLoanSchedule(ctx, id).schedule;
    expect(facts).not.toBeNull();
    expect(facts!.stillOwedCents).toBe(0);
    expect(facts!.repaidPercent).toBe(100);
    // The defect: the next-due stepper ran unbounded past the payoff, so a closed loan
    // still promised its next payment.
    expect(facts!.payoffDate < "2026-07-15").toBe(true);
    expect(facts!.nextDueDate).toBeNull();
    // The chart holds no forward line and no extras line for a debt that is gone.
    expect(facts!.chart.projected).toEqual([]);
    expect(facts!.chart.payoffDate).toBe(facts!.payoffDate);
    // A statement period straddling the loan's true close splits at most the balance owed
    // at its start: three due dates in 2026-01-15→2026-03-31 would otherwise split
    // $150,000.00 of principal off a $100,000.00 loan.
    addLoanInterestEntry(ctx, {
      accountId: id,
      periodStart: "2026-01-15",
      periodEnd: "2026-03-31",
      interestCents: 0,
    });
    const closed = getLoanSchedule(ctx, id).schedule;
    expect(closed!.stillOwedCents).toBe(0);
    expect(closed!.nextDueDate).toBeNull();
    expect(closed!.interestEntries[0]?.principalCents).toBe(100_000);
  });

  it("buildSchedule with chart:false answers every figure and no lines", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    const full = getLoanSchedule(ctx, "loan-1").schedule!;
    const lean = uow.read((repos) =>
      buildSchedule(ctx, repos, "loan-1", parseDate("2026-07-15"), { chart: false }),
    );
    expect(lean.schedule?.chart).toBeNull();
    const { chart: _fullChart, ...fullFigures } = full;
    const { chart: _leanChart, ...leanFigures } = lean.schedule!;
    expect(leanFigures).toEqual(fullFigures);
  });

  it("the what-if answer never walks the ledger's month-end snapshots", () => {
    const { ctx, uow } = setup();
    seedLoan(ctx);
    let walks = 0;
    const inner = uow.read.bind(uow);
    (uow as unknown as { read: (fn: (repos: ReadRepos) => unknown) => unknown }).read = (fn) =>
      inner((repos) =>
        fn({
          ...repos,
          balanceSnapshots: {
            ...repos.balanceSnapshots,
            balanceAsOf: (...args: Parameters<typeof repos.balanceSnapshots.balanceAsOf>) => {
              walks += 1;
              return repos.balanceSnapshots.balanceAsOf(...args);
            },
          },
        }),
      );
    // The GET walks the month-ends for the Actual line…
    getLoanSchedule(ctx, "loan-1");
    expect(walks).toBeGreaterThan(0);
    // …the what-if answer builds no chart and asks for no snapshot (story 14.11), while
    // its figures stay exactly the GET's baseline.
    walks = 0;
    const facts = getLoanSchedule(ctx, "loan-1").schedule!;
    walks = 0;
    const answer = loanWhatIf(ctx, { accountId: "loan-1" });
    expect(walks).toBe(0);
    expect(answer.baseline.payoffDate).toBe(facts.payoffDate);
    expect(answer.baseline.interestStillToPayCents).toBe(facts.interestStillToPayCents);
  });
});

// Story 14.5: `loans.addLoanByHand` — one save that makes the account, its terms and its
// starting rate atomically. The three reused use cases stamp their own audit rows and the
// composite adds none; every refusal — zod, owners, an unwalkable repayment — persists nothing.
describe("addLoanByHand", () => {
  const a = "person-a" as Id<"Person">;
  const b = "person-b" as Id<"Person">;

  /** The AC 2 loan: $400,000.00 @ 6%, 20 years, P&I $2,865.75 a month from the clock's today. */
  function handTerms(over: Record<string, unknown> = {}): AddLoanByHandInput {
    return {
      name: "Home loan",
      lender: "Hand Bank",
      loanType: "principal_and_interest",
      rate: "6",
      termMonths: 240,
      startOn: "2026-07-15",
      borrowedCents: 40_000_000,
      repaymentCents: 286_575,
      repaymentCadence: "monthly",
      owners: [{ personId: a, shareBp: 10_000 }],
      ...over,
    };
  }

  it("makes the account, its terms and its starting rate, each audited once", () => {
    const { ctx, uow } = setup();
    const id = addLoanByHand(ctx, handTerms());
    const account = uow.state.accounts.find((row) => row.id === id);
    expect(account).toMatchObject({
      name: "Home loan",
      type: "home_loan",
      currency: "AUD",
      isPrivate: false,
    });
    expect(uow.state.accountOwners.filter((row) => row.accountId === id)).toEqual([
      {
        accountId: id,
        personId: a,
        shareBp: 10_000,
        createdAt: "2026-07-15T09:00:00.000Z",
        updatedAt: "2026-07-15T09:00:00.000Z",
      },
    ]);
    expect(uow.state.loanTerms).toEqual([
      {
        accountId: id,
        lender: "Hand Bank",
        loanType: "principal_and_interest",
        borrowedCents: 40_000_000,
        startOn: "2026-07-15",
        termMonths: 240,
        repaymentCents: 286_575,
        repaymentCadence: "monthly",
        comparisonRate: null,
        yearlyExtraCapCents: null,
        offsetAccountId: null,
        createdAt: "2026-07-15T09:00:00.000Z",
        updatedAt: "2026-07-15T09:00:00.000Z",
      },
    ]);
    expect(uow.state.loanRateChanges).toEqual([
      {
        id: expect.any(String),
        accountId: id,
        effectiveFrom: "2026-07-15",
        rate: "6",
        createdAt: "2026-07-15T09:00:00.000Z",
        updatedAt: "2026-07-15T09:00:00.000Z",
      },
    ]);
    // Exactly the three reused use cases' audit rows — the composite adds none.
    expect(uow.state.audit.map((row) => [row.entity, row.action, row.accountId])).toEqual([
      ["account", "create", id],
      ["loan_terms", "create", id],
      ["loan_rate_change", "create", id],
    ]);
    expect(JSON.parse(uow.state.audit[0]?.after ?? "null")).toMatchObject({
      id,
      name: "Home loan",
      owners: [{ accountId: id, personId: a, shareBp: 10_000 }],
    });
    expect(JSON.parse(uow.state.audit[1]?.after ?? "null")).toEqual(uow.state.loanTerms[0]);
    expect(JSON.parse(uow.state.audit[2]?.after ?? "null")).toEqual(uow.state.loanRateChanges[0]);
    // The detail answers the schedule its terms imply: a walk, 0% repaid at the start,
    // the 20-year payoff a hand amortisation gives for $2,865.75 a month at 6%.
    const facts = getLoanSchedule(ctx, id).schedule;
    expect(facts).not.toBeNull();
    expect(facts?.currentRate).toBe("6");
    expect(facts?.repaidPercent).toBe(0);
    expect(facts?.monthsToPayoff).toBeGreaterThan(230);
    expect(facts?.monthsToPayoff).toBeLessThanOrEqual(240);
  });

  it("a past start owes less already: the walk-derived % repaid is above zero", () => {
    const { ctx } = setup();
    const id = addLoanByHand(ctx, handTerms({ startOn: "2025-07-15" }));
    const facts = getLoanSchedule(ctx, id).schedule;
    expect(facts).not.toBeNull();
    expect(facts?.repaidPercent).toBeGreaterThan(0);
    expect(facts?.stillOwedCents).toBeLessThan(40_000_000);
    // With no ledger history, the projected line answers: today down to the payoff.
    expect((facts?.chart.projected.length ?? 0) > 1).toBe(true);
  });

  it("a 50/50 split leaves two owner rows and the partner can open the loan", () => {
    const { ctx, uow, clock } = setup();
    const id = addLoanByHand(
      ctx,
      handTerms({
        owners: [
          { personId: a, shareBp: 5_000 },
          { personId: b, shareBp: 5_000 },
        ],
      }),
    );
    expect(
      uow.state.accountOwners
        .filter((row) => row.accountId === id)
        .map((row) => row.shareBp)
        .sort((x, y) => x - y),
    ).toEqual([5_000, 5_000]);
    const viewerB = { ...ctx, viewer: personViewer(b, clock.now()) };
    expect(getLoanSchedule(viewerB, id).schedule).not.toBeNull();
  });

  it("refuses terms the projection could never walk, persisting nothing", () => {
    const { ctx, uow } = setup();
    // $100.00 a month never reaches the $2,000.00 the first month's interest costs.
    expectAppError(() => addLoanByHand(ctx, handTerms({ repaymentCents: 10_000 })), "Validation");
    try {
      addLoanByHand(ctx, handTerms({ repaymentCents: 10_000 }));
    } catch (error) {
      expect((error as AppError).message).toContain("first-month interest");
    }
    expect(uow.state.accounts).toHaveLength(4); // only the fixtures'
    expect(uow.state.loanTerms).toHaveLength(0);
    expect(uow.state.loanRateChanges).toHaveLength(0);
    expect(uow.state.audit).toHaveLength(0);
  });

  it("refuses invalid money, rate and term before writing", () => {
    const { ctx, uow } = setup();
    const bodies: unknown[] = [
      handTerms({ borrowedCents: 0 }),
      handTerms({ borrowedCents: -1 }),
      handTerms({ repaymentCents: 0 }),
      handTerms({ rate: "abc" }),
      handTerms({ rate: "-6" }),
      handTerms({ rate: 6 }),
      handTerms({ rate: "6e2" }),
      handTerms({ termMonths: 0 }),
      handTerms({ termMonths: 1201 }),
      handTerms({ termMonths: 12.5 }),
      handTerms({ startOn: "2026-13-45" }),
      handTerms({ name: "" }),
      handTerms({ lender: "" }),
      handTerms({ loanType: "mortgage" }),
      handTerms({ repaymentCadence: "daily" }),
      handTerms({ currency: "USD" }),
      handTerms({ isPrivate: true }),
    ];
    for (const body of bodies) {
      expectAppError(() => addLoanByHand(ctx, body as never), "Validation");
    }
    expect(uow.state.accounts).toHaveLength(4);
    expect(uow.state.loanTerms).toHaveLength(0);
    expect(uow.state.loanRateChanges).toHaveLength(0);
    expect(uow.state.audit).toHaveLength(0);
  });

  it("refuses bad owners — empty, an uneven split, a repeat, a stranger, a zero share", () => {
    const { ctx, uow } = setup();
    const stranger = "01JSTRANGER0000000000000" as never;
    const bodies: unknown[] = [
      handTerms({ owners: [] }),
      handTerms({
        owners: [
          { personId: a, shareBp: 6_000 },
          { personId: b, shareBp: 3_000 },
        ],
      }),
      handTerms({
        owners: [
          { personId: a, shareBp: 5_000 },
          { personId: a, shareBp: 5_000 },
        ],
      }),
      handTerms({ owners: [{ personId: stranger, shareBp: 10_000 }] }),
      handTerms({
        owners: [
          { personId: a, shareBp: 10_000 },
          { personId: b, shareBp: 0 },
        ],
      }),
    ];
    for (const body of bodies) {
      expectAppError(() => addLoanByHand(ctx, body as never), "Validation");
    }
    // The stranger dies inside the transaction too: no account survives the refusal.
    expect(uow.state.accounts).toHaveLength(4);
    expect(uow.state.accountOwners).toHaveLength(1); // only the fixtures' hidden loan owner
    expect(uow.state.loanTerms).toHaveLength(0);
    expect(uow.state.loanRateChanges).toHaveLength(0);
    expect(uow.state.audit).toHaveLength(0);
  });

  it("a failed audit leaves no partial loan: the whole save is one transaction", () => {
    const { ctx, uow } = setup();
    uow.failAudit = true;
    try {
      expect(() => addLoanByHand(ctx, handTerms())).toThrow();
    } finally {
      uow.failAudit = false;
    }
    expect(uow.state.accounts).toHaveLength(4);
    expect(uow.state.accountOwners).toHaveLength(1);
    expect(uow.state.loanTerms).toHaveLength(0);
    expect(uow.state.loanRateChanges).toHaveLength(0);
    expect(uow.state.audit).toHaveLength(0);
  });
});
