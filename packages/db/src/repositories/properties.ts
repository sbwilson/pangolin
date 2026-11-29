// The property repository (story 14.7). Unlike `repositories/loans.ts`, which trusts the use
// case to have proven the account visible, this one scopes in SQL (AD-3's scoped-table rule):
// a property is visible when BOTH its value account and its loan account are, a null loan
// account scoping on the value account alone (AD-22's most restrictive of the two). The
// `listForAccount`/`deleteRow`/`clearLoanLink` upkeep trio is deliberately unscoped, like
// `accounts.ownedBy`: `leaveHousehold` sweeps data no viewer may see.
import type { PropertyRepo, PropertyRow, Viewer } from "@pangolin/app";
import { and, asc, eq, isNull, or } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { visibleAccountId } from "../privacy.ts";
import { property } from "../schema/property.ts";

type Orm = BetterSQLite3Database;

/** Every row column but `deleted_at`: a visible property reports no deletion. */
const ROW_COLUMNS = {
  id: property.id,
  name: property.name,
  place: property.place,
  kind: property.kind,
  valueAccountId: property.valueAccountId,
  loanAccountId: property.loanAccountId,
  weeklyRentCents: property.weeklyRentCents,
  purchasePriceCents: property.purchasePriceCents,
  purchasedOn: property.purchasedOn,
  costBaseAdjustmentsCents: property.costBaseAdjustmentsCents,
  createdAt: property.createdAt,
  updatedAt: property.updatedAt,
};

/** Live, and scoped by the most restrictive of the value and loan accounts. Throws without a viewer. */
function visibleProperty(viewer: Viewer) {
  return and(
    isNull(property.deletedAt),
    visibleAccountId(property.valueAccountId, viewer),
    or(isNull(property.loanAccountId), visibleAccountId(property.loanAccountId, viewer)),
  );
}

export function createPropertiesRepo(orm: Orm, check: () => void): PropertyRepo {
  return {
    get: (viewer, id) => {
      check();
      const row = orm
        .select(ROW_COLUMNS)
        .from(property)
        .where(and(eq(property.id, id), visibleProperty(viewer)))
        .get();
      return row as PropertyRow | undefined;
    },
    listVisible: (viewer) => {
      check();
      return orm
        .select(ROW_COLUMNS)
        .from(property)
        .where(visibleProperty(viewer))
        .orderBy(asc(property.createdAt), asc(property.id))
        .all() as PropertyRow[];
    },
    insert: (row) => {
      check();
      orm.insert(property).values(row).run();
    },
    listForAccount: (accountId) => {
      check();
      return orm
        .select(ROW_COLUMNS)
        .from(property)
        .where(or(eq(property.valueAccountId, accountId), eq(property.loanAccountId, accountId)))
        .orderBy(asc(property.createdAt), asc(property.id))
        .all() as PropertyRow[];
    },
    deleteRow: (id) => {
      check();
      orm.delete(property).where(eq(property.id, id)).run();
    },
    clearLoanLink: (accountId) => {
      check();
      orm
        .update(property)
        .set({ loanAccountId: null })
        .where(eq(property.loanAccountId, accountId))
        .run();
    },
  };
}
