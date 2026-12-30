# Hillclimb Loop (Sustained Metric Optimization)

Use this loop when iteratively improving **one measurable metric** against a concrete target (latency, throughput, memory, eval score, backtest objective). For a one-off defect or single bottleneck, use standard `repro` + [benchmark-checklist.md](./benchmark-checklist.md) instead.

**Core rule:** one change, one measurement, keep or revert. Never stack untested tweaks, and never claim a win from reading code.

## 1. Ground Workload & Stop Predicate First

1. Trace the target subsystem and name the realistic workload dimensions that move the metric (data size, history, concurrency, state). Pick a workload that actually reproduces the complaint.
2. Fix **one primary metric**, the better direction, and a **checkable stop predicate** pairing a target with a minimum attempt floor (for example, `>= 30% faster than baseline AND >= 6 iterations`) so one lucky early noise win does not end the run prematurely.

## 2. Build, Vet & Freeze the Measurement Harness

1. Build one repeatable command that emits the metric across enough repeats to clear noise (median + min–max range), along with error count and work-done count.
2. Confirm sensitivity on contrasting workloads (the hard case shows the complaint; easy cases separate cleanly). Vet the harness against [benchmark-checklist.md](./benchmark-checklist.md).
3. **Freeze the harness** — never change the measuring stick mid-run. Record the baseline metric and confirm the regression test gate is green before iteration 1.

## 3. Iterate Scientifically

Log every attempt (kept or reverted) as one append-only line in `.scratch/<task>/decisions.md`:
`iteration | hypothesis | change | before | after | delta | regression gate | verdict (kept/reverted)`

For each iteration:
1. Form **one grounded hypothesis** naming the concrete mechanism (ordered by the 7-rung Performance Ladder in [benchmark-checklist.md](./benchmark-checklist.md)).
2. Implement the smallest change for that hypothesis (if fanning out independent hypotheses to parallel subagents, give each its own worktree and start each kickoff with `Read <ask-hanster-dir>/references/worker.md before anything else.` — see [worker.md](../../ask-hanster/references/worker.md)).
3. Measure before/after on the frozen harness AND run the regression gate.
4. **Accept** only when the metric improves clearly past noise AND the regression gate stays green; commit accepted wins individually (`git add <files>`, never `-A`). **Revert in full** otherwise — never keep tweaks that "might help".

## 4. Push Past Plateaus & Close Out

- After 2–3 consecutive rejects, pivot category, re-read profiles, or try a deeper structural change before concluding the hill is climbed.
- **Correctness and simplicity outrank the number:** revert any win that breaks behavior; keep a simplification that holds the number.
- Never silently relax the stop predicate to declare victory. If stuck, surface why and stop.
- Report: metric & target, baseline → final delta, iterations (kept vs reverted), one line per kept fix, decision log path, and the best untried idea next.

*Adapted from `cursor/plugins` (`pstack` `playbooks/hillclimb.md`, MIT).*
