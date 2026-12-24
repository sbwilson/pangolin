// The admin entry: commands that run as `SystemViewer` (AD-6, AD-16).
export type { CategorisePendingResult } from "@pangolin/app";
export { AdminUnreachable, CLIENT_TIMEOUT_MS, callAdmin } from "./client.ts";
export {
  ADMIN_COMMANDS,
  type AdminCommand,
  type AdminDeps,
  BACKUPS_NOT_CONFIGURED,
  type BackupStarted,
  type BackupStatus,
  backupCommand,
  backupStatusCommand,
  type ConfirmedRecoveryBundle,
  confirmBundleCommand,
  isAdminCommand,
  isRealDay,
  type LoginChoice,
  m1ReportCommand,
  type OpeningBalanceResult,
  openingBalanceCommand,
  type ResetUserDeps,
  type ResetUserOutput,
  resetUserCommand,
  runAdminCommand,
  type SeedResult,
  type StatusResult,
  seedCommand,
  statusCommand,
} from "./commands.ts";
export { acquireDataDirLock, type DataDirLock, DataDirLocked, LOCK_FILE } from "./lock.ts";
export {
  collectCounts,
  FINANCIAL_TABLES,
  type ResetCounts,
  type ResetDataDeps,
  type ResetDataResult,
  type ResetScope,
  resetDataStopped,
  USER_TABLES,
  wipeData,
} from "./reset-data.ts";
export {
  type CredentialChoice,
  type CredentialOutcome,
  type RestoreDeps,
  type RestoreResult,
  restoreStopped,
} from "./restore.ts";
export {
  type AppliedSeed,
  type ApplySeedOptions,
  applySeed,
  linkSeed,
  parseSeed,
  type SeedDeps,
  seedClassifyDefaults,
} from "./seed.ts";
export { type FirstSetupLinkDeps, SETUP_LINK_FILE, writeFirstSetupLink } from "./setup-link.ts";
export {
  type AdminError,
  type AdminErrorCode,
  type AdminLog,
  type AdminResponse,
  type AdminSocket,
  type AdminSocketOptions,
  checkProof,
  IDLE_TIMEOUT_MS,
  listenAdminSocket,
  MAX_REQUEST_BYTES,
  PROOF_MAX_AGE_MS,
  PROOF_NAME,
} from "./socket.ts";
export { raiseUpgradeFailedIfMarked, type UpgradeMarkerDeps } from "./upgrade-marker.ts";
