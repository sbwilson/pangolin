// Verification test for `fy_config` on the default seed (story 15.2). The seeded world carries
// the hand-entered placeholders — HEM from $46,000 (FY2020) to $58,000 (FY2027) and the CGT
// estimate rate constant "39" — applied through `updateFyConfig` as `cli:seed`. These are
// placeholders, not truth, and the pins below are hand-recorded so an edit to the seed table
// fails here. PATCH persists for both partners and appends one audit row; a key outside the
// registry or a value the registry refuses answers 400 and writes nothing.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIdGenerator, fixedClockAt } from "@pangolin/app";
import { fakeAttachmentStore } from "@pangolin/app/testing/attachment-store";
import {
  createSystemHealthRepo,
  createUnitOfWork,
  loadMigrations,
  migrate,
  openDatabase,
  packageMigrationsDir,
} from "@pangolin/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSeedFile } from "../../scripts/demo-seed.ts";
import { linkSeed } from "../admin/seed.ts";
import { nodeTokens, recoveryCodeHasher } from "../auth/secret.ts";
import { createApp } from "./app.ts";
import type { AuthGateway } from "./session.ts";

let dir: string;
let db: ReturnType<typeof openDatabase>;
let seedJson: string;
let app: ReturnType<typeof createApp>;
let appDeps: Parameters<typeof createApp>[0];

/** Hand-recorded placeholders (the decision of 2026-12-04): HEM annual dollars FY2020–FY2027. */
const HEM_DOLLARS_BY_FY = [46000, 47500, 49000, 51000, 52500, 54000, 56000, 58000] as const;
const CGT_ESTIMATE_RATE = "39";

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

function addLogins(target: ReturnType<typeof openDatabase>): void {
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
      .run(`01J00000000000000000000${user === "user-a" ? "00A" : "00B"}`, user, name, at, at);
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-fy-config-seed-"));
  const file = join(dir, "seed.json");
  generateSeedFile(file);
  seedJson = readFileSync(file, "utf8");
  db = openDatabase(join(dir, "pangolin.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
  addLogins(db);
  const clock = fixedClockAt(JSON.parse(seedJson).today);
  linkSeed(createUnitOfWork(db), { clock, newId: createIdGenerator() }, seedJson);

  appDeps = {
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
  app = createApp(appDeps);
}, 120_000);

afterAll(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One JSON answer from the app: the view for a key or the error envelope. */
interface SeedResponse {
  status: number;
  body: {
    fy?: number;
    key?: string;
    value?: number | string | null;
    error?: { code?: string; message?: string };
  };
}

async function request(
  user: string,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<SeedResponse> {
  const res = await app.request(`http://localhost:3000${path}`, {
    method: init?.method ?? "GET",
    headers: {
      cookie: `session=${user}`,
      ...(init?.body !== undefined
        ? { "content-type": "application/json", origin: "http://localhost:3000" }
        : {}),
    },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as SeedResponse["body"] };
}

const get = (user: string, fy: number, key: string) =>
  request(user, `/api/system/fy-config?fy=${fy}&key=${encodeURIComponent(key)}`);

function fyConfigAudit(): { before: string | null; after: string | null; entity_id: string }[] {
  return db
    .prepare(
      'SELECT "before", "after", entity_id FROM audit_log WHERE entity = \'fy_config\' ORDER BY rowid',
    )
    .all() as { before: string | null; after: string | null; entity_id: string }[];
}

describe("the seeded fy_config", () => {
  it("carries the hand-recorded HEM placeholders for every seeded FY", async () => {
    for (const [index, dollars] of HEM_DOLLARS_BY_FY.entries()) {
      const res = await get("user-a", 2020 + index, "hem");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ fy: 2020 + index, key: "hem", value: dollars * 100 });
    }
  });

  it("carries the constant CGT estimate rate for every seeded FY", async () => {
    for (let fy = 2020; fy <= 2027; fy++) {
      const res = await get("user-a", fy, "cgt_estimate_rate");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ fy, key: "cgt_estimate_rate", value: CGT_ESTIMATE_RATE });
    }
  });

  it("answers null for a year nothing entered (the UI shows blank until the first entry)", async () => {
    const res = await get("user-a", 2030, "hem");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ fy: 2030, key: "hem", value: null });
  });

  it("is the same for both partners", async () => {
    const byA = await get("user-a", 2026, "hem");
    const byB = await get("user-b", 2026, "hem");
    expect(byB.body.value).toBe(byA.body.value);
  });

  it("persists an edit for both partners and appends one audit row", async () => {
    const before = fyConfigAudit().length;
    const patched = await request("user-a", "/api/system/fy-config", {
      method: "PATCH",
      body: { fy: 2025, key: "hem", value: 4800000 },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toEqual({ fy: 2025, key: "hem", value: 4800000 });

    const seenByA = await get("user-a", 2025, "hem");
    expect(seenByA.body.value).toBe(4800000);
    const seenByB = await get("user-b", 2025, "hem");
    expect(seenByB.body.value).toBe(4800000);

    const audit = fyConfigAudit();
    expect(audit).toHaveLength(before + 1);
    const row = audit[audit.length - 1];
    expect(row?.entity_id).toBe("2025:hem");
    expect(JSON.parse(row?.before ?? "").value).toBe(5400000);
    expect(JSON.parse(row?.after ?? "").value).toBe(4800000);
  });

  it("is read-only in demo mode: PATCH answers 409 and the stored row is unchanged", async () => {
    const demoApp = createApp({ ...appDeps, authn: { kind: "demo" } });
    const stored = await get("user-a", 2025, "hem");
    const res = await demoApp.request("http://localhost:3000/api/system/fy-config", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ fy: 2025, key: "hem", value: 4700000 }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as SeedResponse["body"];
    expect(body.error?.code).toBe("Conflict");
    expect(body.error?.message).toBe("Demo mode is read-only");
    const unchanged = await get("user-a", 2025, "hem");
    expect(unchanged.body.value).toBe(stored.body.value);
  });

  it("refuses a key outside the registry with nothing written", async () => {
    const res = await request("user-a", "/api/system/fy-config", {
      method: "PATCH",
      body: { fy: 2025, key: "rent_index", value: 1 },
    });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe("Validation");
    const rows = db
      .prepare("SELECT COUNT(*) AS count FROM fy_config WHERE key = 'rent_index'")
      .pluck()
      .get();
    expect(rows).toBe(0);
  });

  it.each([
    ["a non-integer HEM", { fy: 2026, key: "hem", value: 42000.5 }],
    ["a text HEM", { fy: 2026, key: "hem", value: "abc" }],
    ["a negative HEM", { fy: 2026, key: "hem", value: -1 }],
    ["a CGT rate of 101", { fy: 2026, key: "cgt_estimate_rate", value: "101" }],
    ["an empty CGT rate", { fy: 2026, key: "cgt_estimate_rate", value: "" }],
    ["a missing value", { fy: 2026, key: "hem" }],
  ])("refuses %s with 400 and changes nothing", async (_what, body) => {
    const res = await request("user-a", "/api/system/fy-config", { method: "PATCH", body });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe("Validation");
    const unchanged = await get("user-a", 2026, "hem");
    expect(unchanged.body.value).toBe(5600000);
  });

  it("refuses a malformed GET with 400", async () => {
    expect((await request("user-a", "/api/system/fy-config?fy=x&key=hem")).status).toBe(400);
    expect((await request("user-a", "/api/system/fy-config?key=hem")).status).toBe(400);
    expect((await get("user-a", 2026, "rent_index")).status).toBe(400);
  });

  it("emits one `fy-config.set` event per (FY, key) in the seed file", () => {
    const events = JSON.parse(seedJson).events.filter(
      (event: { type: string }) => event.type === "fy-config.set",
    );
    expect(events).toHaveLength(16);
    expect(new Set(events.map((e: { module: string }) => e.module))).toEqual(
      new Set(["fy-config"]),
    );
  });
});
