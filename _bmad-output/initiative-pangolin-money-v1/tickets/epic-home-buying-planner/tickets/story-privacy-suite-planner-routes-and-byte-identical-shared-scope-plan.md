---
title: 'Privacy suite: planner routes and byte-identical shared scope'
type: 'feature'
ticket: '9'
created: '2026-12-21'
status: 'built'
baseline_revision: '27c8013afb4f52892df51ec08d49fda223e4d206'
route: 'full'
route_source: 'auto'
risk: 'high'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** HB-10/HB-11 are unproven by the privacy suite. Every planner route is already registered in the manifest (compute `POST /api/planning/home-buying` as person-read, `GET`/`POST /api/planning/home-plans` as read/write, `GET /api/system/fy-config` as system + `PATCH` as person-write, `GET /api/reports/cash-flow` as read), but `readTranscript` replays GETs only, so the suite has never sent one request to the compute route; no scenario leg proves that with a loan and a property flipped private by one partner, the other partner's planner reads and the cash-flow response in a world carrying a saved plan stay byte-identical (AD-28); and no test proves any planner route opens no outbound call (HB-11).

**Approach:** A new paired scenario `plannerScenario` in the Kestrel Lane pattern, reusing `kestrelRows` (seeded "Kestrel Lane" value + loan accounts). A saves a shared plan; A flips both accounts private (property out of shared scope, AD-22) — the pair's one delta stays the flavour-scoped private-era repayment note, restored before any checkpoint; as B a compute POST names the hidden Kestrel property (silently ignored, no row); as A the same ask shows the muted `{id, name, muted: true}` wire shape ("Not in shared plans"); A flips back. Every checkpoint byte-compares B's full transcript (which already replays `GET /api/planning/home-plans` and the three cash-flow ranges) across worlds. Manifest entry comments record that the legs now exercise them. A new HB-11 egress test stubs `globalThis.fetch` with a recording thrower, walks every planner route, and asserts zero calls.

## Boundaries & Constraints

**Always:**
- Both worlds run identical steps; only the flavour note text differs and is restored before the next observe (the existing Kestrel delta pattern).
- The save body carries typed literals only, no property ids (manifest probe body shape `{name, inputs:{takeHomeFortnightlyCents, termYears, annualRatePercent}}`) — minted row ids mask via `normaliseRequestIds`, seeded ids are equal across worlds.
- Compute asks reuse the manifest sample body (`annualRatePercent "6.09"`, assumptions, two scenarios) with `properties` swapped for `[{id: <kestrel property>, choice: "equity"}]`.
- The flip = two `POST /api/accounts/:id/privacy {isPrivate}` steps (value + loan) through the real HTTP app — no raw SQL, no table pokes.
- "Not in shared plans" asserts the wire shape `{id, name, muted: true}` (last in `properties`); the literal string is client-side and already pinned in `HomeBuyingPage.test.tsx`.
- The egress test restores `globalThis.fetch` in a finally; its `PATCH fy-config` writes the seed's own value back (idempotent), so later pins see unchanged data.

**Never:** no change to `readTranscript`/`viewOf`/`View`/`runPair` (POST-read routes stay probe-not-replayed, the manifest header convention); no change to `kestrelScenario` or any existing pinned checkpoint/step/body list; no new `Entity` or `bodyEntities` (there is no "property" entity — property privacy derives from account legs, AD-22); no change to `apps/web`, `packages/app`, `packages/db`, route handlers, or the compute/save bodies' shape; no product-code fix unless a leg proves an actual leak (then HALT and report).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Save then flip | A saves the plan, then both Kestrel legs go private | B's `GET /api/planning/home-plans` still shows the saved plan; byte-equal across worlds at every checkpoint | — |
| B names the hidden id | B compute-POSTs naming private Kestrel with `equity` | 200; no Kestrel row anywhere; figures from shared scope only; same bytes in both worlds | Silent ignore by design — not 404 |
| Owner asks | A compute-POSTs naming its own now-private Kestrel | `properties` ends `{id, name: "Kestrel Lane", muted: true}`; no figure moves vs an ask naming nothing | — |
| Cash flow with saved plan | plan exists through all legs | B's three `GET /api/reports/cash-flow` transcripts byte-equal across worlds at every checkpoint | — |
| Flip back | both legs public again | B's planner + cash-flow keys byte-equal to the "plan saved" checkpoint (restore-byte-for-byte) | — |
| Private-era edit | A edits a repayment description while private, restores | never in B's checkpoint bytes; audit stays scoped to A | — |
| Egress walk | fetch stubbed with a recording thrower; POST home-buying, GET+POST home-plans, GET+PATCH fy-config, GET cash-flow | every request succeeds; recorder empty | fetch restored in finally |

</frozen-after-approval>

## Code Map

- `apps/server/src/privacy/privacy-scenarios.ts` — add `plannerScenario(world, flavour, observe)` + `PlannerRun/PlannerIds` exports after `kestrelScenario` (:663-769, mirror its shape); reuse `kestrelRows` :602 (accounts "Investment property"/"Investment property loan", property "Kestrel Lane", txns), `kestrelView` :638 as the checkpoint view, `step` :59, `updateTransaction` (imported :34) for the delta note. Checkpoints: `start` → A saves plan → `plan saved` → flip value+loan private → delta note+restore → `loan and property private` → flips back → `loan and property public again`. Steps include the three compute asks (B shared-state with Kestrel pick; B while private; A while private).
- `apps/server/src/privacy/privacy.test.ts` — new `describe` after the Kestrel one (ends :1941), pattern of :1771-1916: `runPair` :1492, pinned checkpoint-label array + `checkpointProblems` :1511 `toEqual([])`, `outcomes` :1523 parity + `[name, status]` pins (save 201, flips 200, asks 200), A's ask text ends with the muted Kestrel row, B's private-era ask contains no "Kestrel Lane", home-plans + `CASH_FLOW_QUERIES` :139 keys byte-equal "plan saved" vs "public again" within each world, "private-era note" absent. B's `GET /api/planning/home-plans` and cash-flow replay ride `readTranscript` :157-213 automatically (manifest reads :401/:345).
- `apps/server/src/privacy/route-manifest.ts` — comments only: home-buying person-read entry :373-397 and home-plans entries :401/:405-410 gain a line saying `plannerScenario` now exercises them (bodies reused there); registration itself is complete — `manifestProblems` :863 stays green untouched.
- `apps/server/src/http/home-buying-seed.test.ts` — append an egress `describe` (world grows; row-count style is fine): swap `globalThis.fetch` for `(...args) => { calls.push(String(args[0])); throw … }` (idiom precedent `app.test.ts:3574-3584`), walk compute `POST /api/planning/home-buying`, `GET`+`POST /api/planning/home-plans`, `GET /api/system/fy-config?fy=2027&key=hem`, `PATCH` `{fy: 2027, key: "hem", value: 5800000}` (the seed's own value, :14) and `GET /api/reports/cash-flow?…`; assert each succeeds and `calls` is `[]`; restore in finally. Reuse the file's `ask`/`savePlan` helpers and `user-a`/`user-b` cookies.
- `packages/app/src/planning/home-buying.ts` — read-only reference: unknown id "names nothing and feeds nothing" :61-62; muted rows last, id+name+flag only :959-974; `choice: "equity"|"sell"` :64-71; `properties` key gates the response view :133-135.

## Tasks & Acceptance

**Execution:**
- [x] `privacy-scenarios.ts` — `plannerScenario` + exports + scenario-list header line — the new legs.
- [x] `privacy.test.ts` — new describe with the matrix assertions above — proves byte-identity incl. /cash-flow.
- [x] `route-manifest.ts` — entry comments — records the suite's exercise of the planner entries.
- [x] `home-buying-seed.test.ts` — HB-11 egress describe — proves no planner route opens an outbound call.
- [x] Unit-test the matrix edge cases inside the privacy describe (the legs above are the tests).

**Acceptance Criteria:**
- Given both worlds run `plannerScenario`, when `checkpointProblems` compares B's checkpoints, then it returns `[]` — planner and cash-flow bytes identical across worlds at every checkpoint.
- Given A has flipped the loan and property private, when B compute-POSTs naming that property, then the 200 response carries no Kestrel row and no figure from it, identically in both worlds.
- Given the same state, when A compute-POSTs naming it, then `properties` ends `{id, name: "Kestrel Lane", muted: true}` and no figure moves ("Not in shared plans", wire shape).
- Given a saved plan, when both legs flip private and back, then B's `GET /api/planning/home-plans` and three cash-flow transcripts byte-match the "plan saved" checkpoint.
- Given the recording fetch stub, when every planner route is exercised, then all succeed and the recorder saw zero calls.
- Given nothing but this ticket's diff, `pnpm vitest run apps/server` is green unedited (kestrel's and 15.1–15.8's pinned lists intact).

## Implementation Notes

- `plannerScenario` (with `PlannerIds`/`PlannerRun` and the scenario-list header line) in
  `privacy-scenarios.ts`: reuses `kestrelRows`/`kestrelView` unchanged; A saves a flavour-free
  household plan; B asks the shared Kestrel equity pick; A flips value + loan private together,
  writes the flavour note on the seeded repayment and restores it, asks the hidden id as B and the
  owner as A, then flips both back. Three checkpoints: `plan saved`, `loan and property private`,
  `loan and property public again` — B's replayed transcript carries `GET /api/planning/home-plans`
  and the three cash-flow ranges at every one of them.
- New `describe` in `privacy.test.ts` (6 `it`s): checkpoint labels pinned + `checkpointProblems`
  `[]`; `outcomes` parity and `[name, status]` pins (201 save, 200 flips and asks); B's private-era
  ask names neither "Kestrel Lane" nor its id; A's ends `{id, name, muted: true}` with exactly
  those three wire keys and its figures byte-equal to B's ask with the viewer-dependent `properties`
  view cut; the saved plan row byte-equal across worlds and checkpoints; cash-flow and home-plans
  keys byte-equal `plan saved` vs `public again` within each world; "private-era note" absent from
  every byte B can read and from every step outcome.
- `route-manifest.ts`: comments only — the home-buying POST entry and both home-plans entries
  record the scenario's exercise (the GET's stale "the suite never saves" line updated);
  `manifestProblems` untouched and green.
- `home-buying-seed.test.ts`: appended HB-11 egress describe — a recording thrower swapped for
  `globalThis.fetch` (the `app.test.ts` idiom), walking compute POST, home-plans GET + POST,
  fy-config GET + PATCH (the seed's own FY2027 HEM 5 800 000 — idempotent) and cash-flow GET;
  every request succeeds, the recorder stays empty, fetch restored in a finally.
- Verified on baseline 27c8013: `pnpm typecheck`, `pnpm lint`, `pnpm vitest run
  apps/server/src/privacy` (93/93 — the new 6 plus Kestrel's intact pins), `pnpm vitest run
  apps/server/src/http/home-buying-seed.test.ts` (26/26) and `pnpm vitest run apps/server`
  (763 passed, 1 expected fail, 1 skipped). No product-code change; nothing committed.

## Plan Change Log

## Review Triage Log

| # | Finding (lens: quick) | Verdict | Evidence / resolution |
|---|---|---|---|
| 1 | Egress helper `hit` duplicates the file's request plumbing; the Code Map's `savePlan` reuse was not met (`home-buying-seed.test.ts`) | low (rejected) | Verified: `ask` :157 is POST-only for the compute path and `savePlan` :789 is scoped inside the saved-plans describe — reuse was infeasible as written. The file already carries per-describe local copies (`savePlan` + `listPlans` pre-change); hoisting a shared helper means refactoring 15.7's describes — more than a direct fix for cosmetic in-file duplication. |
| 2 | Home-plans GET comment claims "B lists it identically at every checkpoint", but `start` observes before the save (`route-manifest.ts:401-404`) | low | Verified at `privacy-scenarios.ts:830-839` — `observe("start", view)` runs before the save step. Patch: scope the sentence to the checkpoints after the save. |
| 3 | Egress describe mutates the shared DB; the global `home_plan create` `n: 1` pin (:856-862) passes only by file order; comment says "moves no data" | false | The comment is scoped to the value-idempotent FY2027 HEM PATCH and true there; the POST's row+audit growth is the file's own documented convention (:783-784 "run in order … the world only ever grows"), and appending last honours it — 26/26 green. Reorder/shuffle sensitivity is pre-existing whole-file design, not introduced here. |

## Design Notes

- **New scenario, not more kestrelScenario legs:** kestrel flips one leg at a time and never holds both accounts private together — the ticket's state; and its checkpoint/step lists are byte-pinned (:1784-1806), so a separate `plannerScenario` reusing `kestrelRows` extends the pattern without editing pins.
- **Compute parity rides `step` outcomes:** POST-read routes are probe-not-replay by the manifest convention (:513-517); `outcomes()` already byte-compares step responses across worlds with ids masked, so no harness change is needed.

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- expected: clean.
- `pnpm vitest run apps/server/src/privacy` -- expected: kestrel describe green untouched; new planner describe green; `checkpointProblems` `[]`.
- `pnpm vitest run apps/server/src/http/home-buying-seed.test.ts` -- expected: all 15.1–15.8 pins green + new egress describe green.
- `pnpm vitest run apps/server` -- expected: full server suite green unedited.
