// Entry point of the bundled admin CLI (dist/cli.js), which the host's `pangolin` wrapper runs in
// the container (story 1.9, AD-16). It reaches a running server over the admin socket and never
// opens SQLite beside it. `reset-user` also has a stopped-stack path: under the data-directory
// lock it runs the same command in-process. `restore` runs only on a stopped stack, under that
// lock (story 1.10). `status` and `backup` on a stopped stack open nothing but the lock file, to
// tell "stopped" from "running without a reachable socket".
//
// Exit codes: 0 done (status: ready), 1 failed (status: not ready), 2 usage, 3 not running.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  BACKUP_TIME,
  type BackupProgress,
  type BackupVerification,
  type M1Report,
  newId,
  systemClock,
} from "@pangolin/app";
import {
  createUnitOfWork,
  type Db,
  loadMigrations,
  openDatabase,
  schemaVersion,
} from "@pangolin/db";
import {
  AdminUnreachable,
  acquireDataDirLock,
  BACKUPS_NOT_CONFIGURED,
  type BackupStarted,
  type CategorisePendingResult,
  type ConfirmedRecoveryBundle,
  type CredentialChoice,
  callAdmin,
  type DataDirLock,
  DataDirLocked,
  isRealDay,
  type LoginChoice,
  type OpeningBalanceResult,
  type ResetScope,
  type ResetUserOutput,
  resetDataStopped,
  resetUserCommand,
  restoreStopped,
  SETUP_LINK_FILE,
  type SeedResult,
  type StatusResult,
} from "./admin/index.ts";
import { type AdminResponse, COMMAND_TIMEOUT_MS } from "./admin/socket.ts";
import { nodeTokens } from "./auth/secret.ts";
import { checkRepositoryReachable } from "./backup/reachable.ts";
import type { Restic } from "./backup/restic.ts";
import { type Config, loadConfig } from "./config.ts";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;
export const EXIT_NOT_RUNNING = 3;

export const USAGE = `Usage: pangolin <command>

Commands:
  status                        version, schema, readiness and job state of the running server;
                                exits 0 when ready, 1 when not, 3 when the server is not running
  reset-user <email|person-id>  clear a person's sign-in (passkeys, authenticator, sessions,
                                recovery codes and password) and print a 24-hour re-enrolment
                                link; with no person, lists the people with a login
  backup                        back up now (a snapshot pushed with restic) and print the
                                snapshot ID; joins a manual backup already running
  confirm-bundle                confirm the recovery bundle install.sh wrote (its id is in
                                .env as PANGOLIN_RECOVERY_BUNDLE_ID) is stored safely offline;
                                first check that id matches the "Bundle id:" line of the
                                bundle you stored. Ends status's warning until a new bundle is
                                written; needs the server running (exits 3 when it is not)
  seed                          load the demo seed's accounts and transactions onto the first two
                                signed-up people (shared and private accounts), for dev installs
                                and the end-to-end run; refused unless the stack sets
                                PANGOLIN_ENABLE_SEED=true; needs both partners signed up and an
                                empty ledger, and the server running (exits 3 when it is not)
  categorise                    send the transactions that still have unclassified splits to the
                                configured LLM provider (Settings → LLM providers), newest first,
                                and record the suggestions it returns for the review inbox —
                                nothing is applied to the ledger, and a private account's rows
                                are skipped when the provider is not local; with candidates and
                                no provider configured it fails with an explanatory message; a
                                run with nothing to do is a clean no-op (exit 0); each batch is
                                an LLM call, so a large ledger takes a while; needs the server
                                running (exits 3 when it is not)
  m1-report --as <name>         the M1 gate's machine check, read-only, as that person (a household
                                member's display name): the accounts they see, each with its
                                statement coverage from 2024-07-01, the spans with no statement
                                and the batches whose printed balances do not chain; run it once
                                per person; needs the server running (exits 3 when it is not)
  opening-balance --as <name> <account-id> <YYYY-MM-DD> <amount>
                                as that person, record an account's opening balance by hand (they
                                must be able to see the account, else it is not found): its balance at the
                                end of that day (the day before its first transaction), signed,
                                so a credit card owing 500 is -500.00. For accounts whose
                                statements print no balances and for batches imported before
                                openings were derived; m1-report prints each account's id;
                                needs the server running (exits 3 when it is not)
  restore [snapshot|latest]     on a stopped stack: fetch the snapshot (default latest), verify
    [--restore-credentials |    it, ask whether to restore the snapshot's sign-in details (sessions,
     --keep-credentials]        passkeys, authenticator, recovery codes) or keep the current ones
                                (default: keep), swap it in and cancel pending jobs with external
                                effects; a flag answers without the question, and with no
                                terminal and no flag it refuses (the host's pangolin stops and
                                starts the stack around it)
  reset-data [--financial]      on a stopped stack: delete all financial data (accounts,
    [--users] [--yes]           transactions, imports, snapshots, budgets, pay anchors, goals,
                                loans, properties, learned payees, tags and rules) and cancel
                                queued jobs, keeping sign-ins, settings and categories; --users
                                also deletes the people and their sign-ins (logins, passkeys,
                                sessions, recovery codes) — financial data cannot outlive its
                                owners, so --users always wipes financial data too, and the
                                server writes a fresh one-time first-login link at the next
                                start; asks you to type RESET before deleting, unless --yes
                                (the host's pangolin stops and starts the stack around it)
  --help                        show this help`;

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

export interface CliOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The migrations this build ships (dist/migrations next to the bundle). */
  readonly migrationsDir: string;
  readonly io: CliIo;
  /** How often `backup` polls the server, in milliseconds. Defaults to 1 s. */
  readonly pollMs?: number;
  /** How long `backup` waits for the backup to finish, in milliseconds. Defaults to 1 hour. */
  readonly backupWaitMs?: number;
  /** Replaces restic for `restore`, for tests. */
  readonly restic?: Restic;
  /** Whether a person can answer a question on the terminal. Defaults to `stdin.isTTY`. */
  readonly interactive?: boolean;
  /** Asks a question and returns the line typed; undefined when the input closed. For tests. */
  readonly ask?: (question: string) => Promise<string | undefined>;
  /** Replaces the backup server reachability check `backup` makes first, for tests. */
  readonly checkReachable?: (repository: string) => Promise<void>;
}

function printError(io: CliIo, error: { code: string; message: string; details?: unknown }) {
  io.err(`pangolin: ${error.message}`);
  const people = (error.details as { people?: unknown } | undefined)?.people;
  if (Array.isArray(people)) {
    if (people.length === 0) {
      io.err("Nobody has a login yet.");
    } else {
      io.err("People with a login:");
      for (const person of people as LoginChoice[]) {
        io.err(`  ${person.displayName}  ${person.email}`);
      }
    }
  }
}

function verificationLine(result: BackupVerification | null, none: string): string {
  if (result === null) return none;
  return `${result.ok ? "passed" : "FAILED"} at ${result.at}: ${result.summary}`;
}

function printStatus(io: CliIo, status: StatusResult): void {
  const { readiness, jobs } = status;
  io.out(`Pangolin Money ${status.version}`);
  io.out(`Schema:    ${status.schemaVersion} (this build expects ${status.expectedSchemaVersion})`);
  io.out(
    `Readiness: ${readiness.ok ? "ok" : `not ready (failing: ${readiness.failing.join(", ")})`}`,
  );
  if (readiness.warnings?.includes("recovery-bundle-unconfirmed")) {
    io.out(
      "Warning:   recovery bundle not confirmed stored safely (run sudo pangolin confirm-bundle)",
    );
  }
  io.out(`Jobs:      ${jobs.pending} pending, ${jobs.running} running, ${jobs.dead} dead`);
  if (status.pendingJobs.length > 0) {
    const shown = status.pendingJobs.length;
    io.out(
      jobs.pending > shown
        ? `Pending jobs (next ${shown} of ${jobs.pending}):`
        : "Pending jobs (soonest first):",
    );
    for (const job of status.pendingJobs) io.out(`  ${job.runAt}  ${job.kind}`);
  }
  if (status.runningJobs.length > 0) {
    const shown = status.runningJobs.length;
    io.out(jobs.running > shown ? `Running jobs (${shown} of ${jobs.running}):` : "Running jobs:");
    for (const job of status.runningJobs) {
      io.out(`  ${job.leaseExpiresAt}  ${job.kind}  (lease until)`);
    }
  }
  const { backup } = status;
  if (!backup.configured) {
    io.out("Backups:   not configured (PANGOLIN_BACKUP_REPOSITORY is empty)");
  } else if (backup.last === null) {
    const at = `${String(BACKUP_TIME.hour).padStart(2, "0")}:${String(BACKUP_TIME.minute).padStart(2, "0")}`;
    io.out(`Backups:   none yet (nightly at ${at}, household time)`);
  } else {
    io.out(`Backups:   last at ${backup.last.pushedAt}, snapshot ${backup.last.snapshotId}`);
  }
  if (backup.configured) {
    if (backup.stale) {
      io.out("Warning:   no good backup in the last 48 hours; check the backup server");
    }
    io.out(`Check:     ${verificationLine(backup.check, "no check yet (weekly, Sundays 03:30)")}`);
    io.out(
      `Drill:     ${verificationLine(backup.drill, "no restore drill yet (monthly, the 1st at 04:00)")}`,
    );
  }
  if (status.deadJobs.length > 0) {
    const shown = status.deadJobs.length;
    io.out(
      jobs.dead > shown
        ? `Dead jobs (newest ${shown} of ${jobs.dead}):`
        : "Dead jobs (newest first):",
    );
    for (const job of status.deadJobs) io.out(`  ${job.failedAt}  ${job.kind}`);
  }
}

function printReset(io: CliIo, reset: ResetUserOutput): void {
  io.out(`Reset ${reset.displayName} <${reset.email}>: their passkeys, authenticator, sessions,`);
  io.out("recovery codes and password are cleared, and they have a notice in the app.");
  io.out(`Give them this one-time link; it works until ${reset.expiresAt}:`);
  io.out(`  ${reset.url}`);
}

/** Runs a command on the running server; undefined when no server answers on the socket. */
async function viaSocket(
  config: Config,
  command: string,
  args: Record<string, unknown>,
  timeoutMs?: number,
): Promise<AdminResponse | undefined> {
  if (config.adminSocket === null) return undefined;
  try {
    return await callAdmin(config.adminSocket, command, args, timeoutMs);
  } catch (error) {
    if (error instanceof AdminUnreachable) return undefined;
    throw error;
  }
}

async function status(config: Config, io: CliIo): Promise<number> {
  if (config.adminSocket === null) {
    io.err("pangolin: the admin socket is disabled (PANGOLIN_ADMIN_SOCKET is empty)");
    return EXIT_FAILED;
  }
  const response = await viaSocket(config, "status", {});
  // No answer, but a server may still hold the data directory (starting up, or its socket
  // failed). Probe only the lock file, never the database.
  if (response === undefined) return notAnswering(config, io);
  if (!response.ok) {
    printError(io, response.error);
    return EXIT_FAILED;
  }
  const result = response.result as StatusResult;
  printStatus(io, result);
  return result.readiness.ok ? EXIT_OK : EXIT_FAILED;
}

/** `confirm-bundle`: over the admin socket only. Exit 0 when confirmed (now or before). */
async function confirmBundleCli(config: Config, io: CliIo): Promise<number> {
  if (config.adminSocket === null) {
    io.err("pangolin: the admin socket is disabled (PANGOLIN_ADMIN_SOCKET is empty)");
    return EXIT_FAILED;
  }
  const response = await viaSocket(config, "confirm-bundle", {});
  if (response === undefined) return notAnswering(config, io);
  if (!response.ok) {
    printError(io, response.error);
    return EXIT_FAILED;
  }
  const result = response.result as ConfirmedRecoveryBundle;
  io.out(
    result.alreadyConfirmed
      ? `Recovery bundle ${result.bundleId} was already confirmed stored safely (at ${result.confirmedAt})`
      : `Recovery bundle ${result.bundleId} confirmed stored safely`,
  );
  return EXIT_OK;
}

/**
 * `reset-user` on a stopped stack: under the data-directory lock, on a database this build has
 * fully migrated, runs the same command in-process. Refuses, opening nothing, while the lock is
 * held (a server is running whose socket this process cannot reach).
 */
function resetStopped(
  config: Config,
  options: CliOptions,
  args: Record<string, unknown>,
): ResetUserOutput | number {
  const { io } = options;
  const dbPath = join(config.dataDir, "pangolin.sqlite");
  if (!existsSync(dbPath)) {
    io.err(`pangolin: there is no database at ${dbPath}: the server has never run here`);
    return EXIT_FAILED;
  }
  let lock: DataDirLock;
  try {
    lock = acquireDataDirLock(config.dataDir);
  } catch (error) {
    if (!(error instanceof DataDirLocked)) throw error;
    io.err("pangolin: the server is running but its admin socket is unreachable");
    return EXIT_FAILED;
  }
  let db: Db | undefined;
  try {
    db = openDatabase(dbPath);
    const current = schemaVersion(db);
    const expected = loadMigrations(options.migrationsDir).length;
    if (current < expected) {
      io.err(
        `pangolin: the database is at schema ${current} and this build needs ${expected}: start the server once to migrate`,
      );
      return EXIT_FAILED;
    }
    if (current > expected) {
      io.err(
        `pangolin: the database is at schema ${current}, newer than this build (${expected}): use the newer release`,
      );
      return EXIT_FAILED;
    }
    const uow = createUnitOfWork(db);
    const timezone = uow.read((repos) => repos.householdSettings.get().timezone);
    return resetUserCommand(
      {
        uow,
        clock: systemClock(timezone),
        newId,
        tokens: nodeTokens,
        publicUrl: config.auth.publicUrl,
      },
      args,
    );
  } finally {
    try {
      db?.close();
    } finally {
      lock.release();
    }
  }
}

async function resetUserCli(
  config: Config,
  options: CliOptions,
  person: string | undefined,
): Promise<number> {
  const { io } = options;
  const args = person === undefined ? {} : { person };
  const response = await viaSocket(config, "reset-user", args);
  let result: ResetUserOutput;
  if (response === undefined) {
    let stopped: ResetUserOutput | number;
    try {
      stopped = resetStopped(config, options, args);
    } catch (error) {
      const body = error as { code?: unknown; message?: unknown; details?: unknown };
      printError(io, {
        code: String(body.code ?? "Internal"),
        message: error instanceof Error ? error.message : String(error),
        details: body.details,
      });
      return EXIT_FAILED;
    }
    if (typeof stopped === "number") return stopped;
    result = stopped;
  } else if (!response.ok) {
    printError(io, response.error);
    return EXIT_FAILED;
  } else {
    result = response.result as ResetUserOutput;
  }
  printReset(io, result);
  return EXIT_OK;
}

/** Where no server answered: tells "stopped" from "running with an unreachable socket". */
function notAnswering(config: Config, io: CliIo): number {
  if (existsSync(config.dataDir)) {
    try {
      acquireDataDirLock(config.dataDir).release();
    } catch (error) {
      if (!(error instanceof DataDirLocked)) throw error;
      io.err("pangolin: the server is running but its admin socket is unreachable");
      return EXIT_FAILED;
    }
  }
  io.out("Pangolin is not running");
  return EXIT_NOT_RUNNING;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function progressLine(progress: BackupProgress & { state: "running" }, seconds: number): string {
  const step = progress.step === "snapshot" ? "Taking the snapshot" : "Pushing it with restic";
  return `${step}${progress.retrying ? " (an attempt failed; it will retry)" : ""} … ${seconds}s`;
}

/**
 * `backup`: asks the running server for a manual backup, which its job runner does; this only
 * polls until the push is done (nothing long runs on the socket). Exit 0 with the snapshot ID,
 * 1 when not configured or failed, 3 when the server is not running.
 */
async function backupCli(config: Config, options: CliOptions): Promise<number> {
  const { io } = options;
  if (config.backup.repository === null) {
    io.err(`pangolin: ${BACKUPS_NOT_CONFIGURED}`);
    return EXIT_FAILED;
  }
  if (config.adminSocket === null) {
    io.err("pangolin: the admin socket is disabled (PANGOLIN_ADMIN_SOCKET is empty)");
    return EXIT_FAILED;
  }
  try {
    await (options.checkReachable ?? checkRepositoryReachable)(config.backup.repository);
  } catch (error) {
    io.err(`pangolin: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
  const started = await viaSocket(config, "backup", {});
  if (started === undefined) return notAnswering(config, io);
  if (!started.ok) {
    printError(io, started.error);
    return EXIT_FAILED;
  }
  const { jobId } = started.result as BackupStarted;
  io.out(`Backup ${jobId} started`);
  let shown = "";
  let shownAt = 0;
  const startedAt = Date.now();
  const deadline = Date.now() + (options.backupWaitMs ?? 60 * 60_000);
  for (;;) {
    if (Date.now() > deadline) {
      io.err("pangolin: the backup is still running; check `pangolin status`");
      return EXIT_FAILED;
    }
    const response = await viaSocket(config, "backup-status", { jobId });
    if (response === undefined) {
      io.err("pangolin: the server stopped; the backup resumes when it starts again");
      return EXIT_NOT_RUNNING;
    }
    if (!response.ok) {
      printError(io, response.error);
      return EXIT_FAILED;
    }
    const progress = response.result as BackupProgress;
    if (progress.state === "done") {
      io.out(`Backup done at ${progress.pushedAt}: snapshot ${progress.snapshotId}`);
      return EXIT_OK;
    }
    if (progress.state === "failed") {
      io.err(
        `pangolin: the backup failed (${progress.step === "snapshot" ? "taking the snapshot" : "pushing it"}); pangolin status lists the dead job and the server log says why`,
      );
      return EXIT_FAILED;
    }
    // The step and retry state as the change; the seconds tick every 5 s so it is seen working.
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    const stage = progressLine(progress, 0);
    if (stage !== shown || seconds - shownAt >= 5) {
      io.out(progressLine(progress, seconds));
      shownAt = seconds;
    }
    shown = stage;
    await sleep(options.pollMs ?? 1000);
  }
}

/** `seed`: over the admin socket only. */
async function seedCli(config: Config, io: CliIo): Promise<number> {
  if (config.adminSocket === null) {
    io.err("pangolin: the admin socket is disabled (PANGOLIN_ADMIN_SOCKET is empty)");
    return EXIT_FAILED;
  }
  const response = await viaSocket(config, "seed", {});
  if (response === undefined) return notAnswering(config, io);
  if (!response.ok) {
    printError(io, response.error);
    return EXIT_FAILED;
  }
  const result = response.result as SeedResult;
  io.out(
    `Seeded ${result.accounts} accounts and ${result.transactions} transactions (${result.events} events) onto the signed-up people`,
  );
  return EXIT_OK;
}

/**
 * `categorise` waits a minute past the server's own command ceiling: if a run is ever cut
 * off, it should be the server's decision, reported as such — not the client's 30-second
 * default severing a command whose suggestions are still landing.
 */
const CATEGORISE_TIMEOUT_MS = COMMAND_TIMEOUT_MS + 60_000;

/**
 * `categorise`: over the admin socket only. The command runs the whole engine call on the
 * server, so this just prints the outcome: how many transactions went to the provider, how
 * many suggestions were recorded for the review inbox and how many were discarded — a
 * recorded suggestion still needs a person to accept it in the UI. When the configured
 * provider is not local, private-account rows are skipped and never submitted. The client
 * outwaits the server's command ceiling so a long run is reported by the server, not cut
 * short here.
 */
async function categoriseCli(config: Config, io: CliIo): Promise<number> {
  if (config.adminSocket === null) {
    io.err("pangolin: the admin socket is disabled (PANGOLIN_ADMIN_SOCKET is empty)");
    return EXIT_FAILED;
  }
  const response = await viaSocket(config, "categorise", {}, CATEGORISE_TIMEOUT_MS);
  if (response === undefined) return notAnswering(config, io);
  if (!response.ok) {
    printError(io, response.error);
    return EXIT_FAILED;
  }
  const result = response.result as CategorisePendingResult;
  io.out(
    result.candidates === 0
      ? "No unclassified transactions to categorise"
      : `Sent ${result.candidates} unclassified transactions to the provider: ${result.recordedCount} suggestions recorded for the review inbox, ${result.discardedCount} discarded`,
  );
  return EXIT_OK;
}

function dollars(cents: number): string {
  return `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

function printM1Report(io: CliIo, report: M1Report, as: string): void {
  io.out(`M1 gate report as ${as}: statements from ${report.from}`);
  const plural = (n: number, word: string) =>
    `${n} ${n === 1 ? word : word.endsWith("ch") ? `${word}es` : `${word}s`}`;
  for (const a of report.accounts) {
    if (a.batches === 0) {
      io.out(`${a.name}: no statements imported (account ${a.accountId})`);
      continue;
    }
    io.out(
      `${a.name}: ${plural(a.batches, "batch")}, ${plural(a.monthsCovered, "month")} covered, ${plural(a.holes.length, "hole")}, ${plural(a.brokenBatches.length, "broken batch")}, ${plural(a.joinBreaks.length, "join break")}` +
        (a.joinsUnchecked > 0 ? ` (${plural(a.joinsUnchecked, "join")} not checked)` : "") +
        (a.unchecked > 0 ? ` (${a.unchecked} not balance-checked)` : ""),
    );
    if (a.startsFrom !== null) {
      io.out(
        `  starts from opening balance ${dollars(a.startsFrom.balanceCents)} on ${a.startsFrom.asOf}`,
      );
    }
    if (a.ledgerBalance !== null) {
      io.out(
        `  ledger balance ${dollars(a.ledgerBalance.balanceCents)} on ${a.ledgerBalance.asOf}`,
      );
    }
    io.out(`  account  ${a.accountId}`);
    for (const s of a.covered) io.out(`  covered  ${s.from} to ${s.to}`);
    for (const h of a.holes) io.out(`  HOLE     ${h.from} to ${h.to} (${plural(h.days, "day")})`);
    for (const b of a.brokenBatches) {
      io.out(
        `  BROKEN   batch ${b.batchId} (${b.source}, ${b.firstPostedOn ?? "?"} to ${b.lastPostedOn ?? "?"}): ${dollars(b.gapCents)} unexplained`,
      );
    }
    for (const j of a.joinBreaks) {
      io.out(
        `  JOIN     batch ${j.previousBatchId} closes at ${dollars(j.closingCents)} on ${j.previousLastPostedOn}, next batch ${j.nextBatchId} opens at ${dollars(j.openingCents)} on ${j.nextFirstPostedOn}`,
      );
    }
  }
  if (report.accountsWithoutStatements > 0) {
    io.out(
      `${plural(report.accountsWithoutStatements, "account")} with no statements (not counted below)`,
    );
  }
  io.out(
    `Total: ${plural(report.totals.holes, "hole")}, ${plural(report.totals.brokenBatches, "broken batch")}, ${plural(report.totals.joinBreaks, "join break")}${report.totals.joinsUnchecked > 0 ? `, ${plural(report.totals.joinsUnchecked, "join")} not checked` : ""} (the gate's machine check is zero of each)`,
  );
}

/** Dollars and cents (`-500.00`, `12`, `0.5`) to signed cents; undefined when malformed. */
function parseAmountCents(text: string): number | undefined {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (match === null) return undefined;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return undefined;
  return match[1] === "-" ? -cents : cents;
}

/** `opening-balance`: over the admin socket only. Exit 1 for an unknown account. */
async function openingBalanceCli(
  config: Config,
  io: CliIo,
  args: { as: string; accountId: string; asOf: string; balanceCents: number },
): Promise<number> {
  if (config.adminSocket === null) {
    io.err("pangolin: the admin socket is disabled (PANGOLIN_ADMIN_SOCKET is empty)");
    return EXIT_FAILED;
  }
  const response = await viaSocket(config, "opening-balance", args);
  if (response === undefined) return notAnswering(config, io);
  if (!response.ok) {
    printError(io, response.error);
    return EXIT_FAILED;
  }
  const result = response.result as OpeningBalanceResult;
  io.out(
    `Recorded opening balance ${dollars(result.balanceCents)} for account ${result.accountId} on ${result.asOf}`,
  );
  return EXIT_OK;
}

/** `m1-report`: over the admin socket only. Exit 0 whatever it finds; the human reads it. */
async function m1ReportCli(config: Config, io: CliIo, as: string): Promise<number> {
  if (config.adminSocket === null) {
    io.err("pangolin: the admin socket is disabled (PANGOLIN_ADMIN_SOCKET is empty)");
    return EXIT_FAILED;
  }
  const response = await viaSocket(config, "m1-report", { as });
  if (response === undefined) return notAnswering(config, io);
  if (!response.ok) {
    printError(io, response.error);
    return EXIT_FAILED;
  }
  printM1Report(io, response.result as M1Report, as);
  return EXIT_OK;
}

const VERIFY_CHECKS = new Set(["integrity", "manifest", "schema"]);

/** One line from the terminal; undefined when the input ends or Ctrl-C closes it. */
function askOnTerminal(question: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on("close", () => {
      if (!answered) resolve(undefined);
    });
    rl.on("SIGINT", () => rl.close());
    rl.question(question, (line) => {
      answered = true;
      rl.close();
      resolve(line);
    });
  });
}

const CREDENTIAL_QUESTION = `The snapshot has its own sign-in details (sessions, passkeys, authenticator, recovery
codes, re-enrolment links); the current database has others, which may include a reset since.
  [k] keep the current ones (the snapshot's are dropped; anyone only in the snapshot must re-enrol)
  [r] restore the snapshot's
Keep or restore? [K/r] `;

/** Asks until it has an answer; three bad answers or no answer fail with nothing swapped in. */
async function askCredentials(
  ask: (question: string) => Promise<string | undefined>,
  io: CliIo,
): Promise<CredentialChoice> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const line = await ask(attempt === 0 ? CREDENTIAL_QUESTION : "Keep or restore? [K/r] ");
    if (line === undefined) throw new Error("no answer to the credentials question");
    const answer = line.trim().toLowerCase();
    if (answer === "" || answer === "k" || answer === "keep") return "keep";
    if (answer === "r" || answer === "restore") return "restore";
    io.err(`pangolin: ${JSON.stringify(line.trim())} is not k or r`);
  }
  throw new Error("no valid answer to the credentials question");
}

/** `restore [snapshot|latest]` on a stopped stack. Exit 0 when swapped in, 1 when not. */
async function restoreCli(
  config: Config,
  options: CliOptions,
  ref: string,
  flag: CredentialChoice | undefined,
): Promise<number> {
  const { io } = options;
  const result = await restoreStopped(ref, {
    config,
    credentials:
      flag !== undefined
        ? async () => flag
        : () => askCredentials(options.ask ?? askOnTerminal, io),
    migrationsDir: options.migrationsDir,
    out: io.out,
    ...(options.restic === undefined ? {} : { restic: options.restic }),
  });
  if (!result.ok) {
    if (VERIFY_CHECKS.has(result.failed)) {
      io.err(`pangolin: the ${result.failed} check failed: ${result.message}`);
      io.err("Nothing was swapped in; the database is unchanged.");
    } else {
      io.err(`pangolin: ${result.message}`);
    }
    return EXIT_FAILED;
  }
  io.out(`Schema:    version ${result.schemaVersion}`);
  io.out(
    `Swapped in snapshot ${result.snapshotId}; the replaced files are in ${result.preRestoreDir}`,
  );
  const { credentials } = result;
  if (credentials.choice === "restore") {
    io.out("Credentials: the snapshot's sessions, passkeys, authenticator and recovery codes");
  } else if (!credentials.carried) {
    io.out("Credentials: the snapshot's (there was no current database to keep them from)");
  } else {
    io.out(
      `Credentials: the current ones kept for ${credentials.keptLogins} login${credentials.keptLogins === 1 ? "" : "s"}; cleared for ${credentials.clearedLogins} only in the snapshot`,
    );
  }
  io.out("A review item records that the data was rolled back to the snapshot");
  io.out(
    `Cancelled ${result.cancelled} pending job${result.cancelled === 1 ? "" : "s"} with external effects`,
  );
  return EXIT_OK;
}

/**
 * `reset-data` on a stopped stack (there is deliberately no socket path: a wipe never sits
 * behind a route the server answers). Prints what is about to be deleted, confirms, reports.
 */
async function resetDataCli(
  config: Config,
  options: CliOptions,
  scope: ResetScope,
  yes: boolean,
): Promise<number> {
  const { io } = options;
  const result = await resetDataStopped({
    config,
    migrationsDir: options.migrationsDir,
    scope,
    yes,
    ask: options.ask ?? askOnTerminal,
    out: io.out,
  });
  if (!result.ok) {
    if (result.failed === "refused") io.out("Nothing was deleted.");
    else io.err(`pangolin: ${result.message}`);
    return EXIT_FAILED;
  }
  const rows = Object.values(result.deleted ?? {}).reduce((sum, n) => sum + n, 0);
  io.out(
    scope === "everything"
      ? `Deleted the household's financial data and sign-ins (${rows} rows).`
      : `Deleted the household's financial data (${rows} rows).`,
  );
  if (result.attachmentsRemoved === true) io.out("Removed the stored statement and logo files.");
  if ((result.jobsCancelled ?? 0) > 0) {
    io.out(`Cancelled ${result.jobsCancelled} queued job${result.jobsCancelled === 1 ? "" : "s"}`);
  }
  if (result.setupLinkFileRemoved === true) io.out(`Removed the stale ${SETUP_LINK_FILE}.`);
  if (scope === "everything") {
    io.out("On the next start the server writes a fresh one-time first-login link.");
  }
  io.out("Backups are untouched: sudo pangolin restore can bring an earlier snapshot back.");
  return EXIT_OK;
}

const SNAPSHOT_REF = /^(?:latest|[0-9a-f]{4,64})$/;

/** Runs the CLI with `argv` (the arguments after the script) and returns its exit code. */
export async function runCli(argv: readonly string[], options: CliOptions): Promise<number> {
  const { io } = options;
  const [command, ...rest] = argv;
  if (command === "--help" || command === "-h" || command === "help") {
    io.out(USAGE);
    return EXIT_OK;
  }
  const usage = (message: string) => {
    io.err(`pangolin: ${message}`);
    io.err(USAGE);
    return EXIT_USAGE;
  };
  if (command === undefined) return usage("name a command");
  if (
    ![
      "status",
      "reset-user",
      "backup",
      "restore",
      "reset-data",
      "confirm-bundle",
      "seed",
      "categorise",
      "m1-report",
      "opening-balance",
    ].includes(command)
  ) {
    return usage(`unknown command ${JSON.stringify(command)}`);
  }
  if (command === "status" && rest.length > 0) return usage("status takes no arguments");
  if (command === "reset-user" && rest.length > 1) return usage("reset-user takes one person");
  if (command === "backup" && rest.length > 0) return usage("backup takes no arguments");
  if (command === "confirm-bundle" && rest.length > 0) {
    return usage("confirm-bundle takes no arguments");
  }
  if (command === "seed" && rest.length > 0) return usage("seed takes no arguments");
  if (command === "categorise" && rest.length > 0) {
    return usage("categorise takes no arguments");
  }
  // `--as <name>` (or `--as=<name>`) for the commands that run as a person; returns the rest.
  let as: string | undefined;
  let positional: string[] = rest;
  if (command === "m1-report" || command === "opening-balance") {
    positional = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i] as string;
      if (arg === "--as" || arg.startsWith("--as=")) {
        if (as !== undefined) return usage("--as is given once");
        const value = arg === "--as" ? rest[++i] : arg.slice("--as=".length);
        if (value === undefined || value.trim() === "" || value.startsWith("--")) {
          return usage("--as needs a person's name");
        }
        as = value.trim();
      } else if (arg.startsWith("--") && arg.length > 2) {
        return usage(`unknown option ${JSON.stringify(arg)}`);
      } else {
        positional.push(arg);
      }
    }
    if (as === undefined) {
      return usage(`${command} needs --as <name>, the household person to run as`);
    }
  }
  if (command === "m1-report" && positional.length > 0) {
    return usage("m1-report takes no arguments besides --as <name>");
  }
  let openingArgs:
    | { as: string; accountId: string; asOf: string; balanceCents: number }
    | undefined;
  if (command === "opening-balance") {
    const [accountId, asOf, amount, ...extra] = positional;
    if (accountId === undefined || asOf === undefined || amount === undefined || extra.length > 0) {
      return usage(
        "opening-balance takes --as <name>, an account ID, a date (YYYY-MM-DD) and an amount",
      );
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !isRealDay(asOf)) {
      return usage("the date must be a real day, YYYY-MM-DD");
    }
    const balanceCents = parseAmountCents(amount);
    if (balanceCents === undefined) {
      return usage("the amount must be dollars and cents, like -500.00");
    }
    openingArgs = { as: as as string, accountId, asOf, balanceCents };
  }
  const flags = rest.filter((arg) => arg.startsWith("--"));
  const operands = rest.filter((arg) => !arg.startsWith("--"));
  if (command === "restore") {
    const known = ["--restore-credentials", "--keep-credentials"];
    const unknown = flags.find((flag) => !known.includes(flag));
    if (unknown !== undefined) return usage(`unknown option ${JSON.stringify(unknown)}`);
    if (flags.includes(known[0] as string) && flags.includes(known[1] as string)) {
      return usage("choose one of --restore-credentials and --keep-credentials");
    }
    if (flags.length > 1 && new Set(flags).size === 1) return usage(`repeated option ${flags[0]}`);
    if (operands.length > 1) return usage("restore takes one snapshot");
  }
  const ref = operands[0] ?? "latest";
  if (command === "restore" && !SNAPSHOT_REF.test(ref)) {
    return usage("name a snapshot by its ID (hex) or latest");
  }
  const flag: CredentialChoice | undefined = flags.includes("--restore-credentials")
    ? "restore"
    : flags.includes("--keep-credentials")
      ? "keep"
      : undefined;
  if (
    command === "restore" &&
    flag === undefined &&
    !(options.interactive ?? process.stdin.isTTY)
  ) {
    return usage(
      "restore asks whether to restore the snapshot's credentials or keep the current ones, and there is no terminal to ask on: pass --restore-credentials or --keep-credentials",
    );
  }
  let resetScope: ResetScope = "financial";
  let resetYes = false;
  if (command === "reset-data") {
    const known = ["--financial", "--users", "--yes"];
    const unknown = flags.find((flag) => !known.includes(flag));
    if (unknown !== undefined) return usage(`unknown option ${JSON.stringify(unknown)}`);
    if (new Set(flags).size !== flags.length) {
      const repeated = flags.find((arg, i) => flags.indexOf(arg) !== i) as string;
      return usage(`repeated option ${repeated}`);
    }
    if (operands.length > 0) return usage("reset-data takes no arguments besides its flags");
    resetScope = flags.includes("--users") ? "everything" : "financial";
    resetYes = flags.includes("--yes");
    if (!resetYes && !(options.interactive ?? process.stdin.isTTY)) {
      return usage(
        "reset-data asks you to type RESET to confirm, and there is no terminal to ask on: pass --yes to delete without asking",
      );
    }
  }

  let config: Config;
  try {
    config = loadConfig(options.env);
  } catch (error) {
    io.err(`pangolin: bad configuration: ${error instanceof Error ? error.message : error}`);
    return EXIT_FAILED;
  }
  try {
    switch (command) {
      case "status":
        return await status(config, io);
      case "backup":
        return await backupCli(config, options);
      case "restore":
        return await restoreCli(config, options, ref, flag);
      case "reset-data":
        return await resetDataCli(config, options, resetScope, resetYes);
      case "confirm-bundle":
        return await confirmBundleCli(config, io);
      case "seed":
        return await seedCli(config, io);
      case "categorise":
        return await categoriseCli(config, io);
      case "m1-report":
        return await m1ReportCli(config, io, as as string);
      case "opening-balance":
        return await openingBalanceCli(config, io, openingArgs as NonNullable<typeof openingArgs>);
      default:
        return await resetUserCli(config, options, rest[0]);
    }
  } catch (error) {
    io.err(`pangolin: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}

const here = dirname(fileURLToPath(import.meta.url));

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await runCli(process.argv.slice(2), {
    env: process.env,
    migrationsDir: join(here, "migrations"),
    io: {
      out: (text) => process.stdout.write(`${text}\n`),
      err: (text) => process.stderr.write(`${text}\n`),
    },
  });
  process.exitCode = code;
}
