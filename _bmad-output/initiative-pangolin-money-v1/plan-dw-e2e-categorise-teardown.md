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
