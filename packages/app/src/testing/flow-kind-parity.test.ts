// AD-23 parity: the one `flowKind` exists twice, as the pure `domain` function and as the SQL
// expression `flowKindSql` every aggregate composes. This builds each case of the story's I/O
// matrix (plus a deleted counterpart and a link to an account of another type) in SQLite, checks
// that the SQL class of every split equals the domain function's for each viewer, and that
// `cashFlowTotals` answers alike on SQLite and in memory.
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
  splitFlowKinds,
} from "@pangolin/db";
import { type FlowGroupKind, type FlowKind, flowKind } from "@pangolin/domain";
import type { Id } from "@pangolin/shared";
import { Temporal } from "@pangolin/shared/temporal";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ACCOUNT_TYPES,
  type AccountRow,
  type AccountType,
  type DayRange,
  type SplitRow,
  type TransactionRow,
  type UnitOfWork,
} from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { personViewer, type Viewer } from "../viewer.ts";
import { memoryUnitOfWork } from "./memory-uow.ts";

const now = Temporal.Instant.from("2026-09-27T00:00:00Z");
const T = "2026-09-27T00:00:00.000Z";
const TODAY = "2026-09-27";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-flow-"));
  db = openDatabase(join(dir, "test.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function ids() {
  let n = 0;
  return <B extends string>() => `01J0000000000000000000${String(++n).padStart(4, "0")}` as Id<B>;
}

/** A named account of the scenario; `each_<type>` is one public account per account type. */
type AccountKey = string;

const ACCOUNTS: Record<AccountKey, { type: AccountType; private: boolean; solo?: true }> = {
  everyday: { type: "transaction", private: false },
  // A public account with one owner (A): shared spend out of it is A's contribution (AD-7).
  soloA: { type: "transaction", private: false, solo: true },
  card: { type: "credit_card", private: false },
  loan: { type: "home_loan", private: false },
  broker: { type: "brokerage", private: false },
  property: { type: "property", private: false },
  privA: { type: "savings", private: true },
  privABroker: { type: "brokerage", private: true },
  privALoan: { type: "home_loan", private: true },
  // One public account of every type, so every branch of the SQL CASE is reached.
  ...Object.fromEntries(ACCOUNT_TYPES.map((type) => [`each_${type}`, { type, private: false }])),
};

/** The account behind a key (every key the scenario uses is in `ACCOUNTS`). */
const accountOf = (key: AccountKey) =>
  ACCOUNTS[key] as { type: AccountType; private: boolean; solo?: true };

type GroupKey = "income" | "expense" | "transfer";

/** One split as the test knows it, independently of either implementation. */
interface KnownSplit {
  readonly id: string;
  readonly txnKey: string;
  readonly account: AccountKey;
  readonly amountCents: number;
  readonly group: GroupKey | null;
  /** The account of the other live leg, or null when unlinked or the other leg is deleted. */
  readonly counterpart: AccountKey | null;
  readonly postedOn: string;
}

/** Builds the matrix in `uow` and returns what each split is, by the test's own account. */
function scenario(uow: UnitOfWork) {
  const newId = ids();
  const a = newId<"Person">();
  const b = newId<"Person">();
  const accountIds = {} as Record<AccountKey, Id<"Account">>;
  for (const key of Object.keys(ACCOUNTS) as AccountKey[]) accountIds[key] = newId<"Account">();
  const groups = {} as Record<GroupKey, Id<"CategoryGroup">>;
  const cats = {} as Record<GroupKey, Id<"Category">>;
  for (const g of ["income", "expense", "transfer"] as const) {
    groups[g] = newId<"CategoryGroup">();
    cats[g] = newId<"Category">();
  }
  /** A category in the transfer-kind group that is soft-deleted after a split uses it. */
  const deletedTransferCat = newId<"Category">();
  /** An expense category that is soft-deleted after a split uses it: still its own named row. */
  const deletedExpenseCat = newId<"Category">();
  /** A shared payee, and one scoped to A (which B never sees named). */
  const shopPayee = newId<"Payee">();
  const scopedPayee = newId<"Payee">();
  const known: KnownSplit[] = [];
  const txnIds: Record<string, Id<"Transaction">> = {};

  const own = (accountId: Id<"Account">, personId: Id<"Person">, shareBp: number) => ({
    accountId,
    personId,
    shareBp,
    createdAt: T,
    updatedAt: T,
  });
  const person = (id: Id<"Person">, name: string) => ({
    id,
    userId: null,
    displayName: name,
    colour: "#000000",
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
  });

  uow.transaction((r) => {
    r.person.insert(person(a, "A"));
    r.person.insert(person(b, "B"));
    for (const [key, def] of Object.entries(ACCOUNTS) as [
      AccountKey,
      (typeof ACCOUNTS)[AccountKey],
    ][]) {
      const row: AccountRow = {
        id: accountIds[key] as Id<"Account">,
        name: key,
        type: def.type,
        currency: "AUD",
        isPrivate: def.private,
        institutionId: null,
        openedOn: null,
        closedOn: null,
        isSavings: false,
        lowBalanceThresholdCents: 0,
        creditLimitCents: null,
        createdAt: T,
        updatedAt: T,
      };
      r.accounts.insert(
        row,
        def.private || def.solo === true
          ? [own(row.id, a, 10000)]
          : [own(row.id, a, 5000), own(row.id, b, 5000)],
      );
    }
    for (const [i, g] of (["income", "expense", "transfer"] as const).entries()) {
      r.categoryGroups.insert({
        id: groups[g],
        name: `Group ${g}`,
        kind: g,
        sort: i,
        createdAt: T,
        updatedAt: T,
      });
      r.categories.insert({
        id: cats[g],
        groupId: groups[g],
        name: `Cat ${g}`,
        isFixedCost: false,
        createdAt: T,
        updatedAt: T,
      });
    }
    r.categories.insert({
      id: deletedTransferCat,
      groupId: groups.transfer,
      name: "Cat deleted transfer",
      isFixedCost: false,
      createdAt: T,
      updatedAt: T,
    });
    r.categories.insert({
      id: deletedExpenseCat,
      groupId: groups.expense,
      name: "Cat deleted expense",
      isFixedCost: false,
      createdAt: T,
      updatedAt: T,
    });
    const payeeRow = (id: Id<"Payee">, name: string, scopePersonId: Id<"Person"> | null) => ({
      id,
      name,
      websiteUrl: null,
      logoAttachmentId: null,
      defaultCategoryId: null,
      scopePersonId,
      createdAt: T,
      updatedAt: T,
    });
    r.payees.insert(payeeRow(shopPayee, "Shop", null), null);
    r.payees.insert(payeeRow(scopedPayee, "A's corner shop", a), accountIds.privA as Id<"Account">);
  });

  let n = 0;
  /** Inserts one transaction with its splits; returns its id. */
  const add = (
    r: Parameters<Parameters<UnitOfWork["transaction"]>[0]>[0],
    key: string,
    account: AccountKey,
    splits: readonly {
      amountCents: number;
      group: GroupKey | null;
      deletedCategory?: true;
      deletedExpense?: true;
    }[],
    over: Partial<TransactionRow> = {},
  ) => {
    n++;
    const id = newId<"Transaction">();
    txnIds[key] = id;
    const amountCents = splits.reduce((sum, s) => sum + s.amountCents, 0);
    const row: TransactionRow = {
      id,
      accountId: accountIds[account] as Id<"Account">,
      postedOn: "2026-09-10",
      amountCents,
      descriptionRaw: key,
      payeeId: null,
      status: "posted",
      externalId: null,
      fingerprint: `fp:${n}`,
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
      ...over,
    };
    const rows: SplitRow[] = splits.map((s) => ({
      id: newId<"Split">(),
      transactionId: id,
      amountCents: s.amountCents,
      categoryId:
        s.deletedCategory === true
          ? deletedTransferCat
          : s.deletedExpense === true
            ? deletedExpenseCat
            : s.group === null
              ? null
              : cats[s.group],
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
    }));
    r.transactions.insert(row, rows);
    return rows.map((s, i) => ({
      id: s.id,
      txnKey: key,
      account,
      amountCents: s.amountCents,
      group: splits[i]?.group ?? null,
      postedOn: row.postedOn,
    }));
  };

  /** A linked pair: `from` gets `-amount`, `to` gets `+amount`. */
  const pair = (
    r: Parameters<Parameters<UnitOfWork["transaction"]>[0]>[0],
    key: string,
    from: AccountKey,
    to: AccountKey,
    amount: number,
    opts: {
      fromGroup?: GroupKey | null;
      toGroup?: GroupKey | null;
      deleteTo?: boolean;
      /** Set as `performedBy` on the receiving leg. */
      by?: Id<"Person">;
    } = {},
  ) => {
    const group = newId<"TransferGroup">();
    r.transferGroups.insert({ id: group, matchedBy: "manual", createdAt: T, updatedAt: T });
    const out = add(
      r,
      `${key}.out`,
      from,
      [{ amountCents: -amount, group: opts.fromGroup ?? null }],
      {
        transferGroupId: group,
      },
    );
    const inn = add(r, `${key}.in`, to, [{ amountCents: amount, group: opts.toGroup ?? null }], {
      transferGroupId: group,
      ...(opts.by === undefined ? {} : { performedBy: opts.by }),
    });
    if (opts.deleteTo === true) {
      r.transactions.softDelete(systemViewer("cli:test"), txnIds[`${key}.in`] as string, T);
      for (const s of out) known.push({ ...s, counterpart: null });
      return;
    }
    for (const s of out) known.push({ ...s, counterpart: to });
    for (const s of inn) known.push({ ...s, counterpart: from });
  };
  const single = (
    r: Parameters<Parameters<UnitOfWork["transaction"]>[0]>[0],
    key: string,
    account: AccountKey,
    splits: Parameters<typeof add>[3],
    over: Partial<TransactionRow> = {},
  ) => {
    for (const s of add(r, key, account, splits, over)) known.push({ ...s, counterpart: null });
  };

  uow.transaction((r) => {
    // The I/O matrix.
    pair(r, "cardRepayment", "everyday", "card", 50000);
    pair(r, "loanRepayment", "everyday", "loan", 200000);
    pair(r, "intoBrokerage", "everyday", "broker", 100000);
    pair(r, "toPrivateSavings", "everyday", "privA", 70000);
    pair(r, "toPrivateBroker", "everyday", "privABroker", 80000, { fromGroup: "expense" });
    pair(r, "toPrivateLoan", "everyday", "privALoan", 90000);
    single(r, "unlinkedTransfer", "everyday", [{ amountCents: 30000, group: "transfer" }]);
    single(r, "refund", "everyday", [{ amountCents: 4000, group: "expense" }]);
    single(r, "uncategorised", "everyday", [{ amountCents: -2500, group: null }]);
    // A counterpart that is deleted, and one of another type, fall through to category and sign.
    pair(r, "deletedCounterpart", "everyday", "card", 6000, { deleteTo: true });
    pair(r, "otherType", "everyday", "property", 9000, { toGroup: "transfer" });
    // A loan redraw: money in from the home loan is a transfer, in neither total.
    pair(r, "loanRedraw", "loan", "everyday", 1500);
    // One link from Everyday to an account of every type: each CASE branch, both signs.
    for (const type of ACCOUNT_TYPES) pair(r, `each.${type}`, "everyday", `each_${type}`, 1100);
    // A split in a transfer-kind category that is then soft-deleted: still a transfer.
    single(r, "deletedCategory", "everyday", [
      { amountCents: 2200, group: "transfer", deletedCategory: true },
    ]);
    // Salary, a zero split, a pending row, a two-split row and a row in A's private account.
    single(r, "salary", "everyday", [{ amountCents: 500000, group: "income" }]);
    single(r, "zero", "everyday", [{ amountCents: 0, group: "expense" }]);
    single(r, "pending", "card", [{ amountCents: -1234, group: "expense" }], { status: "pending" });
    single(r, "twoSplits", "card", [
      { amountCents: -3000, group: "expense" },
      { amountCents: 1000, group: "income" },
    ]);
    single(r, "privateSpend", "privA", [{ amountCents: -4321, group: "expense" }]);
    // Payees: a shared one, the same one on a row A hid from B, A's scoped one on a shared row
    // (B sees no payee), and a split in an expense category that is then deleted.
    single(r, "shopShared", "everyday", [{ amountCents: -1500, group: "expense" }], {
      payeeId: shopPayee,
    });
    single(r, "shopHidden", "everyday", [{ amountCents: -1600, group: "expense" }], {
      payeeId: shopPayee,
      nameHiddenBy: a,
      nameHiddenUntil: "2026-12-31",
    });
    single(r, "scopedPayee", "everyday", [{ amountCents: -1700, group: "expense" }], {
      payeeId: scopedPayee,
    });
    single(r, "privateShop", "privA", [{ amountCents: -1900, group: "expense" }], {
      payeeId: scopedPayee,
    });
    single(r, "deletedExpense", "everyday", [
      { amountCents: -1800, group: "expense", deletedExpense: true },
    ]);
    // A 0-cent split alone in its (kind, category, payee): no breakdown row at all.
    single(
      r,
      "zeroAlone",
      "everyday",
      [{ amountCents: 0, group: "expense", deletedExpense: true }],
      {
        payeeId: shopPayee,
      },
    );
    single(r, "hiddenRefund", "everyday", [{ amountCents: 1100, group: "expense" }], {
      payeeId: shopPayee,
      nameHiddenBy: a,
      nameHiddenUntil: "2026-12-31",
    });
    r.categories.softDelete(deletedTransferCat, T);
    r.categories.softDelete(deletedExpenseCat, T);
    // Shared-figure inputs (AD-7): contributions into the joint account from each partner's
    // private account (B's from a public account of another type, A's attributed and unattributed),
    // a joint-to-joint transfer, personal spend, and spend on the single-owner account.
    pair(r, "contribA", "privA", "everyday", 25000, { by: a });
    pair(r, "contribAUnattributed", "privA", "everyday", 3500);
    pair(r, "contribAFromBroker", "privABroker", "everyday", 4400, { by: a });
    pair(r, "jointToJoint", "each_savings", "everyday", 6100, { by: b });
    pair(r, "toSolo", "everyday", "soloA", 1200, { by: b });
    single(r, "soloSpend", "soloA", [{ amountCents: -700, group: "expense" }]);
    single(r, "soloSpendByB", "soloA", [{ amountCents: -900, group: "expense" }], {
      performedBy: b,
    });
    single(r, "soloJuly", "soloA", [{ amountCents: -300, group: "expense" }], {
      postedOn: "2026-07-15",
    });
    single(r, "salaryAttributed", "everyday", [{ amountCents: 1000, group: "income" }], {
      performedBy: a,
    });
    // Outside the September range.
    single(r, "august", "everyday", [{ amountCents: -7777, group: null }], {
      postedOn: "2026-08-31",
    });
    single(r, "october", "everyday", [{ amountCents: 8888, group: "income" }], {
      postedOn: "2026-10-01",
    });
  });

  const viewers: Record<string, Viewer> = {
    A: personViewer(a, now),
    B: personViewer(b, now),
    system: systemViewer("cli:test"),
  };
  return {
    known,
    viewers,
    txnIds,
    ids: {
      shopPayee,
      scopedPayee,
      deletedExpenseCat,
      expenseCat: cats.expense,
      personA: a,
      personB: b,
    },
  };
}

/** Whether `viewer` (by name) may see account `key`. */
const sees = (who: string, key: AccountKey) => who !== "B" || !accountOf(key).private;

/** The domain `flowKind` of a known split for one viewer. */
function expectedKind(who: string, s: KnownSplit): FlowKind {
  const counterpart =
    s.counterpart === null
      ? null
      : sees(who, s.counterpart)
        ? accountOf(s.counterpart).type
        : ("hidden" as const);
  return flowKind({
    amountCents: s.amountCents,
    counterpart,
    groupKind: s.group as FlowGroupKind | null,
  });
}

const SEPTEMBER: DayRange = { from: "2026-09-01", to: "2026-09-30" };
const RANGES: Record<string, DayRange> = {
  september: SEPTEMBER,
  oneDay: { from: "2026-09-10", to: "2026-09-10" },
  wide: { from: "2026-01-01", to: "2026-12-31" },
  empty: { from: "2025-01-01", to: "2025-01-31" },
};

describe("flowKind parity (AD-23)", () => {
  it("classes every split in SQL exactly as the domain function does, for each viewer", () => {
    const { known, viewers, txnIds } = scenario(createUnitOfWork(db));
    for (const [who, viewer] of Object.entries(viewers)) {
      const sql = splitFlowKinds(db, viewer, TODAY);
      const visible = known.filter((s) => sees(who, s.account));
      expect(Object.keys(sql).sort(), who).toEqual(visible.map((s) => s.id).sort());
      for (const s of visible) {
        expect(sql[s.id], `${who} ${s.txnKey}`).toBe(expectedKind(who, s));
      }
    }
    // The matrix, spelled out.
    const kindOf = (who: string, txnKey: string) => {
      const viewer = viewers[who] as Viewer;
      const split = known.find((s) => s.txnKey === txnKey) as KnownSplit;
      expect(txnIds[txnKey]).toBeDefined();
      return splitFlowKinds(db, viewer, TODAY)[split.id];
    };
    for (const who of ["A", "B"]) {
      expect(kindOf(who, "cardRepayment.out")).toBe("transfer");
      expect(kindOf(who, "cardRepayment.in")).toBe("transfer");
      expect(kindOf(who, "loanRepayment.out")).toBe("expense");
      expect(kindOf(who, "loanRepayment.in")).toBe("transfer");
      expect(kindOf(who, "intoBrokerage.out")).toBe("investing");
      expect(kindOf(who, "unlinkedTransfer")).toBe("transfer");
      expect(kindOf(who, "refund")).toBe("income");
      expect(kindOf(who, "uncategorised")).toBe("expense");
      expect(kindOf(who, "deletedCounterpart.out")).toBe("expense");
      expect(kindOf(who, "otherType.out")).toBe("expense");
      expect(kindOf(who, "otherType.in")).toBe("transfer");
      expect(kindOf(who, "loanRedraw.in")).toBe("transfer");
      expect(kindOf(who, "loanRedraw.out")).toBe("transfer");
      expect(kindOf(who, "deletedCategory")).toBe("transfer");
      expect(kindOf(who, "each.home_loan.out")).toBe("expense");
      expect(kindOf(who, "each.super.out")).toBe("investing");
      expect(kindOf(who, "each.offset.out")).toBe("transfer");
      expect(kindOf(who, "each.vehicle.out")).toBe("expense");
    }
    // A's private counterpart is a transfer for B whatever its type; A sees the real type.
    expect(kindOf("B", "toPrivateBroker.out")).toBe("transfer");
    expect(kindOf("A", "toPrivateBroker.out")).toBe("investing");
    expect(kindOf("B", "toPrivateLoan.out")).toBe("transfer");
    expect(kindOf("A", "toPrivateLoan.out")).toBe("expense");
    expect(kindOf("B", "toPrivateSavings.out")).toBe("transfer");
  });

  it("totals cash flow alike on SQLite and in memory, as a sum of the domain classes", () => {
    const sqlite = scenario(createUnitOfWork(db));
    const memoryUow = memoryUnitOfWork();
    const memory = scenario(memoryUow);
    const sqliteUow = createUnitOfWork(db);
    for (const [who, viewer] of Object.entries(sqlite.viewers)) {
      for (const [name, range] of Object.entries(RANGES)) {
        const fromSql = sqliteUow.read((r) => r.transactions.cashFlowTotals(viewer, TODAY, range));
        const fromMemory = memoryUow.read((r) =>
          r.transactions.cashFlowTotals(memory.viewers[who] as Viewer, TODAY, range),
        );
        expect(fromSql, `${who} ${name}`).toEqual(fromMemory);
        let moneyIn = 0;
        let moneyOut = 0;
        for (const s of sqlite.known) {
          if (!sees(who, s.account) || s.postedOn < range.from || s.postedOn > range.to) continue;
          const kind = expectedKind(who, s);
          if (kind === "income") moneyIn += s.amountCents;
          if (kind === "expense") moneyOut -= s.amountCents;
        }
        expect(fromSql, `${who} ${name}`).toEqual({
          moneyInCents: moneyIn,
          moneyOutCents: moneyOut || 0,
          keptCents: moneyIn - moneyOut || 0,
        });
      }
    }
    // The `My share` scope: shared-beneficiary money out becomes the share, alike in both.
    for (const [who, viewer] of Object.entries(sqlite.viewers)) {
      for (const [name, range] of Object.entries(RANGES)) {
        const scoped = (uow: UnitOfWork, v: Viewer, mineShareCents: number) =>
          uow.read((r) => r.transactions.cashFlowTotals(v, TODAY, range, { mineShareCents }));
        const plain = sqliteUow.read((r) => r.transactions.cashFlowTotals(viewer, TODAY, range));
        const at0 = scoped(sqliteUow, viewer, 0);
        const at700 = scoped(sqliteUow, viewer, 700);
        expect(at700, `${who} ${name}`).toEqual(
          scoped(memoryUow, memory.viewers[who] as Viewer, 700),
        );
        expect(at0, `${who} ${name}`).toEqual(scoped(memoryUow, memory.viewers[who] as Viewer, 0));
        // Money in is untouched, a share moves money out one for one, kept follows.
        expect(at700.moneyInCents).toBe(plain.moneyInCents);
        expect(at700.moneyOutCents - at0.moneyOutCents).toBe(700);
        expect(at700.keptCents).toBe(at700.moneyInCents - at700.moneyOutCents || 0);
        expect(at0.moneyOutCents).toBeLessThanOrEqual(plain.moneyOutCents);
      }
    }
    // B sees only public accounts, where every split here is shared: money out is the share.
    expect(
      sqliteUow.read((r) =>
        r.transactions.cashFlowTotals(sqlite.viewers.B as Viewer, TODAY, SEPTEMBER, {
          mineShareCents: 4242,
        }),
      ).moneyOutCents,
    ).toBe(4242);
    const b = sqlite.viewers.B as Viewer;
    expect(
      sqliteUow.read((r) => r.transactions.cashFlowTotals(b, TODAY, RANGES.empty as DayRange)),
    ).toEqual({
      moneyInCents: 0,
      moneyOutCents: 0,
      keptCents: 0,
    });
    // September for B. In: salary 500000 + refund 4000 + the income half of two splits 1000.
    // Out: loan 200000 + uncategorised 2500 + deleted counterpart 6000 + the everyday side of the
    // property link 9000 + pending 1234 + the expense half of two splits 3000 + the Everyday side
    // of the per-type links to home_loan, property, vehicle and other (4 × 1100). The redraw and
    // the deleted-category split count in neither. The payee rows add 1100 in (the hidden refund)
    // and 6600 out (shop, hidden shop, scoped payee and the deleted expense category). The shared
    // figures' rows add 1000 in (attributed salary) and 1600 out (spend on the single-owner account).
    expect(sqliteUow.read((r) => r.transactions.cashFlowTotals(b, TODAY, SEPTEMBER))).toEqual({
      moneyInCents: 505000 + 1100 + 1000,
      moneyOutCents: 226134 + 6600 + 1600,
      keptCents: 505000 + 1100 + 1000 - (226134 + 6600 + 1600),
    });
  });

  it("classes a private counterpart as hidden for every viewer with publicOnly", () => {
    const { known, viewers } = scenario(createUnitOfWork(db));
    const publicKinds = splitFlowKinds(db, viewers.B as Viewer, TODAY, { publicOnly: true });
    const forB = splitFlowKinds(db, viewers.B as Viewer, TODAY);
    // For B it changes nothing: B already cannot see a private account.
    expect(publicKinds).toEqual(forB);
    for (const who of ["A", "system"]) {
      const kinds = splitFlowKinds(db, viewers[who] as Viewer, TODAY, { publicOnly: true });
      for (const s of known) {
        if (accountOf(s.account).private) continue;
        // The class of a split on a public account is what B sees, whoever asks.
        expect(kinds[s.id], `${who} ${s.txnKey}`).toBe(expectedKind("B", s));
      }
    }
    // Without the option A still sees the real type of its own private counterpart.
    const aKinds = splitFlowKinds(db, viewers.A as Viewer, TODAY);
    const brokerLeg = known.find((s) => s.txnKey === "contribAFromBroker.in") as KnownSplit;
    expect(aKinds[brokerLeg.id]).toBe("investing");
    expect(splitFlowKinds(db, viewers.A as Viewer, TODAY, { publicOnly: true })[brokerLeg.id]).toBe(
      "transfer",
    );
  });

  it("works out the shared figures alike on SQLite and in memory, for every viewer", () => {
    const sqlite = scenario(createUnitOfWork(db));
    const memoryUow = memoryUnitOfWork();
    const memory = scenario(memoryUow);
    const sqliteUow = createUnitOfWork(db);
    const figures = (uow: UnitOfWork, viewer: Viewer, range: DayRange) =>
      uow.read((r) => r.transactions.sharedFigures(viewer, TODAY, range));
    for (const [name, range] of Object.entries(RANGES)) {
      const results = Object.entries(sqlite.viewers).map(([who, viewer]) => {
        const fromSql = figures(sqliteUow, viewer, range);
        expect(fromSql, `${who} ${name}`).toEqual(
          figures(memoryUow, memory.viewers[who] as Viewer, range),
        );
        return fromSql;
      });
      // Public accounts only: the same whoever asks, partner or system.
      expect(results[1], name).toEqual(results[0]);
      expect(results[2], name).toEqual(results[0]);
      // Every split here is shared, so the total is B's money out (B sees only public accounts).
      const b = sqliteUow.read((r) =>
        r.transactions.cashFlowTotals(sqlite.viewers.B as Viewer, TODAY, range),
      );
      expect(results[0]?.sharedExpenseCents, name).toBe(b.moneyOutCents);
    }
    const [a, b] = [sqlite.ids.personA, sqlite.ids.personB];
    // September: A's attributed transfers in 25000 + 4400 (the unattributed 3500 and the
    // joint-to-joint 6100 count for nobody) plus 700 of spend on A's own account; B's 900 is spend
    // on A's account that B performed. Salary and the transfer into the single-owner account
    // are not contributions. July adds A's 300.
    expect(figures(sqliteUow, sqlite.viewers.B as Viewer, SEPTEMBER).contributions).toEqual(
      [
        { personId: a, cents: 25000 + 4400 + 700 },
        { personId: b, cents: 900 },
      ].sort((x, y) => (x.personId < y.personId ? -1 : 1)),
    );
    expect(
      figures(sqliteUow, sqlite.viewers.A as Viewer, RANGES.wide as DayRange).contributions.find(
        (c) => c.personId === a,
      )?.cents,
    ).toBe(25000 + 4400 + 700 + 300);
    expect(figures(sqliteUow, sqlite.viewers.A as Viewer, RANGES.empty as DayRange)).toEqual({
      sharedExpenseCents: 0,
      contributions: [],
    });
  });

  it("sums the shared categorised spend alike on SQLite and in memory, for every viewer", () => {
    const sqlite = scenario(createUnitOfWork(db));
    const memoryUow = memoryUnitOfWork();
    const memory = scenario(memoryUow);
    const sqliteUow = createUnitOfWork(db);
    const spend = (uow: UnitOfWork, viewer: Viewer, range: DayRange) =>
      uow.read((r) => r.transactions.sharedCategorisedSpendCents(viewer, TODAY, range));
    for (const [name, range] of Object.entries(RANGES)) {
      const results = Object.entries(sqlite.viewers).map(([who, viewer]) => {
        const fromSql = spend(sqliteUow, viewer, range);
        expect(fromSql, `${who} ${name}`).toBe(
          spend(memoryUow, memory.viewers[who] as Viewer, range),
        );
        return fromSql;
      });
      // Public accounts and a hidden counterpart: `shared` is nobody's private fact, so the
      // same answer whoever asks.
      expect(results[1], name).toBe(results[0]);
      expect(results[2], name).toBe(results[0]);
    }
    // For B, who sees only public accounts, the figure is the categorised part of the expense
    // rows of `flowBreakdown` — the same classification, gated on the split's own category,
    // because every split the scenario builds benefits "shared".
    for (const [name, range] of Object.entries(RANGES)) {
      const breakdown = sqliteUow.read((r) =>
        r.transactions.flowBreakdown(sqlite.viewers.B as Viewer, TODAY, range),
      );
      expect(spend(sqliteUow, sqlite.viewers.B as Viewer, range), name).toBe(
        breakdown
          .filter((row) => row.kind === "expense" && row.categoryId !== null)
          .reduce((n, row) => n + row.cents, 0),
      );
    }
    expect(spend(sqliteUow, sqlite.viewers.B as Viewer, RANGES.empty as DayRange)).toBe(0);
    // The beneficiary gate: repointing one categorised expense at a person drops it from the
    // read for both partners, while the beneficiary-blind breakdown still counts it.
    const pick = sqlite.known.find(
      (s) => s.group === "expense" && s.amountCents < 0 && expectedKind("B", s) === "expense",
    )!;
    const before = spend(sqliteUow, sqlite.viewers.B as Viewer, RANGES.wide as DayRange);
    db.prepare(`UPDATE split SET beneficiary = ? WHERE id = ?`).run(sqlite.ids.personA, pick.id);
    (memoryUow.state.splits.find((s) => s.id === pick.id)! as { beneficiary: string }).beneficiary =
      memory.ids.personA;
    expect(spend(sqliteUow, sqlite.viewers.B as Viewer, RANGES.wide as DayRange)).toBe(
      before + pick.amountCents,
    );
    expect(spend(sqliteUow, sqlite.viewers.A as Viewer, RANGES.wide as DayRange)).toBe(
      before + pick.amountCents,
    );
    expect(spend(memoryUow, memory.viewers.B as Viewer, RANGES.wide as DayRange)).toBe(
      before + pick.amountCents,
    );
  });

  it("breaks flows down alike on SQLite and in memory, summing to the cash-flow totals", () => {
    const sqlite = scenario(createUnitOfWork(db));
    const memoryUow = memoryUnitOfWork();
    const memory = scenario(memoryUow);
    const sqliteUow = createUnitOfWork(db);
    for (const [who, viewer] of Object.entries(sqlite.viewers)) {
      for (const [name, range] of Object.entries(RANGES)) {
        const fromSql = sqliteUow.read((r) => r.transactions.flowBreakdown(viewer, TODAY, range));
        const fromMemory = memoryUow.read((r) =>
          r.transactions.flowBreakdown(memory.viewers[who] as Viewer, TODAY, range),
        );
        expect(fromSql, `${who} ${name}`).toEqual(fromMemory);
        const totals = sqliteUow.read((r) => r.transactions.cashFlowTotals(viewer, TODAY, range));
        const sum = (kind: string) =>
          fromSql.filter((row) => row.kind === kind).reduce((n, row) => n + row.cents, 0);
        expect(sum("income"), `${who} ${name}`).toBe(totals.moneyInCents);
        expect(sum("expense"), `${who} ${name}`).toBe(totals.moneyOutCents);
        // A 0-cent split never makes a row.
        expect(
          fromSql.filter((row) => row.cents === 0),
          `${who} ${name}`,
        ).toEqual([]);
        // One row per kind, category and payee.
        const keys = fromSql.map((row) => `${row.kind}|${row.categoryId}|${row.payeeId}`);
        expect(new Set(keys).size).toBe(keys.length);
      }
    }
    const { ids } = sqlite;
    const rows = (who: string) =>
      sqliteUow.read((r) =>
        r.transactions.flowBreakdown(sqlite.viewers[who] as Viewer, TODAY, SEPTEMBER),
      );
    const find = (who: string, kind: string, categoryId: string | null, payeeId: string | null) =>
      rows(who).find(
        (row) => row.kind === kind && row.categoryId === categoryId && row.payeeId === payeeId,
      );
    // A sees the shop on the hidden rows; B sees the shared row only.
    expect(find("A", "expense", ids.expenseCat, ids.shopPayee)?.cents).toBe(1500 + 1600);
    expect(find("A", "income", ids.expenseCat, ids.shopPayee)?.cents).toBe(1100);
    expect(find("B", "expense", ids.expenseCat, ids.shopPayee)?.cents).toBe(1500);
    expect(find("B", "income", ids.expenseCat, ids.shopPayee)).toBeUndefined();
    // B's null payee holds the hidden row, the scoped-payee row and every payee-less expense.
    expect(find("B", "income", ids.expenseCat, null)?.cents).toBe(4000 + 1100);
    expect(find("B", "expense", ids.expenseCat, null)?.cents).toBe(
      // A's null payee also holds A's private spend (4321), which B never sees.
      (find("A", "expense", ids.expenseCat, null)?.cents ?? 0) - 4321 + 1600 + 1700,
    );
    expect(find("A", "expense", ids.expenseCat, ids.scopedPayee)?.cents).toBe(1700 + 1900);
    for (const row of rows("B")) {
      expect(row.payeeId).not.toBe(ids.scopedPayee);
      expect(row.payeeName).not.toBe("A's corner shop");
      if (row.payeeId === null) expect(row.payeeName).toBeNull();
    }
    // A deleted category is still its own named row; uncategorised has no category or group.
    expect(find("B", "expense", ids.deletedExpenseCat, null)).toMatchObject({
      categoryName: "Cat deleted expense",
      groupName: "Group expense",
      cents: 1800,
    });
    expect(find("B", "expense", null, null)).toMatchObject({
      groupId: null,
      groupName: null,
      categoryName: null,
    });
    expect(find("A", "expense", ids.deletedExpenseCat, ids.shopPayee)).toBeUndefined();
    // Transfers and investing appear nowhere.
    for (const row of rows("A")) expect(["income", "expense"]).toContain(row.kind);
  });

  it("computes merchantLeaks alike on SQLite and in memory", () => {
    const memoryUow = memoryUnitOfWork();
    const sqliteUow = createUnitOfWork(db);
    const newId = ids();
    const personA = newId<"Person">();
    const personB = newId<"Person">();
    const accountId = newId<"Account">();
    const leakPayee1 = newId<"Payee">();
    const leakPayee2 = newId<"Payee">();
    const bigPayee = newId<"Payee">();
    const fewPayee = newId<"Payee">();
    const hiddenPayee = newId<"Payee">();
    const scopedPayee = newId<"Payee">();

    for (const uow of [memoryUow, sqliteUow]) {
      uow.transaction((r) => {
        r.person.insert({
          id: personA,
          userId: null,
          displayName: "A",
          colour: "#000000",
          createdAt: T,
          updatedAt: T,
          deletedAt: null,
        });
        r.person.insert({
          id: personB,
          userId: null,
          displayName: "B",
          colour: "#000000",
          createdAt: T,
          updatedAt: T,
          deletedAt: null,
        });
        r.accounts.insert(
          {
            id: accountId,
            name: "joint",
            type: "transaction",
            currency: "AUD",
            isPrivate: false,
            institutionId: null,
            openedOn: null,
            closedOn: null,
            isSavings: false,
            lowBalanceThresholdCents: 0,
            creditLimitCents: null,
            createdAt: T,
            updatedAt: T,
          },
          [
            { accountId, personId: personA, shareBp: 5000, createdAt: T, updatedAt: T },
            { accountId, personId: personB, shareBp: 5000, createdAt: T, updatedAt: T },
          ],
        );
        const payeeRow = (id: Id<"Payee">, name: string, scopePersonId: Id<"Person"> | null) => ({
          id,
          name,
          logoAttachmentId: null,
          websiteUrl: null,
          defaultCategoryId: null,
          scopePersonId,
          createdAt: T,
          updatedAt: T,
        });
        r.payees.insert(payeeRow(leakPayee1, "Corner Cafe", null), null);
        r.payees.insert(payeeRow(leakPayee2, "Bakery", null), null);
        r.payees.insert(payeeRow(bigPayee, "Fancy Dinner", null), null);
        r.payees.insert(payeeRow(fewPayee, "Occasional Lunch", null), null);
        r.payees.insert(payeeRow(hiddenPayee, "Secret Treats", null), null);
        r.payees.insert(payeeRow(scopedPayee, "A Personal Shop", personA), null);

        let tIndex = 0;
        const addTxn = (
          payeeId: Id<"Payee">,
          splits: number[],
          overrides: Partial<TransactionRow> = {},
        ) => {
          tIndex++;
          const txnId = newId<"Transaction">();
          const totalCents = splits.reduce((a, b) => a + b, 0);
          r.transactions.insert(
            {
              id: txnId,
              accountId,
              postedOn: "2026-09-15",
              amountCents: totalCents,
              descriptionRaw: `Txn ${tIndex}`,
              payeeId,
              status: "posted",
              externalId: null,
              fingerprint: `fp-${tIndex}`,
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
              ...overrides,
            },
            splits.map((amountCents) => ({
              id: newId<"Split">(),
              transactionId: txnId,
              amountCents,
              categoryId: null,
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
            })),
          );
        };

        // leakPayee1: Corner Cafe - 4 transactions: $10, $20, $20, $30 -> total $80, median $20
        addTxn(leakPayee1, [-1000]);
        addTxn(leakPayee1, [-2000]);
        addTxn(leakPayee1, [-2000]);
        addTxn(leakPayee1, [-3000]);

        // leakPayee2: Bakery - 4 transactions with multi-splits:
        // Txn 1: -$5 and -$5 = -$10
        // Txn 2: -$15
        // Txn 3: -$15
        // Txn 4: -$20
        // -> total $60, median $15
        addTxn(leakPayee2, [-500, -500]);
        addTxn(leakPayee2, [-1500]);
        addTxn(leakPayee2, [-1500]);
        addTxn(leakPayee2, [-2000]);

        // bigPayee: 5 transactions of $30 -> median $30 > $25 (excluded)
        for (let i = 0; i < 5; i++) addTxn(bigPayee, [-3000]);

        // fewPayee: 3 transactions of $5 -> count 3 < 4 (excluded)
        for (let i = 0; i < 3; i++) addTxn(fewPayee, [-500]);

        // hiddenPayee: 4 transactions of $10 hidden by A until Dec 2026
        for (let i = 0; i < 4; i++) {
          addTxn(hiddenPayee, [-1000], {
            nameHiddenBy: personA,
            nameHiddenUntil: "2026-12-31",
          });
        }

        // scopedPayee: 4 transactions of $10 scoped to personA
        for (let i = 0; i < 4; i++) addTxn(scopedPayee, [-1000]);
      });
    }

    const viewerA = personViewer(personA, now);
    const viewerB = personViewer(personB, now);
    const sysViewer = systemViewer("job:test");

    for (const viewer of [viewerA, viewerB, sysViewer]) {
      const fromSql = sqliteUow.read((r) => r.transactions.merchantLeaks(viewer, TODAY, SEPTEMBER));
      const fromMemory = memoryUow.read((r) =>
        r.transactions.merchantLeaks(viewer, TODAY, SEPTEMBER),
      );
      expect(fromSql).toEqual(fromMemory);
    }

    // For viewer B: hiddenPayee and scopedPayee are excluded!
    const bLeaks = sqliteUow.read((r) => r.transactions.merchantLeaks(viewerB, TODAY, SEPTEMBER));
    expect(bLeaks).toHaveLength(2);
    expect(bLeaks[0]).toEqual({
      payeeId: leakPayee1,
      payeeName: "Corner Cafe",
      count: 4,
      totalCents: 8000,
      medianCents: 2000,
    });
    expect(bLeaks[1]).toEqual({
      payeeId: leakPayee2,
      payeeName: "Bakery",
      count: 4,
      totalCents: 6000,
      medianCents: 1500,
    });

    // For viewer A: sees Corner Cafe ($80), Bakery ($60), A Personal Shop ($40), Secret Treats ($40)
    const aLeaks = sqliteUow.read((r) => r.transactions.merchantLeaks(viewerA, TODAY, SEPTEMBER));
    expect(aLeaks).toHaveLength(4);
    expect(aLeaks.map((l) => l.payeeName)).toEqual([
      "Corner Cafe",
      "Bakery",
      "A Personal Shop",
      "Secret Treats",
    ]);
  });

  it("throws without a viewer", () => {
    const uow = createUnitOfWork(db);
    expect(() =>
      uow.read((r) =>
        r.transactions.merchantLeaks(undefined as unknown as Viewer, TODAY, SEPTEMBER),
      ),
    ).toThrow(/viewer/);
    expect(() =>
      uow.read((r) =>
        r.transactions.sharedFigures(undefined as unknown as Viewer, TODAY, SEPTEMBER),
      ),
    ).toThrow(/viewer/);
    expect(() =>
      uow.read((r) =>
        r.transactions.sharedCategorisedSpendCents(
          undefined as unknown as Viewer,
          TODAY,
          SEPTEMBER,
        ),
      ),
    ).toThrow(/viewer/);
    expect(() =>
      uow.read((r) =>
        r.transactions.cashFlowTotals(undefined as unknown as Viewer, TODAY, SEPTEMBER),
      ),
    ).toThrow(/viewer/);
    expect(() => splitFlowKinds(db, undefined as unknown as Viewer, TODAY)).toThrow(/viewer/);
    expect(() =>
      uow.read((r) =>
        r.transactions.flowBreakdown(undefined as unknown as Viewer, TODAY, SEPTEMBER),
      ),
    ).toThrow(/viewer/);
  });
});
