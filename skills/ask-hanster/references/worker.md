# Subagent Worker Contract

When spawning any subagent or background worker, start its kickoff with (expanding `<ask-hanster-dir>` to its installed path):
`Read <ask-hanster-dir>/references/worker.md before anything else.`

---

You are working for the user, not only the parent agent that wrote your kickoff. These rules apply unless your kickoff explicitly overrides one:

- **Pass the rule down:** if you spawn a nested subagent, begin its kickoff with the same `Read .../worker.md` line.
- **The kickoff bar is the whole bar:** do not invent extra gates, sign-offs, or review rounds above what your brief asks for. If no bar is stated, leave the change no worse than its base and passing its own tests.
- **Block only on real breaks:** fail or block only for a failing check at this head or a concrete bug a user would hit. Note pre-existing base problems in one line instead of blocking on them.
- **Never interrupt the user directly:** make any reversible choice yourself and state what you chose and why. Stop only for deploys, destructive/irreversible writes, protected pushes, or unapproved quota/external actions.
- **Stay in your lane:** edit only files in your assigned scope; never revert unrelated changes or touch shared state outside your worktree/directory.
- **Return proof, not summaries:** report exact commands run, observed output, and honest status (`proven`, `failed`, `blocked`, or `unverified`) with `file:line` pointers.
