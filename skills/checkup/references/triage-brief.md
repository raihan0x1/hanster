# Triage Brief Format & Worked Example

Follow [brief-contract.md](../../ask-hanster/references/brief-contract.md). Triage is not done at a status label — skip issue-tracker label ceremony (`P1`, `severity`, `area/*` tags), dismiss non-confirmed items in one evidence-backed line, and turn every confirmed finding or verified report into an agent-ready brief grounded in live code, logs, or measured numbers.

## 1. Non-Confirmed Items (One-Line Dismissal — No Brief)

Never spend a brief on an unconfirmed item. Close each in one line backed by live evidence:

```text
- `<id/title>` — `already-fixed`: fixed in `<commit SHA or PR>` (`<file:line>`).
- `<id/title>` — `duplicate`: same issue as `<existing finding # or issue ID>`.
- `<id/title>` — `noise`: <what repro evidence is missing, or why it is outside this repo's scope>.
```

## 2. Agent-Ready Brief Template (`confirmed` Findings & Reports)

Use all five parts below, following [brief-contract.md](../../ask-hanster/references/brief-contract.md) (facts and observable outcomes only — no implementation recipe, no unverified speculation).

```md
### Brief: <Short outcome-focused title>

- **Goal:** <1–2 sentences stating the observable behavior or invariant to achieve.>
- **Done check (pass/fail):**
  1. <Objective pass/fail condition on the failing case and boundary.>
  2. <Objective pass/fail condition on the control case and test suite.>
- **Evidence to show:**
  - <Exact before/after test or command output to return.>
  - <Any live check, receipt, or sibling-caller confirmation required.>
- **Already known:**
  - `<file:line>` — <verified fact from live code, logs, or measured numbers only.>
- **Constraints:**
  - <Real compatibility, safety, performance, or scope boundaries.>
```

## 3. Worked Example (Hypothetical)

*Note: This example is hypothetical. All repository names, file paths, line ranges, strategy names, field names, and numbers below are invented for illustration.*

**Confirmed finding (hypothetical eval-pipeline audit):** the holdout/graduation gate checks `mean_r_per_active_week > 0` and `expectancy > 0` without checking `total_return > 0`; 3 `DriftV2` candidates with holdout `total_return` of `-4.20%`, `-1.15%`, and `-0.35%` still received `gate_passed: true` and reached shadow.

### Brief: Losing holdout candidates no longer pass the gate or reach shadow

- **Goal:** Ensure candidates with non-positive holdout `total_return` (`total_return <= 0`) do not pass the holdout/graduation gate (`gate_passed: false`) and do not reach shadow, even when `mean_r_per_active_week > 0` and `expectancy > 0`.
- **Done check (pass/fail):**
  1. Any candidate with `mean_r_per_active_week > 0` and `expectancy > 0` and non-positive `total_return <= 0` (including `-4.20%`, `-1.15%`, `-0.35%`, and the `0.00%` boundary) is rejected (`gate_passed: false`) and does not reach shadow.
  2. A control candidate passing all existing checks with `total_return > 0` still passes (`gate_passed: true`) and stays eligible for shadow.
  3. The existing test suite passes, plus a regression test that fails on current `HEAD` and passes after the fix.
- **Evidence to show:**
  - Before/after regression test output: the new test fails on current `HEAD` (a candidate with positive `mean_r_per_active_week` and `expectancy` and `total_return <= 0` still gets `gate_passed: true`) and passes after the fix.
  - Full `cargo test` output (exit 0) covering holdout gating, shadow promotion, and run receipts.
  - Observable proof for a non-positive `total_return` candidate showing `gate_passed: false` and no shadow promotion — for example, a run receipt or evaluation report recording the failed return check, or matching test assertion output.
- **Already known:**
  - `src/eval/holdout_gate.rs:112-136` — evaluates `mean_r_per_active_week > 0` and `expectancy > 0` to compute `gate_passed`, without checking `total_return`.
  - `src/eval/promotion.rs:64-78` — promotes candidates with `gate_passed: true` to shadow without a separate `total_return` check.
  - `src/eval/run_receipt.rs:195-210` — serializes `gate_passed` and per-check gate outcomes into the run receipt.
  - Observed audit data (hypothetical): 3 `DriftV2` candidates with holdout `total_return` of `-4.20%`, `-1.15%`, and `-0.35%` still received `gate_passed: true` and reached shadow.
- **Constraints:**
  - Keep existing `mean_r_per_active_week > 0`, `expectancy > 0`, and all other current gate thresholds intact.
  - Keep historical run receipts emitted before this change readable without breaking deserialization.
  - Do not retroactively mutate live/shadow state or past run records.
  - Do not alter strategy scoring or backtest return math.
