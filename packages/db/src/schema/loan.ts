// Loan tables (story 14.1, data model § Accounts). A `home_loan` account carries its contract
// terms in `loan_terms` (one row), its nominal rate over time in `loan_rate_change` (the first
// row is the starting rate, effective from `start_on`) and, from story 14.2, the interest
// figures entered from statements in `loan_interest_entry`. There is no nominal-rate column on
// the terms: the rate lives only in the series.
import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";
import { account } from "./account.ts";

/**
 * A loan's contract terms, entered by hand or from an import: one row per loan account.
 * `comparison_rate` is a decimal-string percent (`"6.42"`, never a float, AD-13) or null;
 * `repayment_cents` is the real per-period repayment for `repayment_cadence`, so the cadence
 * is CHECKed to the three the projection converts.
 */
export const loanTerms = sqliteTable(
  "loan_terms",
  {
    accountId: text("account_id")
      .primaryKey()
      .references(() => account.id),
    lender: text("lender").notNull(),
    loanType: text("loan_type").notNull(),
    borrowedCents: integer("borrowed_cents").notNull(),
    startOn: text("start_on").notNull(),
    termMonths: integer("term_months").notNull(),
    repaymentCents: integer("repayment_cents").notNull(),
    repaymentCadence: text("repayment_cadence").notNull(),
    comparisonRate: text("comparison_rate"),
    yearlyExtraCapCents: integer("yearly_extra_cap_cents"),
    offsetAccountId: text("offset_account_id").references(() => account.id),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check(
      "loan_terms_repayment_cadence",
      sql`${t.repaymentCadence} IN ('weekly', 'fortnightly', 'monthly')`,
    ),
    check(
      "loan_terms_loan_type",
      sql`${t.loanType} IN ('principal_and_interest', 'interest_only', 'line_of_credit', 'other')`,
    ),
    check("loan_terms_borrowed", sql`${t.borrowedCents} > 0`),
    check("loan_terms_term", sql`${t.termMonths} BETWEEN 1 AND 1200`),
    check("loan_terms_repayment", sql`${t.repaymentCents} > 0`),
    check("loan_terms_yearly_extra_cap", sql`${t.yearlyExtraCapCents} >= 0`),
  ],
);

/**
 * A loan's nominal rate over time; the first row is the initial rate. One row per day per
 * loan, rate a decimal-string percent (validated by the use case; SQLite has no regex).
 */
export const loanRateChange = sqliteTable(
  "loan_rate_change",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => account.id),
    effectiveFrom: text("effective_from").notNull(),
    rate: text("rate").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [unique("loan_rate_change_account_effective").on(t.accountId, t.effectiveFrom)],
);

/**
 * Interest charged for a period, entered by the user or taken from a statement. Written by no
 * one until story 14.2; read here to sum the interest already paid.
 */
export const loanInterestEntry = sqliteTable(
  "loan_interest_entry",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => account.id),
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    interestCents: integer("interest_cents").notNull(),
    source: text("source").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check("loan_interest_entry_source", sql`${t.source} IN ('user', 'statement')`),
    check("loan_interest_entry_interest", sql`${t.interestCents} >= 0`),
  ],
);
