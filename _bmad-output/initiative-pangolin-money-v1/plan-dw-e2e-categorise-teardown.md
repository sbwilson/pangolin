---
title: 'DW-3: e2e/categorise.spec.ts tears down its provider row and categorise assignment'
type: 'bugfix'
ticket: ''
created: '2026-11-26'
status: 'built'
baseline_revision: '284ca9db63a41704b30ac67818d61663eb259ccf'
route: 'oneshot'
route_source: 'auto'
risk: 'low'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** `e2e/categorise.spec.ts` creates a mock provider and PUT-assigns it to the `categorise` purpose (`setupProvider`, lines 123–154), but its `afterAll` (line 184) only removes the replay fixture file — the provider row and the assignment stay in the e2e database (deferred-work ledger DW-3). The cross-project flake risk that deferred this is gone: `axe.spec.ts:80` `ensureLlmProvider` tolerates an empty provider list and creates its own row, and every later spec arranges its own provider.

**Approach:** In `afterAll`, after the existing fixture removal, sign in fresh in a new browser context (provider writes sit behind `requireRecentAuth`, 5-minute window from session start; the test's context is closed by then) and run the teardown over the API: `PUT /api/llm/purposes/categorise` with `{ providerId: null }` to clear the assignment, then `DELETE /api/llm/providers/<id>` for the created provider (the delete route cascades assignments; the explicit PUT proves the documented unassign path).

## Boundaries & Constraints

**Always:** Keep the existing `rmSync(fixturePath, { force: true })`. Teardown is scoped to the row this spec created (its id, captured from the create response). Both writes expect status 200.

**Never:** No changes outside `e2e/categorise.spec.ts`. Do not touch other specs' providers or assignments (pdf-import's row is expected to remain for axe). Do not edit the deferred-work ledger — the orchestrator records resolution.

</intent-contract>

## Implementation Notes

Oneshot because the change is confined to one file, ~45 lines (`setupProvider` returns the id; module-level `createdProviderId`; rewritten async `afterAll`).

- `setupProvider(page)` (line 123) currently returns `void`; return `created.id` and store it in a module-level `let createdProviderId: string | undefined`.
- `afterAll` becomes `async ({ browser })`: first `rmSync` as today; if `createdProviderId === undefined` (setup never ran) return; else new context + page, `signInWithPassword(page, loadAccount())` — the fresh-sign-in idiom from `axe.spec.ts` `ensureLlmProvider` (lines 80–115), needed because `requireRecentAuth` measures from session start and the test's own context is gone — then the PUT unassign and the DELETE via `page.evaluate` fetches, `expect(...).toBe(200)` each, close the context in `finally`.
- Order PUT→DELETE: `assignLlmPurpose` with `providerId: null` (llm-provider-use-cases.ts:333) and `deleteLlmProvider` (:289, cascades assignments) both accept the state after the other; PUT first matches the ledger's wording.

## Verification

Executed 2026-11-26 (evidence logs `/tmp/dw-*.log`): `pnpm build` and `pnpm typecheck` exit 0. `pnpm lint` fails identically at the baseline and with this change (1 error = a biome format diagnostic on the orchestrator-owned `.bmad-loop/decisions-initiative-pangolin-money-v1.json`; 302 warnings + 7 infos all in pre-existing `apps/server/src/http/*-seed.test.ts` files); `biome check e2e/categorise.spec.ts` is clean and `check-boundaries` passes. Host flow per below (mock-llm on 4111, fresh `/tmp/pangolin-e2e`): the first run failed on `cli.js seed` — the server refused `/tmp/pangolin` because the admin socket home must be mode 0700 (its log said so); after `chmod 0700` and a fresh stack, the full sequence auth → chromium → reports → accounts → axe ran green: 133 passed, 3 skipped (backup line, recovery-bundle warning, and one budgets-and-bills item, all gated on CI-only `E2E_*` flags), 0 failed. Leftovers: `llm_provider` rows with `model like 'mock-live-%'` = 0; `llm_purpose_assignment` holds only `pdf_extract` (pdf-import's own row `Mock PDF …`, which axe reused); no `mock-live-*` fixture files remain in `tools/mock-llm/fixtures/openai/`.

This machine has no container runtime; per README “End-to-end tests” and the recorded precedent (`docs/release-v0.2.6.md` pre-flight item 4), the host flow is the equivalent of the compose stack here: built server on a fresh `PANGOLIN_DATA_DIR`, host `mock-llm` on 4111, same project sequence auth → chromium → reports → accounts → axe.

Re-executed 2026-11-26 after the review patches (evidence logs `/tmp/dw3-*3.log`): `pnpm build`, `pnpm typecheck`, `biome check e2e/categorise.spec.ts` exit 0; full host e2e sequence green — 133 passed, 3 skipped (same CI-flag-gated items), 0 failed; leftover checks as below (0 `mock-live-%` rows, no `categorise` assignment, 0 stray fixtures). (First re-run aborted on a stale stack squatting :3000/:4111; ports freed, re-ran clean.)

**Commands (repo root, absolute paths because Playwright runs with cwd `e2e/`):**
- `pnpm build && pnpm typecheck && pnpm lint` -- expected: exit 0
- `rm -rf /tmp/pangolin-e2e /tmp/pangolin/admin.sock e2e/.state` then start the stack: `PANGOLIN_DATA_DIR=/tmp/pangolin-e2e PANGOLIN_ADMIN_SOCKET=/tmp/pangolin/admin.sock PANGOLIN_AUTH_RATE_LIMIT=100 PANGOLIN_ENABLE_SEED=true node apps/server/dist/main.js &` and `node tools/mock-llm/src/cli.ts --port 4111 &`; wait for `curl -fsS http://localhost:3000/api/system/health`
- `PANGOLIN_DATA_DIR=/tmp/pangolin-e2e PANGOLIN_ADMIN_SOCKET=/tmp/pangolin/admin.sock E2E_SEED_COMMAND="node $PWD/apps/server/dist/cli.js seed" E2E_CATEGORISE_COMMAND="node $PWD/apps/server/dist/cli.js categorise" E2E_LLM_BASE_URL="http://127.0.0.1:4111" pnpm e2e` -- expected: full sequence green, categorise spec included
- Leftover check on the run's DB (file name under `/tmp/pangolin-e2e`, expect `pangolin.sqlite`): `sqlite3 /tmp/pangolin-e2e/pangolin.sqlite "select count(*) from llm_provider where model like 'mock-live-%'; select * from llm_purpose_assignment where purpose='categorise';"` -- expected: `0` and no rows (pdf_extract assignment may remain — it belongs to pdf-import)

## Review Triage Log

| # | Location | Finding | Verdict | Evidence |
|---|----------|---------|---------|----------|
| 1 | e2e/categorise.spec.ts `setupProvider` / `afterAll` early-return | Row leaks if the assign PUT fails: `createdProviderId` was only set after `setupProvider` fully returned, so a failed assign orphaned the already-created row and `afterAll` returned early | low | Verified: row is committed at the 201 check while the module id lands only after the assign expect; reachable only on an already-red run. Patched — id now captured immediately after the 201 check. |
| 2 | e2e/categorise.spec.ts `afterAll` unassign/delete block | Failed unassign PUT skipped the DELETE (`expect(unassigned).toBe(200)` threw before the delete fetch), leaking the row despite DELETE's own assignment cascade | low | Verified at `llm-provider-use-cases.ts:289-299` that DELETE cascades assignments, so it could have run standalone. Patched — both fetches now run before either assertion. |
| 3 | e2e/categorise.spec.ts teardown comment | Comment claimed "pdf-import/import arrange their own providers" but `import.spec.ts` makes no LLM calls | low | Verified: grep for `llm/providers`/`purposes`/`provider` in `e2e/import.spec.ts` returns zero matches. Patched — comment now credits only pdf-import. |

### 2026-12-10 — Review pass (quick lens from original session, resumed)

- verdicts: 5 findings — high 0, medium 0, low 0, false 5, maybe-false 0
- findings:
  - `[false]` `[reject]` Provider row leaks when the assign fails after the create (same location and claim as pass-1 row 1) — the claim held against the reviewed diff but not against the current tree: `created.id` is captured immediately after the 201 check inside `setupProvider` (fixed in `2ecfa77`), so the early-return in `afterAll` only triggers when no row was ever created.
  - `[false]` `[reject]` Fresh teardown sign-in and 200-asserts create a run-failing surface that cascades to the axe project — not a new failure class: every test in the accounts project already performs the same single-attempt `signInWithPassword` and any accounts failure already fails the suite and skips axe via `dependencies: ["accounts"]`; two full-sequence runs (2026-11-26, 2026-12-10) exercised the teardown sign-in green, and `2ecfa77` reordered the asserts so both writes run before either assertion.
  - `[false]` `[reject]` AfterAll comment asserts a provider-safety property `import.spec.ts` does not have (same location and claim as pass-1 row 3) — comment now reads "pdf-import arranges its own provider" (fixed in `2ecfa77`); verified in current source.
  - `[false]` `[reject]` Teardown context is outside the CSP guard the repo prescribes — the unwatched manual sign-in context is pre-existing precedent (`axe.spec.ts` `ensureLlmProvider`, `helpers/account.ts` `alexSession`); the teardown drives the same sign-in flow every suite test executes under the CSP guard, so no unmonitored page or endpoint surface is added; the reviewer concedes the fixture is structurally unreachable from a worker-scoped hook.
  - `[false]` `[reject]` Plan's `pnpm lint` command line expects exit 0 while the verification record says lint fails — fix would be an edit to this build's plan (rejected per triage rule); the executed-verification notes in the same section already record the pre-existing failure precisely, and this pass re-confirms lint findings are identical at baseline and unchanged by the diff.

## Auto Run Result

Summary: `e2e/categorise.spec.ts` now tears down its run completely — `afterAll` keeps the fixture removal, then signs in fresh in a throwaway context and clears the `categorise` assignment (`PUT /api/llm/purposes/categorise`, `providerId: null`) and deletes the provider row (`DELETE /api/llm/providers/<id>`), resolving deferred-work entry DW-3 without touching any other spec's provider state. The provider id is captured as soon as the row exists, and both writes run before their assertions, so a partial setup still gets cleaned up.

Files changed:
- `../../e2e/categorise.spec.ts` — teardown: id capture at create, `createdProviderId`, async `afterAll` with fresh sign-in, unassign + delete, context close in `finally` (commits `b5a68e4` + review fix `2ecfa77`).
- `plan-dw-e2e-categorise-teardown.md` — this plan: verification records, both triage passes, this result.

Review findings breakdown: 0 patched by this session (the two verified defects from the reviewed diff were already fixed and logged by pass 1 in commit `2ecfa77` — id capture after the 201, assert-after-both-writes ordering); 0 deferred; 5 rejected — (1) partial-setup leak: not present in the current tree, fixed in `2ecfa77`; (2) teardown run-failing surface cascading to axe: same single-attempt sign-in every accounts test already performs, no new failure class, two green full runs; (3) comment overstating import.spec: comment corrected in `2ecfa77`; (4) CSP guard absent on teardown context: pre-existing precedent (`axe.spec.ts`, `helpers/account.ts`), no unmonitored surface added, fixture structurally worker-unreachable; (5) plan lint expectation vs record: fixing it edits this build's plan, rejected per rule.

Follow-up review recommendation: false — this pass patched nothing (counts by verdict: high 0, medium 0).

Verification performed (re-executed 2026-12-10 at HEAD `95d5690`, after the `2ecfa77` fix; original run 2026-11-26 at `b5a68e4` recorded above):
- `pnpm build`, `pnpm typecheck` exit 0; `biome check e2e/categorise.spec.ts` clean. `pnpm lint` fails identically to the pre-existing baseline state (1 biome format error in orchestrator-owned `.bmad-loop/decisions-initiative-pangolin-money-v1.json`; 302 warnings in seed test files), untouched by this diff.
- Host-flow full e2e sequence auth → chromium → reports → accounts → axe (no container runtime on this machine; README host flow, the recorded precedent): 153 passed, 3 skipped (CI-flag-gated items), 0 failed, exit 0; `categorise.spec.ts` and `pdf-import.spec.ts` green.
- Leftovers on the run's DB: `llm_provider` rows `model like 'mock-live-%'` = 0; `llm_purpose_assignment` = `pdf_extract` only (pdf-import's, expected); 0 stray `mock-live-*` fixture files in `tools/mock-llm/fixtures/openai/`.

Residual risks: the teardown sign-in is single-attempt like every other spec's — a transient failure there fails the project (accepted by design: strict teardown); deferred-work ledger DW-3 closure is orchestrator-owned and remains to be recorded by it; the repository working copy retains one untracked tool artifact, `.serena/memories/memory_maintenance.md` (generic serena boilerplate, not authored by this run, outside the reviewed diff).
