// Verification test for stories 15.1 + 15.3 and the HB-8 scenarios (entry 4) on the default
// seed: POST /api/planning/home-buying answers the lender-style hero from shared data only,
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

  const deps: AppDeps = {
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

/** The compute-only ask, with the Origin the CSRF guard expects. */
async function ask(body: unknown, user = "user-a"): Promise<{ status: number; body: any }> {
  const res = await app.request("http://localhost:3000/api/planning/home-buying", {
    method: "POST",
    headers: {
      cookie: `session=${user}`,
      origin: "http://localhost:3000",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const auditCount = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as { n: number }).n;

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
    const res = await app.request("http://localhost:3000/api/planning/home-buying", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });
});
