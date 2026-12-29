# Type and space at 1440 and 390

Use the rendered size in CSS pixels after fonts settle. In 48 leading landing pages, median H1 size fell from **93.6px** at 1440 to **48.4px** at 390. Desktop quartiles were 72 and 147.2px, with p90 at 251.5px. 33/48 reached 72px and 18/48 reached 96px. The heading occupied a median 60% of the viewport width (p75 84%, p90 92%). Median line height was 1.00 (middle half 0.90–1.04), tracking -0.025em (p25 -0.04em). Body text measured 16px at 1.55.

## Starting scales

These are working ranges drawn from the study. Dashboard values describe desktop. At 390 keep labels legible and reflow panels before shrinking type.

| Role | Landing 1440 | Landing 390 | App 1440 | Leading | Tracking |
|---|---:|---:|---:|---|---|
| Poster | 96–180 | 48–76 | — | 0.88–1.00 | -0.04 to -0.025em |
| H1 or focal KPI | 72–96 | 42–52 | 36–56 | 0.95–1.05 | -0.03 to -0.02em |
| H2 | 48–72 | 30–40 | 20–24 | 1.02–1.12 | -0.025 to -0.015em |
| H3 | 22–32 | 20–24 | 15–17 | 1.20–1.30 | -0.01em |
| Body | 16–18 | 15–16 | 14–15 | 1.50–1.60 landing, 1.35–1.45 app | normal |
| Micro annotation | 12–13 | 12 | 11–12 | 1.30 | +0.04em for caps only |

- At 1440 give a landing H1 at least 72px and 4.5× body size (median 5.4×, p75 9.3×). At 390 aim for 0.45–0.65× the desktop H1. Check line breaks with the longest actual phrase. 42/48 used `clamp()`.
- Use at most two loaded families with complementary roles, plus optional mono for data. Ban system fonts. Check the rendered faces including controls and artwork. Reserve micro sizes for incidental marks and keep app text at least 13px.
- Across 12 leading dashboards, the median focal figure was 52px, H2 24px and H3 16px. Use tabular numerals for quantities. Give one decision the saturated panel and keep the supporting panels quiet.

## Layout in CSS pixels

| Dimension | Landing | Dashboard |
|---|---|---|
| Block padding | 96–156 per section (median 122, middle half 96–158) | 16–24 per panel, start at 20 |
| Container | 1152–1400, break out for posters | 1280 median, up to 1440 or fluid |
| Gap | 16–24 within a hero, 24–32 between groups | 12–16, start at 12 (middle half 10–12) |
| Top bar | 64–84 (median 76, 54% sticky or fixed) | 48–60 |
| Tracks | 12 columns, 7/5 split or 2–4 groups | Uneven 8/4, 7/5 or 5/4/3 |
| Corners | Inner radius = max(4px, outer minus padding) | Panel 16–20, card 12, control 8–10 |

Step down to eight then four columns. Inspect the first action, gutters and overflow at 390. Keep a dense overview near one screen (median 1.2), with room for real row counts.

## Token starter

Bind both aliases to project font files with `@font-face`. Apply the app override to the shell. Adjust colors for the chosen ground and pair these values with [motion tokens](./patterns-motion.md).

```css
:root {
  --ground: #f5f6fa;
  --panel: #fff;
  --ink: #191c26;
  --muted: #53586a;
  --rule: color-mix(in oklab, var(--ink) 16%, transparent);
  --accent: #353db5;
  --on-accent: #fff;
  --display: "Display Face";
  --reading: "Reading Face";
  --poster: clamp(3.5rem, 8.5vw, 10rem);
  --h1: clamp(2.75rem, 5.8vw, 6rem);
  --h2: clamp(2rem, 3.8vw, 4.25rem);
  --h3: clamp(1.375rem, 1.8vw, 2rem);
  --body: clamp(1rem, 1.05vw, 1.125rem);
  --leading: 1.55;
  --measure: 82rem;
  --inset: clamp(4.5rem, 9vw, 9rem);
  --gap: 1.25rem;
  --gutter: clamp(1rem, 4vw, 4rem);
  --radius: 1.25rem;
  --control-radius: .5rem;
  --inner-radius: max(4px, var(--radius) - var(--gap));
}
[data-surface="app"] {
  --h1: clamp(2rem, 3.6vw, 3.25rem);
  --h2: 1.375rem;
  --h3: 1rem;
  --body: .9375rem;
  --leading: 1.4;
  --measure: 80rem;
  --inset: 1.25rem;
  --gap: .75rem;
}
.surface { font: var(--body)/var(--leading) var(--reading); }
.surface h1 { font: 700 var(--h1)/1 var(--display); letter-spacing: -.025em; }
.surface :is(input, button, select, textarea) { font: inherit; }
.surface :is(table, output) { font-variant-numeric: tabular-nums; }
```

*License: see [LICENSE](../../../LICENSE) and [NOTICE.md](../../../NOTICE.md).*
