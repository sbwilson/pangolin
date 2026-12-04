---
title: 'Tracer bullet: borrowing power hero on shared data'
type: 'feature'
ticket: '1'
created: '2026-12-03'
status: 'built'
baseline_revision: 'ddef5f8800a0e692af3b07e8a1e50f7bba0fa18b'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '_bmad-output/specs/spec-pangolin-money/home-buying.md'
  - '_bmad-output/v6-archive/planning-artifacts/ux-designs/ux-pangolin-2026-10-05/mockups/key-home-buying.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The home buying planner does not exist. Ticket 15.1 cuts the thinnest path through every layer the epic touches so the couple can see a simple borrowing hero built only from data both partners can see.

**Approach:** A viewer-independent `sharedScope()` privacy fragment gates all planner reads (AD-28); a pure `domain/planner` calculator answers "the repayment that leaves nothing negative, amortised over the term" via the existing `mortgageSchedule`; a compute-only `POST /api/planning/home-buying` in the `loan-what-if` idiom; and the `/planning/home-buying` page with its tagged inputs card, hero with deposit line and repayment tiles, debounced rate slider, and repayment calculator.

## Decisions (agreed 2026-12-04)

- Deposit default: the shared deposit goal when one exists, else the shared savings pool; typed override wins (1a).
- `account.credit_limit_cents` lands now: nullable column + migration + seeded value on "Joint credit card" only; no UI, no maths (feeds entry 3) (2a).
- Default rate: the shared home loan's current rate, tagged "from Pangolin" (seeded 6.175); no shared loan terms → fall back to constant "6.09" as the mockup's "today"; user slides/typing makes it "typed" (3b).

## Boundaries & Constraints

**Always:**
- Money is integer cents via `shared.toCents`/`allocate`; rates are `Decimal` strings (AD-13). All maths server-side in `domain/planner`; the web never sums money (HB-12).
- `sharedScope()` takes no viewer and matches live non-private accounts — the intersection of both viewers' visible accounts (home-buying.md §Data scope). Every planner read goes through it; a partner's private data never moves a figure for the other (HB-10/AD-28).
- Simple borrowing: headroom = take-home − usual spending − home costs; borrowing = the largest principal `mortgageSchedule` repays within the term at repayment = headroom; headroom ≤ 0 → borrow $0.
- Fortnightly amounts = monthly × 12 ÷ 26 (Decimal, half-even); the fortnightly repayment is lined to the household pay calendar's next pay date.
- Left for actual life = take-home − repayments − home costs, **before** usual spending: fortnightly in the hero sentence, monthly in the tile (HB-5).
- Compute-only: nothing persisted, no audit rows, no outbound calls (HB-11/12). Every figure keeps estimate framing; the caption says "estimates, not a lender's offer".

**Never:** lender-style serviceability, HEM, rate-stress table, scenarios, saved plans, properties/equity, rate pills, card-limit UI (deferred M1 item) — later entries. Do not change `visibleScope`/`visibleAccounts` semantics; never hand-write visibility filters outside `privacy.ts` (read-rule.test.ts enforces); no client-side borrowing maths.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Seeded default | seeded world, default rate/term | hero borrow, "place up to about $X" deposit line, monthly+fortnightly repayments, left-for-actual-life match the hand calculation pinned in the seed test | no error |
| Partner parity | same request as A and B | byte-identical responses | no error |
| Private data exists | A's private account/loan exists | figures identical to it not existing | no error |
| No headroom | spending + costs ≥ take-home | borrow $0; "up to" = deposit; plain warning, not a hero number | no error |
| No shared income | no shared-visible pay anchors | empty planner: blank inputs prompting to type income and spending | no error |
| Invalid body | float cents / malformed rate string / negative costs | 400 Validation via `parseInput` AppError idiom | `ApiError` surfaces |
| Recalc failure | server error while sliding | keep last figures + "Couldn't recalculate. Showing the last figures." | hero not blanked |

</frozen-after-approval>

## Code Map

- `packages/db/src/privacy.ts` — add `sharedScope(column: SQLiteColumn): SQL` beside `publicAccountId` (:43). Viewer-free; reuse its live+non-private clause (that clause *is* the both-partners intersection); doc it as the planner read contract (AD-28). privacy.ts is already on the read-rule.test.ts ALLOWED list.
- `packages/db/src/schema/account.ts` + `packages/db/migrations/0035_*.sql` — nullable `credit_limit_cents` (sequence ends at 0034; follow existing migration style, `pnpm check:upgrade` guards).
- `packages/db/src/repositories/pay-anchor.ts` — `listVisible` (:54) is person-scoped; add `listShared()`: anchors whose `payAnchor.accountId` passes `sharedScope`, regardless of owner. Seeded anchors sit on shared "Joint everyday".
- Goals/pool reads — goal current = `goalAllocations.sumForGoal − goalAdjustments.sumActiveForGoal` (`packages/app/src/planning/goals.ts:151-153`); pool balance via `balanceSnapshots.balanceAsOf` (`packages/db/src/balance.ts`); goal list narrowed to shared (`personId IS NULL`). Default-rate read: `loans.findTerms` (ports:1503-1507) on shared home-loan accounts.
- `packages/app/src/ports/unit-of-work.ts` — declare new repo methods; wire in `packages/db/src/unit-of-work.ts:330-512`; extend `packages/app/src/testing/memory-uow.ts` to match.
- `packages/domain/src/planner/borrowing-power.ts` (new, + `.test.ts`) — pure calculator, export via `packages/domain/src/index.ts`. Reuse `mortgageSchedule` (`packages/domain/src/amortise/mortgage-schedule.ts:151` — cents in, `annualRatePercent` string, `monthsToPayoff` out).
- `packages/app/src/planning/forecast-networth.ts:98-114` — pay-anchor annualising idiom (net × 26/12 ÷ 12, Decimal); `packages/app/src/planning/pay-calendar.ts:40` `resolvePayCalendar` for the next pay date.
- `apps/server/src/http/app.ts` — add `POST /api/planning/home-buying` in the `/api/planning` block (:460-652) in the compute-only shape of `:860` (`objectBody`, `c.json`, no `writable()`, no audit).
- `apps/server/src/privacy/route-manifest.ts:465` — MANIFEST entry in the loan-what-if shape (`kind:"person"`, `access:"read"`, params `{}`, sample `body`); a missing entry fails `apps/server/src/privacy/privacy.test.ts:553`.
- `apps/web/src/hooks/useLoanWhatIf.ts` — clone debounce (300ms, JSON-serialized queryKey, `enabled` gating, `placeholderData` keep-last) into `useHomeBuying.ts`.
- `apps/web/src/api.ts:1076-1102` — typed `sendJson` client idiom; `apps/web/src/lib/money.ts` — `formatCents`/`formatWholeDollars`/`parseCents`.
- `apps/web/src/pages/ForecastPage.tsx` + `components/LoanWhatIfCard.tsx:94-164` + `components/LoanOffsetCard.tsx:121-166` — card/tile/slider conventions (`rounded-xl border border-border bg-card p-4`, `aria-live="polite"` outputs, native range input); empty state: `pages/CashFlowPage.tsx:188-225`.
- `apps/web/src/router.tsx:21-38` — routeTree registration; `components/AppSidebar.tsx:229-247` and `components/MobileNav.tsx:209-224` — replace the disabled "Home buying" placeholders with real links.
- Seed: `tools/seed/src/modules/institutions-and-accounts.ts` (Joint everyday/card/savings + privateA/B), `modules/budgets-and-bills.ts:76-99` (pay anchors), `modules/goals.ts:52-63` ("House deposit"); `apps/server/src/admin/seed.ts` replays events through use cases; pin-test idiom `apps/server/src/http/loan-schedule-seed.test.ts:466-554`.
- UX truth: EXPERIENCE.md:201,314-316,359,528-544; DESIGN.md:598-605; mockup strings key-home-buying.html:233-290.

## Tasks & Acceptance

**Execution:**
- [ ] `packages/db/src/privacy.ts` (+ `privacy.test.ts`) — add `sharedScope()`; cases: private and deleted never match; shared rows match for every viewer; no viewer parameter exists.
- [ ] `packages/db/src/schema/account.ts` + `packages/db/migrations/0035_account_credit_limit.sql` — nullable `credit_limit_cents`.
- [ ] `packages/app/src/ports/unit-of-work.ts` + `packages/db/src/repositories/pay-anchor.ts` (listShared) + shared goal reads + `packages/db/src/unit-of-work.ts` + `packages/app/src/testing/memory-uow.ts` — shared reads per Code Map.
- [ ] `packages/domain/src/planner/borrowing-power.ts` + `.test.ts` + `index.ts` export — headroom → largest principal `mortgageSchedule` repays within `termMonths` at repayment = headroom (binary search on cents); `repaymentFor(amount, rate, termMonths)`; fortnightly = monthly × 12 ÷ 26 half-even; hand-computed cent fixtures pin every figure.
- [ ] `packages/app/src/planning/home-buying.ts` + `.test.ts` — use case: strict zod input (typed overrides depositCents?, homeCostsMonthlyCents?, termYears default 30 P&I, annualRatePercent string), person guard, one `uow.read` over shared reads (take-home via the forecast-networth annualising idiom; usual spending = categorised shared splits averaged over the last 6 closed months, the budget `suggested-limit` precedent; deposit = goal-then-pool; default rate = shared loan terms, fallback "6.09"), call domain, tag inputs `fromPangolin|typed`, return hero + inputs + repayment calculator answer; test with `memoryContext` fixtures (forecast-networth.test.ts idiom).
- [ ] `apps/server/src/http/app.ts` + `apps/server/src/privacy/route-manifest.ts` — compute-only route + MANIFEST entry.
- [ ] `apps/web/`: `api.ts` types + fetch, `hooks/useHomeBuying.ts`, `pages/HomeBuyingPage.tsx` + `HomeBuyingPage.test.tsx`, `routes/home-buying.tsx`, `router.tsx`, `AppSidebar.tsx`, `MobileNav.tsx` — page per UX strings (mockup :233-290): "What we're working with" inputs card with from-Pangolin/typed tags + derivation caption; hero ("You could borrow about" lead, deposit line "That's a place up to about $X with your $Y deposit", left-to-live sentence); rate slider 4–10% step 0.05 + paired input; dim to 60% in flight, settle with one announce; failure keeps last figures + message; monthly + fortnightly repayment tiles with next pay date; left-for-actual-life tile; repayment calculator card (amount + rate → monthly "over 30 years" + fortnightly "lined up with pay day"); empty planner state; estimates caption.
- [ ] `tools/seed/` + `apps/server/src/admin/seed.ts` — planner seed block: shared pay anchors and categorised shared spending (present), `creditLimitCents` on "Joint credit card" via seed event + application; new `apps/server/src/http/home-buying-seed.test.ts` — hand calculation written in test comments, expected hero figures + deposit line derived by hand (not by running the code), zero audit rows, partner-B byte-identical.
- [ ] `e2e/axe.spec.ts` — add `/planning/home-buying` to the route table (:1002-1005).

**Acceptance Criteria:**
- Given the seeded world, when POSTing defaults to `/api/planning/home-buying`, then the three hero figures and the deposit line match the hand calculation recorded in the seed test.
- Given partners A and B, when either posts the same body, then responses are byte-identical, and stay identical when A creates a private account and loan.
- Given the page with seeded data, when sliding the rate, then figures recalculate through debounced server calls, dim while in flight, settle on arrival; on failure the last figures remain with "Couldn't recalculate. Showing the last figures."
- Given a household with no shared-visible pay anchors or spending, when opening the page, then the empty planner prompts typed income and spending without error.
- Given the repayment calculator, when amount or rate changes, then monthly and fortnightly figures update, computed server-side.

## Design Notes

Binary search, not closed form: the ticket pins the answer to `mortgageSchedule` as the payoff oracle ("amortised over the term via the existing mortgageSchedule"). Borrowing = largest P with `mortgageSchedule({principalCents: P, annualRatePercent, monthlyRepaymentCents: headroom, startDate}).monthsToPayoff ≤ termMonths`; search cents in [0, headroom × 400], take the floor. Round "about $X" only for display (`formatWholeDollars`).

## Verification

**Commands:**
- `pnpm lint` and `pnpm typecheck` -- clean.
- `pnpm vitest run packages/domain/src/planner packages/db/src/privacy.test.ts packages/app/src/planning/home-buying.test.ts` -- unit green.
- `pnpm vitest run apps/server/src/privacy apps/server/src/http/home-buying-seed.test.ts` -- manifest completeness, partner parity, seed pin green.
- `pnpm vitest run apps/web` -- page/hook tests green.

## Review Triage Log

| # | Finding (lens) | Verdict | Evidence / disposition |
|---|----------------|---------|------------------------|
| 1 | Seeded default rate is 6.5, not the frozen 3b parenthetical "6.175" (both lenses) | rejected — fix would edit this build's plan | True fact: the seed's "Fortnightly home loan" series is 6 → 6.5; 6.175 exists only in per-person forecast assumptions, invisible to shared scope. The decision itself (shared loan's current rate, tagged "from Pangolin", fallback 6.09) is implemented. The frozen aside is stale; surfaced to the human, who alone may amend it. |
| 2 | Empty planner echoes $0 "from Pangolin" for spending/deposit instead of the matrix's blank inputs; page test assertion vacuous (lens A) + duplicate (lens B) | medium — patch (applied, verified) | Use case returns null usualSpending/deposit (and null tags) when no shared income and no deposit goal/pool; fields render blank with placeholders; test asserts blank input values by label. Full suite green. |
| 3 | Default-rate loop can pick an all-future rate series as "current" (lens A) | low — patch (applied) | Guard accepts only rows effectiveFrom <= today, else next loan, else fallback "6.09". Direct correction. |
| 4 | Client RATE_RE stricter than server; valid rates silently dropped; derived-rate/slider display desync (lens A) | medium — patch (applied) | RATE_RE widened to server parity (decimal string without negatives, as AddLoanSheet); the paired input shows the exact applied rate while the slider clamps. Page test covers an accepted typed rate. |
| 5 | Pay anchors into closed accounts counted in take-home while pool/loan loops skip closed (lens A) | low — patch (applied) | Use case skips anchors whose deposit account is closed; test added. |
| 6 | Two/three aria-live regions announce per settle; plan says one (lens A + lens B) | low — patch (applied) | Hero-tile region's aria-live removed; hero block keeps one; calculator card keeps its single region (LoanWhatIfCard convention). |
| 7 | Use-case header comment says "oldest shared home loan" (lens A) | low — patch (applied) | Reworded to "first shared home loan with terms and a rate series, current as of today". |
| 8 | Usual spending used sharedFigures().sharedExpenseCents — includes uncategorised splits; deviates from spec/plan "categorised shared splits, suggested-limit precedent" (lens B) | high — patched & verified (plan text was right, code diverged; code conformed to the plan, so no re-derivation loop was needed) | New shared read: expense-classed AND categoryId NOT NULL AND beneficiary='shared' (the exact budget suggested-limit gate), live non-private accounts; memory mirror + ports doc + parity test updated (parity test proves the gate). Seed pins re-derived by hand in home-buying-seed.test.ts: usualSpending 1,238,076 → 1,230,164; headroom 289,424 → 297,336; borrow 45,790,001 → 47,041,773; fortnightly pins updated. |
| 9 | noHeadroom branch omits the matrix's "borrow $0; up-to = deposit" output (lens B) | medium — patch (applied) | Branch renders the $0 figure and the "place up to about $X with your $Y deposit" line beside the warning; page test added. |
| 10 | Deposit goal identified by /deposit/i first-match; rule unspecified in spec (lens B) | medium — intent_gap (surfaced to human) | Real: with several deposit-named shared goals the first by createdAt silently wins; spec/plan define no identification rule. Loop to human: accept the name-regex as the tracer's answer or defer to a later entry's explicit goal-picker. |

## Verification

Against the final tree, after every triage patch:

- pnpm lint — exit 0 (biome warnings non-fatal; boundaries ok)
- pnpm typecheck — exit 0, all packages
- pnpm vitest run — 3,554 passed | 1 expected fail | 1 skipped (258 files)
- pnpm --filter @pangolin/e2e typecheck — clean
- Live-server gates (native dist/main.js boot, schemaVersion 36, admin-CLI seed, mock-llm up):
  - e2e/home-buying.spec.ts — 3 passed (hero from seeded shared data; typed income recomputes to the API answer; both partners byte-identical plans)
  - e2e/axe.spec.ts — 53 passed, incl. /planning/home-buying light+dark and the 320 px reflow row (hero settles before the audit)
