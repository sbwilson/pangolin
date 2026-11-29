// The story-14.9 view models (properties/view.ts): who may see which property behind which
// account, and what the Properties card folds from `propertyFigures`. Visibility answers
// `{ linked: false }` with no trace of existence — a hidden property and a nonexistent id read
// alike. Runs on both adapters, like figures.test.ts.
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
import { listPropertyCards, propertyForAccount } from "./view.ts";

// Today sits on 31 July so FY2027 is exactly one month: the July interest entry closes it, so
// the card's this-FY net cash is a number, not a gap.
const clock = manualClock("2026-07-31T00:00:00Z");
const T = "2026-07-31T00:00:00.000Z";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-property-view-"));
  db = openDatabase(join(dir, "test.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A and B share a 60/40 investment property (`home`) on a value account and a `home_loan`;
 * B privately owns a flat (`flat`, declared weekly rent, no transactions) and a blank block
 * (`blank`, nothing at all). C sees the shared accounts and owns nothing. `home` carries rents
 * in May (FY2026) and July (FY2027), an agent cost in July and one entered period ending in
 * July — so this FY nets 260,000 − 280,000 − 41,000 = −61,000 over one month, and the
 * never-valued `blank` stands in for the missing state.
 */
function fixture(uow: UnitOfWork) {
  const newId = sequentialIds();
  const ctxOf = (viewer: Viewer): UseCaseContext => ({ viewer, clock, newId, uow });
  const sys = ctxOf(systemViewer("cli:test"));
  const a = createPerson(sys, { displayName: "A", colour: "#000000" });
  const b = createPerson(sys, { displayName: "B", colour: "#ffffff" });
  const c = createPerson(sys, { displayName: "C", colour: "#ff0000" });
  const as = (id: Id<"Person">) => ctxOf(personViewer(id, clock.now()));

  const value = createAccount(sys, {
    name: "Villa Vale",
    type: "property",
    currency: "AUD",
    isPrivate: false,
    owners: [
      { personId: a, shareBp: 6000 },
      { personId: b, shareBp: 4000 },
    ],
  });
  const loan = createAccount(sys, {
    name: "Villa Loan",
    type: "home_loan",
    currency: "AUD",
    isPrivate: false,
    owners: [
      { personId: a, shareBp: 6000 },
      { personId: b, shareBp: 4000 },
    ],
  });
  const flatValue = createAccount(sys, {
    name: "B's Flat",
    type: "property",
    currency: "AUD",
    isPrivate: true,
    owners: [{ personId: b, shareBp: 10000 }],
  });
  const blankValue = createAccount(sys, {
    name: "Blank Block",
    type: "property",
    currency: "AUD",
    isPrivate: true,
    owners: [{ personId: b, shareBp: 10000 }],
  });
  const cash = createAccount(sys, {
    name: "Everyday",
    type: "transaction",
    currency: "AUD",
    isPrivate: false,
    owners: [{ personId: a, shareBp: 10000 }],
  });

  const addProperty = (
    valueAccountId: Id<"Account">,
    loanAccountId: Id<"Account"> | null,
    weeklyRentCents: number | null,
  ): Id<"Property"> => {
    const id = newId<"Property">();
    uow.transaction((r) =>
      r.properties.insert({
        id,
        name: "A property",
        place: null,
        kind: "investment",
        valueAccountId,
        loanAccountId,
        weeklyRentCents,
        purchasePriceCents: null,
        purchasedOn: null,
        costBaseAdjustmentsCents: null,
        createdAt: T,
        updatedAt: T,
      }),
    );
    return id;
  };
  const home = addProperty(value, loan, 57_500);
  const flat = addProperty(flatValue, null, 50_000);
  const blank = addProperty(blankValue, null, null);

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
  addLoanInterestEntry(sys, {
    accountId: loan,
    periodStart: "2026-07-01",
    periodEnd: "2026-07-31",
    interestCents: 280_000,
  });

  recordBalanceSnapshot(sys, { accountId: value, asOf: "2026-07-01", balanceCents: 80_000_000 });
  recordBalanceSnapshot(sys, { accountId: loan, asOf: "2026-07-01", balanceCents: -53_000_000 });
  recordBalanceSnapshot(sys, {
    accountId: flatValue,
    asOf: "2026-06-15",
    balanceCents: 45_000_000,
  });

  const income = createCategoryGroup(sys, { name: "Property income", kind: "income" });
  const rentCat = createCategory(sys, { groupId: income.id, name: "Rent" });
  const costs = createCategoryGroup(sys, { name: "Property costs", kind: "expense" });
  const agentCat = createCategory(sys, { groupId: costs.id, name: "Agent fees" });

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
      const split = r.transactions.findVisible(sys.viewer, t, "2026-07-31")?.splits[0];
      if (split === undefined) throw new Error("fixture lost its split");
      r.transactions.updateSplit({ ...split, categoryId, propertyId });
    });
  };
  add(home, value, 250_000, "2026-05-10", rentCat.id);
  add(home, value, 260_000, "2026-07-10", rentCat.id);
  add(home, value, -41_000, "2026-07-20", agentCat.id);

  return { a, b, c, as, sys, uow, home, flat, blank, value, loan, flatValue, blankValue, cash };
}

describe.each([
  ["SQLite", () => createUnitOfWork(db)],
  ["memory", () => memoryUnitOfWork()],
] as const)("properties.propertyForAccount on %s", (_name, makeUow) => {
  it("names the property behind its value account with the viewer's part share", () => {
    const h = fixture(makeUow());
    const view = propertyForAccount(h.as(h.a), h.value);
    if (!view.linked) throw new Error("expected a linked property");
    expect(view.role).toBe("value");
    expect(view.property.id).toBe(h.home);
    expect(view.property.name).toBe("A property");
    expect(view.property.weeklyRentCents).toBe(57_500);
    expect(view.property.valueAccountId).toBe(h.value);
    expect(view.property.loanAccountId).toBe(h.loan);
    expect(view.viewerShareBp).toBe(6000);
    expect(view.figures.valuation).toEqual({ cents: 80_000_000, asOfMonth: "2026-07" });
  });

  it("answers the same property through its loan account, with the role named loan", () => {
    const h = fixture(makeUow());
    const view = propertyForAccount(h.as(h.a), h.loan);
    if (!view.linked) throw new Error("expected a linked property");
    expect(view.role).toBe("loan");
    expect(view.property.id).toBe(h.home);
    expect(view.property.valueAccountId).toBe(h.value);
    // The share reads the value account's owners even through the loan.
    expect(view.viewerShareBp).toBe(6000);
    expect(view.figures.months[0]).toMatchObject({ month: "2026-07" });
  });

  it("carries each viewer's own share: 6000, 4000, and null for a non-owner", () => {
    const h = fixture(makeUow());
    const shares = [h.a, h.b, h.c].map((p) => {
      const view = propertyForAccount(h.as(p), h.value);
      if (!view.linked) throw new Error("expected a linked property");
      return view.viewerShareBp;
    });
    expect(shares).toEqual([6000, 4000, null]);
  });

  it("is null, not 10000, for a full owner: they need no share line", () => {
    const h = fixture(makeUow());
    const view = propertyForAccount(h.as(h.b), h.flatValue);
    if (!view.linked) throw new Error("expected a linked property");
    expect(view.viewerShareBp).toBeNull();
  });

  it("reads a missing valuation as null figures, never zero", () => {
    const h = fixture(makeUow());
    const view = propertyForAccount(h.as(h.b), h.blankValue);
    if (!view.linked) throw new Error("expected a linked property");
    expect(view.figures.valuation).toBeNull();
    expect(view.figures.loanBalanceCents).toBeNull();
    expect(view.figures.equityCents).toBeNull();
    expect(view.figures.lvrPermille).toBeNull();
    expect(view.figures.months).toEqual([]);
    expect(view.figures.gearing).toBeNull();
  });

  it("answers linked:false for an account with no property, a hidden property and a made-up id alike", () => {
    const h = fixture(makeUow());
    const unlinked = propertyForAccount(h.as(h.a), h.cash);
    // B's private flat: A cannot see the value account, so the property does not exist for A.
    const hidden = propertyForAccount(h.as(h.a), h.flatValue);
    const ghost = propertyForAccount(h.as(h.a), "01NOTANACCOUNT0000000000");
    expect(unlinked).toEqual({ linked: false });
    expect(hidden).toEqual({ linked: false });
    expect(ghost).toEqual({ linked: false });
  });

  it("gives the system viewer every account's property with no share", () => {
    const h = fixture(makeUow());
    const view = propertyForAccount(h.sys, h.loan);
    if (!view.linked) throw new Error("expected a linked property");
    expect(view.role).toBe("loan");
    expect(view.viewerShareBp).toBeNull();
  });
});

describe.each([
  ["SQLite", () => createUnitOfWork(db)],
  ["memory", () => memoryUnitOfWork()],
] as const)("properties.listPropertyCards on %s", (_name, makeUow) => {
  it("folds one card per visible property, in listVisible order", () => {
    const h = fixture(makeUow());
    const cards = listPropertyCards(h.as(h.b));
    expect(cards.map((c) => c.property.id)).toEqual([h.home, h.flat, h.blank]);
    const home = cards[0]!;
    expect(home.valueCents).toBe(80_000_000);
    expect(home.valueAsOfMonth).toBe("2026-07");
    expect(home.loanName).toBe("Villa Loan");
    // The newest rent month, not the weekly declaration.
    expect(home.monthlyRentCents).toBe(260_000);
    // FY2027 is July alone: 260,000 rent − 280,000 entered interest − 41,000 costs.
    expect(home.netCashCents).toBe(-61_000);
    expect(home.netCashMonths).toBe(1);
    expect(home.viewerShareBp).toBe(4000);
  });

  it("falls back to the declared weekly rent before any rent month, and keeps a blank block missing", () => {
    const h = fixture(makeUow());
    const [flat, blank] = listPropertyCards(h.as(h.b)).slice(1);
    // The declared weekly rent reads as a month: 50 000 × 52 ÷ 12, rounded.
    expect(flat?.monthlyRentCents).toBe(216_667);
    expect(flat?.loanName).toBeNull();
    expect(flat?.netCashCents).toBeNull();
    expect(flat?.netCashMonths).toBe(0);
    expect(blank?.valueCents).toBeNull();
    expect(blank?.valueAsOfMonth).toBeNull();
    expect(blank?.monthlyRentCents).toBeNull();
    expect(blank?.netCashCents).toBeNull();
    expect(blank?.netCashMonths).toBe(0);
  });

  it("shows a stranger only the shared property and no share, and never B's private ones", () => {
    const h = fixture(makeUow());
    const cards = listPropertyCards(h.as(h.c));
    expect(cards.map((c) => c.property.id)).toEqual([h.home]);
    expect(cards[0]?.viewerShareBp).toBeNull();
  });

  it("lists nothing hidden when a property's loan account is private to someone else", () => {
    const h = fixture(makeUow());
    // Make B the sole private owner of the loan: the shared property rides its most
    // restrictive account and vanishes from A's card list entirely.
    h.uow.transaction((r) => {
      r.accounts.replaceOwners(h.loan, [
        {
          accountId: h.loan,
          personId: h.b,
          shareBp: 10000,
          createdAt: T,
          updatedAt: T,
        },
      ]);
      const account = r.accounts.findVisible(h.sys.viewer, h.loan);
      if (account === undefined) throw new Error("fixture lost its loan");
      r.accounts.update({ ...account, isPrivate: true });
    });
    expect(listPropertyCards(h.as(h.a))).toEqual([]);
    expect(propertyForAccount(h.as(h.a), h.value)).toEqual({ linked: false });
    const bCards = listPropertyCards(h.as(h.b));
    expect(bCards.map((c) => c.property.id)).toEqual([h.home, h.flat, h.blank]);
  });

  it("answers every property for the system viewer, shares null", () => {
    const h = fixture(makeUow());
    const cards = listPropertyCards(h.sys);
    expect(cards.map((c) => c.property.id)).toEqual([h.home, h.flat, h.blank]);
    expect(cards.every((c) => c.viewerShareBp === null)).toBe(true);
  });
});
