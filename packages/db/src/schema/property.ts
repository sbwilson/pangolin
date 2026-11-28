// The property table (story 14.7, data model § Accounts). One row per property the household
// tracks: its value lives in a `property`-type value account and its debt in an optional
// `home_loan` account, and money links to it through `split.property_id`. A property is scoped
// by the most restrictive of the two accounts' visibility (AD-3, AD-22), enforced in SQL by
// `repositories/properties.ts` — never by a derived column.
import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { account } from "./account.ts";

/**
 * A property the household owns: `kind` is `investment` or `home`. The value and (when present)
 * loan accounts own the money; `weekly_rent_cents`, `purchase_price_cents`, `purchased_on` and
 * `cost_base_adjustments_cents` are the figures the property detail shows. A user-facing row,
 * so it soft-deletes like `account` (cf. `account.ts:25`).
 */
export const property = sqliteTable(
  "property",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    place: text("place"),
    kind: text("kind").notNull(),
    /** The `property`-type account whose balance is the property's value. */
    valueAccountId: text("value_account_id")
      .notNull()
      .references(() => account.id),
    /** The `home_loan` account that funds it; null while it carries no loan. */
    loanAccountId: text("loan_account_id").references(() => account.id),
    weeklyRentCents: integer("weekly_rent_cents"),
    purchasePriceCents: integer("purchase_price_cents"),
    purchasedOn: text("purchased_on"),
    costBaseAdjustmentsCents: integer("cost_base_adjustments_cents"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [check("property_kind", sql`${t.kind} IN ('investment', 'home')`)],
);
