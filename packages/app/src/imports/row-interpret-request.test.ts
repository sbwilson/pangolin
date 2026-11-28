// The `row_interpret` schema and prompt builder (story 14.6): one flat proposal object whose
// required fields depend on `kind` — so a stored proposal without `kind` still parses as the
// transaction it was before the story — and the AD-6 gates around the built prompt.
import { describe, expect, it } from "vitest";
import { AppError } from "../errors.ts";
import { buildRowInterpretRequest, rowInterpretProposalSchema } from "./row-interpret-request.ts";

const transaction = { postedOn: "2026-09-02", amountCents: -1200, description: "BOOKSTORE" };
const rateChange = { kind: "rate_change", ratePercent: "5.99", effectiveFrom: "2026-11-01" };

describe("rowInterpretProposalSchema", () => {
  it("accepts a transaction with its fields, with or without a kind", () => {
    expect(rowInterpretProposalSchema.safeParse(transaction).success).toBe(true);
    expect(
      rowInterpretProposalSchema.safeParse({ kind: "transaction", ...transaction }).success,
    ).toBe(true);
  });

  it("accepts a rate change with a decimal-string rate and a real day", () => {
    expect(rowInterpretProposalSchema.safeParse(rateChange).success).toBe(true);
  });

  it("refuses a rate change missing or malformed in its rate or day", () => {
    expect(
      rowInterpretProposalSchema.safeParse({ kind: "rate_change", effectiveFrom: "2026-11-01" })
        .success,
    ).toBe(false);
    expect(
      rowInterpretProposalSchema.safeParse({ kind: "rate_change", ratePercent: "5.99" }).success,
    ).toBe(false);
    expect(
      rowInterpretProposalSchema.safeParse({
        kind: "rate_change",
        ratePercent: "five",
        effectiveFrom: "2026-11-01",
      }).success,
    ).toBe(false);
    expect(
      rowInterpretProposalSchema.safeParse({
        kind: "rate_change",
        ratePercent: "5.99",
        effectiveFrom: "2026-02-30",
      }).success,
    ).toBe(false);
  });

  it("refuses a transaction — given or implied — missing any of its three fields", () => {
    expect(
      rowInterpretProposalSchema.safeParse({ postedOn: "2026-09-02", description: "X" }).success,
    ).toBe(false);
    expect(
      rowInterpretProposalSchema.safeParse({
        kind: "transaction",
        postedOn: "2026-09-02",
        amountCents: -1,
      }).success,
    ).toBe(false);
    expect(
      rowInterpretProposalSchema.safeParse({ amountCents: -1200, description: "X" }).success,
    ).toBe(false);
  });

  it("refuses an unknown kind", () => {
    expect(rowInterpretProposalSchema.safeParse({ kind: "transfer", ...transaction }).success).toBe(
      false,
    );
  });
});

describe("buildRowInterpretRequest", () => {
  const item = { index: 0, rowId: "r1", rawLine: "VARIABLE RATE CHANGE 5.99% EFF 01/11" };
  const items = [item];

  it("keeps the rate-change option out of a non-loan prompt", () => {
    const built = buildRowInterpretRequest({ items, isLocal: true });
    expect(built.systemPrompt).not.toMatch(/rate_change|home loan/i);
    expect(built.prompt).not.toMatch(/rate_change|home loan/i);
  });

  it("offers the rate-change option for a loan target without naming the account (AD-6)", () => {
    const built = buildRowInterpretRequest({ items, isLocal: true, loanTarget: true });
    expect(built.systemPrompt).toMatch(/home loan/);
    expect(built.systemPrompt).toMatch(/rate_change/);
    expect(built.prompt).toMatch(/rate_change/);
    expect(built.prompt).toContain("VARIABLE RATE CHANGE 5.99% EFF 01/11");
  });

  it("keeps the AD-6 cloud gates: opt-in required, private rows refused", () => {
    expect(() => buildRowInterpretRequest({ items, isLocal: false })).toThrowError(AppError);
    expect(() => buildRowInterpretRequest({ items, isLocal: false, cloudRows: true })).toThrowError(
      AppError,
    );
    expect(() =>
      buildRowInterpretRequest({
        items: [{ ...item, isPrivate: false }],
        isLocal: false,
        cloudRows: true,
        loanTarget: true,
      }),
    ).not.toThrow();
  });
});
