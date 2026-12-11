// Verification for story 14.9 on the default seed: the Properties card and the property
// behind Kestrel Lane's two accounts, as both partners — and B cannot see around A's private
// data: `/api/accounts/:id/property` is two-tiered — a ghost id or an account hidden from
// the viewer answers the standard account NotFound (404, byte-identical), while a visible
// account without a visible property answers 200 `{ "linked": false }` — and the card list
// simply omits what the viewer may not see. "Update value" goes
// through the existing snapshots route and the re-read reflects it.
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

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-property-view-seed-"));
  const file = join(dir, "seed.json");
  generateSeedFile(file);
  const seedJson = readFileSync(file, "utf8");
  seed = JSON.parse(seedJson);
  db = openDatabase(join(dir, "pangolin.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
  for (const [user, name, at] of [
    ["user-a", "Alex", "2026-01-01T00:00:00.000Z"],
    ["user-b", "Sam", "2026-01-02T00:00:00.000Z"],
  ] as const) {
    db.prepare(
      `INSERT INTO auth_user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at)
       VALUES (?, ?, ?, 0, 1, 'x', 'x')`,
    ).run(user, name, `${user}@example.com`);
    db.prepare(
      `INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
       VALUES (?, ?, 'k', ?, 0, 'singleDevice', 0)`,
    ).run(`pk-${user}`, user, `c-${user}`);
    db.prepare(
      `INSERT INTO person (id, user_id, display_name, colour, created_at, updated_at)
       VALUES (?, ?, ?, '#2563eb', ?, ?)`,
    ).run(`01J0000000000000000000000${user === "user-a" ? "A" : "B"}`, user, name, at, at);
  }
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

async function get(
  path: string,
  user = "user-a",
): Promise<{ status: number; body: any; text: string }> {
  const res = await app.request(`http://localhost:3000${path}`, {
    headers: { cookie: `session=${user}` },
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as any, text };
}

function accountIdByName(name: string): string {
  const row = db.prepare("SELECT id FROM account WHERE name = ?").get(name) as { id: string };
  return row.id;
}

const valueId = () => accountIdByName("Investment property");
const loanId = () => accountIdByName("Investment property loan");
const privateAId = () => accountIdByName("Person A private");

describe("GET /api/properties on the seeded world", () => {
  it("answers A the Kestrel Lane card with the seed's figures, plus the HB-7 demos", async () => {
    const { status, body } = await get("/api/properties");
    expect(status).toBe(200);
    // HB-7 (entry 6) adds Hawthorne Street and the Kiama Beach Unit, created after Kestrel,
    // so the list stays oldest-first. Person B's private Newtown Flat is nobody else's card.
    expect(body.cards.map((c: any) => c.property.name)).toEqual([
      "Kestrel Lane",
      "Hawthorne Street",
      "Kiama Beach Unit",
    ]);
    expect(body.cards[0]).toMatchObject({
      property: {
        name: "Kestrel Lane",
        place: "Newcastle NSW",
        kind: "investment",
        weeklyRentCents: 57_500,
        valueAccountId: valueId(),
        loanAccountId: loanId(),
      },
      valueCents: 86_157_500,
      valueAsOfMonth: "2026-07",
      loanName: "Investment property loan",
      // July 2026 is the newest rent month; FY2027 is July alone and its interest gap
      // keeps the card's this-FY net cash null — missing, not zero.
      monthlyRentCents: 250_000,
      netCashCents: null,
      netCashMonths: 1,
      // The seeded owners are A at 100%: no share line.
      viewerShareBp: null,
    });
  });

  it("answers B the shared cards plus her own private flat, with her share line where it differs", async () => {
    const asA = await get("/api/properties");
    const asB = await get("/api/properties", "user-b");
    expect(asB.status).toBe(200);
    // HB-7 (entry 6): the shared cards read alike, except where B's ownership share is neither
    // 0 % nor 100 % — the Kiama unit is half hers, a share line the property view has always
    // shown per viewer — and she alone also sees her private Newtown Flat.
    const card = (body: any, name: string) => body.cards.find((c: any) => c.property.name === name);
    expect(asB.body.cards.map((c: any) => c.property.name)).toEqual([
      "Kestrel Lane",
      "Hawthorne Street",
      "Kiama Beach Unit",
      "Newtown Flat",
    ]);
    expect(card(asB.body, "Kestrel Lane")).toEqual(card(asA.body, "Kestrel Lane"));
    expect(card(asB.body, "Hawthorne Street")).toEqual(card(asA.body, "Hawthorne Street"));
    expect(card(asB.body, "Kiama Beach Unit").viewerShareBp).toBe(5000);
    expect(card(asA.body, "Kiama Beach Unit").viewerShareBp).toBe(5000);
    expect(card(asB.body, "Newtown Flat").valueCents).toBe(45_000_000);
  });
});

describe("GET /api/accounts/:id/property on the seeded world", () => {
  it("answers the value account with role value and the 14.8 figures", async () => {
    const { status, body } = await get(`/api/accounts/${valueId()}/property`);
    expect(status).toBe(200);
    expect(body.role).toBe("value");
    expect(body.linked).toBe(true);
    expect(body.property).toMatchObject({ name: "Kestrel Lane", place: "Newcastle NSW" });
    expect(body.figures.valuation).toEqual({ cents: 86_157_500, asOfMonth: "2026-07" });
    expect(body.figures.lvrPermille).toBe(618);
    expect(body.figures.gearing).toEqual({ label: "negative", netCashCents: -1_518_706 });
    expect(body.viewerShareBp).toBeNull();
  });

  it("answers the loan account with role loan and the same property and figures", async () => {
    const throughLoan = await get(`/api/accounts/${loanId()}/property`);
    const throughValue = await get(`/api/accounts/${valueId()}/property`);
    expect(throughLoan.status).toBe(200);
    expect(throughLoan.body.role).toBe("loan");
    expect(throughLoan.body.property).toEqual(throughValue.body.property);
    expect(throughLoan.body.figures).toEqual(throughValue.body.figures);
  });

  it("answers B the whole-property figures too (shares are lines, not filters)", async () => {
    const asB = await get(`/api/accounts/${valueId()}/property`, "user-b");
    const asA = await get(`/api/accounts/${valueId()}/property`);
    expect(asB.status).toBe(200);
    expect(asB.body.figures).toEqual(asA.body.figures);
    expect(asB.body.viewerShareBp).toBeNull();
  });

  it("answers linked:false for A's own account with no property; 404s it to B and a ghost id — byte-identical", async () => {
    const cash = await get(`/api/accounts/${privateAId()}/property`);
    const hiddenToB = await get(`/api/accounts/${privateAId()}/property`, "user-b");
    const ghostA = await get(`/api/accounts/${ghostId()}/property`);
    const ghostB = await get(`/api/accounts/${ghostId()}/property`, "user-b");
    // A sees their own account: visible, with no property behind it.
    expect(cash.status).toBe(200);
    expect(cash.body).toEqual({ linked: false });
    // B cannot tell A's private account from an id that never was — the standard 404.
    expect([hiddenToB.status, ghostA.status, ghostB.status]).toEqual([404, 404, 404]);
    const bodies = new Set([hiddenToB.text, ghostA.text, ghostB.text]);
    expect(bodies.size).toBe(1);
  });

  it("records a new valuation through the snapshots route and both reads reflect it", async () => {
    const res = await app.request(`http://localhost:3000/api/accounts/${valueId()}/snapshots`, {
      method: "POST",
      headers: {
        cookie: "session=user-a",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ asOf: seed.today, balanceCents: 90_000_000 }),
    });
    expect(res.status).toBe(201);
    const view = await get(`/api/accounts/${valueId()}/property`);
    expect(view.body.figures.valuation).toEqual({ cents: 90_000_000, asOfMonth: "2026-07" });
    const cards = await get("/api/properties");
    expect(cards.body.cards[0]?.valueCents).toBe(90_000_000);
  });
});

/** A well-formed ULID that no seed row could ever own (the final character `Q` is not in the seed's ids). */
function ghostId(): string {
  return "01ZZZZZZZZZZZZZZZZZZZZZZZZQ";
}
