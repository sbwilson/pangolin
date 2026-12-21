// Verification test for stories 15.1 + 15.3, the HB-8 scenarios (entry 4) and the HB-7 owned
// properties (entry 6) on the default seed: POST /api/planning/home-buying answers the
// lender-style hero from shared data only,
// on the seed's today (2026-07-15), and one row per requested scenario. Both
// partners get byte-identical plans, A's private rows are absent from every figure, the route
// computes only (no audit row, nothing stored), and the seeded "Joint credit card" is the one
// account carrying a credit limit. The cents below are hand-computed from the seed:
//   take-home  (385 000 + 320 000 net, fortnightly, both into "Joint everyday") × 26 ÷ 12
//              = 18 330 000 ÷ 12 = 1 527 500 exactly;
//   spending   categorised, shared-beneficiary expenses (the budget suggested-limit read) over
//              the six closed months Jan–Jun 2026: 1 195 779 + 1 397 113 + 1 183 821 +
//              1 133 123 + 1 274 374 + 1 196 773 = 7 380 983 ÷ 6 = 1 230 163.83… → 1 230 164
//              half-even;
//   HEM        fy_config FY2027 (the seed's FY) 5 800 000 ÷ 12 = 483 333.33… → 483 333 a month
//              — below the measured spending, so the assessed living cost is yours;
//   commitment 3.8 % × the "Joint credit card" limit 1 000 000 = 38 000 a month;
//   headroom   1 527 500 − 1 230 164 − 38 000 − rent 0 = 259 336, tested at 6.5 + 3 = 9.5;
//   gross      (520 000 + 430 000 gross, fortnightly) × 26 = 24 700 000 a year; the 6 × cap is
//              148 200 000, far above the walk, so nothing clamps at defaults;
//   hero       the 9.5 % walk's answer, oracle-pinned at 30 841 966 — its `monthsToPayoff`
//              boundary is pinned in the domain and use-case tests; the simple walk
//              stays 47 041 773 — the "Simple calculator" tile figure. The hero's own costs at
//              the scenario rate 6.5 %: repayment 194 943 a month (walk), ×12 ÷ 26 = 89 973.69…
//              → 89 974 a fortnight; left for actual life 1 527 500 − 194 943 = 1 332 557 a
//              month, ×12 ÷ 26 = 615 026.30… → 615 026 a fortnight;
//   deposit    the shared "House deposit" goal — allocated 0 − drawn 0 = 0 (the goal wins over
//              the savings pool simply by existing), so the place line is the bare borrow;
//   rate       "Fortnightly home loan" is the first shared loan with terms; its series says
//              6% from 2026-01-15 and 6.5% from today;
//   pay day    the first shared anchor (A's, 2026-07-03 fortnightly, calendar — no household
//              anchor is set) next falls on 2026-07-17;
//   scenarios  (story HB-8 entry 4) three cards at 6.5 / 7 / 7.5 % over 30 years: tested at
//              +3 pp the walks answer 30 841 966 (9.5 %), 29 551 549 (10 %) and 28 350 814
//              (10.5 %), none near the 148 200 000 cap; their own borrow costs 194 943 /
//              196 608 / 198 234 a month at those rates (walk), leaving 1 332 557 / 1 330 892
//              / 1 329 266 a month — 615 026 / 614 258 / 613 507 a fortnight;
//   stress     (story HB-6 entry 5) one bar per scenario rate plus the hatched row, all on
//              the scenariosBody hero's fixed loan 29 551 549 — min repayments 186 786 (6.5 %),
//              196 608 (7 %, the hero's own), 206 629 (7.5 %) and 259 336 (10 %, by the walk's
//              duality: 29 551 549 is exactly what a 259 336 repayment buys at 10 %, so that
//              loan at 10 % costs 259 336). Off the 1 527 500 take-home the bars leave
//              1 340 714 / 1 330 892 / 1 320 871 / 1 268 164, and the check ends
//              1 268 164 − 1 230 164 = 38 000 — the stress row is always take-home minus the
//              headroom, i.e. assessed living plus the commitment, so the seeded plan survives
//              its jump by exactly the card payment.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIdGenerator, fixedClockAt } from "@pangolin/app";
import { fakeAttachmentStore } from "@pangolin/app/testing/attachment-store";
import {
  createSystemHealthRepo,
  createUnitOfWork,
  type Db,
  loadMigrations,
  migrate,
  openDatabase,
  packageMigrationsDir,
} from "@pangolin/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSeedFile } from "../../scripts/demo-seed.ts";
import { linkSeed } from "../admin/seed.ts";
import { nodeTokens, recoveryCodeHasher } from "../auth/secret.ts";
import { type AppDeps, createApp } from "./app.ts";
import type { AuthGateway } from "./session.ts";

let dir: string;
let db: Db;
let seed: { today: string; expectations: Record<string, unknown> };
let app: ReturnType<typeof createApp>;
let deps: AppDeps;

function fakeGateway(): AuthGateway {
  return {
    handler: async (request) => new Response(`auth:${new URL(request.url).pathname}`),
    getSession: async (headers) => {
      const cookie = headers.get("cookie") ?? "";
      for (const user of ["user-a", "user-b"]) {
        if (cookie.includes(`session=${user}`)) {
          return { session: { userId: user, createdAt: new Date() }, setCookies: [] };
        }
      }
      return { session: null, setCookies: [] };
    },
    signUp: async () => {
      throw new Error("not used");
    },
    recover: async () => {
      throw new Error("not used");
    },
    reEnrol: async () => {
      throw new Error("not used");
    },
  };
}

function addLogins(target: Db): void {
  for (const [user, name, at] of [
    ["user-a", "Alex", "2026-01-01T00:00:00.000Z"],
    ["user-b", "Sam", "2026-01-02T00:00:00.000Z"],
  ] as const) {
    target
      .prepare(
        `INSERT INTO auth_user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at)
         VALUES (?, ?, ?, 0, 1, 'x', 'x')`,
      )
      .run(user, name, `${user}@example.com`);
    target
      .prepare(
        `INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
         VALUES (?, ?, 'k', ?, 0, 'singleDevice', 0)`,
      )
      .run(`pk-${user}`, user, `c-${user}`);
    target
      .prepare(
        `INSERT INTO person (id, user_id, display_name, colour, created_at, updated_at)
         VALUES (?, ?, ?, '#2563eb', ?, ?)`,
      )
      .run(`01J000000000000000000000${user === "user-a" ? "00A" : "00B"}`, user, name, at, at);
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-home-buying-seed-"));
  const file = join(dir, "seed.json");
  generateSeedFile(file);
  const seedJson = readFileSync(file, "utf8");
  seed = JSON.parse(seedJson);
  db = openDatabase(join(dir, "pangolin.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
  addLogins(db);
  const clock = fixedClockAt(seed.today);
  linkSeed(createUnitOfWork(db), { clock, newId: createIdGenerator() }, seedJson);

  deps = {
    systemHealth: createSystemHealthRepo(db),
    uow: createUnitOfWork(db),
    clock,
    newId: createIdGenerator(),
    tokens: nodeTokens,
    codes: recoveryCodeHasher("test-secret"),
    authSecret: "test-secret",
    attachments: fakeAttachmentStore(),
    publicUrl: "http://localhost:3000",
    authn: { kind: "live", gateway: fakeGateway() },
    healthz: { expectedSchemaVersion: loadMigrations(packageMigrationsDir).length, runner: "skip" },
  };
  app = createApp(deps);
}, 120_000);

afterAll(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The one request helper (15.9 finding 1): the Origin the CSRF guard expects, the session
 *  cookie — none when `user` is null — and a JSON body only when one travels. `ask`,
 *  `savePlan`, `listPlans` and the egress walk all ride this, so the headers cannot drift
 *  between them. */
async function api(
  method: string,
  path: string,
  opts: { body?: unknown; user?: string | null } = {},
): Promise<{ status: number; body: any }> {
  const { body, user = "user-a" } = opts;
  const res = await app.request(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(user === null ? {} : { cookie: `session=${user}` }),
      origin: "http://localhost:3000",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** The compute-only ask, with the Origin the CSRF guard expects. */
function ask(body: unknown, user = "user-a"): Promise<{ status: number; body: any }> {
  return api("POST", "/api/planning/home-buying", { body, user });
}

const auditCount = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as { n: number }).n;

/** The row the seed minted for one property name. */
const propertyIdByName = (name: string): string =>
  db.prepare("SELECT id FROM property WHERE name = ?").pluck().get(name) as string;

/** Three cards at 6.5 / 7 / 7.5 %, B selected — B's rate and term duplicate the top level. */
const scenariosBody = {
  annualRatePercent: "7",
  termYears: 30,
  scenarios: [
    { name: "Today's rate", annualRatePercent: "6.5", termYears: 30 },
    { name: "Plus 0.5", annualRatePercent: "7", termYears: 30 },
    { name: "Plus 1", annualRatePercent: "7.5", termYears: 30 },
  ],
};

describe("POST /api/planning/home-buying on the seeded world", () => {
  it("seeds a credit limit on exactly the Joint credit card", () => {
    // Story 15.1 lands the column; the seed names one card and nothing else.
    const rows = db
      .prepare("SELECT name, credit_limit_cents FROM account WHERE credit_limit_cents IS NOT NULL")
      .all();
    expect(rows).toEqual([{ name: "Joint credit card", credit_limit_cents: 1_000_000 }]);
  });

  it("answers the hand-computed lender-style hero from the shared data", async () => {
    const before = auditCount();
    const { status, body } = await ask({});
    expect(status).toBe(200);
    expect(body.asOf).toBe("2026-07-15");
    expect(body.status).toBe("ok");
    expect(body.inputs).toMatchObject({
      takeHomeMonthlyCents: 1_527_500,
      takeHomeFortnightlyCents: 705_000,
      usualSpendingMonthlyCents: 1_230_164,
      depositCents: 0,
      depositSource: "House deposit",
      homeCostsMonthlyCents: 0,
      termYears: 30,
      annualRatePercent: "6.5",
      tags: {
        takeHome: "fromPangolin",
        usualSpending: "fromPangolin",
        deposit: "fromPangolin",
        rate: "fromPangolin",
      },
    });
    expect(body.hero).not.toBeNull();
    // ————— the lender-style hero (story 15.3) —————
    expect(body.lender).toMatchObject({
      bufferPercentagePoints: "3",
      rentIncludedPercent: "80",
      cardRatePercentPerMonth: "3.8",
      dtiMultiple: "6",
      assessmentRatePercent: "9.5",
      hemMonthlyCents: 483_333,
      assessedLivingMonthlyCents: 1_230_164,
      livingCostSource: "yours",
      cardCommitmentMonthlyCents: 38_000,
      headroomMonthlyCents: 259_336,
      dtiCapCents: 148_200_000,
      dtiCapped: false,
      dtiRatioText: "1.2", // 30 841 966 ÷ 24 700 000 = 1.248… → half-even "1.2"
      simpleBorrowCents: 47_041_773,
    });
    // The hero is the 9.5 % walk's oracle answer — its `monthsToPayoff` boundary is pinned in
    // the domain and use-case tests; here it rides the byte-identical route answer.
    expect(body.hero.borrowCents).toBe(30_841_966);
    // Its own costs at the scenario rate: 194 943 a month (the walk's answer for 30 841 966 at
    // 6.5 %), 89 974 a fortnight; left for actual life 1 332 557 a month, 615 026 a fortnight.
    expect(body.hero.repaymentMonthlyCents).toBe(194_943);
    expect(body.hero.repaymentFortnightlyCents).toBe(89_974);
    expect(body.hero.leftForActualLifeMonthlyCents).toBe(1_332_557);
    expect(body.hero.leftForActualLifeFortnightlyCents).toBe(615_026);
    // No deposit sits in the goal, so the "place up to" is the bare borrow.
    expect(body.hero.placeUpToCents).toBe(30_841_966);
    // The calculator defaults to the hero's own figures.
    expect(body.calculator).toEqual({
      amountCents: body.hero.borrowCents,
      annualRatePercent: "6.5",
      repaymentMonthlyCents: 194_943,
      repaymentFortnightlyCents: 89_974,
    });
    // First shared pay anchor: 2026-07-03 fortnightly (calendar) → next pay 2026-07-17.
    expect(body.nextPayDate).toBe("2026-07-17");
    // Without the scenarios array neither the HB-8 rows nor the HB-6 stress view ship: the
    // response carries none of those keys, byte-identical to before they existed.
    expect(JSON.stringify(body)).not.toContain("scenarios");
    expect(JSON.stringify(body)).not.toContain("stress");
    // Compute-only (HB-11): the route leaves no trace in the audit log.
    expect(auditCount()).toBe(before);
  });

  it("answers both partners with the same bytes", async () => {
    const asA = await ask({});
    const asB = await ask({}, "user-b");
    expect(asB.status).toBe(200);
    expect(JSON.stringify(asB.body)).toBe(JSON.stringify(asA.body));
    // The same guard holds for a scenarios body (story HB-8 entry 4): A's private cards and
    // accounts never feed a row, so B reads the identical bytes — the HB-6 stress view too.
    const scenA = await ask(scenariosBody);
    const scenB = await ask(scenariosBody, "user-b");
    expect(scenA.body.stress).toBeDefined();
    expect(JSON.stringify(scenB.body)).toBe(JSON.stringify(scenA.body));
  });

  it("relabels what the body types over, and keeps deriving the rest", async () => {
    const { status, body } = await ask({
      takeHomeFortnightlyCents: 300_000,
      annualRatePercent: "5.5",
    });
    expect(status).toBe(200);
    // 300 000 × 26 ÷ 12 = 650 000 a month, below the derived $12,301.64 spend: no headroom,
    // no hero — but the deposit and spending stay Pangolin's own.
    expect(body.status).toBe("noHeadroom");
    expect(body.hero).toBeNull();
    expect(body.inputs.takeHomeMonthlyCents).toBe(650_000);
    expect(body.inputs.annualRatePercent).toBe("5.5");
    expect(body.inputs.tags).toEqual({
      takeHome: "typed",
      usualSpending: "fromPangolin",
      deposit: "fromPangolin",
      rate: "typed",
    });
    expect(body.calculator.amountCents).toBe(0);
    // The lender view still works its subtraction: 650 000 − 1 230 164 − 38 000 = −618 164.
    expect(body.lender.headroomMonthlyCents).toBe(-618_164);
    expect(body.lender.borrowCents).toBe(0);
  });

  it("moves the hero with every assumption chip", async () => {
    const before = auditCount();
    const base = await ask({});
    expect(base.body.hero.borrowCents).toBe(30_841_966);

    // Buffer → 0: tested at the scenario rate 6.5 % — the same headroom 259 336 walks out
    // 41 029 760 (oracle), still far under the 148 200 000 cap.
    const noBuffer = await ask({ bufferPercentagePoints: "0" });
    expect(noBuffer.body.lender.assessmentRatePercent).toBe("6.5");
    expect(noBuffer.body.lender.serviceableBorrowCents).toBe(41_029_760);
    expect(noBuffer.body.lender.dtiCapped).toBe(false);
    expect(noBuffer.body.hero.borrowCents).toBe(41_029_760);

    // Living-costs override $14,000.00: headroom 1 527 500 − 1 400 000 − 38 000 = 89 500,
    // and the walk answers 10 643 940 (oracle) with the override as the assessed living cost.
    const living = await ask({ livingExpensesMonthlyCents: 1_400_000 });
    expect(living.body.lender.livingCostSource).toBe("override");
    expect(living.body.lender.assessedLivingMonthlyCents).toBe(1_400_000);
    expect(living.body.lender.headroomMonthlyCents).toBe(89_500);
    expect(living.body.hero.borrowCents).toBe(10_643_940);

    // Card rate → 0 %: the 38 000 commitment drops out, headroom is back to 297 336 tested at
    // 9.5 % — 35 361 187 (oracle), above the default hero and below the simple tile.
    const card = await ask({ cardRatePercentPerMonth: "0" });
    expect(card.body.lender.cardCommitmentMonthlyCents).toBe(0);
    expect(card.body.lender.headroomMonthlyCents).toBe(297_336);
    expect(card.body.hero.borrowCents).toBe(35_361_187);

    // DTI → 1×, under the defaults' 1.25 ratio: the hero is the cap exactly — 24 700 000 —
    // and the ratio reads 1.0. Raised to 2× the cap (49 400 000) clears the walk again, so the
    // hero comes off the cap and back onto it.
    const dti = await ask({ dtiMultiple: "1" });
    expect(dti.body.lender.dtiCapCents).toBe(24_700_000);
    expect(dti.body.lender.dtiCapped).toBe(true);
    expect(dti.body.hero.borrowCents).toBe(24_700_000);
    expect(dti.body.lender.dtiRatioText).toBe("1.0");
    const dtiRaised = await ask({ dtiMultiple: "2" });
    expect(dtiRaised.body.lender.dtiCapCents).toBe(49_400_000);
    expect(dtiRaised.body.lender.dtiCapped).toBe(false);
    expect(dtiRaised.body.hero.borrowCents).toBe(30_841_966);

    // Rent → 50 %: no shared rental income exists this entry, so only the chip's own echo
    // moves; every figure rides unchanged (entry 6 wires the figure the rent chip will move).
    const rent = await ask({ rentIncludedPercent: "50" });
    expect(rent.body.lender.rentIncludedPercent).toBe("50");
    const stripRent = (plan: { lender: Record<string, unknown> }) => {
      const { rentIncludedPercent, ...lender } = plan.lender;
      return { ...plan, lender };
    };
    expect(stripRent(rent.body)).toEqual(stripRent(base.body));

    // Every chip rode the same compute-only path (HB-11): still no audit rows.
    expect(auditCount()).toBe(before);
  });

  it("answers hand-pinned scenario rows with the selected one driving the hero", async () => {
    const before = auditCount();
    const { status, body } = await ask(scenariosBody);
    expect(status).toBe(200);
    // B is selected: its 7 % / 30 years duplicate the top level, so the hero rides the 10 %
    // walk's 29 551 549 (header pins) — 196 608 a month, 614 258 a fortnight left for life.
    expect(body.hero.borrowCents).toBe(29_551_549);
    expect(body.hero.repaymentMonthlyCents).toBe(196_608);
    expect(body.hero.leftForActualLifeFortnightlyCents).toBe(614_258);
    // Rows in request order, each at its own rate and term (the header's hand-derived walks):
    // A is the default hero's figure again at 6.5 %, C the 10.5 % walk's at 7.5 %.
    const rows = (planBody: {
      scenarios: {
        name: string;
        annualRatePercent: string;
        repaymentMonthlyCents: number;
        leftForActualLifeFortnightlyCents: number;
      }[];
    }) =>
      planBody.scenarios.map((row) => [
        row.name,
        row.annualRatePercent,
        row.repaymentMonthlyCents,
        row.leftForActualLifeFortnightlyCents,
      ]);
    expect(rows(body)).toEqual([
      ["Today's rate", "6.5", 194_943, 615_026],
      ["Plus 0.5", "7", 196_608, 614_258],
      ["Plus 1", "7.5", 198_234, 613_507],
    ]);
    // The selected scenario's row equals the hero, cent for cent (the Design Notes' equality).
    expect(body.scenarios[1].repaymentMonthlyCents).toBe(body.hero.repaymentMonthlyCents);
    expect(body.scenarios[1].leftForActualLifeFortnightlyCents).toBe(
      body.hero.leftForActualLifeFortnightlyCents,
    );
    // Nothing set, nothing echoed: every row carries `rateVariabilityPercent: null`.
    expect(
      body.scenarios.map((row: { rateVariabilityPercent: unknown }) => row.rateVariabilityPercent),
    ).toEqual([null, null, null]);
    // Still compute-only (HB-11): rows leave no trace either.
    expect(auditCount()).toBe(before);
  });

  it("prices the stress bars on the hero's fixed loan and survives by the card payment", async () => {
    const before = auditCount();
    const { status, body } = await ask(scenariosBody);
    expect(status).toBe(200);
    const stress = body.stress;
    // The hatched row is the lender card's "tests at" figure: 7 + 3 = 10, one decimal.
    expect(stress.stressAnnualRatePercent).toBe("10");
    expect(stress.stressAnnualRatePercent).toBe(body.lender.assessmentRatePercent);
    expect(stress.bufferPercentagePoints).toBe("3");
    // Request-order rows plus the hatched row last, every bar the hero's 29 551 549 (the
    // header's stress note: 186 786 / 196 608 / 206 629 / 259 336 off 1 527 500).
    const bars = (planBody: {
      stress: { rows: { annualRatePercent: string; leftMonthlyCents: number }[] };
    }) => planBody.stress.rows.map((row) => [row.annualRatePercent, row.leftMonthlyCents]);
    expect(bars(body)).toEqual([
      ["6.5", 1_340_714],
      ["7", 1_330_892],
      ["7.5", 1_320_871],
      ["10", 1_268_164],
    ]);
    expect(stress.rows.map((row: { isStress: boolean }) => row.isStress)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    // The check: 1 268 164 − 1 230 164 spending = 38 000 — the stress row is take-home minus
    // the headroom, so the plan survives its jump by exactly the card's monthly payment.
    expect(stress.leftAfterSpendingMonthlyCents).toBe(38_000);
    expect(stress.survivesRateJump).toBe(true);
    // Still compute-only (HB-11).
    expect(auditCount()).toBe(before);
  });

  it("moves the hatched row with the buffer chip and flips the check past the line", async () => {
    const before = auditCount();
    // Buffer → 2 pp: the test rate follows to 9 % and the hero walks at it — 32 230 762,
    // still far under the 148 200 000 cap — so its hatched row costs the headroom 259 336
    // again (the walk's duality) and reads the same 1 268 164, surviving by the same 38 000.
    const two = await ask({ ...scenariosBody, bufferPercentagePoints: "2" });
    expect(two.status).toBe(200);
    expect(two.body.stress.stressAnnualRatePercent).toBe("9");
    expect(two.body.stress.bufferPercentagePoints).toBe("2");
    expect(two.body.lender.assessmentRatePercent).toBe("9");
    expect(two.body.hero.borrowCents).toBe(32_230_762);
    expect(two.body.stress.rows.at(-1)).toEqual({
      annualRatePercent: "9",
      leftMonthlyCents: 1_268_164,
      isStress: true,
    });
    expect(two.body.stress.leftAfterSpendingMonthlyCents).toBe(38_000);
    expect(two.body.stress.survivesRateJump).toBe(true);

    // Living-costs override 400 000: headroom 1 527 500 − 400 000 − 38 000 = 1 089 500 and
    // the 10 % walk's 124 149 415 (under the cap), so the hatched row — the override plus
    // the commitment — leaves 438 000; against the 1 230 164 spending that is 792 164 short
    // a month and the check fails with the shortfall.
    const flipped = await ask({ ...scenariosBody, livingExpensesMonthlyCents: 400_000 });
    expect(flipped.status).toBe(200);
    expect(flipped.body.stress.survivesRateJump).toBe(false);
    expect(flipped.body.stress.rows.at(-1)).toEqual({
      annualRatePercent: "10",
      leftMonthlyCents: 438_000,
      isStress: true,
    });
    expect(flipped.body.stress.leftAfterSpendingMonthlyCents).toBe(-792_164);
    // Every stress ask rode the compute-only path (HB-11): still no audit rows.
    expect(auditCount()).toBe(before);
  });

  it("flips the check on typed home costs — the cushion is exactly the card payment", async () => {
    // Hand derivation: serviceability's headroom takes no home costs (15.3), so the walk's
    // hero stays 29 551 549 however the home-cost field moves; the hatched row costs the
    // headroom 259 336, leaving 1 527 500 − 259 336 − H a month and, after the 1 230 164
    // spending, exactly 38 000 − H — the cushion IS the card commitment. 38 000 survives
    // (≥ 0 passes); a cent more fails by the cent (matrix row "Survives flips", amended
    // 2026-12-07: home costs decouple from the walk, typed spending does not).
    const before = auditCount();
    const at = await ask({ ...scenariosBody, homeCostsMonthlyCents: 38_000 });
    expect(at.status).toBe(200);
    expect(at.body.hero.borrowCents).toBe(29_551_549);
    expect(at.body.stress.rows.at(-1)).toEqual({
      annualRatePercent: "10",
      leftMonthlyCents: 1_230_164,
      isStress: true,
    });
    expect(at.body.stress.leftAfterSpendingMonthlyCents).toBe(0);
    expect(at.body.stress.survivesRateJump).toBe(true);

    const past = await ask({ ...scenariosBody, homeCostsMonthlyCents: 38_001 });
    expect(past.status).toBe(200);
    expect(past.body.stress.rows.at(-1)).toEqual({
      annualRatePercent: "10",
      leftMonthlyCents: 1_230_163,
      isStress: true,
    });
    expect(past.body.stress.leftAfterSpendingMonthlyCents).toBe(-1);
    expect(past.body.stress.survivesRateJump).toBe(false);
    expect(auditCount()).toBe(before);
  });

  it("carries a scenario's rate variability and moves no figure with it", async () => {
    const plain = await ask(scenariosBody);
    const swung = await ask({
      ...scenariosBody,
      scenarios: [
        scenariosBody.scenarios[0],
        scenariosBody.scenarios[1],
        { ...scenariosBody.scenarios[2], rateVariabilityPercent: "1" },
      ],
    });
    expect(swung.status).toBe(200);
    expect(swung.body.scenarios[2].rateVariabilityPercent).toBe("1");
    // Rows and hero byte-identical to the empty-variability answer once the echo drops out —
    // the value is inert this entry, like the 15.3 rent chip.
    const strip = (planBody: { scenarios: Record<string, unknown>[] }): string =>
      JSON.stringify({
        ...planBody,
        scenarios: planBody.scenarios.map(({ rateVariabilityPercent: _v, ...rest }) => rest),
      });
    expect(strip(swung.body)).toBe(strip(plain.body));
  });

  it("refuses a malformed body with 400", async () => {
    const card = { name: "A", annualRatePercent: "6.5", termYears: 30 };
    for (const bad of [
      { annualRatePercent: "six" },
      { bufferPercentagePoints: "-1" },
      { bufferPercentagePoints: "11" },
      { livingExpensesMonthlyCents: 12.5 },
      { livingExpensesMonthlyCents: 10_000_001 },
      { rentIncludedPercent: "101" },
      { cardRatePercentPerMonth: "10.5" },
      { dtiMultiple: "0" },
      { dtiMultiple: "16" },
      // Scenario payloads (story HB-8 entry 4): four is one too many, a name is required, and
      // the plan's matrix rates a 101 % rate, a 0-year term and a 20 pp swing all 400.
      { scenarios: [] },
      { scenarios: [card, card, card, { ...card, name: "D" }] },
      { scenarios: [{ ...card, name: "" }] },
      { scenarios: [{ ...card, annualRatePercent: "101" }] },
      { scenarios: [{ ...card, termYears: 0 }] },
      { scenarios: [{ ...card, rateVariabilityPercent: "20" }] },
    ]) {
      const { status } = await ask(bad);
      expect(status).toBe(400);
    }
  });

  it("asks anonymous callers to sign in", async () => {
    const { status } = await api("POST", "/api/planning/home-buying", { body: {}, user: null });
    expect(status).toBe(401);
  });
});

describe("owned properties on the seeded world (story HB-7 entry 6)", () => {
  /**
   * Hand arithmetic on the seeded world (today 2026-07-15, CGT estimate rate "39" for FY2027):
   *   Kestrel Lane — value snapshot 86 157 500 (2026-07-15), loan owes 53 258 706; rent
   *     57 500 × 52 ÷ 12 = 249 166.6̄ → 249 167; owned by Alex alone (10 000 bp).
   *     equity 80 % × 86 157 500 = 68 926 000 − 53 258 706 = 15 667 294;
   *     selling costs 2.5 % = 2 153 937.5 → 2 153 938 (half-even); gain 86 157 500
   *     − 2 153 938 − 84 000 000 = 3 562, held since 2025-06-20 → halved 1 781, × 39 %
   *     = 694.59 → 695; proceeds 86 157 500 − 2 153 938 − 53 258 706 − 695 = 30 744 161.
   *   Hawthorne Street — value 78 000 000, loan owes 42 000 000 (no transactions, the opening
   *     snapshot); rent 60 000 × 52 ÷ 12 = 260 000 exactly; Alex alone. equity 62 400 000
   *     − 42 000 000 = 20 400 000; costs 1 950 000; gain 14 050 000 (bought 62 000 000, held
   *     since 2020) halved 7 025 000 × 39 % = 2 739 750; proceeds 78 000 000 − 1 950 000
   *     − 42 000 000 − 2 739 750 = 31 310 250.
   *   Kiama Beach Unit — value 65 000 000, loan owes 30 000 000; rent 50 000 × 52 ÷ 12
   *     = 216 666.6̄ → 216 667; half Alex, half Sam — Σ share 10 000 bp. equity 22 000 000;
   *     costs 1 625 000; gain 13 375 000 (bought 50 000 000 on 2024-06-01, > 12 months) halved
   *     6 687 500 × 39 % = 2 608 125; proceeds 65 000 000 − 1 625 000 − 30 000 000
   *     − 2 608 125 = 30 766 875.
   *   Newtown Flat — Sam's private value account: Alex never sees it; Sam sees a muted row.
   */
  const card = (plan: { properties?: { name: string; muted?: boolean }[] }, name: string) =>
    (plan.properties ?? []).find((p) => p.name === name);

  it("ships no properties view for a body without the key", async () => {
    const { body } = await ask({});
    expect(body.properties).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("properties");
  });

  it("lists the shared cards oldest-first with hand-computed cents", async () => {
    const before = auditCount();
    const { status, body } = await ask({ properties: [] });
    expect(status).toBe(200);
    // Kestrel Lane leads (its row predates the HB-7 demos); Sam's private flat is not here.
    expect(body.properties.map((p: { name: string }) => p.name)).toEqual([
      "Kestrel Lane",
      "Hawthorne Street",
      "Kiama Beach Unit",
    ]);
    expect(card(body, "Kestrel Lane")).toEqual({
      id: propertyIdByName("Kestrel Lane"),
      name: "Kestrel Lane",
      kind: "investment",
      valueCents: 86_157_500,
      loanBalanceCents: 53_258_706,
      rentMonthlyCents: 249_167,
      shareBp: 10_000,
      ownerLabel: "Alex",
      equityCents: 15_667_294,
      sellingCostsCents: 2_153_938,
      cgtCents: 695,
      saleProceedsCents: 30_744_161,
    });
    expect(card(body, "Hawthorne Street")).toEqual({
      id: propertyIdByName("Hawthorne Street"),
      name: "Hawthorne Street",
      kind: "investment",
      valueCents: 78_000_000,
      loanBalanceCents: 42_000_000,
      rentMonthlyCents: 260_000,
      shareBp: 10_000,
      ownerLabel: "Alex",
      equityCents: 20_400_000,
      sellingCostsCents: 1_950_000,
      cgtCents: 2_739_750,
      saleProceedsCents: 31_310_250,
    });
    // The half-each owners read as one 10 000 bp share line naming both partners.
    expect(card(body, "Kiama Beach Unit")).toEqual({
      id: propertyIdByName("Kiama Beach Unit"),
      name: "Kiama Beach Unit",
      kind: "investment",
      valueCents: 65_000_000,
      loanBalanceCents: 30_000_000,
      rentMonthlyCents: 216_667,
      shareBp: 10_000,
      ownerLabel: "Alex & Sam",
      equityCents: 22_000_000,
      sellingCostsCents: 1_625_000,
      cgtCents: 2_608_125,
      saleProceedsCents: 30_766_875,
    });
    // Compute-only (HB-11): the view leaves no audit row.
    expect(auditCount()).toBe(before);
  });

  it("shows Sam her private flat as a muted card and every shared byte unchanged", async () => {
    const before = auditCount();
    const asA = await ask({ properties: [] });
    const asB = await ask({ properties: [] }, "user-b");
    // Name and mute flag only — no figures — and last in the list.
    expect(asB.body.properties.at(-1)).toEqual({
      id: propertyIdByName("Newtown Flat"),
      name: "Newtown Flat",
      muted: true,
    });
    expect(asA.body.properties.some((p: { name: string }) => p.name === "Newtown Flat")).toBe(
      false,
    );
    // The shared cards are byte-identical between the partners (AD-28, muted rows aside)…
    const shared = (plan: { properties?: unknown[] }) =>
      JSON.stringify(
        (plan.properties ?? []).filter((p) => (p as { muted?: boolean }).muted !== true),
      );
    expect(shared(asB.body)).toBe(shared(asA.body));
    // …and the muted card is the only viewer-dependent content in the whole response.
    const strip = (plan: Record<string, unknown>) =>
      JSON.stringify({ ...plan, properties: undefined });
    expect(strip(asB.body)).toBe(strip(asA.body));
    expect(auditCount()).toBe(before);
  });

  it("an equity pick moves the walk and the place line by hand-derived cents", async () => {
    const before = auditCount();
    const { status, body } = await ask({
      properties: [{ id: propertyIdByName("Hawthorne Street"), choice: "equity" }],
    });
    expect(status).toBe(200);
    // Take-home 1 527 500 + rent 260 000, less spending 1 230 164, the card's 38 000, the
    // Hawthorne loan's 300 000 monthly repayment and the excluded 20 % of rent (52 000):
    // net −92 000 over the seeded 259 336.
    expect(body.lender.headroomMonthlyCents).toBe(167_336);
    // HB-5: left-for-actual-life rides the pay-anchor take-home — the rent moved the walk only.
    expect(body.hero.leftForActualLifeMonthlyCents).toBe(
      1_527_500 - body.hero.repaymentMonthlyCents,
    );
    // The place line carries the share-scaled equity on top of whatever the walk borrowed.
    expect(body.hero.placeUpToCents).toBe(body.hero.borrowCents + 20_400_000);
    expect(auditCount()).toBe(before);
  });

  it("a sell pick banks the proceeds and moves no walking figure", async () => {
    const before = auditCount();
    const { status, body } = await ask({
      properties: [{ id: propertyIdByName("Kiama Beach Unit"), choice: "sell" }],
    });
    expect(status).toBe(200);
    // No rent, no repayment — the lender view is the plain seeded one, hero 30 841 966.
    expect(body.lender.headroomMonthlyCents).toBe(259_336);
    expect(body.hero.borrowCents).toBe(30_841_966);
    expect(body.hero.placeUpToCents).toBe(30_841_966 + 30_766_875);
    expect(auditCount()).toBe(before);
  });

  it("scenario rows walk their own choices; the hero follows the top level", async () => {
    const before = auditCount();
    const plain = { name: "Plain", annualRatePercent: "6.5", termYears: 30 };
    const { status, body } = await ask({
      scenarios: [
        plain,
        {
          ...plain,
          name: "Sell",
          properties: [{ id: propertyIdByName("Kiama Beach Unit"), choice: "sell" }],
        },
        {
          ...plain,
          name: "Equity",
          properties: [{ id: propertyIdByName("Hawthorne Street"), choice: "equity" }],
        },
      ],
    });
    expect(status).toBe(200);
    const [plainRow, sellRow, equityRow] = body.scenarios;
    // Selling moves the walk not at all: same rate, same loan, same repayment.
    expect(sellRow.repaymentMonthlyCents).toBe(plainRow.repaymentMonthlyCents);
    // The equity pick's net −92 000 of headroom borrows less, so it repays less at 6.5 %.
    expect(equityRow.repaymentMonthlyCents).toBeLessThan(plainRow.repaymentMonthlyCents);
    // The hero followed the (choiceless) top level, exactly the plain default hero again.
    expect(body.hero.borrowCents).toBe(30_841_966);
    expect(auditCount()).toBe(before);
  });

  it("the stress table prices the hero's choices-inclusive loan", async () => {
    const before = auditCount();
    const { status, body } = await ask({
      scenarios: [{ name: "Plain", annualRatePercent: "6.5", termYears: 30 }],
      properties: [{ id: propertyIdByName("Hawthorne Street"), choice: "equity" }],
    });
    expect(status).toBe(200);
    // Hand reasoning (home-buying.ts:884-897): stressLoanCents is max(heroBorrowCents, 0) —
    // the equity walk's own borrow — and leftAtRate("6.5") subtracts repaymentFor(that loan,
    // "6.5", 360 months) from the same takeHome and homeCosts the hero subtracts at line
    // 781-782. Same function, same inputs: the row at the hero's own rate IS the hero figure,
    // cent for cent. The choice's −92 000 of headroom rides through the loan, nothing else.
    const heroRow = body.stress.rows.find((r: { isStress: boolean }) => !r.isStress);
    expect(heroRow.annualRatePercent).toBe("6.5");
    expect(heroRow.leftMonthlyCents).toBe(body.hero.leftForActualLifeMonthlyCents);
    // And the base stayed the pay anchor: rent of 260 000 a month moved the WALK (headroom,
    // hence the loan above) but never the left-for-actual-life display (HB-5), so with the
    // seeded homeCosts at 0 the hero's line is exactly take-home minus repayment.
    expect(body.hero.leftForActualLifeMonthlyCents).toBe(
      1_527_500 - body.hero.repaymentMonthlyCents,
    );
    expect(auditCount()).toBe(before);
  });

  it("refuses malformed property-choice bodies with 400", async () => {
    const before = auditCount();
    for (const bad of [
      { properties: "not an array" },
      { properties: [{ id: "x", choice: "hold" }] },
      { properties: [{ id: "", choice: "equity" }] },
      { properties: [{ id: "01JNOSUCHPROPERTY", choice: "equity", note: "hi" }] },
      {
        scenarios: [
          {
            name: "A",
            annualRatePercent: "6.5",
            termYears: 30,
            properties: [{ choice: "sell" }],
          },
        ],
      },
    ]) {
      const { status } = await ask(bad);
      expect(status).toBe(400);
    }
    expect(auditCount()).toBe(before);
  });
});

// ———— Saved plans on the seeded world (story HB-9 entry 7) ————
// The tests below share one database, run in order, and count rows rather than assert exact
// lists — no delete route exists, so the world only ever grows. Names are unique per test.
// The cents reuse the pins above: default hero 30 841 966 at the seeded 6.5 %; the equity
// pick on Hawthorne Street moves the walk by its hand-computed −92 000 of headroom.
describe("saved plans on the seeded world (story HB-9 entry 7)", () => {
  /** The save ask — a real write, so it posts the Origin the CSRF guard expects. */
  const savePlan = (body: unknown, user = "user-a") =>
    api("POST", "/api/planning/home-plans", { body, user });

  const listPlans = (user = "user-a") => api("GET", "/api/planning/home-plans", { user });

  const planRowByName = (name: string) =>
    db
      .prepare(
        "SELECT id, name, created_by, inputs_json, scenarios_json, headline_json, created_at, updated_at, deleted_at FROM home_plan WHERE name = ?",
      )
      .get(name) as
      | {
          id: string;
          name: string;
          created_by: string;
          inputs_json: string;
          scenarios_json: string;
          headline_json: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
        }
      | undefined;

  const triple = (hero: {
    borrowCents: number;
    repaymentMonthlyCents: number;
    leftForActualLifeMonthlyCents: number;
  }) => ({
    borrowCents: hero.borrowCents,
    repaymentMonthlyCents: hero.repaymentMonthlyCents,
    leftForActualLifeMonthlyCents: hero.leftForActualLifeMonthlyCents,
  });

  it("saves the closed list with the recomputed headline and exactly one audit", async () => {
    const audits = auditCount();
    const { status, body } = await savePlan({ name: "HB-9 first look", inputs: {} });
    expect(status).toBe(201);
    const view = body.plan;
    expect(view.name).toBe("HB-9 first look");
    // Nothing typed: the stored rate is null — a typed value would be the only rate stored.
    expect(view.annualRatePercent).toBeNull();
    expect(view.inputs).toEqual({});
    expect(view.scenarios).toEqual([]);
    // The headline is the LIVE hero the save request itself computed: the hand-pinned default.
    expect(view.headline).toEqual({
      borrowCents: 30_841_966,
      repaymentMonthlyCents: 194_943,
      leftForActualLifeMonthlyCents: 1_332_557,
    });
    // Exactly one `home_plan create` audit rode the insert.
    expect(auditCount()).toBe(audits + 1);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'home_plan' AND action = 'create'",
        )
        .get(),
    ).toEqual({ n: 1 });

    // The row: shared (no person scope), created by Alex, insert-only fields equal.
    const row = planRowByName("HB-9 first look")!;
    expect(row.created_by).toBe("01J00000000000000000000000A");
    expect(row.inputs_json).toBe("{}");
    expect(row.scenarios_json).toBe("[]");
    expect(JSON.parse(row.headline_json)).toEqual(view.headline);
    expect(row.updated_at).toBe(row.created_at);
    expect(row.deleted_at).toBeNull();

    // The list answers the view, newest-first, with the same bytes for both partners (AD-28).
    const asB = await listPlans("user-b");
    expect(asB.status).toBe(200);
    expect(JSON.stringify(asB.body)).toBe(JSON.stringify((await listPlans("user-a")).body));
    expect(asB.body.plans[0].name).toBe("HB-9 first look");
    expect(auditCount()).toBe(audits + 1); // the list reads, never audits
  });

  it("reopens: today's recompute through the stored view equals the saved headline", async () => {
    const before = auditCount();
    const { body } = await listPlans("user-b");
    const view = body.plans.find((p: { name: string }) => p.name === "HB-9 first look");
    // Replaying the stored inputs through the compute route answers the stored triple —
    // reopen needs no endpoint of its own, and B's recalculation is byte-faithful.
    const recomputed = await ask(view.inputs, "user-b");
    expect(recomputed.status).toBe(200);
    expect(triple(recomputed.body.hero)).toEqual(view.headline);
    expect(auditCount()).toBe(before); // the compute stays compute-only
  });

  it("stores the top-level choices with the row, faithful before the flip, dropped after", async () => {
    const hawthorne = propertyIdByName("Hawthorne Street");
    const saveBody = {
      name: "HB-9 top-level equity",
      inputs: { annualRatePercent: "6.5", termYears: 30 },
      scenarios: [{ name: "Plain", annualRatePercent: "6.5", termYears: 30 }],
      properties: [{ id: hawthorne, choice: "equity" }],
    };
    const audits = auditCount();
    const { status, body } = await savePlan(saveBody);
    expect(status).toBe(201);
    const view = body.plan;
    // Loopback #1: the body's top-level `properties` sibling rides the stored inputs JSON.
    expect(view.inputs.properties).toEqual([{ id: hawthorne, choice: "equity" }]);
    expect(auditCount()).toBe(audits + 1);

    // Faithful pre-flip: the saved view replays to exactly the saved headline — the equity
    // pick is in it, so this borrow is below the 30 841 966 the choiceless body answers.
    const pre = await ask({
      annualRatePercent: view.inputs.annualRatePercent,
      termYears: view.inputs.termYears,
      scenarios: view.scenarios,
      properties: view.inputs.properties,
    });
    expect(pre.status).toBe(200);
    expect(triple(pre.body.hero)).toEqual(view.headline);
    expect(view.headline.borrowCents).toBeLessThan(30_841_966);

    // Flip the property's value account private behind the API's back.
    db.prepare(
      "UPDATE account SET is_private = 1 WHERE id = (SELECT value_account_id FROM property WHERE name = 'Hawthorne Street')",
    ).run();

    // The stored row is byte-identical — a flip never rewrites history.
    const listA = await listPlans("user-a");
    const listB = await listPlans("user-b");
    expect(JSON.stringify(listA.body)).toBe(JSON.stringify(listB.body));
    const stored = listA.body.plans.find(
      (p: { name: string }) => p.name === "HB-9 top-level equity",
    );
    expect(JSON.stringify(stored)).toBe(JSON.stringify(view));

    // Today's recompute of that same body now EXCLUDES the choice: it answers the figures a
    // choiceless request gives, while the saved headline above it stands — the page's drop
    // message and comparison come from exactly this diff.
    const post = await ask({
      annualRatePercent: stored.inputs.annualRatePercent,
      termYears: stored.inputs.termYears,
      scenarios: stored.scenarios,
      properties: stored.inputs.properties,
    });
    const bare = await ask({
      annualRatePercent: "6.5",
      termYears: 30,
      scenarios: stored.scenarios,
      // Same view-shape as the replay: an empty choices array asks the `properties` view too.
      properties: [],
    });
    expect(JSON.stringify(post.body)).toBe(JSON.stringify(bare.body));
    expect(triple(post.body.hero)).not.toEqual(stored.headline);
    const sharedNames = post.body.properties
      .filter((p: { muted?: boolean }) => !p.muted)
      .map((p: { name: string }) => p.name);
    expect(sharedNames).not.toContain("Hawthorne Street");

    // The recalculation is the same for both partners on everything that names figures.
    const postB = await ask(
      {
        annualRatePercent: stored.inputs.annualRatePercent,
        termYears: stored.inputs.termYears,
        scenarios: stored.scenarios,
        properties: stored.inputs.properties,
      },
      "user-b",
    );
    expect(triple(postB.body.hero)).toEqual(triple(post.body.hero));

    // Save a change: a second row; the first stays byte-identical underneath.
    const rowsBefore = (db.prepare("SELECT COUNT(*) AS n FROM home_plan").get() as { n: number }).n;
    const savedAgain = await savePlan({
      name: "HB-9 top-level equity v2",
      inputs: { annualRatePercent: "6.75", termYears: 30 },
      scenarios: [{ name: "Plain", annualRatePercent: "6.75", termYears: 30 }],
      properties: [{ id: hawthorne, choice: "equity" }],
    });
    expect(savedAgain.status).toBe(201);
    expect((db.prepare("SELECT COUNT(*) AS n FROM home_plan").get() as { n: number }).n).toBe(
      rowsBefore + 1,
    );
    expect(JSON.stringify(planRowByName("HB-9 top-level equity"))).not.toBeNull();
    const older = JSON.stringify(
      (await listPlans()).body.plans.find(
        (p: { name: string }) => p.name === "HB-9 top-level equity",
      ),
    );
    expect(older).toBe(JSON.stringify(view));
    expect(auditCount()).toBe(audits + 2); // the v2 insert; nothing else wrote
  });

  it("refuses bad saves and the headless planner with 400, storing nothing", async () => {
    const audits = auditCount();
    const rows = (db.prepare("SELECT COUNT(*) AS n FROM home_plan").get() as { n: number }).n;
    for (const bad of [
      { name: "", inputs: {} },
      { name: "x".repeat(81), inputs: {} },
      { inputs: {} },
      { name: "HB-9 bad", inputs: { calculatorAmountCents: 500_000 } },
      { name: "HB-9 bad", inputs: { scenarios: [] } },
      { name: "HB-9 bad", inputs: {}, properties: "no" },
      {
        name: "HB-9 bad",
        inputs: {},
        scenarios: [1, 2, 3, 4].map((n) => ({
          name: `S${n}`,
          annualRatePercent: "6.5",
          termYears: 30,
        })),
      },
      // Spending past the pay cheque: no hero, nothing to store.
      {
        name: "HB-9 overextended",
        inputs: { takeHomeFortnightlyCents: 705_000, usualSpendingMonthlyCents: 9_900_000 },
      },
    ]) {
      const { status } = await savePlan(bad);
      expect(status, JSON.stringify(bad)).toBe(400);
    }
    expect((db.prepare("SELECT COUNT(*) AS n FROM home_plan").get() as { n: number }).n).toBe(rows);
    expect(auditCount()).toBe(audits);
  });

  it("is refused by read-only demo mode with 409, like every persisted POST", async () => {
    const demoApp = createApp({ ...deps, authn: { kind: "demo" } });
    const res = await demoApp.request("http://localhost:3000/api/planning/home-plans", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      body: JSON.stringify({ name: "HB-9 demo", inputs: {} }),
    });
    expect(res.status).toBe(409);
  });
});

// ———— Egress (HB-11): no planner route opens an outbound call ————
// The stubbed-fetch idiom from `app.test.ts`: swap `globalThis.fetch` for a recording thrower,
// walk every planner route, and require the recorder stayed empty. The FY2027 HEM PATCH writes
// the seed's own value (this file's header arithmetic) back, so it moves no data.
describe("planner routes make no outbound call (HB-11)", () => {
  it("walks compute, saved plans, fy-config and cash-flow with fetch stubbed, and records zero calls", async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
      calls.push(String(args[0]));
      throw new Error("HB-11: a planner route opened an outbound call");
    }) as unknown as typeof fetch;
    try {
      const compute = await ask({});
      expect(compute.status).toBe(200);
      const saved = await api("POST", "/api/planning/home-plans", {
        body: { name: "HB-11 egress", inputs: {} },
      });
      expect(saved.status).toBe(201);
      const list = await api("GET", "/api/planning/home-plans", { user: "user-b" });
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).toContain("HB-11 egress");
      const hem = await api("GET", "/api/system/fy-config?fy=2027&key=hem");
      expect(hem.status).toBe(200);
      expect(JSON.stringify(hem.body)).toContain("5800000");
      const patched = await api("PATCH", "/api/system/fy-config", {
        body: { fy: 2027, key: "hem", value: 5800000 },
      });
      expect(patched.status).toBe(200);
      const flow = await api("GET", "/api/reports/cash-flow?from=2026-07-01&to=2026-09-30");
      expect(flow.status).toBe(200);
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });
});

// The refactor sweep (15.9 finding 1): the hoisted `api()` is what every request in this
// file now rides. This pins its contract — the four call shapes it replaced (compute POST
// with a body, unauthenticated POST, save POST, list GET) still answer `{status, body}` and
// the session cookie rides only when a user is named. It adds no cent pins; the header
// byte-identity is proven by the byte-compare tests above riding it unedited.
describe("api() — the one request helper", () => {
  it("answers {status, body} for each shape it replaced", async () => {
    const compute = await ask({});
    expect(compute.status).toBe(200);
    expect((compute.body as { status: string }).status).toBe("ok");

    const anon = await api("POST", "/api/planning/home-buying", { body: {}, user: null });
    expect(anon.status).toBe(401);
    expect((anon.body as { error: { code: string } }).error.code).toBe("Unauthenticated");

    const list = await api("GET", "/api/planning/home-plans", { user: "user-b" });
    expect(list.status).toBe(200);
    expect(Array.isArray((list.body as { plans: unknown[] }).plans)).toBe(true);
  });
});
