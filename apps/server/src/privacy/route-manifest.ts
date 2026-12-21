// The privacy manifest (AD-3, AD-5, AD-18): one entry for every `/api` route the server
// registers. `privacy.test.ts` derives the route set from `createApp(deps).routes` and fails in
// both directions: a route with no entry (a new route cannot ship without a privacy decision),
// and an entry with no route (a stale entry).
//
// An entry says how the suite treats the route:
//   person   returns or changes a person's ledger or classification data. The suite replays every
//            GET as partner B in two worlds that differ only in partner A's private data and
//            requires equal bytes, and sends every id of A's private data to it and requires the
//            same 404 as for an id that never existed.
//   system   household or deployment status, no ledger data (the response never varies with a
//            person's private data).
//   identity sign-in, enrolment and recovery, handled by the identity module and better-auth.
//   exempt   deliberately not covered, with a written reason.
//   pending  a route a later epic will add (search, export, audit). It holds the name until the
//            route ships: the suite fails when a route appears under a pending entry, so the
//            entry must be replaced with a real one that carries its privacy checks.

/** The kinds of private data an id in a request can name. */
export type Entity =
  | "account"
  | "transaction"
  | "split"
  | "payee"
  | "tag"
  | "alias"
  | "activity"
  | "transferGroup"
  | "notice"
  | "institution"
  | "categoryGroup"
  | "category"
  | "taxCategory"
  | "importBatch"
  // Story 14.2: a loan's entered interest periods. Not privately ownable on its own — an entry
  // is as private as the loan account that carries it, and every route reaching one names the
  // account, which the suite aims at A's private accounts.
  | "loanInterestEntry";

/** The entities partner A can own privately; the others are household-wide. */
export const PRIVATE_ENTITIES: readonly Entity[] = [
  "account",
  "transaction",
  "split",
  "payee",
  "tag",
  "alias",
  "activity",
  "transferGroup",
  "notice",
  "importBatch",
];

/**
 * Chooses the id for a slot of a request: `id("account")` is the first account slot, and
 * `id("transaction", 1)` the second transaction slot. The suite makes the slot under test name
 * A's private id (or one that does not exist) and every other slot name something B may use.
 */
export type SlotId = (entity: Entity, slot?: number) => string;

export interface KnownGap {
  readonly gap: string;
  /** Why it is accepted until a product decision is made. */
  readonly reason: string;
}

export interface PersonEntry {
  readonly kind: "person";
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly access: "read" | "write";
  /** The entity each `:param` in the path names. */
  readonly params?: Readonly<Record<string, Entity>>;
  /** The JSON body, built from the slots it names. */
  readonly body?: (id: SlotId) => unknown;
  /** The entities the body names (each one is a slot the suite can aim at A's private ids). */
  readonly bodyEntities?: readonly Entity[];
  /** Other bodies the route accepts that name different entities; each is probed on its own. */
  readonly altBodies?: readonly {
    readonly bodyEntities: readonly Entity[];
    readonly body: (id: SlotId) => unknown;
  }[];
  /** How many slots an entity fills in the request (default 1); every slot is aimed in turn. */
  readonly slots?: Partial<Record<Entity, number>>;
  /** Cross-scope effects found by the suite and left for a product decision. */
  readonly knownGaps?: readonly KnownGap[];
}

export interface SystemEntry {
  readonly kind: "system";
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly reason: string;
}

export interface IdentityEntry {
  readonly kind: "identity";
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly reason: string;
}

export interface ExemptEntry {
  readonly kind: "exempt";
  readonly method: string;
  readonly path: string;
  readonly reason: string;
}

export interface PendingEntry {
  readonly kind: "pending";
  readonly method: string;
  readonly path: string;
  readonly reason: string;
}

export type ManifestEntry = PersonEntry | SystemEntry | IdentityEntry | ExemptEntry | PendingEntry;

export const routeKey = (entry: { method: string; path: string }): string =>
  `${entry.method} ${entry.path}`;

const read = (
  path: string,
  extra: Partial<Omit<PersonEntry, "kind" | "method" | "path" | "access">> = {},
): PersonEntry => ({ kind: "person", method: "GET", path, access: "read", ...extra });

const write = (
  method: PersonEntry["method"],
  path: string,
  extra: Partial<Omit<PersonEntry, "kind" | "method" | "path" | "access">> = {},
): PersonEntry => ({ kind: "person", method, path, access: "write", ...extra });

const system = (methodOrPath: string, pathOrReason: string, maybeReason?: string): SystemEntry => {
  if (maybeReason !== undefined) {
    return {
      kind: "system",
      method: methodOrPath as SystemEntry["method"],
      path: pathOrReason,
      reason: maybeReason,
    };
  }
  return {
    kind: "system",
    method: "GET",
    path: methodOrPath,
    reason: pathOrReason,
  };
};

const identity = (method: "GET" | "POST", path: string, reason: string): IdentityEntry => ({
  kind: "identity",
  method,
  path,
  reason,
});

const posted = "2026-07-01";

export const MANIFEST: readonly ManifestEntry[] = [
  system("/api/system/health", "Schema version and writability only."),
  system("/api/system/jobs", "Job kind and failure time only, never payload or ids (AD-9)."),
  system("/api/system/backup", "Last backup and verification times; no ledger data."),
  system("/api/system/recovery-bundle", "Whether the recovery bundle is confirmed; no secrets."),
  system("/api/system/household", "Household settings row: currency, zone, FY start, attribution."),
  write("PATCH", "/api/system/household", { body: () => ({ sharedAttribution: "even" }) }),
  system(
    "/api/system/fy-config",
    "Household-wide per-FY config values (AD-10): HEM cents and CGT estimate rate, the same for both partners.",
  ),
  write("PATCH", "/api/system/fy-config", {
    body: () => ({ fy: 2025, key: "hem", value: 5250000 }),
  }),

  // LLM provider configuration and request preview (AD-6).
  system(
    "GET",
    "/api/llm/settings",
    "Safe read model of configured providers and purpose assignments; API keys omitted.",
  ),
  system(
    "POST",
    "/api/llm/providers",
    "Configure a new LLM provider; safe read model returned, keys encrypted at rest.",
  ),
  system(
    "PUT",
    "/api/llm/providers/:id",
    "Update an LLM provider; safe read model returned, keys encrypted at rest.",
  ),
  system(
    "DELETE",
    "/api/llm/providers/:id",
    "Delete an LLM provider and cascades purpose assignments.",
  ),
  system(
    "POST",
    "/api/llm/providers/:id/test",
    "Test provider connectivity with ping prompt; no credentials returned.",
  ),
  system("PUT", "/api/llm/purposes/:purpose", "Assign LLM capability to provider."),
  system(
    "POST",
    "/api/llm/preview",
    "Sample request preview for categorisation using public transactions; no private account data.",
  ),

  read("/api/identity/me"),
  read("/api/identity/preferences"),
  write("PUT", "/api/identity/preferences", {
    body: () => ({ theme: "clay-linen", mode: "system" }),
  }),
  read("/api/planning/pay-anchors"),
  write("PUT", "/api/planning/pay-anchors", {
    bodyEntities: ["account"],
    body: (id) => ({
      accountId: id("account"),
      cadence: "fortnightly",
      anchorDate: "2026-10-10",
      alignment: "calendar",
      expectedNetCents: 350000,
    }),
  }),
  read("/api/planning/forecast-assumptions"),
  write("PUT", "/api/planning/forecast-assumptions", {
    bodyEntities: ["account"],
    body: (id) => ({
      savingsRateBps: 4500,
      returnLowBps: 300,
      returnMidBps: 500,
      returnHighBps: 700,
      superRateBps: 1200,
      mortgages: [{ accountId: id("account"), countOffset: true }],
    }),
  }),
  identity("POST", "/api/identity/setup-links", "Household setup link; carries no ledger data."),
  identity("POST", "/api/identity/sign-up", "Sign-up with a setup link."),
  identity("POST", "/api/identity/recovery-codes/initial", "The caller's own recovery codes."),
  identity("POST", "/api/identity/recovery-codes", "The caller's own recovery codes."),
  identity("POST", "/api/identity/recover", "Recovery-code sign-in."),
  identity("POST", "/api/identity/re-enrolment-links", "Partner-assisted reset link."),
  identity("POST", "/api/identity/re-enrolment-links/revoke", "The affected person's own links."),
  identity("POST", "/api/identity/re-enrol", "Re-enrolment link redemption."),
  identity("GET", "/api/auth/*", "better-auth's own routes: sessions and credentials only."),
  identity("POST", "/api/auth/*", "better-auth's own routes: sessions and credentials only."),

  // The Needs review inbox (ticket 8). `notice` is a review item id: A's person-scoped and
  // private-account items must answer 404, as an id that never existed does. The list and the
  // count are replayed as B in both worlds and must be identical bytes.
  read("/api/review"),
  read("/api/review/count"),
  write("POST", "/api/review/bulk-accept-suggestions", {
    bodyEntities: ["notice"],
    body: (id) => ({ ids: [id("notice")] }),
  }),
  write("POST", "/api/review/:id/accept-suggestion", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/dismiss-suggestion", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/accept-rule", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/dismiss-rule", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/keep-duplicate", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/remove-duplicate", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/dismiss-transfer", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/link-transfer", {
    params: { id: "notice" },
    bodyEntities: ["transaction"],
    body: (id) => ({ candidateId: id("transaction") }),
  }),
  write("POST", "/api/review/:id/accept-handoff", {
    params: { id: "notice" },
    bodyEntities: ["account"],
    body: (id) => ({ accountId: id("account") }),
  }),
  write("POST", "/api/review/:id/dismiss-handoff", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/fix-row", {
    params: { id: "notice" },
    body: () => ({
      rowId: "01J0000000000000000000ROW1",
      postedOn: posted,
      amountCents: -100,
      description: "Privacy probe",
    }),
  }),
  write("POST", "/api/review/:id/discard-row", {
    params: { id: "notice" },
    body: () => ({ rowId: "01J0000000000000000000ROW1" }),
  }),
  write("POST", "/api/review/:id/interpret-rows", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/confirm-proposal", {
    params: { id: "notice" },
    body: () => ({ rowId: "01J0000000000000000000ROW1" }),
  }),
  write("POST", "/api/review/:id/correct-pdf-row", {
    params: { id: "notice" },
    body: () => ({ rowId: "01J0000000000000000000ROW1", amountCents: -100 }),
  }),
  write("POST", "/api/review/:id/recheck-pdf", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/dismiss-notice", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/dismiss-budget", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/dismiss-bill-alert", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/adjust-budget-limit", {
    params: { id: "notice" },
    body: () => ({ limitCents: 50000 }),
  }),
  write("POST", "/api/review/:id/dismiss-savings", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/take-from-buffer", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/link-to-goal", {
    params: { id: "notice" },
    body: () => ({ goalId: "01J0000000000000000000GOAL1" }),
  }),
  write("POST", "/api/review/:id/adjust-buffer-mismatch", { params: { id: "notice" } }),
  write("POST", "/api/review/:id/revoke-links", { params: { id: "notice" } }),

  // Import (ticket 9). The account in the body is the slot aimed at A's private account: B
  // importing into it must answer the same 404 as an account that never existed. A hand-off
  // names a person, not an entity, and answers with no account or batch.
  write("POST", "/api/import", {
    bodyEntities: ["account"],
    body: (id) => ({
      accountId: id("account"),
      format: "commbank_csv",
      content: "Date,Amount,Description,Balance\n01/07/2026,-1.00,PRIVACY PROBE,10.00",
    }),
  }),
  write("POST", "/api/handoffs", {
    body: () => ({
      recipientId: "01J0000000000000000000PRSN",
      filename: "probe.csv",
      format: "commbank_csv",
      content: "Date,Amount,Description,Balance\n01/07/2026,-1.00,PRIVACY PROBE,10.00",
    }),
  }),
  write("POST", "/api/import/pdf", {
    bodyEntities: ["account"],
    body: (id) => ({
      accountId: id("account"),
      content: Buffer.from("%PDF-1.4 PRIVACY PROBE", "utf8").toString("base64"),
    }),
  }),
  // A stored statement PDF, read only through its batch row (AD-21): A's batch id must answer the
  // same 404 as an id that never existed.
  read("/api/import/pdf/:batchId/file", { params: { batchId: "importBatch" } }),

  // Cash flow (epic 4): money in, out and kept by flowKind (AD-23). A transfer to A's private
  // account is a transfer for B whatever its type, so B's figures never depend on A's data. The
  // suite also replays it as B over ranges (`CASH_FLOW_QUERIES`), since the bare route is a 400.
  read("/api/reports/cash-flow"),
  // Shared apportionment (story 4.4): the shared total and the viewer's share of it, summed over
  // public accounts only (AD-7), so partner B's bytes never depend on A's private data. Replayed
  // as B over ranges (`CASH_FLOW_QUERIES`); the bare route is a 400.
  read("/api/reports/shared-apportionment"),
  // Report core (story 4.2): P&L, spending and merchants fold one flowKind breakdown over
  // `visibleTxn`, grouping merchants by its projected payee, so a hidden name or A's scoped payee
  // is B's null payee. Replayed as B over ranges and every `by`/`flow` (`REPORT_QUERIES`), and
  // observed by `hiddenNameScenario`; the bare routes are 400s.
  read("/api/reports/pnl"),
  read("/api/reports/spending"),
  read("/api/reports/merchants"),
  read("/api/reports/leaks"),
  read("/api/reports/net-worth"),
  // Forecast (story 8.1): the per-viewer cash-flow projection reads only visible transaction
  // accounts, series, budgets and anchors; a partner's private account never appears in it.
  read("/api/planning/forecast"),
  // Net-worth projection (story 8.5): per-viewer assets, anchors, assumptions and open loans;
  // a partner's private loan and private assumptions never move another person's lines.
  read("/api/planning/forecast-net-worth"),
  // Stories 15.1 + 15.3: the lender-style borrowing hero, compute-only (HB-11) and shared-scope
  // only (AD-28) — every read is the both-partners intersection, so A and B get byte-identical
  // plans. Nothing is stored; the body carries optional typed overrides of already-derived
  // inputs, the five assumption-chip overrides (four at their defaults; the
  // `livingExpensesMonthlyCents` one overrides), the scenario rows (story HB-8 entry 4): the
  // selected scenario's rate and term duplicate the top-level fields, and a card's
  // `rateVariabilityPercent` moves no figure — all shared reads still.
  // Story HB-7 entry 6 adds `properties`: every figure stays shared-scope; only the response's
  // muted "Not in shared plans" rows vary with the viewer, and they carry no figures.
  // Ticket 9: `plannerScenario` (`privacy-scenarios.ts`) now runs this sample body with a Kestrel
  // equity pick as both partners through the value+loan privacy flips, and `privacy.test.ts`
  // pins B's silence on the hidden id and the muted wire shape.
  {
    kind: "person",
    method: "POST",
    path: "/api/planning/home-buying",
    access: "read",
    params: {},
    body: () => ({
      annualRatePercent: "6.09",
      termYears: 30,
      bufferPercentagePoints: "3",
      livingExpensesMonthlyCents: 1_400_000,
      rentIncludedPercent: "80",
      cardRatePercentPerMonth: "3.8",
      dtiMultiple: "6",
      scenarios: [
        { name: "A", annualRatePercent: "6.09", termYears: 30 },
        { name: "B", annualRatePercent: "6.59", termYears: 30, rateVariabilityPercent: "1" },
      ],
      // Stories 15.1–15.5 plus HB-7 entry 6: the property-choices sample. An empty array keeps
      // both worlds' bytes identical — property ids are minted per world, so no sample body can
      // name one, and the view's muted rows are deliberately viewer-dependent. The shared card
      // figures, the muted card and the parity rule are pinned in `home-buying-seed.test.ts`.
      properties: [],
    }),
  },
  // Story HB-9 entry 7: the saved plans are household-shared rows (AD-28 — no person scope, only
  // a `created_by` note), so the GET replays as B in both worlds: ticket 9's `plannerScenario`
  // saves one and B lists it identically at every checkpoint after the save, and A's private data
  // moves nothing the rows could carry.
  read("/api/planning/home-plans"),
  // Saving is a household insert with no id in the body — no slot to aim A's private ids at, so
  // the probes pass it by. The sample types its own take-home (a hero in any world); row parity
  // and the audit live in `home-buying-seed.test.ts`, and read-only demo mode answers 409.
  // Ticket 9: `plannerScenario` runs this body shape as A, and the row it mints rides B's
  // replayed GET above through the Kestrel privacy flips, byte-identical across the worlds.
  write("POST", "/api/planning/home-plans", {
    body: () => ({
      name: "Privacy probe",
      inputs: { takeHomeFortnightlyCents: 705_000, termYears: 30, annualRatePercent: "6.5" },
    }),
  }),
  read("/api/ledger/transactions"),
  // Search: the list filtered by `q` through the FTS5 index; the hidden-name and scoped-name
  // exclusion is applied on the viewer's projection at query time, never stored in the index.
  read("/api/ledger/search"),
  write("POST", "/api/ledger/transactions", {
    bodyEntities: ["account", "payee"],
    body: (id) => ({
      accountId: id("account"),
      postedOn: posted,
      amountCents: -100,
      description: "Privacy probe",
      payeeId: id("payee"),
    }),
  }),
  read("/api/ledger/transactions/:id", { params: { id: "transaction" } }),
  write("PATCH", "/api/ledger/transactions/:id", {
    params: { id: "transaction" },
    body: () => ({ notes: "Privacy probe" }),
  }),
  write("DELETE", "/api/ledger/transactions/:id", { params: { id: "transaction" } }),
  write("PUT", "/api/ledger/transactions/:id/splits", {
    params: { id: "transaction" },
    body: () => ({ splits: [{ amountCents: -100 }] }),
  }),
  write("PATCH", "/api/ledger/transactions/:id/splits/:splitId", {
    params: { id: "transaction", splitId: "split" },
    bodyEntities: ["category"],
    body: (id) => ({ field: "category", value: id("category") }),
    altBodies: [
      {
        bodyEntities: ["activity"],
        body: (id) => ({ field: "activity", value: id("activity") }),
      },
    ],
  }),
  write("PUT", "/api/ledger/transactions/:id/splits/:splitId/tags", {
    params: { id: "transaction", splitId: "split" },
    bodyEntities: ["tag"],
    body: (id) => ({ tagIds: [id("tag")] }),
  }),
  write("PUT", "/api/ledger/transactions/:id/name-hidden", {
    params: { id: "transaction" },
    body: () => ({}),
  }),
  write("DELETE", "/api/ledger/transactions/:id/name-hidden", { params: { id: "transaction" } }),
  write("POST", "/api/ledger/transfer-groups", {
    bodyEntities: ["transaction"],
    slots: { transaction: 2 },
    body: (id) => ({ transactionIds: [id("transaction"), id("transaction", 1)] }),
  }),
  write("DELETE", "/api/ledger/transfer-groups/:id", {
    params: { id: "transferGroup" },
  }),

  read("/api/accounts/institutions"),
  write("POST", "/api/accounts/institutions", {
    body: () => ({ name: "Privacy probe bank", kind: "bank" }),
  }),
  write("PATCH", "/api/accounts/institutions/:id", {
    params: { id: "institution" },
    body: () => ({ name: "Privacy probe bank" }),
  }),
  read("/api/accounts"),
  write("POST", "/api/accounts"),
  // Story 14.5: add a loan by hand. Creates a new account, like `POST /api/accounts` does —
  // no existing id is named, so there is nothing to aim at a private entity. Owners must be
  // active people summing to 10 000 bp (`requireKnownPeople` plus the share sum); no viewer
  // rule applies, as this route never creates a private account.
  write("POST", "/api/loans"),
  read("/api/accounts/:id", { params: { id: "account" } }),
  write("PATCH", "/api/accounts/:id", {
    params: { id: "account" },
    body: () => ({ name: "Privacy probe account" }),
  }),
  // Names no id: it acts on the signed-in person's own data. The leave scenario in
  // `privacy-scenarios.ts` proves the partner reads the same bytes whatever the leaver held.
  write("POST", "/api/accounts/leave-household", { body: () => ({ confirm: true }) }),
  write("POST", "/api/accounts/:id/rejoin", { params: { id: "account" }, body: () => ({}) }),
  write("POST", "/api/accounts/:id/close", { params: { id: "account" }, body: () => ({}) }),
  write("POST", "/api/accounts/:id/privacy", {
    params: { id: "account" },
    body: () => ({ isPrivate: false }),
  }),
  read("/api/accounts/:id/balance", { params: { id: "account" } }),
  read("/api/accounts/:id/loan-schedule", { params: { id: "account" } }),
  // Story 14.9: the property behind an account is two-tiered — the route first checks the
  // requested account is visible (a ghost or hidden account answers the same 404 as an id
  // that never existed, like every other account-keyed read), and a visible account whose
  // property is hidden from the viewer by AD-22 answers 200 `{ linked: false }`.
  // `/api/properties` lists only what the viewer can see.
  read("/api/accounts/:id/property", { params: { id: "account" } }),
  read("/api/properties"),
  // Story 14.2: entering and removing a statement period. Both are guarded by the loan
  // account, which the suite aims at A's private accounts; the entry id reads as absent on
  // any account B can see, so it is not an aim point of its own.
  write("POST", "/api/accounts/:id/loan-interest", {
    params: { id: "account" },
    body: () => ({ periodStart: posted, periodEnd: "2026-07-31", interestCents: 100 }),
  }),
  write("DELETE", "/api/accounts/:id/loan-interest/:entryId", {
    params: { id: "account", entryId: "loanInterestEntry" },
  }),
  // Story 14.4, enforced by the suite (ticket 10): compute-only, but it reads the loan account,
  // so the suite aims A's private loan ids at it and requires the same 404 as a never-existed
  // id. `access: "read"` says nothing is stored: the transcript replays GETs only, and the
  // probe runs with a well-formed body — the visibility guard in `loan-what-if.ts` answers
  // before any scenario arithmetic.
  {
    kind: "person",
    method: "POST",
    path: "/api/accounts/:id/loan-what-if",
    access: "read",
    params: { id: "account" },
    body: () => ({ extraPerPeriodCents: 10_000 }),
  },
  read("/api/accounts/:id/snapshots", { params: { id: "account" } }),
  write("POST", "/api/accounts/:id/snapshots", {
    params: { id: "account" },
    body: () => ({ asOf: posted, balanceCents: 100 }),
  }),

  read("/api/classify/category-groups"),
  write("POST", "/api/classify/category-groups", {
    body: () => ({ name: "Privacy probe group", kind: "expense" }),
  }),
  write("PATCH", "/api/classify/category-groups/:id", {
    params: { id: "categoryGroup" },
    body: () => ({ name: "Privacy probe group" }),
  }),
  read("/api/classify/categories"),
  write("POST", "/api/classify/categories", {
    bodyEntities: ["categoryGroup"],
    body: (id) => ({ groupId: id("categoryGroup"), name: "Privacy probe category" }),
  }),
  write("PATCH", "/api/classify/categories/:id", {
    params: { id: "category" },
    body: () => ({ name: "Privacy probe category" }),
  }),
  write("DELETE", "/api/classify/categories/:id", {
    params: { id: "category" },
    knownGaps: [
      {
        gap: "Deleting a shared category clears it as the default category of every payee that used it, including a partner's owner-only payee.",
        reason:
          "Categories are household-wide, so the delete has to reach every payee that points at one. The partner learns nothing about the payee; the owner's default is lost. Whether to keep a tombstone is a product decision.",
      },
    ],
  }),
  read("/api/classify/tax-categories"),
  write("POST", "/api/classify/tax-categories", {
    body: () => ({ name: "Privacy probe tax category" }),
  }),
  write("PATCH", "/api/classify/tax-categories/:id", {
    params: { id: "taxCategory" },
    body: () => ({ name: "Privacy probe tax category" }),
  }),
  read("/api/classify/tags"),
  write("POST", "/api/classify/tags", {
    bodyEntities: ["account"],
    body: (id) => ({ name: "Privacy probe tag", originAccountId: id("account") }),
  }),
  read("/api/classify/tags/:id", { params: { id: "tag" } }),
  write("PATCH", "/api/classify/tags/:id", {
    params: { id: "tag" },
    body: () => ({ name: "Privacy probe tag" }),
  }),
  write("DELETE", "/api/classify/tags/:id", { params: { id: "tag" } }),
  read("/api/classify/payees/aliases"),
  write("POST", "/api/classify/payees/aliases", {
    bodyEntities: ["payee", "account"],
    body: (id) => ({
      payeeId: id("payee"),
      pattern: "PRIVACY PROBE",
      matchKind: "contains",
      originAccountId: id("account"),
    }),
  }),
  read("/api/classify/payees/aliases/:id", { params: { id: "alias" } }),
  write("PATCH", "/api/classify/payees/aliases/:id", {
    params: { id: "alias" },
    body: () => ({ pattern: "PRIVACY PROBE" }),
  }),
  write("DELETE", "/api/classify/payees/aliases/:id", { params: { id: "alias" } }),
  read("/api/classify/payees"),
  write("POST", "/api/classify/payees", {
    bodyEntities: ["account"],
    body: (id) => ({ name: "Privacy probe payee", originAccountId: id("account") }),
  }),
  read("/api/classify/payees/:id", { params: { id: "payee" } }),
  // A stored merchant logo, read only through its own payee row (AD-21): a payee the viewer
  // may not see answers the same 404 as one that never existed, and a logoless one 404s too.
  read("/api/payees/:id/logo", { params: { id: "payee" } }),
  write("PATCH", "/api/classify/payees/:id", {
    params: { id: "payee" },
    body: () => ({ name: "Privacy probe payee" }),
  }),
  write("DELETE", "/api/classify/payees/:id", {
    params: { id: "payee" },
    knownGaps: [
      {
        gap: "Deleting a shared payee soft-deletes every alias that points at it, including a partner's owner-only aliases.",
        reason:
          "An alias cannot outlive its payee. The partner learns nothing about the alias; the owner loses it. Whether owner-only aliases should block the delete is a product decision.",
      },
    ],
  }),
  read("/api/classify/activities"),
  write("POST", "/api/classify/activities", {
    bodyEntities: ["account"],
    body: (id) => ({ name: "Privacy probe activity", originAccountId: id("account") }),
  }),
  read("/api/classify/activities/:id", { params: { id: "activity" } }),
  write("PATCH", "/api/classify/activities/:id", {
    params: { id: "activity" },
    body: () => ({ name: "Privacy probe activity" }),
  }),
  write("DELETE", "/api/classify/activities/:id", { params: { id: "activity" } }),

  // Routes epic-ledger-workspace adds. Each must replace its pending entry with a person entry
  // that carries the byte-identical and NotFound checks, through `visibleAccounts`, `visibleTxn`
  // and `redact` (AD-3, AD-4).
  read("/api/ledger/export"),
  read("/api/system/audit", {
    knownGaps: [
      {
        gap: "Audit before/after JSON can carry a raw split `propertyId` for a property the reader may not see; the audit scrubbing renders names only.",
        reason:
          "The snapshot records the split as stored, and a property hidden after the edit still appears by id in older audit rows. Accepted 2026-11-30 (story 14.11 sweep) in place of rewriting audit history; scrubbing ids from past rows is a product decision.",
      },
    ],
  }),

  // Budgets (epic-budgets-bills, story 6.3)
  {
    kind: "exempt",
    method: "GET",
    path: "/api/planning/budgets",
    reason: "Viewer-scoped budgets list; personal budgets visible only to their owner per AD-22.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/budgets",
    reason: "Creates budget scoped to viewer or shared; validated against viewer in use case.",
  },
  {
    kind: "exempt",
    method: "GET",
    path: "/api/planning/budgets/summary",
    reason: "Viewer-scoped budget summaries for visible budgets.",
  },
  {
    kind: "exempt",
    method: "GET",
    path: "/api/planning/budgets/suggested-limit",
    reason: "Computes 6-period historical limit suggestion scoped to viewer splits.",
  },
  {
    kind: "exempt",
    method: "GET",
    path: "/api/planning/budgets/:id",
    reason: "Fetch budget by ID with viewer scoping (404 on partner private).",
  },
  {
    kind: "exempt",
    method: "GET",
    path: "/api/planning/budgets/:id/summary",
    reason: "Budget summary by ID with viewer scoping.",
  },
  {
    kind: "exempt",
    method: "PATCH",
    path: "/api/planning/budgets/:id",
    reason: "Updates budget by ID with viewer scoping.",
  },
  {
    kind: "exempt",
    method: "DELETE",
    path: "/api/planning/budgets/:id",
    reason: "Deletes budget by ID with viewer scoping.",
  },

  // Recurring bills (epic-budgets-bills, story 6.6)
  {
    kind: "exempt",
    method: "GET",
    path: "/api/planning/recurring-bills",
    reason:
      "Viewer-scoped recurring bills list; private account series visible only to owner (AD-3, AD-22).",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/recurring-bills/detect",
    reason: "Detects candidate series for viewer-visible accounts and returns created candidates.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/recurring-bills",
    reason: "Creates recurring series for an account visible to the viewer.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/recurring-bills/:id/confirm",
    reason: "Confirms candidate recurring series visible to the viewer.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/recurring-bills/:id/reject",
    reason: "Rejects candidate recurring series visible to the viewer.",
  },
  {
    kind: "exempt",
    method: "DELETE",
    path: "/api/planning/recurring-bills/:id",
    reason: "Deletes recurring series visible to the viewer.",
  },

  // Goals (epic-goals-savings, story 7.1)
  read("/api/planning/goals"),
  read("/api/planning/goals/summary"),
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/goals",
    reason: "Creates a goal in a pool visible to the viewer; owner checked in the use case.",
  },
  {
    kind: "exempt",
    method: "PATCH",
    path: "/api/planning/goals/:id",
    reason: "Updates a goal visible to the viewer; partner-private goals answer 404.",
  },
  {
    kind: "exempt",
    method: "DELETE",
    path: "/api/planning/goals/:id",
    reason: "Deletes a goal visible to the viewer when nothing references it.",
  },
  read("/api/planning/stages"),
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/stages",
    reason: "Creates an allocation stage for a pool visible to the viewer.",
  },
  {
    kind: "exempt",
    method: "PATCH",
    path: "/api/planning/stages/:id",
    reason: "Updates a stage visible to the viewer; partner-owned stage answers 404.",
  },
  {
    kind: "exempt",
    method: "DELETE",
    path: "/api/planning/stages/:id",
    reason: "Deletes a stage visible to the viewer together with its rules.",
  },
  {
    kind: "exempt",
    method: "PUT",
    path: "/api/planning/stages/:id/rules",
    reason: "Replaces the rule rows of a stage visible to the viewer.",
  },
  {
    kind: "exempt",
    method: "GET",
    path: "/api/planning/drawdowns",
    reason: "Lists drawdowns visible to the viewer in the requested pool.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/drawdowns/propose",
    reason: "Calculates a proposed drawdown split across goals visible in the requested pool.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/drawdowns",
    reason: "Executes a confirmed drawdown and debits visible goals in the pool.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/drawdowns/:id/undo",
    reason: "Undoes an active drawdown visible to the viewer, restoring goal balances.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/buffer-divert",
    reason:
      "Applies a time-boxed buffer divert override on the active stage in the requested pool.",
  },
  {
    kind: "exempt",
    method: "POST",
    path: "/api/planning/buffer-divert/undo",
    reason: "Clears any active buffer divert override for the pool.",
  },
];

/** Entries that name a person's data, which the suite replays. */
export const personEntries = (): PersonEntry[] =>
  MANIFEST.filter((entry): entry is PersonEntry => entry.kind === "person");

/** Routes that need no entry: middleware, the probe and the static PWA. Anything else must have one. */
export const UNMANIFESTED_ROUTES: ReadonlySet<string> = new Set([
  "ALL /*", // CSP and cache headers
  "ALL /api/*", // Origin check, session, and the /api 404
  "ALL /api/identity/recover", // rate limit
  "ALL /api/identity/re-enrol", // rate limit
  "ALL /api/auth/sign-up/*", // better-auth paths kept off
  "ALL /api/auth/two-factor/verify-backup-code",
  "ALL /api/auth/two-factor/generate-backup-codes",
  "ALL /api/auth/two-factor/send-otp",
  "ALL /api/auth/two-factor/verify-otp",
  "GET /healthz", // anonymous readiness, check names only
  "GET /",
  "GET /index.html",
  "GET /assets/*",
  "GET *",
  "ALL *",
]);

const isOurs = (route: { method: string; path: string }): boolean =>
  route.method !== "ALL" && route.path.startsWith("/api");

/** The routes the app registers that are ours: `/api`, one entry per method, no middleware. */
export function apiRoutes(
  routes: readonly { readonly method: string; readonly path: string }[],
): { method: string; path: string }[] {
  const seen = new Set<string>();
  const out: { method: string; path: string }[] = [];
  for (const route of routes) {
    if (!isOurs(route)) continue;
    const key = routeKey(route);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method: route.method, path: route.path });
  }
  return out;
}

const pathParams = (path: string): string[] =>
  [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1] as string);

/** The two-way comparison of registered routes and manifest entries. */
export function manifestProblems(
  routes: readonly { readonly method: string; readonly path: string }[],
  manifest: readonly ManifestEntry[] = MANIFEST,
): string[] {
  const registered = new Map(apiRoutes(routes).map((route) => [routeKey(route), route]));
  const entries = new Map<string, ManifestEntry>();
  const problems: string[] = [];
  for (const route of routes) {
    if (!isOurs(route) && !UNMANIFESTED_ROUTES.has(routeKey(route))) {
      problems.push(
        `Route ${routeKey(route)} is dropped from the manifest but is not an allowed middleware or static route`,
      );
    }
  }
  for (const entry of manifest) {
    const key = routeKey(entry);
    if (entries.has(key)) problems.push(`Duplicate manifest entry for ${key}`);
    entries.set(key, entry);
    if (entry.kind !== "person" && entry.reason.trim() === "") {
      problems.push(`${key}: ${entry.kind} entries need a written reason`);
    }
    if (entry.kind === "person") {
      for (const gap of entry.knownGaps ?? []) {
        if (gap.gap.trim() === "" || gap.reason.trim() === "") {
          problems.push(`${key}: a known gap needs a description and a reason`);
        }
      }
      const inPath = pathParams(entry.path).sort().join(",");
      const declared = Object.keys(entry.params ?? {})
        .sort()
        .join(",");
      if (inPath !== declared) {
        problems.push(`${key}: path params (${inPath}) do not match declared params (${declared})`);
      }
    }
  }
  for (const key of registered.keys()) {
    const entry = entries.get(key);
    if (entry === undefined) problems.push(`Route ${key} has no privacy manifest entry`);
    else if (entry.kind === "pending") {
      problems.push(
        `Route ${key} is registered but its manifest entry is still pending: replace it with a person entry that carries its privacy checks`,
      );
    }
  }
  for (const [key, entry] of entries) {
    if (entry.kind !== "pending" && !registered.has(key)) {
      problems.push(`Manifest entry ${key} has no route (stale)`);
    }
  }
  return problems;
}
