#!/usr/bin/env node
// Zero-dependency test suite for Recast core behavior:
//   1. All 3 bundled script self-tests (dom-audit, slop-scan, privacy-gate)
//   2. Documentation, licensing & contract assertions (including CONSTRAINTS.md Select/pagination + first-principles invariants)
//   3. Cross-file slop-scan undefined CSS custom property detection
//   4. Privacy & quality-gate CLI + unit coverage
//   5. Strict public repo hygiene check across all Recast docs

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateQualityGate, scanPathPrivacy, scanPrivacy } from '../skills/recast/scripts/privacy-gate.mjs';
import { defaultSnapshotPath, diffKept, scanDir, summarizeKept } from '../skills/recast/scripts/slop-scan.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCRIPTS_DIR = join(ROOT, 'skills/recast/scripts');

const runNode = (...args) =>
  execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });

const spawnNode = (args, { env = process.env, cwd = ROOT } = {}) =>
  new Promise((resolvePromise) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });

export async function runRecastCoreTests() {
  // 1. All bundled script self-tests
  const scripts = ['dom-audit', 'slop-scan', 'privacy-gate'];
  for (const script of scripts) {
    const out = runNode(join(SCRIPTS_DIR, `${script}.mjs`), '--self-test').trim();
    console.log(`[self-test ${script}] OK (${out.split('\n').length} line(s))`);
  }

  // 2. Guidance, licensing & contract checks (preserving CONSTRAINTS.md Select/pagination guards + first-principles invariants)
  const guide = (rel) => readFileSync(join(ROOT, 'skills/recast', rel), 'utf8');
  for (const file of ['SKILL.md', 'references/audit-and-direction.md']) {
    assert.match(guide(file), /2\. Reuse accessible house controls -> 3\. Native platform/);
  }
  assert.match(guide('SKILL.md'), /discover existing project Select.*shared UI exports and live callers/i);
  assert.match(guide('SKILL.md'), /no blanket ban, no new dependency/i);
  assert.match(guide('SKILL.md'), /One-Screen Pilot/i);
  assert.match(guide('SKILL.md'), /feature fit check\]\(\.\/references\/audit-and-direction\.md#feature-fit\) first, then keep behavior/, 'question misplaced features before preserving them');
  const fit = guide('references/audit-and-direction.md').split('### Feature Fit')[1].split('### A.')[0];
  assert.match(fit, /Is this its home\?[^]*Who still needs it\?[^]*What else falls with it\?/);
  assert.match(fit, /Keep \/ Move \/ Remove[^]*user's decision/);
  assert.match(guide('SKILL.md'), /Design Before Code/i);
  const routing = guide('SKILL.md').split('## Phase 2')[0];
  assert.match(routing, /existing (?:UI|frontend).*Direct Code/i, 'route existing UI before proposing a design');
  assert.match(routing, /approved design.*Direct Code/i, 'skip a second mockup for an approved design');
  assert.match(routing, /no (?:UI|frontend).*no .*design.*Design First/i);
  assert.match(guide('SKILL.md'), /feature branch[^]*One-Screen Pilot[^]*live preview[^]*explicit approval[^]*remaining routes/i);
  const pilot = guide('SKILL.md').split('One-Screen Pilot')[1].split('**live preview**')[0];
  assert.match(pilot, /populated state/i, 'a loaded shell alone cannot prove a data-dependent design');
  assert.match(pilot, /empty state/i);
  assert.match(pilot, /local (?:sample|fixture)/i);
  assert.doesNotMatch(guide('SKILL.md'), /offer exactly two implementation paths|internal implementation check/i);
  assert.match(guide('SKILL.md'), /references\/creative-synthesis\.md/);
  assert.match(guide('SKILL.md'), /references\/design-before-code\.md/);
  assert.match(guide('SKILL.md'), /\.recast\/mockups\//);
  assert.match(guide('SKILL.md'), /anti-drift/i);
  assert.match(guide('SKILL.md'), /4-Pillar Validation/i);
  assert.match(guide('SKILL.md'), /privacy-gate\.mjs check-quality --plan \S+ --evidence/);
  assert.match(guide('SKILL.md'), /never automatically uploaded or used to retrain models/i);
  assert.match(guide('SKILL.md'), /`LICENSE`.*`NOTICE\.md`/);

  // Deprecated vault files must stay deleted
  for (const removed of [
    'skills/recast/references/reference-vault.md',
    'skills/recast/scripts/vault-sync.mjs',
    'skills/recast/scripts/example-vault.mjs',
  ]) {
    assert.equal(existsSync(join(ROOT, removed)), false, `deprecated vault file should be removed: ${removed}`);
  }

  // Unified root licensing & third-party notice checks (all 15 skills, including recast, share 1 LICENSE + 1 NOTICE.md)
  assert.equal(existsSync(join(ROOT, 'LICENSE')), true, 'repo root LICENSE (MIT) must exist');
  assert.equal(existsSync(join(ROOT, 'NOTICE.md')), true, 'repo root NOTICE.md must exist');
  for (const scattered of [
    'skills/ask-hanster/NOTICE.md',
    'skills/recast/LICENSE',
    'skills/recast/NOTICE.md',
    'skills/recast/LICENSES/Apache-2.0.txt',
  ]) {
    assert.equal(existsSync(join(ROOT, scattered)), false, `scattered license/notice file should not exist: ${scattered}`);
  }
  const rootLicense = readFileSync(join(ROOT, 'LICENSE'), 'utf8');
  assert.match(rootLicense, /MIT License/);
  assert.match(rootLicense, /Copyright \(c\) 2026 Raihan \(raihan0x1\)/);
  const noticeDoc = readFileSync(join(ROOT, 'NOTICE.md'), 'utf8');
  assert.match(noticeDoc, /creative-synthesis/);
  assert.match(noticeDoc, /heydamir\/unslop/);
  assert.match(noticeDoc, /CC-BY-4\.0/);
  assert.match(noticeDoc, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(noticeDoc, /Copyright 2025 Paul Bakaus/);
  assert.match(noticeDoc, /Copyright \(c\) 2026 Emil Kowalski/);
  assert.match(noticeDoc, /Copyright \(c\) 2026 Damola Akinleye/);
  assert.match(noticeDoc, /ask-hanster/);

  // Coherence check: zero dangling references to removed vault or held-back files across active docs
  const refFiles = readdirSync(join(ROOT, 'skills/recast/references'))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => `skills/recast/references/${f}`);
  const activeDocs = [
    'README.md',
    'NOTICE.md',
    'skills/ask-hanster/SKILL.md',
    'skills/ask-hanster/references/suite-map.md',
    'skills/setup-hanster/SKILL.md',
    'skills/recast/SKILL.md',
    ...refFiles,
  ];
  for (const rel of activeDocs) {
    const txt = readFileSync(join(ROOT, rel), 'utf8');
    assert.doesNotMatch(
      txt,
      /public-design-recipes\.md|public-recipes\.mjs|STANDARD_FALLBACK_DIRECTIONS|reference-vault\.md|vault-sync\.mjs|example-vault\.mjs/,
      `dangling removed ref in ${rel}`,
    );
  }

  const auditDoc = guide('references/audit-and-direction.md');
  assert.match(auditDoc, /Trace Select imports through UI exports, wrappers and a working caller/);
  assert.match(auditDoc, /one decision at a time/i);
  assert.match(auditDoc, /benefit and drawback for each/i);
  assert.match(auditDoc, /no fixed question count/i);
  assert.match(auditDoc, /Mandatory Live Browser Inspection/i);
  assert.match(auditDoc, /Role-Split Multi-Reference Synthesis/i);
  assert.match(auditDoc, /keep[^\n]*change[^\n]*avoid/i);
  assert.doesNotMatch(auditDoc, /Ask ONLY 3/i);

  const synthDoc = guide('references/creative-synthesis.md');
  assert.match(synthDoc, /Originality First \(No Silent Sibling-Repo Borrowing\)/);
  assert.match(synthDoc, /Medium Honesty/);
  assert.match(synthDoc, /Generic AI Template.*Kill List/i);
  assert.match(synthDoc, /### Vector-Only Hosts[^]*silhouette[^]*one light direction[^]*own shape or group[^]*idle, working, done, asking, and error[^]*Turn motion off[^]*never cover it/);
  assert.match(synthDoc, /Three Legitimate Visual Paths/i);
  assert.match(synthDoc, /color-mix\(in oklab,/);
  assert.match(synthDoc, /Dark-Mode Optical Weight Law/i);
  assert.match(synthDoc, /Six Asymmetric Structural Archetypes/i);
  assert.match(synthDoc, /container-type: inline-size/);
  assert.match(synthDoc, /Canvas 2D/);
  assert.match(synthDoc, /startViewTransition/);
  assert.match(synthDoc, /animation-timeline: view\(\)/);
  assert.match(synthDoc, /Mandatory Render -> Vision Self-Critique Gate/);

  const dbc = guide('references/design-before-code.md');
  assert.match(dbc, /\.recast\/mockups\//);
  assert.match(dbc, /\.recast\/index\.html/);
  assert.match(dbc, /git rev-parse --git-path info\/exclude/);
  assert.match(dbc, /fonts\//);
  assert.match(dbc, /\.woff2/);
  assert.match(dbc, /document\.fonts/);
  assert.match(dbc, /Full `r01` Ready Gate/);
  assert.match(dbc, /\*\*Validator:\*\*[^]*\*\*Limits:\*\*[^]*\*\*Preview pane:\*\*/);
  assert.match(dbc, /tokens\.css/);
  assert.match(dbc, /shared\.css/);
  assert.match(dbc, /motion\.js/);
  assert.match(dbc, /Zero CDN/i);
  assert.match(dbc, /defer/);
  assert.match(dbc, /sanitized realistic placeholder/i);
  assert.match(dbc, /dom-audit\.mjs/);
  assert.match(dbc, /<= 6/);
  assert.match(dbc, /> 6/);
  assert.match(dbc, /_approved\//);

  const recipes = guide('references/senior-craft-recipes.md');
  assert.match(recipes, /Discover and prefer the existing accessible design-system Select[^]*If absent or unsuitable.*native `<select>` fallback \(no blanket ban, new dependency, or custom listbox\)/);
  assert.match(recipes, /project Select for Rows when suitable, with the native fallback/);
  assert.match(recipes, /Widening a trigger only fixes spacing, not dark-OS popup contrast in a light app/);
  assert.match(recipes, /never strip required confirmation or fake optimistic success/i);
  assert.match(recipes, /Tailwind v4 centering trap/i);
  assert.match(recipes, /\[role="switch"\]/);
  assert.match(recipes, /People & avatars[^\n]*project's avatar component[^\n]*real photo[^\n]*github\.com\/mdanassaif\/Inkfolk[^\n]*opaque ID[^\n]*128 characters[^\n]*Never guess gender/);
  assert.match(guide('SKILL.md'), /names a library, link or asset[^\n]*Picks/, 'a resource the user names must be saved');
  assert.match(auditDoc, /\*\*Picks\*\*[^\n]*when to use it/);

  const qa = guide('references/stateful-qa-critic.md');
  assert.match(qa, /page-size-option-contrast/);
  assert.match(qa, /low-contrast-text/);
  assert.match(qa, /unloaded-webfonts/);
  assert.match(qa, /stuck-hidden-reveal/);
  assert.match(qa, /svg-system-font-hero/);
  assert.match(qa, /unloaded-css-image/);
  assert.match(qa, /data-must-see/);
  assert.match(qa, /indistinguishable-active-control/);
  assert.match(qa, /mono-ui-chrome/);
  assert.match(qa, /html-pill-cloud/);
  assert.match(qa, /translucent-overlap/);
  assert.match(qa, /offscreen-clipped-element/);
  assert.match(qa, /cropped-media-aspect/);
  assert.match(qa, /bottom-clipped-reveal/);
  assert.match(qa, /responsive-reflow-break/);
  assert.match(guide('references/persuade-pages.md'), /5W1H narrative arc/i);
  assert.match(guide('references/persuade-pages.md'), /Scroll-first discovery/i);
  assert.match(guide('references/persuade-pages.md'), /lock color polarity/i);
  assert.match(guide('references/persuade-pages.md'), /landing-navbar-search/);
  assert.match(guide('references/slop-traits.md'), /mono-ui-chrome/);
  assert.match(guide('references/slop-traits.md'), /html-pill-cloud/);
  assert.match(guide('references/motion-and-feel.md'), /Complete pinned chapters before unpinning/i);
  assert.match(auditDoc, />= 10` items[^]*triage the \*\*entire\*\* collection[^]*explicit user approval before sending local files/i);
  assert.match(qa, /privacy-gate\.mjs check-quality --plan \S+ --evidence/);
  const [examplePlan, example] = qa.split('```json').slice(1).map(block => JSON.parse(block.split('```')[0]));
  assert.deepEqual(evaluateQualityGate(example, examplePlan).failed_criteria, ['flows'], 'the QA example should fail only its reported save');
  assert.match(qa, /light and dark app themes against both OS appearances, especially a light app on a dark OS/);
  assert.match(qa, /Native OS menus can be absent from DOM and page captures/);
  assert.match(qa, /4-Pillar Validation/i);
  assert.match(qa, /anti-drift fidelity/i);
  // User-owned reference library: no bundled personal examples or private-library artifacts inside skills/recast/
  assert.equal(existsSync(join(ROOT, 'skills/recast/examples')), false, 'skills/recast/examples must not ship bundled example pages');
  const forbiddenExtRe = /\.(?:jsonl?|html|jpe?g|png|webp)$/i;
  const forbiddenDirs = new Set(['shots']);
  const walkRecastClean = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      const rel = full.slice(ROOT.length + 1).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        assert.equal(forbiddenDirs.has(ent.name.toLowerCase()), false, `private-library directory must not exist in public repo: ${rel}`);
        walkRecastClean(full);
      } else if (ent.isFile()) {
        assert.equal(forbiddenExtRe.test(ent.name), false, `data/HTML/image artifact must not exist under skills/recast/: ${rel}`);
      }
    }
  };
  walkRecastClean(join(ROOT, 'skills/recast'));

  const skillDoc = guide('SKILL.md');
  const patternDocs = ['patterns-skeletons', 'patterns-type-space', 'patterns-motion', 'slop-traits'];
  const captureTools = ['ref-capture', 'motion-capture', 'compare-sheet', 'ref-triage'];
  for (const name of captureTools) {
    const script = join(SCRIPTS_DIR, name + '.mjs');
    runNode('--check', script);
    assert.ok(runNode(script, '--help').includes(name + '.mjs'));
  }
  const skillScan = scanPathPrivacy(join(ROOT, 'skills/recast'), { strictPublic: true });
  assert.deepEqual(skillScan.blocking, [], 'all shipped Recast files must pass strict privacy checks');
  for (const doc of [skillDoc, guide('references/app-screens.md'), guide('references/persuade-pages.md')]) {
    for (const name of captureTools) assert.ok(doc.includes(name + '.mjs'), name);
    assert.match(doc, /layout boldness, scale, typography and motion feel/);
  }
  for (const doc of [skillDoc, ...['app-screens', 'persuade-pages', 'motion-and-feel', 'audit-and-direction', 'design-before-code']
    .map(name => guide('references/' + name + '.md'))]) {
    for (const name of patternDocs) assert.ok(doc.includes(name + '.md'), name);
  }
  const outlines = guide('references/patterns-skeletons.md');
  for (const [prefix, count] of [['LP', 10], ['DB', 7]]) {
    for (let i = 1; i <= count; i++) assert.ok(outlines.includes('### ' + prefix + '-' + String(i).padStart(2, '0')));
  }
  assert.equal(outlines.match(/^```text$/gm).length, 17);
  assert.equal(guide('references/slop-traits.md').match(/^\| \d+ \|/gm).length, 12);
  assert.match(guide('references/patterns-type-space.md'), /clamp\(/);
  assert.match(guide('references/patterns-motion.md'), /cubic-bezier\([^]*prefers-reduced-motion: reduce/);
  assert.equal(scanPrivacy('JEV_API_KEY=' + 'x'.repeat(24)).ok, false);
  assert.match(skillDoc, /Clarify surface and style before building/);
  assert.match(skillDoc, /interactive multiple-choice/i);
  assert.match(skillDoc, /numbered options/i);
  assert.match(skillDoc, /New landing page, launch or showcase/);
  assert.match(skillDoc, /existing UI, `Operate`, and `Read` surfaces/);
  assert.match(skillDoc, /\.recast\/references\//);
  assert.match(skillDoc, /~\/\.recast\/references\//);
  assert.match(skillDoc, /ask permission before saving/i);
  for (const surface of ['Persuade', 'Operate', 'Read']) assert.ok(skillDoc.includes(`\`${surface}\``), `SKILL.md must group ${surface}`);
  assert.match(skillDoc, /\/emblem/, 'recast SKILL.md must route static brand assets to /emblem');
  const emblemDoc = readFileSync(join(ROOT, 'skills/emblem/SKILL.md'), 'utf8');
  assert.match(emblemDoc, /1600x400/, 'emblem SKILL.md must cover 1600x400 README banners');
  assert.match(emblemDoc, /1280x640/, 'emblem SKILL.md must cover 1280x640 OG cards');
  assert.match(emblemDoc, /border flood-fill/i, 'emblem SKILL.md must preserve die-cut extraction craft');
  assert.match(emblemDoc, /Mandatory 4-Gate Visual QA/i, 'emblem SKILL.md must preserve 4-gate visual QA');
  for (const appStyle of ['daylight-cards', 'workbench', 'telemetry']) {
    assert.ok(skillDoc.includes(`\`${appStyle}\``), `SKILL.md must offer app style ${appStyle}`);
    assert.ok(guide('references/creative-synthesis.md').includes(`\`${appStyle}\``), `creative-synthesis.md must define app style ${appStyle}`);
  }
  assert.match(skillDoc, /references\/persuade-pages\.md/);
  const persuade = guide('references/persuade-pages.md');
  assert.match(persuade, /\.recast\/references\//);
  assert.match(persuade, /~\/\.recast\/references\//);
  assert.match(auditDoc, /\.recast\/references\//);
  assert.match(auditDoc, /~\/\.recast\/references\//);

  // Private reference-library learning contract across main flow and standalone landing/app fast paths
  for (const rel of ['SKILL.md', 'references/persuade-pages.md', 'references/app-screens.md', 'references/audit-and-direction.md']) {
    const txt = guide(rel);
    assert.match(txt, /\.recast\/references\//, `${rel} must check project-local .recast/references/`);
    assert.match(txt, /~\/\.recast\/references\//, `${rel} must check private reference library ~/.recast/references/`);
    assert.match(txt, /INDEX\.md/, `${rel} must read INDEX.md in the reference library`);
    assert.match(txt, /shortlist/i, `${rel} must consult the library shortlist before building`);
    assert.match(txt, /2[–-]3\s+shortlisted/i, `${rel} must open 2-3 shortlisted references matching the surface`);
    assert.match(
      txt,
      /library folder exists and is non-empty without a shortlist[^.\n]*`INDEX\.md`[^.\n]*triage/i,
      `${rel} must use INDEX.md and triage when the library folder exists and is non-empty without a shortlist`,
    );
    assert.match(
      txt,
      /only when the private reference library folder is absent or empty[^.\n]*product's own domain material[^.\n]*\.recast\/brief\.md[^.\n]*no local reference library/i,
      `${rel} must restrict no-reference fallback strictly to when the private reference library folder is absent or empty`,
    );
    assert.doesNotMatch(
      txt,
      /library or shortlist (?:is absent|present)/i,
      `${rel} must not fall back to no-reference merely because a shortlist is absent`,
    );
    assert.match(txt, /\.recast\/brief\.md/, `${rel} must write reference notes to .recast/brief.md`);
    assert.match(txt, /reasoning,\s*structure,\s*and\s*detail/i, `${rel} must record reasoning, structure, and detail per reference`);
    assert.match(
      txt,
      /(?:never|not)[^.\n]*look[^.\n]*brand(?:ing)?[^.\n]*copy[^.\n]*code/i,
      `${rel} must forbid copying visual look, branding, copy, or code from references`,
    );
    assert.match(
      txt,
      /before saying done[^.\n]*compare[^.\n]*references/i,
      `${rel} must compare the built result against the chosen references before saying done`,
    );
    assert.match(
      txt,
      /write down[^.\n]*\.recast\/brief\.md[^.\n]*where (?:it|the result) still looks like AI slop/i,
      `${rel} must write down where the result still looks like AI slop`,
    );
    assert.match(
      txt,
      /fix[^.\n]*gaps[^.\n]*explicitly flag any remaining/i,
      `${rel} must fix AI-slop gaps or explicitly flag remaining ones before finishing`,
    );
  }
  // Standalone fast paths must require writing reference notes to .recast/brief.md before building
  for (const rel of ['references/persuade-pages.md', 'references/app-screens.md']) {
    assert.match(guide(rel), /record in `\.recast\/brief\.md` before building/i, `${rel} must require .recast/brief.md reference notes before building`);
  }
  // audit-and-direction.md must preserve the triage-first rule when a shortlist is for a different surface or >= 10 items lack a surface-matched shortlist
  assert.match(
    auditDoc,
    /shortlist was scored for a different surface[^.\n]*>= 10` items without a surface-matched shortlist[^.\n]*triage the collection first before picking 2[–-]3 matches/i,
    'audit-and-direction.md must require triaging first when a shortlist was scored for a different surface or >= 10 items lack a surface-matched shortlist',
  );
  // Landing no-reference criteria belong only in persuade-pages.md; app screens and shared docs use surface-appropriate criteria
  const landingNoRefSentence =
    'With no reference, count in your frames: the shape in five jobs, a trade-made focal scene, six distinct compositions, and a strong closing screen.';
  assert.ok(
    guide('references/persuade-pages.md').includes(landingNoRefSentence),
    'references/persuade-pages.md must include the landing no-reference criteria sentence',
  );
  for (const rel of ['SKILL.md', 'references/app-screens.md', 'references/design-before-code.md']) {
    assert.equal(
      guide(rel).includes(landingNoRefSentence),
      false,
      `${rel} must not copy the landing-page no-reference sentence`,
    );
  }
  assert.match(
    guide('references/app-screens.md'),
    /With no reference,[^.\n]*primary task[^.\n]*within 5 seconds[^.\n]*one distinctive[^.\n]*shape[^.\n]*job[^.\n]*empty,\s*error,\s*and loading states/i,
    'references/app-screens.md must state app-screen no-reference criteria (primary task visible within 5 seconds, one distinctive shape doing a job, clear empty/error/loading states)',
  );
  assert.match(
    guide('SKILL.md'),
    /With no reference,[^.\n]*landing pages[^.\n]*\.\/references\/persuade-pages\.md\)[^.\n]*(?:dashboards|app screens)[^.\n]*\.\/references\/app-screens\.md\)\s*\([^.\n]*primary task[^.\n]*within 5 seconds[^.\n]*one distinctive[^.\n]*shape[^.\n]*job[^.\n]*empty,\s*error,\s*and loading states[^.\n]*\)/i,
    'SKILL.md must route no-reference checks to ./references/persuade-pages.md for landing pages and ./references/app-screens.md (with app-screen criteria) for dashboards/app screens',
  );
  assert.match(
    guide('references/design-before-code.md'),
    /With no reference,[^.\n]*\.\/persuade-pages\.md\)[^.\n]*for landing pages[^.\n]*\.\/app-screens\.md\)[^.\n]*for app screens/i,
    'references/design-before-code.md must route no-reference checks to ./persuade-pages.md for landing pages and ./app-screens.md for app screens',
  );
  // audit-and-direction.md .recast/brief.md template must include dedicated reference-learning and post-build AI-slop sections
  assert.match(auditDoc, /# \.recast\/brief\.md/, 'audit-and-direction.md must provide a .recast/brief.md template');
  assert.match(auditDoc, /## References Used \(Reasoning, Structure, Detail/, 'audit-and-direction.md brief template must include a References Used section');
  assert.match(auditDoc, /## Post-Build Comparison & AI-Slop Check/, 'audit-and-direction.md brief template must include a Post-Build AI-Slop Check section');
  assert.match(dbc, /Compare `r01` against the shortlisted references recorded in `\.recast\/brief\.md`[^\n]*where it still looks like AI slop/i, 'design-before-code.md must compare r01 against brief references and note AI slop');
  // References are studied live and in motion, then beaten; the build is verified in motion. motion-and-feel.md owns the checklist.
  const motionDoc = guide('references/motion-and-feel.md');
  const section = (heading) => {
    const start = motionDoc.indexOf(`\n${heading}\n`);
    assert.ok(start >= 0, `motion-and-feel.md must keep the "${heading}" section other files link to`);
    const end = motionDoc.indexOf('\n## ', start + 1);
    return motionDoc.slice(start, end < 0 ? undefined : end);
  };
  const study = section('## Study references live');
  const verify = section('## 6. Verify it in motion');
  const briefTemplate = auditDoc.slice(auditDoc.indexOf('# .recast/brief.md\n'), auditDoc.indexOf('# DESIGN.md\n'));
  assert.match(study, /live in a browser\*\*[^.\n]*both desktop \(1440\) and mobile \(390\)/i, 'motion-and-feel.md must study references live at both viewports');
  assert.match(study, /HTML source or viewing a static screenshot is not enough/i);
  assert.match(study, /Record per reference in `\.recast\/brief\.md`/);
  for (const field of ['Entrance animations', 'Scroll behavior', 'Hover states', 'Transitions', 'Micro-interactions', 'Timing and easing', 'Interaction flows', 'Mobile feel']) {
    assert.ok(study.includes(`| **${field}** |`), `motion-and-feel.md live study must cover ${field}`);
    assert.ok(briefTemplate.includes(`- **${field}:**`), `the .recast/brief.md template must record ${field}`);
  }
  assert.match(study, /Pinning, parallax, reveal, scroll-linked/i);
  assert.match(study, /durations and curves/i);
  assert.match(study, /choosing, ordering, or acting/i);
  assert.match(study, /\*\*Mobile feel\*\*[^\n]*Touch response[^\n]*reduced motion/i);
  assert.match(study, /Beat the reference, not copy it[^\n]*floor to outdo, never a template/i);
  assert.match(briefTemplate, /beat it, not copy it:\*\*[^\n]*floor to outdo/i, 'the .recast/brief.md template must say how the build beats each reference');
  assert.match(verify, /Before claiming done[^\n]*both desktop \(1440\) and mobile \(390\)[^\n]*recording or a sequence of frames across scroll and key interactions/i);
  assert.match(verify, /page-check\.mjs/);
  assert.match(verify, /Compare the frames or recordings against the references' motion and UX notes in `\.recast\/brief\.md`/);
  assert.match(verify, /Write in `\.recast\/brief\.md` where motion or UX still feels unconsidered or generic[^\n]*Fix those gaps[^\n]*explicitly flag any remaining/);
  assert.match(briefTemplate, /In-motion comparison:\*\*[^\n]*desktop \+ mobile/);
  assert.match(briefTemplate, /Where motion or UX still feels unconsidered or generic:\*\*/);
  for (const rel of ['SKILL.md', 'references/persuade-pages.md', 'references/app-screens.md', 'references/audit-and-direction.md', 'references/design-before-code.md']) {
    const txt = guide(rel);
    assert.match(txt, /motion-and-feel\.md#study-references-live\)/, `${rel} must link the live reference study`);
    assert.match(txt, /motion-and-feel\.md#6-verify-it-in-motion\)/, `${rel} must link the in-motion verification`);
    assert.match(txt, /live in a browser at (?:both )?desktop \(1440\) and mobile \(390\)/i, `${rel} must open references live at both viewports`);
    assert.match(txt, /beat (?:it|them|the reference), not copy (?:it|them)/i, `${rel} must beat references, not copy them`);
    assert.match(txt, /where motion or UX still feels unconsidered or generic/i, `${rel} must log unconsidered or generic motion`);
  }
  for (const rel of ['SKILL.md', 'references/persuade-pages.md', 'references/app-screens.md', 'references/design-before-code.md']) {
    assert.match(guide(rel), /recording or frame sequence across scroll and key interactions on (?:both )?desktop and mobile/i, `${rel} must capture the build in motion at both viewports`);
  }
  for (const style of ['object', 'poster', 'editorial', 'studio', 'utility', 'product']) assert.match(persuade, new RegExp(`\\*\\*\`${style}\`\\*\\*`), `persuade-pages must define style ${style}`);
  assert.match(persuade, /ask \*\*one short question\*\* offering the six styles/i);
  for (const need of [/scene table/, /One choice, every listener/, /If the page has this, it needs that/, /still-page/, /dead-press/, /reduced motion/i, /sticky footer/i, /Toggle back to the default state in one click/i, /horizontal stepper/i, /without strikethrough/i]) assert.match(guide('references/motion-and-feel.md'), need);
  assert.doesNotMatch(guide('references/motion-and-feel.md'), /\|\s*Close\s*\|[^\n]*\bease-in\b(?!-out)/i, 'motion-and-feel.md must not tell agents to use bare ease-in on Close');
  assert.doesNotMatch(guide('references/motion-and-feel.md'), /ease:\s*'power2\.out'[^\n]*scrollTrigger:\s*scrub/, 'motion-and-feel.md scrubbed ScrollTrigger snippet must use ease: none');
  assert.match(guide('SKILL.md'), /stateful QA[^\n]*`Operate`, `Read`, and existing-UI/i, 'SKILL.md Phase 4 must match standalone landing-page/asset routing');
  assert.match(persuade, /page-check\.mjs index\.html --landing/);
  // The landing brief won against a longer rulebook because it stays short and asks for an experience first.
  for (const demand of [/One living object/, /Scrolling works it/, /Hands can play with it/, /main task happens on it/, /choice changes it/, /at least two such rounds/, /without a click/, /has a face/]) assert.match(persuade, demand);
  assert.ok(persuade.split(/\s+/).length < 1000, 'the landing brief must stay short enough to be followed');
  assert.match(guide('SKILL.md'), /persuade-pages\.md\) and work from it alone/);
  assert.match(guide('SKILL.md'), /motion-and-feel\.md/);
  // New app screens get the same short, standalone brief: without it every trade got a banner over two lists.
  const appScreens = guide('references/app-screens.md');
  assert.match(guide('SKILL.md'), /app-screens\.md\) and work from it alone/);
  for (const demand of [/Draw the thing itself/, /Sketch three first screens/, /One scene holds the state/, /Trouble shows in three seconds/, /Numbers have a body/, /The scene is the control/, /Change is visible/, /Glance test/, /Swap test/, /at least two such rounds/, /Totals equal their rows/, /without scrolling sideways/]) assert.match(appScreens, demand);
  assert.ok(appScreens.split(/\s+/).length < 1000, 'the app-screen brief must stay short enough to be followed');
  for (const file of ['SKILL.md', 'references/persuade-pages.md', 'references/stateful-qa-critic.md']) assert.match(guide(file), /scripts\/page-check\.mjs/);
  for (const rel of activeDocs) {
    const txt = readFileSync(join(ROOT, rel), 'utf8');
    assert.doesNotMatch(txt, /examples\/(?:lapis|tuk|four-shaft|pilot-desk)\.html/, `dangling removed example ref in ${rel}`);
  }
  console.log('[guidance, licensing & coherence] OK');

  // 3. Cross-file slop-scan undefined CSS custom property test + privacy-gate CLI test
  const work = mkdtempSync(join(tmpdir(), 'recast-core-suite-'));
  try {
    const uiDir = join(work, 'ui');
    mkdirSync(uiDir, { recursive: true });
    writeFileSync(join(uiDir, 'tokens.css'), ':root { --bg: #111; --ink: #eee; }\n');
    writeFileSync(join(uiDir, 'card.css'), '.card { background: var(--bg); color: var(--ink); border: 1px solid var(--border-subtle); gap: var(--opt, 8px); }\n');
    const oneFile = JSON.parse(runNode(join(SCRIPTS_DIR, 'slop-scan.mjs'), join(uiDir, 'card.css'), '--json'));
    assert.equal(oneFile.ui_file_count, 1, 'slop-scan must accept one file and leave its neighbours alone');
    const scanOut = JSON.parse(runNode(join(SCRIPTS_DIR, 'slop-scan.mjs'), uiDir, '--json'));
    assert.deepEqual(scanOut.undefined_css_vars, ['--border-subtle']);
    assert.equal(scanOut.frontend_ux_lint_counts['undefined-css-var'], 1);
    assert.equal(scanOut.design_md_present, false, 'design_md_present should be false when no DESIGN.md exists');

    // Monorepo docs/DESIGN.md discovery at ../docs/DESIGN.md and ../../docs/DESIGN.md
    const monoRoot = join(work, 'mono');
    const monoUi = join(monoRoot, 'apps/web');
    const monoSrc = join(monoUi, 'src');
    mkdirSync(join(monoRoot, 'docs'), { recursive: true });
    mkdirSync(monoSrc, { recursive: true });
    writeFileSync(join(monoRoot, 'docs/DESIGN.md'), '# Design System\n');
    writeFileSync(join(monoSrc, 'App.tsx'), 'export function App() { return <div className="h-28 w-28 animate-pulse rounded-full" />; }\n');
    const scanMonoOneUp = JSON.parse(runNode(join(SCRIPTS_DIR, 'slop-scan.mjs'), join(monoRoot, 'apps'), '--json'));
    assert.equal(scanMonoOneUp.design_md_present, true, 'slop-scan must detect ../docs/DESIGN.md');
    const scanMonoTwoUp = JSON.parse(runNode(join(SCRIPTS_DIR, 'slop-scan.mjs'), monoUi, '--json'));
    assert.equal(scanMonoTwoUp.design_md_present, true, 'slop-scan must detect ../../docs/DESIGN.md');
    assert.equal(scanMonoTwoUp.slop_counts['pulsing-dot'] ?? 0, 0, 'large 112px skeleton circle must not trigger pulsing-dot');

    // Palette objects written to inline variables: excuse matching keys only, and list what was excused
    const jsDir = join(work, 'js-ui');
    mkdirSync(jsDir, { recursive: true });
    const scanJs = (setter) => {
      writeFileSync(join(jsDir, 'palette.js'), `const palette = { ink: '#111', 'on-user': '#fff' };\nconst st = document.body.style;\n${setter}\n`);
      writeFileSync(join(jsDir, 'index.html'), '<style>:root{--gap:8px} p{color:var(--ink);background:var(--on-user);gap:var(--gap);border-color:var(--typo);outline-color:var(--color)}</style><p>Hi</p>');
      const out = JSON.parse(runNode(join(SCRIPTS_DIR, 'slop-scan.mjs'), jsDir, '--json'));
      return [out.undefined_css_vars, out.js_palette_css_vars];
    };
    for (const setter of [
      "for (const [k, v] of Object.entries(palette)) st.setProperty('--' + k, v)",
      'for (const [k, v] of Object.entries(palette)) st.setProperty(`--${k}`, v)',
      'const inline = Object.fromEntries(Object.entries(palette).map(([k, v]) => [`--${k}`, v]))',
      "st.cssText = Object.entries(palette).map(([k, v]) => `--${k}:${v}`).join(';')",
    ]) {
      assert.deepEqual(scanJs(setter), [['--color', '--typo'], ['--ink', '--on-user']], setter);
    }
    for (const setter of [
      '// nothing writes the palette',
      "for (const [k, v] of Object.entries(palette)) st.setProperty('--theme-' + k, v)",
      "for (const k in palette) st.setProperty('color', `var(--${k})`)",
    ]) {
      assert.deepEqual(scanJs(setter), [['--color', '--ink', '--on-user', '--typo'], []], setter);
    }
    assert.deepEqual(scanJs('st.setProperty(`--typo`, "red")')[0], ['--color', '--ink', '--on-user']);

    // Importing slop-scan.mjs as an ESM module must not execute CLI main() or exit, and its exports must work directly.
    assert.equal(typeof scanDir, 'function');
    assert.equal(typeof diffKept, 'function');
    assert.equal(typeof defaultSnapshotPath, 'function');
    assert.equal(typeof summarizeKept, 'function');

    // --kept must end with what changed: agents read only the tail of a long report
    const keptUi = join(work, 'kept-ui');
    mkdirSync(keptUi, { recursive: true });
    const writeUi = (name, body) => writeFileSync(join(keptUi, name), body);
    writeUi('tokens.css', ':root { --ink: #111; }\n');
    writeUi('Old.tsx', 'import { Sparkles } from "lucide-react";\nexport const Old = () => <Sparkles />;\n');
    writeUi('client.ts', 'export const list = () => studio.get<Item[]>("/items");\n');
    const keptSnap = join(work, 'kept.json');
    const scanKept = async (...args) => {
      const { code, stdout } = await spawnNode([join(SCRIPTS_DIR, 'slop-scan.mjs'), keptUi, ...args]);
      return { code, tail: stdout.trimEnd().split('\n').slice(-10).join('\n') };
    };
    const before = await spawnNode([join(SCRIPTS_DIR, 'slop-scan.mjs'), keptUi, '--before', keptSnap, '--json']);
    assert.equal(JSON.parse(before.stdout).files, undefined, 'per-file state belongs in the snapshot, not the printed report');
    const idle = await scanKept('--kept', keptSnap, '--json');
    assert.match(idle.tail, /no files changed/i);
    assert.doesNotMatch(idle.tail, /ai-cliche-icons/, 'leave findings in untouched files out of the summary');
    // Adding a single changed file with a 2nd icon lib + an undefined CSS var must surface both in kept_check.summary.
    writeUi('Card.tsx', 'import { House } from "@phosphor-icons/react";\nexport const Card = () => <p className="uppercase tracking-widest"><House /></p>;\n');
    writeUi('card.css', '.card { color: var(--typo-missing); }\n');
    writeUi('client.ts', 'export const list = () => studio.get<Item[]>("/items");\nexport const inbox = () => studio.get<Inbox>("/notifications", { params: {} });\nexport const drop = (id) => studio.delete(`/items/${id}`);\n');
    for (const args of [['--json'], []]) {
      const { code, tail } = await scanKept('--kept', keptSnap, ...args);
      assert.equal(code, 0);
      assert.match(tail, /3 files changed/);
      assert.match(tail, /undefined-css-var 1 \(was 0\)/, 'undefined CSS vars in changed files must appear in --kept summary');
      assert.match(tail, /2 libraries in use: @phosphor-icons\/react, lucide-react/, 'repo-wide mixed icon libraries must surface when changed file introduces a 2nd lib');
      assert.match(tail, /changed since/, 'the whole summary must fit in ten lines');
      assert.match(tail, /Card\.tsx/);
      assert.match(tail, /GET \/notifications/);
      assert.match(tail, /DELETE \/items\/:param/);
      assert.doesNotMatch(tail, /GET \/items\b/, 'an existing call is not new');
      assert.match(tail, /QA: not run/);
    }

    // Letters in a circle standing in for a person; capitalized words and `initialX` props are not
    writeUi('People.tsx', `export const People = () => <><span className="rounded-full">{initials}</span>
      <i>{item.initials}</i><b>{peerInitials(p.name, p.id)}</b><u>{user.name.charAt(0).toUpperCase()}</u>
      <p>{word.charAt(0).toUpperCase() + word.slice(1)}</p><Embed initialPicks={initialPicks}>{initialPicks}</Embed></>;\n`);
    assert.match((await scanKept('--kept', keptSnap)).tail, /initials-avatar 4 \(was 0\)/);

    const planPath = join(work, 'plan.json');
    const goodEvidencePath = join(work, 'good-evidence.json');
    const badEvidencePath = join(work, 'bad-evidence.json');
    const url = 'https://app.example/workspace';
    const plan = {
      target: 'app',
      flows: Array.from({ length: 7 }, (_, i) => ({
        id: `F${i}`, url, action: `Open dashboard ${i}`, expected: `dashboard-${i}`,
      })),
    };
    const results = plan.flows.map(({ id, expected }) => ({ id, url, observed: expected, pass: true }));
    const goodEvidence = {
      dom_audit_pass: true,
      dom_issues_count: 0,
      unresolved_reviews_count: 0,
      wiring_dropped: 0,
      wave2_pileup_files: 0,
      project_checks_pass: true,
      rendered_ui_pass: true,
      flows: results,
      theme_surfaces: { light: 'light' },
      keyboard: { selects: [], dialogs: [] },
      accessibility_pass: true,
      responsive_pass: true,
      performance_pass: true,
    };
    const grade = (flows, baseline = plan) => evaluateQualityGate({ ...goodEvidence, flows }, baseline).verdict;
    const replaceFirst = change => [{ ...results[0], ...change }, ...results.slice(1)];
    assert.deepEqual({
      complete: grade(results), reordered: grade([...results].reverse()),
      partial: grade(results.slice(0, 1)), repeated: grade(Array(7).fill(results[0])),
      substituted: grade(replaceFirst({ id: 'F7' })), extra: grade([...results, results[0]]),
      noPlan: evaluateQualityGate(goodEvidence).verdict,
      duplicatePlan: grade(results, { ...plan, flows: [...plan.flows, plan.flows[0]] }),
      prototype: grade(replaceFirst({ url: 'file:///tmp/.recast/index.html' })),
      wrongRoute: grade(replaceFirst({ url: url + '/other' })),
      wrongOrigin: grade(replaceFirst({ url: 'https://other.example/workspace' })),
      wrongItem: grade(replaceFirst({ observed: 'dashboard-1', expected: 'dashboard-1' })),
    }, {
      complete: 'PASS', reordered: 'PASS', partial: 'UNVERIFIED', repeated: 'UNVERIFIED',
      substituted: 'UNVERIFIED', extra: 'UNVERIFIED', noPlan: 'UNVERIFIED', duplicatePlan: 'UNVERIFIED',
      prototype: 'FAIL', wrongRoute: 'FAIL', wrongOrigin: 'FAIL', wrongItem: 'FAIL',
    });
    for (const badUrl of ['file:///tmp/.recast/index.html', 'https://app.example/.recast/index.html',
      'https://app.example/%2Erecast/mockups/r01/index.html', 'https://user:pass@app.example/workspace', '/workspace', 'data:text/html,preview', null]) {
      const invalid = { ...plan, flows: plan.flows.map(row => ({ ...row, url: badUrl })) };
      assert.equal(grade(results.map(row => ({ ...row, url: badUrl })), invalid), 'UNVERIFIED');
    }
    const nonFileProtoPlan = { target: 'prototype', flows: [{ id: 'F0', url: 'https://app.example/mock.html', action: 'Open', expected: 'ok' }] };
    assert.equal(evaluateQualityGate({ ...goodEvidence, flows: [{ id: 'F0', url: 'https://app.example/mock.html', observed: 'ok', pass: true }] }, nonFileProtoPlan).verdict, 'UNVERIFIED', 'prototype target must reject non-file: URLs');
    for (const invalid of [null, {}, { ...plan, target: 'unknown' }, { ...plan, flows: [null] },
      { ...plan, flows: [] }, { ...plan, flows: plan.flows.map(row => ({ ...row, action: ' ' })) },
      { ...plan, flows: plan.flows.map((row, i) => ({ ...row, ...results[i] })) }]) {
      assert.equal(grade(results, invalid), 'UNVERIFIED');
    }
    assert.equal(grade(replaceFirst({ url: null })), 'UNVERIFIED');
    assert.equal(grade(replaceFirst({ pass: false })), 'FAIL');
    assert.equal(grade([...results, { ...results[0], pass: false }]), 'FAIL');
    writeFileSync(planPath, JSON.stringify(plan));
    writeFileSync(goodEvidencePath, JSON.stringify(goodEvidence));
    writeFileSync(badEvidencePath, JSON.stringify({ ...goodEvidence, wiring_dropped: 2, critic_verdict: 'fix' }));

    const isolatedHome = join(work, 'isolated-home');
    mkdirSync(isolatedHome, { recursive: true });
    const isolatedOpts = { cwd: isolatedHome, env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome } };
    const quality = [join(SCRIPTS_DIR, 'privacy-gate.mjs'), 'check-quality', '--json'];
    const missingPlan = await spawnNode([...quality, '--evidence', goodEvidencePath], isolatedOpts);
    assert.equal(missingPlan.code, 2);
    assert.match(missingPlan.stderr, /--plan/);
    const passProc = await spawnNode([...quality, '--plan', planPath, '--evidence', goodEvidencePath], isolatedOpts);
    assert.equal(passProc.code, 0);
    assert.equal(JSON.parse(passProc.stdout).verdict, 'PASS');
    assert.equal(JSON.parse(passProc.stdout).target, 'app');

    const receipt = [...quality, '--plan', planPath, '--evidence', goodEvidencePath, '--snapshot', keptSnap];
    assert.equal((await spawnNode(receipt, isolatedOpts)).code, 0);
    assert.match((await scanKept('--kept', keptSnap, '--json')).tail, /QA: PASS, current/);
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(keptUi, 'Card.tsx'), later, later);
    assert.match((await scanKept('--kept', keptSnap, '--json')).tail, /QA: PASS is stale.*1 file/, 'an edit after QA needs another run');
    // Reset future mtime to now, refresh QA receipt, then verify deleting a file AND reverting a file (even with old mtime) both mark QA stale.
    const now = new Date();
    utimesSync(join(keptUi, 'Card.tsx'), now, now);
    assert.equal((await spawnNode(receipt, isolatedOpts)).code, 0);
    assert.match((await scanKept('--kept', keptSnap, '--json')).tail, /QA: PASS, current/);
    rmSync(join(keptUi, 'card.css'));
    assert.match((await scanKept('--kept', keptSnap, '--json')).tail, /QA: PASS is stale.*1 file/, 'deleting a file after QA must mark QA stale');
    assert.equal((await spawnNode(receipt, isolatedOpts)).code, 0);
    writeUi('client.ts', 'export const list = () => studio.get<Item[]>("/items");\n');
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(keptUi, 'client.ts'), past, past);
    assert.match((await scanKept('--kept', keptSnap, '--json')).tail, /QA: PASS is stale.*1 file/, 'reverting a file after QA must mark QA stale even with older mtime');
    // A new --before snapshot at the same path must not inherit an old .qa.json receipt.
    rmSync(keptSnap);
    assert.equal((await spawnNode([join(SCRIPTS_DIR, 'slop-scan.mjs'), keptUi, '--before', keptSnap, '--json'])).code, 0);
    assert.match((await scanKept('--kept', keptSnap, '--json')).tail, /QA: not run\./, 'new snapshot must invalidate stale .qa.json');
    // Snapshot path validation must reject missing files AND directories.
    assert.equal((await spawnNode([...receipt.slice(0, -1), join(work, 'missing.json')], isolatedOpts)).code, 2, 'reject a receipt for an unknown snapshot');
    assert.equal((await spawnNode([...receipt.slice(0, -1), keptUi], isolatedOpts)).code, 2, 'reject a directory passed to --snapshot');

    const failProc = await spawnNode([...quality, '--plan', planPath, '--evidence', badEvidencePath], isolatedOpts);
    assert.equal(failProc.code, 1);
    assert.equal(JSON.parse(failProc.stdout).verdict, 'FAIL');

    // Quality criteria unit coverage
    for (const [field, badVal] of [
      ['dom_audit_pass', false],
      ['dom_issues_count', 1],
      ['unresolved_reviews_count', 1],
      ['wiring_dropped', 1],
      ['wave2_pileup_files', 1],
      ['visual_gate_verdict', 'FAIL_DEFECT'],
      ['critic_verdict', 'fix'],
      ['project_checks_pass', false],
      ['rendered_ui_pass', false],
      ['flows', []],
      ['accessibility_pass', false],
      ['responsive_pass', false],
      ['performance_pass', false],
    ]) {
      const q = evaluateQualityGate({ ...goodEvidence, [field]: badVal }, plan);
      assert.equal(q.eligible, false, `quality gate should reject ${field}=${badVal}`);
    }
    const verdict = change => evaluateQualityGate({ ...goodEvidence, ...change }, plan).verdict;
    const refPlan = { ...plan, references: [{ id: 'R1', source: 'dashboard example', job: 'filter motion' }] };
    const note = { id: 'R1', observed: 'Focal card carries the total', motion: 'Bars grow 220ms ease-out', applied: 'Projects header' };
    const withRefs = references => evaluateQualityGate({ ...goodEvidence, references }, refPlan).verdict;
    assert.equal(withRefs([note]), 'PASS');
    for (const bad of [undefined, [], [{ ...note, id: 'R2' }], [{ ...note, motion: ' ' }], [{ ...note, applied: undefined }]]) {
      assert.equal(withRefs(bad), 'UNVERIFIED', 'a reference counts only once it was observed and used');
    }
    assert.equal(evaluateQualityGate(goodEvidence, { ...plan, references: [] }).verdict, 'PASS', 'references stay optional');
    const [beforeShot, afterShot] = ['before.png', 'after.png'].map((name) => join(work, name));
    writeFileSync(beforeShot, 'old layout');
    writeFileSync(afterShot, 'new layout');
    const redesign = { idea: 'Tide curve sets the crossing time', before: beforeShot, after: afterShot, layout_changed: true };
    const redesignVerdict = (change) => evaluateQualityGate({ ...goodEvidence, redesign: change }, { ...plan, depth: 'redesign' }).verdict;
    assert.equal(redesignVerdict(redesign), 'PASS');
    assert.equal(redesignVerdict(undefined), 'UNVERIFIED', 'a redesign needs before and after captures');
    assert.equal(redesignVerdict({ ...redesign, after: join(work, 'missing.png') }), 'UNVERIFIED');
    assert.equal(redesignVerdict({ ...redesign, layout_changed: false }), 'FAIL', 'the old layout with new paint is not a redesign');
    assert.equal(redesignVerdict({ ...redesign, after: beforeShot }), 'FAIL', 'the same capture twice proves nothing');
    for (const badRefType of ['', 'R1', 123, { id: 'R1' }, true]) {
      const q = evaluateQualityGate(goodEvidence, { ...plan, references: badRefType });
      assert.equal(q.verdict, 'UNVERIFIED', `non-array plan.references (${JSON.stringify(badRefType)}) must return UNVERIFIED without throwing`);
      assert(q.failed_criteria.includes('references'));
    }
    assert.equal(evaluateQualityGate({ ...goodEvidence, references: Array(4).fill(note) }, { ...plan, references: ['R1', 'R2', 'R3', 'R4'].map(id => ({ ...refPlan.references[0], id })) }).verdict, 'UNVERIFIED', 'at most three examples per screen');
    const select = { before: 'Recent', expected: 'Name', observed: 'Name' };
    const dialog = { tab_contained: true, escape_closed: true, focus_returned: true };
    const keyboard = { selects: [select], dialogs: [dialog] };
    assert.equal(verdict({ keyboard, theme_surfaces: { light: 'light', dark: 'dark' } }), 'PASS');
    assert.equal(verdict({ keyboard: { ...keyboard, selects: [select, { ...select, observed: 'Recent' }] } }), 'FAIL');
    for (const key of Object.keys(dialog)) {
      assert.equal(verdict({ keyboard: { ...keyboard, dialogs: [{ ...dialog, [key]: false }] } }), 'FAIL');
    }
    for (const theme_surfaces of [undefined, {}, { light: 'light', dark: 'light' }, { dark: 'unknown' }, { other: 'other' }]) {
      assert.equal(verdict({ theme_surfaces }), 'UNVERIFIED');
    }
    for (const incomplete of [undefined, {}, { dialogs: [] }, { selects: [null], dialogs: [] },
      { ...keyboard, selects: [{ ...select, before: 'Name' }] }, { ...keyboard, dialogs: [{ tab_contained: true }] }]) {
      assert.equal(verdict({ keyboard: incomplete }), 'UNVERIFIED');
    }
    console.log('[css-var scan & quality-gate CLI] OK');

    // 4. Public repo hygiene check: public-facing docs and notices contain zero secrets, PII, local paths, or raw stitch_* IDs
    const publicFilesToAudit = [
      'README.md',
      'LICENSE',
      'NOTICE.md',
      'docs/panduan.md',
      'docs/installation.md',
      'skills/recast/SKILL.md',
      ...refFiles,
    ];
    for (const rel of publicFilesToAudit) {
      const content = readFileSync(join(ROOT, rel), 'utf8');
      const res = scanPrivacy(content, { strictPublic: true, sourcePath: rel });
      assert.equal(res.ok, true, `Public repo privacy/hygiene failed on ${rel}: ${JSON.stringify(res.blocking)}`);
    }
    console.log(`[public repo hygiene] OK (${publicFilesToAudit.length} files clean)`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  await runRecastCoreTests();
  console.log('test-recast-core PASSED');
}
