// Story HB-7 (entry 6): the home buying planner's owned properties. The three `property.created`
// rows, the two rate-less `loan.terms.set` rows and the catalogue openings behind them are the
// seed's half of the "Properties you already own" card — `home-buying-seed.test.ts` pins what the
// planner makes of them.
import { describe, expect, it } from "vitest";
import { runSeed } from "../run.ts";
import type { EmittedEvent } from "../world.ts";
import { ACCOUNT_KEYS, OPENING_CENTS } from "./catalogue.ts";
import { defaultModules } from "./index.ts";

const out = runSeed({ modules: defaultModules });
const events = out.events;
const ex = out.expectations;

const of = <T extends EmittedEvent["type"]>(type: T) =>
  events.filter((e): e is Extract<EmittedEvent, { type: T }> => e.type === type);

describe("home-buying-assets", () => {
  it("states the three demo properties, B's flat without a loan or purchase fields", () => {
    const properties = of("property.created").filter((e) => e.module === "home-buying-assets");
    expect(properties.map((p) => p.key)).toEqual(["equity-demo", "sell-demo", "private-flat-b"]);
    expect(properties[0]).toMatchObject({
      name: "Hawthorne Street",
      kind: "investment",
      valueAccount: ACCOUNT_KEYS.equityProperty,
      loanAccount: ACCOUNT_KEYS.equityLoan,
      weeklyRentCents: 60_000,
      purchasePriceCents: 62_000_000,
      purchasedOn: "2020-05-01",
    });
    expect(properties[1]).toMatchObject({
      valueAccount: ACCOUNT_KEYS.sellProperty,
      loanAccount: ACCOUNT_KEYS.sellLoan,
      purchasedOn: "2024-06-01",
    });
    expect(properties[2]).toMatchObject({
      valueAccount: ACCOUNT_KEYS.privatePropertyB,
      loanAccount: null,
      weeklyRentCents: null,
    });
    expect(ex["home-buying-assets.propertyKeys"]).toEqual([
      "equity-demo",
      "sell-demo",
      "private-flat-b",
    ]);
  });

  it("gives the two demo loans terms and deliberately no rate series", () => {
    const terms = of("loan.terms.set").filter((e) => e.module === "home-buying-assets");
    expect(terms.map((t) => t.account)).toEqual([ACCOUNT_KEYS.equityLoan, ACCOUNT_KEYS.sellLoan]);
    expect(terms.every((t) => t.repaymentCadence === "monthly")).toBe(true);
    // The planner's default-rate read follows the FIRST shared home_loan with terms AND a rate —
    // these two must not intercept it, so no rate event ever names them.
    const rated = new Set(
      events
        .filter(
          (e): e is Extract<EmittedEvent, { type: "loan.rate-change.created" }> =>
            e.type === "loan.rate-change.created",
        )
        .map((e) => e.account),
    );
    expect(rated.has(ACCOUNT_KEYS.equityLoan)).toBe(false);
    expect(rated.has(ACCOUNT_KEYS.sellLoan)).toBe(false);
  });

  it("balances open at the pinned cents and never move", () => {
    const recorded = of("balance.recorded");
    for (const account of [
      ACCOUNT_KEYS.equityProperty,
      ACCOUNT_KEYS.equityLoan,
      ACCOUNT_KEYS.sellProperty,
      ACCOUNT_KEYS.sellLoan,
      ACCOUNT_KEYS.privatePropertyB,
    ]) {
      const balances = new Set(
        recorded.filter((s) => s.account === account).map((s) => s.balanceCents),
      );
      expect([...balances]).toEqual([OPENING_CENTS[account]]);
    }
    expect(OPENING_CENTS[ACCOUNT_KEYS.equityProperty]).toBe(78_000_000);
    expect(OPENING_CENTS[ACCOUNT_KEYS.equityLoan]).toBe(-42_000_000);
    expect(OPENING_CENTS[ACCOUNT_KEYS.sellProperty]).toBe(65_000_000);
    expect(OPENING_CENTS[ACCOUNT_KEYS.sellLoan]).toBe(-30_000_000);
  });

  it("owns the equity demo wholly as A, the sale demo half each, the flat privately as B", () => {
    const accounts = of("account.created");
    const equity = accounts.find((a) => a.key === ACCOUNT_KEYS.equityProperty);
    expect(equity?.owners).toEqual([{ person: "person-a", shareBp: 10_000 }]);
    const sell = accounts.find((a) => a.key === ACCOUNT_KEYS.sellProperty);
    expect(sell?.owners).toEqual([
      { person: "person-a", shareBp: 5000 },
      { person: "person-b", shareBp: 5000 },
    ]);
    const flat = accounts.find((a) => a.key === ACCOUNT_KEYS.privatePropertyB);
    expect(flat?.isPrivate).toBe(true);
    expect(flat?.owners).toEqual([{ person: "person-b", shareBp: 10000 }]);
  });
});
