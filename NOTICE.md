# Hanster Suite — License Scope & Third-Party Notices

## 1. Scope of Root `LICENSE` (MIT)

Original skills, references, stack guides, rules, hooks, scripts, tests, CI workflows, and documentation authored by Raihan (`raihan0x1`) across all 16 skills in `raihan0x1/hanster` (`skills/{ask-hanster,setup-hanster,dojo,xray,compass,blueprint,canvas,recast,emblem,forge,repro,prove,verdict,launch,checkup,evolve}/`, `rules/`, `hooks/`, `scripts/`, `tests/`, `docs/`, `AGENTS.md`, `CONSTRAINTS.md`, `GLOSSARY.md`, `README.md`, and `.github/workflows/ci.yml`) are licensed under the MIT License in [`LICENSE`](./LICENSE) (`Copyright (c) 2026 Raihan (raihan0x1)`).

Third-party material and credited concepts are listed in Sections 2–5 below; adapted third-party material retains its original license, while concept-only credits remain under the root MIT License.

---

## 2. Third-Party Material Under MIT

The Hanster Suite synthesizes engineering workflows, UI craft, and guardrails from the following MIT-licensed repositories. Original copyrights and MIT permission notices are preserved below:

- **`DietrichGebert/ponytail`** — https://github.com/DietrichGebert/ponytail
  - **Copyright:** `Copyright (c) Dietrich Gebert`
  - **Synthesized concepts:** Six-rung "smallest complete change" ladder, `Never cut` boundary, `shortcut: <limit>, <upgrade trigger>` debt convention, zero-dependency regex codebase map concept (`scripts/codebase-map.mjs` inspired by `hooks/ponytail-map.js`), and cross-agent plugin packaging layout.
- **`mattpocock/skills`** — https://github.com/mattpocock/skills
  - **Copyright:** `Copyright (c) Matt Pocock`
  - **Synthesized concepts:** User-invoked vs. model-invoked skill boundary and one-way call invariant, five-option phase-boundary context tree (`Continue > Clear > Handoff > Subagent > Compact`) and handoff brief, once-per-project setup blueprint (`AGENTS.md`, `GLOSSARY.md`, `CODING_STANDARDS.md`, `docs/adr/`), `openai.yaml` frontmatter parity check, `skills/compass/` external questionnaires (inspired by `to-questionnaire`, not copied), `skills/compass/` relentless design-tree interview rounds that end only on shared understanding (from `grilling`), and reasoning-effort / clear-communication framing.
- **`janestreet/agent_skills` (`socratic-tutor`)** — https://github.com/janestreet/agent_skills/blob/master/socratic-tutor/SKILL.md
  - **Copyright:** `Copyright (c) 2026 Jane Street Group, LLC`
  - **Synthesized concepts:** Diagnostic placement, one-question-per-turn Socratic questioning, devil's advocate checks, spaced review, and copy-pasteable session state; rewritten in Hanster's own words and paired with adaptive worked-example fading in `skills/dojo/SKILL.md` (no upstream text copied). License checked 2026-12-31 (MIT).
- **`cursor/plugins` (`pstack`)** — https://github.com/cursor/plugins/tree/main/pstack
  - **Copyright:** `Copyright (c) 2026 Lauren Tan (@poteto) / Cursor`
  - **Synthesized concepts:** Safe help-vs-work entry triage (`poteto-help` vs `poteto-mode`), attack-the-premise rule after repeated failed fixes, prove-it-works evidence standard, anti-sycophancy clause, restating the goal first, prompting brief contract (`prompting`), deepening a request before big work (`sharpen`), append-only decision log with evidence pointers (`show-me-your-work`), making several attempts scored against a rubric with an optional cross-model judge then keeping or combining the best (`arena`), return-from-away report format (`ketchup`), pre-work branch/PR recall brief (`recall`), building the smallest rerunnable lever after one manual unit (`principle-build-the-lever`), idempotent crash-safe operations (`principle-make-operations-idempotent`), mining workspace history to draft or update a personal `<handle>-mode` working-style skill (`automate-me`), shared subagent execution discipline (`worker.md`), cross-harness primitive mapping (`harness-adapter`), metric-driven hillclimb iteration (`hillclimb`), safe mid-work handoff pausing (`pause-safely`), direct no-pacing-theater explanation (`teach`), concise anti-narration comment hygiene (`comment-sicko`), and mapping work types to models and reasoning effort levels (`setup-pstack`, adapted as a read-only quota-aware reference and script in `skills/ask-hanster/references/model-router.md` and `skills/ask-hanster/scripts/model-router.mjs`, rewritten in Hanster's own words).
- **`EricTechPro/super-board`** — https://github.com/EricTechPro/super-board
  - **Copyright:** `Copyright (c) Eric Tech`
  - **Synthesized concepts:** Six-stage SDLC + Anytime suite map layout (`Plan → Design → Build → Test → Deploy → Maintain`) and fail-open deterministic PreToolUse guard hooks (`guard-secrets`, `guard-delete-outside`, `guard-protected-push`).
- **`addyosmani/agent-skills`** — https://github.com/addyosmani/agent-skills
  - **Copyright:** `Copyright (c) Addy Osmani`
  - **Synthesized concepts:** Written quality contracts (`CONSTRAINTS.md`) pairing each standard with its check command, weakened-standards diff scan, and production rollout/rollback readiness framing.
- **`obra/superpowers`** — https://github.com/obra/superpowers
  - **Copyright:** `Copyright (c) Jesse Vincent`
  - **Synthesized concepts:** Fresh-output claim gate (`verification-before-completion`), enumerating five likely failure/edge inputs during spec planning (`writing-plans`), and a pre-approval builder check where a fresh reviewer reads the draft spec and tickets as the implementer to surface open questions (`brainstorming`, rewritten in Hanster's words, not copied).
- **`garrytan/gstack`** — https://github.com/garrytan/gstack
  - **Copyright:** `Copyright (c) 2026 Garry Tan`
  - **Synthesized concepts:** Reviewing a diff for tests or checks that were weakened without a matching behavior change (`review`), and checking a draft plan against the codebase for overlooked cases (existing data, concurrent runs, other callers, half-failed steps, similar features, and all input kinds) (`plan-eng-review`), a pre-release check for docs the change made stale (`document-release`), and post-deploy per-page comparison of screenshots and console errors (`canary`) in `skills/launch/`; rewritten in Hanster's words, not copied.
- **`emilkowalski/skills`** — https://github.com/emilkowalski/skills
  - **Copyright:** `Copyright (c) 2026 Emil Kowalski`
  - **Verified reuse/adaptation (`skills/recast/`):** Custom CSS easing curves (`--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`, `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` — originally noted upstream from Ionic Framework), `clip-path: inset(0 100% 0 0)` mask reveal, `[data-instant]` tooltips, 30% interruption rule, `learn-taste` Taste Capture concept, and Break-It stress-test strings (`Aleksandra Wisniewska-Kowalczyk`, `bartholomew.fitzgerald@northwind-industries-holdings.example.com`) in `references/senior-craft-recipes.md`, `references/audit-and-direction.md`, and `references/stateful-qa-critic.md`.
- **`Dammyjay93/interface-design`** — https://github.com/Dammyjay93/interface-design
  - **Copyright:** `Copyright (c) 2026 Damola Akinleye`
  - **Verified reuse/adaptation (`skills/recast/`):** Three-layer light micro-shadow ring (`0 0 0 1px ... 0.06, 0 1px 2px -1px ... 0.06, 0 2px 4px 0 ... 0.04`) and dark single hairline ring (`0 0 0 1px ... 0.08`) adapted to OKLCH, plus `text-wrap: balance/pretty` and `1px` inset image outline in `references/senior-craft-recipes.md`, and reference-anchored direction workflow.
- **`jakubkrehel/skills`** — https://github.com/jakubkrehel/skills
  - **Copyright:** `Copyright (c) 2026 Jakub Krehel`
  - **Credited areas (`skills/recast/`):** Fix-Cost Ladder, concentric radii, optical icon geometry, and 44px hit-area guidance (`SKILL.md`, `references/audit-and-direction.md`, `references/senior-craft-recipes.md`).
- **`Trystan-SA/product-engineer-skills`** — https://github.com/Trystan-SA/product-engineer-skills
  - **Copyright:** `Copyright (c) 2026 Trystan Sarrade`
  - **Credited areas (`skills/recast/`):** User-flow and unhappy-path audit framing (`references/audit-and-direction.md`).
- **`Leonxlnx/taste-skill`** — https://github.com/Leonxlnx/taste-skill
  - **Copyright:** `Copyright (c) 2026 Leonxlnx`
  - **Credited areas (`skills/recast/`):** Quarter-size macro visual hierarchy inspection (`references/stateful-qa-critic.md`).
- **`bmad-code-org/BMAD-METHOD` (`bmad-eval`)** — https://github.com/bmad-code-org/BMAD-METHOD/tree/main/skills/toolsmith/bmad-eval
  - **Copyright:** `Copyright (c) 2025 BMad Code, LLC`
  - **Synthesized concepts:** idea of checking skill triggering with a matrix across every installed skill to catch routing collisions (`skills/evolve/SKILL.md` section 3 and `skills/evolve/references/eval-and-mode.md` section 1); the idea was adapted and rewritten in Hanster's own words, no text copied. License checked 2026-12-29: repository LICENSE is MIT.
- **`wanshuiyin/Auto-claude-code-research-in-sleep`** — https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep
  - **Copyright:** `Copyright (c) 2026 wanshuiyin`
  - **Synthesized concepts:** Claim-vs-raw-evidence check before writing the PR (`skills/launch/SKILL.md` and `skills/launch/references/release-templates.md`); rewritten in Hanster's words, not copied.
- **`Neeeophytee/finding-unknowns-skills`** — https://github.com/Neeeophytee/finding-unknowns-skills
  - **Copyright:** `Copyright (c) 2026 Neeeophytee`
  - **Synthesized concepts:** change-quiz: impact summary grouped by goal plus changed behavior on untouched code paths for large diffs (`skills/launch/SKILL.md` and `skills/launch/references/release-templates.md`); rewritten in Hanster's words, not copied. test-blindspots (https://github.com/Neeeophytee/finding-unknowns-skills/blob/e8cf24961c693e3a79f2410e99f0674a0e3c0338/skills/test-blindspots/SKILL.md): idea of looking for behavior that the code and the tests covering it both take for granted (a stub replacing the real dependency a claim relies on, a state change no test drives, or a caller expectation no assertion checks), probing the real component, turning each confirmed gap into a regression test, and not counting an imagined, unrun scenario as a finding (`skills/prove/SKILL.md` section 3 item 4); adapted and rewritten in Hanster's own words, no text copied. `implementation-notes`: recording reversible ticket deviations in existing decision notes (`skills/forge/SKILL.md` section 5); rewritten in Hanster's own words, no text copied. License checked 2026-12-29: repository LICENSE is MIT.
- **`coleam00/skills` (`ablate-ai-layer`)** — https://github.com/coleam00/skills/blob/502ed5557c482435bb732397a75de129950ab4cf/.claude/skills/ablate-ai-layer/SKILL.md
  - **Copyright:** `Copyright (c) 2026 Cole Medin`
  - **Synthesized concepts:** idea of testing whether agent rules are still useful by running real tasks with and without the rules and grading each rule (`skills/evolve/SKILL.md` section 3 and `skills/evolve/references/eval-and-mode.md` section 2); the idea was adapted and rewritten in Hanster's own words, no text copied. `piv-implement-issue`: pre-work drift check of ticket assumptions against current code (`skills/forge/SKILL.md` section 1); rewritten in Hanster's own words, no text copied. License checked 2026-12-29: repository LICENSE is MIT.

### MIT Permission Notice (Applies to All MIT Works Listed in Section 2)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## 3. Third-Party Adapted Material Under CC-BY-4.0 (Not Re-Licensed as MIT)

### `heydamir/unslop`
- **Creator:** Damir Sokolovsky (`@heydamir`)
- **Original work:** https://github.com/heydamir/unslop (https://heydamir.design/unslop)
- **License:** Creative Commons Attribution 4.0 International (`CC-BY-4.0`) — https://creativecommons.org/licenses/by/4.0/
- **Warranty disclaimer:** Per CC-BY-4.0 Section 5, the licensed material is offered as-is and as-available with no representations or warranties of any kind.
- **Modifications indicated (`skills/recast/`):** Quiet-chrome / one-moment restraint framing, anti-slop signs (e.g. purple gradients, colored glows, hairline surface steps, `animate-pulse`, Wave-2 cream/serif slop tells), and brief framing (`what it does and for whom`) were adapted, condensed, and rewritten in `skills/recast/SKILL.md`, `skills/recast/references/audit-and-direction.md`, and `skills/recast/references/creative-synthesis.md`.
- **License boundary:** Any expression adapted from `heydamir/unslop` remains licensed under **CC-BY-4.0**, is **not** re-licensed under MIT, and implies no endorsement by Damir Sokolovsky.

---

## 4. Third-Party Adapted Material Under Apache-2.0

Any portions adapted from the Apache-2.0 repositories below remain governed by the **Apache License, Version 2.0** (canonical URL: https://www.apache.org/licenses/LICENSE-2.0; full text included in the Appendix below). Modified files carry modification notices pointing here:

### `pbakaus/impeccable`
- **Copyright:** `Copyright 2025 Paul Bakaus`
- **Original work:** https://github.com/pbakaus/impeccable
- **License:** Apache-2.0
- **Verified overlap & prominent modification notice (`skills/recast/`):** Adapts and rewrites the four Visitor Modes (`Operate`, `Persuade`, `Read`, `Experience`), discard-old-look / `anti-reference` framing, blind critique posture, and scope boundaries in `skills/recast/SKILL.md`, `skills/recast/references/audit-and-direction.md`, and `skills/recast/references/stateful-qa-critic.md`.
- **Upstream `NOTICE.md` audit:** Checked `pbakaus/impeccable/NOTICE.md` on 2026-12-20; its notices apply to `ehmo/platform-design-skills`, bundled browser-extension OFL fonts (`Albert Sans`, `Alumni Sans`, `JetBrains Mono`), and DuckDuckGo `autoconsent` (MPL-2.0). None of those components are included here.

### `google-labs-code/design.md`
- **Author / Project:** Google Labs *(no separate `NOTICE` file present in upstream repository root as of 2026-12-20)*
- **Original work:** https://github.com/google-labs-code/design.md
- **License:** Apache-2.0
- **Scope & prominent modification notice (`skills/recast/`):** Credited for reference-anchored `DESIGN.md` specification discipline (`PHILOSOPHY.md` and `docs/spec.md` inspected on 2026-12-20; Recast's compact `DESIGN.md` template in `skills/recast/references/audit-and-direction.md` is heavily modified for Recast's 4-phase workflow).

### `anthropics/skills` (`skill-creator`)
- **Copyright:** `Copyright 2026 Anthropic, PBC.`
- **Original work:** https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md
- **License:** Apache-2.0 (`skills/skill-creator/LICENSE.txt`; the repository root has no LICENSE file)
- **Scope & prominent modification notice (`skills/evolve/`):** the idea of testing a skill description with queries that should trigger it and near-miss queries that should not was adapted and rewritten in Hanster's own words in `skills/evolve/SKILL.md` section 3 and `skills/evolve/references/eval-and-mode.md` section 1; no text copied. License checked 2026-12-29.

### `sno-ai/agent-skills` (`agentic-walkthrough`)
- **Copyright:** `Copyright Sno Agent Skills contributors.`
- **Original work:** https://github.com/sno-ai/agent-skills/blob/59d760107edc2ac5898171008ba6047cb9b15b7f/plugins/sno-agent-skills-standalone/skills/agentic-walkthrough/SKILL.md
- **License:** Apache-2.0
- **Scope & prominent modification notice (`skills/prove/`):** the ideas of requiring proof of observable effect rather than a success report (modified rows, genuinely sent requests, before/after stored values), confirming downstream consumer visibility, and proving positive-case detection before treating empty results as findings were adapted and rewritten in Hanster's own words in `skills/prove/SKILL.md` section 1 item 3; no text copied. License checked 2026-12-29.

No endorsement by any third-party author or project listed above is implied.

---

## 5. Third-Party Concepts (Credited, Not Adapted)

### `@poteto` `/empirical-research` idea
- **Author:** Lauren Tan (`@poteto`)
- **Original work:** https://x.com/poteto/status/2137630422595231887 and https://x.com/poteto/status/2138460115108057535 (public posts, no license stated)
- **Credited concept (`skills/compass/`):** Inspired by / concept only. `skills/compass/` takes the ideas of checking a new idea empirically against the project's goals, and of researching a recommendation before presenting it. The kill / maybe / go verdict follows a public reply there by Alex Crudu (`@AlexCrudu`). The conviction check in `skills/compass/references/interview.md` follows the same author's public "would you risk your life for this?" prompt. Written in Hanster's own words.

### `trailofbits/skills` (`variant-analysis`)
- **Author:** Axel Mierczuk (Trail of Bits)
- **Original work:** https://github.com/trailofbits/skills/tree/main/plugins/variant-analysis
- **Source license (informational):** Creative Commons Attribution-ShareAlike 4.0 International (`CC-BY-SA-4.0`) — https://creativecommons.org/licenses/by-sa/4.0/ *(repository root license; the plugin folder has no separate `LICENSE` file)*
- **Credited concept (`skills/repro/`):** Inspired by / concept only, not an adaptation of expression. `skills/repro/SKILL.md` Phase 5 item 2 takes only the variant-analysis concept (starting narrow on the known bug, widening one element per step, reading results after each step, and stopping when most results are false positives) and is written in Hanster's own words. No text, CodeQL/Semgrep resources, or templates were copied.
- **License boundary:** `skills/repro/` remains licensed under the root **MIT License** in [`LICENSE`](./LICENSE). No endorsement by Axel Mierczuk or Trail of Bits is implied.

---

## Appendix: Apache License, Version 2.0

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to the Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS
```
