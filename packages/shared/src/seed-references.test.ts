import { describe, expect, it } from "vitest";
import { checkSeedReferences, emptySeedKnown, type SeedReferenceEvent } from "./seed-references.ts";

type Txn = Extract<SeedReferenceEvent, { type: "transaction.created" }>;

/** Checks `events` in order and returns the problems of the last one. */
const last = (...events: SeedReferenceEvent[]): string[] => {
  const known = emptySeedKnown();
  let problems: string[] = [];
  for (const event of events) problems = checkSeedReferences(event, known);
  return problems;
};

const person = (key: string): SeedReferenceEvent => ({ type: "person.created", key });
const account = (key: string, isPrivate: boolean, owner: string): SeedReferenceEvent => ({
  type: "account.created",
  key,
  institution: null,
  isPrivate,
  owners: [{ person: owner }],
});
const txn = (over: Partial<Txn> = {}): SeedReferenceEvent => ({
  type: "transaction.created",
  key: "x",
  account: "a",
  amountCents: 5,
  ...over,
});
/** A world with persons p and q, a private account `a` of p, a shared account `s`, tag, payee. */
const world: SeedReferenceEvent[] = [
  person("p"),
  person("q"),
  account("a", true, "p"),
  account("s", false, "p"),
  { type: "tag.created", key: "t", origin: null },
  { type: "payee.created", key: "y", origin: null },
];

/** An account created with a type; loan terms may only be set on a `home_loan`. */
const typedAccount = (key: string, accountType: string): SeedReferenceEvent => ({
  type: "account.created",
  key,
  institution: null,
  isPrivate: false,
  owners: [{ person: "p" }],
  accountType,
});
const terms = (
  over: { account?: string; startOn?: string; offsetAccount?: string | null } = {},
): SeedReferenceEvent => ({
  type: "loan.terms.set",
  account: over.account ?? "mortgage",
  startOn: over.startOn ?? "2026-01-15",
  offsetAccount: over.offsetAccount ?? null,
});
const rateChange = (effectiveFrom: string, account = "mortgage"): SeedReferenceEvent => ({
  type: "loan.rate-change.created",
  account,
  effectiveFrom,
});
const loan: SeedReferenceEvent = typedAccount("mortgage", "home_loan");

describe("checkSeedReferences", () => {
  it("accepts events that name earlier keys", () => {
    expect(
      last(...world, { type: "tag.created", key: "own", origin: "a" }, txn({ tags: ["own"] })),
    ).toEqual([]);
  });

  it("checks performedBy names a known person", () => {
    expect(last(...world, txn({ performedBy: "q" }))).toEqual([]);
    expect(last(...world, txn({ performedBy: "nobody" }))).toEqual(['unknown person "nobody"']);
  });

  it("names duplicate person, institution, account, tag, payee and transaction keys", () => {
    expect(last(person("p"), person("p"))).toEqual(['person key "p" is used twice']);
    const inst: SeedReferenceEvent = { type: "institution.created", key: "i" };
    expect(last(inst, inst)).toEqual(['institution key "i" is used twice']);
    expect(last(person("p"), account("a", false, "p"), account("a", false, "p"))).toEqual([
      'account key "a" is used twice',
    ]);
    const tag: SeedReferenceEvent = { type: "tag.created", key: "t", origin: null };
    expect(last(tag, tag)).toEqual(['tag key "t" is used twice']);
    const payee: SeedReferenceEvent = { type: "payee.created", key: "y", origin: null };
    expect(last(payee, payee)).toEqual(['payee key "y" is used twice']);
    expect(last(...world, txn(), txn())).toEqual(['transaction key "x" is used twice']);
  });

  it("names an unknown owner and institution on an account", () => {
    expect(
      last({
        type: "account.created",
        key: "a",
        institution: "bank",
        isPrivate: false,
        owners: [{ person: "q" }],
      }),
    ).toEqual(['unknown owner "q"', 'unknown institution "bank"']);
  });

  it("names an unknown or public origin account on a tag or payee", () => {
    expect(last(...world, { type: "tag.created", key: "u", origin: "nope" })).toEqual([
      'tag "u" has unknown origin account "nope"',
    ]);
    expect(last(...world, { type: "tag.created", key: "u", origin: "s" })).toEqual([
      'tag "u" has origin account "s", which is not private',
    ]);
    expect(last(...world, { type: "payee.created", key: "u", origin: "s" })).toEqual([
      'payee "u" has origin account "s", which is not private',
    ]);
  });

  it("names an unknown account, payee, tag and beneficiary on a transaction", () => {
    expect(last(...world, txn({ account: "zz" }))).toEqual(['unknown account "zz"']);
    expect(last(...world, txn({ payee: "zz" }))).toEqual(['unknown payee "zz"']);
    expect(last(...world, txn({ tags: ["zz"] }))).toEqual(['unknown tag "zz"']);
    expect(
      last(...world, txn({ splits: [{ amountCents: 5, tags: ["zz"], beneficiary: "zz" }] })),
    ).toEqual(['unknown tag "zz"', 'unknown beneficiary "zz"']);
    expect(last(...world, txn({ payee: "y", tags: ["t"], splits: undefined }))).toEqual([]);
  });

  it("names uneven splits and a private account's split for someone else", () => {
    expect(last(...world, txn({ splits: [{ amountCents: 4 }] }))).toEqual([
      "splits must add up to the transaction amount",
    ]);
    expect(last(...world, txn({ splits: [{ amountCents: 5, beneficiary: "q" }] }))).toEqual([
      `a private account's splits belong to its owner, not "q"`,
    ]);
    expect(last(...world, txn({ splits: [{ amountCents: 5, beneficiary: "p" }] }))).toEqual([]);
    expect(
      last(...world, txn({ account: "s", splits: [{ amountCents: 5, beneficiary: "q" }] })),
    ).toEqual([]);
  });

  it("checks balance.recorded, transaction.name-hidden and transfer.grouped references", () => {
    expect(last(...world, { type: "balance.recorded", account: "zz" })).toEqual([
      'unknown account "zz"',
    ]);
    expect(last(...world, { type: "balance.recorded", account: "a" })).toEqual([]);
    expect(
      last(...world, { type: "transaction.name-hidden", transaction: "nope", by: "zz" }),
    ).toEqual(['unknown transaction "nope"', 'unknown person "zz"']);
    expect(
      last(...world, txn(), { type: "transaction.name-hidden", transaction: "x", by: "p" }),
    ).toEqual([]);
    expect(
      last(...world, { type: "transfer.grouped", transactions: ["m", "n"], by: "zz" }),
    ).toEqual(['unknown transaction "m"', 'unknown transaction "n"', 'unknown person "zz"']);
    expect(
      last(...world, txn(), txn({ key: "y2", account: "s" }), {
        type: "transfer.grouped",
        transactions: ["x", "y2"],
        by: "p",
      }),
    ).toEqual([]);
  });

  it("checks pay-anchor.created references and uniqueness", () => {
    expect(
      last(...world, {
        type: "pay-anchor.created",
        key: "pa1",
        person: "unknown",
        account: "a",
        cadence: "fortnightly",
        anchorDate: "2026-07-03",
      }),
    ).toEqual(['unknown person "unknown"']);

    expect(
      last(...world, {
        type: "pay-anchor.created",
        key: "pa1",
        person: "p",
        account: "unknown",
        cadence: "fortnightly",
        anchorDate: "2026-07-03",
      }),
    ).toEqual(['unknown account "unknown"']);

    const validAnchor: SeedReferenceEvent = {
      type: "pay-anchor.created",
      key: "pa1",
      person: "p",
      account: "a",
      cadence: "fortnightly",
      anchorDate: "2026-07-03",
    };
    expect(last(...world, validAnchor)).toEqual([]);
    expect(last(...world, validAnchor, validAnchor)).toEqual([
      'pay anchor key "pa1" is used twice',
    ]);
  });

  it("checks budget.created references, category targeting, and uniqueness", () => {
    expect(
      last(...world, {
        type: "budget.created",
        key: "b1",
        person: "unknown",
        category: { group: "Food", name: "Groceries" },
        cadence: "fortnight",
        limitCents: 30000,
        rollover: true,
      }),
    ).toEqual(['unknown person "unknown"']);

    expect(
      last(...world, {
        type: "budget.created",
        key: "b1",
        cadence: "fortnight",
        limitCents: 30000,
        rollover: true,
      }),
    ).toEqual(["budget must target either category or categoryGroup, but not both"]);

    expect(
      last(...world, {
        type: "budget.created",
        key: "b1",
        category: { group: "Food", name: "Groceries" },
        categoryGroup: "Food",
        cadence: "fortnight",
        limitCents: 30000,
        rollover: true,
      }),
    ).toEqual(["budget must target either category or categoryGroup, but not both"]);

    const validBudget: SeedReferenceEvent = {
      type: "budget.created",
      key: "b1",
      category: { group: "Food", name: "Groceries" },
      cadence: "fortnight",
      limitCents: 30000,
      rollover: true,
    };
    expect(last(...world, validBudget)).toEqual([]);
    expect(last(...world, validBudget, validBudget)).toEqual(['budget key "b1" is used twice']);
  });

  it("checks recurring-series.created references and uniqueness", () => {
    expect(
      last(...world, {
        type: "recurring-series.created",
        key: "rs1",
        account: "unknown",
        payee: "y",
        cadence: "monthly",
        expectedCents: 2300,
        nextDueOn: "2026-07-15",
      }),
    ).toEqual(['unknown account "unknown"']);

    expect(
      last(...world, {
        type: "recurring-series.created",
        key: "rs1",
        account: "a",
        payee: "unknown",
        cadence: "monthly",
        expectedCents: 2300,
        nextDueOn: "2026-07-15",
      }),
    ).toEqual(['unknown payee "unknown"']);

    const validSeries: SeedReferenceEvent = {
      type: "recurring-series.created",
      key: "rs1",
      account: "a",
      payee: "y",
      cadence: "monthly",
      expectedCents: 2300,
      nextDueOn: "2026-07-15",
    };
    expect(last(...world, validSeries)).toEqual([]);
    expect(last(...world, validSeries, validSeries)).toEqual([
      'recurring series key "rs1" is used twice',
    ]);
  });

  it("names loan terms on an unknown or non-loan account, set twice, or an unknown offset", () => {
    expect(last(...world, terms({ account: "zz" }))).toEqual(['unknown account "zz"']);
    expect(last(...world, typedAccount("sv", "savings"), terms({ account: "sv" }))).toEqual([
      'account "sv" is not a home loan',
    ]);
    expect(last(...world, loan, terms())).toEqual([]);
    expect(last(...world, loan, terms(), terms())).toEqual([
      'loan terms for "mortgage" are set twice',
    ]);
    expect(last(...world, loan, terms({ offsetAccount: "nope" }))).toEqual([
      'unknown offset account "nope"',
    ]);
    // A known account is a good offset, and an explicit null is no reference at all.
    expect(last(...world, loan, terms({ offsetAccount: "s" }))).toEqual([]);
    expect(last(...world, loan, terms({ offsetAccount: null }))).toEqual([]);
  });

  it("names a rate change with no terms, before the loan starts, or twice on one day", () => {
    expect(last(...world, rateChange("2026-02-01", "a"))).toEqual([
      'account "a" has no loan terms',
    ]);
    expect(last(...world, loan, terms(), rateChange("2026-01-15"))).toEqual([]);
    expect(last(...world, loan, terms(), rateChange("2026-01-14"))).toEqual([
      "a rate change on 2026-01-14 is before the loan starts on 2026-01-15",
    ]);
    expect(
      last(...world, loan, terms(), rateChange("2026-02-01"), rateChange("2026-02-01")),
    ).toEqual(['the loan "mortgage" already has a rate change effective 2026-02-01']);
  });
});
