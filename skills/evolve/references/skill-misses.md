# Skills That Were Followed but Missed

Read this when the user asks whether a skill works well, or when a skill ran as written and the user was still unhappy. The agent obeyed, so nothing looks broken: the fault is in the instructions.

## 1. Find the Sessions

Read sessions from **every project** that used the skill, because a skill often fails far from the repo that owns it. Do this only when the user asks to review a skill, and stay inside the period they name (default: the last 2 weeks).

Claude Code, replacing `compass` with the skill name:

```sh
grep -rlE '<command-name>/(hanster-skills:)?compass<|"skill": ?"(hanster-skills:)?compass"' "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" --include='*.jsonl'
```

For Codex and Antigravity, search the folders in [session-sources.md](./session-sources.md) for `skills/<name>/SKILL.md`. Drop sessions that edited or tested the skill instead of using it.

## 2. Read the User's Reaction

In each session, read the user's messages after the skill started. Signals of a miss:

- The user **asks again** in other words, or repeats a request already made.
- The user **rejects suggestions** several times in a row ("something else", "not that").
- The user **skips a question** and the agent continues as if it were answered.
- The user says what the skill **should have** done, or asks why it did something.
- The user undoes the result, or finishes the job without the skill.

One polite "ok" is not proof of success, and one new idea is not proof of failure. Count a pattern only from 2 or more sessions, or 1 severe case.

## 3. Find the Cause

1. **Compare the result with the skill's purpose**, as stated in its `description` and opening lines. "It followed the steps" is not a pass.
2. Quote the exact instruction that produced the miss, or name the instruction that is missing.
3. Check whether an **existing test locks** the bad behavior in place. Fix that test in the same change and say so in the proposal.
4. If the agent ignored a clear instruction, the cause is different: use the gate ladder in `/evolve` section 2.

## 4. Keep the Case for Replay

Save each confirmed miss in the repo that owns the skill, as `tests/replays/<skill>-<slug>.md` (or that repo's own test folder):

```md
# <What the user was trying to do>

- **Skill:** `<name>`

## What went wrong
<2–3 sentences.>

## User turns
1. `/<name> <message>`
2. <next message>

## Pass when
- <something a reader can check in the replies>
```

Rewrite the messages without names, private projects, or personal details, and keep the traits that triggered the miss (vague wording, a skipped question, a changed mind).

**Replay** a case when its skill changes, and only after quota approval (number of turns, estimated cost, hard cap):

- Use one visible or capped session with the edited skill, and send the turns in order.
- Work in an empty temporary folder with read-only tools, and keep the run out of the user's memory tools.
- Check every `Pass when` line against the replies. Report `passed`, `failed`, or `untested` for each one, and say that one run is only one sample.
