# The flow map is text in Git, and the user settles every design and code difference

`/canvas` stores an app's screens and flows as Markdown in `docs/flow.md`, committed with the code. Screenshots, drawings and the board live in `.canvas/`, which stays out of Git. When a built screen no longer looks like the agreed picture, `/canvas` shows both and the user decides screen by screen whether the code or the design is right. Neither side wins automatically.

## Considered Options

- **A design file (Figma or FigCraft) as the source:** Dropped because it needs an account or an app, cannot be reviewed in a pull request, and does not record what a button calls. These tools can still be optional places to edit.
- **Code always wins:** Dropped because an accidental change would silently become the new design.
- **Design always wins:** Dropped because a deliberate improvement in code would be reported as a mistake forever.
- **Commit the screenshots:** Dropped because they grow the repository and can carry private data.

## Consequences

- Screen IDs are permanent: projects refer to them in notes, approvals and commits, so an ID is never reused or renumbered.
- A fresh clone has the map but no pictures. The board has to be photographed again before looks can be compared.
- A screen missing from the code is asked about, never deleted from the map.
