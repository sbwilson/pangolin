import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AttachmentRow,
  addLoanRateChange,
  BILL_ALERT_MISSED_PAYMENT_REVIEW,
  budgetEntityRef,
  budgetOverBudgetDedupeKey,
  CLASSIFY_UNCLASSIFIED_REVIEW,
  closeAccount,
  createAccount,
  createActivity,
  createBudget,
  createCategory,
  createCategoryGroup,
  createIdGenerator,
  createPayee,
  createPayeeAlias,
  createPerson,
  createTag,
  createTransaction,
  createTransferGroup,
  deleteTransaction,
  fixedClockAt,
  getTransaction,
  hideTransactionName,
  type Id,
  type ImportBatchRow,
  importStatement,
  OVER_BUDGET_HOUSEHOLD_REVIEW,
  type PdfTextExtractor,
  personViewer,
  raiseReviewItem,
  setLoanTerms,
  systemClock,
  type UnitOfWork,
  type UseCaseContext,
  write,
} from "@pangolin/app";
import { systemViewer } from "@pangolin/app/system-viewer";
import {
  type FakeAttachmentStore,
  fakeAttachmentStore,
} from "@pangolin/app/testing/attachment-store";
import {
  createSystemHealthRepo,
  createUnitOfWork,
  type Db,
  loadMigrations,
  migrate,
  openDatabase,
  packageMigrationsDir,
} from "@pangolin/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeTokens, recoveryCodeHasher } from "../auth/secret.ts";
import { type AppDeps, createApp } from "./app.ts";
import type { AuthGateway, Authn } from "./session.ts";

let dir: string;
let dbPath: string;
let webRoot: string;
const open: Db[] = [];

const ORIGIN = "http://localhost:3000";
const SESSION_COOKIE = "session=user-a";

/**
 * Narrows a test fixture lookup: fails the test loudly when a row or field that must
 * exist is absent (undefined or null), and types the value as present afterwards.
 */
function defined<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) throw new Error(`expected ${what} to be defined`);
  return value;
}

function openDb(readonly = false): Db {
  const db = openDatabase(dbPath, { readonly });
  open.push(db);
  return db;
}

/**
 * A gateway whose only session is `user-a`, created at `createdAt`, sent as `SESSION_COOKIE`.
 * `setCookies` stand for a refreshed session cookie.
 */
function fakeGateway(createdAt = new Date(), setCookies: string[] = []): AuthGateway {
  return {
    handler: async (request) => new Response(`auth:${new URL(request.url).pathname}`),
    getSession: async (headers) => ({
      session: headers.get("cookie") === SESSION_COOKIE ? { userId: "user-a", createdAt } : null,
      setCookies,
    }),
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

function deps(db: Db, authn: Authn = { kind: "live", gateway: fakeGateway() }): AppDeps {
  const uow: UnitOfWork = createUnitOfWork(db);
  return {
    systemHealth: createSystemHealthRepo(db),
    uow,
    clock: fixedClockAt("2026-09-27"),
    newId: createIdGenerator(),
    tokens: nodeTokens,
    codes: recoveryCodeHasher("test-secret"),
    authSecret: "test-secret",
    attachments: fakeAttachmentStore(),
    publicUrl: ORIGIN,
    authn,
    healthz: { expectedSchemaVersion: MIGRATIONS, runner: () => ticking },
  };
}

const MIGRATIONS = loadMigrations(packageMigrationsDir).length;
/** A runner that ticked just now, by the fixed clock `deps` uses. */
const ticking = {
  running: true,
  lastTickAt: fixedClockAt("2026-09-27").now().epochMilliseconds,
  pollMs: 1000,
};

/**
 * Links `user-a` to a person, with TOTP and a passkey enrolled, so the fake session resolves to
 * a viewer that may use the app.
 */
function addPerson(db: Db): void {
  db.prepare(
    `INSERT INTO auth_user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at)
     VALUES ('user-a', 'Alex', 'alex@example.com', 0, 1, 'x', 'x')`,
  ).run();
  db.prepare(
    `INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
     VALUES ('pk', 'user-a', 'k', 'c', 0, 'singleDevice', 0)`,
  ).run();
  db.prepare(
    `INSERT INTO person (id, user_id, display_name, colour, created_at, updated_at)
     VALUES ('01J0000000000000000000000A', 'user-a', 'Alex', '#2563eb', 'x', 'x')`,
  ).run();
}

const signedIn = { headers: { Cookie: SESSION_COOKIE } };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-http-"));
  dbPath = join(dir, "pangolin.sqlite");
  migrate(openDb(), loadMigrations(packageMigrationsDir));
  webRoot = join(dir, "public");
  mkdirSync(join(webRoot, "assets"), { recursive: true });
  writeFileSync(
    join(webRoot, "index.html"),
    '<!doctype html><title>Pangolin</title><meta property="csp-nonce" nonce="__CSP_NONCE__" />',
  );
  writeFileSync(join(webRoot, "assets", "app-abc123.js"), "console.log(1)");
});

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/system/health", () => {
  it("returns 200 ok on a writable, migrated database, with no session", async () => {
    const app = createApp(deps(openDb()));
    const res = await app.request("/api/system/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", schemaVersion: MIGRATIONS, writable: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 503 with writable:false on a read-only database", async () => {
    const app = createApp(deps(openDb(true)));
    const res = await app.request("/api/system/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      status: "unhealthy",
      schemaVersion: MIGRATIONS,
      writable: false,
    });
  });
});

describe("GET /healthz", () => {
  it("returns 200 ok with no session, Origin or detail", async () => {
    const res = await createApp({ ...deps(openDb()), webRoot }).request("/healthz", {
      headers: { Origin: "https://evil.example" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 503 naming a read-only database", async () => {
    const res = await createApp(deps(openDb(true))).request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, failing: ["database"] });
  });

  it("returns 503 naming a stopped, stale or absent runner", async () => {
    const db = openDb();
    for (const runner of [
      () => ({ ...ticking, running: false }),
      () => ({ ...ticking, lastTickAt: ticking.lastTickAt - 3001 }),
      () => undefined,
    ]) {
      const app = createApp({
        ...deps(db),
        healthz: { expectedSchemaVersion: MIGRATIONS, runner },
      });
      const res = await app.request("/healthz");
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ ok: false, failing: ["jobs"] });
    }
  });

  it("returns 503 naming unapplied migrations", async () => {
    const app = createApp({
      ...deps(openDb()),
      healthz: { expectedSchemaVersion: MIGRATIONS + 1, runner: () => ticking },
    });
    const res = await app.request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, failing: ["migrations"] });
  });

  it("probes the database at most once a second", async () => {
    const db = openDb();
    const real = createSystemHealthRepo(db);
    let probes = 0;
    const systemHealth = {
      schemaVersion: () => real.schemaVersion(),
      probeWrite: () => {
        probes++;
        return real.probeWrite();
      },
    };
    let now = fixedClockAt("2026-09-27").now();
    const clock = systemClock("UTC", () => now);
    const app = createApp({
      ...deps(db),
      systemHealth,
      clock,
      healthz: {
        expectedSchemaVersion: MIGRATIONS,
        runner: () => ({ ...ticking, lastTickAt: now.epochMilliseconds }),
      },
    });
    expect((await app.request("/healthz")).status).toBe(200);
    now = now.add({ milliseconds: 999 });
    expect((await app.request("/healthz")).status).toBe(200);
    expect(probes).toBe(1);
    now = now.add({ milliseconds: 1 });
    await app.request("/healthz");
    expect(probes).toBe(2);
  });

  it("skips the runner check in demo mode", async () => {
    const app = createApp({
      ...deps(openDb(), { kind: "demo" }),
      healthz: { expectedSchemaVersion: MIGRATIONS, runner: "skip" },
    });
    expect((await app.request("/healthz")).status).toBe(200);
  });
});

describe("/api/ledger/transactions/:id", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };

  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const make = (name: string, isPrivate: boolean, owners: [string, number][]) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })),
      });
    const joint = make("Joint", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const theirs = make("Sam private", true, [[sam, 10000]]);
    const theirTxn = createTransaction(sys, {
      accountId: theirs,
      postedOn: "2026-09-01",
      amountCents: -100,
      description: "sam only",
    });
    return { joint, theirs, theirTxn };
  }

  const send = (db: Db, method: string, path: string, body?: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request(path, {
      method,
      headers: json,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const line = (accountId: string) => ({
    accountId,
    postedOn: "2026-09-01",
    amountCents: -450,
    description: "Coffee",
  });

  it("searches the list by text and amount, refuses a blank search and stays out of syntax errors", async () => {
    const db = openDb();
    const { joint } = seed(db);
    await send(db, "POST", "/api/ledger/transactions", line(joint));
    await send(db, "POST", "/api/ledger/transactions", {
      ...line(joint),
      amountCents: -14285,
      description: "Plumber",
    });
    const search = async (q: string) =>
      createApp(deps(db)).request(`/api/ledger/search?${new URLSearchParams({ q })}`, {
        headers: json,
      });
    const names = async (q: string) => {
      const res = await search(q);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as {
        transactions: { descriptionRaw: string }[];
        page: { total: number };
      };
      expect(body.page.total).toBe(body.transactions.length);
      return body.transactions.map((t) => t.descriptionRaw);
    };
    expect(await names("coff")).toEqual(["Coffee"]);
    expect(await names("142.85")).toEqual(["Plumber"]);
    expect(await names("142")).toEqual(["Plumber"]);
    expect(await names('"AND *')).toEqual([]);
    for (const q of ["", "   ", '"', "*"]) expect((await search(q)).status, q).toBe(400);
    expect(
      (await createApp(deps(db)).request("/api/ledger/search", { headers: json })).status,
    ).toBe(400);
    // The list takes the same `q`, and a blank one is no filter.
    const list = await createApp(deps(db)).request("/api/ledger/transactions?q=plumb", {
      headers: json,
    });
    expect(((await list.json()) as { page: { total: number } }).page.total).toBe(1);
    const all = await createApp(deps(db)).request("/api/ledger/transactions?q=%20", {
      headers: json,
    });
    expect(((await all.json()) as { page: { total: number } }).page.total).toBe(2);
  });

  it("creates, reads, edits and deletes a transaction", async () => {
    const db = openDb();
    const { joint } = seed(db);
    const first = await send(db, "POST", "/api/ledger/transactions", line(joint));
    expect(first.status).toBe(201);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const { transaction } = (await first.json()) as { transaction: { id: string } };
    // An identical manual line is allowed.
    expect((await send(db, "POST", "/api/ledger/transactions", line(joint))).status).toBe(201);
    const path = `/api/ledger/transactions/${transaction.id}`;
    const got = await send(db, "GET", path);
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    // The path id wins over a body id.
    const patched = await send(db, "PATCH", path, { id: "other", amountCents: -500, notes: "n" });
    expect(patched.status).toBe(200);
    const body = (await patched.json()) as {
      transaction: {
        id: string;
        amountCents: number;
        notes: string;
        splits: { amountCents: number }[];
      };
    };
    expect(body.transaction).toMatchObject({ id: transaction.id, amountCents: -500, notes: "n" });
    expect(body.transaction.splits[0]?.amountCents).toBe(-500);
    expect((await send(db, "PATCH", path, { bogus: 1 })).status).toBe(400);
    const del = await send(db, "DELETE", path);
    expect(del.status).toBe(204);
    expect(del.headers.get("cache-control")).toBe("no-store");
    expect((await send(db, "GET", path)).status).toBe(404);
    expect((await send(db, "DELETE", path)).status).toBe(404);
  });

  it("refuses line edits of an imported row, bad notes, and any use of a deleted row", async () => {
    const db = openDb();
    const { joint } = seed(db);
    const created = await send(db, "POST", "/api/ledger/transactions", line(joint));
    const { transaction } = (await created.json()) as { transaction: { id: string } };
    const path = `/api/ledger/transactions/${transaction.id}`;
    db.prepare("UPDATE \"transaction\" SET import_id = 'IMP' WHERE id = ?").run(transaction.id);
    expect((await send(db, "PATCH", path, { postedOn: "2026-09-02" })).status).toBe(409);
    expect((await send(db, "PATCH", path, { amountCents: -1 })).status).toBe(409);
    expect((await send(db, "PATCH", path, { notes: "fine" })).status).toBe(200);
    expect((await send(db, "PATCH", path, { notes: "x".repeat(1001) })).status).toBe(400);
    expect((await send(db, "DELETE", path)).status).toBe(204);
    expect((await send(db, "GET", path)).status).toBe(404);
    expect((await send(db, "PATCH", path, { notes: "again" })).status).toBe(404);
  });

  it("answers 404 to the partner on every route for a private-account transaction", async () => {
    const db = openDb();
    const { theirs, theirTxn } = seed(db);
    const path = `/api/ledger/transactions/${theirTxn}`;
    expect((await send(db, "GET", path)).status).toBe(404);
    expect((await send(db, "PATCH", path, { notes: "x" })).status).toBe(404);
    expect((await send(db, "DELETE", path)).status).toBe(404);
    expect((await send(db, "POST", "/api/ledger/transactions", line(theirs))).status).toBe(404);
    const row = db
      .prepare('SELECT deleted_at, notes FROM "transaction" WHERE id = ?')
      .get(theirTxn);
    expect(row).toEqual({ deleted_at: null, notes: null });
  });

  it("answers 403 and changes nothing when the session is older than the window", async () => {
    const db = openDb();
    const { joint } = seed(db);
    const created = await send(db, "POST", "/api/ledger/transactions", line(joint));
    const { transaction } = (await created.json()) as { transaction: { id: string } };
    const stale: Authn = {
      kind: "live",
      gateway: fakeGateway(new Date("2026-09-26T00:00:00Z")),
    };
    const res = await send(
      db,
      "DELETE",
      `/api/ledger/transactions/${transaction.id}`,
      undefined,
      stale,
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("ReauthRequired");
    expect(
      db.prepare('SELECT deleted_at FROM "transaction" WHERE id = ?').pluck().get(transaction.id),
    ).toBeNull();
  });

  it("is read-only in demo mode", async () => {
    const db = openDb();
    const { joint, theirTxn } = seed(db);
    const demo: Authn = { kind: "demo" };
    const writes: [string, string, unknown][] = [
      ["POST", "/api/ledger/transactions", line(joint)],
      ["PATCH", `/api/ledger/transactions/${theirTxn}`, { notes: "x" }],
      ["DELETE", `/api/ledger/transactions/${theirTxn}`, undefined],
    ];
    for (const [method, path, body] of writes) {
      expect((await send(db, method, path, body, demo)).status, `${method} ${path}`).toBe(409);
    }
  });
});

describe("name hiding and transfer groups", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };
  const send = (db: Db, method: string, path: string, body?: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request(path, {
      method,
      headers: json,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const make = (name: string, isPrivate: boolean, owners: [string, number][]) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })),
      });
    const joint = make("Joint", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const joint2 = make("Joint 2", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const theirs = make("Sam private", true, [[sam, 10000]]);
    const line = (accountId: string, amountCents: number, description: string) =>
      createTransaction(sys, { accountId, postedOn: "2026-09-01", amountCents, description });
    return {
      sys,
      sam,
      mine: line(joint, -500, "Mine"),
      other: line(joint2, 500, "Other"),
      theirTxn: line(theirs, -100, "sam only"),
    };
  }

  it("hides and unhides a name, validating the day", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const path = `/api/ledger/transactions/${mine}/name-hidden`;
    const put = await send(db, "PUT", path, { until: "2026-12-01" });
    expect(put.status).toBe(200);
    expect(put.headers.get("cache-control")).toBe("no-store");
    expect(
      db.prepare('SELECT name_hidden_until FROM "transaction" WHERE id = ?').pluck().get(mine),
    ).toBe("2026-12-01");
    expect((await send(db, "PUT", path, { until: "2028-01-01" })).status).toBe(400);
    expect((await send(db, "PUT", path, { until: "2026-09-27" })).status).toBe(400);
    expect((await send(db, "PUT", path, { bogus: 1 })).status).toBe(400);
    expect((await send(db, "PUT", path)).status).toBe(200);
    const del = await send(db, "DELETE", path);
    expect(del.status).toBe(200);
    expect(
      db.prepare('SELECT name_hidden_by FROM "transaction" WHERE id = ?').pluck().get(mine),
    ).toBeNull();
  });

  it("refuses the viewer while the partner's hiding is active, and 404s a partner-private row", async () => {
    const db = openDb();
    const { mine, sam, theirTxn } = seed(db);
    db.prepare(
      'UPDATE "transaction" SET name_hidden_by = ?, name_hidden_until = ? WHERE id = ?',
    ).run(sam, "2027-01-01", mine);
    const path = `/api/ledger/transactions/${mine}/name-hidden`;
    expect((await send(db, "PUT", path, {})).status).toBe(409);
    expect((await send(db, "DELETE", path)).status).toBe(409);
    const theirs = `/api/ledger/transactions/${theirTxn}/name-hidden`;
    expect((await send(db, "PUT", theirs, {})).status).toBe(404);
    expect((await send(db, "DELETE", theirs)).status).toBe(404);
  });

  it("creates and deletes a transfer group", async () => {
    const db = openDb();
    const { mine, other, theirTxn } = seed(db);
    expect(
      (await send(db, "POST", "/api/ledger/transfer-groups", { transactionIds: [mine] })).status,
    ).toBe(400);
    expect(
      (await send(db, "POST", "/api/ledger/transfer-groups", { transactionIds: [mine, theirTxn] }))
        .status,
    ).toBe(404);
    const made = await send(db, "POST", "/api/ledger/transfer-groups", {
      transactionIds: [mine, other],
    });
    expect(made.status).toBe(201);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const { transactions } = (await made.json()) as { transactions: { transferGroupId: string }[] };
    expect(transactions).toHaveLength(2);
    expect(
      (await send(db, "POST", "/api/ledger/transfer-groups", { transactionIds: [mine, other] }))
        .status,
    ).toBe(409);
    const id = transactions[0]?.transferGroupId;
    const del = await send(db, "DELETE", `/api/ledger/transfer-groups/${id}`);
    expect(del.status).toBe(204);
    expect(del.headers.get("cache-control")).toBe("no-store");
    expect((await send(db, "DELETE", `/api/ledger/transfer-groups/${id}`)).status).toBe(404);
  });

  it("shows the viewer the partner's hidden name and transfer label only", async () => {
    const db = openDb();
    const { sys, sam, mine, other } = seed(db);
    const d = deps(db);
    const asSam: UseCaseContext = {
      viewer: personViewer(sam, d.clock.now()),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const samPrivate = createAccount(asSam, {
      name: "Sam savings",
      type: "savings",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: sam, shareBp: 10000 }],
    });
    const secret = createTransaction(asSam, {
      accountId: samPrivate,
      postedOn: "2026-09-01",
      amountCents: -500,
      description: "Secret savings",
    });
    expect(sys).toBeDefined();
    hideTransactionName(asSam, { id: mine });
    createTransferGroup(asSam, { transactionIds: [other, secret] });
    const hidden = await send(db, "GET", `/api/ledger/transactions/${mine}`);
    const hiddenBody = (await hidden.json()) as { transaction: { descriptionRaw: string } };
    expect(hiddenBody.transaction.descriptionRaw).toBe("Hidden until 27 Sep 2027");
    const linked = await send(db, "GET", `/api/ledger/transactions/${other}`);
    const linkedBody = (await linked.json()) as { transaction: { transferLabel: string } };
    expect(linkedBody.transaction.transferLabel).toBe("Transfer from Sam");
    const list = JSON.stringify(await (await send(db, "GET", "/api/ledger/transactions")).json());
    expect(list).not.toContain("Secret savings");
    expect(list).not.toContain("Sam savings");
    expect(list).not.toContain(secret);
    expect(list).not.toContain("Mine");
    expect((await send(db, "GET", `/api/ledger/transactions/${secret}`)).status).toBe(404);
    // Unhide on a transaction with no hiding is a 200 no-op.
    const noop = await send(db, "DELETE", `/api/ledger/transactions/${other}/name-hidden`);
    expect(noop.status).toBe(200);
  });

  it("answers 404 to a group delete that reaches the partner's private row, and leaves it linked", async () => {
    const db = openDb();
    const { sys, sam, mine, other } = seed(db);
    const d = deps(db);
    const asSam: UseCaseContext = { ...sys, viewer: personViewer(sam, d.clock.now()) };
    const samPrivate = createAccount(asSam, {
      name: "Sam savings",
      type: "savings",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: sam, shareBp: 10000 }],
    });
    const secret = createTransaction(asSam, {
      accountId: samPrivate,
      postedOn: "2026-09-01",
      amountCents: -500,
      description: "Secret savings",
    });
    const [first] = createTransferGroup(asSam, { transactionIds: [other, secret] });
    const groupId = first.transferGroupId as string;
    const res = await send(db, "DELETE", `/api/ledger/transfer-groups/${groupId}`);
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).toContain("NotFound");
    expect(body).not.toContain("Secret savings");
    expect(body).not.toContain(secret);
    const missing = await send(db, "DELETE", "/api/ledger/transfer-groups/nope");
    expect(await missing.text()).toBe(body);
    expect(
      db.prepare('SELECT transfer_group_id FROM "transaction" WHERE id = ?').pluck().get(secret),
    ).toBe(groupId);
    expect(mine).toBeDefined();
  });

  it("answers 400 to a hide by a non-owner of a public account", async () => {
    const db = openDb();
    const { sys, sam } = seed(db);
    const samPublic = createAccount(sys, {
      name: "Sam only, public",
      type: "transaction",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: sam, shareBp: 10000 }],
    });
    const id = createTransaction(sys, {
      accountId: samPublic,
      postedOn: "2026-09-01",
      amountCents: -500,
      description: "Gift",
    });
    const res = await send(db, "PUT", `/api/ledger/transactions/${id}/name-hidden`, {});
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Only an owner of the account can hide a name");
    expect(
      db.prepare('SELECT name_hidden_by FROM "transaction" WHERE id = ?').pluck().get(id),
    ).toBeNull();
  });

  it("answers 409 to a scoped activity on a shared split, and 400 to a property", async () => {
    const db = openDb();
    const { sys, mine } = seed(db);
    const d = deps(db);
    const asAlex: UseCaseContext = { ...sys, viewer: personViewer(alex as never, d.clock.now()) };
    const alexPrivate = createAccount(asAlex, {
      name: "Alex private",
      type: "transaction",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: alex, shareBp: 10000 }],
    });
    const activity = createActivity(asAlex, { name: "Trip", originAccountId: alexPrivate }).id;
    const splitId = db
      .prepare("SELECT id FROM split WHERE transaction_id = ?")
      .pluck()
      .get(mine) as string;
    const audits = db.prepare("SELECT count(*) FROM audit_log").pluck().get();
    const patch = await send(db, "PATCH", `/api/ledger/transactions/${mine}/splits/${splitId}`, {
      field: "activity",
      value: activity,
    });
    expect(patch.status).toBe(409);
    expect(await patch.text()).toContain("This activity cannot be used on a shared account yet");
    const put = await send(db, "PUT", `/api/ledger/transactions/${mine}/splits`, {
      splits: [{ amountCents: -500, activityId: activity }],
    });
    expect(put.status).toBe(409);
    const prop = await send(db, "PUT", `/api/ledger/transactions/${mine}/splits`, {
      splits: [{ amountCents: -500, propertyId: "01J0000000000000000000PROP" }],
    });
    expect(prop.status).toBe(400);
    expect(db.prepare("SELECT count(*) FROM audit_log").pluck().get()).toBe(audits);
    expect(
      db.prepare("SELECT count(*) FROM split WHERE activity_id IS NOT NULL").pluck().get(),
    ).toBe(0);
  });

  it("is read-only in demo mode", async () => {
    const db = openDb();
    const { mine, other } = seed(db);
    const demo: Authn = { kind: "demo" };
    const writes: [string, string, unknown][] = [
      ["PUT", `/api/ledger/transactions/${mine}/name-hidden`, {}],
      ["DELETE", `/api/ledger/transactions/${mine}/name-hidden`, undefined],
      ["POST", "/api/ledger/transfer-groups", { transactionIds: [mine, other] }],
      ["DELETE", "/api/ledger/transfer-groups/x", undefined],
    ];
    for (const [method, path, body] of writes) {
      expect((await send(db, method, path, body, demo)).status, `${method} ${path}`).toBe(409);
    }
  });
});

describe("GET /api/ledger/transactions", () => {
  const alex = "01J0000000000000000000000A";

  /** A shared account and each person's private one, one transaction in each. */
  function seedLedger(db: Db) {
    addPerson(db);
    const d = deps(db);
    const ctx: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(ctx, { displayName: "Sam", colour: "#000000" });
    const account = (name: string, isPrivate: boolean, owners: [string, number][]) =>
      createAccount(ctx, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })),
      });
    const joint = account("Joint", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const mine = account("Alex private", true, [[alex, 10000]]);
    const theirs = account("Sam private", true, [[sam, 10000]]);
    for (const [accountId, description] of [
      [joint, "joint"],
      [mine, "mine"],
      [theirs, "theirs"],
    ] as const) {
      createTransaction(ctx, { accountId, postedOn: "2026-09-01", amountCents: -100, description });
    }
    return { ctx, joint, mine, theirs };
  }

  type Page = {
    transactions: {
      id: string;
      descriptionRaw: string;
      postedOn: string;
      amountCents: number;
    }[];
    page: {
      total: number;
      pageCount: number;
      page: number;
      next: string | null;
      prev: string | null;
    };
    summary: { count: number; inCents: number; outCents: number };
    dayNets: Record<string, number>;
  };

  const getPage = async (db: Db, query = ""): Promise<{ status: number; body: Page }> => {
    const res = await createApp(deps(db)).request(`/api/ledger/transactions${query}`, signedIn);
    return { status: res.status, body: (await res.json()) as Page };
  };

  /** 118 more rows in the joint account (120 in all with the seed's two), across ten days. */
  function manyRows(db: Db) {
    const { ctx, joint } = seedLedger(db);
    for (let n = 1; n <= 118; n++) {
      createTransaction(ctx, {
        accountId: joint,
        postedOn: `2026-08-${String(1 + (n % 10)).padStart(2, "0")}`,
        amountCents: n % 4 === 0 ? 500 : -100,
        description: `row ${n}`,
      });
    }
    return joint;
  }

  it("pages 120 rows by keyset and by page number, with the server's total, summary and day nets", async () => {
    const db = openDb();
    manyRows(db);
    const first = await getPage(db);
    expect(first.status).toBe(200);
    expect(first.body.transactions).toHaveLength(50);
    expect(first.body.page).toMatchObject({ total: 120, pageCount: 3, page: 1, prev: null });
    expect(first.body.page.next).not.toBeNull();
    // 118 made rows (29 of them money in at 500) and the seed's two visible ones at -100.
    expect(first.body.summary).toEqual({ count: 120, inCents: 29 * 500, outCents: (89 + 2) * 100 });
    // Each date on the page has its net.
    for (const day of new Set(first.body.transactions.map((t) => t.postedOn))) {
      expect(first.body.dayNets[day]).toEqual(expect.any(Number));
    }

    const second = await getPage(db, `?after=${encodeURIComponent(first.body.page.next ?? "")}`);
    const third = await getPage(db, `?after=${encodeURIComponent(second.body.page.next ?? "")}`);
    expect(second.body.page).toMatchObject({ page: 2 });
    expect(third.body.transactions).toHaveLength(20);
    expect(third.body.page).toMatchObject({ page: 3, next: null });
    const back = await getPage(db, `?before=${encodeURIComponent(third.body.page.prev ?? "")}`);
    expect(back.body.transactions.map((t) => t.id)).toEqual(
      second.body.transactions.map((t) => t.id),
    );
    expect(back.body.page.page).toBe(2);

    const jumped = await getPage(db, "?page=3");
    expect(jumped.body.transactions.map((t) => t.id)).toEqual(
      third.body.transactions.map((t) => t.id),
    );
    expect(jumped.body.page).toEqual(third.body.page);
    const ids = [first, second, third].flatMap((p) => p.body.transactions.map((t) => t.id));
    expect(new Set(ids).size).toBe(120);
  });

  it("filters, and the total, summary and day nets follow the filter", async () => {
    const db = openDb();
    manyRows(db);
    // Every row, by following `next`, as the reference the filtered answers are checked against.
    const all: Page["transactions"] = [];
    for (let query = ""; ; ) {
      const { body } = await getPage(db, query);
      all.push(...body.transactions);
      if (body.page.next === null) break;
      query = `?after=${encodeURIComponent(body.page.next)}`;
    }
    expect(all).toHaveLength(120);
    const net = (rows: Page["transactions"], day: string) =>
      rows.filter((t) => t.postedOn === day).reduce((n, t) => n + t.amountCents, 0);
    // A day with money in and out: 1 August holds n = 10, 20, 30, ... (20 is +500, 10 is -100).
    const mixed = "2026-08-01";
    const ins = all.filter((t) => t.amountCents > 0);
    const outs = all.filter((t) => t.amountCents < 0);
    expect(net(ins, mixed)).toBeGreaterThan(0);
    expect(net(outs, mixed)).toBeLessThan(0);

    const out = await getPage(db, "?type=out&from=2026-08-01&to=2026-08-02");
    expect(out.status).toBe(200);
    expect(out.body.page.total).toBe(out.body.summary.count);
    expect(out.body.summary.inCents).toBe(0);
    expect(out.body.dayNets).toEqual({
      "2026-08-01": net(outs, "2026-08-01"),
      "2026-08-02": net(outs, "2026-08-02"),
    });
    const inbound = await getPage(db, "?type=in&from=2026-08-01&to=2026-08-01");
    expect(inbound.body.dayNets).toEqual({ [mixed]: net(ins, mixed) });
    expect(inbound.body.summary).toEqual({
      count: ins.filter((t) => t.postedOn === mixed).length,
      inCents: net(ins, mixed),
      outCents: 0,
    });
    // A filter that is ignored would return all 120 rows.
    const big = await getPage(db, "?minCents=500");
    expect(big.body.page.total).toBe(ins.length);
    expect(big.body.page.total).toBeLessThan(120);
    expect((await getPage(db, "?category=nope")).body.page.total).toBe(0);
    expect((await getPage(db, "?transfers=true")).body.page.total).toBe(0);
    expect((await getPage(db, "?transfers=false")).body.page.total).toBe(120);

    // A day split across the first page boundary: its net counts the rows on the next page.
    const first = await getPage(db);
    const edge = first.body.transactions[49]?.postedOn as string;
    const onPage = first.body.transactions.filter((t) => t.postedOn === edge).length;
    expect(onPage).toBeLessThan(all.filter((t) => t.postedOn === edge).length);
    expect(first.body.dayNets[edge]).toBe(net(all, edge));
    expect(Object.keys(first.body.dayNets).sort()).toEqual(
      [...new Set(first.body.transactions.map((t) => t.postedOn))].sort(),
    );
  });

  it("answers 400 Validation for a bad value, an unknown or repeated name, or a page past the end", async () => {
    const db = openDb();
    manyRows(db);
    for (const query of [
      "?page=4",
      "?page=0",
      "?page=x",
      "?type=sideways",
      "?from=2026-13-01",
      "?from=2026-09-02&to=2026-09-01",
      "?minCents=9&maxCents=1",
      "?minCents=-1",
      "?uncategorised=yes",
      "?after=nonsense",
      "?page=1&after=2026-08-01~x",
      "?colour=red",
      "?type=in&type=out",
    ]) {
      const res = await getPage(db, query);
      expect(res.status, query).toBe(400);
      expect((res.body as unknown as { error: { code: string } }).error.code).toBe("Validation");
    }
  });

  it("shows another person's private rows to nobody, whatever the filter", async () => {
    const db = openDb();
    const { theirs } = seedLedger(db);
    const res = await getPage(db, `?account=${theirs}`);
    expect(res.status).toBe(200);
    expect(res.body.page.total).toBe(0);
    expect(res.body.transactions).toEqual([]);
  });

  it("needs a session", async () => {
    const res = await createApp(deps(openDb())).request("/api/ledger/transactions");
    expect(res.status).toBe(401);
  });

  it("returns the shared account's transactions and the viewer's own private ones, uncached", async () => {
    const db = openDb();
    seedLedger(db);
    const res = await createApp(deps(db)).request("/api/ledger/transactions", signedIn);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      transactions: { descriptionRaw: string; splits: { beneficiary: string }[] }[];
    };
    expect(body.transactions.map((t) => t.descriptionRaw).sort()).toEqual(["joint", "mine"]);
    const mine = body.transactions.find((t) => t.descriptionRaw === "mine");
    expect(mine?.splits.map((s) => s.beneficiary)).toEqual([alex]);
  });
});

describe("/api/accounts", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };

  /** Alex is the signed-in login. Sam's private account must not exist for Alex. */
  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const make = (name: string, isPrivate: boolean, owners: [string, number][]) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })),
      });
    const joint = make("Joint", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const mine = make("Alex private", true, [[alex, 10000]]);
    const theirs = make("Sam private", true, [[sam, 10000]]);
    createTransaction(sys, {
      accountId: joint,
      postedOn: "2026-09-01",
      amountCents: -100,
      description: "j",
    });
    return { sam, joint, mine, theirs, sys };
  }

  const send = (db: Db, method: string, path: string, body?: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request(path, {
      method,
      headers: json,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  it("needs a session", async () => {
    const res = await createApp(deps(openDb())).request("/api/accounts");
    expect(res.status).toBe(401);
  });

  it("answers 404 to the partner for every read and write of a private account", async () => {
    const db = openDb();
    const { theirs } = seed(db);
    const base = `/api/accounts/${theirs}`;
    const calls: [string, string, unknown?][] = [
      ["GET", base],
      ["PATCH", base, { name: "x" }],
      ["POST", `${base}/close`, {}],
      ["POST", `${base}/privacy`, { isPrivate: false }],
      ["GET", `${base}/balance?asOf=2026-09-27`],
      ["GET", `${base}/snapshots`],
      ["POST", `${base}/snapshots`, { asOf: "2026-09-01", balanceCents: 5 }],
    ];
    for (const [method, path, body] of calls) {
      const res = await send(db, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await res.json()).toEqual({
        error: { code: "NotFound", message: "Account not found" },
      });
    }
    // Indistinguishable from an account that does not exist.
    expect((await send(db, "GET", "/api/accounts/01JNOSUCHACCOUNT")).status).toBe(404);
    const list = (await (await send(db, "GET", "/api/accounts")).json()) as {
      accounts: { name: string }[];
    };
    expect(list.accounts.map((a) => a.name).sort()).toEqual(["Alex private", "Joint"]);
    expect(
      db.prepare("SELECT count(*) FROM audit_log WHERE account_id = ?").pluck().get(theirs),
    ).toBe(1);
  });

  it("creates, edits, closes, snapshots and reports a balance", async () => {
    const db = openDb();
    const { sam } = seed(db);
    const inst = await send(db, "POST", "/api/accounts/institutions", {
      name: "Bank",
      kind: "bank",
    });
    expect(inst.status).toBe(201);
    const { institution } = (await inst.json()) as { institution: { id: string } };
    const renamed = await send(db, "PATCH", `/api/accounts/institutions/${institution.id}`, {
      name: "Bank 2",
    });
    expect(((await renamed.json()) as { institution: { name: string } }).institution.name).toBe(
      "Bank 2",
    );
    expect(
      (
        (await (await send(db, "GET", "/api/accounts/institutions")).json()) as {
          institutions: unknown[];
        }
      ).institutions,
    ).toHaveLength(1);

    const created = await send(db, "POST", "/api/accounts", {
      name: "Savings",
      type: "savings",
      currency: "AUD",
      isPrivate: false,
      isSavings: true,
      institutionId: institution.id,
      owners: [
        { personId: alex, shareBp: 5000 },
        { personId: sam, shareBp: 5000 },
      ],
    });
    expect(created.status).toBe(201);
    const { account } = (await created.json()) as { account: { id: string; pool: string } };
    expect(account.pool).toBe("shared");
    const path = `/api/accounts/${account.id}`;

    expect((await send(db, "PATCH", path, { name: "Rainy day" })).status).toBe(200);
    expect((await send(db, "PATCH", path, { currency: "USD" })).status).toBe(400);
    expect((await send(db, "POST", `${path}/privacy`, { isPrivate: true })).status).toBe(400);

    // The low-balance line: PATCH writes it, the record echoes it and a later GET follows;
    // a negative is a 400 and the stored value stays.
    const raised = await send(db, "PATCH", path, { lowBalanceThresholdCents: 20_000 });
    expect(raised.status).toBe(200);
    const thresholdOf = (body: unknown) =>
      (body as { account: { lowBalanceThresholdCents: number } }).account.lowBalanceThresholdCents;
    expect(thresholdOf(await raised.json())).toBe(20_000);
    expect(thresholdOf(await (await send(db, "GET", path)).json())).toBe(20_000);
    expect((await send(db, "PATCH", path, { lowBalanceThresholdCents: -1 })).status).toBe(400);
    expect(thresholdOf(await (await send(db, "GET", path)).json())).toBe(20_000);

    const snap = await send(db, "POST", `${path}/snapshots`, {
      asOf: "2026-09-01",
      balanceCents: 1000,
      source: "statement",
    });
    expect(snap.status).toBe(201);
    expect(((await snap.json()) as { snapshot: { source: string } }).snapshot.source).toBe(
      "manual",
    );
    const listed = (await (await send(db, "GET", `${path}/snapshots`)).json()) as {
      snapshots: unknown[];
    };
    expect(listed.snapshots).toHaveLength(1);
    const balance = await send(db, "GET", `${path}/balance?asOf=2026-09-27`);
    expect(await balance.json()).toEqual({ asOf: "2026-09-27", balanceCents: 1000 });

    const closed = await send(db, "POST", `${path}/close`);
    expect(((await closed.json()) as { account: { closedOn: string } }).account.closedOn).toBe(
      "2026-09-27",
    );
    expect((await send(db, "POST", `${path}/close`)).status).toBe(409);
  });

  it("locks a closed account after its closed date, and carries the choice in the Conflict", async () => {
    const db = openDb();
    const { joint } = seed(db);
    const path = `/api/accounts/${joint}`;
    const line = (postedOn: string) => ({
      accountId: joint,
      postedOn,
      amountCents: -100,
      description: "later",
    });
    // Early close: refused with the later date and the manual entries; nothing is written.
    const early = await send(db, "POST", `${path}/close`, { closedOn: "2026-08-15" });
    expect(early.status).toBe(409);
    const refusal = (await early.json()) as {
      error: { code: string; details: Record<string, unknown> };
    };
    expect(refusal.error.code).toBe("Conflict");
    expect(refusal.error.details).toMatchObject({
      accountId: joint,
      closedOn: "2026-08-15",
      latestEntryDate: "2026-09-01",
      importedCount: 0,
    });
    expect(refusal.error.details.manualEntries).toEqual([
      { id: expect.any(String), postedOn: "2026-09-01" },
    ]);
    const via = await send(db, "PATCH", path, { closedOn: "2026-08-15" });
    expect(via.status).toBe(409);
    // The later date closes it.
    expect((await send(db, "POST", `${path}/close`, { closedOn: "2026-09-01" })).status).toBe(200);

    // On the closed date is allowed; after it is refused, as are a snapshot and a date moved across.
    const onDay = await send(db, "POST", "/api/ledger/transactions", line("2026-09-01"));
    expect(onDay.status).toBe(201);
    const { transaction } = (await onDay.json()) as { transaction: { id: string } };
    const id = transaction.id;
    const after = await send(db, "POST", "/api/ledger/transactions", line("2026-09-02"));
    expect(after.status).toBe(409);
    expect(
      ((await after.json()) as { error: { details: { closedOn: string } } }).error.details.closedOn,
    ).toBe("2026-09-01");
    const across = await send(db, "PATCH", `/api/ledger/transactions/${id}`, {
      postedOn: "2026-09-02",
    });
    expect(across.status).toBe(409);
    const snapshot = await send(db, "POST", `${path}/snapshots`, {
      asOf: "2026-09-02",
      balanceCents: 1,
    });
    expect(snapshot.status).toBe(409);
    const onSnapshot = await send(db, "POST", `${path}/snapshots`, {
      asOf: "2026-09-01",
      balanceCents: 1,
    });
    expect(onSnapshot.status).toBe(201);

    // Reopening lifts the lock.
    expect((await send(db, "PATCH", path, { closedOn: null })).status).toBe(200);
    const reopened = await send(db, "POST", "/api/ledger/transactions", line("2026-09-02"));
    expect(reopened.status).toBe(201);
  });

  it("carries a closing-balance warning on the account, never blocking the close", async () => {
    const db = openDb();
    const { joint } = seed(db);
    const path = `/api/accounts/${joint}`;
    type Warned = { id: string; warning?: { kind: string; balanceCents: number } };
    const read = async () =>
      ((await (await send(db, "GET", path)).json()) as { account: Warned }).account;
    // The seed's joint account holds one line dated 2026-09-01; closing on it leaves a balance.
    const balance = (await (await send(db, "GET", `${path}/balance?asOf=2026-09-01`)).json()) as {
      balanceCents: number;
    };
    expect(balance.balanceCents).not.toBe(0);
    expect((await read()).warning).toBeUndefined();
    const closed = await send(db, "POST", `${path}/close`, { closedOn: "2026-09-01" });
    expect(closed.status).toBe(200);
    const warning = { kind: "closing-balance", balanceCents: balance.balanceCents };
    expect(((await closed.json()) as { account: Warned }).account.warning).toEqual(warning);
    expect((await read()).warning).toEqual(warning);
    const archived = (await (await send(db, "GET", "/api/accounts")).json()) as {
      accounts: Warned[];
    };
    expect(archived.accounts.some((row) => row.id === joint)).toBe(false);
    const list = (await (await send(db, "GET", "/api/accounts?includeClosed=true")).json()) as {
      accounts: Warned[];
    };
    expect(list.accounts.find((row) => row.id === joint)?.warning).toEqual(warning);
    expect(list.accounts.filter((row) => row.id !== joint && row.warning !== undefined)).toEqual(
      [],
    );
    // A snapshot of zero on the closed date clears it.
    const snap = await send(db, "POST", `${path}/snapshots`, {
      asOf: "2026-09-01",
      balanceCents: 0,
    });
    expect(snap.status).toBe(201);
    expect((await read()).warning).toBeUndefined();
  });

  it("archives a closed account: the list holds it only with includeClosed=true", async () => {
    const db = openDb();
    const { mine, theirs, sys } = seed(db);
    closeAccount(sys, { id: theirs, closedOn: "2026-09-10" });
    expect(
      (await send(db, "POST", `/api/accounts/${mine}/close`, { closedOn: "2026-09-10" })).status,
    ).toBe(200);
    const names = async (path: string) =>
      ((await (await send(db, "GET", path)).json()) as { accounts: { name: string }[] }).accounts
        .map((a) => a.name)
        .sort();
    expect(await names("/api/accounts")).toEqual(["Joint"]);
    for (const other of [
      "includeClosed=false",
      "includeClosed=yes",
      "includeClosed=1",
      "includeClosed=",
    ]) {
      expect(await names(`/api/accounts?${other}`), other).toEqual(["Joint"]);
    }
    // Sam's closed private account is never Alex's, closed or not.
    expect(await names("/api/accounts?includeClosed=true")).toEqual(["Alex private", "Joint"]);
    const closed = (await (await send(db, "GET", `/api/accounts/${mine}`)).json()) as {
      account: { closedOn: string };
    };
    expect(closed.account.closedOn).toBe("2026-09-10");
    expect((await send(db, "PATCH", `/api/accounts/${mine}`, { closedOn: null })).status).toBe(200);
    expect(await names("/api/accounts")).toEqual(["Alex private", "Joint"]);
  });

  it("registers no route that deletes an account", () => {
    const routes = createApp(deps(openDb())).routes;
    const deleting = routes.filter((r) => r.method === "DELETE" || r.method === "ALL");
    // The scan is live: some DELETE route exists (transactions), so a missing one would show.
    expect(routes.some((r) => r.method === "DELETE")).toBe(true);
    // What must never exist is a route whose target is the account row itself; deleting a
    // thing that hangs off an account (an entered statement period, story 14.2) is allowed.
    expect(deleting.filter((r) => /^\/api\/accounts\/?(:id)?$/.test(r.path))).toEqual([]);
  });

  it("refuses an id or unknown field in a create body, and a bad balance query", async () => {
    const db = openDb();
    const { joint } = seed(db);
    const body = {
      id: "mine",
      name: "X",
      type: "savings",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: alex, shareBp: 10000 }],
    };
    expect((await send(db, "POST", "/api/accounts", body)).status).toBe(400);
    expect((await send(db, "GET", `/api/accounts/${joint}/balance?asOf=soon`)).status).toBe(400);
    expect((await send(db, "POST", "/api/accounts", undefined)).status).toBe(400);
  });

  it("lets the path id win over an id in the body", async () => {
    const db = openDb();
    const { joint, mine } = seed(db);
    const audits = (id: string) =>
      db.prepare("SELECT count(*) FROM audit_log WHERE account_id = ?").pluck().get(id);
    const mineAudits = audits(mine);
    const patched = await send(db, "PATCH", `/api/accounts/${joint}`, { id: mine, name: "z" });
    expect(patched.status).toBe(200);
    const name = (id: string) =>
      db.prepare("SELECT name FROM account WHERE id = ?").pluck().get(id);
    expect(name(joint)).toBe("z");
    expect(name(mine)).toBe("Alex private");
    const closed = await send(db, "POST", `/api/accounts/${joint}/snapshots`, {
      accountId: mine,
      asOf: "2026-09-01",
      balanceCents: 5,
    });
    expect(closed.status).toBe(201);
    expect(db.prepare("SELECT account_id FROM balance_snapshot").pluck().all()).toEqual([joint]);
    expect(audits(mine)).toBe(mineAudits);
  });

  it("answers 400 for a non-cash account's balance and for an empty asOf", async () => {
    const db = openDb();
    const { joint, sys } = seed(db);
    const brokerage = createAccount(sys, {
      name: "Broker",
      type: "brokerage",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: alex, shareBp: 10000 }],
    });
    expect(
      (await send(db, "GET", `/api/accounts/${brokerage}/balance?asOf=2026-09-27`)).status,
    ).toBe(400);
    expect((await send(db, "GET", `/api/accounts/${joint}/balance?asOf=`)).status).toBe(400);
  });

  it("lets either person share a public account and change who is on it (the I/O matrix)", async () => {
    const db = openDb();
    const { joint, sam, mine, sys } = seed(db);
    type Body = { error: { code: string; message: string } };
    type Account = {
      owners: { personId: string; shareBp: number }[];
      pool: string;
      removal?: { by: string; at: string; previousOwners: { personId: string; shareBp: number }[] };
    };
    const owners = (id: string) =>
      db
        .prepare("SELECT person_id FROM account_owner WHERE account_id = ? ORDER BY person_id")
        .pluck()
        .all(id);
    const make = (name: string, who: string) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate: false,
        owners: [{ personId: who, shareBp: 10000 }],
      });
    const two = (first: string, second: string) => [
      { personId: first, shareBp: 5000 },
      { personId: second, shareBp: 5000 },
    ];
    const get = async (id: string) =>
      ((await (await send(db, "GET", `/api/accounts/${id}`)).json()) as { account: Account })
        .account;

    // Share: an owner adds the other person; the audit row carries both lists.
    const own = make("Alex only", alex);
    const share = await send(db, "PATCH", `/api/accounts/${own}`, { owners: two(alex, sam) });
    expect(share.status).toBe(200);
    expect(owners(own)).toEqual([alex, sam]);
    const row = db
      .prepare(
        "SELECT before, after FROM audit_log WHERE account_id = ? AND action = 'update' ORDER BY at DESC, id DESC",
      )
      .get(own) as { before: string; after: string };
    const listed = (json: string) =>
      (JSON.parse(json) as Account).owners.map((o) => ({
        personId: o.personId,
        shareBp: o.shareBp,
      }));
    expect(listed(row.before)).toEqual([{ personId: alex, shareBp: 10000 }]);
    expect(listed(row.after)).toEqual(two(alex, sam));

    // Join: a non-owner adds themself to a sole-owner public account.
    const theirs = make("Sam only", sam);
    expect(
      (await send(db, "PATCH", `/api/accounts/${theirs}`, { owners: two(sam, alex) })).status,
    ).toBe(200);
    expect(owners(theirs)).toEqual([alex, sam]);

    // Takeover try: a non-owner who drops the owner, or who adds only themself, is refused.
    const target = make("Sam again", sam);
    const takeover = await send(db, "PATCH", `/api/accounts/${target}`, {
      owners: [{ personId: alex, shareBp: 10000 }],
    });
    expect(takeover.status).toBe(400);
    expect((await takeover.json()) as Body).toEqual({
      error: {
        code: "Validation",
        message: "Add yourself to the current owners: you cannot change who else owns this account",
      },
    });
    expect(owners(target)).toEqual([sam]);

    // Remove other: an owner drops the other person from a shared account.
    expect(
      (
        await send(db, "PATCH", `/api/accounts/${joint}`, {
          owners: [{ personId: alex, shareBp: 10000 }],
        })
      ).status,
    ).toBe(200);
    expect(owners(joint)).toEqual([alex]);

    // Leave, then read the marker and rejoin (Alex was on `theirs` at 50%).
    const leave = await send(db, "PATCH", `/api/accounts/${theirs}`, {
      owners: [{ personId: sam, shareBp: 10000 }],
    });
    expect(leave.status).toBe(200);
    const left = await get(theirs);
    expect(left.owners).toEqual([{ personId: sam, shareBp: 10000 }]);
    expect(left.removal).toMatchObject({
      by: alex,
      previousOwners: expect.arrayContaining(two(sam, alex)),
    });
    expect(
      (
        (await (await send(db, "GET", "/api/accounts")).json()) as {
          accounts: (Account & { id: string })[];
        }
      ).accounts.find((a) => a.id === theirs)?.removal?.by,
    ).toBe(alex);
    const back = await send(db, "POST", `/api/accounts/${theirs}/rejoin`);
    expect(back.status).toBe(200);
    const rejoined = ((await back.json()) as { account: Account }).account;
    expect(rejoined.owners).toHaveLength(2);
    expect(rejoined.owners).toEqual(expect.arrayContaining(two(sam, alex)));
    expect(rejoined.removal).toBeUndefined();
    expect((await get(theirs)).removal).toBeUndefined();

    // Rejoin when already an owner, and for an account the person was never removed from.
    for (const id of [theirs, own]) {
      const again = await send(db, "POST", `/api/accounts/${id}/rejoin`);
      expect(again.status).toBe(400);
    }
    const never = await send(db, "POST", `/api/accounts/${make("Sam third", sam)}/rejoin`);
    expect(never.status).toBe(400);
    expect((await never.json()) as Body).toEqual({
      error: { code: "Validation", message: "You were not removed from this account" },
    });

    // Empty, and a private account's owners.
    expect((await send(db, "PATCH", `/api/accounts/${own}`, { owners: [] })).status).toBe(400);
    expect(
      (await send(db, "PATCH", `/api/accounts/${mine}`, { owners: two(alex, sam) })).status,
    ).toBe(400);
    expect(
      (
        await send(db, "PATCH", `/api/accounts/${mine}`, {
          owners: [{ personId: sam, shareBp: 10000 }],
        })
      ).status,
    ).toBe(400);
  });

  it("guards both privacy switches with Conflict bodies", async () => {
    const db = openDb();
    const { mine, sys } = seed(db);
    type Body = { error: { code: string; message: string; details?: unknown } };
    const solo = createAccount(sys, {
      name: "Solo",
      type: "transaction",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: alex, shareBp: 10000 }],
    });
    createTransaction(sys, {
      accountId: solo,
      postedOn: "2026-09-01",
      amountCents: -1,
      description: "s",
    });
    const toPrivate = await send(db, "POST", `/api/accounts/${solo}/privacy`, { isPrivate: true });
    expect(toPrivate.status).toBe(409);
    expect(((await toPrivate.json()) as Body).error.code).toBe("Conflict");

    const payee = createPayee(sys, { name: "Chemist", originAccountId: mine });
    const used = createTransaction(sys, {
      accountId: mine,
      postedOn: "2026-09-01",
      amountCents: -1,
      description: "p",
      payeeId: payee.id,
    });
    const toPublic = await send(db, "POST", `/api/accounts/${mine}/privacy`, { isPrivate: false });
    expect(toPublic.status).toBe(409);
    const body = (await toPublic.json()) as Body;
    expect(body.error.code).toBe("Conflict");
    expect(body.error.message).toContain('payee "Chemist"');
    expect(body.error.details).toEqual({
      payees: [{ id: payee.id, name: "Chemist" }],
      tags: [],
      activities: [],
      owners: [{ personId: alex, displayName: "Alex" }],
    });
    deleteTransaction(sys, { id: used });
    expect(
      (await send(db, "POST", `/api/accounts/${mine}/privacy`, { isPrivate: false })).status,
    ).toBe(200);
  });

  it("is read-only in demo mode", async () => {
    const db = openDb();
    const { joint } = seed(db);
    const demo: Authn = { kind: "demo" };
    const writes: [string, string, unknown][] = [
      ["POST", "/api/accounts", {}],
      ["PATCH", `/api/accounts/${joint}`, { name: "x" }],
      ["POST", `/api/accounts/${joint}/close`, {}],
      ["POST", `/api/accounts/${joint}/privacy`, { isPrivate: false }],
      ["POST", `/api/accounts/${joint}/snapshots`, { asOf: "2026-09-01", balanceCents: 1 }],
      ["POST", "/api/accounts/institutions", { name: "x", kind: "bank" }],
    ];
    for (const [method, path, body] of writes) {
      expect((await send(db, method, path, body, demo)).status, path).toBe(409);
    }
    expect((await send(db, "GET", "/api/accounts", undefined, demo)).status).toBe(200);
  });
});

// Story 14.5: POST /api/loans adds a home loan by hand — account, terms and starting rate in
// one atomic save. The 201 answers the account so the web client can open its detail, every
// refusal answers 400 `Validation` with nothing saved, and demo mode refuses with 409.
describe("POST /api/loans", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };

  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    return { sam, d };
  }

  const send = (db: Db, method: string, path: string, body?: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request(path, {
      method,
      headers: json,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** The AC 2 loan: $400,000.00 @ 6%, 20 years, $2,865.75 a month. */
  const handLoan = (over: Record<string, unknown> = {}) => ({
    name: "Home loan",
    lender: "Hand Bank",
    loanType: "principal_and_interest",
    rate: "6",
    termMonths: 240,
    startOn: "2026-09-15",
    borrowedCents: 40_000_000,
    repaymentCents: 286_575,
    repaymentCadence: "monthly",
    owners: [{ personId: alex, shareBp: 10_000 }],
    ...over,
  });

  const counts = (db: Db) => ({
    accounts: db.prepare("SELECT count(*) FROM account").pluck().get() as number,
    terms: db.prepare("SELECT count(*) FROM loan_terms").pluck().get() as number,
    rates: db.prepare("SELECT count(*) FROM loan_rate_change").pluck().get() as number,
    audit: db.prepare("SELECT count(*) FROM audit_log").pluck().get() as number,
  });

  it("needs a session", async () => {
    const db = openDb();
    const res = await createApp(deps(db)).request("/api/loans", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(handLoan()),
    });
    expect(res.status).toBe(401);
    expect(counts(db).accounts).toBe(0);
  });

  it("creates the loan and answers the account the detail page reads", async () => {
    const db = openDb();
    seed(db);
    const before = counts(db);
    const res = await send(db, "POST", "/api/loans", handLoan());
    expect(res.status).toBe(201);
    const { account } = (await res.json()) as {
      account: { id: string; name: string; type: string; isPrivate: boolean };
    };
    expect(account).toMatchObject({ name: "Home loan", type: "home_loan", isPrivate: false });

    // The detail's loan-schedule call answers the walk its terms imply.
    const schedule = await send(db, "GET", `/api/accounts/${account.id}/loan-schedule`);
    expect(schedule.status).toBe(200);
    const body = (await schedule.json()) as {
      accountId: string;
      schedule: { currentRate: string; terms: { borrowedCents: number } } | null;
    };
    expect(body.accountId).toBe(account.id);
    expect(body.schedule).not.toBeNull();
    expect(body.schedule?.currentRate).toBe("6");
    expect(body.schedule?.terms.borrowedCents).toBe(40_000_000);

    expect(counts(db)).toEqual({
      accounts: 1,
      terms: 1,
      rates: 1,
      audit: before.audit + 3, // createAccount + setLoanTerms + addLoanRateChange, no more
    });
    const entities = db
      .prepare("SELECT entity, action FROM audit_log WHERE account_id = ? ORDER BY rowid")
      .all(account.id);
    expect(entities).toEqual([
      { entity: "account", action: "create" },
      { entity: "loan_terms", action: "create" },
      { entity: "loan_rate_change", action: "create" },
    ]);
  });

  it("refuses terms the projection could never walk, saving nothing", async () => {
    const db = openDb();
    seed(db);
    const before = counts(db);
    // $100.00 a month never reaches the $2,000.00 the first month's interest costs.
    const res = await send(db, "POST", "/api/loans", handLoan({ repaymentCents: 10_000 }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("Validation");
    expect(counts(db)).toEqual(before);
  });

  it("refuses an invalid body — money, rate, term, owners, unknown fields", async () => {
    const db = openDb();
    seed(db);
    const before = counts(db);
    const bodies: unknown[] = [
      handLoan({ borrowedCents: 0 }),
      handLoan({ repaymentCents: -5 }),
      handLoan({ rate: 6 }),
      handLoan({ rate: "6%" }),
      handLoan({ termMonths: 1201 }),
      handLoan({ startOn: "2026-13-45" }),
      handLoan({ repaymentCadence: "daily" }),
      handLoan({ owners: [] }),
      handLoan({ owners: [{ personId: alex, shareBp: 9_000 }] }),
      handLoan({ isPrivate: false }),
    ];
    for (const body of bodies) {
      const res = await send(db, "POST", "/api/loans", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("Validation");
    }
    expect(counts(db)).toEqual(before);
  });

  it("is read-only in demo mode", async () => {
    const db = openDb();
    seed(db);
    const before = counts(db);
    const res = await send(db, "POST", "/api/loans", handLoan(), { kind: "demo" });
    expect(res.status).toBe(409);
    expect(counts(db)).toEqual(before);
  });
});

describe("POST /api/accounts/leave-household", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };
  const path = "/api/accounts/leave-household";

  /** Alex is the signed-in login, with a private account and a joint one with Sam. */
  function seed(db: Db) {
    addPerson(db);
    db.prepare(
      `INSERT INTO auth_account (id, user_id, account_id, provider_id, password, created_at, updated_at)
       VALUES ('acc-a', 'user-a', 'user-a', 'credential', 'old-hash', 'x', 'x')`,
    ).run();
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const make = (name: string, isPrivate: boolean, owners: [string, number][]) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })),
      });
    const joint = make("Joint", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const mine = make("Alex private", true, [[alex, 10000]]);
    const entry = createTransaction(sys, {
      accountId: mine,
      postedOn: "2026-09-01",
      amountCents: -100,
      description: "alex only",
    });
    return { sam, joint, mine, entry };
  }

  const send = (db: Db, body?: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request(path, {
      method: "POST",
      headers: json,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const count = (db: Db, sql: string, ...args: unknown[]) =>
    db
      .prepare(sql)
      .pluck()
      .get(...args) as number;

  it("deletes Alex's private data, hands over the joint account and clears the session cookie", async () => {
    const db = openDb();
    const { sam, joint, mine, entry } = seed(db);
    const refreshed = "pangolin.session_token=new; Path=/; HttpOnly; Secure; SameSite=Strict";
    const res = await send(
      db,
      { confirm: true },
      {
        kind: "live",
        gateway: fakeGateway(new Date(), [refreshed]),
      },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ left: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The browser's session cookies are deleted, with their own attributes; the gateway's
    // refreshed cookie does not follow them.
    expect(res.headers.getSetCookie()).toEqual([
      "pangolin.session_token=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict",
      "pangolin.session_data=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict",
    ]);
    expect(count(db, "SELECT count(*) FROM account WHERE id = ?", mine)).toBe(0);
    expect(count(db, 'SELECT count(*) FROM "transaction" WHERE id = ?', entry)).toBe(0);
    expect(
      db.prepare("SELECT person_id FROM account_owner WHERE account_id = ?").pluck().all(joint),
    ).toEqual([sam]);
    expect(
      count(db, "SELECT count(*) FROM person WHERE id = ? AND deleted_at IS NOT NULL", alex),
    ).toBe(1);
    expect(count(db, "SELECT count(*) FROM auth_passkey WHERE user_id = 'user-a'")).toBe(0);
  });

  it("answers 400 and changes nothing without a confirmation", async () => {
    const db = openDb();
    seed(db);
    const before = count(db, "SELECT count(*) FROM audit_log");
    for (const body of [{}, { confirm: false }, { confirm: "yes" }, { confirm: true, x: 1 }]) {
      const res = await send(db, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
    expect((await send(db, "not json" as never)).status).toBe(400);
    expect(count(db, "SELECT count(*) FROM audit_log")).toBe(before);
    expect(count(db, "SELECT count(*) FROM person WHERE deleted_at IS NOT NULL")).toBe(0);
  });

  it("answers 403 ReauthRequired and changes nothing when the session is older than the window", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const stale: Authn = {
      kind: "live",
      gateway: fakeGateway(new Date("2026-09-26T00:00:00Z")),
    };
    const res = await send(db, { confirm: true }, stale);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("ReauthRequired");
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(count(db, "SELECT count(*) FROM account WHERE id = ?", mine)).toBe(1);
    expect(count(db, "SELECT count(*) FROM person WHERE deleted_at IS NOT NULL")).toBe(0);
  });

  it("answers 409 Conflict, changing nothing, when Alex is the only person", async () => {
    const db = openDb();
    const { sam, mine } = seed(db);
    db.prepare("UPDATE person SET deleted_at = 'x' WHERE id = ?").run(sam);
    const res = await send(db, { confirm: true });
    expect(res.status).toBe(409);
    expect(count(db, "SELECT count(*) FROM account WHERE id = ?", mine)).toBe(1);
    expect(count(db, "SELECT count(*) FROM auth_passkey WHERE user_id = 'user-a'")).toBe(1);
  });

  it("needs a session, and is read-only in demo mode", async () => {
    const db = openDb();
    seed(db);
    const anonymous = await createApp(deps(db)).request(path, {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(anonymous.status).toBe(401);
    const demo = await send(db, { confirm: true }, { kind: "demo" });
    expect(demo.status).toBe(409);
    expect(count(db, "SELECT count(*) FROM person WHERE deleted_at IS NOT NULL")).toBe(0);
  });

  it("is not shadowed by the account routes", async () => {
    const db = openDb();
    seed(db);
    // `leave-household` is not an account id: a GET answers like any unknown account.
    expect((await createApp(deps(db)).request(path, { headers: json })).status).toBe(404);
  });
});

describe("/api/classify", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };

  /** Alex is the signed-in login; Sam (the partner) owns a private account with scoped rows. */
  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const account = (name: string, isPrivate: boolean, owners: [string, number][]) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })),
      });
    const joint = account("Joint", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const mine = account("Alex private", true, [[alex, 10000]]);
    const theirs = account("Sam private", true, [[sam, 10000]]);
    return { sam, joint, mine, theirs, sys };
  }

  const send = (db: Db, method: string, path: string, body?: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request(path, {
      method,
      headers: json,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  it("needs a session", async () => {
    expect((await createApp(deps(openDb())).request("/api/classify/payees")).status).toBe(401);
  });

  it("creates, lists, edits and deletes household-wide rows", async () => {
    const db = openDb();
    seed(db);
    const group = (await (
      await send(db, "POST", "/api/classify/category-groups", { name: "Pets", kind: "expense" })
    ).json()) as { categoryGroup: { id: string; sort: number } };
    expect(group.categoryGroup.sort).toBe(1);
    expect(
      (await send(db, "POST", "/api/classify/category-groups", { name: "Pets", kind: "expense" }))
        .status,
    ).toBe(409);
    expect(
      (
        await send(db, "PATCH", `/api/classify/category-groups/${group.categoryGroup.id}`, {
          sort: 5,
        })
      ).status,
    ).toBe(200);
    const created = await send(db, "POST", "/api/classify/categories", {
      groupId: group.categoryGroup.id,
      name: "Food",
    });
    expect(created.status).toBe(201);
    const { category } = (await created.json()) as { category: { id: string } };
    expect(
      (await send(db, "PATCH", `/api/classify/categories/${category.id}`, { isFixedCost: true }))
        .status,
    ).toBe(200);
    const tax = await send(db, "POST", "/api/classify/tax-categories", { code: "X1", label: "X" });
    expect(tax.status).toBe(201);
    const { taxCategory } = (await tax.json()) as { taxCategory: { id: string } };
    expect(
      (
        await send(db, "PATCH", `/api/classify/tax-categories/${taxCategory.id}`, {
          defaultDeductibleBp: 100,
        })
      ).status,
    ).toBe(200);
    const deleted = await send(db, "DELETE", `/api/classify/categories/${category.id}`);
    expect(deleted.status).toBe(200);
    expect(
      (
        (await (await send(db, "GET", "/api/classify/categories")).json()) as {
          categories: unknown[];
        }
      ).categories,
    ).toEqual([]);
    expect((await send(db, "DELETE", `/api/classify/categories/${category.id}`)).status).toBe(404);
    // Groups and tax categories have no delete route.
    expect(
      (await send(db, "DELETE", `/api/classify/category-groups/${group.categoryGroup.id}`)).status,
    ).toBe(404);
  });

  it("answers 404 to the partner's scoped rows for every read and write", async () => {
    const db = openDb();
    const { sam, sys, theirs } = seed(db);
    const samCtx: UseCaseContext = {
      ...sys,
      viewer: personViewer(sam, sys.clock.now()),
    };
    const payee = createPayee(samCtx, { name: "Secret", originAccountId: theirs });
    const tag = createTag(samCtx, { name: "secret", originAccountId: theirs });
    const alias = createPayeeAlias(samCtx, {
      payeeId: payee.id,
      pattern: "secret",
      matchKind: "prefix",
      originAccountId: theirs,
    });
    const activity = createActivity(samCtx, { name: "Secret trip", originAccountId: theirs });
    const calls: [string, string, unknown?][] = [
      ["GET", `/api/classify/payees/${payee.id}`],
      ["PATCH", `/api/classify/payees/${payee.id}`, { name: "x" }],
      ["DELETE", `/api/classify/payees/${payee.id}`],
      ["GET", `/api/classify/tags/${tag.id}`],
      ["PATCH", `/api/classify/tags/${tag.id}`, { name: "x" }],
      ["DELETE", `/api/classify/tags/${tag.id}`],
      ["GET", `/api/classify/payees/aliases/${alias.id}`],
      ["PATCH", `/api/classify/payees/aliases/${alias.id}`, { matchKind: "exact" }],
      ["DELETE", `/api/classify/payees/aliases/${alias.id}`],
      ["GET", `/api/classify/activities/${activity.id}`],
      ["PATCH", `/api/classify/activities/${activity.id}`, { name: "x" }],
      ["DELETE", `/api/classify/activities/${activity.id}`],
    ];
    for (const [method, path, body] of calls) {
      const res = await send(db, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(
      ((await (await send(db, "GET", "/api/classify/payees")).json()) as { payees: unknown[] })
        .payees,
    ).toEqual([]);
    // Passing the partner's private account as an origin is a 404, like an unknown account.
    for (const [path, body] of [
      ["/api/classify/payees", { name: "P", originAccountId: theirs }],
      ["/api/classify/tags", { name: "T", originAccountId: theirs }],
      ["/api/classify/activities", { name: "A", originAccountId: theirs }],
    ] as const) {
      expect((await send(db, "POST", path, body)).status, path).toBe(404);
    }
    // A client cannot name a scope.
    expect(
      (await send(db, "POST", "/api/classify/payees", { name: "P", scopePersonId: sam })).status,
    ).toBe(400);
  });

  it("creates a same-name shared payee beside the partner's hidden scoped one", async () => {
    const db = openDb();
    const { sam, sys, theirs, mine } = seed(db);
    const samCtx: UseCaseContext = {
      ...sys,
      viewer: personViewer(sam, sys.clock.now()),
    };
    createPayee(samCtx, { name: "Woolworths", originAccountId: theirs });
    const shared = await send(db, "POST", "/api/classify/payees", { name: "Woolworths" });
    expect(shared.status).toBe(201);
    const again = await send(db, "POST", "/api/classify/payees", { name: "Woolworths" });
    expect(again.status).toBe(409);
    expect(JSON.stringify(await again.json())).not.toMatch(/scope|private/i);
    // Alex's own private origin gives an Alex-scoped row, never returned with its origin.
    const own = await send(db, "POST", "/api/classify/payees", {
      name: "Woolworths",
      originAccountId: mine,
    });
    expect(own.status).toBe(201);
    expect(JSON.stringify(await own.json())).not.toContain(mine);
  });

  it("covers aliases and activities", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const payee = (await (
      await send(db, "POST", "/api/classify/payees", { name: "P" })
    ).json()) as {
      payee: { id: string };
    };
    const alias = await send(db, "POST", "/api/classify/payees/aliases", {
      payeeId: payee.payee.id,
      pattern: "^P",
      matchKind: "regex",
    });
    expect(alias.status).toBe(201);
    const { alias: made } = (await alias.json()) as { alias: { id: string } };
    expect(
      (
        await send(db, "POST", "/api/classify/payees/aliases", {
          payeeId: payee.payee.id,
          pattern: "(",
          matchKind: "regex",
        })
      ).status,
    ).toBe(400);
    expect((await send(db, "GET", `/api/classify/payees/aliases/${made.id}`)).status).toBe(200);
    expect(
      (await send(db, "PATCH", `/api/classify/payees/aliases/${made.id}`, { matchKind: "prefix" }))
        .status,
    ).toBe(200);
    expect((await send(db, "GET", "/api/classify/payees/aliases")).status).toBe(200);
    expect((await send(db, "DELETE", `/api/classify/payees/aliases/${made.id}`)).status).toBe(200);

    const act = await send(db, "POST", "/api/classify/activities", {
      name: "Japan",
      startsOn: "2026-10-01",
      endsOn: "2026-10-02",
      budgetCents: 100,
      originAccountId: mine,
    });
    expect(act.status).toBe(201);
    const { activity } = (await act.json()) as { activity: { id: string; scopePersonId: string } };
    expect(activity.scopePersonId).toBe(alex);
    expect(
      (await send(db, "PATCH", `/api/classify/activities/${activity.id}`, { endsOn: "2026-09-01" }))
        .status,
    ).toBe(400);
    expect((await send(db, "DELETE", `/api/classify/activities/${activity.id}`)).status).toBe(200);
    expect((await send(db, "DELETE", `/api/classify/payees/${payee.payee.id}`)).status).toBe(200);
  });

  it("is read-only in demo mode", async () => {
    const db = openDb();
    seed(db);
    const demo: Authn = { kind: "demo" };
    const writes: [string, string, unknown][] = [
      ["POST", "/api/classify/category-groups", { name: "x", kind: "expense" }],
      ["PATCH", "/api/classify/category-groups/x", {}],
      ["POST", "/api/classify/categories", {}],
      ["PATCH", "/api/classify/categories/x", {}],
      ["DELETE", "/api/classify/categories/x", undefined],
      ["POST", "/api/classify/tax-categories", {}],
      ["PATCH", "/api/classify/tax-categories/x", {}],
      ["POST", "/api/classify/tags", {}],
      ["PATCH", "/api/classify/tags/x", {}],
      ["DELETE", "/api/classify/tags/x", undefined],
      ["POST", "/api/classify/payees", {}],
      ["PATCH", "/api/classify/payees/x", {}],
      ["DELETE", "/api/classify/payees/x", undefined],
      ["POST", "/api/classify/payees/aliases", {}],
      ["PATCH", "/api/classify/payees/aliases/x", {}],
      ["DELETE", "/api/classify/payees/aliases/x", undefined],
      ["POST", "/api/classify/activities", {}],
      ["PATCH", "/api/classify/activities/x", {}],
      ["DELETE", "/api/classify/activities/x", undefined],
    ];
    for (const [method, path, body] of writes) {
      expect((await send(db, method, path, body, demo)).status, `${method} ${path}`).toBe(409);
    }
    expect((await send(db, "GET", "/api/classify/payees", undefined, demo)).status).toBe(200);
  });
});

describe("GET /api/ledger/transactions hidden names", () => {
  // The only login in the helpers is Alex's, so Alex is the partner here: Sam hides one name
  // (Alex sees the placeholder) and Alex hides another (Alex sees the real name).
  it("shows the partner 'Hidden until <date>' and no payee, and the hider the real name", async () => {
    const db = openDb();
    const alex = "01J0000000000000000000000A";
    addPerson(db);
    const d = deps(db);
    const ctx: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(ctx, { displayName: "Sam", colour: "#000000" });
    const joint = createAccount(ctx, {
      name: "Joint",
      type: "transaction",
      currency: "AUD",
      isPrivate: false,
      owners: [
        { personId: alex, shareBp: 5000 },
        { personId: sam, shareBp: 5000 },
      ],
    });
    const add = (description: string) =>
      createTransaction(ctx, {
        accountId: joint,
        postedOn: "2026-09-01",
        amountCents: -100,
        description,
      });
    const samsSecret = add("Sam surprise gift");
    const alexsSecret = add("Alex surprise gift");
    db.prepare(
      "INSERT INTO payee (id, name, created_at, updated_at) VALUES ('PY1','Secret Shop','t','t')",
    ).run();
    const hide = (id: string, by: string) =>
      db
        .prepare(
          "UPDATE \"transaction\" SET name_hidden_until = '2999-03-12', name_hidden_by = ?, payee_id = 'PY1' WHERE id = ?",
        )
        .run(by, id);
    hide(samsSecret, sam);
    hide(alexsSecret, alex);
    const res = await createApp(deps(db)).request("/api/ledger/transactions", signedIn);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      transactions: { id: string; descriptionRaw: string; payeeId: string | null }[];
    };
    const sams = body.transactions.find((t) => t.id === samsSecret);
    expect(sams?.descriptionRaw).toBe("Hidden until 12 Mar 2999");
    expect(sams?.payeeId).toBeNull();
    expect(body.transactions.find((t) => t.id === alexsSecret)?.descriptionRaw).toBe(
      "Alex surprise gift",
    );
    expect(text).not.toContain("Sam surprise gift");
    expect(JSON.stringify(sams)).not.toContain("Secret Shop");
  });
});

describe("GET /api/system/jobs", () => {
  function insertJob(db: Db, id: string, kind: string, status: string, finishedAt: string | null) {
    db.prepare(
      `INSERT INTO job (id, kind, lane, payload, status, attempts, max_attempts, run_at,
         last_error, created_at, updated_at, finished_at)
       VALUES (?, ?, 'net', '{"account":"secret-payload"}', ?, 3, 3, 'x',
         'Error: secret-error-text', 'x', 'x', ?)`,
    ).run(id, kind, status, finishedAt);
  }

  it("answers 401 Unauthenticated without a session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request("/api/system/jobs");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "Unauthenticated", message: "Sign in first" },
    });
  });

  it("answers 401 for a session whose user has no person", async () => {
    const res = await createApp(deps(openDb())).request("/api/system/jobs", signedIn);
    expect(res.status).toBe(401);
  });

  it("returns an empty list when no job is dead", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request("/api/system/jobs", signedIn);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dead: [] });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("lists dead jobs by kind and failure time only, newest first", async () => {
    const db = openDb();
    addPerson(db);
    insertJob(db, "01JOB0000000000000000000A1", "price-fetch", "dead", "2026-09-27T01:00:00.000Z");
    insertJob(db, "01JOB0000000000000000000A2", "backup-push", "dead", "2026-09-27T02:00:00.000Z");
    insertJob(db, "01JOB0000000000000000000A3", "price-fetch", "done", "2026-09-27T03:00:00.000Z");
    const res = await createApp(deps(db)).request("/api/system/jobs", signedIn);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      dead: [
        { kind: "backup-push", failedAt: "2026-09-27T02:00:00.000Z" },
        { kind: "price-fetch", failedAt: "2026-09-27T01:00:00.000Z" },
      ],
    });
    expect(text).not.toContain("secret");
    expect(text).not.toContain("01JOB");
  });

  it("lists at most 50", async () => {
    const db = openDb();
    addPerson(db);
    for (let i = 0; i < 55; i++) {
      const at = `2026-09-27T00:00:${String(i).padStart(2, "0")}.000Z`;
      insertJob(db, `01JOB00000000000000000${String(i).padStart(4, "0")}`, "k", "dead", at);
    }
    const res = await createApp(deps(db)).request("/api/system/jobs", signedIn);
    const body = (await res.json()) as { dead: unknown[] };
    expect(body.dead).toHaveLength(50);
  });
});

describe("GET /api/system/backup", () => {
  function insertBackup(db: Db, id: string, resticId: string | null, pushedAt: string | null) {
    db.prepare(
      `INSERT INTO backup_snapshot (id, taken_at, schema_version, push_job_id,
         restic_snapshot_id, pushed_at, created_at, updated_at)
       VALUES (?, '2026-09-27T00:00:00.000Z', 6, 'j', ?, ?, 'x', 'x')`,
    ).run(id, resticId, pushedAt);
  }

  it("answers 401 without a session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp({ ...deps(db), backupConfigured: true }).request(
      "/api/system/backup",
    );
    expect(res.status).toBe(401);
  });

  it("says when backups are not configured", async () => {
    const db = openDb();
    addPerson(db);
    insertBackup(db, "A", "1".repeat(64), "2026-09-27T00:05:00.000Z");
    const res = await createApp(deps(db)).request("/api/system/backup", signedIn);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      configured: false,
      last: null,
      stale: false,
      check: null,
      drill: null,
    });
  });

  it("shows the last pushed backup's times and restic snapshot ID", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp({ ...deps(db), backupConfigured: true });
    expect(await (await app.request("/api/system/backup", signedIn)).json()).toEqual({
      configured: true,
      last: null,
      stale: false,
      check: null,
      drill: null,
    });
    insertBackup(db, "A", "1".repeat(64), "2026-09-27T00:05:00.000Z");
    insertBackup(db, "B", "2".repeat(64), "2026-09-28T00:05:00.000Z");
    insertBackup(db, "C", null, null);
    expect(await (await app.request("/api/system/backup", signedIn)).json()).toEqual({
      configured: true,
      last: {
        snapshotId: "2".repeat(64),
        takenAt: "2026-09-27T00:00:00.000Z",
        pushedAt: "2026-09-28T00:05:00.000Z",
      },
      // The fixed clock is 2026-09-27: the last good backup is newer than that.
      stale: false,
      check: null,
      drill: null,
    });
  });

  it("warns when the last good backup is over 48 hours old, and shows the check and drill", async () => {
    const db = openDb();
    addPerson(db);
    insertBackup(db, "A", "1".repeat(64), "2026-09-27T00:05:00.000Z");
    const later = { ...deps(db), backupConfigured: true, clock: fixedClockAt("2026-09-30") };
    db.prepare(
      "INSERT INTO backup_verification (id, kind, at, ok, summary) VALUES ('V1', 'check', '2026-09-28T03:30:00.000Z', 0, 'restic check exited with 1')",
    ).run();
    db.prepare(
      "INSERT INTO backup_verification (id, kind, at, ok, summary) VALUES ('V2', 'drill', '2026-09-01T04:00:00.000Z', 1, 'restored and verified')",
    ).run();
    const body = await (await createApp(later).request("/api/system/backup", signedIn)).json();
    expect(body).toMatchObject({
      configured: true,
      stale: true,
      check: { ok: false, summary: "restic check exited with 1" },
      drill: { ok: true, summary: "restored and verified" },
    });
  });
});

describe("GET /healthz with a stale backup", () => {
  it("stays 200 and ready, with a warning in the body only when the backup is stale", async () => {
    const db = openDb();
    db.prepare(
      `INSERT INTO backup_snapshot (id, taken_at, schema_version, push_job_id,
         restic_snapshot_id, pushed_at, created_at, updated_at)
       VALUES ('A', '2026-09-27T00:00:00.000Z', 6, 'j', ?, '2026-09-27T00:05:00.000Z', 'x', 'x')`,
    ).run("1".repeat(64));
    const at = (day: string) => ({
      ...deps(db),
      backupConfigured: true,
      clock: fixedClockAt(day),
      healthz: {
        expectedSchemaVersion: MIGRATIONS,
        // The runner ticked just now by whichever fixed clock is used.
        runner: () => ({ ...ticking, lastTickAt: fixedClockAt(day).now().epochMilliseconds }),
      },
    });
    const fresh = await createApp(at("2026-09-28")).request("/healthz");
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toEqual({ ok: true });
    const stale = await createApp(at("2026-09-30")).request("/healthz");
    expect(stale.status).toBe(200);
    expect(await stale.json()).toEqual({ ok: true, warnings: ["backup-stale"] });
    // Not configured: never a warning.
    const off = await createApp({ ...at("2026-09-30"), backupConfigured: false }).request(
      "/healthz",
    );
    expect(await off.json()).toEqual({ ok: true });
  });
});

describe("the recovery bundle warning", () => {
  const A = "20261003T010203Z-a1b2";
  const B = "20261104T050607Z-c3d4";
  const confirm = (db: Db, bundleId: string) =>
    db
      .prepare(
        "INSERT OR REPLACE INTO recovery_bundle (id, bundle_id, confirmed_at) VALUES (1, ?, 'x')",
      )
      .run(bundleId);

  it("warns in /healthz while the bundle is unconfirmed, staying 200 and ok", async () => {
    const db = openDb();
    const res = await createApp({ ...deps(db), bundleId: A }).request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, warnings: ["recovery-bundle-unconfirmed"] });
  });

  it("stops warning once that id is confirmed, and warns again for a new bundle", async () => {
    const db = openDb();
    confirm(db, A);
    const confirmed = await createApp({ ...deps(db), bundleId: A }).request("/healthz");
    expect(await confirmed.json()).toEqual({ ok: true });
    const fresh = await createApp({ ...deps(db), bundleId: B }).request("/healthz");
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toEqual({ ok: true, warnings: ["recovery-bundle-unconfirmed"] });
  });

  it("never warns without a bundle id (dev, CI)", async () => {
    const db = openDb();
    expect(await (await createApp(deps(db)).request("/healthz")).json()).toEqual({ ok: true });
  });

  it("keeps a failing check failing, with the warning beside it", async () => {
    const db = openDb();
    const app = createApp({
      ...deps(db),
      bundleId: A,
      healthz: { expectedSchemaVersion: MIGRATIONS, runner: () => undefined },
    });
    const res = await app.request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      failing: ["jobs"],
      warnings: ["recovery-bundle-unconfirmed"],
    });
  });

  it("counts a failed read as unconfirmed", async () => {
    const db = openDb();
    const broken: UnitOfWork = {
      transaction: () => {
        throw new Error("SQLITE_IOERR");
      },
      read: () => {
        throw new Error("SQLITE_IOERR");
      },
    };
    const res = await createApp({ ...deps(db), uow: broken, bundleId: A }).request("/healthz");
    expect(await res.json()).toMatchObject({ warnings: ["recovery-bundle-unconfirmed"] });
  });

  it("GET /api/system/recovery-bundle needs a session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp({ ...deps(db), bundleId: A }).request(
      "/api/system/recovery-bundle",
    );
    expect(res.status).toBe(401);
  });

  it("GET /api/system/recovery-bundle says whether the current id is confirmed", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp({ ...deps(db), bundleId: A });
    const before = await app.request("/api/system/recovery-bundle", signedIn);
    expect(before.status).toBe(200);
    expect(before.headers.get("cache-control")).toBe("no-store");
    expect(await before.json()).toEqual({ confirmed: false, bundleId: A });
    confirm(db, A);
    expect(await (await app.request("/api/system/recovery-bundle", signedIn)).json()).toEqual({
      confirmed: true,
      bundleId: A,
    });
    const none = await createApp(deps(db)).request("/api/system/recovery-bundle", signedIn);
    expect(await none.json()).toEqual({ confirmed: true });
  });
});

describe("session cookies", () => {
  const refreshed = "pangolin.session_token=new; Path=/; HttpOnly; Secure; SameSite=Strict";

  it("passes the gateway's refreshed cookie on, on success and on 401", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(
      deps(db, { kind: "live", gateway: fakeGateway(new Date(), [refreshed]) }),
    );
    const ok = await app.request("/api/system/jobs", signedIn);
    expect(ok.status).toBe(200);
    expect(ok.headers.getSetCookie()).toEqual([refreshed]);
    db.prepare("DELETE FROM person").run();
    const refused = await app.request("/api/system/jobs", signedIn);
    expect(refused.status).toBe(401);
    expect(refused.headers.getSetCookie()).toEqual([refreshed]);
  });
});

describe("GET /api/identity/me", () => {
  it("describes the signed-in person", async () => {
    const db = openDb();
    addPerson(db);
    const createdAt = new Date("2026-09-27T00:00:00.000Z");
    const app = createApp(deps(db, { kind: "live", gateway: fakeGateway(createdAt) }));
    const res = await app.request("/api/identity/me", signedIn);
    expect(await res.json()).toEqual({
      personId: "01J0000000000000000000000A",
      displayName: "Alex",
      colour: "#2563eb",
      authAt: "2026-09-27T00:00:00.000Z",
      canInvite: true,
      recoveryCodes: { issued: false, remaining: 0 },
      partner: null,
      demo: false,
      enrolment: "complete",
      needs: [],
    });
  });

  it("refuses recovery in demo mode, which is read-only", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(deps(db, { kind: "demo" }));
    for (const [path, body] of [
      ["/api/identity/recover", { email: "a@example.com", password: "x", code: "y" }],
      ["/api/identity/re-enrol", { token: "t", newPassword: "a long enough passphrase" }],
    ] as const) {
      const res = await app.request(path, {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status, path).toBe(409);
    }
  });

  it("signs demo mode in as the first person, with no session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db, { kind: "demo" })).request("/api/identity/me");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ displayName: "Alex", demo: true });
  });

  it("answers 401 in demo mode when nobody is seeded", async () => {
    const res = await createApp(deps(openDb(), { kind: "demo" })).request("/api/identity/me");
    expect(res.status).toBe(401);
  });
});

describe("/api/auth/*", () => {
  it("passes better-auth's routes to it, with no session and no /api 404", async () => {
    const res = await createApp(deps(openDb())).request("/api/auth/get-session");
    expect(await res.text()).toBe("auth:/api/auth/get-session");
  });

  it("refuses better-auth's own sign-up: sign-up needs a setup link", async () => {
    const res = await createApp(deps(openDb())).request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(404);
  });

  it("is not mounted in demo mode", async () => {
    const res = await createApp(deps(openDb(), { kind: "demo" })).request("/api/auth/get-session");
    expect(res.status).toBe(404);
  });
});

describe("/api/system/household", () => {
  const patch = (db: Db, body: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request("/api/system/household", {
      method: "PATCH",
      headers: { Cookie: SESSION_COOKIE, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("reads the settings, and a PATCH changes the attribution with one audit row", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(deps(db));
    const before = await app.request("/api/system/household", signedIn);
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      baseCurrency: "AUD",
      fyStart: "07-01",
      sharedAttribution: "contribution",
    });
    const res = await patch(db, { sharedAttribution: "even" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sharedAttribution: "even", fyStart: "07-01" });
    const read = await app.request("/api/system/household", signedIn);
    expect(await read.json()).toMatchObject({ sharedAttribution: "even" });
    const audit = db
      .prepare("SELECT action FROM audit_log WHERE entity = 'household_settings'")
      .all();
    expect(audit).toEqual([{ action: "update" }]);
  });

  it.each([
    ["fyStart", { fyStart: "01-01" }],
    ["an unknown key", { colour: "red" }],
    ["a bad attribution", { sharedAttribution: "mine" }],
  ])("answers 400 Validation for %s", async (_what, body) => {
    const db = openDb();
    addPerson(db);
    const res = await patch(db, body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("Validation");
    const row = await createApp(deps(db)).request("/api/system/household", signedIn);
    expect(await row.json()).toMatchObject({ sharedAttribution: "contribution", fyStart: "07-01" });
  });

  it("answers 401 without a session, and 409 for a write in demo mode", async () => {
    const db = openDb();
    addPerson(db);
    expect((await createApp(deps(db)).request("/api/system/household")).status).toBe(401);
    const demo = await patch(db, { sharedAttribution: "even" }, { kind: "demo" });
    expect(demo.status).toBe(409);
    const read = await createApp(deps(db)).request("/api/system/household", signedIn);
    expect(await read.json()).toMatchObject({ sharedAttribution: "contribution" });
  });

  it("updates householdPayAnchorPersonId", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(deps(db));
    const res = await patch(db, { householdPayAnchorPersonId: "01J0000000000000000000000A" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { householdPayAnchorPersonId: string };
    expect(json.householdPayAnchorPersonId).toBe("01J0000000000000000000000A");
    const read = await app.request("/api/system/household", signedIn);
    expect(((await read.json()) as any).householdPayAnchorPersonId).toBe(
      "01J0000000000000000000000A",
    );
  });
});

describe("/api/planning/pay-anchors", () => {
  it("upserts and gets personal pay anchor", async () => {
    const db = openDb();
    addPerson(db);
    const d = deps(db);
    const ctx: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const accountId = createAccount(ctx, {
      name: "Alex Pay Account",
      type: "transaction",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: "01J0000000000000000000000A" as any, shareBp: 10000 }],
    });
    const app = createApp(d);

    const putRes = await app.request("/api/planning/pay-anchors", {
      method: "PUT",
      headers: { Cookie: SESSION_COOKIE, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        accountId,
        cadence: "fortnightly",
        anchorDate: "2026-10-10",
        alignment: "calendar",
        expectedNetCents: 320000,
        expectedGrossCents: 450000,
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { personId: string; expectedNetCents: number };
    expect(putJson.personId).toBe("01J0000000000000000000000A");
    expect(putJson.expectedNetCents).toBe(320000);

    const getRes = await app.request("/api/planning/pay-anchors", signedIn);
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { payAnchors: any[] };
    expect(getJson.payAnchors).toHaveLength(1);
    expect(getJson.payAnchors[0].expectedNetCents).toBe(320000);
  });
});

describe("GET /api/reports/cash-flow", () => {
  const alex = "01J0000000000000000000000A";

  /** A joint account with pay, spend and a card repayment; a row in Sam's private account. */
  function seedFlows(db: Db) {
    addPerson(db);
    const d = deps(db);
    const ctx: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(ctx, { displayName: "Sam", colour: "#000000" });
    const account = (name: string, type: "transaction" | "credit_card", isPrivate: boolean) =>
      createAccount(ctx, {
        name,
        type,
        currency: "AUD",
        isPrivate,
        owners: isPrivate
          ? [{ personId: sam, shareBp: 10000 }]
          : [
              { personId: alex, shareBp: 5000 },
              { personId: sam, shareBp: 5000 },
            ],
      });
    const joint = account("Joint", "transaction", false);
    const card = account("Card", "credit_card", false);
    const theirs = account("Sam private", "transaction", true);
    const add = (accountId: string, amountCents: number, postedOn = "2026-09-10") =>
      createTransaction(ctx, { accountId, postedOn, amountCents, description: "row" });
    add(joint, 300000);
    add(joint, -4500);
    add(theirs, -999);
    add(joint, -100, "2026-10-01");
    const out = add(joint, -20000);
    const inn = add(card, 20000);
    createTransferGroup(ctx, { transactionIds: [out, inn] });
  }

  it("answers money in, money out and kept for the signed-in person over the range", async () => {
    const db = openDb();
    seedFlows(db);
    const res = await createApp(deps(db)).request(
      "/api/reports/cash-flow?from=2026-09-01&to=2026-09-30",
      signedIn,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // Sam's private row is not Alex's to see; the card repayment is a transfer.
    expect(await res.json()).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
      moneyInCents: 300000,
      moneyOutCents: 4500,
      keptCents: 295500,
      savingsRatePermille: 985,
    });
  });

  it("scopes money out to the signed-in person's share under share=mine", async () => {
    const db = openDb();
    seedFlows(db);
    const app = createApp(deps(db));
    const get = async (query: string) => {
      const res = await app.request(`/api/reports/cash-flow?${query}`, signedIn);
      expect(res.status, query).toBe(200);
      return res.json();
    };
    const range = "from=2026-09-01&to=2026-09-30";
    // The 4500 of shared spend is split between Alex and Sam: half each.
    expect(await get(`${range}&share=mine`)).toMatchObject({
      moneyInCents: 300000,
      moneyOutCents: 2250,
      keptCents: 297750,
    });
    expect(await get(`${range}&share=everything`)).toMatchObject({ moneyOutCents: 4500 });
    expect(await get(range)).toMatchObject({ moneyOutCents: 4500 });
    const bad = await app.request(`/api/reports/cash-flow?${range}&share=half`, signedIn);
    expect(bad.status).toBe(400);
  });

  it("answers the shared total and the signed-in person's share and percent", async () => {
    const db = openDb();
    seedFlows(db);
    const app = createApp(deps(db));
    const range = "from=2026-09-01&to=2026-09-30";
    const res = await app.request(`/api/reports/shared-apportionment?${range}`, signedIn);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
      setting: "contribution",
      basis: "even-fallback",
      sharedCents: 4500,
      shareCents: 2250,
      sharePercent: 50,
    });
    for (const bad of ["", "?from=2026-09-01", "?from=2026-09-30&to=2026-09-01"]) {
      const r = await app.request(`/api/reports/shared-apportionment${bad}`, signedIn);
      expect(r.status, bad).toBe(400);
    }
    expect((await app.request(`/api/reports/shared-apportionment?${range}`)).status).toBe(401);
  });

  it("answers P&L, spending and merchants for the signed-in person over the range", async () => {
    const db = openDb();
    seedFlows(db);
    const app = createApp(deps(db));
    const get = async (path: string) => {
      const res = await app.request(path, signedIn);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      return res.json();
    };
    const range = "from=2026-09-01&to=2026-09-30";
    // Every row is uncategorised and payee-less; Sam's private row and the transfer are absent.
    for (const by of ["group", "category"]) {
      const empty = by === "group" ? {} : { groupId: null, groupName: null };
      expect(await get(`/api/reports/pnl?${range}&by=${by}`)).toEqual({
        from: "2026-09-01",
        to: "2026-09-30",
        by,
        income: { totalCents: 300000, rows: [{ id: null, name: null, ...empty, cents: 300000 }] },
        expense: { totalCents: 4500, rows: [{ id: null, name: null, ...empty, cents: 4500 }] },
        uncategorised: { inCents: 300000, outCents: 4500 },
      });
      expect(await get(`/api/reports/spending?${range}&by=${by}`)).toEqual({
        from: "2026-09-01",
        to: "2026-09-30",
        by,
        totalCents: 4500,
        rows: [{ id: null, name: null, ...empty, cents: 4500 }],
      });
    }
    expect(await get(`/api/reports/merchants?${range}&flow=expense`)).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
      flow: "expense",
      totalCents: 4500,
      rows: [{ payeeId: null, payeeName: null, logoAttachmentId: null, cents: 4500 }],
    });
    expect(await get(`/api/reports/leaks?${range}`)).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
      rows: [],
    });
  });

  it.each([
    ["P&L without by", "/api/reports/pnl?from=2026-09-01&to=2026-09-30"],
    ["P&L with a bad by", "/api/reports/pnl?from=2026-09-01&to=2026-09-30&by=payee"],
    ["P&L without a range", "/api/reports/pnl?by=group"],
    ["P&L backwards", "/api/reports/pnl?from=2026-09-30&to=2026-09-01&by=group"],
    ["spending without by", "/api/reports/spending?from=2026-09-01&to=2026-09-30"],
    ["spending with a bad day", "/api/reports/spending?from=2026-02-30&to=2026-03-31&by=group"],
    ["merchants without flow", "/api/reports/merchants?from=2026-09-01&to=2026-09-30"],
    [
      "merchants with a bad flow",
      "/api/reports/merchants?from=2026-09-01&to=2026-09-30&flow=transfer",
    ],
    ["merchants without a range", "/api/reports/merchants?flow=income"],
    ["leaks without a range", "/api/reports/leaks"],
    ["leaks backwards", "/api/reports/leaks?from=2026-09-30&to=2026-09-01"],
    ["leaks with a bad day", "/api/reports/leaks?from=2026-02-30&to=2026-03-31"],
  ])("answers 400 Validation for %s", async (_what, path) => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request(path, signedIn);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("Validation");
  });

  it.each([
    "/api/reports/pnl?from=2026-09-01&to=2026-09-30&by=group",
    "/api/reports/spending?from=2026-09-01&to=2026-09-30&by=category",
    "/api/reports/merchants?from=2026-09-01&to=2026-09-30&flow=expense",
    "/api/reports/leaks?from=2026-09-01&to=2026-09-30",
  ])("answers 401 without a session for %s", async (path) => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request(path);
    expect(res.status).toBe(401);
  });

  it.each([
    ["no range", ""],
    ["no to", "?from=2026-09-01"],
    ["a backwards range", "?from=2026-09-30&to=2026-09-01"],
    ["a malformed day", "?from=2026-9-1&to=2026-09-30"],
    ["an impossible day", "?from=2026-02-30&to=2026-03-31"],
  ])("answers 400 Validation for %s", async (_what, query) => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request(`/api/reports/cash-flow${query}`, signedIn);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("Validation");
  });

  it("answers 401 without a session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request(
      "/api/reports/cash-flow?from=2026-09-01&to=2026-09-30",
    );
    expect(res.status).toBe(401);
  });
});

describe("GET /api/reports/net-worth", () => {
  it("answers net worth report as of today and as of a specified date", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(deps(db));

    const resToday = await app.request("/api/reports/net-worth", signedIn);
    expect(resToday.status).toBe(200);
    expect(resToday.headers.get("cache-control")).toBe("no-store");
    const bodyToday = (await resToday.json()) as { netWorthCents: number; trend: unknown[] };
    expect(bodyToday.netWorthCents).toBe(0);
    expect(bodyToday.trend).toHaveLength(12);

    const resAsOf = await app.request("/api/reports/net-worth?asOf=2026-10-15", signedIn);
    expect(resAsOf.status).toBe(200);
    const bodyAsOf = (await resAsOf.json()) as { asOf: string };
    expect(bodyAsOf.asOf).toBe("2026-10-15");
  });

  it("answers 400 for a malformed asOf date", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(deps(db));
    const res = await app.request("/api/reports/net-worth?asOf=not-a-date", signedIn);
    expect(res.status).toBe(400);
  });

  it("answers 401 without a session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request("/api/reports/net-worth");
    expect(res.status).toBe(401);
  });
});

describe("Cache-Control on every /api response", () => {
  const routes: [string, string, number][] = [
    ["person data", "/api/identity/me", 200],
    ["person data", "/api/ledger/transactions", 200],
    ["person data", "/api/accounts", 200],
    ["person data", "/api/classify/payees", 200],
    ["person data", "/api/review", 200],
    ["person data", "/api/review/count", 200],
    ["person data", "/api/reports/cash-flow?from=2026-09-01&to=2026-09-30", 200],
    ["person data", "/api/reports/shared-apportionment?from=2026-09-01&to=2026-09-30", 200],
    ["household settings", "/api/system/household", 200],
    ["person data", "/api/reports/pnl?from=2026-09-01&to=2026-09-30&by=group", 200],
    ["person data", "/api/reports/spending?from=2026-09-01&to=2026-09-30&by=group", 200],
    ["person data", "/api/reports/merchants?from=2026-09-01&to=2026-09-30&flow=income", 200],
    ["person data", "/api/reports/leaks?from=2026-09-01&to=2026-09-30", 200],
    ["person data", "/api/reports/net-worth", 200],
    ["an error (404)", "/api/ledger/transactions/missing", 404],
    ["an unknown route (404)", "/api/nothing-here", 404],
    ["better-auth's passthrough", "/api/auth/get-session", 200],
  ];
  it.each(routes)("%s: GET %s answers %i with no-store", async (_what, path, status) => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request(path, {
      headers: { Origin: ORIGIN, Cookie: SESSION_COOKIE },
    });
    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("answers a malformed write (400) with no-store", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request("/api/ledger/transactions", {
      method: "POST",
      headers: { Origin: ORIGIN, Cookie: SESSION_COOKIE, "Content-Type": "application/json" },
      body: "not json",
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("errors", () => {
  it("answers a throwing route with 500 Internal, without its message", async () => {
    const logged: unknown[] = [];
    const app = createApp({
      ...deps(openDb()),
      systemHealth: {
        schemaVersion: () => {
          throw new Error("SQLITE_CORRUPT: /data/pangolin.sqlite");
        },
        probeWrite: () => true,
      },
      logInternalError: (err) => logged.push(err),
    });
    const res = await app.request("/api/system/health");
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: { code: "Internal", message: "Internal error" } });
    expect(text).not.toContain("SQLITE");
    expect(logged).toHaveLength(1);
  });
});

describe("static PWA", () => {
  function app() {
    return createApp({ ...deps(openDb()), webRoot });
  }

  function nonceOf(res: Response): string {
    const csp = res.headers.get("content-security-policy") ?? "";
    const match = /'nonce-([^']+)'/.exec(csp);
    if (match?.[1] === undefined) throw new Error(`no nonce in ${csp}`);
    return match[1];
  }

  it("serves index.html at / with a fresh CSP nonce, never cached", async () => {
    const first = await app().request("/");
    expect(first.status).toBe(200);
    const html = await first.text();
    expect(html).toContain("<title>Pangolin</title>");
    expect(html).not.toContain("__CSP_NONCE__");
    expect(html).toContain(`nonce="${nonceOf(first)}"`);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const second = await app().request("/");
    expect(nonceOf(second)).not.toBe(nonceOf(first));
  });

  it("serves /index.html the same way", async () => {
    const res = await app().request("/index.html");
    expect(await res.text()).toContain(`nonce="${nonceOf(res)}"`);
  });

  it("serves hashed assets as immutable", async () => {
    const res = await app().request("/assets/app-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("immutable");
  });

  it("returns 404, not the page shell, for a missing asset", async () => {
    const res = await app().request("/assets/gone-000000.js");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("falls back to index.html, with the CSP, for client routes", async () => {
    const res = await app().request("/setup?token=abc");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`nonce="${nonceOf(res)}"`);
  });

  it("does not fall back for unknown API routes", async () => {
    const res = await app().request("/api/nope", signedIn);
    expect(res.status).toBe(401);
    const db = openDb();
    addPerson(db);
    const authed = await createApp({ ...deps(db), webRoot }).request("/api/nope", signedIn);
    expect(authed.status).toBe(404);
    expect(await authed.json()).toEqual({ error: { code: "NotFound", message: "Not found" } });
  });
});

describe("/api/ledger/transactions/:id/splits", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };

  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const make = (name: string, isPrivate: boolean, owners: [string, number][]) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: owners.map(([personId, shareBp]) => ({ personId, shareBp })),
      });
    const joint = make("Joint", false, [
      [alex, 5000],
      [sam, 5000],
    ]);
    const theirs = make("Sam private", true, [[sam, 10000]]);
    const alexPrivate = make("Alex private", true, [[alex, 10000]]);
    const txn = (accountId: string, amountCents: number) =>
      createTransaction(sys, {
        accountId,
        postedOn: "2026-09-01",
        amountCents,
        description: "shop",
      });
    const group = createCategoryGroup(sys, { name: "Living", kind: "expense" });
    const category = createCategory(sys, { groupId: group.id, name: "Food" }).id;
    const tag = createTag(sys, { name: "holiday" }).id;
    const scopedTag = createTag(sys, { name: "alex only", originAccountId: alexPrivate }).id;
    return {
      joint,
      theirs,
      sam,
      mine: txn(joint, -1000),
      myPrivate: txn(alexPrivate, -300),
      theirTxn: txn(theirs, -100),
      category,
      tag,
      scopedTag,
    };
  }

  const send = (db: Db, method: string, path: string, body?: unknown, authn?: Authn) =>
    createApp(deps(db, authn)).request(path, {
      method,
      headers: json,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  type Body = {
    transaction: {
      remainingCents: number;
      splits: { id: string; amountCents: number; categorySource: string | null; tags: unknown[] }[];
    };
    remainingCents?: number;
    applied?: boolean;
    error?: { code: string; details?: unknown };
  };

  it("replaces splits and answers Validation with remainingCents when they do not add up", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const path = `/api/ledger/transactions/${mine}/splits`;
    const ok = await send(db, "PUT", path, {
      splits: [{ amountCents: -600 }, { amountCents: -400 }],
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const body = (await ok.json()) as Body;
    expect(body.transaction.remainingCents).toBe(0);
    expect(body).not.toHaveProperty("remainingCents");
    expect(body.transaction.splits).toHaveLength(2);
    const bad = await send(db, "PUT", path, { splits: [{ amountCents: -600 }] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as Body).error).toMatchObject({
      code: "Validation",
      details: { remainingCents: -400 },
    });
    expect(
      db.prepare("SELECT count(*) FROM split WHERE transaction_id = ?").pluck().get(mine),
    ).toBe(2);
    // The path id wins over a body id, and unknown keys are refused.
    expect(
      (await send(db, "PUT", path, { transactionId: "x", splits: [{ amountCents: -1000 }] }))
        .status,
    ).toBe(200);
    expect(
      (await send(db, "PUT", path, { splits: [{ amountCents: -1000, bogus: 1 }] })).status,
    ).toBe(400);
    const got = (await (await send(db, "GET", `/api/ledger/transactions/${mine}`)).json()) as Body;
    expect(got.transaction.remainingCents).toBe(0);
  });

  it("sets a field as user, forcing the source and refusing a client-supplied one", async () => {
    const db = openDb();
    const { mine, category } = seed(db);
    const read = (await (await send(db, "GET", `/api/ledger/transactions/${mine}`)).json()) as Body;
    const split = read.transaction.splits[0]?.id as string;
    const path = `/api/ledger/transactions/${mine}/splits/${split}`;
    const ok = await send(db, "PATCH", path, { field: "category", value: category });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Body).applied).toBe(true);
    expect(db.prepare("SELECT category_source FROM split WHERE id = ?").pluck().get(split)).toBe(
      "user",
    );
    for (const source of ["rule", "user", "llm"]) {
      const res = await send(db, "PATCH", path, { field: "category", value: null, source });
      expect(res.status, source).toBe(400);
    }
    expect(db.prepare("SELECT category_id FROM split WHERE id = ?").pluck().get(split)).toBe(
      category,
    );
    expect((await send(db, "PATCH", path, { field: "category", value: null })).status).toBe(200);
    expect((await send(db, "PATCH", path, { field: "category", value: "nope" })).status).toBe(404);
    expect((await send(db, "PATCH", path, { field: "bogus", value: 1 })).status).toBe(400);
  });

  it("lists remainingCents and per-split tags", async () => {
    const db = openDb();
    const { mine, tag } = seed(db);
    const read = (await (await send(db, "GET", `/api/ledger/transactions/${mine}`)).json()) as Body;
    const split = read.transaction.splits[0]?.id as string;
    await send(db, "PUT", `/api/ledger/transactions/${mine}/splits/${split}/tags`, {
      tagIds: [tag],
    });
    const list = (await (await send(db, "GET", "/api/ledger/transactions")).json()) as {
      transactions: (Body["transaction"] & { id: string })[];
    };
    const row = list.transactions.find((x) => x.id === mine);
    expect(row?.remainingCents).toBe(0);
    expect(row?.splits[0]?.tags).toHaveLength(1);
  });

  it("sets a beneficiary, refuses a non-owner in a private account, and refuses clearing it", async () => {
    const db = openDb();
    const { mine, myPrivate, sam } = seed(db);
    const splitOf = (id: string) =>
      db.prepare("SELECT id FROM split WHERE transaction_id = ?").pluck().get(id);
    const shared = `/api/ledger/transactions/${mine}/splits/${splitOf(mine)}`;
    const ok = await send(db, "PATCH", shared, { field: "beneficiary", value: sam });
    expect(ok.status).toBe(200);
    expect(
      db
        .prepare("SELECT beneficiary, beneficiary_source FROM split WHERE id = ?")
        .get(splitOf(mine)),
    ).toEqual({
      beneficiary: sam,
      beneficiary_source: "user",
    });
    expect((await send(db, "PATCH", shared, { field: "beneficiary", value: null })).status).toBe(
      400,
    );
    const priv = `/api/ledger/transactions/${myPrivate}/splits/${splitOf(myPrivate)}`;
    expect((await send(db, "PATCH", priv, { field: "beneficiary", value: sam })).status).toBe(400);
    expect((await send(db, "PATCH", priv, { field: "beneficiary", value: "shared" })).status).toBe(
      400,
    );
    expect((await send(db, "PATCH", priv, { field: "beneficiary", value: alex })).status).toBe(200);
  });

  it("answers 409 for an owner-scoped tag on a split in a public account", async () => {
    const db = openDb();
    const { mine, myPrivate, scopedTag } = seed(db);
    const splitOf = (id: string) =>
      db.prepare("SELECT id FROM split WHERE transaction_id = ?").pluck().get(id);
    const res = await send(
      db,
      "PUT",
      `/api/ledger/transactions/${mine}/splits/${splitOf(mine)}/tags`,
      {
        tagIds: [scopedTag],
      },
    );
    expect(res.status).toBe(409);
    expect(db.prepare("SELECT count(*) FROM split_tag").pluck().get()).toBe(0);
    const ok = await send(
      db,
      "PUT",
      `/api/ledger/transactions/${myPrivate}/splits/${splitOf(myPrivate)}/tags`,
      {
        tagIds: [scopedTag],
      },
    );
    expect(ok.status).toBe(200);
  });

  it("replaces a split's tags", async () => {
    const db = openDb();
    const { mine, tag } = seed(db);
    const read = (await (await send(db, "GET", `/api/ledger/transactions/${mine}`)).json()) as Body;
    const split = read.transaction.splits[0]?.id as string;
    const path = `/api/ledger/transactions/${mine}/splits/${split}/tags`;
    const res = await send(db, "PUT", path, { tagIds: [tag] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Body).transaction.splits[0]?.tags).toHaveLength(1);
    expect((await send(db, "PUT", path, { tagIds: ["nope"] })).status).toBe(404);
    expect((await send(db, "PUT", path, { tagIds: [] })).status).toBe(200);
    expect(db.prepare("SELECT count(*) FROM split_tag").pluck().get()).toBe(0);
  });

  it("answers 404 to the partner on every new route for a private-account transaction", async () => {
    const db = openDb();
    const { theirTxn, tag } = seed(db);
    const sid = db.prepare("SELECT id FROM split WHERE transaction_id = ?").pluck().get(theirTxn);
    const base = `/api/ledger/transactions/${theirTxn}/splits`;
    expect((await send(db, "PUT", base, { splits: [{ amountCents: -100 }] })).status).toBe(404);
    expect(
      (await send(db, "PATCH", `${base}/${sid}`, { field: "category", value: null })).status,
    ).toBe(404);
    expect((await send(db, "PUT", `${base}/${sid}/tags`, { tagIds: [tag] })).status).toBe(404);
    expect(db.prepare("SELECT count(*) FROM split_tag").pluck().get()).toBe(0);
    expect(
      db.prepare("SELECT category_source FROM split WHERE id = ?").pluck().get(sid),
    ).toBeNull();
  });

  it("is read-only in demo mode", async () => {
    const db = openDb();
    const { mine, tag } = seed(db);
    const sid = db.prepare("SELECT id FROM split WHERE transaction_id = ?").pluck().get(mine);
    const base = `/api/ledger/transactions/${mine}/splits`;
    const demo: Authn = { kind: "demo" };
    const writes: [string, string, unknown][] = [
      ["PUT", base, { splits: [{ amountCents: -1000 }] }],
      ["PATCH", `${base}/${sid}`, { field: "category", value: null }],
      ["PUT", `${base}/${sid}/tags`, { tagIds: [tag] }],
    ];
    for (const [method, path, body] of writes) {
      expect((await send(db, method, path, body, demo)).status, `${method} ${path}`).toBe(409);
    }
  });
});

describe("GET /api/system/audit", () => {
  const alex = "01J0000000000000000000000A";
  const sam = "01J0000000000000000000000B";

  function setupAuditWorld(db: Db) {
    addPerson(db);
    db.prepare(
      `INSERT INTO auth_user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at)
       VALUES ('user-b', 'Sam', 'sam@example.com', 0, 1, 'x', 'x')`,
    ).run();
    db.prepare(
      `INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
       VALUES ('pk-b', 'user-b', 'k', 'c-b', 0, 'singleDevice', 0)`,
    ).run();
    db.prepare(
      `INSERT INTO person (id, user_id, display_name, colour, created_at, updated_at)
       VALUES (?, 'user-b', 'Sam', '#10b981', 'x', 'x')`,
    ).run(sam);

    const gateway: AuthGateway = {
      handler: async (request) => new Response(`auth:${new URL(request.url).pathname}`),
      getSession: async (headers) => {
        const cookie = headers.get("cookie");
        if (cookie === "session=user-a")
          return { session: { userId: "user-a", createdAt: new Date() }, setCookies: [] };
        if (cookie === "session=user-b")
          return { session: { userId: "user-b", createdAt: new Date() }, setCookies: [] };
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

    const d = deps(db, { kind: "live", gateway });
    const app = createApp(d);
    const ctxSys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };

    const privA = createAccount(ctxSys, {
      name: "Alex private",
      type: "savings",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: alex, shareBp: 10000 }],
    });

    const shared = createAccount(ctxSys, {
      name: "Joint",
      type: "transaction",
      currency: "AUD",
      isPrivate: false,
      owners: [
        { personId: alex, shareBp: 5000 },
        { personId: sam, shareBp: 5000 },
      ],
    });

    return { app, d, ctxSys, privA, shared };
  }

  it("requires a session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request("/api/system/audit");
    expect(res.status).toBe(401);
  });

  it("scopes audit rows by viewer: private account to owner, person-scoped to that person, shared to both", async () => {
    const db = openDb();
    const { app, privA } = setupAuditWorld(db);

    // Insert audit entries of different scopes directly into audit_log
    // 1. Household-wide (no account, no person)
    db.prepare(
      `INSERT INTO audit_log (id, at, actor, entity, entity_id, account_id, person_id, action, before, after)
       VALUES ('aud-hh', '2026-09-20T00:00:00.000Z', 'sys', 'household_settings', 'hh', NULL, NULL, 'update', '{"before":1}', '{"after":1}')`,
    ).run();

    // 2. Person A scoped
    db.prepare(
      `INSERT INTO audit_log (id, at, actor, entity, entity_id, account_id, person_id, action, before, after)
       VALUES ('aud-a-person', '2026-09-21T00:00:00.000Z', 'user-a', 'person', '${alex}', NULL, '${alex}', 'update', NULL, '{"displayName":"Alex"}')`,
    ).run();

    // 3. Person B scoped
    db.prepare(
      `INSERT INTO audit_log (id, at, actor, entity, entity_id, account_id, person_id, action, before, after)
       VALUES ('aud-b-person', '2026-09-22T00:00:00.000Z', 'user-b', 'person', '${sam}', NULL, '${sam}', 'update', NULL, '{"displayName":"Sam"}')`,
    ).run();

    // 4. Private account A scoped
    db.prepare(
      `INSERT INTO audit_log (id, at, actor, entity, entity_id, account_id, person_id, action, before, after)
       VALUES ('aud-priv-a', '2026-09-23T00:00:00.000Z', 'user-a', 'account', '${privA}', '${privA}', '${alex}', 'update', NULL, '{"name":"Alex private"}')`,
    ).run();

    // Request as A
    const resA = await app.request("/api/system/audit", { headers: { Cookie: "session=user-a" } });
    expect(resA.status).toBe(200);
    const bodyA = (await resA.json()) as { audit: { id: string }[] };
    const idsA = bodyA.audit.map((r) => r.id);
    expect(idsA).toContain("aud-hh");
    expect(idsA).toContain("aud-a-person");
    expect(idsA).toContain("aud-priv-a");
    expect(idsA).not.toContain("aud-b-person");

    // Request as B
    const resB = await app.request("/api/system/audit", { headers: { Cookie: "session=user-b" } });
    expect(resB.status).toBe(200);
    const bodyB = (await resB.json()) as { audit: { id: string }[] };
    const idsB = bodyB.audit.map((r) => r.id);
    expect(idsB).toContain("aud-hh");
    expect(idsB).toContain("aud-b-person");
    expect(idsB).not.toContain("aud-a-person");
    expect(idsB).not.toContain("aud-priv-a");
  });
});

describe("GET /api/ledger/export", () => {
  const alex = "01J0000000000000000000000A";

  function setupExportWorld(db: Db, createdAt = new Date("2026-09-27T00:00:00Z")) {
    addPerson(db);
    const gateway = fakeGateway(createdAt);
    const d = deps(db, { kind: "live", gateway });
    const app = createApp(d);
    const ctxSys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const joint = createAccount(ctxSys, {
      name: "Joint",
      type: "transaction",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: alex, shareBp: 10000 }],
    });
    return { app, joint, ctxSys };
  }

  it("requires a session", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request("/api/ledger/export");
    expect(res.status).toBe(401);
  });

  it("exports CSV with 200 and attachment headers when auth is recent", async () => {
    const db = openDb();
    const { app, joint, ctxSys } = setupExportWorld(db);
    createTransaction(ctxSys, {
      accountId: joint,
      postedOn: "2026-09-20",
      amountCents: -5000,
      description: "Supermarket",
    });

    const res = await app.request("/api/ledger/export", signedIn);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="transactions.csv"');
    const csv = await res.text();
    expect(csv).toContain("Date,Account,Payee,Description,Category,Memo,Tags,Amount\r\n");
    expect(csv).toContain("2026-09-20,Joint,,Supermarket,,,,'-50.00\r\n");
  });

  it("returns 403 ReauthRequired when session is older than 5 minutes", async () => {
    const db = openDb();
    const { app, joint, ctxSys } = setupExportWorld(db, new Date("2026-09-26T00:00:00Z")); // 1 day ago
    createTransaction(ctxSys, {
      accountId: joint,
      postedOn: "2026-09-20",
      amountCents: -5000,
      description: "Supermarket",
    });

    const res = await app.request("/api/ledger/export", signedIn);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "ReauthRequired" } });
  });

  it("filters exported transactions by query parameters", async () => {
    const db = openDb();
    const { app, joint, ctxSys } = setupExportWorld(db);
    createTransaction(ctxSys, {
      accountId: joint,
      postedOn: "2026-07-01",
      amountCents: -1000,
      description: "July line",
    });
    createTransaction(ctxSys, {
      accountId: joint,
      postedOn: "2026-08-01",
      amountCents: -2000,
      description: "August line",
    });

    const res = await app.request("/api/ledger/export?from=2026-08-01", signedIn);
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain("August line");
    expect(csv).not.toContain("July line");
  });
});

describe("POST /api/import and /api/handoffs", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };
  const csv = 'Date,Amount,Description,Balance\n01/09/2026,-50.00,"GROCER",1000.00';

  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const make = (name: string, owner: string) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate: true,
        owners: [{ personId: owner, shareBp: 10000 }],
      });
    return { sam, mine: make("Alex private", alex), theirs: make("Sam private", sam) };
  }

  const post = (db: Db, path: string, body: unknown) =>
    createApp(deps(db)).request(path, {
      method: "POST",
      headers: json,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("imports into the viewer's account, once", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const body = { accountId: mine, format: "commbank_csv", content: csv };
    const first = await post(db, "/api/import", body);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { needReviewCount: number };
    expect(firstBody).toMatchObject({ newCount: 1, dupCount: 0, setAsideCount: 0 });
    expect(firstBody.needReviewCount).toBe(1);
    const again = await post(db, "/api/import", body);
    expect(again.status).toBe(200);
    // A repeat skips every row, but the first import's open item is still waiting.
    expect(await again.json()).toMatchObject({ newCount: 0, needReviewCount: 1 });
  });

  it("sets aside rows it cannot read and imports the rest", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const res = await post(db, "/api/import", {
      accountId: mine,
      format: "commbank_csv",
      content: `${csv}\n31/09/2026,abc,BAD ROW,1.00`,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ newCount: 1, setAsideCount: 1, needReviewCount: 2 });
  });

  it("imports a quote-heavy file under 10 MiB that JSON-escapes past 12 MiB", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const content = `Date,Amount,Description,Balance\n01/09/2026,-50.00,"${'""'.repeat(4.5 * 1024 * 1024)}",1000.00`;
    expect(Buffer.byteLength(content)).toBeLessThan(10 * 1024 * 1024);
    const res = await post(db, "/api/import", {
      accountId: mine,
      format: "commbank_csv",
      content,
    });
    expect(res.status).toBe(200);
  });

  it("answers 404 for another person's private account and writes nothing", async () => {
    const db = openDb();
    const { theirs } = seed(db);
    const res = await post(db, "/api/import", {
      accountId: theirs,
      format: "commbank_csv",
      content: csv,
    });
    expect(res.status).toBe(404);
    expect(db.prepare("SELECT COUNT(*) FROM import_batch").pluck().get()).toBe(0);
  });

  it("rejects a file over 10 MiB, by size and by body", async () => {
    const db = openDb();
    const { mine } = seed(db);
    const over = "x".repeat(10 * 1024 * 1024 + 1);
    const res = await post(db, "/api/import", { accountId: mine, format: "qif", content: over });
    expect(res.status).toBe(400);
    const huge = "x".repeat(31 * 1024 * 1024);
    const big = await post(db, "/api/import", { accountId: mine, format: "qif", content: huge });
    expect(big.status).toBe(413);
  });

  it("hands a file to the partner and answers with no account or batch", async () => {
    const db = openDb();
    const { sam } = seed(db);
    const res = await post(db, "/api/handoffs", {
      recipientId: sam,
      filename: "september.csv",
      format: "commbank_csv",
      content: csv,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ handedOff: true });
    const self = await post(db, "/api/handoffs", {
      recipientId: alex,
      filename: "september.csv",
      format: "commbank_csv",
      content: csv,
    });
    expect(self.status).toBe(400);
  });
});

describe("POST /api/import/pdf and the PDF review routes", () => {
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };
  const pdfBytes = Buffer.from("%PDF-1.4 mock statement body", "utf8");
  const pdfBase64 = pdfBytes.toString("base64");

  const salaryRow = {
    postedOn: "2024-09-02",
    description: "SALARY",
    amountCents: 50_000,
    runningBalanceCents: 150_000,
    pageNumber: 1,
  };
  const woolworthsRow = {
    postedOn: "2024-09-05",
    description: "WOOLWORTHS",
    amountCents: -2_000,
    runningBalanceCents: 148_000,
    pageNumber: 1,
  };
  const paymeRow = {
    postedOn: "2024-09-20",
    description: "PAYME",
    amountCents: 10_000,
    runningBalanceCents: 158_000,
    pageNumber: 1,
  };
  const pageJson = {
    accountNumberLast4: "1234",
    startDate: "2024-09-01",
    endDate: "2024-09-30",
    openingBalanceCents: 100_000,
    closingBalanceCents: 158_000,
    rows: [salaryRow, woolworthsRow, paymeRow],
  };
  const gapPageJson = {
    ...pageJson,
    rows: [salaryRow, { ...woolworthsRow, amountCents: -2_001 }, paymeRow],
  };

  const fakeExtractor: PdfTextExtractor = async () => ({
    pages: [{ pageNumber: 1, text: "Mock statement page one" }],
    hasTextLayer: true,
    pageCount: 1,
  });

  function mockFetchData(data: unknown): () => void {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    return () => {
      globalThis.fetch = original;
    };
  }

  function seed(db: Db, extractor: PdfTextExtractor = fakeExtractor) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const mine = createAccount(sys, {
      name: "Alex checking",
      type: "transaction",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: "01J0000000000000000000000A", shareBp: 10000 }],
    });
    const app = createApp({ ...d, extractPdfTextPages: extractor });
    return { d, sys, mine, app };
  }

  async function configurePdfProvider(app: ReturnType<typeof seed>["app"]): Promise<void> {
    const createRes = await app.request("/api/llm/providers", {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        name: "Local Ollama",
        kind: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "llama3.2",
      }),
    });
    expect(createRes.status).toBe(201);
    const provider = (await createRes.json()) as { id: string };
    const assign = await app.request("/api/llm/purposes/pdf_extract", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ providerId: provider.id }),
    });
    expect(assign.status).toBe(200);
  }

  it("uploads a valid PDF, links the stored file, and serves it back", async () => {
    const db = openDb();
    const { d, mine, app } = seed(db);
    await configurePdfProvider(app);
    const reset = mockFetchData(pageJson);
    let status: number;
    try {
      const res = await app.request("/api/import/pdf", {
        method: "POST",
        headers: json,
        body: JSON.stringify({ accountId: mine, content: pdfBase64 }),
      });
      status = res.status;
      expect(await res.json()).toMatchObject({
        status: "ready",
        rowCount: 3,
        newCount: 3,
        reconcileStatus: "ok",
      });
    } finally {
      reset();
    }
    expect(status).toBe(200);

    const batchRow = db
      .prepare("SELECT id, attachment_id AS attachmentId FROM import_batch")
      .get() as { id: string; attachmentId: string | null };
    expect(batchRow.attachmentId).not.toBeNull();
    const name = db.prepare("SELECT name FROM attachment").pluck().get() as string;
    expect(name).toMatch(/^[0-9a-f]{64}$/);
    expect((d.attachments as FakeAttachmentStore).files.size).toBe(1);

    const file = await app.request(`/api/import/pdf/${batchRow.id}/file`, {
      headers: { Cookie: SESSION_COOKIE },
    });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await file.arrayBuffer()).toString("utf8")).toBe(
      "%PDF-1.4 mock statement body",
    );
  });

  it("fails a gap upload with 400, raises the card, and recovers after a correction", async () => {
    const db = openDb();
    const { mine, app } = seed(db);
    await configurePdfProvider(app);
    const reset = mockFetchData(gapPageJson);
    let message = "";
    try {
      const res = await app.request("/api/import/pdf", {
        method: "POST",
        headers: json,
        body: JSON.stringify({ accountId: mine, content: pdfBase64 }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("Validation");
      message = body.error.message;
    } finally {
      reset();
    }
    expect(message).toContain("exact gap of 1 cents");

    const review = await app.request("/api/review", { headers: { Cookie: SESSION_COOKIE } });
    const { items } = (await review.json()) as {
      items: Array<{
        id: string;
        kind: string;
        detail: { type: string; rows?: Array<{ id: string; rowNumber: number }> };
      }>;
    };
    const card = items.find((i) => i.kind === "import.pdf_failed");
    expect(card).toBeDefined();
    expect(card?.detail.type).toBe("pdf_batch");
    expect(card?.detail.rows).toHaveLength(3);

    const wrongRow = (card?.detail.rows ?? []).find((r) => r.rowNumber === 2);
    const correct = await app.request(`/api/review/${card?.id}/correct-pdf-row`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ rowId: wrongRow?.id, amountCents: -2_000 }),
    });
    expect(correct.status).toBe(204);

    const recheck = await app.request(`/api/review/${card?.id}/recheck-pdf`, {
      method: "POST",
      headers: json,
    });
    expect(recheck.status).toBe(200);
    expect(await recheck.json()).toMatchObject({ ok: true, error: null });

    const after = await app.request("/api/review", { headers: { Cookie: SESSION_COOKIE } });
    const afterItems = (await after.json()) as { items: Array<{ kind: string }> };
    expect(afterItems.items.some((i) => i.kind === "import.pdf_failed")).toBe(false);
    expect(db.prepare("SELECT status FROM import_batch").pluck().get()).toBe("ready");
  });

  it("refuses an oversize PDF and a missing provider before extraction", async () => {
    const db = openDb();
    let extracted = false;
    const { mine, app } = seed(db, async () => {
      extracted = true;
      return { pages: [], hasTextLayer: true, pageCount: 0 };
    });
    const over = Buffer.alloc(10 * 1024 * 1024 + 1, 0x25).toString("base64");
    const sizeRes = await app.request("/api/import/pdf", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ accountId: mine, content: over }),
    });
    expect(sizeRes.status).toBe(400);
    expect(((await sizeRes.json()) as { error: { message: string } }).error.message).toContain(
      "too large",
    );

    const noProvider = await app.request("/api/import/pdf", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ accountId: mine, content: pdfBase64 }),
    });
    expect(noProvider.status).toBe(400);
    expect(((await noProvider.json()) as { error: { message: string } }).error.message).toContain(
      "No LLM provider configured",
    );
    expect(extracted).toBe(false);
  });

  it("serves nothing for a batch the viewer cannot see, and 404s an unknown id", async () => {
    const db = openDb();
    const { d, sys, app } = seed(db);
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const theirs = createAccount(sys, {
      name: "Sam private",
      type: "transaction",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: sam, shareBp: 10000 }],
    });
    const name = "f".repeat(64);
    const attachmentRow: AttachmentRow = {
      id: d.newId<"Attachment">(),
      name,
      mime: "application/pdf",
      bytes: 8,
      createdAt: "2026-09-27T00:00:00Z",
    };
    const batchRow: ImportBatchRow = {
      id: d.newId<"ImportBatch">(),
      accountId: theirs,
      source: "statement_pdf",
      fileSha256: "a".repeat(64),
      rowCount: 0,
      newCount: 0,
      dupCount: 0,
      status: "failed",
      importedByPersonId: sam,
      undoneAt: null,
      reconcileStatus: "gap",
      reconcileGapCents: 1,
      openingBalanceCents: null,
      closingBalanceCents: null,
      firstPostedOn: null,
      lastPostedOn: null,
      attachmentId: attachmentRow.id,
      statementMeta: null,
      createdAt: "2026-09-27T00:00:00Z",
      updatedAt: "2026-09-27T00:00:00Z",
    };
    sys.uow.transaction((tx) => {
      tx.attachments.insert(attachmentRow);
      tx.importBatches.insert(batchRow);
    });

    const hidden = await app.request(`/api/import/pdf/${batchRow.id}/file`, {
      headers: { Cookie: SESSION_COOKIE },
    });
    expect(hidden.status).toBe(404);
    const unknown = await app.request("/api/import/pdf/nosuchbatch/file", {
      headers: { Cookie: SESSION_COOKIE },
    });
    expect(unknown.status).toBe(404);
  });
});

describe("LLM provider endpoints (/api/llm/*)", () => {
  const signedIn = { headers: { origin: ORIGIN, cookie: SESSION_COOKIE } };
  const staleAuth = (db: Db) =>
    createApp(
      deps(db, {
        kind: "live",
        gateway: fakeGateway(new Date("2026-09-26T00:00:00Z")), // 1 day before fixed clock
      }),
    );

  it("requires a session for GET /api/llm/settings", async () => {
    const db = openDb();
    addPerson(db);
    const res = await createApp(deps(db)).request("/api/llm/settings");
    expect(res.status).toBe(401);
  });

  it("lists settings with 200 for authenticated user", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(deps(db));
    const res = await app.request("/api/llm/settings", signedIn);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ providers: [], assignments: [] });
  });

  it("enforces re-authentication (403 ReauthRequired) on provider CRUD and purpose assignment", async () => {
    const db = openDb();
    addPerson(db);
    const staleApp = staleAuth(db);

    // Create provider with stale session
    const createRes = await staleApp.request("/api/llm/providers", {
      ...signedIn,
      method: "POST",
      body: JSON.stringify({
        name: "Ollama",
        kind: "openai",
        baseUrl: "http://localhost:11434/v1",
        model: "llama3.2",
      }),
    });
    expect(createRes.status).toBe(403);
    expect(await createRes.json()).toMatchObject({ error: { code: "ReauthRequired" } });

    // Update with stale session
    const updateRes = await staleApp.request("/api/llm/providers/dummy", {
      ...signedIn,
      method: "PUT",
      body: JSON.stringify({ name: "Updated" }),
    });
    expect(updateRes.status).toBe(403);
    expect(await updateRes.json()).toMatchObject({ error: { code: "ReauthRequired" } });

    // Delete with stale session
    const deleteRes = await staleApp.request("/api/llm/providers/dummy", {
      ...signedIn,
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(403);
    expect(await deleteRes.json()).toMatchObject({ error: { code: "ReauthRequired" } });

    // Purpose assignment with stale session
    const purposeRes = await staleApp.request("/api/llm/purposes/categorise", {
      ...signedIn,
      method: "PUT",
      body: JSON.stringify({ providerId: null }),
    });
    expect(purposeRes.status).toBe(403);
    expect(await purposeRes.json()).toMatchObject({ error: { code: "ReauthRequired" } });
  });

  it("supports provider CRUD, purpose assignment, test connection, and live preview", async () => {
    const db = openDb();
    addPerson(db);
    const app = createApp(deps(db));

    // 1. Create a local provider
    const createRes = await app.request("/api/llm/providers", {
      ...signedIn,
      method: "POST",
      body: JSON.stringify({
        name: "Local Ollama",
        kind: "openai",
        baseUrl: "http://192.168.1.50:11434/v1",
        model: "llama3.2",
      }),
    });
    expect(createRes.status).toBe(201);
    const createdLocal = (await createRes.json()) as { id: string; apiKeyCiphertext?: unknown };
    expect(createdLocal).toMatchObject({
      name: "Local Ollama",
      isLocal: true,
      apiKeyLast4: null,
      cloudPdf: false,
      cloudRows: false,
    });
    expect(createdLocal.apiKeyCiphertext).toBeUndefined();

    // 2. Create a cloud provider
    const cloudRes = await app.request("/api/llm/providers", {
      ...signedIn,
      method: "POST",
      body: JSON.stringify({
        name: "Cloud OpenAI",
        kind: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        apiKey: "sk-proj-abc123456789xyz7Q2a",
        cloudPdf: true,
        cloudRows: false,
      }),
    });
    expect(cloudRes.status).toBe(201);
    const createdCloud = (await cloudRes.json()) as { id: string };
    expect(createdCloud).toMatchObject({
      name: "Cloud OpenAI",
      isLocal: false,
      apiKeyLast4: "7Q2a",
      cloudPdf: true,
      cloudRows: false,
    });

    // 3. Assign purpose
    const assignRes = await app.request("/api/llm/purposes/categorise", {
      ...signedIn,
      method: "PUT",
      body: JSON.stringify({ providerId: createdLocal.id }),
    });
    expect(assignRes.status).toBe(200);
    expect(await assignRes.json()).toEqual({
      purpose: "categorise",
      providerId: createdLocal.id,
    });

    // 4. Update provider
    const updateRes = await app.request(`/api/llm/providers/${createdLocal.id}`, {
      ...signedIn,
      method: "PUT",
      body: JSON.stringify({
        name: "Local Ollama Updated",
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { name: string };
    expect(updated.name).toBe("Local Ollama Updated");

    // 5. Test connection — stub fetch so the check answers offline instead of dialing the LAN URL
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ok: true }) } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    let testBody: unknown;
    try {
      const testRes = await app.request(`/api/llm/providers/${createdLocal.id}/test`, {
        ...signedIn,
        method: "POST",
      });
      expect(testRes.status).toBe(200);
      testBody = await testRes.json();
    } finally {
      globalThis.fetch = originalFetch;
    }
    // The stubbed endpoint answers the ping, so the result is a deterministic success.
    expect(testBody).toEqual({ ok: true, latencyMs: expect.any(Number) });

    // 6. Preview request
    const previewRes = await app.request("/api/llm/preview", {
      ...signedIn,
      method: "POST",
      body: JSON.stringify({ purpose: "categorise" }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as { schemaName: string; prompt?: unknown };
    expect(preview.schemaName).toBe("categorise");
    expect(preview.prompt).toBeDefined();

    // 7. Delete provider
    const deleteRes = await app.request(`/api/llm/providers/${createdCloud.id}`, {
      ...signedIn,
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({ success: true });

    // Verify settings list reflects deletion
    const finalSettingsRes = await app.request("/api/llm/settings", signedIn);
    const finalSettings = (await finalSettingsRes.json()) as { providers: Array<{ id: string }> };
    expect(finalSettings.providers).toHaveLength(1);
    expect(defined(finalSettings.providers[0], "remaining provider").id).toBe(createdLocal.id);
  });
});

describe("suggestion review routes", () => {
  const alex = "01J0000000000000000000000A";
  const json = { Origin: ORIGIN, "Content-Type": "application/json", Cookie: SESSION_COOKIE };

  function seed(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const make = (name: string, isPrivate: boolean) =>
      createAccount(sys, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate,
        owners: [{ personId: alex, shareBp: 10000 }],
      });
    const joint = make("Joint", false);
    const grp = createCategoryGroup(sys, { name: "Living", kind: "expense" });
    const cat = createCategory(sys, { groupId: grp.id, name: "Groceries", isFixedCost: false });
    return { sys, d, joint, catId: cat.id };
  }

  it("POST /api/review/:id/accept-suggestion accepts suggestion, resolves item, and returns 204", async () => {
    const db = openDb();
    const { sys, d, joint, catId } = seed(db);
    const app = createApp(d);

    const txnId = createTransaction(sys, {
      accountId: joint,
      postedOn: "2026-09-27",
      amountCents: -5000,
      description: "Supermarket",
    });
    const splitId = defined(getTransaction(sys, { id: txnId }).splits[0], "split").id;

    const sugId = d.newId<"Suggestion">();
    write(sys, (tx) => {
      tx.suggestions.insert({
        id: sugId,
        accountId: joint,
        transactionId: txnId,
        splitId,
        source: "llm",
        field: "category",
        suggestedValue: catId,
        payeeName: "Supermarket",
        websiteDomain: null,
        taxCategoryId: null,
        activityId: null,
        confidence: 0.95,
        model: "test-model",
        promptVersion: "1",
        outcome: "open",
        createdAt: "2026-09-27T00:00:00Z",
        resolvedAt: null,
      });
    });

    const item = write(sys, (tx, audit) =>
      raiseReviewItem(tx, audit, sys, {
        kind: CLASSIFY_UNCLASSIFIED_REVIEW,
        entityRef: `transaction:${txnId}`,
        dedupeKey: `classify.unclassified:${txnId}`,
        accountId: joint,
      }),
    );

    // Accept suggestion
    const res = await app.request(`/api/review/${item.id}/accept-suggestion`, {
      method: "POST",
      headers: json,
    });
    expect(res.status).toBe(204);

    // Verify split category was set with source 'llm'
    const updated = getTransaction(sys, { id: txnId });
    const updatedSplit = defined(updated.splits[0], "split");
    expect(updatedSplit.categoryId).toBe(catId);
    expect(updatedSplit.categorySource).toBe("llm");

    // Calling accept again returns 404
    const again = await app.request(`/api/review/${item.id}/accept-suggestion`, {
      method: "POST",
      headers: json,
    });
    expect(again.status).toBe(404);
  });

  it("POST /api/review/:id/dismiss-suggestion rejects suggestion and returns 204", async () => {
    const db = openDb();
    const { sys, d, joint, catId } = seed(db);
    const app = createApp(d);

    const txnId = createTransaction(sys, {
      accountId: joint,
      postedOn: "2026-09-27",
      amountCents: -3000,
      description: "Corner Mart",
    });
    const splitId = defined(getTransaction(sys, { id: txnId }).splits[0], "split").id;

    const sugId = d.newId<"Suggestion">();
    write(sys, (tx) => {
      tx.suggestions.insert({
        id: sugId,
        accountId: joint,
        transactionId: txnId,
        splitId,
        source: "llm",
        field: "category",
        suggestedValue: catId,
        payeeName: "Corner Mart",
        websiteDomain: null,
        taxCategoryId: null,
        activityId: null,
        confidence: 0.8,
        model: "test-model",
        promptVersion: "1",
        outcome: "open",
        createdAt: "2026-09-27T00:00:00Z",
        resolvedAt: null,
      });
    });

    const item = write(sys, (tx, audit) =>
      raiseReviewItem(tx, audit, sys, {
        kind: CLASSIFY_UNCLASSIFIED_REVIEW,
        entityRef: `transaction:${txnId}`,
        dedupeKey: `classify.unclassified:${txnId}`,
        accountId: joint,
      }),
    );

    // Dismiss suggestion
    const res = await app.request(`/api/review/${item.id}/dismiss-suggestion`, {
      method: "POST",
      headers: json,
    });
    expect(res.status).toBe(204);

    // Split remains unclassified
    expect(defined(getTransaction(sys, { id: txnId }).splits[0], "split").categoryId).toBeNull();

    // Calling dismiss again returns 404
    const again = await app.request(`/api/review/${item.id}/dismiss-suggestion`, {
      method: "POST",
      headers: json,
    });
    expect(again.status).toBe(404);
  });

  it("POST /api/review/bulk-accept-suggestions accepts multiple items and returns 200", async () => {
    const db = openDb();
    const { sys, d, joint, catId } = seed(db);
    const app = createApp(d);

    const txn1 = createTransaction(sys, {
      accountId: joint,
      postedOn: "2026-09-27",
      amountCents: -2000,
      description: "Shop A",
    });
    const txn2 = createTransaction(sys, {
      accountId: joint,
      postedOn: "2026-09-27",
      amountCents: -4000,
      description: "Shop B",
    });

    const split1 = defined(getTransaction(sys, { id: txn1 }).splits[0], "split").id;
    const split2 = defined(getTransaction(sys, { id: txn2 }).splits[0], "split").id;

    write(sys, (tx) => {
      tx.suggestions.insertMany([
        {
          id: d.newId<"Suggestion">(),
          accountId: joint,
          transactionId: txn1,
          splitId: split1,
          source: "llm",
          field: "category",
          suggestedValue: catId,
          payeeName: "Shop A",
          websiteDomain: null,
          taxCategoryId: null,
          activityId: null,
          confidence: 0.95,
          model: "test-model",
          promptVersion: "1",
          outcome: "open",
          createdAt: "2026-09-27T00:00:00Z",
          resolvedAt: null,
        },
        {
          id: d.newId<"Suggestion">(),
          accountId: joint,
          transactionId: txn2,
          splitId: split2,
          source: "llm",
          field: "category",
          suggestedValue: catId,
          payeeName: "Shop B",
          websiteDomain: null,
          taxCategoryId: null,
          activityId: null,
          confidence: 0.98,
          model: "test-model",
          promptVersion: "1",
          outcome: "open",
          createdAt: "2026-09-27T00:00:00Z",
          resolvedAt: null,
        },
      ]);
    });

    const item1 = write(sys, (tx, audit) =>
      raiseReviewItem(tx, audit, sys, {
        kind: CLASSIFY_UNCLASSIFIED_REVIEW,
        entityRef: `transaction:${txn1}`,
        dedupeKey: `classify.unclassified:${txn1}`,
        accountId: joint,
      }),
    );
    const item2 = write(sys, (tx, audit) =>
      raiseReviewItem(tx, audit, sys, {
        kind: CLASSIFY_UNCLASSIFIED_REVIEW,
        entityRef: `transaction:${txn2}`,
        dedupeKey: `classify.unclassified:${txn2}`,
        accountId: joint,
      }),
    );

    const res = await app.request("/api/review/bulk-accept-suggestions", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ ids: [item1.id, item2.id] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ acceptedCount: 2 });

    expect(defined(getTransaction(sys, { id: txn1 }).splits[0], "split").categorySource).toBe(
      "llm",
    );
    expect(defined(getTransaction(sys, { id: txn2 }).splits[0], "split").categorySource).toBe(
      "llm",
    );
  });

  it("POST /api/review/:id/confirm-proposal commits proposed transaction and returns 204", async () => {
    const db = openDb();
    const { sys, d, joint } = seed(db);
    const app = createApp(d);

    const csv = `01/09/2026,-50.00,"GROCER",1000.00
not-a-date,-12.00,"BOOKSTORE",988.00`;

    const importRes = importStatement(sys, {
      accountId: joint,
      format: "commbank_csv",
      content: csv,
    });

    const item = defined(
      d.uow.read((r) =>
        r.reviewItems
          .listOpenFor(sys.viewer)
          .find((ri) => ri.dedupeKey === `import.set_aside:${importRes.batchId}`),
      ),
      "set-aside review item",
    );

    const rows = d.uow.read((r) => r.importRows.listForBatch(sys.viewer, importRes.batchId));
    const setAsideRow = defined(
      rows.find((r) => r.status === "set_aside"),
      "set-aside import row",
    );

    // Attach a proposal to the set-aside row
    write(sys, (tx) => {
      tx.importRows.updateProposal(
        setAsideRow.id,
        JSON.stringify({
          postedOn: "2026-09-02",
          amountCents: -1200,
          description: "BOOKSTORE",
        }),
        "2026-09-27T12:00:00Z",
      );
    });

    // Confirm proposal
    const res = await app.request(`/api/review/${item.id}/confirm-proposal`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ rowId: setAsideRow.id }),
    });
    expect(res.status).toBe(204);

    // Verify row committed
    const updatedRow = d.uow.read((r) => r.importRows.find(sys.viewer, setAsideRow.id));
    expect(updatedRow?.status).toBe("committed");

    // Re-confirming returns 404 because review item is resolved
    const again = await app.request(`/api/review/${item.id}/confirm-proposal`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ rowId: setAsideRow.id }),
    });
    expect(again.status).toBe(404);
  });

  // Story 14.6: the same route with a `rate_change` proposal. The write is a rate on the
  // loan, never a transaction: the batch count, the ledger and the money stay as they were.
  it("POST /api/review/:id/confirm-proposal records a rate_change and returns 204", async () => {
    const db = openDb();
    const { sys, d } = seed(db);
    const app = createApp(d);

    const loan = createAccount(sys, {
      name: "Home loan",
      type: "home_loan",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: alex, shareBp: 10000 }],
    });
    setLoanTerms(sys, {
      accountId: loan,
      lender: "Harbour Bank",
      loanType: "principal_and_interest",
      borrowedCents: 40_000_000,
      startOn: "2026-01-15",
      termMonths: 240,
      repaymentCents: 286_575,
      repaymentCadence: "monthly",
    });
    addLoanRateChange(sys, { accountId: loan, effectiveFrom: "2026-01-15", rate: "6" });

    const csv = `01/09/2026,-50.00,"GROCER",1000.00
not-a-date,-12.00,"BOOKSTORE",988.00`;

    const importRes = importStatement(sys, {
      accountId: loan,
      format: "commbank_csv",
      content: csv,
    });

    const item = defined(
      d.uow.read((r) =>
        r.reviewItems
          .listOpenFor(sys.viewer)
          .find((ri) => ri.dedupeKey === `import.set_aside:${importRes.batchId}`),
      ),
      "set-aside review item",
    );
    const setAsideRow = defined(
      d.uow
        .read((r) => r.importRows.listForBatch(sys.viewer, importRes.batchId))
        .find((r) => r.status === "set_aside"),
      "set-aside import row",
    );

    write(sys, (tx) => {
      tx.importRows.updateProposal(
        setAsideRow.id,
        JSON.stringify({ kind: "rate_change", ratePercent: "5.99", effectiveFrom: "2026-09-01" }),
        "2026-09-27T12:00:00Z",
      );
    });

    // The Loan detail's pending line: the schedule counts the open proposal before the confirm.
    const pendingRes = await app.request(`/api/accounts/${loan}/loan-schedule`, { headers: json });
    expect(pendingRes.status).toBe(200);
    const pending = (await pendingRes.json()) as {
      pendingRateChangeProposals: number;
    };
    expect(pending.pendingRateChangeProposals).toBe(1);

    const res = await app.request(`/api/review/${item.id}/confirm-proposal`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ rowId: setAsideRow.id }),
    });
    expect(res.status).toBe(204);

    // The in-force rate, and nothing else moved: the imported row's ledger count and the
    // batch's new_count stay exactly as the import left them.
    expect(
      db
        .prepare(
          "SELECT effective_from, rate FROM loan_rate_change WHERE account_id = ? ORDER BY effective_from",
        )
        .all(loan),
    ).toEqual([
      { effective_from: "2026-01-15", rate: "6" },
      { effective_from: "2026-09-01", rate: "5.99" },
    ]);
    expect(
      db.prepare('SELECT count(*) FROM "transaction" WHERE account_id = ?').pluck().get(loan),
    ).toBe(1);
    expect(
      db.prepare("SELECT new_count FROM import_batch WHERE id = ?").pluck().get(importRes.batchId),
    ).toBe(1);
    // The confirm's own audit: the seed wrote one `create`, the confirm another.
    expect(
      db
        .prepare(
          "SELECT count(*) FROM audit_log WHERE entity = 'loan_rate_change' AND account_id = ? AND action = 'create'",
        )
        .pluck()
        .get(loan),
    ).toBe(2);

    // And the detail's schedule answers the new rate with no pending proposal left.
    const scheduleRes = await app.request(`/api/accounts/${loan}/loan-schedule`, {
      headers: json,
    });
    expect(scheduleRes.status).toBe(200);
    const schedule = (await scheduleRes.json()) as {
      schedule: { currentRate: string } | null;
      pendingRateChangeProposals: number;
    };
    expect(schedule.schedule?.currentRate).toBe("5.99");
    expect(schedule.pendingRateChangeProposals).toBe(0);
  });

  // Demo mode is read-only, so no proposal confirms there.
  it("POST /api/review/:id/confirm-proposal is read-only in demo mode", async () => {
    const db = openDb();
    seed(db);
    const app = createApp(deps(db, { kind: "demo" }));

    const res = await app.request("/api/review/any-id/confirm-proposal", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ rowId: "any-row" }),
    });
    expect(res.status).toBe(409);
  });

  it("POST /api/review/:id/interpret-rows returns 404 for unknown item", async () => {
    const db = openDb();
    const { d } = seed(db);
    const app = createApp(d);

    const res = await app.request("/api/review/missing-id/interpret-rows", {
      method: "POST",
      headers: json,
    });
    expect(res.status).toBe(404);
  });

  it("POST /api/review/:id/interpret-rows interprets set-aside rows and returns 200 with proposals", async () => {
    const db = openDb();
    const { sys, d, joint } = seed(db);
    const app = createApp(d);

    // 1. Create a local provider and assign it to row_interpret
    const createRes = await app.request("/api/llm/providers", {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        name: "Local Ollama",
        kind: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "llama3.2",
      }),
    });
    expect(createRes.status).toBe(201);
    const provider = (await createRes.json()) as { id: string };

    const assignRes = await app.request("/api/llm/purposes/row_interpret", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ providerId: provider.id }),
    });
    expect(assignRes.status).toBe(200);

    // 2. Import CSV with a set-aside row
    const csv = `01/09/2026,-50.00,"GROCER",1000.00
not-a-date,-12.00,"BOOKSTORE",988.00`;

    const importRes = importStatement(sys, {
      accountId: joint,
      format: "commbank_csv",
      content: csv,
    });

    const item = defined(
      d.uow.read((r) =>
        r.reviewItems
          .listOpenFor(sys.viewer)
          .find((ri) => ri.dedupeKey === `import.set_aside:${importRes.batchId}`),
      ),
      "set-aside review item",
    );

    const rows = d.uow.read((r) => r.importRows.listForBatch(sys.viewer, importRes.batchId));
    const setAsideRow = defined(
      rows.find((r) => r.status === "set_aside"),
      "set-aside import row",
    );

    // 3. Mock globalThis.fetch to return structured proposals
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    proposals: [
                      {
                        index: 0,
                        rowId: setAsideRow.id,
                        postedOn: "2026-09-02",
                        amountCents: -1200,
                        description: "BOOKSTORE",
                        confidence: 0.9,
                        explanation: "Cleaned merchant name and corrected date",
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch;

      const res = await app.request(`/api/review/${item.id}/interpret-rows`, {
        method: "POST",
        headers: json,
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        interpretedCount: number;
        proposals: Array<{
          rowId: string;
          proposal: {
            rowId: string;
            postedOn: string;
            amountCents: number;
            description: string;
            confidence: number;
            explanation: string;
          };
        }>;
      };
      expect(body.interpretedCount).toBe(1);
      expect(body.proposals).toHaveLength(1);
      expect(body.proposals[0]?.rowId).toBe(setAsideRow.id);
      expect(body.proposals[0]?.proposal).toMatchObject({
        rowId: setAsideRow.id,
        postedOn: "2026-09-02",
        amountCents: -1200,
        description: "BOOKSTORE",
        confidence: 0.9,
        explanation: "Cleaned merchant name and corrected date",
      });

      // Verify row proposal was stored in database
      const updatedRow = defined(
        d.uow.read((r) => r.importRows.find(sys.viewer, setAsideRow.id)),
        "updated import row",
      );
      expect(updatedRow.proposal).not.toBeNull();
      const stored = JSON.parse(defined(updatedRow.proposal, "stored proposal"));
      expect(stored.postedOn).toBe("2026-09-02");
      expect(stored.amountCents).toBe(-1200);
      expect(stored.description).toBe("BOOKSTORE");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("POST /api/review/:id/dismiss-budget dismisses over-budget item and returns 204", async () => {
    const db = openDb();
    const { sys, d, joint, catId } = seed(db);
    const app = createApp(d);

    const budget = createBudget(sys, {
      categoryId: catId,
      cadence: "fortnight",
      limitCents: 20000,
    });

    const item = write(sys, (tx, audit) =>
      raiseReviewItem(tx, audit, sys, {
        kind: OVER_BUDGET_HOUSEHOLD_REVIEW,
        entityRef: budgetEntityRef(budget.id),
        dedupeKey: budgetOverBudgetDedupeKey(budget.id, "2026-09-27"),
      }),
    );

    const res = await app.request(`/api/review/${item.id}/dismiss-budget`, {
      method: "POST",
      headers: json,
    });
    expect(res.status).toBe(204);

    // Calling dismiss again returns 404
    const again = await app.request(`/api/review/${item.id}/dismiss-budget`, {
      method: "POST",
      headers: json,
    });
    expect(again.status).toBe(404);
  });

  it("POST /api/review/:id/adjust-budget-limit adjusts budget limit, resolves item, and returns 204", async () => {
    const db = openDb();
    const { sys, d, joint, catId } = seed(db);
    const app = createApp(d);

    const budget = createBudget(sys, {
      categoryId: catId,
      cadence: "fortnight",
      limitCents: 20000,
    });

    const item = write(sys, (tx, audit) =>
      raiseReviewItem(tx, audit, sys, {
        kind: OVER_BUDGET_HOUSEHOLD_REVIEW,
        entityRef: budgetEntityRef(budget.id),
        dedupeKey: budgetOverBudgetDedupeKey(budget.id, "2026-09-27"),
      }),
    );

    const res = await app.request(`/api/review/${item.id}/adjust-budget-limit`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ limitCents: 35000 }),
    });
    expect(res.status).toBe(204);

    // Verify budget updated in db
    const updated = d.uow.read((r) => r.budgets.findById(sys.viewer, budget.id));
    expect(updated?.limitCents).toBe(35000);

    // Calling adjust again returns 404
    const again = await app.request(`/api/review/${item.id}/adjust-budget-limit`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ limitCents: 40000 }),
    });
    expect(again.status).toBe(404);
  });

  it("POST /api/review/:id/dismiss-bill-alert dismisses bill alert item and returns 204", async () => {
    const db = openDb();
    const { sys, d, joint } = seed(db);
    const app = createApp(d);

    const item = write(sys, (tx, audit) =>
      raiseReviewItem(tx, audit, sys, {
        kind: BILL_ALERT_MISSED_PAYMENT_REVIEW,
        accountId: joint,
        entityRef: "recurring_series:series-1",
        dedupeKey: "bill:missed:series-1:2026-04-10",
      }),
    );

    const res = await app.request(`/api/review/${item.id}/dismiss-bill-alert`, {
      method: "POST",
      headers: json,
    });
    expect(res.status).toBe(204);

    // Calling dismiss again returns 404
    const again = await app.request(`/api/review/${item.id}/dismiss-bill-alert`, {
      method: "POST",
      headers: json,
    });
    expect(again.status).toBe(404);
  });
});

describe("GET /api/payees/:id/logo", () => {
  const alexId = "01J0000000000000000000000A";
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);

  /** Alex (the session) and Sam; a shared payee with a logo, Sam's scoped payee, a bare one. */
  function seedLogo(db: Db) {
    addPerson(db);
    const d = deps(db);
    const sys: UseCaseContext = {
      viewer: systemViewer("cli:test"),
      clock: d.clock,
      newId: d.newId,
      uow: d.uow,
    };
    const sam = createPerson(sys, { displayName: "Sam", colour: "#000000" });
    const joint = createAccount(sys, {
      name: "Joint",
      type: "transaction",
      currency: "AUD",
      isPrivate: false,
      owners: [
        { personId: alexId, shareBp: 5000 },
        { personId: sam, shareBp: 5000 },
      ],
    });
    const samPrivate = createAccount(sys, {
      name: "Sam private",
      type: "transaction",
      currency: "AUD",
      isPrivate: true,
      owners: [{ personId: sam, shareBp: 10000 }],
    });
    const attLogoId = d.newId<"Attachment">();
    const name = (d.attachments as FakeAttachmentStore).put(PNG);
    write(sys, (tx) =>
      tx.attachments.insert({
        id: attLogoId,
        name,
        mime: "image/png",
        bytes: PNG.length,
        createdAt: "2026-09-01T00:00:00.000Z",
      }),
    );
    const shared = createPayee(sys, {
      name: "Shop",
      websiteUrl: "https://shop.example.com",
      originAccountId: joint,
    });
    const privatePayee = createPayee(sys, {
      name: "Sam clinic",
      websiteUrl: "https://clinic.example.com",
      originAccountId: samPrivate,
    });
    const bare = createPayee(sys, { name: "Cash", originAccountId: joint });
    db.prepare("UPDATE payee SET logo_attachment_id = ? WHERE id IN (?, ?)").run(
      attLogoId,
      shared.id,
      privatePayee.id,
    );
    return { d, app: createApp(d), shared, privatePayee, bare };
  }

  it("serves the stored bytes with the stored mime for a visible payee", async () => {
    const db = openDb();
    const { app, shared } = seedLogo(db);
    const res = await app.request(`/api/payees/${shared.id}/logo`, signedIn);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(PNG));
  });

  it("answers 404 for a logoless payee and for an unknown id", async () => {
    const db = openDb();
    const { app, bare } = seedLogo(db);
    expect((await app.request(`/api/payees/${bare.id}/logo`, signedIn)).status).toBe(404);
    expect((await app.request("/api/payees/nosuchpayee/logo", signedIn)).status).toBe(404);
  });

  it("is 404 for another person's scoped payee, and 401 without a session", async () => {
    const db = openDb();
    const { app, privatePayee } = seedLogo(db);
    expect((await app.request(`/api/payees/${privatePayee.id}/logo`, signedIn)).status).toBe(404);
    expect((await app.request(`/api/payees/${privatePayee.id}/logo`)).status).toBe(401);
  });

  describe("Planning Budgets API endpoints (/api/planning/budgets/*)", () => {
    function setupBudgetsEnv() {
      const db = openDb();
      addPerson(db);
      const d = deps(db);
      const sys = {
        uow: d.uow,
        viewer: systemViewer("cli:test"),
        clock: d.clock,
        newId: d.newId,
      };

      const personB = createPerson(sys, { displayName: "Bob", colour: "#00ff00" });

      const grp = createCategoryGroup(sys, { name: "Daily Living", kind: "expense" });
      const catGroceries = createCategory(sys, { groupId: grp.id, name: "Groceries" });
      const catEatingOut = createCategory(sys, { groupId: grp.id, name: "Eating Out" });

      const app = createApp(d);
      return { db, d, sys, personB, catGroceries, catEatingOut, app };
    }

    it("supports budget CRUD, summary, and limit suggestions", async () => {
      const { app, catGroceries } = setupBudgetsEnv();

      // Sign-in as Alex (the seeded user via SESSION_COOKIE)
      const signedInAlex = {
        headers: {
          Cookie: SESSION_COOKIE,
          Origin: ORIGIN,
        },
      };

      // 1. Create a shared budget
      const createRes = await app.request("/api/planning/budgets", {
        method: "POST",
        headers: {
          ...signedInAlex.headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          categoryId: catGroceries.id,
          cadence: "fortnight",
          limitCents: 60000,
          rollover: true,
        }),
      });
      expect(createRes.status).toBe(201);
      const { budget } = (await createRes.json()) as { budget: { id: string; limitCents: number } };
      expect(budget.limitCents).toBe(60000);

      // 2. List budgets
      const listRes = await app.request("/api/planning/budgets", signedInAlex);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { budgets: { id: string }[] };
      expect(listBody.budgets.some((b) => b.id === budget.id)).toBe(true);

      // 3. Get single budget
      const getRes = await app.request(`/api/planning/budgets/${budget.id}`, signedInAlex);
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as { budget: { id: string; limitCents: number } };
      expect(getBody.budget.limitCents).toBe(60000);

      // 4. Get budget summaries
      const summaryRes = await app.request("/api/planning/budgets/summary", signedInAlex);
      expect(summaryRes.status).toBe(200);
      const summaryBody = (await summaryRes.json()) as {
        summaries: { budget: { id: string }; remainingCents: number }[];
      };
      expect(summaryBody.summaries.length).toBeGreaterThan(0);
      expect(summaryBody.summaries[0]?.budget.id).toBe(budget.id);

      // 5. Update budget
      const updateRes = await app.request(`/api/planning/budgets/${budget.id}`, {
        method: "PATCH",
        headers: {
          ...signedInAlex.headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          limitCents: 65000,
        }),
      });
      expect(updateRes.status).toBe(200);
      const updateBody = (await updateRes.json()) as { budget: { limitCents: number } };
      expect(updateBody.budget.limitCents).toBe(65000);

      // 6. Suggested limit query (no history -> returns null)
      const suggRes = await app.request(
        `/api/planning/budgets/suggested-limit?categoryId=${catGroceries.id}&cadence=fortnight`,
        signedInAlex,
      );
      expect(suggRes.status).toBe(200);
      const suggBody = (await suggRes.json()) as { suggestedLimitCents: number | null };
      expect(suggBody.suggestedLimitCents).toBeNull();

      // 7. Delete budget
      const delRes = await app.request(`/api/planning/budgets/${budget.id}`, {
        method: "DELETE",
        headers: signedInAlex.headers,
      });
      expect(delRes.status).toBe(204);

      // Verify gone
      const verifyRes = await app.request(`/api/planning/budgets/${budget.id}`, signedInAlex);
      expect(verifyRes.status).toBe(404);
    });

    it("answers 404 for an unknown funding account and 400 for an empty one", async () => {
      const { app, catGroceries } = setupBudgetsEnv();
      const headers = {
        Cookie: SESSION_COOKIE,
        Origin: ORIGIN,
        "Content-Type": "application/json",
      };

      const unknownCreate = await app.request("/api/planning/budgets", {
        method: "POST",
        headers,
        body: JSON.stringify({
          categoryId: catGroceries.id,
          cadence: "fortnight",
          limitCents: 60000,
          fundingAccountId: "no-such-account",
        }),
      });
      expect(unknownCreate.status).toBe(404);

      const emptyCreate = await app.request("/api/planning/budgets", {
        method: "POST",
        headers,
        body: JSON.stringify({
          categoryId: catGroceries.id,
          cadence: "fortnight",
          limitCents: 60000,
          fundingAccountId: "",
        }),
      });
      expect(emptyCreate.status).toBe(400);

      // Once the budget exists, updates answer the same way.
      const created = await app.request("/api/planning/budgets", {
        method: "POST",
        headers,
        body: JSON.stringify({
          categoryId: catGroceries.id,
          cadence: "fortnight",
          limitCents: 60000,
        }),
      });
      expect(created.status).toBe(201);
      const { budget } = (await created.json()) as { budget: { id: string } };

      const unknownPatch = await app.request(`/api/planning/budgets/${budget.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ fundingAccountId: "no-such-account" }),
      });
      expect(unknownPatch.status).toBe(404);

      const emptyPatch = await app.request(`/api/planning/budgets/${budget.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ fundingAccountId: "" }),
      });
      expect(emptyPatch.status).toBe(400);
    });
  });

  describe("Planning Recurring Bills API endpoints (/api/planning/recurring-bills/*)", () => {
    it("supports candidate detection, listing, confirmation, rejection, manual creation, and deletion", async () => {
      const db = openDb();
      addPerson(db);
      const samPersonId = "01J0000000000000000000000B";
      db.prepare(
        `INSERT INTO auth_user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at)
         VALUES ('user-b', 'Sam', 'sam@example.com', 0, 1, 'x', 'x')`,
      ).run();
      db.prepare(
        `INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
         VALUES ('pk-b', 'user-b', 'k', 'c-b', 0, 'singleDevice', 0)`,
      ).run();
      db.prepare(
        `INSERT INTO person (id, user_id, display_name, colour, created_at, updated_at)
         VALUES (?, 'user-b', 'Sam', '#10b981', 'x', 'x')`,
      ).run(samPersonId);

      const gateway: AuthGateway = {
        handler: async (request) => new Response(`auth:${new URL(request.url).pathname}`),
        getSession: async (headers) => {
          const cookie = headers.get("cookie");
          if (cookie === "session=user-a")
            return { session: { userId: "user-a", createdAt: new Date() }, setCookies: [] };
          if (cookie === "session=user-b")
            return { session: { userId: "user-b", createdAt: new Date() }, setCookies: [] };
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

      const d = deps(db, { kind: "live", gateway });
      const app = createApp(d);
      const sys: UseCaseContext = {
        viewer: systemViewer("cli:test"),
        clock: d.clock,
        newId: d.newId,
        uow: d.uow,
      };

      const alex = d.uow.read((r) => r.person.findByUserId("user-a"));
      const sam = d.uow.read((r) => r.person.findByUserId("user-b"));
      if (!alex || !sam) throw new Error("Expected seeded people");

      const signedInAlex = {
        headers: {
          Cookie: "session=user-a",
          Origin: ORIGIN,
        },
      };
      const signedInSam = {
        headers: {
          Cookie: "session=user-b",
          Origin: ORIGIN,
        },
      };

      // Create a joint account and a private account for Sam
      const acctJointId = createAccount(sys, {
        name: "Everyday Joint",
        type: "transaction",
        currency: "AUD",
        isPrivate: false,
        owners: [
          { personId: alex.id, shareBp: 5000 },
          { personId: sam.id, shareBp: 5000 },
        ],
      });

      const acctPrivSamId = createAccount(sys, {
        name: "Sam Private",
        type: "transaction",
        currency: "AUD",
        isPrivate: true,
        owners: [{ personId: sam.id, shareBp: 10000 }],
      });

      const payee = createPayee(sys, { name: "Internet Provider", originAccountId: acctJointId });

      // Seed 3 transactions on acctJoint for recurring detection
      createTransaction(sys, {
        accountId: acctJointId,
        postedOn: "2026-01-05",
        amountCents: -7900,
        description: "Internet Provider",
        payeeId: payee.id,
      });
      createTransaction(sys, {
        accountId: acctJointId,
        postedOn: "2026-02-05",
        amountCents: -7900,
        description: "Internet Provider",
        payeeId: payee.id,
      });
      createTransaction(sys, {
        accountId: acctJointId,
        postedOn: "2026-03-05",
        amountCents: -7900,
        description: "Internet Provider",
        payeeId: payee.id,
      });

      // 1. Detect recurring bills via POST /api/planning/recurring-bills/detect
      const detectRes = await app.request("/api/planning/recurring-bills/detect", {
        method: "POST",
        headers: {
          ...signedInAlex.headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(detectRes.status).toBe(200);
      const detectBody = (await detectRes.json()) as {
        candidates: { id: string; status: string }[];
      };
      expect(detectBody.candidates.length).toBeGreaterThanOrEqual(1);
      expect(detectBody.candidates[0]).toBeDefined();
      const candidate = detectBody.candidates[0];
      if (!candidate) throw new Error("Expected candidate to exist");
      expect(candidate.status).toBe("candidate");

      // 2. List candidates via GET /api/planning/recurring-bills?status=candidate
      const listRes = await app.request(
        "/api/planning/recurring-bills?status=candidate",
        signedInAlex,
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { series: { id: string }[] };
      expect(listBody.series.some((s) => s.id === candidate.id)).toBe(true);

      // 3. One-click confirm candidate via POST /api/planning/recurring-bills/:id/confirm
      const confirmRes = await app.request(
        `/api/planning/recurring-bills/${candidate.id}/confirm`,
        {
          method: "POST",
          headers: signedInAlex.headers,
        },
      );
      expect(confirmRes.status).toBe(200);
      const confirmBody = (await confirmRes.json()) as { series: { id: string; status: string } };
      expect(confirmBody.series.status).toBe("confirmed");

      // 4. Manual create series via POST /api/planning/recurring-bills
      const createRes = await app.request("/api/planning/recurring-bills", {
        method: "POST",
        headers: {
          ...signedInAlex.headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          accountId: acctJointId,
          payeeId: payee.id,
          direction: "bill",
          cadence: "monthly",
          expectedCents: 12000,
          toleranceBp: 1500,
          nextDueOn: "2026-04-15",
        }),
      });
      expect(createRes.status).toBe(201);
      const createBody = (await createRes.json()) as { series: { id: string; status: string } };
      expect(createBody.series.status).toBe("confirmed");
      const manualSeries = createBody.series;

      // 5. Sam creates a series on their private account
      const samPrivRes = await app.request("/api/planning/recurring-bills", {
        method: "POST",
        headers: {
          ...signedInSam.headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          accountId: acctPrivSamId,
          payeeId: payee.id,
          direction: "bill",
          cadence: "weekly",
          expectedCents: 3000,
          toleranceBp: 1500,
          nextDueOn: "2026-04-20",
        }),
      });
      expect(samPrivRes.status).toBe(201);
      const samPrivBody = (await samPrivRes.json()) as { series: { id: string } };
      const samSeriesId = samPrivBody.series.id;

      // Alex cannot see Sam's private recurring series
      const alexListRes = await app.request("/api/planning/recurring-bills", signedInAlex);
      const alexListBody = (await alexListRes.json()) as { series: { id: string }[] };
      expect(alexListBody.series.some((s) => s.id === samSeriesId)).toBe(false);

      // Alex cannot confirm, reject or delete Sam's private recurring series (404)
      const alexConfirmRes = await app.request(
        `/api/planning/recurring-bills/${samSeriesId}/confirm`,
        { method: "POST", headers: signedInAlex.headers },
      );
      expect(alexConfirmRes.status).toBe(404);

      const alexDeleteRes = await app.request(`/api/planning/recurring-bills/${samSeriesId}`, {
        method: "DELETE",
        headers: signedInAlex.headers,
      });
      expect(alexDeleteRes.status).toBe(404);

      // 6. Reject candidate (create another candidate or reject manual)
      const rejectRes = await app.request(
        `/api/planning/recurring-bills/${manualSeries.id}/reject`,
        { method: "POST", headers: signedInAlex.headers },
      );
      expect(rejectRes.status).toBe(200);
      const rejectBody = (await rejectRes.json()) as { series: { status: string } };
      expect(rejectBody.series.status).toBe("rejected");

      // 7. Delete series via DELETE /api/planning/recurring-bills/:id
      const delRes = await app.request(`/api/planning/recurring-bills/${manualSeries.id}`, {
        method: "DELETE",
        headers: signedInAlex.headers,
      });
      expect(delRes.status).toBe(204);

      // Verify gone
      const delAgainRes = await app.request(`/api/planning/recurring-bills/${manualSeries.id}`, {
        method: "DELETE",
        headers: signedInAlex.headers,
      });
      expect(delAgainRes.status).toBe(404);
    });
  });

  describe("GET /api/planning/goals and /api/planning/goals/summary", () => {
    it("returns goals, stages, rules, and savings pool balances with privacy scoping", async () => {
      const db = openDb();
      addPerson(db);
      const samPersonId = "01J0000000000000000000000B";
      db.prepare(
        `INSERT INTO auth_user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at)
         VALUES ('user-b', 'Sam', 'sam@example.com', 0, 1, 'x', 'x')`,
      ).run();
      db.prepare(
        `INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
         VALUES ('pk-b', 'user-b', 'k', 'c-b', 0, 'singleDevice', 0)`,
      ).run();
      db.prepare(
        `INSERT INTO person (id, user_id, display_name, colour, created_at, updated_at)
         VALUES (?, 'user-b', 'Sam', '#10b981', 'x', 'x')`,
      ).run(samPersonId);

      const gateway: AuthGateway = {
        handler: async (request) => new Response(`auth:${new URL(request.url).pathname}`),
        getSession: async (headers) => {
          const cookie = headers.get("cookie");
          if (cookie === "session=user-a")
            return { session: { userId: "user-a", createdAt: new Date() }, setCookies: [] };
          if (cookie === "session=user-b")
            return { session: { userId: "user-b", createdAt: new Date() }, setCookies: [] };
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

      const d = deps(db, { kind: "live", gateway });
      const app = createApp(d);
      const sys: UseCaseContext = {
        viewer: systemViewer("cli:test"),
        clock: d.clock,
        newId: d.newId,
        uow: d.uow,
      };

      const alex = d.uow.read((r) => r.person.findByUserId("user-a"));
      const sam = d.uow.read((r) => r.person.findByUserId("user-b"));
      if (!alex || !sam) throw new Error("Expected seeded people");

      const signedInAlex = {
        headers: {
          Cookie: "session=user-a",
          Origin: ORIGIN,
        },
      };

      // Shared savings account
      const sharedSavingsId = createAccount(sys, {
        name: "Joint Saver",
        type: "savings",
        currency: "AUD",
        isPrivate: false,
        isSavings: true,
        owners: [
          { personId: alex.id, shareBp: 5000 },
          { personId: sam.id, shareBp: 5000 },
        ],
      });

      // Alex personal savings account
      const alexSavingsId = createAccount(sys, {
        name: "Alex Saver",
        type: "savings",
        currency: "AUD",
        isPrivate: true,
        isSavings: true,
        owners: [{ personId: alex.id, shareBp: 10000 }],
      });

      // Sam personal savings account
      const samSavingsId = createAccount(sys, {
        name: "Sam Saver",
        type: "savings",
        currency: "AUD",
        isPrivate: true,
        isSavings: true,
        owners: [{ personId: sam.id, shareBp: 10000 }],
      });

      // Add transactions to give balances:
      // Shared: 200,000 cents ($2,000)
      createTransaction(sys, {
        accountId: sharedSavingsId,
        postedOn: "2026-07-01",
        amountCents: 200000,
        description: "Deposit",
      });
      // Alex: 50,000 cents ($500)
      createTransaction(sys, {
        accountId: alexSavingsId,
        postedOn: "2026-07-01",
        amountCents: 50000,
        description: "Deposit",
      });
      // Sam: 75,000 cents ($750)
      createTransaction(sys, {
        accountId: samSavingsId,
        postedOn: "2026-07-01",
        amountCents: 75000,
        description: "Deposit",
      });

      // Create stage & goals in DB
      write(sys, (tx) => {
        tx.stages.insert({
          id: "stage-1" as Id<"AllocationStage">,
          personId: null,
          name: "Stage 1",
          sort: 0,
          exitGoalId: null,
          fallbackThresholdBp: 1000,
          completedSharePolicy: "rescale",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        tx.goals.insert({
          id: "goal-ef" as Id<"Goal">,
          personId: null,
          name: "Emergency Fund",
          targetCents: 1000000,
          targetDate: null,
          kind: "protected",
          priority: 0,
          isEmergencyFund: true,
          completedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        tx.goals.insert({
          id: "goal-guitar" as Id<"Goal">,
          personId: alex.id,
          name: "Alex Guitar",
          targetCents: 150000,
          targetDate: null,
          kind: "flexible",
          priority: 1,
          isEmergencyFund: false,
          completedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        tx.goals.insert({
          id: "goal-bike" as Id<"Goal">,
          personId: sam.id,
          name: "Sam Bike",
          targetCents: 200000,
          targetDate: null,
          kind: "flexible",
          priority: 2,
          isEmergencyFund: false,
          completedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        tx.goalRules.insert({
          id: "rule-1" as Id<"GoalRule">,
          stageId: "stage-1" as Id<"AllocationStage">,
          goalId: "goal-ef" as Id<"Goal">,
          shareBp: 10000,
          effectiveFrom: "2026-01-01",
          effectiveUntil: null,
          source: "rule",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
      });

      // 1. GET /api/planning/goals
      const goalsRes = await app.request("/api/planning/goals", signedInAlex);
      expect(goalsRes.status).toBe(200);
      const goalsBody = (await goalsRes.json()) as {
        pools: { pool: string; personId: string | null; totalCents: number }[];
        goals: { id: string; name: string }[];
      };
      // Alex sees shared pool ($2,000) and Alex personal pool ($500), but NOT Sam personal pool
      expect(goalsBody.pools).toHaveLength(2);
      expect(goalsBody.pools.find((p) => p.pool === "shared")?.totalCents).toBe(200000);
      expect(goalsBody.pools.find((p) => p.pool === alex.id)?.totalCents).toBe(50000);
      expect(goalsBody.pools.some((p) => p.pool === sam.id)).toBe(false);

      // Alex sees shared goal and Alex personal goal, but NOT Sam personal goal
      expect(goalsBody.goals.map((g) => g.name)).toEqual(
        expect.arrayContaining(["Emergency Fund", "Alex Guitar"]),
      );
      expect(goalsBody.goals.some((g) => g.name === "Sam Bike")).toBe(false);

      // 2. GET /api/planning/goals/summary
      const summaryRes = await app.request("/api/planning/goals/summary", signedInAlex);
      expect(summaryRes.status).toBe(200);
      const summaryBody = (await summaryRes.json()) as {
        activeStage: { name: string } | null;
        stages: { name: string }[];
        rules: { shareBp: number }[];
        pools: { pools: { totalCents: number }[] };
        goals: { name: string }[];
      };
      expect(summaryBody.activeStage?.name).toBe("Stage 1");
      expect(summaryBody.stages).toHaveLength(1);
      expect(summaryBody.rules).toHaveLength(1);
      expect(summaryBody.rules[0]?.shareBp).toBe(10000);
      expect(summaryBody.goals.some((g) => g.name === "Sam Bike")).toBe(false);
    });
  });

  describe("Planning Goals & Stages write endpoints (/api/planning/goals/*, /api/planning/stages/*)", () => {
    function setupGoalsEnv(authn?: Authn) {
      const db = openDb();
      addPerson(db);
      const d = deps(db, authn);
      const sys: UseCaseContext = {
        viewer: systemViewer("cli:test"),
        clock: d.clock,
        newId: d.newId,
        uow: d.uow,
      };
      const app = createApp(d);
      return { db, d, sys, app };
    }
    const alex = { headers: { Cookie: SESSION_COOKIE, Origin: ORIGIN } };
    const jsonHeaders = { ...alex.headers, "Content-Type": "application/json" };

    it("supports goal create, list, update and delete", async () => {
      const { app } = setupGoalsEnv();

      const createRes = await app.request("/api/planning/goals", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Holiday", targetCents: 500000, pool: "shared" }),
      });
      expect(createRes.status).toBe(201);
      const { goal } = (await createRes.json()) as {
        goal: { id: string; name: string; kind: string; personId: string | null };
      };
      expect(goal.name).toBe("Holiday");
      expect(goal.kind).toBe("flexible");
      expect(goal.personId).toBeNull();

      const listRes = await app.request("/api/planning/goals", alex);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        goals: { id: string; currentBalance: number; projection: unknown }[];
      };
      const listed = listBody.goals.find((g) => g.id === goal.id);
      expect(listed?.currentBalance).toBe(0);
      expect(listed?.projection).toBeNull();

      const patchRes = await app.request(`/api/planning/goals/${goal.id}`, {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Holiday Fund" }),
      });
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as { goal: { name: string } };
      expect(patchBody.goal.name).toBe("Holiday Fund");

      const delRes = await app.request(`/api/planning/goals/${goal.id}`, {
        method: "DELETE",
        headers: alex.headers,
      });
      expect(delRes.status).toBe(204);

      const afterRes = await app.request("/api/planning/goals", alex);
      const afterBody = (await afterRes.json()) as { goals: { id: string }[] };
      expect(afterBody.goals.some((g) => g.id === goal.id)).toBe(false);
    });

    it("refuses a second emergency fund in the same pool with 409", async () => {
      const { app } = setupGoalsEnv();
      const first = await app.request("/api/planning/goals", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          name: "EF",
          targetCents: 1000000,
          kind: "protected",
          isEmergencyFund: true,
          pool: "shared",
        }),
      });
      expect(first.status).toBe(201);

      const second = await app.request("/api/planning/goals", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          name: "EF two",
          targetCents: 2000000,
          kind: "protected",
          isEmergencyFund: true,
          pool: "shared",
        }),
      });
      expect(second.status).toBe(409);
      const body = (await second.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("Conflict");
      expect(body.error.message).toBe("Pool already has an emergency fund");
    });

    it("supports stage CRUD and wholesale rule replacement", async () => {
      const { app } = setupGoalsEnv();

      const stageOne = await app.request("/api/planning/stages", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Debt first", pool: "shared" }),
      });
      expect(stageOne.status).toBe(201);
      const { stage: s1 } = (await stageOne.json()) as {
        stage: { id: string; sort: number; fallbackThresholdBp: number };
      };
      expect(s1.sort).toBe(0);
      expect(s1.fallbackThresholdBp).toBe(8000);

      const stageTwo = await app.request("/api/planning/stages", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Then travel", pool: "shared" }),
      });
      const { stage: s2 } = (await stageTwo.json()) as { stage: { id: string; sort: number } };
      expect(s2.sort).toBe(1);

      const patchRes = await app.request(`/api/planning/stages/${s1.id}`, {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Pay off debt", fallbackThresholdBp: 9000 }),
      });
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as {
        stage: { name: string; fallbackThresholdBp: number };
      };
      expect(patchBody.stage.name).toBe("Pay off debt");
      expect(patchBody.stage.fallbackThresholdBp).toBe(9000);

      const goals = await Promise.all(
        ["Guitar", "Bike"].map(async (name) => {
          const res = await app.request("/api/planning/goals", {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ name, targetCents: 200000, pool: "shared" }),
          });
          return ((await res.json()) as { goal: { id: string } }).goal;
        }),
      );

      const rulesRes = await app.request(`/api/planning/stages/${s1.id}/rules`, {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({
          rules: [
            { goalId: goals[0]?.id, shareBp: 4000 },
            { goalId: goals[1]?.id, shareBp: 5000 },
          ],
        }),
      });
      expect(rulesRes.status).toBe(200);
      const rulesBody = (await rulesRes.json()) as {
        rules: { shareBp: number; source: string; effectiveFrom: string; stageId: string }[];
      };
      expect(rulesBody.rules).toHaveLength(2);
      expect(rulesBody.rules.every((r) => r.source === "rule")).toBe(true);
      expect(rulesBody.rules.every((r) => r.stageId === s1.id)).toBe(true);
      expect(rulesBody.rules[0]?.effectiveFrom).toBe("2026-09-27");

      const overRes = await app.request(`/api/planning/stages/${s1.id}/rules`, {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({
          rules: [
            { goalId: goals[0]?.id, shareBp: 6000 },
            { goalId: goals[1]?.id, shareBp: 6000 },
          ],
        }),
      });
      expect(overRes.status).toBe(400);
      const overBody = (await overRes.json()) as { error: { message: string } };
      expect(overBody.error.message).toContain("at most 100%");

      const delRes = await app.request(`/api/planning/stages/${s1.id}`, {
        method: "DELETE",
        headers: alex.headers,
      });
      expect(delRes.status).toBe(204);
      const listRes = await app.request("/api/planning/stages", alex);
      const listBody = (await listRes.json()) as { stages: { id: string }[] };
      expect(listBody.stages.map((s) => s.id)).toEqual([s2.id]);
      // The remaining stage keeps its own rules; s1's rules are gone with it.
      const summary = (await (await app.request("/api/planning/goals/summary", alex)).json()) as {
        rules: { stageId: string }[];
      };
      expect(summary.rules.every((r) => r.stageId !== s1.id)).toBe(true);
    });

    it("blocks deleting a goal that a stage ends with, naming the stage", async () => {
      const { app } = setupGoalsEnv();
      const goal = (
        (await (
          await app.request("/api/planning/goals", {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ name: "EF", targetCents: 1000000, pool: "shared" }),
          })
        ).json()) as { goal: { id: string } }
      ).goal;
      await app.request("/api/planning/stages", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Rebuild", exitGoalId: goal.id, pool: "shared" }),
      });

      const delRes = await app.request(`/api/planning/goals/${goal.id}`, {
        method: "DELETE",
        headers: alex.headers,
      });
      expect(delRes.status).toBe(409);
      const body = (await delRes.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("Conflict");
      expect(body.error.message).toBe('Stage "Rebuild" still ends with this goal');
    });

    it("blocks deleting a goal that already has savings history", async () => {
      const { app, sys } = setupGoalsEnv();
      const goal = (
        (await (
          await app.request("/api/planning/goals", {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ name: "Oldie", targetCents: 100000, pool: "shared" }),
          })
        ).json()) as { goal: { id: string } }
      ).goal;
      write(sys, (tx) => {
        tx.goalAllocations.insertMany([
          {
            id: "alloc-1" as Id<"GoalAllocation">,
            goalId: goal.id as Id<"Goal">,
            periodStart: "2026-09-01",
            allocatedCents: 5000,
            createdAt: "2026-09-01T00:00:00.000Z",
          },
        ]);
      });

      const delRes = await app.request(`/api/planning/goals/${goal.id}`, {
        method: "DELETE",
        headers: alex.headers,
      });
      expect(delRes.status).toBe(409);
      const body = (await delRes.json()) as { error: { message: string } };
      expect(body.error.message).toBe("Goal already has savings history");
    });

    it("is read-only in demo mode", async () => {
      const { app } = setupGoalsEnv({ kind: "demo" });
      const res = await app.request("/api/planning/goals", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Nope", targetCents: 100000 }),
      });
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { message: string } };
      expect(body.error.message).toBe("Demo mode is read-only");
    });

    it("keeps another person's pool invisible", async () => {
      const { app, sys } = setupGoalsEnv();
      const samId = createPerson(sys, { displayName: "Sam", colour: "#10b981" });

      // Alex cannot create into Sam's personal pool.
      const createRes = await app.request("/api/planning/goals", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Sneaky", targetCents: 100000, pool: samId }),
      });
      expect(createRes.status).toBe(404);

      // Sam's goal answers NotFound for Alex on PATCH and DELETE.
      const samGoal = (
        (await (
          await app.request("/api/planning/goals", {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ name: "Placeholder", targetCents: 100000 }),
          })
        ).json()) as { goal: { id: string } }
      ).goal;
      write(sys, (tx) => {
        const row = tx.goals.findById(systemViewer("cli:test"), samGoal.id as Id<"Goal">);
        if (row) {
          tx.goals.update({ ...row, personId: samId });
        }
      });
      const patchRes = await app.request(`/api/planning/goals/${samGoal.id}`, {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Hijacked" }),
      });
      expect(patchRes.status).toBe(404);
      const delRes = await app.request(`/api/planning/goals/${samGoal.id}`, {
        method: "DELETE",
        headers: alex.headers,
      });
      expect(delRes.status).toBe(404);
    });

    describe("Planning Drawdown endpoints (/api/planning/drawdowns/*)", () => {
      it("proposes, executes, lists, and undoes a drawdown via HTTP", async () => {
        const { app, d } = setupGoalsEnv();

        // 1. Create emergency fund and flexible goals
        const efRes = await app.request("/api/planning/goals", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            name: "Emergency Fund",
            targetCents: 500_000,
            isEmergencyFund: true,
            pool: "shared",
          }),
        });
        expect(efRes.status).toBe(201);
        const efGoal = ((await efRes.json()) as any).goal;

        const flexRes = await app.request("/api/planning/goals", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            name: "Holiday",
            targetCents: 300_000,
            kind: "flexible",
            pool: "shared",
          }),
        });
        expect(flexRes.status).toBe(201);
        const flexGoal = ((await flexRes.json()) as any).goal;

        // Seed allocations
        d.uow.transaction((tx) => {
          tx.goalAllocations.insertMany([
            {
              id: d.newId<"GoalAllocation">(),
              goalId: efGoal.id,
              periodStart: "2026-01-01",
              allocatedCents: 200_000,
              createdAt: "2026-01-01T00:00:00Z",
            },
            {
              id: d.newId<"GoalAllocation">(),
              goalId: flexGoal.id,
              periodStart: "2026-01-01",
              allocatedCents: 100_000,
              createdAt: "2026-01-01T00:00:00Z",
            },
          ]);
        });

        // 2. Propose drawdown
        const propRes = await app.request("/api/planning/drawdowns/propose", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            pool: "shared",
            reason: "large_purchase",
            amountCents: 250_000,
          }),
        });
        expect(propRes.status).toBe(200);
        const proposal = (await propRes.json()) as any;
        expect(proposal.coveredCents).toBe(250_000);
        expect(proposal.remainingCents).toBe(0);
        expect(
          proposal.proposals.find((p: any) => p.goalId === efGoal.id)?.proposedAmountCents,
        ).toBe(200_000);
        expect(
          proposal.proposals.find((p: any) => p.goalId === flexGoal.id)?.proposedAmountCents,
        ).toBe(50_000);

        // 3. Execute drawdown
        const execRes = await app.request("/api/planning/drawdowns", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            pool: "shared",
            reason: "large_purchase",
            label: "Sofa Purchase",
            amountCents: 250_000,
            adjustments: [
              { goalId: efGoal.id, amountCents: 200_000 },
              { goalId: flexGoal.id, amountCents: 50_000 },
            ],
          }),
        });
        expect(execRes.status).toBe(201);
        const execution = (await execRes.json()) as any;
        expect(execution.drawdown.id).toBeDefined();

        // Check goals list reflects debits
        const listGoalsRes = await app.request("/api/planning/goals", alex);
        const listGoalsBody = (await listGoalsRes.json()) as any;
        expect(listGoalsBody.goals.find((g: any) => g.id === efGoal.id)?.currentBalance).toBe(0);
        expect(listGoalsBody.goals.find((g: any) => g.id === flexGoal.id)?.currentBalance).toBe(
          50_000,
        );

        // 4. List drawdowns
        const listDdRes = await app.request("/api/planning/drawdowns?pool=shared", alex);
        expect(listDdRes.status).toBe(200);
        const listDdBody = (await listDdRes.json()) as any;
        expect(listDdBody.drawdowns).toHaveLength(1);
        expect(listDdBody.drawdowns[0].id).toBe(execution.drawdown.id);
        expect(listDdBody.drawdowns[0].adjustments).toHaveLength(2);

        // 5. Undo drawdown
        const undoRes = await app.request(`/api/planning/drawdowns/${execution.drawdown.id}/undo`, {
          method: "POST",
          headers: alex.headers,
        });
        expect(undoRes.status).toBe(200);
        const undoBody = (await undoRes.json()) as any;
        expect(undoBody.drawdown.undoneAt).not.toBeNull();

        // Check goals restored
        const restoredRes = await app.request("/api/planning/goals", alex);
        const restoredBody = (await restoredRes.json()) as any;
        expect(restoredBody.goals.find((g: any) => g.id === efGoal.id)?.currentBalance).toBe(
          200_000,
        );
        expect(restoredBody.goals.find((g: any) => g.id === flexGoal.id)?.currentBalance).toBe(
          100_000,
        );

        // Undo again answers 400
        const redoUndoRes = await app.request(
          `/api/planning/drawdowns/${execution.drawdown.id}/undo`,
          {
            method: "POST",
            headers: alex.headers,
          },
        );
        expect(redoUndoRes.status).toBe(400);

        // 6. Buffer divert override (D8)
        // First create a stage in shared pool so buffer divert has an active stage
        const stageRes = await app.request("/api/planning/stages", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            name: "Stage 1",
            sort: 1,
            pool: "shared",
          }),
        });
        expect(stageRes.status).toBe(201);

        const divertRes = await app.request("/api/planning/buffer-divert", {
          method: "POST",
          headers: { ...alex.headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            pool: "shared",
            shareBp: 0,
            effectiveUntil: "2027-01-15",
          }),
        });
        expect(divertRes.status).toBe(200);
        const divertBody = (await divertRes.json()) as any;
        expect(divertBody.rule.source).toBe("shortfall_override");
        expect(divertBody.effectiveUntil).toBe("2027-01-15");

        // Clear buffer divert
        const clearDivertRes = await app.request("/api/planning/buffer-divert/undo", {
          method: "POST",
          headers: { ...alex.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ pool: "shared" }),
        });
        expect(clearDivertRes.status).toBe(200);
        const clearDivertBody = (await clearDivertRes.json()) as any;
        expect(clearDivertBody.cleared).toBe(true);
      });
    });
  });
});
