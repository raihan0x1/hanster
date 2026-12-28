# Flow map format

One file per project: `docs/flow.md`. Keep the headings and column names in English so tools can read them. Write the cells in the user's language.

```md
# Flow map: <App>

## Screens
| ID | Screen | Reached by | Route | Source | Status |
|---|---|---|---|---|---|
| S01 | Orders | open the app | /orders | orders.html | built |
| S01.a | No orders yet | S01 > no data | /orders | orders.js:40 | built |
| S02 | Order detail | S01 > Open | /orders/{id} | detail.html | built |

## Actions
| Screen | Control | Handler | Request | Backend | Data | After | Proof |
|---|---|---|---|---|---|---|---|
| S02 | Cancel order | onCancel (detail.js:12) | POST /orders/{id}/cancel | cancelOrder (orders.go:88) | writes orders, refunds | S01, list reloads | clicked |

## Findings
| ID | Screens | Problem | Proposal |
|---|---|---|---|
| F1 | S01.b | A server error looks like an empty list | Show the error and a retry button |
```

## Rules

- **ID:** `S` plus at least two digits for a screen, with a letter suffix for a state of that screen. Never reuse or renumber an ID.
- **Reached by:** `<screen ID> > <what the user does or what happens>`. Use plain text for a way in from outside the app. Separate several ways in with `;`. Every ID named here must exist. Write `unknown` when nothing leads there, and the board marks it. For a menu that is on every screen, write `app menu > Orders` once as plain text instead of one arrow from each screen.
- **Status:** `planned`, `ready`, or `built`. A screen that exists in code is `built`, until a change to it is planned.
- **Control:** put polling in parentheses, such as `(every 3 seconds)`.
- **After:** start with the screen ID where the user lands, so the board can take them there.
- **Request:** use `-` when the control only changes the screen.
- **Data:** start with `reads` or `writes`. Name the store the project uses.
- **Proof:** `clicked` when the real request matched, `planned` for a control that does not exist yet, otherwise `read`.
- **Flows:** an optional table for planned work. See [plan-flow.md](./plan-flow.md).
- **Modules:** an optional table for a large app. List whole screens, each in one module. States come along with their screen. The board then shows one module at a time.

```md
## Modules
| ID | Module | Screens |
|---|---|---|
| M1 | Orders | S01, S02 |
```

- Write `unknown` instead of a guess. Escape `|` inside a cell as `\|`.
