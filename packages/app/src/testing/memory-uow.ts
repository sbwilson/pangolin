// Test support only (not exported from the package): an in-memory `UnitOfWork` with rollback,
// so `app` tests can check transaction behaviour without importing an adapter. The job and
// review-item repositories mirror the SQLite adapter's semantics (partial unique keys, leased
// claims, visibility); `packages/db` tests prove the adapter on real SQLite, and the parity tests
// beside this file (`*-parity.test.ts`, which may import `@pangolin/db`) hold the two together.
import { type FlowAccountType, type FlowKind, flowKind } from "@pangolin/domain";
import type { Id } from "@pangolin/shared";
import { parseSearch, searchMatches } from "../ledger/search-query.ts";
import type {
  AccountOwnerRow,
  AccountRepo,
  AccountRow,
  ActivityRepo,
  ActivityRow,
  AllocationStageRepo,
  AllocationStageRow,
  AttachmentRepo,
  AttachmentRow,
  AuditedOwner,
  AuditRow,
  AuditView,
  BackupSnapshotRepo,
  BackupSnapshotRow,
  BackupVerificationRepo,
  BackupVerificationRow,
  BalanceSnapshotRepo,
  BalanceSnapshotRow,
  BudgetPeriodSpent,
  BudgetRepository,
  BudgetRow,
  CategoryGroupRepo,
  CategoryGroupRow,
  CategoryRepo,
  CategoryRow,
  CredentialRepo,
  FewShotExample,
  FlowBreakdownRow,
  ForecastAssumptionMortgageRow,
  ForecastAssumptionRepo,
  ForecastAssumptionRow,
  FyConfigRepo,
  FyConfigRow,
  GoalAdjustmentRepo,
  GoalAdjustmentRow,
  GoalAllocationRepo,
  GoalAllocationRow,
  GoalDrawdownRepo,
  GoalDrawdownRow,
  GoalRepo,
  GoalRow,
  GoalRuleRepo,
  GoalRuleRow,
  HomePlanRepo,
  HomePlanRow,
  HouseholdSettingsRow,
  ImportBatchRepo,
  ImportBatchRow,
  ImportHandoffRepo,
  ImportHandoffRow,
  ImportRowRepo,
  ImportRowRow,
  InstitutionRepo,
  InstitutionRow,
  JobRepo,
  JobRow,
  LeakMerchantRow,
  LlmProviderRepo,
  LlmProviderRow,
  LlmProviderSafeView,
  LlmPurposeAssignmentRow,
  LoanInterestEntryRow,
  LoanRateChangeRow,
  LoanRepo,
  LoanTermsRow,
  LoginAttemptRepo,
  LoginAttemptRow,
  OwnedAccount,
  OwnerChange,
  PayAnchorRepo,
  PayAnchorRow,
  PayeeAliasRepo,
  PayeeAliasRow,
  PayeeRepo,
  PayeeRow,
  PersonPreferenceRepo,
  PersonPreferenceRow,
  PersonRepo,
  PersonRow,
  PlanningSettingRepo,
  PlanningSettingRow,
  PropertyMonthRow,
  PropertyRepo,
  PropertyRow,
  RecoveryBundleRow,
  RecoveryCodeRepo,
  RecoveryCodeRow,
  RecurringSeriesRepo,
  RecurringSeriesRow,
  ReEnrolmentLinkRepo,
  ReEnrolmentLinkRow,
  ReviewItemRepo,
  ReviewItemRow,
  RuleRepo,
  RuleRow,
  ScopedReference,
  SetupLinkRepo,
  SetupLinkRow,
  SplitRow,
  SplitTagged,
  SplitTagRow,
  SuggestionRepo,
  SuggestionRow,
  TagRepo,
  TagRow,
  TaxCategoryRepo,
  TaxCategoryRow,
  TransactionCursor,
  TransactionFilter,
  TransactionRepo,
  TransactionRow,
  TransferGroupRepo,
  TransferGroupRow,
  TxRepos,
  UnitOfWork,
  UserEnrolment,
  UserRepo,
  VisibleTransaction,
} from "../ports/unit-of-work.ts";
import {
  ACCOUNT_TYPES,
  BALANCE_SOURCES,
  CATEGORY_GROUP_KINDS,
  INSTITUTION_KINDS,
  LLM_PURPOSES,
  RULE_ORIGINS,
  SPLIT_SOURCES,
  TRANSFER_MATCHES,
} from "../ports/unit-of-work.ts";
import type { Viewer } from "../viewer.ts";

export interface MemoryState {
  settings: HouseholdSettingsRow;
  people: PersonRow[];
  preferences: PersonPreferenceRow[];
  audit: AuditRow[];
  jobs: JobRow[];
  reviewItems: ReviewItemRow[];
  accounts: AccountRow[];
  accountOwners: AccountOwnerRow[];
  transactions: TransactionRow[];
  splits: SplitRow[];
  institutions: InstitutionRow[];
  balanceSnapshots: BalanceSnapshotRow[];
  transferGroups: TransferGroupRow[];
  categoryGroups: CategoryGroupRow[];
  categories: CategoryRow[];
  taxCategories: TaxCategoryRow[];
  tags: TagRow[];
  splitTags: SplitTagRow[];
  activities: ActivityRow[];
  payees: PayeeRow[];
  payeeAliases: PayeeAliasRow[];
  rules: RuleRow[];
  /** IDs of soft-deleted rows (ULIDs are unique across tables); the rows stay, as in SQLite. */
  deleted: Set<string>;
  /** The origin account of each scoped row (AD-18), by row ID; never part of a row type. */
  origins: Map<string, string | null>;
  backups: BackupSnapshotRow[];
  backupVerifications: BackupVerificationRow[];
  importBatches: ImportBatchRow[];
  importRows: ImportRowRow[];
  attachments: AttachmentRow[];
  importHandoffs: ImportHandoffRow[];
  /** The confirmed recovery bundle; undefined until the first confirmation. */
  recoveryBundle: RecoveryBundleRow | undefined;
  /** IDs of better-auth users; tests add them to stand in for better-auth's inserts. */
  users: string[];
  /** Email per user ID, standing in for `auth_user.email`. */
  emails: Record<string, string>;
  /** Enrolment per user ID; a user without an entry has enrolled nothing. */
  enrolments: Record<string, UserEnrolment>;
  setupLinks: SetupLinkRow[];
  loginAttempts: LoginAttemptRow[];
  recoveryCodes: RecoveryCodeRow[];
  reEnrolmentLinks: ReEnrolmentLinkRow[];
  /** Open sessions per user ID, standing in for `auth_session`. */
  sessions: Record<string, number>;
  /** Password hash per user ID, standing in for `auth_account.password`. */
  passwords: Record<string, string>;
  llmProviders: LlmProviderRow[];
  llmPurposeAssignments: LlmPurposeAssignmentRow[];
  suggestions: SuggestionRow[];
  payAnchors: PayAnchorRow[];
  forecastAssumptions: ForecastAssumptionRow[];
  forecastAssumptionMortgages: ForecastAssumptionMortgageRow[];
  loanTerms: LoanTermsRow[];
  loanRateChanges: LoanRateChangeRow[];
  loanInterestEntries: LoanInterestEntryRow[];
  /** `property` rows (story 14.7); visibility follows the value and loan accounts. */
  properties: PropertyRow[];
  budgets: BudgetRow[];
  recurringSeries: RecurringSeriesRow[];
  goals: GoalRow[];
  stages: AllocationStageRow[];
  goalRules: GoalRuleRow[];
  goalAllocations: GoalAllocationRow[];
  goalDrawdowns: GoalDrawdownRow[];
  goalAdjustments: GoalAdjustmentRow[];
  planningSettings: PlanningSettingRow[];
  /** `fy_config` rows (AD-10): household-wide per-FY values, no person scope. */
  fyConfig: FyConfigRow[];
  /** Saved home-buying plans (story HB-9 entry 7): shared rows, insert-only. */
  homePlans: HomePlanRow[];
}

export interface MemoryUnitOfWork extends UnitOfWork {
  readonly state: MemoryState;
  /** Makes the next `audit.append` calls throw, to test rollback. */
  failAudit: boolean;
}

export const DEFAULT_SETTINGS: HouseholdSettingsRow = {
  baseCurrency: "AUD",
  fyStart: "07-01",
  timezone: "Australia/Sydney",
  sharedAttribution: "contribution",
  householdPayAnchorPersonId: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const isLive = (row: JobRow) => row.status === "pending" || row.status === "running";

function jobRepo(working: MemoryState, check: () => void): JobRepo {
  /** Replaces the job `id` held by `owner` with `patch`; false when `owner` does not hold it. */
  const update = (id: Id<"Job">, owner: string, patch: Partial<JobRow>): boolean => {
    check();
    const index = working.jobs.findIndex(
      (row) => row.id === id && row.status === "running" && row.leaseOwner === owner,
    );
    const row = working.jobs[index];
    if (row === undefined) return false;
    working.jobs[index] = { ...row, ...patch };
    return true;
  };
  return {
    insertOrGetPending: (row) => {
      check();
      const existing =
        row.dedupeKey === null
          ? undefined
          : working.jobs.find((job) => job.dedupeKey === row.dedupeKey && isLive(job));
      if (existing !== undefined) return { id: existing.id, inserted: false };
      if (working.jobs.some((job) => job.id === row.id)) {
        throw new Error("UNIQUE constraint failed: job.id");
      }
      working.jobs.push(row);
      return { id: row.id, inserted: true };
    },
    claimNext: (lane, owner, now, leaseUntil) => {
      check();
      const next = working.jobs
        .filter(
          (job) =>
            job.lane === lane &&
            ((job.status === "pending" && job.runAt <= now) ||
              (job.status === "running" && (job.leaseExpiresAt ?? "") <= now)),
        )
        .sort((a, b) =>
          a.runAt === b.runAt ? (a.id < b.id ? -1 : 1) : a.runAt < b.runAt ? -1 : 1,
        )[0];
      if (next === undefined) return undefined;
      const claimed: JobRow = {
        ...next,
        status: "running",
        leaseOwner: owner,
        leaseExpiresAt: leaseUntil,
        attempts: next.attempts + 1,
        updatedAt: now,
      };
      working.jobs[working.jobs.indexOf(next)] = claimed;
      return claimed;
    },
    renewLease: (id, owner, now, leaseUntil) =>
      update(id, owner, { leaseExpiresAt: leaseUntil, updatedAt: now }),
    complete: (id, owner, now) =>
      update(id, owner, {
        status: "done",
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: now,
        updatedAt: now,
      }),
    retry: (id, owner, now, runAt, error) =>
      update(id, owner, {
        status: "pending",
        runAt,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: error,
        updatedAt: now,
      }),
    markDead: (id, owner, now, error) =>
      update(id, owner, {
        status: "dead",
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: error,
        finishedAt: now,
        updatedAt: now,
      }),
    listDead: (limit) => {
      check();
      return working.jobs
        .filter((job) => job.status === "dead")
        .sort((a, b) => {
          const x = `${a.finishedAt}|${a.id}`;
          const y = `${b.finishedAt}|${b.id}`;
          return x < y ? 1 : x > y ? -1 : 0;
        })
        .slice(0, limit)
        .map((job) => ({ kind: job.kind, failedAt: job.finishedAt ?? "" }));
    },
    listPending: (limit) => {
      check();
      return working.jobs
        .filter((job) => job.status === "pending")
        .sort((a, b) => {
          const x = `${a.runAt}|${a.id}`;
          const y = `${b.runAt}|${b.id}`;
          return x < y ? -1 : x > y ? 1 : 0;
        })
        .slice(0, limit)
        .map((job) => ({ kind: job.kind, runAt: job.runAt }));
    },
    listRunning: (limit) => {
      check();
      return working.jobs
        .filter((job) => job.status === "running")
        .sort((a, b) => {
          const x = `${a.leaseExpiresAt}|${a.id}`;
          const y = `${b.leaseExpiresAt}|${b.id}`;
          return x < y ? -1 : x > y ? 1 : 0;
        })
        .slice(0, limit)
        .map((job) => ({ kind: job.kind, leaseExpiresAt: job.leaseExpiresAt ?? "" }));
    },
    countByStatus: () => {
      check();
      const counts = { pending: 0, running: 0, done: 0, dead: 0 };
      for (const job of working.jobs) counts[job.status]++;
      return counts;
    },
    find: (id) => {
      check();
      return working.jobs.find((job) => job.id === id);
    },
    firstCreatedAt: (kind) => {
      check();
      return working.jobs
        .filter((job) => job.kind === kind)
        .map((job) => job.createdAt)
        .sort()[0];
    },
    cancelLive: (kinds, now, reason) => {
      check();
      let changed = 0;
      working.jobs = working.jobs.map((job) => {
        if (!kinds.includes(job.kind) || !isLive(job)) return job;
        changed++;
        return {
          ...job,
          status: "dead",
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: reason,
          finishedAt: now,
          updatedAt: now,
        };
      });
      return changed;
    },
  };
}

function backupRepo(working: MemoryState, check: () => void): BackupSnapshotRepo {
  return {
    insert: (row) => {
      check();
      if (working.backups.some((b) => b.id === row.id)) {
        throw new Error("UNIQUE constraint failed: backup_snapshot.id");
      }
      working.backups.push(row);
    },
    find: (id) => {
      check();
      return working.backups.find((b) => b.id === id);
    },
    markPushed: (id, resticSnapshotId, pushedAt) => {
      check();
      const index = working.backups.findIndex((b) => b.id === id && b.resticSnapshotId === null);
      const row = working.backups[index];
      if (row === undefined) return false;
      working.backups[index] = { ...row, resticSnapshotId, pushedAt, updatedAt: pushedAt };
      return true;
    },
    latestPushed: () => {
      check();
      return working.backups
        .filter((b) => b.pushedAt !== null)
        .sort((a, b) => (`${a.takenAt}|${a.id}` < `${b.takenAt}|${b.id}` ? 1 : -1))[0];
    },
  };
}

function backupVerificationRepo(working: MemoryState, check: () => void): BackupVerificationRepo {
  return {
    insert: (row) => {
      check();
      if (working.backupVerifications.some((v) => v.id === row.id)) {
        throw new Error("UNIQUE constraint failed: backup_verification.id");
      }
      working.backupVerifications.push(row);
    },
    latest: (kind) => {
      check();
      return working.backupVerifications
        .filter((v) => v.kind === kind)
        .sort((a, b) => (`${a.at}|${a.id}` < `${b.at}|${b.id}` ? 1 : -1))[0];
    },
  };
}

function importBatchRepo(working: MemoryState, check: () => void): ImportBatchRepo {
  return {
    insert: (row) => {
      check();
      if (working.importBatches.some((b) => b.id === row.id)) {
        throw new Error("UNIQUE constraint failed: import_batch.id");
      }
      if (
        working.importBatches.some(
          (b) => b.accountId === row.accountId && b.fileSha256 === row.fileSha256,
        )
      ) {
        throw new Error(
          "UNIQUE constraint failed: import_batch.account_id, import_batch.file_sha256",
        );
      }
      references(working.attachments, row.attachmentId ?? null, "import_batch.attachment_id");
      working.importBatches.push({ attachmentId: null, statementMeta: null, ...row });
    },
    find: (viewer, id) => {
      requireViewer(viewer);
      check();
      const batch = working.importBatches.find((b) => b.id === id);
      if (batch === undefined) return undefined;
      const account = working.accounts.find((a) => a.id === batch.accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return undefined;
      return batch;
    },
    findByAccountAndFileSha: (viewer, accountId, fileSha256) => {
      requireViewer(viewer);
      check();
      const account = working.accounts.find((a) => a.id === accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return undefined;
      return working.importBatches.find(
        (b) => b.accountId === accountId && b.fileSha256 === fileSha256,
      );
    },
    updateCountsAndStatus: (id, changes, at) => {
      check();
      const index = working.importBatches.findIndex((b) => b.id === id);
      const b = working.importBatches[index];
      if (index === -1 || !b) return false;
      working.importBatches[index] = {
        ...b,
        ...(changes.rowCount !== undefined ? { rowCount: changes.rowCount } : {}),
        ...(changes.newCount !== undefined ? { newCount: changes.newCount } : {}),
        ...(changes.dupCount !== undefined ? { dupCount: changes.dupCount } : {}),
        ...(changes.reconcileStatus !== undefined
          ? { reconcileStatus: changes.reconcileStatus }
          : {}),
        ...(changes.reconcileGapCents !== undefined
          ? { reconcileGapCents: changes.reconcileGapCents }
          : {}),
        ...(changes.openingBalanceCents !== undefined
          ? { openingBalanceCents: changes.openingBalanceCents }
          : {}),
        ...(changes.closingBalanceCents !== undefined
          ? { closingBalanceCents: changes.closingBalanceCents }
          : {}),
        ...(changes.firstPostedOn !== undefined ? { firstPostedOn: changes.firstPostedOn } : {}),
        ...(changes.lastPostedOn !== undefined ? { lastPostedOn: changes.lastPostedOn } : {}),
        status: changes.status,
        updatedAt: at,
      };
      return true;
    },
    listVisible: (viewer, accountId) => {
      requireViewer(viewer);
      check();
      const account = working.accounts.find((a) => a.id === accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return [];
      return working.importBatches
        .filter((b) => b.accountId === accountId)
        .sort((a, b) => byText(b.createdAt, a.createdAt));
    },
    listCommittedForAccount: (viewer, accountId) => {
      requireViewer(viewer);
      check();
      const account = working.accounts.find((a) => a.id === accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return [];
      return working.importBatches
        .filter((b) => b.accountId === accountId && b.status === "committed" && b.undoneAt === null)
        .sort((a, b) => byText(a.createdAt, b.createdAt) || byText(a.id, b.id));
    },
    markUndone: (id, at) => {
      check();
      const index = working.importBatches.findIndex((b) => b.id === id);
      const b = working.importBatches[index];
      if (index === -1 || !b || b.undoneAt !== null) return false;
      working.importBatches[index] = {
        ...b,
        fileSha256: `undone:${b.id}:${b.fileSha256}`,
        undoneAt: at,
        updatedAt: at,
      };
      return true;
    },
    listLiveTransactionIds: (batchId) => {
      check();
      return working.transactions
        .filter((t) => t.importId === batchId && !working.deleted.has(t.id))
        .map((t) => t.id)
        .sort(byText);
    },
    deleteForAccount: (accountId) => {
      check();
      const ids = working.importBatches.flatMap((b) =>
        b.accountId === accountId && b.attachmentId != null ? [b.attachmentId] : [],
      );
      const batchIds = new Set(
        working.importBatches.filter((b) => b.accountId === accountId).map((b) => b.id),
      );
      working.importRows = working.importRows.filter((r) => !batchIds.has(r.batchId));
      working.importBatches = working.importBatches.filter((b) => b.accountId !== accountId);
      return ids;
    },
    latestImportFor: (viewer, accountId) => {
      requireViewer(viewer);
      check();
      const account = working.accounts.find((a) => a.id === accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return undefined;
      const batches = working.importBatches
        .filter((b) => b.accountId === accountId && b.status === "committed" && b.undoneAt === null)
        .sort((a, b) => byText(b.createdAt, a.createdAt) || byText(b.id, a.id));
      const ids = new Set<string>(batches.map((b) => b.id));
      let through: string | undefined;
      for (const t of working.transactions) {
        if (t.importId === null || !ids.has(t.importId) || working.deleted.has(t.id)) continue;
        if (through === undefined || t.postedOn > through) through = t.postedOn;
      }
      const newest = batches[0];
      if (through === undefined || newest === undefined) return undefined;
      return { through, source: newest.source, importedAt: newest.createdAt };
    },
  };
}

function importRowRepo(working: MemoryState, check: () => void): ImportRowRepo {
  return {
    insert: (row) => {
      check();
      if (working.importRows.some((r) => r.id === row.id)) {
        throw new Error("UNIQUE constraint failed: import_row.id");
      }
      if (
        working.importRows.some((r) => r.batchId === row.batchId && r.rowNumber === row.rowNumber)
      ) {
        throw new Error("UNIQUE constraint failed: import_row.batch_id, import_row.row_number");
      }
      working.importRows.push({ ...row, proposal: row.proposal ?? null });
    },
    insertMany: (rows) => {
      check();
      for (const row of rows) {
        if (working.importRows.some((r) => r.id === row.id)) {
          throw new Error("UNIQUE constraint failed: import_row.id");
        }
        if (
          working.importRows.some((r) => r.batchId === row.batchId && r.rowNumber === row.rowNumber)
        ) {
          throw new Error("UNIQUE constraint failed: import_row.batch_id, import_row.row_number");
        }
        working.importRows.push({ ...row, proposal: row.proposal ?? null });
      }
    },
    listForBatch: (viewer, batchId) => {
      requireViewer(viewer);
      check();
      const batch = working.importBatches.find((b) => b.id === batchId);
      if (batch === undefined) return [];
      const account = working.accounts.find((a) => a.id === batch.accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return [];
      return working.importRows
        .filter((r) => r.batchId === batchId)
        .sort((a, b) => a.rowNumber - b.rowNumber);
    },
    find: (viewer, id) => {
      requireViewer(viewer);
      check();
      const row = working.importRows.find((r) => r.id === id);
      if (row === undefined) return undefined;
      const batch = working.importBatches.find((b) => b.id === row.batchId);
      if (batch === undefined) return undefined;
      const account = working.accounts.find((a) => a.id === batch.accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return undefined;
      return row;
    },
    listPendingProposalsForAccount: (viewer, accountId) => {
      requireViewer(viewer);
      check();
      const account = working.accounts.find((a) => a.id === accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return [];
      const accountBatchIds = new Set(
        working.importBatches
          .filter((b) => b.accountId === accountId && b.undoneAt === null)
          .map((b) => b.id),
      );
      return working.importRows
        .filter((r) => r.status === "set_aside" && !!r.proposal && accountBatchIds.has(r.batchId))
        .sort((a, b) =>
          a.createdAt === b.createdAt
            ? a.rowNumber - b.rowNumber
            : a.createdAt < b.createdAt
              ? -1
              : 1,
        );
    },
    updateStatus: (id, status, at, reason) => {
      check();
      const index = working.importRows.findIndex((r) => r.id === id);
      const r = working.importRows[index];
      if (index === -1 || !r) return false;
      working.importRows[index] = {
        ...r,
        status,
        ...(reason !== undefined ? { reason } : {}),
        updatedAt: at,
      };
      return true;
    },
    updateProposal: (id, proposal, at) => {
      check();
      const index = working.importRows.findIndex((r) => r.id === id);
      const r = working.importRows[index];
      if (index === -1 || !r) return false;
      working.importRows[index] = {
        ...r,
        proposal,
        updatedAt: at,
      };
      return true;
    },
  };
}

function attachmentRepo(working: MemoryState, check: () => void): AttachmentRepo {
  return {
    insert: (row) => {
      check();
      if (working.attachments.some((a) => a.id === row.id || a.name === row.name)) {
        throw new Error("UNIQUE constraint failed: attachment");
      }
      working.attachments.push(row);
    },
    findByName: (name) => {
      check();
      return working.attachments.find((a) => a.name === name);
    },
    find: (id) => {
      check();
      return working.attachments.find((a) => a.id === id);
    },
    deleteIfUnlinked: (id) => {
      check();
      const row = working.attachments.find((a) => a.id === id);
      if (row === undefined) return undefined;
      if (working.importHandoffs.some((h) => h.attachmentId === id)) return undefined;
      if (working.importBatches.some((b) => b.attachmentId === id)) return undefined;
      working.attachments = working.attachments.filter((a) => a.id !== id);
      return row.name;
    },
  };
}

function importHandoffRepo(working: MemoryState, check: () => void): ImportHandoffRepo {
  return {
    insert: (row) => {
      check();
      if (working.importHandoffs.some((h) => h.id === row.id)) {
        throw new Error("UNIQUE constraint failed: import_handoff.id");
      }
      if (row.senderId === row.recipientId)
        throw new Error("CHECK constraint failed: import_handoff_people");
      if ((row.status === "imported") !== (row.batchId !== null)) {
        throw new Error("CHECK constraint failed: import_handoff_batch");
      }
      references(working.people, row.senderId, "import_handoff.sender_id");
      references(working.people, row.recipientId, "import_handoff.recipient_id");
      references(working.attachments, row.attachmentId, "import_handoff.attachment_id");
      references(working.importBatches, row.batchId, "import_handoff.batch_id");
      working.importHandoffs.push(row);
    },
    findForRecipient: (viewer, id) => {
      check();
      requireViewer(viewer);
      return working.importHandoffs.find(
        (h) => h.id === id && (viewer.kind === "system" || h.recipientId === viewer.personId),
      );
    },
    listForSender: (viewer) => {
      check();
      requireViewer(viewer);
      return working.importHandoffs
        .filter((h) => viewer.kind === "system" || h.senderId === viewer.personId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((h) => ({
          id: h.id,
          recipient: h.recipientId,
          filename: h.filename,
          status: h.status,
        }));
    },
    markImported: (id, batchId, at) => {
      check();
      const index = working.importHandoffs.findIndex((h) => h.id === id && h.status === "pending");
      const row = working.importHandoffs[index];
      if (row === undefined) return false;
      references(working.importBatches, batchId, "import_handoff.batch_id");
      working.importHandoffs[index] = {
        ...row,
        status: "imported",
        batchId: batchId as ImportHandoffRow["batchId"],
        updatedAt: at,
      };
      return true;
    },
    markDismissed: (id, at) => {
      check();
      const index = working.importHandoffs.findIndex((h) => h.id === id && h.status === "pending");
      const row = working.importHandoffs[index];
      if (row === undefined) return false;
      working.importHandoffs[index] = {
        ...row,
        status: "dismissed",
        attachmentId: null,
        updatedAt: at,
      };
      return true;
    },
    deleteForPerson: (personId) => {
      check();
      const mine = working.importHandoffs.filter(
        (h) => h.senderId === personId || h.recipientId === personId,
      );
      working.importHandoffs = working.importHandoffs.filter((h) => !mine.includes(h));
      return mine.map((h) => ({ id: h.id, attachmentId: h.attachmentId }));
    },
  };
}

function personRepo(working: MemoryState, check: () => void): PersonRepo {
  const active = () => working.people.filter((p) => p.deletedAt === null);
  return {
    insert: (row) => {
      check();
      if (working.people.some((p) => p.id === row.id)) {
        throw new Error("UNIQUE constraint failed: person.id");
      }
      if (row.userId !== null && working.people.some((p) => p.userId === row.userId)) {
        throw new Error("UNIQUE constraint failed: person.user_id");
      }
      working.people.push(row);
    },
    findByUserId: (userId) => {
      check();
      return active().find((p) => p.userId === userId);
    },
    listActive: () => {
      check();
      return [...active()].sort((a, b) =>
        `${a.createdAt}|${a.id}` < `${b.createdAt}|${b.id}` ? -1 : 1,
      );
    },
    markLeft: (id, at) => {
      check();
      const index = working.people.findIndex((p) => p.id === id && p.deletedAt === null);
      const row = working.people[index];
      if (row === undefined) return false;
      working.people[index] = { ...row, deletedAt: at, updatedAt: at };
      return true;
    },
    listLogins: () => {
      check();
      return [...active()]
        .sort((a, b) => (`${a.createdAt}|${a.id}` < `${b.createdAt}|${b.id}` ? -1 : 1))
        .flatMap((p) =>
          p.userId !== null && working.users.includes(p.userId)
            ? [
                {
                  personId: p.id,
                  displayName: p.displayName,
                  email: working.emails[p.userId] ?? "",
                },
              ]
            : [],
        );
    },
  };
}

function personPreferenceRepo(working: MemoryState, check: () => void): PersonPreferenceRepo {
  return {
    get: (personId) => {
      check();
      return working.preferences.find((p) => p.personId === personId);
    },
    upsert: (row) => {
      check();
      const index = working.preferences.findIndex((p) => p.personId === row.personId);
      if (index >= 0) {
        working.preferences[index] = row;
      } else {
        working.preferences.push(row);
      }
      return row;
    },
    deleteForPerson: (personId) => {
      check();
      working.preferences = working.preferences.filter((p) => p.personId !== personId);
    },
  };
}

function setupLinkRepo(working: MemoryState, check: () => void): SetupLinkRepo {
  return {
    insert: (row) => {
      check();
      if (working.setupLinks.some((l) => l.id === row.id || l.tokenHash === row.tokenHash)) {
        throw new Error("UNIQUE constraint failed: setup_link");
      }
      working.setupLinks.push(row);
    },
    findByTokenHash: (tokenHash) => {
      check();
      return working.setupLinks.find((l) => l.tokenHash === tokenHash);
    },
    markUsed: (id, usedAt) => {
      check();
      const index = working.setupLinks.findIndex((l) => l.id === id && l.usedAt === null);
      const row = working.setupLinks[index];
      if (row === undefined) return false;
      working.setupLinks[index] = { ...row, usedAt };
      return true;
    },
    hasLive: (now) => {
      check();
      return working.setupLinks.some((l) => l.usedAt === null && l.expiresAt > now);
    },
    listLive: (now) => {
      check();
      return working.setupLinks
        .filter((l) => l.usedAt === null && l.expiresAt > now)
        .sort((a, b) => (`${a.createdAt}|${a.id}` < `${b.createdAt}|${b.id}` ? -1 : 1));
    },
    expire: (id, at) => {
      check();
      const index = working.setupLinks.findIndex((l) => l.id === id && l.usedAt === null);
      const row = working.setupLinks[index];
      if (row === undefined) return false;
      working.setupLinks[index] = { ...row, expiresAt: at };
      return true;
    },
  };
}

function userRepo(working: MemoryState, check: () => void): UserRepo {
  return {
    count: () => {
      check();
      return working.users.length;
    },
    enrolment: (userId) => {
      check();
      if (!working.users.includes(userId)) return undefined;
      return working.enrolments[userId] ?? { totp: false, passkeys: 0 };
    },
  };
}

function loginAttemptRepo(working: MemoryState, check: () => void): LoginAttemptRepo {
  return {
    insert: (row) => {
      check();
      working.loginAttempts.push(row);
    },
    listSince: (email, since) => {
      check();
      return working.loginAttempts
        .filter((a) => a.email === email && a.at >= since)
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    },
    deleteBefore: (before) => {
      check();
      working.loginAttempts = working.loginAttempts.filter((a) => a.at >= before);
    },
    deleteNewestFailure: (email) => {
      check();
      // Newest by `at`, then by insertion order (the SQLite adapter's `id`).
      let newest = -1;
      working.loginAttempts.forEach((a, index) => {
        if (a.email !== email || a.ok) return;
        const best = working.loginAttempts[newest];
        if (best === undefined || a.at >= best.at) newest = index;
      });
      if (newest >= 0) {
        working.loginAttempts = working.loginAttempts.filter((_, index) => index !== newest);
      }
    },
  };
}

function recoveryCodeRepo(working: MemoryState, check: () => void): RecoveryCodeRepo {
  return {
    insert: (row) => {
      check();
      if (working.recoveryCodes.some((c) => c.id === row.id)) {
        throw new Error("UNIQUE constraint failed: recovery_code.id");
      }
      working.recoveryCodes.push(row);
    },
    findUnused: (personId, codeHash) => {
      check();
      return working.recoveryCodes.find(
        (c) => c.personId === personId && c.codeHash === codeHash && c.usedAt === null,
      );
    },
    markUsed: (id, usedAt) => {
      check();
      const index = working.recoveryCodes.findIndex((c) => c.id === id && c.usedAt === null);
      const row = working.recoveryCodes[index];
      if (row === undefined) return false;
      working.recoveryCodes[index] = { ...row, usedAt };
      return true;
    },
    deleteUnused: (personId) => {
      check();
      const before = working.recoveryCodes.length;
      working.recoveryCodes = working.recoveryCodes.filter(
        (c) => !(c.personId === personId && c.usedAt === null),
      );
      return before - working.recoveryCodes.length;
    },
    deleteAll: (personId) => {
      check();
      const before = working.recoveryCodes.length;
      working.recoveryCodes = working.recoveryCodes.filter((c) => c.personId !== personId);
      return before - working.recoveryCodes.length;
    },
    counts: (personId) => {
      check();
      const mine = working.recoveryCodes.filter((c) => c.personId === personId);
      return { total: mine.length, unused: mine.filter((c) => c.usedAt === null).length };
    },
  };
}

function reEnrolmentLinkRepo(working: MemoryState, check: () => void): ReEnrolmentLinkRepo {
  return {
    insert: (row) => {
      check();
      if (working.reEnrolmentLinks.some((l) => l.id === row.id || l.tokenHash === row.tokenHash)) {
        throw new Error("UNIQUE constraint failed: re_enrolment_link");
      }
      working.reEnrolmentLinks.push(row);
    },
    findByTokenHash: (tokenHash) => {
      check();
      return working.reEnrolmentLinks.find((l) => l.tokenHash === tokenHash);
    },
    findById: (id) => {
      check();
      return working.reEnrolmentLinks.find((l) => l.id === id);
    },
    markUsed: (id, usedAt) => {
      check();
      const index = working.reEnrolmentLinks.findIndex((l) => l.id === id && l.usedAt === null);
      const row = working.reEnrolmentLinks[index];
      if (row === undefined) return false;
      working.reEnrolmentLinks[index] = { ...row, usedAt };
      return true;
    },
    listLive: (personId, now) => {
      check();
      return working.reEnrolmentLinks
        .filter((l) => l.personId === personId && l.usedAt === null && l.expiresAt > now)
        .sort((a, b) => (`${a.createdAt}|${a.id}` < `${b.createdAt}|${b.id}` ? -1 : 1));
    },
    expire: (id, at) => {
      check();
      const index = working.reEnrolmentLinks.findIndex((l) => l.id === id && l.usedAt === null);
      const row = working.reEnrolmentLinks[index];
      if (row === undefined) return false;
      working.reEnrolmentLinks[index] = { ...row, expiresAt: at };
      return true;
    },
  };
}

function credentialRepo(working: MemoryState, check: () => void): CredentialRepo {
  const enrolment = (userId: string) => working.enrolments[userId] ?? { totp: false, passkeys: 0 };
  return {
    deletePasskeys: (userId) => {
      check();
      const { passkeys } = enrolment(userId);
      working.enrolments = {
        ...working.enrolments,
        [userId]: { ...enrolment(userId), passkeys: 0 },
      };
      return passkeys;
    },
    disableTwoFactor: (userId) => {
      check();
      const { totp } = enrolment(userId);
      working.enrolments = {
        ...working.enrolments,
        [userId]: { ...enrolment(userId), totp: false },
      };
      return totp;
    },
    revokeSessions: (userId) => {
      check();
      const n = working.sessions[userId] ?? 0;
      working.sessions = { ...working.sessions, [userId]: 0 };
      return n;
    },
    setPasswordHash: (userId, passwordHash) => {
      check();
      if (!working.users.includes(userId)) return false;
      working.passwords = { ...working.passwords, [userId]: passwordHash };
      return true;
    },
  };
}

function visible(working: MemoryState, viewer: Viewer, row: ReviewItemRow): boolean {
  if (viewer.kind === "system") return true;
  const account =
    row.accountId === null ? undefined : working.accounts.find((a) => a.id === row.accountId);
  const accountOk =
    row.accountId === null || (account !== undefined && accountVisible(working, viewer, account));
  return accountOk && (row.personId === null || row.personId === viewer.personId);
}

function reviewItemRepo(working: MemoryState, check: () => void): ReviewItemRepo {
  const open = (dedupeKey: string) =>
    working.reviewItems.find((row) => row.dedupeKey === dedupeKey && row.resolvedAt === null);
  return {
    raise: (row) => {
      check();
      const existing = open(row.dedupeKey);
      if (existing !== undefined) return { item: existing, inserted: false };
      references(working.accounts, row.accountId, "review_item.account_id");
      working.reviewItems.push(row);
      return { item: row, inserted: true };
    },
    resolve: (dedupeKey, resolvedAt, resolution) => {
      check();
      const before = open(dedupeKey);
      if (before === undefined) return undefined;
      const after = { ...before, resolvedAt, resolution };
      working.reviewItems[working.reviewItems.indexOf(before)] = after;
      return { before, after };
    },
    countOpenForEntity: (entityRef) => {
      check();
      return working.reviewItems.filter(
        (row) => row.entityRef === entityRef && row.resolvedAt === null,
      ).length;
    },
    resolveOpenForEntity: (entityRef, resolvedAt, resolution) => {
      check();
      return working.reviewItems
        .filter((row) => row.entityRef === entityRef && row.resolvedAt === null)
        .sort((a, b) => (`${a.createdAt}|${a.id}` < `${b.createdAt}|${b.id}` ? -1 : 1))
        .map((before) => {
          const after = { ...before, resolvedAt, resolution };
          working.reviewItems[working.reviewItems.indexOf(before)] = after;
          return { before, after };
        });
    },
    listOpenFor: (viewer) => {
      if (viewer === undefined || viewer === null) throw new TypeError("a viewer is required");
      check();
      return working.reviewItems
        .filter((row) => row.resolvedAt === null && visible(working, viewer, row))
        .sort((a, b) => (`${a.createdAt}|${a.id}` < `${b.createdAt}|${b.id}` ? -1 : 1));
    },
    countSharedVisibleOpen: (viewer) => {
      if (viewer === undefined || viewer === null) {
        throw new TypeError("countSharedVisibleOpen: a viewer is required");
      }
      check();
      return working.reviewItems.filter((row) => {
        if (row.resolvedAt !== null || row.personId !== null) return false;
        if (row.accountId === null) return true;
        const account = working.accounts.find((a) => a.id === row.accountId);
        return account !== undefined && !account.isPrivate && !working.deleted.has(account.id);
      }).length;
    },
    deleteForAccount: (accountId) => {
      check();
      const before = working.reviewItems.length;
      working.reviewItems = working.reviewItems.filter((row) => row.accountId !== accountId);
      return before - working.reviewItems.length;
    },
    deleteForPerson: (personId) => {
      check();
      const before = working.reviewItems.length;
      working.reviewItems = working.reviewItems.filter((row) => row.personId !== personId);
      return before - working.reviewItems.length;
    },
  };
}

function accountVisible(working: MemoryState, viewer: Viewer, account: AccountRow): boolean {
  if (working.deleted.has(account.id)) return false;
  if (viewer.kind === "system" || !account.isPrivate) return true;
  return working.accountOwners.some(
    (owner) => owner.accountId === account.id && owner.personId === viewer.personId,
  );
}

/**
 * The memory mirror of `db/repositories/properties.ts`' `visibleProperty` (story 14.7, AD-22):
 * a property is visible only when its value account and, when present, its loan account are
 * both visible — the most restrictive of the two. `accountVisible` already excludes deleted
 * accounts, matching the SQL fragment's `deleted_at IS NULL`.
 */
function propertyVisible(working: MemoryState, viewer: Viewer, row: PropertyRow): boolean {
  const value = working.accounts.find((a) => a.id === row.valueAccountId);
  if (value === undefined || !accountVisible(working, viewer, value)) return false;
  if (row.loanAccountId !== null) {
    const loan = working.accounts.find((a) => a.id === row.loanAccountId);
    if (loan === undefined || !accountVisible(working, viewer, loan)) return false;
  }
  return true;
}

/** The memory mirror of `db/privacy.ts` `splitPropertyHidden`: system sees everything. */
function splitPropertyHiddenFor(working: MemoryState, viewer: Viewer, row: SplitRow): boolean {
  if (viewer.kind === "system" || row.propertyId === null) return false;
  const property = working.properties.find((p) => p.id === row.propertyId);
  return property === undefined || !propertyVisible(working, viewer, property);
}

function propertiesRepo(working: MemoryState, check: () => void): PropertyRepo {
  const visible = (viewer: Viewer, row: PropertyRow): boolean =>
    propertyVisible(working, viewer, row);
  return {
    get: (viewer, id) => {
      check();
      requireViewer(viewer);
      const row = working.properties.find((p) => p.id === id);
      return row !== undefined && visible(viewer, row) ? row : undefined;
    },
    listVisible: (viewer) => {
      check();
      requireViewer(viewer);
      return working.properties
        .filter((p) => visible(viewer, p))
        .slice()
        .sort((a, b) =>
          a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1,
        );
    },
    insert: (row) => {
      check();
      checked(row.kind === "investment" || row.kind === "home", "property_kind");
      references(working.accounts, row.valueAccountId, "property.value_account_id");
      references(working.accounts, row.loanAccountId, "property.loan_account_id");
      if (working.properties.some((p) => p.id === row.id)) {
        throw new Error("UNIQUE constraint failed: property.id");
      }
      working.properties.push(row);
    },
    listForAccount: (accountId) => {
      check();
      return working.properties
        .filter((p) => p.valueAccountId === accountId || p.loanAccountId === accountId)
        .slice()
        .sort((a, b) =>
          a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1,
        );
    },
    deleteRow: (id) => {
      check();
      working.properties = working.properties.filter((p) => p.id !== id);
    },
    clearLoanLink: (accountId) => {
      check();
      working.properties = working.properties.map((p) =>
        p.loanAccountId === accountId ? { ...p, loanAccountId: null } : p,
      );
    },
  };
}

function accountRepo(working: MemoryState, check: () => void): AccountRepo {
  return {
    insert: (row, owners) => {
      check();
      checked(oneOf(ACCOUNT_TYPES, row.type), "account_type");
      references(working.institutions, row.institutionId, "account.institution_id");
      requireOwnersInsertable(working, owners, () => true, [row.id]);
      working.accounts.push(row);
      working.accountOwners.push(...owners);
    },
    findVisible: (viewer, id) => {
      if (viewer === undefined || viewer === null) throw new TypeError("a viewer is required");
      check();
      const account = working.accounts.find((row) => row.id === id);
      return account !== undefined && accountVisible(working, viewer, account)
        ? account
        : undefined;
    },
    list: (viewer) => {
      requireViewer(viewer);
      check();
      return working.accounts
        .filter((row) => accountVisible(working, viewer, row))
        .sort((a, b) => byText(`${a.createdAt}|${a.id}`, `${b.createdAt}|${b.id}`));
    },
    listShared: () => {
      check();
      // The memory mirror of `sharedScope`: live and non-private, and no viewer enters it.
      return working.accounts
        .filter((row) => !row.isPrivate && !working.deleted.has(row.id))
        .sort((a, b) => byText(`${a.createdAt}|${a.id}`, `${b.createdAt}|${b.id}`));
    },
    any: () => {
      check();
      return working.accounts.length > 0;
    },
    owners: (accountId) => {
      check();
      return working.accountOwners
        .filter((owner) => owner.accountId === accountId)
        .sort((a, b) => byText(`${a.createdAt}|${a.personId}`, `${b.createdAt}|${b.personId}`));
    },
    update: (row) => {
      check();
      const at = working.accounts.findIndex((a) => a.id === row.id && !working.deleted.has(a.id));
      const before = working.accounts[at];
      if (before === undefined) throw new Error(`Account ${row.id} not found`);
      references(working.institutions, row.institutionId, "account.institution_id");
      working.accounts[at] = {
        ...before,
        name: row.name,
        isPrivate: row.isPrivate,
        institutionId: row.institutionId,
        openedOn: row.openedOn,
        closedOn: row.closedOn,
        isSavings: row.isSavings,
        lowBalanceThresholdCents: row.lowBalanceThresholdCents,
        creditLimitCents: row.creditLimitCents,
        updatedAt: row.updatedAt,
      };
    },
    replaceOwners: (accountId, owners) => {
      check();
      // As SQLite: the old owners go first, so a person kept is not a duplicate.
      requireOwnersInsertable(working, owners, (owner) => owner.accountId !== accountId);
      working.accountOwners = [
        ...working.accountOwners.filter((owner) => owner.accountId !== accountId),
        ...owners,
      ];
    },
    hasSplitForOthers: (accountId, ownerId) => {
      check();
      const live = new Set(
        working.transactions
          .filter((t) => t.accountId === accountId && !working.deleted.has(t.id))
          .map((t) => t.id as string),
      );
      return working.splits.some((s) => live.has(s.transactionId) && s.beneficiary !== ownerId);
    },
    scopedReferences: (accountId) => {
      check();
      // Mirror of the SQL: live transactions only; a soft-deleted scoped row still counts.
      const txns = working.transactions.filter(
        (t) => t.accountId === accountId && !working.deleted.has(t.id),
      );
      const txnIds = new Set(txns.map((t) => t.id as string));
      const splits = working.splits.filter((s) => txnIds.has(s.transactionId));
      const splitIds = new Set(splits.map((s) => s.id as string));
      const listed = (
        rows: readonly { id: string; name: string; scopePersonId: string | null }[],
        used: Set<string>,
      ): ScopedReference[] =>
        rows
          .filter((row) => row.scopePersonId !== null && used.has(row.id))
          .map((row) => ({ id: row.id, name: row.name }))
          .sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id));
      return {
        payees: listed(
          working.payees,
          new Set(txns.flatMap((t) => (t.payeeId === null ? [] : [t.payeeId as string]))),
        ),
        tags: listed(
          working.tags,
          new Set(
            working.splitTags.filter((t) => splitIds.has(t.splitId)).map((t) => t.tagId as string),
          ),
        ),
        activities: listed(
          working.activities,
          new Set(splits.flatMap((s) => (s.activityId === null ? [] : [s.activityId as string]))),
        ),
      };
    },
    ownedBy: (personId) => {
      check();
      const owned = new Set<string>(
        working.accountOwners.filter((o) => o.personId === personId).map((o) => o.accountId),
      );
      return working.accounts
        .filter((row) => owned.has(row.id))
        .sort((a, b) => byText(`${a.createdAt}|${a.id}`, `${b.createdAt}|${b.id}`))
        .map((row): OwnedAccount => ({ row, deleted: working.deleted.has(row.id) }));
    },
    deleteRows: (accountId) => {
      check();
      // As SQLite: foreign keys without cascade, so what still points at the account refuses.
      const scopedOrigins = [
        ...working.payees,
        ...working.payeeAliases,
        ...working.rules,
        ...working.tags,
        ...working.activities,
      ];
      if (
        working.transactions.some((t) => t.accountId === accountId) ||
        working.balanceSnapshots.some((s) => s.accountId === accountId) ||
        working.reviewItems.some((r) => r.accountId === accountId) ||
        working.loanTerms.some(
          (t) => t.accountId === accountId || t.offsetAccountId === accountId,
        ) ||
        working.loanRateChanges.some((r) => r.accountId === accountId) ||
        working.loanInterestEntries.some((e) => e.accountId === accountId) ||
        scopedOrigins.some((row) => working.origins.get(row.id) === accountId)
      ) {
        throw new Error("FOREIGN KEY constraint failed: account.id");
      }
      working.accountOwners = working.accountOwners.filter((o) => o.accountId !== accountId);
      working.accounts = working.accounts.filter((a) => a.id !== accountId);
      working.deleted.delete(accountId);
    },
  };
}

/** Mirror of the SQL `hidden` expression of `visibleTxn` (AD-4). */
function nameHiddenFor(
  viewer: Viewer,
  row: Pick<TransactionRow, "nameHiddenUntil" | "nameHiddenBy">,
  today: string,
): boolean {
  if (viewer.kind === "system") return false;
  if (row.nameHiddenUntil === null || row.nameHiddenUntil.slice(0, 10) <= today) return false;
  return row.nameHiddenBy !== viewer.personId;
}

/** Mirror of the SQL transfer label: the counterpart sits in another person's private account. */
function transferLabelFor(
  working: MemoryState,
  viewer: Viewer,
  row: TransactionRow,
): string | null {
  if (viewer.kind === "system" || row.transferGroupId === null) return null;
  const counterparts = working.transactions
    .filter(
      (t) =>
        t.transferGroupId === row.transferGroupId && t.id !== row.id && !working.deleted.has(t.id),
    )
    .map((t) => working.accounts.find((a) => a.id === t.accountId))
    .filter(
      (a): a is AccountRow =>
        a !== undefined &&
        !working.deleted.has(a.id) &&
        a.isPrivate &&
        !accountVisible(working, viewer, a),
    );
  for (const account of counterparts) {
    const owner = working.accountOwners
      .filter((o) => o.accountId === account.id)
      .sort((x, y) => byText(`${x.createdAt}|${x.personId}`, `${y.createdAt}|${y.personId}`))[0];
    const name = working.people.find((p) => p.id === owner?.personId)?.displayName;
    if (name !== undefined)
      return `${row.amountCents >= 0 ? "Transfer from" : "Transfer to"} ${name}`;
  }
  return null;
}

/**
 * The account of the other live row of the transfer group (lowest id) whose account is live, or
 * null when the row is not linked or there is none.
 */
function flowCounterpartAccountFor(working: MemoryState, row: TransactionRow): AccountRow | null {
  if (row.transferGroupId === null) return null;
  const other = working.transactions
    .filter(
      (t) =>
        t.transferGroupId === row.transferGroupId && t.id !== row.id && !working.deleted.has(t.id),
    )
    .map((t) => ({ t, a: working.accounts.find((a) => a.id === t.accountId) }))
    .filter((x): x is { t: TransactionRow; a: AccountRow } => {
      return x.a !== undefined && !working.deleted.has(x.a.id);
    })
    .sort((x, y) => byText(x.t.id, y.t.id))[0];
  return other?.a ?? null;
}

/**
 * Mirror of `flowCounterpartSql`: the counterpart's type, `"hidden"` when the viewer cannot see
 * that account (or, with `publicOnly`, when it is private whoever asks), null when unlinked.
 */
function flowCounterpartFor(
  working: MemoryState,
  viewer: Viewer,
  row: TransactionRow,
  publicOnly = false,
): null | "hidden" | FlowAccountType {
  const other = flowCounterpartAccountFor(working, row);
  if (other === null) return null;
  return accountVisible(working, viewer, other) && !(publicOnly && other.isPrivate)
    ? other.type
    : "hidden";
}

/**
 * The domain `flowKind` of one split of `row`, as `viewer` sees its counterpart (AD-23); with
 * `publicOnly` a private counterpart is hidden for every viewer (shared figures, AD-7).
 */
function splitFlowKindFor(
  working: MemoryState,
  viewer: Viewer,
  row: TransactionRow,
  s: SplitRow,
  publicOnly = false,
): FlowKind {
  const cat =
    s.categoryId === null ? undefined : working.categories.find((c) => c.id === s.categoryId);
  const group =
    cat === undefined ? undefined : working.categoryGroups.find((g) => g.id === cat.groupId);
  return flowKind({
    amountCents: s.amountCents,
    counterpart: flowCounterpartFor(working, viewer, row, publicOnly),
    groupKind: group?.kind ?? null,
  });
}

function requireDay(today: string, what: string): void {
  if (typeof today !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    throw new TypeError(`${what}: today must be a YYYY-MM-DD string`);
  }
}

const SOURCE_COLUMNS = [
  ["categorySource", "split_category_source"],
  ["activitySource", "split_activity_source"],
  ["taxCategorySource", "split_tax_category_source"],
  ["beneficiarySource", "split_beneficiary_source"],
  ["deductibleBpSource", "split_deductible_bp_source"],
] as const;

/** Mirror of the CHECK constraints on `split`. */
function checkSplit(s: SplitRow): void {
  if (s.deductibleBp !== null && (s.deductibleBp < 0 || s.deductibleBp > 10_000)) {
    throw new Error("CHECK constraint failed: split_deductible_bp");
  }
  for (const [key, name] of SOURCE_COLUMNS) {
    const value = s[key];
    if (value !== null && !(SPLIT_SOURCES as readonly string[]).includes(value)) {
      throw new Error(`CHECK constraint failed: ${name}`);
    }
  }
  if (s.beneficiary.length === 0) throw new Error("CHECK constraint failed: split_beneficiary");
}

/** The foreign keys of a `split` row's classification columns. */
function requireSplitReferences(working: MemoryState, s: SplitRow): void {
  references(working.categories, s.categoryId, "split.category_id");
  references(working.activities, s.activityId, "split.activity_id");
  references(working.taxCategories, s.taxCategoryId, "split.tax_category_id");
}

/** The primary key of `split`: `fresh` rows must not reuse an ID in the table or each other. */
function requireSplitIdsFree(working: MemoryState, fresh: readonly SplitRow[]): void {
  const taken = new Set<string>(working.splits.map((s) => s.id));
  for (const s of fresh) {
    if (taken.has(s.id)) throw uniqueViolation("split.id");
    taken.add(s.id);
  }
}

function transactionRepo(working: MemoryState, check: () => void): TransactionRepo {
  /**
   * The row with its splits, oldest id first. With a `viewer`, a split whose `propertyId` names
   * a property the viewer may not see reads `propertyIdHidden: true` (AD-22; the mirror of the
   * db projection's flag — only ever attached when true, never for a system viewer).
   */
  /**
   * The row as the db would store it: the read-only `propertyIdHidden` projection flag is not a
   * column, and a stale copy kept in memory would drop a property link that has since become
   * visible again (the reads compute the flag fresh; stored rows never carry it).
   */
  const storedSplit = (row: SplitRow): SplitRow => {
    if (row.propertyIdHidden === undefined) return row;
    const { propertyIdHidden: _flag, ...plain } = row;
    return plain;
  };
  const withSplits = <T extends { readonly id: string }>(
    row: T,
    viewer?: Viewer,
  ): T & { splits: SplitRow[] } => ({
    ...row,
    splits:
      viewer === undefined
        ? working.splits
            .filter((split) => split.transactionId === row.id)
            .sort((a, b) => (a.id < b.id ? -1 : 1))
        : working.splits
            .filter((split) => split.transactionId === row.id)
            .sort((a, b) => (a.id < b.id ? -1 : 1))
            .map((split) =>
              splitPropertyHiddenFor(working, viewer, split)
                ? { ...split, propertyIdHidden: true }
                : split,
            ),
  });
  const view = (viewer: Viewer, row: TransactionRow, today: string): VisibleTransaction => {
    const hidden = nameHiddenFor(viewer, row, today);
    const payee =
      row.payeeId === null || hidden
        ? undefined
        : working.payees.find(
            (p) =>
              p.id === row.payeeId &&
              (viewer.kind === "system" ||
                p.scopePersonId === null ||
                p.scopePersonId === viewer.personId),
          );
    return withSplits(
      {
        ...row,
        descriptionRaw: hidden ? null : row.descriptionRaw,
        fingerprint: hidden ? null : row.fingerprint,
        externalId: hidden ? null : row.externalId,
        payeeId: payee === undefined ? null : row.payeeId,
        payeeName: payee?.name ?? null,
        logoAttachmentId: payee?.logoAttachmentId ?? null,
        nameHidden: hidden,
        transferLabel: transferLabelFor(working, viewer, row),
        splits: [],
      },
      viewer,
    );
  };
  const visibleRows = (viewer: Viewer) => {
    const visibleIds = new Set(
      working.accounts.filter((a) => accountVisible(working, viewer, a)).map((a) => a.id),
    );
    return working.transactions.filter(
      (row) => visibleIds.has(row.accountId) && !working.deleted.has(row.id),
    );
  };
  /**
   * Mirror of the search condition in `filterConditions`: never a row whose name is hidden from
   * the viewer; else the amount magnitude, or the terms over the public fields (description,
   * notes, memos, shared payee and tags), or over every field when no payee or tag on the row
   * is another person's.
   */
  const searchKeeps = (
    viewer: Viewer,
    row: TransactionRow,
    today: string,
    q: string,
    splits: readonly SplitRow[],
  ): boolean => {
    const search = parseSearch(q);
    if (search === undefined) return true;
    if (nameHiddenFor(viewer, row, today)) return false;
    const size = Math.abs(row.amountCents);
    if (
      search.magnitude !== undefined &&
      size >= search.magnitude.minCents &&
      size <= search.magnitude.maxCents
    ) {
      return true;
    }
    const mine = (scope: string | null) =>
      viewer.kind === "system" || scope === null || scope === viewer.personId;
    const payee = working.payees.find((p) => p.id === row.payeeId);
    const splitIds = new Set(splits.map((s) => s.id));
    const tags = working.splitTags
      .filter((st) => splitIds.has(st.splitId))
      .map((st) => working.tags.find((t) => t.id === st.tagId))
      .filter((t): t is TagRow => t !== undefined && !working.deleted.has(t.id));
    const shared = [
      row.descriptionRaw,
      row.notes ?? "",
      splits.flatMap((s) => (s.memo === null ? [] : [s.memo])).join(" "),
      payee !== undefined && payee.scopePersonId === null ? payee.name : "",
      tags
        .filter((t) => t.scopePersonId === null)
        .map((t) => t.name)
        .join(" "),
    ];
    if (searchMatches(search.terms, shared)) return true;
    const scoped = [
      payee !== undefined && payee.scopePersonId !== null ? payee.name : "",
      tags
        .filter((t) => t.scopePersonId !== null)
        .map((t) => t.name)
        .join(" "),
    ];
    const foreign =
      (payee !== undefined && !mine(payee.scopePersonId)) ||
      tags.some((t) => !mine(t.scopePersonId));
    return !foreign && searchMatches(search.terms, [...shared, ...scoped]);
  };
  /** Rows of `visibleRows` a filter keeps, in list order (mirror of `filterConditions`). */
  const filtered = (viewer: Viewer, today: string, f: TransactionFilter): TransactionRow[] => {
    const tagVisible =
      f.tagId === undefined
        ? undefined
        : tagRepo(working, check)
            .list(viewer)
            .some((t) => t.id === f.tagId);
    return visibleRows(viewer)
      .filter((row) => {
        const splits = working.splits.filter((s) => s.transactionId === row.id);
        if (f.accountId !== undefined && row.accountId !== f.accountId) return false;
        if (f.from !== undefined && row.postedOn < f.from) return false;
        if (f.to !== undefined && row.postedOn > f.to) return false;
        if (f.categoryId !== undefined && !splits.some((s) => s.categoryId === f.categoryId)) {
          return false;
        }
        if (f.tagId !== undefined) {
          const carries = splits.some((s) =>
            working.splitTags.some((st) => st.splitId === s.id && st.tagId === f.tagId),
          );
          if (!tagVisible || !carries) return false;
        }
        if (f.payeeId !== undefined && view(viewer, row, today).payeeId !== f.payeeId) {
          return false;
        }
        const size = Math.abs(row.amountCents);
        if (f.minCents !== undefined && size < f.minCents) return false;
        if (f.maxCents !== undefined && size > f.maxCents) return false;
        if (f.type === "in" && row.amountCents <= 0) return false;
        if (f.type === "out" && row.amountCents >= 0) return false;
        if (f.uncategorised === true && !splits.some((s) => s.categoryId === null)) return false;
        if (f.transfers === true && row.transferGroupId === null) return false;
        if (f.hidden === true && !nameHiddenFor(viewer, row, today)) return false;
        if (f.q !== undefined && !searchKeeps(viewer, row, today, f.q, splits)) return false;
        return true;
      })
      .sort((a, b) => byText(`${b.postedOn}|${b.id}`, `${a.postedOn}|${a.id}`));
  };
  /** After `cursor` in list order (older, then lower `id`). */
  const follows = (r: TransactionRow, c: TransactionCursor) =>
    byText(`${r.postedOn}|${r.id}`, `${c.postedOn}|${c.id}`) < 0;
  /** Before `cursor` in list order (newer, then higher `id`). */
  const precedes = (r: TransactionRow, c: TransactionCursor) =>
    byText(`${r.postedOn}|${r.id}`, `${c.postedOn}|${c.id}`) > 0;
  return {
    insert: (row, splits) => {
      check();
      // SQLite's order for each statement: CHECK, then UNIQUE, then foreign keys.
      checkTransaction(row);
      // Deleted lines count: the row stays so the same line is not imported again.
      for (const other of working.transactions) {
        if (other.accountId !== row.accountId) continue;
        if (other.fingerprint === row.fingerprint) {
          throw uniqueViolation("transaction.account_id, transaction.fingerprint");
        }
        if (row.externalId !== null && other.externalId === row.externalId) {
          throw uniqueViolation("transaction.account_id, transaction.external_id");
        }
      }
      references(working.accounts, row.accountId, "transaction.account_id");
      references(working.payees, row.payeeId, "transaction.payee_id");
      references(working.people, row.performedBy, "transaction.performed_by");
      references(working.transferGroups, row.transferGroupId, "transaction.transfer_group_id");
      references(working.people, row.nameHiddenBy, "transaction.name_hidden_by");
      for (const s of splits) checkSplit(s);
      requireSplitIdsFree(working, splits);
      for (const s of splits) requireSplitReferences(working, s);
      working.transactions.push(row);
      working.splits.push(...splits);
    },
    findVisible: (viewer, id, today) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      const row = visibleRows(viewer).find((r) => r.id === id);
      return row === undefined ? undefined : view(viewer, row, today);
    },
    findStored: (viewer, id) => {
      requireViewer(viewer);
      check();
      const row = visibleRows(viewer).find((r) => r.id === id);
      return row === undefined ? undefined : withSplits({ ...row });
    },
    update: (viewer, change) => {
      requireViewer(viewer);
      check();
      const row = visibleRows(viewer).find((r) => r.id === change.id);
      if (row === undefined) return false;
      checked(isDayFormat(change.postedOn), "transaction_posted_on");
      working.transactions[working.transactions.indexOf(row)] = {
        ...row,
        postedOn: change.postedOn,
        amountCents: change.amountCents,
        descriptionRaw: change.descriptionRaw ?? row.descriptionRaw,
        notes: change.notes,
        updatedAt: change.updatedAt,
      };
      return true;
    },
    updateSplitAmount: (splitId, amountCents, at) => {
      check();
      const index = working.splits.findIndex((s) => s.id === splitId);
      const row = working.splits[index];
      if (row === undefined) return false;
      working.splits[index] = { ...row, amountCents, updatedAt: at };
      return true;
    },
    replaceSplits: (transactionId, splits) => {
      check();
      for (const s of splits) {
        if (s.transactionId !== transactionId) {
          throw new Error(`Split ${s.id} belongs to another transaction`);
        }
      }
      for (const s of splits) checkSplit(s);
      // As SQLite: a split not already on this transaction is inserted, so a split ID that
      // another transaction holds (or that the list repeats) is a primary key violation.
      const mine = new Set<string>(
        working.splits.filter((s) => s.transactionId === transactionId).map((s) => s.id),
      );
      requireSplitIdsFree(
        working,
        splits.filter((s) => !mine.has(s.id)),
      );
      for (const s of splits) requireSplitReferences(working, s);
      const keep = new Set<string>(splits.map((s) => s.id));
      const gone = new Set([...mine].filter((id) => !keep.has(id)));
      working.splitTags = working.splitTags.filter((t) => !gone.has(t.splitId));
      working.splits = working.splits
        .filter((s) => !gone.has(s.id))
        .map((s) => {
          if (s.transactionId !== transactionId) return s;
          const next = splits.find((n) => n.id === s.id);
          return next === undefined ? s : storedSplit({ ...next, createdAt: s.createdAt });
        });
      working.splits.push(...splits.filter((s) => !mine.has(s.id)).map(storedSplit));
    },
    updateSplit: (row) => {
      check();
      checkSplit(row);
      requireSplitReferences(working, row);
      const index = working.splits.findIndex((s) => s.id === row.id);
      const before = working.splits[index];
      if (before === undefined) return false;
      working.splits[index] = {
        ...storedSplit(row),
        transactionId: before.transactionId,
        createdAt: before.createdAt,
      };
      return true;
    },
    setNeedsReview: (id, value, at) => {
      check();
      const row = working.transactions.find((r) => r.id === id);
      if (row === undefined || row.needsReview === value) return false;
      working.transactions[working.transactions.indexOf(row)] = {
        ...row,
        needsReview: value,
        updatedAt: at,
      };
      return true;
    },
    setNameHidden: (viewer, id, by, until, at) => {
      requireViewer(viewer);
      check();
      const row = visibleRows(viewer).find((r) => r.id === id);
      if (row === undefined) return false;
      const person = by as TransactionRow["nameHiddenBy"];
      references(working.people, person, "transaction.name_hidden_by");
      working.transactions[working.transactions.indexOf(row)] = {
        ...row,
        nameHiddenBy: person,
        nameHiddenUntil: until,
        updatedAt: at,
      };
      return true;
    },
    setTransferGroup: (ids, groupId, at) => {
      check();
      const group = groupId as TransactionRow["transferGroupId"];
      references(working.transferGroups, group, "transaction.transfer_group_id");
      let changed = 0;
      for (const id of ids) {
        const row = working.transactions.find((r) => r.id === id);
        if (row === undefined) continue;
        working.transactions[working.transactions.indexOf(row)] = {
          ...row,
          transferGroupId: group,
          updatedAt: at,
        };
        changed += 1;
      }
      return changed;
    },
    softDelete: (viewer, id, at) => {
      requireViewer(viewer);
      check();
      const row = visibleRows(viewer).find((r) => r.id === id);
      if (row === undefined) return false;
      working.deleted.add(id);
      working.transactions[working.transactions.indexOf(row)] = { ...row, updatedAt: at };
      return true;
    },
    hidingsBy: (personId) => {
      check();
      return working.transactions
        .filter((t) => t.nameHiddenBy === personId)
        .sort((a, b) => byText(a.id, b.id))
        .map((row) => withSplits({ ...row }));
    },
    clearNameHidden: (ids, at) => {
      check();
      const wanted = new Set<string>(ids);
      let changed = 0;
      working.transactions = working.transactions.map((row) => {
        if (!wanted.has(row.id)) return row;
        changed += 1;
        return { ...row, nameHiddenBy: null, nameHiddenUntil: null, updatedAt: at };
      });
      return changed;
    },
    clearScopedPayees: (personId) => {
      check();
      const mine = new Set<string>(
        working.payees.filter((p) => p.scopePersonId === personId).map((p) => p.id),
      );
      let changed = 0;
      working.transactions = working.transactions.map((row) => {
        if (row.payeeId === null || !mine.has(row.payeeId)) return row;
        changed += 1;
        return { ...row, payeeId: null };
      });
      return changed;
    },
    clearPropertyLinks: (propertyId) => {
      check();
      let changed = 0;
      working.splits = working.splits.map((row) => {
        if (row.propertyId !== propertyId) return row;
        changed += 1;
        return { ...row, propertyId: null };
      });
      return changed;
    },
    unlinkGroup: (groupId) => {
      check();
      let changed = 0;
      working.transactions = working.transactions.map((row) => {
        if (row.transferGroupId !== groupId) return row;
        changed += 1;
        return { ...row, transferGroupId: null };
      });
      return changed;
    },
    deleteForAccount: (accountId) => {
      check();
      const gone = new Set<string>(
        working.transactions.filter((t) => t.accountId === accountId).map((t) => t.id),
      );
      const goneSplits = new Set<string>(
        working.splits.filter((s) => gone.has(s.transactionId)).map((s) => s.id),
      );
      working.splitTags = working.splitTags.filter((t) => !goneSplits.has(t.splitId));
      working.splits = working.splits.filter((s) => !gone.has(s.transactionId));
      working.transactions = working.transactions.filter((t) => !gone.has(t.id));
      for (const id of gone) working.deleted.delete(id);
    },
    tombstoneTransactionKeys: (ids) => {
      check();
      const wanted = new Set<string>(ids);
      working.transactions = working.transactions.map((t) =>
        wanted.has(t.id)
          ? {
              ...t,
              fingerprint: `undone:${t.id}:${t.fingerprint}`,
              externalId: t.externalId === null ? null : `undone:${t.id}:${t.externalId}`,
            }
          : t,
      );
    },
    hasLiveBefore: (accountId, date, exceptImportId) => {
      check();
      return working.transactions.some(
        (t) =>
          t.accountId === accountId &&
          !working.deleted.has(t.id) &&
          t.postedOn < date &&
          t.importId !== exceptImportId,
      );
    },
    latestPostedOn: (viewer, accountId) => {
      requireViewer(viewer);
      check();
      let latest: string | undefined;
      for (const row of visibleRows(viewer)) {
        if (row.accountId !== accountId) continue;
        if (latest === undefined || row.postedOn > latest) latest = row.postedOn;
      }
      return latest;
    },
    listManualAfter: (viewer, accountId, day, limit) => {
      requireViewer(viewer);
      check();
      const after = visibleRows(viewer).filter(
        (r) => r.accountId === accountId && r.postedOn > day,
      );
      const isManual = (r: TransactionRow) => r.importId === null && r.externalId === null;
      const manual = after
        .filter(isManual)
        .sort((a, b) => byText(`${a.postedOn}|${a.id}`, `${b.postedOn}|${b.id}`))
        .slice(0, limit)
        .map((r) => ({ id: r.id as string, postedOn: r.postedOn }));
      return { manual, importedCount: after.filter((r) => !isManual(r)).length };
    },
    listVisible: (viewer, today) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      return visibleRows(viewer)
        .sort((a, b) => byText(`${b.postedOn}|${b.id}`, `${a.postedOn}|${a.id}`))
        .map((row) => view(viewer, row, today));
    },
    listPage: (viewer, today, filter, at, limit) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      const rows = filtered(viewer, today, filter);
      if ("after" in at) {
        return rows
          .filter((r) => follows(r, at.after))
          .slice(0, limit)
          .map((row) => view(viewer, row, today));
      }
      if ("before" in at) {
        const earlier = rows.filter((r) => precedes(r, at.before));
        return earlier
          .slice(Math.max(0, earlier.length - limit))
          .map((row) => view(viewer, row, today));
      }
      return rows.slice(at.offset, at.offset + limit).map((row) => view(viewer, row, today));
    },
    summarise: (viewer, today, filter) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      const rows = filtered(viewer, today, filter);
      let inCents = 0;
      let outCents = 0;
      for (const r of rows) {
        if (r.amountCents > 0) inCents += r.amountCents;
        else if (r.amountCents < 0) outCents -= r.amountCents;
      }
      return { count: rows.length, inCents, outCents };
    },
    cashFlowTotals: (viewer, today, range, scope) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      let moneyInCents = 0;
      let moneyOutCents = 0;
      let sharedOutCents = 0;
      for (const row of visibleRows(viewer)) {
        if (row.postedOn < range.from || row.postedOn > range.to) continue;
        for (const s of working.splits.filter((x) => x.transactionId === row.id)) {
          const kind = splitFlowKindFor(working, viewer, row, s);
          if (kind === "income") moneyInCents += s.amountCents;
          else if (kind === "expense") {
            moneyOutCents -= s.amountCents;
            // Only public accounts feed the shared total (AD-7), so only they are replaced.
            if (
              s.beneficiary === "shared" &&
              working.accounts.find((a) => a.id === row.accountId)?.isPrivate === false
            )
              sharedOutCents -= s.amountCents;
          }
        }
      }
      if (scope !== undefined) moneyOutCents += scope.mineShareCents - sharedOutCents;
      moneyOutCents = moneyOutCents || 0;
      return { moneyInCents, moneyOutCents, keptCents: moneyInCents - moneyOutCents || 0 };
    },
    sharedFigures: (viewer, today, range) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      const ownersOf = (accountId: string) =>
        working.accountOwners.filter((o) => o.accountId === accountId);
      let sharedExpenseCents = 0;
      const byPerson = new Map<string, number>();
      for (const row of visibleRows(viewer)) {
        if (row.postedOn < range.from || row.postedOn > range.to) continue;
        const acct = working.accounts.find((a) => a.id === row.accountId);
        if (acct === undefined || acct.isPrivate) continue;
        const owners = ownersOf(acct.id);
        const cp = flowCounterpartAccountFor(working, row);
        const cpOwners = cp === null ? null : cp.isPrivate ? 1 : ownersOf(cp.id).length;
        for (const s of working.splits.filter((x) => x.transactionId === row.id)) {
          const kind = splitFlowKindFor(working, viewer, row, s, true);
          const shared = s.beneficiary === "shared";
          if (kind === "expense" && shared) sharedExpenseCents -= s.amountCents;
          let payer: string | null = null;
          let cents = 0;
          if (owners.length >= 2 && s.amountCents > 0 && cpOwners !== null && cpOwners < 2) {
            payer = row.performedBy;
            cents = s.amountCents;
          } else if (kind === "expense" && shared && owners.length === 1) {
            const sole = [...owners].map((o) => o.personId).sort(byText)[0] ?? null;
            payer = row.performedBy ?? sole;
            cents = -s.amountCents;
          }
          if (payer !== null) byPerson.set(payer, (byPerson.get(payer) ?? 0) + cents);
        }
      }
      return {
        sharedExpenseCents: sharedExpenseCents || 0,
        contributions: [...byPerson.entries()]
          .filter(([, cents]) => cents !== 0)
          .sort(([x], [y]) => byText(x, y))
          .map(([personId, cents]) => ({ personId, cents })),
      };
    },
    sharedCategorisedSpendCents: (viewer, today, range) => {
      requireViewer(viewer);
      requireDay(today, "sharedCategorisedSpendCents");
      check();
      let cents = 0;
      for (const row of visibleRows(viewer)) {
        if (row.postedOn < range.from || row.postedOn > range.to) continue;
        const acct = working.accounts.find((a) => a.id === row.accountId);
        if (acct === undefined || acct.isPrivate) continue;
        for (const s of working.splits.filter((x) => x.transactionId === row.id)) {
          if (s.categoryId === null) continue;
          if (s.beneficiary !== "shared") continue;
          if (splitFlowKindFor(working, viewer, row, s, true) === "expense") cents -= s.amountCents;
        }
      }
      return cents || 0;
    },
    sumSplitCents: (viewer, accountIds, categoryIds, range) => {
      requireViewer(viewer);
      check();
      if (accountIds.length === 0 || categoryIds.length === 0) return 0;
      const accounts = new Set<string>(accountIds);
      const categories = new Set<string>(categoryIds);
      let total = 0;
      for (const row of visibleRows(viewer)) {
        if (!accounts.has(row.accountId)) continue;
        if (row.postedOn < range.from || row.postedOn > range.to) continue;
        for (const s of working.splits.filter((x) => x.transactionId === row.id)) {
          if (s.categoryId !== null && categories.has(s.categoryId)) total += s.amountCents;
        }
      }
      return total;
    },
    flowBreakdown: (viewer, today, range) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      const sums = new Map<string, FlowBreakdownRow>();
      for (const row of visibleRows(viewer)) {
        if (row.postedOn < range.from || row.postedOn > range.to) continue;
        // The projected payee (mirror of `visibleTxn`'s `payeeId`/`payeeName`).
        const shown = view(viewer, row, today);
        for (const s of working.splits.filter((x) => x.transactionId === row.id)) {
          const kind = splitFlowKindFor(working, viewer, row, s);
          if (kind !== "income" && kind !== "expense") continue;
          // A 0-cent split adds nothing and would only make a 0-cent row.
          if (s.amountCents === 0) continue;
          const key = JSON.stringify([kind, s.categoryId, shown.payeeId]);
          const cat =
            s.categoryId === null
              ? undefined
              : working.categories.find((c) => c.id === s.categoryId);
          const group =
            cat === undefined
              ? undefined
              : working.categoryGroups.find((g) => g.id === cat.groupId);
          const before = sums.get(key);
          const cents = (before?.cents ?? 0) + (kind === "income" ? s.amountCents : -s.amountCents);
          sums.set(key, {
            kind,
            groupId: group?.id ?? null,
            groupName: group?.name ?? null,
            categoryId: cat?.id ?? null,
            categoryName: cat?.name ?? null,
            payeeId: shown.payeeId,
            payeeName: shown.payeeName,
            logoAttachmentId: shown.logoAttachmentId,
            cents,
          });
        }
      }
      const nullsFirst = (x: string | null, y: string | null) =>
        x === y ? 0 : x === null ? -1 : y === null ? 1 : byText(x, y);
      return [...sums.values()]
        .map((r) => ({ ...r, cents: r.cents || 0 }))
        .sort(
          (x, y) =>
            byText(x.kind, y.kind) ||
            nullsFirst(x.categoryId, y.categoryId) ||
            nullsFirst(x.payeeId, y.payeeId),
        );
    },
    propertyMonths: (viewer, propertyId) => {
      requireViewer(viewer);
      check();
      const sums = new Map<string, PropertyMonthRow>();
      for (const row of visibleRows(viewer)) {
        const month = row.postedOn.slice(0, 7);
        for (const s of working.splits.filter((x) => x.transactionId === row.id)) {
          if (s.propertyId !== propertyId) continue;
          const kind = splitFlowKindFor(working, viewer, row, s);
          const key = JSON.stringify([month, row.accountId, kind, s.categoryId]);
          const before = sums.get(key);
          const cat =
            s.categoryId === null
              ? undefined
              : working.categories.find((c) => c.id === s.categoryId);
          sums.set(key, {
            month,
            accountId: row.accountId,
            flowKind: kind,
            categoryId: s.categoryId,
            categoryName: cat?.name ?? null,
            cents: (before?.cents ?? 0) + s.amountCents,
          });
        }
      }
      const nullsFirst = (x: string | null, y: string | null) =>
        x === y ? 0 : x === null ? -1 : y === null ? 1 : byText(x, y);
      return (
        [...sums.values()]
          .map((r) => ({ ...r, cents: r.cents || 0 }))
          // Match the SQL's `HAVING sum(...) <> 0`: a group whose splits cancel to zero cents
          // is no figure, and must not open a phantom month in the property's window.
          .filter((r) => r.cents !== 0)
          .sort(
            (x, y) =>
              byText(x.month, y.month) ||
              byText(x.accountId, y.accountId) ||
              byText(x.flowKind, y.flowKind) ||
              nullsFirst(x.categoryId, y.categoryId),
          )
      );
    },
    merchantLeaks: (viewer, today, range) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      const txnExpenseSpends = new Map<
        string,
        { payeeId: string; payeeName: string; cents: number }
      >();
      for (const row of visibleRows(viewer)) {
        if (row.postedOn < range.from || row.postedOn > range.to) continue;
        const shown = view(viewer, row, today);
        if (shown.payeeId === null || shown.payeeName === null) continue;
        let txnSpend = 0;
        for (const s of working.splits.filter((x) => x.transactionId === row.id)) {
          const kind = splitFlowKindFor(working, viewer, row, s);
          if (kind === "expense" && s.amountCents < 0) {
            txnSpend += -s.amountCents;
          }
        }
        if (txnSpend > 0) {
          txnExpenseSpends.set(row.id, {
            payeeId: shown.payeeId,
            payeeName: shown.payeeName,
            cents: txnSpend,
          });
        }
      }

      const payeeMap = new Map<
        string,
        { payeeId: string; payeeName: string; amounts: { id: string; cents: number }[] }
      >();
      for (const [txnId, t] of txnExpenseSpends.entries()) {
        const existing = payeeMap.get(t.payeeId);
        if (existing) {
          existing.amounts.push({ id: txnId, cents: t.cents });
        } else {
          payeeMap.set(t.payeeId, {
            payeeId: t.payeeId,
            payeeName: t.payeeName,
            amounts: [{ id: txnId, cents: t.cents }],
          });
        }
      }

      const qualifying: LeakMerchantRow[] = [];
      for (const item of payeeMap.values()) {
        if (item.amounts.length < 4) continue;
        item.amounts.sort((a, b) => a.cents - b.cents || byText(a.id, b.id));
        const count = item.amounts.length;
        const totalCents = item.amounts.reduce((sum, c) => sum + c.cents, 0);
        let medianCents: number;
        if (count % 2 === 1) {
          medianCents = item.amounts[Math.floor(count / 2)]?.cents ?? 0;
        } else {
          const m1 = item.amounts[count / 2 - 1]?.cents ?? 0;
          const m2 = item.amounts[count / 2]?.cents ?? 0;
          medianCents = Math.round((m1 + m2) / 2);
        }

        if (medianCents <= 2500) {
          qualifying.push({
            payeeId: item.payeeId,
            payeeName: item.payeeName,
            count,
            totalCents,
            medianCents,
          });
        }
      }

      qualifying.sort(
        (a, b) =>
          b.totalCents - a.totalCents ||
          byText(a.payeeName, b.payeeName) ||
          byText(a.payeeId, b.payeeId),
      );

      return qualifying.slice(0, 5);
    },
    countBefore: (viewer, today, filter, cursor) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      return filtered(viewer, today, filter).filter((r) => precedes(r, cursor)).length;
    },
    dayNets: (viewer, today, filter, days) => {
      requireViewer(viewer);
      requireDay(today, "visibleTxn");
      check();
      const wanted = new Set(days);
      const nets: Record<string, number> = {};
      for (const r of filtered(viewer, today, filter)) {
        if (wanted.has(r.postedOn)) nets[r.postedOn] = (nets[r.postedOn] ?? 0) + r.amountCents;
      }
      return nets;
    },
    listForDedupe: (accountId, dates) => {
      check();
      if (dates.length === 0) return [];
      const dateSet = new Set(dates);
      return working.transactions
        .filter((t) => t.accountId === accountId && dateSet.has(t.postedOn))
        .map((t) => ({
          id: t.id,
          externalId: t.externalId,
          fingerprint: t.fingerprint,
          postedOn: t.postedOn,
          amountCents: t.amountCents,
          descriptionRaw: t.descriptionRaw,
        }));
    },
    listTransferCandidates: (viewer, query) => {
      requireViewer(viewer);
      check();
      return visibleRows(viewer)
        .filter(
          (t) =>
            t.transferGroupId === null &&
            t.amountCents === query.amountCents &&
            t.postedOn >= query.from &&
            t.postedOn <= query.to &&
            t.accountId !== query.excludeAccountId,
        )
        .sort((a, b) => byText(`${a.postedOn}|${a.id}`, `${b.postedOn}|${b.id}`))
        .map((t) => ({
          id: t.id,
          accountId: t.accountId,
          postedOn: t.postedOn,
          amountCents: t.amountCents,
        }));
    },
    listNearDuplicates: (accountId, amountCents, from, to) => {
      check();
      return working.transactions
        .filter(
          (t) =>
            t.accountId === accountId &&
            !working.deleted.has(t.id) &&
            t.amountCents === amountCents &&
            t.postedOn >= from &&
            t.postedOn <= to,
        )
        .sort((a, b) => byText(`${a.postedOn}|${a.id}`, `${b.postedOn}|${b.id}`))
        .map((t) => ({
          id: t.id,
          externalId: t.externalId,
          postedOn: t.postedOn,
          amountCents: t.amountCents,
          descriptionRaw: t.descriptionRaw,
        }));
    },
    findByExternalId: (accountId, externalId) => {
      check();
      const t = working.transactions.find(
        (row) => row.accountId === accountId && row.externalId === externalId,
      );
      return t === undefined ? undefined : { id: t.id };
    },
    findByFingerprint: (accountId, fingerprint) => {
      check();
      const t = working.transactions.find(
        (row) => row.accountId === accountId && row.fingerprint === fingerprint,
      );
      return t === undefined ? undefined : { id: t.id };
    },
  };
}

/** Mirror of `visibleAudit` and `auditHiddenUntil` (AD-3, AD-4). */
function auditVisible(working: MemoryState, viewer: Viewer, row: AuditRow): boolean {
  if (viewer.kind === "system") return true;
  const account =
    row.accountId === null ? undefined : working.accounts.find((a) => a.id === row.accountId);
  const accountOk =
    row.accountId === null || (account !== undefined && accountVisible(working, viewer, account));
  return accountOk && (row.personId === null || row.personId === viewer.personId);
}

function auditHiddenUntil(
  working: MemoryState,
  viewer: Viewer,
  row: AuditRow,
  today: string,
): string | null {
  if (viewer.kind === "system" || row.entity !== "transaction") return null;
  const hide = (until: unknown, by: unknown): string | null => {
    if (typeof until !== "string" || until.slice(0, 10) <= today) return null;
    return by === viewer.personId ? null : until;
  };
  const candidates: (string | null)[] = [];
  const txn = working.transactions.find((t) => t.id === row.entityId);
  candidates.push(txn === undefined ? null : hide(txn.nameHiddenUntil, txn.nameHiddenBy));
  for (const json of [row.before, row.after]) {
    const state = parseJson(json) as Record<string, unknown> | null;
    candidates.push(
      state === null || typeof state !== "object"
        ? null
        : hide(state.nameHiddenUntil, state.nameHiddenBy),
    );
  }
  const found = candidates.filter((c): c is string => c !== null);
  return found.length === 0 ? null : found.reduce((a, b) => (a >= b ? a : b));
}

/** `JSON.parse`, or null when `json` is null or not valid JSON (SQLite's `json_valid` guard). */
function parseJson(json: string | null): unknown {
  if (json === null) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

/** The `owners` list of an account's audit JSON, or undefined when there is none (mirror of the SQL adapter). */
function ownersOf(json: string | null): AuditedOwner[] | undefined {
  const owners = (parseJson(json) as { owners?: unknown } | null)?.owners;
  if (!Array.isArray(owners)) return undefined;
  const out: AuditedOwner[] = [];
  for (const owner of owners as { personId?: unknown; shareBp?: unknown }[]) {
    if (typeof owner?.personId !== "string" || typeof owner.shareBp !== "number") return undefined;
    out.push({ personId: owner.personId, shareBp: owner.shareBp });
  }
  return out;
}

/** The keys the audit scrub nulls while a name is hidden (mirror of `json_replace`). */
const HIDDEN_AUDIT_KEYS = ["descriptionRaw", "payeeId", "fingerprint", "externalId"] as const;

function auditRepo(working: MemoryState, check: () => void, failAudit: () => boolean) {
  // Mirror of the SQL scrub: JSON that is not valid comes back null (fail closed); while hidden,
  // the name keys present are nulled and none is added; a payee the viewer may not see (the
  // payee scope rule of `visibleTxn`) is nulled the same way.
  const payeeVisible = (viewer: Viewer, id: string): boolean =>
    viewer.kind === "system" ||
    working.payees.some(
      (p) => p.id === id && (p.scopePersonId === null || p.scopePersonId === viewer.personId),
    );
  const scrub = (viewer: Viewer, json: string | null, hidden: boolean): string | null => {
    if (json === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return null;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return json;
    const out: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
    if (hidden) {
      for (const key of HIDDEN_AUDIT_KEYS) if (key in out) out[key] = null;
    } else if (typeof out.payeeId === "string" && !payeeVisible(viewer, out.payeeId)) {
      out.payeeId = null;
    } else {
      return json;
    }
    return JSON.stringify(out);
  };
  return {
    append: (row: AuditRow) => {
      check();
      if (failAudit()) throw new Error("audit append failed");
      working.audit.push(row);
    },
    scopeToPerson: (accountId: string, personId: string): void => {
      check();
      // Mirror of the SQL UPDATE: rows are replaced (they are readonly), only person_id changes.
      const order = (row: AuditRow) => `${row.at}|${row.id}`;
      const flip = working.audit
        .filter((row) => {
          if (row.accountId !== accountId || row.entity !== "account") return false;
          if (row.action !== "set_privacy") return false;
          // A transition only: a redundant private → private switch does not restart the era.
          const before = parseJson(row.before) as Record<string, unknown> | null;
          const after = parseJson(row.after) as Record<string, unknown> | null;
          return (
            before !== null &&
            typeof before === "object" &&
            before.isPrivate === false &&
            after !== null &&
            typeof after === "object" &&
            after.isPrivate === true
          );
        })
        .reduce<AuditRow | undefined>(
          (latest, row) =>
            latest === undefined || byText(order(row), order(latest)) > 0 ? row : latest,
          undefined,
        );
      working.audit = working.audit.map((row) =>
        row.accountId === accountId &&
        row.personId === null &&
        (flip === undefined || byText(order(row), order(flip)) > 0)
          ? { ...row, personId }
          : row,
      );
    },
    deleteForAccount: (accountId: string): number => {
      check();
      const before = working.audit.length;
      working.audit = working.audit.filter((row) => row.accountId !== accountId);
      return before - working.audit.length;
    },
    deleteForPerson: (personId: string): number => {
      check();
      const before = working.audit.length;
      working.audit = working.audit.filter((row) => row.personId !== personId);
      return before - working.audit.length;
    },
    ownerChanges: (viewer: Viewer, accountId: string): OwnerChange[] => {
      requireViewer(viewer);
      check();
      return working.audit
        .filter(
          (row) =>
            row.accountId === accountId &&
            row.entity === "account" &&
            row.action === "update" &&
            auditVisible(working, viewer, row),
        )
        .sort((a, b) => byText(`${a.at}|${a.id}`, `${b.at}|${b.id}`))
        .flatMap((row) => {
          const before = ownersOf(row.before);
          const after = ownersOf(row.after);
          return before === undefined || after === undefined
            ? []
            : [{ id: row.id, at: row.at, actor: row.actor, before, after }];
        });
    },
    listVisible: (viewer: Viewer, today: string): AuditView[] => {
      requireViewer(viewer);
      requireDay(today, "auditHiddenUntil");
      check();
      return working.audit
        .filter((row) => auditVisible(working, viewer, row))
        .sort((a, b) => byText(`${a.at}|${a.id}`, `${b.at}|${b.id}`))
        .map((row) => {
          const hiddenUntil = auditHiddenUntil(working, viewer, row, today);
          const hidden = hiddenUntil !== null;
          return {
            ...row,
            before: scrub(viewer, row.before, hidden),
            after: scrub(viewer, row.after, hidden),
            hiddenUntil,
          };
        });
    },
  };
}

/** Throws SQLite's CHECK error, named as the schema names the constraint, unless `ok`. */
function checked(ok: boolean, name: string): void {
  if (!ok) throw new Error(`CHECK constraint failed: ${name}`);
}

const oneOf = (list: readonly string[], value: string) => list.includes(value);

/** SQLite's `GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`. */
const isDayFormat = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

function assertGroupKind(kind: string): void {
  checked(oneOf(CATEGORY_GROUP_KINDS, kind), "category_group_kind");
}

function assertMatchKind(kind: string): void {
  checked(oneOf(["exact", "contains", "prefix", "regex"], kind), "payee_alias_match_kind");
}

/** Mirror of the CHECK constraints on `transaction`. */
function checkTransaction(row: Pick<TransactionRow, "status" | "postedOn">): void {
  checked(row.status === "pending" || row.status === "posted", "transaction_status");
  checked(isDayFormat(row.postedOn), "transaction_posted_on");
}

/**
 * Mirror of inserting `account_owner` rows, in SQLite's order: the share CHECK, the primary key
 * (account, person) against the owners that stay (`keep`) and each other, then the foreign
 * keys. `alsoAccounts` are accounts inserted in the same statement batch.
 */
function requireOwnersInsertable(
  working: MemoryState,
  owners: readonly AccountOwnerRow[],
  keep: (owner: AccountOwnerRow) => boolean,
  alsoAccounts: readonly string[] = [],
): void {
  for (const owner of owners) {
    checked(owner.shareBp >= 1 && owner.shareBp <= 10_000, "account_owner_share_bp");
  }
  const taken = new Set(
    working.accountOwners.filter(keep).map((o) => `${o.accountId}|${o.personId}`),
  );
  for (const owner of owners) {
    const key = `${owner.accountId}|${owner.personId}`;
    if (taken.has(key)) {
      throw uniqueViolation("account_owner.account_id, account_owner.person_id");
    }
    taken.add(key);
  }
  for (const owner of owners) {
    if (!alsoAccounts.includes(owner.accountId)) {
      references(working.accounts, owner.accountId, "account_owner.account_id");
    }
    references(working.people, owner.personId, "account_owner.person_id");
  }
}

const uniqueViolation = (what: string) => new Error(`UNIQUE constraint failed: ${what}`);

/** Throws SQLite's foreign key error unless `id` is null or among `rows`. */
function references(rows: readonly { readonly id: string }[], id: string | null, what: string) {
  if (id !== null && !rows.some((row) => row.id === id)) {
    throw new Error(`FOREIGN KEY constraint failed: ${what}`);
  }
}

function requireViewer(viewer: Viewer | undefined): asserts viewer is Viewer {
  if (viewer === undefined || viewer === null) throw new TypeError("a viewer is required");
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const inScope = (viewer: Viewer, row: { readonly scopePersonId: string | null }) =>
  viewer.kind === "system" || row.scopePersonId === null || row.scopePersonId === viewer.personId;

function institutionRepo(working: MemoryState, check: () => void): InstitutionRepo {
  const live = () => working.institutions.filter((row) => !working.deleted.has(row.id));
  return {
    insert: (row) => {
      check();
      checked(oneOf(INSTITUTION_KINDS, row.kind), "institution_kind");
      working.institutions.push(row);
    },
    find: (viewer, id) => {
      requireViewer(viewer);
      check();
      return live().find((row) => row.id === id);
    },
    list: (viewer) => {
      requireViewer(viewer);
      check();
      return live().sort((a, b) => byText(`${a.name}|${a.id}`, `${b.name}|${b.id}`));
    },
    update: (row) => {
      check();
      const at = working.institutions.findIndex(
        (r) => r.id === row.id && !working.deleted.has(r.id),
      );
      const before = working.institutions[at];
      if (before === undefined) throw new Error(`Institution ${row.id} not found`);
      checked(oneOf(INSTITUTION_KINDS, row.kind), "institution_kind");
      working.institutions[at] = {
        ...before,
        name: row.name,
        kind: row.kind,
        websiteUrl: row.websiteUrl,
        updatedAt: row.updatedAt,
      };
    },
    softDelete: (id, at) => {
      check();
      if (!live().some((row) => row.id === id)) return false;
      working.deleted.add(id);
      working.institutions = working.institutions.map((row) =>
        row.id === id ? { ...row, updatedAt: at } : row,
      );
      return true;
    },
  };
}

function balanceSnapshotRepo(working: MemoryState, check: () => void): BalanceSnapshotRepo {
  return {
    insert: (row) => {
      check();
      checked(oneOf(BALANCE_SOURCES, row.source), "balance_snapshot_source");
      checked(isDayFormat(row.asOf), "balance_snapshot_as_of");
      references(working.accounts, row.accountId, "balance_snapshot.account_id");
      if (row.importBatchId !== null) {
        references(working.importBatches, row.importBatchId, "balance_snapshot.import_batch_id");
      }
      working.balanceSnapshots.push(row);
    },
    listVisible: (viewer, accountId) => {
      requireViewer(viewer);
      check();
      const account = working.accounts.find((row) => row.id === accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return [];
      return working.balanceSnapshots
        .filter((row) => row.accountId === accountId)
        .sort((a, b) => byText(`${b.asOf}|${b.id}`, `${a.asOf}|${a.id}`));
    },
    deleteByImportBatch: (batchId) => {
      check();
      const gone = working.balanceSnapshots.filter((s) => s.importBatchId === batchId);
      working.balanceSnapshots = working.balanceSnapshots.filter(
        (s) => s.importBatchId !== batchId,
      );
      return gone;
    },
    deleteForAccount: (accountId) => {
      check();
      const before = working.balanceSnapshots.length;
      working.balanceSnapshots = working.balanceSnapshots.filter((s) => s.accountId !== accountId);
      return before - working.balanceSnapshots.length;
    },
    balanceAsOf: (viewer, accountId, date) => {
      requireViewer(viewer);
      check();
      const account = working.accounts.find((row) => row.id === accountId);
      if (account === undefined || !accountVisible(working, viewer, account)) return undefined;
      // Mirror of `balance.ts` in packages/db: the same snapshot pick and window.
      const snapshot = working.balanceSnapshots
        .filter((row) => row.accountId === accountId && row.asOf <= date)
        .sort((a, b) =>
          byText(`${b.asOf}|${b.createdAt}|${b.id}`, `${a.asOf}|${a.createdAt}|${a.id}`),
        )[0];
      const after = snapshot?.asOf ?? "";
      return (
        (snapshot?.balanceCents ?? 0) +
        working.transactions
          .filter(
            (t) =>
              t.accountId === accountId &&
              !working.deleted.has(t.id) &&
              t.postedOn <= date &&
              t.postedOn > after,
          )
          .reduce((sum, t) => sum + t.amountCents, 0)
      );
    },
  };
}

function transferGroupRepo(working: MemoryState, check: () => void): TransferGroupRepo {
  return {
    insert: (row) => {
      check();
      checked(oneOf(TRANSFER_MATCHES, row.matchedBy), "transfer_group_matched_by");
      working.transferGroups.push(row);
    },
    find: (viewer, id) => {
      requireViewer(viewer);
      check();
      const group = working.transferGroups.find((row) => row.id === id);
      if (group === undefined) return undefined;
      const seen = working.transactions.some((txn) => {
        if (txn.transferGroupId !== id || working.deleted.has(txn.id)) return false;
        const account = working.accounts.find((row) => row.id === txn.accountId);
        return account !== undefined && accountVisible(working, viewer, account);
      });
      return seen ? group : undefined;
    },
    delete: (id) => {
      check();
      if (working.transactions.some((t) => t.transferGroupId === id)) {
        throw new Error("FOREIGN KEY constraint failed: transaction.transfer_group_id");
      }
      const index = working.transferGroups.findIndex((row) => row.id === id);
      if (index < 0) return false;
      working.transferGroups.splice(index, 1);
      return true;
    },
    members: (viewer, id) => {
      requireViewer(viewer);
      check();
      const live = working.transactions
        .filter((t) => t.transferGroupId === id && !working.deleted.has(t.id))
        .sort((a, b) => byText(a.id, b.id));
      const rows = live.filter((t) => {
        const account = working.accounts.find((row) => row.id === t.accountId);
        return account !== undefined && accountVisible(working, viewer, account);
      });
      return { rows, hidden: live.length - rows.length };
    },
    upkeepMembers: (id) => {
      check();
      return working.transactions
        .filter((t) => t.transferGroupId === id && !working.deleted.has(t.id))
        .sort((a, b) => byText(a.id, b.id));
    },
    idsInAccount: (accountId) => {
      check();
      return [
        ...new Set(
          working.transactions.flatMap((t) =>
            t.accountId === accountId && t.transferGroupId !== null
              ? [t.transferGroupId as string]
              : [],
          ),
        ),
      ].sort(byText);
    },
  };
}

function categoryGroupRepo(working: MemoryState, check: () => void): CategoryGroupRepo {
  return {
    insert: (row) => {
      check();
      if (working.categoryGroups.some((g) => g.name === row.name)) {
        throw uniqueViolation("category_group.name");
      }
      assertGroupKind(row.kind);
      working.categoryGroups.push(row);
    },
    update: (row) => {
      check();
      const at = working.categoryGroups.findIndex((g) => g.id === row.id);
      const before = working.categoryGroups[at];
      if (before === undefined) throw new Error(`Category group ${row.id} not found`);
      if (working.categoryGroups.some((g) => g.id !== row.id && g.name === row.name)) {
        throw uniqueViolation("category_group.name");
      }
      assertGroupKind(row.kind);
      working.categoryGroups[at] = {
        ...before,
        name: row.name,
        kind: row.kind,
        sort: row.sort,
        updatedAt: row.updatedAt,
      };
    },
    find: (viewer, id) => {
      requireViewer(viewer);
      check();
      return working.categoryGroups.find((row) => row.id === id);
    },
    list: (viewer) => {
      requireViewer(viewer);
      check();
      return [...working.categoryGroups].sort(
        (a, b) => a.sort - b.sort || byText(a.name, b.name) || byText(a.id, b.id),
      );
    },
  };
}

function categoryRepo(working: MemoryState, check: () => void): CategoryRepo {
  const live = () => working.categories.filter((row) => !working.deleted.has(row.id));
  return {
    insert: (row) => {
      check();
      references(working.categoryGroups, row.groupId, "category.group_id");
      if (live().some((c) => c.groupId === row.groupId && c.name === row.name)) {
        throw uniqueViolation("category.group_id, category.name");
      }
      working.categories.push(row);
    },
    update: (row) => {
      check();
      const at = working.categories.findIndex((c) => c.id === row.id && !working.deleted.has(c.id));
      const before = working.categories[at];
      if (before === undefined) throw new Error(`Category ${row.id} not found`);
      references(working.categoryGroups, row.groupId, "category.group_id");
      if (live().some((c) => c.id !== row.id && c.groupId === row.groupId && c.name === row.name)) {
        throw uniqueViolation("category.group_id, category.name");
      }
      working.categories[at] = {
        ...before,
        groupId: row.groupId,
        name: row.name,
        isFixedCost: row.isFixedCost,
        updatedAt: row.updatedAt,
      };
    },
    find: (viewer, id) => {
      requireViewer(viewer);
      check();
      return live().find((row) => row.id === id);
    },
    list: (viewer) => {
      requireViewer(viewer);
      check();
      return live().sort((a, b) => byText(`${a.name}|${a.id}`, `${b.name}|${b.id}`));
    },
    softDelete: (id, at) => {
      check();
      if (!live().some((row) => row.id === id)) return false;
      working.deleted.add(id);
      working.categories = working.categories.map((row) =>
        row.id === id ? { ...row, updatedAt: at } : row,
      );
      return true;
    },
  };
}

function taxCategoryRepo(working: MemoryState, check: () => void): TaxCategoryRepo {
  return {
    insert: (row) => {
      check();
      if (working.taxCategories.some((t) => t.code === row.code)) {
        throw uniqueViolation("tax_category.code");
      }
      if (row.defaultDeductibleBp < 0 || row.defaultDeductibleBp > 10_000) {
        throw new Error("CHECK constraint failed: tax_category_default_deductible_bp");
      }
      working.taxCategories.push(row);
    },
    update: (row) => {
      check();
      const at = working.taxCategories.findIndex((t) => t.id === row.id);
      const before = working.taxCategories[at];
      if (before === undefined) throw new Error(`Tax category ${row.id} not found`);
      if (working.taxCategories.some((t) => t.id !== row.id && t.code === row.code)) {
        throw uniqueViolation("tax_category.code");
      }
      if (row.defaultDeductibleBp < 0 || row.defaultDeductibleBp > 10_000) {
        throw new Error("CHECK constraint failed: tax_category_default_deductible_bp");
      }
      working.taxCategories[at] = {
        ...before,
        code: row.code,
        label: row.label,
        defaultDeductibleBp: row.defaultDeductibleBp,
        updatedAt: row.updatedAt,
      };
    },
    find: (viewer, id) => {
      requireViewer(viewer);
      check();
      return working.taxCategories.find((row) => row.id === id);
    },
    list: (viewer) => {
      requireViewer(viewer);
      check();
      return [...working.taxCategories].sort((a, b) =>
        byText(`${a.code}|${a.id}`, `${b.code}|${b.id}`),
      );
    },
  };
}

/** Shared bookkeeping for the four scoped tables (AD-18). */
function scoped<R extends { readonly id: string; readonly scopePersonId: string | null }>(
  working: MemoryState,
  check: () => void,
  rows: () => R[],
  setRows: (next: R[]) => void,
  key: (row: R) => string,
  order: (row: R) => string,
  what: string,
) {
  const live = () => rows().filter((row) => !working.deleted.has(row.id));
  return {
    insertRow: (row: R, originAccountId: string | null) => {
      check();
      references(working.people, row.scopePersonId, `${what}.scope_person_id`);
      references(working.accounts, originAccountId, `${what}.origin_account_id`);
      if (live().some((r) => r.scopePersonId === row.scopePersonId && key(r) === key(row))) {
        throw uniqueViolation(what);
      }
      rows().push(row);
      working.origins.set(row.id, originAccountId);
    },
    find: (viewer: Viewer, id: string): R | undefined => {
      requireViewer(viewer);
      check();
      return live().find((row) => row.id === id && inScope(viewer, row));
    },
    list: (viewer: Viewer): R[] => {
      requireViewer(viewer);
      check();
      return live()
        .filter((row) => inScope(viewer, row))
        .sort((a, b) => byText(`${order(a)}|${a.id}`, `${order(b)}|${b.id}`));
    },
    /**
     * SQLite checks a matched row's CHECKs (`checkRow`), then UNIQUE, then foreign keys
     * (`checkReferences`); a row that does not match is never checked.
     */
    update: (
      viewer: Viewer,
      row: R,
      merge: (before: R, next: R) => R,
      checks: { checkRow?: (next: R) => void; checkReferences?: (next: R) => void } = {},
    ): boolean => {
      requireViewer(viewer);
      check();
      const before = live().find((r) => r.id === row.id && inScope(viewer, r));
      if (before === undefined) return false;
      const next = merge(before, row);
      checks.checkRow?.(next);
      if (
        live().some(
          (r) =>
            r.id !== row.id && r.scopePersonId === before.scopePersonId && key(r) === key(next),
        )
      ) {
        throw uniqueViolation(what);
      }
      checks.checkReferences?.(next);
      setRows(rows().map((r) => (r.id === row.id ? next : r)));
      return true;
    },
    softDelete: (viewer: Viewer, id: string, at: string): boolean => {
      requireViewer(viewer);
      check();
      const row = live().find((r) => r.id === id && inScope(viewer, r));
      if (row === undefined) return false;
      working.deleted.add(id);
      setRows(rows().map((r) => (r.id === id ? { ...r, updatedAt: at } : r)));
      return true;
    },
    originOf: (viewer: Viewer, id: string): Id<"Account"> | null | undefined => {
      requireViewer(viewer);
      check();
      const row = live().find((r) => r.id === id && inScope(viewer, r));
      if (row === undefined) return undefined;
      return (working.origins.get(id) ?? null) as Id<"Account"> | null;
    },
    /** Hard-deletes the rows (live or deleted) that match `where`; returns their IDs. */
    removeWhere: (where: (row: R) => boolean): Set<string> => {
      check();
      const gone = new Set<string>(
        rows()
          .filter(where)
          .map((row) => row.id),
      );
      setRows(rows().filter((row) => !gone.has(row.id)));
      for (const id of gone) {
        working.deleted.delete(id);
        working.origins.delete(id);
      }
      return gone;
    },
  };
}

function tagRepo(working: MemoryState, check: () => void): TagRepo {
  const base = scoped(
    working,
    check,
    () => working.tags,
    (next) => {
      working.tags = next;
    },
    (row) => row.name,
    (row) => row.name,
    "tag.name",
  );
  return {
    insert: base.insertRow,
    find: base.find,
    list: base.list,
    update: (viewer, row) =>
      base.update(viewer, row, (before, next) => ({
        ...before,
        name: next.name,
        updatedAt: next.updatedAt,
      })),
    softDelete: base.softDelete,
    originOf: base.originOf,
    deleteScopedTo: (personId) => {
      const gone = base.removeWhere((row) => row.scopePersonId === personId);
      working.splitTags = working.splitTags.filter((t) => !gone.has(t.tagId));
      return gone.size;
    },
    replaceForSplit: (viewer, splitId, tagIds, at) => {
      requireViewer(viewer);
      check();
      references(working.splits, splitId, "split_tag.split_id");
      const wanted = new Set<string>(tagIds);
      for (const id of wanted) references(working.tags, id, "split_tag.tag_id");
      const seen = new Set<string>(base.list(viewer).map((t) => t.id));
      working.splitTags = working.splitTags.filter(
        (t) => t.splitId !== splitId || !seen.has(t.tagId) || wanted.has(t.tagId),
      );
      const have = new Set<string>(
        working.splitTags.filter((t) => t.splitId === splitId).map((t) => t.tagId),
      );
      for (const id of wanted) {
        if (!have.has(id)) {
          working.splitTags.push({
            splitId: splitId as Id<"Split">,
            tagId: id as Id<"Tag">,
            createdAt: at,
            updatedAt: at,
          });
        }
      }
    },
    listForSplits: (viewer, splitIds) => {
      const out: SplitTagged[] = [];
      for (const splitId of new Set(splitIds)) {
        for (const tag of tagRepo(working, check).listForSplit(viewer, splitId)) {
          out.push({ splitId: splitId as Id<"Split">, tag });
        }
      }
      return out.sort((a, b) => byText(a.splitId, b.splitId));
    },
    listForSplit: (viewer, splitId) => {
      requireViewer(viewer);
      check();
      const split = working.splits.find((row) => row.id === splitId);
      const txn = working.transactions.find((row) => row.id === split?.transactionId);
      const account = working.accounts.find((row) => row.id === txn?.accountId);
      if (
        txn === undefined ||
        working.deleted.has(txn.id) ||
        account === undefined ||
        !accountVisible(working, viewer, account)
      ) {
        return [];
      }
      const ids = new Set(
        working.splitTags.filter((row) => row.splitId === splitId).map((row) => row.tagId),
      );
      return base.list(viewer).filter((row) => ids.has(row.id));
    },
  };
}

const checkBudget = (budgetCents: number | null) =>
  checked(budgetCents === null || budgetCents >= 0, "activity_budget_cents");

function activityRepo(working: MemoryState, check: () => void): ActivityRepo {
  const base = scoped(
    working,
    check,
    () => working.activities,
    (next) => {
      working.activities = next;
    },
    (row) => row.name,
    (row) => row.name,
    "activity.name",
  );
  return {
    insert: (row, origin) => {
      check();
      checkBudget(row.budgetCents);
      base.insertRow(row, origin);
    },
    find: base.find,
    list: base.list,
    update: (viewer, row) =>
      base.update(
        viewer,
        row,
        (before, next) => ({
          ...before,
          name: next.name,
          startsOn: next.startsOn,
          endsOn: next.endsOn,
          budgetCents: next.budgetCents,
          updatedAt: next.updatedAt,
        }),
        { checkRow: (next) => checkBudget(next.budgetCents) },
      ),
    softDelete: base.softDelete,
    originOf: base.originOf,
    deleteScopedTo: (personId) => {
      const gone = base.removeWhere((row) => row.scopePersonId === personId);
      working.splits = working.splits.map((s) =>
        s.activityId !== null && gone.has(s.activityId) ? { ...s, activityId: null } : s,
      );
      return gone.size;
    },
  };
}

function payeeRepo(working: MemoryState, check: () => void): PayeeRepo {
  const base = scoped(
    working,
    check,
    () => working.payees,
    (next) => {
      working.payees = next;
    },
    (row) => row.name,
    (row) => row.name,
    "payee.name",
  );
  return {
    insert: (row, origin) => {
      check();
      references(working.categories, row.defaultCategoryId, "payee.default_category_id");
      base.insertRow(row, origin);
    },
    clearDefaultCategory: (categoryId, at) => {
      check();
      const hit = working.payees.filter(
        (p) => p.defaultCategoryId === categoryId && !working.deleted.has(p.id),
      );
      const out = hit
        .map((before) => ({
          before,
          originAccountId: (working.origins.get(before.id) ?? null) as Id<"Account"> | null,
        }))
        .sort((a, b) => byText(a.before.id, b.before.id));
      working.payees = working.payees.map((p) =>
        hit.includes(p) ? { ...p, defaultCategoryId: null, updatedAt: at } : p,
      );
      return out;
    },
    find: base.find,
    list: base.list,
    update: (viewer, row) =>
      base.update(
        viewer,
        row,
        (before, next) => ({
          ...before,
          name: next.name,
          websiteUrl: next.websiteUrl,
          logoAttachmentId: next.logoAttachmentId,
          defaultCategoryId: next.defaultCategoryId,
          updatedAt: next.updatedAt,
        }),
        {
          checkReferences: (next) => {
            references(working.categories, next.defaultCategoryId, "payee.default_category_id");
            references(working.attachments, next.logoAttachmentId, "payee.logo_attachment_id");
          },
        },
      ),
    softDelete: base.softDelete,
    originOf: base.originOf,
    deleteScopedTo: (personId) => {
      const mine = working.payees.filter((p) => p.scopePersonId === personId).map((p) => p.id);
      // As SQLite: foreign keys without cascade, so a transaction or alias that still names one
      // of them refuses.
      if (
        working.transactions.some((t) => t.payeeId !== null && mine.includes(t.payeeId)) ||
        working.payeeAliases.some((a) => mine.includes(a.payeeId))
      ) {
        throw new Error("FOREIGN KEY constraint failed: payee.id");
      }
      return base.removeWhere((row) => row.scopePersonId === personId).size;
    },
  };
}

function payeeAliasRepo(working: MemoryState, check: () => void): PayeeAliasRepo {
  const base = scoped(
    working,
    check,
    () => working.payeeAliases,
    (next) => {
      working.payeeAliases = next;
    },
    (row) => `${row.matchKind}|${row.pattern}`,
    (row) => row.pattern,
    "payee_alias.pattern",
  );
  return {
    insert: (row, origin) => {
      check();
      assertMatchKind(row.matchKind);
      references(working.payees, row.payeeId, "payee_alias.payee_id");
      base.insertRow(row, origin);
    },
    softDeleteForPayee: (payeeId, at) => {
      check();
      const hit = working.payeeAliases.filter(
        (a) => a.payeeId === payeeId && !working.deleted.has(a.id),
      );
      const out = hit
        .map((before) => ({
          before,
          originAccountId: (working.origins.get(before.id) ?? null) as Id<"Account"> | null,
        }))
        .sort((a, b) => byText(a.before.id, b.before.id));
      for (const { before } of out) working.deleted.add(before.id);
      working.payeeAliases = working.payeeAliases.map((a) =>
        hit.includes(a) ? { ...a, updatedAt: at } : a,
      );
      return out;
    },
    find: base.find,
    list: base.list,
    update: (viewer, row) =>
      base.update(
        viewer,
        row,
        (before, next) => ({
          ...before,
          pattern: next.pattern,
          matchKind: next.matchKind,
          updatedAt: next.updatedAt,
        }),
        { checkRow: (next) => assertMatchKind(next.matchKind) },
      ),
    softDelete: base.softDelete,
    originOf: base.originOf,
    deleteScopedTo: (personId) => {
      const payees = new Set<string>(
        working.payees.filter((p) => p.scopePersonId === personId).map((p) => p.id),
      );
      return base.removeWhere((row) => row.scopePersonId === personId || payees.has(row.payeeId))
        .size;
    },
  };
}

function ruleRepo(working: MemoryState, check: () => void): RuleRepo {
  const base = scoped(
    working,
    check,
    () => working.rules,
    (next) => {
      working.rules = next;
    },
    (row) => row.name,
    (row) => String(row.priority).padStart(10, "0") + row.name,
    "rule.name",
  );
  return {
    insert: (row, origin) => {
      check();
      if (!RULE_ORIGINS.includes(row.origin)) {
        throw new Error(
          "CHECK constraint failed: rule.origin IN ('user', 'correction', 'llm_suggested')",
        );
      }
      base.insertRow(row, origin);
    },
    find: base.find,
    list: (viewer) => {
      const all = base.list(viewer);
      return all.sort(
        (a, b) => a.priority - b.priority || byText(a.name, b.name) || byText(a.id, b.id),
      );
    },
    update: (viewer, row) =>
      base.update(viewer, row, (before, next) => ({
        ...before,
        name: next.name,
        priority: next.priority,
        conditions: next.conditions,
        actions: next.actions,
        updatedAt: next.updatedAt,
      })),
    softDelete: base.softDelete,
    originOf: base.originOf,
    deleteScopedTo: (personId) => base.removeWhere((row) => row.scopePersonId === personId).size,
  };
}

function toSafeProvider(row: LlmProviderRow): LlmProviderSafeView {
  const { apiKeyCiphertext: _, ...safe } = row;
  return safe;
}

function llmProviderRepo(working: MemoryState, check: () => void): LlmProviderRepo {
  return {
    insert: (row) => {
      check();
      if (working.llmProviders.some((p) => p.id === row.id)) {
        throw new Error(`llm_provider with id ${row.id} already exists`);
      }
      working.llmProviders.push(row);
    },
    update: (row) => {
      check();
      const index = working.llmProviders.findIndex((p) => p.id === row.id);
      if (index === -1) return false;
      const existing = working.llmProviders[index];
      if (!existing) return false;
      working.llmProviders[index] = { ...row, createdAt: existing.createdAt };
      return true;
    },
    delete: (id) => {
      check();
      const before = working.llmProviders.length;
      working.llmProviders = working.llmProviders.filter((p) => p.id !== id);
      working.llmPurposeAssignments = working.llmPurposeAssignments.filter(
        (a) => a.providerId !== id,
      );
      return working.llmProviders.length < before;
    },
    findById: (id) => {
      check();
      return working.llmProviders.find((p) => p.id === id);
    },
    findSafe: (id) => {
      check();
      const row = working.llmProviders.find((p) => p.id === id);
      return row ? toSafeProvider(row) : undefined;
    },
    listSafe: () => {
      check();
      return working.llmProviders.map(toSafeProvider);
    },
    assignPurpose: (purpose, providerId, updatedAt) => {
      check();
      if (!LLM_PURPOSES.includes(purpose)) {
        throw new Error(`Invalid LLM purpose: ${purpose}`);
      }
      if (!working.llmProviders.some((p) => p.id === providerId)) {
        throw new Error("FOREIGN KEY constraint failed: llm_purpose_assignment.provider_id");
      }
      const index = working.llmPurposeAssignments.findIndex((a) => a.purpose === purpose);
      const row: LlmPurposeAssignmentRow = { purpose, providerId: providerId as never, updatedAt };
      if (index >= 0) {
        working.llmPurposeAssignments[index] = row;
      } else {
        working.llmPurposeAssignments.push(row);
      }
    },
    findAssignment: (purpose) => {
      check();
      return working.llmPurposeAssignments.find((a) => a.purpose === purpose);
    },
    listAssignments: () => {
      check();
      return [...working.llmPurposeAssignments];
    },
    unassignPurpose: (purpose) => {
      check();
      const before = working.llmPurposeAssignments.length;
      working.llmPurposeAssignments = working.llmPurposeAssignments.filter(
        (a) => a.purpose !== purpose,
      );
      return working.llmPurposeAssignments.length < before;
    },
    findForPurpose: (purpose) => {
      check();
      const assignment = working.llmPurposeAssignments.find((a) => a.purpose === purpose);
      if (!assignment) return undefined;
      return working.llmProviders.find((p) => p.id === assignment.providerId);
    },
    findSafeForPurpose: (purpose) => {
      check();
      const assignment = working.llmPurposeAssignments.find((a) => a.purpose === purpose);
      if (!assignment) return undefined;
      const row = working.llmProviders.find((p) => p.id === assignment.providerId);
      return row ? toSafeProvider(row) : undefined;
    },
  };
}

function suggestionRepo(working: MemoryState, check: () => void): SuggestionRepo {
  const visible = (viewer: Viewer, accountId: string): boolean => {
    if (!viewer) throw new TypeError("a viewer is required");
    const acc = working.accounts.find((a) => a.id === accountId && a.closedOn === null);
    if (!acc) return false;
    if (viewer.kind === "system") return true;
    if (!acc.isPrivate) return true;
    const owners = working.accountOwners.filter((o) => o.accountId === accountId);
    return owners.some((o) => o.personId === viewer.personId);
  };

  return {
    insert: (row) => {
      check();
      if (
        row.resolvedAt === null &&
        working.suggestions.some(
          (s) => s.splitId === row.splitId && s.field === row.field && s.resolvedAt === null,
        )
      ) {
        throw new Error(
          `Open suggestion already exists for split ${row.splitId} and field ${row.field}`,
        );
      }
      working.suggestions.push(row);
    },

    insertMany: (rows) => {
      check();
      for (const row of rows) {
        if (
          row.resolvedAt === null &&
          working.suggestions.some(
            (s) => s.splitId === row.splitId && s.field === row.field && s.resolvedAt === null,
          )
        ) {
          throw new Error(
            `Open suggestion already exists for split ${row.splitId} and field ${row.field}`,
          );
        }
        working.suggestions.push(row);
      }
    },

    findOpenForSplit: (splitId, field) => {
      check();
      return working.suggestions.find(
        (s) => s.splitId === splitId && s.field === field && s.resolvedAt === null,
      );
    },

    listOpenForSplit: (viewer, splitId) => {
      check();
      return working.suggestions.filter(
        (s) => s.splitId === splitId && s.resolvedAt === null && visible(viewer, s.accountId),
      );
    },

    listForTransaction: (viewer, transactionId) => {
      check();
      return working.suggestions
        .filter((s) => s.transactionId === transactionId && visible(viewer, s.accountId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    listOpenForAccount: (viewer, accountId) => {
      check();
      if (!visible(viewer, accountId)) return [];
      return working.suggestions
        .filter((s) => s.accountId === accountId && s.resolvedAt === null)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    resolveOpen: (splitId, field, outcome, at) => {
      check();
      const s = working.suggestions.find(
        (x) => x.splitId === splitId && x.field === field && x.resolvedAt === null,
      );
      if (!s) return false;
      const idx = working.suggestions.indexOf(s);
      working.suggestions[idx] = {
        ...s,
        outcome,
        resolvedAt: at,
      };
      return true;
    },

    findFewShot: (viewer, today, query, limit = 10) => {
      check();
      if (!viewer) throw new TypeError("findFewShot: a viewer is required");
      const search = parseSearch(query);
      if (!search || search.terms.length === 0) return [];

      const publicAccountIds = new Set(
        working.accounts.filter((a) => !a.isPrivate && a.closedOn === null).map((a) => a.id),
      );

      const matching: FewShotExample[] = [];
      const seenTxnIds = new Set<string>();

      const txns = working.transactions
        .filter((t) => publicAccountIds.has(t.accountId))
        .filter((t) => {
          if (
            t.nameHiddenUntil !== null &&
            t.nameHiddenUntil > today &&
            (viewer.kind !== "person" || t.nameHiddenBy !== viewer.personId)
          ) {
            return false;
          }
          return true;
        })
        .sort((a, b) => {
          const d = b.postedOn.localeCompare(a.postedOn);
          return d !== 0 ? d : b.id.localeCompare(a.id);
        });

      for (const t of txns) {
        if (matching.length >= limit) break;
        if (seenTxnIds.has(t.id)) continue;

        const splitsWithCategory = working.splits.filter(
          (s) => s.transactionId === t.id && s.categoryId !== null,
        );
        if (splitsWithCategory.length === 0) continue;

        const payee = t.payeeId ? working.payees.find((p) => p.id === t.payeeId) : undefined;
        const fields = [
          t.descriptionRaw,
          payee?.name ?? "",
          ...splitsWithCategory.map((s) => s.memo ?? ""),
        ];
        if (!searchMatches(search.terms, fields)) continue;

        const mainSplit = splitsWithCategory[0];
        // Unreachable: splitsWithCategory is filtered to non-empty rows with a category.
        if (mainSplit === undefined || mainSplit.categoryId === null) continue;
        const cat = working.categories.find((c) => c.id === mainSplit.categoryId);

        seenTxnIds.add(t.id);
        matching.push({
          transactionId: t.id,
          description: t.descriptionRaw,
          amountCents: t.amountCents,
          postedOn: t.postedOn,
          categoryId: mainSplit.categoryId,
          categoryName: cat?.name,
          payeeName: payee?.name ?? null,
        });
      }

      return matching;
    },
  };
}

function payAnchorRepo(working: MemoryState, check: () => void): PayAnchorRepo {
  return {
    insert(row: PayAnchorRow) {
      check();
      working.payAnchors.push(row);
    },
    update(row: PayAnchorRow) {
      check();
      const idx = working.payAnchors.findIndex((a) => a.id === row.id);
      if (idx !== -1) {
        working.payAnchors[idx] = row;
      }
    },
    findByPersonId(viewer: Viewer, personId: Id<"Person">) {
      check();
      if (viewer.kind !== "system" && viewer.personId !== personId) return undefined;
      return working.payAnchors.find((a) => a.personId === personId);
    },
    findHouseholdAnchor() {
      check();
      const personId = working.settings.householdPayAnchorPersonId;
      if (!personId) return undefined;
      return working.payAnchors.find((a) => a.personId === personId);
    },
    listVisible(viewer: Viewer) {
      check();
      if (viewer.kind === "system") return [...working.payAnchors];
      return working.payAnchors.filter((a) => a.personId === viewer.personId);
    },
    listShared() {
      check();
      // The memory mirror of the SQL: an anchor is shared when its deposit account is.
      const sharedAccount = (accountId: Id<"Account">): boolean => {
        const account = working.accounts.find((a) => a.id === accountId);
        return account !== undefined && !account.isPrivate && !working.deleted.has(account.id);
      };
      return working.payAnchors
        .filter((a) => sharedAccount(a.accountId))
        .sort((a, b) => byText(`${a.createdAt}|${a.id}`, `${b.createdAt}|${b.id}`));
    },
    deleteForPerson(personId: Id<"Person">) {
      check();
      working.payAnchors = working.payAnchors.filter((a) => a.personId !== personId);
    },
  };
}

function forecastAssumptionRepo(working: MemoryState, check: () => void): ForecastAssumptionRepo {
  return {
    get(viewer: Viewer, personId: Id<"Person">) {
      check();
      if (viewer.kind !== "system" && viewer.personId !== personId) return undefined;
      return working.forecastAssumptions.find((r) => r.personId === personId);
    },
    upsert(row: ForecastAssumptionRow) {
      check();
      const idx = working.forecastAssumptions.findIndex((r) => r.personId === row.personId);
      if (idx === -1) {
        working.forecastAssumptions.push(row);
      } else {
        working.forecastAssumptions[idx] = row;
      }
    },
    listMortgages(viewer: Viewer, personId: Id<"Person">) {
      check();
      if (viewer.kind !== "system" && viewer.personId !== personId) return [];
      return working.forecastAssumptionMortgages.filter((r) => r.personId === personId);
    },
    replaceMortgages(personId: Id<"Person">, rows: readonly ForecastAssumptionMortgageRow[]) {
      check();
      working.forecastAssumptionMortgages = [
        ...working.forecastAssumptionMortgages.filter((r) => r.personId !== personId),
        ...rows,
      ];
    },
  };
}

function loansRepo(working: MemoryState, check: () => void): LoanRepo {
  return {
    findTerms(accountId: Id<"Account">) {
      check();
      return working.loanTerms.find((r) => r.accountId === accountId);
    },
    upsertTerms(row: LoanTermsRow) {
      check();
      const idx = working.loanTerms.findIndex((r) => r.accountId === row.accountId);
      if (idx === -1) {
        working.loanTerms.push(row);
      } else {
        working.loanTerms[idx] = row;
      }
    },
    listRateChanges(accountId: Id<"Account">) {
      check();
      return working.loanRateChanges
        .filter((r) => r.accountId === accountId)
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    },
    findRateChange(accountId: Id<"Account">, effectiveFrom: string) {
      check();
      return working.loanRateChanges.find(
        (r) => r.accountId === accountId && r.effectiveFrom === effectiveFrom,
      );
    },
    insertRateChange(row: LoanRateChangeRow) {
      check();
      if (
        working.loanRateChanges.some(
          (r) => r.accountId === row.accountId && r.effectiveFrom === row.effectiveFrom,
        )
      ) {
        throw new Error(
          "UNIQUE constraint failed: loan_rate_change.account_id, loan_rate_change.effective_from",
        );
      }
      working.loanRateChanges.push(row);
    },
    listInterestEntries(accountId: Id<"Account">) {
      check();
      return working.loanInterestEntries
        .filter((r) => r.accountId === accountId)
        .sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    },
    insertInterestEntry(row: LoanInterestEntryRow) {
      check();
      if (working.loanInterestEntries.some((r) => r.id === row.id)) {
        throw new Error("UNIQUE constraint failed: loan_interest_entry.id");
      }
      working.loanInterestEntries.push(row);
    },
    findInterestEntry(accountId: Id<"Account">, id: Id<"LoanInterestEntry">) {
      check();
      return working.loanInterestEntries.find((r) => r.accountId === accountId && r.id === id);
    },
    deleteInterestEntry(id: Id<"LoanInterestEntry">) {
      check();
      working.loanInterestEntries = working.loanInterestEntries.filter((r) => r.id !== id);
    },
    deleteForAccount(accountId: Id<"Account">) {
      check();
      working.loanInterestEntries = working.loanInterestEntries.filter(
        (r) => r.accountId !== accountId,
      );
      working.loanRateChanges = working.loanRateChanges.filter((r) => r.accountId !== accountId);
      working.loanTerms = working.loanTerms.filter((r) => r.accountId !== accountId);
    },
    clearOffsetTo(accountId: Id<"Account">) {
      check();
      working.loanTerms = working.loanTerms.map((r) =>
        r.offsetAccountId === accountId ? { ...r, offsetAccountId: null } : r,
      );
    },
  };
}

function isBudgetVisibleMemory(viewer: Viewer, personId: Id<"Person"> | null): boolean {
  if (viewer.kind === "system") return true;
  if (personId === null) return true;
  return viewer.personId === personId;
}

function budgetRepo(working: MemoryState, check: () => void): BudgetRepository {
  return {
    insert(row: BudgetRow) {
      check();
      working.budgets.push(row);
    },
    update(row: BudgetRow) {
      check();
      const idx = working.budgets.findIndex((b) => b.id === row.id);
      if (idx !== -1) {
        working.budgets[idx] = row;
      }
    },
    delete(id: Id<"Budget">) {
      check();
      const initial = working.budgets.length;
      working.budgets = working.budgets.filter((b) => b.id !== id);
      return working.budgets.length < initial;
    },
    findById(viewer: Viewer, id: Id<"Budget">) {
      check();
      const row = working.budgets.find((b) => b.id === id);
      if (!row || !isBudgetVisibleMemory(viewer, row.personId)) return undefined;
      return row;
    },
    listVisible(viewer: Viewer) {
      check();
      if (viewer.kind === "system") return [...working.budgets];
      return working.budgets.filter((b) => isBudgetVisibleMemory(viewer, b.personId));
    },
    calculateSpent(
      viewer: Viewer,
      budgetRow: BudgetRow,
      today: string,
      period: { readonly start: string; readonly end: string },
    ) {
      check();
      if (!isBudgetVisibleMemory(viewer, budgetRow.personId)) {
        return 0;
      }
      requireDay(today, "visibleTxn");

      // Find visible transactions for viewer
      const visibleAccIds = new Set(
        working.accounts
          .filter((a) => {
            if (viewer.kind === "system") return true;
            if (!a.isPrivate) return true;
            const owners = working.accountOwners.filter((o) => o.accountId === a.id);
            return owners.some((o) => o.personId === viewer.personId);
          })
          .map((a) => a.id),
      );

      // Target category IDs
      let targetCategoryIds: Set<string> | null = null;
      if (budgetRow.categoryId) {
        targetCategoryIds = new Set([budgetRow.categoryId]);
      } else if (budgetRow.categoryGroupId) {
        targetCategoryIds = new Set(
          working.categories
            .filter((c) => c.groupId === budgetRow.categoryGroupId && !working.deleted.has(c.id))
            .map((c) => c.id),
        );
      }

      // Sum splits
      let totalSpent = 0;
      for (const split of working.splits) {
        const txn = working.transactions.find((t) => t.id === split.transactionId);
        if (!txn || working.deleted.has(txn.id)) continue;
        if (!visibleAccIds.has(txn.accountId)) continue;
        if (txn.postedOn < period.start || txn.postedOn >= period.end) continue;

        // flowKind in memory:
        const kind = splitFlowKindFor(working, viewer, txn, split);

        if (kind !== "expense") continue;

        // Target check
        if (targetCategoryIds && (!split.categoryId || !targetCategoryIds.has(split.categoryId))) {
          continue;
        }

        // Beneficiary check:
        // Shared budget: beneficiary === 'shared'
        // Personal budget: beneficiary === budgetRow.personId
        if (budgetRow.personId === null) {
          if (split.beneficiary !== "shared") continue;
        } else {
          if (split.beneficiary !== budgetRow.personId) continue;
        }

        // Split amount is negative for expense, spent is positive
        totalSpent += -split.amountCents;
      }

      return totalSpent;
    },
    calculateHistoricalSpent(
      viewer: Viewer,
      budgetRow: BudgetRow,
      today: string,
      periods: readonly { readonly start: string; readonly end: string }[],
    ) {
      check();
      const results: BudgetPeriodSpent[] = [];
      for (const p of periods) {
        const spent = this.calculateSpent(viewer, budgetRow, today, p);
        results.push({
          start: p.start,
          end: p.end,
          spentCents: spent,
        });
      }
      return results;
    },
    deleteForPerson(personId: Id<"Person">) {
      check();
      working.budgets = working.budgets.filter((b) => b.personId !== personId);
    },
  };
}

function recurringSeriesRepo(working: MemoryState, check: () => void): RecurringSeriesRepo {
  return {
    insert(row: RecurringSeriesRow) {
      check();
      working.recurringSeries.push(row);
    },
    update(row: RecurringSeriesRow) {
      check();
      const idx = working.recurringSeries.findIndex((s) => s.id === row.id);
      if (idx !== -1) {
        working.recurringSeries[idx] = row;
      }
    },
    delete(id: Id<"RecurringSeries">) {
      check();
      const initial = working.recurringSeries.length;
      working.recurringSeries = working.recurringSeries.filter((s) => s.id !== id);
      return working.recurringSeries.length < initial;
    },
    findById(viewer: Viewer, id: Id<"RecurringSeries">) {
      check();
      const row = working.recurringSeries.find((s) => s.id === id);
      if (!row) return undefined;
      const acct = working.accounts.find((a) => a.id === row.accountId);
      if (!acct || !accountVisible(working, viewer, acct)) return undefined;
      return row;
    },
    listVisible(
      viewer: Viewer,
      filter?: {
        readonly accountId?: Id<"Account">;
        readonly status?: "candidate" | "confirmed" | "rejected";
      },
    ) {
      check();
      return working.recurringSeries.filter((row) => {
        const acct = working.accounts.find((a) => a.id === row.accountId);
        if (!acct || !accountVisible(working, viewer, acct)) return false;
        if (filter?.accountId !== undefined && row.accountId !== filter.accountId) {
          return false;
        }
        if (filter?.status !== undefined && row.status !== filter.status) {
          return false;
        }
        return true;
      });
    },
    deleteForAccount(accountId: Id<"Account">) {
      check();
      working.recurringSeries = working.recurringSeries.filter((s) => s.accountId !== accountId);
    },
  };
}

function goalRepo(working: MemoryState, check: () => void): GoalRepo {
  return {
    insert: (row) => {
      check();
      if (working.goals.some((g) => g.id === row.id)) {
        throw new Error("UNIQUE constraint failed: goal.id");
      }
      if (row.isEmergencyFund) {
        const existingEf = working.goals.find(
          (g) => g.isEmergencyFund && g.personId === row.personId,
        );
        if (existingEf) {
          throw new Error("UNIQUE constraint failed: goal.person_id (emergency fund)");
        }
      }
      working.goals.push(row);
    },
    update: (row) => {
      check();
      const idx = working.goals.findIndex((g) => g.id === row.id);
      if (idx === -1) return false;
      if (row.isEmergencyFund) {
        const existingEf = working.goals.find(
          (g) => g.id !== row.id && g.isEmergencyFund && g.personId === row.personId,
        );
        if (existingEf) {
          throw new Error("UNIQUE constraint failed: goal.person_id (emergency fund)");
        }
      }
      working.goals[idx] = row;
      return true;
    },
    delete: (id) => {
      check();
      // SQLite FKs (RESTRICT, no cascade): rows referencing the goal block its removal.
      if (working.goalAllocations.some((a) => a.goalId === id)) {
        throw new Error("FOREIGN KEY constraint failed");
      }
      if (working.goalRules.some((r) => r.goalId === id)) {
        throw new Error("FOREIGN KEY constraint failed");
      }
      const prev = working.goals.length;
      working.goals = working.goals.filter((g) => g.id !== id);
      return working.goals.length < prev;
    },
    findById: (viewer, id) => {
      check();
      const row = working.goals.find((g) => g.id === id);
      if (!row) return undefined;
      if (viewer.kind !== "system" && row.personId !== null && row.personId !== viewer.personId) {
        return undefined;
      }
      return row;
    },
    listVisible: (viewer) => {
      check();
      return working.goals
        .filter(
          (g) => viewer.kind === "system" || g.personId === null || g.personId === viewer.personId,
        )
        .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt));
    },
    listShared: () => {
      check();
      // `personId IS NULL` is this table's shared scope (AD-28).
      return working.goals
        .filter((g) => g.personId === null)
        .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt));
    },
    deleteForPerson: (personId) => {
      check();
      working.goals = working.goals.filter((g) => g.personId !== personId);
    },
  };
}

function allocationStageRepo(working: MemoryState, check: () => void): AllocationStageRepo {
  return {
    insert: (row) => {
      check();
      if (working.stages.some((s) => s.id === row.id)) {
        throw new Error("UNIQUE constraint failed: allocation_stage.id");
      }
      working.stages.push(row);
    },
    update: (row) => {
      check();
      const idx = working.stages.findIndex((s) => s.id === row.id);
      if (idx === -1) return false;
      working.stages[idx] = row;
      return true;
    },
    delete: (id) => {
      check();
      // SQLite FK (RESTRICT, no cascade): goal_rule rows referencing the stage block it.
      if (working.goalRules.some((r) => r.stageId === id)) {
        throw new Error("FOREIGN KEY constraint failed");
      }
      const prev = working.stages.length;
      working.stages = working.stages.filter((s) => s.id !== id);
      return working.stages.length < prev;
    },
    findById: (viewer, id) => {
      check();
      const row = working.stages.find((s) => s.id === id);
      if (!row) return undefined;
      if (viewer.kind !== "system" && row.personId !== null && row.personId !== viewer.personId) {
        return undefined;
      }
      return row;
    },
    listVisible: (viewer) => {
      check();
      return working.stages
        .filter(
          (s) => viewer.kind === "system" || s.personId === null || s.personId === viewer.personId,
        )
        .sort((a, b) => a.sort - b.sort);
    },
    deleteForPerson: (personId) => {
      check();
      working.stages = working.stages.filter((s) => s.personId !== personId);
    },
  };
}

function goalRuleRepo(working: MemoryState, check: () => void): GoalRuleRepo {
  return {
    insert: (row) => {
      check();
      if (working.goalRules.some((r) => r.id === row.id)) {
        throw new Error("UNIQUE constraint failed: goal_rule.id");
      }
      working.goalRules.push(row);
    },
    update: (row) => {
      check();
      const idx = working.goalRules.findIndex((r) => r.id === row.id);
      if (idx === -1) return false;
      working.goalRules[idx] = row;
      return true;
    },
    delete: (id) => {
      check();
      const prev = working.goalRules.length;
      working.goalRules = working.goalRules.filter((r) => r.id !== id);
      return working.goalRules.length < prev;
    },
    findById: (viewer, id) => {
      check();
      const row = working.goalRules.find((r) => r.id === id);
      if (!row) return undefined;
      const targetGoal = working.goals.find((g) => g.id === row.goalId);
      if (
        viewer.kind !== "system" &&
        targetGoal &&
        targetGoal.personId !== null &&
        targetGoal.personId !== viewer.personId
      ) {
        return undefined;
      }
      return row;
    },
    listForStage: (viewer, stageId) => {
      check();
      return working.goalRules.filter((r) => {
        if (r.stageId !== stageId) return false;
        const targetGoal = working.goals.find((g) => g.id === r.goalId);
        if (
          viewer.kind !== "system" &&
          targetGoal &&
          targetGoal.personId !== null &&
          targetGoal.personId !== viewer.personId
        ) {
          return false;
        }
        return true;
      });
    },
    listVisible: (viewer) => {
      check();
      return working.goalRules.filter((r) => {
        const targetGoal = working.goals.find((g) => g.id === r.goalId);
        if (
          viewer.kind !== "system" &&
          targetGoal &&
          targetGoal.personId !== null &&
          targetGoal.personId !== viewer.personId
        ) {
          return false;
        }
        return true;
      });
    },
    deleteForGoal: (goalId) => {
      check();
      working.goalRules = working.goalRules.filter((r) => r.goalId !== goalId);
    },
    deleteForStage: (stageId) => {
      check();
      working.goalRules = working.goalRules.filter((r) => r.stageId !== stageId);
    },
  };
}

function planningSettingRepo(working: MemoryState, check: () => void): PlanningSettingRepo {
  return {
    get: (viewer, personId) => {
      check();
      if (viewer.kind !== "system" && personId !== null && personId !== viewer.personId) {
        return undefined;
      }
      return working.planningSettings.find((s) => s.personId === personId);
    },
    upsert: (row) => {
      check();
      const idx = working.planningSettings.findIndex((s) => s.personId === row.personId);
      if (idx !== -1) {
        working.planningSettings[idx] = row;
      } else {
        working.planningSettings.push(row);
      }
    },
    deleteForPerson: (personId) => {
      check();
      working.planningSettings = working.planningSettings.filter((s) => s.personId !== personId);
    },
  };
}

/** `fy_config` (AD-10): household-wide, so every method ignores the viewer; both adapters agree. */
function fyConfigRepo(working: MemoryState, check: () => void): FyConfigRepo {
  return {
    get: (fy, key) => {
      check();
      return working.fyConfig.find((r) => r.fy === fy && r.key === key);
    },
    listForFy: (fy) => {
      check();
      return working.fyConfig.filter((r) => r.fy === fy).sort((a, b) => byText(a.key, b.key));
    },
    upsert: (row) => {
      check();
      const idx = working.fyConfig.findIndex((r) => r.fy === row.fy && r.key === row.key);
      if (idx === -1) {
        working.fyConfig.push(row);
      } else {
        // Like the SQLite upsert: a replace keeps the row's `createdAt`.
        working.fyConfig[idx] = {
          ...row,
          createdAt: working.fyConfig[idx]?.createdAt ?? row.createdAt,
        };
      }
    },
  };
}

/** `home_plan` (story HB-9 entry 7): shared by both (AD-28), insert-only, newest-first —
 *  the same order the SQLite adapter's `orderBy(desc(createdAt), desc(id))` answers. */
function homePlanRepo(working: MemoryState, check: () => void): HomePlanRepo {
  return {
    insert: (row) => {
      check();
      working.homePlans.push(row);
    },
    list: () => {
      check();
      return working.homePlans
        .filter((r) => r.deletedAt === null)
        .slice()
        .sort((a, b) => byText(b.createdAt, a.createdAt) || byText(b.id, a.id));
    },
  };
}

function goalAllocationRepo(working: MemoryState, check: () => void): GoalAllocationRepo {
  return {
    insert: (row) => {
      check();
      if (working.goalAllocations.some((a) => a.id === row.id)) {
        throw new Error("UNIQUE constraint failed: goal_allocation.id");
      }
      working.goalAllocations.push(row);
    },
    insertMany: (rows) => {
      check();
      for (const row of rows) {
        if (working.goalAllocations.some((a) => a.id === row.id)) {
          throw new Error("UNIQUE constraint failed: goal_allocation.id");
        }
      }
      working.goalAllocations.push(...rows);
    },
    listForGoal: (viewer, goalId) => {
      check();
      const targetGoal = working.goals.find((g) => g.id === goalId);
      if (
        viewer.kind !== "system" &&
        targetGoal &&
        targetGoal.personId !== null &&
        targetGoal.personId !== viewer.personId
      ) {
        return [];
      }
      return working.goalAllocations
        .filter((a) => a.goalId === goalId)
        .sort(
          (a, b) =>
            a.periodStart.localeCompare(b.periodStart) || a.createdAt.localeCompare(b.createdAt),
        );
    },
    listForPeriod: (viewer, periodStart) => {
      check();
      return working.goalAllocations
        .filter((a) => {
          if (a.periodStart !== periodStart) return false;
          const targetGoal = working.goals.find((g) => g.id === a.goalId);
          if (
            viewer.kind !== "system" &&
            targetGoal &&
            targetGoal.personId !== null &&
            targetGoal.personId !== viewer.personId
          ) {
            return false;
          }
          return true;
        })
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
    sumForGoal: (viewer, goalId) => {
      check();
      const targetGoal = working.goals.find((g) => g.id === goalId);
      if (
        viewer.kind !== "system" &&
        targetGoal &&
        targetGoal.personId !== null &&
        targetGoal.personId !== viewer.personId
      ) {
        return 0;
      }
      return working.goalAllocations
        .filter((a) => a.goalId === goalId)
        .reduce((sum, a) => sum + a.allocatedCents, 0);
    },
    deleteForGoal: (goalId) => {
      check();
      working.goalAllocations = working.goalAllocations.filter((a) => a.goalId !== goalId);
    },
  };
}

function goalDrawdownRepo(working: MemoryState, check: () => void): GoalDrawdownRepo {
  return {
    insert: (row) => {
      check();
      if (working.goalDrawdowns.some((d) => d.id === row.id)) {
        throw new Error(`UNIQUE constraint failed: goal_drawdown.id (${row.id})`);
      }
      working.goalDrawdowns.push(row);
    },

    findById: (viewer, id) => {
      check();
      const row = working.goalDrawdowns.find((d) => d.id === id);
      if (!row) return undefined;
      if (viewer.kind !== "system" && row.personId !== null && row.personId !== viewer.personId) {
        return undefined;
      }
      return row;
    },

    listActiveForPool: (viewer, pool) => {
      check();
      const targetPersonId = pool === "shared" ? null : pool;
      if (
        viewer.kind === "person" &&
        targetPersonId !== null &&
        targetPersonId !== viewer.personId
      ) {
        return [];
      }
      return working.goalDrawdowns
        .filter((d) => {
          if (d.undoneAt !== null) return false;
          if (d.personId !== targetPersonId) return false;
          if (viewer.kind !== "system" && d.personId !== null && d.personId !== viewer.personId) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    listForPool: (viewer, pool) => {
      check();
      const targetPersonId = pool === "shared" ? null : pool;
      if (
        viewer.kind === "person" &&
        targetPersonId !== null &&
        targetPersonId !== viewer.personId
      ) {
        return [];
      }
      return working.goalDrawdowns
        .filter((d) => {
          if (d.personId !== targetPersonId) return false;
          if (viewer.kind !== "system" && d.personId !== null && d.personId !== viewer.personId) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    listForGoal: (viewer, goalId) => {
      check();
      const adjustments = working.goalAdjustments.filter((a) => a.goalId === goalId);
      const drawdownIds = new Set(adjustments.map((a) => a.drawdownId));
      return working.goalDrawdowns
        .filter((d) => {
          if (!drawdownIds.has(d.id)) return false;
          if (viewer.kind !== "system" && d.personId !== null && d.personId !== viewer.personId) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    markUndone: (id, undoneAt) => {
      check();
      const idx = working.goalDrawdowns.findIndex((d) => d.id === id && d.undoneAt === null);
      if (idx === -1) return false;
      const existing = working.goalDrawdowns[idx]!;
      working.goalDrawdowns[idx] = { ...existing, undoneAt };
      return true;
    },

    deleteForPerson: (personId) => {
      check();
      const personalDrawdownIds = new Set(
        working.goalDrawdowns.filter((d) => d.personId === personId).map((d) => d.id),
      );
      working.goalAdjustments = working.goalAdjustments.filter(
        (a) => !personalDrawdownIds.has(a.drawdownId),
      );
      working.goalDrawdowns = working.goalDrawdowns.filter((d) => d.personId !== personId);
    },
  };
}

function goalAdjustmentRepo(working: MemoryState, check: () => void): GoalAdjustmentRepo {
  return {
    insert: (row) => {
      check();
      if (working.goalAdjustments.some((a) => a.id === row.id)) {
        throw new Error(`UNIQUE constraint failed: goal_adjustment.id (${row.id})`);
      }
      working.goalAdjustments.push(row);
    },

    insertMany: (rows) => {
      check();
      for (const row of rows) {
        if (working.goalAdjustments.some((a) => a.id === row.id)) {
          throw new Error(`UNIQUE constraint failed: goal_adjustment.id (${row.id})`);
        }
      }
      working.goalAdjustments.push(...rows);
    },

    listForDrawdown: (viewer, drawdownId) => {
      check();
      const drawdown = working.goalDrawdowns.find((d) => d.id === drawdownId);
      if (!drawdown) return [];
      if (
        viewer.kind !== "system" &&
        drawdown.personId !== null &&
        drawdown.personId !== viewer.personId
      ) {
        return [];
      }
      return working.goalAdjustments.filter((a) => a.drawdownId === drawdownId);
    },

    listActiveForGoal: (viewer, goalId) => {
      check();
      const targetGoal = working.goals.find((g) => g.id === goalId);
      if (
        viewer.kind !== "system" &&
        targetGoal &&
        targetGoal.personId !== null &&
        targetGoal.personId !== viewer.personId
      ) {
        return [];
      }
      const activeDrawdowns = new Set(
        working.goalDrawdowns.filter((d) => d.undoneAt === null).map((d) => d.id),
      );
      return working.goalAdjustments.filter(
        (a) => a.goalId === goalId && activeDrawdowns.has(a.drawdownId),
      );
    },

    listActiveForPool: (viewer, pool) => {
      check();
      const targetPersonId = pool === "shared" ? null : pool;
      if (
        viewer.kind === "person" &&
        targetPersonId !== null &&
        targetPersonId !== viewer.personId
      ) {
        return [];
      }
      const poolActiveDrawdowns = new Set(
        working.goalDrawdowns
          .filter((d) => d.undoneAt === null && d.personId === targetPersonId)
          .map((d) => d.id),
      );
      return working.goalAdjustments.filter((a) => poolActiveDrawdowns.has(a.drawdownId));
    },

    sumActiveForGoal: (viewer, goalId) => {
      check();
      const targetGoal = working.goals.find((g) => g.id === goalId);
      if (
        viewer.kind !== "system" &&
        targetGoal &&
        targetGoal.personId !== null &&
        targetGoal.personId !== viewer.personId
      ) {
        return 0;
      }
      const activeDrawdowns = new Set(
        working.goalDrawdowns.filter((d) => d.undoneAt === null).map((d) => d.id),
      );
      return working.goalAdjustments
        .filter((a) => a.goalId === goalId && activeDrawdowns.has(a.drawdownId))
        .reduce((sum, a) => sum + a.amountCents, 0);
    },

    deleteForDrawdown: (drawdownId) => {
      check();
      working.goalAdjustments = working.goalAdjustments.filter((a) => a.drawdownId !== drawdownId);
    },
  };
}

export function memoryUnitOfWork(
  settings: HouseholdSettingsRow = DEFAULT_SETTINGS,
): MemoryUnitOfWork {
  const uow: MemoryUnitOfWork = {
    state: {
      settings,
      people: [],
      preferences: [],
      audit: [],
      jobs: [],
      reviewItems: [],
      accounts: [],
      accountOwners: [],
      transactions: [],
      splits: [],
      institutions: [],
      balanceSnapshots: [],
      transferGroups: [],
      categoryGroups: [],
      categories: [],
      taxCategories: [],
      tags: [],
      splitTags: [],
      activities: [],
      payees: [],
      payeeAliases: [],
      rules: [],
      deleted: new Set(),
      origins: new Map(),
      backups: [],
      backupVerifications: [],
      importBatches: [],
      importRows: [],
      attachments: [],
      importHandoffs: [],
      recoveryBundle: undefined,
      users: [],
      emails: {},
      enrolments: {},
      setupLinks: [],
      loginAttempts: [],
      recoveryCodes: [],
      reEnrolmentLinks: [],
      sessions: {},
      passwords: {},
      llmProviders: [],
      llmPurposeAssignments: [],
      suggestions: [],
      payAnchors: [],
      forecastAssumptions: [],
      forecastAssumptionMortgages: [],
      loanTerms: [],
      loanRateChanges: [],
      loanInterestEntries: [],
      properties: [],
      budgets: [],
      recurringSeries: [],
      goals: [],
      stages: [],
      goalRules: [],
      goalAllocations: [],
      goalDrawdowns: [],
      goalAdjustments: [],
      planningSettings: [],
      fyConfig: [],
      homePlans: [],
    },
    failAudit: false,
    transaction<T>(fn: (tx: TxRepos) => T): T {
      // The rollback image for this level. The repositories below write straight through to
      // `uow.state`, so a use case nested inside this transaction (the seed, and composite
      // use cases like `loans.addLoanByHand`) sees the enclosing transaction's writes and its
      // own failure rewinds only to this image — the savepoint semantics better-sqlite3 gives
      // the real adapter (`packages/db/src/unit-of-work.ts`).
      //
      // The reference-typed fields (`settings`, `recoveryBundle`, `emails`, `enrolments`,
      // `sessions`, `passwords`) are captured by shared reference, not copied: rollback
      // rewinds them only because their repositories replace them wholesale (`state.x = …`)
      // and never mutate them in place. Should a repository ever mutate one in place, the
      // change would silently survive rollback here and diverge from SQLite — deep-copy the
      // field like the collections do if that ever changes.
      const snapshot: MemoryState = {
        settings: uow.state.settings,
        people: [...uow.state.people],
        preferences: [...uow.state.preferences],
        audit: [...uow.state.audit],
        jobs: [...uow.state.jobs],
        reviewItems: [...uow.state.reviewItems],
        accounts: [...uow.state.accounts],
        accountOwners: [...uow.state.accountOwners],
        transactions: [...uow.state.transactions],
        splits: [...uow.state.splits],
        institutions: [...uow.state.institutions],
        balanceSnapshots: [...uow.state.balanceSnapshots],
        transferGroups: [...uow.state.transferGroups],
        categoryGroups: [...uow.state.categoryGroups],
        categories: [...uow.state.categories],
        taxCategories: [...uow.state.taxCategories],
        tags: [...uow.state.tags],
        splitTags: [...uow.state.splitTags],
        activities: [...uow.state.activities],
        payees: [...uow.state.payees],
        payeeAliases: [...uow.state.payeeAliases],
        rules: [...uow.state.rules],
        deleted: new Set(uow.state.deleted),
        origins: new Map(uow.state.origins),
        backups: [...uow.state.backups],
        backupVerifications: [...uow.state.backupVerifications],
        importBatches: [...uow.state.importBatches],
        importRows: [...uow.state.importRows],
        attachments: [...uow.state.attachments],
        importHandoffs: [...uow.state.importHandoffs],
        recoveryBundle: uow.state.recoveryBundle,
        users: [...uow.state.users],
        emails: uow.state.emails,
        enrolments: uow.state.enrolments,
        setupLinks: [...uow.state.setupLinks],
        loginAttempts: [...uow.state.loginAttempts],
        recoveryCodes: [...uow.state.recoveryCodes],
        reEnrolmentLinks: [...uow.state.reEnrolmentLinks],
        sessions: uow.state.sessions,
        passwords: uow.state.passwords,
        llmProviders: [...uow.state.llmProviders],
        llmPurposeAssignments: [...uow.state.llmPurposeAssignments],
        suggestions: [...uow.state.suggestions],
        payAnchors: [...uow.state.payAnchors],
        forecastAssumptions: [...uow.state.forecastAssumptions],
        forecastAssumptionMortgages: [...uow.state.forecastAssumptionMortgages],
        loanTerms: [...uow.state.loanTerms],
        loanRateChanges: [...uow.state.loanRateChanges],
        loanInterestEntries: [...uow.state.loanInterestEntries],
        properties: [...uow.state.properties],
        budgets: [...uow.state.budgets],
        recurringSeries: [...uow.state.recurringSeries],
        goals: [...uow.state.goals],
        stages: [...uow.state.stages],
        goalRules: [...uow.state.goalRules],
        goalAllocations: [...uow.state.goalAllocations],
        goalDrawdowns: [...uow.state.goalDrawdowns],
        goalAdjustments: [...uow.state.goalAdjustments],
        planningSettings: [...uow.state.planningSettings],
        fyConfig: [...uow.state.fyConfig],
        homePlans: [...uow.state.homePlans],
      };
      // The live state the repositories mutate; see the note on `snapshot`.
      const working = uow.state;
      let active = true;
      const check = () => {
        if (!active) throw new Error("Repository used outside its transaction");
      };
      const tx: TxRepos = {
        householdSettings: {
          get: () => {
            check();
            return working.settings;
          },
          update: (row) => {
            check();
            working.settings = row;
          },
        },
        person: personRepo(working, check),
        personPreferences: personPreferenceRepo(working, check),
        users: userRepo(working, check),
        setupLinks: setupLinkRepo(working, check),
        loginAttempts: loginAttemptRepo(working, check),
        recoveryCodes: recoveryCodeRepo(working, check),
        reEnrolmentLinks: reEnrolmentLinkRepo(working, check),
        credentials: credentialRepo(working, check),
        audit: auditRepo(working, check, () => uow.failAudit),
        jobs: jobRepo(working, check),
        reviewItems: reviewItemRepo(working, check),
        accounts: accountRepo(working, check),
        transactions: transactionRepo(working, check),
        institutions: institutionRepo(working, check),
        balanceSnapshots: balanceSnapshotRepo(working, check),
        transferGroups: transferGroupRepo(working, check),
        categoryGroups: categoryGroupRepo(working, check),
        categories: categoryRepo(working, check),
        taxCategories: taxCategoryRepo(working, check),
        tags: tagRepo(working, check),
        activities: activityRepo(working, check),
        payees: payeeRepo(working, check),
        payeeAliases: payeeAliasRepo(working, check),
        rules: ruleRepo(working, check),
        backups: backupRepo(working, check),
        backupVerifications: backupVerificationRepo(working, check),
        importBatches: importBatchRepo(working, check),
        importRows: importRowRepo(working, check),
        attachments: attachmentRepo(working, check),
        importHandoffs: importHandoffRepo(working, check),
        llmProviders: llmProviderRepo(working, check),
        suggestions: suggestionRepo(working, check),
        payAnchors: payAnchorRepo(working, check),
        fyConfig: fyConfigRepo(working, check),
        forecastAssumptions: forecastAssumptionRepo(working, check),
        loans: loansRepo(working, check),
        properties: propertiesRepo(working, check),
        budgets: budgetRepo(working, check),
        recurringSeries: recurringSeriesRepo(working, check),
        goals: goalRepo(working, check),
        stages: allocationStageRepo(working, check),
        goalRules: goalRuleRepo(working, check),
        goalAllocations: goalAllocationRepo(working, check),
        goalDrawdowns: goalDrawdownRepo(working, check),
        goalAdjustments: goalAdjustmentRepo(working, check),
        planningSettings: planningSettingRepo(working, check),
        homePlans: homePlanRepo(working, check),
        recoveryBundle: {
          get: () => {
            check();
            return working.recoveryBundle;
          },
          set: (row) => {
            check();
            working.recoveryBundle = row;
          },
        },
      };
      try {
        return fn(tx);
      } catch (error) {
        // Nothing this level (or a transaction nested in it) wrote survives.
        Object.assign(uow.state, snapshot);
        throw error;
      } finally {
        active = false;
      }
    },
    read(fn) {
      const check = () => {};
      const person = personRepo(uow.state, check);
      const links = setupLinkRepo(uow.state, check);
      return fn({
        householdSettings: { get: () => uow.state.settings },
        person: {
          findByUserId: person.findByUserId,
          listActive: person.listActive,
          listLogins: person.listLogins,
        },
        personPreferences: { get: personPreferenceRepo(uow.state, check).get },
        users: userRepo(uow.state, check),
        setupLinks: { findByTokenHash: links.findByTokenHash, hasLive: links.hasLive },
        loginAttempts: { listSince: loginAttemptRepo(uow.state, check).listSince },
        recoveryCodes: { counts: recoveryCodeRepo(uow.state, check).counts },
        reEnrolmentLinks: {
          findByTokenHash: reEnrolmentLinkRepo(uow.state, check).findByTokenHash,
          findById: reEnrolmentLinkRepo(uow.state, check).findById,
        },
        jobs: {
          listDead: jobRepo(uow.state, check).listDead,
          listPending: jobRepo(uow.state, check).listPending,
          listRunning: jobRepo(uow.state, check).listRunning,
          countByStatus: jobRepo(uow.state, check).countByStatus,
          find: jobRepo(uow.state, check).find,
          firstCreatedAt: jobRepo(uow.state, check).firstCreatedAt,
        },
        audit: {
          listVisible: auditRepo(uow.state, check, () => false).listVisible,
          ownerChanges: auditRepo(uow.state, check, () => false).ownerChanges,
        },
        reviewItems: {
          listOpenFor: reviewItemRepo(uow.state, check).listOpenFor,
          countSharedVisibleOpen: reviewItemRepo(uow.state, check).countSharedVisibleOpen,
        },
        accounts: {
          findVisible: accountRepo(uow.state, check).findVisible,
          list: accountRepo(uow.state, check).list,
          listShared: accountRepo(uow.state, check).listShared,
          owners: accountRepo(uow.state, check).owners,
          any: accountRepo(uow.state, check).any,
        },
        transactions: {
          listVisible: transactionRepo(uow.state, check).listVisible,
          findVisible: transactionRepo(uow.state, check).findVisible,
          listPage: transactionRepo(uow.state, check).listPage,
          summarise: transactionRepo(uow.state, check).summarise,
          cashFlowTotals: transactionRepo(uow.state, check).cashFlowTotals,
          flowBreakdown: transactionRepo(uow.state, check).flowBreakdown,
          propertyMonths: transactionRepo(uow.state, check).propertyMonths,
          merchantLeaks: transactionRepo(uow.state, check).merchantLeaks,
          sharedFigures: transactionRepo(uow.state, check).sharedFigures,
          sharedCategorisedSpendCents: transactionRepo(uow.state, check)
            .sharedCategorisedSpendCents,
          sumSplitCents: transactionRepo(uow.state, check).sumSplitCents,
          countBefore: transactionRepo(uow.state, check).countBefore,
          dayNets: transactionRepo(uow.state, check).dayNets,
          latestPostedOn: transactionRepo(uow.state, check).latestPostedOn,
          listForDedupe: transactionRepo(uow.state, check).listForDedupe,
          findByExternalId: transactionRepo(uow.state, check).findByExternalId,
          findByFingerprint: transactionRepo(uow.state, check).findByFingerprint,
          listTransferCandidates: transactionRepo(uow.state, check).listTransferCandidates,
        },
        institutions: {
          find: institutionRepo(uow.state, check).find,
          list: institutionRepo(uow.state, check).list,
        },
        balanceSnapshots: {
          listVisible: balanceSnapshotRepo(uow.state, check).listVisible,
          balanceAsOf: balanceSnapshotRepo(uow.state, check).balanceAsOf,
        },
        transferGroups: { find: transferGroupRepo(uow.state, check).find },
        categoryGroups: {
          find: categoryGroupRepo(uow.state, check).find,
          list: categoryGroupRepo(uow.state, check).list,
        },
        categories: {
          find: categoryRepo(uow.state, check).find,
          list: categoryRepo(uow.state, check).list,
        },
        taxCategories: {
          find: taxCategoryRepo(uow.state, check).find,
          list: taxCategoryRepo(uow.state, check).list,
        },
        tags: {
          find: tagRepo(uow.state, check).find,
          list: tagRepo(uow.state, check).list,
          listForSplit: tagRepo(uow.state, check).listForSplit,
          listForSplits: tagRepo(uow.state, check).listForSplits,
        },
        activities: {
          find: activityRepo(uow.state, check).find,
          list: activityRepo(uow.state, check).list,
        },
        payees: {
          find: payeeRepo(uow.state, check).find,
          list: payeeRepo(uow.state, check).list,
        },
        payeeAliases: {
          find: payeeAliasRepo(uow.state, check).find,
          list: payeeAliasRepo(uow.state, check).list,
        },
        rules: {
          find: ruleRepo(uow.state, check).find,
          list: ruleRepo(uow.state, check).list,
        },
        backups: {
          find: backupRepo(uow.state, check).find,
          latestPushed: backupRepo(uow.state, check).latestPushed,
        },
        backupVerifications: { latest: backupVerificationRepo(uow.state, check).latest },
        recoveryBundle: {
          get: () => {
            check();
            return uow.state.recoveryBundle;
          },
        },
        importBatches: {
          find: importBatchRepo(uow.state, check).find,
          findByAccountAndFileSha: importBatchRepo(uow.state, check).findByAccountAndFileSha,
          listVisible: importBatchRepo(uow.state, check).listVisible,
          latestImportFor: importBatchRepo(uow.state, check).latestImportFor,
          listCommittedForAccount: importBatchRepo(uow.state, check).listCommittedForAccount,
        },
        importRows: {
          listForBatch: importRowRepo(uow.state, check).listForBatch,
          find: importRowRepo(uow.state, check).find,
          listPendingProposalsForAccount: importRowRepo(uow.state, check)
            .listPendingProposalsForAccount,
        },
        importHandoffs: {
          findForRecipient: importHandoffRepo(uow.state, check).findForRecipient,
          listForSender: importHandoffRepo(uow.state, check).listForSender,
        },
        attachments: { find: (id) => attachmentRepo(uow.state, check).find(id) },
        llmProviders: {
          findById: (id) => llmProviderRepo(uow.state, check).findById(id),
          findSafe: (id) => llmProviderRepo(uow.state, check).findSafe(id),
          listSafe: () => llmProviderRepo(uow.state, check).listSafe(),
          findAssignment: (purpose) => llmProviderRepo(uow.state, check).findAssignment(purpose),
          listAssignments: () => llmProviderRepo(uow.state, check).listAssignments(),
          findForPurpose: (purpose) => llmProviderRepo(uow.state, check).findForPurpose(purpose),
          findSafeForPurpose: (purpose) =>
            llmProviderRepo(uow.state, check).findSafeForPurpose(purpose),
        },
        suggestions: {
          findOpenForSplit: (splitId, field) =>
            suggestionRepo(uow.state, check).findOpenForSplit(splitId, field),
          listOpenForSplit: (viewer, splitId) =>
            suggestionRepo(uow.state, check).listOpenForSplit(viewer, splitId),
          listForTransaction: (viewer, transactionId) =>
            suggestionRepo(uow.state, check).listForTransaction(viewer, transactionId),
          listOpenForAccount: (viewer, accountId) =>
            suggestionRepo(uow.state, check).listOpenForAccount(viewer, accountId),
          findFewShot: (viewer, today, query, limit) =>
            suggestionRepo(uow.state, check).findFewShot(viewer, today, query, limit),
        },
        payAnchors: {
          findByPersonId: (viewer, personId) =>
            payAnchorRepo(uow.state, check).findByPersonId(viewer, personId),
          findHouseholdAnchor: () => payAnchorRepo(uow.state, check).findHouseholdAnchor(),
          listVisible: (viewer) => payAnchorRepo(uow.state, check).listVisible(viewer),
          listShared: () => payAnchorRepo(uow.state, check).listShared(),
        },
        forecastAssumptions: {
          get: (viewer, personId) => forecastAssumptionRepo(uow.state, check).get(viewer, personId),
          listMortgages: (viewer, personId) =>
            forecastAssumptionRepo(uow.state, check).listMortgages(viewer, personId),
        },
        loans: {
          findTerms: (accountId) => loansRepo(uow.state, check).findTerms(accountId),
          listRateChanges: (accountId) => loansRepo(uow.state, check).listRateChanges(accountId),
          listInterestEntries: (accountId) =>
            loansRepo(uow.state, check).listInterestEntries(accountId),
        },
        properties: {
          get: (viewer, id) => propertiesRepo(uow.state, check).get(viewer, id),
          listVisible: (viewer) => propertiesRepo(uow.state, check).listVisible(viewer),
        },
        budgets: {
          findById: (viewer, id) => budgetRepo(uow.state, check).findById(viewer, id),
          listVisible: (viewer) => budgetRepo(uow.state, check).listVisible(viewer),
          calculateSpent: (viewer, budgetRow, today, period) =>
            budgetRepo(uow.state, check).calculateSpent(viewer, budgetRow, today, period),
          calculateHistoricalSpent: (viewer, budgetRow, today, periods) =>
            budgetRepo(uow.state, check).calculateHistoricalSpent(
              viewer,
              budgetRow,
              today,
              periods,
            ),
        },
        recurringSeries: {
          findById: (viewer, id) => recurringSeriesRepo(uow.state, check).findById(viewer, id),
          listVisible: (viewer, filter) =>
            recurringSeriesRepo(uow.state, check).listVisible(viewer, filter),
        },
        goals: {
          findById: (viewer, id) => goalRepo(uow.state, check).findById(viewer, id),
          listVisible: (viewer) => goalRepo(uow.state, check).listVisible(viewer),
          listShared: () => goalRepo(uow.state, check).listShared(),
        },
        stages: {
          findById: (viewer, id) => allocationStageRepo(uow.state, check).findById(viewer, id),
          listVisible: (viewer) => allocationStageRepo(uow.state, check).listVisible(viewer),
        },
        goalRules: {
          findById: (viewer, id) => goalRuleRepo(uow.state, check).findById(viewer, id),
          listForStage: (viewer, stageId) =>
            goalRuleRepo(uow.state, check).listForStage(viewer, stageId),
          listVisible: (viewer) => goalRuleRepo(uow.state, check).listVisible(viewer),
        },
        goalAllocations: {
          listForGoal: (viewer, goalId) =>
            goalAllocationRepo(uow.state, check).listForGoal(viewer, goalId),
          listForPeriod: (viewer, periodStart) =>
            goalAllocationRepo(uow.state, check).listForPeriod(viewer, periodStart),
          sumForGoal: (viewer, goalId) =>
            goalAllocationRepo(uow.state, check).sumForGoal(viewer, goalId),
        },
        goalDrawdowns: {
          findById: (viewer, id) => goalDrawdownRepo(uow.state, check).findById(viewer, id),
          listActiveForPool: (viewer, pool) =>
            goalDrawdownRepo(uow.state, check).listActiveForPool(viewer, pool),
          listForPool: (viewer, pool) =>
            goalDrawdownRepo(uow.state, check).listForPool(viewer, pool),
          listForGoal: (viewer, goalId) =>
            goalDrawdownRepo(uow.state, check).listForGoal(viewer, goalId),
        },
        goalAdjustments: {
          listForDrawdown: (viewer, drawdownId) =>
            goalAdjustmentRepo(uow.state, check).listForDrawdown(viewer, drawdownId),
          listActiveForGoal: (viewer, goalId) =>
            goalAdjustmentRepo(uow.state, check).listActiveForGoal(viewer, goalId),
          listActiveForPool: (viewer, pool) =>
            goalAdjustmentRepo(uow.state, check).listActiveForPool(viewer, pool),
          sumActiveForGoal: (viewer, goalId) =>
            goalAdjustmentRepo(uow.state, check).sumActiveForGoal(viewer, goalId),
        },
        planningSettings: {
          get: (viewer, personId) => planningSettingRepo(uow.state, check).get(viewer, personId),
        },
        fyConfig: {
          get: (fy, key) => fyConfigRepo(uow.state, check).get(fy, key),
          listForFy: (fy) => fyConfigRepo(uow.state, check).listForFy(fy),
        },
        homePlans: {
          list: () => homePlanRepo(uow.state, check).list(),
        },
      });
    },
  };
  return uow;
}
