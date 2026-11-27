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
import {
  addLoanInterestEntry,
  deleteLoanInterestEntry,
  LOAN_TERMS_REQUIRED_MESSAGE,
} from "./loan-interest-entry.ts";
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
    expect(facts!.interestEntries[0]?.principalCents).toBe(500_000);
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
