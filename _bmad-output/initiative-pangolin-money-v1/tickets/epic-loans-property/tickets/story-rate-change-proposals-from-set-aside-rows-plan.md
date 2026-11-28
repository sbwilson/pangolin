---
title: '14.6: Rate-change proposals from set-aside rows'
type: 'feature'
ticket: '6'
created: '2026-11-28'
status: 'built'
baseline_revision: 'c650d5cda59cb75cf87499edd7df4e800d28d2e1'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `row_interpret` proposes transactions only, so a set-aside line like `VARIABLE RATE CHANGE 5.99% EFF 01/11` can never become a `loan_rate_change`, and Loan detail never hints that a rate change waits in Needs review.

**Approach:** Give the proposal a `kind`: `transaction` (today's fields) or `rate_change` (`ratePercent`, `effectiveFrom`). The target loan is the import batch's own account, offered only when it is a `home_loan` with terms. Confirming a `rate_change` calls `addLoanRateChange` instead of `fixSetAsideRow`, and Loan detail shows a pending line to `/review` while one is open.

## Decisions (settled at the planning checkpoint, 2026-11-28)

- **Q1-A (target loan):** the import batch's own account. `rate_change` is offered only when that account is a `home_loan` with terms; a rate-change line in another account's statement is never proposed. Matching a loan named in the raw line stays out.
- **Q2-A (pending line):** counts only open rate-change proposals for this loan, never ordinary set-aside rows.
- **Q3-A (card copy):** the card shows what the model proposed and nothing else — "AI proposal: rate change to 5.99% from 1 Nov 2026". No current-rate lookup on the card.

## Boundaries & Constraints

**Always:** AD-6 gates unchanged — a cloud provider learns only that the statement is a home loan, never its name. Each write keeps its own audit row (AD-1). Confirm is atomic: nest the rate change, the row's terminal update and the review-item resolution in one `ctx.uow.transaction` (`loans/add-loan.ts:67` precedent). Re-validate a stored proposal before applying it. Bump `ROW_INTERPRET_PROMPT_VERSION` with the new guidelines.

**Never:** no migrations (the new JSON goes into `import_row.proposal` as-is); no new routes, so no `route-manifest.ts` change. The transaction path is untouched — a stored proposal without `kind` confirms as today, and `fixSetAsideRow` changes only by extracting its "resolve the item once the batch's rows are terminal" tail. A rate change moves no money: no `transaction` row, no `new_count` increment, no `syncClosingBalance`. No loan name-matching or invented account ids; no Undo, no inbox redesign (epic decision 2026-11-22).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Rate change proposed | row on a `home_loan` with terms; answer `kind:"rate_change"`, `ratePercent:"5.99"`, `effectiveFrom` | stored with its `kind`; the card reads "rate change to 5.99% from 1 Nov 2026" | malformed rate or day → that proposal skipped, row untouched |
| Non-loan account | batch's account is a `transaction` | never offered; a `rate_change` answer is skipped | nothing stored |
| Confirm | day ≥ `startOn`, none that day | one `loan_rate_change` + `create` audit; row `committed` + update audit; item resolves when no rows stay open; `new_count` unchanged; the schedule answers the new rate | — |
| Same day · before start · terms gone | existing change; `effectiveFrom` < `startOn`; terms deleted | refused, nothing written | `Conflict` · `Validation` · `Validation` |
| Legacy proposal | JSON without `kind` | treated as `transaction`; confirms as today | — |
| Pending line | loan with an open `rate_change` | `pendingRateChangeProposals: 1`; Loan detail links to Needs review | `0` → no line |
| Demo mode | confirm POST | 409 | `writable()` |

</frozen-after-approval>

## Code Map

Paths are under `packages/app/src/` unless they start otherwise.

- `imports/row-interpret-request.ts` — `rowInterpretProposalSchema` stays one flat object (adapters `safeParse` it into a JSON-schema response format; `anyOf` is worse for small local models): add optional `kind`, `ratePercent` (reuse `ratePercentInput`, `loans/loan-terms.ts:18`), `effectiveFrom` (`dayInput`), plus a `superRefine` requiring each kind's fields. `buildRowInterpretRequest` takes `loanTarget?: boolean` and only then adds the rate-change option to its system prompt and guidelines.
- `packages/app/src/imports/set-aside.ts` — `interpretSetAsideRows` (:449): read terms in its first read, pass `loanTarget`, store `kind` in the JSON (:590-596), skip `rate_change` unless the account is a loan with terms. `confirmSetAsideProposal` (:641): branch on `kind`; the rate-change branch nests `addLoanRateChange(ctx, {accountId: <batch's account>, effectiveFrom, rate})`, the row's `committed` update + audit, and the item resolution in one transaction. Lift `fixSetAsideRow`'s tail (:311-319) into a helper both call.
- Reuse untouched: `addLoanRateChange` (`packages/app/src/loans/loan-rate-change.ts:31` — visibility, `home_loan`, terms, `startOn`, same-day guards and its own audit row).
- `packages/app/src/ports/unit-of-work.ts` — `ImportRowRepo` gains `listPendingProposalsForAccount(viewer, accountId)`: that account's batches' rows, status `set_aside`, non-null `proposal`, viewer-visible. Implement in `packages/db/src/repositories/import-repos.ts` (join `import_batch` as `find` does, :230) and `packages/app/src/testing/memory-uow.ts`.
- `packages/app/src/system/review-view.ts` — `ReviewSetAsideRowProposal` (:67) becomes the two-kind shape; `setAsideRows` (:576) carries `kind` and the rate fields.
- `packages/app/src/loans/loan-schedule.ts` — `LoanSchedule` (:113) gains `pendingRateChangeProposals: number`, counting parsed `rate_change` proposals, on both the terms-absent and full returns; `apps/server/src/http/app.ts` emits it in the loan-schedule serializer (:821) — `POST /api/review/:id/confirm-proposal` (:1206) still answers 204.
- `apps/web/src/api.ts` — `LoanScheduleResult` (:1006) gains the field; `ReviewSetAsideRow` (:364) follows the server type.
- `apps/web/src/components/review/SetAsideCard.tsx` — `SetAsideRow`'s proposal box (:55-101) renders "AI proposal: rate change to 5.99% from 1 Nov 2026" with the same Confirm; the Edit prefill stays transaction-only.
- `apps/web/src/pages/LoanSection.tsx` — pending line under the header (:164), styled like the warning line in `components/BudgetCard.tsx:283-295` with `Link to="/review"`; only when the count > 0.
- Tests to mirror: `set-aside.test.ts` (`createMockProvider` :1175, confirm :1452-1512), `review-view.test.ts` :588, `loans.test.ts` :222, `apps/server/src/http/app.test.ts` :4259-4458, `ReviewPage.test.tsx` :296, `LoanSection.test.tsx` :119, `e2e/categorise.spec.ts` :96-160 (fixture write, provider setup and teardown), `e2e/import.spec.ts` :79-93.
- Do not change: `discardSetAsideRow`, the review routes and `route-manifest.ts`, `tools/mock-llm/src/server.ts`, the seed world.

## Tasks & Acceptance

**Execution:**
- [x] `packages/app/src/imports/row-interpret-request.ts` (+ tests) — `kind`-aware schema, per-kind refine, `loanTarget` prompt switch, version bump.
- [x] `ports/unit-of-work.ts` + `db/src/repositories/import-repos.ts` + `app/src/testing/memory-uow.ts` — `listPendingProposalsForAccount` + tests (viewer scoping; committed, discarded and proposal-free rows excluded).
- [x] `packages/app/src/imports/set-aside.ts` + `set-aside.test.ts` — store `kind`, gate `rate_change`, branch confirm, lift the resolve tail; tests per the matrix incl. rollback on `Conflict`, `new_count` untouched, audit rows, legacy confirm.
- [x] `packages/app/src/system/review-view.ts` (+ test) — expose `kind` and rate fields on the card.
- [x] `packages/app/src/loans/loan-schedule.ts` (+ test) — `pendingRateChangeProposals` on both branches.
- [x] `apps/server/src/http/app.ts` + `app.test.ts` — serializer field; confirm → 204 + `loan_rate_change` + audit + new `currentRate` + count 0; demo 409.
- [x] `apps/web/src/api.ts` + `SetAsideCard.tsx` + `ReviewPage.test.tsx` — render and confirm a rate-change proposal, no Edit prefill.
- [x] `apps/web/src/pages/LoanSection.tsx` (+ test) — pending line with count linking to `/review`, absent at 0.
- [x] `e2e/loan-rate-change-proposal.spec.ts` (new) — unreadable rate line imported into a loan account → Needs review → Ask Pangolin (fixture per `categorise.spec.ts:96-121`) → card shows 5.99% → Loan detail shows the pending line → Confirm → detail answers 5.99%, schedule redrawn, line gone; teardown removes fixture and provider.

**Acceptance Criteria:**
- Given a set-aside row on a loan with terms, when the provider answers a `rate_change` and it is confirmed, then one `loan_rate_change` with one `create` audit exists, the row is `committed`, no review item stays open, and the loan-schedule GET answers the new rate with a redrawn schedule (ticket verify).
- Given an open rate-change proposal, Loan detail shows a pending line to Needs review; after confirming, it is gone and the new rate shows.
- Given a proposal without `kind`, confirming still commits a transaction exactly as today; a rate-change confirm never changes `new_count`.
- Given a non-loan account, the prompt never offers a rate change and such an answer is never stored.
- Given a refusal (same day, before `startOn`, missing terms), nothing is written and the card says why; in demo mode the POST is 409.

## Design Notes

The target stays implicit: the model returns a rate and a day, never an account, and the server decides whether that is even a loan — so `loanTarget` is a boolean in the prompt and AD-6's minimum-data rule holds for a cloud provider. Per-kind `superRefine` keeps proposals stored without `kind` parsing as transactions, so nothing migrates and the shipped M2 flow is unchanged.

## Review Triage Log

_Ran 2026-11-28, lens `quick` (single pinned lens), diff `/tmp/146-diff-review.patch` (25 files, +1,722/−92) against `c650d5c`._

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 1 | `listPendingProposalsForAccount` keeps counting proposals on an **undone** batch, so Loan detail's pending line sticks forever (`db/src/repositories/import-repos.ts:244`, mirrored in `app/src/testing/memory-uow.ts`) | **medium** → patch | Verified reachable: `undoImportBatch` (`imports/undo-batch.ts:72-75`) resolves the `import.set_aside` item and never touches the row statuses, and `undo-batch.test.ts:141-143` proves the path (open set-aside item 1 → 0 on undo); a batch with set-aside rows is still created `status: "committed"` (`imports/import-statement.ts:572`), so undo's guards accept it. Confirm/discard/fix all sit behind `openItem`, so once undone nothing can clear the line: Loan detail reads "A rate change from AI waits in Needs review" and links to a card that no longer exists. Contradicts frozen Q2-A ("counts only **open** … proposals"). Both doubles already use the fix idiom — `isNull(importBatch.undoneAt)` at `import-repos.ts:108,166` and `undoneAt === null` at `memory-uow.ts:501,542` — the new query just omitted it. |
| 2 | The route test's audit assertion cannot fail (`apps/server/src/http/app.test.ts:4415-4422`) | **low** → patch | Verified: `SELECT action FROM audit_log WHERE entity='loan_rate_change' AND account_id=?` via `.pluck().get()` returns the first row, and the test seeds one at `:4348` (`addLoanRateChange(sys, { effectiveFrom: "2026-01-15", rate: "6" })`), so it reads `"create"` even if the confirm audited nothing. Kept because the fix is a direct correction to the assertion (count the rows), and the AC's "one `create` audit" is otherwise only evidenced in the memory-layer test (`set-aside.test.ts:1806-1808`). |
| 3 | Flat schema leaves the response items with no `required` fields while `OpenAiAdapter` defaults `strict: true` (`imports/row-interpret-request.ts`, `packages/llm/src/openai.ts:56`) | **false** as this change's defect | Checked the emitted schema by dumping `z.toJSONSchema(rowInterpretOutputSchema)`: the items carry no `required` array, and `strictJsonSchema` is never opted out (`apps/server/src/llm/create-provider.ts:18`). But the same dump shows `index`, `rowId`, `confidence` and `explanation` were already outside `required` at `c650d5c`, so a strict endpoint treated this contract as non-compliant before story 14.6 too — the change did not create the outcome. Unconstrained answers were also already refused by the parse gate (`set-aside.ts:606` `safeParse` → skip, row untouched), which is exactly what the matrix prescribes. The pre-existing strict-mode exposure is recorded to deferred work; the flat shape itself is the frozen design. |
| 4 | The "refuses with Conflict and writes nothing" test never exercises a rollback (`app/src/imports/set-aside.test.ts:1844`) | **low** → rejected | The ordering claim is true — `addLoanRateChange`'s same-day guard throws before `insertRateChange` (`loans/loan-rate-change.ts:49-57`), so the assertions hold trivially. But the matrix row asks only "refused, nothing written", which the test does verify, and the unit's atomicity rests on transaction machinery that has its own coverage (`write.test.ts:98-110`, `ledger.test.ts:236` "rolls back when the audit fails"). Closing the gap needs a fault-injection fixture — more new machinery than a direct correction, for a case users never meet. |
| 5 | `confirmSetAsideProposalItem`'s doc still says "commits it to the ledger" (`app/src/system/review-actions.ts:380`) | **low** → patch | Verified verbatim; the `rate_change` branch deliberately writes no ledger row, and the sibling doc on `confirmSetAsideProposal` was updated. Direct one-line correction. |


## Verification

**Commands:**
- `pnpm build && pnpm typecheck && pnpm lint` -- exit 0, no new findings on touched files.
- `pnpm vitest run packages/app packages/domain packages/shared packages/db tools/seed` -- green including the new cases; seed goldens unchanged.
- `pnpm vitest run apps/server` (new route cases; privacy suite unchanged) and `pnpm vitest run apps/web`.
- Host e2e per `_bmad-output/initiative-pangolin-money-v1/plan-dw-e2e-categorise-teardown.md` (fresh `/tmp/pangolin-e2e` + `e2e/.state`, `chmod 0700 /tmp/pangolin`, mock-llm on 4111) -- green including the new spec; 0 `mock-live-%` provider rows left.

Executed 2026-11-28 (evidence logs `/tmp/e2e-rate-run.log`, `/tmp/pangolin-e2e-server.log`): `pnpm build`, `pnpm typecheck` and `pnpm lint` exit 0 (`check-boundaries` ok; the 424 repo-wide biome warnings are all pre-existing `noExplicitAny`-class findings in `*-seed.test.ts` etc., none added on touched files). `pnpm vitest run packages/app packages/domain packages/shared packages/db tools/seed` green — 135 files, 1656 tests, seed goldens unchanged; `pnpm vitest run apps/server` green — 698 passed, 1 expected fail, 1 skipped (privacy suite unchanged); `pnpm vitest run apps/web` green — 579 tests. Host flow on a fresh `PANGOLIN_DATA_DIR=/tmp/pangolin-e2e` with the built server and host `mock-llm` on 4111 (the recorded equivalent of the compose stack): full sequence auth → chromium → reports → accounts → axe green — 137 passed, 3 skipped (the same CI-flag-gated items as the precedent run), 0 failed, including the new `loan-rate-change-proposal.spec.ts`. Leftovers on the run's DB: `llm_provider` rows with `model like 'mock-live-%'` = 0; `llm_purpose_assignment` holds only `pdf_extract` (pdf-import's own row); no `mock-live-*` fixture files remain in `tools/mock-llm/fixtures/openai/`. The e2e loan itself proves the journey's writes: 2 `loan_rate_change` rows (the 6% start plus the confirmed 5.99%), 0 transactions on the loan account, 1 committed import batch.

Re-executed 2026-11-28 after the review patches (logs `/tmp/v-*.log`): `pnpm build && pnpm typecheck && pnpm lint` exit 0 (`check-boundaries` ok; 423 warnings, one fewer than the first run and nothing new on touched files). `pnpm vitest run packages/app packages/domain packages/shared packages/db tools/seed` green — 135 files, **1,657** tests (the new undone-batch case included); `pnpm vitest run apps/server` green — 698 passed, 1 expected fail, 1 skipped; `pnpm vitest run apps/web` green — 579 tests. Fresh host stack (fresh `/tmp/pangolin-e2e` and `e2e/.state`, `chmod 0700 /tmp/pangolin`, host `mock-llm` on 4111 — this machine has no container runtime, so the recorded host flow stands in for the compose stack): 137 passed, 3 skipped, 0 failed, with `loan-rate-change-proposal.spec.ts:203` green. Leftovers: 0 `llm_provider` rows matching `mock-live-%`, `llm_purpose_assignment` holds only `pdf_extract`, 0 stray fixture files, and the journey's loan still answers 2 `loan_rate_change` rows with 0 transactions.
