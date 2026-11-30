---
title: 'End-to-end loans and property journey'
type: 'feature'
ticket: '12'
created: '2026-11-30'
status: 'built'
baseline_revision: 'e2fdf9f14a2fd1c23aec46dfc3cad05757b73339'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Epic 14 ships loans and property across twelve entries, but no e2e journey walks a user through adding a loan, entering statement interest, trying the extras what-if, and reading the seeded property's net cash and gearing as one narrative; and axe has no audit of the loan detail view (`/accounts/:id` on a loan account).

**Approach:** One Playwright journey spec `e2e/loans-property-journey.spec.ts` in the `accounts` project — add a hand loan with a past start, enter a past statement period on it, run the extras what-if on it, open the seeded property and compare its tiles against the API — plus axe audits for the loan detail route (AA per mode + 320 px reflow), mirroring the existing property audits. Accounts and property views are already audited.

## Boundaries & Constraints

**Always:**
- Import `test`/`expect` from `./helpers/csp.ts` (auto CSP guard); web-first assertions only; `page.waitForResponse` for writes; `Origin: ORIGIN` header on `page.request` POSTs.
- Compare DOM against API reads (`/api/accounts/:id/loan-schedule`, `/loan-what-if`, `/api/properties`, `/api/accounts/:id/property`) — never hardcode seed cents. Only amounts the journey itself types are pinned.
- Pick seed entities via the API (first `home_loan` with non-null `/loan-schedule`; `/api/properties` cards), not by hardcoded name.
- Journey loan: past start date (an interest period cannot start before `terms.startOn`), statement period fully in the past (14.11's at-most-one-straddle guard), unique name "Journey home loan".
- Register the spec in the config's `accounts` project with a comment (it writes an account; runs after reports, before axe). Leave the created loan in the world — there is no delete API; `accounts.spec.ts` sets that precedent and axe passes over it.

**Never:**
- No changes to `apps/web`, `apps/server`, `packages/*`, `tools/seed`, or the privacy harness.
- No axe exclusions, disables, or rule suppressions.
- Never pin browser-clock captions (`~N years from today`, `next $R on …`, FY-name-dependent strings beyond what the test recomputes).
- No changes to `accounts.spec.ts` or `property.spec.ts`; do not re-run or restructure existing axe routes.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Add loan | sheet: past start, $400,000 @ 6%, 240 mo, $2,865.75 monthly | navigate to `/accounts/:id`; `/loan-schedule` non-null; heading + tiles match the API (Still owed, Paid off month) | refusal would render `role="alert"` and stay on the sheet |
| Statement interest | period = whole calendar month after `startOn`, e.g. $1,850 | bars card gains `loan-repayment-bars-chart`; its aria-label names the month and the API's principal/interest split | overlap / starts-before-loan → Validation alert (not expected) |
| What-if extras | $500/mo typed on the hand-added loan | card answers the same payoff month as `POST /loan-what-if` `{extraPerPeriodCents: 50000}`; "sooner than", "over the life of the loan" visible; `loan-what-if-cap` absent (hand terms carry no cap) | debounced — wait on the answer, never a timeout |
| Property detail | seeded card from `/api/properties` | `property-detail` visible; `gearing-card` shows the API gearing label + last-FY shortfall; Net cash FY tiles show API FY figures ("—" when the API figure is null); Equity note shows `round(lvrPermille/10)`% of value | — |
| Accounts row, post-journey | back on `/accounts` | journey loan's row caption "X% repaid of $400,000.00" equals the API's `repaidPercent` | — |
| axe loan detail, light+dark | loan picked by non-null schedule | zero violations (`auditPage` → `[]`) | — |
| 320 px loan reflow | same loan | scrollWidth ≤ clientWidth; zero violations | — |

</frozen-after-approval>

## Code Map

- `e2e/loans-property-journey.spec.ts` — NEW. Copy patterns from: `accounts.spec.ts` (sheet fill :426-435, `ORIGIN` :220, `MONEY`/`esc` style formatting, `ApiLoanSchedule` :197-211, bars aria-label :302-308, what-if ask/answer :343-382, Loans-row caption :467-472), `property.spec.ts` (property view interface + API-vs-DOM :28-71), `helpers/csp.ts`, `helpers/account.ts` (`signInWithPassword`, `loadAccount`).
- `e2e/playwright.config.ts` — register the spec in its two places: the `accounts` project `testMatch` (:82-88) with a one-line comment, and the `chromium` project `testIgnore` (:35-51) — without it chromium's `**/*.spec.ts` glob runs the journey a second time and the duplicate "Journey home loan" row breaks the strict row locator.
- `e2e/axe.spec.ts` — AA route loop: add a loan-detail test after the `/accounts/:id` test (:744-785), picking the first `home_loan` whose `/api/accounts/:id/loan-schedule` returns non-null `schedule` (pattern `accounts.spec.ts:230-238`), asserting `loan-balance-card` visible before `auditPage`. Reflow describe (:941-1059): add a dynamic loan-detail test beside the property one (:1018-1059). `/accounts` (:708) and `/accounts/:id (property)` (:788, :1018) already exist — reuse, don't touch.
- UI anchors (read-only knowledge): `AddLoanSheet.tsx` labels Name/Lender/Loan type/Rate (%)/Term (months)/Start/Balance at start/Repayment + button "Add loan"; `LoanSection.tsx` "+ Add from a statement", labels "Period start"/"Period end"/"Interest from the statement", testids `loan-balance-card`, `loan-repayment-bars-card`/`-chart`; `LoanWhatIfCard.tsx` testid `loan-what-if-card`, labels "Extra every month"/"One-off extra", testid `loan-what-if-cap`; `PropertySection.tsx` testids `property-detail`, `gearing-card`, `property-fy-table`; Properties card row link = property name on `/accounts`.
- Do not change: `apps/**`, `packages/**`, `tools/**`, `e2e/helpers/*`, existing specs' assertions.

## Tasks & Acceptance

**Execution:**
- [x] `e2e/loans-property-journey.spec.ts` — NEW: one journey test (sign in as Alex → /accounts → hand-add "Journey home loan" with a past start → assert detail tiles vs `/loan-schedule` → enter a past-month statement period, assert bars split vs API → $500/mo what-if, answer vs `POST /loan-what-if`, cap absent → Properties card → seeded property detail vs `/api/accounts/:id/property` (gearing, net cash FY tiles, LVR) → back to /accounts, row "% repaid of $400,000.00" vs API).
- [x] `e2e/playwright.config.ts` — register the spec in the `accounts` project with comment.
- [x] `e2e/axe.spec.ts` — loan-detail AA audit per mode + 320 px loan-detail reflow test.
- [x] Unit-test the matrix edge cases: they are the journey's inline assertions (what-if cap-absent, null-FY "—", past-start refusal path not expected) — no separate unit files; e2e is the test layer here.

**Acceptance Criteria:**
- Given a signed-in owner, when the sheet adds a loan starting in the past, then the browser lands on `/accounts/:id` and the Loan detail tiles equal the `/loan-schedule` API figures.
- Given that loan, when a past-month statement period is added, then the repayment bars appear with the API's principal/interest split in the aria-label.
- Given that loan, when $500/mo is typed into the what-if, then the card shows the payoff month the `loan-what-if` route answers for the same body, and no cap line renders.
- Given the seeded property, when it is opened from the Properties card, then the gearing card, Net cash FY tiles and Equity LVR note equal the `/property` view (null FY net cash renders "—").
- Given the journey's end, when returning to /accounts, then the journey loan's row carries "% repaid of $400,000.00" matching the API.
- Given the axe project, then loan detail passes AA light+dark and 320 px reflow, and `/accounts` + property audits stay green.
- `pnpm lint && pnpm typecheck` exit 0; the new spec and axe additions run green against a seeded server.

## Implementation Notes

- Config deviation (flagged, deliberate): beyond adding the spec to the `accounts`
  `testMatch`, it also joins `chromium`'s `testIgnore` — without that, chromium's
  `**/*.spec.ts` glob runs the journey a second time, creating two "Journey home loan"
  rows and breaking the strict row locator. Registration, not behavior change.
- Verification: `pnpm lint` / `pnpm typecheck` exit 0 at baseline warning count. Full
  `pnpm e2e` on a fresh world: 146 passed, 3 skipped (pre-existing backup/restic specs
  needing CI's `E2E_BACKUPS`), 0 failed — journey in-chain (#96), new axe tests #112/#129
  (AA light/dark) and #146 (320 px reflow). Three earlier full-run failures were harness
  env only (relative `E2E_SEED_COMMAND` vs `e2e/` cwd, stale `.state`, unset
  `E2E_CATEGORISE_COMMAND`); CI unaffected (absolute `docker compose exec`, fresh workspace).

## Plan Change Log

### Loopback 1 (2026-11-30) — bad_plan from Quick-lens finding 1

- **Trigger:** the diff registered the spec in `chromium`'s `testIgnore` besides the
  `accounts` `testMatch`; the Code Map's "no other config change" wording made that a
  deviation. Review verified the second registration is *required* (chromium's
  `**/*.spec.ts` would run the journey twice → duplicate "Journey home loan" rows →
  the strict `toHaveCount(1)` locator fails).
- **Amended:** Code Map `e2e/playwright.config.ts` entry now names both registration
  points and the reason.
- **Known-bad state avoided:** a plan that mandates an unpassable registration, and a
  deviation riding on a silent waiver.
- **KEEP (must survive re-derivation):** the verified-green implementation is retained
  in full — `e2e/loans-property-journey.spec.ts` (passed in-chain), the two axe AA
  tests and the 320 px reflow test, and the config registrations exactly as they are.
  The amended plan text describes the existing code verbatim, so this loopback is
  plan-side only; reverting and regenerating green, verified e2e code would add risk
  with no delta. Human confirmation of the registration is surfaced at the final
  presentation.

## Review Triage Log

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 1 | `playwright.config.ts` — the `testIgnore` addition deviates from the Code Map's "no other config change"; needs human confirmation, not a silent waiver | **low → bad_plan** | Deviation verified real and required (double-run creates duplicate rows breaking the strict locator at journey spec end). Waived only in non-frozen notes. Settled by plan-side loopback 1: Code Map amended to describe both registrations; code kept per KEEP instructions; surfaced to the human at presentation. |
| 2 | Journey — page memoizes `today` at mount (`AccountPage.tsx:21`); the test recomputes `localToday()` ~a minute later; a run crossing local midnight mismatches the Net-cash FY tile titles | **low → rejected** | Mechanism real, but the exposure window is minutes out of 24 h — unlikely in everyday use; the fix would add clock-stability machinery beyond a direct correction; same class as the existing `accounts.spec.ts` pattern. |
| 3 | Journey `facts()` — the `/loan-schedule` read asserts no response status while the file's other reads do; a non-200 fails opaquely later | **low → patch** | Verified at the helper (the reviewer's "copied specs check status" is overstated — `accounts.spec.ts:241/:342` skip it too — but the new file should). Direct one-line fix: assert 200 inside `facts()`. |

## Design Notes

The journey loan starts ~6 months ago because `loan-interest-entry.ts:88` refuses a period beginning before `terms.startOn`, and the narrative needs interest on the loan the user just added. Its name is unique so Accounts-page locators stay strict even with `accounts.spec.ts`'s "Hand-added home loan" in the same world. What-if waits follow `accounts.spec.ts:358-369`: fill, then `expect` the answer — the hook debounces.

## Verification

**Commands:**
- `pnpm lint` / `pnpm typecheck` -- expected: exit 0
- Fresh seeded server (README e2e flow), then `pnpm --filter @pangolin/e2e exec playwright test loans-property-journey.spec.ts --project=accounts --no-deps` -- expected: journey green
- Same server: `pnpm test:axe` extended with the new loan tests (or `playwright test axe.spec.ts --no-deps`) -- expected: all axe tests green incl. loan detail
- Full `pnpm e2e` is the ticket's final gate; CI runs it on the release path.
