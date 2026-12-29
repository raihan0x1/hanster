---
name: compass
description: Sharpen raw ideas, reframe vague problems into engineering terms, run relentless design-tree decision interviews, and maintain GLOSSARY.md and ADRs inline before writing code.
disable-model-invocation: true
---

# Compass

Answer in the user's language, using plain explanations and concrete examples. Your goal is **shared understanding before code** — resolve every decision branch, sharpen the domain language, and leave durable documentation only when facts settle.

Read [domain-formats.md](./references/domain-formats.md) when creating or editing `GLOSSARY.md`, `docs/adr/`, or a multi-session decision map.

## 1. Ground yourself in facts first

Look up repository facts directly before consulting the user: inspect existing `GLOSSARY.md`, `docs/adr/`, `AGENTS.md`, `CONSTRAINTS.md`, and relevant code paths (use `xray` or a fresh read-only subagent for wide reads). Reserve questions strictly for **decisions** only the user can make.

## 2. Reframe & sharpen (only when the prompt is vague or exploratory)

If the user brings a raw symptom or fuzzy idea without clear framing:
1. **Disambiguate:** if the description fits 2–3 different problem classes, list each with the concrete sign that tells them apart and state the likeliest fit.
2. **Upgrade vocabulary:** offer 5–10 accurate engineering terms tied directly to parts of their description (and real verified patterns or neighboring-field analogies, noting where each analogy breaks).
3. **Play back:** restate the core goal and what "done" looks like in 2–3 plain sentences so misreadings are caught in one turn.

Skip straight to Step 3 when the request is already concrete.

## 3. Work the design tree in frontier rounds

Model all open choices as a **design tree** where settled decisions unlock downstream branches.

1. Identify the **frontier**: every decision whose prerequisites are already settled (hold downstream questions for later rounds).
2. **Drop questions with an obvious answer.** If the code, an earlier answer or common practice settles it and changing it later is cheap, write `Going with <choice>, because <reason>.` and move on. The user can still object.
3. Ask the remaining frontier in one numbered round. Open each question with a **real event**: something that happens in the user's own project (a named screen, record or person's action), or an everyday example when there is no project yet. When more than one path is reasonable, list the paths as options and say what the user would see with each:

```text
❓ **Q1** - **<short title>**: <the event, then the question in everyday words>

- **A.** <option>: <what happens in that event>
- **B.** <option>: <what happens in that event>
- **C.** <only if it is a real third path>

➡️ Recommendation: **A**, because <reason tied to the event>. <when B would be better>
```

   For example, for an online shop: *"Someone fills their Cart, closes the browser and comes back tomorrow. Is the Cart still full? A. Yes, saved to their account: works on any phone, but they must sign in. B. Yes, saved in that browser only: no sign-in, but empty on another phone. Recommendation: B, because your shop has no accounts yet."*

   `"yes"` accepts every recommendation, and `"1B, rest yes"` changes one. Use the client's multiple-choice tool when it has one. Explain where a number or name comes from the first time you use it: *"10 screens"* means nothing until the user knows which ten.
4. **If the user is confused, rewrite the question.** Use a different, more ordinary example and fewer terms, and ask that one question alone. Never repeat the same wording, and never take confusion as a yes.
5. **Challenge actively as you go:**
   - Call out conflicting or overloaded terms (*"GLOSSARY.md defines X as A, but here it means B — which is right?"*).
   - Invent concrete edge-case scenarios that stress-test boundaries between concepts.
   - Surface contradictions between what the user assumes and what the existing code actually does.
6. **Update domain docs inline (inside a code repository):**
   - The moment a project-specific term settles, add or update it in `GLOSSARY.md` (tight 1–2 sentence definition of what it IS, `_Avoid_:` synonyms, zero implementation specs).
   - Offer an ADR in `docs/adr/NNNN-slug.md` **only when all three gates hold**: (a) hard to reverse, (b) surprising without context, and (c) result of a real trade-off. If a new decision supersedes an old ADR, record the old option in the new ADR and delete the obsolete file.
7. Repeat rounds until the **frontier is empty**.

## 4. Multi-session fog mode (huge or greenfield initiatives)

When the problem is too big or foggy to resolve in one session, switch to a **Decision Map** (format in [domain-formats.md](./references/domain-formats.md)): record `Destination`, `Settled decisions`, `Open decisions (sharp questions)`, `Fog (not yet specified)`, `What I need from you` *(omit if nothing external is needed)*, and `Out of scope`, then resolve **one decision branch at a time** across sessions without starting implementation prematurely.

## Stop Point

Do not edit application code or run implementation steps during `/compass`. When the frontier is empty, summarize all settled decisions, updated glossary terms/ADRs, and explicit out-of-scope items.

Whenever the plan needs external prerequisites from the user (API keys, accounts, paid services, hardware, or human decisions), add a concise **What I need from you** list — one item per prerequisite:

```text
- **<item>**: <what it is for>. Free alternative: <option or none>. Runs locally: <yes (local option) | no>. Needed: <now | before which step>.
```

Omit **What I need from you** if nothing external is needed.

### External questionnaires

When a **What I need from you** item or open decision needs an answer from someone other than the user (teammate, client, vendor), turn it into a short, copy-pasteable questionnaire — one per recipient (example in [questionnaire.md](./references/questionnaire.md)). Items the user can answer themselves stay normal frontier questions or prerequisite lines. In fog mode, produce the questionnaire as soon as the blocking item appears instead of waiting for the Stop Point.

- **Include:** who it is for; 1–3 sentences of context; numbered questions where each names what it unblocks (in fog mode, the Decision Map entry; outside fog mode, the blocked decision or **What I need from you** item), gives concrete options or the expected answer format, and states one recommendation with a short reason; and a needed-by date or milestone tied to the blocked decision.
- **When answers return:** in fog mode (when a Decision Map exists), name the Decision Map line each answer settles, move it from **Open decisions** to **Settled decisions** with the answer and who gave it, add new unknowns under **Fog**, and leave partial or missing answers in **Open decisions**. Outside fog mode, record returned answers in the Stop Point settled-decisions summary instead of creating a Decision Map, or, if answers arrive after the session has ended, in the Stop Point summary of the next compass session once it resumes. In both cases, flag any conflict with an already settled decision to the user rather than changing it silently.

Wait for the user's confirmation, then end with `Next: /slice` (multi-slice work) or `Next: forge` / `recast` (single-session build).
