// `pangolin reset-data` (admin maintenance): wipes financial rows, optionally identities too,
// on a stopped stack under the data-directory lock. The seed inserts one row into every table
// the wipe touches — with no cascades outside auth, a misordered DELETE would hit a foreign
// key and roll the whole transaction back, so a green run proves the child-first order.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Db, loadMigrations, migrate, openDatabase, packageMigrationsDir } from "@pangolin/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Config,
  DEFAULT_BACKUP_CONFIG,
  DEFAULT_JOBS_CONFIG,
  DEFAULT_LOGOS_CONFIG,
  defaultAuthConfig,
} from "../config.ts";
import { acquireDataDirLock } from "./lock.ts";
import {
  collectCounts,
  FINANCIAL_TABLES,
  type ResetDataResult,
  type ResetScope,
  resetDataStopped,
  USER_TABLES,
} from "./reset-data.ts";
import { SETUP_LINK_FILE } from "./setup-link.ts";

let dir: string;
let dataDir: string;
let config: Config;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-reset-"));
  dataDir = join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  config = {
    dataDir,
    port: 0,
    demo: false,
    jobs: DEFAULT_JOBS_CONFIG,
    auth: defaultAuthConfig(dataDir),
    trustedProxies: [],
    adminSocket: null,
    version: "test",
    backup: DEFAULT_BACKUP_CONFIG,
    logos: DEFAULT_LOGOS_CONFIG,
  };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Opens (creating if needed) and fully migrates the data directory's database. */
function openMigrated(): Db {
  const db = openDatabase(join(dataDir, "pangolin.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
  return db;
}

/**
 * One row in every table a wipe covers, satisfying the NOT NULL and CHECK constraints, with
 * the cross-references that make the delete order matter (goal_drawdown→transaction,
 * split→property, import_handoff→attachment, transaction→payee/transfer_group/person, …).
 */
function seedEverything(db: Db): void {
  db.exec(`
    INSERT INTO person (id, display_name, colour, created_at, updated_at)
    VALUES ('P1', 'Riley', '#112233', 't', 't'), ('P2', 'Jordan', '#445566', 't', 't');
    INSERT INTO auth_user (id, name, email, email_verified, created_at, updated_at)
    VALUES ('U1', 'Riley', 'riley@example.test', 0, 't', 't');
    INSERT INTO auth_account (id, user_id, account_id, provider_id, created_at, updated_at)
    VALUES ('AA1', 'U1', 'acc1', 'credential', 't', 't');
    INSERT INTO auth_session (id, user_id, token, expires_at, created_at, updated_at)
    VALUES ('AS1', 'U1', 'tok', '2099-01-01T00:00:00.000Z', 't', 't');
    INSERT INTO auth_two_factor (id, user_id, secret, backup_codes) VALUES ('TF1', 'U1', 's', '[]');
    INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
    VALUES ('PK1', 'U1', 'pk', 'cred1', 0, 'single', 0);
    INSERT INTO auth_verification (id, identifier, value, expires_at, created_at, updated_at)
    VALUES ('AV1', 'riley@example.test', 'v', '2099-01-01T00:00:00.000Z', 't', 't');
    INSERT INTO setup_link (id, token_hash, issued_by, created_at, expires_at)
    VALUES ('SL1', 'hash', 'cli', 't', '2099-01-01T00:00:00.000Z');
    INSERT INTO recovery_code (id, person_id, code_hash, created_at) VALUES ('RC1', 'P1', 'h', 't');
    INSERT INTO re_enrolment_link (id, person_id, issued_by, token_hash, created_at, expires_at)
    VALUES ('RE1', 'P1', 'cli:reset-user', 'h', 't', '2099-01-01T00:00:00.000Z');
    INSERT INTO login_attempt (id, email, at, ok) VALUES (1, 'riley@example.test', 't', 1);
    INSERT INTO person_preference (person_id, created_at, updated_at) VALUES ('P1', 't', 't');
    UPDATE household_settings SET household_pay_anchor_person_id = 'P1';
    INSERT INTO category_group (id, name, kind, sort, created_at, updated_at)
    VALUES ('CG1', 'Living', 'expense', 1, 't', 't');
    INSERT INTO category (id, group_id, name, is_fixed_cost, created_at, updated_at)
    VALUES ('C1', 'CG1', 'Groceries', 0, 't', 't');
    INSERT INTO institution (id, name, kind, created_at, updated_at)
    VALUES ('I1', 'Test Bank', 'bank', 't', 't');
    INSERT INTO account (id, name, type, currency, is_private, institution_id, created_at, updated_at)
    VALUES ('A1', 'Everyday', 'transaction', 'AUD', 0, 'I1', 't', 't');
    INSERT INTO account_owner (account_id, person_id, share_bp, created_at, updated_at)
    VALUES ('A1', 'P1', 10000, 't', 't');
    INSERT INTO transfer_group (id, matched_by, created_at, updated_at) VALUES ('TG1', 'auto', 't', 't');
    INSERT INTO payee (id, name, created_at, updated_at) VALUES ('PAY1', 'Woolworths', 't', 't');
    INSERT INTO activity (id, name, scope_person_id, origin_account_id, created_at, updated_at)
    VALUES ('ACT1', 'Household', 'P1', 'A1', 't', 't');
    INSERT INTO tag (id, name, scope_person_id, origin_account_id, created_at, updated_at)
    VALUES ('TAG1', 'weekly', 'P1', 'A1', 't', 't');
    INSERT INTO property (id, name, kind, value_account_id, created_at, updated_at)
    VALUES ('PROP1', 'Home', 'home', 'A1', 't', 't');
    INSERT INTO "transaction" (id, account_id, posted_on, amount_cents, description_raw, payee_id,
      status, fingerprint, fingerprint_version, performed_by, transfer_group_id, created_at, updated_at)
    VALUES ('T1', 'A1', '2026-12-01', -5000, 'WOOLWORTHS', 'PAY1', 'posted', 'fp', 1, 'P1', 'TG1', 't', 't');
    INSERT INTO split (id, transaction_id, amount_cents, activity_id, beneficiary, property_id,
      created_at, updated_at)
    VALUES ('S1', 'T1', -5000, 'ACT1', 'shared', 'PROP1', 't', 't');
    INSERT INTO split_tag (split_id, tag_id, created_at, updated_at) VALUES ('S1', 'TAG1', 't', 't');
    INSERT INTO payee_alias (id, pattern, match_kind, payee_id, scope_person_id, origin_account_id,
      created_at, updated_at)
    VALUES ('AL1', 'Woolworths', 'contains', 'PAY1', 'P1', 'A1', 't', 't');
    INSERT INTO suggestion (id, account_id, transaction_id, split_id, source, field, suggested_value,
      created_at)
    VALUES ('SG1', 'A1', 'T1', 'S1', 'llm', 'category_id', 'C?', 't');
    INSERT INTO attachment (id, name, mime, bytes, created_at)
    VALUES ('ATT1', 'abc123', 'text/csv', 10, 't');
    INSERT INTO import_batch (id, account_id, source, file_sha256, status, imported_by_person_id,
      attachment_id, created_at, updated_at)
    VALUES ('IB1', 'A1', 'commbank_csv', 'sha', 'committed', 'P1', 'ATT1', 't', 't');
    INSERT INTO import_row (id, batch_id, row_number, raw_line, status, created_at, updated_at)
    VALUES ('IR1', 'IB1', 1, 'line', 'committed', 't', 't');
    INSERT INTO import_handoff (id, attachment_id, sender_id, recipient_id, filename, format,
      status, created_at, updated_at)
    VALUES ('IH1', 'ATT1', 'P1', 'P2', 'x.csv', 'commbank_csv', 'pending', 't', 't');
    INSERT INTO balance_snapshot (id, account_id, as_of, balance_cents, source, import_batch_id,
      created_at, updated_at)
    VALUES ('BS1', 'A1', '2026-12-01', 10000, 'statement', 'IB1', 't', 't');
    INSERT INTO budget (id, person_id, category_id, cadence, limit_cents, created_at, updated_at)
    VALUES ('B1', 'P1', 'C1', 'fortnight', 10000, 't', 't');
    INSERT INTO pay_anchor (id, person_id, account_id, cadence, anchor_date, created_at, updated_at)
    VALUES ('PRA1', 'P1', 'A1', 'fortnightly', '2026-07-03', 't', 't');
    INSERT INTO recurring_series (id, account_id, payee_id, direction, cadence, expected_cents,
      next_due_on, status, created_at, updated_at)
    VALUES ('RS1', 'A1', 'PAY1', 'bill', 'monthly', 9000, '2027-01-01', 'confirmed', 't', 't');
    INSERT INTO allocation_stage (id, name, sort, created_at, updated_at)
    VALUES ('ST1', 'Now', 1, 't', 't');
    INSERT INTO goal (id, person_id, name, target_cents, created_at, updated_at)
    VALUES ('G1', 'P1', 'House deposit', 10000000, 't', 't');
    INSERT INTO goal_allocation (id, goal_id, period_start, allocated_cents, created_at)
    VALUES ('GA1', 'G1', '2026-12-01', 50000, 't');
    INSERT INTO goal_drawdown (id, person_id, reason, label, amount_cents, transaction_id,
      created_by, created_at)
    VALUES ('GD1', 'P1', 'large_purchase', 'Desk', 12000, 'T1', 'P1', 't');
    INSERT INTO goal_adjustment (id, drawdown_id, goal_id, amount_cents)
    VALUES ('GADJ1', 'GD1', 'G1', 12000);
    INSERT INTO goal_rule (id, goal_id, stage_id, share_bp, effective_from, created_at, updated_at)
    VALUES ('GR1', 'G1', 'ST1', 10000, '2026-01-01', 't', 't');
    INSERT INTO planning_setting (id, person_id, created_at, updated_at) VALUES ('PS1', 'P1', 't', 't');
    INSERT INTO forecast_assumption (person_id, created_at, updated_at) VALUES ('P1', 't', 't');
    INSERT INTO forecast_assumption_mortgage (person_id, account_id, count_offset)
    VALUES ('P1', 'A1', 0);
    INSERT INTO home_plan (id, name, created_by, inputs_json, scenarios_json, headline_json,
      created_at, updated_at)
    VALUES ('HP1', 'First home', 'P1', '{}', '{}', '{}', 't', 't');
    INSERT INTO loan_terms (account_id, lender, loan_type, borrowed_cents, start_on, term_months,
      repayment_cents, repayment_cadence, created_at, updated_at)
    VALUES ('A1', 'Macquarie', 'principal_and_interest', 50000000, '2026-01-01', 360, 268412, 'monthly', 't', 't');
    INSERT INTO loan_rate_change (id, account_id, effective_from, rate, created_at, updated_at)
    VALUES ('LRC1', 'A1', '2026-01-01', 6.09, 't', 't');
    INSERT INTO loan_interest_entry (id, account_id, period_start, period_end, interest_cents,
      source, created_at, updated_at)
    VALUES ('LIE1', 'A1', '2026-11-01', '2026-11-30', 250000, 'user', 't', 't');
    INSERT INTO review_item (id, kind, account_id, entity_ref, dedupe_key, created_at)
    VALUES ('RI1', 'system.categorised', 'A1', 'transaction:T1', 'k1', 't');
    INSERT INTO rule (id, name, priority, conditions, actions, origin, scope_person_id,
      origin_account_id, created_at, updated_at)
    VALUES ('R1', 'Woolies', 1, '[]', '[]', 'user', 'P1', 'A1', 't', 't');
    INSERT INTO job (id, kind, lane, payload, dedupe_key, status, attempts, max_attempts, run_at,
      last_error, finished_at, created_at, updated_at)
    VALUES
      ('JP1', 'budget-evaluation', 'local', '{}', NULL, 'pending', 0, 3, '2099-01-01T00:00:00.000Z', NULL, NULL, 't', 't'),
      ('JD1', 'budget-evaluation', 'local', '{}', NULL, 'done', 1, 3, '2026-12-01T00:00:00.000Z', NULL, '2026-12-01T00:00:01.000Z', 't', 't');
  `);
  mkdirSync(join(dataDir, "attachments"), { recursive: true });
  writeFileSync(join(dataDir, "attachments", "abc123"), "encrypted blob");
  writeFileSync(join(dataDir, SETUP_LINK_FILE), "https://example.test/setup/token\n", {
    mode: 0o600,
  });
}

function count(db: Db, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;
}

function rows(db: Db, sql: string): unknown[] {
  return db.prepare(sql).all();
}

async function reset(
  scope: ResetScope,
  opts: { yes?: boolean; answer?: string },
): Promise<{
  result: ResetDataResult;
  out: string[];
}> {
  const out: string[] = [];
  const result = await resetDataStopped({
    config,
    migrationsDir: packageMigrationsDir,
    scope,
    yes: opts.yes ?? false,
    ask: async () => opts.answer,
    out: (text) => out.push(text),
  });
  return { result, out };
}

describe("resetDataStopped: financial scope", () => {
  it("wipes every financial row and keeps people, logins, settings and audit", async () => {
    const db = openMigrated();
    seedEverything(db);
    db.close();

    const { result, out } = await reset("financial", { yes: true });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.deleted?.transaction).toBe(1);
    expect(result.deleted?.account).toBe(1);
    expect(result.jobsCancelled).toBe(1);
    expect(out.join("\n")).toContain("1 transaction");

    const after = openMigrated();
    for (const table of FINANCIAL_TABLES) expect(count(after, table), table).toBe(0);
    // People, sign-ins and settings survive; the household anchor still names P1.
    expect(count(after, "person")).toBe(2);
    expect(count(after, "auth_user")).toBe(1);
    expect(count(after, "auth_session")).toBe(1);
    expect(count(after, "setup_link")).toBe(1);
    expect(count(after, "person_preference")).toBe(1);
    expect(count(after, "category")).toBe(1); // categories are configuration, not money
    expect(count(after, "category_group")).toBe(1);
    expect(
      (
        after
          .prepare("SELECT household_pay_anchor_person_id AS p FROM household_settings")
          .get() as { p: string | null }
      ).p,
    ).toBe("P1");
    // The pending job is dead with the reason stamped; the done job stands.
    const jobs = after.prepare("SELECT id, status, last_error FROM job ORDER BY id").all() as {
      id: string;
      status: string;
      last_error: string | null;
    }[];
    expect(jobs).toEqual([
      { id: "JD1", status: "done", last_error: null },
      { id: "JP1", status: "dead", last_error: "reset-data" },
    ]);
    // The audit log outlives the wipe and records exactly what was removed.
    const audits = rows(
      after,
      "SELECT actor, action, before, after FROM audit_log WHERE action = 'reset-data'",
    ) as { actor: string; action: string; before: string; after: string }[];
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actor).toBe("cli:reset-data");
    expect(JSON.parse(audits[0]?.before ?? "{}").transaction).toBe(1);
    expect(JSON.parse(audits[0]?.after ?? "{}").scope).toBe("financial");
    after.close();
    // The stored attachment files go with the financial rows; the setup link file stays.
    expect(existsSync(join(dataDir, "attachments", "abc123"))).toBe(false);
    expect(existsSync(join(dataDir, SETUP_LINK_FILE))).toBe(true);
  });

  it("cancels only live jobs", async () => {
    const db = openMigrated();
    seedEverything(db);
    db.close();
    const { result } = await reset("financial", { yes: true });
    expect(result.jobsCancelled).toBe(1);
    const after = openMigrated();
    expect(count(after, "job")).toBe(2); // cancelled means dead, the row stays for the record
    after.close();
  });

  it("refuses without the typed RESET and deletes nothing", async () => {
    const db = openMigrated();
    seedEverything(db);
    db.close();
    const { result } = await reset("financial", { answer: "no" });
    expect(result).toMatchObject({ ok: false, failed: "refused" });
    const after = openMigrated();
    expect(count(after, "transaction")).toBe(1);
    expect(count(after, "account")).toBe(1);
    after.close();
  });

  it("a typed RESET (not --yes) runs the same wipe", async () => {
    const db = openMigrated();
    seedEverything(db);
    db.close();
    const { result } = await reset("financial", { answer: " RESET " });
    expect(result.ok).toBe(true);
    const after = openMigrated();
    expect(count(after, "transaction")).toBe(0);
    after.close();
  });
});

describe("resetDataStopped: --users scope", () => {
  it("also wipes people and sign-ins, NULLs the household anchor and clears the link file", async () => {
    const db = openMigrated();
    seedEverything(db);
    db.close();

    const { result } = await reset("everything", { yes: true });
    expect(result.ok, JSON.stringify(result)).toBe(true);

    const after = openMigrated();
    for (const table of [...FINANCIAL_TABLES, ...USER_TABLES]) {
      expect(count(after, table), table).toBe(0);
    }
    // Settings, categories and the singleton row survive; the named anchor is gone.
    const settings = after
      .prepare("SELECT household_pay_anchor_person_id AS p FROM household_settings")
      .get() as { p: string | null };
    expect(settings.p).toBeNull();
    expect(count(after, "audit_log")).toBeGreaterThan(0);
    after.close();
    expect(existsSync(join(dataDir, SETUP_LINK_FILE))).toBe(false);
  });

  it("--financial alongside --users still wipes both (financial cannot outlive its owners)", async () => {
    const db = openMigrated();
    seedEverything(db);
    db.close();
    const { result } = await reset("everything", { yes: true });
    expect(result.ok).toBe(true);
    const after = openMigrated();
    expect(count(after, "person")).toBe(0);
    expect(count(after, "account")).toBe(0);
    after.close();
  });
});

describe("resetDataStopped: refuses to open the database wrongly", () => {
  it("says so when there is no database", async () => {
    const { result } = await reset("financial", { yes: true });
    expect(result).toMatchObject({ ok: false, failed: "no-database" });
  });

  it("refuses while another process holds the data directory", async () => {
    const db = openMigrated();
    seedEverything(db);
    db.close();
    const lock = acquireDataDirLock(dataDir);
    try {
      const { result } = await reset("financial", { yes: true });
      expect(result).toMatchObject({ ok: false, failed: "lock" });
      expect(result.message).toContain("stop the stack");
    } finally {
      lock.release();
    }
    const after = openMigrated();
    expect(count(after, "transaction")).toBe(1);
    after.close();
  });

  it("refuses a database this build has not migrated", async () => {
    const db = openMigrated();
    seedEverything(db);
    // Rewind the tracking table by one, as if an older server had written this database.
    db.prepare(
      "DELETE FROM schema_migration WHERE version = (SELECT max(version) FROM schema_migration)",
    ).run();
    db.close();
    const { result } = await reset("financial", { yes: true });
    expect(result).toMatchObject({ ok: false, failed: "schema" });
    expect(result.message).toContain("schema");
    const after = openDatabase(join(dataDir, "pangolin.sqlite"));
    expect(count(after, "transaction")).toBe(1);
    after.close();
  });

  it("collectCounts only names non-empty tables", () => {
    const db = openMigrated();
    seedEverything(db);
    const counts = collectCounts(db, "financial");
    expect(counts.transaction).toBe(1);
    expect(counts.split_tag).toBe(1);
    expect(counts.person).toBeUndefined(); // not a financial table
    db.close();
  });
});
