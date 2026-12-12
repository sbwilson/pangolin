// The write-transaction port (AD-1, AD-2). Implemented in `packages/db`. Every repository
// method is synchronous: a use case does its async I/O first, then opens one short transaction.
import type { Id } from "@pangolin/shared";
import type { Viewer } from "../viewer.ts";

/** `household_settings`: the single row of household-wide configuration. */
export interface HouseholdSettingsRow {
  /** ISO 4217 code, e.g. `AUD`. */
  readonly baseCurrency: string;
  /** First day of the financial year as `MM-DD`; `07-01` in v1. */
  readonly fyStart: string;
  /** IANA time zone of the household, e.g. `Australia/Sydney`. */
  readonly timezone: string;
  readonly sharedAttribution: "contribution" | "even";
  readonly householdPayAnchorPersonId?: Id<"Person"> | null;
  /** UTC ISO-8601 timestamp. */
  readonly updatedAt: string;
}

/** `person`: one of us. `userId` links their better-auth login (story 1.5). */
export interface PersonRow {
  readonly id: Id<"Person">;
  readonly userId: string | null;
  readonly displayName: string;
  /** `#RRGGBB`. */
  readonly colour: string;
  /** UTC ISO-8601 timestamp. */
  readonly createdAt: string;
  /** UTC ISO-8601 timestamp. */
  readonly updatedAt: string;
  /** UTC ISO-8601 timestamp, or null while the person is active. */
  readonly deletedAt: string | null;
}

export const THEME_NAMES = [
  "clay-linen",
  "harbour-morning",
  "fern-gully",
  "galah-party",
  "gelato-bar",
  "black-opal",
] as const;

export type ThemeName = (typeof THEME_NAMES)[number];

export const THEME_MODES = ["light", "dark", "system"] as const;

export type ThemeMode = (typeof THEME_MODES)[number];

/** `person_preference`: appearance preference per person. */
export interface PersonPreferenceRow {
  readonly personId: Id<"Person">;
  readonly theme: ThemeName;
  readonly mode: ThemeMode;
  /** UTC ISO-8601 timestamp. */
  readonly createdAt: string;
  /** UTC ISO-8601 timestamp. */
  readonly updatedAt: string;
}

/** One `audit_log` row, fully stamped. Only the `write` helper builds these. */
export interface AuditRow {
  readonly id: Id<"AuditLog">;
  /** UTC ISO-8601 timestamp from `clock.now()`. */
  readonly at: string;
  /** `person:<id>`, `job:<kind>` or `cli:<command>`. */
  readonly actor: string;
  readonly entity: string;
  readonly entityId: string;
  readonly accountId: string | null;
  readonly personId: string | null;
  readonly action: string;
  /** JSON text, or null. */
  readonly before: string | null;
  /** JSON text, or null. */
  readonly after: string | null;
}

/** The job lanes (AD-8): `llm` model calls, `net` outbound fetches, `local` in-process work. */
export type JobLane = "llm" | "net" | "local";

export type JobStatus = "pending" | "running" | "done" | "dead";

/** One `job` row. Times are `formatInstant` text, so text order is time order. */
export interface JobRow {
  readonly id: Id<"Job">;
  readonly kind: string;
  readonly lane: JobLane;
  /** JSON text. */
  readonly payload: string;
  readonly dedupeKey: string | null;
  readonly status: JobStatus;
  /** Claims so far, including ones whose lease expired. */
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly runAt: string;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  /** Server-side only; never sent over HTTP. */
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
}

/** A dead job as the status page shows it: kind and time only (AD-9). */
export interface DeadJobRow {
  readonly kind: string;
  readonly failedAt: string;
}

/** A pending job as `pangolin status` shows it: kind and due time only (AD-9). */
export interface PendingJobRow {
  readonly kind: string;
  readonly runAt: string;
}

/** A running job as `pangolin status` shows it: kind and lease end only (AD-9). */
export interface RunningJobRow {
  readonly kind: string;
  readonly leaseExpiresAt: string;
}

/**
 * Job bookkeeping. Every method that changes a claimed job checks `owner` against
 * `lease_owner` and returns false, changing nothing, when this runner no longer holds it.
 */
export interface JobRepo {
  /**
   * Inserts `row` unless a pending or running job has the same non-null `dedupeKey`; then
   * nothing changes and that job's ID comes back with `inserted: false`.
   */
  insertOrGetPending(row: JobRow): { readonly id: Id<"Job">; readonly inserted: boolean };
  /**
   * Atomically claims the oldest runnable job in `lane` (pending and due, or running with an
   * expired lease): sets it running under `owner` until `leaseUntil` and adds one attempt.
   */
  claimNext(lane: JobLane, owner: string, now: string, leaseUntil: string): JobRow | undefined;
  renewLease(id: Id<"Job">, owner: string, now: string, leaseUntil: string): boolean;
  complete(id: Id<"Job">, owner: string, now: string): boolean;
  /** Back to pending at `runAt`, keeping the error for the server's eyes only. */
  retry(id: Id<"Job">, owner: string, now: string, runAt: string, error: string): boolean;
  markDead(id: Id<"Job">, owner: string, now: string, error: string): boolean;
  /** Dead jobs, newest failure first. */
  listDead(limit: number): DeadJobRow[];
  /** Pending jobs, soonest `runAt` first, then by ID. */
  listPending(limit: number): PendingJobRow[];
  /** Running jobs, soonest lease end first, then by ID. */
  listRunning(limit: number): RunningJobRow[];
  /** How many jobs have each status; a status with none is 0. */
  countByStatus(): Readonly<Record<JobStatus, number>>;
  /** The job with `id`, if any. Its `lastError` is for the server only. */
  find(id: Id<"Job">): JobRow | undefined;
  /**
   * Makes every pending or running job of one of `kinds` `dead` at `now` with `reason` as its
   * error, whoever holds its lease (restore, AD-16). Returns how many it changed.
   */
  cancelLive(kinds: readonly string[], now: string, reason: string): number;
  /** When the first job of `kind` was created, or undefined when there has been none. */
  firstCreatedAt(kind: string): string | undefined;
}

/** One `backup_snapshot` row (story 1.10). Times are `formatInstant` text. */
export interface BackupSnapshotRow {
  /** The ID of the `backup-snapshot` job that took it. */
  readonly id: string;
  readonly takenAt: string;
  readonly schemaVersion: number;
  readonly pushJobId: Id<"Job">;
  /** restic's snapshot ID, once pushed; null until then. */
  readonly resticSnapshotId: string | null;
  readonly pushedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BackupSnapshotRepo {
  insert(row: BackupSnapshotRow): void;
  find(id: string): BackupSnapshotRow | undefined;
  /**
   * Records the push of an unpushed snapshot. False, changing nothing, when there is no such
   * snapshot or it was already pushed.
   */
  markPushed(id: string, resticSnapshotId: string, pushedAt: string): boolean;
  /** Of the pushed snapshots, the one taken last (by `takenAt`, then ID), if any. */
  latestPushed(): BackupSnapshotRow | undefined;
}

export type BackupVerificationKind = "check" | "drill";

/** One `backup_verification` row (story 1.14): the result of a repository check or restore drill. */
export interface BackupVerificationRow {
  readonly id: Id<"BackupVerification">;
  readonly kind: BackupVerificationKind;
  readonly at: string;
  readonly ok: boolean;
  /** What was checked, or what failed; never a secret. */
  readonly summary: string;
}

export interface BackupVerificationRepo {
  insert(row: BackupVerificationRow): void;
  /** The newest result of `kind`, if any. */
  latest(kind: BackupVerificationKind): BackupVerificationRow | undefined;
}

/** One `review_item` row (AD-17). Open while `resolvedAt` is null. */
export interface ReviewItemRow {
  readonly id: Id<"ReviewItem">;
  readonly kind: string;
  readonly accountId: string | null;
  readonly personId: string | null;
  /** What the item is about, e.g. `job:<id>`. */
  readonly entityRef: string;
  readonly dedupeKey: string;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
}

export interface ReviewItemRepo {
  /**
   * Inserts `row` unless an open item has the same `dedupeKey`; then nothing changes and that
   * item comes back with `inserted: false`.
   */
  raise(row: ReviewItemRow): { readonly item: ReviewItemRow; readonly inserted: boolean };
  /**
   * Resolves the open item with `dedupeKey`. Returns it before and after, or undefined when no
   * item with that key is open.
   */
  resolve(
    dedupeKey: string,
    resolvedAt: string,
    resolution: string,
  ): { readonly before: ReviewItemRow; readonly after: ReviewItemRow } | undefined;
  /** The number of open items whose `entityRef` is `entityRef`. */
  countOpenForEntity(entityRef: string): number;
  /**
   * Resolves every open item whose `entityRef` is `entityRef`, oldest first. Returns each
   * before and after; empty when none was open.
   */
  resolveOpenForEntity(
    entityRef: string,
    resolvedAt: string,
    resolution: string,
  ): { readonly before: ReviewItemRow; readonly after: ReviewItemRow }[];
  /**
   * Open items `viewer` may see, oldest first (AD-3, AD-17). Throws when given no viewer.
   * A person sees household items, items of an account they can see, and their own. A system
   * viewer sees every item.
   */
  listOpenFor(viewer: Viewer): ReviewItemRow[];
  /**
   * How many open items both partners see: no person scope, and household scope or an account
   * that is not private. A number only, the same for either partner and for a system viewer;
   * `viewer` is required but does not change it. Throws when given no viewer.
   */
  countSharedVisibleOpen(viewer: Viewer): number;
  /** Hard-deletes every item of account `accountId`, open or resolved; returns how many. */
  deleteForAccount(accountId: string): number;
  /** Hard-deletes every item scoped to `personId`, open or resolved; returns how many. */
  deleteForPerson(personId: string): number;
}

/** The kinds of account (`account.type`). */
export const ACCOUNT_TYPES = [
  "transaction",
  "savings",
  "offset",
  "credit_card",
  "home_loan",
  "brokerage",
  "super",
  "property",
  "vehicle",
  "other",
] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/** `account`: any balance we track. A private account is seen only by its owner (AD-3). */
export interface AccountRow {
  readonly id: Id<"Account">;
  readonly name: string;
  readonly type: AccountType;
  /** ISO 4217 code; v1 requires it to match the base currency. */
  readonly currency: string;
  readonly isPrivate: boolean;
  readonly institutionId: Id<"Institution"> | null;
  /** `YYYY-MM-DD`, or null when unknown. */
  readonly openedOn: string | null;
  /** `YYYY-MM-DD`, or null while the account is open. */
  readonly closedOn: string | null;
  /** Counts toward savings (a flag on the account, not its type). */
  readonly isSavings: boolean;
  /** The forecast's low-balance warning line in cents; 0 means unset. Never negative. */
  readonly lowBalanceThresholdCents: number;
  /**
   * A credit limit in cents where the institution states one; null while none is recorded
   * (story 15.1 lands the column; the borrowing maths that reads it is a later entry).
   */
  readonly creditLimitCents: number | null;
  /** UTC ISO-8601 timestamp. */
  readonly createdAt: string;
  /** UTC ISO-8601 timestamp. */
  readonly updatedAt: string;
}

/** `account_owner`: one owner of an account and their share in basis points. */
export interface AccountOwnerRow {
  readonly accountId: Id<"Account">;
  readonly personId: Id<"Person">;
  readonly shareBp: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AccountRepo {
  /** Inserts the account and its owners. */
  insert(row: AccountRow, owners: readonly AccountOwnerRow[]): void;
  /**
   * The account `viewer` may see, or undefined when it does not exist or is another person's
   * private account (the two are indistinguishable). Throws when given no viewer.
   */
  findVisible(viewer: Viewer, id: string): AccountRow | undefined;
  /** The accounts `viewer` may see, oldest first. Throws when given no viewer. */
  list(viewer: Viewer): AccountRow[];
  /**
   * The live, non-private accounts — the ones both partners see — oldest first, whatever the
   * viewer (AD-28, home-buying.md §Data scope). The home-buying planner reads its accounts
   * through this and nothing else: no viewer enters the query, so no figure can depend on one.
   */
  listShared(): AccountRow[];
  /** Whether any account exists (deleted ones included). */
  any(): boolean;
  /** The owners of an account, by person ID. */
  owners(accountId: string): AccountOwnerRow[];
  /**
   * Overwrites the mutable columns (name, privacy, institution, dates, savings flag, low-balance
   * threshold, credit limit, `updatedAt`)
   * of the account with `row.id`. Throws when there is no such live account; callers find it
   * with `findVisible` first.
   */
  update(row: AccountRow): void;
  /** Replaces every owner of an account with `owners`. */
  replaceOwners(accountId: string, owners: readonly AccountOwnerRow[]): void;
  /**
   * Whether any split of a live transaction of the account has a beneficiary other than
   * `ownerId`: `shared` or another person (AD-7). Soft-deleted transactions do not count.
   */
  hasSplitForOthers(accountId: string, ownerId: string): boolean;
  /**
   * The owner-scoped payees, tags and activities (AD-18) that live transactions of the account
   * use: a transaction's payee, a split's activity, a split's tags. A soft-deleted scoped row
   * still counts while a live transaction uses it. Each list is distinct, sorted by name then ID.
   */
  scopedReferences(accountId: string): ScopedReferences;
  /**
   * Every account `personId` owns, soft-deleted ones included, whatever its privacy, oldest
   * first, each with whether it is soft-deleted. For the household leave, which reaches the
   * leaver's accounts in every state (a use-case read; never behind `SystemViewer`, AD-6).
   */
  ownedBy(personId: string): OwnedAccount[];
  /**
   * Hard-deletes the owner rows and the account row of `accountId`, soft-deleted or not. The
   * caller deletes the rows that point at the account first (foreign keys). Only the household
   * leave calls it.
   */
  deleteRows(accountId: string): void;
}

/** An account as the household leave finds it: the row and whether it is soft-deleted. */
export interface OwnedAccount {
  readonly row: AccountRow;
  readonly deleted: boolean;
}

/** An owner-scoped classification row that an account's transactions use. */
export interface ScopedReference {
  readonly id: string;
  readonly name: string;
}

/** What `AccountRepo.scopedReferences` returns. */
export interface ScopedReferences {
  readonly payees: readonly ScopedReference[];
  readonly tags: readonly ScopedReference[];
  readonly activities: readonly ScopedReference[];
}

/** `transaction`: one bank line. */
export interface TransactionRow {
  readonly id: Id<"Transaction">;
  readonly accountId: Id<"Account">;
  /** `YYYY-MM-DD`. */
  readonly postedOn: string;
  /** Signed integer minor units. */
  readonly amountCents: number;
  readonly descriptionRaw: string;
  readonly payeeId: Id<"Payee"> | null;
  readonly status: "pending" | "posted";
  /** The bank's own ID for the line; unique per account when present. */
  readonly externalId: string | null;
  /** Hash of the line's identity (see `fingerprint_version`); unique per account. */
  readonly fingerprint: string;
  /** 1 for `ledger/fingerprint.ts`; 0 marks a row that predates fingerprints (its own ID). */
  readonly fingerprintVersion: number;
  /** The import that made the line. No foreign key until the import epic. */
  readonly importId: string | null;
  readonly performedBy: Id<"Person"> | null;
  readonly transferGroupId: Id<"TransferGroup"> | null;
  readonly needsReview: boolean;
  readonly isHidden: boolean;
  readonly nameHiddenBy: Id<"Person"> | null;
  /** UTC ISO-8601 timestamp, or null. */
  readonly nameHiddenUntil: string | null;
  readonly notes: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Where a classified split field's value came from; precedence is in `ledger/provenance.ts`. */
export const SPLIT_SOURCES = ["user", "rule", "payee", "activity", "llm"] as const;
export type SplitSource = (typeof SPLIT_SOURCES)[number];

/** `split`: where part of a transaction's money went. */
export interface SplitRow {
  readonly id: Id<"Split">;
  readonly transactionId: Id<"Transaction">;
  readonly amountCents: number;
  readonly categoryId: Id<"Category"> | null;
  readonly activityId: Id<"Activity"> | null;
  /** `shared` or a person ID. A private account's splits carry its owner. */
  readonly beneficiary: string;
  /** The linked property; SetSplits refuses an id the viewer cannot see (story 14.7). */
  readonly propertyId: string | null;
  /**
   * Read-only flag (ticket 10): true when `propertyId` links a property this viewer may not see
   * (AD-22). Absent or false on visible links, so existing reads keep their exact bytes;
   * `redact` drops both keys from everything that leaves `app`.
   */
  readonly propertyIdHidden?: boolean;
  readonly taxCategoryId: Id<"TaxCategory"> | null;
  /** Deductible share in basis points, 0 to 10000, or null when not set. */
  readonly deductibleBp: number | null;
  readonly memo: string | null;
  /** Provenance per classified field: null means unset, so any source may write. */
  readonly categorySource: SplitSource | null;
  readonly activitySource: SplitSource | null;
  readonly taxCategorySource: SplitSource | null;
  readonly beneficiarySource: SplitSource | null;
  readonly deductibleBpSource: SplitSource | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A transaction with its splits. */
export interface TransactionWithSplits extends TransactionRow {
  readonly splits: readonly SplitRow[];
}

/**
 * A transaction as a read returns it (AD-4): the name fields come from the `visibleTxn` SQL
 * projection, so a name hidden from this viewer is already null. `redact` renders the
 * placeholder from `nameHidden` and `nameHiddenUntil`.
 */
export interface VisibleTransaction
  extends Omit<TransactionRow, "descriptionRaw" | "payeeId" | "fingerprint" | "externalId"> {
  /** Null while the name is hidden from the viewer. */
  readonly descriptionRaw: string | null;
  /**
   * Null while the name is hidden from the viewer: a v1 fingerprint hashes the description, so
   * it would let the partner guess a hidden name.
   */
  readonly fingerprint: string | null;
  /** Null while the name is hidden from the viewer (a bank's ID can carry the description). */
  readonly externalId: string | null;
  /** Null while hidden, or when the payee is another person's scoped row. */
  readonly payeeId: Id<"Payee"> | null;
  /** The payee's name; null under the same conditions as `payeeId`. */
  readonly payeeName: string | null;
  /** The payee's logo attachment; null under the same conditions as `payeeId`. */
  readonly logoAttachmentId: string | null;
  /** True while the name is hidden from this viewer. */
  readonly nameHidden: boolean;
  /**
   * "Transfer from <owner>" (inflow) or "Transfer to <owner>" (outflow) when the transfer's
   * counterpart is in the other person's private account; nothing else of it leaves.
   */
  readonly transferLabel: string | null;
  readonly splits: readonly SplitRow[];
}

/**
 * What a transaction list may be narrowed by. Every field is optional and they combine with AND.
 * The name-bearing ones (`payeeId`, `hidden`) are decided on the viewer's projection, never the
 * stored columns, so a filter by another person's scoped payee, tag or hidden name matches
 * nothing (AD-4, AD-18).
 */
export interface TransactionFilter {
  readonly accountId?: string | undefined;
  /** `YYYY-MM-DD`, inclusive. */
  readonly from?: string | undefined;
  /** `YYYY-MM-DD`, inclusive. */
  readonly to?: string | undefined;
  /** Some split carries this category. */
  readonly categoryId?: string | undefined;
  /** Some split carries this tag (a tag the viewer may not see matches nothing). */
  readonly tagId?: string | undefined;
  /** The payee as the viewer sees it (NULL while hidden or scoped to another person). */
  readonly payeeId?: string | undefined;
  /** The least `abs(amountCents)`. */
  readonly minCents?: number | undefined;
  /** The most `abs(amountCents)`. */
  readonly maxCents?: number | undefined;
  /** `in` is a positive amount, `out` a negative one. */
  readonly type?: "in" | "out" | undefined;
  /** At least one split has no category. */
  readonly uncategorised?: true | undefined;
  /** Rows that belong to a transfer group. */
  readonly transfers?: true | undefined;
  /** Rows whose name is hidden from this viewer now. */
  readonly hidden?: true | undefined;
  /**
   * Text search (`parseSearch`): every term matches the description, notes, split memos, payee
   * or tag names, or the whole query is an amount whose magnitude the row matches. A row whose
   * name is hidden from the viewer never matches, by any field. Blank means no filter.
   */
  readonly q?: string | undefined;
}

/** A position in the list order (`postedOn` desc, `id` desc). */
export interface TransactionCursor {
  readonly postedOn: string;
  readonly id: string;
}

/** Where a page starts: strictly after or before a cursor, or `offset` rows in. */
export type TransactionPageAt =
  | { readonly after: TransactionCursor }
  | { readonly before: TransactionCursor }
  | { readonly offset: number };

/** Money in and out over a filter, worked out in SQL (the web never sums). */
export interface TransactionSummary {
  readonly count: number;
  /** The sum of the positive amounts. */
  readonly inCents: number;
  /** The sum of the negative amounts, as a non-negative number. */
  readonly outCents: number;
}

/** An inclusive range of `posted_on` days, both `YYYY-MM-DD`. */
export interface DayRange {
  readonly from: string;
  readonly to: string;
}

/**
 * Cash flow over a range by `flowKind` (AD-23), worked out in SQL (the web never sums). Transfers
 * and investing count in neither figure.
 */
export interface CashFlowTotals {
  /** The sum of the `income` split amounts. */
  readonly moneyInCents: number;
  /** Minus the sum of the `expense` split amounts. */
  readonly moneyOutCents: number;
  /** `moneyInCents - moneyOutCents`; may be negative. */
  readonly keptCents: number;
}

/**
 * The `My share` scope of `cashFlowTotals`: money out becomes the viewer's visible money out with
 * the part whose split has `beneficiary = 'shared'` replaced by `shareCents`, the viewer's
 * apportioned share of the shared total. Money in is unchanged; kept follows.
 */
export interface CashFlowScope {
  readonly mineShareCents: number;
}

/**
 * The inputs of the shared apportionment (AD-7), worked out in SQL over public accounts only, so
 * they are the same whoever asks.
 */
export interface SharedFigures {
  /** Minus the sum of `expense` splits with `beneficiary = 'shared'` on public accounts. */
  readonly sharedExpenseCents: number;
  /** Each person's contribution in cents, by person id; people with none are absent. */
  readonly contributions: readonly { readonly personId: string; readonly cents: number }[];
}

/**
 * One row of the report breakdown (AD-23): the `income` or `expense` splits a viewer may see in a
 * range, summed per category (with its group) and per visible payee. Categories are named even
 * when soft-deleted; an uncategorised split has every category and group field null. The payee is
 * `visibleTxn`'s projection, so a hidden name or another person's scoped payee is the null payee.
 */
export interface FlowBreakdownRow {
  readonly kind: "income" | "expense";
  readonly groupId: string | null;
  readonly groupName: string | null;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly payeeId: string | null;
  readonly payeeName: string | null;
  /** The payee's logo attachment; null under the same conditions as `payeeId`. */
  readonly logoAttachmentId: string | null;
  /** The sum for `income`, minus the sum for `expense`: money out is positive, as in 4.1. */
  readonly cents: number;
}

/**
 * One group of the property figures fold (story 14.8): every split linked to one property that
 * `viewer` may see, summed by posting month, account, `flowKind` (AD-23) and category. `cents`
 * is the raw signed sum of the split amounts — income and money in are positive, expenses and
 * money out negative — so the fold decides what each row means; the category is named even when
 * soft-deleted, and an uncategorised split has both category fields null.
 */
export interface PropertyMonthRow {
  /** `YYYY-MM` of the split's transaction `postedOn`. */
  readonly month: string;
  /** The account the split's transaction belongs to. */
  readonly accountId: string;
  readonly flowKind: "income" | "expense" | "transfer" | "investing";
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly cents: number;
}

/**
 * One qualifying merchant for the "Biggest little leaks" report: at least 4 visible expense
 * transactions and a median transaction expense amount <= $25 (2500 cents).
 */
export interface LeakMerchantRow {
  readonly payeeId: string;
  readonly payeeName: string;
  readonly count: number;
  readonly totalCents: number;
  readonly medianCents: number;
}

export interface TransactionRepo {
  /**
   * Whether the account has a live transaction dated before `date` (`YYYY-MM-DD`) that does not
   * belong to import batch `exceptImportId`. No visibility check: the caller has the account.
   */
  hasLiveBefore(accountId: string, date: string, exceptImportId: string): boolean;
  /**
   * Frees what the given transactions claimed for dedupe: `fingerprint` and a non-null
   * `externalId` become `undone:<transaction id>:<old value>`, so the same lines can be imported
   * again. Unique per row and never a real fingerprint. Write-only.
   */
  tombstoneTransactionKeys(ids: readonly string[]): void;
  /**
   * Inserts the transaction and its splits. A second line with the same `(accountId,
   * externalId)` or `(accountId, fingerprint)` is rejected, deleted lines included.
   */
  insert(row: TransactionRow, splits: readonly SplitRow[]): void;
  /** The live transaction `viewer` may see, with its splits, as of `today`. Throws without a viewer. */
  findVisible(viewer: Viewer, id: string, today: string): VisibleTransaction | undefined;
  /**
   * The live transaction `viewer` may see, with its splits, as stored: no name is hidden. Only
   * for audit snapshots and rules decided on stored columns inside a write; never returned to a
   * viewer, so it is not in `ReadRepos`. Throws without a viewer.
   */
  findStored(viewer: Viewer, id: string): TransactionWithSplits | undefined;
  /**
   * Overwrites the posting date, amount, description and notes of the live transaction `viewer`
   * may see, and `updatedAt`. Never touches the fingerprint, status, `performedBy`, payee or
   * hidden-name fields. False when there is none.
   */
  update(
    viewer: Viewer,
    change: {
      readonly id: string;
      readonly postedOn: string;
      readonly amountCents: number;
      /** Omitted to leave the description alone (it may be hidden from this viewer). */
      readonly descriptionRaw?: string;
      readonly notes: string | null;
      readonly updatedAt: string;
    },
  ): boolean;
  /** Sets the amount of one split (and its `updatedAt`). False when there is no such split. */
  updateSplitAmount(splitId: string, amountCents: number, at: string): boolean;
  /**
   * Makes `splits` the splits of transaction `transactionId`: a row whose ID exists is updated in
   * place (every column but `createdAt`), a new ID is inserted, and an existing split not listed
   * is deleted together with its `split_tag` rows. Rejects a split whose transaction is another.
   */
  replaceSplits(transactionId: string, splits: readonly SplitRow[]): void;
  /**
   * Overwrites the mutable columns of one split (amount, classified fields and their sources,
   * property, memo, `updatedAt`). False when there is no such split.
   */
  updateSplit(row: SplitRow): boolean;
  /**
   * Sets `needs_review` on transaction `id`, whatever its state or viewer (a derived flag kept
   * by `ledger` from open review items). Writes, and bumps `updatedAt`, only when the value
   * changes. Returns whether it did.
   */
  setNeedsReview(id: string, value: boolean, at: string): boolean;
  /**
   * Sets (or, with `null` for both, clears) `name_hidden_by` and `name_hidden_until` on the live
   * transaction `viewer` may see, and bumps `updatedAt`. Nothing else changes. False when there
   * is none. The caller owns the rules (cap, ownership, private accounts).
   */
  setNameHidden(
    viewer: Viewer,
    id: string,
    by: string | null,
    until: string | null,
    at: string,
  ): boolean;
  /**
   * Sets `transfer_group_id` to `groupId` (null clears it) on every transaction in `ids`, live or
   * deleted, whatever the viewer, bumping `updatedAt`. Returns how many rows it changed.
   */
  setTransferGroup(ids: readonly string[], groupId: string | null, at: string): number;
  /**
   * Soft-deletes a transaction `viewer` may see. False when there is none (or it is already
   * deleted). The row stays for dedupe.
   */
  softDelete(viewer: Viewer, id: string, at: string): boolean;
  /**
   * The latest `postedOn` (`YYYY-MM-DD`) among the live transactions of account `accountId` that
   * `viewer` may see, pending or posted; undefined when there is none. Throws without a viewer.
   */
  latestPostedOn(viewer: Viewer, accountId: string): string | undefined;
  /**
   * The live transactions of account `accountId` that `viewer` may see with `postedOn` after
   * `day` (`YYYY-MM-DD`), read from the stored columns (not the hidden-name projection): the
   * manually entered ones (`importId` and `externalId` both null), oldest first, at most
   * `limit`, and the number of imported ones (any other). Throws without a viewer.
   */
  listManualAfter(
    viewer: Viewer,
    accountId: string,
    day: string,
    limit: number,
  ): {
    readonly manual: readonly { readonly id: string; readonly postedOn: string }[];
    readonly importedCount: number;
  };
  /**
   * The transactions `viewer` may see (those of public accounts and of their own private ones),
   * newest first, with their splits, names projected for `today` (`YYYY-MM-DD`, from the
   * clock). Throws when given no viewer.
   */
  listVisible(viewer: Viewer, today: string): VisibleTransaction[];
  /**
   * One page of `listVisible` narrowed by `filter`, at most `limit` rows, in list order (newest
   * first, `id` descending): `after` the rows that follow a cursor, `before` the `limit` rows
   * that precede it (still newest first), or `offset` rows in. Throws when given no viewer.
   */
  listPage(
    viewer: Viewer,
    today: string,
    filter: TransactionFilter,
    at: TransactionPageAt,
    limit: number,
  ): VisibleTransaction[];
  /** The count and the money in and out of every row `listPage` could return for `filter`. */
  summarise(viewer: Viewer, today: string, filter: TransactionFilter): TransactionSummary;
  /**
   * Money in, money out and kept over the splits of every live transaction `viewer` may see
   * posted in `range` (inclusive), pending or posted, each split classed by `flowKind` (AD-23) as
   * this viewer sees its transfer counterpart. With a `scope`, money out has its shared-beneficiary
   * `expense` part replaced by the scope's share. Throws without a viewer.
   */
  cashFlowTotals(
    viewer: Viewer,
    today: string,
    range: DayRange,
    scope?: CashFlowScope,
  ): CashFlowTotals;
  /**
   * The non-zero `income` and `expense` splits of the same rows `cashFlowTotals` reads (a 0-cent
   * split makes no row), grouped by kind,
   * category and the viewer's projected payee, ordered by kind, category id then payee id (nulls
   * first). The rows of a kind sum to that kind's `cashFlowTotals` figure. Throws without a viewer.
   */
  flowBreakdown(viewer: Viewer, today: string, range: DayRange): FlowBreakdownRow[];
  /**
   * Every split linked to property `propertyId` whose transaction `viewer` may see (pending or
   * posted, live), grouped by posting month, account, `flowKind` and category — ordered by
   * month, account, kind then category (nulls first). `propertyId` needs no visibility check:
   * rows in accounts the viewer cannot see simply do not appear (AD-3, story 14.8). Throws
   * without a viewer.
   */
  propertyMonths(viewer: Viewer, propertyId: string): PropertyMonthRow[];
  /**
   * The top five merchants by total spend in `range` with at least four visible expense
   * transactions and a median transaction expense amount of $25 or less (<= 2500 cents).
   * Payees of transactions with hidden names or scoped to another person project as null
   * and never qualify. Top five sorted by total spend descending, then payee name ascending,
   * then payee id. Throws without a viewer.
   */
  merchantLeaks(viewer: Viewer, today: string, range: DayRange): LeakMerchantRow[];
  /**
   * The shared total and each person's contribution over `range` (inclusive, pending and posted),
   * read from public accounts only whoever `viewer` is, so both partners get the same figures
   * (AD-7). A counterpart in a private account is classed hidden. Contribution is (a) positive
   * splits on a public joint account (2+ owners) whose transaction is linked to a counterpart
   * that is not a joint account, paid by `performedBy` (null is unattributed), plus (b) shared
   * `expense` out of a public single-owner account, paid by `performedBy` or the sole owner.
   * Ordered by person id. Throws without a viewer.
   */
  sharedFigures(viewer: Viewer, today: string, range: DayRange): SharedFigures;
  /**
   * What the household spent on categorised shared expenses over `range` (inclusive, pending and
   * posted alike): the splits classed `expense` by `flowKind` (AD-23) that carry a category of
   * their own and whose beneficiary is `shared`, on accounts that are live and not private — the
   * shared-budget shape of the `suggested-limit` read (AD-7/AD-22). The category gate is the
   * split's, not the header's: an uncategorised split, a personal-beneficiary split, a transfer,
   * a saving and an investment never count. A private counterpart is classed hidden, so the
   * answer does not depend on `viewer` beyond requiring one. The home-buying usual spending
   * reads it. Throws without a viewer.
   */
  sharedCategorisedSpendCents(viewer: Viewer, today: string, range: DayRange): number;
  /**
   * The signed sum of the splits of the live (soft-deletion is the only removal, as in
   * `balanceAsOf` — pending and posted alike) transactions `viewer` may see on the accounts in
   * `accountIds`, posted in `range` (inclusive), restricted to the splits whose category is in
   * `categoryIds`. An empty `accountIds` or `categoryIds` sums nothing (0). The savings
   * reconciliation engine uses it to exclude interest income from a pool's new savings (AD-19).
   * Throws without a viewer.
   */
  sumSplitCents(
    viewer: Viewer,
    accountIds: readonly string[],
    categoryIds: readonly string[],
    range: DayRange,
  ): number;
  /** How many rows `filter` leaves that come strictly before `cursor` in list order. */
  countBefore(
    viewer: Viewer,
    today: string,
    filter: TransactionFilter,
    cursor: TransactionCursor,
  ): number;
  /**
   * The net (sum of amounts) of every row `filter` leaves on each of `days` (`YYYY-MM-DD`); a
   * day with no row is absent.
   */
  dayNets(
    viewer: Viewer,
    today: string,
    filter: TransactionFilter,
    days: readonly string[],
  ): Record<string, number>;
  /**
   * Every transaction, soft-deleted ones included, whose name `personId` hid (`nameHiddenBy`),
   * with its splits, as stored, whatever the viewer or the account's privacy. For the household
   * leave, which lifts them; never returned to a viewer, so it is not in `ReadRepos`.
   */
  hidingsBy(personId: string): TransactionWithSplits[];
  /**
   * Clears `name_hidden_by` and `name_hidden_until` on every transaction in `ids`, whatever the
   * viewer, bumping `updatedAt`. Returns how many rows it changed.
   */
  clearNameHidden(ids: readonly string[], at: string): number;
  /**
   * Clears `payee_id` on every transaction, whatever its account, whose payee is scoped to
   * `personId`. Touches nothing else, `updatedAt` included. Returns how many rows it changed.
   */
  clearScopedPayees(personId: string): number;
  /**
   * Clears `property_id` on every split, whatever its transaction's account, that links the
   * property `propertyId`. Touches nothing else, `updatedAt` included. Returns how many rows
   * it changed. `leaveHousehold` nulls these before deleting the property row (AD-18).
   */
  clearPropertyLinks(propertyId: string): number;
  /**
   * Clears `transfer_group_id` on every transaction in group `groupId`, live or deleted, whatever
   * the viewer, touching nothing else (the caller audits the survivors it read first). Returns
   * how many rows it changed.
   */
  unlinkGroup(groupId: string): number;
  /**
   * Hard-deletes every transaction of account `accountId`, soft-deleted ones included, with
   * their splits and split tags. Only the household leave calls it; the caller has unlinked the
   * transfer groups first.
   */
  deleteForAccount(accountId: string): void;
  /**
   * Returns all transactions (including soft-deleted) of account `accountId` whose `postedOn` is in `dates`.
   * For deduplication checks and occurrence count assignment.
   */
  listForDedupe(
    accountId: string,
    dates: readonly string[],
  ): readonly {
    readonly id: string;
    readonly externalId: string | null;
    readonly fingerprint: string;
    readonly postedOn: string;
    readonly amountCents: number;
    readonly descriptionRaw: string;
  }[];
  /**
   * The live, unlinked (no transfer group) transactions `viewer` may see whose amount is exactly
   * `amountCents` and whose `postedOn` is within `from`..`to` (inclusive), in any account but
   * `excludeAccountId`. Throws without a viewer. For transfer matching.
   */
  listTransferCandidates(
    viewer: Viewer,
    query: {
      readonly excludeAccountId?: string;
      readonly amountCents: number;
      readonly from: string;
      readonly to: string;
    },
  ): readonly TransferCandidateRow[];
  /**
   * The live transactions of account `accountId` with amount `amountCents` posted within
   * `from`..`to` (inclusive). For probable-duplicate detection in an account the use case checked.
   */
  listNearDuplicates(
    accountId: string,
    amountCents: number,
    from: string,
    to: string,
  ): readonly {
    readonly id: string;
    readonly externalId: string | null;
    readonly postedOn: string;
    readonly amountCents: number;
    readonly descriptionRaw: string;
  }[];
  /**
   * Finds any transaction (including soft-deleted) of account `accountId` by `externalId`.
   */
  findByExternalId(accountId: string, externalId: string): { readonly id: string } | undefined;
  /**
   * Finds any transaction (including soft-deleted) of account `accountId` by `fingerprint`.
   */
  findByFingerprint(accountId: string, fingerprint: string): { readonly id: string } | undefined;
}

/** A transaction offered to the transfer matcher. */
export interface TransferCandidateRow {
  readonly id: Id<"Transaction">;
  readonly accountId: Id<"Account">;
  readonly postedOn: string;
  readonly amountCents: number;
}

/** What kind of body an institution is. */
export const INSTITUTION_KINDS = ["bank", "broker", "super_fund", "other"] as const;
export type InstitutionKind = (typeof INSTITUTION_KINDS)[number];

/** `institution`: a bank, broker or super fund. */
export interface InstitutionRow {
  readonly id: Id<"Institution">;
  readonly name: string;
  readonly kind: InstitutionKind;
  readonly websiteUrl: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Every read here takes the viewer first (throws without one). Institutions, categories and tax
 * categories are household-wide; `softDelete` hides a row from every read and returns false when
 * there was nothing to delete.
 */
export interface InstitutionRepo {
  insert(row: InstitutionRow): void;
  /** Overwrites name, kind, website and `updatedAt` of the live institution with `row.id`. */
  update(row: InstitutionRow): void;
  find(viewer: Viewer, id: string): InstitutionRow | undefined;
  /** Live institutions by name. */
  list(viewer: Viewer): InstitutionRow[];
  softDelete(id: string, at: string): boolean;
}

export const BALANCE_SOURCES = ["statement", "api", "manual"] as const;
export type BalanceSource = (typeof BALANCE_SOURCES)[number];

/** `balance_snapshot`: an account's balance on one day. */
export interface BalanceSnapshotRow {
  readonly id: Id<"BalanceSnapshot">;
  readonly accountId: Id<"Account">;
  /** `YYYY-MM-DD`. */
  readonly asOf: string;
  readonly balanceCents: number;
  readonly source: BalanceSource;
  /** The import batch a `statement` opening snapshot was derived from; null otherwise. */
  readonly importBatchId: Id<"ImportBatch"> | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BalanceSnapshotRepo {
  insert(row: BalanceSnapshotRow): void;
  /**
   * Hard-deletes the snapshots derived from `batchId` (`importBatchId`) and returns them, for
   * the audit. Only `undoImportBatch`.
   */
  deleteByImportBatch(batchId: string): BalanceSnapshotRow[];
  /** Snapshots of an account `viewer` may see, newest day first; empty for any other account. */
  listVisible(viewer: Viewer, accountId: string): BalanceSnapshotRow[];
  /**
   * The balance of an account `viewer` may see on `date` (`YYYY-MM-DD`), or undefined for any
   * other account (AD-19, in cents): the latest snapshot on or before `date` (ties by
   * `createdAt`, then `id`) plus the live transactions, pending or posted, with `postedOn` after
   * that snapshot's `asOf` and up to `date`; 0 is the start when there is no snapshot. It does
   * not check the account's type; `accounts.balanceAsOf` does.
   */
  balanceAsOf(viewer: Viewer, accountId: string, date: string): number | undefined;
  /** Hard-deletes every snapshot of `accountId`; returns how many. Only the household leave. */
  deleteForAccount(accountId: string): number;
}

export const TRANSFER_MATCHES = ["rule", "manual", "auto"] as const;
export type TransferMatch = (typeof TRANSFER_MATCHES)[number];

/** `transfer_group`: links both sides of a transfer between our own accounts. */
export interface TransferGroupRow {
  readonly id: Id<"TransferGroup">;
  readonly matchedBy: TransferMatch;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TransferGroupRepo {
  insert(row: TransferGroupRow): void;
  /** The group, when at least one live transaction in it is visible to `viewer`. */
  find(viewer: Viewer, id: string): TransferGroupRow | undefined;
  /** Deletes the group row; false when absent. Clear its members first (foreign key). */
  delete(id: string): boolean;
  /**
   * The live transactions in the group that `viewer` may see, by ID, and how many other live
   * ones it may not (`hidden`). A soft-deleted member is neither. The caller refuses when
   * `hidden > 0`, so a refusal names nothing about a row the viewer cannot see.
   */
  members(viewer: Viewer, id: string): { rows: TransactionRow[]; hidden: number };
  /**
   * Every live transaction in the group, whatever the viewer, by ID (raw). For upkeep that must
   * reach a member the viewer cannot see, such as unlinking a survivor when its other side is
   * deleted. A use-case read on this port; never behind `SystemViewer` on the HTTP path (AD-6),
   * and not part of `ReadRepos`.
   */
  upkeepMembers(id: string): TransactionRow[];
  /**
   * The IDs of the groups with a transaction, live or deleted, in account `accountId`, by ID.
   * For the household leave, which dissolves them.
   */
  idsInAccount(accountId: string): string[];
}

export const CATEGORY_GROUP_KINDS = ["income", "expense", "transfer"] as const;
export type CategoryGroupKind = (typeof CATEGORY_GROUP_KINDS)[number];

/** `category_group`: a report group of categories. Never soft-deleted. */
export interface CategoryGroupRow {
  readonly id: Id<"CategoryGroup">;
  readonly name: string;
  readonly kind: CategoryGroupKind;
  readonly sort: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CategoryGroupRepo {
  insert(row: CategoryGroupRow): void;
  /** Overwrites name, kind, sort and `updatedAt` of the group with `row.id`; throws when absent. */
  update(row: CategoryGroupRow): void;
  find(viewer: Viewer, id: string): CategoryGroupRow | undefined;
  /** By `sort`, then name. */
  list(viewer: Viewer): CategoryGroupRow[];
}

/** `category`: a leaf category. */
export interface CategoryRow {
  readonly id: Id<"Category">;
  readonly groupId: Id<"CategoryGroup">;
  readonly name: string;
  readonly isFixedCost: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CategoryRepo {
  insert(row: CategoryRow): void;
  /** Overwrites group, name, fixed-cost flag and `updatedAt` of the live category; throws when absent. */
  update(row: CategoryRow): void;
  find(viewer: Viewer, id: string): CategoryRow | undefined;
  /** Live categories by name. */
  list(viewer: Viewer): CategoryRow[];
  softDelete(id: string, at: string): boolean;
}

/** `tax_category`: an ATO deduction label. */
export interface TaxCategoryRow {
  readonly id: Id<"TaxCategory">;
  readonly code: string;
  readonly label: string;
  /** Basis points, 0 to 10000. */
  readonly defaultDeductibleBp: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TaxCategoryRepo {
  insert(row: TaxCategoryRow): void;
  /** Overwrites code, label, default share and `updatedAt` of the tax category; throws when absent. */
  update(row: TaxCategoryRow): void;
  find(viewer: Viewer, id: string): TaxCategoryRow | undefined;
  /** By code. */
  list(viewer: Viewer): TaxCategoryRow[];
}

/**
 * Tags, activities, payees and aliases carry a scope (AD-18): `scopePersonId` null is shared,
 * otherwise the row is that person's alone. The account a scoped row came from is stored but
 * never part of a row type; `insert` takes it as its second argument. A system viewer sees every
 * scope; a person sees shared rows and their own. A live name is unique per scope.
 */
export interface ScopedRows {
  readonly scopePersonId: Id<"Person"> | null;
}

/** `tag`: a free-form label. */
export interface TagRow extends ScopedRows {
  readonly id: Id<"Tag">;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** `split_tag`: one tag on one split. */
export interface SplitTagRow {
  readonly splitId: Id<"Split">;
  readonly tagId: Id<"Tag">;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TagRepo {
  insert(row: TagRow, originAccountId: Id<"Account"> | null): void;
  find(viewer: Viewer, id: string): TagRow | undefined;
  list(viewer: Viewer): TagRow[];
  /**
   * Overwrites the mutable fields and `updatedAt` of the live row with `row.id` when `viewer`
   * may see it; false (changing nothing) otherwise. Scope and origin never change.
   */
  update(viewer: Viewer, row: TagRow): boolean;
  /** Soft-deletes a live row `viewer` may see; false when there is none. */
  softDelete(viewer: Viewer, id: string, at: string): boolean;
  /** The origin account stored with a row `viewer` may see: non-null only for a private origin. */
  originOf(viewer: Viewer, id: string): Id<"Account"> | null | undefined;
  /**
   * Makes `tagIds` the tag set of a split among the tags `viewer` can see (live, in scope):
   * other visible tags are detached, missing ones attached at `at`. Tags the viewer cannot see
   * stay on the split untouched.
   */
  replaceForSplit(viewer: Viewer, splitId: string, tagIds: readonly string[], at: string): void;
  /** The tags on a split, for a split whose transaction `viewer` may see; only tags in scope. */
  listForSplit(viewer: Viewer, splitId: string): TagRow[];
  /**
   * The same for many splits in one read: one entry per (split, tag), by split ID, then tag name
   * and ID. Splits of a transaction `viewer` may not see, and tags out of scope, are absent.
   */
  listForSplits(viewer: Viewer, splitIds: readonly string[]): SplitTagged[];
  /**
   * Hard-deletes every tag scoped to `personId`, live or deleted, with its `split_tag` rows;
   * returns how many tags. Only the household leave calls it.
   */
  deleteScopedTo(personId: string): number;
}

/** One tag on one split, from `TagRepo.listForSplits`. */
export interface SplitTagged {
  readonly splitId: Id<"Split">;
  readonly tag: TagRow;
}

/** `activity`: a trip or event. */
export interface ActivityRow extends ScopedRows {
  readonly id: Id<"Activity">;
  readonly name: string;
  /** `YYYY-MM-DD`, or null. */
  readonly startsOn: string | null;
  readonly endsOn: string | null;
  readonly budgetCents: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ActivityRepo {
  insert(row: ActivityRow, originAccountId: Id<"Account"> | null): void;
  find(viewer: Viewer, id: string): ActivityRow | undefined;
  list(viewer: Viewer): ActivityRow[];
  /**
   * Overwrites the mutable fields and `updatedAt` of the live row with `row.id` when `viewer`
   * may see it; false (changing nothing) otherwise. Scope and origin never change.
   */
  update(viewer: Viewer, row: ActivityRow): boolean;
  /** Soft-deletes a live row `viewer` may see; false when there is none. */
  softDelete(viewer: Viewer, id: string, at: string): boolean;
  /** The origin account stored with a row `viewer` may see: non-null only for a private origin. */
  originOf(viewer: Viewer, id: string): Id<"Account"> | null | undefined;
  /**
   * Hard-deletes every activity scoped to `personId`, live or deleted, clearing the `activityId`
   * of the splits that name one (their `updatedAt` stays); returns how many activities. Only
   * the household leave calls it.
   */
  deleteScopedTo(personId: string): number;
}

/** `payee`: a clean merchant identity. */
export interface PayeeRow extends ScopedRows {
  readonly id: Id<"Payee">;
  readonly name: string;
  readonly websiteUrl: string | null;
  /** No foreign key until attachments exist. */
  readonly logoAttachmentId: string | null;
  readonly defaultCategoryId: Id<"Category"> | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A scoped row as it was, with the origin account stored for it, for the audit of a cascade. */
export interface ScopedBefore<R> {
  readonly before: R;
  readonly originAccountId: Id<"Account"> | null;
}

export interface PayeeRepo {
  insert(row: PayeeRow, originAccountId: Id<"Account"> | null): void;
  /**
   * Clears `defaultCategoryId` on every live payee that has `categoryId`, whatever its scope
   * (a household-wide cascade of a category delete). Returns the payees as they were.
   */
  clearDefaultCategory(categoryId: string, at: string): ScopedBefore<PayeeRow>[];
  find(viewer: Viewer, id: string): PayeeRow | undefined;
  list(viewer: Viewer): PayeeRow[];
  /**
   * Overwrites the mutable fields and `updatedAt` of the live row with `row.id` when `viewer`
   * may see it; false (changing nothing) otherwise. Scope and origin never change.
   */
  update(viewer: Viewer, row: PayeeRow): boolean;
  /** Soft-deletes a live row `viewer` may see; false when there is none. */
  softDelete(viewer: Viewer, id: string, at: string): boolean;
  /** The origin account stored with a row `viewer` may see: non-null only for a private origin. */
  originOf(viewer: Viewer, id: string): Id<"Account"> | null | undefined;
  /**
   * Hard-deletes every payee scoped to `personId`, live or deleted; returns how many. The caller
   * has cleared the transactions and deleted the aliases that point at them first (foreign
   * keys). Only the household leave calls it.
   */
  deleteScopedTo(personId: string): number;
}

export const ALIAS_MATCH_KINDS = ["exact", "contains", "prefix", "regex"] as const;
export type AliasMatchKind = (typeof ALIAS_MATCH_KINDS)[number];

/** `payee_alias`: a raw-description pattern that maps to a payee. */
export interface PayeeAliasRow extends ScopedRows {
  readonly id: Id<"PayeeAlias">;
  readonly pattern: string;
  readonly matchKind: AliasMatchKind;
  readonly payeeId: Id<"Payee">;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PayeeAliasRepo {
  insert(row: PayeeAliasRow, originAccountId: Id<"Account"> | null): void;
  /**
   * Soft-deletes every live alias of `payeeId`, whatever its scope (a cascade of a payee
   * delete). Returns the aliases as they were.
   */
  softDeleteForPayee(payeeId: string, at: string): ScopedBefore<PayeeAliasRow>[];
  find(viewer: Viewer, id: string): PayeeAliasRow | undefined;
  list(viewer: Viewer): PayeeAliasRow[];
  /**
   * Overwrites the mutable fields and `updatedAt` of the live row with `row.id` when `viewer`
   * may see it; false (changing nothing) otherwise. Scope and origin never change.
   */
  update(viewer: Viewer, row: PayeeAliasRow): boolean;
  /** Soft-deletes a live row `viewer` may see; false when there is none. */
  softDelete(viewer: Viewer, id: string, at: string): boolean;
  /** The origin account stored with a row `viewer` may see: non-null only for a private origin. */
  originOf(viewer: Viewer, id: string): Id<"Account"> | null | undefined;
  /**
   * Hard-deletes every alias scoped to `personId`, and every alias of a payee scoped to
   * `personId`, whatever its own scope; live or deleted. Returns how many. Only the household
   * leave calls it.
   */
  deleteScopedTo(personId: string): number;
}

export const RULE_ORIGINS = ["user", "correction", "llm_suggested"] as const;
export type RuleOrigin = (typeof RULE_ORIGINS)[number];

/** `rule`: deterministic categorisation rule. */
export interface RuleRow extends ScopedRows {
  readonly id: Id<"Rule">;
  readonly name: string;
  readonly priority: number;
  readonly conditions: string;
  readonly actions: string;
  readonly origin: RuleOrigin;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RuleRepo {
  insert(row: RuleRow, originAccountId: Id<"Account"> | null): void;
  find(viewer: Viewer, id: string): RuleRow | undefined;
  list(viewer: Viewer): RuleRow[];
  /**
   * Overwrites the mutable fields and `updatedAt` of the live row with `row.id` when `viewer`
   * may see it; false (changing nothing) otherwise. Scope and origin never change.
   */
  update(viewer: Viewer, row: RuleRow): boolean;
  /** Soft-deletes a live row `viewer` may see; false when there is none. */
  softDelete(viewer: Viewer, id: string, at: string): boolean;
  /** The origin account stored with a row `viewer` may see: non-null only for a private origin. */
  originOf(viewer: Viewer, id: string): Id<"Account"> | null | undefined;
  /**
   * Hard-deletes every rule scoped to `personId`, live or deleted; returns how many. Only the household
   * leave calls it.
   */
  deleteScopedTo(personId: string): number;
}

export const SUGGESTION_SOURCES = ["llm", "activity", "rule_offer"] as const;
export type SuggestionSource = (typeof SUGGESTION_SOURCES)[number];

export const SUGGESTION_OUTCOMES = ["open", "accepted", "superseded", "rejected"] as const;
export type SuggestionOutcome = (typeof SUGGESTION_OUTCOMES)[number];

/** One `suggestion` row proposed by an LLM or heuristic (AD-10). */
export interface SuggestionRow {
  readonly id: Id<"Suggestion">;
  readonly accountId: Id<"Account">;
  readonly transactionId: Id<"Transaction">;
  readonly splitId: Id<"Split">;
  readonly source: SuggestionSource;
  readonly field: string;
  readonly suggestedValue: string;
  readonly payeeName: string | null;
  readonly websiteDomain: string | null;
  readonly taxCategoryId: Id<"TaxCategory"> | null;
  readonly activityId: Id<"Activity"> | null;
  readonly confidence: number | null;
  readonly model: string | null;
  readonly promptVersion: string | null;
  readonly outcome: SuggestionOutcome;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

/** Past categorised transaction returned as a few-shot example from public accounts. */
export interface FewShotExample {
  readonly transactionId: string;
  readonly description: string;
  readonly amountCents: number;
  readonly postedOn: string;
  readonly categoryId: string;
  readonly categoryName?: string | undefined;
  readonly payeeName?: string | null | undefined;
}

export interface SuggestionRepo {
  insert(row: SuggestionRow): void;
  insertMany(rows: readonly SuggestionRow[]): void;
  findOpenForSplit(splitId: string, field: string): SuggestionRow | undefined;
  listOpenForSplit(viewer: Viewer, splitId: string): SuggestionRow[];
  listForTransaction(viewer: Viewer, transactionId: string): SuggestionRow[];
  listOpenForAccount(viewer: Viewer, accountId: string): SuggestionRow[];
  resolveOpen(splitId: string, field: string, outcome: SuggestionOutcome, at: string): boolean;
  findFewShot(viewer: Viewer, today: string, query: string, limit?: number): FewShotExample[];
}

/** `pay_anchor`: each person's pay cadence and deposit account (AD-14, AD-22, AD-25). */
export interface PayAnchorRow {
  readonly id: Id<"PayAnchor">;
  readonly personId: Id<"Person">;
  readonly accountId: Id<"Account">;
  readonly cadence: "fortnightly" | "monthly";
  readonly dayOfMonth: number | null;
  /** YYYY-MM-DD */
  readonly anchorDate: string | null;
  readonly alignment: "calendar" | "deposit";
  readonly expectedNetCents: number | null;
  readonly expectedGrossCents: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PayAnchorRepo {
  insert(row: PayAnchorRow): void;
  update(row: PayAnchorRow): void;
  findByPersonId(viewer: Viewer, personId: Id<"Person">): PayAnchorRow | undefined;
  findHouseholdAnchor(): PayAnchorRow | undefined;
  listVisible(viewer: Viewer): readonly PayAnchorRow[];
  /**
   * The anchors whose deposit account is live and non-private — the ones both partners see —
   * whoever asks (AD-28). The planner's take-home comes from here, so one partner's private
   * pay account can never move the other's figures.
   */
  listShared(): readonly PayAnchorRow[];
  deleteForPerson(personId: Id<"Person">): void;
}

/**
 * `forecast_assumption`: one person's editable forecast rates as integer basis points
 * (0..10000). Only the person sees their own row (AD-22).
 */
export interface ForecastAssumptionRow {
  readonly personId: Id<"Person">;
  /** Share of pay saved, in basis points. */
  readonly savingsRateBps: number;
  readonly returnLowBps: number;
  readonly returnMidBps: number;
  readonly returnHighBps: number;
  /** Employer superannuation contribution rate, in basis points. */
  readonly superRateBps: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * `forecast_assumption_mortgage`: one per-loan forecast selection. A row present means that
 * `home_loan` is paid down in the projection; `countOffset` says whether its offset balances
 * are netted (AD-22: only the person sees these rows). The editable terms are the
 * `mortgageSchedule` shape: a loan without complete terms (either side null) is held flat.
 */
export interface ForecastAssumptionMortgageRow {
  readonly personId: Id<"Person">;
  readonly accountId: Id<"Account">;
  readonly countOffset: boolean;
  /** Annual rate as a decimal-string percent (`"6.175"` is 6.175% p.a.); null = no terms. */
  readonly annualRatePercent: string | null;
  /** Nominal monthly repayment in positive cents; null = no terms. */
  readonly monthlyRepaymentCents: number | null;
}

export interface ForecastAssumptionRepo {
  /**
   * The person's stored assumptions row, or undefined when nothing is stored. Throws when
   * given no viewer; a person viewer only ever sees their own row (AD-22).
   */
  get(viewer: Viewer, personId: Id<"Person">): ForecastAssumptionRow | undefined;
  upsert(row: ForecastAssumptionRow): void;
  /**
   * The loans the person's projection pays down. Throws when given no viewer; a person viewer
   * only ever sees their own selections (AD-22).
   */
  listMortgages(viewer: Viewer, personId: Id<"Person">): readonly ForecastAssumptionMortgageRow[];
  /** Replaces the person's mortgage selections wholesale (delete then insert) in the transaction. */
  replaceMortgages(personId: Id<"Person">, rows: readonly ForecastAssumptionMortgageRow[]): void;
}

/** The repayment cadences a loan's terms may carry; the projection converts each to a monthly equivalent. */
export const REPAYMENT_CADENCES = ["weekly", "fortnightly", "monthly"] as const;
export type RepaymentCadence = (typeof REPAYMENT_CADENCES)[number];

/** The loan types a loan's terms may carry. */
export const LOAN_TYPES = [
  "principal_and_interest",
  "interest_only",
  "line_of_credit",
  "other",
] as const;
export type LoanType = (typeof LOAN_TYPES)[number];

/** Where a period's interest figure came from. */
export const LOAN_INTEREST_SOURCES = ["user", "statement"] as const;
export type LoanInterestSource = (typeof LOAN_INTEREST_SOURCES)[number];

/**
 * `loan_terms`: one loan account's contract terms. There is no nominal-rate column — the
 * starting rate is the loan's first `loan_rate_change` row (effective from `start_on`).
 */
export interface LoanTermsRow {
  readonly accountId: Id<"Account">;
  readonly lender: string;
  readonly loanType: LoanType;
  /** The amount borrowed, positive cents. */
  readonly borrowedCents: number;
  /** `YYYY-MM-DD`, the date of the first repayment. */
  readonly startOn: string;
  readonly termMonths: number;
  /** The real per-period repayment for `repaymentCadence`, positive cents. */
  readonly repaymentCents: number;
  readonly repaymentCadence: RepaymentCadence;
  /** The lender's comparison rate as a decimal-string percent; null when not recorded. */
  readonly comparisonRate: string | null;
  /** The contract's yearly additional-repayment cap in cents; null when unlimited/unrecorded. */
  readonly yearlyExtraCapCents: number | null;
  /** The linked offset account; null when the loan has none. */
  readonly offsetAccountId: Id<"Account"> | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** `loan_rate_change`: one step of the loan's nominal rate over time. */
export interface LoanRateChangeRow {
  readonly id: Id<"LoanRateChange">;
  readonly accountId: Id<"Account">;
  /** `YYYY-MM-DD`. */
  readonly effectiveFrom: string;
  /** Annual rate as a decimal-string percent (`"6.175"` is 6.175% p.a., never a float, AD-13). */
  readonly rate: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** `loan_interest_entry`: interest charged for one period, from a statement or typed in. */
export interface LoanInterestEntryRow {
  readonly id: Id<"LoanInterestEntry">;
  readonly accountId: Id<"Account">;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly interestCents: number;
  readonly source: LoanInterestSource;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Loan rows, scoped by the account: every method names an account whose visibility the use
 * case has already proven with `accounts.findVisible` (AD-3).
 */
export interface LoanRepo {
  /** The account's terms, or undefined when none are recorded. */
  findTerms(accountId: Id<"Account">): LoanTermsRow | undefined;
  /** Inserts the terms, or replaces them wholesale when the account already has them. */
  upsertTerms(row: LoanTermsRow): void;
  /** The account's rate changes, oldest `effectiveFrom` first. */
  listRateChanges(accountId: Id<"Account">): readonly LoanRateChangeRow[];
  /** The rate change effective exactly on that day, or undefined. */
  findRateChange(accountId: Id<"Account">, effectiveFrom: string): LoanRateChangeRow | undefined;
  insertRateChange(row: LoanRateChangeRow): void;
  /** The account's entered interest figures, oldest period first. */
  listInterestEntries(accountId: Id<"Account">): readonly LoanInterestEntryRow[];
  /** Adds one entered interest figure; the id is new, so a second insert of it fails. */
  insertInterestEntry(row: LoanInterestEntryRow): void;
  /**
   * The entered figure with that id on this account, or undefined. An id belonging to another
   * account reads as absent, so a use case never learns it exists elsewhere.
   */
  findInterestEntry(
    accountId: Id<"Account">,
    id: Id<"LoanInterestEntry">,
  ): LoanInterestEntryRow | undefined;
  /** Removes the entry with that id; the use case proved ownership through the account first. */
  deleteInterestEntry(id: Id<"LoanInterestEntry">): void;
  /**
   * Remove the account's terms, rate changes and interest entries (an account deletion,
   * which SQLite's uncascaded foreign keys otherwise refuse).
   */
  deleteForAccount(accountId: Id<"Account">): void;
  /**
   * Clear the `offsetAccountId` of every other loan linking to this account, so an account
   * deletion is not held by a reference it never owned.
   */
  clearOffsetTo(accountId: Id<"Account">): void;
}

/**
 * `property`: a dwelling with its value account and optional home loan (AD-22, data model
 * § Accounts). `kind` is `investment` or `home`. Soft-deletes like `account`: a deleted
 * property is visible to nobody and no repository returns it. Money links to it through
 * `split.property_id`.
 */
export interface PropertyRow {
  readonly id: Id<"Property">;
  readonly name: string;
  readonly place: string | null;
  readonly kind: "investment" | "home";
  /** The `property`-type account carrying the value. */
  readonly valueAccountId: Id<"Account">;
  /** The `home_loan` account funding it; null while nothing is attached. */
  readonly loanAccountId: Id<"Account"> | null;
  readonly weeklyRentCents: number | null;
  readonly purchasePriceCents: number | null;
  readonly purchasedOn: string | null;
  readonly costBaseAdjustmentsCents: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Property rows, scoped to the most restrictive of the value and loan accounts (AD-3, AD-22):
 * both must be visible to the viewer, a null loan account scopes on the value account alone.
 */
export interface PropertyRepo {
  /**
   * The property with that id visible to this viewer, or undefined — a property whose loan
   * account is hidden reads as absent, the same as one that does not exist.
   */
  get(viewer: Viewer, id: Id<"Property">): PropertyRow | undefined;
  /** Every property the viewer can see, oldest first. */
  listVisible(viewer: Viewer): readonly PropertyRow[];
  /**
   * Adds one property. The ids must exist and stay live; the use case checked both accounts
   * with `accounts.findVisible` first — the scope rule guards reads, not this insert.
   */
  insert(row: PropertyRow): void;
  /**
   * Upkeep reads and writes for `leaveHousehold`, unscoped like `accounts.ownedBy`: the leave
   * sweeps data no viewer may see. Properties anchored on this account — as their value
   * account or as their loan account (AD-22).
   */
  listForAccount(accountId: Id<"Account">): readonly PropertyRow[];
  /** Upkeep delete: one property row; splits linking it are cleared by the caller first. */
  deleteRow(id: Id<"Property">): void;
  /** Upkeep clear: properties loaning through this account keep their rows and null the link. */
  clearLoanLink(accountId: Id<"Account">): void;
}

/** `budget`: category or group spending caps (AD-10, AD-22, CAP-4). */
export interface BudgetRow {
  readonly id: Id<"Budget">;
  readonly personId: Id<"Person"> | null;
  readonly categoryId: Id<"Category"> | null;
  readonly categoryGroupId: Id<"CategoryGroup"> | null;
  /** The account the forecast charges its pro-rated spend to; null is the scope's pay deposit account (AD-25). */
  readonly fundingAccountId: Id<"Account"> | null;
  readonly cadence: "fortnight" | "month";
  readonly limitCents: number;
  readonly rollover: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BudgetPeriodSpent {
  readonly start: string; // YYYY-MM-DD
  readonly end: string; // YYYY-MM-DD
  readonly spentCents: number;
}

export interface BudgetRepository {
  insert(row: BudgetRow): void;
  update(row: BudgetRow): void;
  delete(id: Id<"Budget">): boolean;
  findById(viewer: Viewer, id: Id<"Budget">): BudgetRow | undefined;
  listVisible(viewer: Viewer): readonly BudgetRow[];
  calculateSpent(
    viewer: Viewer,
    budget: BudgetRow,
    today: string,
    period: { readonly start: string; readonly end: string },
  ): number;
  calculateHistoricalSpent(
    viewer: Viewer,
    budget: BudgetRow,
    today: string,
    periods: readonly { readonly start: string; readonly end: string }[],
  ): readonly BudgetPeriodSpent[];
  deleteForPerson(personId: Id<"Person">): void;
}

/** `recurring_series`: detected or confirmed bills and income (AD-3, AD-10, AD-25, CAP-5). */
export interface RecurringSeriesRow {
  readonly id: Id<"RecurringSeries">;
  readonly accountId: Id<"Account">;
  readonly payeeId: Id<"Payee">;
  readonly direction: "bill" | "income";
  readonly cadence: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual";
  readonly expectedCents: number;
  readonly toleranceBp: number;
  /** YYYY-MM-DD */
  readonly nextDueOn: string;
  readonly status: "candidate" | "confirmed" | "rejected";
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RecurringSeriesRepo {
  insert(row: RecurringSeriesRow): void;
  update(row: RecurringSeriesRow): void;
  delete(id: Id<"RecurringSeries">): boolean;
  findById(viewer: Viewer, id: Id<"RecurringSeries">): RecurringSeriesRow | undefined;
  listVisible(
    viewer: Viewer,
    filter?: {
      readonly accountId?: Id<"Account">;
      readonly status?: "candidate" | "confirmed" | "rejected";
    },
  ): readonly RecurringSeriesRow[];
  deleteForAccount(accountId: Id<"Account">): void;
}

export type GoalKind = "flexible" | "protected";
export type AllocationStagePolicy = "rescale" | "buffer";
export type GoalRuleSource = "rule" | "shortfall_override";
export type GoalDrawdownReason = "large_purchase" | "shortfall";

export interface GoalRow {
  readonly id: Id<"Goal">;
  readonly personId: Id<"Person"> | null;
  readonly name: string;
  readonly targetCents: number;
  readonly targetDate: string | null;
  readonly priority: number;
  readonly kind: GoalKind;
  readonly isEmergencyFund: boolean;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AllocationStageRow {
  readonly id: Id<"AllocationStage">;
  readonly personId: Id<"Person"> | null;
  readonly name: string;
  readonly sort: number;
  readonly exitGoalId: Id<"Goal"> | null;
  readonly fallbackThresholdBp: number;
  readonly completedSharePolicy: AllocationStagePolicy;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GoalRuleRow {
  readonly id: Id<"GoalRule">;
  readonly goalId: Id<"Goal">;
  readonly stageId: Id<"AllocationStage">;
  readonly shareBp: number;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly source: GoalRuleSource;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GoalAllocationRow {
  readonly id: Id<"GoalAllocation">;
  readonly goalId: Id<"Goal">;
  readonly periodStart: string;
  readonly allocatedCents: number;
  readonly createdAt: string;
}

export interface GoalAllocationRepo {
  insert(row: GoalAllocationRow): void;
  insertMany(rows: readonly GoalAllocationRow[]): void;
  listForGoal(viewer: Viewer, goalId: Id<"Goal">): GoalAllocationRow[];
  listForPeriod(viewer: Viewer, periodStart: string): GoalAllocationRow[];
  sumForGoal(viewer: Viewer, goalId: Id<"Goal">): number;
  deleteForGoal(goalId: Id<"Goal">): void;
}

export interface GoalDrawdownRow {
  readonly id: Id<"GoalDrawdown">;
  readonly personId: Id<"Person"> | null;
  readonly reason: GoalDrawdownReason;
  readonly label: string;
  readonly amountCents: number;
  readonly transactionId: Id<"Transaction"> | null;
  readonly createdBy: Id<"Person">;
  readonly createdAt: string;
  readonly undoneAt: string | null;
}

export interface GoalAdjustmentRow {
  readonly id: Id<"GoalAdjustment">;
  readonly drawdownId: Id<"GoalDrawdown">;
  readonly goalId: Id<"Goal">;
  readonly amountCents: number;
}

export interface GoalDrawdownRepo {
  insert(row: GoalDrawdownRow): void;
  findById(viewer: Viewer, id: Id<"GoalDrawdown">): GoalDrawdownRow | undefined;
  listActiveForPool(viewer: Viewer, pool: "shared" | string): GoalDrawdownRow[];
  listForPool(viewer: Viewer, pool: "shared" | string): GoalDrawdownRow[];
  listForGoal(viewer: Viewer, goalId: Id<"Goal">): GoalDrawdownRow[];
  markUndone(id: Id<"GoalDrawdown">, undoneAt: string): boolean;
  deleteForPerson(personId: Id<"Person">): void;
}

export interface GoalAdjustmentRepo {
  insert(row: GoalAdjustmentRow): void;
  insertMany(rows: readonly GoalAdjustmentRow[]): void;
  listForDrawdown(viewer: Viewer, drawdownId: Id<"GoalDrawdown">): GoalAdjustmentRow[];
  listActiveForGoal(viewer: Viewer, goalId: Id<"Goal">): GoalAdjustmentRow[];
  listActiveForPool(viewer: Viewer, pool: "shared" | string): GoalAdjustmentRow[];
  sumActiveForGoal(viewer: Viewer, goalId: Id<"Goal">): number;
  deleteForDrawdown(drawdownId: Id<"GoalDrawdown">): void;
}

export interface PlanningSettingRow {
  readonly id: Id<"PlanningSetting">;
  readonly personId: Id<"Person"> | null;
  readonly largeWithdrawalThresholdCents: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GoalRepo {
  insert(row: GoalRow): void;
  update(row: GoalRow): boolean;
  delete(id: Id<"Goal">): boolean;
  findById(viewer: Viewer, id: Id<"Goal">): GoalRow | undefined;
  listVisible(viewer: Viewer): GoalRow[];
  /**
   * The household's own goals — `personId IS NULL` — whoever asks (AD-28). A shared goal is
   * the same row for both partners; a personal goal is not shared data and never appears.
   */
  listShared(): GoalRow[];
  deleteForPerson(personId: Id<"Person">): void;
}

export interface AllocationStageRepo {
  insert(row: AllocationStageRow): void;
  update(row: AllocationStageRow): boolean;
  delete(id: Id<"AllocationStage">): boolean;
  findById(viewer: Viewer, id: Id<"AllocationStage">): AllocationStageRow | undefined;
  listVisible(viewer: Viewer): AllocationStageRow[];
  deleteForPerson(personId: Id<"Person">): void;
}

export interface GoalRuleRepo {
  insert(row: GoalRuleRow): void;
  update(row: GoalRuleRow): boolean;
  delete(id: Id<"GoalRule">): boolean;
  findById(viewer: Viewer, id: Id<"GoalRule">): GoalRuleRow | undefined;
  listForStage(viewer: Viewer, stageId: Id<"AllocationStage">): GoalRuleRow[];
  listVisible(viewer: Viewer): GoalRuleRow[];
  deleteForGoal(goalId: Id<"Goal">): void;
  deleteForStage(stageId: Id<"AllocationStage">): void;
}

export interface PlanningSettingRepo {
  get(viewer: Viewer, personId: Id<"Person"> | null): PlanningSettingRow | undefined;
  upsert(row: PlanningSettingRow): void;
  deleteForPerson(personId: Id<"Person">): void;
}

/**
 * `recovery_bundle`: the recovery bundle the household confirmed it stored safely (story 1.17).
 * Only its id, never a secret.
 */
export interface RecoveryBundleRow {
  /** The bundle's id, as `PANGOLIN_RECOVERY_BUNDLE_ID` and the printed bundle give it. */
  readonly bundleId: string;
  /** UTC ISO-8601 timestamp. */
  readonly confirmedAt: string;
}

/** The single `recovery_bundle` row, absent until the first confirmation. */
export interface RecoveryBundleRepo {
  get(): RecoveryBundleRow | undefined;
  /** Inserts or replaces the row. */
  set(row: RecoveryBundleRow): void;
}

export interface HouseholdSettingsRepo {
  get(): HouseholdSettingsRow;
  update(row: HouseholdSettingsRow): void;
}

export interface PersonRepo {
  insert(row: PersonRow): void;
  /** The active person linked to login `userId`, if any. */
  findByUserId(userId: string): PersonRow | undefined;
  /** Active (not deleted) people, oldest first. */
  listActive(): PersonRow[];
  /** Active people with a login, oldest first, with the login's email (from `auth_user`). */
  listLogins(): LoginRow[];
  /**
   * Marks the active person `id` as left: sets `deleted_at` and `updated_at` to `at`. False,
   * changing nothing, when there is no such active person. The row stays, so what names it
   * (an owner row, a `performed_by`) still reads as a former member.
   */
  markLeft(id: Id<"Person">, at: string): boolean;
}

export interface PersonPreferenceRepo {
  get(personId: string): PersonPreferenceRow | undefined;
  upsert(row: {
    readonly personId: Id<"Person">;
    readonly theme: ThemeName;
    readonly mode: ThemeMode;
    readonly createdAt: string;
    readonly updatedAt: string;
  }): PersonPreferenceRow;
  deleteForPerson(personId: string): void;
}

/** An active person with a login, as the server console lists them. */
export interface LoginRow {
  readonly personId: Id<"Person">;
  readonly displayName: string;
  readonly email: string;
}

/** `setup_link`: a one-time sign-up link. Only the token's hash is stored. */
export interface SetupLinkRow {
  readonly id: Id<"SetupLink">;
  /** SHA-256 of the token, hex. */
  readonly tokenHash: string;
  /** `cli`, or `person:<id>` for a partner invite. */
  readonly issuedBy: string;
  /** UTC ISO-8601 timestamp. */
  readonly createdAt: string;
  /** UTC ISO-8601 timestamp, 24 h after `createdAt`. */
  readonly expiresAt: string;
  /** UTC ISO-8601 timestamp, or null while unused. */
  readonly usedAt: string | null;
}

export interface SetupLinkRepo {
  insert(row: SetupLinkRow): void;
  findByTokenHash(tokenHash: string): SetupLinkRow | undefined;
  /** Sets `usedAt` on an unused link. Returns false, changing nothing, when it was already used. */
  markUsed(id: Id<"SetupLink">, usedAt: string): boolean;
  /** True when some unused link expires after `now`. */
  hasLive(now: string): boolean;
  /** Unused links that expire after `now`, oldest first. */
  listLive(now: string): SetupLinkRow[];
  /** Ends an unused link at `at` (sets `expiresAt`). False when it was already used. */
  expire(id: Id<"SetupLink">, at: string): boolean;
}

/** What a login has enrolled besides its password. */
export interface UserEnrolment {
  /** TOTP confirmed (`auth_user.two_factor_enabled`). */
  readonly totp: boolean;
  readonly passkeys: number;
}

/** better-auth's users (`auth_user`). better-auth writes them; `identity` only reads them. */
export interface UserRepo {
  count(): number;
  /** Undefined when there is no such user. */
  enrolment(userId: string): UserEnrolment | undefined;
}

/** `recovery_code`: one of a person's one-time recovery codes. Only the code's hash is stored. */
export interface RecoveryCodeRow {
  readonly id: Id<"RecoveryCode">;
  readonly personId: Id<"Person">;
  /** SHA-256 of the normalised code (10 characters, no hyphen), hex. */
  readonly codeHash: string;
  /** UTC ISO-8601 timestamp. */
  readonly createdAt: string;
  /** UTC ISO-8601 timestamp, or null while unused. */
  readonly usedAt: string | null;
}

export interface RecoveryCodeCounts {
  /** Every code the person has, used or not. Zero means none were ever issued (or all cleared). */
  readonly total: number;
  readonly unused: number;
}

export interface RecoveryCodeRepo {
  insert(row: RecoveryCodeRow): void;
  /** The person's unused code with `codeHash`, if any. */
  findUnused(personId: Id<"Person">, codeHash: string): RecoveryCodeRow | undefined;
  /** Sets `usedAt` on an unused code. False, changing nothing, when it was already used. */
  markUsed(id: Id<"RecoveryCode">, usedAt: string): boolean;
  /** Deletes the person's unused codes; returns how many. */
  deleteUnused(personId: Id<"Person">): number;
  /** Deletes every code the person has; returns how many. */
  deleteAll(personId: Id<"Person">): number;
  counts(personId: Id<"Person">): RecoveryCodeCounts;
}

/** `re_enrolment_link`: a partner-assisted (or CLI) re-enrolment link. Only the hash is stored. */
export interface ReEnrolmentLinkRow {
  readonly id: Id<"ReEnrolmentLink">;
  /** The person whose access the link resets. */
  readonly personId: Id<"Person">;
  /** `person:<id>` (the partner) or `cli:reset-user`. */
  readonly issuedBy: string;
  /** SHA-256 of the token, hex. */
  readonly tokenHash: string;
  /** UTC ISO-8601 timestamp. */
  readonly createdAt: string;
  /** UTC ISO-8601 timestamp, 24 h after `createdAt` unless revoked earlier. */
  readonly expiresAt: string;
  /** UTC ISO-8601 timestamp, or null while unused. */
  readonly usedAt: string | null;
}

export interface ReEnrolmentLinkRepo {
  insert(row: ReEnrolmentLinkRow): void;
  findByTokenHash(tokenHash: string): ReEnrolmentLinkRow | undefined;
  findById(id: string): ReEnrolmentLinkRow | undefined;
  /** Sets `usedAt` on an unused link. False, changing nothing, when it was already used. */
  markUsed(id: Id<"ReEnrolmentLink">, usedAt: string): boolean;
  /** The person's unused links that expire after `now`, oldest first. */
  listLive(personId: Id<"Person">, now: string): ReEnrolmentLinkRow[];
  /** Ends an unused link at `at` (sets `expiresAt`). False when it was already used. */
  expire(id: Id<"ReEnrolmentLink">, at: string): boolean;
}

/**
 * better-auth's credential rows for one login, cleared by account recovery (story 1.6). The
 * `identity` use cases write them here, inside their own transaction, so the clearing and its
 * audit commit together.
 */
export interface CredentialRepo {
  /** Deletes every passkey of the login; returns how many. */
  deletePasskeys(userId: string): number;
  /** Deletes the login's TOTP secret and turns two-factor off. True when it was on or set up. */
  disableTwoFactor(userId: string): boolean;
  /** Deletes every session of the login; returns how many. */
  revokeSessions(userId: string): number;
  /**
   * Replaces the password hash (better-auth's format) of the login's email-and-password account,
   * stamping `updated_at` with `at`. False when the login has no such account.
   */
  setPasswordHash(userId: string, passwordHash: string, at: string): boolean;
}

/** One `login_attempt` row: a password or TOTP attempt for a lower-cased email. */
export interface LoginAttemptRow {
  readonly email: string;
  /** UTC ISO-8601 timestamp. */
  readonly at: string;
  /** True when the attempt ended in a session. */
  readonly ok: boolean;
}

export interface LoginAttemptRepo {
  insert(row: LoginAttemptRow): void;
  /** Attempts for `email` at or after `since`, oldest first. */
  listSince(email: string, since: string): LoginAttemptRow[];
  /** Deletes every attempt (any email) before `before`. */
  deleteBefore(before: string): void;
  /** Deletes the newest failed attempt for `email`, if any (a provisional failure released). */
  deleteNewestFailure(email: string): void;
}

/** An audit row as a read returns it (AD-4): hidden names are already removed from the JSON. */
export interface AuditView extends AuditRow {
  /**
   * The date a transaction name in `before`/`after` stays hidden from this viewer, or null.
   * While set, the SQL has nulled `descriptionRaw`, `payeeId`, `fingerprint` and `externalId`
   * where the JSON has them (never adding one). Hidden or not, a `payeeId` naming a payee
   * the viewer may not see (another person's scoped one) is nulled too, and JSON that is not
   * valid comes back null.
   */
  readonly hiddenUntil: string | null;
}

/** One owner of an account in an audit row's owner list. */
export interface AuditedOwner {
  readonly personId: string;
  readonly shareBp: number;
}

/** An `update` audit row of an account, read for its owner lists. */
export interface OwnerChange {
  readonly id: Id<"AuditLog">;
  /** UTC ISO-8601 timestamp of the change. */
  readonly at: string;
  /** `person:<id>`, `job:<kind>` or `cli:<command>`. */
  readonly actor: string;
  readonly before: readonly AuditedOwner[];
  readonly after: readonly AuditedOwner[];
}

export interface AuditRepo {
  append(row: AuditRow): void;
  /**
   * The account's `update` audit rows that `viewer` may see and that carry an owner list in both
   * `before` and `after` (rows without one are left out), oldest first (by `at`, then `id`). It
   * returns every such row, whether or not the owners changed. Throws when given no viewer.
   */
  ownerChanges(viewer: Viewer, accountId: string): OwnerChange[];
  /**
   * The audit rows `viewer` may see, oldest first: rows with no scope, rows of an account the
   * viewer can see and rows scoped to the viewer. Throws when given no viewer.
   */
  listVisible(viewer: Viewer, today: string): AuditView[];
  /**
   * Scopes the account's unscoped audit rows recorded while it was private to `personId`: the
   * rows after its most recent `set_privacy` row that switched it from public to private (before
   * `isPrivate: false`, after `isPrivate: true`; by `at`, then `id`), or all its rows when there
   * is none (it was created private). Rows from a
   * joint period stay unscoped. Sets `person_id` only, never the content. Write-only.
   */
  scopeToPerson(accountId: string, personId: string): void;
  /**
   * Hard-deletes every audit row carrying `accountId`; returns how many. Write-only, for the
   * household leave: the audit trail is append-only everywhere else.
   */
  deleteForAccount(accountId: string): number;
  /**
   * Hard-deletes every audit row scoped to `personId` (`person_id`); returns how many.
   * Write-only, for the household leave.
   */
  deleteForPerson(personId: string): number;
}

export const IMPORT_BATCH_STATUSES = ["staged", "ready", "committed", "failed"] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

export const IMPORT_ROW_STATUSES = ["staged", "committed", "set_aside", "discarded"] as const;
export type ImportRowStatus = (typeof IMPORT_ROW_STATUSES)[number];

export type ReconcileStatus = "ok" | "gap" | "unavailable";

export interface ImportBatchRow {
  readonly id: Id<"ImportBatch">;
  readonly accountId: Id<"Account">;
  readonly source: string;
  readonly fileSha256: string;
  readonly rowCount: number;
  readonly newCount: number;
  readonly dupCount: number;
  readonly status: ImportBatchStatus;
  /** Who imported the batch (the viewer; a hand-off's recipient); null for the system or a batch from before migration 0018. */
  readonly importedByPersonId: Id<"Person"> | null;
  /** When the batch was undone (`undoImportBatch`); null while it stands. */
  readonly undoneAt: string | null;
  /** The balance check of the file (`reconcileStatement`); null on a batch from before migration 0019. */
  readonly reconcileStatus: ReconcileStatus | null;
  /** The size of a broken balance chain in cents; 0 unless `reconcileStatus` is `gap`; null before 0019. */
  readonly reconcileGapCents: number | null;
  /**
   * The balance before the file's oldest balanced row, and the printed balance of its newest;
   * set only when `reconcileStatus` is `ok` (null for `gap`, `unavailable`, and batches from
   * before migration 0020).
   */
  readonly openingBalanceCents: number | null;
  readonly closingBalanceCents: number | null;
  /** The earliest and latest `postedOn` of the file's rows; null with no rows, or before 0019. */
  readonly firstPostedOn: string | null;
  readonly lastPostedOn: string | null;
  /**
   * The encrypted statement file behind a PDF batch (AD-21), read only through this row;
   * null for every other source and for batches from before migration 0024.
   */
  readonly attachmentId?: Id<"Attachment"> | null;
  /**
   * A PDF batch's extraction header as JSON (`startDate`, `endDate`, `accountNumberLast4`),
   * kept so Re-check needs no second LLM pass; null unless the source is `statement_pdf`.
   */
  readonly statementMeta?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** An account's import freshness and provenance, derived from its non-undone committed batches. */
export interface LatestImport {
  /** The newest `postedOn` among the live transactions of those batches. */
  readonly through: string;
  /** The newest such batch's `source`. */
  readonly source: string;
  /** The newest such batch's `createdAt`. */
  readonly importedAt: string;
}

export interface ImportRowRow {
  readonly id: Id<"ImportRow">;
  readonly batchId: Id<"ImportBatch">;
  readonly rowNumber: number;
  readonly rawLine: string;
  readonly status: ImportRowStatus;
  readonly reason: string | null;
  readonly proposal?: string | null;
  readonly pdfPage: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ImportBatchRepo {
  insert(row: ImportBatchRow): void;
  find(viewer: Viewer, id: string): ImportBatchRow | undefined;
  findByAccountAndFileSha(
    viewer: Viewer,
    accountId: string,
    fileSha256: string,
  ): ImportBatchRow | undefined;
  updateCountsAndStatus(
    id: string,
    changes: {
      readonly rowCount?: number;
      readonly newCount?: number;
      readonly dupCount?: number;
      readonly status: ImportBatchStatus;
      readonly reconcileStatus?: ReconcileStatus | null;
      readonly reconcileGapCents?: number | null;
      readonly openingBalanceCents?: number | null;
      readonly closingBalanceCents?: number | null;
      readonly firstPostedOn?: string | null;
      readonly lastPostedOn?: string | null;
    },
    at: string,
  ): boolean;
  listVisible(viewer: Viewer, accountId: string): ImportBatchRow[];
  /**
   * The account's committed, non-undone batches, oldest `createdAt` first; empty when the account
   * is not visible to `viewer`.
   */
  listCommittedForAccount(viewer: Viewer, accountId: string): ImportBatchRow[];
  /**
   * Marks a batch undone and tombstones its file hash (`file_sha256` becomes
   * `undone:<batch id>:<old value>`), so the file can be imported again; false when it does not
   * exist or is already undone.
   */
  markUndone(id: string, at: string): boolean;
  /** The IDs of the live (not soft-deleted) transactions with `importId` = `batchId`, by ID. */
  listLiveTransactionIds(batchId: string): string[];
  /**
   * Hard-deletes the account's batches and their rows, as its private account is hard-deleted,
   * and returns the attachment ids the batches linked, so the caller can unlink their files.
   */
  deleteForAccount(accountId: string): Id<"Attachment">[];
  /**
   * The newest live `postedOn` across the account's non-undone committed batches, with the
   * newest such batch's source and creation time; undefined when the account is not visible to
   * `viewer` or no such batch has a live transaction.
   */
  latestImportFor(viewer: Viewer, accountId: string): LatestImport | undefined;
}

export interface ImportRowRepo {
  insert(row: ImportRowRow): void;
  insertMany(rows: readonly ImportRowRow[]): void;
  listForBatch(viewer: Viewer, batchId: string): ImportRowRow[];
  find(viewer: Viewer, id: string): ImportRowRow | undefined;
  updateStatus(id: string, status: ImportRowStatus, at: string, reason?: string | null): boolean;
  updateProposal(id: string, proposal: string | null, at: string): boolean;
  /**
   * The account's batches' rows that still sit `set_aside` with a stored proposal, oldest
   * first (story 14.6: Loan detail counts the open rate-change proposals among these). The
   * viewer must see the account, as in `find`.
   */
  listPendingProposalsForAccount(viewer: Viewer, accountId: string): ImportRowRow[];
}

export const IMPORT_HANDOFF_STATUSES = ["pending", "imported", "dismissed"] as const;
export type ImportHandoffStatus = (typeof IMPORT_HANDOFF_STATUSES)[number];

/** One encrypted file (AD-21), deduplicated by `name`. Holds no statement content. */
export interface AttachmentRow {
  readonly id: Id<"Attachment">;
  /** The HMAC of the content, and the file's name in the store. */
  readonly name: string;
  readonly mime: string;
  readonly bytes: number;
  readonly createdAt: string;
}

/** Write-only: a file is reached through the hand-off or import batch that links it, never by name. */
export interface AttachmentRepo {
  insert(row: AttachmentRow): void;
  findByName(name: string): AttachmentRow | undefined;
  find(id: string): AttachmentRow | undefined;
  /**
   * Deletes the attachment when neither a hand-off nor an import batch links it, returning its
   * store name; undefined when it is still linked or does not exist.
   */
  deleteIfUnlinked(id: string): string | undefined;
}

/** A hand-off (AD-5). `batchId` is the recipient's: only `findForRecipient` returns it. */
export interface ImportHandoffRow {
  readonly id: Id<"ImportHandoff">;
  readonly attachmentId: Id<"Attachment"> | null;
  readonly senderId: Id<"Person">;
  readonly recipientId: Id<"Person">;
  readonly filename: string;
  readonly format: string;
  /** The CSV column mapping as JSON, or null. */
  readonly csvMapping: string | null;
  readonly status: ImportHandoffStatus;
  readonly batchId: Id<"ImportBatch"> | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** What the sender may read of a hand-off: no batch, no account, nothing of the content. */
export interface HandoffStatus {
  readonly id: Id<"ImportHandoff">;
  readonly recipient: Id<"Person">;
  readonly filename: string;
  readonly status: ImportHandoffStatus;
}

export interface ImportHandoffRepo {
  insert(row: ImportHandoffRow): void;
  /** The hand-off only when `viewer` is its recipient (a system viewer reads any). */
  findForRecipient(viewer: Viewer, id: string): ImportHandoffRow | undefined;
  /** The sender's hand-offs as the sender may see them, oldest first. */
  listForSender(viewer: Viewer): HandoffStatus[];
  /** Marks a pending hand-off imported into `batchId`; false when it is not pending. */
  markImported(id: string, batchId: string, at: string): boolean;
  /** Marks a pending hand-off dismissed and clears its attachment link; false when not pending. */
  markDismissed(id: string, at: string): boolean;
  /**
   * Hard-deletes every hand-off sent or received by `personId`; returns each one's ID and the
   * attachment it linked (null once dismissed).
   */
  deleteForPerson(
    personId: string,
  ): { readonly id: string; readonly attachmentId: string | null }[];
}

export type LlmProviderKind = "openai" | "anthropic";

export const LLM_PURPOSES = ["categorise", "pdf_extract", "row_interpret"] as const;
export type LlmPurpose = (typeof LLM_PURPOSES)[number];

/** Full LLM provider record including encrypted API key ciphertext for outbound execution. */
export interface LlmProviderRow {
  readonly id: Id<"LlmProvider">;
  readonly name: string;
  readonly kind: LlmProviderKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKeyCiphertext: string | null;
  readonly apiKeyLast4: string | null;
  readonly isLocal: boolean;
  readonly cloudPdf: boolean;
  readonly cloudRows: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Safe LLM provider read model with ciphertext omitted. */
export interface LlmProviderSafeView {
  readonly id: Id<"LlmProvider">;
  readonly name: string;
  readonly kind: LlmProviderKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKeyLast4: string | null;
  readonly isLocal: boolean;
  readonly cloudPdf: boolean;
  readonly cloudRows: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Assignment linking a purpose to an LLM provider. */
export interface LlmPurposeAssignmentRow {
  readonly purpose: LlmPurpose;
  readonly providerId: Id<"LlmProvider">;
  readonly updatedAt: string;
}

export interface LlmProviderRepo {
  insert(row: LlmProviderRow): void;
  update(row: LlmProviderRow): boolean;
  delete(id: string): boolean;
  findById(id: string): LlmProviderRow | undefined;
  findSafe(id: string): LlmProviderSafeView | undefined;
  listSafe(): LlmProviderSafeView[];
  assignPurpose(purpose: LlmPurpose, providerId: string, updatedAt: string): void;
  findAssignment(purpose: LlmPurpose): LlmPurposeAssignmentRow | undefined;
  listAssignments(): LlmPurposeAssignmentRow[];
  unassignPurpose(purpose: LlmPurpose): boolean;
  findForPurpose(purpose: LlmPurpose): LlmProviderRow | undefined;
  findSafeForPurpose(purpose: LlmPurpose): LlmProviderSafeView | undefined;
}

/**
 * `fy_config` (AD-10): one household-wide value per registered key per financial year — the
 * hand-entered per-FY config (HEM, CGT estimate rate). Keys and value types live in the shared
 * registry (`@pangolin/shared/fy-config`); this row stores the JSON text the registry validates.
 */
export interface FyConfigRow {
  /** The financial year ending this FY (AD-2: 2026 = FY2026). */
  readonly fy: number;
  /** A registered key; the use cases that hold the registry are the only writers. */
  readonly key: string;
  /** The value as JSON text, typed by the registry when read. */
  readonly valueJson: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * `fy_config` (AD-10): household-wide, like `household_settings`, so no viewer is needed to
 * reach a row. Only the `system` module's use cases and the seeder write.
 */
export interface FyConfigRepo {
  get(fy: number, key: string): FyConfigRow | undefined;
  /** The FY's rows, ordered by key. */
  listForFy(fy: number): FyConfigRow[];
  /** Inserts or replaces the value of `(fy, key)`. */
  upsert(row: FyConfigRow): void;
}

/**
 * `home_plan` (story HB-9 entry 7): one saved home-buying plan, shared by both partners
 * (AD-28 — no person scope). Only the planning use cases write, and only ever by insert:
 * a change to a plan is a new row. The three JSON columns carry exactly what the save
 * stores — typed inputs (top-level property choices folded in), the scenario cards, and
 * the headline triple the server recomputed at save time (D4/AD-11's closed list).
 */
export interface HomePlanRow {
  readonly id: string;
  readonly name: string;
  /** Who saved it; provenance only — the row reads identically for both partners. */
  readonly createdBy: string;
  readonly inputsJson: string;
  readonly scenariosJson: string;
  readonly headlineJson: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Soft delete per the data-model convention; no route uses it this entry. */
  readonly deletedAt: string | null;
}

/** `home_plan` (story HB-9 entry 7): insert-only, listed newest-first, shared by both. */
export interface HomePlanRepo {
  insert(row: HomePlanRow): void;
  /** The rows not soft-deleted, newest first (`createdAt`, then `id`). */
  list(): HomePlanRow[];
}

/** Repositories bound to one open transaction. They throw once that transaction has ended. */
export interface TxRepos {
  readonly householdSettings: HouseholdSettingsRepo;
  readonly person: PersonRepo;
  readonly personPreferences: PersonPreferenceRepo;
  readonly users: UserRepo;
  readonly setupLinks: SetupLinkRepo;
  readonly loginAttempts: LoginAttemptRepo;
  readonly recoveryCodes: RecoveryCodeRepo;
  readonly reEnrolmentLinks: ReEnrolmentLinkRepo;
  readonly credentials: CredentialRepo;
  readonly audit: AuditRepo;
  readonly jobs: JobRepo;
  readonly reviewItems: ReviewItemRepo;
  readonly accounts: AccountRepo;
  readonly transactions: TransactionRepo;
  readonly institutions: InstitutionRepo;
  readonly balanceSnapshots: BalanceSnapshotRepo;
  readonly transferGroups: TransferGroupRepo;
  readonly categoryGroups: CategoryGroupRepo;
  readonly categories: CategoryRepo;
  readonly taxCategories: TaxCategoryRepo;
  readonly tags: TagRepo;
  readonly activities: ActivityRepo;
  readonly payees: PayeeRepo;
  readonly payeeAliases: PayeeAliasRepo;
  readonly rules: RuleRepo;
  readonly backups: BackupSnapshotRepo;
  readonly backupVerifications: BackupVerificationRepo;
  readonly recoveryBundle: RecoveryBundleRepo;
  readonly importBatches: ImportBatchRepo;
  readonly importRows: ImportRowRepo;
  readonly attachments: AttachmentRepo;
  readonly importHandoffs: ImportHandoffRepo;
  readonly llmProviders: LlmProviderRepo;
  readonly suggestions: SuggestionRepo;
  readonly payAnchors: PayAnchorRepo;
  readonly forecastAssumptions: ForecastAssumptionRepo;
  readonly loans: LoanRepo;
  readonly properties: PropertyRepo;
  readonly budgets: BudgetRepository;
  readonly recurringSeries: RecurringSeriesRepo;
  readonly goals: GoalRepo;
  readonly stages: AllocationStageRepo;
  readonly goalRules: GoalRuleRepo;
  readonly goalAllocations: GoalAllocationRepo;
  readonly goalDrawdowns: GoalDrawdownRepo;
  readonly goalAdjustments: GoalAdjustmentRepo;
  readonly planningSettings: PlanningSettingRepo;
  readonly fyConfig: FyConfigRepo;
  readonly homePlans: HomePlanRepo;
}

/** The read-only subset of `TxRepos`, for queries. */
export interface ReadRepos {
  readonly householdSettings: Pick<HouseholdSettingsRepo, "get">;
  readonly person: Pick<PersonRepo, "findByUserId" | "listActive" | "listLogins">;
  readonly personPreferences: Pick<PersonPreferenceRepo, "get">;
  readonly users: UserRepo;
  readonly setupLinks: Pick<SetupLinkRepo, "findByTokenHash" | "hasLive">;
  readonly loginAttempts: Pick<LoginAttemptRepo, "listSince">;
  readonly recoveryCodes: Pick<RecoveryCodeRepo, "counts">;
  readonly reEnrolmentLinks: Pick<ReEnrolmentLinkRepo, "findByTokenHash" | "findById">;
  readonly jobs: Pick<
    JobRepo,
    "listDead" | "listPending" | "listRunning" | "countByStatus" | "find" | "firstCreatedAt"
  >;
  readonly audit: Pick<AuditRepo, "listVisible" | "ownerChanges">;
  readonly reviewItems: Pick<ReviewItemRepo, "listOpenFor" | "countSharedVisibleOpen">;
  readonly accounts: Pick<AccountRepo, "findVisible" | "list" | "listShared" | "owners" | "any">;
  readonly transactions: Pick<
    TransactionRepo,
    | "listVisible"
    | "findVisible"
    | "listPage"
    | "summarise"
    | "cashFlowTotals"
    | "flowBreakdown"
    | "propertyMonths"
    | "merchantLeaks"
    | "sharedFigures"
    | "sharedCategorisedSpendCents"
    | "sumSplitCents"
    | "countBefore"
    | "dayNets"
    | "latestPostedOn"
    | "listForDedupe"
    | "findByExternalId"
    | "findByFingerprint"
    | "listTransferCandidates"
  >;
  readonly institutions: Pick<InstitutionRepo, "find" | "list">;
  readonly balanceSnapshots: Pick<BalanceSnapshotRepo, "listVisible" | "balanceAsOf">;
  readonly transferGroups: Pick<TransferGroupRepo, "find">;
  readonly categoryGroups: Pick<CategoryGroupRepo, "find" | "list">;
  readonly categories: Pick<CategoryRepo, "find" | "list">;
  readonly taxCategories: Pick<TaxCategoryRepo, "find" | "list">;
  readonly tags: Pick<TagRepo, "find" | "list" | "listForSplit" | "listForSplits">;
  readonly activities: Pick<ActivityRepo, "find" | "list">;
  readonly payees: Pick<PayeeRepo, "find" | "list">;
  readonly payeeAliases: Pick<PayeeAliasRepo, "find" | "list">;
  readonly rules: Pick<RuleRepo, "find" | "list">;
  readonly backups: Pick<BackupSnapshotRepo, "find" | "latestPushed">;
  readonly backupVerifications: Pick<BackupVerificationRepo, "latest">;
  readonly recoveryBundle: Pick<RecoveryBundleRepo, "get">;
  readonly importBatches: Pick<
    ImportBatchRepo,
    | "find"
    | "findByAccountAndFileSha"
    | "listVisible"
    | "latestImportFor"
    | "listCommittedForAccount"
  >;
  readonly importRows: Pick<
    ImportRowRepo,
    "listForBatch" | "find" | "listPendingProposalsForAccount"
  >;
  readonly importHandoffs: Pick<ImportHandoffRepo, "findForRecipient" | "listForSender">;
  readonly attachments: Pick<AttachmentRepo, "find">;
  readonly llmProviders: Pick<
    LlmProviderRepo,
    | "findById"
    | "findSafe"
    | "listSafe"
    | "findAssignment"
    | "listAssignments"
    | "findForPurpose"
    | "findSafeForPurpose"
  >;
  readonly suggestions: Pick<
    SuggestionRepo,
    | "findOpenForSplit"
    | "listOpenForSplit"
    | "listForTransaction"
    | "listOpenForAccount"
    | "findFewShot"
  >;
  readonly payAnchors: Pick<
    PayAnchorRepo,
    "findByPersonId" | "findHouseholdAnchor" | "listVisible" | "listShared"
  >;
  readonly forecastAssumptions: Pick<ForecastAssumptionRepo, "get" | "listMortgages">;
  readonly loans: Pick<LoanRepo, "findTerms" | "listRateChanges" | "listInterestEntries">;
  readonly properties: Pick<PropertyRepo, "get" | "listVisible">;
  readonly budgets: Pick<
    BudgetRepository,
    "findById" | "listVisible" | "calculateSpent" | "calculateHistoricalSpent"
  >;
  readonly recurringSeries: Pick<RecurringSeriesRepo, "findById" | "listVisible">;
  readonly goals: Pick<GoalRepo, "findById" | "listVisible" | "listShared">;
  readonly stages: Pick<AllocationStageRepo, "findById" | "listVisible">;
  readonly goalRules: Pick<GoalRuleRepo, "findById" | "listForStage" | "listVisible">;
  readonly goalAllocations: Pick<
    GoalAllocationRepo,
    "listForGoal" | "listForPeriod" | "sumForGoal"
  >;
  readonly goalDrawdowns: Pick<
    GoalDrawdownRepo,
    "findById" | "listActiveForPool" | "listForPool" | "listForGoal"
  >;
  readonly goalAdjustments: Pick<
    GoalAdjustmentRepo,
    "listForDrawdown" | "listActiveForGoal" | "listActiveForPool" | "sumActiveForGoal"
  >;
  readonly planningSettings: Pick<PlanningSettingRepo, "get">;
  readonly fyConfig: Pick<FyConfigRepo, "get" | "listForFy">;
  readonly homePlans: Pick<HomePlanRepo, "list">;
}

export interface UnitOfWork {
  /**
   * Runs `fn` synchronously inside one write transaction (`BEGIN IMMEDIATE`). Commits when `fn`
   * returns and rolls back when it throws. Use cases reach this through `write`; only the
   * unaudited `login_attempt` log (`identity/lockout.ts`) opens one directly.
   */
  transaction<T>(fn: (tx: TxRepos) => T): T;
  /** Runs `fn` synchronously inside one read transaction, for a consistent snapshot. */
  read<T>(fn: (repos: ReadRepos) => T): T;
}
