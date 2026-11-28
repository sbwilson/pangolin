import { parseDate } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import { rngFor } from "../rng.ts";
import { runSeed } from "../run.ts";
import { emptyWorld } from "../world.ts";
import { ACCOUNT_KEYS } from "./catalogue.ts";
import { homeLoan } from "./home-loan.ts";
import { defaultModules } from "./index.ts";

const TODAY = "2026-07-15";
/** Today minus the module's six months: the loan has been running, and 6.5% is in force. */
const START = "2026-01-15";

const generate = () =>
  homeLoan.generate(
    emptyWorld("pangolin-v1", parseDate(TODAY)),
    rngFor("pangolin-v1", "home-loan"),
  );

describe("home-loan", () => {
  it("emits the tracer loan's terms, then its starting rate and today's change", () => {
    const { events } = generate();
    expect(events.map((e) => e.type)).toEqual([
      "loan.terms.set",
      "loan.rate-change.created",
      "loan.rate-change.created",
    ]);
    // Every hand-checkable figure of the story's example: $600,000.00, $2,000.00 a fortnight.
    expect(events[0]).toEqual({
      type: "loan.terms.set",
      account: ACCOUNT_KEYS.fortnightlyLoan,
      lender: "Harbour Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: START,
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      comparisonRate: "6.42",
      // Story 14.3: a $10,000.00 a year extras cap, so the chart draws the With-extras line.
      yearlyExtraCapCents: 10_000_00,
      // Story 14.4: linked to the Joint offset, whose balance the projection nets.
      offsetAccount: ACCOUNT_KEYS.offset,
    });
    expect(events.slice(1)).toEqual([
      {
        type: "loan.rate-change.created",
        account: ACCOUNT_KEYS.fortnightlyLoan,
        effectiveFrom: START,
        rate: "6",
      },
      {
        type: "loan.rate-change.created",
        account: ACCOUNT_KEYS.fortnightlyLoan,
        effectiveFrom: TODAY,
        rate: "6.5",
      },
    ]);
    // The Joint home loan stays terms-free: the "% repaid" caption shows only where terms exist.
    const loanEvents = events.filter(
      (e) => e.type === "loan.terms.set" || e.type === "loan.rate-change.created",
    );
    expect(loanEvents).toHaveLength(3);
    expect(loanEvents.every((e) => e.account === ACCOUNT_KEYS.fortnightlyLoan)).toBe(true);
  });

  it("states its expectations from its own events", () => {
    const out = runSeed({ today: TODAY, modules: defaultModules });
    // Story 14.7 added a second loan, so the tracer's own events are selected by account.
    const terms = out.events
      .filter((e) => e.type === "loan.terms.set")
      .find((e) => e.account === ACCOUNT_KEYS.fortnightlyLoan);
    const rateChanges = out.events
      .filter((e) => e.type === "loan.rate-change.created")
      .filter((e) => e.account === ACCOUNT_KEYS.fortnightlyLoan);
    const mine = Object.fromEntries(
      Object.entries(out.expectations).filter(([key]) => key.startsWith("home-loan.")),
    );
    expect(mine).toEqual({
      "home-loan.account": terms?.account,
      "home-loan.startOn": terms?.startOn,
      "home-loan.borrowedCents": terms?.borrowedCents,
      "home-loan.repaymentCents": terms?.repaymentCents,
      "home-loan.repaymentCadence": terms?.repaymentCadence,
      // 200000 × 26 ÷ 12 = 433333.33… → half-even → 433333.
      "home-loan.monthlyEquivalentCents": 433_333,
      // 60000000 × 6 ÷ 1200: the first month's interest, below the repayment.
      "home-loan.firstMonthInterestCents": 300_000,
      "home-loan.currentRate": "6.5",
      "home-loan.yearlyExtraCapCents": 10_000_00,
      "home-loan.rateChanges": rateChanges.map((r) => ({
        effectiveFrom: r.effectiveFrom,
        rate: r.rate,
      })),
    });
    expect(out.expectations["home-loan.rateChanges"]).toEqual([
      { effectiveFrom: START, rate: "6" },
      { effectiveFrom: TODAY, rate: "6.5" },
    ]);
  });

  it("needs the accounts module for its loan account", () => {
    expect(homeLoan.dependsOn).toEqual(["institutions-and-accounts"]);
  });
});
