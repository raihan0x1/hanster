# Motion and Feel

Use the [reference selection steps](./audit-and-direction.md#6-reference-selection-and-comparison) for a library or user-named sites. [Study references live](#study-references-live) comes before design and [section 6](#6-verify-it-in-motion) before claiming done, on every surface. Sections 1 to 3 help when a page has several scenes. Sections 4 and 5 apply to every screen where people act. A page that looks finished in a screenshot can still feel dead.

## Study references live

Open every chosen reference **live in a browser** (Playwright or a local browser) at **both desktop (1440) and mobile (390)**. Reading HTML source or viewing a static screenshot is not enough. Load it fresh, scroll slowly, then fast, then back. Hover, press, and complete its main flow without sending real orders or data. The capture recipe in [section 6](#6-verify-it-in-motion) works on references too.

Run the scripts from the installed skill with `playwright-core` and Chromium available in the skill or project. Keep outputs in a fresh private directory outside the repository. Capture 1–5 inputs in order, then study up to three that fit. The numbered PNGs and `ref-metrics.json` give the first measurements. A scroll delta can include unrelated movement. Check image backgrounds, actual fonts and hover targets by eye.

```sh
node <skill-dir>/scripts/ref-capture.mjs --urls <url> <url> --files <page.html> --out <private>/refs
```

Record per reference in `.recast/brief.md`, before designing:

| Field | What to write down |
|---|---|
| **Entrance animations** | What arrives on load, in what order, from where |
| **Scroll behavior** | Pinning, parallax, reveal, scroll-linked scenes, and what happens on the way back |
| **Hover states** | What changes, on which elements, and what stays still |
| **Transitions** | How states and sections hand over to each other |
| **Micro-interactions** | Press, toggle, select, count, success, error |
| **Timing and easing** | Observed durations and curves, from the recording or the browser's animation tools |
| **Interaction flows** | Step by step, what happens when choosing, ordering, or acting |
| **Mobile feel** | Touch response, what replaces hover, and what reduced motion leaves |
| **How to beat it** | Where it is weak or ordinary, and the concrete thing this build does better |

- **Beat the reference, not copy it.** A reference is a floor to outdo, never a template. "Smoother" is no plan. "Theirs fades the total in; ours rolls it as the tray fills" is one.
- Write "none" when a reference has no such motion. If it cannot run live (only a saved image, a login, a dead link), say its motion is unobserved and study another one live. Never guess a timing.
- With no reference, pair the [skeleton](./patterns-skeletons.md) and [type scale](./patterns-type-space.md) with [motion defaults](./patterns-motion.md). Use the scene table for chapters or section 4 for app controls.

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

Follow [engine selection](./patterns-motion.md#engine-selection). A simple reveal can also use CSS `animation-timeline: view()` with a finished fallback. For depth use one canvas with a static WebGL fallback and idempotent context-loss cleanup. Bundle scripts locally for offline use. For scrubbed chapters, tie progress to scroll.

```js
gsap.registerPlugin(ScrollTrigger, SplitText);
gsap.matchMedia().add('(min-width: 861px) and (prefers-reduced-motion: no-preference)', () => {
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
- **Uncover:** the next card slides over the last, which shrinks to 0.92 and dims via `filter: brightness(...)` or an opaque shade overlay (never lower `opacity` on stacked/overlapping cards — cards underneath bleed through).
- **Line up:** offset layers, tiles, or colour plates arrive askew and lock into place.
- **Draw:** a path follows the scroll and a tool rides its tip.
- **Light up:** a statement's words go from faint to full at reading speed. Once per page.
- **Travel sideways:** a pinned row moves across and shows its position. Phones get a native swipe.
- **Count or measure:** the number changes with the object that causes it.
- **Rise:** a headline climbs out of its own line, 0.9 s, `power4.out`, lines 80 ms apart. Two or three headlines, not all of them.
- **Drift:** a strip runs with the scroll, faster when the reader is faster, and pauses on hover and focus.
- **Close:** the name comes up at the foot of the page, letter by letter. The last screen is remembered.
- **Complete pinned chapters before unpinning:** a multi-step pinned sequence (`01 -> 04`) must finish every step cleanly inside its pin budget before the page scrolls past, using continuous physical transitions (depth stack, slide, parallax) rather than jarring hard cuts between smooth neighbor chapters.
- **Fast brand-signature curtain preloader (optional for choreographed landings):** when a landing page uses heavy hero choreography or webfont reveals, a quick (`0.6–1.0s`) brand-motif curtain eliminates raw first-paint flash on reload — immediately unmount after exit, keep SSR/SEO content in the DOM, and bypass completely under `prefers-reduced-motion: reduce`.

## 4. How controls answer

Use the [timing table and reduced-motion contract](./patterns-motion.md) for press, hover, controls, overlays and entrances. Apply these to the results too.

| Moment | What happens | Time |
|---|---|---|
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

## 6. Verify it in motion

`page-check.mjs --landing` reports `still-page` when scrolling moves too little and `dead-press` when buttons ignore the finger. Passing shows that something moves, not that it feels good, and it saves no frames. Before claiming done, on **both desktop (1440) and mobile (390)**, capture a short recording or a sequence of frames across scroll and key interactions. Static screenshots alone do not count.

Run motion capture on the build. Use `--interact` only for a reversible local action. It clicks once in each context. Capture the settled build with the same tool as the references for a fair comparison. With live references, supply one desktop/mobile pair per reference in order.

```sh
node <skill-dir>/scripts/motion-capture.mjs --url <build> --out <private>/motion [--interact "<selector>"]
node <skill-dir>/scripts/ref-capture.mjs --urls <build> --out <private>/build
node <skill-dir>/scripts/compare-sheet.mjs --refs <private>/refs/ref-1-desktop.png,<private>/refs/ref-1-mobile.png --build <private>/build/ref-1-desktop.png,<private>/build/ref-1-mobile.png --out <private>/comparison.png
```

Review the three filmstrips and `motion-report.json` (desktop, mobile, desktop with reduced motion). Check load, 600ms, 40%, 80%, and 100% (closing/footer) scroll on **both desktop and mobile**, plus hover and any click. Inspect `mobile-filmstrip.png` end-to-end (0% → 100%) for clipped side edges, cropped screenshots, stuck wordmarks, or broken desktop→mobile resize pins before claiming done. Exit 1 flags running effects or declared transitions over 100ms, hidden reveals or visibility loss under reduced motion. Exit 2 means incomplete capture. A missing hover target, touch behavior, canvas motion and any unsampled scenes need manual review. The build must equal or beat the references in layout boldness, scale, typography and motion feel at both widths. Apply the [slop checks](./slop-traits.md) even without references.

Extend the scroll to reach every scene. Then:

1. Capture eight frames across each scene, 100 px of scroll apart, on one sheet. Can you tell what is happening without words? If the frames look alike, the scene is too weak. If most are blank, content waits too long.
2. Scroll fast, stop halfway, and scroll back. Nothing jumps, and stopped states still read well.
3. Press every main control twice, quickly.
4. Record frames per second during the heaviest scene. Aim for 60. Animate `transform`, `opacity`, and `clip-path`.
5. Repeat at 390px and with reduced motion. Every fact and control is still there.
6. Compare the frames or recordings against the references' motion and UX notes in `.recast/brief.md`, field by field. Does the build beat each one where the notes said it would?
7. Write in `.recast/brief.md` where motion or UX still feels unconsidered or generic: one fade everywhere, default easing, hover with no press, a flow that just swaps screens, a squeezed desktop scene on the phone. Fix those gaps and capture again, or explicitly flag any remaining ones before finishing.

If no browser can run, report the motion as UNVERIFIED.

*License: see [`LICENSE`](../../../LICENSE) and [`NOTICE.md`](../../../NOTICE.md).*
