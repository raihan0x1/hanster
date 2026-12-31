---
name: prove
description: Prove changes work on the real running artifact before claiming done, run diff-scoped test-gap and mutation sanity checks, and generate or maintain a project-local verify-<app> harness when a repo lacks scripted live verification.
---

# Prove

Answer in the user's language. "It compiles" is syntax confirmation, not proof that the feature works. Verify against the real artifact and report only what you ran and read.

Read [verify-harness-guide.md](./references/verify-harness-guide.md) when generating or updating a project-local `verify-<app>` skill.

## 1. Hard Claim Gate (Run Before Saying Done)

Before stating that a feature works, a bug is fixed, or checks pass:
1. Pick the command or live flow that exercises the changed behavior end-to-end.
2. Execute it **fresh after the final edit** and read its full output and exit code.
3. Map every acceptance criterion to **proof of effect, not just a success report** — concrete observed output (stdout, exit code, stored record, HTTP response, or screenshot), never *"should pass"* or *"looks right"*:
   - **Observable state change:** show what actually changed (modified row, request sent, stored before/after value), not only exit 0 or `"ok"`.
   - **Downstream visibility:** confirm the written/emitted result reaches its real consumer (same store, file, queue, or endpoint).
   - **Positive control on empty results:** before trusting "none found", prove the check detects a known positive case so a broken check cannot look clean.
   - **Exhaustive claims ("all", "100%", "zero remaining"):** require an exhaustive check across **every** agreed term/alias and **every** affected store or surface (code, DB/CMS records, in-app release notes, embedded media/screenshots). Checking one keyword or sampling 1 of N pages/rows proves only that sample — label the remaining N−1 or unchecked surfaces `unverified` (partial) rather than claiming 100% `proven`.
   - **Rendered-media & ready-state proof:** screenshots count as `proven` only after async/rich blocks (diagrams, charts, embedded images) finish rendering and the full affected surface is inspected (`fullPage` or scrolled to embedded visuals). A viewport crop hiding below-the-fold images leaves those visuals **`unverified`** (never `proven`); a blank loading skeleton or stale branding visible inside embedded screenshots is **`failed`**.
4. Label every check honestly: **`proven`** (ran fresh after latest edit with observed pass), **`failed`**, **`blocked`** (missing creds/env/tool — never count as passed), or **`unverified`**. Never hide env-gated or conditionally skipped suites inside `proven` even when the parent exits 0.

## 2. Real-Artifact Verification Ladder

Pick the lightest proof exercising the real surface:
- **Logic / library / CLI:** run tests and invoke the real binary/script on realistic inputs; inspect stdout, stderr, exit code, and written files.
- **API / backend / DB:** hit the running local endpoint (`curl` or HTTP script) and verify persisted state directly.
- **Web / UI:** drive the running screen in a real browser (Playwright or host browser) verifying interaction, console/network errors, and layout; hand visual/a11y/theme QA to **`recast` Phase 4**.
- **Subagent work:** inspect the actual diff and rerun the verification command yourself instead of trusting a subagent summary.

Hold five live-verification rules when driving a running server or browser:
- **Boundary mutations:** exercise mutating/destructive controls on edge inputs (empty, min/max, multi-line), not only presets.
- **Reload, undo, leave:** reload to verify persistence, reverse the action (cancel/undo/deselect), leave and return — a trap state is a failure.
- **Fail on browser HTTP >= 400:** fail on unexpected `status >= 400` responses, not only `pageerror`/console exceptions.
- **Single-script server harness:** prefer boot + readiness poll + probes + `trap cleanup EXIT` in one invocation so servers never leak.
- **Auth & upgrade boundaries:** test unauthenticated entry flows and upgraded runtime boundaries directly, not only pre-authenticated tabs or mocks.

## 3. Diff-Scoped Test-Gap & Mutation Sanity Check

For non-trivial changes in the diff:
1. **Acceptance ledger:** every acceptance criterion and risky branch (auth, money, parser, persistence, error path) has an observable test.
2. **Boundary witness:** inspect `0`, empty, `min - 1`, `max + 1`, invalid payload, duplicate/retry, and timezone/encoding edges.
3. **Mutation sanity ("able to fail"):** verify critical new/regression tests fail when the guarded condition is inverted or removed, and pass once restored.
4. **Shared-assumption probe:** look for behavior code and tests both assume (stub replacing real dependency, undriven state change, unchecked caller contract). Probe the real component and turn each confirmed gap into a failing-first regression test; unrun imagined scenarios do not count.

## 4. Project Verification Harness (`verify-<app>`, On Demand)

When a repo lacks repeatable scripted live verification (or its `verify-<app>` feature map drifted):
- Extend existing smoke/verify scripts first (`smoke:*`, `e2e`, `verify*`) before generating a new harness.
- Follow [verify-harness-guide.md](./references/verify-harness-guide.md) to create `.agents/skills/verify-<app>/SKILL.md`, prove it end-to-end once (evidence survives cleanup), and during maintenance separate **doc drift**, **harness gap**, and **product bug** without silently editing product code.

## Output

Report exact commands/flows and honest labels (`proven`/`failed`/`blocked`/`unverified`), test/mutation gaps caught, remaining gaps, and `Next: verdict` (or `/launch` if review passed; `repro` if failed).

*License, modifications & credits: Original prose in `prove` is MIT-licensed ([`LICENSE`](../../LICENSE)); proof-of-effect criteria (section 1.3) adapted from [sno-ai/agent-skills](https://github.com/sno-ai/agent-skills/blob/59d760107edc2ac5898171008ba6047cb9b15b7f/plugins/sno-agent-skills-standalone/skills/agentic-walkthrough/SKILL.md) `agentic-walkthrough` ([Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)), and shared-assumption probe (section 3.4) adapted from [Neeeophytee/finding-unknowns-skills](https://github.com/Neeeophytee/finding-unknowns-skills/blob/e8cf24961c693e3a79f2410e99f0674a0e3c0338/skills/test-blindspots/SKILL.md) `test-blindspots` (MIT) — see [`NOTICE.md`](../../NOTICE.md).*
