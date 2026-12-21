---
title: 'Refactor sweep: planner domain, API, and UI'
type: 'refactor'
ticket: '10'
created: '2026-12-21'
status: 'built'
baseline_revision: '9015eed3f7fe7f94b19a01996d9f493f1c660313'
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

**Problem:** The epic's records left three deferred findings — `e2e/axe.spec.ts` `alexSession` trusts a stale `.state/first-session.json` (ledger, from 15.5); the deposit-goal match was surfaced as an intent gap and never documented (15.1 finding 10); `home-buying-seed.test.ts` carries four copies of the same request plumbing (15.9 finding 1) — plus six entries' accumulated stale temporal comments, twin loops, and copy-pasted web idioms in the planner's domain, API, and UI.

**Approach:** Resolve the three deferred findings (validate the stored e2e session before trusting it; document + record the deposit-goal rule; hoist one `api()` helper in the seed test), then a pure-cleanup pass: stale comments corrected to shipped behavior, identical logic deduplicated, e2e spec helpers extracted. Zero behavior or visual change — every pin stays byte-identical.

## Boundaries & Constraints

**Always:**
- Behavior-preserving only: if a test needs an assertion edited to pass, that is a regression to fix, not a pin to update. Server unit/seed suites (`apps/server`, `packages/app`, `packages/domain`) must pass with zero assertion/pin/test-title edits.
- Comment fixes state shipped behavior verified in code (rent wired since 15.6; scenario cards and chip overrides stored since 15.7/HB-9).
- The e2e session fix only *adds validation*: a fresh sign-in writes the session file exactly as today (password + TOTP + minute-boundary wait); on probe failure delete the file and re-run sign-in.
- Schema extraction keeps accept/reject identical field-for-field, strictness included.
- Ledger updates in `deferred-work.md`: mark the 15.5 `axe.spec` entry done (fixed in this sweep); append one entry recording the deposit-goal heuristic as accepted (rule: first shared goal matching `/deposit/i` by `(priority, createdAt)`; completed goals still match; goal-picker stays a product decision).

**Never:** no behavior/visual change — no goal-picker, no heuristic change, no AssumptionChips unification (intentional 6px/7px dot and width deltas), no `centsText`→`centsToText` swap, no `InferResponseType` rework of api.ts planner types, no cross-page date-formatter lib. Untouched: the local `Decimal.clone` convention (documented house idiom), `app.ts` planner route block (house style), `route-manifest.ts` registrations and 15.9 comments, privacy harness/scenarios, the other epics' seed tests (a shared `fakeGateway`/`addLogins` harness across 11 files is other epics' work), HomeBuyingPage's 13 module-level sub-components (epic records demand no extraction), `scenarioSeq`. No reordering or renaming in `home-buying-seed.test.ts` describes/its (titles pinned; order coupling at :782-786).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Stale session | stored `first-session.json`, server restarted (token gone) | probe `GET /api/accounts` → 401: file deleted, full re-sign-in runs, audits hit the signed-in app | probe failure treated as anonymous, never trusted |
| Fresh stack | no session file | unchanged: sign in, write file (demo-mode anon detection still returns `undefined` for axe) | — |
| Hoisted `api()` | the 4 existing call shapes (compute POST with/without body, unauthenticated POST, save POST, list GET) | byte-identical headers/body as today; all 26 tests pass unedited | returns `{status, body}`; `.json().catch(() => null)` kept |
| Schema equivalence | every save body accepted before; every out-of-bounds body (termYears 0/51, chip >100, unknown key) rejected before | identical accept/reject after composing both schemas from the shared shape | 400 Validation unchanged |
| Shared `useDebounced` | both consumers (home-buying compute, loan what-if) | same debounce timing semantics; both page-test suites green | — |

</frozen-after-approval>

## Code Map

- `e2e/helpers/account.ts` — `alexSession` :93-125 trusts `firstSessionFile` (:29) unvalidated (:94-96). Add: before returning, load it into a context, `GET /api/accounts`; non-200 → delete + fall through to sign-in. Consumers (routing/cash-flow/goals/net-worth/etc.) inherit the fix.
- `e2e/axe.spec.ts:23-67` — local copy; :27-37 already probes `GET /api/accounts` only when the file is absent. Delete the local trust branch, ride the shared helper, keep demo-mode `undefined` return.
- `apps/server/src/http/home-buying-seed.test.ts` — `hit` :1040-1056 is a strict superset (method, path, body?, user?) of `ask` :157-168, `savePlan` :789-800, `listPlans` :802-807, and the inline anonymous POST :549-555 (no cookie — needs `user` optional). Hoist `hit` module-scope as `api(method, path, {body?, user?})`; other three become one-line wrappers; byte-compare sites (:664,668,876,929,951) must see identical headers.
- `packages/app/src/planning/home-buying.ts` — fold twin anchor loops `monthlyTakeHomeCents` :330-344 / `annualGrossIncomeCents` :348-362 (differ only net-vs-gross and ÷12 half-even, keep the latter take-home-only); hoist the byte-identical 5-chip pass-through :762-766 ≡ :838-842; fix stale :124 "(no shared rent exists yet)"; add comment at deposit match :503-508 documenting the accepted rule (repo orders `(priority, createdAt)` — `packages/db/src/repositories/goal.ts:135`; `listShared` includes completed).
- `packages/app/src/planning/home-plans.ts:89-105` + `home-buying.ts:104-129` — `savedInputsInput` re-declares 11 fields verbatim (bounds `termYears 1–50`, `livingExpensesMonthlyCents 0–10_000_000`, four `boundedPercent` chips). Extract a shared typed-inputs zod shape from `home-buying.ts`; compose both; unique fields (`calculatorAmountCents`, `properties`, `selectedScenarioName`) stay put.
- `packages/domain/src/planner/serviceability.ts:53,105,165-166` + `borrowing-power.ts:5` — stale "until entry 6"/"this entry"/"later entries" comments; rent is wired (`home-buying.ts:754,832`). Correct to shipped behavior, drop temporal phrasing. `:94,205` variability "inert" comments verified still true — reword only "this entry".
- `apps/server/src/privacy/route-manifest.ts:368` — sample body comment "five assumption-chip overrides (each at its default here)": `livingExpensesMonthlyCents: 1_400_000` (:386) *is* an override. One-word tweak.
- `apps/web/src/lib/rate-pills.ts` (new) — canonical rate regex + `PILL`/`PILL_ON` class strings; consumers: `HomeBuyingPage.tsx:44` `RATE_RE`, `:215-217` classes; `routes/search.ts:202` `PILL_RATE` (character-identical, comment admits "verbatim"); `HomeBuyingGlimpseCard.tsx:15-17`. JSX loops stay in place; constants only.
- `apps/web/src/pages/HomeBuyingPage.tsx` — stale comments :6-7, :961-963 ("nothing is stored"), :965 ("never stored") vs shipped HB-9 storage (:1222-1236 restore); inline term check :71 → call `isTermText` :125-126; `decimalWithin(0,100)` :827-830 → use the local `isRateText` semantics via shared `decimalWithin`.
- `apps/web/src/hooks/useDebounced.ts` (new) — extract the identical copy-paste at `useHomeBuying.ts:11-18` ≡ `useLoanWhatIf.ts:10-17`; both import.
- `apps/web/src/api.ts` — narrow `export` on planner view types with no consumer outside api.ts (verify by grep before each removal): `HomeBuyingHero` :2284, `HomeBuyingLivingCostSource` :2294, `HomeBuyingCalculator` :2331, `StressRow` :2357, `HomePlanHeadline` :2491.
- `e2e/home-buying.spec.ts` — extract `openPlanner(page)` (sign-in + goto + wait `hero-borrow`, 8×); `scenarioBody(opening, overrides)` (4×: :192-200, :229-233, :289-301, :372-383); add a raw-response option to `plan()` :47-54 to absorb bypasses :126-131, :142-145; reword stale "(finding 3)" :362.
- `_bmad-output/initiative-pangolin-money-v1/deferred-work.md` — ledger updates per Always.

## Tasks & Acceptance

**Execution:**
- [x] `e2e/helpers/account.ts` + `e2e/axe.spec.ts` — session validation + shared-helper adoption — resolves the 15.5 deferred ledger finding.
- [x] `apps/server/src/http/home-buying-seed.test.ts` — hoist `api()`, wrapper shims, absorb inline anonymous POST — resolves 15.9 finding 1.
- [x] `packages/app/src/planning/home-buying.ts` — twin-loop fold, chip-overrides const, stale :124, deposit-goal comment — resolves 15.1 finding 10 as recorded.
- [x] `packages/app/src/planning/home-plans.ts` — compose `savedInputsInput` from the shared shape — kills the 11-field drift risk.
- [x] `packages/domain/src/planner/serviceability.ts` + `borrowing-power.ts` + `apps/server/src/privacy/route-manifest.ts` — comment corrections only.
- [x] `apps/web/src/lib/rate-pills.ts` + `HomeBuyingPage.tsx` + `routes/search.ts` + `HomeBuyingGlimpseCard.tsx` — shared regex/classes + stale comments + `isTermText`/`decimalWithin` reuse.
- [x] `apps/web/src/hooks/useDebounced.ts` (new) + `useHomeBuying.ts` + `useLoanWhatIf.ts` — hook extraction.
- [x] `apps/web/src/api.ts` — narrow unused planner exports (grep-verified).
- [x] `e2e/home-buying.spec.ts` — `openPlanner`, `scenarioBody`, `plan()` raw variant, stale comment.
- [x] Unit-test the matrix's schema-equivalence and `api()` shapes inside the touched suites (existing pins prove most rows; add nothing to server pins).
- [x] `deferred-work.md` — mark 15.5 entry done; record the deposit-goal acceptance.

**Acceptance Criteria:**
- Given the sweep diff, when `pnpm lint`, `pnpm typecheck`, and the unit suites run, then all pass with zero assertion/pin edits in `apps/server`, `packages/app`, `packages/domain`.
- Given a stale session file against a restarted server, when the axe e2e routes run, then audits hit the signed-in app, never the sign-in page.
- Given every previously valid/invalid planner save body, when posted after schema composition, then accept/reject is unchanged.
- Given the three deferred findings, then each is resolved in code or recorded (code comment + ledger entry), visible in this ticket's diff.
- Given the diff, then no route handler, privacy scenario/harness, Decimal clone, or rendered class string changed.

## Implementation Notes

- All Code Map items landed as planned (18 files + new `hooks/useDebounced.ts`); the hoisted
  helper is `api(method, path, {body?, user?})` with `ask`/`savePlan`/`listPlans` as wrappers
  and `user: null` meaning "no cookie".
- The `HomeBuyingPage.test.tsx` waitFor edit is NOT part of this sweep's diff — the human
  landed it separately as commit `b2cf4d7` ("test(web): await the reopened plan's recomputed
  figure in the compare tile"). Keep it.
- Side effect noted: `homeBuyingInput` builds from the spread shape, so zod error lists for
  multi-field-invalid bodies follow the new declaration order; no test pins error ordering and
  accept/reject is unchanged (equivalence suite green).
- Verified at this tree: `pnpm lint` exit 0 (668 baseline warnings) · `pnpm typecheck` clean ·
  `pnpm vitest run apps/server` 764 pass +1 expected-fail +1 skipped (baseline 763, +1 is the
  `api()` contract test; zero existing pins touched) · `packages/app`+`packages/domain` 1324 ·
  `apps/web` 676 · full Playwright chain auth→chromium→reports→accounts→axe **159 pass, 2 skip**
  (Docker-free: local `node dist/main.js` + `tools/mock-llm` on 4111 + CLI commands over
  `PANGOLIN_ADMIN_SOCKET` on a 0700 path).
- Stale-session matrix row proven deterministically: `DELETE FROM auth_session`, restart server
  on the same data dir, `playwright test axe.spec.ts --no-deps` → 53/53 green and
  `.state/first-session.json` rewritten (validation caught the dead token and re-signed in).

## Plan Change Log

## Review Triage Log

| # | Finding | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | Diff under review carried the `HomeBuyingPage.test.tsx` waitFor hunk (human commit `b2cf4d7`), contaminating the sweep diff and making the patch inapplicable to HEAD | low — fixed in staging | Real: the patch was built at `9015eed…` while the tree sits at `b2cf4d7`. Corrected by rewriting `{diff_file}` as `git diff HEAD -- . ':!.serena'` — 19 files (18 modified + new `useDebounced.ts`), test.tsx hunk gone. No code change needed. |
| 2 | `openPlanner` adds a `heroBorrow` visibility wait to the stress-card test, which at baseline went straight to the `stress-card` check | false | Checked `HomeBuyingPage.tsx`: `hero-borrow` renders when `plan.status === "ok" && hero !== null` (:1355), `stress-card` when `plan?.stress !== undefined` (:1502) — both read the same `plan` commit, so the added wait resolves in the same render as the existing stress-card wait and cannot fail where the original passed. No pin weakened; full e2e chain green (159 pass). |

## Design Notes

- **Session fix at the shared helper:** the axe copy and `helpers/account.ts` carry the same trust bug; validating once fixes all consumers. Probe is `/api/accounts` (auth-gated, already the file's own probe choice).
- **Deposit goal = record, not build:** closing the 15.1 gap by building a picker is a feature (violates cleanup-only); documenting the real rule (priority-ordered, completed included) + ledger acceptance matches the knownGaps precedent in the ledger.

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- expected: clean.
- `pnpm vitest run apps/server` -- expected: green unedited (763 pass +1 expected-fail +1 skipped at baseline), incl. privacy suite byte-identity.
- `pnpm vitest run packages/app packages/domain` -- expected: green; seed-pin values byte-identical.
- `pnpm vitest run apps/web` -- expected: green incl. HomeBuyingPage/glimpse/search route tests.
- `pnpm exec playwright test axe.spec.ts home-buying.spec.ts` (seeded stack) -- expected: green; with a stale `.state/first-session.json` + restarted server, axe audits still target signed-in routes.
