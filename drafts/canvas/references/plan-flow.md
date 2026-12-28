# Plan a change

Use this when the user pastes board notes, asks for a new flow, accepts a proposal, or starts from an idea without code. Change only `docs/flow.md` and `.canvas/`. Application code stays as it is until the flow is approved and the user asks to build it.

## 1. Find the right screens

Each pasted note starts with a screen ID. Match by ID, never by a similar name. When a note could mean two different things, ask with two or three options, say which one you recommend, and why. Apply notes that are clear without asking.

A finding worth fixing becomes a drawing too. Draw it and label it as your proposal. Do not treat it as something the user asked for.

## 2. Write the plan in the map

- **Changed screen:** keep its ID and set `Status` to `planned`. Update `Reached by` for new ways in and out.
- **New screen:** take the next free ID. `Source` is `-`.
- **New control:** add its row with `Proof` `planned`. Use `unknown` for a backend that is not decided.
- **Flow:** group the whole path in the optional `Flows` table:

```md
## Flows
| ID | Flow | Screens | Empty | Error | Approved |
|---|---|---|---|---|---|
| A1 | Refund an order | S01, S01.a, S01.b, S02, S02.a | S01.a; S02 not needed: always opened from an order | S01.b; S02.a | - |
```

`Screens` lists every screen and state in the path, including built ones it passes through. `Empty` and `Error` cover each screen with a state, or with `<ID> not needed: <reason>`. A reason is a fact about the app, not a way to skip drawing.

## 3. Draw it

Save the picture as `.canvas/plans/<ID>.png`. The photo in `.canvas/shots/` stays, so the board shows both.

- **App exists:** open the closest real screen in the running copy, change the page in the browser from a script, and photograph it at the same size. This keeps the app's real fonts, colors, and components. Reuse its classes before adding new ones.
- **No app yet:** build a small HTML page with sample content and photograph it. Follow `DESIGN.md` when there is one.
- **Visual quality:** use `recast` when it is installed. Without it, copy the spacing, type, and controls of a finished screen.

Show real content, not grey boxes. Draw the empty and error states as carefully as the main one. Keep the script or HTML beside the picture for the next round, and add `<ID>.json` for its clickable areas.

## 4. Show it and wait

Build the board. It names every screen in the flow that lacks a way in, a way out, an empty state, or an error state. Fix those, or ask when the answer is a product decision. Look at every drawing yourself, then tell the user what changed per screen ID.

Then stop. New notes mean another round.

## 5. Lock an approved flow

Approval is a message from the user that clearly accepts this flow, such as the sentence copied from the board. Silence, "looks nice", a question, or approval of a different flow is not approval. When unsure, ask.

After approval, write the date and the user's own words in `Approved`, and change its `planned` screens to `ready`:

```md
| A1 | Refund an order | ... | ... | ... | 2026-01-31 "I approve plan A1" |
```

Build the board again. It refuses `ready` when the flow is incomplete or not approved. Never write an approval yourself to get past that.

If a screen changes after approval, set it back to `planned`, set `Approved` to `-`, and ask again. If the user drops a plan, restore its earlier rows and remove only its pictures in `.canvas/plans/`.
