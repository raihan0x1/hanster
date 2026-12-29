#!/usr/bin/env node
// Fixture-driven CLI regression tests for Recast coverage manifests:
//   - Offline inventory generation & recording in ref-triage.mjs (images, Markdown, JSON, etc.)
//   - Default (.recast/references, ~/.recast/references) and explicit library discovery
//   - privacy-gate.mjs check-quality & check-coverage enforcement
//   - Anti-tampering (omitted/added/removed/changed items, unknown/duplicate/conflicting entries, self-declared counts)
//   - Symlinked CLI entrypoints, read-only library preservation, and isolated synthetic HOME/USERPROFILE.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCRIPTS_DIR = join(ROOT, 'skills/recast/scripts');
const TRIAGE = join(SCRIPTS_DIR, 'ref-triage.mjs');
const GATE = join(SCRIPTS_DIR, 'privacy-gate.mjs');

const TINY_PNG = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0,
  0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 15, 4, 0, 9, 251,
  3, 253, 167, 163, 200, 161, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

function runScript(script, args, { cwd, home }) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CI: 'true',
  };
  return spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
}

function makePlanAndEvidence(dir) {
  const url = 'https://app.example/workspace';
  const planPath = join(dir, 'plan.json');
  const evidencePath = join(dir, 'evidence.json');
  const plan = {
    target: 'app',
    flows: [{ id: 'F1', url, action: 'Save settings', expected: 'Saved' }],
  };
  const evidence = {
    dom_audit_pass: true,
    dom_issues_count: 0,
    unresolved_reviews_count: 0,
    wiring_dropped: 0,
    wave2_pileup_files: 0,
    project_checks_pass: true,
    rendered_ui_pass: true,
    flows: [{ id: 'F1', url, observed: 'Saved', pass: true }],
    theme_surfaces: { light: 'light' },
    keyboard: { selects: [], dialogs: [] },
    accessibility_pass: true,
    responsive_pass: true,
    performance_pass: true,
  };
  writeFileSync(planPath, JSON.stringify(plan, null, 2));
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
  return { planPath, evidencePath };
}

function populateSixtyItemLibrary(libDir) {
  mkdirSync(join(libDir, 'screens'), { recursive: true });
  mkdirSync(join(libDir, 'notes'), { recursive: true });
  mkdirSync(join(libDir, 'meta'), { recursive: true });
  const expected = [];
  for (let i = 1; i <= 60; i++) {
    const num = String(i).padStart(2, '0');
    let rel;
    if (i <= 20) {
      rel = `screens/ref-${num}.png`;
      writeFileSync(join(libDir, rel), Buffer.concat([TINY_PNG, Buffer.from(`-${num}`)]));
    } else if (i <= 40) {
      rel = `notes/item-${num}.md`;
      writeFileSync(join(libDir, rel), `# Reference ${num}\nSynthetic markdown fixture.\n`);
    } else if (i <= 55) {
      rel = `meta/card-${num}.json`;
      writeFileSync(join(libDir, rel), JSON.stringify({ id: num, surface: 'operate' }));
    } else {
      rel = `doc-${num}.txt`;
      writeFileSync(join(libDir, rel), `Synthetic text fixture ${num}\n`);
    }
    expected.push(rel);
  }
  return expected.sort();
}

export async function runCoverageManifestTests() {
  const work = mkdtempSync(join(tmpdir(), 'recast-coverage-'));
  try {
    const emptyHome = join(work, 'empty-home');
    const emptyProject = join(work, 'empty-project');
    mkdirSync(emptyHome, { recursive: true });
    mkdirSync(emptyProject, { recursive: true });
    const { planPath, evidencePath } = makePlanAndEvidence(work);

    // 0. Baseline: empty/absent libraries preserve existing check-quality PASS behavior.
    {
      const res = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(res.status, 0, `empty/absent libraries should keep PASS behavior: ${res.stderr} ${res.stdout}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.verdict, 'PASS');
      assert.equal(out.eligible, true);
    }

    // 1. 60-item mixed-type library with only 20 checked, exhaustive audit -> FAIL; all 60 checked -> PASS.
    const lib60 = join(work, 'lib-60');
    const all60 = populateSixtyItemLibrary(lib60);
    const auditManifest = join(work, 'audit-60.json');
    {
      // Manifest written inside library must be rejected (read-only library rule).
      const inside = runScript(TRIAGE, ['manifest', '--dir', lib60, '--out', join(lib60, 'manifest.json')], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(inside.status, 2, 'manifest inside library must be rejected');
      assert.equal(existsSync(join(lib60, 'manifest.json')), false, 'library must stay untouched');

      // Generate exhaustive manifest outside library.
      const gen = runScript(TRIAGE, ['manifest', '--dir', lib60, '--out', auditManifest, '--exhaustive', '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(gen.status, 0, `manifest generation failed: ${gen.stderr}`);
      const manifestData = JSON.parse(readFileSync(auditManifest, 'utf8'));
      assert.equal(manifestData.items.length, 60, 'manifest must include all 60 items (images, md, json, txt)');
      assert.deepEqual(manifestData.checked, [], 'generating inventory must NOT mark items checked');
      assert.deepEqual(manifestData.shortlist, [], 'generating inventory must NOT populate shortlist');
      assert.deepEqual(manifestData.opened, [], 'generating inventory must NOT mark items opened');
      assert.equal(manifestData.exhaustive, true);
      assert.ok(manifestData.items.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)), 'every item needs sha256');

      // Record only 20 of 60 items as checked (using both --check and --check-file, plus backslash normalization).
      const first18File = join(work, 'first-18.txt');
      writeFileSync(first18File, all60.slice(0, 18).join('\r\n') + '\r\n');
      const item19Backslash = all60[18].replaceAll('/', '\\');
      const rec20 = runScript(
        TRIAGE,
        ['record', '--manifest', auditManifest, '--check-file', first18File, '--check', item19Backslash, '--check', all60[19], '--json'],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(rec20.status, 0, `recording 20 checked items failed: ${rec20.stderr}`);

      // Audit-only check: exhaustive with 20/60 checked -> FAIL with derived counts total=60, checked=20, skipped=40.
      const partialAudit = runScript(GATE, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(partialAudit.status, 1, `exhaustive audit with 20/60 checked must fail (got ${partialAudit.status}): ${partialAudit.stdout}`);
      const partialOut = JSON.parse(partialAudit.stdout);
      assert.equal(partialOut.verdict, 'FAIL');
      assert.equal(partialOut.exhaustive, true);
      assert.deepEqual(
        { total: partialOut.counts.total, checked: partialOut.counts.checked, skipped: partialOut.counts.skipped },
        { total: 60, checked: 20, skipped: 40 },
      );
      assert.ok(partialOut.issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

      // Self-declared fake counts in manifest JSON must be ignored.
      const tamperedCountsPath = join(work, 'tampered-counts.json');
      const fakeCounts = JSON.parse(readFileSync(auditManifest, 'utf8'));
      fakeCounts.counts = { total: 20, checked: 20, skipped: 0 };
      fakeCounts.total = 20;
      fakeCounts.checked_count = 20;
      writeFileSync(tamperedCountsPath, JSON.stringify(fakeCounts, null, 2));
      const tamperedCountsRes = runScript(GATE, ['check-coverage', '--manifest', tamperedCountsPath, '--dir', lib60, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(tamperedCountsRes.status, 1, 'self-declared counts must never make a partial audit pass');
      const tamperedOut = JSON.parse(tamperedCountsRes.stdout);
      assert.equal(tamperedOut.counts.total, 60);
      assert.equal(tamperedOut.counts.checked, 20);
      assert.equal(tamperedOut.counts.skipped, 40);

      // Even in check-quality with opened references, an exhaustive manifest with only 20/60 checked must FAIL.
      const recOpen = runScript(TRIAGE, ['record', '--manifest', auditManifest, '--open', all60[0], '--open', all60[1]], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(recOpen.status, 0, recOpen.stderr);
      const partialQuality = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', auditManifest, '--dir', lib60, '--json'],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(partialQuality.status, 1, 'exhaustive check-quality with 20/60 checked must fail');
      const partialQualityOut = JSON.parse(partialQuality.stdout);
      assert.equal(partialQualityOut.verdict, 'FAIL');
      assert.ok(partialQualityOut.failed_criteria.includes('exhaustive_coverage'));
      assert.equal(partialQualityOut.coverage.counts.total, 60);
      assert.equal(partialQualityOut.coverage.counts.checked, 20);
      assert.equal(partialQualityOut.coverage.counts.skipped, 40);

      // Record remaining 40 items -> exhaustive audit AND check-quality now PASS!
      const rest40File = join(work, 'rest-40.txt');
      writeFileSync(rest40File, all60.slice(20).join('\n') + '\n');
      const recAll = runScript(
        TRIAGE,
        ['record', '--manifest', auditManifest, '--check-file', rest40File, '--shortlist', all60[0], '--shortlist', all60[1]],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(recAll.status, 0, recAll.stderr);

      const fullAudit = runScript(GATE, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(fullAudit.status, 0, `complete 60/60 exhaustive audit must pass: ${fullAudit.stdout} ${fullAudit.stderr}`);
      const fullOut = JSON.parse(fullAudit.stdout);
      assert.equal(fullOut.verdict, 'PASS');
      assert.deepEqual(
        { total: fullOut.counts.total, checked: fullOut.counts.checked, skipped: fullOut.counts.skipped },
        { total: 60, checked: 60, skipped: 0 },
      );

      const fullQuality = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', auditManifest, '--dir', lib60, '--json'],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(fullQuality.status, 0, `complete exhaustive check-quality must pass: ${fullQuality.stdout} ${fullQuality.stderr}`);
      assert.equal(JSON.parse(fullQuality.stdout).verdict, 'PASS');
    }

    // 2 & 3. Default library discovery: missing manifest & no opened references -> FAIL; complete run -> PASS.
    {
      const homeWithLib = join(work, 'home-with-lib');
      const projectWithLib = join(work, 'project-with-lib');
      const globalRefs = join(homeWithLib, '.recast', 'references');
      const projectRefs = join(projectWithLib, '.recast', 'references');
      mkdirSync(globalRefs, { recursive: true });
      mkdirSync(projectRefs, { recursive: true });
      writeFileSync(join(globalRefs, 'INDEX.md'), '# Global Library\n');
      writeFileSync(join(globalRefs, 'global-card.png'), TINY_PNG);
      writeFileSync(join(projectRefs, 'local-spec.json'), '{"surface":"operate"}');

      // 3a. Missing manifest with non-empty global library only (project has no .recast/references) -> FAIL.
      const missingGlobal = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--json'], {
        cwd: emptyProject,
        home: homeWithLib,
      });
      assert.equal(missingGlobal.status, 1, 'missing manifest with non-empty ~/.recast/references must fail');
      const missingGlobalOut = JSON.parse(missingGlobal.stdout);
      assert.equal(missingGlobalOut.verdict, 'FAIL');
      assert.ok(missingGlobalOut.failed_criteria.includes('coverage_manifest'));

      // 3b. Missing manifest with non-empty project .recast/references only -> FAIL.
      const missingProj = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--json'], {
        cwd: projectWithLib,
        home: emptyHome,
      });
      assert.equal(missingProj.status, 1, 'missing manifest with non-empty .recast/references must fail');
      assert.equal(JSON.parse(missingProj.stdout).verdict, 'FAIL');

      // 3c. Partial default-library bypass attempt: manifest covers only .recast/references while ~/.recast/references is also non-empty -> FAIL.
      const onlyProjectManifest = join(work, 'only-project.json');
      assert.equal(
        runScript(TRIAGE, ['manifest', '--dir', projectRefs, '--out', onlyProjectManifest], {
          cwd: projectWithLib,
          home: homeWithLib,
        }).status,
        0,
      );
      assert.equal(
        runScript(TRIAGE, ['record', '--manifest', onlyProjectManifest, '--open', 'local-spec.json'], {
          cwd: projectWithLib,
          home: homeWithLib,
        }).status,
        0,
      );
      const bypassAttempt = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', onlyProjectManifest, '--json'],
        { cwd: projectWithLib, home: homeWithLib },
      );
      assert.equal(bypassAttempt.status, 1, 'manifest omitting non-empty ~/.recast/references must fail');
      assert.ok(JSON.parse(bypassAttempt.stdout).coverage.issues.some((i) => i.code === 'missing_library'));

      // 2. Design run with both default libraries discovered automatically, NO opened references -> FAIL.
      const designManifest = join(work, 'design-manifest.json');
      const genDefault = runScript(TRIAGE, ['manifest', '--out', designManifest, '--json'], {
        cwd: projectWithLib,
        home: homeWithLib,
      });
      assert.equal(genDefault.status, 0, `default library manifest failed: ${genDefault.stderr}`);
      const designData = JSON.parse(readFileSync(designManifest, 'utf8'));
      assert.equal(designData.libraries.length, 2, 'must discover both .recast/references and ~/.recast/references');
      assert.equal(designData.items.length, 3, 'must include all 3 items across both default libraries');

      // Check and shortlist items, but open NONE -> check-quality must FAIL.
      assert.equal(
        runScript(
          TRIAGE,
          ['record', '--manifest', designManifest, '--check', 'global:INDEX.md', '--shortlist', 'global:global-card.png'],
          { cwd: projectWithLib, home: homeWithLib },
        ).status,
        0,
      );
      const noOpened = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', designManifest, '--json'],
        { cwd: projectWithLib, home: homeWithLib },
      );
      assert.equal(noOpened.status, 1, 'design run with non-empty library and no opened references must fail');
      const noOpenedOut = JSON.parse(noOpened.stdout);
      assert.equal(noOpenedOut.verdict, 'FAIL');
      assert.ok(noOpenedOut.failed_criteria.includes('references_opened'));

      // Record opened reference -> complete design run PASSES!
      assert.equal(
        runScript(
          TRIAGE,
          ['record', '--manifest', designManifest, '--open', 'global:global-card.png'],
          { cwd: projectWithLib, home: homeWithLib },
        ).status,
        0,
      );
      const completeDesign = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', designManifest, '--json'],
        { cwd: projectWithLib, home: homeWithLib },
      );
      assert.equal(completeDesign.status, 0, `complete design run must pass: ${completeDesign.stdout} ${completeDesign.stderr}`);
      const completeDesignOut = JSON.parse(completeDesign.stdout);
      assert.equal(completeDesignOut.verdict, 'PASS');
      assert.equal(completeDesignOut.coverage.counts.total, 3);
      assert.equal(completeDesignOut.coverage.counts.opened, 1);
    }

    // 4. Integrity & tampering tests (omitted, added, removed, changed, unknown, duplicate, conflicting).
    {
      const tamperLib = join(work, 'tamper-lib');
      mkdirSync(tamperLib, { recursive: true });
      writeFileSync(join(tamperLib, 'a.md'), 'alpha');
      writeFileSync(join(tamperLib, 'b.json'), '{"b":1}');
      writeFileSync(join(tamperLib, 'c.png'), TINY_PNG);

      const baseManifest = join(work, 'tamper-base.json');
      assert.equal(
        runScript(TRIAGE, ['manifest', '--dir', tamperLib, '--out', baseManifest, '--exhaustive'], {
          cwd: emptyProject,
          home: emptyHome,
        }).status,
        0,
      );
      assert.equal(
        runScript(
          TRIAGE,
          ['record', '--manifest', baseManifest, '--check', 'a.md', '--check', 'b.json', '--check', 'c.png', '--open', 'c.png'],
          { cwd: emptyProject, home: emptyHome },
        ).status,
        0,
      );
      const cleanRaw = readFileSync(baseManifest, 'utf8');

      // Unknown item via CLI record must fail with exit 2.
      assert.equal(
        runScript(TRIAGE, ['record', '--manifest', baseManifest, '--check', 'nonexistent.md'], {
          cwd: emptyProject,
          home: emptyHome,
        }).status,
        2,
      );

      // Omitted item in manifest JSON -> FAIL.
      const omittedPath = join(work, 'omitted.json');
      const omitted = JSON.parse(cleanRaw);
      omitted.items = omitted.items.filter((i) => i.id !== 'b.json');
      omitted.checked = omitted.checked.filter((id) => id !== 'b.json');
      writeFileSync(omittedPath, JSON.stringify(omitted));
      const omittedRes = runScript(GATE, ['check-coverage', '--manifest', omittedPath, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(omittedRes.status, 1);
      assert.ok(JSON.parse(omittedRes.stdout).issues.some((i) => i.code === 'omitted_items'));

      // Duplicate entry in checked (repeating 'a.md' 3 times instead of checking b.json & c.png) -> FAIL.
      const dupPath = join(work, 'dup.json');
      const dup = JSON.parse(cleanRaw);
      dup.checked = ['a.md', 'a.md', 'a.md'];
      writeFileSync(dupPath, JSON.stringify(dup));
      const dupRes = runScript(GATE, ['check-coverage', '--manifest', dupPath, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(dupRes.status, 1);
      assert.ok(JSON.parse(dupRes.stdout).issues.some((i) => i.code === 'duplicate_entries'));

      // Unknown entry injected into opened -> FAIL.
      const unkPath = join(work, 'unknown.json');
      const unk = JSON.parse(cleanRaw);
      unk.opened = ['ghost.png'];
      writeFileSync(unkPath, JSON.stringify(unk));
      const unkRes = runScript(GATE, ['check-coverage', '--manifest', unkPath, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(unkRes.status, 1);
      assert.ok(JSON.parse(unkRes.stdout).issues.some((i) => i.code === 'unknown_entries'));

      // Conflicting entry (same ID in checked and skipped) -> FAIL.
      const conflictPath = join(work, 'conflict.json');
      const conflict = JSON.parse(cleanRaw);
      conflict.skipped = ['a.md'];
      writeFileSync(conflictPath, JSON.stringify(conflict));
      const conflictRes = runScript(GATE, ['check-coverage', '--manifest', conflictPath, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(conflictRes.status, 1);
      assert.ok(JSON.parse(conflictRes.stdout).issues.some((i) => i.code === 'conflicting_entries'));

      // Changed item on disk (hash mismatch) -> FAIL.
      writeFileSync(join(tamperLib, 'a.md'), 'alpha-modified');
      const changedRes = runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(changedRes.status, 1);
      assert.ok(JSON.parse(changedRes.stdout).issues.some((i) => i.code === 'changed_items'));
      writeFileSync(join(tamperLib, 'a.md'), 'alpha');

      // Added item on disk -> FAIL.
      writeFileSync(join(tamperLib, 'd-new.md'), 'new item');
      const addedRes = runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(addedRes.status, 1);
      assert.ok(JSON.parse(addedRes.stdout).issues.some((i) => i.code === 'omitted_items'));
      unlinkSync(join(tamperLib, 'd-new.md'));

      // Removed item on disk -> FAIL.
      unlinkSync(join(tamperLib, 'b.json'));
      const removedRes = runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(removedRes.status, 1);
      assert.ok(JSON.parse(removedRes.stdout).issues.some((i) => i.code === 'removed_items'));
      writeFileSync(join(tamperLib, 'b.json'), '{"b":1}');

      // Restored library -> PASS again.
      const restoredRes = runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(restoredRes.status, 0, restoredRes.stdout);

      // Copy of manifest placed inside library must be rejected.
      const insideCopy = join(tamperLib, 'sneaky.json');
      copyFileSync(baseManifest, insideCopy);
      const insideGate = runScript(GATE, ['check-coverage', '--manifest', insideCopy, '--dir', tamperLib, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(insideGate.status, 1);
      unlinkSync(insideCopy);
    }

    // 5. CLI entrypoints invoked through symlinks must work cleanly.
    {
      const symDir = join(work, 'symlinks');
      mkdirSync(symDir, { recursive: true });
      const symTriage = join(symDir, 'triage-link.mjs');
      const symGate = join(symDir, 'gate-link.mjs');
      symlinkSync(TRIAGE, symTriage);
      symlinkSync(GATE, symGate);

      const symHelp = runScript(symTriage, ['--help'], { cwd: emptyProject, home: emptyHome });
      assert.equal(symHelp.status, 0, `symlinked ref-triage --help failed: ${symHelp.stderr}`);
      assert.match(symHelp.stdout, /ref-triage\.mjs/);

      const symAudit = runScript(symGate, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(symAudit.status, 0, `symlinked privacy-gate check-coverage failed: ${symAudit.stderr} ${symAudit.stdout}`);
      assert.equal(JSON.parse(symAudit.stdout).verdict, 'PASS');
    }

    // 6. Existing Jev dry-run guarantee preserved on mixed library (only PNG/JPEG counted, nothing written).
    {
      const qPath = join(work, 'jev-q.json');
      const scoresPath = join(work, 'jev-scores.jsonl');
      writeFileSync(qPath, JSON.stringify({ fit: { type: 'noul', instructions: 'Is the main task clear?' } }));
      const dry = runScript(TRIAGE, ['--dir', lib60, '--questions', qPath, '--out', scoresPath], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(dry.status, 0, `Jev dry-run failed: ${dry.stderr}`);
      assert.match(dry.stdout, /^20 unscored images/);
      assert.match(dry.stdout, /No files sent or written\./);
      assert.equal(existsSync(scoresPath), false, 'dry-run must not create scores file');
    }

    // 7. Multi-dir explicit manifest, non-exhaustive audit with --skip, text output, and symlink skipping inside library.
    {
      const dirA = join(work, 'explicit-a');
      const dirB = join(work, 'explicit-b');
      const outside = join(work, 'outside-secret.md');
      mkdirSync(dirA, { recursive: true });
      mkdirSync(dirB, { recursive: true });
      writeFileSync(join(dirA, 'one.md'), 'one');
      writeFileSync(join(dirB, 'two.json'), '{"two":2}');
      writeFileSync(outside, 'outside');
      symlinkSync(outside, join(dirA, 'linked.md'));

      const multiManifest = join(work, 'multi.json');
      const genMulti = runScript(TRIAGE, ['manifest', '--dir', dirA, '--dir', dirB, '--out', multiManifest, '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(genMulti.status, 0, genMulti.stderr);
      const multiData = JSON.parse(readFileSync(multiManifest, 'utf8'));
      assert.deepEqual(multiData.items.map((i) => i.id), ['dir1:one.md', 'dir2:two.json'], 'symlinks inside library must be skipped');

      const recPartial = runScript(
        TRIAGE,
        ['record', '--manifest', multiManifest, '--check', 'dir1:one.md', '--skip', 'dir2:two.json'],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(recPartial.status, 0, recPartial.stderr);

      // Non-exhaustive check-coverage passes and prints total/checked/skipped in plain text mode (and resolves explicit roots without repeating --dir).
      const nonExhText = runScript(GATE, ['check-coverage', '--manifest', multiManifest], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(nonExhText.status, 0, nonExhText.stdout + nonExhText.stderr);
      assert.match(nonExhText.stdout, /total=2 checked=1 skipped=1/);

      // Adding --exhaustive on the CLI fails because dir2:two.json is skipped.
      const forcedExh = runScript(GATE, ['check-coverage', '--manifest', multiManifest, '--exhaustive', '--json'], {
        cwd: emptyProject,
        home: emptyHome,
      });
      assert.equal(forcedExh.status, 1);
      const forcedOut = JSON.parse(forcedExh.stdout);
      assert.equal(forcedOut.counts.total, 2);
      assert.equal(forcedOut.counts.checked, 1);
      assert.equal(forcedOut.counts.skipped, 1);
      assert.ok(forcedOut.issues.some((i) => i.code === 'incomplete_exhaustive_audit'));
    }

    // 8. Additional security & edge-case regressions:
    {
      // 8a. check-quality cannot bypass non-empty ~/.recast/references via --dir <empty>;
      //     check-coverage --dir <empty> --manifest <empty.json> --require-opened also fails;
      //     explicit --dir adds to default libraries in check-quality while custom check-coverage --dir stays usable.
      const homeNonEmpty = join(work, 'home-non-empty');
      const globalRefDir = join(homeNonEmpty, '.recast', 'references');
      const emptyDir = join(work, 'separate-empty-dir');
      const extraDir = join(work, 'extra-refs-dir');
      mkdirSync(globalRefDir, { recursive: true });
      mkdirSync(emptyDir, { recursive: true });
      mkdirSync(extraDir, { recursive: true });
      writeFileSync(join(globalRefDir, 'global-item.md'), '# Global Ref\n');
      writeFileSync(join(extraDir, 'extra-item.json'), '{"extra":true}\n');

      const emptyManifest = join(work, 'empty-dir-manifest.json');
      assert.equal(
        runScript(TRIAGE, ['manifest', '--dir', emptyDir, '--out', emptyManifest], {
          cwd: emptyProject,
          home: homeNonEmpty,
        }).status,
        0,
      );

      // check-coverage --dir <empty> --manifest <empty.json> --require-opened must FAIL.
      const covEmptyReqOpen = runScript(
        GATE,
        ['check-coverage', '--dir', emptyDir, '--manifest', emptyManifest, '--require-opened', '--json'],
        { cwd: emptyProject, home: homeNonEmpty },
      );
      assert.equal(covEmptyReqOpen.status, 1, 'check-coverage --require-opened on empty dir must fail');
      assert.ok(JSON.parse(covEmptyReqOpen.stdout).issues.some((i) => i.code === 'no_opened_references'));

      // check-quality --dir <empty> --manifest <empty.json> must FAIL because ~/.recast/references is non-empty!
      const bypassQuality = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--dir', emptyDir, '--manifest', emptyManifest, '--json'],
        { cwd: emptyProject, home: homeNonEmpty },
      );
      assert.equal(bypassQuality.status, 1, 'check-quality --dir <empty> must not bypass non-empty ~/.recast/references');
      const bypassOut = JSON.parse(bypassQuality.stdout);
      assert.equal(bypassOut.verdict, 'FAIL');
      assert.ok(bypassOut.coverage.issues.some((i) => i.code === 'missing_library'));
      assert.ok(bypassOut.failed_criteria.includes('coverage_manifest'));

      // check-quality with --dir <extra> + combined manifest (--include-defaults --dir <extra>) PASSES once a ref is opened.
      const combinedManifest = join(work, 'combined-manifest.json');
      assert.equal(
        runScript(TRIAGE, ['manifest', '--include-defaults', '--dir', extraDir, '--out', combinedManifest], {
          cwd: emptyProject,
          home: homeNonEmpty,
        }).status,
        0,
      );
      assert.equal(
        runScript(TRIAGE, ['record', '--manifest', combinedManifest, '--open', 'global:global-item.md'], {
          cwd: emptyProject,
          home: homeNonEmpty,
        }).status,
        0,
      );
      const combinedQuality = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--dir', extraDir, '--manifest', combinedManifest, '--json'],
        { cwd: emptyProject, home: homeNonEmpty },
      );
      assert.equal(combinedQuality.status, 0, `combined default + explicit check-quality should pass: ${combinedQuality.stdout}`);
      assert.equal(JSON.parse(combinedQuality.stdout).coverage.counts.total, 2);

      // Custom audit directory (lib60) stays usable with check-coverage --dir even when ~/.recast/references is non-empty.
      const customAuditOnNonEmptyHome = runScript(
        GATE,
        ['check-coverage', '--dir', lib60, '--manifest', auditManifest, '--json'],
        { cwd: emptyProject, home: homeNonEmpty },
      );
      assert.equal(customAuditOnNonEmptyHome.status, 0, `custom audit dir must stay usable: ${customAuditOnNonEmptyHome.stdout}`);
      assert.equal(JSON.parse(customAuditOnNonEmptyHome.stdout).counts.total, 60);

      // 8b. ref-triage.mjs manifest --out <existing.json> must refuse to overwrite existing files (e.g. plan.json).
      const planBefore = readFileSync(planPath, 'utf8');
      const overwriteAttempt = runScript(
        TRIAGE,
        ['manifest', '--dir', lib60, '--out', planPath],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(overwriteAttempt.status, 2, 'manifest --out must refuse to overwrite an existing file');
      assert.match(overwriteAttempt.stderr, /already exists/i);
      assert.equal(readFileSync(planPath, 'utf8'), planBefore, 'existing plan.json must remain untouched');

      // 8c. Non-boolean exhaustive (e.g. string "true") with only 20/60 checked must be rejected.
      const stringExhPath = join(work, 'string-exhaustive.json');
      const partial60 = JSON.parse(readFileSync(auditManifest, 'utf8'));
      partial60.checked = partial60.checked.slice(0, 20);
      for (const badExhaustive of ['true', 'false', 1, 0, null]) {
        partial60.exhaustive = badExhaustive;
        writeFileSync(stringExhPath, JSON.stringify(partial60, null, 2));
        const badExhRes = runScript(
          GATE,
          ['check-coverage', '--manifest', stringExhPath, '--dir', lib60, '--json'],
          { cwd: emptyProject, home: emptyHome },
        );
        assert.equal(badExhRes.status, 1, `non-boolean exhaustive (${JSON.stringify(badExhaustive)}) must fail`);
        assert.ok(JSON.parse(badExhRes.stdout).issues.some((i) => i.code === 'invalid_manifest'));
        const badRecordRes = runScript(
          TRIAGE,
          ['record', '--manifest', stringExhPath, '--check', all60[20]],
          { cwd: emptyProject, home: emptyHome },
        );
        assert.equal(badRecordRes.status, 2, `record must reject non-boolean exhaustive (${JSON.stringify(badExhaustive)})`);
      }

      // 8d. Explicit --exhaustive with neither a manifest nor default libraries must FAIL.
      const noManifestExhCov = runScript(
        GATE,
        ['check-coverage', '--exhaustive', '--json'],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(noManifestExhCov.status, 1, 'check-coverage --exhaustive without manifest or libraries must fail');
      assert.ok(JSON.parse(noManifestExhCov.stdout).issues.some((i) => i.code === 'missing_manifest'));

      const noManifestExhQual = runScript(
        GATE,
        ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--exhaustive', '--json'],
        { cwd: emptyProject, home: emptyHome },
      );
      assert.equal(noManifestExhQual.status, 1, 'check-quality --exhaustive without manifest or libraries must fail');
      assert.equal(JSON.parse(noManifestExhQual.stdout).verdict, 'FAIL');
      assert.ok(JSON.parse(noManifestExhQual.stdout).failed_criteria.includes('coverage_manifest'));
    }

    // Confirm lib60 was never modified by any command.
    assert.equal(readdirSync(lib60).sort().join(','), 'doc-56.txt,doc-57.txt,doc-58.txt,doc-59.txt,doc-60.txt,meta,notes,screens');
    console.log('[coverage manifest CLI & integrity tests] OK');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  await runCoverageManifestTests();
  console.log('test-recast-coverage PASSED');
}
