// Add a loan by hand (story 14.5): one save that creates a `home_loan` account, its terms and
// its starting rate — the first `loan_rate_change` row, effective from the terms' `start_on`.
// A composite service-layer use case: it nests the existing audited use cases in one
// `ctx.uow.transaction` (savepoints on SQLite, as in `applySeed`), so each still stamps its own
// `create` audit row (AD-1) and a failure anywhere persists nothing. The terms are walked with
// `mortgageSchedule` *before* anything is written — a loan whose repayment cannot cover the
// first month's interest is refused here rather than stored for the detail page to 400 on.
import { mortgageSchedule } from "@pangolin/domain";
import type { Id } from "@pangolin/shared";
import { parseDate } from "@pangolin/shared/temporal";
import { z } from "zod";
import { createAccount } from "../accounts/create-account.ts";
import { ownersInput, validateOwners } from "../accounts/inputs.ts";
import type { UseCaseContext } from "../context.ts";
import { AppError, parseInput } from "../errors.ts";
import { dayInput } from "../inputs.ts";
import { LOAN_TYPES, REPAYMENT_CADENCES } from "../ports/unit-of-work.ts";
import { addLoanRateChange } from "./loan-rate-change.ts";
import { monthlyEquivalentCents } from "./loan-schedule.ts";
import { ratePercentInput, setLoanTerms } from "./loan-terms.ts";

export const addLoanByHandInput = z
  .object({
    name: z.string().trim().min(1, { message: "Enter a name" }).max(100),
    lender: z.string().trim().min(1, { message: "Enter the lender" }).max(120),
    loanType: z.enum(LOAN_TYPES),
    /** The starting annual rate as a decimal-string percent (`"6"` is 6% p.a., never a float). */
    rate: ratePercentInput,
    /** The nominal term in months; the same 1200-month ceiling `mortgageSchedule` enforces. */
    termMonths: z.int().min(1).max(1200),
    startOn: dayInput,
    /** What is owed at `startOn`, positive cents; stored as the borrowed amount (Q2-A). */
    borrowedCents: z.int().positive(),
    /** The real per-period repayment for `repaymentCadence`, positive cents (Q1-A). */
    repaymentCents: z.int().positive(),
    repaymentCadence: z.enum(REPAYMENT_CADENCES),
    owners: ownersInput,
  })
  .strict();
export type AddLoanByHandInput = z.input<typeof addLoanByHandInput>;

/**
 * `loans.addLoanByHand`: creates a home loan from terms typed by hand — the `home_loan`
 * account (never private; privacy edits happen later in AccountSheet), its `loan_terms` and
 * its starting `loan_rate_change` — in one transaction, audited by the three use cases it
 * nests and by nothing else. The owner rules are `validateOwners`; terms the projection could
 * never walk (a repayment below the first month's interest, a walk past 1200 months) are
 * refused with `Validation` before anything is written. Returns the new account's ID.
 */
export function addLoanByHand(ctx: UseCaseContext, input: AddLoanByHandInput): Id<"Account"> {
  const parsed = parseInput(addLoanByHandInput, input);
  validateOwners(parsed.owners, false, ctx.viewer);
  // The same walk the loan detail runs (see the RangeError→Validation guard in
  // `loan-schedule.ts`), asked at the write boundary so the sheet never creates a loan whose
  // detail page refuses. Extras, offset and later rate changes are absent, as in a new loan.
  try {
    mortgageSchedule({
      principalCents: parsed.borrowedCents,
      annualRatePercent: parsed.rate,
      monthlyRepaymentCents: monthlyEquivalentCents(parsed.repaymentCadence, parsed.repaymentCents),
      startDate: parseDate(parsed.startOn),
    });
  } catch (error) {
    if (error instanceof RangeError) throw new AppError("Validation", error.message);
    throw error;
  }
  return ctx.uow.transaction(() => {
    const accountId = createAccount(ctx, {
      name: parsed.name,
      type: "home_loan",
      currency: "AUD",
      isPrivate: false,
      owners: parsed.owners,
    });
    setLoanTerms(ctx, {
      accountId,
      lender: parsed.lender,
      loanType: parsed.loanType,
      borrowedCents: parsed.borrowedCents,
      startOn: parsed.startOn,
      termMonths: parsed.termMonths,
      repaymentCents: parsed.repaymentCents,
      repaymentCadence: parsed.repaymentCadence,
    });
    // The starting rate: safe right after `setLoanTerms` inside this transaction — the terms
    // exist, `startOn` is the earliest effective day, and a new account has no other changes.
    addLoanRateChange(ctx, { accountId, effectiveFrom: parsed.startOn, rate: parsed.rate });
    return accountId;
  });
}
