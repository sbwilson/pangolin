// Verification test for story 15.1 on the default seed: POST /api/planning/home-buying answers
// the borrowing hero from shared data only, on the seed's today (2026-07-15). Both partners get
// byte-identical plans, A's private rows are absent from every figure, the route computes only
// (no audit row, nothing stored), and the seeded "Joint credit card" is the one account carrying
// a credit limit. The cents below are hand-computed from the seed:
//   take-home  (385 000 + 320 000 net, fortnightly, both into "Joint everyday") × 26 ÷ 12
//              = 18 330 000 ÷ 12 = 1 527 500 exactly;
//   spending   categorised, shared-beneficiary expenses (the budget suggested-limit read) over
//              the six closed months Jan–Jun 2026: 1 195 779 + 1 397 113 + 1 183 821 +
//              1 133 123 + 1 274 374 + 1 196 773 = 7 380 983 ÷ 6 = 1 230 163.83… → 1 230 164
//              half-even;
//   deposit    the shared "House deposit" goal — allocated 0 − drawn 0 = 0 (the goal wins over
//              the savings pool simply by existing);
//   rate       "Fortnightly home loan" is the first shared loan with terms; its series says
//              6% from 2026-01-15 and 6.5% from today;
//   headroom   1 527 500 − 1 230 164 − 0 = 297 336, the hero repayment; what is left for
//              actual life is the usual spending itself, and both fortnights divide exactly:
//              297 336 × 12 ÷ 26 = 137 232, 1 230 164 × 12 ÷ 26 = 567 768;
//   pay day    the first shared anchor (A's, 2026-07-03 fortnightly, calendar — no household
//              anchor is set) next falls on 2026-07-17.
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

describe("POST /api/planning/home-buying on the seeded world", () => {
  it("seeds a credit limit on exactly the Joint credit card", () => {
    // Story 15.1 lands the column; the seed names one card and nothing else.
    const rows = db
      .prepare("SELECT name, credit_limit_cents FROM account WHERE credit_limit_cents IS NOT NULL")
      .all();
    expect(rows).toEqual([{ name: "Joint credit card", credit_limit_cents: 1_000_000 }]);
  });

  it("answers the hand-computed hero from the shared data", async () => {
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
    // The hero repayment is the headroom; the fortnights are ×12÷26 (297 336 → 137 232 and
    // 1 230 164 → 567 768, both exact).
    expect(body.hero.repaymentMonthlyCents).toBe(297_336);
    expect(body.hero.repaymentFortnightlyCents).toBe(137_232);
    expect(body.hero.leftForActualLifeMonthlyCents).toBe(1_230_164);
    expect(body.hero.leftForActualLifeFortnightlyCents).toBe(567_768);
    // Borrow about $470,417.73: the walk's own answer at $2,973.36 a month for 30 years at
    // 6.5% — no deposit is in the goal, so the "place up to" is the bare borrow.
    expect(body.hero.borrowCents).toBe(47_041_773);
    expect(body.hero.placeUpToCents).toBe(47_041_773);
    // The calculator defaults to the hero's own figures.
    expect(body.calculator).toEqual({
      amountCents: body.hero.borrowCents,
      annualRatePercent: "6.5",
      repaymentMonthlyCents: 297_336,
      repaymentFortnightlyCents: 137_232,
    });
    // First shared pay anchor: 2026-07-03 fortnightly (calendar) → next pay 2026-07-17.
    expect(body.nextPayDate).toBe("2026-07-17");
    // Compute-only (HB-11): the route leaves no trace in the audit log.
    expect(auditCount()).toBe(before);
  });

  it("answers both partners with the same bytes", async () => {
    const asA = await ask({});
    const asB = await ask({}, "user-b");
    expect(asB.status).toBe(200);
    expect(JSON.stringify(asB.body)).toBe(JSON.stringify(asA.body));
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
  });

  it("refuses a malformed body with 400", async () => {
    const { status } = await ask({ annualRatePercent: "six" });
    expect(status).toBe(400);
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
