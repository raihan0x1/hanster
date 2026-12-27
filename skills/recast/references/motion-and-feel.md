# Motion and Feel

Look things up here. [Landing pages](./persuade-pages.md) holds the brief. Sections 1 to 3 help when a page has several scenes. Sections 4 and 5 apply to every screen where people act. A page that looks finished in a screenshot can still feel dead.

## 1. Write the scene table first

Before code, add this table to `.recast/brief.md` (exclude `.recast/` via `.git/info/exclude` / `git rev-parse --git-path info/exclude` inside a repo, or keep it in your plan for a single-file landing page), one row per chapter.

| Chapter | What scrolling does | What the hand can do | Trade verb |
|---|---|---|---|
| Prices | Bands slide in from both sides | A band opens under the pointer or focus | cut |
| Booking | The ticket prints as it arrives | Submit tears the stub and stamps it | print, tear |

- **Verbs come from the trade.** A barber cuts, a bakery rises, a clinic squeezes a tube, a print shop goes out of register and lines up. A fade would suit any business, so it is no verb.
- At least half the chapters have a scene that scrolling plays forwards and backwards. Neighbours use different moves.
- **One direction for the brand.** If the subject drives forward, everything enters from the left. If it prints, everything comes down out of a slot. Mixed directions feel like a template.
- One focal subject carries the story (a trade object, ritual, space, or live software specimen matching the locked style). It changes with the reader's choice, and the main task happens on it.
- **One choice, every listener.** Keep the choice in one state. The scene, prices, form, button text, and ground all follow it, so picking a chair in the first screen is already half the booking.
- **Let data draw the picture.** Lit windows are free rooms. Filled seats are taken seats. The picture answers a question and stays true.
- Leave one or two chapters still, such as the form. Contrast makes the rest feel alive.

## 2. Pick the engine

| Need | Use |
|---|---|
| One or two reveals, progress lines | CSS `animation-timeline: view()` with a finished fallback |
| Several scrubbed scenes, pinning, split text | GSAP with ScrollTrigger and SplitText (`npm i gsap`, free under its own licence). Copy the files locally for an offline page |
| An object with depth, or many moving parts | One canvas with Three.js (with a clean static fallback when WebGL is absent and idempotent `webglcontextlost` cleanup) |
| State changes in an app | CSS transitions, View Transitions, or the library the project has |

```js
gsap.registerPlugin(ScrollTrigger, SplitText);
gsap.matchMedia().add({ wide: '(min-width: 861px)', calm: '(prefers-reduced-motion: reduce)' }, ({ conditions: { wide, calm } }) => {
  if (calm) return; // the HTML is already the finished page
  const scrub = (trigger, start, end, lag = 0.6) => ({ trigger, start, end, scrub: lag, invalidateOnRefresh: true });
  // the ticket prints, and is done before the reader needs the form
  gsap.fromTo('.ticket', { yPercent: -101 }, { yPercent: 0, ease: 'none', scrollTrigger: scrub('.slot', 'top 86%', 'top 25%') });
  // rows close in from opposite sides
  gsap.fromTo('.row', { xPercent: (i) => (i % 2 ? 60 : -60) }, { xPercent: 0, ease: 'none', scrollTrigger: scrub('.rows', 'top 92%', 'top 30%') });
});
```

A scrub lag of 0.4 to 0.8 seconds makes wheel steps feel continuous. Tie `ease: 'none'` to scrolling and save curves for things that play by themselves. Call `ScrollTrigger.refresh()` after fonts and images load. Phones get their own, simpler choreography, not a squeezed desktop one. Smooth-scroll libraries are optional, mouse only, and never change how far a scroll goes.

## 3. Scenes worth borrowing

Choose by verb. Never use all of them.

- **Open:** a photo grows from a slit, a circle, or a small window in the headline until it fills the screen (`clip-path`), while the image inside eases from 1.2 to 1.
- **Uncover:** the next card slides over the last, which shrinks to 0.92 and dims.
- **Line up:** offset layers, tiles, or colour plates arrive askew and lock into place.
- **Draw:** a path follows the scroll and a tool rides its tip.
- **Light up:** a statement's words go from faint to full at reading speed. Once per page.
- **Travel sideways:** a pinned row moves across and shows its position. Phones get a native swipe.
- **Count or measure:** the number changes with the object that causes it.
- **Rise:** a headline climbs out of its own line, 0.9 s, `power4.out`, lines 80 ms apart. Two or three headlines, not all of them.
- **Drift:** a strip runs with the scroll, faster when the reader is faster, and pauses on hover and focus.
- **Close:** the name comes up at the foot of the page, letter by letter. The last screen is remembered.

## 4. How controls answer

| Moment | What happens | Time |
|---|---|---|
| Press | Scale to 0.96 or a darker fill, on `:active`, before any result | 100 to 150 ms |
| Hover, pointer only | One property moves, such as an image inside its frame | 150 to 200 ms |
| Open a menu, dialog, or card | It grows from what was pressed, `cubic-bezier(.16, 1, .3, 1)` | 200 to 300 ms |
| Close | The same path, about a third faster, `cubic-bezier(.4, 0, 1, 1)` | 150 to 200 ms |
| Choose | The selected mark slides to the new option. The scene and the ground follow | 200 to 500 ms |
| A number changes | Digits roll or count. Tabular figures, no shift | 200 to 400 ms |
| Success | A moment from the trade: a stamp, a tear, a click shut. Then the next step | up to 900 ms |
| Error | A small shake beside a message that says how to fix it. Input stays | 250 ms |

- A drag follows the finger, resists past the end, and settles with a spring. Keys and buttons do the same job.
- Everything can be interrupted. A second press turns the motion around from where it is.
- Things people do a hundred times a day get no travel at all.
- Never fade every section in. It delays reading and says nothing.

## 5. If the page has this, it needs that

Behaviour people miss only when it is absent. Take the rows that apply and add them to the QA plan (or final checks for standalone landing pages).

| Has | Needs |
|---|---|
| A list that can pass 20 items | Pages or "load more", a total, position kept on Back, page in the URL |
| Search or filters | Results while typing after 200 to 300 ms, a clear button, active filters shown, a no-match state that offers a way out, state in the URL |
| Loading over 300 ms | A skeleton in the final shape. Old data stays while refreshing |
| Submit | Pending state, no double send, input kept on failure, retry, and a server key against duplicates |
| Delete | Undo when it can be undone, a named confirmation when it cannot |
| Dates or times | Free choices first, past and closed ones left out, time zone or city named, a taken slot handled |
| A phone number, code, or address | Right keyboard, `autocomplete`, paste accepted in any format |
| A long form | Labels that stay, checks on leaving a field, a draft that survives a closed tab |
| Dialogs, sheets, menus | Escape, focus kept inside and returned, swipe to close on touch, Back closes a sheet |
| Images | Space reserved, a colour or blur first, lazy below the fold |
| A sticky bar on a phone | `env(safe-area-inset-bottom)`, never over a field or the last button |
| Tables | Aligned numbers, sort shown, a readable phone layout |
| A scrollable sidebar or step list with an Add button | Pin the Add button in a sticky footer so it stays reachable without scrolling to the bottom |
| Click-to-preview or mode-switch controls | Toggle back to the default state in one click with a clear active/reset indicator and high visual separation from inactive options |
| 2–3 sub-navigation items beside a wide table or canvas | Use a thin horizontal stepper or tab bar instead of a wide vertical rail; keep primary actions above the fold and rare settings in a separate tab |
| A Kanban board or movable canvas layout | Support drag-and-drop alongside keyboard/button controls, keep completed (`Done`) titles readable without strikethrough, and verify moved positions survive page reload |

App screens also follow the table, form, and state recipes in [craft recipes](./senior-craft-recipes.md).

## 6. Watch it, don't only capture it

`page-check.mjs --landing` reports `still-page` when scrolling moves too little and `dead-press` when buttons ignore the finger. Passing shows that something moves, not that it feels good. So also:

1. Capture eight frames across each scene, 100 px of scroll apart, on one sheet. Can you tell what is happening without words? If the frames look alike, the scene is too weak. If most are blank, content waits too long.
2. Scroll fast, stop halfway, and scroll back. Nothing jumps, and stopped states still read well.
3. Press every main control twice, quickly.
4. Record frames per second during the heaviest scene. Aim for 60. Animate `transform`, `opacity`, and `clip-path`.
5. Repeat at 390px and with reduced motion. Every fact and control is still there.

*License: see [`LICENSE`](../../../LICENSE) and [`NOTICE.md`](../../../NOTICE.md).*
