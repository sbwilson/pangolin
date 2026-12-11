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

/** A write probe: the same session cookie as `get`, plus the Origin the CSRF guard expects. */
async function send(
  method: "POST" | "DELETE",
  path: string,
  body?: unknown,
  user = "user-a",
): Promise<{ status: number; body: any }> {
  const res = await app.request(`http://localhost:3000${path}`, {
    method,
    headers: {
      cookie: `session=${user}`,
      origin: "http://localhost:3000",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// Story 14.8 seeds twelve entered interest periods on the investment loan, so these probes
// scope to one loan — the tracer by default — to keep watching what happens on it alone.
const interestAuditRows = (account = "Fortnightly home loan") =>
  db
    .prepare(
      `SELECT al.action FROM audit_log al
       JOIN account a ON a.id = al.account_id
       WHERE al.entity = 'loan_interest_entry' AND a.name = ? ORDER BY al.rowid`,
    )
    .pluck()
    .all(account) as string[];

describe("GET /api/accounts/:id/loan-schedule on the seeded world", () => {
  const id = () => accountIdByName("Fortnightly home loan");

  it("seeds terms on exactly the tracer loan and the investment loan", () => {
    // The plan's manual check: only loans carry terms; "Joint home loan" does not. Story 14.7
    // adds the second loan, in monthly cadence. Story HB-7 (entry 6) adds the two rate-less
    // demo loans the home buying planner rides.
    const rows = db
      .prepare(
        "SELECT a.name, t.repayment_cadence FROM loan_terms t JOIN account a ON a.id = t.account_id ORDER BY a.name",
      )
      .all();
    expect(rows).toEqual([
      { name: "Equity demo loan", repayment_cadence: "monthly" },
      { name: "Fortnightly home loan", repayment_cadence: "fortnightly" },
      { name: "Investment property loan", repayment_cadence: "monthly" },
      { name: "Sale demo loan", repayment_cadence: "monthly" },
    ]);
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
    // Story 14.4: the tracer loan is linked to "Joint offset" ($30,500.00 on the seed's
    // today), and its balance is netted out of the interest base of every walk.
    expect(body.schedule.terms.offsetAccountId).toBe(accountIdByName("Joint offset"));
    // Six months of the 6% fortnightly walk, net of the offset; same shape as packages/app
    // loans.test.ts. Interest saved against the unlinked pin (59,077,213¢) by today: $1,096.74.
    expect(body.schedule.stillOwedCents).toBe(58_967_539);
    expect(body.schedule.repaidPercent).toBe(2);
    expect(body.schedule.nextDueDate).toBe("2026-07-16");
    expect(body.schedule.payoffDate).toBe("2045-09-15");
    // The full walk: 237 monthly steps to payoff; every cent of projected interest, and the
    // part of it that rows after the seed's today still has to run.
    expect(body.schedule.monthsToPayoff).toBe(237);
    expect(body.schedule.totalInterestCents).toBe(42_386_916);
    expect(body.schedule.interestStillToPayCents).toBe(40_386_046);
    // Interest paid stays null until loan interest entries (story 14.2).
    expect(body.schedule.interestPaidCents).toBeNull();
    // The month-by-month rows stay off the wire until story 14.3.
    expect(body.schedule.rows).toBeUndefined();
  });

  it("charts the ledger's walk, the projection and the With-extras run", async () => {
    // Story 14.3: the seeded repayment/interest pairs walk the loan down the ledger's actual
    // history. Story 14.4: the projection runs from today's netted balance — the offset is a
    // fact of the projection, not of the loan ledger — and the $10,000.00-a-year cap
    // assumption pays off strictly earlier again.
    const { body } = await get(`/api/accounts/${id()}/loan-schedule`);
    const chart = body.schedule.chart;
    expect(chart.actual).toEqual([
      { date: "2026-01-31", balanceCents: 59_866_667 },
      { date: "2026-02-28", balanceCents: 59_732_667 },
      { date: "2026-03-31", balanceCents: 59_597_997 },
      { date: "2026-04-30", balanceCents: 59_462_654 },
      { date: "2026-05-31", balanceCents: 59_326_634 },
      { date: "2026-06-30", balanceCents: 59_189_934 },
      { date: "2026-07-15", balanceCents: 59_077_213 },
    ]);
    expect(chart.projected[0]).toEqual({ date: "2026-07-15", balanceCents: 58_967_539 });
    expect(chart.projected.at(-1)).toEqual({ date: "2045-09-15", balanceCents: 0 });
    expect(chart.yearlyExtraCapCents).toBe(10_000_00);
    expect(chart.withExtras).not.toBeNull();
    expect(chart.withExtras[0]).toEqual({ date: "2026-07-15", balanceCents: 58_967_539 });
    expect(chart.withExtras.at(-1)).toEqual({
      date: chart.payoffWithExtrasDate,
      balanceCents: 0,
    });
    expect(chart.payoffWithExtrasDate).toBe("2040-09-15");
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
    // One terms row per seeded loan (story 14.1's tracer, story 14.7's investment loan and the
    // HB-7 demo pair), and two rate changes on each of the first two: the tracer's
    // start-and-today pair, and the investment loan's 6.20% at `startOn` plus its 6.70% change
    // (story 14.8 adds the starting row, so the schedule projection matches the entered
    // statements). The HB-7 demo loans deliberately carry no rate series at all.
    expect(count("loan_terms").n).toBe(4);
    expect(count("loan_rate_change").n).toBe(4);
  });
});

// Story 14.2: an interest figure entered off a statement corrects the projection. These run
// after every 14.1 pin above, add one quarter, and remove it again, so the pure pins stay
// meaningful and the roundtrip proves both directions on the same seeded loan.
describe("loan interest entered from a statement (story 14.2)", () => {
  const id = () => accountIdByName("Fortnightly home loan");
  const quarter = { periodStart: "2026-04-01", periodEnd: "2026-06-30", interestCents: 900_000 };

  it("carries no interestEntries key while none are entered", async () => {
    const { body } = await get(`/api/accounts/${id()}/loan-schedule`);
    expect("interestEntries" in body.schedule).toBe(false);
    expect(interestAuditRows()).toEqual([]);
  });

  it("refuses the terms-free loan with the terms message", async () => {
    const { status, body } = await send(
      "POST",
      `/api/accounts/${accountIdByName("Joint home loan")}/loan-interest`,
      quarter,
    );
    expect(status).toBe(400);
    expect(body.error.message).toBe("Add the loan’s rate and term to see the schedule");
  });

  it("refuses a bad period by name and writes nothing", async () => {
    const loan = id();
    const before = await get(`/api/accounts/${loan}/loan-schedule`);
    const bad: Array<
      [{ periodStart: string; periodEnd: string; interestCents?: unknown }, string]
    > = [
      [
        { periodStart: "2026-06-30", periodEnd: "2026-04-01", interestCents: 100 },
        "must end after it starts",
      ],
      [
        { periodStart: "2025-12-01", periodEnd: "2026-01-01", interestCents: 100 },
        "cannot start before the loan starts",
      ],
    ];
    for (const [draft, phrase] of bad) {
      const { status, body } = await send("POST", `/api/accounts/${loan}/loan-interest`, {
        ...quarter,
        ...draft,
      });
      expect(status, JSON.stringify(draft)).toBe(400);
      expect(body.error.message, JSON.stringify(draft)).toContain(phrase);
    }
    // A malformed amount is refused by the schema before anything is read or written.
    for (const interestCents of [-1, 1.5, "900000", null]) {
      const { status } = await send("POST", `/api/accounts/${loan}/loan-interest`, {
        ...quarter,
        interestCents,
      });
      expect(status, String(interestCents)).toBe(400);
    }
    const after = await get(`/api/accounts/${loan}/loan-schedule`);
    expect(after.body).toEqual(before.body);
    expect(interestAuditRows()).toEqual([]);
  });

  it("adds the quarter: 201, the entry as typed, and every tile re-projected from the anchor", async () => {
    const { status, body } = await send("POST", `/api/accounts/${id()}/loan-interest`, quarter);
    expect(status).toBe(201);
    expect(body.entry).toMatchObject({
      accountId: id(),
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      interestCents: 900_000,
      source: "user",
    });

    const { body: read } = await get(`/api/accounts/${id()}/loan-schedule`);
    const facts = read.schedule;
    expect(facts.interestPaidCents).toBe(900_000);
    // The anchored walk: the offset-netted estimate at 2026-04-01 plus the entered $9,000.00
    // less the fortnightly repayments that fell due inside the quarter carry the balance, and
    // the July restart runs from there — story 14.4 nets the offset through the anchor too.
    expect(facts.stillOwedCents).toBe(59_099_695);
    expect(facts.repaidPercent).toBe(2);
    expect(facts.payoffDate).toBe("2045-10-01");
    expect(facts.monthsToPayoff).toBe(236);
    expect(facts.totalInterestCents).toBe(41_876_333);
    expect(facts.interestStillToPayCents).toBe(40_695_323);
    // Story 14.3: the chart's forward lines restart from the corrected balance too.
    expect(facts.chart.projected[0]).toEqual({ date: "2026-07-15", balanceCents: 59_099_695 });
    expect(facts.chart.projected.at(-1)).toEqual({ date: "2045-10-01", balanceCents: 0 });
    expect(facts.chart.withExtras[0]?.balanceCents).toBe(59_099_695);
    expect(facts.interestEntries).toEqual([
      {
        id: body.entry.id,
        periodStart: "2026-04-01",
        periodEnd: "2026-06-30",
        interestCents: 900_000,
        principalCents: 300_000,
        source: "user",
      },
    ]);
    expect(interestAuditRows()).toEqual(["create"]);

    // With the quarter entered, an overlapping period is refused by name and nothing is written.
    const overlap = await send("POST", `/api/accounts/${id()}/loan-interest`, {
      periodStart: "2026-06-01",
      periodEnd: "2026-07-31",
      interestCents: 100,
    });
    expect(overlap.status).toBe(400);
    expect(overlap.body.error.message).toContain(
      "overlaps the entered period 2026-04-01 to 2026-06-30",
    );
    expect(interestAuditRows()).toEqual(["create"]);
  });

  it("answers 404, not 403, for what the viewer cannot see or never was", async () => {
    const hidden = accountIdByName("Person A private");
    // POST the collection path so the answer comes from the visibility guard, not from Hono
    // finding no route; DELETE takes the suffixed path, where the entry id is unknown and the
    // account invisible.
    expect(
      (await send("POST", `/api/accounts/${hidden}/loan-interest`, quarter, "user-b")).status,
    ).toBe(404);
    expect(
      (await send("DELETE", `/api/accounts/${hidden}/loan-interest/whatever`, undefined, "user-b"))
        .status,
    ).toBe(404);
    // A non-loan account reads the same, and so does a foreign or unknown entry id.
    expect(
      (
        await send(
          "POST",
          `/api/accounts/${accountIdByName("Joint everyday")}/loan-interest`,
          quarter,
        )
      ).status,
    ).toBe(404);
    expect((await send("DELETE", `/api/accounts/${id()}/loan-interest/no-such-entry`)).status).toBe(
      404,
    );
  });

  it("removes the entry: 204, and every 14.1 pin returns", async () => {
    const { body } = await get(`/api/accounts/${id()}/loan-schedule`);
    const entryId = body.schedule.interestEntries[0].id as string;
    const removed = await send("DELETE", `/api/accounts/${id()}/loan-interest/${entryId}`);
    expect(removed.status).toBe(204);

    const { body: read } = await get(`/api/accounts/${id()}/loan-schedule`);
    const facts = read.schedule;
    expect(facts.interestPaidCents).toBeNull();
    expect("interestEntries" in facts).toBe(false);
    expect(facts.stillOwedCents).toBe(58_967_539);
    expect(facts.repaidPercent).toBe(2);
    expect(facts.payoffDate).toBe("2045-09-15");
    expect(facts.monthsToPayoff).toBe(237);
    expect(facts.totalInterestCents).toBe(42_386_916);
    expect(facts.interestStillToPayCents).toBe(40_386_046);
    // The story's manual check: create and delete leave exactly two audit rows behind.
    expect(interestAuditRows()).toEqual(["create", "delete"]);
  });
});

// Story 14.4: the compute-only what-if route on the seeded loan. Every figure below is the
// hand amortisation of the walk from today's balance — monthly extras, a dated one-off, the
// $10,000.00 cap trimmed per the plan's rule, and the offset slider — and none of it leaves
// a trace: the audit table is byte-identical after every call.
describe("loan what-if on the seeded world (story 14.4)", () => {
  const id = () => accountIdByName("Fortnightly home loan");
  const auditCount = () =>
    (db.prepare("SELECT count(*) AS n FROM audit_log").get() as { n: number }).n;

  it("echoes the baseline for an empty body, writing nothing", async () => {
    const before = auditCount();
    const { status, body } = await send("POST", `/api/accounts/${id()}/loan-what-if`, {});
    expect(status).toBe(200);
    expect(body.extras).toBeNull();
    expect(body.offset).toBeNull();
    // The echo is the GET's corrected walk from today, cent for cent.
    const { body: read } = await get(`/api/accounts/${id()}/loan-schedule`);
    expect(body.baseline.payoffDate).toBe(read.schedule.payoffDate);
    expect(body.baseline.interestStillToPayCents).toBe(read.schedule.interestStillToPayCents);
    expect(auditCount()).toBe(before);
  });

  it("answers typed extras over the baseline and honours the cap rule", async () => {
    const before = auditCount();
    // $400.00 a month × 12 to 30 Jun + a $5,000.00 Dec one-off = $9,800.00 of $10,000.00:
    // under the cap, so the scenario walks with exactly what was typed.
    const under = await send("POST", `/api/accounts/${id()}/loan-what-if`, {
      extraPerPeriodCents: 40_000,
      oneOffCents: 500_000,
      oneOffDate: "2026-12-01",
    });
    expect(under.status).toBe(200);
    expect(under.body.extras).toMatchObject({ capped: false, usedThisFyCents: 980_000 });
    expect(under.body.extras.capCents).toBe(10_000_00);
    // $500.00 a month + $5,000.00 would spend $11,000.00: over. The one-off stays and the
    // monthly falls to ($10,000.00 − $5,000.00) ÷ 12 = $416.67 (half-even), using $10,000.04.
    const over = await send("POST", `/api/accounts/${id()}/loan-what-if`, {
      extraPerPeriodCents: 50_000,
      oneOffCents: 500_000,
      oneOffDate: "2026-12-01",
    });
    expect(over.body.extras).toMatchObject({
      capped: true,
      usedThisFyCents: 1_000_004,
      payoffDate: "2042-07-15",
      monthsSooner: 38,
      interestSavedCents: 7_877_275,
    });
    // 2045-09-15 minus 38 months lands the scenario payoff exactly; the chart line comes
    // through as month-end points only, closing at zero on the scenario payoff.
    const points = over.body.extras.points as { date: string; balanceCents: number }[];
    expect(points[0]).toEqual({ date: "2026-07-15", balanceCents: 58_967_539 });
    expect(points.at(-1)).toEqual({ date: "2042-07-15", balanceCents: 0 });
    expect(auditCount()).toBe(before);
  });

  it("answers the offset slider in both directions", async () => {
    const before = auditCount();
    // The seeded offset is $30,500.00 today; doubling it to $61,000.00 buys 15 months and
    // $65,156.34 of interest against the netted baseline.
    const bigger = await send("POST", `/api/accounts/${id()}/loan-what-if`, {
      offsetCents: 6_100_000,
    });
    expect(bigger.status).toBe(200);
    expect(bigger.body.offset).toMatchObject({
      payoffDate: "2044-06-15",
      monthsSooner: 15,
      interestSavedCents: 6_515_634,
    });
    // The tile's "vs no offset" run: with nothing netted the loan runs later and dearer.
    const zero = await send("POST", `/api/accounts/${id()}/loan-what-if`, { offsetCents: 0 });
    expect(zero.body.offset.monthsSooner).toBeLessThan(0);
    expect(zero.body.offset.interestSavedCents).toBeLessThan(0);
    // A one-off dated before the seed's today is refused with nothing written.
    const stale = await send("POST", `/api/accounts/${id()}/loan-what-if`, {
      oneOffCents: 500_000,
      oneOffDate: "2026-07-01",
    });
    expect(stale.status).toBe(400);
    expect(auditCount()).toBe(before);
  });

  it("404s what the viewer cannot see, and names missing terms", async () => {
    expect(
      (
        await send(
          "POST",
          `/api/accounts/${accountIdByName("Person A private")}/loan-what-if`,
          {},
          "user-b",
        )
      ).status,
    ).toBe(404);
    expect(
      (await send("POST", `/api/accounts/${accountIdByName("Joint everyday")}/loan-what-if`, {}))
        .status,
    ).toBe(404);
    const bare = await send(
      "POST",
      `/api/accounts/${accountIdByName("Joint home loan")}/loan-what-if`,
      {},
    );
    expect(bare.status).toBe(400);
    expect(bare.body.error.message).toBe("Add the loan’s rate and term to see the schedule");
  });
});
