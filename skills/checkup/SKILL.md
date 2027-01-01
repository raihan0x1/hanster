---
name: checkup
description: 'Read-only whole-repo health audit answering "what is wrong with this repo?": 6-dimension bug/security/scale/lean audit, shortcut debt ledger, churn-scoped architecture deepening report, and issue intake triaged into agent-ready briefs.'
disable-model-invocation: true
---

# Checkup

Answer in the user's language using short, plain sentences and concrete cases. **Strictly read-only:** inspect and report without modifying code.

## 1. Map the Repository First

1. Audit what the user names (a folder, package, or the whole repo; default to the whole repo).
2. Read the README, build/deploy config, dependency manifest, entry points (main, routes, handlers, jobs, CLI commands), tests, and `GLOSSARY.md` / `CONSTRAINTS.md` / `docs/adr/` if present.
3. State the **assumed load** (single-user CLI vs multi-user concurrent service) explicitly at the top of the report.
4. Trace critical paths end-to-end (user input, auth, money, data writes, background jobs, shared state). On large repos, go deep where failure costs the most and explicitly list what you did **not** read.

## 2. Run Four Focused Health Scans (Pick Relevant Ones)

### A. 6-Dimension Code Quality & Risk Audit
Before this scan, read the [six-dimension rubric](./references/audit-checklist.md#1-six-dimensions-priority-order). Inspect in strict priority order: **1. Bug & Boundary → 2. Risk (Security / Data Loss) → 3. Scale & Concurrency → 4. Missing Test → 5. Speed → 6. Lean (delete / reuse / stdlib / YAGNI / merge / split by job)**.
- Require a **concrete failing case** for every finding (verify callers/usages across tests, fixtures, and dynamic refs before calling code dead).
- Honor intentional `shortcut:` comments unless assumed load already crosses their named ceiling.

### B. Shortcut Debt Ledger (`shortcut:` Scan)
Run `git grep --no-index --exclude-standard -nE '(#|//|/[*]) ?shortcut:'` (ignoring non-deferral prose like "keyboard shortcut").
- List each marker with `<file>:<line>`, ceiling, and upgrade trigger in the [ledger row format](./references/audit-checklist.md#2-shortcut-debt-row-format).
- Flag any marker missing an upgrade trigger as **`no-trigger`** (high rot risk).

### C. Churn-Scoped Architecture Deepening Survey
Inspect `git log --oneline -n 40` to locate active churn hotspots (avoid auditing untouched cold code unless asked).
- Surface shallow pass-through wrappers removable by the **Deletion Test** and **anemic data with scattered domain decisions** (multiple callers reading the same raw fields to recompute one business rule instead of telling the data owner) that can be collapsed or deepened into cleaner modules (tag each **`Strong`**, **`Worth exploring`**, or **`Speculative`**; skip patterns already justified in `docs/adr/`).

### D. Observability & Verified Production Intake
- Check critical failure paths for blind spots: swallowed errors, missing structured error context, missing health/readiness checks, or unmonitored background failures.
- When the user passes incoming bug reports, GitHub issues, Sentry/PostHog logs, or recurring PR review themes, **verify each candidate against the live codebase** (`confirmed` / `already-fixed` / `duplicate` / `noise`, defined in [intake verdicts](./references/audit-checklist.md#3-verified-production--issue-intake-verdicts)) and pass the results into Step 3 so only real, briefed items move forward.

## 3. Triage Confirmed Findings into Agent-Ready Briefs

Do not stop at a status label (`confirmed`) or spend turns on issue-tracker label ceremony (priority tags, issue-tracker severity labels, component labels). When at least one finding is confirmed, follow [brief-contract.md](../ask-hanster/references/brief-contract.md) and the template + worked example in [triage-brief.md](./references/triage-brief.md):

1. **Dismiss non-confirmed items in one evidence-backed line:** close `already-fixed` (cite commit/PR and `file:line`), `duplicate` (cite the existing finding/issue), and `noise` (state what repro evidence is missing or why it is out of scope) — never write a brief for them.
2. **Turn every confirmed audit finding or verified incoming report into an agent-ready brief** (for wide repo audits with many findings, emit briefs immediately for every confirmed incoming report and **Must fix** finding, and brief any remaining numbered finding once the user picks it):
   - Ground `Already known` in live `file:line`, logs, or measured numbers.
   - Require a concrete **pass/fail done check** and the exact **evidence to show** on return.

## 4. Plain-Language Report & Loop Back to Plan

1. Open with `What this repo does:` (2–3 sentences) and the **assumed load**.
2. Present ranked findings in up to three groups (**Must fix**, **Should fix**, **Nice to have** — cap at 20 findings, noting how many smaller ones were omitted), numbered continuously so the user can pick *"fix 1 and 4"*. Each finding uses 4 short parts: **What this is / Problem / Fix / If we skip it**.
3. Append concise **Shortcut Debt**, **Architecture Deepening**, and **Observability / Intake** summaries (omit empty sections), including the one-line dismissals and **Triage Briefs** from Step 3.
4. End with `Verdict:` (healthy or what to fix first), `Lean:` potential line/dependency savings if applicable, and `Not checked:` naming what was not read or run.
5. If nothing needs changing, say **`Healthy. Nothing to fix.`** (state what was checked) and close with `Next: Done` (close or `/clear` for a fresh session). Otherwise let the user pick which briefs or numbers to tackle and end with `Next: /compass <brief>` (open decisions), `Next: repro` (concrete bug or slowness), or `Next: forge` (scoped fix).
