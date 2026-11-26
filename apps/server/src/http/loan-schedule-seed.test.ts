// Verification test for story 14.1 on the default seed: the seeded "Fortnightly home loan"
// carries terms and a two-row rate series, and GET /api/accounts/:id/loan-schedule answers
// the detail page's figures on the seed's today, pinned to hand-computed values ($600,000.00
// borrowed, $2,000.00 a fortnight at 6%, 6.5% from today). A terms-free loan and an account
// the viewer cannot see both answer 404, and the seeded write left audit rows behind.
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

function accountIdByName(name: string): string {
  const row = db.prepare("SELECT id FROM account WHERE name = ?").get(name) as { id: string };
  return row.id;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-loan-schedule-seed-"));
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

async function get(path: string, user = "user-a"): Promise<{ status: number; body: any }> {
  const res = await app.request(`http://localhost:3000${path}`, {
    headers: { cookie: `session=${user}` },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

describe("GET /api/accounts/:id/loan-schedule on the seeded world", () => {
  const id = () => accountIdByName("Fortnightly home loan");

  it("seeds terms on exactly the tracer loan", () => {
    // The plan's manual check: only the new loan carries terms; "Joint home loan" does not.
    const rows = db
      .prepare(
        "SELECT a.name, t.repayment_cadence FROM loan_terms t JOIN account a ON a.id = t.account_id",
      )
      .all();
    expect(rows).toEqual([{ name: "Fortnightly home loan", repayment_cadence: "fortnightly" }]);
  });

  it("answers the hand-computed schedule figures", async () => {
    const { status, body } = await get(`/api/accounts/${id()}/loan-schedule`);
    expect(status).toBe(200);
    expect(body.accountName).toBe("Fortnightly home loan");
    expect(body.schedule).not.toBeNull();
    expect(body.schedule.terms).toMatchObject({
      lender: "Harbour Bank",
      loanType: "principal_and_interest",
      borrowedCents: 60_000_000,
      startOn: "2026-01-15",
      termMonths: 360,
      repaymentCents: 200_000,
      repaymentCadence: "fortnightly",
      comparisonRate: "6.42",
    });
    expect(body.schedule.rateChanges).toEqual([
      { effectiveFrom: "2026-01-15", rate: "6" },
      { effectiveFrom: "2026-07-15", rate: "6.5" },
    ]);
    expect(body.schedule.currentRate).toBe("6.5");
    // 200000 × 26 ÷ 12 = 433333.33… → half-even cents.
    expect(body.schedule.monthlyRepaymentCents).toBe(433_333);
    // Six months of the 6% fortnightly walk; same pins as packages/app loans.test.ts.
    expect(body.schedule.stillOwedCents).toBe(59_077_213);
    expect(body.schedule.repaidPercent).toBe(2);
    expect(body.schedule.nextDueDate).toBe("2026-07-16");
    expect(body.schedule.payoffDate).toBe("2047-04-15");
    // The full walk: 256 monthly steps to payoff; every cent of projected interest, and the
    // part of it that rows after the seed's today still has to run.
    expect(body.schedule.monthsToPayoff).toBe(256);
    expect(body.schedule.totalInterestCents).toBe(50_619_012);
    expect(body.schedule.interestStillToPayCents).toBe(48_508_468);
    // Interest paid stays null until loan interest entries (story 14.2).
    expect(body.schedule.interestPaidCents).toBeNull();
    // The month-by-month rows stay off the wire until story 14.3.
    expect(body.schedule.rows).toBeUndefined();
  });

  it("matches the seed module's own expectations", async () => {
    // The home-loan module's expectations are the generator's contract; the route readback
    // is the loader's. One must equal the other, or the seed file lies about its world.
    const { body } = await get(`/api/accounts/${id()}/loan-schedule`);
    const expectation = (key: string): unknown => seed.expectations[`home-loan.${key}`];
    expect(body.accountName).toBe("Fortnightly home loan");
    expect(body.schedule.terms.borrowedCents).toBe(expectation("borrowedCents"));
    expect(body.schedule.terms.startOn).toBe(expectation("startOn"));
    expect(body.schedule.terms.repaymentCents).toBe(expectation("repaymentCents"));
    expect(body.schedule.terms.repaymentCadence).toBe(expectation("repaymentCadence"));
    expect(body.schedule.monthlyRepaymentCents).toBe(expectation("monthlyEquivalentCents"));
    expect(body.schedule.currentRate).toBe(expectation("currentRate"));
    expect(body.schedule.rateChanges).toEqual(expectation("rateChanges"));
  });

  it("answers the co-owner with identical bytes", async () => {
    const a = await get(`/api/accounts/${id()}/loan-schedule`, "user-a");
    const b = await get(`/api/accounts/${id()}/loan-schedule`, "user-b");
    expect(b.status).toBe(200);
    expect(JSON.stringify(b.body)).toBe(JSON.stringify(a.body));
  });

  it("offers the terms message for a terms-free loan; 404s what is not a visible loan", async () => {
    // The plan's matrix: a terms-free home loan is 200 with `schedule: null`, not an error.
    const bare = await get(`/api/accounts/${accountIdByName("Joint home loan")}/loan-schedule`);
    expect(bare.status).toBe(200);
    expect(bare.body.schedule).toBeNull();
    expect(
      (await get(`/api/accounts/${accountIdByName("Person A private")}/loan-schedule`, "user-b"))
        .status,
    ).toBe(404);
    // A non-loan account is 404 too.
    expect(
      (await get(`/api/accounts/${accountIdByName("Joint everyday")}/loan-schedule`)).status,
    ).toBe(404);
  });

  it("left audit rows behind from the seeded writes", () => {
    const count = (entity: string) =>
      db.prepare("SELECT count(*) AS n FROM audit_log WHERE entity = ?").get(entity) as {
        n: number;
      };
    expect(count("loan_terms").n).toBe(1);
    expect(count("loan_rate_change").n).toBe(2);
  });
});
