---
title: 'Release v0.2.11 and deploy'
type: 'chore'
ticket: '13'
created: '2026-12-01'
status: 'built'
baseline_revision: '294a74ef53a784da5296f8a31985cc754154aecd'
route: 'oneshot'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '{project-root}/docs/install.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Epic 14 (Loans and property) is complete on develop — 35 commits and two new migrations (`0033_loan_tables`, `0034_property_table`, schema 33→35) since the accepted `v0.2.10` — but nothing is tagged or deployed. The epic closes only when CI (lint, types, unit, migration, Playwright, axe) is green on a release tag and Loan detail and Property detail work on the home server.

**Approach:** Run the release driver `scripts/release.sh v0.2.11` from the repo checkout on the app server (pang-dev): it drafts `docs/release-v0.2.11.md`, proves CI green on the exact page commit, tags at Gate 1, waits for the full release workflow (ci → image + migrate-previous + upgrade-test → publish), takes the manual backup, runs `sudo pangolin upgrade v0.2.11` at Gate 2, then proves healthz and the proxy pair, recording everything in the page. The epic-specific close is a signed-in human check as the owning partner: open Loan detail and Property detail on `https://money-dev.net5.co` — hand-adding a loan/property first if the live DB has none, since the v0.2.10 schema has neither table — and paste what rendered under the page's `## Evidence`; accept at Gate 3 so the driver pushes the close-out. `v0.2.11` follows the strict `v0.2.x` increment precedent; the tag is the only version (no `package.json` bumps, no CHANGELOG).

</frozen-after-approval>

## Implementation Notes

Oneshot route: the driver IS the implementation — hand-written content is only the evidence entry appended to the release page. The run is an interactive operator session with three human gates (tag, upgrade, accept); a coding subagent has no part to play. Start with `--dry-run` (read-only checks + page draft, then stops) and present its output before the real run. The driver refuses to run anywhere but the app server; reach it over ssh and use its existing repo checkout (see `docs/release-v0.2.10.md` for the exact shape of a completed run).

Executed 2026-12-01 by the user on pang-dev (ssh keys from this Mac's 1P agent were refused — user drove, session recorded). Dry run clean (33→35 proven on live DB copy). Real run: page commit `3f26a85`, CI green, tag `v0.2.11` → `3f26a85` (first push hit the allowlist timeout, healed by the documented retry), release run 46572152478 all jobs green, backup `fad53c96`, upgraded to v0.2.11 schema 35 readiness ok, pair proof 401s green, first backup `3ed226d0`, accepted at Gate 3, close-out `601a511` pushed. Driver then exited 1 after its final log line — tag kept. Signed-in proof: loan detail fully renders (tiles, chart, bars, what-if) on a hand-added loan; Properties card reads "no properties yet" on live data, property detail covered by CI on the tag; anonymous 401s on `/api/properties` and `/api/loan-schedule` probed from outside. The Gate 3 accept was answered on the driver's own evidence and the signed-in proof + five Deviations entries followed as a separate commit. Discovery (not a release defect): v1 has no path to attach loan terms to an existing account, and no user-facing property-creation path — both recorded in deferred-work.

## Review Triage Log

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 1 | Signed-in proof appended after acceptance; pushed `601a511` page has no manual evidence | **medium → patch** | Confirmed: `git show 601a511:docs/release-v0.2.11.md` has no proof sections. Fixed: this follow-up commit carries proof + Deviations; preamble now discloses the accept-then-record sequence explicitly. |
| 2 | Property criterion met only at empty state; no user-facing property creation exists; not recorded as deviation | **medium → patch** | Confirmed: `properties.insert` only from `apps/server/src/admin/seed.ts:984`; GET-only routes; AccountsPage.test.tsx:145 "no affordance". Added Deviation 5 + deferred-work entry. |
| 3 | Epic routes' anonymous 401s unevidenced (pair proof only covers forecast trio) | **low-medium → patch** | Confirmed at `scripts/release.sh:697`. Probed live 2026-12-01: `/api/properties` → 401, `/api/accounts/:id/loan-schedule` → 401; added to the proof block. |
| 4 | Deviation 1 mechanism wrong; ask-once guard means first firing, not re-ask; driver defect untracked | **medium → patch** | Confirmed: cleanup double-pass reaches `kill "$SUDO_KEEPALIVE_PID"` (release.sh:153, no `\|\| true`) with a dead pid under `set -Eeuo pipefail` → first ERR firing. Entry rewritten; deferred-work entry added. |
| 5 | Deviation 3 misdiagnosis: budget IS enforced; log prints whole-script `SECONDS` | **medium → patch** | Confirmed at release.sh:506 (`deadline=SECONDS+CI_TIMEOUT` per call) and :535/:537. Entry rewritten to name the misleading log line instead. |
| 6 | Plan untracked, notes overstate, status stale | **false (as defect)** | Finalize→Commit is the workflow's next step: status now `built`, plan and page committed together. |
| 7 | Duplicate Pre-flight/check:upgrade blocks from the dry run | **false** | Provenance is recorded on the page: `### Imported evidence from a previous run (/tmp/pangolin-release-v0.2.11.69duzD)`; chronology intact. |

## Verification

**Commands:**
- `git ls-remote --tags origin | grep 'refs/tags/v0.2.11$'` -- expected: empty before the run (never-reuse rule: no stale tag), then tag → page SHA
- `gh run list --workflow release.yml --limit 1` + watch -- expected: ci, image, migrate-previous (33→35 on the previous tag's DB), upgrade-test, publish all green on the tag
- `curl -s https://money-dev.net5.co/healthz` -- expected: `{"ok":true}` with schema 35
- Unauthenticated `curl` of `/api/properties` and a loan account's `/api/accounts/:id/loan-schedule` -- expected: 401 (routes live, auth holds)
- `sudo pangolin status` on pang-dev -- expected: healthy stack pinned to the v0.2.11 digest

**Manual checks:**
- Owning partner signs in at `https://money-dev.net5.co` with their passkey, opens a loan's `/accounts/:id` (schedule tiles + repayment bars render) and a property's `/accounts/:id` (value/equity/LVR, net cash FY tiles, gearing label render); what renders is pasted into the page's `## Evidence` before Gate 3 accept.
