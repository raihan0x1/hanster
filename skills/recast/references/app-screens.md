# App Screens

For a **new** dashboard, console, store tool or other `Operate` screen with no existing UI. **This file is the whole brief.** Open another reference only where a line here points to it. For an existing app, follow the phases in [SKILL.md](../SKILL.md).

## 1. Find the scene

Write one sentence: who looks at this, how often, and what they decide. Then find the picture that answers it.

1. **List five real things from that work** that change when the work changes: a tank, a rack, a berth, a tray, a rail of tickets. Pick the one that holds the decision.
2. **Draw the thing itself**, with its parts carrying live values. A greenhouse shows its beds from above, each as dry or wet as the soil reading. An oven rack shows its trays, browner as they near ready. A timeline, board, table or map is a layout any trade could use, so it only counts once the marks on it are drawn from this trade.
3. **Sketch three first screens** with real content, each on a different object or axis, and capture each at 1440x900. Do this even when the user said to just build it, since the first idea is the one everybody gets. Pick the one a stranger could match to the trade with the words covered.
4. **List three palettes from three different objects** in that place and skip the first that came to mind. Keep the ground calm for all-day use, and give the scene the strongest color.

If the user named a style, use it: `daylight-cards`, `workbench` or `telemetry` from [color and style](./creative-synthesis.md#3-domain-material--atmospheric-color-synthesis). Check `.recast/references/` and `~/.recast/references/` for a match, starting with `INDEX.md` when present.

State the scene in one sentence before building, such as "the greenhouse from above: thirsty beds pale, and tapping one waters it."

## 2. Six demands

1. **One scene holds the state.** It fills at least half of the first desktop screen and shows real items, not decoration. Everything else is smaller than it.
2. **Trouble shows in three seconds.** What is stopped, late or short differs by color, shape and position, inside the scene. One headline names the most urgent thing and offers the action. With no trouble, say what is next.
3. **Numbers have a body.** Set the two or three figures that matter large, each joined to a mark that counts in the trade's own unit, such as trays, crates or seats. Compare each with something: a target, a normal day, the time left. A plain bar beside a number doesn't count.
4. **The scene is the control.** Click, drag or drop on it to do the main job. Details open beside it and keep the scene in view. The same actions work from the keyboard.
5. **Change is visible.** After an action the object moves, fills or empties, the figure rolls, and the next item steps up, in 150 to 400ms. Offer Undo. With reduced motion, only the end state changes.
6. **One shape runs through it, quietly.** Status marks, chart marks and the active control share one form from the trade. Follow [signature shape](./creative-synthesis.md#signature-shape). Text, tables and fields stay plain.

**Supporting facts stay small.** Show the few rows that need a decision and open the rest on demand. Two long lists of identical rows under a banner is the default dashboard, so give neighbouring areas different forms: a shelf, a slip, a gauge, a short list. Use a table where people compare many rows. Skip a KPI card row and tinted icon boxes.

## 3. Watch it and raise it

Capture the first screen and the whole page at 1440 and 390, plus the scene before, during and after the main action. Put them on one sheet beside any reference's. Then:

- **Glance test.** Shrink the first screen to 360px wide. Can you still tell the trade, the trouble and the main figure? If not, raise size, contrast or shape.
- **Swap test.** Change the words to another trade. If the screen still works, the scene is a layout, not a drawing. Go back to section 1.
- **Form count.** Name each area's form. If two neighbours match, change one.

Fix the three largest gaps and capture again. **Do at least two such rounds.** The first version is never the one to show.

## 4. What people must be able to rely on

- Figures add up. Totals equal their rows before and after every action, and one source feeds them all.
- 0, 1, 10 and 80 items work, with the longest real name. Empty screens say how to add the first item.
- Pending, failure with input kept, retry, success and undo all work. Work survives a reload.
- On a phone the scene is redrawn for the width, so status shows without scrolling sideways.
- Search sits with what it searches. Text is at least 13px, targets at least 44px on touch, and every status also has a word.
- Every control works by keyboard and answers the press. For lists, dates, uploads and timing, see [motion and feel](./motion-and-feel.md). For menus and dialogs, see [craft recipes](./senior-craft-recipes.md).
- Sample data is labelled, and the screen says what isn't connected yet.

If the folder is empty, build `index.html` there, working offline from a double click with bundled fonts. Otherwise keep the preview under `.recast/` as in [design before code](./design-before-code.md). Say what still needs a server and offer it next.

## 5. Check last

```sh
node <skill-dir>/scripts/page-check.mjs index.html
```

Fix every failure. Reviews need a fix or a stated reason. Then do the main job yourself at both widths: act, undo, reload, search, and add up the totals.

*License: see [`LICENSE`](../../../LICENSE) and [`NOTICE.md`](../../../NOTICE.md).*
