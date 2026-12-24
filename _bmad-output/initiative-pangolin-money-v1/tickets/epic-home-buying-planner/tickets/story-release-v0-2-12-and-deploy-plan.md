---
title: 'Release v0.2.12 and deploy'
type: 'chore'
ticket: '12'
created: '2026-12-23'
status: 'built'
baseline_revision: '0bf2f1f7aa60fba70e5a4e8dd67a43d1d1426346'
route: 'oneshot'
route_source: 'auto'
risk: 'high'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '{project-root}/docs/release-v0.2.11.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Epic 15 (Home buying planner) is complete on develop — 20 commits and three new migrations (`0035_account_credit_limit`, `0036_fy_config`, `0037_home_plan`, schema 35→38) since the accepted `v0.2.11` — but nothing is tagged or deployed. The release entry closes only when CI (lint, types, unit, migration, Playwright, axe) is green on a release tag and the planner loads on `/planning/home-buying` on the home server.

**Approach:** Run the release driver `scripts/release.sh v0.2.12` from the repo checkout on the app server (pang-dev): it drafts `docs/release-v0.2.12.md`, proves the 35→38 migration on a fresh copy of the live DB, proves CI green on the exact page commit, tags at Gate 1, waits for the release workflow (ci, image, migrate-previous, upgrade-test, publish), takes the manual backup, runs `sudo pangolin upgrade v0.2.12` at Gate 2, proves healthz, the proxy pair, status and the first post-upgrade backup, then asks acceptance at Gate 3 and pushes the close-out. The epic-specific close is a signed-in human check as the owning partner: open `/planning/home-buying` on `https://money-dev.net5.co` and paste what renders under the page's `## Evidence` before the Gate 3 accept, plus anonymous 401 probes of the epic's own routes (`POST /api/planning/home-buying`, `GET` and `POST /api/planning/home-plans`). `v0.2.12` follows the strict `v0.2.x` increment precedent; the tag is the only version (no `package.json` bumps, no CHANGELOG).

</frozen-after-approval>

## Implementation Notes

Oneshot route: the driver IS the implementation — hand-written content is only the evidence entries appended to the release page and this session's record. The run is an interactive operator session with three human gates (tag, upgrade, accept); a coding subagent has no part to play.

- **Run location:** the driver refuses to run anywhere that is not the app server (`/opt/pangolin/.env` and `/srv/pangolin/pangolin.sqlite` gates, `scripts/release.sh:301-302`) — neither exists on this Mac. v0.2.11 precedent: ssh from this Mac was refused, the user drove on pang-dev and the session recorded. Try `ssh pang-dev.net5.co` once; if refused, the user drives in their own terminal and this session records.
- Start with `--dry-run` (read-only checks + page draft into the work dir, stops before any mutation) and present its output before the real run. `scripts/release.conf` lives beside the checkout on pang-dev (APP_HOST=money-dev.net5.co, PROXY_HOSTS=10.20.5.80,10.20.8.80 as of v0.2.11).
- Pre-flight already verified from this Mac at planning time: develop at `0bf2f1f` with CI green (run 51187859141, 2026-12-22); no `v0.2.12` tag locally or on origin; `gh` authenticated as sbwilson; 38 migration files, live schema 35.
- Known driver quirk (deferred-work, unfixed — `scripts/release.sh` unchanged since v0.2.11): a double cleanup pass can make a fully green run exit 1 after the close-out push and ask the tag-deletion question. Answer **no**; record as a Deviation like v0.2.11's deviation 1.
- A tag-push timeout on github.com is the documented rotating-allowlist signature; the driver's re-resolve-and-retry-once heals it (v0.2.11 deviation 2). Not a failure.
- Record the signed-in proof and anonymous probes **before** answering Gate 3; if the accept must be answered on the driver's own evidence first, disclose the sequence in the follow-up commit's page preamble (v0.2.11 triage finding 1).
- The M3 real-data gate is entry 15.13, after this release — do not fold its checks in here.

Executed 2026-12-24. Driven by the user on pang-dev (ssh from this Mac refused as in v0.2.11 — user drove, session recorded). Final dry run clean; `migrated 35 -> 38; integrity, manifest, schema ok` proven on fresh copies of the live DB. (An even earlier attempt left an empty work dir — it died before pre-flight recorded anything, and mutated nothing; Deviation 2 on the page records it.) Real run: page commit `23e3175`, CI green on it (run 51451230148), tag `v0.2.12` → `23e3175`, release run 51454949579 all jobs green (ci, image, migrate-previous, upgrade-test, publish), digest `f60a64f7`, latest release v0.2.12; backup gate `16c08882`, upgrade to v0.2.12 with schema 38 and readiness ok, pair proof 401s green, first post-upgrade backup `cb93803f` (manifest format 2, schemaVersion 38, 5 accounts), accepted at Gate 3, close-out `dd09517` pushed. The predicted cleanup quirk then fired: exit 1 and the tag-deletion question after the final log line — answered no, tag kept; the user fixed the driver the same day (`c8538ac`), resolving the deferred-work entry. Signed-in proof from the owning partner: the planner renders in full on real data — "How much can we borrow?" hero ("Comfortably, without living on two-minute noodles"), "What's left if rates misbehave" stress card, Scenarios, "What we're working with", Repayments calculator, Saved plans; headings verified against `HomeBuyingPage.tsx:1323,1353,472,1908`. Anonymous 401s recorded from outside for `POST /api/planning/home-buying` and `GET`/`POST /api/planning/home-plans`; `GET /planning/home-buying` serves 200 (SPA shell). The follow-up commit carries proof + Deviations with the accept-then-record disclosure, per the v0.2.11 triage lesson.

## Plan Change Log

## Review Triage Log

| # | Finding | Verdict | Evidence |
|---|---------|---------|----------|
| 1 | Signed-in proof and Deviations were working-tree edits; the page's "follow-up commit" wording not yet true of the repo | false (as defect) | Finalize→Commit is this workflow's later step — the review ran mid-flight. The follow-up commit is made and pushed now, as the v0.2.11 precedent `831c700` was. |
| 2 | Plan file untracked, `status` stale, `lenses_ran` differs from the reviewed diff | false (as defect) | Same timing class: the plan was diffed before the bookkeeping updates; final state (`built`, `lenses_ran: ['quick']`) rides the same commit. `done` comes from the ticket sign-off flow, not this workflow (step-01 forbids writing ticket files). |
| 3 | Deviation 1 claimed the cleanup deferred-work entry resolved while the ledger entry carried no status/resolution | medium → patch | Convention confirmed (DW-10, strict-json_schema entries carry `status: done <date>` + `resolution:`). Added both lines to the entry, naming `c8538ac` and the v0.2.12 recurrence. |
| 4 | Deviation 2 said three clean dry runs, but `6NqdmU` left an empty evidence file and the nested import headers misattribute provenance | medium → patch | Verified on the page: every `6NqdmU` import header is empty and no `check:upgrade` block names its path (only `bbB18k`, `6muIUr`, `QpQ1vn`). Rewrote Deviation 2 (two runs recorded evidence, one died before pre-flight recorded anything, copy names are the provenance fingerprint) and the plan's "Dry runs clean" line to match. |
| 5 | Signed-in proof does not cover "assumption chips are editable" | low → patch | Operator did not single out the chips live. The proof now records the sections that rendered and attributes chip editability to CI on this exact tag (journey chip-tune beat, release run 51454949579, ci / Container and end-to-end). |
| 6 | Review bookkeeping (`lenses_ran: ['quick']`) not tied to any commit | false (as defect) | Same timing class as #1/#2; the committed frontmatter carries the final bookkeeping. |

## Verification

**Commands:**
- `git ls-remote --tags origin | grep 'refs/tags/v0.2.12$'` -- expected: empty before the run (never-reuse rule), then tag → the page commit SHA
- driver's `check:upgrade` section -- expected: `migrated 35 -> 38; integrity, manifest, schema ok`
- `gh run list --workflow Release --branch v0.2.12 --limit 1` -- expected: success; jobs ci, image, migrate-previous, upgrade-test, publish all green on the tag
- `curl -s https://money-dev.net5.co/healthz` -- expected: `{"ok":true}`
- anonymous probes -- expected 401 each: `curl -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://money-dev.net5.co' https://money-dev.net5.co/api/planning/home-buying`; same for `GET` and `POST /api/planning/home-plans`
- `sudo pangolin status` on pang-dev -- expected: `Pangolin Money v0.2.12`, `Schema: 38 (this build expects 38)`, Readiness ok
- after close-out: `docs/release-v0.2.12.md` on origin/develop with its `## Decision` recording acceptance (or the pending outcome, disclosed)

**Manual checks:**
- Owning partner signs in at `https://money-dev.net5.co` with their passkey, opens Planning › Home buying (`/planning/home-buying`): the borrowing hero renders with a lender-style figure, assumption chips are editable, the scenarios area and saved-plans section render; what renders is pasted into the page's `## Evidence` before the Gate 3 accept.
