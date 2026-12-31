# Release Templates: PR Body, Rollback & Human Wizard

## 1. PR Body Shape

```md
## Summary
<1–2 plain sentences + smallest visual: call tree, file tree, pseudocode, or compact Mermaid.>

## Evidence
- **Before:** <failing test output, broken behavior, or screenshot>
- **After:** <passing command output, live verification result, or screenshot>

## Merge Danger
- **Door:** <Two-way door (safe git revert) | One-way door (state why)>
- **Blast radius:** <exact routes, callers, tables, or users affected>
- **Rollback:** <exact revert/flag/recovery step if production regresses>
```

**Evidence check (before posting):** reconcile every figure, "passes" claim, and before/after delta against saved raw output (test logs, CLI output, screenshots, measurements) — standard rounding only, with no extra runs. Downgrade any claim without backing raw output to `unverified` and label it that way in the PR rather than guessing or rerunning.

### Impact Summary (Large or Multi-Purpose Diffs Only)

Skip for small, single-purpose diffs. Include in the pre-PR summary or PR body:

```md
### Impact by Goal
- **<Goal / theme>:** <what changed and why, grouped by purpose rather than file>

### Indirect Behavior Changes (Files Not in the Diff)
- **<Caller / shared config / default / schema / hook>:** <how existing behavior now differs>
```

## 2. Production Rollout & Rollback Gate

Check every applicable item before deploying:
1. **Secrets & env vars:** new keys documented in `.env.example` and provisioned in target environment.
2. **Database migrations:** backward-compatible with currently running app version during rollout; backup confirmed before any destructive DDL.
3. **Rollout mechanism & baseline:** percentage/flag routing, single-instance canary, app-store phased release, or single production deploy (no staged infra) configured, baseline window recorded, and one decision owner named.
4. **Rollback confirmed before stage 1:** exact revert command, flag toggle, traffic drain, previous-artifact redeploy, or mobile kill switch / phased-release halt written and verified possible (rehearsed or dry-run) before exposing any user; rollback must complete faster than rollout (for mobile, via a server-side kill switch since installed versions cannot be pulled back).
5. **Post-deploy smoke check:** exact URL/command/metric checked within 5 minutes of launch.

> **When staged rollout does not apply:** repos without live production traffic (CLIs, SDKs, libraries, build plugins) skip the traffic ladder below and ship via a versioned prerelease channel (`next`, `beta`, `rc`, or a GitHub prerelease), verify with consumer smoke installs, then promote to `latest`.

### Stage Ladder

Pick the ladder that matches the app's routing capability — shrink the number of stages as well as soak times and sample floors to fit the app and traffic volume:

| Stage | Percentage / Flag Path | Fallback (No Flags / Splitting) | Minimum Soak | Minimum Sample Before Judging |
|---|---|---|---|---|
| 0 | Internal / team only | Staging parity + internal instance | 1–24 h | All core flows exercised manually |
| 1 | 1% of traffic | Single canary instance or 1 tenant | 1–4 h | >= 500 requests or >= 100 sessions |
| 2 | 5% of traffic | Small canary group (a few instances or small tenant cohort) | 4–24 h | >= 2,000 requests or >= 500 sessions |
| 3 | 25% of traffic | ~25% of instances or tenants | 12–24 h | >= 5,000 requests |
| 4 | 50% of traffic | ~50% of instances or tenants | 24 h | Full daily traffic cycle |
| 5 | 100% (GA) | Full fleet cutover | 24–72 h watch | Remove temporary flag by target date |

- **No staged infra (e.g. solo web app on one server, no flags):** shrink to stage 0 (internal/staging) → single production deploy (100%), watched for the minimum soak and sample with the previous artifact ready to redeploy.
- **Mobile apps with live users:** use the app store's phased release; because already-installed versions cannot be pulled back, gate risky changes behind a server-side kill switch or feature flag and halt the phased release if metrics regress.

### Stage Decision Matrix

Compare the **exposed cohort against the unexposed cohort over the same window** whenever split routing exists; fall back to the pre-stage-1 **recorded baseline** (matched for time of day) when unsplit. Do not promote while under-sampled; hard invariants abort immediately regardless of sample size. Only the named **decision owner** promotes to the next stage; **anyone on call** or an **automated alert gate** (approved by the user with the rollout plan) may abort and roll back immediately without waiting for the owner.

| Signal | Promote to Next Stage | Pause & Inspect | Abort & Revert Immediately |
|---|---|---|---|
| **Sample & soak** | Both minimum soak and sample met | Under-sampled; extend soak | — |
| **Server errors (5xx / unhandled)** | <= +0.1 pp if baseline < 1%; <= 1.1x if baseline >= 1% | +0.1–0.5 pp if baseline < 1%; 1.1x–1.5x if baseline >= 1% | > +0.5 pp if baseline < 1%; > 1.5x if baseline >= 1%; or a new crash loop |
| **Tail latency (p95 / p99)** | Within +15% of cohort/baseline | +15% to +35% | > +35% or timeout/pool saturation |
| **Client / UI errors** | Zero new error signatures | New non-blocking error < 0.05% sessions | Blocking error or >= 0.05% sessions |
| **Page check** | All key pages `proven` | `unverified` or `blocked` on a key page | Any `failed` page |
| **Core product metric** | Flat, improved, or drop < 2% (within noise) | Drop 2–5% (check noise/segment) | Drop > 5% on primary conversion/success |
| **Hard invariants** | Intact | — | Any data corruption, auth/security flaw, or billing error |

- **Server-error threshold rule:** use the absolute `pp` thresholds when the comparison baseline (cohort or recorded) is `< 1%`, and the relative ratio thresholds when the baseline is `>= 1%`; when in doubt (e.g. the baseline is unknown), the stricter outcome wins.
- **Defaults & sample power:** all thresholds and sample floors are defaults to adjust to traffic volume and SLO, and the sample must be large enough to detect the threshold delta (e.g. 500 requests at a 0.1% baseline error rate sees ~0.5 errors on average; extend the soak until the error count is meaningful).

### Rollback Rules & Recovery

- **Faster than rollout:** target revert time must stay strictly shorter than the rollout step (e.g. flag off < 1 min, traffic drain < 2 min, previous-artifact redeploy < 5 min). For mobile apps, halting the phased release stops further installs, but already-installed versions remain until users update — the server-side kill switch / feature flag is the fast rollback.
- **After a rollback:** hold at 0% (or prior version), confirm metrics return to baseline, and fix offline. Never resume mid-ladder — ship the fix as a new candidate starting again at stage 0/1.

### Rollout Plan Block (Paste into PR or Release Note)

```md
### Rollout Plan
- **Mechanism:** <feature flag `<name>` | traffic split | single canary instance | single production deploy (no staged infra) | app store phased release | prerelease tag `next`>
- **Decision owner (promote):** <person authorized to advance stages>; **abort authority:** anyone on call or automated alert gate (automated rollback approved with this plan: yes/no)
- **Baseline window:** <date/time window + recorded error rate, p95, core metric>
- **Stage ladder:** <e.g. internal (2h) -> 1% (2h, >=500 req) -> 5% (12h) -> 25% (24h) -> 100%>
- **Abort triggers:** <exact thresholds from matrix + hard invariants>
- **Rollback action & time:** <exact command/flag toggle>, run by <owner/automation>, target <N min> (verified ready: yes/no)
- **Post-rollback rule:** fix forward and restart at stage 1
- **Flag cleanup target:** <date or follow-up ticket, if flag-gated>
```

### Post-Deploy Page Check

For web apps, run a read-only per-page before/after visual and console comparison using the browser tooling already available in the session:
- **Pages:** cover the homepage plus key routes affected by the diff (or primary same-origin navigation pages, up to ~5). When a release sweeps a larger collection (such as an N-page docs tree), pair visual checks on key pages with an automated sweep across all N pages or label unchecked pages `unverified`. Never follow sign-out, delete, or mutating links.
- **Capture:** wait for async/rich blocks (diagrams, charts, embedded images) to finish rendering, then take a pre-deploy baseline and a post-deploy pass for each page — **full-page** screenshot (`fullPage: true`), console errors and uncaught page errors, load status, and visible content check. Never submit forms or mutate live data without explicit user consent.
- **Compare:** diff each page against its pre-deploy baseline for new console errors, load failures, or visual/content regressions. Judge regressions relative to baseline rather than pre-existing noise, and re-check once to rule out a transient blip.
- **Per-page status:** report one honest label per page:
  - `proven` — loaded cleanly after deploy, full-page screenshot inspected with zero blank loading skeletons or visible stale branding/copy, and no new console errors or regressions against baseline.
  - `failed` — confirmed regression after deploy (e.g., HTTP 4xx/5xx where the page returned 200 before, broken layout or content, blank/unrendered rich blocks, visible stale branding/images contradicting the release, or new console errors). Include evidence: HTTP status, before/after screenshot paths, and console error text.
  - `unverified` — post-deploy check ran without a pre-deploy baseline, captured only a partial viewport crop, or sampled only a subset of an affected page collection (when a release changes N pages such as a docs tree, checking 1 page leaves the other N−1 `unverified` unless an automated sweep checked all N; state what was skipped).
  - `blocked` — check could not run due to browser tooling unavailable, sign-in wall, or agent-side network failure (state the blocker; never substitute `curl` or unit tests to claim `proven`; a page returning an error status after deploy is `failed`, not `blocked`).
- **Rollout decision:** feed per-page results into the Stage Decision Matrix's **Page check** row above — promote only when all key pages are `proven`; hold on `unverified` or `blocked` on a key page until resolved; abort and roll back on any `failed` page.
- **Evidence location:** save before/after screenshots and a compact JSON or Markdown summary under `.scratch/launch-page-check/<timestamp>/` (untracked — never commit `.scratch/`), and cite those paths in the rollout report.

## 3. Human-Step Interactive Wizard Rules

When generating a bash wizard for human-only setup/cutover steps:
- Put reusable helpers (`ask`, `ask_secret`, `upsert_env` with `chmod 600`, `open_url`, `confirm`) above a clear `STAGES` section and wrap execution in `run_wizard()` so bash parses the entire file before prompting.
- Make reruns idempotent (show existing non-secret values as defaults; never overwrite populated values silently).
- Validate statically with `bash -n <script>` before handing to the user.

## 4. Stale-Docs Audit (Pre-Launch)

Walk the branch diff commit by commit (plus any uncommitted edits) so small behavioral changes are not missed behind high-level commit titles:
- **Surfaces to check:** `README` files, `CHANGELOG` (unreleased section only), `docs/`, **DB/CMS-backed doc sync or seed scripts**, **static doc screenshots and diagrams** depicting changed UI/branding, **user-facing in-app release notes / What's New data**, `AGENTS.md` / `CLAUDE.md`, skill files, CLI/help text, config descriptions, and usage examples.
- **Indirect drift:** check counts and lists, defaults and limits, absolutes (`only`, `always`, `not yet`, `required`), and runnable commands that break without sharing keywords with the diff.
- **Code verification:** check every affected claim against the current code; flag sentences that cannot be verified as `unverified` rather than guessing.
- **Do not touch:** already-released archival `CHANGELOG` entries (distinguish immutable changelog history from live user-facing in-app UI/release-note copy when branding changes), dated ADRs or posts, version bumps, and generated files (point to the generator's source file instead).
- **Output format:** report each issue as a finding (`file:line` or asset/surface — what is stale or unverified — suggested fix) so doc edits are reviewed rather than rewritten silently.
