<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/banner-dark.webp">
  <img alt="raihan0x1/hanster — Engineering skills for coding agents" src="./docs/banner-light.webp">
</picture>

[![CI](https://img.shields.io/github/actions/workflow/status/raihan0x1/hanster/ci.yml?branch=main&style=flat-square&label=CI&labelColor=121A2E)](https://github.com/raihan0x1/hanster/actions/workflows/ci.yml)

**Hanster Suite** is a self-contained set of 16 engineering skills for coding agents — built to turn vibe coding into disciplined software craft across the 6-stage lifecycle (`Plan → Design → Build → Test → Deploy → Maintain`) with zero dependency on third-party skill packs.

[Install](#install) · [Quick start](#quick-start) · [All 16 skills](#all-16-skills) · [Guardrails](#built-in-guardrails) · [Bahasa Indonesia](./docs/panduan.md)

---

## Install

Requires **Node.js 20+** (for hooks and scripts). Install Hanster as a **complete 16-skill suite** (sibling skills share contracts and `model-router.mjs` inside `skills/ask-hanster/`). Pick a **native plugin** for automatic updates, or **Skills CLI** to link skills directly:

### Claude Code *(auto-updates)*
```bash
/plugin marketplace add raihan0x1/hanster
/plugin install hanster-skills@hanster-skills
```

### Codex *(auto-updates)*
```bash
codex plugin marketplace add raihan0x1/hanster
codex plugin add hanster-skills@hanster-skills
```

### Antigravity *(native plugin: skills + rules + hooks)*
```bash
agy plugin install https://github.com/raihan0x1/hanster
```

### OpenCode / Skills CLI *(any compatible agent)*
```bash
npx skills add raihan0x1/hanster -g -a opencode --symlink -y
```

See [Installation & Guard Hooks](./docs/installation.md) for update/uninstall commands, guard hook behavior (`ask` vs `deny`), and local contributor symlink setup.

---

## Quick Start

1. **Optional, once per repository:** run `/setup-hanster` inside any project. It detects your stack and verified commands, keeps your existing agent files by default, and asks whether the **Project Blueprint** should be committed to Git or kept strictly local via `.git/info/exclude`.
2. **Everyday work:** run `/ask-hanster <your task>` when unsure where to start or juggling a mixed request — or call any of the 16 skills directly.

| Agent | How to invoke a skill |
| --- | --- |
| **Claude Code & Antigravity** | `/<skill-name>` (e.g. `/ask-hanster`, `/compass`, `/recast`) |
| **Codex** | `$<skill-name>` (e.g. `$ask-hanster`, `$compass`, `$recast`) |
| **OpenCode** | Load via the `skill` tool, then state your task |

---

## All 16 Skills

```mermaid
flowchart TB
    subgraph ANY["Anytime — front desk, setup & practice"]
        ask(["/ask-hanster<br/>mentor & workflow runner"])
        setup(["/setup-hanster<br/>once-per-repo blueprint"])
        dojo(["/dojo<br/>adaptive practice"])
    end

    subgraph S1["1. Plan"]
        xray["xray<br/>read code & history"]
        compass(["/compass<br/>decisions, spec & slices"])
    end

    subgraph S2["2. Design"]
        blueprint["blueprint<br/>code shape"]
        canvas(["/canvas<br/>screens & flow board"])
        recast["recast<br/>web UI & QA"]
        emblem(["/emblem<br/>logos & banners"])
    end

    subgraph S3["3. Build"]
        forge["forge<br/>build slices"]
        repro["repro<br/>debug & benchmark"]
    end

    subgraph S4["4. Test"]
        prove["prove<br/>live-artifact proof"]
        verdict["verdict<br/>independent review"]
    end

    subgraph S5["5. Deploy"]
        launch(["/launch<br/>PR, rollout & rollback"])
    end

    subgraph S6["6. Maintain"]
        checkup(["/checkup<br/>whole-repo audit"])
        evolve(["/evolve<br/>turn mistakes into gates"])
    end

    ask -. "guides any stage" .-> xray
    xray --> compass
    xray -. "bug or slowness" .-> repro
    compass --> blueprint & canvas & recast
    blueprint & canvas & recast --> forge
    forge & repro --> prove & verdict
    prove & verdict --> launch
    launch --> checkup & evolve
    checkup -. "chosen finding feeds back to Plan" .-> compass

    classDef userTyped fill:#1d4ed8,stroke:#60a5fa,stroke-width:2px,color:#ffffff
    classDef agentAuto fill:#0f766e,stroke:#5eead4,stroke-width:1.5px,color:#ffffff
    classDef stageBox fill:transparent,stroke:#8b949e,stroke-width:1.2px,stroke-dasharray:4 3

    class ask,setup,dojo,compass,canvas,emblem,launch,checkup,evolve userTyped
    class xray,blueprint,recast,forge,repro,prove,verdict agentAuto
    class ANY,S1,S2,S3,S4,S5,S6 stageBox
```

- **Blue pill with `/` (9 Orchestrators):** You invoke them explicitly; `disable-model-invocation: true` keeps standing context cost at **zero**.
- **Teal box without `/` (7 Workers):** Single-job craft skills you can invoke directly or let the agent load when needed.

| Stage | Skill | Tier | Core job |
| --- | --- | --- | --- |
| **Anytime** | [`/ask-hanster`](./skills/ask-hanster/SKILL.md) | Orchestrator | Front-desk mentor, mixed-task splitter, workflow runner, external skill evaluator |
| **Anytime** | [`/setup-hanster`](./skills/setup-hanster/SKILL.md) | Orchestrator | Stack detector, existing agent-file review, git-tracking choice, **Project Blueprint** writer |
| **Anytime** | [`/dojo`](./skills/dojo/SKILL.md) | Orchestrator | Read-only adaptive mastery coaching: quick diagnostics, worked examples, Socratic drills, devil's advocate, spaced retrieval |
| **1. Plan** | [`xray`](./skills/xray/SKILL.md) | Worker | Read-only code walkthrough, git/PR history (`why`), primary-source research, progressive diagrams |
| **1. Plan** | [`/compass`](./skills/compass/SKILL.md) | Orchestrator | Reframe fuzzy ideas, run design-tree decision interviews, maintain `GLOSSARY.md` & ADRs, and cut seam-first specs & vertical slices |
| **2. Design** | [`blueprint`](./skills/blueprint/SKILL.md) | Worker | Core data shapes first, deep module interfaces, competing sketches, throwaway logic prototypes |
| **2. Design** | [`/canvas`](./skills/canvas/SKILL.md) | Orchestrator | Map every screen, state & flow from code in any stack, prove each button by clicking, plan new flows on one offline board before coding |
| **2. Design** | [`recast`](./skills/recast/SKILL.md) | Worker | Web UI/UX audit & craft across 3 surfaces (6 landing styles, apps, docs), offline HTML prototypes, browser QA |
| **2. Design** | [`/emblem`](./skills/emblem/SKILL.md) | Orchestrator | Static brand & repo visual assets: logos, emblems, Light/Dark README banners (`1600x400`), OG cards (`1280x640`), 4-gate visual QA |
| **3. Build** | [`forge`](./skills/forge/SKILL.md) | Worker | Smallest-complete-change ladder, agreed-seam red→green TDD, optional parallel worktrees |
| **3. Build** | [`repro`](./skills/repro/SKILL.md) | Worker | Red-loop-first debugging, attack-the-premise after 2 failed fixes, alternating A/B benchmarks |
| **4. Test** | [`prove`](./skills/prove/SKILL.md) | Worker | Real-artifact proof, diff test-gap & mutation sanity checks, project `verify-<app>` harness builder |
| **4. Test** | [`verdict`](./skills/verdict/SKILL.md) | Worker | Independent read-only 6-dimension + spec review, blast-radius proof, diff security review |
| **5. Deploy** | [`/launch`](./skills/launch/SKILL.md) | Orchestrator | Visual-evidence PRs, review-loop babysitting, human-step bash wizards, rollout & rollback gates |
| **6. Maintain** | [`/checkup`](./skills/checkup/SKILL.md) | Orchestrator | Read-only whole-repo health audit, `shortcut:` debt ledger, deepening survey, issue intake |
| **6. Maintain** | [`/evolve`](./skills/evolve/SKILL.md) | Orchestrator | Review past sessions and memories, turn recurring mistakes into checks, trim stale rules, or draft/update a personal `<handle>-mode` working-style skill |

<details>
<summary><strong>Examples &amp; reference links for all 16 skills</strong></summary>

#### Anytime
- **`/ask-hanster`** — *Use when* unsure where to start, juggling mixed tasks, or vetting an external skill URL.
  - **Example:** `/ask-hanster Fix the checkout coupon bug, add CSV invoice export, and audit this repo.`
  - **References:** [Suite map](./skills/ask-hanster/references/suite-map.md) · [Brief contract](./skills/ask-hanster/references/brief-contract.md) · [Worker discipline](./skills/ask-hanster/references/worker.md) · [Harness adapter](./skills/ask-hanster/references/harness-adapter.md) · [Phase boundaries](./skills/ask-hanster/references/phase-boundaries.md) · [Modes & return](./skills/ask-hanster/references/modes-and-return.md) · [Model router](./skills/ask-hanster/references/model-router.md)
- **`/setup-hanster`** — *Use when* onboarding a repo or tidying overlapping agent docs; asks explicitly what to keep/create/delete and whether to commit or keep local via `.git/info/exclude`.
  - **Example:** `/setup-hanster Set up this storefront repo, keep our CODING_STANDARDS.md, and keep Hanster files local.`
  - **References:** [Blueprint templates](./skills/setup-hanster/references/blueprint-templates.md) · [Weakened standards](./skills/setup-hanster/references/weakened-standards.md)
- **`/dojo`** — *Use when* you want to truly master a codebase module or engineering concept through adaptive drills rather than a one-off answer (strictly read-only, no score bars, works on live repo code or general topics).
  - **Example:** `/dojo Drill me on this repo's quota router and fallback edge cases.`

#### 1. Plan
- **`xray`** — *Use before* editing unfamiliar code or asking how/why something works (strictly read-only).
  - **Example:** `Use xray to explain invoice tax calculation and why rates are stored per line item.`
- **`/compass`** — *Use before* new features or ambiguous changes to settle decisions, write seam-first specs, and cut multi-session vertical slices before coding.
  - **Example:** `/compass Add team seat billing; settle mid-cycle upgrades and cut vertical slices in .scratch/seat-billing.`
  - **References:** [Domain formats](./skills/compass/references/domain-formats.md) · [Questionnaires](./skills/compass/references/questionnaire.md) · [Slice templates](./skills/compass/references/slice-templates.md)

#### 2. Design
- **`blueprint`** — *Use when* new code crosses module boundaries, shares state, or is expensive to reverse.
  - **Example:** `Use blueprint to design a notification queue supporting both email and webhook senders.`
  - **References:** [Design patterns](./skills/blueprint/references/design-patterns.md)
- **`/canvas`** — *Use when* you want to see how an app's screens connect and what each button does, or agree on a new flow before it is coded. The map stays in `docs/flow.md`; the board stays on your laptop.
  - **Example:** `/canvas Map the checkout flow, then draw what happens when a payment fails.`
  - **References:** [Flow map](./skills/canvas/references/flow-map.md) · [Plan a flow](./skills/canvas/references/plan-flow.md) · [Build a flow](./skills/canvas/references/build-flow.md)
- **`recast`** — *Use for* web UI/UX audits, redesign pilots, landing pages, interactive offline HTML mockups, and browser QA.
  - **Example:** `Use recast to audit the Orders page in dark mode, test Escape/Enter in the page-size menu, findings only.`
  - **References:** [Audit & direction](./skills/recast/references/audit-and-direction.md) · [Creative synthesis](./skills/recast/references/creative-synthesis.md) · [Design First](./skills/recast/references/design-before-code.md) · [Craft recipes](./skills/recast/references/senior-craft-recipes.md) · [Landing pages](./skills/recast/references/persuade-pages.md) · [App screens](./skills/recast/references/app-screens.md) · [Motion & feel](./skills/recast/references/motion-and-feel.md) · [Photos](./skills/recast/references/photos.md) · [Revision & rollout](./skills/recast/references/revision-and-rollout.md) · [QA critic](./skills/recast/references/stateful-qa-critic.md)
- **`/emblem`** — *Use for* static brand & repo visual assets: logos, emblems, Light/Dark README banners (`1600x400`), OG cards (`1280x640`), and mascots with 4-gate visual QA.
  - **Example:** `/emblem Create matching Light and Dark 1600x400 README banners and a die-cut emblem for this CLI repo.`

#### 3. Build
- **`forge`** — *Use when* requirements are clear and you are ready to build using red→green vertical slices.
  - **Example:** `Use forge to implement slice 01 of seat billing at the billing service seam.`
  - **References:** [Testing discipline](./skills/forge/references/testing-discipline.md) · [Execution notes](./skills/forge/references/execution-notes.md)
- **`repro`** — *Use for* bugs, flaky tests, regressions, or performance bottlenecks (red repro before theorizing).
  - **Example:** `Use repro to debug why CSV export drops rows with commas in customer names.`
  - **References:** [Benchmark checklist](./skills/repro/references/benchmark-checklist.md) · [Hillclimb](./skills/repro/references/hillclimb.md)

#### 4. Test
- **`prove`** — *Use after* coding to prove behavior on the running CLI, server, or browser and check diff test gaps.
  - **Example:** `Use prove to verify the CSV export endpoint on the local server and check test gaps.`
  - **References:** [Verify harness guide](./skills/prove/references/verify-harness-guide.md)
- **`verdict`** — *Use before* merging for an unbiased 6-dimension quality + spec compliance review (read-only).
  - **Example:** `Use verdict to review seat-billing against main and .scratch/seat-billing/spec.md.`
  - **References:** [Review rubric](./skills/verdict/references/review-rubric.md)

#### 5. Deploy
- **`/launch`** — *Use after* `prove` and `verdict` pass to write visual PR bodies, babysit CI/reviews, and confirm rollback plans.
  - **Example:** `/launch Prepare the PR body, rollout checklist, and rollback steps for seat-billing.`
  - **References:** [Release templates](./skills/launch/references/release-templates.md)

#### 6. Maintain
- **`/checkup`** — *Use periodically* or on inherited repos to audit quality, `shortcut:` debt, and bug reports read-only.
  - **Example:** `/checkup Audit this bookstore API repo and list shortcut debt missing triggers.`
  - **References:** [Audit checklist](./skills/checkup/references/audit-checklist.md)
- **`/evolve`** — *Use after* recurring mistakes (2+ occurrences) to turn lessons into mechanical gates and trim stale rules, or to draft/update a personal `<handle>-mode` working-style skill.
  - **Example:** `/evolve Three PRs missed tenant filters on new queries; turn this into a gate and trim AGENTS.md.`
  - `/evolve ruminate` finds repeated feedback across sessions. `/evolve meditate` checks existing memories against the repo and skills. Both can use a connected memory service's local reports and ask before making changes.
  - **References:** [Project retrospective](./skills/evolve/references/retrospective.md) · [Gate hierarchy](./skills/evolve/references/gate-hierarchy.md) · [Eval & mode](./skills/evolve/references/eval-and-mode.md) · [Session sources](./skills/evolve/references/session-sources.md)

</details>

---

## Built-in Guardrails

Short standing principles and deterministic checks stay outside the skill menu:

- **[`rules/AGENTS.md`](./rules/AGENTS.md)** — compact global guardrails: smallest-complete-change ladder, `shortcut:` debt convention, evidence-first debugging, Stop Points, and Unattended / AFK rules.
- **[`scripts/codebase-map.mjs`](./scripts/codebase-map.mjs)** — zero-dependency `<2KB` export map injected on `SessionStart` so agents reuse existing helpers before writing new code.
- **[`hooks/`](./hooks/)** — deterministic guards across all 4 agents: fail-open hard `deny` on secrets/Keychain reads (`guard-secrets.mjs`) and catastrophic root/home deletes; interactive `ask` on Claude Code (`deny` on Codex, Antigravity, and OpenCode) for outside-workspace deletes (`guard-delete-outside.mjs`), main/force pushes (`guard-protected-push.mjs`), WSL sparse/config edits or disk formatting (`guard-wsl-disk.mjs`), and headless agent CLI runs (`guard-headless-agents.mjs`, which fails closed on malformed input and unreadable scripts).
- **[Stack Guides](./skills/ask-hanster/references/stack-guides/)** — on-demand references (`typescript-react`, `python`, `postgres-supabase`, `rust`) loaded only when touching that stack, adding zero entries to the global skill menu.

---

## Contributing & Architecture

<details>
<summary><strong>Repository layout, local dev install, tests &amp; architecture notes</strong></summary>

### Layout
- `skills/` — all 16 shipped skills (each with `SKILL.md`, `agents/openai.yaml`, and optional `references/` / `scripts/`).
- `rules/` — compact global standing rules (`rules/AGENTS.md`).
- `hooks/` — 4-agent lifecycle hooks and OpenCode guard plugin.
- `scripts/` — operational scripts only (`install.mjs` local symlink installer, `codebase-map.mjs` runtime generator, and `headless-batch.mjs` cap-enforcing sequential Claude batch runner; the read-only `model-router.mjs` checker ships inside `skills/ask-hanster/scripts/`).
- `tests/` — automated suite invariants, behavioral tests, Playwright Recast checks, and live CLI guard probe.
- `docs/` — user guides ([`panduan.md`](./docs/panduan.md), [`installation.md`](./docs/installation.md)), banners, and internal architecture records ([`docs/adr/`](./docs/adr/)).

### Local symlink install (for contributors)
```bash
node scripts/install.mjs --dry-run
node scripts/install.mjs --with-global-rule --with-hooks
```

### Run checks
From a clone of this repository (see [CI workflow](./.github/workflows/ci.yml) for Playwright/Chromium setup):
```bash
node tests/check-suite.mjs
node tests/test-hanster.mjs
node tests/check-recast.mjs
node tests/check-canvas.mjs
```

### Architecture references
- [Glossary](./GLOSSARY.md) · [Recast Constraints](./CONSTRAINTS.md) · [Architecture Decision Records](./docs/adr/)

</details>

---

## License & Credits

All original skills, rules, hooks, scripts, tests, and documentation in `raihan0x1/hanster` are MIT-licensed — see [`LICENSE`](./LICENSE). Unified third-party open-source attributions, license texts, and modification notices (covering ideas synthesized from `ponytail`, `mattpocock/skills`, `pstack`, `super-board`, `addyosmani/agent-skills`, `obra/superpowers`, and UI craft references in `recast`) are in [`NOTICE.md`](./NOTICE.md).
