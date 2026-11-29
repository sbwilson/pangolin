// The property figures read model (story 14.8): months fold from `propertyMonths` and entered
// `loan_interest_entry` figures only — a month no period ends in is a gap (null), never zero
// and never estimated. Runs on both adapters: the fold must answer alike.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createUnitOfWork,
  type Db,
  loadMigrations,
  migrate,
  openDatabase,
  packageMigrationsDir,
} from "@pangolin/db";
import type { Id } from "@pangolin/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordBalanceSnapshot } from "../accounts/balance.ts";
import { createAccount } from "../accounts/create-account.ts";
import { createCategory } from "../classify/categories.ts";
import { createCategoryGroup } from "../classify/category-groups.ts";
import type { UseCaseContext } from "../context.ts";
import { AppError } from "../errors.ts";
import { createPerson } from "../identity/create-person.ts";
import { createTransaction } from "../ledger/create-transaction.ts";
import { addLoanInterestEntry } from "../loans/loan-interest-entry.ts";
import { addLoanRateChange } from "../loans/loan-rate-change.ts";
import { setLoanTerms } from "../loans/loan-terms.ts";
import type { UnitOfWork } from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { manualClock, sequentialIds } from "../testing/fixtures.ts";
import { memoryUnitOfWork } from "../testing/memory-uow.ts";
import { personViewer, type Viewer } from "../viewer.ts";
import { propertyFigures, ratioPermille } from "./figures.ts";

const clock = manualClock("2026-09-27T00:00:00Z");
const T = "2026-09-27T00:00:00.000Z";
const TODAY = "2026-09-27";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-figures-"));
  db = openDatabase(join(dir, "test.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Two partners, an investment property on a shared value account and a shared `home_loan`
 * with its terms, first rate and three entered periods (two end in June, so a month with
 * several entries sums). The ledger carries rent and costs on the value account, one
 * uncategorised cost, a repayment and the loan's own interest charge on the loan account —
 * and the loan's ledger interest must never fold as money. `rents` sets the two FY2026 rents
 * so the gearing labels can vary. Today is 2026-09-27, so FY2026 is the last completed year.
 */
function fixture(uow: UnitOfWork, rents: readonly [number, number] = [250_000, 250_000]) {
  const newId = sequentialIds();
  const ctxOf = (viewer: Viewer): UseCaseContext => ({ viewer, clock, newId, uow });
  const sys = ctxOf(systemViewer("cli:test"));
  const a = createPerson(sys, { displayName: "A", colour: "#000000" });
  const b = createPerson(sys, { displayName: "B", colour: "#ffffff" });
  const as = (id: Id<"Person">) => ctxOf(personViewer(id, clock.now()));
  const value = createAccount(sys, {
    name: "Villa Vale",
    type: "property",
    currency: "AUD",
    isPrivate: false,
    owners: [
      { personId: a, shareBp: 5000 },
      { personId: b, shareBp: 5000 },
    ],
  });
  const loan = createAccount(sys, {
    name: "Villa Loan",
    type: "home_loan",
    currency: "AUD",
    isPrivate: false,
    owners: [
      { personId: a, shareBp: 5000 },
      { personId: b, shareBp: 5000 },
    ],
  });
  const otherValue = createAccount(sys, {
    name: "B's Flat",
    type: "property",
    currency: "AUD",
    isPrivate: true,
    owners: [{ personId: b, shareBp: 10000 }],
  });
  const emptyValue = createAccount(sys, {
    name: "Nothing Yet",
    type: "property",
    currency: "AUD",
    isPrivate: true,
    owners: [{ personId: b, shareBp: 10000 }],
  });
  const income = createCategoryGroup(sys, { name: "Property income", kind: "income" });
  const rentCat = createCategory(sys, { groupId: income.id, name: "Rent" });
  const costs = createCategoryGroup(sys, { name: "Property costs", kind: "expense" });
  const agentCat = createCategory(sys, { groupId: costs.id, name: "Agent fees" });

  const addProperty = (valueAccountId: string, loanAccountId: string | null): Id<"Property"> => {
    const id = newId<"Property">();
    uow.transaction((r) =>
      r.properties.insert({
        id,
        name: "A property",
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
      }),
    );
    return id;
  };
  const home = addProperty(value, loan);
  const loanless = addProperty(otherValue, null);
  const blank = addProperty(emptyValue, null);

  setLoanTerms(sys, {
    accountId: loan,
    lender: "Bank",
    loanType: "principal_and_interest",
    borrowedCents: 54_000_000,
    startOn: "2025-06-01",
    termMonths: 360,
    repaymentCents: 350_000,
    repaymentCadence: "monthly",
  });
  addLoanRateChange(sys, { accountId: loan, effectiveFrom: "2025-06-01", rate: "6.20" });
  recordBalanceSnapshot(sys, {
    accountId: value,
    asOf: "2026-09-01",
    balanceCents: 80_000_000,
  });
  recordBalanceSnapshot(sys, {
    accountId: loan,
    asOf: "2026-09-01",
    balanceCents: -53_000_000,
  });
  // Cash posted after the latest valuation snapshot (story 14.8 review): it moves the value
  // account's running balance, and must never move the valuation, equity or LVR, which read
  // the snapshot itself (AD-19). Unlinked to any property, so the money fold ignores it.
  createTransaction(sys, {
    accountId: value,
    postedOn: "2026-09-10",
    amountCents: 100_000,
    description: "post-valuation deposit",
  });

  const add = (
    propertyId: Id<"Property">,
    accountId: Id<"Account">,
    amountCents: number,
    postedOn: string,
    categoryId: Id<"Category"> | null = null,
  ) => {
    const t = createTransaction(sys, {
      accountId,
      postedOn,
      amountCents,
      description: `t ${amountCents} ${postedOn}`,
    });
    uow.transaction((r) => {
      const split = r.transactions.findVisible(sys.viewer, t, TODAY)?.splits[0];
      if (split === undefined) throw new Error("fixture lost its split");
      r.transactions.updateSplit({ ...split, categoryId, propertyId });
    });
  };

  add(home, value, rents[0], "2026-05-10", rentCat.id);
  add(home, value, rents[1], "2026-06-10", rentCat.id);
  add(home, value, -41_000, "2026-05-02", agentCat.id);
  add(home, value, -900, "2026-06-15"); // uncategorised cost
  add(home, loan, 350_000, "2026-06-20"); // repayment: principal, never a cost
  add(home, loan, -299_091, "2026-06-20"); // the loan ledger's own interest: ignored
  addLoanInterestEntry(sys, {
    accountId: loan,
    periodStart: "2026-05-01",
    periodEnd: "2026-05-31",
    interestCents: 280_000,
  });
  addLoanInterestEntry(sys, {
    accountId: loan,
    periodStart: "2026-06-01",
    periodEnd: "2026-06-15",
    interestCents: 200_000,
  });
  addLoanInterestEntry(sys, {
    accountId: loan,
    periodStart: "2026-06-16",
    periodEnd: "2026-06-30",
    interestCents: 99_091,
  });

  return { a, b, as, sys, uow, home, loanless, blank, otherValue, agentCat };
}

describe("ratioPermille", () => {
  it("is numerator ÷ denominator in thousandths, half away from zero, null without a positive bottom", () => {
    expect(ratioPermille(53_000_000, 80_000_000)).toBe(663); // 662.5 rounds away from zero
    expect(ratioPermille(1, 3)).toBe(333);
    expect(ratioPermille(2, 3)).toBe(667);
    expect(ratioPermille(1, 2000)).toBe(1);
    expect(ratioPermille(-1, 2000)).toBe(-1);
    expect(ratioPermille(-1, 4000)).toBe(0);
    expect(Object.is(ratioPermille(-1, 4000), -0)).toBe(false);
    expect(ratioPermille(0, 1000)).toBe(0);
    expect(ratioPermille(5, 0)).toBeNull();
    expect(ratioPermille(5, -10)).toBeNull();
    // Large figures stay exact.
    expect(ratioPermille(4_503_599_627_370_495, 9_007_199_254_740_991)).toBe(500);
  });
});

describe.each([
  ["SQLite", () => createUnitOfWork(db)],
  ["memory", () => memoryUnitOfWork()],
] as const)("properties.propertyFigures on %s", (_name, makeUow) => {
  it("folds months, FYs, gearing and balance figures for a visible property", () => {
    const h = fixture(makeUow());
    const f = propertyFigures(h.as(h.a), h.home);
    // The loan's ledger interest (−299,091) folds neither as a cost nor against principal.
    expect(f.months).toEqual([
      {
        month: "2026-09",
        rentCents: 0,
        costsCents: 0,
        costsByCategory: [],
        enteredInterestCents: null,
        netCashCents: null,
        principalCents: 0,
      },
      {
        month: "2026-08",
        rentCents: 0,
        costsCents: 0,
        costsByCategory: [],
        enteredInterestCents: null,
        netCashCents: null,
        principalCents: 0,
      },
      {
        month: "2026-07",
        rentCents: 0,
        costsCents: 0,
        costsByCategory: [],
        enteredInterestCents: null,
        netCashCents: null,
        principalCents: 0,
      },
      {
        month: "2026-06",
        rentCents: 250_000,
        costsCents: 900,
        costsByCategory: [{ categoryId: null, name: null, cents: 900 }],
        enteredInterestCents: 299_091, // the two June periods sum
        netCashCents: -49_991,
        principalCents: 350_000,
      },
      {
        month: "2026-05",
        rentCents: 250_000,
        costsCents: 41_000,
        costsByCategory: [{ categoryId: h.agentCat.id, name: "Agent fees", cents: 41_000 }],
        enteredInterestCents: 280_000,
        netCashCents: -71_000,
        principalCents: 0,
      },
    ]);
    expect(f.fys).toEqual([
      {
        fy: "FY2027",
        rentCents: 0,
        costsCents: 0,
        enteredInterestCents: null,
        netCashCents: null,
        principalCents: 0,
        monthsWithoutInterest: ["2026-07", "2026-08", "2026-09"],
      },
      {
        fy: "FY2026",
        rentCents: 500_000,
        costsCents: 41_900,
        enteredInterestCents: 579_091,
        netCashCents: -120_991,
        principalCents: 350_000,
        monthsWithoutInterest: [],
      },
    ]);
    expect(f.gearing).toEqual({ label: "negative", netCashCents: -120_991 });
    // The 2026-09-10 deposit sits on the value account after the snapshot: the running
    // balance would read 80,100,000, the valuation stays at the snapshot's own cents.
    expect(f.valuation).toEqual({ cents: 80_000_000, asOfMonth: "2026-09" });
    expect(f.loanBalanceCents).toBe(53_000_000);
    expect(f.equityCents).toBe(27_000_000);
    expect(f.lvrPermille).toBe(663);
  });

  it("labels a profitable last completed FY positive", () => {
    const positive = fixture(makeUow(), [1_000_000, 1_000_000]);
    expect(propertyFigures(positive.as(positive.a), positive.home).gearing).toEqual({
      label: "positive",
      netCashCents: 1_379_009,
    });
  });

  it("labels a break-even last completed FY neutral", () => {
    const neutral = fixture(makeUow(), [310_495, 310_496]);
    expect(propertyFigures(neutral.as(neutral.a), neutral.home).gearing).toEqual({
      label: "neutral",
      netCashCents: 0,
    });
  });

  it("refuses a property the viewer cannot see, and reads B's loanless flat without a loan", () => {
    const h = fixture(makeUow());
    expect(() => propertyFigures(h.as(h.a), h.loanless)).toThrow(AppError);
    try {
      propertyFigures(h.as(h.a), h.loanless);
    } catch (error) {
      expect((error as AppError).code).toBe("NotFound");
    }
    // B's flat: no loan means interest reads zero, not a gap; the fold still works.
    const rent = createTransaction(h.sys, {
      accountId: h.otherValue,
      postedOn: "2026-08-05",
      amountCents: 300_000,
      description: "flat rent",
    });
    h.uow.transaction((r) => {
      const split = r.transactions.findVisible(h.sys.viewer, rent, TODAY)?.splits[0];
      if (split === undefined) throw new Error("fixture lost its split");
      r.transactions.updateSplit({ ...split, propertyId: h.loanless });
    });
    const f = propertyFigures(h.as(h.b), h.loanless);
    expect(f.months).toEqual([
      {
        month: "2026-09",
        rentCents: 0,
        costsCents: 0,
        costsByCategory: [],
        enteredInterestCents: 0,
        netCashCents: 0,
        principalCents: 0,
      },
      {
        month: "2026-08",
        rentCents: 300_000,
        costsCents: 0,
        costsByCategory: [],
        enteredInterestCents: 0,
        netCashCents: 300_000,
        principalCents: 0,
      },
    ]);
    // No snapshot on the flat's value account: no valuation, so no equity and no LVR.
    expect(f.valuation).toBeNull();
    expect(f.loanBalanceCents).toBeNull();
    expect(f.equityCents).toBeNull();
    expect(f.lvrPermille).toBeNull();
    // The flat has no FY2026 months at all, so gearing has nothing to read.
    expect(f.fys).toEqual([
      {
        fy: "FY2027",
        rentCents: 300_000,
        costsCents: 0,
        enteredInterestCents: 0,
        netCashCents: 300_000,
        principalCents: 0,
        monthsWithoutInterest: [],
      },
    ]);
    expect(f.gearing).toBeNull();
  });

  it("answers empty months and no figures for a property with no activity", () => {
    const h = fixture(makeUow());
    const f = propertyFigures(h.sys, h.blank);
    expect(f.months).toEqual([]);
    expect(f.fys).toEqual([]);
    expect(f.gearing).toBeNull();
    expect(f.valuation).toBeNull();
    expect(f.loanBalanceCents).toBeNull();
    expect(f.equityCents).toBeNull();
    expect(f.lvrPermille).toBeNull();
  });

  it("refuses a property id that is nothing at all", () => {
    const h = fixture(makeUow());
    expect(() => propertyFigures(h.as(h.a), "01NOTAPROPERTY0000000000")).toThrow(AppError);
  });
});
