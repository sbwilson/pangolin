// Loan terms (story 14.1): the contract facts of a `home_loan`, written only through this use
// case so every change leaves an audit row (AD-1). The terms carry no nominal rate — the loan's
// rate lives in its `loan_rate_change` series (loans/rate-change.ts), whose first row is the
// starting rate effective from `start_on`.
import { Decimal, type Id } from "@pangolin/shared";
import { formatInstant } from "@pangolin/shared/temporal";
import { z } from "zod";
import type { UseCaseContext } from "../context.ts";
import { AppError, parseInput } from "../errors.ts";
import { dayInput, idInput } from "../inputs.ts";
import { LOAN_TYPES, type LoanTermsRow, REPAYMENT_CADENCES } from "../ports/unit-of-work.ts";
import { write } from "../write.ts";

/** A plain decimal string, the same shape `mortgageSchedule` accepts (AD-13, never a float). */
const DECIMAL_STRING_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** A non-negative plain decimal-string percent, e.g. `"6.42"`. */
export const ratePercentInput = z
  .string()
  .refine(
    (value) =>
      DECIMAL_STRING_RE.test(value) &&
      !new Decimal(value).isNegative() &&
      new Decimal(value).isFinite(),
    { message: "Expected a non-negative decimal-string percent" },
  );

export const setLoanTermsInput = z
  .object({
    accountId: idInput,
    lender: z.string().trim().min(1, { message: "Enter the lender" }).max(120),
    loanType: z.enum(LOAN_TYPES),
    /** The amount borrowed, positive cents. */
    borrowedCents: z.int().positive(),
    startOn: dayInput,
    /** The nominal term in months; the same 1200-month ceiling `mortgageSchedule` enforces. */
    termMonths: z.int().min(1).max(1200),
    /** The real per-period repayment for `repaymentCadence`, positive cents. */
    repaymentCents: z.int().positive(),
    repaymentCadence: z.enum(REPAYMENT_CADENCES),
    /** The lender's comparison rate as a decimal-string percent. */
    comparisonRate: ratePercentInput.nullish(),
    /** The contract's yearly additional-repayment cap in cents. */
    yearlyExtraCapCents: z.int().nonnegative().nullish(),
    /** A visible `offset` account to link; the schedule nets its balance (story 14.4). */
    offsetAccountId: idInput.nullish(),
  })
  .strict();
export type SetLoanTermsInput = z.input<typeof setLoanTermsInput>;

/**
 * `loans.setLoanTerms`: records (or replaces) a visible `home_loan` account's terms, audited
 * as one `create`/`update` of `loan_terms` carrying the `accountId`. The account must be a
 * loan the viewer can see (`NotFound` otherwise); a linked offset account must be a visible
 * `offset` account (`Validation`). Returns the stored row.
 */
export function setLoanTerms(ctx: UseCaseContext, input: SetLoanTermsInput): LoanTermsRow {
  const parsed = parseInput(setLoanTermsInput, input);
  return write(ctx, (tx, audit) => {
    const account = tx.accounts.findVisible(ctx.viewer, parsed.accountId);
    if (account === undefined) throw new AppError("NotFound", "Account not found");
    if (account.type !== "home_loan") {
      throw new AppError("Validation", `A ${account.type} account has no loan terms`);
    }
    const offsetAccountId = (parsed.offsetAccountId ?? null) as Id<"Account"> | null;
    if (offsetAccountId !== null) {
      const offset = tx.accounts.findVisible(ctx.viewer, offsetAccountId);
      if (offset === undefined || offset.type !== "offset") {
        throw new AppError("Validation", "The offset account must be a visible offset account");
      }
    }
    const at = formatInstant(ctx.clock.now());
    const before = tx.loans.findTerms(account.id);
    const row: LoanTermsRow = {
      accountId: account.id,
      lender: parsed.lender,
      loanType: parsed.loanType,
      borrowedCents: parsed.borrowedCents,
      startOn: parsed.startOn,
      termMonths: parsed.termMonths,
      repaymentCents: parsed.repaymentCents,
      repaymentCadence: parsed.repaymentCadence,
      comparisonRate: parsed.comparisonRate ?? null,
      yearlyExtraCapCents: parsed.yearlyExtraCapCents ?? null,
      offsetAccountId,
      createdAt: before?.createdAt ?? at,
      updatedAt: at,
    };
    tx.loans.upsertTerms(row);
    audit({
      entity: "loan_terms",
      entityId: row.accountId,
      accountId: row.accountId,
      action: before === undefined ? "create" : "update",
      before: before ?? null,
      after: row,
    });
    return row;
  });
}
