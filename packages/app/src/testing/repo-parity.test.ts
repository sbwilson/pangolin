// The repositories of story 2.2 on real SQLite, and the same scenario against the in-memory unit
// of work, which must agree with it (the parity test at the end). It sits beside the memory unit
// of work, which is not exported from the package: a test file here may import the adapter.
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
import { Temporal } from "@pangolin/shared/temporal";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "../errors.ts";
import { fixedClockAt, personViewer, setPrivacy, type Viewer } from "../index.ts";
import type {
  AccountRow,
  AllocationStageRow,
  PropertyRow,
  RuleRow,
  SplitRow,
  TransactionRow,
  TxRepos,
  UnitOfWork,
} from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { memoryUnitOfWork } from "./memory-uow.ts";

const now = Temporal.Instant.from("2026-09-27T00:00:00Z");
const T = "2026-09-27T00:00:00.000Z";
const TODAY = "2026-09-27";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-classify-"));
  db = openDatabase(join(dir, "test.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const softDeleteInSqlite = (id: string) =>
  db.prepare("UPDATE account SET deleted_at = ? WHERE id = ?").run(T, id);

/** Sequential ULID-shaped IDs. */
function ids() {
  let n = 0;
  return <B extends string>() => `01J0000000000000000000${String(++n).padStart(4, "0")}` as Id<B>;
}

/** `ok`, or the kind of constraint that failed, so both adapters can be compared. */
function attempt(fn: () => unknown): unknown {
  try {
    return fn() ?? "ok";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind = /UNIQUE/.test(message)
      ? "UNIQUE"
      : /FOREIGN KEY/.test(message)
        ? "FOREIGN KEY"
        : /CHECK/.test(message)
          ? "CHECK"
          : message;
    return `error:${kind}`;
  }
}

function fingerprint(accountId: string, description: string) {
  return `fp:${accountId}:${description}`;
}

/**
 * The scenario: every row of the I/O matrix, run through the repositories of `uow`. Returns a
 * transcript of what each step answered, so two adapters can be compared step by step.
 */
function scenario(
  uow: UnitOfWork,
  softDeleteAccount: (id: Id<"Account">) => void,
): Record<string, unknown> {
  const newId = ids();
  const out: Record<string, unknown> = {};
  const system: Viewer = systemViewer("cli:test");
  const a = newId<"Person">();
  const b = newId<"Person">();
  const asA = personViewer(a, now);
  const asB = personViewer(b, now);
  const shared = newId<"Account">();
  const privA = newId<"Account">();
  const privB = newId<"Account">();

  const account = (id: Id<"Account">, isPrivate: boolean): AccountRow => ({
    id,
    name: id,
    type: "transaction",
    currency: "AUD",
    isPrivate,
    institutionId: null,
    openedOn: null,
    closedOn: null,
    isSavings: false,
    lowBalanceThresholdCents: 0,
    creditLimitCents: null,
    createdAt: T,
    updatedAt: T,
  });
  const txn = (
    accountId: Id<"Account">,
    description: string,
    over: Partial<TransactionRow> = {},
  ): TransactionRow => ({
    id: newId<"Transaction">(),
    accountId,
    postedOn: "2026-09-01",
    amountCents: -1250,
    descriptionRaw: description,
    payeeId: null,
    status: "posted",
    externalId: null,
    fingerprint: fingerprint(accountId, description),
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
  });
  const split = (transactionId: Id<"Transaction">, over: Partial<SplitRow> = {}): SplitRow => ({
    id: newId<"Split">(),
    transactionId,
    amountCents: -1250,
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
    ...over,
  });
  const T2 = "2026-09-28T00:00:00.000Z";
  const tx = <R>(fn: (r: TxRepos) => R): R => uow.transaction(fn);
  const step = (name: string, fn: (r: TxRepos) => unknown) => {
    out[name] = attempt(() => tx(fn));
  };
  const person = (id: Id<"Person">, name: string) => ({
    id,
    userId: null,
    displayName: name,
    colour: "#000000",
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
  });

  tx((r) => {
    r.person.insert(person(a, "A"));
    r.person.insert(person(b, "B"));
    r.accounts.insert(account(shared, false), [
      { accountId: shared, personId: a, shareBp: 5000, createdAt: T, updatedAt: T },
      { accountId: shared, personId: b, shareBp: 5000, createdAt: T, updatedAt: T },
    ]);
    r.accounts.insert(account(privA, true), [
      { accountId: privA, personId: a, shareBp: 10000, createdAt: T, updatedAt: T },
    ]);
    r.accounts.insert(account(privB, true), [
      { accountId: privB, personId: b, shareBp: 10000, createdAt: T, updatedAt: T },
    ]);
  });

  // Institutions and the account foreign key.
  const bank = newId<"Institution">();
  step("institution.insert", (r) =>
    r.institutions.insert({
      id: bank,
      name: "Bank",
      kind: "bank",
      websiteUrl: null,
      createdAt: T,
      updatedAt: T,
    }),
  );
  step("account.unknownInstitution", (r) =>
    r.accounts.insert({ ...account(newId<"Account">(), false), institutionId: newId() }, []),
  );
  step("institution.softDelete", (r) => r.institutions.softDelete(bank, T));
  out["institution.afterDelete"] = tx((r) => [
    r.institutions.find(system, bank),
    r.institutions.list(system),
    r.institutions.softDelete(bank, T),
  ]);

  // Transactions: unique keys, visibility, soft delete kept for dedupe.
  const t1 = txn(shared, "joint", { externalId: "ext-1" });
  step("txn.insert", (r) => r.transactions.insert(t1, [split(t1.id)]));
  step("txn.duplicateFingerprint", (r) => r.transactions.insert(txn(shared, "joint"), []));
  step("txn.duplicateExternalId", (r) =>
    r.transactions.insert(txn(shared, "other", { externalId: "ext-1" }), []),
  );
  step("txn.sameExternalIdOtherAccount", (r) =>
    r.transactions.insert(txn(privA, "other", { externalId: "ext-1" }), []),
  );
  step("txn.twoNullExternalIds", (r) => {
    r.transactions.insert(txn(shared, "n1"), []);
    r.transactions.insert(txn(shared, "n2"), []);
  });
  step("txn.unknownPayee", (r) =>
    r.transactions.insert(txn(shared, "p", { payeeId: newId() }), []),
  );
  const tA = txn(privA, "a-only");
  const tB = txn(privB, "b-only");
  tx((r) => {
    r.transactions.insert(tA, [split(tA.id, { beneficiary: a })]);
    r.transactions.insert(tB, [split(tB.id, { beneficiary: b })]);
  });
  const names = (v: Viewer) => (r: TxRepos) =>
    r.transactions.listVisible(v, TODAY).map((row) => row.descriptionRaw);
  out["txn.listA"] = tx(names(asA));
  out["txn.listB"] = tx(names(asB));
  out["txn.listSystem"] = tx(names(system));
  out["txn.findPrivateAsOther"] = tx((r) => r.transactions.findVisible(asB, tA.id, TODAY));
  out["txn.findAsOwner"] = tx((r) => r.transactions.findVisible(asA, tA.id, TODAY)?.splits.length);
  out["txn.softDeleteAsOther"] = tx((r) => r.transactions.softDelete(asB, tA.id, T));
  out["txn.softDeleteAsOwner"] = tx((r) => r.transactions.softDelete(asA, tA.id, T));
  out["txn.afterDeleteA"] = tx(names(asA));
  out["txn.afterDeleteFind"] = tx((r) => r.transactions.findVisible(system, tA.id, TODAY));
  step("txn.reinsertDeleted", (r) => r.transactions.insert(txn(privA, "a-only"), []));

  // Transfer groups: visible through a visible transaction.
  const g1 = newId<"TransferGroup">();
  const g2 = newId<"TransferGroup">();
  tx((r) => {
    r.transferGroups.insert({ id: g1, matchedBy: "manual", createdAt: T, updatedAt: T });
    r.transferGroups.insert({ id: g2, matchedBy: "auto", createdAt: T, updatedAt: T });
    r.transactions.insert(txn(shared, "out", { transferGroupId: g1 }), []);
    r.transactions.insert(txn(privB, "in", { transferGroupId: g2 }), []);
  });
  out["group.visible"] = tx((r) => [
    r.transferGroups.find(asA, g1)?.id === g1,
    r.transferGroups.find(asA, g2),
    r.transferGroups.find(asB, g2)?.id === g2,
    r.transferGroups.find(system, g2)?.id === g2,
  ]);
  // Members of a group: live only, split into what the viewer sees and the count it does not.
  const g4 = newId<"TransferGroup">();
  const m1 = txn(shared, "m-shared", { transferGroupId: g4 });
  const m2 = txn(privB, "m-privB", { transferGroupId: g4 });
  const m3 = txn(shared, "m-deleted", { transferGroupId: g4 });
  tx((r) => {
    r.transferGroups.insert({ id: g4, matchedBy: "manual", createdAt: T, updatedAt: T });
    for (const row of [m1, m2, m3]) r.transactions.insert(row, []);
  });
  const membersOf = (v: Viewer) => (r: TxRepos) => {
    const { rows, hidden } = r.transferGroups.members(v, g4);
    return { rows: rows.map((row) => row.descriptionRaw), hidden };
  };
  out["group.members.beforeDelete"] = tx((r) => [
    membersOf(asA)(r),
    membersOf(asB)(r),
    membersOf(system)(r),
    r.transferGroups.upkeepMembers(g4).map((row) => row.descriptionRaw),
  ]);
  out["group.members.softDelete"] = tx((r) => r.transactions.softDelete(system, m3.id, T));
  out["group.members.afterDelete"] = tx((r) => [
    membersOf(asA)(r),
    membersOf(asB)(r),
    membersOf(system)(r),
    r.transferGroups.upkeepMembers(g4).map((row) => row.descriptionRaw),
    r.transferGroups.members(asA, newId<"TransferGroup">()),
    r.transferGroups.upkeepMembers(newId<"TransferGroup">()),
  ]);
  step("txn.unknownGroup", (r) =>
    r.transactions.insert(txn(shared, "g", { transferGroupId: newId() }), []),
  );

  // Balance snapshots follow account visibility.
  step("snapshot.insert", (r) =>
    r.balanceSnapshots.insert({
      id: newId<"BalanceSnapshot">(),
      accountId: privA,
      asOf: "2026-09-01",
      balanceCents: 100,
      source: "manual",
      importBatchId: null,
      createdAt: T,
      updatedAt: T,
    }),
  );
  out["snapshot.list"] = tx((r) => [
    r.balanceSnapshots.listVisible(asA, privA).length,
    r.balanceSnapshots.listVisible(asB, privA).length,
    r.balanceSnapshots.listVisible(system, privA).length,
  ]);

  // Categories and tax categories.
  const grp = newId<"CategoryGroup">();
  const cat = newId<"Category">();
  step("categoryGroup.insert", (r) =>
    r.categoryGroups.insert({
      id: grp,
      name: "Food",
      kind: "expense",
      sort: 1,
      createdAt: T,
      updatedAt: T,
    }),
  );
  step("categoryGroup.duplicateName", (r) =>
    r.categoryGroups.insert({
      id: newId<"CategoryGroup">(),
      name: "Food",
      kind: "expense",
      sort: 2,
      createdAt: T,
      updatedAt: T,
    }),
  );
  const category = (id: Id<"Category">, name: string) => ({
    id,
    groupId: grp,
    name,
    isFixedCost: false,
    createdAt: T,
    updatedAt: T,
  });
  step("category.insert", (r) => r.categories.insert(category(cat, "Groceries")));
  step("category.duplicateName", (r) => r.categories.insert(category(newId(), "Groceries")));
  step("category.unknownGroup", (r) =>
    r.categories.insert({ ...category(newId(), "X"), groupId: newId() }),
  );
  out["category.softDelete"] = tx((r) => r.categories.softDelete(cat, T));
  out["category.afterDelete"] = tx((r) => [
    r.categories.find(system, cat),
    r.categories.list(system),
  ]);
  step("category.reuseDeletedName", (r) => r.categories.insert(category(newId(), "Groceries")));
  step("taxCategory.insert", (r) =>
    r.taxCategories.insert({
      id: newId<"TaxCategory">(),
      code: "D1",
      label: "Car",
      defaultDeductibleBp: 10000,
      createdAt: T,
      updatedAt: T,
    }),
  );
  step("taxCategory.duplicateCode", (r) =>
    r.taxCategories.insert({
      id: newId<"TaxCategory">(),
      code: "D1",
      label: "Again",
      defaultDeductibleBp: 0,
      createdAt: T,
      updatedAt: T,
    }),
  );
  step("taxCategory.badBp", (r) =>
    r.taxCategories.insert({
      id: newId<"TaxCategory">(),
      code: "D2",
      label: "Bad",
      defaultDeductibleBp: 10001,
      createdAt: T,
      updatedAt: T,
    }),
  );
  const liveCat = tx((r) => r.categories.list(system)[0]?.id) as Id<"Category">;
  const tcat = tx((r) => r.taxCategories.list(system)[0]?.id) as Id<"TaxCategory">;
  const t2 = txn(shared, "classified");
  step("split.classified", (r) =>
    r.transactions.insert(t2, [
      split(t2.id, { categoryId: liveCat, taxCategoryId: tcat, deductibleBp: 5000 }),
    ]),
  );
  step("split.badDeductible", (r) => {
    const t = txn(shared, "bad");
    r.transactions.insert(t, [split(t.id, { deductibleBp: 10001 })]);
  });
  step("split.unknownCategory", (r) => {
    const t = txn(shared, "bad2");
    r.transactions.insert(t, [split(t.id, { categoryId: newId() })]);
  });

  // Scoped rows (AD-18): same name in shared and an owner's scope, not twice in one scope.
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
  const pShared = newId<"Payee">();
  const pA = newId<"Payee">();
  step("payee.shared", (r) => r.payees.insert(payeeRow(pShared, "Woolworths", null), null));
  step("payee.sameNameInOwnerScope", (r) => r.payees.insert(payeeRow(pA, "Woolworths", a), privA));
  step("payee.sameNameTwiceShared", (r) =>
    r.payees.insert(payeeRow(newId(), "Woolworths", null), null),
  );
  step("payee.sameNameTwiceOwner", (r) =>
    r.payees.insert(payeeRow(newId(), "Woolworths", a), privA),
  );
  step("payee.sameNameOtherOwner", (r) =>
    r.payees.insert(payeeRow(newId(), "Woolworths", b), privB),
  );
  step("payee.unknownOrigin", (r) =>
    r.payees.insert(payeeRow(newId(), "Nowhere", a), newId<"Account">()),
  );
  const payeeIds = (v: Viewer) => (r: TxRepos) => r.payees.list(v).map((p) => p.id);
  out["payee.listA"] = tx(payeeIds(asA));
  out["payee.listB"] = tx(payeeIds(asB));
  out["payee.listSystem"] = tx(payeeIds(system));
  out["payee.findOthersScope"] = tx((r) => r.payees.find(asB, pA));
  out["payee.softDeleteAsOther"] = tx((r) => r.payees.softDelete(asB, pA, T));
  out["payee.softDelete"] = tx((r) => r.payees.softDelete(asA, pA, T));
  out["payee.afterDelete"] = tx((r) => [r.payees.find(system, pA), r.payees.list(asA).length]);
  step("payee.reuseDeletedName", (r) => r.payees.insert(payeeRow(newId(), "Woolworths", a), privA));

  const aliasRow = (pattern: string, scopePersonId: Id<"Person"> | null) => ({
    id: newId<"PayeeAlias">(),
    pattern,
    matchKind: "contains" as const,
    payeeId: pShared,
    scopePersonId,
    createdAt: T,
    updatedAt: T,
  });
  step("alias.shared", (r) => r.payeeAliases.insert(aliasRow("WOOLIES", null), null));
  step("alias.duplicateShared", (r) => r.payeeAliases.insert(aliasRow("WOOLIES", null), null));
  step("alias.ownerScope", (r) => r.payeeAliases.insert(aliasRow("WOOLIES", a), privA));
  out["alias.list"] = tx((r) => [
    r.payeeAliases.list(asA).length,
    r.payeeAliases.list(asB).length,
    r.payeeAliases.list(system).length,
  ]);

  const ruleRow = (
    id: Id<"Rule">,
    name: string,
    priority: number,
    scopePersonId: Id<"Person"> | null,
    origin: "user" | "correction" | "llm_suggested" = "user",
  ): RuleRow => ({
    id,
    name,
    priority,
    conditions: JSON.stringify({ descriptionPattern: name, descriptionMatchKind: "contains" }),
    actions: JSON.stringify({ categoryId: "cat-dummy" }),
    origin,
    scopePersonId,
    createdAt: T,
    updatedAt: T,
  });
  const rShared = newId<"Rule">();
  const rA = newId<"Rule">();
  const rB = newId<"Rule">();
  step("rule.shared", (r) => r.rules.insert(ruleRow(rShared, "Groceries", 20, null), null));
  step("rule.sameNameInOwnerScope", (r) => r.rules.insert(ruleRow(rA, "Groceries", 10, a), privA));
  step("rule.sameNameTwiceShared", (r) =>
    r.rules.insert(ruleRow(newId(), "Groceries", 30, null), null),
  );
  step("rule.sameNameTwiceOwner", (r) =>
    r.rules.insert(ruleRow(newId(), "Groceries", 40, a), privA),
  );
  step("rule.sameNameOtherOwner", (r) => r.rules.insert(ruleRow(rB, "Groceries", 5, b), privB));
  step("rule.unknownOrigin", (r) =>
    r.rules.insert(ruleRow(newId(), "Nowhere", 100, a), newId<"Account">()),
  );
  step("rule.badOrigin", (r) =>
    r.rules.insert(ruleRow(newId(), "Bad Origin", 100, null, "invalid" as never), null),
  );
  const ruleNames = (v: Viewer) => (r: TxRepos) => r.rules.list(v).map((x) => x.name);
  out["rule.listA"] = tx(ruleNames(asA));
  out["rule.listB"] = tx(ruleNames(asB));
  out["rule.listSystem"] = tx(ruleNames(system));
  out["rule.findOthersScope"] = tx((r) => r.rules.find(asB, rA));
  out["rule.findOwnScope"] = tx((r) => r.rules.find(asA, rA)?.name);
  out["rule.softDeleteAsOther"] = tx((r) => r.rules.softDelete(asB, rA, T2));
  out["rule.softDeleteAsOwner"] = tx((r) => r.rules.softDelete(asA, rA, T2));
  out["rule.afterDelete"] = tx((r) => [
    r.rules.find(system, rA),
    r.rules.list(asA).map((x) => x.name),
  ]);
  step("rule.reuseDeletedName", (r) => r.rules.insert(ruleRow(newId(), "Groceries", 10, a), privA));
  out["rule.originAsA"] = tx((r) => r.rules.originOf(asA, rA));
  out["rule.originAsB"] = tx((r) => r.rules.originOf(asB, rA));
  out["rule.updateAsOther"] = tx((r) =>
    r.rules.update(asB, { ...ruleRow(rA, "Hijack", 1, a), updatedAt: T2 }),
  );
  out["rule.updateAsOwner"] = tx((r) =>
    r.rules.update(asA, { ...ruleRow(rShared, "Groceries Renamed", 25, null), updatedAt: T2 }),
  );
  out["rule.afterUpdate"] = tx((r) => r.rules.find(system, rShared)?.name);
  step("rule.deleteScopedTo", (r) => {
    r.rules.deleteScopedTo(b);
  });
  out["rule.afterDeleteScoped"] = tx((r) => r.rules.list(system).map((x) => x.name));

  const tagRow = (name: string, scopePersonId: Id<"Person"> | null) => ({
    id: newId<"Tag">(),
    name,
    scopePersonId,
    createdAt: T,
    updatedAt: T,
  });
  const sharedTag = tagRow("holiday", null);
  const ownerTag = tagRow("holiday", a);
  step("tag.shared", (r) => r.tags.insert(sharedTag, null));
  step("tag.owner", (r) => r.tags.insert(ownerTag, privA));
  step("tag.duplicateOwner", (r) => r.tags.insert(tagRow("holiday", a), privA));
  const sp = tx(
    (r) => r.transactions.findVisible(system, t1.id, TODAY)?.splits[0]?.id,
  ) as Id<"Split">;
  step("tag.replaceOnSplit", (r) =>
    r.tags.replaceForSplit(system, sp, [sharedTag.id, ownerTag.id], T),
  );
  out["tag.forSplit"] = tx((r) => [
    r.tags.listForSplit(asA, sp).length,
    r.tags.listForSplit(asB, sp).length,
    r.tags.listForSplit(system, sp).length,
  ]);
  const tPriv = txn(privA, "tagged-private");
  const privSplit = split(tPriv.id, { beneficiary: a });
  tx((r) => {
    r.transactions.insert(tPriv, [privSplit]);
    r.tags.replaceForSplit(system, privSplit.id, [sharedTag.id], T);
  });
  out["tag.forPrivateSplit"] = tx((r) => [
    r.tags.listForSplit(asA, privSplit.id).length,
    r.tags.listForSplit(asB, privSplit.id).length,
    r.tags.listForSplit(system, privSplit.id).length,
  ]);
  // Provenance columns, replaceSplits, updateSplit, replaceForSplit, listForSplits.
  const view = (r: TxRepos, id: string) => r.transactions.findVisible(system, id, TODAY)?.splits;
  const extra = split(t1.id, { amountCents: 0, beneficiary: a, beneficiarySource: "user" });
  step("split.replaceAddsAndKeeps", (r) => {
    const keep = view(r, t1.id)?.find((x) => x.id === sp) as SplitRow;
    r.transactions.replaceSplits(t1.id, [
      { ...keep, amountCents: -1000, categorySource: "rule", updatedAt: T2 },
      { ...extra, amountCents: -250 },
    ]);
  });
  out["split.afterReplace"] = tx((r) => view(r, t1.id));
  out["split.tagsKeptOnReplace"] = tx((r) => r.tags.listForSplit(system, sp).length);
  step("split.badSource", (r) =>
    r.transactions.replaceSplits(t1.id, [
      { ...(view(r, t1.id)?.[0] as SplitRow), categorySource: "bogus" as never },
    ]),
  );
  step("split.badBeneficiary", (r) =>
    r.transactions.updateSplit({ ...(view(r, t1.id)?.[0] as SplitRow), beneficiary: "" }),
  );
  step("split.updateUnknownCategory", (r) =>
    r.transactions.updateSplit({ ...(view(r, t1.id)?.[0] as SplitRow), categoryId: newId() }),
  );
  out["split.updateSplit"] = tx((r) => [
    r.transactions.updateSplit({
      ...(view(r, t1.id)?.find((x) => x.id === extra.id) as SplitRow),
      deductibleBp: 5000,
      deductibleBpSource: "user",
      updatedAt: T2,
    }),
    r.transactions.updateSplit({ ...extra, id: newId<"Split">() }),
  ]);
  out["split.afterUpdate"] = tx((r) => view(r, t1.id));
  out["tag.listForSplits"] = tx((r) => [
    r.tags
      .listForSplits(asA, [sp, privSplit.id, extra.id])
      .map((x) => [x.splitId === sp, x.splitId === privSplit.id, x.tag.name, x.tag.scopePersonId]),
    r.tags.listForSplits(asB, [sp, privSplit.id]).map((x) => [x.tag.name]),
    r.tags.listForSplits(system, []).length,
  ]);
  out["tag.replaceForSplit"] = tx((r) => {
    r.tags.replaceForSplit(system, extra.id, [sharedTag.id, ownerTag.id], T2);
    const first = r.tags.listForSplit(system, extra.id).map((x) => x.name);
    r.tags.replaceForSplit(system, extra.id, [ownerTag.id], T2);
    const second = r.tags.listForSplit(system, extra.id).map((x) => x.id === ownerTag.id);
    r.tags.replaceForSplit(system, extra.id, [], T2);
    return [first, second, r.tags.listForSplit(system, extra.id).length];
  });
  step("tag.replaceForSplitUnknownTag", (r) =>
    r.tags.replaceForSplit(system, extra.id, [newId()], T2),
  );
  tx((r) => r.tags.replaceForSplit(system, extra.id, [sharedTag.id], T2));
  out["tag.hiddenSurvives"] = tx((r) => {
    r.tags.replaceForSplit(system, extra.id, [sharedTag.id, ownerTag.id], T2);
    // B cannot see A's scoped tag, so B's whole-set replace leaves it on the split.
    r.tags.replaceForSplit(asB, extra.id, [], T2);
    return r.tags.listForSplit(system, extra.id).map((x) => [x.name, x.scopePersonId !== null]);
  });
  tx((r) => r.tags.replaceForSplit(system, extra.id, [sharedTag.id], T2));
  step("split.replaceDropsSplitAndTags", (r) =>
    r.transactions.replaceSplits(t1.id, [view(r, t1.id)?.find((x) => x.id === sp) as SplitRow]),
  );
  out["split.afterDrop"] = tx((r) => [
    view(r, t1.id)?.map((x) => x.id === sp),
    r.tags.listForSplits(system, [extra.id]).length,
  ]);
  out["tag.softDelete"] = tx((r) => [
    r.tags.softDelete(asA, sharedTag.id, T),
    r.tags.list(asA).length,
  ]);

  const act = (name: string, scopePersonId: Id<"Person"> | null, budgetCents: number | null) => ({
    id: newId<"Activity">(),
    name,
    startsOn: "2026-10-01",
    endsOn: null,
    budgetCents,
    scopePersonId,
    createdAt: T,
    updatedAt: T,
  });
  step("activity.shared", (r) => r.activities.insert(act("Japan", null, 5000), null));
  step("activity.duplicate", (r) => r.activities.insert(act("Japan", null, 5000), null));
  step("activity.owner", (r) => r.activities.insert(act("Japan", b, null), privB));
  step("activity.negativeBudget", (r) => r.activities.insert(act("Neg", null, -1), null));
  out["activity.list"] = tx((r) => [
    r.activities.list(asA).length,
    r.activities.list(asB).length,
    r.activities.list(system).length,
  ]);

  // Hidden names, scoped payees and transfer labels (AD-4).
  const pOwn = newId<"Payee">();
  step("priv.payee", (r) => {
    r.payees.insert({ ...payeeRow(pOwn, "A scoped", a), logoAttachmentId: "logo-a" }, privA);
  });
  const hide = (until: string | null, by: Id<"Person"> | null) => ({
    nameHiddenUntil: until,
    nameHiddenBy: by,
  });
  const tHide = txn(shared, "secret", {
    payeeId: pOwn,
    externalId: "ext-hide",
    ...hide("2027-03-12", a),
  });
  const tLift = txn(shared, "lifts", hide(TODAY, a));
  const tPrivHide = txn(privA, "priv-hidden", hide("2027-03-12", a));
  const tScoped = txn(shared, "scoped-payee", { payeeId: pOwn });
  const g3 = newId<"TransferGroup">();
  tx((r) => r.transferGroups.insert({ id: g3, matchedBy: "manual", createdAt: T, updatedAt: T }));
  const tOut = txn(shared, "xfer-out", { transferGroupId: g3, amountCents: -500 });
  const tCounter = txn(privB, "xfer-counter", { transferGroupId: g3, amountCents: 500 });
  const tIn = txn(shared, "xfer-in", { transferGroupId: g2, amountCents: 500 });
  tx((r) => {
    for (const t of [tHide, tLift, tPrivHide, tScoped, tOut, tIn, tCounter]) {
      r.transactions.insert(t, []);
    }
  });
  const mine = new Set<string>([tHide, tLift, tPrivHide, tScoped, tOut, tIn].map((t) => t.id));
  const projected = (v: Viewer) => (r: TxRepos) =>
    r.transactions
      .listVisible(v, TODAY)
      .filter((row) => mine.has(row.id))
      .map((row) => [
        row.id,
        row.descriptionRaw,
        row.payeeId,
        row.payeeName,
        row.logoAttachmentId,
        row.nameHidden,
        row.transferLabel,
        row.fingerprint,
        row.externalId,
      ]);
  out["priv.asA"] = tx(projected(asA));
  out["priv.asB"] = tx(projected(asB));
  out["priv.asSystem"] = tx(projected(system));
  out["priv.findHiddenAsB"] = tx((r) => r.transactions.findVisible(asB, tHide.id, TODAY));
  out["priv.findHiddenAsA"] = tx((r) => r.transactions.findVisible(asA, tHide.id, TODAY));
  out["priv.findLiftedAsB"] = tx(
    (r) => r.transactions.findVisible(asB, tHide.id, "2027-03-12")?.descriptionRaw,
  );
  out["priv.privHiddenAsB"] = tx((r) => r.transactions.findVisible(asB, tPrivHide.id, TODAY));
  // The stored row: real names for every viewer who may see the row, live rows only.
  const stored = (v: Viewer, id: string) => (r: TxRepos) => {
    const row = r.transactions.findStored(v, id);
    return row === undefined
      ? undefined
      : [row.descriptionRaw, row.payeeId, row.fingerprint, row.externalId, row.splits.length];
  };
  out["priv.storedHiddenAsB"] = tx(stored(asB, tHide.id));
  out["priv.storedHiddenAsA"] = tx(stored(asA, tHide.id));
  out["priv.storedPrivateAsB"] = tx(stored(asB, tPrivHide.id));
  out["priv.storedDeleted"] = tx(stored(system, tA.id));
  out["priv.storedWithSplits"] = tx(stored(asB, t1.id));
  step("priv.storedMissingViewer", (r) => {
    try {
      r.transactions.findStored(undefined as never, tHide.id);
      return "no throw";
    } catch (error) {
      return error instanceof TypeError ? "TypeError" : "other";
    }
  });
  // The audit scrub: name keys nulled while hidden, kept but never added.
  const auditRow = (before: object | null, after: object | null) => ({
    id: newId<"AuditLog">(),
    at: T,
    actor: `person:${b}`,
    entity: "transaction",
    entityId: tHide.id,
    accountId: shared,
    personId: null,
    action: "update",
    before: before === null ? null : JSON.stringify(before),
    after: after === null ? null : JSON.stringify(after),
  });
  const full = {
    descriptionRaw: "secret",
    payeeId: pOwn,
    fingerprint: "fp",
    externalId: "ext-hide",
    notes: "n",
  };
  tx((r) => {
    r.audit.append(auditRow(full, { ...full, notes: "m" }));
    r.audit.append(auditRow({ transferGroupId: "g", notes: null }, null));
  });
  const auditOf = (v: Viewer) => (r: TxRepos) =>
    r.audit
      .listVisible(v, TODAY)
      .filter((row) => row.entityId === tHide.id)
      .map((row) => [row.before, row.after, row.hiddenUntil]);
  out["priv.auditAsB"] = tx(auditOf(asB));
  out["priv.auditAsA"] = tx(auditOf(asA));
  // Not hidden: a payee another person scoped is nulled for the partner, a shared one kept.
  tx((r) => {
    r.audit.append({
      ...auditRow({ descriptionRaw: "scoped-payee", payeeId: pOwn }, { payeeId: pShared }),
      entityId: tScoped.id,
    });
  });
  const scopedAudit = (v: Viewer) => (r: TxRepos) =>
    r.audit
      .listVisible(v, TODAY)
      .filter((row) => row.entityId === tScoped.id)
      .map((row) => [row.before, row.after, row.hiddenUntil]);
  out["priv.auditScopedAsB"] = tx(scopedAudit(asB));
  out["priv.auditScopedAsA"] = tx(scopedAudit(asA));
  step("priv.missingViewer", (r) => {
    try {
      r.transactions.listVisible(undefined as never, TODAY);
      return "no throw";
    } catch (error) {
      return error instanceof TypeError ? "TypeError" : "other";
    }
  });
  step("priv.badToday", (r) => r.transactions.listVisible(asA, "soon"));

  // Updates, viewer-first deletes, stored origins and cascades (story 2.5).
  const grpX = newId<"CategoryGroup">();
  const catX = newId<"Category">();
  const catY = newId<"Category">();
  tx((r) => {
    r.categoryGroups.insert({
      id: grpX,
      name: "Other",
      kind: "income",
      sort: 9,
      createdAt: T,
      updatedAt: T,
    });
    r.categories.insert({ ...category(catX, "X"), groupId: grpX });
    r.categories.insert({ ...category(catY, "Y"), groupId: grpX });
  });
  const groupRow = tx((r) => r.categoryGroups.find(system, grpX));
  const catRow = tx((r) => r.categories.find(system, catX));
  const catYRow = tx((r) => r.categories.find(system, catY));
  const taxRow = tx((r) => r.taxCategories.list(system)[0]);
  if (!groupRow || !catRow || !catYRow || !taxRow) throw new Error("fixtures");
  step("categoryGroup.update", (r) =>
    r.categoryGroups.update({
      ...groupRow,
      name: "Renamed",
      kind: "transfer",
      sort: 3,
      updatedAt: T2,
    }),
  );
  step("categoryGroup.updateDuplicate", (r) =>
    r.categoryGroups.update({ ...groupRow, name: "Food", updatedAt: T2 }),
  );
  step("categoryGroup.updateBadKind", (r) =>
    r.categoryGroups.update({ ...groupRow, kind: "nope" as never, updatedAt: T2 }),
  );
  step("categoryGroup.insertBadKind", (r) =>
    r.categoryGroups.insert({ ...groupRow, id: newId(), name: "Bad", kind: "nope" as never }),
  );
  step("categoryGroup.updateMissing", (r) =>
    r.categoryGroups.update({ ...groupRow, id: newId(), updatedAt: T2 }),
  );
  out["categoryGroup.afterUpdate"] = tx((r) => r.categoryGroups.find(system, grpX));
  step("category.update", (r) =>
    r.categories.update({ ...catRow, name: "X2", isFixedCost: true, groupId: grp, updatedAt: T2 }),
  );
  step("category.updateDuplicate", (r) =>
    r.categories.update({ ...catYRow, name: "X2", groupId: grp, updatedAt: T2 }),
  );
  step("category.updateUnknownGroup", (r) =>
    r.categories.update({ ...catYRow, groupId: newId(), updatedAt: T2 }),
  );
  out["category.afterUpdate"] = tx((r) => r.categories.find(system, catX));
  step("taxCategory.update", (r) =>
    r.taxCategories.update({
      ...taxRow,
      label: "Relabelled",
      defaultDeductibleBp: 2500,
      updatedAt: T2,
    }),
  );
  step("taxCategory.updateBadBp", (r) =>
    r.taxCategories.update({ ...taxRow, defaultDeductibleBp: 10001, updatedAt: T2 }),
  );
  out["taxCategory.afterUpdate"] = tx((r) => r.taxCategories.find(system, taxRow.id));

  const pw = newId<"Payee">();
  const pwRow = { ...payeeRow(pw, "Updatable", a), defaultCategoryId: catX };
  step("w.insert", (r) => r.payees.insert(pwRow, privA));
  out["w.originAsA"] = tx((r) => r.payees.originOf(asA, pw));
  out["w.originAsB"] = tx((r) => r.payees.originOf(asB, pw));
  out["w.originAsSystem"] = tx((r) => r.payees.originOf(system, pw));
  out["w.originSharedRow"] = tx((r) => r.payees.originOf(asB, pShared));
  out["w.updateAsOther"] = tx((r) =>
    r.payees.update(asB, { ...pwRow, name: "Hijack", updatedAt: T2 }),
  );
  out["w.deleteAsOther"] = tx((r) => r.payees.softDelete(asB, pw, T2));
  out["w.update"] = tx((r) =>
    r.payees.update(asA, {
      ...pwRow,
      name: "Renamed",
      websiteUrl: "https://w.example",
      updatedAt: T2,
    }),
  );
  out["w.afterUpdate"] = tx((r) => r.payees.find(asA, pw));
  step("w.updateToSharedName", (r) =>
    r.payees.update(asA, { ...pwRow, name: "Woolworths", updatedAt: T2 }),
  );
  step("w.updateDuplicateInScope", (r) => {
    const other = newId<"Payee">();
    r.payees.insert(payeeRow(other, "Taken", a), privA);
    return r.payees.update(asA, { ...pwRow, name: "Taken", updatedAt: T2 });
  });
  step("w.updateUnknownCategory", (r) =>
    r.payees.update(asA, { ...pwRow, name: "Renamed", defaultCategoryId: newId(), updatedAt: T2 }),
  );
  // A row the viewer cannot see is never checked, so its bad foreign key is just `false`; for a
  // row they can, UNIQUE answers before the foreign key does.
  step("w.updateUnknownCategoryAsOther", (r) =>
    r.payees.update(asB, { ...pwRow, name: "Renamed", defaultCategoryId: newId(), updatedAt: T2 }),
  );
  step("w.updateDuplicateAndUnknownCategory", (r) =>
    r.payees.update(asA, {
      ...pwRow,
      name: "Woolworths",
      defaultCategoryId: newId(),
      updatedAt: T2,
    }),
  );
  const alw = { ...aliasRow("WOOLIES2", a), payeeId: pw };
  step("w.alias", (r) => r.payeeAliases.insert(alw, privA));
  step("w.aliasShared", (r) =>
    r.payeeAliases.insert({ ...aliasRow("SHARED2", null), payeeId: pShared }, null),
  );
  step("w.aliasBadKind", (r) =>
    r.payeeAliases.insert({ ...alw, id: newId(), pattern: "Q", matchKind: "nope" as never }, privA),
  );
  out["w.aliasUpdateAsOther"] = tx((r) =>
    r.payeeAliases.update(asB, { ...alw, pattern: "X", updatedAt: T2 }),
  );
  out["w.aliasUpdate"] = tx((r) =>
    r.payeeAliases.update(asA, { ...alw, pattern: "WOOLIES3", matchKind: "prefix", updatedAt: T2 }),
  );
  step("w.aliasUpdateBadKind", (r) =>
    r.payeeAliases.update(asA, { ...alw, matchKind: "nope" as never, updatedAt: T2 }),
  );
  step("w.aliasUpdateDuplicate", (r) =>
    r.payeeAliases.update(asA, {
      ...alw,
      pattern: "WOOLIES",
      matchKind: "contains",
      updatedAt: T2,
    }),
  );
  out["w.aliasAfterUpdate"] = tx((r) => r.payeeAliases.find(asA, alw.id));
  out["w.aliasOrigin"] = tx((r) => [
    r.payeeAliases.originOf(asA, alw.id),
    r.payeeAliases.originOf(asB, alw.id),
  ]);
  out["w.cascadeClearDefault"] = tx((r) => r.payees.clearDefaultCategory(catX, T2));
  out["w.afterClear"] = tx((r) => r.payees.find(asA, pw)?.defaultCategoryId);
  out["w.cascadeAliases"] = tx((r) => r.payeeAliases.softDeleteForPayee(pw, T2));
  out["w.afterCascade"] = tx((r) => [
    r.payeeAliases.find(asA, alw.id),
    r.payeeAliases.list(asA).length,
  ]);
  out["w.delete"] = tx((r) => [r.payees.softDelete(asA, pw, T2), r.payees.softDelete(asA, pw, T2)]);
  out["w.afterDelete"] = tx((r) => [r.payees.find(system, pw), r.payees.originOf(system, pw)]);

  const tg = tagRow("renamable", a);
  step("w.tag", (r) => r.tags.insert(tg, privA));
  out["w.tagUpdateAsOther"] = tx((r) => r.tags.update(asB, { ...tg, name: "no", updatedAt: T2 }));
  out["w.tagUpdate"] = tx((r) => r.tags.update(asA, { ...tg, name: "renamed", updatedAt: T2 }));
  step("w.tagUpdateDuplicate", (r) =>
    r.tags.update(asA, { ...tg, name: "holiday", updatedAt: T2 }),
  );
  out["w.tagDeleteAsOther"] = tx((r) => r.tags.softDelete(asB, tg.id, T2));
  out["w.tagDelete"] = tx((r) => [r.tags.softDelete(asA, tg.id, T2), r.tags.originOf(asA, tg.id)]);
  const ac = act("Updatable", b, null);
  step("w.activity", (r) => r.activities.insert(ac, privB));
  out["w.activityUpdateAsOther"] = tx((r) =>
    r.activities.update(asA, { ...ac, name: "no", updatedAt: T2 }),
  );
  out["w.activityUpdate"] = tx((r) =>
    r.activities.update(asB, {
      ...ac,
      name: "Trip",
      endsOn: "2026-11-01",
      budgetCents: 100,
      updatedAt: T2,
    }),
  );
  step("w.activityUpdateNegativeAsOther", (r) =>
    r.activities.update(asA, { ...ac, name: "Trip", budgetCents: -5, updatedAt: T2 }),
  );
  step("w.activityUpdateNegative", (r) =>
    r.activities.update(asB, { ...ac, name: "Trip", budgetCents: -5, updatedAt: T2 }),
  );
  out["w.activityAfterUpdate"] = tx((r) => r.activities.find(asB, ac.id));
  out["w.activityDeleteAsOther"] = tx((r) => r.activities.softDelete(asA, ac.id, T2));
  out["w.activityDelete"] = tx((r) => r.activities.softDelete(asB, ac.id, T2));
  const throws = (fn: () => unknown) => {
    try {
      fn();
      return "no throw";
    } catch (error) {
      return error instanceof TypeError ? "TypeError" : "other";
    }
  };
  out["w.missingViewer"] = tx((r) => [
    throws(() => r.payees.softDelete(undefined as never, pw, T2)),
    throws(() => r.tags.update(undefined as never, tg)),
    throws(() => r.activities.originOf(undefined as never, ac.id)),
    throws(() => r.payeeAliases.update(undefined as never, alw)),
  ]);

  // Accounts: owner order and replacement, and the CHECKs of every table the matrix touches.
  const owner = (accountId: Id<"Account">, personId: Id<"Person">, shareBp: number, at = T) => ({
    accountId,
    personId,
    shareBp,
    createdAt: at,
    updatedAt: at,
  });
  const ownedAcct = newId<"Account">();
  step("owners.insertOrdered", (r) =>
    r.accounts.insert(account(ownedAcct, false), [
      owner(ownedAcct, b, 5000, T2),
      owner(ownedAcct, a, 5000, T),
    ]),
  );
  out["owners.order"] = tx((r) => r.accounts.owners(ownedAcct).map((o) => o.personId === a));
  step("owners.insertBadShare", (r) => {
    const id = newId<"Account">();
    r.accounts.insert(account(id, false), [owner(id, a, 0)]);
  });
  step("owners.insertDuplicate", (r) => {
    const id = newId<"Account">();
    r.accounts.insert(account(id, false), [owner(id, a, 5000), owner(id, a, 5000)]);
  });
  step("owners.insertUnknownPerson", (r) => {
    const id = newId<"Account">();
    r.accounts.insert(account(id, false), [owner(id, newId<"Person">(), 5000)]);
  });
  step("account.badType", (r) =>
    r.accounts.insert({ ...account(newId<"Account">(), false), type: "bogus" as never }, []),
  );
  step("owners.replace", (r) =>
    r.accounts.replaceOwners(ownedAcct, [owner(ownedAcct, b, 6000, T2), owner(ownedAcct, a, 4000)]),
  );
  out["owners.afterReplace"] = tx((r) =>
    r.accounts.owners(ownedAcct).map((o) => [o.personId === a, o.shareBp]),
  );
  step("owners.replaceKeepsPerson", (r) =>
    r.accounts.replaceOwners(ownedAcct, [owner(ownedAcct, a, 10000)]),
  );
  step("owners.replaceBadShare", (r) =>
    r.accounts.replaceOwners(ownedAcct, [owner(ownedAcct, a, 10001)]),
  );
  step("owners.replaceDuplicate", (r) =>
    r.accounts.replaceOwners(ownedAcct, [owner(ownedAcct, a, 5000), owner(ownedAcct, a, 5000)]),
  );
  step("owners.replaceUnknownPerson", (r) =>
    r.accounts.replaceOwners(ownedAcct, [owner(ownedAcct, newId<"Person">(), 5000)]),
  );
  step("owners.replaceUnknownAccount", (r) => {
    const id = newId<"Account">();
    r.accounts.replaceOwners(id, [owner(id, a, 5000)]);
  });
  step("owners.replaceUnknownAccountEmpty", (r) => r.accounts.replaceOwners(newId(), []));
  out["owners.afterFailures"] = tx((r) =>
    r.accounts.owners(ownedAcct).map((o) => [o.personId === a, o.shareBp]),
  );
  step("owners.replaceEmpty", (r) => r.accounts.replaceOwners(ownedAcct, []));
  out["owners.afterEmpty"] = tx((r) => r.accounts.owners(ownedAcct).length);

  // Privacy switches (story 2.15): splits for others, scoped references and the audit stamp.
  const swOwn = newId<"Account">();
  tx((r) => r.accounts.insert(account(swOwn, true), [owner(swOwn, a, 10000)]));
  const forOthers = (r: TxRepos) => [
    r.accounts.hasSplitForOthers(swOwn, a),
    r.accounts.hasSplitForOthers(swOwn, b),
  ];
  out["switch.forOthersEmpty"] = tx(forOthers);
  const swMine = txn(swOwn, "mine");
  step("switch.insertMine", (r) =>
    r.transactions.insert(swMine, [split(swMine.id, { beneficiary: a })]),
  );
  out["switch.forOthersMine"] = tx(forOthers);
  const swPartner = txn(swOwn, "partner");
  step("switch.insertPartner", (r) =>
    r.transactions.insert(swPartner, [split(swPartner.id, { beneficiary: b })]),
  );
  out["switch.forOthersPartner"] = tx(forOthers);
  out["switch.deletePartner"] = tx((r) => r.transactions.softDelete(system, swPartner.id, T2));
  out["switch.forOthersAfterDelete"] = tx(forOthers);
  const swShared = txn(swOwn, "shared");
  step("switch.insertShared", (r) =>
    r.transactions.insert(swShared, [split(swShared.id, { beneficiary: "shared" })]),
  );
  out["switch.forOthersShared"] = tx(forOthers);

  const swPriv = newId<"Account">();
  tx((r) => r.accounts.insert(account(swPriv, true), [owner(swPriv, a, 10000)]));
  const pZed = newId<"Payee">();
  const pAlpha = newId<"Payee">();
  const swTag = tagRow("trip", a);
  const swDeadTag = tagRow("unused", a);
  const swSharedTag = tagRow("trip", null);
  const swAct = act("Bali", a, null);
  tx((r) => {
    r.payees.insert(payeeRow(pZed, "Zed", a), swPriv);
    r.payees.insert(payeeRow(pAlpha, "Alpha", a), swPriv);
    r.tags.insert(swTag, swPriv);
    r.tags.insert(swDeadTag, swPriv);
    r.tags.insert(swSharedTag, null);
    r.activities.insert(swAct, swPriv);
  });
  const swT1 = txn(swPriv, "sw1", { payeeId: pZed });
  const swS1 = split(swT1.id, { beneficiary: a, activityId: swAct.id });
  const swT2 = txn(swPriv, "sw2", { payeeId: pAlpha });
  const swT3 = txn(swPriv, "sw3", { payeeId: pShared });
  const swT4 = txn(swPriv, "sw4", { payeeId: pAlpha });
  const swS4 = split(swT4.id, { beneficiary: a });
  tx((r) => {
    r.transactions.insert(swT1, [swS1]);
    r.transactions.insert(swT2, [split(swT2.id, { beneficiary: a })]);
    r.transactions.insert(swT3, [split(swT3.id, { beneficiary: a })]);
    r.transactions.insert(swT4, [swS4]);
    r.tags.replaceForSplit(system, swS1.id, [swTag.id, swSharedTag.id], T);
    r.tags.replaceForSplit(system, swS4.id, [swDeadTag.id], T);
    // The only use of the "unused" tag is on a soft-deleted transaction: not listed.
    r.transactions.softDelete(system, swT4.id, T2);
  });
  const refs = (r: TxRepos) => {
    const found = r.accounts.scopedReferences(swPriv);
    return [found.payees, found.tags, found.activities].map((list) =>
      list.map((x) => [x.name, Object.keys(x).sort().join(",")]),
    );
  };
  out["switch.refs"] = tx(refs);
  out["switch.refsOtherAccount"] = tx((r) => r.accounts.scopedReferences(swOwn));
  const switchCtx = {
    viewer: asA,
    clock: fixedClockAt(TODAY),
    newId,
    uow,
  };
  const refused = (fn: () => unknown) => {
    try {
      fn();
      return "ok";
    } catch (error) {
      return error instanceof AppError
        ? [error.code, error.message, JSON.stringify(error.details)]
        : "other";
    }
  };
  out["switch.publicRefused"] = refused(() =>
    setPrivacy(switchCtx, { id: swPriv, isPrivate: false }),
  );
  // Soft-deleting the scoped rows does not free the account: live transactions still use them.
  out["switch.softDeleteScoped"] = tx((r) => [
    r.payees.softDelete(asA, pZed, T2),
    r.tags.softDelete(asA, swTag.id, T2),
    r.activities.softDelete(asA, swAct.id, T2),
  ]);
  out["switch.refsAfterSoftDelete"] = tx(refs);
  out["switch.publicRefusedAfterSoftDelete"] = refused(() =>
    setPrivacy(switchCtx, { id: swPriv, isPrivate: false }),
  );
  out["switch.stillPrivate"] = tx((r) => r.accounts.findVisible(system, swPriv)?.isPrivate);

  // The stamp: only rows after the most recent switch to private (by at, then id).
  const T3 = "2026-09-29T00:00:00.000Z";
  const T4 = "2026-09-30T00:00:00.000Z";
  const swHist = newId<"Account">();
  const swNew = newId<"Account">();
  tx((r) => {
    r.accounts.insert(account(swHist, false), [owner(swHist, a, 5000), owner(swHist, b, 5000)]);
    r.accounts.insert(account(swNew, true), [owner(swNew, a, 10000)]);
  });
  const histRow = (
    accountId: Id<"Account">,
    action: string,
    at: string,
    over: { personId?: string; before?: object; after?: object; id?: Id<"AuditLog"> } = {},
  ) => ({
    id: over.id ?? newId<"AuditLog">(),
    at,
    actor: `person:${a}`,
    entity: action === "set_privacy" ? "account" : "transaction",
    entityId: accountId,
    accountId,
    personId: over.personId ?? null,
    action,
    before: over.before === undefined ? null : JSON.stringify(over.before),
    after: over.after === undefined ? null : JSON.stringify(over.after),
  });
  const lowId = newId<"AuditLog">();
  tx((r) => {
    for (const row of [
      histRow(swHist, "joint1", T),
      histRow(swHist, "set_privacy", T, {
        before: { isPrivate: false },
        after: { isPrivate: true },
      }),
      histRow(swHist, "private1", T2),
      histRow(swHist, "set_privacy", T2, {
        before: { isPrivate: true },
        after: { isPrivate: false },
      }),
      histRow(swHist, "joint2", T2),
      histRow(swHist, "joint3SameAtLowerId", T3, { id: lowId }),
      histRow(swHist, "set_privacy", T3, {
        before: { isPrivate: false },
        after: { isPrivate: true },
      }),
      histRow(swHist, "private2", T3),
      // A redundant private → private switch is not a transition: the era started at T3.
      histRow(swHist, "set_privacy", T3, {
        before: { isPrivate: true },
        after: { isPrivate: true },
      }),
      histRow(swHist, "private3", T4),
      histRow(swHist, "private4ScopedToB", T4, { personId: b }),
      histRow(swHist, "set_privacy", T4, { after: { isPrivate: "yes" } }),
      histRow(swNew, "created", T),
      histRow(swNew, "private", T2),
      histRow(swOwn, "otherAccount", T4),
    ]) {
      r.audit.append(row);
    }
  });
  const who = (id: string | null) => (id === null ? null : id === a ? "A" : id === b ? "B" : id);
  const stamps = (accountId: Id<"Account">) => (r: TxRepos) =>
    r.audit
      .listVisible(system, TODAY)
      .filter((row) => row.accountId === accountId)
      .map((row) => [row.action, who(row.personId)]);
  step("switch.stampHist", (r) => r.audit.scopeToPerson(swHist, a));
  step("switch.stampNew", (r) => r.audit.scopeToPerson(swNew, a));
  out["switch.stampedHist"] = tx(stamps(swHist));
  out["switch.stampedNew"] = tx(stamps(swNew));
  out["switch.stampedOther"] = tx(stamps(swOwn));

  // The owner-change read behind the removal marker: `update` rows of the account with owner
  // lists in both states, oldest first, by viewer; others and states without an owner list are left out.
  const ocPub = newId<"Account">();
  const ocPriv = newId<"Account">();
  tx((r) => {
    r.accounts.insert(account(ocPub, false), [owner(ocPub, a, 5000), owner(ocPub, b, 5000)]);
    r.accounts.insert(account(ocPriv, true), [owner(ocPriv, a, 10000)]);
  });
  const ocRow = (
    accountId: Id<"Account">,
    action: string,
    at: string,
    before: string | null,
    after: string | null,
    over: { personId?: string; id?: Id<"AuditLog"> } = {},
  ) => ({
    id: over.id ?? newId<"AuditLog">(),
    at,
    actor: `person:${a}`,
    entity: "account",
    entityId: accountId,
    accountId,
    personId: over.personId ?? null,
    action,
    before,
    after,
  });
  const ownersJson = (...owners: [Id<"Person">, number][]) =>
    JSON.stringify({ owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })) });
  const ocLowId = newId<"AuditLog">();
  tx((r) => {
    for (const row of [
      ocRow(ocPub, "update", T2, ownersJson([a, 5000], [b, 5000]), ownersJson([a, 10000])),
      ocRow(ocPub, "update", T, ownersJson([a, 10000]), ownersJson([a, 5000], [b, 5000])),
      ocRow(ocPub, "update", T2, ownersJson([a, 10000]), ownersJson([a, 5000], [b, 5000]), {
        id: ocLowId,
      }),
      ocRow(ocPub, "close", T3, ownersJson([a, 10000]), ownersJson([a, 10000])),
      ocRow(ocPub, "update", T3, "{}", ownersJson([a, 10000])),
      ocRow(ocPub, "update", T3, ownersJson([a, 10000]), null),
      ocRow(ocPub, "update", T3, '{"owners":[{"personId":1,"shareBp":1}]}', ownersJson([a, 10000])),
      ocRow(ocPub, "update", T4, ownersJson([a, 10000]), ownersJson([a, 10000]), {
        personId: a,
      }),
      ocRow(ocPriv, "update", T, ownersJson([a, 10000]), ownersJson([a, 10000])),
    ]) {
      r.audit.append(row);
    }
  });
  const ownerChangesFor = (viewer: Viewer, accountId: Id<"Account">) => (r: TxRepos) =>
    r.audit
      .ownerChanges(viewer, accountId)
      .map((c) => [
        c.at,
        c.actor === `person:${a}` ? "A" : c.actor,
        c.before.map((o) => [
          o.personId === a ? "A" : o.personId === b ? "B" : o.personId,
          o.shareBp,
        ]),
        c.after.map((o) => [
          o.personId === a ? "A" : o.personId === b ? "B" : o.personId,
          o.shareBp,
        ]),
      ]);
  out["owners.changesSystem"] = tx(ownerChangesFor(system, ocPub));
  out["owners.changesA"] = tx(ownerChangesFor(asA, ocPub));
  out["owners.changesB"] = tx(ownerChangesFor(asB, ocPub));
  out["owners.changesPrivateA"] = tx(ownerChangesFor(asA, ocPriv));
  out["owners.changesPrivateB"] = tx(ownerChangesFor(asB, ocPriv));
  out["owners.changesUnknown"] = tx(ownerChangesFor(asA, newId<"Account">()));
  out["owners.changesNoViewer"] = tx((r) => {
    try {
      r.audit.ownerChanges(undefined as never, ocPub);
      return "no throw";
    } catch (error) {
      return error instanceof TypeError;
    }
  });

  step("institution.badKind", (r) =>
    r.institutions.insert({
      id: newId<"Institution">(),
      name: "Odd",
      kind: "bogus" as never,
      websiteUrl: null,
      createdAt: T,
      updatedAt: T,
    }),
  );
  const credit = newId<"Institution">();
  tx((r) =>
    r.institutions.insert({
      id: credit,
      name: "Credit",
      kind: "bank",
      websiteUrl: null,
      createdAt: T,
      updatedAt: T,
    }),
  );
  step("institution.updateBadKind", (r) =>
    r.institutions.update({
      id: credit,
      name: "Credit",
      kind: "bogus" as never,
      websiteUrl: null,
      createdAt: T,
      updatedAt: T2,
    }),
  );
  step("group.badMatchedBy", (r) =>
    r.transferGroups.insert({
      id: newId<"TransferGroup">(),
      matchedBy: "bogus" as never,
      createdAt: T,
      updatedAt: T,
    }),
  );
  step("txn.badStatus", (r) =>
    r.transactions.insert(txn(shared, "status", { status: "bogus" as never }), []),
  );
  step("txn.badPostedOn", (r) =>
    r.transactions.insert(txn(shared, "date", { postedOn: "2026-9-1" }), []),
  );
  step("txn.badPostedOnAndDuplicate", (r) =>
    r.transactions.insert(txn(shared, "joint", { postedOn: "soon" }), []),
  );
  const tEdit = txn(shared, "editable");
  tx((r) => r.transactions.insert(tEdit, []));
  const edit = (viewer: Viewer, postedOn: string) => (r: TxRepos) =>
    r.transactions.update(viewer, {
      id: tEdit.id,
      postedOn,
      amountCents: -1,
      notes: null,
      updatedAt: T2,
    });
  step("txn.updateBadPostedOn", edit(asA, "2026-09-1"));
  step("txn.updateBadPostedOnInvisible", (r) =>
    r.transactions.update(asB, {
      id: tA.id,
      postedOn: "nope",
      amountCents: -1,
      notes: null,
      updatedAt: T2,
    }),
  );
  step("txn.updateGoodPostedOn", edit(asA, "2026-09-02"));

  // replaceSplits: a split ID another transaction holds is a primary key violation, and
  // changes neither transaction.
  const tOwner = txn(shared, "split-owner");
  const ownerSplit = split(tOwner.id);
  const tTaker = txn(shared, "split-taker");
  tx((r) => {
    r.transactions.insert(tOwner, [ownerSplit]);
    r.transactions.insert(tTaker, [split(tTaker.id)]);
  });
  step("split.replaceStealsId", (r) =>
    r.transactions.replaceSplits(tTaker.id, [{ ...ownerSplit, transactionId: tTaker.id }]),
  );
  step("split.replaceRepeatsFreshId", (r) => {
    const fresh = split(tTaker.id);
    r.transactions.replaceSplits(tTaker.id, [fresh, fresh]);
  });
  out["split.afterSteal"] = tx((r) => [
    view(r, tOwner.id)?.map((x) => x.id === ownerSplit.id),
    view(r, tTaker.id)?.length,
  ]);
  step("split.insertBadSourceAndUnknownCategory", (r) => {
    const t = txn(shared, "order");
    r.transactions.insert(t, [
      split(t.id, { categorySource: "bogus" as never, categoryId: newId() }),
    ]);
  });
  step("split.insertReusedId", (r) => {
    const t = txn(shared, "reused");
    r.transactions.insert(t, [split(t.id, { id: ownerSplit.id })]);
  });

  // Balances: the latest snapshot on or before the day (ties by created_at, then id), then live
  // transactions after it; a soft-deleted account answers nothing.
  const balAcct = newId<"Account">();
  tx((r) => r.accounts.insert(account(balAcct, false), [owner(balAcct, a, 10000)]));
  const snapshot = (asOf: string, balanceCents: number, createdAt: string, source = "manual") => ({
    id: newId<"BalanceSnapshot">(),
    accountId: balAcct,
    asOf,
    balanceCents,
    source: source as "manual",
    importBatchId: null,
    createdAt,
    updatedAt: createdAt,
  });
  step("snapshot.badSource", (r) =>
    r.balanceSnapshots.insert(snapshot("2026-09-01", 1, T, "bogus")),
  );
  step("snapshot.badAsOf", (r) => r.balanceSnapshots.insert(snapshot("09/01/2026", 1, T)));
  tx((r) => {
    r.balanceSnapshots.insert(snapshot("2026-09-01", 1000, T));
    // Same day: the later created_at wins even with the lower ID.
    r.balanceSnapshots.insert(snapshot("2026-09-10", 2000, T2));
    r.balanceSnapshots.insert(snapshot("2026-09-10", 3000, T));
    // Same day and created_at: the higher ID wins.
    r.balanceSnapshots.insert(snapshot("2026-09-15", 4000, T));
    r.balanceSnapshots.insert(snapshot("2026-09-15", 5000, T));
  });
  const balTxn = (postedOn: string, amountCents: number, over: Partial<TransactionRow> = {}) =>
    txn(balAcct, `bal-${postedOn}-${amountCents}`, {
      postedOn,
      amountCents,
      status: "pending",
      ...over,
    });
  const gone = balTxn("2026-09-12", -777, { status: "posted" });
  tx((r) => {
    r.transactions.insert(balTxn("2026-08-20", -10), []);
    r.transactions.insert(balTxn("2026-09-05", -100), []);
    r.transactions.insert(balTxn("2026-09-10", -50), []);
    r.transactions.insert(balTxn("2026-09-20", 25, { status: "posted" }), []);
    r.transactions.insert(gone, []);
  });
  const balances = (viewer: Viewer) => (r: TxRepos) =>
    [
      "2026-08-01",
      "2026-08-25",
      "2026-09-01",
      "2026-09-10",
      "2026-09-12",
      "2026-09-15",
      "2026-09-30",
    ].map((day) => r.balanceSnapshots.balanceAsOf(viewer, balAcct, day));
  out["balance.beforeDelete"] = tx(balances(system));
  out["balance.softDeleteTxn"] = tx((r) => r.transactions.softDelete(system, gone.id, T2));
  out["balance.afterTxnDelete"] = tx(balances(system));
  out["balance.asOther"] = tx(balances(asB));
  out["snapshot.listOrder"] = tx((r) =>
    r.balanceSnapshots.listVisible(system, balAcct).map((x) => [x.asOf, x.balanceCents]),
  );
  softDeleteAccount(balAcct);
  out["balance.afterAccountDelete"] = tx(balances(system));
  out["snapshot.listAfterAccountDelete"] = tx((r) => [
    r.balanceSnapshots.listVisible(system, balAcct).length,
    r.balanceSnapshots.listVisible(asA, balAcct).length,
  ]);

  // The closed-account lock reads: the latest live date, and the manual entries after a day (read
  // from the stored columns, so a hidden name still counts as imported).
  const lockAcct = newId<"Account">();
  tx((r) =>
    r.accounts.insert(account(lockAcct, false), [
      owner(lockAcct, a, 5000),
      owner(lockAcct, b, 5000),
    ]),
  );
  const lockLine = (postedOn: string, over: Partial<TransactionRow> = {}) =>
    txn(lockAcct, `lock-${postedOn}-${over.externalId ?? "m"}`, { postedOn, ...over });
  const lockGone = lockLine("2026-10-30");
  tx((r) => {
    r.transactions.insert(lockLine("2026-09-01"), []);
    r.transactions.insert(lockLine("2026-09-20"), []);
    r.transactions.insert(lockLine("2026-09-10"), []);
    r.transactions.insert(lockLine("2026-09-15", { externalId: "bank-1" }), []);
    r.transactions.insert(lockLine("2026-09-25", { externalId: "bank-2" }), []);
    r.transactions.insert(
      lockLine("2026-09-26", {
        externalId: "bank-3",
        nameHiddenBy: a,
        nameHiddenUntil: "2030-01-01T00:00:00.000Z",
      }),
      [],
    );
    r.transactions.insert(lockGone, []);
  });
  const manualAfter =
    (viewer: Viewer, day: string, limit = 20) =>
    (r: TxRepos) => {
      const found = r.transactions.listManualAfter(viewer, lockAcct, day, limit);
      return [found.manual.map((m) => m.postedOn), found.importedCount];
    };
  out["lock.latest"] = tx((r) => [
    r.transactions.latestPostedOn(system, lockAcct),
    r.transactions.latestPostedOn(asB, lockAcct),
    r.transactions.latestPostedOn(system, privA),
    r.transactions.latestPostedOn(asB, privA),
    r.transactions.latestPostedOn(system, "nobody"),
  ]);
  out["lock.manualAfter"] = tx((r) => [
    manualAfter(system, "2026-09-10")(r),
    manualAfter(asB, "2026-09-10")(r),
    manualAfter(system, "2026-09-30")(r),
    manualAfter(system, "2026-08-31", 2)(r),
    manualAfter(system, "2026-09-20")(r),
  ]);
  out["lock.afterDelete"] = tx((r) => {
    r.transactions.softDelete(system, lockGone.id, T2);
    return [r.transactions.latestPostedOn(system, lockAcct), manualAfter(system, "2026-09-10")(r)];
  });
  out["lock.missingViewer"] = tx((r) => [
    throws(() => r.transactions.latestPostedOn(undefined as never, lockAcct)),
    throws(() => r.transactions.listManualAfter(undefined as never, lockAcct, "2026-09-01", 1)),
  ]);

  // Batch undo and freshness reads: live ids per batch, markUndone, latestImportFor.
  const batchRow = (
    id: Id<"ImportBatch">,
    accountId: Id<"Account">,
    sha: string,
    createdAt: string,
    status: "staged" | "committed",
  ) => ({
    id,
    accountId,
    source: sha,
    fileSha256: sha,
    rowCount: 0,
    newCount: 0,
    dupCount: 0,
    status,
    importedByPersonId: a,
    undoneAt: null,
    reconcileStatus: null,
    reconcileGapCents: null,
    openingBalanceCents: null,
    closingBalanceCents: null,
    firstPostedOn: null,
    lastPostedOn: null,
    createdAt,
    updatedAt: createdAt,
  });
  const freshOld = newId<"ImportBatch">();
  const freshNew = newId<"ImportBatch">();
  const freshStaged = newId<"ImportBatch">();
  const freshAcct = newId<"Account">();
  const freshLine = (batch: Id<"ImportBatch">, postedOn: string, tag: string) =>
    txn(freshAcct, `fresh-${tag}`, { postedOn, importId: batch });
  const freshGone = freshLine(freshNew, "2026-09-29", "gone");
  tx((r) => {
    r.accounts.insert(account(freshAcct, true), [owner(freshAcct, a, 10000)]);
    r.importBatches.insert(batchRow(freshOld, freshAcct, "fresh-old", T, "committed"));
    r.importBatches.insert(batchRow(freshNew, freshAcct, "fresh-new", T2, "committed"));
    r.importBatches.insert(batchRow(freshStaged, freshAcct, "fresh-staged", T2, "staged"));
    r.transactions.insert(freshLine(freshOld, "2026-09-05", "old"), []);
    r.transactions.insert(freshLine(freshNew, "2026-09-20", "new"), []);
    r.transactions.insert(freshLine(freshStaged, "2026-09-25", "staged"), []);
    r.transactions.insert(freshGone, []);
    r.transactions.softDelete(system, freshGone.id, T2);
  });
  out["fresh.reads"] = tx((r) => [
    r.importBatches.latestImportFor(system, freshAcct),
    r.importBatches.latestImportFor(asA, freshAcct),
    r.importBatches.latestImportFor(asB, freshAcct),
    r.importBatches.latestImportFor(system, "nobody"),
    r.importBatches.latestImportFor(system, lockAcct),
    r.importBatches.listLiveTransactionIds(freshNew).length,
    r.importBatches.listLiveTransactionIds(freshOld).length,
    r.importBatches.listLiveTransactionIds("nobody"),
    throws(() => r.importBatches.latestImportFor(undefined as never, freshAcct)),
  ]);
  // The M1 report's reads: committed, non-undone batches in order, and the reconcile columns.
  out["fresh.reconcile"] = tx((r) => [
    r.importBatches.listCommittedForAccount(system, freshAcct).map((b) => b.id === freshOld),
    r.importBatches.listCommittedForAccount(asA, freshAcct).length,
    r.importBatches.listCommittedForAccount(asB, freshAcct).length,
    r.importBatches.listCommittedForAccount(system, "nobody"),
    r.importBatches.updateCountsAndStatus(
      freshOld,
      {
        status: "committed",
        reconcileStatus: "gap",
        reconcileGapCents: 250,
        openingBalanceCents: null,
        closingBalanceCents: null,
        firstPostedOn: "2026-09-01",
        lastPostedOn: "2026-09-30",
      },
      T2,
    ),
    r.importBatches.updateCountsAndStatus(freshNew, { status: "committed", newCount: 3 }, T2),
    (() => {
      const b = r.importBatches.find(system, freshOld);
      return [b?.reconcileStatus, b?.reconcileGapCents, b?.firstPostedOn, b?.lastPostedOn];
    })(),
    (() => {
      const b = r.importBatches.find(system, freshNew);
      return [b?.reconcileStatus, b?.reconcileGapCents, b?.firstPostedOn, b?.lastPostedOn];
    })(),
    throws(() => r.importBatches.listCommittedForAccount(undefined as never, freshAcct)),
  ]);
  out["fresh.undone"] = tx((r) => [
    r.importBatches.markUndone(freshNew, T2),
    r.importBatches.markUndone(freshNew, T2),
    r.importBatches.markUndone("nobody", T2),
    r.importBatches.find(system, freshNew)?.undoneAt,
    r.importBatches.find(system, freshNew)?.fileSha256 === `undone:${freshNew}:fresh-new`,
    r.importBatches.latestImportFor(system, freshAcct),
    r.importBatches.markUndone(freshOld, T2),
    r.importBatches.latestImportFor(system, freshAcct),
  ]);
  // Undo frees the batch's keys: fingerprint and external id become undone:<id>:<old>.
  out["fresh.tombstone"] = tx((r) => {
    const keys = () =>
      r.transactions
        .listForDedupe(freshAcct, ["2026-09-05", "2026-09-20", "2026-09-29"])
        .map((t) => [t.fingerprint, t.externalId])
        .sort();
    const withExt = { ...freshLine(freshNew, "2026-09-20", "ext"), externalId: "EXT-1" };
    r.transactions.insert(withExt, []);
    const before = keys();
    // Only the ids given: the soft-deleted "gone" row keeps its keys.
    r.transactions.tombstoneTransactionKeys(r.importBatches.listLiveTransactionIds(freshNew));
    const after = keys();
    return [
      before,
      after,
      r.transactions.findByFingerprint(freshAcct, fingerprint(freshAcct, "fresh-new")) ===
        undefined,
      r.transactions.findByExternalId(freshAcct, `undone:${withExt.id}:EXT-1`)?.id === withExt.id,
      r.transactions.findByExternalId(freshAcct, "EXT-1") === undefined,
    ];
  });

  // Opening-balance reads: the batch's snapshot and the history check.
  const openSnap = (batch: Id<"ImportBatch"> | null, asOf: string) => ({
    id: newId<"BalanceSnapshot">(),
    accountId: freshAcct,
    asOf,
    balanceCents: 500,
    source: "statement" as const,
    importBatchId: batch,
    createdAt: T,
    updatedAt: T,
  });
  step("snapshot.badBatch", (r) =>
    r.balanceSnapshots.insert(openSnap("nobody" as never, "2026-08-31")),
  );
  tx((r) => {
    r.balanceSnapshots.insert(openSnap(freshOld, "2026-08-31"));
    r.balanceSnapshots.insert(openSnap(null, "2026-08-01"));
    r.importBatches.updateCountsAndStatus(
      freshOld,
      { status: "committed", openingBalanceCents: 500, closingBalanceCents: -20 },
      T2,
    );
  });
  out["opening.reads"] = tx((r) => [
    r.transactions.hasLiveBefore(freshAcct, "2026-09-05", freshOld),
    r.transactions.hasLiveBefore(freshAcct, "2026-09-06", freshOld),
    r.transactions.hasLiveBefore(freshAcct, "2026-09-20", freshNew),
    r.transactions.hasLiveBefore(freshAcct, "2026-09-21", freshOld),
    r.transactions.hasLiveBefore(freshAcct, "2026-09-30", "nobody"),
    r.transactions.hasLiveBefore("nobody", "2026-12-31", freshOld),
    (() => {
      const b = r.importBatches.find(system, freshOld);
      return [b?.openingBalanceCents, b?.closingBalanceCents];
    })(),
    r.balanceSnapshots
      .listVisible(system, freshAcct)
      .map((x) => [x.asOf, x.importBatchId === freshOld]),
  ]);
  out["opening.delete"] = tx((r) => [
    r.balanceSnapshots.deleteByImportBatch("nobody").length,
    r.balanceSnapshots.deleteByImportBatch(freshOld).map((x) => [x.asOf, x.balanceCents, x.source]),
    r.balanceSnapshots.deleteByImportBatch(freshOld).length,
    r.balanceSnapshots.listVisible(system, freshAcct).map((x) => [x.asOf, x.importBatchId]),
  ]);

  // Review item foreign key.
  const reviewItem = (accountId: string | null) => ({
    id: newId<"ReviewItem">(),
    kind: "test.x",
    accountId,
    personId: null,
    entityRef: "e",
    dedupeKey: `k-${accountId}`,
    createdAt: T,
    resolvedAt: null,
    resolution: null,
  });
  step("reviewItem.unknownAccount", (r) => r.reviewItems.raise(reviewItem("nobody")).inserted);
  step("reviewItem.knownAccount", (r) => r.reviewItems.raise(reviewItem(shared)).inserted);

  // The household leave (story 26): the hard deletes, and the foreign keys that order them.
  const c = newId<"Person">();
  const privC = newId<"Account">();
  const scopedC = { scopePersonId: c, createdAt: T, updatedAt: T };
  const cPayee = {
    id: newId<"Payee">(),
    name: "c-payee",
    websiteUrl: null,
    logoAttachmentId: null,
    defaultCategoryId: null,
    ...scopedC,
  };
  const cAlias = {
    id: newId<"PayeeAlias">(),
    pattern: "C PAYEE",
    matchKind: "exact" as const,
    payeeId: cPayee.id,
    ...scopedC,
  };
  const cTag = { id: newId<"Tag">(), name: "c-tag", ...scopedC };
  const cActivity = {
    id: newId<"Activity">(),
    name: "c-trip",
    startsOn: null,
    endsOn: null,
    budgetCents: null,
    ...scopedC,
  };
  const gLeave = newId<"TransferGroup">();
  const cOwn = txn(privC, "c-own", {
    payeeId: cPayee.id,
    transferGroupId: gLeave,
    nameHiddenBy: c,
    nameHiddenUntil: "2030-01-01T00:00:00.000Z",
  });
  const cShared = txn(shared, "c-shared", { payeeId: cPayee.id, transferGroupId: gLeave });
  const cOwnSplit = split(cOwn.id, { activityId: cActivity.id, beneficiary: c });
  const cSharedSplit = split(cShared.id, { activityId: cActivity.id });
  const cItem = (key: string, over: { accountId?: string; personId?: string }) => ({
    ...reviewItem(null),
    dedupeKey: key,
    ...over,
  });
  tx((r) => {
    r.person.insert(person(c, "C"));
    r.accounts.insert(account(privC, true), [
      { accountId: privC, personId: c, shareBp: 10000, createdAt: T, updatedAt: T },
    ]);
    r.payees.insert(cPayee, privC);
    r.payeeAliases.insert(cAlias, privC);
    r.tags.insert(cTag, privC);
    r.activities.insert(cActivity, privC);
    r.transferGroups.insert({ id: gLeave, matchedBy: "manual", createdAt: T, updatedAt: T });
    r.transactions.insert(cOwn, [cOwnSplit]);
    r.transactions.insert(cShared, [cSharedSplit]);
    r.tags.replaceForSplit(system, cOwnSplit.id, [cTag.id], T);
    r.tags.replaceForSplit(system, cSharedSplit.id, [cTag.id], T);
    r.balanceSnapshots.insert({
      id: newId<"BalanceSnapshot">(),
      accountId: privC,
      asOf: "2026-09-01",
      balanceCents: 1,
      source: "manual",
      importBatchId: null,
      createdAt: T,
      updatedAt: T,
    });
    r.reviewItems.raise(cItem("leave:account", { accountId: privC }));
    r.reviewItems.raise(cItem("leave:person", { personId: c }));
    const row = (accountId: string | null, personId: string | null, entity: string) => ({
      id: newId<"AuditLog">(),
      at: T,
      actor: `person:${c}`,
      entity,
      entityId: entity,
      accountId,
      personId,
      action: "update",
      before: null,
      after: null,
    });
    r.audit.append(row(privC, null, "leave-account"));
    r.audit.append(row(null, c, "leave-person"));
    r.audit.append(row(null, null, "leave-shared"));
  });
  out["leave.ownedBy"] = tx((r) => [
    r.accounts.ownedBy(c).map(({ row, deleted }) => [row.id === privC, row.isPrivate, deleted]),
    r.accounts.ownedBy(a).map(({ row }) => row.isPrivate),
    r.accounts.ownedBy(newId()),
  ]);
  // Foreign keys, as SQLite has them: what points at a row must go first.
  step("leave.accountWithRows", (r) => r.accounts.deleteRows(privC));
  step("leave.payeeInUse", (r) => r.payees.deleteScopedTo(c));
  out["leave.hidings"] = tx((r) =>
    r.transactions.hidingsBy(c).map((row) => [row.id === cOwn.id, row.splits.length]),
  );
  out["leave.groups"] = tx((r) => [
    r.transferGroups.idsInAccount(privC).length,
    r.transferGroups.idsInAccount(shared).includes(gLeave),
    r.transferGroups.idsInAccount(newId()),
  ]);
  out["leave.steps"] = tx((r) => [
    r.transactions.clearNameHidden([cOwn.id, "nobody"], T2),
    r.transactions.hidingsBy(c).length,
    r.transactions.clearScopedPayees(c),
    r.transactions.clearScopedPayees(c),
    r.transactions.unlinkGroup(gLeave),
    r.transactions.unlinkGroup(gLeave),
    r.transferGroups.upkeepMembers(gLeave).length,
    r.payeeAliases.deleteScopedTo(c),
    r.payees.deleteScopedTo(c),
    r.tags.deleteScopedTo(c),
    r.activities.deleteScopedTo(c),
    r.activities.deleteScopedTo(c),
    r.reviewItems.deleteForAccount(privC),
    r.reviewItems.deleteForPerson(c),
    r.balanceSnapshots.deleteForAccount(privC),
  ]);
  out["leave.sharedRow"] = tx((r) => {
    const row = r.transactions.findStored(system, cShared.id);
    return [
      row?.payeeId,
      row?.transferGroupId,
      row?.splits.map((x) => x.activityId),
      row?.updatedAt,
    ];
  });
  out["leave.listsAfter"] = tx((r) => [
    r.payees.list(system).filter((p) => p.scopePersonId === c).length,
    r.payeeAliases.list(system).filter((p) => p.scopePersonId === c).length,
    r.tags.list(system).filter((p) => p.scopePersonId === c).length,
    r.activities.list(system).filter((p) => p.scopePersonId === c).length,
    r.tags.listForSplits(system, [cSharedSplit.id]).length,
  ]);
  step("leave.accountWithTransactions", (r) => r.accounts.deleteRows(privC));
  out["leave.account"] = tx((r) => {
    r.transactions.deleteForAccount(privC);
    r.transferGroups.delete(gLeave);
    r.accounts.deleteRows(privC);
    return [
      r.audit.deleteForAccount(privC),
      r.audit.deleteForPerson(c),
      r.audit.deleteForPerson(c),
      r.accounts.ownedBy(c),
      r.accounts.owners(privC),
      r.transactions.findStored(system, cOwn.id),
      r.transactions.listVisible(system, TODAY).filter((row) => row.accountId === privC).length,
    ];
  });
  out["leave.markLeft"] = tx((r) => [
    r.person.markLeft(c, T2),
    r.person.markLeft(c, T2),
    r.person.markLeft(newId(), T2),
    r.person.listActive().map((p) => p.displayName),
  ]);
  out["leave.audit"] = tx((r) =>
    r.audit
      .listVisible(system, TODAY)
      .filter((row) => row.entity.startsWith("leave-"))
      .map((row) => row.entity),
  );
  // Loan rows (story 14.1) pin their account without cascade: both adapters must refuse the
  // delete while any remains, including another loan's offset link, and both accept the same
  // clear-then-delete cascade `leaveHousehold` runs before `accounts.deleteRows`.
  const leaveLoan = newId<"Account">();
  const leaveOffset = newId<"Account">();
  const loanTerms = (accountId: Id<"Account">, offsetAccountId: Id<"Account"> | null) => ({
    accountId,
    lender: "Parity Bank",
    loanType: "principal_and_interest" as const,
    borrowedCents: 1,
    startOn: "2026-01-15",
    termMonths: 1,
    repaymentCents: 1,
    repaymentCadence: "monthly" as const,
    comparisonRate: null,
    yearlyExtraCapCents: null,
    offsetAccountId,
    createdAt: T,
    updatedAt: T,
  });
  tx((r) => {
    for (const id of [leaveLoan, leaveOffset]) {
      r.accounts.insert(account(id, false), [
        { accountId: id, personId: a, shareBp: 10000, createdAt: T, updatedAt: T },
      ]);
    }
    r.loans.upsertTerms(loanTerms(leaveLoan, leaveOffset));
    r.loans.insertRateChange({
      id: newId<"LoanRateChange">(),
      accountId: leaveLoan,
      effectiveFrom: "2026-01-15",
      rate: "6",
      createdAt: T,
      updatedAt: T,
    });
    r.loans.insertRateChange({
      id: newId<"LoanRateChange">(),
      accountId: leaveOffset,
      effectiveFrom: "2026-01-15",
      rate: "6",
      createdAt: T,
      updatedAt: T,
    });
  });
  // Entered interest figures (story 14.2): insert, find by (account, id) and delete by id
  // agree on both adapters; another account's id reads as absent, and so does a unknown one.
  const interestEntry = {
    id: newId<"LoanInterestEntry">(),
    accountId: leaveLoan,
    periodStart: "2026-04-01",
    periodEnd: "2026-06-30",
    interestCents: 900_000,
    source: "user" as const,
    createdAt: T,
    updatedAt: T,
  };
  step("interestEntry.insert", (r) => r.loans.insertInterestEntry(interestEntry));
  step("interestEntry.insertTwice", (r) => r.loans.insertInterestEntry(interestEntry));
  out["interestEntry.reads"] = tx((r) => [
    r.loans.findInterestEntry(leaveLoan, interestEntry.id)?.periodEnd,
    r.loans.findInterestEntry(leaveOffset, interestEntry.id),
    r.loans.findInterestEntry(leaveLoan, "01J00000000000000000000NONE" as Id<"LoanInterestEntry">),
    r.loans
      .listInterestEntries(leaveLoan)
      .map((e) => [e.periodStart, e.periodEnd, e.interestCents, e.source]),
  ]);
  out["interestEntry.delete"] = tx((r) => {
    r.loans.deleteInterestEntry(interestEntry.id);
    // Deleting again, or deleting an id that never was, changes nothing on either adapter.
    r.loans.deleteInterestEntry(interestEntry.id);
    r.loans.deleteInterestEntry("01J00000000000000000000NONE" as Id<"LoanInterestEntry">);
    return r.loans.listInterestEntries(leaveLoan).map((e) => e.id);
  });
  step("leave.loanRowsBlock", (r) => r.accounts.deleteRows(leaveLoan));
  // The offset account is held by the other loan's terms as much as by its own rows.
  step("leave.offsetRowsBlock", (r) => r.accounts.deleteRows(leaveOffset));
  out["leave.loanDelete"] = tx((r) => {
    r.loans.clearOffsetTo(leaveOffset);
    r.loans.deleteForAccount(leaveOffset);
    r.accounts.deleteRows(leaveOffset);
    r.loans.deleteForAccount(leaveLoan);
    r.accounts.deleteRows(leaveLoan);
    return [
      r.loans.findTerms(leaveLoan),
      r.loans.listRateChanges(leaveLoan).length,
      r.loans.listInterestEntries(leaveLoan).length,
    ];
  });
  // Hand-offs (story 3.6): person-scoped reads, the sender's projection, and file linking.
  const att1 = { id: newId<"Attachment">(), name: "n1", mime: "text/csv", bytes: 5, createdAt: T };
  const handoffRow = (attachmentId: string | null, recipientId: Id<"Person">, name: string) => ({
    id: newId<"ImportHandoff">(),
    attachmentId: attachmentId as Id<"Attachment"> | null,
    senderId: a,
    recipientId,
    filename: name,
    format: "commbank_csv",
    csvMapping: null,
    status: "pending" as const,
    batchId: null,
    createdAt: T,
    updatedAt: T,
  });
  const h1 = handoffRow(att1.id, b, "h1.csv");
  const h2 = handoffRow(att1.id, b, "h2.csv");
  const hSelf = handoffRow(att1.id, a, "self.csv");
  const handoffBatch = newId<"ImportBatch">();
  step("handoff.unknownAttachment", (r) => r.importHandoffs.insert(h1));
  step("handoff.attachment", (r) => r.attachments.insert(att1));
  step("handoff.attachmentTwice", (r) =>
    r.attachments.insert({ ...att1, id: newId<"Attachment">() }),
  );
  step("handoff.toSelf", (r) => r.importHandoffs.insert(hSelf));
  step("handoff.insert", (r) => {
    r.importHandoffs.insert(h1);
    r.importHandoffs.insert(h2);
  });
  step("handoff.importedWithoutBatch", (r) =>
    r.importHandoffs.insert({ ...handoffRow(att1.id, b, "x"), status: "imported" }),
  );
  out["handoff.reads"] = tx((r) => [
    r.importHandoffs.findForRecipient(asB, h1.id)?.filename,
    r.importHandoffs.findForRecipient(asA, h1.id),
    r.importHandoffs.findForRecipient(system, h1.id)?.filename,
    r.importHandoffs.findForRecipient(asB, "nobody"),
    r.importHandoffs.listForSender(asA).map((row) => [row.filename, Object.keys(row).sort()]),
    r.importHandoffs.listForSender(asB),
    r.attachments.findByName("n1")?.id === att1.id,
    r.attachments.find("nobody"),
    throws(() => r.importHandoffs.findForRecipient(undefined as never, h1.id)),
    throws(() => r.importHandoffs.listForSender(undefined as never)),
  ]);
  step("handoff.importUnknownBatch", (r) => r.importHandoffs.markImported(h1.id, "nobody", T2));
  out["handoff.finalise"] = tx((r) => {
    r.importBatches.insert({
      id: handoffBatch,
      accountId: shared,
      source: "commbank_csv",
      fileSha256: "handoff-sha",
      rowCount: 0,
      newCount: 0,
      dupCount: 0,
      status: "committed",
      importedByPersonId: null,
      undoneAt: null,
      reconcileStatus: null,
      reconcileGapCents: null,
      openingBalanceCents: null,
      closingBalanceCents: null,
      firstPostedOn: null,
      lastPostedOn: null,
      createdAt: T,
      updatedAt: T,
    });
    return [
      r.importHandoffs.markImported(h1.id, handoffBatch, T2),
      r.importHandoffs.markImported(h1.id, handoffBatch, T2),
      r.importHandoffs.markDismissed(h1.id, T2),
      r.importHandoffs.findForRecipient(asB, h1.id)?.batchId === handoffBatch,
      r.attachments.deleteIfUnlinked(att1.id),
      r.importHandoffs.markDismissed(h2.id, T2),
      r.importHandoffs.markDismissed(h2.id, T2),
      r.importHandoffs.findForRecipient(asB, h2.id)?.attachmentId,
      r.importHandoffs.listForSender(asA).map((row) => row.status),
      r.attachments.deleteIfUnlinked(att1.id),
      r.attachments.deleteIfUnlinked(att1.id),
    ];
  });
  out["handoff.deleteForPerson"] = tx((r) => {
    const att2 = { ...att1, id: newId<"Attachment">(), name: "n2" };
    r.attachments.insert(att2);
    r.importHandoffs.insert(handoffRow(att2.id, b, "h3.csv"));
    r.importHandoffs.insert(handoffRow(null, b, "h4.csv"));
    return [
      r.importHandoffs.deleteForPerson(b).map((row) => row.attachmentId === att2.id),
      r.importHandoffs.deleteForPerson(b),
      r.importHandoffs.listForSender(asA),
      r.attachments.deleteIfUnlinked(att2.id),
    ];
  });

  // A PDF batch's statement file (story 8, AD-21): the batch link holds the file.
  const pdfAtt = { ...att1, id: newId<"Attachment">(), name: "n3" };
  const pdfBatchId = newId<"ImportBatch">();
  step("pdfBatch.unknownAttachment", (r) =>
    r.importBatches.insert({
      id: newId<"ImportBatch">(),
      accountId: shared,
      source: "statement_pdf",
      fileSha256: "pdf-unknown-att",
      rowCount: 0,
      newCount: 0,
      dupCount: 0,
      status: "failed",
      importedByPersonId: null,
      undoneAt: null,
      reconcileStatus: "gap",
      reconcileGapCents: 1,
      openingBalanceCents: null,
      closingBalanceCents: null,
      firstPostedOn: null,
      lastPostedOn: null,
      attachmentId: "nobody" as Id<"Attachment">,
      statementMeta: null,
      createdAt: T,
      updatedAt: T,
    }),
  );
  step("pdfBatch.link", (r) => {
    r.attachments.insert(pdfAtt);
    r.importBatches.insert({
      id: pdfBatchId,
      accountId: shared,
      source: "statement_pdf",
      fileSha256: "pdf-sha",
      rowCount: 0,
      newCount: 0,
      dupCount: 0,
      status: "failed",
      importedByPersonId: null,
      undoneAt: null,
      reconcileStatus: "gap",
      reconcileGapCents: 1,
      openingBalanceCents: null,
      closingBalanceCents: null,
      firstPostedOn: null,
      lastPostedOn: null,
      attachmentId: pdfAtt.id,
      statementMeta:
        '{"startDate":"2026-09-01","endDate":"2026-09-30","accountNumberLast4":"1234"}',
      createdAt: T,
      updatedAt: T,
    });
  });
  out["pdfBatch.keptWhileBatchLinks"] = tx((r) => [
    r.attachments.deleteIfUnlinked(pdfAtt.id),
    r.importBatches.find(system, pdfBatchId)?.attachmentId === pdfAtt.id,
    r.importBatches.find(system, pdfBatchId)?.statementMeta,
  ]);
  out["pdfBatch.keptWhenUndone"] = tx((r) => [
    r.importBatches.markUndone(pdfBatchId, T2),
    r.attachments.deleteIfUnlinked(pdfAtt.id),
  ]);
  out["pdfBatch.deleteForAccount"] = tx((r) => {
    const ids = r.importBatches.deleteForAccount(shared);
    return [
      ids.includes(pdfAtt.id),
      r.importBatches.find(system, pdfBatchId) === undefined,
      r.attachments.deleteIfUnlinked(pdfAtt.id),
    ];
  });

  // sumSplitCents: the signed split sum of the live visible rows on the accounts, in the
  // categories, posted in the day range (the savings reconciliation engine's interest read).
  const sumAcct = newId<"Account">();
  step("sumSplit.acct", (r) =>
    r.accounts.insert(account(sumAcct, false), [owner(sumAcct, a, 5000), owner(sumAcct, b, 5000)]),
  );
  const sumLine = (
    tag: string,
    accountId: Id<"Account">,
    postedOn: string,
    categoryId: Id<"Category"> | null,
    amountCents: number,
  ) => {
    const t = txn(accountId, `sum-${tag}`, { postedOn, amountCents });
    return { t, s: categoryId === null ? [] : [split(t.id, { categoryId, amountCents })] };
  };
  step("sumSplit.rows", (r) => {
    for (const { t, s } of [
      sumLine("first", sumAcct, "2026-09-01", liveCat, 7), // the range's lower bound counts
      sumLine("last", sumAcct, "2026-09-30", liveCat, 11), // and its upper bound
      sumLine("before", sumAcct, "2026-08-31", liveCat, 13), // outside the range
      sumLine("positive", sumAcct, "2026-09-10", liveCat, 500),
      sumLine("negative", sumAcct, "2026-09-20", liveCat, -300),
      sumLine("uncategorised", sumAcct, "2026-09-12", null, 900), // no split: sums nothing
      sumLine("other-category", sumAcct, "2026-09-12", cat, 40), // a category not asked for
    ]) {
      r.transactions.insert(t, s);
    }
  });
  // Soft-deleted rows never count, and only for them: a live row on the same account does.
  const sumDelAcct = newId<"Account">();
  step("sumSplit.deleted", (r) => {
    r.accounts.insert(account(sumDelAcct, false), []);
    const kept = sumLine("kept", sumDelAcct, "2026-09-16", liveCat, 800);
    const gone = sumLine("gone", sumDelAcct, "2026-09-15", liveCat, 111);
    r.transactions.insert(kept.t, kept.s);
    r.transactions.insert(gone.t, gone.s);
    r.transactions.softDelete(system, gone.t.id, T2);
  });
  // A private account's splits are invisible to the other person (AD-3).
  step("sumSplit.private", (r) => {
    const mine = sumLine("mine", privA, "2026-09-10", liveCat, 1000);
    r.transactions.insert(mine.t, mine.s);
  });
  const sumSep = { from: "2026-09-01", to: "2026-09-30" };
  out["sumSplit.cents"] = tx((r) => [
    r.transactions.sumSplitCents(asB, [sumAcct], [liveCat], sumSep),
    r.transactions.sumSplitCents(asA, [sumAcct], [liveCat], sumSep),
    r.transactions.sumSplitCents(system, [sumAcct], [liveCat], sumSep),
    r.transactions.sumSplitCents(asB, [sumAcct], [liveCat, cat], sumSep),
    r.transactions.sumSplitCents(asB, [shared, sumAcct], [liveCat], sumSep),
    r.transactions.sumSplitCents(asB, [], [liveCat], sumSep),
    r.transactions.sumSplitCents(asB, [sumAcct], [], sumSep),
    r.transactions.sumSplitCents(asB, [newId<"Account">()], [liveCat], sumSep),
    r.transactions.sumSplitCents(asB, [sumAcct], [liveCat], {
      from: "2026-08-31",
      to: "2026-08-31",
    }),
    r.transactions.sumSplitCents(asB, [sumAcct], [liveCat], {
      from: "2026-10-01",
      to: "2026-10-31",
    }),
    throws(() => r.transactions.sumSplitCents(undefined as never, [sumAcct], [liveCat], sumSep)),
  ]);
  out["sumSplit.softDeleted"] = tx((r) =>
    r.transactions.sumSplitCents(asB, [sumDelAcct], [liveCat], sumSep),
  );
  out["sumSplit.privacy"] = tx((r) => [
    r.transactions.sumSplitCents(asB, [privA], [liveCat], sumSep),
    r.transactions.sumSplitCents(asA, [privA], [liveCat], sumSep),
    r.transactions.sumSplitCents(system, [privA], [liveCat], sumSep),
  ]);

  // ---- goals, stages and rules: update/delete parity (story 4) ----
  {
    const goalShared = newId<"Goal">();
    const goalPersonal = newId<"Goal">();
    const goalEF = newId<"Goal">();
    const stageOne = newId<"AllocationStage">();
    const stageTwo = newId<"AllocationStage">();
    const ruleEF1 = newId<"GoalRule">();
    const ruleEF2 = newId<"GoalRule">();
    const overrideShared = newId<"GoalRule">();

    const goal = (
      id: Id<"Goal">,
      personId: Id<"Person"> | null,
      over: { emergency?: boolean } = {},
    ) => ({
      id,
      personId,
      name: `goal-${id.slice(-4)}`,
      targetCents: 100_000,
      targetDate: null,
      kind: over.emergency ? ("protected" as const) : ("flexible" as const),
      priority: 0,
      isEmergencyFund: over.emergency === true,
      completedAt: null,
      createdAt: T,
      updatedAt: T,
    });
    const stage = (
      id: Id<"AllocationStage">,
      sort: number,
      over: Partial<AllocationStageRow> = {},
    ): AllocationStageRow => ({
      id,
      personId: null,
      name: `stage-${sort}`,
      sort,
      exitGoalId: null,
      fallbackThresholdBp: 8000,
      completedSharePolicy: "rescale",
      createdAt: T,
      updatedAt: T,
      ...over,
    });
    const rule = (
      id: Id<"GoalRule">,
      stageId: Id<"AllocationStage">,
      goalId: Id<"Goal">,
      source: "rule" | "shortfall_override" = "rule",
    ) => ({
      id,
      stageId,
      goalId,
      shareBp: 5000,
      effectiveFrom: TODAY,
      effectiveUntil: null,
      source,
      createdAt: T,
      updatedAt: T,
    });

    out["goal.insert"] = attempt(() =>
      uow.transaction((tx) => {
        tx.goals.insert(goal(goalShared, null));
        tx.goals.insert(goal(goalEF, null, { emergency: true }));
        tx.goals.insert(goal(goalPersonal, a));
      }),
    );
    out["goal.efSecondSamePool"] = attempt(() =>
      uow.transaction((tx) => tx.goals.insert(goal(newId<"Goal">(), null, { emergency: true }))),
    );
    out["goal.update"] = attempt(() =>
      uow.transaction((tx) =>
        tx.goals.update({
          ...goal(goalShared, null),
          name: "goal-renamed",
          targetCents: 150_000,
          updatedAt: T2,
        }),
      ),
    );
    out["goal.updateReadBack"] = uow.transaction((r) => {
      const row = r.goals.findById(system, goalShared);
      return row ? [row.name, row.targetCents] : null;
    });
    out["goal.updateUnknown"] = attempt(() =>
      uow.transaction((tx) => tx.goals.update(goal(newId<"Goal">(), null))),
    );
    out["goal.updateToEfConflict"] = attempt(() =>
      uow.transaction((tx) => {
        const other = newId<"Goal">();
        tx.goals.insert(goal(other, null));
        return tx.goals.update({ ...goal(other, null), isEmergencyFund: true });
      }),
    );

    out["stage.insertUpdate"] = attempt(() =>
      uow.transaction((tx) => {
        tx.stages.insert(stage(stageOne, 0));
        tx.stages.insert(stage(stageTwo, 1));
        return tx.stages.update({
          ...stage(stageOne, 0, { exitGoalId: goalEF }),
          name: "stage-renamed",
          fallbackThresholdBp: 9000,
          updatedAt: T2,
        });
      }),
    );
    out["stage.updateUnknown"] = attempt(() =>
      uow.transaction((tx) => tx.stages.update(stage(newId<"AllocationStage">(), 9))),
    );
    out["rule.insertReplaceUpdate"] = attempt(() =>
      uow.transaction((tx) => {
        tx.goalRules.insert(rule(ruleEF1, stageOne, goalEF));
        tx.goalRules.insert(rule(overrideShared, stageOne, goalShared, "shortfall_override"));
        tx.goalRules.insert(rule(ruleEF2, stageTwo, goalEF));
        return tx.goalRules.update({ ...rule(ruleEF1, stageOne, goalEF), shareBp: 6000 });
      }),
    );
    out["rule.updateReadBack"] = uow.transaction((r) =>
      r.goalRules
        .listForStage(system, stageOne)
        .map((row) => [row.shareBp, row.source])
        .sort(),
    );

    out["allocations.insert"] = attempt(() =>
      uow.transaction((tx) =>
        tx.goalAllocations.insertMany([
          {
            id: newId<"GoalAllocation">(),
            goalId: goalEF,
            periodStart: "2026-09-01",
            allocatedCents: 40_000,
            createdAt: T,
          },
          {
            id: newId<"GoalAllocation">(),
            goalId: goalEF,
            periodStart: "2026-09-15",
            allocatedCents: 35_000,
            createdAt: T,
          },
        ]),
      ),
    );
    // Deletions are blocked while rows reference the goal or the stage.
    out["goal.deleteBlockedByAllocation"] = attempt(() =>
      uow.transaction((tx) => tx.goals.delete(goalEF)),
    );
    out["goal.deleteBlockedByRule"] = attempt(() =>
      uow.transaction((tx) => tx.goals.delete(goalShared)),
    );
    out["stage.deleteBlockedByRules"] = attempt(() =>
      uow.transaction((tx) => tx.stages.delete(stageOne)),
    );
    // Removing the referencing rules frees the stage and the goal it pointed at;
    // savings history keeps blocking its goal — the port never deletes allocations.
    out["stage.rulesThenDelete"] = attempt(() =>
      uow.transaction((tx) => {
        tx.goalRules.deleteForStage(stageOne);
        return [tx.goalRules.deleteForStage(stageOne), tx.stages.delete(stageOne)];
      }),
    );
    out["goal.rulesThenStillBlocked"] = attempt(() =>
      uow.transaction((tx) => {
        tx.goalRules.deleteForGoal(goalEF);
        return [tx.goalRules.deleteForGoal(goalEF), tx.goals.delete(goalEF)];
      }),
    );
    out["goal.deleteHistoryBlocked"] = attempt(() =>
      uow.transaction((tx) => tx.goals.delete(goalEF)),
    );
    out["goal.deletePersonal"] = attempt(() =>
      uow.transaction((tx) => tx.goals.delete(goalPersonal)),
    );
    out["goalDelete.survivors"] = uow.transaction((r) => [
      r.goals.listVisible(system).map((row) => row.id),
      r.stages.listVisible(system).map((row) => row.id),
      r.goalRules.listVisible(system).map((row) => [row.id, row.source]),
      r.goalAllocations.listForGoal(system, goalEF).length,
    ]);

    // Drawdowns and adjustments parity
    const dd1 = newId<"GoalDrawdown">();
    const _dd2 = newId<"GoalDrawdown">();
    const adj1 = newId<"GoalAdjustment">();
    const _adj2 = newId<"GoalAdjustment">();

    out["drawdown.insert"] = attempt(() =>
      uow.transaction((tx) => {
        tx.goalDrawdowns.insert({
          id: dd1,
          personId: null,
          reason: "large_purchase",
          label: "Test Purchase",
          amountCents: 5000,
          transactionId: null,
          createdBy: a,
          createdAt: T,
          undoneAt: null,
        });
        tx.goalAdjustments.insertMany([
          {
            id: adj1,
            drawdownId: dd1,
            goalId: goalEF,
            amountCents: 5000,
          },
        ]);
      }),
    );

    out["drawdown.readBack"] = uow.transaction((r) => [
      r.goalDrawdowns.findById(asA, dd1)?.amountCents,
      r.goalDrawdowns.listActiveForPool(asA, "shared").length,
      r.goalAdjustments.listForDrawdown(asA, dd1).length,
      r.goalAdjustments.sumActiveForGoal(asA, goalEF),
    ]);

    out["drawdown.undo"] = attempt(() =>
      uow.transaction((tx) => {
        const marked = tx.goalDrawdowns.markUndone(dd1, T2);
        const secondAttempt = tx.goalDrawdowns.markUndone(dd1, T2);
        return [marked, secondAttempt];
      }),
    );

    out["drawdown.afterUndo"] = uow.transaction((r) => [
      r.goalDrawdowns.findById(asA, dd1)?.undoneAt,
      r.goalDrawdowns.listActiveForPool(asA, "shared").length,
      r.goalAdjustments.listActiveForGoal(asA, goalEF).length,
      r.goalAdjustments.sumActiveForGoal(asA, goalEF),
    ]);
  }

  // Property rows (story 14.7): visible only when both the value account and, when present,
  // the loan account are — the most restrictive of the two (AD-22) — with the table's own
  // id, kind and foreign-key refusals mirrored by both adapters.
  const valShared = newId<"Account">();
  const valPrivB = newId<"Account">();
  const loanPrivA = newId<"Account">();
  const propA = newId<"Property">();
  const propB = newId<"Property">();
  const propertyRow = (
    id: Id<"Property">,
    valueAccountId: Id<"Account">,
    loanAccountId: Id<"Account"> | null,
  ): PropertyRow => ({
    id,
    name: "Parity Flat",
    place: null,
    kind: "investment",
    valueAccountId,
    loanAccountId,
    weeklyRentCents: null,
    purchasePriceCents: null,
    purchasedOn: null,
    costBaseAdjustmentsCents: null,
    createdAt: T,
    updatedAt: T,
  });
  tx((r) => {
    r.accounts.insert({ ...account(valShared, false), type: "property" }, [
      { accountId: valShared, personId: a, shareBp: 5000, createdAt: T, updatedAt: T },
      { accountId: valShared, personId: b, shareBp: 5000, createdAt: T, updatedAt: T },
    ]);
    r.accounts.insert({ ...account(valPrivB, true), type: "property" }, [
      { accountId: valPrivB, personId: b, shareBp: 10000, createdAt: T, updatedAt: T },
    ]);
    r.accounts.insert({ ...account(loanPrivA, true), type: "home_loan" }, [
      { accountId: loanPrivA, personId: a, shareBp: 10000, createdAt: T, updatedAt: T },
    ]);
  });
  step("property.insert", (r) => r.properties.insert(propertyRow(propA, valShared, loanPrivA)));
  step("property.insertOther", (r) => r.properties.insert(propertyRow(propB, valPrivB, null)));
  step("property.insertUnknownValue", (r) =>
    r.properties.insert(propertyRow(newId(), newId(), null)),
  );
  step("property.insertUnknownLoan", (r) =>
    r.properties.insert(propertyRow(newId(), valShared, newId())),
  );
  step("property.insertBadKind", (r) =>
    r.properties.insert({ ...propertyRow(newId(), valShared, null), kind: "house" as never }),
  );
  step("property.insertTwice", (r) =>
    r.properties.insert(propertyRow(propA, valShared, loanPrivA)),
  );
  out["property.reads"] = tx((r) => [
    r.properties.get(asA, propA),
    r.properties.get(asA, propB),
    r.properties.get(asB, propA),
    r.properties.get(asB, propB)?.id,
    r.properties.listVisible(asA).map((p) => p.id),
    r.properties.listVisible(asB).map((p) => p.id),
    r.properties.listVisible(system).map((p) => p.id),
  ]);
  out["property.missingViewer"] = tx((r) => [
    throws(() => r.properties.get(undefined as never, propA)),
    throws(() => r.properties.listVisible(undefined as never)),
  ]);

  // The property figures fold (story 14.8): property-linked splits on two accounts across the
  // FY boundary, grouped by month, account, kind and category — the value account's rows carry
  // rent (income) and costs (expense, one uncategorised), the loan account's a repayment (in)
  // and an interest charge (out). Accounts and categories are labelled so the transcript pins
  // the fold itself, not the sequential ids.
  const grpRent = newId<"CategoryGroup">();
  const grpCost = newId<"CategoryGroup">();
  const grpTransfer = newId<"CategoryGroup">();
  const catRent = newId<"Category">();
  const catCost = newId<"Category">();
  const catContribute = newId<"Category">();
  tx((r) => {
    r.categoryGroups.insert({
      id: grpRent,
      name: "Property income",
      kind: "income",
      sort: 21,
      createdAt: T,
      updatedAt: T,
    });
    r.categoryGroups.insert({
      id: grpCost,
      name: "Property costs",
      kind: "expense",
      sort: 22,
      createdAt: T,
      updatedAt: T,
    });
    r.categoryGroups.insert({
      id: grpTransfer,
      name: "Property transfers",
      kind: "transfer",
      sort: 23,
      createdAt: T,
      updatedAt: T,
    });
    r.categories.insert({ ...category(catRent, "Rental income"), groupId: grpRent });
    r.categories.insert({ ...category(catCost, "Agent fees"), groupId: grpCost });
    r.categories.insert({ ...category(catContribute, "Owner contribution"), groupId: grpTransfer });
  });
  const propTxn = (
    accountId: Id<"Account">,
    description: string,
    postedOn: string,
    amountCents: number,
  ): TransactionRow => txn(accountId, description, { postedOn, amountCents });
  tx((r) => {
    const rows: [TransactionRow, Partial<SplitRow>][] = [
      [
        propTxn(valShared, "prop rent", "2026-06-05", 250000),
        { amountCents: 250000, categoryId: catRent, propertyId: propA },
      ],
      [
        propTxn(valShared, "prop agent fee", "2026-07-05", -41000),
        { amountCents: -41000, categoryId: catCost, propertyId: propA },
      ],
      [
        propTxn(valShared, "prop uncategorised", "2026-07-06", -900),
        { amountCents: -900, propertyId: propA },
      ],
      [
        propTxn(loanPrivA, "prop repayment", "2026-06-20", 350000),
        { amountCents: 350000, categoryId: catCost, propertyId: propA },
      ],
      [
        propTxn(loanPrivA, "prop interest", "2026-06-20", -2991),
        { amountCents: -2991, categoryId: catCost, propertyId: propA },
      ],
      [
        propTxn(valPrivB, "prop B rent", "2026-06-05", 250000),
        { amountCents: 250000, categoryId: catRent, propertyId: propB },
      ],
      // A contribution and its refund, same month, account, kind and category: the fold
      // drops the zero-sum group rather than opening phantom month 2026-05 with a zero-cent
      // figure (`propertyMonths` drops such groups whole; `flowBreakdown` filters zero rows).
      [
        propTxn(valShared, "prop contribution", "2026-05-04", 12000),
        { amountCents: 12000, categoryId: catContribute, propertyId: propA },
      ],
      [
        propTxn(valShared, "prop contribution refund", "2026-05-18", -12000),
        { amountCents: -12000, categoryId: catContribute, propertyId: propA },
      ],
    ];
    for (const [row, over] of rows) {
      r.transactions.insert(row, [split(row.id, { amountCents: row.amountCents, ...over })]);
    }
  });
  const foldMonths = (
    rows: {
      month: string;
      accountId: string;
      flowKind: string;
      categoryName: string | null;
      cents: number;
    }[],
  ) =>
    rows
      .map((x) => [
        x.month,
        x.accountId === valShared ? "value" : x.accountId === loanPrivA ? "loan" : "other",
        x.flowKind,
        x.categoryName,
        x.cents,
      ])
      // Labelled, then re-sorted on the labels (nulls first, like the method): the raw rows
      // arrive ordered by account id, which does not match the labels' alphabetical order.
      .sort((a, b) => {
        const x = a
          .slice(0, 4)
          .map((v) => v ?? "")
          .join("|");
        const y = b
          .slice(0, 4)
          .map((v) => v ?? "")
          .join("|");
        return x === y ? 0 : x < y ? -1 : 1;
      });
  out["property.months"] = tx((r) => [
    foldMonths(r.transactions.propertyMonths(asA, propA)),
    foldMonths(r.transactions.propertyMonths(asB, propA)),
    foldMonths(r.transactions.propertyMonths(system, propA)),
    foldMonths(r.transactions.propertyMonths(system, propB)),
  ]);
  out["property.monthsMissingViewer"] = tx((r) => [
    throws(() => r.transactions.propertyMonths(undefined as never, propA)),
  ]);

  // The hidden-property flag (ticket 10): a split linking a property the viewer may not see
  // (propA's loan account is A's private one) reads `propertyIdHidden: true` on every
  // viewer-projected read; the owner's read, a link the viewer can see (propB on B's own
  // private value account) and the stored row from `findStored` all stay plain.
  out["split.propertyHidden"] = tx((r) => {
    const asBList = r.transactions.listVisible(asB, TODAY);
    const rent = asBList.find((t) => t.descriptionRaw === "prop rent");
    const rentB = asBList.find((t) => t.descriptionRaw === "prop B rent");
    const rentAsA = r.transactions
      .listVisible(asA, TODAY)
      .find((t) => t.descriptionRaw === "prop rent");
    return [
      rent?.splits[0]?.propertyId,
      rent?.splits[0]?.propertyIdHidden,
      rentB?.splits[0]?.propertyIdHidden,
      rentAsA?.splits[0]?.propertyIdHidden,
      rent === undefined ? undefined : r.transactions.findStored(asB, rent.id)?.splits[0],
      rent === undefined
        ? undefined
        : r.transactions.findVisible(asB, rent.id, TODAY)?.splits[0]?.propertyIdHidden,
    ];
  });

  // The write-back: a caller spreading a flagged read row into `updateSplit`/`replaceSplits`
  // (what `setSplitField`'s `{ ...old }` does) must persist no flag and lose no link — the db
  // stores columns only, and memory must match it.
  out["split.propertyHiddenWrite"] = tx((r) => {
    const rent = r.transactions
      .listVisible(asB, TODAY)
      .find((t) => t.descriptionRaw === "prop rent");
    const flagged = rent?.splits[0];
    if (rent === undefined || flagged === undefined) return ["no flagged rent row"];
    if (flagged.propertyIdHidden !== true) return ["the read carries no flag"];
    r.transactions.updateSplit({ ...flagged, memo: "updated with the flag" });
    const afterUpdate = r.transactions.findStored(asB, rent.id)?.splits[0];
    r.transactions.replaceSplits(rent.id, [{ ...flagged, memo: "replaced with the flag" }]);
    const afterReplace = r.transactions.findStored(asB, rent.id)?.splits[0];
    return [
      afterUpdate?.propertyIdHidden,
      afterUpdate?.propertyId === propA,
      afterUpdate?.memo,
      afterReplace?.propertyIdHidden,
      afterReplace?.propertyId === propA,
      afterReplace?.memo,
    ];
  });

  softDeleteAccount(loanPrivA);
  out["property.afterLoanDeleted"] = tx((r) => [
    r.properties.get(asA, propA),
    r.properties.listVisible(asA).map((p) => p.id),
    r.properties.listVisible(system).map((p) => p.id),
  ]);
  // The loan account is gone: A no longer sees its rows, only the value account's.
  out["property.monthsAfterLoanDeleted"] = tx((r) =>
    foldMonths(r.transactions.propertyMonths(asA, propA)),
  );

  // The leave cascade (ticket 10): `listForAccount` finds a property row through its value
  // account or its loan account; `clearPropertyLinks` nulls split links touching nothing else;
  // `deleteRow` removes the row; `clearLoanLink` nulls a loan link and keeps the row.
  const valC = newId<"Account">();
  const loanC = newId<"Account">();
  const propC = newId<"Property">();
  const propD = newId<"Property">();
  const cascadeTxn = propTxn(valC, "cascade rent", "2026-08-05", 250000);
  tx((r) => {
    r.accounts.insert({ ...account(valC, true), type: "property" }, [
      { accountId: valC, personId: a, shareBp: 10000, createdAt: T, updatedAt: T },
    ]);
    r.accounts.insert({ ...account(loanC, true), type: "home_loan" }, [
      { accountId: loanC, personId: a, shareBp: 10000, createdAt: T, updatedAt: T },
    ]);
    r.properties.insert(propertyRow(propC, valC, null));
    r.properties.insert(propertyRow(propD, valShared, loanC));
    r.transactions.insert(cascadeTxn, [
      split(cascadeTxn.id, { amountCents: 250000, propertyId: propC }),
    ]);
  });
  out["property.upkeep"] = tx((r) => {
    const anchored = [
      r.properties.listForAccount(valC).map((p) => p.id === propC),
      r.properties.listForAccount(loanC).map((p) => p.id === propD),
    ];
    const cleared = r.transactions.clearPropertyLinks(propC);
    r.properties.deleteRow(propC);
    r.properties.clearLoanLink(loanC);
    const stored = r.transactions.findStored(system, cascadeTxn.id)?.splits[0];
    return [
      anchored,
      cleared,
      r.properties.get(system, propC),
      r.properties.listForAccount(valC).length,
      stored?.propertyId,
      stored?.updatedAt === T,
      r.properties.get(system, propD)?.loanAccountId,
    ];
  });

  return out;
}

describe("ledger and classification schema on SQLite", () => {
  it("answers the I/O matrix", () => {
    const out = scenario(createUnitOfWork(db), softDeleteInSqlite);
    expect(out["txn.duplicateFingerprint"]).toBe("error:UNIQUE");
    expect(out["txn.duplicateExternalId"]).toBe("error:UNIQUE");
    expect(out["handoff.unknownAttachment"]).toBe("error:FOREIGN KEY");
    expect(out["pdfBatch.unknownAttachment"]).toBe("error:FOREIGN KEY");
    expect(out["handoff.attachmentTwice"]).toBe("error:UNIQUE");
    expect(out["handoff.toSelf"]).toBe("error:CHECK");
    expect(out["handoff.importedWithoutBatch"]).toBe("error:CHECK");
    expect(out["handoff.importUnknownBatch"]).toBe("error:FOREIGN KEY");
    expect(out["txn.sameExternalIdOtherAccount"]).toBe("ok");
    expect(out["txn.twoNullExternalIds"]).toBe("ok");
    expect(out["txn.reinsertDeleted"]).toBe("error:UNIQUE");
    expect(out["property.insertUnknownValue"]).toBe("error:FOREIGN KEY");
    expect(out["property.insertUnknownLoan"]).toBe("error:FOREIGN KEY");
    expect(out["property.insertBadKind"]).toBe("error:CHECK");
    expect(out["property.insertTwice"]).toBe("error:UNIQUE");
    expect(out["property.missingViewer"]).toEqual(["TypeError", "TypeError"]);
    // A is the only viewer of the property whose loan is A's private account, B sees only the
    // property behind B's private value account, and the system sees both.
    const propertyReads = out["property.reads"] as [
      { id: string },
      unknown,
      unknown,
      string | undefined,
      string[],
      string[],
      string[],
    ];
    expect(propertyReads[0]).toBeDefined();
    expect(propertyReads[1]).toBeUndefined();
    expect(propertyReads[2]).toBeUndefined();
    expect(propertyReads[3]).toBeDefined();
    expect(propertyReads[4]).toHaveLength(1);
    expect(propertyReads[5]).toHaveLength(1);
    expect(propertyReads[6]).toHaveLength(2);
    expect(propertyReads[0]?.id).toBe(propertyReads[4][0]);
    expect(propertyReads[3]).toBe(propertyReads[5][0]);
    // Deleting A's loan account hides A's property: the most restrictive scope, live-checked.
    expect(out["property.afterLoanDeleted"]).toEqual([undefined, [], [propertyReads[3]]]);
    // The figures fold (story 14.8): month, account, kind and category in order, raw signed
    // cents. A sees its own loan account's rows; B sees only the shared value account's; the
    // system's fold of propA sees both accounts, and B's private value account only appears in
    // propB's fold. Nulls (categories) sort first.
    expect(out["property.months"]).toEqual([
      [
        ["2026-06", "loan", "expense", "Agent fees", -2991],
        ["2026-06", "loan", "income", "Agent fees", 350000],
        ["2026-06", "value", "income", "Rental income", 250000],
        ["2026-07", "value", "expense", null, -900],
        ["2026-07", "value", "expense", "Agent fees", -41000],
      ],
      [
        ["2026-06", "value", "income", "Rental income", 250000],
        ["2026-07", "value", "expense", null, -900],
        ["2026-07", "value", "expense", "Agent fees", -41000],
      ],
      [
        ["2026-06", "loan", "expense", "Agent fees", -2991],
        ["2026-06", "loan", "income", "Agent fees", 350000],
        ["2026-06", "value", "income", "Rental income", 250000],
        ["2026-07", "value", "expense", null, -900],
        ["2026-07", "value", "expense", "Agent fees", -41000],
      ],
      [["2026-06", "other", "income", "Rental income", 250000]],
    ]);
    expect(out["property.monthsMissingViewer"]).toEqual(["TypeError"]);
    // The fold scopes by account, not by the property row: with the loan account deleted the
    // property itself is hidden (checked above) while its value account's rows still fold.
    expect(out["property.monthsAfterLoanDeleted"]).toEqual([
      ["2026-06", "value", "income", "Rental income", 250000],
      ["2026-07", "value", "expense", null, -900],
      ["2026-07", "value", "expense", "Agent fees", -41000],
    ]);
    // The flag: B's read of the shared rent row carries the propA link with `propertyIdHidden`
    // (A's private loan is the AD-22 leg); A reads the same link plain, B's own propB link is
    // plain, and the stored row from `findStored` keeps the link with no flag at all.
    const flagReads = out["split.propertyHidden"] as [
      string | undefined,
      boolean | undefined,
      boolean | undefined,
      boolean | undefined,
      { propertyId: string; propertyIdHidden?: boolean } | undefined,
      boolean | undefined,
    ];
    expect(flagReads[0]).toBeDefined();
    expect(flagReads[1]).toBe(true);
    expect(flagReads[2]).toBeUndefined();
    expect(flagReads[3]).toBeUndefined();
    expect(flagReads[4]?.propertyId).toBe(flagReads[0]);
    expect(flagReads[4]?.propertyIdHidden).toBeUndefined();
    expect(flagReads[5]).toBe(true);
    // The write-back drops the flag in both adapters and keeps the link.
    expect(out["split.propertyHiddenWrite"]).toEqual([
      undefined,
      true,
      "updated with the flag",
      undefined,
      true,
      "replaced with the flag",
    ]);
    // The upkeep trio: anchored rows found through either leg, the property row deleted,
    // the split link nulled with nothing else touched, the loan link nulled and kept.
    expect(out["property.upkeep"]).toEqual([[[true], [true]], 1, undefined, 0, null, true, null]);
    expect(out["reviewItem.unknownAccount"]).toBe("error:FOREIGN KEY");
    expect(out["reviewItem.knownAccount"]).toBe(true);
    expect(out["group.members.beforeDelete"]).toEqual([
      { rows: ["m-shared", "m-deleted"], hidden: 1 },
      { rows: ["m-shared", "m-privB", "m-deleted"], hidden: 0 },
      { rows: ["m-shared", "m-privB", "m-deleted"], hidden: 0 },
      ["m-shared", "m-privB", "m-deleted"],
    ]);
    expect(out["group.members.afterDelete"]).toEqual([
      { rows: ["m-shared"], hidden: 1 },
      { rows: ["m-shared", "m-privB"], hidden: 0 },
      { rows: ["m-shared", "m-privB"], hidden: 0 },
      ["m-shared", "m-privB"],
      { rows: [], hidden: 0 },
      [],
    ]);
    expect(out["payee.sameNameInOwnerScope"]).toBe("ok");
    expect(out["payee.sameNameTwiceShared"]).toBe("error:UNIQUE");
    expect(out["payee.sameNameTwiceOwner"]).toBe("error:UNIQUE");
    expect(out["payee.sameNameOtherOwner"]).toBe("ok");
    expect(out["rule.sameNameInOwnerScope"]).toBe("ok");
    expect(out["rule.sameNameTwiceShared"]).toBe("error:UNIQUE");
    expect(out["rule.sameNameTwiceOwner"]).toBe("error:UNIQUE");
    expect(out["rule.sameNameOtherOwner"]).toBe("ok");
    expect(out["rule.unknownOrigin"]).toBe("error:FOREIGN KEY");
    expect(out["rule.badOrigin"]).toBe("error:CHECK");
    expect(out["category.afterDelete"]).toEqual([undefined, []]);
    expect(out["institution.afterDelete"]).toEqual([undefined, [], false]);
    expect(out["txn.listA"]).toContain("joint");
    expect(out["txn.listA"]).not.toContain("b-only");
    expect(out["txn.findPrivateAsOther"]).toBeUndefined();
    expect(out["tag.forSplit"]).toEqual([2, 1, 2]);
    expect(out["tag.forPrivateSplit"]).toEqual([1, 0, 1]);
    expect(out["w.updateAsOther"]).toBe(false);
    expect(out["w.deleteAsOther"]).toBe(false);
    expect(out["w.originAsB"]).toBeUndefined();
    expect(out["w.originSharedRow"]).toBeNull();
    expect(out["w.update"]).toBe(true);
    expect(out["w.updateToSharedName"]).toBe("error:UNIQUE");
    expect(out["w.updateDuplicateInScope"]).toBe("error:UNIQUE");
    expect(out["w.updateUnknownCategory"]).toBe("error:FOREIGN KEY");
    expect(out["leave.accountWithRows"]).toBe("error:FOREIGN KEY");
    expect(out["leave.payeeInUse"]).toBe("error:FOREIGN KEY");
    expect(out["leave.accountWithTransactions"]).toBe("error:FOREIGN KEY");
    expect(out["leave.hidings"]).toEqual([[true, 1]]);
    expect(out["leave.steps"]).toEqual([1, 0, 2, 0, 2, 0, 0, 1, 1, 1, 1, 0, 1, 1, 1]);
    expect(out["leave.sharedRow"]).toEqual([null, null, [null], T]);
    expect(out["leave.listsAfter"]).toEqual([0, 0, 0, 0, 0]);
    expect(out["leave.markLeft"]).toEqual([true, false, false, ["A", "B"]]);
    expect(out["leave.audit"]).toEqual(["leave-shared"]);
    expect(out["categoryGroup.insertBadKind"]).toBe("error:CHECK");
    expect(out["categoryGroup.updateBadKind"]).toBe("error:CHECK");
    expect(out["w.aliasBadKind"]).toBe("error:CHECK");
    expect(out["w.aliasUpdateBadKind"]).toBe("error:CHECK");
    expect(out["taxCategory.updateBadBp"]).toBe("error:CHECK");
    expect(out["w.delete"]).toEqual([true, false]);
    expect(out["lock.latest"]).toEqual([
      "2026-10-30",
      "2026-10-30",
      "2026-09-01",
      undefined,
      undefined,
    ]);
    expect(out["lock.manualAfter"]).toEqual([
      [["2026-09-20", "2026-10-30"], 3],
      [["2026-09-20", "2026-10-30"], 3],
      [["2026-10-30"], 0],
      [["2026-09-01", "2026-09-10"], 3],
      [["2026-10-30"], 2],
    ]);
    expect(out["lock.afterDelete"]).toEqual(["2026-09-26", [["2026-09-20"], 3]]);
    // Same-day snapshots: the later created_at wins, then the higher ID; soft-deleted lines drop out.
    expect(out["balance.beforeDelete"]).toEqual([0, -10, 1000, 2000, 1223, 5000, 5025]);
    expect(out["balance.afterTxnDelete"]).toEqual([0, -10, 1000, 2000, 2000, 5000, 5025]);
    expect(out["balance.asOther"]).toEqual([0, -10, 1000, 2000, 2000, 5000, 5025]);
    expect(out["balance.afterAccountDelete"]).toEqual(Array(7).fill(undefined));
    expect(out["snapshot.listAfterAccountDelete"]).toEqual([0, 0]);
    expect(out["owners.order"]).toEqual([true, false]);
    expect(out["owners.afterEmpty"]).toBe(0);
    expect(out["split.replaceStealsId"]).toBe("error:UNIQUE");
    expect(out["split.insertBadSourceAndUnknownCategory"]).toBe("error:CHECK");
    expect(out["w.updateUnknownCategoryAsOther"]).toBe(false);
    expect(out["w.updateDuplicateAndUnknownCategory"]).toBe("error:UNIQUE");
    expect(out["w.activityUpdateNegativeAsOther"]).toBe(false);
    expect(out["txn.updateBadPostedOn"]).toBe("error:CHECK");
    expect(out["txn.updateBadPostedOnInvisible"]).toBe(false);
    expect(out["txn.badPostedOnAndDuplicate"]).toBe("error:CHECK");
    expect(out["w.missingViewer"]).toEqual(["TypeError", "TypeError", "TypeError", "TypeError"]);
    // Privacy switches: a split for anyone but the owner counts, live transactions only.
    expect(out["switch.forOthersEmpty"]).toEqual([false, false]);
    expect(out["switch.forOthersMine"]).toEqual([false, true]);
    expect(out["switch.forOthersPartner"]).toEqual([true, true]);
    expect(out["switch.forOthersAfterDelete"]).toEqual([false, true]);
    expect(out["switch.forOthersShared"]).toEqual([true, true]);
    const listed = [
      [
        ["Alpha", "id,name"],
        ["Zed", "id,name"],
      ],
      [["trip", "id,name"]],
      [["Bali", "id,name"]],
    ];
    expect(out["switch.refs"]).toEqual(listed);
    expect(out["switch.refsOtherAccount"]).toEqual({ payees: [], tags: [], activities: [] });
    expect(out["switch.softDeleteScoped"]).toEqual([true, true, true]);
    expect(out["switch.refsAfterSoftDelete"]).toEqual(listed);
    const [code, message, details] = out["switch.publicRefused"] as [string, string, string];
    expect(code).toBe("Conflict");
    expect(message).toContain('payee "Alpha", payee "Zed", tag "trip", activity "Bali"');
    expect(message).toContain("private to A");
    expect(Object.keys(JSON.parse(details))).toEqual(["payees", "tags", "activities", "owners"]);
    expect(JSON.parse(details).owners).toEqual([
      { personId: expect.any(String), displayName: "A" },
    ]);
    expect(out["switch.publicRefusedAfterSoftDelete"]).toEqual(out["switch.publicRefused"]);
    expect(out["switch.stillPrivate"]).toBe(true);
    // The stamp: rows after the most recent switch to private only; the flips stay unscoped.
    expect(out["switch.stampedHist"]).toEqual([
      ["joint1", null],
      ["set_privacy", null],
      ["private1", null],
      ["set_privacy", null],
      ["joint2", null],
      ["joint3SameAtLowerId", null],
      ["set_privacy", null],
      ["private2", "A"],
      ["set_privacy", "A"],
      ["private3", "A"],
      ["private4ScopedToB", "B"],
      ["set_privacy", "A"],
    ]);
    expect(out["switch.stampedNew"]).toEqual([
      ["created", "A"],
      ["private", "A"],
    ]);
    expect(out["switch.stampedOther"]).toEqual([["otherAccount", null]]);
    // The owner-change read: only `update` rows with owner lists, oldest first (by at, then id),
    // for the rows the viewer may see (the row scoped to A is A's alone), none for a private account
    // of another person.
    const T2 = "2026-09-28T00:00:00.000Z";
    const plain = [
      [
        T,
        "A",
        [["A", 10000]],
        [
          ["A", 5000],
          ["B", 5000],
        ],
      ],
      [
        T2,
        "A",
        [["A", 10000]],
        [
          ["A", 5000],
          ["B", 5000],
        ],
      ],
      [
        T2,
        "A",
        [
          ["A", 5000],
          ["B", 5000],
        ],
        [["A", 10000]],
      ],
    ];
    const scoped = ["2026-09-30T00:00:00.000Z", "A", [["A", 10000]], [["A", 10000]]];
    expect(out["owners.changesB"]).toEqual(plain);
    expect(out["owners.changesA"]).toEqual([...plain, scoped]);
    expect(out["owners.changesSystem"]).toEqual([...plain, scoped]);
    expect(out["owners.changesPrivateA"]).toEqual([
      ["2026-09-27T00:00:00.000Z", "A", [["A", 10000]], [["A", 10000]]],
    ]);
    expect(out["owners.changesPrivateB"]).toEqual([]);
    expect(out["owners.changesUnknown"]).toEqual([]);
    expect(out["owners.changesNoViewer"]).toBe(true);
    // findStored: the true row for any viewer who may see it; never a private or deleted one.
    const storedB = out["priv.storedHiddenAsB"] as unknown[];
    expect(storedB[0]).toBe("secret");
    expect(storedB[1]).not.toBeNull();
    expect(storedB.slice(3)).toEqual(["ext-hide", 0]);
    expect(out["priv.storedHiddenAsA"]).toEqual(storedB);
    expect(out["priv.storedPrivateAsB"]).toBeUndefined();
    expect(out["priv.storedDeleted"]).toBeUndefined();
    expect((out["priv.storedWithSplits"] as unknown[]).at(-1)).toBe(1);
    expect(out["priv.storedMissingViewer"]).toBe("TypeError");
    // The hidden projection nulls fingerprint and externalId for B only.
    const asB = (out["priv.asB"] as unknown[][]).filter((row) => row[5] === true);
    expect(asB).toHaveLength(1);
    expect(asB[0]?.slice(7)).toEqual([null, null]);
    const asA = (out["priv.asA"] as unknown[][]).find((row) => row[0] === asB[0]?.[0]);
    expect(asA?.[1]).toBe("secret");
    expect(asA?.[8]).toBe("ext-hide");
    expect(asA?.[7]).toEqual(expect.stringContaining("secret"));
    // The audit scrub: keys kept and nulled while hidden, none added; the hider sees the truth.
    const [full, transfer] = out["priv.auditAsB"] as [string | null, string | null, unknown][];
    expect(JSON.parse(full?.[0] ?? "")).toEqual({
      descriptionRaw: null,
      payeeId: null,
      fingerprint: null,
      externalId: null,
      notes: "n",
    });
    expect(JSON.parse(full?.[1] ?? "")).toMatchObject({ descriptionRaw: null, notes: "m" });
    expect(full?.[2]).toBe("2027-03-12");
    expect(JSON.parse(transfer?.[0] ?? "")).toEqual({ transferGroupId: "g", notes: null });
    expect(transfer?.[1]).toBeNull();
    const [fullA] = out["priv.auditAsA"] as [string | null, string | null, unknown][];
    expect(JSON.parse(fullA?.[0] ?? "")).toMatchObject({
      descriptionRaw: "secret",
      fingerprint: "fp",
    });
    expect(fullA?.[2]).toBeNull();
    const [scopedB] = out["priv.auditScopedAsB"] as [string, string, unknown][];
    expect(JSON.parse(scopedB?.[0] ?? "")).toEqual({
      descriptionRaw: "scoped-payee",
      payeeId: null,
    });
    expect(JSON.parse(scopedB?.[1] ?? "").payeeId).not.toBeNull();
    expect(scopedB?.[2]).toBeNull();
    const [scopedA] = out["priv.auditScopedAsA"] as [string, string, unknown][];
    expect(JSON.parse(scopedA?.[0] ?? "").payeeId).not.toBeNull();
  });

  it("keeps the scoped origin account in the database, never in a row", () => {
    scenario(createUnitOfWork(db), softDeleteInSqlite);
    expect(
      db.prepare("SELECT count(*) FROM payee WHERE origin_account_id IS NOT NULL").pluck().get(),
    ).toBe(7);
    expect(
      db.prepare("SELECT count(*) FROM rule WHERE origin_account_id IS NOT NULL").pluck().get(),
    ).toBe(2);
    const row = createUnitOfWork(db).read((r) => r.payees.list(systemViewer("cli:test"))[0]);
    expect(row).toBeDefined();
    expect(Object.keys(row ?? {})).not.toContain("originAccountId");
    const ruleRowSqlite = createUnitOfWork(db).read(
      (r) => r.rules.list(systemViewer("cli:test"))[0],
    );
    expect(ruleRowSqlite).toBeDefined();
    expect(Object.keys(ruleRowSqlite ?? {})).not.toContain("originAccountId");
  });

  it("agrees on the goal, stage and rule update and delete transcript", () => {
    const out = scenario(createUnitOfWork(db), softDeleteInSqlite);
    expect(out["goal.insert"]).toBe("ok");
    expect(out["goal.efSecondSamePool"]).toBe("error:UNIQUE");
    expect(out["goal.update"]).toBe(true);
    expect(out["goal.updateReadBack"]).toEqual(["goal-renamed", 150_000]);
    expect(out["goal.updateUnknown"]).toBe(false);
    expect(out["goal.updateToEfConflict"]).toBe("error:UNIQUE");
    expect(out["stage.insertUpdate"]).toBe(true);
    expect(out["stage.updateUnknown"]).toBe(false);
    expect(out["rule.insertReplaceUpdate"]).toBe(true);
    expect(out["rule.updateReadBack"]).toEqual([
      [5000, "shortfall_override"],
      [6000, "rule"],
    ]);
    expect(out["allocations.insert"]).toBe("ok");
    expect(out["goal.deleteBlockedByAllocation"]).toBe("error:FOREIGN KEY");
    expect(out["goal.deleteBlockedByRule"]).toBe("error:FOREIGN KEY");
    expect(out["stage.deleteBlockedByRules"]).toBe("error:FOREIGN KEY");
    expect(out["stage.rulesThenDelete"]).toEqual([undefined, true]);
    expect(out["goal.rulesThenStillBlocked"]).toBe("error:FOREIGN KEY");
    expect(out["goal.deleteHistoryBlocked"]).toBe("error:FOREIGN KEY");
    expect(out["goal.deletePersonal"]).toBe(true);
  });
});

describe("memory and SQLite repositories agree", () => {
  it("gives the same answers to the same sequence", () => {
    const sqlite = scenario(createUnitOfWork(db), softDeleteInSqlite);
    const mirror = memoryUnitOfWork();
    const memory = scenario(mirror, (id) => mirror.state.deleted.add(id));
    expect(sqlite["tag.hiddenSurvives"]).toEqual([["holiday", true]]);
    expect(sqlite["sumSplit.cents"]).toEqual([
      218,
      218,
      218,
      258,
      -1032,
      0,
      0,
      0,
      13,
      0,
      "TypeError",
    ]);
    expect(sqlite["sumSplit.softDeleted"]).toBe(800);
    expect(sqlite["sumSplit.privacy"]).toEqual([0, 1000, 1000]);
    expect(memory).toEqual(sqlite);
  });
});
