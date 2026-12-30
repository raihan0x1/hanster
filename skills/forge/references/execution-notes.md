# Forge Execution Notes: Competing Approaches & Comment Hygiene

Loaded on demand from `forge` when weighing competing approaches or cleaning up comments before review.

## 1. Competing Approaches & Optional Cross-Model Judge

Use this when more than one approach could solve the same problem and a small trial can tell them apart (skip when one approach is already settled):

1. Before trying, write **three to six criteria you can score**.
2. Run each candidate trial (in isolated worktrees or directories when touching shared files; start any subagent kickoff with `Read <ask-hanster-dir>/references/worker.md before anything else.` — see [worker.md](../../ask-hanster/references/worker.md)), then keep the best or combine their strongest parts.
3. **Choose the winner:**
   - Only when the quota for an extra model is approved, choose the winner through a reviewer on a **different model that took no part in the attempts** (pick the judge model via [model-router.md](../../ask-hanster/references/model-router.md)); the judge scores each attempt against each criterion from only the criteria and candidate diffs/results — never the authors' self-scores — and can pick a different winner or recommend combining parts.
   - Otherwise score each attempt against each criterion yourself and note `same-model judge` in the decision note.
4. Record the judge's verdict (or `same-model judge` note) in `.scratch/<task>/decisions.md`, creating it if missing and keeping it append-only (see [brief-contract.md](../../ask-hanster/references/brief-contract.md)).

## 2. Pre-Review Comment & Suppression Hygiene

Before handing off to `prove` and `verdict`, scan your diff and delete:
- Narration comments restating what the next line does, banner dividers, commented-out code, and workaround sermons ("do not touch", "fine for now" — reshape the code instead).
- Unexplained lint/type suppressions (`eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `# noqa`) hiding correctness or safety issues.

Keep only: legal/license headers, public API doc contracts, `shortcut: <limit>, <upgrade trigger>` deferrals, and non-obvious external dependency/platform constraints that code cannot reshape.
