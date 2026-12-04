// The privacy path (AD-3, AD-4, AD-5): the one place that says which accounts, and so which
// transactions and audit rows, a viewer may see, and what a hidden name looks like. Queries on
// `account`, `transaction` or `audit_log` compose these fragments and never write their own
// filter; biome's import ban and `read-rule.test.ts` keep the schema files out of every other
// file. `redact` (in `app`) only formats what these projections already nulled.
import type { Viewer } from "@pangolin/app";
import { or, type SQL, sql } from "drizzle-orm";
import { alias, type SQLiteColumn } from "drizzle-orm/sqlite-core";
import { account } from "./schema/account.ts";
import { accountOwner } from "./schema/account-owner.ts";
import { auditLog } from "./schema/audit-log.ts";
import { category } from "./schema/category.ts";
import { categoryGroup } from "./schema/category-group.ts";
import { payee } from "./schema/payee.ts";
import { person } from "./schema/person.ts";
import { property } from "./schema/property.ts";
import { split } from "./schema/split.ts";
import { transaction } from "./schema/transaction.ts";

/**
 * The SQL visibility filter for `account` rows: live accounts that are public or the viewer's
 * own private ones. Throws without a viewer. A system viewer sees every live account.
 */
export function visibleAccounts(viewer: Viewer | undefined): SQL {
  if (viewer === undefined || viewer === null) {
    throw new TypeError("visibleAccounts: a viewer is required");
  }
  if (viewer.kind === "system") return sql`${account.deletedAt} IS NULL`;
  return sql`(${account.deletedAt} IS NULL AND (${account.isPrivate} = 0 OR EXISTS (SELECT 1 FROM ${accountOwner} WHERE ${accountOwner.accountId} = ${account.id} AND ${accountOwner.personId} = ${viewer.personId})))`;
}

/** `column IN (the ids of the accounts the viewer may see)`. Throws without a viewer. */
export function visibleAccountId(column: SQLiteColumn, viewer: Viewer | undefined): SQL {
  const accounts = visibleAccounts(viewer);
  return sql`${column} IN (SELECT ${account.id} FROM ${account} WHERE ${accounts})`;
}

/**
 * `column IN (the ids of the live, non-private accounts)`: the accounts both partners see, whoever
 * asks. Takes no viewer because the answer must not depend on one (the partner chip counts what
 * is shared, never what one person alone can see).
 */
export function publicAccountId(column: SQLiteColumn): SQL {
  return sql`${column} IN (SELECT ${account.id} FROM ${account} WHERE ${account.deletedAt} IS NULL AND ${account.isPrivate} = 0)`;
}

/**
 * The planner read contract (AD-28, home-buying.md §Data scope): `column IN (the ids of the live,
 * non-private accounts)` — the intersection of both partners' visible accounts, identical for
 * every viewer, so one partner's private data never moves a shared figure. The home-buying
 * planner reads nothing outside it; grepping `sharedScope` finds every shared read. Takes no
 * viewer parameter — and takes none by design, because a viewer must not change the answer.
 */
export function sharedScope(column: SQLiteColumn): SQL {
  return publicAccountId(column);
}

/** Live transactions of visible accounts. Throws without a viewer. Not name-aware. */
export function liveVisibleTxn(viewer: Viewer | undefined): SQL {
  const accounts = visibleAccounts(viewer);
  return sql`(${transaction.deletedAt} IS NULL AND +${transaction.accountId} IN (SELECT ${account.id} FROM ${account} WHERE ${accounts}))`;
}

/** `column IN (the ids of the live transactions the viewer may see)`. Throws without a viewer. */
export function visibleTxnId(column: SQLiteColumn, viewer: Viewer | undefined): SQL {
  const rows = liveVisibleTxn(viewer);
  return sql`${column} IN (SELECT ${transaction.id} FROM ${transaction} WHERE ${rows})`;
}

/** The SQL projection of `transaction` for one viewer on one day (AD-4). */
export interface TxnProjection {
  /** Live transactions of visible accounts. */
  readonly where: SQL;
  /** 1 while the name is hidden from this viewer, else 0. */
  readonly hidden: SQL;
  /** `description_raw`, NULL while hidden. */
  readonly descriptionRaw: SQL;
  /** `fingerprint`, NULL while hidden (a v1 fingerprint hashes the description). */
  readonly fingerprint: SQL;
  /** `external_id`, NULL while hidden. */
  readonly externalId: SQL;
  /** `payee_id`, NULL while hidden or when the payee is another person's scoped row. */
  readonly payeeId: SQL;
  /** The payee's name, NULL under the same conditions as `payeeId`. */
  readonly payeeName: SQL;
  /** The payee's logo attachment, NULL under the same conditions as `payeeId`. */
  readonly logoAttachmentId: SQL;
  /**
   * "Transfer from <owner>" or "Transfer to <owner>" (by the sign of the amount) when the
   * transfer's counterpart is in another person's private account, else NULL.
   */
  readonly transferLabel: SQL;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function requireDay(today: string, what: string): void {
  if (typeof today !== "string" || !DAY.test(today)) {
    throw new TypeError(`${what}: today must be a YYYY-MM-DD string`);
  }
}

/**
 * The projection every transaction read goes through (AD-4). A hidden name is hidden from any
 * person other than `name_hidden_by` while `name_hidden_until` is after `today` (the name shows
 * on that date), whatever the account's privacy or owners are now: a hiding outlives a switch to
 * private or an owner change (epic 2 retro P1, P6). A system viewer sees every name. Throws without
 * a viewer. `today` is `YYYY-MM-DD`, from `ctx.clock.today()`: repositories never see the clock.
 */
export function visibleTxn(viewer: Viewer | undefined, today: string): TxnProjection {
  const where = liveVisibleTxn(viewer);
  requireDay(today, "visibleTxn");
  if (viewer === undefined || viewer === null)
    throw new TypeError("visibleTxn: a viewer is required");
  const person_ = viewer.kind === "person" ? viewer.personId : undefined;

  const hidden =
    person_ === undefined
      ? sql`0`
      : sql`(CASE WHEN ${transaction.nameHiddenUntil} IS NOT NULL
          AND substr(${transaction.nameHiddenUntil}, 1, 10) > ${today}
          AND ${transaction.nameHiddenBy} IS NOT ${person_}
        THEN 1 ELSE 0 END)`;

  const scope = visibleScope(payee.scopePersonId, viewer);
  const payeeVisible = scope === undefined ? sql`1` : sql`${scope}`;
  const payeeOk = sql`(${transaction.payeeId} IS NOT NULL AND ${hidden} = 0 AND EXISTS (SELECT 1 FROM ${payee} WHERE ${payee.id} = ${transaction.payeeId} AND ${payeeVisible}))`;

  const cp = alias(transaction, "cp");
  const ca = alias(account, "ca");
  const co = alias(accountOwner, "co");
  const cv = alias(accountOwner, "cv");
  const owner = alias(person, "cpo");
  const counterpartOwner =
    person_ === undefined
      ? sql`NULL`
      : sql`(SELECT ${owner.displayName} FROM ${transaction} ${cp}
          JOIN ${account} ${ca} ON ${ca.id} = ${cp.accountId}
          JOIN ${accountOwner} ${co} ON ${co.accountId} = ${ca.id}
          JOIN ${person} ${owner} ON ${owner.id} = ${co.personId}
          WHERE ${cp.transferGroupId} = ${transaction.transferGroupId}
            AND ${cp.id} <> ${transaction.id}
            AND ${cp.deletedAt} IS NULL
            AND ${ca.deletedAt} IS NULL
            AND ${ca.isPrivate} = 1
            AND NOT EXISTS (SELECT 1 FROM ${accountOwner} ${cv} WHERE ${cv.accountId} = ${ca.id} AND ${cv.personId} = ${person_})
          ORDER BY ${co.createdAt}, ${owner.id} LIMIT 1)`;

  return {
    where,
    hidden,
    descriptionRaw: sql`(CASE WHEN ${hidden} = 1 THEN NULL ELSE ${transaction.descriptionRaw} END)`,
    fingerprint: sql`(CASE WHEN ${hidden} = 1 THEN NULL ELSE ${transaction.fingerprint} END)`,
    externalId: sql`(CASE WHEN ${hidden} = 1 THEN NULL ELSE ${transaction.externalId} END)`,
    payeeId: sql`(CASE WHEN ${payeeOk} THEN ${transaction.payeeId} ELSE NULL END)`,
    payeeName: sql`(CASE WHEN ${payeeOk} THEN (SELECT ${payee.name} FROM ${payee} WHERE ${payee.id} = ${transaction.payeeId}) ELSE NULL END)`,
    logoAttachmentId: sql`(CASE WHEN ${payeeOk} THEN (SELECT ${payee.logoAttachmentId} FROM ${payee} WHERE ${payee.id} = ${transaction.payeeId}) ELSE NULL END)`,
    transferLabel: sql`(CASE WHEN ${transaction.transferGroupId} IS NULL THEN NULL
      WHEN ${counterpartOwner} IS NULL THEN NULL
      WHEN ${transaction.amountCents} >= 0 THEN 'Transfer from ' || ${counterpartOwner}
      ELSE 'Transfer to ' || ${counterpartOwner} END)`,
  };
}

/**
 * How many owners the counterpart's account of the current `transaction` row's transfer has: NULL
 * when the row is not linked or no other live row of its group sits in a live account (the same
 * counterpart `flowCounterpartSql` picks); 1 for a private account without reading its owners.
 * A viewer-independent shape fact for the shared figures (AD-7).
 */
export function flowCounterpartOwnerCountSql(): SQL {
  const cp = alias(transaction, "fcp");
  const ca = alias(account, "fca");
  const owner = alias(accountOwner, "fco");
  return sql`(SELECT CASE WHEN ${ca.isPrivate} = 1 THEN 1
        ELSE (SELECT count(*) FROM ${accountOwner} ${owner} WHERE ${owner.accountId} = ${ca.id}) END
      FROM ${transaction} ${cp}
      JOIN ${account} ${ca} ON ${ca.id} = ${cp.accountId}
      WHERE ${transaction.transferGroupId} IS NOT NULL
        AND ${cp.transferGroupId} = ${transaction.transferGroupId}
        AND ${cp.id} <> ${transaction.id}
        AND ${cp.deletedAt} IS NULL
        AND ${ca.deletedAt} IS NULL
      ORDER BY ${cp.id} LIMIT 1)`;
}

/** Options of the flow-class SQL. */
export interface FlowKindOptions {
  /**
   * Treat a private counterpart as `'hidden'` for every viewer, not only for the partner. Used by
   * shared figures, which are identical for both partners (AD-7).
   */
  readonly publicOnly?: boolean;
}

/**
 * The counterpart of the current `transaction` row's transfer, as `flowKind` takes it (AD-23):
 * NULL when the row is not linked or no other live row of its group sits in a live account;
 * `'hidden'` when that row's account is not one the viewer may see; else the account's type.
 * With more than one other row, the one with the lowest id. Throws without a viewer.
 */
export function flowCounterpartSql(viewer: Viewer | undefined, options: FlowKindOptions = {}): SQL {
  const accounts = visibleAccounts(viewer);
  const cp = alias(transaction, "fcp");
  const ca = alias(account, "fca");
  // `publicOnly`: a private counterpart is `'hidden'` whoever asks, so the class never depends on
  // the viewer (AD-7). The viewer is still required.
  const publicOnly = options.publicOnly === true ? sql` AND ${ca.isPrivate} = 0` : sql``;
  return sql`(SELECT CASE WHEN ${ca.id} IN (SELECT ${account.id} FROM ${account} WHERE ${accounts})${publicOnly}
        THEN ${ca.type} ELSE 'hidden' END
      FROM ${transaction} ${cp}
      JOIN ${account} ${ca} ON ${ca.id} = ${cp.accountId}
      WHERE ${transaction.transferGroupId} IS NOT NULL
        AND ${cp.transferGroupId} = ${transaction.transferGroupId}
        AND ${cp.id} <> ${transaction.id}
        AND ${cp.deletedAt} IS NULL
        AND ${ca.deletedAt} IS NULL
      ORDER BY ${cp.id} LIMIT 1)`;
}

/**
 * The one SQL expression of `flowKind` (AD-23) for the current `split` row joined to its
 * `transaction`: `'income'`, `'expense'`, `'transfer'` or `'investing'`, by the same rules in the
 * same order as `domain`'s `flowKind` (the parity test holds them together); a home-loan
 * counterpart is `expense` only for money out (a repayment), a redraw is `transfer`. A counterpart the
 * viewer cannot see is a transfer whatever its type, so the partner's figures never depend on
 * the other person's private accounts (AD-3, AD-4). Every aggregate of flows uses this.
 * Throws without a viewer.
 */
export function flowKindSql(viewer: Viewer | undefined, options: FlowKindOptions = {}): SQL {
  const counterpart = flowCounterpartSql(viewer, options);
  const group = alias(categoryGroup, "fcg");
  const cat = alias(category, "fcc");
  const groupKind = sql`(SELECT ${group.kind} FROM ${category} ${cat}
      JOIN ${categoryGroup} ${group} ON ${group.id} = ${cat.groupId}
      WHERE ${cat.id} = ${split.categoryId})`;
  // A simple CASE evaluates the counterpart once; NULL or any other type falls to the ELSE.
  return sql`(CASE ${counterpart}
      WHEN 'hidden' THEN 'transfer'
      WHEN 'transaction' THEN 'transfer'
      WHEN 'savings' THEN 'transfer'
      WHEN 'offset' THEN 'transfer'
      WHEN 'credit_card' THEN 'transfer'
      WHEN 'home_loan' THEN (CASE WHEN ${split.amountCents} < 0 THEN 'expense' ELSE 'transfer' END)
      WHEN 'brokerage' THEN 'investing'
      WHEN 'super' THEN 'investing'
      ELSE (CASE
        WHEN ${groupKind} = 'transfer' THEN 'transfer'
        WHEN ${split.amountCents} > 0 THEN 'income'
        ELSE 'expense' END) END)`;
}

/**
 * 1 when the `split` row's `property_id` names a property this viewer may not see (AD-22: the
 * property is live and both its value account and, when set, its loan account are visible —
 * the same scope as `repositories/properties.ts`' `visibleProperty`), else 0. A null link is
 * never hidden. SQL projects the truth plus this flag; `redact` removes the key (AD-4's idiom).
 * Throws without a viewer.
 */
export function splitPropertyHidden(viewer: Viewer | undefined): SQL {
  if (viewer === undefined || viewer === null) {
    throw new TypeError("splitPropertyHidden: a viewer is required");
  }
  if (viewer.kind === "system") return sql`0`;
  return sql`(CASE WHEN ${split.propertyId} IS NULL THEN 0
    ELSE (CASE WHEN EXISTS (SELECT 1 FROM ${property} WHERE ${property.id} = ${split.propertyId}
        AND ${property.deletedAt} IS NULL
        AND ${visibleAccountId(property.valueAccountId, viewer)}
        AND (${property.loanAccountId} IS NULL OR ${visibleAccountId(property.loanAccountId, viewer)}))
      THEN 0 ELSE 1 END) END)`;
}

/**
 * The SQL visibility filter for `audit_log` rows (AD-3, AD-17): rows with no scope, rows of a
 * visible account, and rows scoped to the viewer. Throws without a viewer; `undefined` (no
 * filter) for a system viewer.
 */
export function visibleAudit(viewer: Viewer | undefined): SQL | undefined {
  if (viewer === undefined || viewer === null) {
    throw new TypeError("visibleAudit: a viewer is required");
  }
  if (viewer.kind === "system") return undefined;
  return sql`((${auditLog.accountId} IS NULL OR ${visibleAccountId(auditLog.accountId, viewer)}) AND (${auditLog.personId} IS NULL OR ${auditLog.personId} = ${viewer.personId}))`;
}

/**
 * The date until which an audit row of a transaction carries a name hidden from this viewer, or
 * NULL. A row is hidden when the transaction is hidden now, or the row's own before or after
 * state was hiding it, whatever the account's privacy is now (a hiding outlives a switch to
 * private). Not checked for a system viewer (NULL).
 */
export function auditHiddenUntil(viewer: Viewer | undefined, today: string): SQL {
  requireDay(today, "auditHiddenUntil");
  if (viewer === undefined || viewer === null) {
    throw new TypeError("auditHiddenUntil: a viewer is required");
  }
  if (viewer.kind === "system") return sql`NULL`;
  const me = viewer.personId;
  // JSON that is not valid adds no date here (json_extract would throw); `listVisible` nulls it.
  const state = (json: SQLiteColumn) => sql`(CASE
    WHEN ${json} IS NULL OR NOT json_valid(${json}) THEN NULL
    WHEN json_extract(${json}, '$.nameHiddenUntil') IS NOT NULL
      AND substr(json_extract(${json}, '$.nameHiddenUntil'), 1, 10) > ${today}
      AND json_extract(${json}, '$.nameHiddenBy') IS NOT ${me}
    THEN json_extract(${json}, '$.nameHiddenUntil') END)`;
  const current = sql`(SELECT ${transaction.nameHiddenUntil} FROM ${transaction}
      WHERE ${transaction.id} = ${auditLog.entityId}
        AND ${transaction.nameHiddenUntil} IS NOT NULL
        AND substr(${transaction.nameHiddenUntil}, 1, 10) > ${today}
        AND ${transaction.nameHiddenBy} IS NOT ${me})`;
  return sql`(CASE WHEN ${auditLog.entity} = 'transaction'
    THEN (SELECT max(v) FROM (SELECT ${current} AS v UNION ALL SELECT ${state(auditLog.before)} UNION ALL SELECT ${state(auditLog.after)}))
    END)`;
}

/**
 * 1 when the `$.payeeId` of an audit row's `json` (valid JSON) names a payee this viewer may not
 * see, else 0: the audit counterpart of `visibleTxn`'s payee scope rule (AD-18). Always 0 for a
 * system viewer. Throws without a viewer.
 */
export function auditPayeeHidden(viewer: Viewer | undefined, json: SQLiteColumn): SQL {
  const scope = visibleScope(payee.scopePersonId, viewer);
  if (scope === undefined) return sql`0`;
  return sql`(CASE WHEN json_type(${json}, '$.payeeId') = 'text'
    AND NOT EXISTS (SELECT 1 FROM ${payee} WHERE ${payee.id} = json_extract(${json}, '$.payeeId') AND ${scope})
    THEN 1 ELSE 0 END)`;
}

/**
 * The SQL visibility filter for scoped classification rows (AD-18): shared rows (NULL scope)
 * plus the viewer's own. Throws without a viewer; `undefined` (no filter) for a system viewer.
 */
export function visibleScope(
  scopePersonId: SQLiteColumn,
  viewer: Viewer | undefined,
): SQL | undefined {
  if (viewer === undefined || viewer === null) {
    throw new TypeError("visibleScope: a viewer is required");
  }
  if (viewer.kind === "system") return undefined;
  return or(sql`${scopePersonId} IS NULL`, sql`${scopePersonId} = ${viewer.personId}`);
}

/** Throws without a viewer; for reads of household-wide rows that have no filter of their own. */
export function requireViewer(viewer: Viewer | undefined, what: string): void {
  if (viewer === undefined || viewer === null) {
    throw new TypeError(`${what}: a viewer is required`);
  }
}
