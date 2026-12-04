import type {
  AccountOwnerRow,
  AccountRepo,
  AccountRow,
  BalanceSnapshotRepo,
  BalanceSnapshotRow,
  CashFlowScope,
  CashFlowTotals,
  DayRange,
  FlowBreakdownRow,
  InstitutionRepo,
  InstitutionRow,
  LeakMerchantRow,
  OwnedAccount,
  PropertyMonthRow,
  SharedFigures,
  SplitRow,
  TransactionCursor,
  TransactionFilter,
  TransactionRepo,
  TransactionRow,
  TransferCandidateRow,
  TransferGroupRepo,
  TransferGroupRow,
  Viewer,
  VisibleTransaction,
} from "@pangolin/app";
import { parseSearch } from "@pangolin/app";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { balanceAsOf } from "./balance.ts";
import type { Db } from "./open.ts";
import {
  type FlowKindOptions,
  flowCounterpartOwnerCountSql,
  flowKindSql,
  liveVisibleTxn,
  requireViewer,
  sharedScope,
  splitPropertyHidden,
  type TxnProjection,
  visibleAccounts,
  visibleScope,
  visibleTxn,
} from "./privacy.ts";
import type { BatchTransactionReads } from "./repositories/import-repos.ts";
import { account } from "./schema/account.ts";
import { accountOwner } from "./schema/account-owner.ts";
import { activity } from "./schema/activity.ts";
import { balanceSnapshot } from "./schema/balance-snapshot.ts";
import { category } from "./schema/category.ts";
import { categoryGroup } from "./schema/category-group.ts";
import { institution } from "./schema/institution.ts";
import { payee } from "./schema/payee.ts";
import { split } from "./schema/split.ts";
import { splitTag } from "./schema/split-tag.ts";
import { tag } from "./schema/tag.ts";
import { transaction } from "./schema/transaction.ts";
import { transferGroup } from "./schema/transfer-group.ts";
import { optimizeSearchIndex } from "./search-index.ts";

type Orm = BetterSQLite3Database;
/** An `Orm` that also hands out its connection, which the balance function runs on. */
type OrmWithClient = Orm & { readonly $client: Pick<Db, "prepare"> };

const accountColumns = {
  id: account.id,
  name: account.name,
  type: account.type,
  currency: account.currency,
  isPrivate: account.isPrivate,
  institutionId: account.institutionId,
  openedOn: account.openedOn,
  closedOn: account.closedOn,
  isSavings: account.isSavings,
  lowBalanceThresholdCents: account.lowBalanceThresholdCents,
  creditLimitCents: account.creditLimitCents,
  createdAt: account.createdAt,
  updatedAt: account.updatedAt,
};

const transactionColumns = {
  id: transaction.id,
  accountId: transaction.accountId,
  postedOn: transaction.postedOn,
  amountCents: transaction.amountCents,
  descriptionRaw: transaction.descriptionRaw,
  payeeId: transaction.payeeId,
  status: transaction.status,
  externalId: transaction.externalId,
  fingerprint: transaction.fingerprint,
  fingerprintVersion: transaction.fingerprintVersion,
  importId: transaction.importId,
  performedBy: transaction.performedBy,
  transferGroupId: transaction.transferGroupId,
  needsReview: transaction.needsReview,
  isHidden: transaction.isHidden,
  nameHiddenBy: transaction.nameHiddenBy,
  nameHiddenUntil: transaction.nameHiddenUntil,
  notes: transaction.notes,
  createdAt: transaction.createdAt,
  updatedAt: transaction.updatedAt,
};

/** The columns of a transaction read: name fields come from the privacy projection (AD-4). */
function viewColumns(p: TxnProjection) {
  const {
    descriptionRaw: _d,
    payeeId: _p,
    fingerprint: _f,
    externalId: _e,
    ...plain
  } = transactionColumns;
  return {
    ...plain,
    descriptionRaw: p.descriptionRaw,
    fingerprint: p.fingerprint,
    externalId: p.externalId,
    payeeId: p.payeeId,
    payeeName: p.payeeName,
    logoAttachmentId: p.logoAttachmentId,
    nameHidden: p.hidden,
    transferLabel: p.transferLabel,
  };
}

const splitColumns = {
  id: split.id,
  transactionId: split.transactionId,
  amountCents: split.amountCents,
  categoryId: split.categoryId,
  activityId: split.activityId,
  beneficiary: split.beneficiary,
  propertyId: split.propertyId,
  taxCategoryId: split.taxCategoryId,
  deductibleBp: split.deductibleBp,
  memo: split.memo,
  categorySource: split.categorySource,
  activitySource: split.activitySource,
  taxCategorySource: split.taxCategorySource,
  beneficiarySource: split.beneficiarySource,
  deductibleBpSource: split.deductibleBpSource,
  createdAt: split.createdAt,
  updatedAt: split.updatedAt,
};

/** The `account` and `account_owner` repository. `check` throws once the transaction has ended. */
export function createAccountRepo(orm: Orm, check: () => void): AccountRepo {
  return {
    insert: (row, owners) => {
      check();
      orm.insert(account).values(row).run();
      if (owners.length > 0)
        orm
          .insert(accountOwner)
          .values([...owners])
          .run();
    },

    findVisible: (viewer, id) => {
      const visible = visibleAccounts(viewer);
      check();
      return orm
        .select(accountColumns)
        .from(account)
        .where(and(eq(account.id, id), isNull(account.deletedAt), visible))
        .get() as AccountRow | undefined;
    },

    list: (viewer) => {
      const visible = visibleAccounts(viewer);
      check();
      return orm
        .select(accountColumns)
        .from(account)
        .where(and(isNull(account.deletedAt), visible))
        .orderBy(asc(account.createdAt), asc(account.id))
        .all() as AccountRow[];
    },

    listShared: () => {
      check();
      // No viewer: `sharedScope` is the live, non-private set both partners see (AD-28).
      return orm
        .select(accountColumns)
        .from(account)
        .where(sharedScope(account.id))
        .orderBy(asc(account.createdAt), asc(account.id))
        .all() as AccountRow[];
    },

    any: () => {
      check();
      return orm.select({ id: account.id }).from(account).limit(1).get() !== undefined;
    },

    owners: (accountId) => {
      check();
      return orm
        .select()
        .from(accountOwner)
        .where(eq(accountOwner.accountId, accountId))
        .orderBy(asc(accountOwner.createdAt), asc(accountOwner.personId))
        .all() as AccountOwnerRow[];
    },

    update: (row) => {
      check();
      const changed = orm
        .update(account)
        .set({
          name: row.name,
          isPrivate: row.isPrivate,
          institutionId: row.institutionId,
          openedOn: row.openedOn,
          closedOn: row.closedOn,
          isSavings: row.isSavings,
          lowBalanceThresholdCents: row.lowBalanceThresholdCents,
          creditLimitCents: row.creditLimitCents,
          updatedAt: row.updatedAt,
        })
        .where(and(eq(account.id, row.id), isNull(account.deletedAt)))
        .run().changes;
      if (changed !== 1) throw new Error(`Account ${row.id} not found`);
    },

    replaceOwners: (accountId, owners) => {
      check();
      orm.delete(accountOwner).where(eq(accountOwner.accountId, accountId)).run();
      if (owners.length > 0)
        orm
          .insert(accountOwner)
          .values([...owners])
          .run();
    },

    hasSplitForOthers: (accountId, ownerId) => {
      check();
      return (
        orm
          .select({ id: split.id })
          .from(split)
          .innerJoin(transaction, eq(split.transactionId, transaction.id))
          .where(
            and(
              eq(transaction.accountId, accountId),
              isNull(transaction.deletedAt),
              ne(split.beneficiary, ownerId),
            ),
          )
          .limit(1)
          .get() !== undefined
      );
    },

    scopedReferences: (accountId) => {
      check();
      // Live transactions only; a soft-deleted scoped row still counts while one uses it.
      const live = and(eq(transaction.accountId, accountId), isNull(transaction.deletedAt));
      const payees = orm
        .selectDistinct({ id: payee.id, name: payee.name })
        .from(transaction)
        .innerJoin(payee, eq(payee.id, transaction.payeeId))
        .where(and(live, isNotNull(payee.scopePersonId)))
        .orderBy(asc(payee.name), asc(payee.id))
        .all();
      const tags = orm
        .selectDistinct({ id: tag.id, name: tag.name })
        .from(splitTag)
        .innerJoin(split, eq(split.id, splitTag.splitId))
        .innerJoin(transaction, eq(transaction.id, split.transactionId))
        .innerJoin(tag, eq(tag.id, splitTag.tagId))
        .where(and(live, isNotNull(tag.scopePersonId)))
        .orderBy(asc(tag.name), asc(tag.id))
        .all();
      const activities = orm
        .selectDistinct({ id: activity.id, name: activity.name })
        .from(split)
        .innerJoin(transaction, eq(transaction.id, split.transactionId))
        .innerJoin(activity, eq(activity.id, split.activityId))
        .where(and(live, isNotNull(activity.scopePersonId)))
        .orderBy(asc(activity.name), asc(activity.id))
        .all();
      return { payees, tags, activities };
    },

    ownedBy: (personId) => {
      check();
      return orm
        .select({ ...accountColumns, deletedAt: account.deletedAt })
        .from(account)
        .where(
          inArray(
            account.id,
            orm
              .select({ id: accountOwner.accountId })
              .from(accountOwner)
              .where(eq(accountOwner.personId, personId)),
          ),
        )
        .orderBy(asc(account.createdAt), asc(account.id))
        .all()
        .map(
          ({ deletedAt, ...row }): OwnedAccount => ({
            row: row as AccountRow,
            deleted: deletedAt !== null,
          }),
        );
    },

    deleteRows: (accountId) => {
      check();
      orm.delete(accountOwner).where(eq(accountOwner.accountId, accountId)).run();
      orm.delete(account).where(eq(account.id, accountId)).run();
    },
  };
}

/**
 * Renders SQLite's 0/1 `propertyIdHidden` flag: a hidden link keeps `propertyIdHidden: true`
 * (the `redact` idiom — SQL knows the truth, `redact` renders the absence); a visible one reads
 * the plain `SplitRow`, so existing responses keep their exact bytes. The memory repo agrees.
 */
function renderFlag(row: SplitRow & { propertyIdHidden?: unknown }): SplitRow {
  if (Number(row.propertyIdHidden) !== 1) {
    const { propertyIdHidden: _hidden, ...plain } = row;
    return plain as SplitRow;
  }
  return { ...row, propertyIdHidden: true };
}

/**
 * Attaches each transaction's splits, in chunks: SQLite caps the number of bound parameters.
 * With a `viewer`, each split also reads `propertyIdHidden: true` when its `propertyId` names a
 * property the viewer may not see (AD-22) — `redact` drops the key on the way out. Without one
 * (`findStored`, `hidingsBy`: the stored truth for audit rows and repairs) the splits stay plain.
 */
function withSplits<T extends { readonly id: string }>(
  orm: Orm,
  rows: T[],
  viewer?: Viewer,
): (T & { readonly splits: SplitRow[] })[] {
  if (rows.length === 0) return [];
  const columns =
    viewer === undefined
      ? splitColumns
      : { ...splitColumns, propertyIdHidden: splitPropertyHidden(viewer) };
  const splits = new Map<string, SplitRow[]>();
  for (let i = 0; i < rows.length; i += 500) {
    const ids = rows.slice(i, i + 500).map((row) => row.id);
    const found = orm
      .select(columns)
      .from(split)
      .where(inArray(split.transactionId, ids))
      .orderBy(asc(split.id))
      .all() as (SplitRow & { propertyIdHidden?: unknown })[];
    for (const raw of found) {
      const s = viewer === undefined ? (raw as SplitRow) : renderFlag(raw);
      const list = splits.get(s.transactionId) ?? [];
      list.push(s);
      splits.set(s.transactionId, list);
    }
  }
  return rows.map((row) => ({ ...row, splits: splits.get(row.id) ?? [] }));
}

/** SQLite hands the hidden flag back as 0 or 1. */
function toView(row: { nameHidden: unknown; [key: string]: unknown }): VisibleTransaction {
  return { ...row, nameHidden: Number(row.nameHidden) === 1 } as unknown as VisibleTransaction;
}

/** The FTS5 columns whose text any viewer may match; the `*_scoped` ones belong to one person. */
const PUBLIC_FTS_COLUMNS = "{description notes memo payee tags}";

/**
 * The `q` condition (AD-4): never a row whose name is hidden from the viewer, whatever the field
 * (the index holds no visibility, so this is decided here, on the projection). Otherwise a row
 * matches by amount magnitude, or when every term matches the public columns, or every column
 * when no payee or tag on the row is another person's (so a scoped name cannot be probed). Terms
 * are quoted tokens (`parseSearch`), so no input is an FTS syntax error. The index only filters:
 * the sort stays on `posted_on`, `id`.
 */
function searchCondition(viewer: Viewer, projection: TxnProjection, q: string): SQL | undefined {
  const search = parseSearch(q);
  if (search === undefined) return undefined;
  const parts: SQL[] = [];
  if (search.terms.length > 0) {
    const terms = search.terms.map((tokens) => `"${tokens.join(" ")}"*`).join(" ");
    const inIndex = (match: string) =>
      sql`${transaction.searchId} IN (SELECT rowid FROM txn_fts WHERE txn_fts MATCH ${match})`;
    const payeeScope = visibleScope(payee.scopePersonId, viewer);
    const tagScope = visibleScope(tag.scopePersonId, viewer);
    const noForeign =
      payeeScope === undefined || tagScope === undefined
        ? sql`1`
        : sql`(NOT EXISTS (SELECT 1 FROM ${payee} WHERE ${payee.id} = ${transaction.payeeId} AND NOT ${payeeScope})
            AND NOT EXISTS (SELECT 1 FROM ${split} INNER JOIN ${splitTag} ON ${splitTag.splitId} = ${split.id} INNER JOIN ${tag} ON ${tag.id} = ${splitTag.tagId}
              WHERE ${split.transactionId} = ${transaction.id} AND ${tag.deletedAt} IS NULL AND NOT ${tagScope}))`;
    parts.push(inIndex(`${PUBLIC_FTS_COLUMNS} : (${terms})`));
    parts.push(sql`(${inIndex(`(${terms})`)} AND ${noForeign})`);
  }
  if (search.magnitude !== undefined) {
    parts.push(
      sql`abs(${transaction.amountCents}) BETWEEN ${search.magnitude.minCents} AND ${search.magnitude.maxCents}`,
    );
  }
  return sql`(${projection.hidden} = 0 AND (${sql.join(parts, sql` OR `)}))`;
}

/**
 * The conditions a `TransactionFilter` adds to the viewer's projection. Payee and hidden are
 * decided on the projection (`payeeId`, `hidden`), so another person's scoped payee or a name
 * hidden from the viewer cannot be probed; a tag is matched only through the viewer's tag scope.
 */
function filterConditions(
  viewer: Viewer,
  projection: TxnProjection,
  f: TransactionFilter,
): (SQL | undefined)[] {
  const hasSplit = (extra: SQL) =>
    sql`EXISTS (SELECT 1 FROM ${split} WHERE ${split.transactionId} = ${transaction.id} AND ${extra})`;
  const tagScope = visibleScope(tag.scopePersonId, viewer);
  return [
    f.accountId === undefined ? undefined : eq(transaction.accountId, f.accountId),
    f.from === undefined ? undefined : gte(transaction.postedOn, f.from),
    f.to === undefined ? undefined : lte(transaction.postedOn, f.to),
    f.categoryId === undefined ? undefined : hasSplit(sql`${split.categoryId} = ${f.categoryId}`),
    f.tagId === undefined
      ? undefined
      : hasSplit(
          sql`EXISTS (SELECT 1 FROM ${splitTag} INNER JOIN ${tag} ON ${tag.id} = ${splitTag.tagId} WHERE ${splitTag.splitId} = ${split.id} AND ${tag.id} = ${f.tagId} AND ${tag.deletedAt} IS NULL${tagScope === undefined ? sql`` : sql` AND ${tagScope}`})`,
        ),
    f.payeeId === undefined
      ? undefined
      : and(eq(transaction.payeeId, f.payeeId), sql`${projection.payeeId} = ${f.payeeId}`),
    f.minCents === undefined ? undefined : sql`abs(${transaction.amountCents}) >= ${f.minCents}`,
    f.maxCents === undefined ? undefined : sql`abs(${transaction.amountCents}) <= ${f.maxCents}`,
    f.type === "in" ? sql`${transaction.amountCents} > 0` : undefined,
    f.type === "out" ? sql`${transaction.amountCents} < 0` : undefined,
    f.uncategorised === true ? hasSplit(sql`${split.categoryId} IS NULL`) : undefined,
    f.transfers === true ? isNotNull(transaction.transferGroupId) : undefined,
    f.hidden === true ? sql`${projection.hidden} = 1` : undefined,
    f.q === undefined ? undefined : searchCondition(viewer, projection, f.q),
  ];
}

/**
 * Money in, money out and kept over the splits `viewer` may see posted in `range`, each split
 * classed once by `flowKindSql` (AD-23) and summed in SQL.
 */
function cashFlowTotals(
  orm: Orm,
  viewer: Viewer,
  today: string,
  range: DayRange,
  scope?: CashFlowScope,
): CashFlowTotals {
  const projection = visibleTxn(viewer, today);
  const kind = flowKindSql(viewer);
  const flows = orm
    .select({
      kind: sql<string>`${kind}`.as("flow_kind"),
      amount: sql<number>`${split.amountCents}`.as("flow_amount"),
      beneficiary: sql<string>`${split.beneficiary}`.as("flow_beneficiary"),
      isPublic:
        sql<number>`(${transaction.accountId} IN (SELECT ${account.id} FROM ${account} WHERE ${account.isPrivate} = 0))`.as(
          "flow_public",
        ),
    })
    .from(split)
    .innerJoin(transaction, eq(transaction.id, split.transactionId))
    .where(
      and(
        projection.where,
        gte(transaction.postedOn, range.from),
        lte(transaction.postedOn, range.to),
      ),
    )
    .as("flows");
  const sharedOutCents = sql<number>`coalesce(-sum(CASE WHEN ${flows.kind} = 'expense' AND ${flows.beneficiary} = 'shared' AND ${flows.isPublic} = 1 THEN ${flows.amount} ELSE 0 END), 0)`;
  const inCents = sql<number>`coalesce(sum(CASE WHEN ${flows.kind} = 'income' THEN ${flows.amount} ELSE 0 END), 0)`;
  const outCents = sql<number>`coalesce(-sum(CASE WHEN ${flows.kind} = 'expense' THEN ${flows.amount} ELSE 0 END), 0)`;
  const row = orm.select({ inCents, outCents, sharedOutCents }).from(flows).get();
  const moneyInCents = Number(row?.inCents ?? 0) || 0;
  // `My share`: the shared-beneficiary part of money out is replaced by the viewer's share.
  const moneyOutCents =
    Number(row?.outCents ?? 0) -
      (scope === undefined ? 0 : Number(row?.sharedOutCents ?? 0) - scope.mineShareCents) || 0;
  return { moneyInCents, moneyOutCents, keptCents: moneyInCents - moneyOutCents || 0 };
}

/**
 * The shared total and per-person contributions over `range` from public accounts only, so they
 * do not depend on `viewer` beyond requiring one (AD-7): a private counterpart is classed hidden
 * (`flowKindSql` with `publicOnly`) and no private account's row is read. Sums in SQL.
 */
function sharedFigures(orm: Orm, viewer: Viewer, today: string, range: DayRange): SharedFigures {
  const projection = visibleTxn(viewer, today);
  const kind = flowKindSql(viewer, { publicOnly: true });
  const owners = sql`(SELECT count(*) FROM ${accountOwner} WHERE ${accountOwner.accountId} = ${transaction.accountId})`;
  const soleOwner = sql`(SELECT ${accountOwner.personId} FROM ${accountOwner} WHERE ${accountOwner.accountId} = ${transaction.accountId} ORDER BY ${accountOwner.personId} LIMIT 1)`;
  const cpOwners = flowCounterpartOwnerCountSql();
  const flows = orm
    .select({
      kind: sql<string>`${kind}`.as("flow_kind"),
      amount: sql<number>`${split.amountCents}`.as("flow_amount"),
      beneficiary: sql<string>`${split.beneficiary}`.as("flow_beneficiary"),
      payer: sql<string | null>`(CASE
        WHEN ${owners} >= 2 AND ${split.amountCents} > 0 AND ${cpOwners} < 2
          THEN ${transaction.performedBy}
        WHEN ${kind} = 'expense' AND ${split.beneficiary} = 'shared' AND ${owners} = 1
          THEN coalesce(${transaction.performedBy}, ${soleOwner})
        END)`.as("flow_payer"),
      contribution: sql<number>`(CASE
        WHEN ${owners} >= 2 AND ${split.amountCents} > 0 AND ${cpOwners} < 2
          THEN ${split.amountCents}
        WHEN ${kind} = 'expense' AND ${split.beneficiary} = 'shared' AND ${owners} = 1
          THEN -${split.amountCents}
        ELSE 0 END)`.as("flow_contribution"),
    })
    .from(split)
    .innerJoin(transaction, eq(transaction.id, split.transactionId))
    .where(
      and(
        projection.where,
        sql`${transaction.accountId} IN (SELECT ${account.id} FROM ${account} WHERE ${account.isPrivate} = 0)`,
        gte(transaction.postedOn, range.from),
        lte(transaction.postedOn, range.to),
      ),
    )
    .as("flows");
  const total = orm
    .select({
      cents: sql<number>`coalesce(-sum(CASE WHEN ${flows.kind} = 'expense' AND ${flows.beneficiary} = 'shared' THEN ${flows.amount} ELSE 0 END), 0)`,
    })
    .from(flows)
    .get();
  const rows = orm
    .select({ personId: flows.payer, cents: sql<number>`sum(${flows.contribution})` })
    .from(flows)
    .where(sql`${flows.payer} IS NOT NULL`)
    .groupBy(sql`${flows.payer}`)
    .orderBy(sql`${flows.payer}`)
    .all();
  return {
    sharedExpenseCents: Number(total?.cents ?? 0) || 0,
    contributions: rows
      .map((r) => ({ personId: r.personId as string, cents: Number(r.cents) || 0 }))
      .filter((r) => r.cents !== 0),
  };
}

/**
 * What the household spent on categorised shared expenses over `range`: the splits classed
 * `expense` by `flowKindSql` (AD-23, `publicOnly` — a counterpart in a private account is hidden
 * for both partners) whose own `categoryId` is set and whose beneficiary is `shared`, on accounts
 * that are live and not private — the shared-budget shape of the `suggested-limit` read
 * (AD-7/AD-22). The category gate is the split's, not the header's: an uncategorised split, a
 * personal-beneficiary split, a transfer, a saving and an investment never count. Sums in SQL.
 */
function sharedCategorisedSpend(orm: Orm, viewer: Viewer, today: string, range: DayRange): number {
  const projection = visibleTxn(viewer, today);
  const kind = flowKindSql(viewer, { publicOnly: true });
  const row = orm
    .select({
      cents: sql<number>`coalesce(-sum(CASE WHEN ${kind} = 'expense' THEN ${split.amountCents} ELSE 0 END), 0)`,
    })
    .from(split)
    .innerJoin(transaction, eq(transaction.id, split.transactionId))
    .where(
      and(
        projection.where,
        sql`${transaction.accountId} IN (SELECT ${account.id} FROM ${account} WHERE ${account.isPrivate} = 0)`,
        gte(transaction.postedOn, range.from),
        lte(transaction.postedOn, range.to),
        isNotNull(split.categoryId),
        eq(split.beneficiary, "shared"),
      ),
    )
    .get();
  return Number(row?.cents ?? 0) || 0;
}

/**
 * The non-zero `income` and `expense` splits `viewer` may see posted in `range`, classed by `flowKindSql`
 * (AD-23) and summed in SQL per kind, category and projected payee. The payee is `visibleTxn`'s
 * `payeeId`/`payeeName`, never the raw `payee_id`, so a hidden name or another person's scoped
 * payee falls into the null payee. `category` and `category_group` are joined directly, so a
 * soft-deleted category keeps its name.
 */
function flowBreakdown(
  orm: Orm,
  viewer: Viewer,
  today: string,
  range: DayRange,
): FlowBreakdownRow[] {
  const projection = visibleTxn(viewer, today);
  const kind = flowKindSql(viewer);
  const flows = orm
    .select({
      kind: sql<string>`${kind}`.as("flow_kind"),
      amount: sql<number>`${split.amountCents}`.as("flow_amount"),
      categoryId: sql<string | null>`${split.categoryId}`.as("flow_category_id"),
      payeeId: sql<string | null>`${projection.payeeId}`.as("flow_payee_id"),
      payeeName: sql<string | null>`${projection.payeeName}`.as("flow_payee_name"),
      logoAttachmentId: sql<string | null>`${projection.logoAttachmentId}`.as(
        "flow_logo_attachment_id",
      ),
    })
    .from(split)
    .innerJoin(transaction, eq(transaction.id, split.transactionId))
    .where(
      and(
        projection.where,
        gte(transaction.postedOn, range.from),
        lte(transaction.postedOn, range.to),
      ),
    )
    .as("flows");
  const rows = orm
    .select({
      kind: flows.kind,
      groupId: categoryGroup.id,
      groupName: categoryGroup.name,
      categoryId: flows.categoryId,
      categoryName: category.name,
      payeeId: flows.payeeId,
      payeeName: sql<string | null>`max(${flows.payeeName})`,
      logoAttachmentId: sql<string | null>`max(${flows.logoAttachmentId})`,
      cents: sql<number>`(CASE ${flows.kind} WHEN 'income' THEN sum(${flows.amount}) ELSE -sum(${flows.amount}) END)`,
    })
    .from(flows)
    .leftJoin(category, eq(category.id, flows.categoryId))
    .leftJoin(categoryGroup, eq(categoryGroup.id, category.groupId))
    .where(sql`${flows.kind} IN ('income', 'expense') AND ${flows.amount} <> 0`)
    .groupBy(sql`${flows.kind}`, sql`${flows.categoryId}`, sql`${flows.payeeId}`)
    .orderBy(sql`${flows.kind}`, sql`${flows.categoryId}`, sql`${flows.payeeId}`)
    .all();
  return rows.map((r) => ({
    kind: r.kind as "income" | "expense",
    groupId: r.groupId ?? null,
    groupName: r.groupName ?? null,
    categoryId: r.categoryId ?? null,
    categoryName: r.categoryName ?? null,
    payeeId: r.payeeId ?? null,
    payeeName: r.payeeName ?? null,
    logoAttachmentId: r.logoAttachmentId ?? null,
    cents: Number(r.cents) || 0,
  }));
}

/**
 * Every split linked to property `propertyId` on a transaction `viewer` may see, summed in SQL
 * per posting month, account, `flowKindSql` class (AD-23) and category, ordered by month,
 * account, kind then category (nulls first). `liveVisibleTxn` does the scoping — no name is
 * projected, so no `today` is needed; `category` is joined directly, so a soft-deleted category
 * keeps its name. `cents` is the raw signed sum (story 14.8).
 */
function propertyMonths(orm: Orm, viewer: Viewer, propertyId: string): PropertyMonthRow[] {
  const flows = orm
    .select({
      month: sql<string>`substr(${transaction.postedOn}, 1, 7)`.as("pm_month"),
      accountId: sql<string>`${transaction.accountId}`.as("pm_account_id"),
      kind: sql<string>`${flowKindSql(viewer)}`.as("pm_flow_kind"),
      categoryId: sql<string | null>`${split.categoryId}`.as("pm_category_id"),
      amount: sql<number>`${split.amountCents}`.as("pm_amount"),
    })
    .from(split)
    .innerJoin(transaction, eq(transaction.id, split.transactionId))
    .where(and(liveVisibleTxn(viewer), eq(split.propertyId, propertyId)))
    .as("property_flows");
  const rows = orm
    .select({
      month: flows.month,
      accountId: flows.accountId,
      kind: flows.kind,
      categoryId: flows.categoryId,
      categoryName: category.name,
      cents: sql<number>`sum(${flows.amount})`,
    })
    .from(flows)
    .leftJoin(category, eq(category.id, flows.categoryId))
    .groupBy(
      sql`${flows.month}`,
      sql`${flows.accountId}`,
      sql`${flows.kind}`,
      sql`${flows.categoryId}`,
    )
    // Drop groups whose splits cancel to zero cents (a fee and its refund): `figures.ts`
    // opens its window from these rows, and a zero-cent group would open a phantom month.
    // `flowBreakdown` filters zero-cent rows instead, and keeps a zero-sum group as a row.
    .having(sql`sum(${flows.amount}) <> 0`)
    .orderBy(
      sql`${flows.month}`,
      sql`${flows.accountId}`,
      sql`${flows.kind}`,
      sql`${flows.categoryId}`,
    )
    .all();
  return rows.map((r) => ({
    month: r.month,
    accountId: r.accountId,
    flowKind: r.kind as PropertyMonthRow["flowKind"],
    categoryId: r.categoryId ?? null,
    categoryName: r.categoryName ?? null,
    cents: Number(r.cents) || 0,
  }));
}

/**
 * Top five qualifying merchant leaks in `range`: merchants with at least 4 visible expense
 * transactions and a median transaction expense amount <= $25. Grouped at the transaction
 * level so multi-split transactions count as single visits. Sorted by total spend descending,
 * then payee name ascending, then payee id.
 */
function merchantLeaks(
  orm: Orm,
  viewer: Viewer,
  today: string,
  range: DayRange,
): LeakMerchantRow[] {
  const projection = visibleTxn(viewer, today);
  const kind = flowKindSql(viewer);

  const txnSpends = orm
    .select({
      transactionId: transaction.id,
      payeeId: sql<string>`${projection.payeeId}`.as("payee_id"),
      payeeName: sql<string>`${projection.payeeName}`.as("payee_name"),
      spendCents: sql<number>`-sum(${split.amountCents})`.as("spend_cents"),
    })
    .from(split)
    .innerJoin(transaction, eq(transaction.id, split.transactionId))
    .where(
      and(
        projection.where,
        gte(transaction.postedOn, range.from),
        lte(transaction.postedOn, range.to),
        sql`${projection.payeeId} IS NOT NULL`,
        sql`${kind} = 'expense'`,
        sql`${split.amountCents} < 0`,
      ),
    )
    .groupBy(transaction.id, sql`${projection.payeeId}`, sql`${projection.payeeName}`)
    .having(sql`-sum(${split.amountCents}) > 0`)
    .as("txn_spends");

  const ranked = orm
    .select({
      payeeId: txnSpends.payeeId,
      payeeName: txnSpends.payeeName,
      spendCents: txnSpends.spendCents,
      rn: sql<number>`row_number() over (partition by ${txnSpends.payeeId} order by ${txnSpends.spendCents}, ${txnSpends.transactionId})`.as(
        "rn",
      ),
      cnt: sql<number>`count(*) over (partition by ${txnSpends.payeeId})`.as("cnt"),
      totalCents:
        sql<number>`sum(${txnSpends.spendCents}) over (partition by ${txnSpends.payeeId})`.as(
          "total_cents",
        ),
    })
    .from(txnSpends)
    .as("ranked");

  const rows = orm
    .select({
      payeeId: ranked.payeeId,
      payeeName: ranked.payeeName,
      count: ranked.cnt,
      totalCents: ranked.totalCents,
      medianCents: sql<number>`CAST(round(avg(${ranked.spendCents})) AS INTEGER)`,
    })
    .from(ranked)
    .where(
      sql`${ranked.cnt} >= 4 AND ${ranked.rn} IN ((${ranked.cnt} + 1) / 2, (${ranked.cnt} + 2) / 2)`,
    )
    .groupBy(
      sql`${ranked.payeeId}`,
      sql`${ranked.payeeName}`,
      sql`${ranked.cnt}`,
      sql`${ranked.totalCents}`,
    )
    .having(sql`avg(${ranked.spendCents}) <= 2500`)
    .orderBy(
      sql`${ranked.totalCents} DESC`,
      sql`${ranked.payeeName} ASC`,
      sql`${ranked.payeeId} ASC`,
    )
    .limit(5)
    .all();

  return rows.map((r) => ({
    payeeId: r.payeeId,
    payeeName: r.payeeName,
    count: Number(r.count),
    totalCents: Number(r.totalCents),
    medianCents: Number(r.medianCents),
  }));
}

/**
 * The `flowKind` (AD-23) of every split of the live transactions `viewer` may see, by split id,
 * straight from `flowKindSql`. For the parity test that holds the SQL expression to the `domain`
 * function; no use case reads it. Throws without a viewer.
 */
export function splitFlowKinds(
  db: Db,
  viewer: Viewer,
  today: string,
  options: FlowKindOptions = {},
): Record<string, string> {
  const orm = drizzle({ client: db });
  const projection = visibleTxn(viewer, today);
  const rows = orm
    .select({ id: split.id, kind: sql<string>`${flowKindSql(viewer, options)}` })
    .from(split)
    .innerJoin(transaction, eq(transaction.id, split.transactionId))
    .where(projection.where)
    .all();
  return Object.fromEntries(rows.map((r) => [r.id, r.kind]));
}

/** Rows strictly after (`older`) or before (newer than) a cursor in list order. */
function pastCursor(cursor: TransactionCursor, direction: "after" | "before"): SQL {
  const op = direction === "after" ? sql`<` : sql`>`;
  return sql`(${transaction.postedOn}, ${transaction.id}) ${op} (${cursor.postedOn}, ${cursor.id})`;
}

/** The `transaction` and `split` repository. */
export function createTransactionRepo(orm: Orm, check: () => void): TransactionRepo {
  return {
    insert: (row: TransactionRow, splits: readonly SplitRow[]) => {
      check();
      orm.insert(transaction).values(row).run();
      if (splits.length > 0) {
        orm
          .insert(split)
          .values(splits.map((s) => ({ ...s })))
          .run();
      }
    },

    findVisible: (viewer, id, today) => {
      const projection = visibleTxn(viewer, today);
      check();
      const row = orm
        .select(viewColumns(projection))
        .from(transaction)
        .where(and(eq(transaction.id, id), projection.where))
        .get();
      return row === undefined ? undefined : withSplits(orm, [toView(row)], viewer)[0];
    },

    findStored: (viewer, id) => {
      const visible = liveVisibleTxn(viewer);
      check();
      const row = orm
        .select(transactionColumns)
        .from(transaction)
        .where(and(eq(transaction.id, id), visible))
        .get() as TransactionRow | undefined;
      return row === undefined ? undefined : withSplits(orm, [row])[0];
    },

    update: (viewer, change) => {
      const visible = liveVisibleTxn(viewer);
      check();
      return (
        orm
          .update(transaction)
          .set({
            postedOn: change.postedOn,
            amountCents: change.amountCents,
            ...(change.descriptionRaw === undefined
              ? {}
              : { descriptionRaw: change.descriptionRaw }),
            notes: change.notes,
            updatedAt: change.updatedAt,
          })
          .where(and(eq(transaction.id, change.id), visible))
          .run().changes === 1
      );
    },

    updateSplitAmount: (splitId, amountCents, at) => {
      check();
      return (
        orm.update(split).set({ amountCents, updatedAt: at }).where(eq(split.id, splitId)).run()
          .changes === 1
      );
    },

    replaceSplits: (transactionId, splits) => {
      check();
      for (const s of splits) {
        if (s.transactionId !== transactionId) {
          throw new Error(`Split ${s.id} belongs to another transaction`);
        }
      }
      const keep = new Set<string>(splits.map((s) => s.id));
      const existing = orm
        .select({ id: split.id })
        .from(split)
        .where(eq(split.transactionId, transactionId))
        .all()
        .map((r) => r.id);
      const gone = existing.filter((id) => !keep.has(id));
      if (gone.length > 0) {
        orm.delete(splitTag).where(inArray(splitTag.splitId, gone)).run();
        orm.delete(split).where(inArray(split.id, gone)).run();
      }
      const present = new Set(existing);
      for (const { id, createdAt: _c, ...rest } of splits) {
        if (present.has(id)) orm.update(split).set(rest).where(eq(split.id, id)).run();
      }
      const fresh = splits.filter((s) => !present.has(s.id));
      if (fresh.length > 0)
        orm
          .insert(split)
          .values(fresh.map((s) => ({ ...s })))
          .run();
    },

    updateSplit: (row) => {
      check();
      const { id, createdAt: _c, transactionId: _t, ...rest } = row;
      return orm.update(split).set(rest).where(eq(split.id, id)).run().changes === 1;
    },

    setNeedsReview: (id, value, at) => {
      check();
      return (
        orm
          .update(transaction)
          .set({ needsReview: value, updatedAt: at })
          .where(and(eq(transaction.id, id), ne(transaction.needsReview, value)))
          .run().changes === 1
      );
    },

    setNameHidden: (viewer, id, by, until, at) => {
      const visible = liveVisibleTxn(viewer);
      check();
      return (
        orm
          .update(transaction)
          .set({ nameHiddenBy: by, nameHiddenUntil: until, updatedAt: at })
          .where(and(eq(transaction.id, id), visible))
          .run().changes === 1
      );
    },

    setTransferGroup: (ids, groupId, at) => {
      check();
      let changed = 0;
      for (let i = 0; i < ids.length; i += 500) {
        changed += orm
          .update(transaction)
          .set({ transferGroupId: groupId, updatedAt: at })
          .where(inArray(transaction.id, ids.slice(i, i + 500) as string[]))
          .run().changes;
      }
      return changed;
    },

    softDelete: (viewer, id, at) => {
      const visible = liveVisibleTxn(viewer);
      check();
      return (
        orm
          .update(transaction)
          .set({ deletedAt: at, updatedAt: at })
          .where(and(eq(transaction.id, id), visible))
          .run().changes === 1
      );
    },

    tombstoneTransactionKeys: (ids) => {
      check();
      for (let i = 0; i < ids.length; i += 400) {
        orm
          .update(transaction)
          .set({
            fingerprint: sql`'undone:' || ${transaction.id} || ':' || ${transaction.fingerprint}`,
            externalId: sql`case when ${transaction.externalId} is null then null else 'undone:' || ${transaction.id} || ':' || ${transaction.externalId} end`,
          })
          .where(inArray(transaction.id, ids.slice(i, i + 400)))
          .run();
      }
    },

    hasLiveBefore: (accountId, date, exceptImportId) => {
      check();
      return (
        orm
          .select({ id: transaction.id })
          .from(transaction)
          .where(
            and(
              eq(transaction.accountId, accountId),
              isNull(transaction.deletedAt),
              lt(transaction.postedOn, date),
              or(isNull(transaction.importId), ne(transaction.importId, exceptImportId)),
            ),
          )
          .limit(1)
          .get() !== undefined
      );
    },

    latestPostedOn: (viewer, accountId) => {
      const visible = liveVisibleTxn(viewer);
      check();
      const row = orm
        .select({ postedOn: transaction.postedOn })
        .from(transaction)
        .where(and(eq(transaction.accountId, accountId), visible))
        .orderBy(desc(transaction.postedOn))
        .limit(1)
        .get();
      return row?.postedOn;
    },

    listManualAfter: (viewer, accountId, day, limit) => {
      const visible = liveVisibleTxn(viewer);
      check();
      const after = and(
        eq(transaction.accountId, accountId),
        gt(transaction.postedOn, day),
        visible,
      );
      const manual = and(isNull(transaction.importId), isNull(transaction.externalId));
      const rows = orm
        .select({ id: transaction.id, postedOn: transaction.postedOn })
        .from(transaction)
        .where(and(after, manual))
        .orderBy(asc(transaction.postedOn), asc(transaction.id))
        .limit(limit)
        .all();
      const imported = orm
        .select({ n: count() })
        .from(transaction)
        .where(and(after, or(isNotNull(transaction.importId), isNotNull(transaction.externalId))))
        .get();
      return { manual: rows, importedCount: imported?.n ?? 0 };
    },

    listVisible: (viewer, today) => {
      const projection = visibleTxn(viewer, today);
      check();
      const rows = orm
        .select(viewColumns(projection))
        .from(transaction)
        .where(projection.where)
        .orderBy(desc(transaction.postedOn), desc(transaction.id))
        .all();
      return withSplits(orm, rows.map(toView), viewer);
    },

    listPage: (viewer, today, filter, at, limit) => {
      const projection = visibleTxn(viewer, today);
      const narrowed = filterConditions(viewer, projection, filter);
      check();
      const position =
        "after" in at
          ? pastCursor(at.after, "after")
          : "before" in at
            ? pastCursor(at.before, "before")
            : undefined;
      const newerFirst = !("before" in at);
      const rows = orm
        .select(viewColumns(projection))
        .from(transaction)
        .where(and(projection.where, ...narrowed, position))
        .orderBy(
          ...(newerFirst
            ? [desc(transaction.postedOn), desc(transaction.id)]
            : [asc(transaction.postedOn), asc(transaction.id)]),
        )
        .limit(limit)
        .offset("offset" in at ? at.offset : 0)
        .all();
      if (!newerFirst) rows.reverse();
      return withSplits(orm, rows.map(toView), viewer);
    },

    summarise: (viewer, today, filter) => {
      const projection = visibleTxn(viewer, today);
      const narrowed = filterConditions(viewer, projection, filter);
      check();
      const row = orm
        .select({
          count: count(),
          inCents: sql<number>`coalesce(sum(CASE WHEN ${transaction.amountCents} > 0 THEN ${transaction.amountCents} ELSE 0 END), 0)`,
          outCents: sql<number>`coalesce(sum(CASE WHEN ${transaction.amountCents} < 0 THEN -${transaction.amountCents} ELSE 0 END), 0)`,
        })
        .from(transaction)
        .where(and(projection.where, ...narrowed))
        .get();
      return {
        count: Number(row?.count ?? 0),
        inCents: Number(row?.inCents ?? 0),
        outCents: Number(row?.outCents ?? 0),
      };
    },

    cashFlowTotals: (viewer, today, range, scope) => {
      requireViewer(viewer, "cashFlowTotals");
      check();
      return cashFlowTotals(orm, viewer, today, range, scope);
    },

    flowBreakdown: (viewer, today, range) => {
      requireViewer(viewer, "flowBreakdown");
      check();
      return flowBreakdown(orm, viewer, today, range);
    },

    propertyMonths: (viewer, propertyId) => {
      requireViewer(viewer, "propertyMonths");
      check();
      return propertyMonths(orm, viewer, propertyId);
    },

    merchantLeaks: (viewer, today, range) => {
      requireViewer(viewer, "merchantLeaks");
      check();
      return merchantLeaks(orm, viewer, today, range);
    },

    sharedFigures: (viewer, today, range) => {
      requireViewer(viewer, "sharedFigures");
      check();
      return sharedFigures(orm, viewer, today, range);
    },

    sharedCategorisedSpendCents: (viewer, today, range) => {
      requireViewer(viewer, "sharedCategorisedSpendCents");
      check();
      return sharedCategorisedSpend(orm, viewer, today, range);
    },

    sumSplitCents: (viewer, accountIds, categoryIds, range) => {
      requireViewer(viewer, "sumSplitCents");
      check();
      if (accountIds.length === 0 || categoryIds.length === 0) return 0;
      let total = 0;
      for (let i = 0; i < accountIds.length; i += 400) {
        for (let j = 0; j < categoryIds.length; j += 400) {
          const row = orm
            .select({ total: sql<number>`coalesce(sum(${split.amountCents}), 0)` })
            .from(split)
            .innerJoin(transaction, eq(transaction.id, split.transactionId))
            .where(
              and(
                liveVisibleTxn(viewer),
                inArray(transaction.accountId, accountIds.slice(i, i + 400) as string[]),
                inArray(split.categoryId, categoryIds.slice(j, j + 400) as string[]),
                gte(transaction.postedOn, range.from),
                lte(transaction.postedOn, range.to),
              ),
            )
            .get();
          total += Number(row?.total ?? 0);
        }
      }
      return total;
    },

    countBefore: (viewer, today, filter, cursor) => {
      const projection = visibleTxn(viewer, today);
      const narrowed = filterConditions(viewer, projection, filter);
      check();
      const row = orm
        .select({ n: count() })
        .from(transaction)
        .where(and(projection.where, ...narrowed, pastCursor(cursor, "before")))
        .get();
      return Number(row?.n ?? 0);
    },

    dayNets: (viewer, today, filter, days) => {
      const projection = visibleTxn(viewer, today);
      const narrowed = filterConditions(viewer, projection, filter);
      check();
      const nets: Record<string, number> = {};
      for (let i = 0; i < days.length; i += 400) {
        const rows = orm
          .select({
            day: transaction.postedOn,
            net: sql<number>`sum(${transaction.amountCents})`,
          })
          .from(transaction)
          .where(
            and(
              projection.where,
              ...narrowed,
              inArray(transaction.postedOn, days.slice(i, i + 400) as string[]),
            ),
          )
          .groupBy(transaction.postedOn)
          .all();
        for (const r of rows) nets[r.day] = Number(r.net);
      }
      return nets;
    },

    hidingsBy: (personId) => {
      check();
      const rows = orm
        .select(transactionColumns)
        .from(transaction)
        .where(eq(transaction.nameHiddenBy, personId))
        .orderBy(asc(transaction.id))
        .all() as TransactionRow[];
      return withSplits(orm, rows);
    },

    clearNameHidden: (ids, at) => {
      check();
      let changed = 0;
      for (let i = 0; i < ids.length; i += 500) {
        changed += orm
          .update(transaction)
          .set({ nameHiddenBy: null, nameHiddenUntil: null, updatedAt: at })
          .where(inArray(transaction.id, ids.slice(i, i + 500) as string[]))
          .run().changes;
      }
      return changed;
    },

    clearScopedPayees: (personId) => {
      check();
      return orm
        .update(transaction)
        .set({ payeeId: null })
        .where(
          inArray(
            transaction.payeeId,
            orm.select({ id: payee.id }).from(payee).where(eq(payee.scopePersonId, personId)),
          ),
        )
        .run().changes;
    },

    clearPropertyLinks: (propertyId) => {
      check();
      return orm
        .update(split)
        .set({ propertyId: null })
        .where(eq(split.propertyId, propertyId))
        .run().changes;
    },

    unlinkGroup: (groupId) => {
      check();
      return orm
        .update(transaction)
        .set({ transferGroupId: null })
        .where(eq(transaction.transferGroupId, groupId))
        .run().changes;
    },

    deleteForAccount: (accountId) => {
      check();
      const rows = orm
        .select({ id: transaction.id })
        .from(transaction)
        .where(eq(transaction.accountId, accountId));
      const splits = orm
        .select({ id: split.id })
        .from(split)
        .where(inArray(split.transactionId, rows));
      orm.delete(splitTag).where(inArray(splitTag.splitId, splits)).run();
      orm.delete(split).where(inArray(split.transactionId, rows)).run();
      orm.delete(transaction).where(eq(transaction.accountId, accountId)).run();
      optimizeSearchIndex(orm);
    },

    listForDedupe: (accountId, dates) => {
      check();
      if (dates.length === 0) return [];
      const results: {
        id: string;
        externalId: string | null;
        fingerprint: string;
        postedOn: string;
        amountCents: number;
        descriptionRaw: string;
      }[] = [];
      for (let i = 0; i < dates.length; i += 400) {
        const slice = dates.slice(i, i + 400) as string[];
        const rows = orm
          .select({
            id: transaction.id,
            externalId: transaction.externalId,
            fingerprint: transaction.fingerprint,
            postedOn: transaction.postedOn,
            amountCents: transaction.amountCents,
            descriptionRaw: transaction.descriptionRaw,
          })
          .from(transaction)
          .where(and(eq(transaction.accountId, accountId), inArray(transaction.postedOn, slice)))
          .all();
        results.push(...rows);
      }
      return results;
    },

    listTransferCandidates: (viewer, query) => {
      const visible = liveVisibleTxn(viewer);
      check();
      return orm
        .select({
          id: transaction.id,
          accountId: transaction.accountId,
          postedOn: transaction.postedOn,
          amountCents: transaction.amountCents,
        })
        .from(transaction)
        .where(
          and(
            visible,
            isNull(transaction.transferGroupId),
            eq(transaction.amountCents, query.amountCents),
            gte(transaction.postedOn, query.from),
            lte(transaction.postedOn, query.to),
            query.excludeAccountId === undefined
              ? undefined
              : ne(transaction.accountId, query.excludeAccountId),
          ),
        )
        .orderBy(asc(transaction.postedOn), asc(transaction.id))
        .all() as TransferCandidateRow[];
    },

    listNearDuplicates: (accountId, amountCents, from, to) => {
      check();
      return orm
        .select({
          id: transaction.id,
          externalId: transaction.externalId,
          postedOn: transaction.postedOn,
          amountCents: transaction.amountCents,
          descriptionRaw: transaction.descriptionRaw,
        })
        .from(transaction)
        .where(
          and(
            eq(transaction.accountId, accountId),
            isNull(transaction.deletedAt),
            eq(transaction.amountCents, amountCents),
            gte(transaction.postedOn, from),
            lte(transaction.postedOn, to),
          ),
        )
        .orderBy(asc(transaction.postedOn), asc(transaction.id))
        .all();
    },

    findByExternalId: (accountId, externalId) => {
      check();
      return orm
        .select({ id: transaction.id })
        .from(transaction)
        .where(and(eq(transaction.accountId, accountId), eq(transaction.externalId, externalId)))
        .get();
    },

    findByFingerprint: (accountId, fingerprint) => {
      check();
      return orm
        .select({ id: transaction.id })
        .from(transaction)
        .where(and(eq(transaction.accountId, accountId), eq(transaction.fingerprint, fingerprint)))
        .get();
    },
  };
}

/** The `institution` repository. */
export function createInstitutionRepo(orm: Orm, check: () => void): InstitutionRepo {
  const columns = {
    id: institution.id,
    name: institution.name,
    kind: institution.kind,
    websiteUrl: institution.websiteUrl,
    createdAt: institution.createdAt,
    updatedAt: institution.updatedAt,
  };
  return {
    insert: (row) => {
      check();
      orm.insert(institution).values(row).run();
    },
    update: (row) => {
      check();
      const changed = orm
        .update(institution)
        .set({
          name: row.name,
          kind: row.kind,
          websiteUrl: row.websiteUrl,
          updatedAt: row.updatedAt,
        })
        .where(and(eq(institution.id, row.id), isNull(institution.deletedAt)))
        .run().changes;
      if (changed !== 1) throw new Error(`Institution ${row.id} not found`);
    },
    find: (viewer, id) => {
      requireViewer(viewer, "institutions.find");
      check();
      return orm
        .select(columns)
        .from(institution)
        .where(and(eq(institution.id, id), isNull(institution.deletedAt)))
        .get() as InstitutionRow | undefined;
    },
    list: (viewer) => {
      requireViewer(viewer, "institutions.list");
      check();
      return orm
        .select(columns)
        .from(institution)
        .where(isNull(institution.deletedAt))
        .orderBy(asc(institution.name), asc(institution.id))
        .all() as InstitutionRow[];
    },
    softDelete: (id, at) => {
      check();
      return (
        orm
          .update(institution)
          .set({ deletedAt: at, updatedAt: at })
          .where(and(eq(institution.id, id), isNull(institution.deletedAt)))
          .run().changes === 1
      );
    },
  };
}

/** The `balance_snapshot` repository: reads compose `visibleAccounts`. */
export function createBalanceSnapshotRepo(
  orm: OrmWithClient,
  check: () => void,
): BalanceSnapshotRepo {
  return {
    insert: (row) => {
      check();
      orm.insert(balanceSnapshot).values(row).run();
    },
    listVisible: (viewer, accountId) => {
      const visible = visibleAccounts(viewer);
      check();
      return orm
        .select({
          id: balanceSnapshot.id,
          accountId: balanceSnapshot.accountId,
          asOf: balanceSnapshot.asOf,
          balanceCents: balanceSnapshot.balanceCents,
          source: balanceSnapshot.source,
          importBatchId: balanceSnapshot.importBatchId,
          createdAt: balanceSnapshot.createdAt,
          updatedAt: balanceSnapshot.updatedAt,
        })
        .from(balanceSnapshot)
        .where(
          and(
            eq(balanceSnapshot.accountId, accountId),
            inArray(
              balanceSnapshot.accountId,
              orm
                .select({ id: account.id })
                .from(account)
                .where(and(isNull(account.deletedAt), visible)),
            ),
          ),
        )
        .orderBy(desc(balanceSnapshot.asOf), desc(balanceSnapshot.id))
        .all() as BalanceSnapshotRow[];
    },
    balanceAsOf: (viewer, accountId, date) => {
      const visible = visibleAccounts(viewer);
      check();
      const seen = orm
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.id, accountId), visible))
        .get();
      return seen === undefined ? undefined : balanceAsOf(orm.$client, accountId, date);
    },
    deleteByImportBatch: (batchId) => {
      check();
      return orm
        .delete(balanceSnapshot)
        .where(eq(balanceSnapshot.importBatchId, batchId))
        .returning()
        .all() as BalanceSnapshotRow[];
    },
    deleteForAccount: (accountId) => {
      check();
      return orm.delete(balanceSnapshot).where(eq(balanceSnapshot.accountId, accountId)).run()
        .changes;
    },
  };
}

/** The `transfer_group` repository: a group is visible through its visible transactions. */
export function createTransferGroupRepo(orm: Orm, check: () => void): TransferGroupRepo {
  return {
    insert: (row) => {
      check();
      orm.insert(transferGroup).values(row).run();
    },
    find: (viewer, id) => {
      const visible = liveVisibleTxn(viewer);
      check();
      return orm
        .select({
          id: transferGroup.id,
          matchedBy: transferGroup.matchedBy,
          createdAt: transferGroup.createdAt,
          updatedAt: transferGroup.updatedAt,
        })
        .from(transferGroup)
        .where(
          and(
            eq(transferGroup.id, id),
            inArray(
              transferGroup.id,
              orm
                .select({ id: transaction.transferGroupId })
                .from(transaction)
                .where(and(isNotNull(transaction.transferGroupId), visible)),
            ),
          ),
        )
        .get() as TransferGroupRow | undefined;
    },
    delete: (id) => {
      check();
      return orm.delete(transferGroup).where(eq(transferGroup.id, id)).run().changes === 1;
    },
    members: (viewer, id) => {
      const visible = liveVisibleTxn(viewer);
      check();
      const rows = orm
        .select(transactionColumns)
        .from(transaction)
        .where(and(eq(transaction.transferGroupId, id), visible))
        .orderBy(asc(transaction.id))
        .all() as TransactionRow[];
      const live = orm
        .select({ id: transaction.id })
        .from(transaction)
        .where(and(eq(transaction.transferGroupId, id), isNull(transaction.deletedAt)))
        .all().length;
      return { rows, hidden: live - rows.length };
    },
    upkeepMembers: (id) => {
      check();
      return orm
        .select(transactionColumns)
        .from(transaction)
        .where(and(eq(transaction.transferGroupId, id), isNull(transaction.deletedAt)))
        .orderBy(asc(transaction.id))
        .all() as TransactionRow[];
    },
    idsInAccount: (accountId) => {
      check();
      return orm
        .selectDistinct({ id: transaction.transferGroupId })
        .from(transaction)
        .where(and(eq(transaction.accountId, accountId), isNotNull(transaction.transferGroupId)))
        .orderBy(asc(transaction.transferGroupId))
        .all()
        .map((row) => row.id as string);
    },
  };
}

/** The live-transaction reads of an import batch: its row IDs, and the newest date across batches. */
export function createBatchTransactionReads(orm: Orm, check: () => void): BatchTransactionReads {
  return {
    liveIds: (batchId) => {
      check();
      return orm
        .select({ id: transaction.id })
        .from(transaction)
        .where(and(eq(transaction.importId, batchId), isNull(transaction.deletedAt)))
        .orderBy(asc(transaction.id))
        .all()
        .map((r) => r.id);
    },
    newestLivePostedOn: (batchIds) => {
      check();
      if (batchIds.length === 0) return undefined;
      return orm
        .select({ postedOn: transaction.postedOn })
        .from(transaction)
        .where(and(inArray(transaction.importId, [...batchIds]), isNull(transaction.deletedAt)))
        .orderBy(desc(transaction.postedOn))
        .limit(1)
        .get()?.postedOn;
    },
  };
}
