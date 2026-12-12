// `planning.homePlans` (story HB-9 entry 7): saving a home-buying plan stores the typed inputs
// (top-level property choices folded in), the scenario cards and the headline triple the server
// recomputes during the save — nothing else (D4). Writes are insert-only audits; the list is
// byte-identical for both partners (AD-28). The headline assertions compare against `homeBuying`
// run on the same chair in the same test, so a drift between what is stored and what is computed
// fails here; the seed test pins the absolute cents.
import type { Id } from "@pangolin/shared";
import { Temporal } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import { AppError } from "../errors.ts";
import type {
  AccountOwnerRow,
  AccountRow,
  PayAnchorRow,
  PersonRow,
} from "../ports/unit-of-work.ts";
import { systemViewer } from "../system-viewer.ts";
import { manualClock, memoryContext } from "../testing/fixtures.ts";
import { personViewer } from "../viewer.ts";
import { homeBuying } from "./home-buying.ts";
import { homePlanSaveInput, listHomePlans, saveHomePlan } from "./home-plans.ts";

const T = "2026-01-01T09:00:00Z";
const AUTH = Temporal.Instant.from(T);
const A = "person-a" as Id<"Person">;
const B = "person-b" as Id<"Person">;

const account = (id: string, type: AccountRow["type"], isPrivate: boolean): AccountRow => ({
  id: id as Id<"Account">,
  name: id,
  type,
  currency: "AUD",
  isPrivate,
  institutionId: null,
  openedOn: null,
  closedOn: null,
  isSavings: false,
  lowBalanceThresholdCents: 0,
  creditLimitCents: null,
  createdAt: T,
  updatedAt: T,
});

const owner = (accountId: string, personId: string, shareBp: number): AccountOwnerRow => ({
  accountId: accountId as Id<"Account">,
  personId: personId as Id<"Person">,
  shareBp,
  createdAt: T,
  updatedAt: T,
});

const payAnchor = (
  personId: Id<"Person">,
  accountId: string,
  expectedNetCents: number,
): PayAnchorRow => ({
  id: `anchor-${personId}` as Id<"PayAnchor">,
  personId,
  accountId: accountId as Id<"Account">,
  cadence: "fortnightly",
  dayOfMonth: null,
  anchorDate: "2026-07-01",
  alignment: "calendar",
  expectedNetCents,
  expectedGrossCents: expectedNetCents + 50_000,
  createdAt: T,
  updatedAt: T,
});

/**
 * The chair: both partners paid fortnightly ($3,850 + $3,200 net) into shared "everyday", no
 * loan (so the rate falls back), no goal and no pool (deposit 0), clock 2026-07-15 — the same
 * shape the homeBuying tests drive, trimmed to what the hero reads.
 */
function seeded() {
  const clock = manualClock("2026-07-15T10:00:00Z");
  const { ctx, uow } = memoryContext(personViewer(A, AUTH), clock);
  const person = (id: Id<"Person">, name: string, userId: string): PersonRow => ({
    id,
    displayName: name,
    colour: "#2563eb",
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
    userId,
  });
  uow.state.people = [person(A, "Alex", "user-a"), person(B, "Bailey", "user-b")];
  uow.state.settings = { ...uow.state.settings, householdPayAnchorPersonId: A };
  uow.state.accounts.push(account("everyday", "transaction", false));
  uow.state.accountOwners.push(
    owner("everyday", "person-a", 5000),
    owner("everyday", "person-b", 5000),
  );
  uow.state.payAnchors.push(payAnchor(A, "everyday", 385_000), payAnchor(B, "everyday", 320_000));
  return { ctx, uow, clock };
}

/** The same chair as the other partner: one uow, a second viewer. */
function asPartner(ctx: ReturnType<typeof seeded>["ctx"]) {
  return { ...ctx, viewer: personViewer(B, AUTH) };
}

describe("saveHomePlan", () => {
  it("stores the closed list and the recomputed headline, with one audit", () => {
    const { ctx, uow } = seeded();
    const body = {
      name: "  First look  ",
      inputs: { takeHomeFortnightlyCents: 705_000, termYears: 30, annualRatePercent: "6.5" },
    };
    const view = saveHomePlan(ctx, body);

    expect(view.id).toBe("01J00000000000000000000001");
    expect(view.name).toBe("First look");
    expect(view.createdAt).toBe("2026-07-15T10:00:00.000Z");
    expect(view.annualRatePercent).toBe("6.5");
    // The headline equals what `homeBuying` computes from the same inputs in this same world —
    // the store keeps a snapshot of the server's own figure, never a client's.
    const plan = homeBuying(ctx, {
      takeHomeFortnightlyCents: 705_000,
      termYears: 30,
      annualRatePercent: "6.5",
    });
    expect(plan.hero).not.toBeNull();
    expect(view.headline).toEqual({
      borrowCents: plan.hero!.borrowCents,
      repaymentMonthlyCents: plan.hero!.repaymentMonthlyCents,
      leftForActualLifeMonthlyCents: plan.hero!.leftForActualLifeMonthlyCents,
    });

    // One row, insert-only; `created_by` records A; no scenarios stored means `[]`.
    expect(uow.state.homePlans).toHaveLength(1);
    const row = uow.state.homePlans[0]!;
    expect(row.createdBy).toBe(A);
    expect(row.updatedAt).toBe(row.createdAt);
    expect(row.deletedAt).toBeNull();
    expect(JSON.parse(row.scenariosJson)).toEqual([]);
    expect(JSON.parse(row.inputsJson)).toEqual({
      takeHomeFortnightlyCents: 705_000,
      termYears: 30,
      annualRatePercent: "6.5",
    });
    expect(JSON.parse(row.headlineJson)).toEqual(view.headline);

    // Exactly one audit, stamped as a create of the row itself.
    expect(uow.state.audit).toHaveLength(1);
    const [auditRow] = uow.state.audit;
    expect(auditRow!.entity).toBe("home_plan");
    expect(auditRow!.entityId).toBe(view.id);
    expect(auditRow!.action).toBe("create");
    expect(auditRow!.before).toBeNull();
    expect(auditRow!.after).toContain(row.name);
  });

  it("folds the body's top-level property choices into the stored inputs", () => {
    const { ctx, uow } = seeded();
    const view = saveHomePlan(ctx, {
      name: "Equity play",
      inputs: { takeHomeFortnightlyCents: 705_000 },
      scenarios: [
        { name: "Today", annualRatePercent: "6.5", termYears: 30 },
        { name: "Higher", annualRatePercent: "7", termYears: 30, rateVariabilityPercent: "0.5" },
      ],
      properties: [{ id: "prop-haw", choice: "equity" }],
    });
    const stored = uow.state.homePlans[0]!;
    // Loopback #1: the choices are a sibling of `inputs` in the body, folded inside the JSON so
    // the row can replay the exact plan that produced its headline.
    expect(JSON.parse(stored.inputsJson)).toEqual({
      takeHomeFortnightlyCents: 705_000,
      properties: [{ id: "prop-haw", choice: "equity" }],
    });
    expect(JSON.parse(stored.scenariosJson)).toEqual([
      { name: "Today", annualRatePercent: "6.5", termYears: 30 },
      { name: "Higher", annualRatePercent: "7", termYears: 30, rateVariabilityPercent: "0.5" },
    ]);
    // The view carries both back out for a reopen.
    expect(view.inputs.properties).toEqual([{ id: "prop-haw", choice: "equity" }]);
    expect(view.scenarios).toHaveLength(2);
    // A choice for a property the world does not have moves nothing, exactly as in the compute.
    const same = homeBuying(ctx, {
      takeHomeFortnightlyCents: 705_000,
      scenarios: [
        { name: "Today", annualRatePercent: "6.5", termYears: 30 },
        { name: "Higher", annualRatePercent: "7", termYears: 30, rateVariabilityPercent: "0.5" },
      ],
      properties: [{ id: "prop-haw", choice: "equity" }],
    });
    expect(view.headline.borrowCents).toBe(same.hero!.borrowCents);
  });

  it("keeps selectedScenarioName in storage without letting it steer the compute", () => {
    const { ctx, uow } = seeded();
    // `selectedScenarioName` is not a key of `homeBuyingInput`, which is strict — if the save
    // leaked it into the compute call, this would throw instead of saving.
    const view = saveHomePlan(ctx, {
      name: "Card chosen",
      inputs: {
        takeHomeFortnightlyCents: 705_000,
        termYears: 30,
        annualRatePercent: "6.5",
        selectedScenarioName: "Higher",
      },
      scenarios: [
        { name: "Today", annualRatePercent: "6.5", termYears: 30 },
        { name: "Higher", annualRatePercent: "7", termYears: 30 },
      ],
    });
    expect(JSON.parse(uow.state.homePlans[0]!.inputsJson).selectedScenarioName).toBe("Higher");
    expect(view.inputs.selectedScenarioName).toBe("Higher");
  });

  it("rejects a plan whose planner has no hero, writing nothing", () => {
    const { ctx, uow } = seeded();
    // No take-home anywhere — anchors gone, nothing typed: the planner is `empty`, so there
    // is no headline to store.
    uow.state.payAnchors = [];
    uow.state.settings = { ...uow.state.settings, householdPayAnchorPersonId: null };
    expect(() => saveHomePlan(ctx, { name: "Nothing yet", inputs: {} })).toThrowError(AppError);
    try {
      saveHomePlan(ctx, { name: "Nothing yet", inputs: {} });
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("Validation");
    }
    expect(uow.state.homePlans).toEqual([]);
    expect(uow.state.audit).toEqual([]);
  });

  it("rejects a no-headroom plan, writing nothing", () => {
    const { ctx, uow } = seeded();
    // Spending past the pay cheque: headroom is negative, the walk answers no borrow.
    expect(() =>
      saveHomePlan(ctx, {
        name: "Overextended",
        inputs: { takeHomeFortnightlyCents: 705_000, usualSpendingMonthlyCents: 9_900_000 },
      }),
    ).toThrowError(AppError);
    expect(uow.state.homePlans).toEqual([]);
    expect(uow.state.audit).toEqual([]);
  });

  it("refuses malformed bodies the same way the compute route does", () => {
    const { ctx, uow } = seeded();
    const cases: unknown[] = [
      { name: "", inputs: {} },
      { name: "x".repeat(81), inputs: {} },
      { name: "Sneak", inputs: { calculatorAmountCents: 500_000 } },
      { name: "Sneak", inputs: { takeHomeFortnightlyCents: 1 }, scenarios: [] },
      {
        name: "Sneak",
        inputs: {},
        scenarios: [1, 2, 3, 4].map((n) => ({
          name: `S${n}`,
          annualRatePercent: "6.5",
          termYears: 30,
        })),
      },
      { name: "Sneak", inputs: {}, annualRatePercent: "6.5" },
    ];
    for (const body of cases) {
      expect(() => saveHomePlan(ctx, body as never)).toThrowError(AppError);
    }
    expect(uow.state.homePlans).toEqual([]);
    expect(uow.state.audit).toEqual([]);
  });

  it("refuses a non-person viewer", () => {
    const { ctx } = seeded();
    const system = { ...ctx, viewer: systemViewer("cli:test") };
    expect(() =>
      saveHomePlan(system, { name: "Job run", inputs: { takeHomeFortnightlyCents: 705_000 } }),
    ).toThrowError(AppError);
  });

  it("appends a new row on the next save — a change is never an update", () => {
    const { ctx, uow, clock } = seeded();
    const first = saveHomePlan(ctx, {
      name: "First",
      inputs: { takeHomeFortnightlyCents: 705_000 },
    });
    clock.advance(1_000);
    const second = saveHomePlan(ctx, {
      name: "Second",
      inputs: { takeHomeFortnightlyCents: 800_000 },
    });
    expect(uow.state.homePlans).toHaveLength(2);
    expect(uow.state.homePlans.map((r) => r.id)).toEqual([first.id, second.id]);
    expect(uow.state.audit).toHaveLength(2);

    // Newest first on the stored instant.
    const listed = listHomePlans(ctx);
    expect(listed.map((p) => p.name)).toEqual(["Second", "First"]);
    expect(listed.map((p) => p.annualRatePercent)).toEqual([null, null]);
  });

  it("reads identically for both partners (AD-28)", () => {
    const { ctx } = seeded();
    saveHomePlan(ctx, {
      name: "Shared plan",
      inputs: { takeHomeFortnightlyCents: 705_000, annualRatePercent: "6.5" },
      scenarios: [{ name: "Today", annualRatePercent: "6.5", termYears: 30 }],
      properties: [{ id: "prop-1", choice: "sell" }],
    });
    expect(JSON.stringify(listHomePlans(asPartner(ctx)))).toBe(JSON.stringify(listHomePlans(ctx)));
  });
});

describe("listHomePlans", () => {
  it("answers the empty household with no rows and no audit", () => {
    const { ctx, uow } = seeded();
    expect(listHomePlans(ctx)).toEqual([]);
    expect(uow.state.audit).toEqual([]);
  });

  it("parses every stored column back into the view", () => {
    const { ctx, uow } = seeded();
    const saved = saveHomePlan(ctx, {
      name: "Round trip",
      inputs: {
        takeHomeFortnightlyCents: 705_000,
        depositCents: 250_000,
        annualRatePercent: "6.25",
        bufferPercentagePoints: "4",
        selectedScenarioName: "Today",
      },
      scenarios: [{ name: "Today", annualRatePercent: "6.25", termYears: 25 }],
    });
    const [view] = listHomePlans(ctx);
    expect(view).toEqual(saved);
    expect(view!.inputs).toEqual({
      takeHomeFortnightlyCents: 705_000,
      depositCents: 250_000,
      annualRatePercent: "6.25",
      bufferPercentagePoints: "4",
      selectedScenarioName: "Today",
    });
    expect(uow.state.audit).toHaveLength(1); // only the save audited
  });

  it("skips soft-deleted rows even though no route deletes", () => {
    const { ctx, uow, clock } = seeded();
    saveHomePlan(ctx, { name: "Kept", inputs: { takeHomeFortnightlyCents: 705_000 } });
    clock.advance(1_000);
    saveHomePlan(ctx, { name: "Gone", inputs: { takeHomeFortnightlyCents: 705_000 } });
    uow.state.homePlans[1] = { ...uow.state.homePlans[1]!, deletedAt: "2026-07-15T10:00:01Z" };
    expect(listHomePlans(ctx).map((p) => p.name)).toEqual(["Kept"]);
  });
});

describe("homePlanSaveInput", () => {
  it("trims the name and keeps the typed fields it allows", () => {
    const parsed = homePlanSaveInput.parse({
      name: "  Pinned  ",
      inputs: {
        takeHomeFortnightlyCents: 705_000,
        usualSpendingMonthlyCents: 500_000,
        depositCents: 500_000,
        homeCostsMonthlyCents: 12_000,
        termYears: 30,
        annualRatePercent: "6.5",
        bufferPercentagePoints: "3",
        livingExpensesMonthlyCents: 1_000_000,
        rentIncludedPercent: "80",
        cardRatePercentPerMonth: "3.8",
        dtiMultiple: "6",
        selectedScenarioName: "Today",
      },
    });
    expect(parsed.name).toBe("Pinned");
    expect(parsed.inputs.termYears).toBe(30);
    expect(parsed.inputs.dtiMultiple).toBe("6");
  });
});
