import type {
  LoanInterestEntryRow,
  LoanRateChangeRow,
  LoanRepo,
  LoanTermsRow,
} from "@pangolin/app";
import { and, asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { loanInterestEntry, loanRateChange, loanTerms } from "../schema/loan.ts";

type Orm = BetterSQLite3Database;

/**
 * Loan rows for one account. Account visibility (AD-3) is the use case's job — it answers
 * NotFound via `accounts.findVisible` before touching these — so every method names an
 * account the caller has already proven visible.
 */
export function createLoansRepo(orm: Orm, check: () => void): LoanRepo {
  return {
    findTerms: (accountId) => {
      check();
      const row = orm.select().from(loanTerms).where(eq(loanTerms.accountId, accountId)).get();
      return row as LoanTermsRow | undefined;
    },
    upsertTerms: (row) => {
      check();
      orm
        .insert(loanTerms)
        .values(row)
        .onConflictDoUpdate({
          target: loanTerms.accountId,
          set: {
            lender: row.lender,
            loanType: row.loanType,
            borrowedCents: row.borrowedCents,
            startOn: row.startOn,
            termMonths: row.termMonths,
            repaymentCents: row.repaymentCents,
            repaymentCadence: row.repaymentCadence,
            comparisonRate: row.comparisonRate,
            yearlyExtraCapCents: row.yearlyExtraCapCents,
            offsetAccountId: row.offsetAccountId,
            updatedAt: row.updatedAt,
          },
        })
        .run();
    },
    listRateChanges: (accountId) => {
      check();
      return orm
        .select()
        .from(loanRateChange)
        .where(eq(loanRateChange.accountId, accountId))
        .orderBy(asc(loanRateChange.effectiveFrom))
        .all() as LoanRateChangeRow[];
    },
    findRateChange: (accountId, effectiveFrom) => {
      check();
      const row = orm
        .select()
        .from(loanRateChange)
        .where(
          and(
            eq(loanRateChange.accountId, accountId),
            eq(loanRateChange.effectiveFrom, effectiveFrom),
          ),
        )
        .get();
      return row as LoanRateChangeRow | undefined;
    },
    insertRateChange: (row) => {
      check();
      orm.insert(loanRateChange).values(row).run();
    },
    listInterestEntries: (accountId) => {
      check();
      return orm
        .select()
        .from(loanInterestEntry)
        .where(eq(loanInterestEntry.accountId, accountId))
        .orderBy(asc(loanInterestEntry.periodStart))
        .all() as LoanInterestEntryRow[];
    },
    insertInterestEntry: (row) => {
      check();
      orm.insert(loanInterestEntry).values(row).run();
    },
    findInterestEntry: (accountId, id) => {
      check();
      const row = orm
        .select()
        .from(loanInterestEntry)
        .where(and(eq(loanInterestEntry.accountId, accountId), eq(loanInterestEntry.id, id)))
        .get();
      return row as LoanInterestEntryRow | undefined;
    },
    deleteInterestEntry: (id) => {
      check();
      orm.delete(loanInterestEntry).where(eq(loanInterestEntry.id, id)).run();
    },
    deleteForAccount: (accountId) => {
      check();
      orm.delete(loanInterestEntry).where(eq(loanInterestEntry.accountId, accountId)).run();
      orm.delete(loanRateChange).where(eq(loanRateChange.accountId, accountId)).run();
      orm.delete(loanTerms).where(eq(loanTerms.accountId, accountId)).run();
    },
    clearOffsetTo: (accountId) => {
      check();
      orm
        .update(loanTerms)
        .set({ offsetAccountId: null })
        .where(eq(loanTerms.offsetAccountId, accountId))
        .run();
    },
  };
}
