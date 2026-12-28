---
name: canvas
description: Map an app's screens, states, and flows from its code in any stack, trace what each button calls down to the data it touches, prove the trace by clicking the running app, and draw it all on one offline board. Turn notes and ideas into planned screens the user can approve before coding.
disable-model-invocation: true
---

# Canvas

Answer in the user's language, in plain words. Show how the app moves from screen to screen and what happens behind each button, so gaps are found before more code is written.

Write the result to `docs/flow.md` using [flow-map.md](./references/flow-map.md), then build the board from it. Leave application code untouched until the user approves a flow and asks for it.

When the user pastes board notes, wants a change or a new flow, or approves one, follow [plan-flow.md](./references/plan-flow.md). When an approved flow should become code, or the code changed since the last board, follow [build-flow.md](./references/build-flow.md).

## 1. Find the surface

1. Read the project docs, start command, and entry points. Name the UI and backend stack from the files, not from the folder name.
2. **No code yet:** when an idea is already agreed, plan it with [plan-flow.md](./references/plan-flow.md). When it is still vague, suggest `/compass` and stop.
3. **No screens** (library, CLI, API only): say so, suggest `xray` for a code walkthrough, and stop without creating a map.
4. **`docs/flow.md` exists:** keep every ID and finished row. When screens are `ready`, or code changed since the map was last saved, start with [build-flow.md](./references/build-flow.md). Otherwise continue from the unfinished part.

## 2. List every screen, then pick one flow

List all screens first: routes, server templates, client-side views, dialogs, and pages served by a separate entry point. One row each is enough.

**More than about 20 screens:** group them in the optional `Modules` table from [flow-map.md](./references/flow-map.md), using the app's own menu. Build the board from the list alone, show it, and ask which module to draw first. Recommend one and say why. Then trace and photograph only that module. A later session adds the next one: append rows, and leave the finished module's rows and IDs as they are.

Trace one complete flow at a time, from entry to a finished task. Use the flow the user named. Otherwise recommend the main one and say why. Ask only when two flows are equally central.

For each screen in that flow, look for the states the code can produce: empty, loading, error, access denied or expired session, and success. Record a state the user can reach but the UI never explains as a finding.

## 3. Trace each control

Follow the code from the control to its effect. Search for the handler instead of guessing from names:

- **Trigger:** inline handler, listener on a parent element, form action, link, shortcut, or timer.
- **Request:** HTTP, WebSocket message, server action, or desktop command. Record the method and path, or the message name.
- **Backend:** the route registration, then the function that does the work, including access checks.
- **Data:** the table, store, file, queue, or outside service it reads or changes. Include side effects the button does not mention.
- **After:** what reloads, where the user lands, and what appears on failure.

Give the same control its own row in each state where it does something different. Give polling and timers a row too.

Give the file and line for each hop—get exact line numbers from `grep -n` or a numbered read instead of counting lines by hand. Write `unknown` when the code does not settle it.

## 4. Prove it by clicking

Run a copy of the app with sample data on a local port. Never use production settings, real accounts, or a shared database. Block requests to outside hosts, because some apps fall back to a production address. When a state needs a long wait or a missing setting, change only that setting in the copy and say so.

For every traced control, click it in a real browser, record the request it sends, and compare it with the map. Do not count a polling request as the result of a click.

- Match: `Proof` is `clicked`.
- Mismatch: read the code again, fix the row, and click again.
- Cannot run or reach it: `Proof` stays `read`. Say what blocked it.

A click proves the request. To claim the backend or data was checked, also compare the stored value before and after. When other users are connected, check what they receive.

Then open each recorded state, and make each control that changes data fail once. Check that the user is told and can try again. Mark a finding that was not reproduced as read from code.

## 5. Draw the board

Run this first. It keeps `.canvas/` out of Git before any image exists:

```bash
node <skill-dir>/scripts/board.mjs <project> --init
```

Photograph every recorded state from the running copy at normal scale, using sample data only. Save it as `.canvas/shots/<ID>.png`. Beside it, save the clickable areas as `<ID>.json`, in percent of the image, with labels copied exactly from `Control` or `Reached by`:

```json
{ "Cancel order": [62.5, 40, 12, 5] }
```

The four numbers are left, top, width, and height. Measure them before and after the photo, and repeat when they differ, because a list that refreshes moves the buttons.

```bash
node <skill-dir>/scripts/board.mjs <project> --lang <en|id>
```

Use `id` for an Indonesian speaker, otherwise `en`. The script stops on a broken map and names each line: fix the map, not the script. Look at its notes too, since a skipped area means a label that does not match. Open `.canvas/board.html` in a browser and look at it before showing the user. It works without a server or internet, and it contains the images, so sharing the file shares them.

## 6. Report

Save `docs/flow.md` after each screen so an interruption loses little. Then tell the user:

- where the board is, that a click on a screen opens it, and that the dark button under a screen unfolds its other states,
- how many controls were clicked, only read, or `unknown`,
- side effects and gaps worth fixing, each tied to a screen ID,
- what was not covered.

Offer to draw the fixes as planned screens. Stop there, and wait for the user before changing the app.

End with `Next: recast` for a screen problem, `forge` for behavior, `/compass` when the flow itself is undecided, or `Next: Done`.
