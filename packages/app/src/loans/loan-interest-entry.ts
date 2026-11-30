// Interest entered from a statement (story 14.2): a period's interest fact on a visible
// `home_loan`, written only through these use cases so every change leaves an audit row (AD-1).
// An entry is a fact, not money moving (AD-23): no transaction row is ever written, and the
// figure is stored exactly as typed — periods are never snapped to months. `source` stays
// `user`; `statement` is reserved for a later story.
import type { Id } from "@pangolin/shared";
import { formatInstant } from "@pangolin/shared/temporal";
import { z } from "zod";
import type { UseCaseContext } from "../context.ts";
import { AppError, parseInput } from "../errors.ts";
import { dayInput, idInput } from "../inputs.ts";
import type {
  AccountRow,
  LoanInterestEntryRow,
  LoanTermsRow,
  TxRepos,
} from "../ports/unit-of-work.ts";
import { write } from "../write.ts";

/**
 * The refusal both writes give a loan whose terms or starting rate are not recorded — the same
 * words the view offers instead of figures, so the endpoint names the very problem the view
 * already showed.
 */
export const LOAN_TERMS_REQUIRED_MESSAGE = "Add the loan’s rate and term to see the schedule";

export const addLoanInterestEntryInput = z
  .object({
    accountId: idInput,
    /** `YYYY-MM-DD`, never before the loan's `start_on`. */
    periodStart: dayInput,
    /** `YYYY-MM-DD`, after `periodStart`. */
    periodEnd: dayInput,
    /** The interest figure off the statement: a plain non-negative integer of cents. */
    interestCents: z.int().nonnegative(),
  })
  .strict();
export type AddLoanInterestEntryInput = z.input<typeof addLoanInterestEntryInput>;

export const deleteLoanInterestEntryInput = z
  .object({ accountId: idInput, entryId: idInput })
  .strict();
export type DeleteLoanInterestEntryInput = z.input<typeof deleteLoanInterestEntryInput>;

/**
 * The guards both writes share. A missing or invisible account is `NotFound`; a non-loan answers
 * the same 404, so neither write says whether the account exists. A loan without its terms or
 * its first rate row is refused with the terms message (`Validation`).
 */
function guardedLoan(
  ctx: UseCaseContext,
  tx: TxRepos,
  accountId: Id<"Account">,
): { account: AccountRow; terms: LoanTermsRow } {
  const account = tx.accounts.findVisible(ctx.viewer, accountId);
  if (account === undefined) throw new AppError("NotFound", "Account not found");
  if (account.type !== "home_loan") {
    throw new AppError("NotFound", "This account is not a loan");
  }
  const terms = tx.loans.findTerms(account.id);
  if (terms === undefined || tx.loans.listRateChanges(account.id).length === 0) {
    throw new AppError("Validation", LOAN_TERMS_REQUIRED_MESSAGE);
  }
  return { account, terms };
}

/**
 * `loans.addLoanInterestEntry`: enters one period's interest on a visible `home_loan`, audited
 * as one `create` of `loan_interest_entry` carrying the `accountId`. The period must end after
 * it starts, may not begin before the loan's `start_on`, may not share a day with a period
 * already entered, and may not run past today when another period already does (`Validation`,
 * nothing written). The figure is stored exactly as typed, with source `user`. Returns the
 * stored row.
 */
export function addLoanInterestEntry(
  ctx: UseCaseContext,
  input: AddLoanInterestEntryInput,
): LoanInterestEntryRow {
  const parsed = parseInput(addLoanInterestEntryInput, input);
  return write(ctx, (tx, audit) => {
    const { account, terms } = guardedLoan(ctx, tx, parsed.accountId as Id<"Account">);
    if (parsed.periodEnd <= parsed.periodStart) {
      throw new AppError(
        "Validation",
        `The period ${parsed.periodStart} to ${parsed.periodEnd} must end after it starts`,
      );
    }
    if (parsed.periodStart < terms.startOn) {
      throw new AppError(
        "Validation",
        `An interest period cannot start before the loan starts on ${terms.startOn}`,
      );
    }
    for (const entry of tx.loans.listInterestEntries(account.id)) {
      if (parsed.periodStart <= entry.periodEnd && entry.periodStart <= parsed.periodEnd) {
        throw new AppError(
          "Validation",
          `The period overlaps the entered period ${entry.periodStart} to ${entry.periodEnd}`,
        );
      }
    }
    // Story 14.11, the 14.2 double-count: one statement period may straddle today — the
    // bank has issued it and the next one has not closed — but a second open period would
    // have the projection count the same stretch of future interest twice. Refuse; write
    // nothing.
    const today = ctx.clock.today().toString();
    if (parsed.periodEnd > today) {
      for (const entry of tx.loans.listInterestEntries(account.id)) {
        if (entry.periodEnd > today) {
          throw new AppError("Validation", "only one statement period may run past today");
        }
      }
    }
    const at = formatInstant(ctx.clock.now());
    const row: LoanInterestEntryRow = {
      id: ctx.newId<"LoanInterestEntry">(),
      accountId: account.id,
      periodStart: parsed.periodStart,
      periodEnd: parsed.periodEnd,
      interestCents: parsed.interestCents,
      source: "user",
      createdAt: at,
      updatedAt: at,
    };
    tx.loans.insertInterestEntry(row);
    audit({
      entity: "loan_interest_entry",
      entityId: row.id,
      accountId: account.id,
      action: "create",
      before: null,
      after: row,
    });
    return row;
  });
}

/**
 * `loans.deleteLoanInterestEntry`: removes one entered interest figure from a visible
 * `home_loan`, audited as one `delete` of `loan_interest_entry` carrying the row as `before`.
 * An entry of another account, an unknown id, an invisible account and a non-loan all answer
 * `NotFound`, silent on existence.
 */
export function deleteLoanInterestEntry(
  ctx: UseCaseContext,
  input: DeleteLoanInterestEntryInput,
): void {
  const parsed = parseInput(deleteLoanInterestEntryInput, input);
  write(ctx, (tx, audit) => {
    const { account } = guardedLoan(ctx, tx, parsed.accountId as Id<"Account">);
    const entry = tx.loans.findInterestEntry(account.id, parsed.entryId as Id<"LoanInterestEntry">);
    if (entry === undefined) throw new AppError("NotFound", "Interest entry not found");
    tx.loans.deleteInterestEntry(entry.id);
    audit({
      entity: "loan_interest_entry",
      entityId: entry.id,
      accountId: account.id,
      action: "delete",
      before: entry,
      after: null,
    });
  });
}
