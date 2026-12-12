---
title: 'Saved plans: store the headline, recompute the rest'
type: 'feature'
ticket: '7'
created: '2026-12-12'
status: 'built'
baseline_revision: '22207b78db584c3b5cc944f888071f11f32cff38'
route: 'full'
route_source: 'auto'
risk: 'high'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 1
context:
  - '_bmad-output/specs/spec-pangolin-money/home-buying.md'
  - '_bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-home-buying-phone.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** HB-9 — every planner figure is ephemeral (15.6 parked persistence "entry 8"). The couple cannot save "First look, Oct 2026" and return to see how far they've moved; nothing stores typed inputs, scenario choices, or the headline snapshot.

**Approach:** New shared `home_plan` table (no `person_id`, AD-28) with `POST/GET /api/planning/home-plans`: save stores typed inputs + choices, the scenarios array, and a headline snapshot (borrow, repayment, left to live on) recomputed server-side at save time via the existing `homeBuying()` use case — the one allowed stored exception (D4/AD-11). A "Saved plans" card (last on the page) lists rows and reopens one by replaying its saved inputs into the live compute, showing the saved headline beside today's recalculation; property inputs no longer shared drop out with "Some inputs are no longer shared"; saving is insert-only — a change creates a new plan.

## Decisions (agreed 2026-12-12)

- Drop-detection scope (human-chosen, lean option): "Some inputs are no longer shared" fires when a saved **property choice** (top-level or per-scenario) is no longer shared — the ids the plan actually stores. Other Pangolin-derived inputs (deposit pool/goal, card accounts, pay anchors) were never stored, so they silently recompute from whatever is shared today; no provenance ids and no `homeBuying` response change. The verify scenario flips a saved property's value account private — that path is covered end to end.

## Boundaries & Constraints

**Always:**
- `home_plan` is shared by both, carries no `person_id`, and lists identically for both partners (AD-28). Only typed values, choices, scenarios, and the headline triple are stored — never any other computed figure (D4, AD-11's closed list).
- Headline = `{borrowCents, repaymentMonthlyCents, leftForActualLifeMonthlyCents}` read off the hero the server computes during the save request (call `homeBuying(ctx, input)` with the saved body); the web never sends or computes snapshot figures.
- Writes go through `write()` + one `audit({entity:"home_plan", action:"create"})` per save; ULID via `ctx.newId<"HomePlan">()`; migration hand-adds `STRICT`, JSON columns carry `json_valid` CHECKs; `created_at`/`updated_at` via `formatInstant(ctx.clock.now())`.
- Reopen recomputes through the existing compute POST with the saved inputs — `homeBuying`'s response shape and every 15.1–15.6 byte pin stay untouched.
- The drop message is generic — never names a private item (mirrors 15.6's muted-card rule).
- Copy verbatim: card sub "Shared: either of you can reopen a plan and see it beside today's numbers.", button "Save plan", empty "No saved plans yet. Save this one to compare next time.", warning "Some inputs are no longer shared", placeholder "First look, Oct 2026", row meta "Saved {date} · borrow ~${borrow} at {rate}%".

**Never:** no delete, rename, or share-toggle of plans (no delete route, no UI affordance); no UPDATE of an existing plan row — save always inserts; no seed rows or seed event for `home_plan` (tests save via the API); no change to `homeBuying`'s request/response, `privacy.ts`, or `sharedScope()`; no client-side money math; no rate-variability calculation.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Save happy | named save, hero present | 201 `{plan}`; row stored (inputs, scenarios, headline = live hero); exactly one `home_plan create` audit; GET lists newest-first | No error |
| Empty planner | `status:"empty"` (hero null) | nothing stored | 400 Validation; UI disables "Save plan" while hero is absent |
| Bad body | blank/>80-char name, >3 scenarios, malformed/unknown keys | nothing stored | 400 Validation (zod `.strict()`) |
| Reopen, data unchanged | open a plan, everything still shared | today's recompute equals the saved headline's figures; saved triple shown beside today's | No error |
| Input account flipped private | saved plan's property value account set `isPrivate` after save | reopen recompute excludes that choice (figures match a request without it, muted card); page shows "Some inputs are no longer shared"; the stored row is byte-identical | No error |
| Choice vanished | saved property id deleted | feeds nothing (15.6 pin) and counts as dropped for the message | No error |
| Save a change | reopen, tweak rate, save new name | two rows; the old row byte-identical | No error |
| Partner parity | A saves; B lists + reopens | identical rows and byte-identical recompute (while inputs shared) | No error |
| Read-only demo | `writable()` guard | 409 like every persisted POST | 409 |

</frozen-after-approval>

## Code Map

- `packages/db/migrations/0037_home_plan.sql` (new) — `CREATE TABLE home_plan (id text PRIMARY KEY, name text NOT NULL, created_by text NOT NULL REFERENCES person(id), inputs_json text NOT NULL CHECK(json_valid(inputs_json)), scenarios_json text NOT NULL CHECK(json_valid(scenarios_json)), headline_json text NOT NULL CHECK(json_valid(headline_json)), created_at text NOT NULL, updated_at text NOT NULL, deleted_at text) STRICT;` — pattern 0031_forecast_assumption.sql; no index (2-person table). `deleted_at` per the data-model convention; no route uses it this entry.
- `packages/db/src/schema/home-plan.ts` (new) + export in `schema/index.ts` — drizzle mirror.
- `packages/app/src/ports/unit-of-work.ts` — `HomePlanRow`/`HomePlanRepo {insert, list}` beside `FyConfigRepo` (:2367-2388); add `homePlans` to `TxRepos` (ends :2439) and pick `{ list }` into `ReadRepos` (ends :2554).
- `packages/db/src/repositories/home-plan.ts` (new) — `createHomePlanRepo(orm, check)` per `fy-config.ts:13-45`; `list`: `isNull(deletedAt)`, `orderBy(desc(createdAt), desc(id))` (newest first).
- `packages/db/src/unit-of-work.ts` — register in `txRepos()` (~:304) and the `read:` pick (~:517).
- `packages/app/src/testing/memory-uow.ts` — `MemoryState.homePlans` + insert/list.
- `packages/app/src/planning/home-plans.ts` (new) — `homePlanSaveInput` zod (`.strict()`): `{name: trim+min1 max80, inputs: homeBuyingInput's typed fields (home-buying.ts:101-137) minus `scenarios`/`calculatorAmountCents`/`properties`, plus optional `selectedScenarioName`}`; `scenarios: homeBuyingScenarioInput` array (≤3); top-level `properties: propertyChoicesInput` stays a body sibling and **`saveHomePlan` folds it into the stored inputs JSON** (`inputsJson = {...parsed.inputs, properties: parsed.properties}`) — the row must be able to replay the exact plan that produced its headline (loopback #1). Compute input `{...inputs, scenarios, properties: parsed.properties}` → `homeBuying(ctx, …)` (exported :486) → `hero === null` → `AppError("Validation")`; `write()` + one audit; returns the view. `listHomePlans(ctx)` → views `{id, name, createdAt, annualRatePercent (from stored inputs), inputs (incl. `properties`), scenarios, headline}` — the list carries everything the client needs to reopen (no GET-by-id).
- `packages/app/src/index.ts` — export both use cases + view types (route imports like `homeBuying` at app.ts:108).
- `apps/server/src/http/app.ts` — in the planning block (near :675): `POST /api/planning/home-plans` per :610-614 idiom (`writable()`, `objectBody`, 201 `{plan}`) and `GET /api/planning/home-plans` → `{plans}`.
- `apps/server/src/privacy/route-manifest.ts` — `read()` entry for GET, `write()` entry for POST with a sample body that carries a typed `takeHomeFortnightlyCents` (guarantees a hero in the privacy world); gate `privacy.test.ts:552-554` then passes.
- `apps/web/src/api.ts` — `HomePlanView` mirror with `HomePlanInputs = Omit<HomeBuyingOverrides, "scenarios" | "properties" | "calculatorAmountCents"> & { selectedScenarioName?: string; properties?: readonly HomeBuyingPropertyChoice[] }` — the client mirror matches the server's strict `inputs` exactly (finding 6); `fetchHomePlans()` GET and `saveHomePlan(body)` POST via `sendJson` (:705).
- `apps/web/src/pages/HomeBuyingPage.tsx` — remove the :10-11 "later entry" comment; NEW Saved plans card last (after calculator-card :1634): h3 + sub-line; name input (placeholder "First look, Oct 2026") + primary "Save plan" (disabled while plan.hero null); rows per DESIGN.md Saved plan row (name card-title, meta body-sm muted, chevron button) or empty copy; `openedPlan` state — open replays saved `inputs`/`scenarios` into `fields`/`chipEdits`/`scenarios`: typed money echoed EXACTLY (`String(cents / 100)`, never `echoDollars` — that display formatter would round sub-dollar typed values off the wire, finding 1), the stored top-level `inputs.properties` merged into the selected card's choices (top-level rides the selected card like the rate/term, 15.6), the selected card restored by `selectedScenarioName` (else first); `openPlan` also cancels a pending scenario-removal Undo and closes an open chip editor (finding 8); drop effect covers the merged choice set, shows warning-line "Some inputs are no longer shared"; Saved-vs-Today stat tiles over the hero + muted "Close comparison" button [ASSUMPTION copy]; `saveNow` marks save-failed only when `saveHomePlan` itself fails — the list refetch gets its own catch (finding 2).
- Tests — `packages/db/src/migrate.test.ts` (:48-87 names array + 0037); `packages/app/src/planning/home-plans.test.ts` (new — matrix rows on memory fixtures incl. hero-null 400, audit row, newest-first; "first row untouched" pinned via `JSON.stringify` snapshots, never a live memory-uow reference — finding 4; round-trip asserts the stored `inputs.properties` come back); `apps/server/src/http/home-buying-seed.test.ts` (new describe: save→201+audit, reopen recompute pins **through the stored view** with `properties` read back from `view.inputs.properties`, a top-level-choice save body pinned faithful pre-flip — today's recompute equals the saved headline before the flip — then raw-SQL flip of Hawthorne's value account `isPrivate` → drop + row untouched + A/B parity, save-a-change two rows, old bytes stable); `HomeBuyingPage.test.tsx` (`mockServer()` :119 gains `fetchHomePlans`/`saveHomePlan`: empty copy, save adds row, reopen fills state + comparison tiles, exact-cent replay (a `705.50`-style value round-trips), dropped choice → message incl. a **top-level-only** choice (finding 5)); `e2e/home-buying.spec.ts` (save → row appears with matching `plan()`-derived figure; reopen shows saved beside today; count-relative assertions — and the baseline count is read only after the first `/api/planning/home-plans` response has landed, finding 3).

## Tasks & Acceptance

**Execution:**
- [x] `packages/db/migrations/0037_home_plan.sql` + `src/schema/home-plan.ts` + `migrate.test.ts` — STRICT table, json_valid CHECKs, names pin updated.
- [x] `packages/app/src/ports/unit-of-work.ts` + `packages/db/src/repositories/home-plan.ts` + `packages/db/src/unit-of-work.ts` + `memory-uow.ts` — repo interface, SQLite impl, wiring, memory mirror.
- [x] `packages/app/src/planning/home-plans.ts` + `.test.ts` + `index.ts` — save/list use cases; every matrix row proven on memory fixtures.
- [x] `apps/server/src/http/app.ts` + `apps/server/src/privacy/route-manifest.ts` — routes + manifest entries (privacy gate green).
- [x] `apps/web/src/api.ts` + `HomeBuyingPage.tsx` + `HomeBuyingPage.test.tsx` — card, rows, empty state, save, reopen with comparison, drop message.
- [x] `apps/server/src/http/home-buying-seed.test.ts` + `e2e/home-buying.spec.ts` — hand pins, flip-private drop, parity; happy-path e2e + axe waits on the saved-plans card.

**Acceptance Criteria:**
- Given a seeded planner with a hero, when saving "First look, Oct 2026", then one row + exactly one audit row exist, the list shows name, date and "borrow ~$X at Y%", and the stored headline equals the hero the same request computed — while nothing else is recomputed from storage.
- Given a reopened plan whose saved property's value account was flipped private since saving, then the recalculation runs without that input, "Some inputs are no longer shared" appears, the stored row is unchanged, and the other partner's responses are byte-identical (AD-28).
- Given a reopened plan with a tweaked rate, then saving creates a second plan and the first row's stored bytes are unchanged.
- Given no saved plans, the card shows exactly "No saved plans yet. Save this one to compare next time."; given the 15.1–15.6 compute bodies, every response byte is unchanged.

## Implementation Notes

## Plan Change Log

### 2026-12-12 — human renegotiation at the step-03 Matrix Test Audit (one frozen cell)

- Triggered by: the audit finding that the I/O Matrix's read-only-demo row said `403`, while `writable()` throws `AppError("Conflict")` for **every** persisted POST in this codebase (`apps/server/src/http/app.ts:383-385`; pinned codebase-wide at `apps/server/src/http/app.test.ts:464` and `fy-config-seed.test.ts:225`) — the row's own "like every persisted POST" phrasing and its `403` contradicted each other.
- Amended (human-approved 2026-12-12): the row's expected behavior and error code now read `409`, matching the shipped code and the shared convention.
- Known-bad avoided: special-casing one route to 403 to satisfy a planning-time typo, diverging it from every other write route.
- KEEP: everything else as shipped — the insert-only row path, the server-side headline recompute, the one-audit-per-save rule, and the byte-parity pins.

### 2026-12-12 — bad_plan loopback #1 (Quick lens finding 5, plus folded verified findings 1–4, 6, 8)

- Triggered by: triage row 5 — the Code Map's storage shape (`inputs` = compute overrides minus `scenarios`/`calculatorAmountCents`/`properties`) never persisted the save body's **top-level `properties`**, so a save whose top-level choices aren't mirrored on a scenario card stores a row that reopens as a different plan: no replay, no drop message, and today's recompute no longer corresponds to the saved headline. The frozen decision bullet ("top-level or per-scenario") was right; the plan's own Code Map contradicted it.
- Amended (non-frozen sections): Code Map `home-plans.ts` (inputs JSON now stores the save's top-level choices; the view replays them), `api.ts` (narrow `HomePlanInputs`), `HomeBuyingPage.tsx` (exact cents echo on replay; merge the stored top-level choices into the selected card; cancel pending Undo/chip-editor on reopen; refetch gets its own catch), tests (stringify snapshot for the memory pin; the seed round-trip goes through the stored view; page coverage for a top-level-only drop; e2e waits the list fetch). Design Notes updated to match.
- Known-bad avoided: a stored row that represents a different plan than the one that produced its headline; the drop banner silently missing top-level choices; lossy whole-dollar echoes riding the wire; tautological memory pins; a misleading save error; a counting race in e2e.
- KEEP (must survive re-derivation): migration `0037_home_plan.sql` and schema exactly as built (STRICT, `json_valid` CHECKs, `created_by` FK, `deleted_at`, no index, insert-only repo newest-first); the two routes and their manifest entries' shape (typed `takeHomeFortnightlyCents` sample body); `write()` + exactly one `home_plan create` audit; refuse-on-null-hero and strict-name rules; the list-carries-everything-no-GET-by-id design; CompareTile/row/empty-state structure and all pinned copy; the seed test's flip shape (raw-SQL privacy flip, JSON byte dumps, A/B parity) — extended, not replaced; count-relative unique-named e2e strategy; every 15.1–15.6 byte pin untouched.

## Review Triage Log

| # | Finding (lens: quick) | Verdict | Evidence / resolution |
|---|---|---|---|
| 1 | `openPlan` replays typed cents through `echoDollars`, rounding sub-dollar typed values so a reopen's wire body ≠ the saved body | medium | Verified: `echoDollars` (HomeBuyingPage.tsx:36-37) formats whole dollars; `openPlan` writes it into typed `fields` (:1145), so a typed `705.50` (stored 70 550) replays as `706` → 70 600. Untouched Pangolin echoes never ride the wire, so only typed-cents plans drift — but the frozen matrix row ("reopen, data unchanged → recompute equals the saved headline") then fails. Fix folded into the loopback: exact echo (`String(cents / 100)`) in the replay path only. |
| 2 | A failed list refetch after a successful save shows "Couldn't save", inviting a duplicate insert | low | Verified: `setSavedPlans(await fetchHomePlans())` sits inside the same `try` as `saveHomePlan`; a GET failure on a committed save sets `saveFailed`, and with insert-only saves a retry duplicates the row. Folded: refetch gets its own catch. |
| 3 | e2e `before = rows.count()` races the fire-and-forget list fetch | low | Verified: only `heroBorrow` (a different fetch) is awaited; on an accumulated local server `before` can read 0 while rows exist, failing `toHaveCount(before + 1)`. Fresh CI servers mask it. Folded: wait the list fetch before counting. |
| 4 | Memory-uow "first row untouched" pin compares a live reference to itself | low | Verified: the memory repo pushes the inserted row object, so `expect(uow.state.homePlans[0]).toEqual(firstRow)` is the same reference — the byte-identity claim is only really pinned by the seed test's `JSON.stringify(planRow(id))` dumps. Folded: snapshot with a stringify before the second save. |
| 5 | Top-level `properties` is never stored, so a save whose top-level choices aren't mirrored on a scenario card reopens as a different plan — no replay, no drop message | medium | Verified: `savedInputsInput` omits `properties` (home-plans.ts:31), the row stores the top-level array nowhere, `HomePlanView` (:74-84) cannot replay it, and the drop effect iterates only `openedPlan.scenarios`. The page can't produce the shape (it mirrors top-level onto the selected card) but the save schema — and the seed test's own save body — accept it, so the stored row can differ from the plan that produced its headline, violating the frozen decision bullet ("top-level or per-scenario"). **Routes to bad_plan** — the plan's Code Map defined the storage shape that lost it; loopback #1 amends Code Map/Design Notes and re-derives. |
| 6 | `HomePlanInputs extends HomeBuyingOverrides` advertises keys the server's strict `inputs` schema rejects | low | Verified (api.ts:2493): `scenarios`, `properties`, `calculatorAmountCents` type as valid inside `inputs` but answer 400. Folded: narrow the mirror to `Omit<…>` + `selectedScenarioName` + (loopback) the stored `properties`. |
| 7 | A failed `fetchHomePlans()` renders as the pinned empty state | low | Verified in code, but rejected: a GET failing right after the same mount's POST succeeded is unlikely in everyday use, and the fix adds an error-state branch to the card. |
| 8 | `openPlan` leaves a pending Undo (10 s) or an open chip editor alive over the replaced scenarios | low | Verified: neither `undoRemoval` nor `editingChip` is cleared in `openPlan`; clicking Undo after a reopen re-inserts a stale card under the comparison tiles. Folded: cancel pending removal and close the editor in `openPlan`. |
| 9 | (r2) :84 comment still says scenario cards are "Page state only, never stored (saved plans are entry 8)" though this story stores and replays them | low | Verified: the comment above `interface Scenario` (:83-84) contradicts the shipped `saveNow`/`openPlan` and the updated file header. Direct correction (a comment) → patch: reword to match. |
| 10 | (r2) `openPlan`'s no-cards branch drops a stored row's top-level `properties`, and the drop check misfires for that shape | low — rejected | Verified the mechanism (early return without `properties` at :1003; response view gated on that key), but the UI can never mint a row with `properties` and no cards — `saveNow` derives both keys from the same memo — so only a hand-crafted API POST reaches it, where "no shared set to diff against" is a defensible read of its own inconsistent row. Negligible for the product's users, and the fix adds a state guard for a state the change never demonstrates → rejected per the low-finding rule. |
| 11 | (r2) `droppedInputs` flashes a false warning when a row is opened before the first compute response lands | low | Verified: the memo guards only `openedPlan === null`; while `plan` is null (mount list fetch beats the debounced compute), `shared` is empty and any stored choice renders "Some inputs are no longer shared" until the first response clears it. Direct one-condition fix → patch: return false while `plan` is null, mirroring the CompareTiles' null handling. |

## Design Notes

- "Left to live on" = hero `leftForActualLifeMonthlyCents` (HB-5's hero sentence; the tile AD-28's triple names). The snapshot stores cents ints; the rate shown in row meta comes from the stored `inputs.annualRatePercent` — stored typed value, not a derived figure.
- Reopen needs no new endpoint: the page replays stored `inputs`+`scenarios` through the existing compute POST (so today's recalculation is byte-identical to what that same body always answers — hence the exact-cent echo on replay, and the stored top-level `inputs.properties` merged into the selected card so the replayed body equals the saved one, loopback #1). Diffing those saved choice ids (cards + stored top level) against the response's shared `properties` cards yields the drop set — viewer-safe because private names never reach the diff.
- `selectedScenarioName` rides in the inputs JSON because top-level rate/term duplicate one scenario's — reopening must restore which card was selected without guessing by rate.
- e2e cannot delete saved plans (no delete route by design), so its assertions are relative (new row appears, counts increase), and the empty-state copy is covered in page tests with a mocked empty list.

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- expected: clean.
- `pnpm vitest run packages/db packages/app/src/planning` -- expected: migration names pin, repo, save/list matrix green.
- `pnpm vitest run apps/server/src/privacy apps/server/src/http/home-buying-seed.test.ts` -- expected: manifest gate, save/audit/flip-private/parity pins green; all 15.1–15.6 pins green unedited.
- `pnpm vitest run apps/web` -- expected: saved-plans card tests green.
- `pnpm exec playwright test home-buying.spec.ts --project=reports --no-deps` on a freshly seeded server + axe on `/planning/home-buying` -- expected: save→row→reopen flow green incl. the new card.
