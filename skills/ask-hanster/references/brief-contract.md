# Brief Contract & Decision Notes

Single source of truth for agent-to-agent briefs, handoff notes, and long-work decision trails across the Hanster Suite.

## 1. Brief Contract

Use this shape for non-trivial work, sharpened requests, slice tickets, triage briefs, and agent-to-agent handoffs:

- **Goal:** what to change or achieve in plain words.
- **Pass/fail done check:** one concrete condition that can pass or fail.
- **Evidence to show:** exact command output, test run, stored state, or capture proving done.
- **Already known:** live `file:line` pointers, symptoms, logs, or measured numbers.
- **Real constraints:** hard boundaries (no behavior change outside scope, zero new dependencies, security/a11y limits).

Rules:
- Leave out **the method** and **step/skill lists** — name a skill only to override one choice or to point at the next stage.
- **Hold back a guessed cause** until the receiving agent has reproduced the problem.
- **Missing done check:** when running AFK or when one can be inferred from the goal, the receiving agent writes its own pass/fail check, records it as an assumption, and continues; otherwise it asks once for the check before starting.

## 2. Decision Notes on Long Work

During multi-step or unattended work, log **decision points only** (not every action) in `.scratch/<task>/decisions.md`, **separate from the issue tracker**.

- Write one line per decision: what was chosen, why, what was rejected, an **evidence pointer** (path, command, or commit — not prose), and the result.
- Keep the log **append-only** — never edit or delete earlier lines; fix a mistake by appending a new line that names the line it corrects.
