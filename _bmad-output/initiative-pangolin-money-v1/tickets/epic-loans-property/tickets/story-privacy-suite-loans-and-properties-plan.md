---
title: 'Privacy suite: loans and properties'
type: 'feature'
ticket: '10'
created: '2026-11-29'
status: 'built'
baseline_revision: 'bd55c3ee3eaacf93ae63ed1af14b9fcd465d5af3'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: [quick]
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The privacy suite never sees private loan or property data: the harness delta contains only `transaction`/`savings` private accounts, so no paired-world proves that a private value or loan account hides a property from the partner, that a private loan 404s on every loan route, or that `redact()` protects a `property_id` pointing at a property the viewer may not see. `POST /api/accounts/:id/loan-what-if` also sits `exempt` instead of enforced.

**Approach:** Extend the paired-world harness with A's private home loan and a property hidden behind a private value account, add a new scenario that flips Kestrel Lane's accounts private and transfers its loan account between partners, promote the what-if route to an enforced person entry, and make the split projection flag a `propertyId` whose property the viewer cannot see so `redact()` drops the key from every read.

## Boundaries & Constraints

**Always:**
- Account-keyed loan/property reads answer 404 byte-identical to a never-existed id for ghost and hidden accounts (the two-tier contract settled by 14.9 round 2).
- AD-22: a property is visible only when its value account AND its loan account (when set) are visible; a visible account whose property is AD-22-hidden answers 200 `{linked:false}`.
- Ownership follows the value account's `account_owner` and never moves with the loan account (epic decision 2026-11-22).
- The delta world must stay byte-identical to base for everything B reads: every row the delta adds is invisible to B by construction.
- `redact()` keeps its idiom: SQL projects the truth + a boolean flag, `redactRow` renders/removes once on the way out, throws without a viewer.

**Never:** No new HTTP routes. No change to `PRIVATE_ENTITIES` (a `loanInterestEntry` reads as absent on any visible account). No change to the seed world or `tools/seed` modules/tests. No `properties` create route. Do not touch `deductibleBp` visibility, the two-way `manifestProblems` check, or `notFoundProblems`/`readTranscript` mechanics. Do not make a public new account in the delta (it would change B's transcript).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Private loan aim | B sends A's private home-loan id (delta) to every loan route (schedule, what-if, interest POST/DELETE, property) | 404, body byte-identical to a never-existed id; world dump unchanged | standard `NotFound` |
| Hidden property on visible loan | delta: A's private property value account linked to the shared tracer loan | `GET …/fortnightly-loan/property` → 200 `{linked:false}` identical to base; no card in `GET /api/properties` | none |
| Value account flipped private (scenario) | A hides Kestrel's value account | private-value path → 404; visible loan path → `{linked:false}`; card vanishes; loan-schedule of the still-visible loan unchanged | — |
| Loan account flipped private (scenario) | A hides Kestrel's loan account (value visible) | symmetric to the row above (AD-22 OR-leg) | — |
| Split of hidden property | B reads a visible transaction whose split links a property that just became invisible | split JSON contains no `propertyId` key (and no flag); all other split fields intact | — |
| Flip back | A unhides | every B read matches the pre-flip checkpoint bytes | — |
| Ownership transfer | A transfers Kestrel's loan account owners A→B | B's property reads (`/api/properties` card, figures, share line) byte-identical to before — ownership unchanged | — |
| redact without viewer | `redact(undefined, rows)` | still throws `TypeError` | `TypeError` |

</frozen-after-approval>

## Code Map

- `apps/server/src/privacy/route-manifest.ts` — `MANIFEST` loan block :426–468. Replace the `exempt` loan-what-if entry (:463–468) with a person entry (literal or via helpers; `read()` helper is GET-only, `PersonEntry` allows `access:"read"` with a `body`). `manifestProblems` (:798) is the "new route fails the suite" check — do not change it.
- `apps/server/src/privacy/privacy-harness.ts` — `applyDelta` (:809, direct db inserts precedent: `import_batch`); `collectPrivateIds` (:274) auto-harvests `is_private=1` A-owned accounts as aim targets; `sharedProbeData` (:665) has the shared "Fortnightly home loan" (:732); `deterministicIds` (:146).
- `apps/server/src/privacy/privacy-scenarios.ts` — scenario pattern: `Flavour`, `Step`, `View`, `Observe`; model on `switchScenario` (:303). Row factory already carries `propertyId: null` (:167).
- `apps/server/src/privacy/privacy.test.ts` — `runPair` (:1489, both worlds from `base`), `checkpointProblems` (:1508), `outcomes`, `readTranscript` (:154, replays every GET person entry on account slots [0,1,2]), `notFoundProblems` (:283, full mode aims writes too), `expectedAimPoints`/`sameSet` coverage.
- `packages/db/src/ledger-repos.ts` — `attachSplits` (:321–342) attaches raw `SplitRow`s (incl. `propertyId` :148) to transaction reads; `packages/db/src/privacy.ts` `visibleAccountId` (:23); `repositories/properties.ts` `visibleProperty` (:30–36) is the AD-22 fragment to reuse.
- `packages/app/src/redact.ts` — `redactRow` (:51) flags-and-renders branches; add the drop branch. `redact.test.ts` exists.
- `packages/app/src/ledger/transaction-view.ts` — `toLedgerTransaction` (:73–81) redacts the transaction row but returns splits untouched (:80) — pipe splits through `redact` here. All split-bearing HTTP responses (`GET/PATCH/PUT …/transactions/:id*`) build through this view.
- `packages/app/src/ports/unit-of-work.ts` — read-split type (`propertyId` :423) gains the flag; `ACCOUNT_TYPES` (:265–277) includes `home_loan` and `property` for delta `createAccount`s.
- `packages/app/src/testing/memory-uow.ts` — must mirror the flag; `packages/app/src/testing/repo-parity.test.ts` pins db/memory read parity.
- Reuse in the delta: `accounts/create-account.ts`, `loans/loan-terms.ts` `setLoanTerms`, `loans/loan-rate-change.ts` `addLoanRateChange`, `loans/loan-interest-entry.ts` `addLoanInterestEntry`, `accounts/update-account.ts` `updateAccount` (owners = transfer).
- Do not change: `ledger/set-splits.ts` (its guard :102–103 and preserve-omitted `propertyId` :165 already hold), `apps/web` (no non-test `propertyId` consumer), `tools/seed/**`, `properties/figures.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `apps/server/src/privacy/route-manifest.ts` — replace the loan-what-if `exempt` with `PersonEntry {method:"POST", access:"read", params:{id:"account"}, body:()=>({extraPerPeriodCents:10_000})}`; rewrite the 14.4 comment to say the suite now aims it.
- [x] `apps/server/src/privacy/privacy-harness.ts` — in `applyDelta`: A creates a private `home_loan` (+terms, starting rate-change, one interest entry) and a private `property`-type value account; insert one `property` row linking the private value account to the shared tracer loan's id; extend `A_NAMES`/docs so all of it stays invisible to B.
- [x] `packages/db/src/ledger-repos.ts` — thread `viewer` into `attachSplits`; select `propertyIdHidden` per split: true when `propertyId` is set and the property is not live-and-visible (reuse the `visibleAccountId` idiom from `visibleProperty`).
- [x] `packages/app/src/ports/unit-of-work.ts` + `packages/app/src/testing/memory-uow.ts` — add `propertyIdHidden` to the read-split type (optional; true only when hiding); mirror the rule in memory; update `repo-parity.test.ts` so both agree.
- [x] `packages/app/src/redact.ts` (+ `redact.test.ts`) — `redactRow` branch: a row flagged `propertyIdHidden === true` returns with `propertyId` and the flag removed, everything else untouched.
- [x] `packages/app/src/ledger/transaction-view.ts` — run the tagged splits through `redact(viewer, …)` in `toLedgerTransaction` so every response carrying splits drops the key.
- [x] `apps/server/src/privacy/privacy-scenarios.ts` — new exported paired-world scenario on a base world: locate Kestrel's value/loan accounts and a rent transaction; checkpoints before, per flip leg (value private; loan private), after restore, and after A transfers the loan account owners A→B (then B back); each `observe` view includes `/api/properties`, both kestrel `…/property` paths, the kestrel loan-schedule path, and the rent transaction read.
- [x] `apps/server/src/privacy/privacy.test.ts` — new `describe` running the scenario via `runPair`: `checkpointProblems` empty; assert card absent, 404/`{linked:false}` tiers, rent split has no `propertyId` while hidden and has it restored, and the transfer checkpoints are byte-identical to baseline (ownership never moved); confirm existing `expectedAimPoints`/coverage tests now include the what-if route and private loan ids.

**Acceptance Criteria:**
- Given the delta world, when B aims every private account id of A at every loan/property route (reads and writes), then each answers 404 byte-identical to a never-existed id and no data changes; and when B replays every GET in base and delta, the bytes are identical.
- Given a loan or property route without a `MANIFEST` entry, when the manifest check runs, then it fails (unchanged mechanism; prove it stays green with the what-if promotion).
- Given A's property hidden by a private value or loan account, when partner B reads, then no card lists it, the hidden account 404s, a visible counterpart account answers `{linked:false}`, and B's split reads carry no `propertyId` for it — in both flavours byte-identically at every checkpoint.
- Given Kestrel's loan account transfers from A to B, when either partner reads the property afterwards, then ownership and share lines are byte-identical to before the transfer.

## Implementation Notes

- The plan's `attachSplits` is actually `withSplits` in `packages/db/src/ledger-repos.ts`. It takes an
  optional `viewer`, threaded from `findVisible` and the two list reads; `findStored` and `hidingsBy`
  stay viewerless (stored truth for audit rows and repairs) and keep plain splits.
- New SQL fragment `splitPropertyHidden(viewer)` in `packages/db/src/privacy.ts`: 1 when the split's
  `property_id` names a row that is not live-and-visible under the same AD-22 scope as
  `repositories/properties.ts` (`visibleAccountId` per leg), 0 otherwise; system viewers get `sql\`0\``.
  A tiny `renderFlag` in `ledger-repos.ts` turns SQLite's 0/1 into an absent key or `true`, so a
  visible link reads the plain `SplitRow` and existing responses keep their exact bytes.
- Memory mirror: `propertyVisible` was hoisted out of `propertiesRepo` in `memory-uow.ts` and
  `splitPropertyHiddenFor` added; `transactionRepo`'s `withSplits` takes the optional viewer and
  attaches the flag only when hiding. `repo-parity.test.ts` gained `split.propertyHidden` (flag on
  B's read through A's private loan leg, plain for A, plain for B's own visible link, absent on
  `findStored`) and `property.upkeep` (below).
- Unplanned but forced by the delta: the new `property` row exposed a latent FK gap in
  `accounts/leave-household.ts` — hard-deleting a private account whose id a `property` row
  referenced crashed the leave (`FOREIGN KEY`). The existing test "a leaver with private data and
  one with none" is what caught it. Fix: `PropertyRepo.listForAccount/deleteRow/clearLoanLink` and
  `TransactionRepo.clearPropertyLinks` (db + memory, allow-listed in `ports/tx-repos-viewer.test.ts`
  as upkeep like `AccountRepo.owners`); `deleteAccountRows` now deletes properties valued by the
  account — nulling their links on surviving splits first — and nulls loan links through it, so a
  property stays with its value account's owner (AD-22, epic decision 2026-11-22). Pinned by
  `repo-parity.test.ts` `property.upkeep`.
- The Kestrel scenario locates its rows through scoped repo reads (`accounts.list`,
  `properties.listVisible`, `transactions.listVisible` filtered on `descriptionRaw`, sorted by id),
  not raw SQL — `raw-sql-read-rule.test.ts` scans non-test sources and `privacy-scenarios.ts` is
  one; no new `ALLOWED` entry was needed.
- The delta's `property` row goes in with a direct `INSERT` (literal id `01J00000000000000000A00PR1`,
  the `import_batch` precedent) because no create use case exists; `Shared` gained `tracerLoan` so
  `applyDelta` can link the private value account to the seeded "Fortnightly home loan".
- `A_NAMES` gained `homeLoan`, `propertyAccount` and `property`; the new describe's last test asserts
  B's `/api/properties` and `…/<fortnightly-loan>/property` reads are byte-identical between base
  and delta (`{linked:false}` there, and no card naming the delta's property).

## Plan Change Log

- 2026-11-30, build: one change outside the plan's file list — the delta's `property` row crashed
  the existing leave test (`leaveHousehold` hard-deleted a private account a property row still
  referenced). Fixed with a property cascade in `accounts/leave-household.ts` plus four upkeep repo
  methods (db, memory, allow-lists, parity pin). See Implementation Notes; nothing else moved.

## Review Triage Log

| # | Finding | Verdict | Route | Evidence |
|---|---------|---------|-------|----------|
| 1 | `set-splits.ts` — the read-only `propertyIdHidden` flag on `findVisible` splits breaks the no-op fast path | medium | patch | Verified: `existing` is built from `before.splits` (:86) which now carries the flag; `sameSplit` strips only `updatedAt` (:211–212), so a flagged old never equals the rebuilt row — `return old` (:181) never fires, `unchanged` (:184–186) is never true, and a byte-identical PUT re-runs `requireEntryOpen` (:188 — can spuriously refuse what the old early-return accepted), rewrites every split, and writes an audit `update` row differing only by `updatedAt`. |
| 2 | `set-split-field.ts` → `memory-uow.ts` — the memory repo persists the read-only flag into stored state | medium | patch | Verified: `row = { ...old, ... }` (`set-split-field.ts:183–188`) carries the flag into `updateSplit`, which stores `{ ...row, ... }` verbatim (`memory-uow.ts:1756–1766`); drizzle on the db side drops non-table keys, so the two repos diverge — a stale flag in memory drops the `propertyId` of a link that becomes visible again. `repo-parity.test.ts`'s pin covers reads only. |
| 3 | Audit before/after JSON can expose a raw `propertyId` for a property the reader may not see | medium (pre-existing) | defer | Verified reachable, and verified to pre-date this change: `auditSnapshot` uses viewerless `findStored`, `visibleAudit` admits shared-account rows, and `setSplits` only required the link visible to the editor at edit time — none of which this diff altered. Recorded in deferred-work.md. |

## Design Notes

- Delta additions must not change anything B reads: the private loan and value account are private; the property row is hidden by AD-22 through its private value account. B's `GET /api/accounts/<fortnightly-loan>/property` therefore reads `{linked:false}` in both worlds — the paired worlds proving "a property whose value account is private stays invisible while its loan account is shared." The loan-private leg and the redact-drop leg come from the scenario's flips, which both flavours execute in the same checkpoint order.
- What-if as `access:"read"`: `readTranscript` filters `method==="GET"` so it is never replayed, but `aimPoints`/`notFoundProblems` (full mode) probe it — the guard in `loan-what-if.ts` runs before any persistence (there is none), so a ghost id 404s with a well-formed body.
- The flag-and-drop follows `nameHidden`: SQL knows the truth, `redact()` renders the absence. `propertyIdHidden` is absent/false on visible links so existing responses (and web types, which never read `propertyId`) are untouched.
- Kestrel stays untouched in the delta seed so the scenario owns the flips; per-scenario worlds mean no cross-test bleed.

## Verification

**Commands:**
- `pnpm vitest run apps/server/src/privacy` -- expected: all privacy suite tests pass, including the new loan/property describe and coverage (`expectedAimPoints`) tests.
- `pnpm test` -- expected: full unit suite green (repo-parity, redact, transaction-view).
- `pnpm lint` -- expected: biome + boundaries clean.
- `pnpm typecheck` -- expected: all packages clean.

Executed 2026-11-30 at HEAD `bd55c3e` + this ticket's uncommitted work:

- `pnpm vitest run apps/server/src/privacy` -- **87 passed** (1 file). Includes the new
  "Kestrel Lane: a property behind a private value or loan account" describe (6 tests: checkpoints
  identical across flavours, step statuses, 404/`{linked:false}` tiers on both legs, the split's
  `propertyId` drop and restore, private-era edit invisible, base-vs-delta `{linked:false}` on the
  tracer loan), the promoted `POST …/loan-what-if` entry (manifest two-way check, `aimPoints`, and
  full-mode `notFoundProblems` aiming it at private and ghost ids with the world dump unchanged),
  and `collectPrivateIds` now harvesting the delta's private home loan and property value account.
- `pnpm test` -- **254 files passed; 3499 passed / 1 expected fail / 1 skipped.** First run failed
  on two rule tests the new repo methods tripped (`tx-repos-viewer.test.ts` allow-list — fixed by
  listing the four upkeep methods; `raw-sql-read-rule.test.ts` — fixed by giving the scenario repo
  reads instead of raw SQL) and the leave-test FK crash described in the change log; after the
  fixes the whole suite is green.
- `pnpm lint` -- **exit 0** (0 errors; the ~445 warnings are the pre-existing baseline in test
  files; boundaries ok). `pnpm typecheck` -- **exit 0** across all packages.
