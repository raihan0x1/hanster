# Build a flow and handle differences

Photos live in three folders. `.canvas/shots/` is the look the user agreed to. `.canvas/plans/` is a drawing. `.canvas/new/` is how the app looks right now.

Take every photo with the same browser, window size, and sample data, and freeze the clock and animations. Then an unchanged screen gives an identical file, and only real changes are reported. When a photo differs only by time, order, or random data, fix the sample data and take it again.

## Build an approved flow

Start only when the board script lists screens as `Ready to build` and the user asked for the code. It names what is left, so an interrupted build continues from there. Look at the code first: part of a `ready` screen may already be written.

1. Before editing, photograph the built screens that share files with this flow into `.canvas/new/` and build the board. Settle existing differences first, so they are not mixed with your own.
2. Change only the screens of this flow. Use `forge` for behavior and `recast` for the look when they are installed. The drawing sets layout, words, and states. The app's own components set the rest.
3. When the plan cannot be built as drawn, stop at that screen, explain why, and redraw it. Do not quietly build something else.
4. Run the flow in the app from entry to end, including its empty and error states. Use `prove` when it is installed. Change `Proof` from `planned` to `clicked` only when the real request matched. Fill in `Handler`, `Backend`, `Data`, and `Source`.
5. Set each finished screen to `built`, photograph it into `.canvas/new/` with its areas, and compare it with the drawing yourself. Then let the photo replace the drawing:

```bash
node <skill-dir>/scripts/board.mjs <project> --accept S02,S02.a
```

6. Photograph the screens from step 1 again. A difference there means the change leaked out of the flow. Undo it or ask.

Save the map after each screen. Report which screens were built, what was clicked, and what still differs from the drawing.

## Handle code that changed

1. Find what changed since the map was last saved: `git log -1 --format=%H -- docs/flow.md`, then `git diff --name-only <that commit>` plus uncommitted files. Without Git history, check every built screen.
2. Photograph each built screen that uses those files, directly or through shared parts, into `.canvas/new/` and build the board. The script says which screens differ and which are the same.
3. **Same look:** do not report a design difference. When a handler, request, or backend of a control changed, correct its row and click it again.
4. **Different look:** tell the user what moved or changed on each screen, open the board, and offer two answers per screen. Recommend one and say why. Wait for the answer. The user can also answer on the board and paste the copied notes.
   - **The code is right:** update the rows, then run `--accept <ID>`.
   - **Go back to the design:** change the code until the photo matches `.canvas/shots/<ID>.png` again. Touch only what differs.
5. **A mapped screen is gone from the code, or the code has a screen the map lacks:** ask about each one before changing the map. Until then keep the row and its photo, and record a finding. Never delete either side to make them match.

`.canvas/` is local. On a computer without the agreed photos, say that looks cannot be compared, and compare only the rows of the map.
