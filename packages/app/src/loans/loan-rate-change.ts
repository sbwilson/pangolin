// Loan rate changes (story 14.1): one step of a visible `home_loan`'s nominal rate over time,
// audited (AD-1). The first row of a loan's series is its starting rate, effective from the
// terms' `start_on`; the terms themselves carry no rate.
import type { Id } from "@pangolin/shared";
import { formatInstant } from "@pangolin/shared/temporal";
import { z } from "zod";
import type { UseCaseContext } from "../context.ts";
import { AppError, parseInput } from "../errors.ts";
import { dayInput, idInput } from "../inputs.ts";
import type { LoanRateChangeRow } from "../ports/unit-of-work.ts";
import { write } from "../write.ts";
import { ratePercentInput } from "./loan-terms.ts";

export const addLoanRateChangeInput = z
  .object({
    accountId: idInput,
    /** `YYYY-MM-DD`, never before the loan's `start_on`. */
    effectiveFrom: dayInput,
    /** Annual rate as a decimal-string percent (`"6.175"` is 6.175% p.a., never a float). */
    rate: ratePercentInput,
  })
  .strict();
export type AddLoanRateChangeInput = z.input<typeof addLoanRateChangeInput>;

/**
 * `loans.addLoanRateChange`: adds one rate change to a visible `home_loan`, audited as one
 * `create` of `loan_rate_change` carrying the `accountId`. The loan must already have its
 * terms (`Validation`), the day must not be before `start_on` (`Validation`), and the loan
 * must not already have a change effective that day (`Conflict`). Returns the stored row.
 */
export function addLoanRateChange(
  ctx: UseCaseContext,
  input: AddLoanRateChangeInput,
): LoanRateChangeRow {
  const parsed = parseInput(addLoanRateChangeInput, input);
  return write(ctx, (tx, audit) => {
    const account = tx.accounts.findVisible(ctx.viewer, parsed.accountId);
    if (account === undefined) throw new AppError("NotFound", "Account not found");
    if (account.type !== "home_loan") {
      throw new AppError("Validation", `A ${account.type} account has no rate changes`);
    }
    const terms = tx.loans.findTerms(account.id);
    if (terms === undefined) {
      throw new AppError("Validation", "Record the loan's terms before its rates");
    }
    if (parsed.effectiveFrom < terms.startOn) {
      throw new AppError(
        "Validation",
        `A rate change cannot be effective before the loan starts on ${terms.startOn}`,
      );
    }
    if (tx.loans.findRateChange(account.id, parsed.effectiveFrom) !== undefined) {
      throw new AppError(
        "Conflict",
        `The loan already has a rate change effective ${parsed.effectiveFrom}`,
      );
    }
    const at = formatInstant(ctx.clock.now());
    const row: LoanRateChangeRow = {
      id: ctx.newId<"LoanRateChange">(),
      accountId: account.id as Id<"Account">,
      effectiveFrom: parsed.effectiveFrom,
      rate: parsed.rate,
      createdAt: at,
      updatedAt: at,
    };
    tx.loans.insertRateChange(row);
    audit({
      entity: "loan_rate_change",
      entityId: row.id,
      accountId: account.id,
      action: "create",
      before: null,
      after: row,
    });
    return row;
  });
}
