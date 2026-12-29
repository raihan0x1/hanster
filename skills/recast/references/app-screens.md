# App Screens

Use these four steps for new apps. For existing UI follow [SKILL.md](../SKILL.md).

## 1. Check the library

Check `.recast/references/` and `~/.recast/references/` via `INDEX.md`. If the library folder exists and is non-empty without a shortlist, use `INDEX.md` and triage [locally or with approved Jev](./audit-and-direction.md#6-reference-selection-and-comparison) (`ref-triage.mjs`).

## 2. Study the references

Only when the private reference library folder is absent or empty, use the product's own domain material and note in `.recast/brief.md` that no local reference library was present. If needed, ask for 3–5 sites alongside open style questions unless delegated. Run `ref-capture.mjs` on named pages.

Open 2–3 shortlisted matches live in a browser at desktop (1440) and mobile (390), or all available if fewer. Complete the [live study](./motion-and-feel.md#study-references-live) for each. Record in `.recast/brief.md` before building how each example works (reasoning, structure, and detail) and how to beat it, not copy it. Never clone look, branding, copy or code.

## 3. Build from evidence

Adapt structure, scale, typography and motion. Replace 100% of reference content.

Honor the [chosen style](./creative-synthesis.md#3-domain-material--atmospheric-color-synthesis). State who decides what and how often.

1. **List five real things from that work** that change when work changes: a tank, rack, berth, tray, or ticket rail. Pick the one holding the decision.
2. **Draw the thing itself**, with parts carrying live values — greenhouse beds pale or dark by soil reading, oven trays browning near ready. Use trade-specific marks.
3. **Sketch three first screens** with real content, each on a different object or axis, and capture at 1440x900. Pick the one a stranger matches to the trade with words covered.
4. **List three palettes from three objects** in that place and skip the first. Keep ground calm for all-day use; give the scene the strongest color.

Without references choose a [skeleton](./patterns-skeletons.md) by task. Use DB-01 for overview, DB-02 dispatch, DB-03 cases, DB-04 tables, DB-05 monitoring, DB-06 pipelines or DB-07 settings. Apply [density](./patterns-type-space.md) (20px padding, 12px gaps, uneven columns, one saturated focal panel) and [control timings](./patterns-motion.md). Ban system fonts and the default title-left/card-right hero.

### Six demands

1. **One scene holds the state.** It fills at least half of desktop screen 1 with real items, not decoration. Everything else is smaller.
2. **Trouble shows in three seconds.** Stopped, late or short items differ by color, shape and position inside the scene. One headline names the top urgency and offers its action (or says what's next).
3. **Numbers have a body.** Set 2–3 key figures large, each joined to a mark in the trade's own unit (trays, crates, seats) and compared against a target, normal day, or time left. Plain bars beside numbers don't count.
4. **The scene is the control.** Click, drag or drop on it to do the main job; details open beside it keeping the scene visible. All actions work by keyboard.
5. **Change is visible.** After an action the object moves, fills or empties, figures roll, and the next item steps up, with Undo. Reduced motion changes only end state.
6. **One shape runs through it, quietly.** Status marks, chart marks and active controls share one trade form ([signature shape](./creative-synthesis.md#signature-shape)). Text, tables and fields stay plain.

**Supporting facts stay small.** Show only rows needing a decision; open the rest on demand. Give neighbouring areas distinct forms. Use tables for comparison. Skip KPI card rows and tinted icon boxes.

### What people must be able to rely on

- Figures add up: Totals equal their rows before and after every action from one source.
- 0, 1, 10 and 80 items work with the longest real name; empty screens say how to add the first item.
- Pending, failure keeping input, retry, success and undo work and survive reload.
- On mobile the scene redraws for the width so status shows without scrolling sideways.
- Search sits with what it searches; text >= 13px, touch targets >= 44px, every status has a word.
- Every control works by keyboard and answers the press. See [motion and feel](./motion-and-feel.md) for lists, dates, uploads and timing; [craft recipes](./senior-craft-recipes.md) for menus and dialogs.
- Sample data is labelled; unconnected parts are stated.

If the folder is empty, build `index.html` offline with bundled fonts. Otherwise keep previews under `.recast/` per [design before code](./design-before-code.md). Say what needs a server and offer it next.

## 4. Compare and verify

Capture screen 1 and the full page, then [verify it in motion](./motion-and-feel.md#6-verify-it-in-motion) with `motion-capture.mjs` including reduced motion. Capture a recording or frame sequence across scroll and key interactions on desktop and mobile.

- **Glance test.** Shrink screen 1 to 360px wide. Can you still tell the trade, trouble and main figure? If not, raise size, contrast or shape.
- **Swap test.** Swap the words to another trade. If it still fits, the scene is a generic layout — return to section 1.
- **Form count.** Name each area's form; if two neighbours match, change one.
- **Reference & AI-slop check.** Before saying done, compare the build against references with `compare-sheet.mjs` at 1440 and 390. Match or beat layout boldness, scale, typography and motion feel. Check [slop traits](./slop-traits.md) and write down in `.recast/brief.md` where it still looks like AI slop and where motion or UX still feels unconsidered or generic. With no reference, verify in your frames: the primary task is visible within 5 seconds, one distinctive trade shape does a job, and empty, error, and loading states are clear.

Fix gaps and recapture for **at least two such rounds**, then explicitly flag any remaining gaps before presenting.

### Final checks

```sh
node <skill-dir>/scripts/page-check.mjs index.html
```

Fix every failure. Reviews need a fix or a stated reason. Then do the main job yourself at both widths: act, undo, reload, search, and add up the totals.

*License: see [`LICENSE`](../../../LICENSE) and [`NOTICE.md`](../../../NOTICE.md).*
