# Motion tokens

Choose by the job the movement does. Across 48 leading landing pages, 12 dashboards and 40 components, the median computed CSS transition was 350ms on landing pages and 200ms on components. Landing timelines measured 950ms at the median (middle half 500–1100ms). Use these narrower starting ranges for individual interactions.

| Action | Duration | Curve | Behavior |
|---|---|---|---|
| Press | 100–140ms | `cubic-bezier(0.2, 0.8, 0.2, 1)` | Scale to 0.97 on contact. Frequent hotkeys (100+/day) take 0ms. |
| Hover | 180–240ms | `cubic-bezier(0.2, 0.8, 0.2, 1)` | On precise pointers pair a small move with an ink or surface change. Mirror meaning on focus. |
| Control | 240–350ms | `cubic-bezier(0.16, 1, 0.3, 1)` | Move a tab marker or switch. Let a second input reverse it. |
| Overlay | 280–380ms in, 180–240ms out | `cubic-bezier(0.32, 0.72, 0, 1)` | Open from the trigger and return about 30% faster. |
| Wipe | 550–750ms | `cubic-bezier(0.7, 0, 0.2, 1)` | Pass from one chapter to the next with an image mask. |
| Reveal | 650–950ms | `cubic-bezier(0.16, 1, 0.3, 1)` | Use transform and opacity on a hero entrance or scroll reveal. |
| Bounce | 400–550ms | `cubic-bezier(0.3, 1.6, 0.5, 1)` | Reserve overshoot for tactile objects. Keep forms and tables steady. |

Stagger related lines or items **70–120ms** apart. Cap the last start delay at **500ms** by grouping long lists. 33/48 landing pages staggered elements, with a median interval of 100ms (middle half 80–160ms).

## Engine selection

- Start with CSS transitions and IntersectionObserver (28/48). Render the final readable state first. Enhance a working page after the observer attaches.
- Use GSAP (24/48) with ScrollTrigger (18/48) for two or more pinned, synchronized or scrubbed chapters. Map scrub progress linearly to scroll. Apply curves to independent motion. See the [scene table](./motion-and-feel.md#1-write-the-scene-table-first).
- Lenis (18/48) is optional for long editorial or poster sequences on a mouse. Keep native touch, keyboard and dashboard scrolling.

## Mandatory reduced motion

40/48 leading landing pages declared a preference rule. Every build must honor it at load and on changes. Place this override after motion rules, including any more specific component overrides.

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    animation-delay: 0ms !important;
    transition-delay: 0ms !important;
    scroll-behavior: auto !important;
  }
  [data-reveal] {
    opacity: 1 !important;
    transform: none !important;
    clip-path: none !important;
  }
}
```

Guard timelines, pins, smooth scrolling, canvas loops and programmatic animations with `matchMedia('(prefers-reduced-motion: reduce)')`. On change, tear down active effects and restore normal document flow. Show final values immediately. Keep focus, selection, error and success visible without relying on an animation callback. Run [motion-capture.mjs](../scripts/motion-capture.mjs) with its `reducedMotion: 'reduce'` pass, then operate the same flow with reduced motion on mobile.

*License: see [LICENSE](../../../LICENSE) and [NOTICE.md](../../../NOTICE.md).*
