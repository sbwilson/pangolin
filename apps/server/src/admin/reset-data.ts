// `pangolin reset-data`: wipe the household's financial data (and optionally its people and
// sign-ins) from a stopped stack, under the data-directory lock — the same posture as `restore`
// (AD-16). Destructive maintenance never sits behind an HTTP route or the admin socket, so this
// command refuses while the lock is held instead of going through the server.
//
// What survives is configuration, never money: `fy_config`, `household_settings`, categories,
// tax categories, LLM providers, backup bookkeeping, the recovery-bundle confirmation, and the
// audit log (its rows have no foreign keys, so they outlive what they describe, audit-log.ts).
// The wipe deletes rows in child-first order for the FK graph (no cascades exist outside auth),
// inside one transaction; an ordering mistake aborts with nothing deleted.
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { newId, systemClock, type UseCaseContext, write } from "@pangolin/app";
import { systemViewer } from "@pangolin/app/system-viewer";
import {
  createUnitOfWork,
  type Db,
  loadMigrations,
  openDatabase,
  schemaVersion,
} from "@pangolin/db";
import type { Config } from "../config.ts";
import { acquireDataDirLock, type DataDirLock, DataDirLocked } from "./lock.ts";
import { SETUP_LINK_FILE } from "./setup-link.ts";

/** What a `--users` wipe removes on top of the financial rows. */
export type ResetScope = "financial" | "everything";

/**
 * Ledger, imports and planning tables in child-first order: every table appears before any
 * table it has a foreign key to (the final FK graph, `PRAGMA foreign_key_list`, schema 38).
 * `transfer_group` follows `transaction` (which points at it); `attachment` follows
 * `import_batch`/`import_handoff` (which point at it).
 */
export const FINANCIAL_TABLES: readonly string[] = [
  "split_tag",
  "suggestion",
  "goal_adjustment",
  "goal_allocation",
  "goal_rule",
  "goal_drawdown",
  "allocation_stage",
  "goal",
  "planning_setting",
  "home_plan",
  "budget",
  "forecast_assumption_mortgage",
  "forecast_assumption",
  "pay_anchor",
  "review_item",
  "import_row",
  "import_handoff",
  "recurring_series",
  "loan_interest_entry",
  "loan_rate_change",
  "loan_terms",
  "balance_snapshot",
  "payee_alias",
  "tag",
  "rule",
  "split",
  // `split` points at `activity`, `property` and (via `transaction`) these three; parents last.
  "activity",
  "property",
  "transaction",
  "transfer_group",
  "payee",
  "import_batch",
  "attachment",
  "account_owner",
  "account",
  "institution",
];

/**
 * Identity tables, deleted after the financial ones (people are referenced by both). Deleting
 * an `auth_user` self-cleans its cascaded children (auth_account, auth_passkey, auth_session,
 * auth_two_factor). `household_settings.household_pay_anchor_person_id` is NULLed first — it is
 * configuration that outlives the person it names.
 */
export const USER_TABLES: readonly string[] = [
  "re_enrolment_link",
  "recovery_code",
  "person_preference",
  "setup_link",
  "auth_verification",
  "login_attempt",
  "auth_user",
  "person",
];

/** Per-table row counts of the tables a wipe touches, only where non-zero. */
export type ResetCounts = Record<string, number>;

export function collectCounts(db: Db, scope: ResetScope): ResetCounts {
  const tables = scope === "everything" ? [...FINANCIAL_TABLES, ...USER_TABLES] : FINANCIAL_TABLES;
  const counts: ResetCounts = {};
  for (const table of tables) {
    const row = db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number };
    if (row.n > 0) counts[table] = row.n;
  }
  return counts;
}

export interface ResetDataOutcome {
  deleted: ResetCounts;
  jobsCancelled: number;
}

/**
 * The wipe itself, on the single write path (AD-1): one transaction holding the child-first
 * deletes for `scope`, the live jobs (any kind, their payloads may name wiped rows) marked
 * dead, and the audit row naming what was deleted — stamped `cli:reset-data` by `write` from
 * the context's viewer. The deletes are raw because no repository port deletes whole tables.
 * Throws (nothing committed) on any FK slip.
 */
export function wipeData(db: Db, scope: ResetScope, ctx: UseCaseContext): ResetDataOutcome {
  const tables = scope === "everything" ? [...FINANCIAL_TABLES, ...USER_TABLES] : FINANCIAL_TABLES;
  const before = collectCounts(db, scope);
  return write(ctx, (_tx, audit) => {
    const now = ctx.clock.now().toString({ fractionalSecondDigits: 3 });
    if (scope === "everything") {
      db.prepare(
        "UPDATE household_settings SET household_pay_anchor_person_id = NULL, updated_at = ?",
      ).run(now);
    }
    const deleted: ResetCounts = {};
    for (const table of tables) {
      // `"transaction"` is a keyword; every name is quoted the same way.
      const { changes } = db.prepare(`DELETE FROM "${table}"`).run();
      if (changes > 0) deleted[table] = changes;
    }
    const jobsCancelled = db
      .prepare(
        `UPDATE job
         SET status = 'dead', lease_owner = NULL, lease_expires_at = NULL,
             last_error = 'reset-data', finished_at = ?, updated_at = ?
         WHERE status IN ('pending', 'running')`,
      )
      .run(now, now).changes;
    audit({
      entity: "household",
      entityId: "self",
      action: "reset-data",
      before,
      after: { scope, deleted, jobsCancelled },
    });
    return { deleted, jobsCancelled };
  });
}

/** Empties `<dataDir>/attachments`, keeping the directory; reports whether anything went. */
function clearAttachmentFiles(dataDir: string): boolean {
  const dir = join(dataDir, "attachments");
  if (!existsSync(dir)) return false;
  let removed = false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    unlinkSync(join(dir, entry.name));
    removed = true;
  }
  return removed;
}

export interface ResetDataResult {
  ok: boolean;
  /** Why it stopped: nothing was deleted unless `ok`. */
  failed?: "lock" | "schema" | "no-database" | "refused" | "not-interactive";
  message?: string;
  scope?: ResetScope;
  deleted?: ResetCounts;
  jobsCancelled?: number;
  attachmentsRemoved?: boolean;
  setupLinkFileRemoved?: boolean;
}

export interface ResetDataDeps {
  config: Config;
  migrationsDir: string;
  scope: ResetScope;
  /** Skip the typed confirmation (`--yes`). */
  yes: boolean;
  /** Asked when `yes` is false; answers `RESET` to go ahead, anything else to back out. */
  ask: (question: string) => Promise<string | undefined>;
  out: (text: string) => void;
}

/**
 * `reset-data` on a stopped stack. Refuses while the data directory is locked, on a database
 * this build has not fully migrated (either direction), and when there is no database at all.
 * With counts in hand it asks for a typed `RESET` (unless `yes`) while holding the lock, so the
 * database cannot change between seeing and deleting.
 */
export async function resetDataStopped(deps: ResetDataDeps): Promise<ResetDataResult> {
  const { config, scope, out } = deps;
  const dbPath = join(config.dataDir, "pangolin.sqlite");
  if (!existsSync(dbPath)) {
    return {
      ok: false,
      failed: "no-database",
      message: `there is no database at ${dbPath}: the server has never run here`,
    };
  }
  let lock: DataDirLock;
  try {
    lock = acquireDataDirLock(config.dataDir);
  } catch (error) {
    if (!(error instanceof DataDirLocked)) throw error;
    return {
      ok: false,
      failed: "lock",
      message: `Another process holds ${config.dataDir} (is the server running?): stop the stack first; sudo pangolin reset-data on the host does`,
    };
  }
  let db: Db | undefined;
  try {
    db = openDatabase(dbPath);
    const current = schemaVersion(db);
    const expected = loadMigrations(deps.migrationsDir).length;
    if (current < expected) {
      return {
        ok: false,
        failed: "schema",
        message: `the database is at schema ${current} and this build needs ${expected}: start the server once to migrate`,
      };
    }
    if (current > expected) {
      return {
        ok: false,
        failed: "schema",
        message: `the database is at schema ${current}, newer than this build (${expected}): use the newer release`,
      };
    }
    const counts = collectCounts(db, scope);
    const summary =
      Object.entries(counts)
        .map(([table, n]) => `${n} ${table.replace(/_/g, " ")}`)
        .join(", ") || "nothing";
    const scopeLine =
      scope === "everything"
        ? "Financial data and every person's sign-in (logins, passkeys, sessions, recovery codes) will be deleted; settings and categories stay. After the stack starts again, the server writes a fresh one-time first-login link."
        : "All financial data will be deleted; sign-ins, settings and categories stay.";
    out(scopeLine);
    out(`To delete now: ${summary}.`);
    out(
      scope === "everything"
        ? "Backups are untouched: sudo pangolin restore can bring any earlier snapshot back."
        : "Backups are untouched: sudo pangolin restore can bring the data back from an earlier snapshot.",
    );
    if (!deps.yes) {
      const answer = await deps.ask("Type RESET to delete, anything else to change your mind: ");
      if (answer === undefined || answer.trim() !== "RESET") {
        return { ok: false, failed: "refused", message: "nothing was deleted" };
      }
    }
    const uow = createUnitOfWork(db);
    const timezone = uow.read((repos) => repos.householdSettings.get().timezone);
    const ctx: UseCaseContext = {
      viewer: systemViewer("cli:reset-data"),
      clock: systemClock(timezone),
      newId,
      uow,
    };
    const outcome = wipeData(db, scope, ctx);
    // Statement and logo files go with the financial rows in both scopes.
    const filesGone = clearAttachmentFiles(config.dataDir);
    let setupLinkFileRemoved = false;
    if (scope === "everything") {
      const linkFile = join(config.dataDir, SETUP_LINK_FILE);
      if (existsSync(linkFile)) {
        unlinkSync(linkFile);
        setupLinkFileRemoved = true;
      }
    }
    return {
      ok: true,
      scope,
      deleted: outcome.deleted,
      jobsCancelled: outcome.jobsCancelled,
      attachmentsRemoved: filesGone,
      setupLinkFileRemoved,
    };
  } finally {
    try {
      db?.close();
    } finally {
      lock.release();
    }
  }
}
