Read [CONSTRAINTS.md](CONSTRAINTS.md) before editing Recast. Read [GLOSSARY.md](GLOSSARY.md) and [docs/adr/](docs/adr/) before changing Hanster Suite architecture. Keep all checks intact.

| Rule | Enforcement |
|---|---|
| Audit shared pagination closed and open, including keyboard and focus | Run `node tests/check-recast.mjs` from the repository root locally and in CI. Install test tools with the commands in [the workflow](.github/workflows/ci.yml). Follow the Recast Phase 4 review for OS surfaces. |
| Confirm every agent obeys the guard hooks, not only that the hooks answer | Do not run `tests/probe-live-guards.mjs` by default — it launches real logged-in agent CLIs against subscription quota. Run it only with explicit user approval via `HANSTER_LIVE_PROBE_APPROVED=1 node tests/probe-live-guards.mjs --live` locally (CI never runs it). |
| Confirm the canvas board still draws, clicks and compares correctly | After changing `skills/canvas/`, run `node tests/check-canvas.mjs` from the repository root. CI runs it too. |
| Keep Hanster Suite manifests, skill tiers, hooks, and links in sync | Run `node tests/check-suite.mjs` and `node tests/test-hanster.mjs` from the repository root locally and in CI. |
