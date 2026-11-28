import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { activity } from "./activity.ts";
import { category } from "./category.ts";
import { property } from "./property.ts";
import { taxCategory } from "./tax-category.ts";
import { transaction } from "./transaction.ts";

/**
 * Where the money went: at least one per transaction. `beneficiary` is `shared` or a person ID
 * (a private account's splits carry its owner).
 */
export const split = sqliteTable(
  "split",
  {
    id: text("id").primaryKey(),
    transactionId: text("transaction_id")
      .notNull()
      .references(() => transaction.id),
    amountCents: integer("amount_cents").notNull(),
    categoryId: text("category_id").references(() => category.id),
    activityId: text("activity_id").references(() => activity.id),
    beneficiary: text("beneficiary").notNull(),
    propertyId: text("property_id").references(() => property.id),
    taxCategoryId: text("tax_category_id").references(() => taxCategory.id),
    deductibleBp: integer("deductible_bp"),
    memo: text("memo"),
    categorySource: text("category_source"),
    activitySource: text("activity_source"),
    taxCategorySource: text("tax_category_source"),
    beneficiarySource: text("beneficiary_source"),
    deductibleBpSource: text("deductible_bp_source"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("split_transaction_idx").on(t.transactionId, t.categoryId),
    index("split_category_idx").on(t.categoryId),
    index("split_activity_idx").on(t.activityId),
    check(
      "split_deductible_bp",
      sql`${t.deductibleBp} IS NULL OR ${t.deductibleBp} BETWEEN 0 AND 10000`,
    ),
    check(
      "split_category_source",
      sql`${t.categorySource} IS NULL OR ${t.categorySource} IN ('user', 'rule', 'payee', 'activity', 'llm')`,
    ),
    check(
      "split_activity_source",
      sql`${t.activitySource} IS NULL OR ${t.activitySource} IN ('user', 'rule', 'payee', 'activity', 'llm')`,
    ),
    check(
      "split_tax_category_source",
      sql`${t.taxCategorySource} IS NULL OR ${t.taxCategorySource} IN ('user', 'rule', 'payee', 'activity', 'llm')`,
    ),
    check(
      "split_beneficiary_source",
      sql`${t.beneficiarySource} IS NULL OR ${t.beneficiarySource} IN ('user', 'rule', 'payee', 'activity', 'llm')`,
    ),
    check(
      "split_deductible_bp_source",
      sql`${t.deductibleBpSource} IS NULL OR ${t.deductibleBpSource} IN ('user', 'rule', 'payee', 'activity', 'llm')`,
    ),
    check("split_beneficiary", sql`length(${t.beneficiary}) > 0`),
  ],
);
