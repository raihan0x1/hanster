# Hanster Skills

A self-contained collection of curated engineering skills built to turn vibe coding into disciplined software craft, with **Ask Hanster** as its guided entry point.

## Language

**Suite**:
The repository's self-contained collection of 16 skills built from synthesized engineering practices, installed as a complete unit with zero dependency on third-party engineering skill packs.
_Avoid_: Pack, bundle, collection

**Suite Hub**:
The shared contract and utility home inside `skills/ask-hanster/` (`brief-contract.md`, `worker.md`, `harness-adapter.md`, `stack-guides/`, and `scripts/model-router.mjs`) linked by sibling skills via relative paths so the installed Suite stays portable across repositories.
_Avoid_: Root helpers, global shared folder

**Ask Hanster**:
The guided front-desk **Orchestrator Skill** of the **Suite** that mentors the user's engineering workflow, evaluates external skill links on request, handles lightweight tasks directly, and runs the right skills in sequence.
_Avoid_: Ask Hamster, Ask Raihan, router

**Setup Hanster**:
The once-per-project **Orchestrator Skill** (`/setup-hanster`) that inspects a repository's stack and prepares its **Project Blueprint** after user approval.
_Avoid_: Global installer, ask-hanster setup, repo init

**Orchestrator Skill**:
A user-invoked skill that carries zero standing context cost until typed and drives a workflow, review, or planning session.
_Avoid_: Mandor skill, manual skill, command

**Worker Skill**:
A model-invoked standalone skill holding deep craft instructions for one distinct engineering job, usable directly or called by an **Orchestrator Skill**.
_Avoid_: Auto skill, sub-skill, primitive

**Guardrail**:
A deterministic check, security hook, lint rule, or short standing rule outside the skill list that prevents mechanical mistakes and replaces micro-skills.
_Avoid_: Principle skill, prose rule, policy

**Lifecycle Stage**:
One of the six end-to-end engineering stages (**Plan**, **Design**, **Build**, **Test**, **Deploy**, **Maintain**) plus the **Anytime** band used to map every skill in the **Suite**.
_Avoid_: Phase, step, lane

**Project Blueprint**:
The per-project files and automated checks prepared by **Setup Hanster** (`/setup-hanster`) according to the detected tech stack (`AGENTS.md`, `GLOSSARY.md`, `CODING_STANDARDS.md`, `CONSTRAINTS.md`, `DESIGN.md`, `docs/agents/tracker.md`, and `docs/adr/`).
_Avoid_: Repo config, dotfiles, boilerplate

**Stack Guide**:
A concise, stack-specific reference (such as TypeScript/React, Python, Postgres, or Rust) stored inside the **Suite** and loaded on demand only when working on that stack, adding zero entries to the global skill menu.
_Avoid_: Vendor pack, stack skill, language skill

**Tool Skill**:
An external skill owned by a specific application or CLI that teaches an agent how to operate that tool and stays outside the **Suite**.
_Avoid_: External skill, plugin, helper

**Flow Map**:
The text file `docs/flow.md` that `/canvas` keeps in Git, listing an app's screens, their states, and what each control calls and changes.
_Avoid_: Sitemap, user journey, wireframe

**Board**:
The offline page `.canvas/board.html` that `/canvas` draws from the **Flow Map**. It holds screenshots, stays on the user's laptop, and can always be rebuilt.
_Avoid_: Canvas file, diagram, mockup

**Screen Status**:
Where a screen stands in the **Flow Map**: *planned* (proposed), *ready* (the user approved its flow), or *built* (it exists in the code).
_Avoid_: Progress, stage, done

**Stop Point**:
An explicit checkpoint where autonomous execution pauses for user confirmation: after a plan or spec is agreed, before a release or protected push, before spawning parallel headless CLI batches against subscription quota, or before any irreversible action. Clear, reversible tactical work on a feature branch proceeds and proves without asking first.
_Avoid_: Gate, pause, confirmation step
