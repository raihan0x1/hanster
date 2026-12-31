# Twelve AI-slop traits to check

The study compared 48 leading landing pages, 12 dashboards and 40 components with 20 lower-ranked pages and 15 lower-ranked components. Percentages below compare landing pages with lower-ranked pages unless labeled otherwise. Use aggregate differences to guide inspection. Visual checks identify related failure modes for which there was no separate count.

| # | Trait | Evidence and detection |
|---|---|---|
| 1 | Timid display | Median H1 was 93.6px vs 48px, 5.4× vs 3.0× body. 69% vs 20% reached 72px. Flag desktop landing H1 below 64px or 4× body immediately, then meet the [scale floor](./patterns-type-space.md). |
| 2 | Unchanged mobile type | 88% vs 0% used `clamp()`. Median mobile/desktop H1 ratio was 0.50 vs 0.88. Compare computed sizes in `ref-metrics.json` and inspect wraps outside 0.45–0.65. |
| 3 | Default title-left/card-right hero | Median heading width was 60% vs 34%. At 1440 look for a left headline spanning at most 45% beside a bordered box. Replace that composition with a [working stage](./patterns-skeletons.md). |
| 4 | Orphan badge | With stock utility defaults on 90% of lower-ranked pages, inspect the first element above H1. Remove a short chip with radius ≥12px unless it controls or reports real state. |
| 5 | Flat ground | 27% vs 0% switched grounds at least twice. 95% of lower-ranked pages stayed light. On four or more sections count two meaningful changes in the full-page view, checking gradients by eye. |
| 6 | Dead interaction | No lower-ranked page showed a scroll delta. Component hover response was 48% vs 27%. Compare primary-control and chapter frames in `motion-capture.mjs` with pointer and keyboard behavior. |
| 7 | Sluggish stagger | Intervals measured 100ms vs 350ms. Inspect adjacent delays above 180ms and sequences using only default easing. Apply [timings](./patterns-motion.md) per action. |
| 8 | Stock styling | Median custom-property and inline SVG counts were 30 and 8 vs zero for both. Count semantic tokens (aim for 12+), verify loaded non-system faces and identify a bespoke focal artifact. |
| 9 | Muddy wells and boxed icons | Stock icon packs appeared on 70% of lower-ranked pages. Scan adjacent rows for identical tinted squares. Try plain marks and 1px dividers against a clear surface. |
| 10 | Clipped labels | Dashboard medians of 20px padding and 12px gaps leave little margin for long text. Run `dom-audit.mjs`, load 80 rows and check longest labels, pagination and open menus at 390. |
| 11 | Filler KPIs | In a median 1.2 dashboard viewports, repeated totals crowd out the task. Name the decision behind each figure, reconcile it with rows and remove duplicates. |
| 12 | Missing motion fallback or states | 83% vs 20% declared reduced motion. Inspect the reduced filmstrip for missing content and lingering travel. Test populated, empty, loading and error states plus destructive confirmation. |

## Additional landing-page slop checks (`dom-audit.mjs` & `page-check.mjs --landing`)

- **Monospace uppercase UI chrome (`mono-ui-chrome`):** Avoid plastering `monospace` + `uppercase` + wide tracking (`>= 0.06em`) across eyebrows, kickers, badges, and footer prose ("mecha" template feel). Keep proportional sans for UI chrome; reserve monospace for code, commands, and tabular data.
- **HTML badge-pill jargon walls (`html-pill-cloud`):** Never pack `>= 6` static bordered/tinted jargon pills into one card. Rewrite in plain buyer outcomes with `<= 4–5` scannable highlights and link deep specs to Docs.
- **Initial-load overlap & duplicated hero slogans (`duplicate-hero-copy`, `overlapping-hero-visuals`):** Hide scroll-stage layers (`opacity: 0`) until scrolling begins so marks never stack double at `scrollY = 0`, and never print the same tagline twice above the fold.
- **Landing navbar bloat (`landing-navbar-search`):** Keep docs/app search (`⌘K`) out of product landing headers unless search is the landing page's core task.
- **Click-tab fatigue & stale-brand captures:** Let scrolling reveal the full product story without forcing tab clicks, never blur product screenshots as decoration, use `object-fit: contain` when cropping UI panels, and verify zero old-brand logos remain inside embedded captures.

*License: see [LICENSE](../../../LICENSE) and [NOTICE.md](../../../NOTICE.md).*
