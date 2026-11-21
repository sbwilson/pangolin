---
title: 'Release driver: --resume so a mid-release crash finishes by machine, not memory'
type: 'feature'
ticket: '16'
created: '2026-11-22'
status: 'built'
baseline_revision: 'b7d779f597c2460da74c2f23b45f508ffd25f177'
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

**Problem:** The v0.2.9 first run proved `scripts/release.sh` only works on its happy path: it died at step 9 (unprivileged read of `/opt/pangolin/.env`, after tagging and upgrading), and pre-flight's "tag already exists" rule turned every remaining step into human work.

**Approach:** Add a `--resume` mode that reconstructs progress from origin and the live host instead of a clean slate: skip page draft, CI wait and tagging when the tag exists and points at a commit on the branch whose CI is green; skip the release-run wait when the workflow on the tag is green; skip the backup gate and upgrade when `pangolin status` reports the target version; still run the proxy pair, pair proof, post-upgrade proof and Gate 3 close-out regardless. The interrupted run's work directory evidence is imported, not lost.

## Boundaries & Constraints

**Always:**
- Resume skips only on positive evidence from origin or the host: tag on the branch with a green `ci.yml` run on it; Release workflow green on the tag with the image queryable; `pangolin status` reporting `$VERSION`.
- Never move, delete, force-update or re-push an existing tag on the resume path; the never-reuse rule stays: a tag that exists but is off-branch or whose CI is not green is a die, with the delete-by-hand guidance, never a retag.
- `apply_proxy_pair`, `pair_proof`, `post_upgrade_proof` and `finish` (Gate 3) always run, resume or not.
- Imported evidence from previous runs' work dirs (`${TMPDIR:-/tmp}/pangolin-release-$VERSION.*`) is appended into the new run's evidence log before the fresh sections; never overwritten, never dropped.
- Every skip prints its numbered step banner marked skipped and records an evidence section, so the close-out page explains itself.
- All `.env` reads stay through `read_env` (sudo); all network calls stay under `net()`.
- Non-resume behavior is unchanged, including the pre-flight "tag already exists" die.

**Never:**
- No change to `deploy/`, `.github/workflows/`, or any existing `docs/release-*.md`.
- No weakening or skipping of `real_data_proof`: it still runs on resume (a post-upgrade copy proves `N -> N` integrity; `check-upgrade` prints the range either way).
- No server, Docker or network in `scripts/release.test.sh`; it stays offline and CI-safe (fixtures only).
- The `--resume` + `--dry-run` combination is refused at argument parsing.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Crash after tagging | tag on origin at page commit, CI green there, host not yet upgraded | steps 3-4 skipped; release-run wait/verify, digest, gate 2 upgrade, steps 9-12 run; old work-dir evidence imported | die on any missing proof |
| Crash after upgrade (v0.2.9 shape) | tag green; `pangolin status` = `$VERSION` | additionally backup gate + upgrade skipped; proxy pair, pair proof, post-upgrade proof, Gate 3 run | die on any missing proof |
| Release run still running | tag green CI, workflow on tag queued/in progress | no skip; `wait_for_run` waits as today | CI_TIMEOUT die |
| No tag at all | `--resume`, nothing released | pre-flight dies naming the tag: nothing to resume, run without `--resume` | no mutation |
| Tag off-branch or CI not green | tag exists, target commit not on `origin/$BRANCH` or run red | die with never-reuse guidance; tag untouched | delete-by-hand only |
| Tag local-only | tag exists locally, absent from origin | die: run died between tagging and push; `git tag -d` the unpublished tag, re-run without `--resume` | no mutation |
| Resume fails mid-way | any later phase dies | ERR handler does NOT ask the delete-tag question (`TAG_PUSHED` stays 0); prints that the tag stays in place | - |
| Previous work dirs | one, several, none, or missing `evidence.md` | all present `evidence.md` files imported oldest-first (mtime); none is fine, logged | unreadable dir: warn and continue |
| `--resume --dry-run` | both flags | usage error die before any state read | - |

</frozen-after-approval>

## Code Map

- `scripts/release.sh` (611 lines) -- the driver. Arg loop :184-210; usage() prints header lines 2-25 (:178-181, bump the range when the header grows); `step`/`STEP_TOTAL=12` :63-68; `net()` :81; `read_env` (sudo) :109; `section`/`cap` :112-139; `on_error` tag question gated on `TAG_PUSHED` :152-176; `WORK=$(mktemp -d "${TMPDIR:-/tmp}/pangolin-release-$VERSION.XXXXXX")` and `EVID` :218-220; preflight :232-287 (tag-exists die :250-253, `git fetch --tags --force` :257, `PREV=$(git describe --tags --abbrev=0 "$BRANCH")` :272, `LIVE_VERSION`/`LIVE_SCHEMA` from `sudo pangolin status` :277-278); `real_data_proof` :290-305; `draft_page` :312-353 (page-commit reuse :339-344, `PAGE_SHA` :347); `wait_for_run` :356-394 (jq line `.databaseId .status .conclusion .url` :366); `push_tag_and_ci` :396-411 (Gate 1, `TAG_PUSHED=1` only on our own push :409); `release_run` :414-432 (wait `--workflow Release --branch "$VERSION"` :416, digest via `docker buildx imagetools inspect` :426, latest-release check :429); `backup_gate` :435; `do_upgrade` :446-462 (Gate 2); `apply_proxy_pair` :465 (already idempotent when `.env` matches); `pair_proof` :490; `post_upgrade_proof` :531; `finish` :563-595 (regenerates notes via `release_notes` = `git log $PREV..$BRANCH` :309, cats `$EVID` under `## Evidence` :579, Gate 3 confirm :582); run order :598-611.
- `packages/db/src/cli/check-upgrade.ts:78` -- prints `migrated $from -> $to; ... ok` even when from == to, so `real_data_proof` survives a post-upgrade resume unchanged.
- `scripts/release.test.sh` (199 lines) -- pure parser pins, `guard` (fragment must live in release.sh) + `expect` (fixture through the same expression) convention; fixtures are verbatim captures from `docs/release-v0.2.9.md`; runs in CI (`.github/workflows/ci.yml:43`).
- `docs/release-v0.2.9.md` :246-262 -- the interrupted run: crash at step 9 after tagging+upgrade, remaining steps by hand; old work dir `/tmp/pangolin-release-v0.2.9.nXgt3o/` kept `evidence.md` and `pre-upgrade-status.txt`.
- `docs/release-v0.2.10.md` -- a complete close-out page; section names (`Pre-flight`, `check:upgrade ...`, `CI on the page commit`, `Tag`, `Release run <url>`, ...) are exactly what an import must round-trip.
- `scripts/release.conf.example` -- `APP_HOST`/`PROXY_HOSTS`; unchanged.
- Do not change: `deploy/pangolin`, `.github/workflows/release.yml`, `wait_for_run`'s core loop.

## Tasks & Acceptance

**Execution:**
- [x] `scripts/release.sh` -- add `--resume`: header usage line (bump usage()'s sed range), `RESUME=1` in the arg loop, die on `--resume --dry-run`; guard the preflight tag-exists die with `RESUME = 0`; when `RESUME = 1`, compute `PREV` from the tag's parent commit (`git describe --tags --abbrev=0 "$(git rev-list -n 1 "$VERSION")^"`) so the tag itself does not become PREV.
- [x] `scripts/release.sh` -- new `resume_assess` (runs after preflight when `RESUME = 1`; `log`, not `step`, so the 12 banners keep their meaning): require the tag on origin after the fetch (missing: die "nothing to resume ... run without --resume"; local-only: die with the `git tag -d` guidance); `PAGE_SHA=$(git rev-list -n 1 "$VERSION")`; require `git merge-base --is-ancestor "$PAGE_SHA" "origin/$BRANCH"`; require one completed green push run on `$PAGE_SHA` (`gh run list --branch "$BRANCH" --event push --commit "$PAGE_SHA" --limit 1 --json status,conclusion,url`, same jq shape as `wait_for_run`); record all of it in a `Resume assessment` section.
- [x] `scripts/release.sh` -- evidence import right after `EVID` init: every directory matching `${TMPDIR:-/tmp}/pangolin-release-$VERSION.*` except the fresh `$WORK`, oldest-first by mtime (`find -maxdepth 1 ... -printf '%T@ %p\n' | sort -n`), append a banner line plus each existing `evidence.md` to `$EVID`; log each import, warn-and-continue on trouble.
- [x] `scripts/release.sh` -- phase skips, each an early return with a banner marked skipped plus an evidence section: `draft_page` and `push_tag_and_ci` when the resume tag is valid (CI evidence recorded by `resume_assess`); `release_run` pre-checks the Release run on the tag (completed+success: record, no wait; running or absent: fall through to `wait_for_run`; failed: existing die) and always captures the digest via the existing inspect, which is also the "image queryable" proof; `backup_gate` and `do_upgrade` when preflight's `LIVE_VERSION` equals `$VERSION`.
- [x] `scripts/release.sh` -- `on_error`: when `RESUME = 1`, state that the tag stays in place and is never moved by resume (`TAG_PUSHED` is already 0, so the delete question does not fire); `release_notes` takes a range argument and `finish` passes `"$PREV..$PAGE_SHA"` so a late resume does not inflate notes with commits that landed after the tag (identical output when the tip is the page commit).
- [x] `scripts/release.test.sh` -- pins in the file's guard/expect style: `--resume` parse fragment; the nothing-to-resume die string; exactly one `git tag -a` site in release.sh (proof the resume path cannot move a tag); the run-list jq expression against completed/success and queued fixtures; an offline tmpdir fixture for the import glob (selects older dirs, excludes the fresh work dir, oldest-first, tolerates a missing `evidence.md`); an offline mini git repo to pin `git rev-list -n 1 <annotated tag>` deref. Keep it free of server, Docker and network.

**Acceptance Criteria:**
- Given an interrupted release whose tag is on origin at a CI-green commit on the branch, when `scripts/release.sh $VERSION --resume` runs, then every remaining step completes through Gate 3 with no hand-run commands, skipped phases print banners, and the close-out page holds both the imported sections and the fresh ones (ticket verify, halves 1-2).
- Given no prior progress (no tag anywhere), when `--resume` runs, then the driver dies at pre-flight naming the tag and pointing at a run without `--resume`, having mutated nothing (ticket verify, half 3).
- Given any resume-path failure after the tag exists, then the tag is neither moved, deleted nor re-pushed.
- Given a run without `--resume`, then behavior matches today, including the tag-exists pre-flight die.
- Given the pushed change, then `bash scripts/release.test.sh` passes in CI including the new pins.

## Implementation Notes

- Implemented per plan on `scripts/release.sh` (+170 lines) and `scripts/release.test.sh` (57 pins, was 31). Verified 2026-11-22: `bash -n` clean; `shellcheck -S warning` clean (the CI gate, `.github/workflows/ci.yml:41`); `bash scripts/release.test.sh` 57 passed, 0 failed; `--help` lists `--resume`; `v0.0.1 --resume --dry-run` exits 1 at parse; `v0.0.1 --resume` on the laptop reaches pre-flight and dies on the app-server guard without mutation (the resume-specific dies are pang-dev checks).
- The evidence import runs in every mode, not only `--resume` (the plan places it right after `EVID` init, and the ticket does not scope it to resume): a pre-tag re-run, which already reuses the page commit, now also carries the crashed attempt's evidence into the close-out page. Nothing is overwritten.
- Import ordering uses a glob plus reversed `ls -1dt` instead of `find -printf` so the offline fixture can eval the driver's own `import_previous_evidence` on BSD find too (see Plan Change Log).

## Matrix Test Audit

Each frozen matrix row against the test that verifies its expected behavior, and whether that test ran in this build. 2026-11-22.

| Row | Covering test | Ran |
| --- | --- | --- |
| Crash after tagging | `run-list completed+success (skip)` fixture through the driver's exact jq shape; guards `page/CI/tag phases skip on a proven resume tag`, `nothing-to-resume die`, `resume PREV from the tag parent`; `exactly one 'git tag -a' site`; mini-repo `rev-list -n 1` deref and parent-describe expects. Full-flow proof is the live pang-dev post-tag-kill simulation (hitl, Verification) | yes, within the 57 |
| Crash after upgrade (v0.2.9 shape) | guard `backup gate + upgrade skip condition (resumed host already at target)` pins both skips to the one shared fragment; the `status version` awk parser that produces `LIVE_VERSION` is pinned by the v0.2.9/v0.2.8 fixture expects. Inherently live-host beyond that; closest automation named, simulation is hitl | yes, within the 57 |
| Release run still running | `run-list queued (never a skip: conclusion is null)` expect: `queued` fails the completed+success test and falls through to `wait_for_run` | yes, passed |
| No tag at all | guard `nothing-to-resume die`; CLI smoke `scripts/release.sh v0.0.1 --resume` halts at pre-flight with no mutation. The tag-naming die itself sits after the app-server guard, so its full text is a pang-dev check (hitl) | guard yes; live hitl |
| Tag off-branch or CI not green | guards `off-branch/CI die: never move or retag guidance` and `exactly one 'git tag -a' site` (the resume path has no means to move the tag) | yes, passed |
| Tag local-only | guard `local-only tag: drop-by-hand guidance` (`git tag -d` in the die text) | yes, passed |
| Resume fails mid-way | expect `TAG_PUSHED armed only by the fresh tag push` (a resume run cannot arm the delete question) plus guard `resume ERR: tag stays in place` | yes, passed |
| Previous work dirs | the driver's own `import_previous_evidence` eval'd against tmpdir fixtures: several dirs imported oldest-first (line-position assert), fresh work dir excluded (import count 2), missing `evidence.md` tolerated (`cccccc`), unreadable dir warned and skipped without blocking (`dddddd`, chmod 000; degrades to the no-evidence path under a root runner), no dirs leaves the log empty | yes, passed |
| `--resume --dry-run` | guard `--resume --dry-run refused at parse` plus CLI smoke: `scripts/release.sh v0.0.1 --resume --dry-run` exits 1 before any state read | yes, passed |

Three rows are inherently live-host (the end-to-end resume runs and the tag-naming die behind the app-server guard); each is named above with its closest automation and the pang-dev simulation in Verification. No row is uncovered, and nothing was skipped or filtered.

## Plan Change Log

- 2026-11-22 (implementation): the previous-work-dir import orders oldest-first with a bash glob
  plus reversed `ls -1dt` instead of `find -maxdepth 1 ... -printf '%T@ %p\n' | sort -n`. BSD find
  (this machine, where the plan's Verification runs `bash scripts/release.test.sh`) has no
  `-printf`, and the offline import fixture runs release.sh's actual `import_previous_evidence`
  function; the portable selection keeps that true everywhere the test runs. Same observable
  behavior: direct children of `${TMPDIR:-/tmp}` only, same `pangolin-release-$VERSION.*` glob,
  oldest-first by mtime, fresh `$WORK` excluded.

## Review Triage Log

Quick lens, 2026-11-22, diff from `b7d779f`. Verdict counts: 0 high, 1 medium, 4 low, 2 false. Five patched, two rejected (one on refutation, one as plan prose with its fact corrected in place).

| # | Finding | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | `Resume assessment` records `(run null)`: the CI query asks `--json status,conclusion,url` but the jq parses `wait_for_run`'s shape including `databaseId`. | `low`, patched | Confirmed by inspection: `gh` returns only requested fields, jq prints `null` for the missing one; the id flows only into the evidence text, skip logic is unaffected. The plan text carried the same field list, so the implementation followed the plan into it. Fix: `databaseId` added to the `--json` list. |
| 2 | Transient `git ls-remote` / `gh run list` failure dies with the same delete-the-tag guidance as genuinely missing or red evidence. | `medium`, patched | Confirmed: `net 30 git ls-remote ... \|\| die "...git tag -d..."` and `gh run list ... \|\| true` → empty → "no CI run found ... delete it by hand". This host's stale-allowlist flakiness is documented (`net()` comment, v0.2.10 Deviations). Code never deletes, but v0.2.9's deviation 2 shows a healthy tag can be lost through deletion guidance. Fix: distinguish "could not ask" from "answer: no"; no delete advice on query failure. |
| 3 | AC-4 ("behavior matches today") not literally met: `import_previous_evidence` runs in every mode. | `false` | Refuted: the ticket's own sentence ("Imported evidence from the interrupted run's work directory is appended, not lost") does not scope the import to `--resume`, and the plan task places it unconditionally right after `EVID` init on purpose. AC-4's "matches today" governs the resume rails: non-resume mutation behavior (tag-exists die, gates, host operations, page commit reuse) is unchanged. Implementation Notes already record the reading. |
| 4 | `on_error`'s resume branch asserts "the existing tag $VERSION" even when the failure precedes `resume_assess` (preflight sudo/fetch, or no tag at all). | `low`, patched | Confirmed: the ERR trap is armed from the top of the script and the branch keys off `RESUME` alone. Fix: branch the message on `RESUME_TAG_OK`. |
| 5 | The `tag_sites`/`push_sites` `grep -c` pins abort the whole suite under `set -e` when there are zero matches, instead of their `expect` naming the violation. | `low`, patched | Reproduced: `set -euo pipefail; n=$(grep -c ZZZ file)` exits 1 with no diagnostic. Fix: `\|\| true` on both substitutions. The lines-vs-occurrences nit is left: two `git tag -a` calls on one line is contrived. |
| 6 | Implementation Notes' "52 new pins" does not match: the file went 31 → 57. | `false` (plan prose) | The arithmetic is right, but the fix is an edit to this build's plan, which the triage rules reject as a finding; the note is corrected in place here to "57 pins, was 31". |
| 7 | The CI-not-green die renders "queued / null" for an in-progress run: jq's `null` string makes `${conclusion:+ / }` always append. | `low`, patched | Reproduced in isolation. Fix: print status and conclusion plainly. |

## Design Notes

Resume is a state read, not a journal: each skip condition is re-proved from origin/host at start-up (Boundaries), so the mode is idempotent and safe to re-run after another crash. `resume_assess` computes `PAGE_SHA` and validates it once; downstream phases only check their own boolean (`RESUME_TAG_OK`, `LIVE_VERSION = $VERSION`) plus their live pre-check (Release run state), never "how far the last run got". The import appends raw `evidence.md` text into `$EVID` before any fresh section is written, so the close-out page reads chronologically: old run, then this run, then Decision.

## Verification

**Commands:**
- `bash -n scripts/release.sh && bash -n scripts/release.test.sh` -- expected: both clean.
- `bash scripts/release.test.sh` -- expected: all passed, 0 failed, including the new pins.
- `scripts/release.sh --help | grep -c resume` -- expected: at least 1.
- `scripts/release.sh v0.0.1 --resume --dry-run` -- expected: usage-error exit before any state read.

**Manual checks (live host, next release; hitl: true):**
- On `pang-dev` before releasing `vNEW`: `scripts/release.sh vNEW --resume` dies with the nothing-to-resume pre-flight error.
- After Gate 1 pushes the tag, kill the driver (`Ctrl-C`); re-run `scripts/release.sh vNEW --resume`: skipped banners for the page/CI/tag steps, `Resume assessment` plus imported evidence from the old `/tmp/pangolin-release-vNEW.*` dir, then release run, Gate 2, steps 9-12 to Gate 3; the pushed page contains both imported and fresh sections.
