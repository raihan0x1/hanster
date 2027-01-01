// Suite-level skill, doc, model-router, and check-suite contract tests extracted from tests/test-hanster.mjs
// so the main test entrypoint stays comfortably below guard-headless-agents' 256 KB inspection limit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSuite } from '../check-suite.mjs';
import { detectTools, formatReport, readCodexQuota, recommend } from '../../skills/ask-hanster/scripts/model-router.mjs';

export async function runSuiteContractTests({ test, REPO_ROOT }) {
  await test('dojo runs read-only adaptive mastery coaching without adding quizzes to xray', () => {
    const dojoPath = join(REPO_ROOT, 'skills/dojo/SKILL.md');
    const dojoYamlPath = join(REPO_ROOT, 'skills/dojo/agents/openai.yaml');
    assert.equal(existsSync(dojoPath), true, 'skills/dojo/SKILL.md must exist');
    assert.equal(existsSync(dojoYamlPath), true, 'skills/dojo/agents/openai.yaml must exist');

    const dojoSkill = readFileSync(dojoPath, 'utf8');
    const dojoYaml = readFileSync(dojoYamlPath, 'utf8');
    const xraySkill = readFileSync(join(REPO_ROOT, 'skills/xray/SKILL.md'), 'utf8');
    const askSkill = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/SKILL.md'), 'utf8');
    const notice = readFileSync(join(REPO_ROOT, 'NOTICE.md'), 'utf8');

    assert.match(dojoSkill, /^name:\s*dojo$/m);
    assert.match(dojoSkill, /^disable-model-invocation:\s*true$/m);
    assert.match(dojoYaml, /allow_implicit_invocation:\s*false/i);
    assert.ok(Buffer.byteLength(dojoSkill, 'utf8') <= 7168, 'skills/dojo/SKILL.md must stay <= 7 KB');
    assert.match(dojoSkill, /read-only/i);
    assert.match(dojoSkill, /diagnostic/i);
    assert.match(dojoSkill, /one .*question.*turn/i);
    assert.match(dojoSkill, /worked example/i);
    assert.match(dojoSkill, /devil's advocate/i);
    assert.match(dojoSkill, /spaced (?:retrieval|review)/i);
    assert.match(dojoSkill, /transfer|different case/i);
    assert.match(dojoSkill, /no .*0–5|without .*0–5|no numeric.*score/i);
    assert.match(dojoSkill, /save state/i);
    assert.match(dojoSkill, /resume from:/i);
    assert.match(dojoSkill, /never write|do not write|without writing/i);
    assert.match(askSkill, /`\/dojo`/);
    assert.match(xraySkill, /no quizzes/i, 'xray must stay direct and quiz-free');
    assert.match(notice, /janestreet\/agent_skills.*\n.*Copyright \(c\) 2026 Jane Street Group, LLC.*\n.*dojo.*MIT/i);
  });

  await test('compass and ask-hanster probe decision-changing assumptions with a concrete scenario and recommendation in one turn', () => {
    const compassSkill = readFileSync(join(REPO_ROOT, 'skills/compass/SKILL.md'), 'utf8');
    const askSkill = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/SKILL.md'), 'utf8');
    const modesReturn = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/modes-and-return.md'), 'utf8');

    for (const [label, doc] of [
      ['skills/compass/SKILL.md', compassSkill],
      ['skills/ask-hanster/SKILL.md', askSkill],
      ['skills/ask-hanster/references/modes-and-return.md', modesReturn],
    ]) {
      assert.match(doc, /hidden assumption|second-order/i, `${label} must probe hidden assumptions / second-order trade-offs`);
      assert.match(doc, /changes the (?:decision|goal)/i, `${label} must scope assumption probing to decision-changing answers`);
      assert.match(doc, /concrete scenario/i, `${label} must ground assumption probing in a concrete scenario`);
      assert.match(doc, /recommendation/i, `${label} must include a recommendation`);
      assert.match(doc, /same turn/i, `${label} must pair the scenario and recommendation in the same turn`);
    }
    assert.ok(Buffer.byteLength(compassSkill, 'utf8') <= 7168, 'skills/compass/SKILL.md must stay <= 7 KB');
    assert.ok(Buffer.byteLength(askSkill, 'utf8') <= 7168, 'skills/ask-hanster/SKILL.md must stay <= 7 KB');
  });

  await test('evolve finds skills that were followed but missed the intent, across projects, and keeps replay cases', () => {
    const evolveSkill = readFileSync(join(REPO_ROOT, 'skills/evolve/SKILL.md'), 'utf8');
    const misses = readFileSync(join(REPO_ROOT, 'skills/evolve/references/skill-misses.md'), 'utf8');
    assert.ok(evolveSkill.includes('./references/skill-misses.md'), 'evolve/SKILL.md must link ./references/skill-misses.md');
    assert.match(evolveSkill, /followed correctly but missed what the user wanted/i, 'evolve must look for skills that obey flawed instructions');
    assert.ok(Buffer.byteLength(evolveSkill, 'utf8') <= 7168, 'skills/evolve/SKILL.md must stay <= 7 KB');
    for (const signal of [/asks again/i, /rejects suggestions/i, /skips a question/i, /should have/i]) {
      assert.match(misses, signal, `skill-misses.md must list the signal: ${signal}`);
    }
    assert.match(misses, /every project/i, 'skill reviews must read sessions from every project that used the skill');
    assert.match(misses, /only when the user asks to review a skill/i, 'cross-project reading must stay on request');
    assert.match(misses, /compare the result with the skill's purpose/i, 'evolve must judge the result, not only obedience');
    assert.match(misses, /existing tests?[^\n]*lock/i, 'evolve must check whether a test locks the bad behavior');
    assert.match(misses, /quota approval/i, 'replays must wait for quota approval');

    const casesDir = join(REPO_ROOT, 'tests/replays');
    const cases = readdirSync(casesDir).filter((name) => name.endsWith('.md') && name !== 'README.md');
    assert.ok(cases.length > 0, 'tests/replays must hold at least one real case');
    for (const name of cases) {
      const body = readFileSync(join(casesDir, name), 'utf8');
      const skill = body.match(/^- \*\*Skill:\*\* `([a-z-]+)`$/m)?.[1];
      assert.ok(skill && existsSync(join(REPO_ROOT, 'skills', skill, 'SKILL.md')), `${name} must name a shipped skill`);
      for (const heading of ['## What went wrong', '## User turns', '## Pass when']) {
        assert.ok(body.includes(heading), `${name} missing section: ${heading}`);
      }
    }
  });

  await test('CI skips Recast browser checks only on pull requests that leave Recast alone', () => {
    const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
    const checker = readFileSync(join(REPO_ROOT, 'tests/check-recast.mjs'), 'utf8');
    const parts = JSON.parse(checker.match(/const PARTS = (\[[^\]]+\])/)[1].replaceAll("'", '"'));
    const matrix = workflow.match(/part: \[([^\]]+)\]/)[1].split(',').map((part) => part.trim());
    assert.match(workflow, /run: node tests\/check-recast\.mjs core$/m, 'the core part must run on every change');
    assert.deepEqual(['core', ...matrix].sort(), [...parts].sort(), 'CI must run every part of check-recast.mjs');
    assert.match(workflow, /recast-ci-scope\.sh/);

    // Windows CI has no dependable bash path handling, and the Recast job itself only runs on Linux.
    if (process.platform === 'win32') return;
    const scope = (event, files) => execFileSync('bash', [join(REPO_ROOT, 'tests/recast-ci-scope.sh'), event], { input: files.join('\n'), encoding: 'utf8' }).trim();
    assert.equal(scope('pull_request', ['README.md', 'skills/compass/SKILL.md', 'tests/test-hanster.mjs']), 'run=false');
    const imported = [...checker.matchAll(/from '\.\/([^']+)'/g)].map((match) => `tests/${match[1]}`);
    assert.ok(imported.length >= 3);
    for (const file of [...imported, 'tests/check-recast.mjs', 'tests/recast-ci-scope.sh', 'skills/recast/scripts/page-check.mjs', 'skills/recast/SKILL.md', '.github/workflows/ci.yml']) {
      assert.equal(scope('pull_request', ['README.md', file]), 'run=true', `${file} must trigger the Recast browser checks`);
    }
    assert.equal(scope('push', ['README.md']), 'run=true', 'pushes to main must always run them');
    assert.equal(scope('pull_request', []), 'run=true', 'an unreadable file list must not skip them');
  });

  await test('compass judges unproven ideas with kill, maybe or go before design, and ask-hanster routes them there', () => {
    const compassSkill = readFileSync(join(REPO_ROOT, 'skills/compass/SKILL.md'), 'utf8');
    const askSkill = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/SKILL.md'), 'utf8');
    assert.match(compassSkill, /kill \/ maybe \/ go verdict first: \[worth-building\.md\]\(\.\/references\/worth-building\.md\)/);
    assert.match(compassSkill, /recommendation[^\n]*backed by evidence you checked/, 'compass must check recommendations before asking');
    assert.match(askSkill, /worth building[^\n]*`\/compass`/i, 'ask-hanster must route unproven ideas to compass');
    const worthBuilding = readFileSync(join(REPO_ROOT, 'skills/compass/references/worth-building.md'), 'utf8');
    assert.match(worthBuilding, /\*\*kill\*\*[^]*\*\*maybe\*\*[^]*\*\*go\*\*/);
    assert.match(worthBuilding, /kill threshold\*\* before the test runs/, 'the kill threshold must be fixed before the test runs');
    assert.match(worthBuilding, /never estimated/);
    assert.match(worthBuilding, /user's decision/, 'dropping an idea stays the user\'s decision');
  });

  await test('brief contract: brief-contract.md, ask-hanster sharpen, phase-boundaries handoff, and slice template stay aligned without duplication', () => {
    const briefDoc = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/brief-contract.md'), 'utf8');
    for (const required of [
      /non-trivial work.*agent-to-agent/i,
      /\*\*Goal:\*\*/i,
      /pass\/fail done check/i,
      /evidence to show/i,
      /already known/i,
      /real constraints/i,
      /the method/i,
      /step\/skill lists/i,
      /name a skill only to override one choice or to point at the next stage/i,
      /hold back a guessed cause.*until.*reproduc/i,
      /\bAFK\b.*inferred from the goal/i,
      /writes its own pass\/fail check/i,
      /records it as an assumption/i,
      /continues/i,
      /otherwise.*asks once.*before starting/i,
    ]) {
      assert.match(briefDoc, required, `brief-contract.md missing required clause: ${required}`);
    }
    assert.doesNotMatch(briefDoc, /\bevery brief\b/i, 'Brief contract must scope to non-trivial and agent-to-agent briefs');
    assert.doesNotMatch(briefDoc, /leave out[^.;]*guessed cause/i, 'Brief contract must hold back guessed causes until reproduction');

    const askSkill = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/SKILL.md'), 'utf8');
    const modesReturn = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/modes-and-return.md'), 'utf8');
    assert.ok(askSkill.includes('./references/brief-contract.md'), 'ask-hanster/SKILL.md must link ./references/brief-contract.md');
    const sharpenSec = modesReturn.match(/## 1\. Sharpen Before Big Work[\s\S]*?(?=## 2\.)/)?.[0] || '';
    assert.ok(sharpenSec, 'modes-and-return.md must define Sharpen Before Big Work');
    assert.match(sharpenSec, /before big work/i, 'Sharpen step must trigger before big work');
    assert.match(sharpenSec, /deeper.*not bigger/i, 'Sharpen step must make the request deeper, not bigger');
    assert.match(sharpenSec, /brief/i, 'Sharpen step must output the rewritten request as a brief');
    assert.match(sharpenSec, /ready to send/i, 'Sharpen step must output a brief ready to send to an agent');
    assert.match(sharpenSec, /\.\/brief-contract\.md/, 'Sharpen step must link ./brief-contract.md');

    const phaseBoundaries = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/phase-boundaries.md'), 'utf8');
    const handoffLine = phaseBoundaries.split(/\r?\n/).find((line) => line.includes('**Handoff note**'));
    assert.ok(handoffLine, 'phase-boundaries.md must define the Handoff note entry');
    assert.match(handoffLine, /\.\/brief-contract\.md/, 'Handoff note must link ./brief-contract.md');
    assert.match(handoffLine, /next skill/i, 'Handoff note must require naming the next skill');

    for (const forbidden of [/leave out the method/i, /the method/i, /list of steps or skills/i, /step\/skill lists/i, /guessed cause/i]) {
      assert.doesNotMatch(
        askSkill,
        forbidden,
        `ask-hanster/SKILL.md must reference brief-contract.md instead of repeating forbidden-list wording: ${forbidden}`
      );
      assert.doesNotMatch(
        modesReturn,
        forbidden,
        `modes-and-return.md must reference brief-contract.md instead of repeating forbidden-list wording: ${forbidden}`
      );
      assert.doesNotMatch(
        phaseBoundaries,
        forbidden,
        `phase-boundaries.md must reference brief-contract.md instead of repeating forbidden-list wording: ${forbidden}`
      );
    }

    const sliceTemplates = readFileSync(join(REPO_ROOT, 'skills/compass/references/slice-templates.md'), 'utf8');
    const ticketMatch = sliceTemplates.match(/## 2\. Vertical Slice Ticket[\s\S]*$/);
    assert.ok(ticketMatch, 'slice-templates.md must contain section 2 (Vertical Slice Ticket)');
    const ticketSection = ticketMatch[0];
    assert.match(ticketSection, /^-\s+\*\*Evidence to show:\*\*/m, 'Vertical slice ticket template must include an Evidence to show line');
    assert.match(ticketSection, /^-\s+\*\*Constraints:\*\*/m, 'Vertical slice ticket template must include a Constraints line');
  });

  await test('check-suite enforces closing Next: handoffs and rejects unknown or mistyped slash commands', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hanster-next-check-'));
    try {
      for (const entry of [
        'skills', '.claude-plugin', '.codex-plugin', '.agents', '.github', 'rules',
        'scripts', 'hooks', 'docs', 'plugin.json', 'hooks.json', 'GLOSSARY.md',
        'CONSTRAINTS.md', 'LICENSE', 'NOTICE.md', 'README.md',
      ]) {
        cpSync(join(REPO_ROOT, entry), join(dir, entry), { recursive: true });
      }

      const forgePath = join(dir, 'skills/forge/SKILL.md');
      const origForge = readFileSync(forgePath, 'utf8');
      const baseForge = origForge.replace(/^.*Next:.*$/gm, '').trimEnd();

      // 1. Missing Next: closing handoff must fail
      writeFileSync(forgePath, `${baseForge}\n`);
      const missing = checkSuite(dir);
      assert.equal(missing.ok, false);
      assert.ok(
        missing.errors.some((e) => /forge\/SKILL\.md.*Next:/.test(e)),
        `Expected missing Next: error for forge, got:\n${missing.errors.join('\n')}`
      );

      // 2. Next: buried earlier than the closing 6 non-empty lines must fail
      writeFileSync(
        forgePath,
        `${baseForge}\n\nNext: \`prove\`\n\nLine 1\n\nLine 2\n\nLine 3\n\nLine 4\n\nLine 5\n\nLine 6\n`
      );
      const buried = checkSuite(dir);
      assert.equal(buried.ok, false);
      assert.ok(
        buried.errors.some((e) => /forge\/SKILL\.md.*Next:/.test(e)),
        `Expected buried Next: to fail, got:\n${buried.errors.join('\n')}`
      );

      // 3. Unknown slash commands — plain, quoted, underscore, and trailing-hyphen typos — must fail
      for (const [sample, expectedCmd] of [
        ['Next: `/ship`', '/ship'],
        ['Next: `prove` or "/ship"', '/ship'],
        ['Next: `prove` or /ask_hanster', '/ask_hanster'],
        ['Next: `prove` or /launch-', '/launch-'],
      ]) {
        writeFileSync(forgePath, `${baseForge}\n\n${sample}\n`);
        const res = checkSuite(dir);
        assert.equal(res.ok, false, `Expected failure for: ${sample}`);
        assert.ok(
          res.errors.some((e) => e.includes(`unknown slash command "${expectedCmd}"`)),
          `Expected unknown slash command "${expectedCmd}" for "${sample}", got:\n${res.errors.join('\n')}`
        );
      }

      // 4. Prefixing a Worker Skill with "/" (plain or bold/quoted) must fail
      for (const sample of ['Next: /verdict', 'Next: `prove` and **/verdict**', "Next: `prove` or '/verdict'"]) {
        writeFileSync(forgePath, `${baseForge}\n\n${sample}\n`);
        const workerSlash = checkSuite(dir);
        assert.equal(workerSlash.ok, false, `Expected worker-slash failure for: ${sample}`);
        assert.ok(
          workerSlash.errors.some((e) => /prefixes Worker Skill "verdict" with "\/"/.test(e)),
          `Expected worker slash prefix error for "${sample}", got:\n${workerSlash.errors.join('\n')}`
        );
      }

      // 5. Bare Orchestrator Skill in backticks without "/" must fail
      writeFileSync(forgePath, `${baseForge}\n\nEnd with \`Next: launch\`.\n`);
      const bareOrch = checkSuite(dir);
      assert.equal(bareOrch.ok, false);
      assert.ok(
        bareOrch.errors.some((e) => /Orchestrator Skill "launch" in backticks without "\/"/.test(e)),
        `Expected bare Orchestrator error, got:\n${bareOrch.errors.join('\n')}`
      );

      // 6. Vacuous prose (even containing ordinary English words like "verdict" or "slice") must fail
      for (const sample of ['Next: ask the user what to do.', 'Next: report the latest verdict and finish this slice.']) {
        writeFileSync(forgePath, `${baseForge}\n\n${sample}\n`);
        const vacuous = checkSuite(dir);
        assert.equal(vacuous.ok, false, `Expected vacuous failure for: ${sample}`);
        assert.ok(
          vacuous.errors.some((e) => /must name at least one shipped skill/.test(e)),
          `Expected missing shipped skill error for "${sample}", got:\n${vacuous.errors.join('\n')}`
        );
      }

      // 7. Valid Next: with rooted paths (/api/health), /clear, Done, multi-line bullets, and onNext: prefix must pass
      for (const sample of [
        'See onNext: /bad, then Next: run `prove` against `/api/health` and `verdict`, or `/clear` when Done.',
        '**Next:**\n- `prove` against `/tmp/plan.md`\n- `/launch` when ready',
      ]) {
        writeFileSync(forgePath, `${baseForge}\n\n${sample}\n`);
        const valid = checkSuite(dir);
        assert.equal(valid.ok, true, `Expected pass for "${sample}", got:\n${valid.errors.join('\n')}`);
      }

      // 8. Scattered per-skill license/notice, missing worker openai.yaml, and broken doc links must fail
      writeFileSync(join(dir, 'skills/ask-hanster/NOTICE.md'), 'stray notice\n');
      const strayRes = checkSuite(dir);
      assert.equal(strayRes.ok, false);
      assert.ok(strayRes.errors.some((e) => e.includes('skills/ask-hanster/NOTICE.md')));
      rmSync(join(dir, 'skills/ask-hanster/NOTICE.md'));

      rmSync(join(dir, 'skills/recast/agents/openai.yaml'));
      const noYamlRes = checkSuite(dir);
      assert.equal(noYamlRes.ok, false);
      assert.ok(noYamlRes.errors.some((e) => e.includes('recast') && e.includes('openai.yaml')));
      cpSync(join(REPO_ROOT, 'skills/recast/agents/openai.yaml'), join(dir, 'skills/recast/agents/openai.yaml'));

      const panduanPath = join(dir, 'docs/panduan.md');
      writeFileSync(panduanPath, `${readFileSync(panduanPath, 'utf8')}\n[Broken](./does-not-exist.md)\n`);
      const brokenDocRes = checkSuite(dir);
      assert.equal(brokenDocRes.ok, false);
      assert.ok(
        brokenDocRes.errors.some((e) => e === 'Broken relative link in docs/panduan.md: "./does-not-exist.md"'),
        `Expected repo-relative doc link error, got:\n${brokenDocRes.errors.join('\n')}`
      );
      assert.ok(!brokenDocRes.errors.some((e) => e.includes(dir) || e.includes('undefined')));

      // Broken relative links in skill SKILL.md and skill references must also report repo-relative paths
      const forgeMdOrig = readFileSync(forgePath, 'utf8');
      const suiteMapPath = join(dir, 'skills/ask-hanster/references/suite-map.md');
      const suiteMapOrig = readFileSync(suiteMapPath, 'utf8');
      writeFileSync(forgePath, `${forgeMdOrig}\n[Broken skill](./missing-skill-target.md)\n`);
      writeFileSync(suiteMapPath, `${suiteMapOrig}\n[Broken ref](./missing-ref-target.md)\n`);
      const brokenSkillLinksRes = checkSuite(dir);
      assert.equal(brokenSkillLinksRes.ok, false);
      assert.ok(
        brokenSkillLinksRes.errors.some((e) => e === 'Broken relative link in skills/forge/SKILL.md: "./missing-skill-target.md"'),
        `Expected repo-relative skill link error, got:\n${brokenSkillLinksRes.errors.join('\n')}`
      );
      assert.ok(
        brokenSkillLinksRes.errors.some((e) => e === 'Broken relative link in skills/ask-hanster/references/suite-map.md: "./missing-ref-target.md"'),
        `Expected repo-relative reference link error, got:\n${brokenSkillLinksRes.errors.join('\n')}`
      );
      assert.ok(!brokenSkillLinksRes.errors.some((e) => e.includes(dir) || e.includes('undefined')));
      writeFileSync(forgePath, forgeMdOrig);
      writeFileSync(suiteMapPath, suiteMapOrig);

      // 9. Recast cleanliness guard rejects JSON/JSONL/HTML/image files and any shots directory
      writeFileSync(panduanPath, readFileSync(join(REPO_ROOT, 'docs/panduan.md'), 'utf8'));
      for (const [rel, isDir] of [
        ['skills/recast/sample.html', false],
        ['skills/recast/references/preview.png', false],
        ['skills/recast/references/hero.webp', false],
        ['skills/recast/references/photo.jpeg', false],
        ['skills/recast/references/thumb.jpg', false],
        ['skills/recast/index.json', false],
        ['skills/recast/scores.jsonl', false],
        ['skills/recast/shots', true],
      ]) {
        const target = join(dir, rel);
        if (isDir) mkdirSync(target, { recursive: true });
        else writeFileSync(target, 'artifact\n');
        const dirtyRes = checkSuite(dir);
        assert.equal(dirtyRes.ok, false, `Expected checkSuite to reject ${rel}`);
        assert.ok(
          dirtyRes.errors.some((e) => e.includes('skills/recast/')),
          `Expected skills/recast/ cleanliness error for ${rel}, got:\n${dirtyRes.errors.join('\n')}`
        );
        rmSync(target, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });


  await test('compass defines external questionnaires (fog-mode and one-shot) and drops weak-option wording across shipped files', () => {
    const compassDir = join(REPO_ROOT, 'skills/compass');
    const skillMd = readFileSync(join(compassDir, 'SKILL.md'), 'utf8');
    const exampleRel = './references/questionnaire.md';
    const examplePath = join(compassDir, 'references/questionnaire.md');

    assert.match(skillMd, /questionnaire/i, 'compass SKILL.md must document external questionnaires');
    assert.ok(skillMd.includes(`(${exampleRel})`), `compass SKILL.md must link ${exampleRel}`);
    assert.ok(existsSync(examplePath), 'compass questionnaire example file must exist');

    // Specific questionnaire rule sentences live in references/questionnaire.md (linked from compass/SKILL.md)
    assert.match(skillMd, /questionnaire\.md/, 'compass SKILL.md must link ./references/questionnaire.md');
    assert.match(skillMd, /slice-templates\.md/, 'compass SKILL.md must link ./references/slice-templates.md');
    const exampleMd = readFileSync(examplePath, 'utf8');
    assert.match(
      exampleMd,
      /Include:[^\n]*outside fog mode[^\n]*blocked decision[^\n]*What I need from you/i,
      'questionnaire.md must name blocked decision or What I need from you item outside fog mode'
    );
    assert.match(
      exampleMd,
      /When answers return:[^\n]*fog mode[^\n]*Decision Map[^\n]*Settled decisions[^\n]*\bFog\b/i,
      'questionnaire.md must route returned fog-mode answers to Decision Map Settled decisions and Fog'
    );
    assert.match(
      exampleMd,
      /When answers return:[^\n]*Outside fog mode[^\n]*Stop Point settled-decisions summary/i,
      'questionnaire.md must record returned one-shot answers in the Stop Point settled-decisions summary'
    );
    assert.match(
      exampleMd,
      /When answers return:[^\n]*after the session has ended[^.\n]*next compass session[^.\n]*resumes/i,
      'questionnaire.md must record late returned answers in the next compass session Stop Point summary when it resumes'
    );

    // Both examples in questionnaire.md: fog-mode (with Decision Map) and one-shot (without Decision Map)
    const exampleSections = exampleMd.split(/^## /m).slice(1);
    assert.ok(exampleSections.length >= 2, 'questionnaire.md must contain both fog-mode and one-shot examples');
    const fogExample = exampleSections.find((s) => /fog-mode/i.test(s.split('\n')[0]));
    const oneShotExample = exampleSections.find((s) => /one-shot/i.test(s.split('\n')[0]));
    assert.ok(fogExample, 'questionnaire.md must include a fog-mode example section');
    assert.ok(oneShotExample, 'questionnaire.md must include a one-shot example section');
    assert.match(fogExample, /Decision Map/i, 'fog-mode questionnaire example must tie questions to Decision Map entries');
    assert.doesNotMatch(oneShotExample, /Decision Map/i, 'one-shot questionnaire example must not use Decision Map labels');
    assert.match(fogExample, /Recommendation:/i, 'fog-mode questionnaire example must carry a recommendation');
    assert.match(oneShotExample, /Recommendation:/i, 'one-shot questionnaire example must carry a recommendation');

    // Obsolete wording check across shipped files: skills/, rules/, and root *.md (excluding node_modules, .git, tests/)
    const checkNoObsoleteWording = (filePath) => {
      const content = readFileSync(filePath, 'utf8');
      assert.doesNotMatch(
        content,
        /\bnot recommended\b|\bweak option\b/i,
        `Obsolete weak-option wording found in ${filePath.slice(REPO_ROOT.length + 1)}`
      );
    };
    const walkShipped = (dir) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'tests') continue;
        const full = join(dir, ent.name);
        if (ent.isDirectory()) walkShipped(full);
        else if (ent.isFile()) checkNoObsoleteWording(full);
      }
    };
    for (const sub of ['skills', 'rules']) {
      const dir = join(REPO_ROOT, sub);
      if (existsSync(dir)) walkShipped(dir);
    }
    for (const ent of readdirSync(REPO_ROOT, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith('.md')) {
        checkNoObsoleteWording(join(REPO_ROOT, ent.name));
      }
    }
  });

  await test('model-router reads Codex quota tails, handles resets/fallbacks, and stays strictly read-only', () => {
    const nowMs = Date.parse('2026-12-29T12:00:00Z');
    const future5h = Math.floor(Date.parse('2026-12-29T16:00:00Z') / 1000);
    const futureWeek = Math.floor(Date.parse('2027-01-04T12:00:00Z') / 1000);
    const pastReset = Math.floor(Date.parse('2026-12-29T11:00:00Z') / 1000);

    const tokenLine = (ts, rl) => JSON.stringify({
      timestamp: ts,
      type: 'event_msg',
      payload: { type: 'token_count', rate_limits: rl },
    });

    // 1. Fixture HOME with nested sessions, archived_sessions, premium/null-primary noise, malformed lines, and >256KB prefix
    const home = mkdtempSync(join(tmpdir(), 'hanster-router-home-'));
    try {
      const sessDir = join(home, '.codex', 'sessions', '2026', '12', '29');
      const archDir = join(home, '.codex', 'archived_sessions');
      mkdirSync(sessDir, { recursive: true });
      mkdirSync(archDir, { recursive: true });

      // Older archived file
      const archFile = join(archDir, 'older.jsonl');
      writeFileSync(archFile, [
        tokenLine('2026-12-29T10:00:00Z', {
          limit_id: 'codex',
          primary: { used_percent: 85, window_minutes: 300, resets_at: future5h },
          secondary: { used_percent: 40, window_minutes: 10080, resets_at: futureWeek },
        }),
      ].join('\n') + '\n');

      // Newer session file with >300KB prefix to confirm tail-only reading, plus malformed lines, premium, and null primary
      const sessFile = join(sessDir, 'rollout-latest.jsonl');
      const bigPrefix = '{"type":"filler","data":"' + 'x'.repeat(300 * 1024) + '"}\n';
      writeFileSync(sessFile, bigPrefix + [
        '{malformed json line',
        tokenLine('2026-12-29T11:30:00Z', {
          limit_id: 'codex',
          primary: { used_percent: 32, window_minutes: 300, resets_at: future5h },
          secondary: { used_percent: 18, window_minutes: 10080, resets_at: futureWeek },
        }),
        // Newer timestamp but limit_id "premium" -> must be ignored
        tokenLine('2026-12-29T11:45:00Z', {
          limit_id: 'premium',
          primary: { used_percent: 99, window_minutes: 300, resets_at: future5h },
          secondary: { used_percent: 99, window_minutes: 10080, resets_at: futureWeek },
        }),
        // Newer timestamp with null primary -> must be ignored
        tokenLine('2026-12-29T11:50:00Z', {
          limit_id: 'codex',
          primary: null,
          secondary: { used_percent: 99, window_minutes: 10080, resets_at: futureWeek },
        }),
      ].join('\n') + '\n');

      const healthyQuota = readCodexQuota(home, { nowMs });
      assert.equal(healthyQuota.status, 'ok');
      assert.equal(healthyQuota.fiveHour.usedPercent, 32);
      assert.equal(healthyQuota.weekly.usedPercent, 18);
      assert.equal(healthyQuota.fiveHour.resetsAt, future5h);
      assert.equal(healthyQuota.weekly.resetsAt, futureWeek);

      // Archived file with strictly newer timestamp must win across files
      writeFileSync(archFile, tokenLine('2026-12-29T11:55:00Z', {
        limit_id: 'codex',
        primary: { used_percent: 92, window_minutes: 300, resets_at: pastReset },
        secondary: { used_percent: 25, window_minutes: 10080, resets_at: futureWeek },
      }) + '\n');
      const nowDate = new Date(nowMs);
      utimesSync(archFile, nowDate, nowDate);

      const expiredQuota = readCodexQuota(home, { nowMs });
      assert.equal(expiredQuota.status, 'ok');
      assert.equal(expiredQuota.fiveHour.usedPercent, 0, 'Expired 5-hour window must reset to 0%');
      assert.equal(expiredQuota.fiveHour.expired, true);
      assert.equal(expiredQuota.weekly.usedPercent, 25);

      // 2. Unit tests for recommend() across all quota and tool availability states
      const allTools = { codex: '/usr/local/bin/codex', claude: '/usr/local/bin/claude', agy: '/usr/local/bin/agy', antigravity: true };
      const noCodex = { codex: null, claude: '/usr/local/bin/claude', agy: '/usr/local/bin/agy', antigravity: true };
      const noNeonClaudeOnly = { codex: null, claude: '/usr/local/bin/claude', agy: null, antigravity: false };
      const noNeonCodexOnly = { codex: '/usr/local/bin/codex', claude: null, agy: null, antigravity: false };
      const noTools = { codex: null, claude: null, agy: null, antigravity: false };

      const qHealthy = {
        status: 'ok',
        timestamp: '2026-12-29T11:30:00Z',
        fiveHour: { usedPercent: 32, resetsAt: future5h, expired: false },
        weekly: { usedPercent: 18, resetsAt: futureWeek, expired: false },
      };
      const qHigh5h = {
        status: 'ok',
        fiveHour: { usedPercent: 80, resetsAt: future5h, expired: false },
        weekly: { usedPercent: 20, resetsAt: futureWeek, expired: false },
      };
      const qHighWeekly = {
        status: 'ok',
        fiveHour: { usedPercent: 10, resetsAt: future5h, expired: false },
        weekly: { usedPercent: 90, resetsAt: futureWeek, expired: false },
      };
      const qUnknown = { status: 'unknown', fiveHour: null, weekly: null };

      // explore -> Antigravity Helium/Neon low
      const recExplore = recommend({ workType: 'explore', tools: allTools, codexQuota: qHealthy });
      assert.equal(recExplore.subscription, 'antigravity');
      assert.equal(recExplore.effort, 'low');

      // routine -> Neon/Orchestrator medium
      const recRoutine = recommend({ workType: 'routine', tools: allTools, codexQuota: qHealthy });
      assert.equal(recRoutine.subscription, 'antigravity');
      assert.match(recRoutine.model, /neon/i);
      assert.equal(recRoutine.effort, 'medium');

      // complex & review with healthy Codex -> Codex strongest model xhigh
      for (const wt of ['complex', 'review']) {
        const rec = recommend({ workType: wt, tools: allTools, codexQuota: qHealthy });
        assert.equal(rec.subscription, 'codex', `${wt} with healthy Codex must pick codex`);
        assert.equal(rec.effort, 'xhigh');
      }

      // complex with expired reset (from fixture above) -> treated as 0% -> picks Codex xhigh
      const recExpired = recommend({ workType: 'complex', tools: allTools, codexQuota: expiredQuota });
      assert.equal(recExpired.subscription, 'codex');
      assert.equal(recExpired.effort, 'xhigh');

      // 5-hour >= 80% -> fallback to Neon high with reason
      const rec5h = recommend({ workType: 'complex', tools: allTools, codexQuota: qHigh5h });
      assert.equal(rec5h.subscription, 'antigravity');
      assert.equal(rec5h.effort, 'high');
      assert.equal(rec5h.fallback, true);
      assert.match(rec5h.reason, /5-hour|80%/i);

      // weekly >= 90% -> fallback to Neon high with reason
      const recWeekly = recommend({ workType: 'review', tools: allTools, codexQuota: qHighWeekly });
      assert.equal(recWeekly.subscription, 'antigravity');
      assert.equal(recWeekly.effort, 'high');
      assert.equal(recWeekly.fallback, true);
      assert.match(recWeekly.reason, /weekly|90%/i);

      // missing/unknown quota -> fallback to Neon high and say unknown
      const recUnknown = recommend({ workType: 'complex', tools: allTools, codexQuota: qUnknown });
      assert.equal(recUnknown.subscription, 'antigravity');
      assert.equal(recUnknown.fallback, true);
      assert.match(recUnknown.reason, /unknown/i);

      // Codex not installed -> fallback to Neon high
      const recNoCodex = recommend({ workType: 'complex', tools: noCodex, codexQuota: qUnknown });
      assert.equal(recNoCodex.subscription, 'antigravity');
      assert.equal(recNoCodex.fallback, true);
      assert.match(recNoCodex.reason, /codex.*not installed|unavailable/i);

      // Neon not installed -> Claude-only falls back to Claude and says check /usage
      const recClaudeOnly = recommend({ workType: 'complex', tools: noNeonClaudeOnly, codexQuota: qUnknown });
      assert.equal(recClaudeOnly.subscription, 'claude');
      assert.match(recClaudeOnly.reason, /\/usage/i);

      // Neon not installed -> Codex-only uses Codex with effort per table (and flags unknown when quota missing)
      const recCodexRoutine = recommend({ workType: 'routine', tools: noNeonCodexOnly, codexQuota: qHealthy });
      assert.equal(recCodexRoutine.subscription, 'codex');
      assert.equal(recCodexRoutine.effort, 'medium');
      const recCodexUnknown = recommend({ workType: 'complex', tools: noNeonCodexOnly, codexQuota: qUnknown });
      assert.equal(recCodexUnknown.subscription, 'codex');
      assert.match(recCodexUnknown.reason, /unknown/i);

      // formatReport includes local-time snapshot timestamp when status is ok, and omits it when unknown
      const okFormatted = formatReport({
        workType: 'complex',
        tools: allTools,
        quotas: { codex: qHealthy, claude: 'check /usage', antigravity: 'available' },
        recommendation: recommend({ workType: 'complex', tools: allTools, codexQuota: qHealthy }),
      });
      assert.match(okFormatted, /Codex quota:[^\n]*snapshot from \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}/);
      const unknownFormatted = formatReport({
        workType: 'complex',
        tools: allTools,
        quotas: { codex: qUnknown, claude: 'check /usage', antigravity: 'available' },
        recommendation: recUnknown,
      });
      assert.doesNotMatch(unknownFormatted, /snapshot from/);

      // No tools at all -> graceful none
      const recNone = recommend({ workType: 'routine', tools: noTools, codexQuota: qUnknown });
      assert.equal(recNone.subscription, 'none');

      // detectTools treats ~/.gemini/antigravity dir as Antigravity available even without agy in PATH
      const agyHome = mkdtempSync(join(tmpdir(), 'hanster-router-agy-'));
      try {
        mkdirSync(join(agyHome, '.gemini', 'antigravity'), { recursive: true });
        const detected = detectTools({ pathEnv: '', homeDir: agyHome });
        assert.equal(detected.agy, null);
        assert.equal(detected.antigravity, true);
      } finally {
        rmSync(agyHome, { recursive: true, force: true });
      }

      // 3. CLI strictly read-only check: snapshot dir tree & mtimes before and after
      const snapshotDir = (rootDir) => {
        const entries = [];
        const walk = (d) => {
          for (const ent of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = join(d, ent.name);
            const st = statSync(full);
            entries.push({ path: full.slice(rootDir.length), isDir: ent.isDirectory(), mtimeMs: st.mtimeMs, size: st.size });
            if (ent.isDirectory()) walk(full);
          }
        };
        walk(rootDir);
        return entries;
      };

      const beforeSnap = snapshotDir(home);
      const cliJson = execFileSync(process.execPath, [
        join(REPO_ROOT, 'skills/ask-hanster/scripts/model-router.mjs'),
        '--work-type', 'complex',
        '--home', home,
        '--json',
      ], {
        encoding: 'utf8',
        env: { PATH: '', HOME: home },
      });
      const afterSnap = snapshotDir(home);
      assert.deepEqual(afterSnap, beforeSnap, 'model-router.mjs must never write or modify files in HOME');
      const parsed = JSON.parse(cliJson);
      assert.equal(parsed.workType, 'complex');
      assert.equal(parsed.quotas.codex.status, 'ok');
      assert.equal(parsed.quotas.claude, 'check /usage');

      // Empty HOME + empty PATH -> exits 0, reports unknown Codex quota & Claude /usage, writes nothing
      const emptyHome = mkdtempSync(join(tmpdir(), 'hanster-router-empty-'));
      try {
        const emptyBefore = snapshotDir(emptyHome);
        const cliOut = execFileSync(process.execPath, [
          join(REPO_ROOT, 'skills/ask-hanster/scripts/model-router.mjs'),
          'routine',
          '--home', emptyHome,
        ], {
          encoding: 'utf8',
          env: { PATH: '', HOME: emptyHome },
        });
        assert.deepEqual(snapshotDir(emptyHome), emptyBefore, 'model-router.mjs must write nothing to empty HOME');
        assert.match(cliOut, /Claude quota:\s*check \/usage/i);
        assert.match(cliOut, /unknown/i);

        // Symlinked skill directory invocation (matching scripts/install.mjs & npx skills --symlink) must still run CLI
        const symlinkedSkill = join(emptyHome, 'ask-hanster-link');
        symlinkSync(join(REPO_ROOT, 'skills/ask-hanster'), symlinkedSkill, process.platform === 'win32' ? 'junction' : 'dir');
        const symlinkJson = execFileSync(process.execPath, [
          join(symlinkedSkill, 'scripts/model-router.mjs'),
          'explore',
          '--home', emptyHome,
          '--json',
        ], {
          encoding: 'utf8',
          env: { PATH: '', HOME: emptyHome },
        });
        const symlinkParsed = JSON.parse(symlinkJson);
        assert.equal(symlinkParsed.workType, 'explore');
        assert.equal(symlinkParsed.quotas.claude, 'check /usage');
      } finally {
        rmSync(emptyHome, { recursive: true, force: true });
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  await test('model-router docs cover routing table, single-subscription rows, mid-task rule, ask-hanster link, and NOTICE credit', () => {
    const refPath = join(REPO_ROOT, 'skills/ask-hanster/references/model-router.md');
    assert.ok(existsSync(refPath), 'skills/ask-hanster/references/model-router.md must exist');
    const refMd = readFileSync(refPath, 'utf8');

    // Routing table covering all 4 work types and all three subscriptions
    assert.match(refMd, /\|[^\n]*work type[^\n]*\|/i, 'model-router.md must include a work-type routing table');
    for (const term of ['explore', 'routine', 'complex', 'review', 'Codex', 'Claude Code', 'Antigravity', 'Neon', 'Helium', 'Orchestrator']) {
      assert.match(refMd, new RegExp(term, 'i'), `model-router.md must cover "${term}"`);
    }
    assert.doesNotMatch(refMd, /Raihan/i, 'model-router.md must stay vendor/user-neutral for public docs');

    // Single-subscription rows
    for (const row of ['Codex-only', 'Claude-only', 'Antigravity-only']) {
      assert.match(refMd, new RegExp(`\\|[^\\n]*${row}`, 'i'), `model-router.md must include a "${row}" table row`);
    }

    // Script mention (bundled inside ask-hanster, never repo-root scripts/)
    assert.match(refMd, /node <ask-hanster-dir>\/scripts\/model-router\.mjs/, 'model-router.md must document node <ask-hanster-dir>/scripts/model-router.mjs');
    assert.doesNotMatch(refMd, /\bnode scripts\/model-router\.mjs\b/, 'model-router.md must not point to removed repo-root scripts/model-router.mjs');

    // Mid-task rule: never switch model mid-session (context resent) + Claude-only subagent/opusplan
    assert.match(refMd, /never switch model mid-session/i, 'model-router.md must state the "never switch model mid-session" rule');
    assert.match(refMd, /context[^\n]*resent|resent[^\n]*context/i, 'model-router.md must explain that switching models resends the context');
    assert.match(refMd, /subagent[^\n]*pinned model|pinned model[^\n]*subagent/i, 'model-router.md must document pinned-model subagent for Claude-Code-only users');
    assert.match(refMd, /\bopusplan\b/i, 'model-router.md must document opusplan mode for Claude-Code-only users');

    // Link from skills/ask-hanster/SKILL.md
    const askSkillMd = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/SKILL.md'), 'utf8');
    assert.ok(
      askSkillMd.includes('(./references/model-router.md)'),
      'skills/ask-hanster/SKILL.md must link ./references/model-router.md'
    );

    // Mid-task rule in rules/AGENTS.md
    const agentsMd = readFileSync(join(REPO_ROOT, 'rules/AGENTS.md'), 'utf8');
    assert.match(agentsMd, /never switch model mid-session/i, 'rules/AGENTS.md must include the mid-task model-switch rule');

    // README.md lists model-router.mjs inside skills/ask-hanster/scripts/
    const readmeMd = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
    assert.match(readmeMd, /model-router\.mjs/, 'README.md must mention model-router.mjs');

    // NOTICE.md extends the existing pstack entry without duplicating it
    const noticeMd = readFileSync(join(REPO_ROOT, 'NOTICE.md'), 'utf8');
    const pstackEntries = noticeMd.match(/^- \*\*`cursor\/plugins` \(`pstack`\)\*\*/gm) || [];
    assert.equal(pstackEntries.length, 1, 'NOTICE.md must have exactly one pstack entry');
    assert.match(noticeMd, /setup-pstack/, 'NOTICE.md must credit setup-pstack concept under the pstack entry');
  });

  await test('forge documents pre-work drift check and reversible deviation logging with matching MIT NOTICE entries', () => {
    const forgeMd = readFileSync(join(REPO_ROOT, 'skills/forge/SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    const noticeMd = readFileSync(join(REPO_ROOT, 'NOTICE.md'), 'utf8').replace(/\r\n/g, '\n');

    const groundSection = forgeMd.match(/## 1\. Ground before writing([\s\S]*?)## 2\./)?.[1] || '';
    assert.ok(groundSection, 'forge SKILL.md must contain section 1 (Ground before writing)');
    assert.match(
      groundSection,
      /drift check[\s\S]*files[\s\S]*functions[\s\S]*data shapes[\s\S]*callers[\s\S]*current code/i,
      'forge section 1 must require a drift check comparing ticket assumptions (files, functions, data shapes, callers) with current code'
    );
    assert.match(
      groundSection,
      /drifted[\s\S]*plan[\s\S]*agreed behavior[\s\S]*log[\s\S]*\.scratch\/<task>\/decisions\.md[^\n]*creat[^\n]*append-only[\s\S]*\/compass/i,
      'forge section 1 must direct a logged small plan update keeping agreed behavior (creating .scratch/<task>/decisions.md if needed and keeping it append-only), or returning to /compass when the decision changes'
    );

    const closeOutSection = forgeMd.match(/## 5\. Close Out([\s\S]*)$/)?.[1] || '';
    assert.ok(closeOutSection, 'forge SKILL.md must contain section 5 (Close Out)');
    assert.match(
      closeOutSection,
      /\.scratch\/<task>\/decisions\.md[^\n]*creat[^\n]*append-only[\s\S]*ticket said X, did Y, why, how to revisit/i,
      'forge section 5 must log ticket deviations in .scratch/<task>/decisions.md (creating it if needed and keeping it append-only) using "ticket said X, did Y, why, how to revisit"'
    );
    assert.match(
      closeOutSection,
      /reversible[\s\S]*Stop Point/i,
      'forge section 5 must pick the most reversible path for uncovered decisions while pausing one-way or scope-altering calls at the Stop Point'
    );
    assert.match(
      closeOutSection,
      /deviations[\s\S]*Next:/i,
      'forge section 5 must list logged ticket deviations in the close-out report before Next:'
    );

    const mitSection = noticeMd.match(/## 2\. Third-Party Material Under MIT([\s\S]*?)### MIT Permission Notice/)?.[1] || '';
    assert.ok(mitSection, 'NOTICE.md must contain Section 2 (Third-Party Material Under MIT)');
    assert.match(
      mitSection,
      /^- \*\*`Neeeophytee\/finding-unknowns-skills`[^\n]*\*\* — https:\/\/github\.com\/Neeeophytee\/finding-unknowns-skills[^\n]*\n[ \t]+- \*\*Copyright:\*\* `Copyright \(c\) 2026 Neeeophytee`(?:(?:\n[ \t]+- [^\n]*)*)\n[ \t]+- \*\*Synthesized concepts:\*\*[^\n]*`?implementation-notes`?/m,
      'NOTICE.md Section 2 must credit Neeeophytee/finding-unknowns-skills (MIT, implementation-notes)'
    );
    assert.match(
      mitSection,
      /^- \*\*`coleam00\/skills`[^\n]*\*\* — https:\/\/github\.com\/coleam00\/skills[^\n]*\n[ \t]+- \*\*Copyright:\*\* `Copyright \(c\) 2026 Cole Medin`(?:(?:\n[ \t]+- [^\n]*)*)\n[ \t]+- \*\*Synthesized concepts:\*\*[^\n]*`?piv-implement-issue`?/m,
      'NOTICE.md Section 2 must credit coleam00/skills (MIT, piv-implement-issue)'
    );
  });


  await test('check-suite enforces rules/AGENTS.md 3.5 KB hard cap and Agent Skills frontmatter limits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hanster-size-spec-'));
    try {
      for (const entry of [
        'skills', '.claude-plugin', '.codex-plugin', '.agents', '.github', 'rules',
        'scripts', 'hooks', 'docs', 'plugin.json', 'hooks.json', 'GLOSSARY.md',
        'CONSTRAINTS.md', 'LICENSE', 'NOTICE.md', 'README.md',
      ]) {
        cpSync(join(REPO_ROOT, entry), join(dir, entry), { recursive: true });
      }
      writeFileSync(join(dir, 'rules/AGENTS.md'), `# Bloated\n${'x'.repeat(4000)}\n`);
      const bloatedRule = checkSuite(dir);
      assert.equal(bloatedRule.ok, false);
      assert.ok(bloatedRule.errors.some((e) => /rules\/AGENTS\.md.*hard cap/i.test(e)), `Expected rules cap error, got: ${bloatedRule.errors.join('\n')}`);
      writeFileSync(join(dir, 'rules/AGENTS.md'), readFileSync(join(REPO_ROOT, 'rules/AGENTS.md'), 'utf8'));

      const xrayPath = join(dir, 'skills/xray/SKILL.md');
      const origXray = readFileSync(xrayPath, 'utf8');
      writeFileSync(xrayPath, origXray.replace(/^description:.*$/m, `description: "${'a'.repeat(1025)}"`));
      const longDesc = checkSuite(dir);
      assert.equal(longDesc.ok, false);
      assert.ok(longDesc.errors.some((e) => /xray\/SKILL\.md.*1024/i.test(e)), `Expected description length error, got: ${longDesc.errors.join('\n')}`);
      writeFileSync(xrayPath, origXray);

      // SKILL.md > 7 KB emits warning without failing; > 12 KB or > 300 lines fails hard
      writeFileSync(xrayPath, `${origXray}\n${'x'.repeat(5000)}\n`);
      const warnRes = checkSuite(dir);
      assert.equal(warnRes.ok, true, `7-12 KB SKILL.md must warn, not fail: ${warnRes.errors.join('\n')}`);
      assert.ok(warnRes.warnings.some((w) => /xray\/SKILL\.md.*7\.0 KB/.test(w)), 'Expected warning for 8 KB xray/SKILL.md');

      writeFileSync(xrayPath, `${origXray}\n${'x'.repeat(11000)}\n`);
      const tooBig = checkSuite(dir);
      assert.equal(tooBig.ok, false);
      assert.ok(tooBig.errors.some((e) => /xray\/SKILL\.md.*12 KB/.test(e)), `Expected 12 KB hard cap error, got: ${tooBig.errors.join('\n')}`);

      writeFileSync(xrayPath, `${origXray}\n${'a\n'.repeat(280)}`);
      const tooManyLines = checkSuite(dir);
      assert.equal(tooManyLines.ok, false);
      assert.ok(tooManyLines.errors.some((e) => /xray\/SKILL\.md.*300 lines/.test(e)), `Expected 300-line hard cap error, got: ${tooManyLines.errors.join('\n')}`);
      writeFileSync(xrayPath, origXray);

      // Anti-root-path-leak gate: bare, ./, ../, and escaping relative links inside skills/ (including nested references/) fail hard
      for (const leaked of [
        'See rules/AGENTS.md for details.',
        'Run node scripts/model-router.mjs routine.',
        'Run node ./scripts/model-router.mjs routine.',
        'See [rules](../../rules/AGENTS.md) for details.',
        'Run node ../../scripts/codebase-map.mjs.',
        'See [guide](../../README.md) for details.',
      ]) {
        writeFileSync(xrayPath, `${origXray}\n${leaked}\n`);
        const leakRes = checkSuite(dir);
        assert.equal(leakRes.ok, false, `Expected root-path leak failure for: ${leaked}`);
        assert.ok(
          leakRes.errors.some((e) => /non-bundled repo-root path|links outside skills\//i.test(e)),
          `Expected leak or outside-skills link error for "${leaked}", got: ${leakRes.errors.join('\n')}`
        );
      }
      writeFileSync(xrayPath, origXray);

      const nestedStackGuide = join(dir, 'skills/ask-hanster/references/stack-guides/python.md');
      const origPythonGuide = readFileSync(nestedStackGuide, 'utf8');
      writeFileSync(nestedStackGuide, `${origPythonGuide}\nRun node ../../scripts/install.mjs.\n`);
      const nestedLeakRes = checkSuite(dir);
      assert.equal(nestedLeakRes.ok, false, 'Expected recursive check to catch root-path leak in stack-guides/');
      assert.ok(
        nestedLeakRes.errors.some((e) => e.includes('stack-guides/python.md') && /non-bundled repo-root path/i.test(e)),
        `Expected stack-guides/python.md leak error, got: ${nestedLeakRes.errors.join('\n')}`
      );
      writeFileSync(nestedStackGuide, origPythonGuide);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('forge, prove, verdict, and launch enforce sweep-scope, residual-media parity, and ready-state proof gates', () => {
    const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

    const forgeMd = read('skills/forge/SKILL.md');
    const forgeGround = forgeMd.match(/## 1\. Ground before writing([\s\S]*?)## 2\./)?.[1] || '';
    const forgeSweepLine = forgeGround.split('\n').find((line) => /Sweep scope contract/i.test(line)) || '';
    assert.ok(forgeSweepLine, 'forge section 1 must define a Sweep scope contract item');
    assert.match(
      forgeSweepLine,
      /legacy term[^\n]*alias[^\n]*DB\/CMS-backed docs[^\n]*static screenshots\/images[^\n]*in-app release notes[^\n]*\.scratch\/<task>\/decisions\.md[^\n]*never silently narrow[^\n]*full completion/i,
      'forge Sweep scope contract item must cover aliases, non-code surfaces, decisions.md scoping, and anti-narrowing'
    );

    const proveMd = read('skills/prove/SKILL.md');
    const proveGate = proveMd.match(/## 1\. Hard Claim Gate([\s\S]*?)## 2\./)?.[1] || '';
    const exhaustiveLine = proveGate.split('\n').find((line) => /Exhaustive claims/i.test(line)) || '';
    assert.ok(exhaustiveLine, 'prove section 1 must define an Exhaustive claims rule');
    assert.match(
      exhaustiveLine,
      /term\/alias[^\n]*embedded media\/screenshots[^\n]*sampling 1 of N[^\n]*N[-−]1[^\n]*unverified[^\n]*100% `proven`/i,
      'prove Exhaustive claims item must require full term/media sweeps and label unsampled N-1 surfaces unverified'
    );
    const renderedMediaLine = proveGate.split('\n').find((line) => /Rendered-media & ready-state proof/i.test(line)) || '';
    assert.ok(renderedMediaLine, 'prove section 1 must define a Rendered-media & ready-state proof rule');
    assert.match(
      renderedMediaLine,
      /finish rendering[^\n]*fullPage[^\n]*viewport crop[^\n]*unverified[^\n]*skeleton[^\n]*stale branding[^\n]*failed/i,
      'prove Rendered-media rule must label viewport crops unverified and loading skeletons / stale branding failed'
    );

    const verdictMd = read('skills/verdict/SKILL.md');
    const residualAnchor = '4-residual--asset-parity-audit-renames-rebrands--migrations';
    assert.ok(
      verdictMd.includes(`./references/review-rubric.md#${residualAnchor}`),
      `verdict SKILL.md must link review-rubric.md#${residualAnchor}`
    );
    const rubricMd = read('skills/verdict/references/review-rubric.md');
    const headingMatch = rubricMd.match(/^## (4\. Residual & Asset-Parity Audit \(Renames, Rebrands & Migrations\))$/m);
    assert.ok(headingMatch, 'review-rubric.md must keep the exact section 4 heading matching the verdict anchor');
    const slugify = (heading) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');
    assert.equal(slugify(headingMatch[1]), residualAnchor, 'review-rubric.md section 4 heading slug must match verdict link anchor');
    const residualSec = rubricMd.match(/## 4\. Residual & Asset-Parity Audit \(Renames, Rebrands & Migrations\)[\s\S]*$/)?.[0] || '';
    assert.match(residualSec, /inspect \*\*outside the diff\*\*/i);
    assert.match(residualSec, /^1\. \*\*Legacy terms & aliases:\*\*[^\n]*sibling legacy aliases/m);
    assert.match(residualSec, /^2\. \*\*Copy\/caption vs\. static-media parity:\*\*[^\n]*unchanged old-brand screenshots/m);
    assert.match(residualSec, /^3\. \*\*Replacement-map & AST completeness:\*\*[^\n]*self-preserving[^\n]*skipped AST/m);

    const launchMd = read('skills/launch/SKILL.md');
    assert.match(
      launchMd,
      /Stale-Docs Audit[^\n]*DB\/CMS doc sync scripts[^\n]*static doc screenshots[^\n]*user-facing release notes/i,
      'launch SKILL.md must extend Stale-Docs Audit to DB/CMS docs, static screenshots, and user-facing release notes'
    );
    const templatesMd = read('skills/launch/references/release-templates.md');
    const pageCheckSec = templatesMd.match(/### Post-Deploy Page Check([\s\S]*?)## 3\./)?.[1] || '';
    assert.match(pageCheckSec, /^- \*\*Pages:\*\*[^\n]*automated sweep across all N pages[^\n]*unverified/m);
    assert.match(pageCheckSec, /^- \*\*Capture:\*\*[^\n]*finish rendering[^\n]*fullPage: true/m);
    assert.match(pageCheckSec, /`proven`[^\n]*zero blank loading skeletons[^\n]*stale branding/i);
    assert.match(pageCheckSec, /`failed`[^\n]*blank\/unrendered rich blocks[^\n]*stale branding/i);
    assert.match(pageCheckSec, /`unverified`[^\n]*partial viewport crop[^\n]*N[-−]1 `unverified`/i);

    const staleDocsSec = templatesMd.match(/## 4\. Stale-Docs Audit[\s\S]*$/)?.[0] || '';
    assert.match(staleDocsSec, /DB\/CMS-backed doc sync or seed scripts[^\n]*static doc screenshots[^\n]*user-facing in-app release notes/i);
    assert.match(staleDocsSec, /immutable changelog history[^\n]*live user-facing in-app/i);
    assert.match(staleDocsSec, /^- \*\*Output format:\*\*[^\n]*`file:line` or asset\/surface/m);
  });

}
