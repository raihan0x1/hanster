#!/usr/bin/env node
// Fixture-driven CLI regression tests for Recast coverage manifests:
//   - Exhaustive-by-default audits + explicit --partial --reason opt-out (recorded + warned)
//   - Concurrent `record` locking (40 parallel workers -> 40/40 preserved, valid JSON)
//   - Symlinked library files/dirs counted, cycle safety, broken symlink failures, write protection
//   - Self-report hardening (--skip/--skip-file reasons, --check/--open 12-char live content hashes)
//   - Default (.recast/references, ~/.recast/references) + explicit library discovery without bypass
//   - Integrity/tampering detection, symlinked CLI entrypoints, and Jev dry-run preservation.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoverageError, scanLibraryFiles, withManifestLock } from '../skills/recast/scripts/coverage-manifest.mjs';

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
  const env = { ...process.env, HOME: home, USERPROFILE: home, CI: 'true' };
  return spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
}

function spawnScriptAsync(script, args, { cwd, home }) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, CI: 'true' };
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', rejectPromise);
    child.once('close', (status) => resolvePromise({ status, stdout, stderr }));
  });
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

function testEmptyLibrariesPreserveBehavior(ctx) {
  const { planPath, evidencePath, emptyProject, emptyHome } = ctx;
  const res = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(res.status, 0, `empty/absent libraries should keep PASS behavior: ${res.stderr} ${res.stdout}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.verdict, 'PASS');
  assert.equal(out.eligible, true);
  assert.equal(out.coverage.applicable, false);
  assert.deepEqual(
    { total: out.coverage.counts.total, checked: out.coverage.counts.checked, skipped: out.coverage.counts.skipped },
    { total: 0, checked: 0, skipped: 0 },
  );

  // Text output of check-quality PASS with empty/absent library must also print checked/total/skipped counts.
  const textRes = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(textRes.status, 0, `empty/absent text check-quality should PASS: ${textRes.stderr} ${textRes.stdout}`);
  assert.match(textRes.stdout, /PASS/);
  assert.match(textRes.stdout, /total=0 checked=0 skipped=0/);
}

function testExhaustiveDefaultAndPartialOptOut(ctx) {
  const { work, planPath, evidencePath, emptyProject, emptyHome, lib60, all60, auditManifest } = ctx;

  // Manifest written inside library must be rejected.
  const inside = runScript(TRIAGE, ['manifest', '--dir', lib60, '--out', join(lib60, 'manifest.json')], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(inside.status, 2, 'manifest inside library must be rejected');
  assert.equal(existsSync(join(lib60, 'manifest.json')), false, 'library must stay untouched');

  // Generate manifest WITHOUT --exhaustive: exhaustive=true must be the DEFAULT.
  const gen = runScript(TRIAGE, ['manifest', '--dir', lib60, '--out', auditManifest, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(gen.status, 0, `manifest generation failed: ${gen.stderr}`);
  const manifestData = JSON.parse(readFileSync(auditManifest, 'utf8'));
  assert.equal(manifestData.items.length, 60, 'manifest must include all 60 items (images, md, json, txt)');
  assert.deepEqual(manifestData.checked, [], 'generating inventory must NOT mark items checked');
  assert.deepEqual(manifestData.shortlist, [], 'generating inventory must NOT populate shortlist');
  assert.deepEqual(manifestData.opened, [], 'generating inventory must NOT mark items opened');
  assert.equal(manifestData.exhaustive, true, 'manifest must default to exhaustive=true');
  assert.equal(manifestData.partial_reason, null);
  assert.ok(manifestData.items.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)), 'every item needs sha256');

  // Non-empty library with checked == 0 must FAIL check-coverage by default.
  const zeroCheckedCov = runScript(GATE, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(zeroCheckedCov.status, 1, 'checked == 0 on non-empty library must fail by default');
  const zeroCovOut = JSON.parse(zeroCheckedCov.stdout);
  assert.ok(zeroCovOut.issues.some((i) => i.code === 'zero_checked_items'));
  assert.ok(zeroCovOut.issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  // Design run with opened=1 but checked=0 must FAIL check-quality by default.
  const zeroCheckedDesign = join(work, 'zero-checked-design.json');
  copyFileSync(auditManifest, zeroCheckedDesign);
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', zeroCheckedDesign, '--open', all60[0]], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );
  const zeroQualityFail = runScript(
    GATE,
    ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', zeroCheckedDesign, '--dir', lib60, '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(zeroQualityFail.status, 1, 'check-quality with checked=0 must fail by default');
  const zeroQualityOut = JSON.parse(zeroQualityFail.stdout);
  assert.equal(zeroQualityOut.verdict, 'FAIL');
  assert.ok(zeroQualityOut.failed_criteria.includes('exhaustive_coverage'));
  assert.ok(zeroQualityOut.coverage.issues.some((i) => i.code === 'zero_checked_items'));

  // Explicitly opting into partial with --partial --reason allows checked=0 for THAT run only (does not mutate manifest).
  const zeroBeforeRaw = readFileSync(zeroCheckedDesign, 'utf8');
  const zeroQualityPartial = runScript(
    GATE,
    [
      'check-quality', '--plan', planPath, '--evidence', evidencePath,
      '--manifest', zeroCheckedDesign, '--dir', lib60,
      '--partial', '--reason', 'Targeted single-card spot check',
    ],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(zeroQualityPartial.status, 0, `explicit partial design run should pass: ${zeroQualityPartial.stdout} ${zeroQualityPartial.stderr}`);
  assert.match(zeroQualityPartial.stdout, /total=60 checked=0 skipped=60/);
  assert.match(zeroQualityPartial.stdout, /Partial reason: Targeted single-card spot check/);
  assert.match(zeroQualityPartial.stdout, /Warning:/);
  assert.equal(readFileSync(zeroCheckedDesign, 'utf8'), zeroBeforeRaw, 'checker --partial must not mutate the manifest on disk');
  const afterZeroPartial = JSON.parse(readFileSync(zeroCheckedDesign, 'utf8'));
  assert.equal(afterZeroPartial.exhaustive, true);
  assert.equal(afterZeroPartial.partial_reason, null);

  // Subsequent check-quality WITHOUT --partial --reason must fail (partial is not sticky).
  const zeroQualityFollowUp = runScript(
    GATE,
    ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', zeroCheckedDesign, '--dir', lib60, '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(zeroQualityFollowUp.status, 1, 'check-quality without --partial after an earlier partial run must fail');
  assert.ok(JSON.parse(zeroQualityFollowUp.stdout).coverage.issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  // Record 20 of 60 items as checked (using --check-file + backslash normalization).
  const first18File = join(work, 'first-18.txt');
  writeFileSync(first18File, all60.slice(0, 18).join('\r\n') + '\r\n');
  const item19Backslash = all60[18].replaceAll('/', '\\');
  const rec20 = runScript(
    TRIAGE,
    ['record', '--manifest', auditManifest, '--check-file', first18File, '--check', item19Backslash, '--check', all60[19], '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(rec20.status, 0, `recording 20 checked items failed: ${rec20.stderr}`);

  // Default check-coverage with 20/60 checked -> FAIL with derived counts total=60, checked=20, skipped=40.
  const partialAudit = runScript(GATE, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(partialAudit.status, 1, `exhaustive default with 20/60 checked must fail: ${partialAudit.stdout}`);
  const partialOut = JSON.parse(partialAudit.stdout);
  assert.equal(partialOut.verdict, 'FAIL');
  assert.equal(partialOut.exhaustive, true);
  assert.deepEqual(
    { total: partialOut.counts.total, checked: partialOut.counts.checked, skipped: partialOut.counts.skipped },
    { total: 60, checked: 20, skipped: 40 },
  );
  assert.ok(partialOut.issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  // Old/hand-written manifest with exhaustive=false and NO partial_reason must NOT bypass the default.
  const legacyFalsePath = join(work, 'legacy-exhaustive-false.json');
  const legacyFalse = JSON.parse(readFileSync(auditManifest, 'utf8'));
  legacyFalse.exhaustive = false;
  delete legacyFalse.partial_reason;
  writeFileSync(legacyFalsePath, JSON.stringify(legacyFalse, null, 2));
  const legacyRes = runScript(GATE, ['check-coverage', '--manifest', legacyFalsePath, '--dir', lib60, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(legacyRes.status, 1, 'old manifest with exhaustive=false and no partial_reason must fail');
  const legacyOut = JSON.parse(legacyRes.stdout);
  assert.ok(legacyOut.issues.some((i) => i.code === 'missing_partial_reason'));
  assert.ok(legacyOut.issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  // Blank partial reason must be rejected across manifest, record, check-coverage, and check-quality.
  for (const [script, args] of [
    [TRIAGE, ['manifest', '--dir', lib60, '--out', join(work, 'blank-m.json'), '--partial']],
    [TRIAGE, ['manifest', '--dir', lib60, '--out', join(work, 'blank-m2.json'), '--partial', '--reason', '   ']],
    [TRIAGE, ['record', '--manifest', auditManifest, '--partial', '--reason', '  ']],
    [GATE, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--partial']],
    [GATE, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--partial', '--reason', '   ']],
    [GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', auditManifest, '--dir', lib60, '--partial', '--reason', ' ']],
  ]) {
    const r = runScript(script, args, { cwd: emptyProject, home: emptyHome });
    assert.equal(r.status, 2, `blank/missing --partial reason must exit 2 for ${args.join(' ')}`);
  }

  // Explicit --partial --reason on check-coverage applies only to that run, emits valid JSON with counts + warning, and does not mutate manifest.
  const partialCopy = join(work, 'partial-copy.json');
  copyFileSync(auditManifest, partialCopy);
  const partialCopyBefore = readFileSync(partialCopy, 'utf8');
  const partialJsonRes = runScript(
    GATE,
    ['check-coverage', '--manifest', partialCopy, '--dir', lib60, '--partial', '--reason', 'Timeboxed to first 20 items', '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(partialJsonRes.status, 0, `explicit partial check-coverage should pass: ${partialJsonRes.stdout} ${partialJsonRes.stderr}`);
  const partialJsonOut = JSON.parse(partialJsonRes.stdout);
  assert.equal(partialJsonOut.verdict, 'PASS');
  assert.equal(partialJsonOut.partial, true);
  assert.equal(partialJsonOut.partial_reason, 'Timeboxed to first 20 items');
  assert.deepEqual(
    { total: partialJsonOut.counts.total, checked: partialJsonOut.counts.checked, skipped: partialJsonOut.counts.skipped },
    { total: 60, checked: 20, skipped: 40 },
  );
  assert.ok(partialJsonOut.warnings.length > 0 && /20\/60/.test(partialJsonOut.warnings[0]), 'partial PASS must include checked<total warning');
  assert.equal(readFileSync(partialCopy, 'utf8'), partialCopyBefore, 'check-coverage --partial must not write partial state into manifest');

  // Later check-coverage WITHOUT --partial --reason must FAIL (partial is not sticky).
  const followUpWithoutFlag = runScript(GATE, ['check-coverage', '--manifest', partialCopy, '--dir', lib60, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(followUpWithoutFlag.status, 1, 'check-coverage without --partial after an earlier partial run must fail');
  assert.ok(JSON.parse(followUpWithoutFlag.stdout).issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  // Plain text output on explicit partial PASS also prints counts, reason, and warning.
  const partialTextRes = runScript(
    GATE,
    ['check-coverage', '--manifest', partialCopy, '--dir', lib60, '--partial', '--reason', 'Timeboxed to first 20 items'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(partialTextRes.status, 0);
  assert.match(partialTextRes.stdout, /total=60 checked=20 skipped=40/);
  assert.match(partialTextRes.stdout, /Partial reason: Timeboxed to first 20 items/);
  assert.match(partialTextRes.stdout, /Warning:/);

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

  // Record opened refs + remaining 40 items -> exhaustive 60/60 PASSES and prints counts on PASS!
  const rest40File = join(work, 'rest-40.txt');
  writeFileSync(rest40File, all60.slice(20).join('\n') + '\n');
  assert.equal(
    runScript(
      TRIAGE,
      ['record', '--manifest', auditManifest, '--check-file', rest40File, '--shortlist', all60[0], '--shortlist', all60[1], '--open', all60[0], '--open', all60[1]],
      { cwd: emptyProject, home: emptyHome },
    ).status,
    0,
  );

  const fullAuditText = runScript(GATE, ['check-coverage', '--manifest', auditManifest, '--dir', lib60], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(fullAuditText.status, 0, fullAuditText.stdout + fullAuditText.stderr);
  assert.match(fullAuditText.stdout, /total=60 checked=60 skipped=0/);
  assert.doesNotMatch(fullAuditText.stdout, /Warning:/);

  const fullQualityText = runScript(
    GATE,
    ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', auditManifest, '--dir', lib60],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(fullQualityText.status, 0, fullQualityText.stdout + fullQualityText.stderr);
  assert.match(fullQualityText.stdout, /total=60 checked=60 skipped=0/);
}

function testDefaultLibrariesDiscoveryAndNoBypass(ctx) {
  const { work, planPath, evidencePath, emptyProject, emptyHome, lib60, auditManifest } = ctx;
  const homeWithLib = join(work, 'home-with-lib');
  const projectWithLib = join(work, 'project-with-lib');
  const globalRefs = join(homeWithLib, '.recast', 'references');
  const projectRefs = join(projectWithLib, '.recast', 'references');
  mkdirSync(globalRefs, { recursive: true });
  mkdirSync(projectRefs, { recursive: true });
  writeFileSync(join(globalRefs, 'INDEX.md'), '# Global Library\n');
  writeFileSync(join(globalRefs, 'global-card.png'), TINY_PNG);
  writeFileSync(join(projectRefs, 'local-spec.json'), '{"surface":"operate"}');

  // Missing manifest with non-empty ~/.recast/references -> FAIL.
  const missingGlobal = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--json'], {
    cwd: emptyProject,
    home: homeWithLib,
  });
  assert.equal(missingGlobal.status, 1);
  assert.ok(JSON.parse(missingGlobal.stdout).failed_criteria.includes('coverage_manifest'));

  // Missing manifest with non-empty .recast/references -> FAIL.
  const missingProj = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--json'], {
    cwd: projectWithLib,
    home: emptyHome,
  });
  assert.equal(missingProj.status, 1);

  // Bypass attempt 1: manifest covers only .recast/references while ~/.recast/references is also non-empty -> FAIL.
  const onlyProjectManifest = join(work, 'only-project.json');
  assert.equal(runScript(TRIAGE, ['manifest', '--dir', projectRefs, '--out', onlyProjectManifest], { cwd: projectWithLib, home: homeWithLib }).status, 0);
  assert.equal(runScript(TRIAGE, ['record', '--manifest', onlyProjectManifest, '--check', 'local-spec.json', '--open', 'local-spec.json'], { cwd: projectWithLib, home: homeWithLib }).status, 0);
  const bypass1 = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', onlyProjectManifest, '--json'], {
    cwd: projectWithLib,
    home: homeWithLib,
  });
  assert.equal(bypass1.status, 1);
  assert.ok(JSON.parse(bypass1.stdout).coverage.issues.some((i) => i.code === 'missing_library'));

  // Bypass attempt 2: --dir <empty> --manifest <empty.json> must FAIL check-quality and check-coverage --require-opened!
  const emptyDir = join(work, 'separate-empty-dir');
  mkdirSync(emptyDir, { recursive: true });
  const emptyManifest = join(work, 'empty-dir-manifest.json');
  assert.equal(runScript(TRIAGE, ['manifest', '--dir', emptyDir, '--out', emptyManifest], { cwd: emptyProject, home: homeWithLib }).status, 0);
  const covEmptyReqOpen = runScript(GATE, ['check-coverage', '--dir', emptyDir, '--manifest', emptyManifest, '--require-opened', '--json'], {
    cwd: emptyProject,
    home: homeWithLib,
  });
  assert.equal(covEmptyReqOpen.status, 1);
  assert.ok(JSON.parse(covEmptyReqOpen.stdout).issues.some((i) => i.code === 'no_opened_references'));
  const bypass2 = runScript(
    GATE,
    ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--dir', emptyDir, '--manifest', emptyManifest, '--json'],
    { cwd: emptyProject, home: homeWithLib },
  );
  assert.equal(bypass2.status, 1, 'check-quality --dir <empty> must not bypass non-empty ~/.recast/references');
  assert.ok(JSON.parse(bypass2.stdout).coverage.issues.some((i) => i.code === 'missing_library'));

  // Design run with default libraries: checked all 3, 0 opened -> FAIL; opened 1 -> PASS.
  const designManifest = join(work, 'design-manifest.json');
  assert.equal(runScript(TRIAGE, ['manifest', '--out', designManifest, '--json'], { cwd: projectWithLib, home: homeWithLib }).status, 0);
  assert.equal(
    runScript(
      TRIAGE,
      ['record', '--manifest', designManifest, '--check', 'global:INDEX.md', '--check', 'global:global-card.png', '--check', 'project:local-spec.json', '--shortlist', 'global:global-card.png'],
      { cwd: projectWithLib, home: homeWithLib },
    ).status,
    0,
  );
  const noOpened = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', designManifest, '--json'], {
    cwd: projectWithLib,
    home: homeWithLib,
  });
  assert.equal(noOpened.status, 1);
  assert.ok(JSON.parse(noOpened.stdout).failed_criteria.includes('references_opened'));

  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', designManifest, '--open', 'global:global-card.png'], { cwd: projectWithLib, home: homeWithLib }).status,
    0,
  );
  const completeDesign = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', designManifest, '--json'], {
    cwd: projectWithLib,
    home: homeWithLib,
  });
  assert.equal(completeDesign.status, 0, completeDesign.stdout + completeDesign.stderr);
  const completeOut = JSON.parse(completeDesign.stdout);
  assert.equal(completeOut.verdict, 'PASS');
  assert.deepEqual(
    { total: completeOut.coverage.counts.total, checked: completeOut.coverage.counts.checked, skipped: completeOut.coverage.counts.skipped, opened: completeOut.coverage.counts.opened },
    { total: 3, checked: 3, skipped: 0, opened: 1 },
  );

  // Combined default + extra --dir works for check-quality.
  const extraDir = join(work, 'extra-refs');
  mkdirSync(extraDir, { recursive: true });
  writeFileSync(join(extraDir, 'extra.md'), '# Extra\n');
  const combinedManifest = join(work, 'combined-manifest.json');
  assert.equal(runScript(TRIAGE, ['manifest', '--include-defaults', '--dir', extraDir, '--out', combinedManifest], { cwd: emptyProject, home: homeWithLib }).status, 0);
  assert.equal(
    runScript(
      TRIAGE,
      ['record', '--manifest', combinedManifest, '--check', 'global:INDEX.md', '--check', 'global:global-card.png', '--check', 'dir1:extra.md', '--open', 'global:global-card.png'],
      { cwd: emptyProject, home: homeWithLib },
    ).status,
    0,
  );
  const combinedRes = runScript(
    GATE,
    ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--dir', extraDir, '--manifest', combinedManifest, '--json'],
    { cwd: emptyProject, home: homeWithLib },
  );
  assert.equal(combinedRes.status, 0, combinedRes.stdout + combinedRes.stderr);
  assert.equal(JSON.parse(combinedRes.stdout).coverage.counts.total, 3);

  // Custom audit directory (lib60) stays usable with check-coverage --dir even on non-empty home.
  const customAudit = runScript(GATE, ['check-coverage', '--dir', lib60, '--manifest', auditManifest, '--json'], {
    cwd: emptyProject,
    home: homeWithLib,
  });
  assert.equal(customAudit.status, 0, customAudit.stdout + customAudit.stderr);
  assert.equal(JSON.parse(customAudit.stdout).counts.total, 60);

  // Explicit --exhaustive with neither manifest nor default libraries must FAIL.
  const noManCov = runScript(GATE, ['check-coverage', '--exhaustive', '--json'], { cwd: emptyProject, home: emptyHome });
  assert.equal(noManCov.status, 1);
  assert.ok(JSON.parse(noManCov.stdout).issues.some((i) => i.code === 'missing_manifest'));
  const noManQual = runScript(GATE, ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--exhaustive', '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(noManQual.status, 1);
  assert.ok(JSON.parse(noManQual.stdout).failed_criteria.includes('coverage_manifest'));
}

function testManifestRefusesOverwriteAndRejectsNonBooleanExhaustive(ctx) {
  const { work, planPath, emptyProject, emptyHome, lib60, all60, auditManifest } = ctx;

  // manifest --out <existing> must refuse overwrite.
  const planBefore = readFileSync(planPath, 'utf8');
  const overwrite = runScript(TRIAGE, ['manifest', '--dir', lib60, '--out', planPath], { cwd: emptyProject, home: emptyHome });
  assert.equal(overwrite.status, 2);
  assert.match(overwrite.stderr, /already exists/i);
  assert.equal(readFileSync(planPath, 'utf8'), planBefore);

  // Non-boolean exhaustive must be rejected.
  const badExhPath = join(work, 'non-bool-exhaustive.json');
  const base = JSON.parse(readFileSync(auditManifest, 'utf8'));
  base.checked = base.checked.slice(0, 20);
  for (const bad of ['true', 'false', 1, 0, null]) {
    base.exhaustive = bad;
    writeFileSync(badExhPath, JSON.stringify(base, null, 2));
    const covRes = runScript(GATE, ['check-coverage', '--manifest', badExhPath, '--dir', lib60, '--json'], {
      cwd: emptyProject,
      home: emptyHome,
    });
    assert.equal(covRes.status, 1, `non-boolean exhaustive=${JSON.stringify(bad)} must fail check-coverage`);
    assert.ok(JSON.parse(covRes.stdout).issues.some((i) => i.code === 'invalid_manifest'));
    const recRes = runScript(TRIAGE, ['record', '--manifest', badExhPath, '--check', all60[20]], {
      cwd: emptyProject,
      home: emptyHome,
    });
    assert.equal(recRes.status, 2, `non-boolean exhaustive=${JSON.stringify(bad)} must fail record`);
  }
}

async function testParallelRecordConcurrency(ctx) {
  const { work, emptyProject, emptyHome } = ctx;
  const concDir = join(work, 'conc-40');
  const concLib = join(concDir, 'lib');
  mkdirSync(concLib, { recursive: true });
  const ids = [];
  for (let i = 1; i <= 40; i++) {
    const name = `item-${String(i).padStart(2, '0')}.md`;
    writeFileSync(join(concLib, name), `Concurrent fixture item ${i}\n`);
    ids.push(name);
  }
  const concManifest = join(concDir, 'manifest.json');
  assert.equal(
    runScript(TRIAGE, ['manifest', '--dir', concLib, '--out', concManifest], { cwd: emptyProject, home: emptyHome }).status,
    0,
  );

  // Fire 40 parallel `record --check` processes simultaneously!
  const results = await Promise.all(
    ids.map((id) =>
      spawnScriptAsync(TRIAGE, ['record', '--manifest', concManifest, '--check', id], {
        cwd: emptyProject,
        home: emptyHome,
      }),
    ),
  );
  for (const [idx, res] of results.entries()) {
    assert.equal(res.status, 0, `parallel record #${idx + 1} failed (exit ${res.status}): ${res.stderr}`);
  }

  // Manifest must be valid JSON with all 40 checked entries and zero leftover lock/temp files.
  const parsed = JSON.parse(readFileSync(concManifest, 'utf8'));
  assert.equal(parsed.checked.length, 40, `expected all 40 parallel records preserved, got ${parsed.checked.length}`);
  assert.deepEqual(parsed.checked.map((e) => e.id), ids);
  assert.ok(parsed.checked.every((e) => /^[a-f0-9]{12}$/.test(e.sha256_prefix)));

  const dirFiles = readdirSync(concDir);
  assert.equal(dirFiles.some((f) => f.endsWith('.lock') || f.includes('.tmp.')), false, `leftover lock/tmp files: ${dirFiles.join(', ')}`);

  // Validate passes cleanly.
  const checkRes = runScript(GATE, ['check-coverage', '--manifest', concManifest, '--dir', concLib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(checkRes.status, 0, checkRes.stdout + checkRes.stderr);
  assert.equal(JSON.parse(checkRes.stdout).counts.checked, 40);

  // Concurrent `record --partial --reason` must use the same lock when racing with `record --check` calls.
  const raceManifest = join(concDir, 'race-manifest.json');
  assert.equal(
    runScript(TRIAGE, ['manifest', '--dir', concLib, '--out', raceManifest], { cwd: emptyProject, home: emptyHome }).status,
    0,
  );
  const raceCalls = [
    ...ids.slice(0, 10).map((id) =>
      spawnScriptAsync(TRIAGE, ['record', '--manifest', raceManifest, '--check', id], { cwd: emptyProject, home: emptyHome }),
    ),
    spawnScriptAsync(
      TRIAGE,
      ['record', '--manifest', raceManifest, '--partial', '--reason', 'Concurrent record opt-out', '--json'],
      { cwd: emptyProject, home: emptyHome },
    ),
  ];
  const raceResults = await Promise.all(raceCalls);
  for (const [idx, r] of raceResults.entries()) {
    assert.equal(r.status, 0, `concurrent record/partial #${idx} failed (exit ${r.status}): ${r.stderr} ${r.stdout}`);
  }
  const raced = JSON.parse(readFileSync(raceManifest, 'utf8'));
  assert.equal(raced.checked.length, 10);
  assert.equal(raced.exhaustive, false);
  assert.equal(raced.partial_reason, 'Concurrent record opt-out');
  assert.equal(readdirSync(concDir).some((f) => f.endsWith('.lock') || f.includes('.tmp.')), false);
}

function testSymlinkedLibraryItemsCyclesBrokenAndWriteProtection(ctx) {
  const { work, emptyProject, emptyHome } = ctx;
  const symCaseDir = join(work, 'sym-lib-case');
  const lib = join(symCaseDir, 'lib');
  const extFiles = join(symCaseDir, 'ext-files');
  const extSub = join(symCaseDir, 'ext-sub');
  mkdirSync(lib, { recursive: true });
  mkdirSync(extFiles, { recursive: true });
  mkdirSync(extSub, { recursive: true });

  // a.md (regular), b.md (file symlink), linked-sub (dir symlink containing c.md) -> item_count = 3.
  writeFileSync(join(lib, 'a.md'), 'alpha\n');
  writeFileSync(join(extFiles, 'real-b.md'), 'beta\n');
  writeFileSync(join(extSub, 'c.md'), 'gamma\n');
  symlinkSync(join(extFiles, 'real-b.md'), join(lib, 'b.md'));
  symlinkSync(extSub, join(lib, 'linked-sub'), process.platform === 'win32' ? 'junction' : 'dir');

  // Symlink cycle back to library root must NOT hang.
  symlinkSync(lib, join(lib, 'loop'), process.platform === 'win32' ? 'junction' : 'dir');

  // Writing a manifest into a directory reachable through a symlink must be rejected!
  const writeIntoLinkedTarget = runScript(TRIAGE, ['manifest', '--dir', lib, '--out', join(extSub, 'sneaky.json')], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(writeIntoLinkedTarget.status, 2, 'manifest write into symlink-reachable target dir must be rejected');
  assert.equal(existsSync(join(extSub, 'sneaky.json')), false);

  const writeViaSymlinkPath = runScript(TRIAGE, ['manifest', '--dir', lib, '--out', join(lib, 'linked-sub', 'sneaky2.json')], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(writeViaSymlinkPath.status, 2, 'manifest write via dir symlink must be rejected');

  // Valid manifest outside library must count all 3 items (a.md, b.md, linked-sub/c.md) without hanging on loop.
  const symManifest = join(symCaseDir, 'sym-manifest.json');
  const genSym = runScript(TRIAGE, ['manifest', '--dir', lib, '--out', symManifest, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(genSym.status, 0, `symlink library manifest failed: ${genSym.stderr}`);
  const genSummary = JSON.parse(genSym.stdout);
  assert.equal(genSummary.libraries[0].item_count, 3, 'a.md + symlink b.md + dir symlink c.md must have item_count 3');
  const symData = JSON.parse(readFileSync(symManifest, 'utf8'));
  assert.deepEqual(symData.items.map((i) => i.id), ['a.md', 'b.md', 'linked-sub/c.md']);

  // Record all 3 items: exhaustive check-coverage must FAIL while symlink cycle `loop` exists.
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', symManifest, '--check', 'a.md', '--check', 'b.md', '--check', 'linked-sub/c.md'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );
  const cycleFail = runScript(GATE, ['check-coverage', '--manifest', symManifest, '--dir', lib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(cycleFail.status, 1, 'symlink cycle must fail an exhaustive audit');
  const cycleFailOut = JSON.parse(cycleFail.stdout);
  assert.ok(cycleFailOut.issues.some((i) => i.code === 'symlink_cycles' && i.items.includes('loop')));

  // Explicit --partial --reason allows passing with a cycle warning.
  const cyclePartial = runScript(
    GATE,
    ['check-coverage', '--manifest', symManifest, '--dir', lib, '--partial', '--reason', 'Sampled non-cyclic items', '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(cyclePartial.status, 0, `partial check with cycle should pass with warning: ${cyclePartial.stdout} ${cyclePartial.stderr}`);
  assert.ok(JSON.parse(cyclePartial.stdout).warnings.some((w) => /symlink cycle/i.test(w)));

  // Removing the symlink cycle makes the exhaustive audit PASS.
  unlinkSync(join(lib, 'loop'));
  assert.equal(
    runScript(GATE, ['check-coverage', '--manifest', symManifest, '--dir', lib, '--json'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );

  // Copying manifest into symlink-reachable extSub and validating must FAIL (manifest_inside_library).
  const sneakyCopy = join(extSub, 'copied-manifest.json');
  copyFileSync(symManifest, sneakyCopy);
  const sneakyCheck = runScript(GATE, ['check-coverage', '--manifest', sneakyCopy, '--dir', lib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(sneakyCheck.status, 1);
  assert.ok(JSON.parse(sneakyCheck.stdout).issues.some((i) => i.code === 'manifest_inside_library'));
  unlinkSync(sneakyCopy);

  // Broken symlink must be reported, fail, AND count toward total and skipped (3 resolved + 1 broken = 4 total).
  symlinkSync(join(symCaseDir, 'does-not-exist.md'), join(lib, 'broken.md'));
  const brokenGen = runScript(TRIAGE, ['manifest', '--dir', lib, '--out', join(symCaseDir, 'broken-m.json')], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(brokenGen.status, 2, 'broken symlink must fail manifest generation');
  assert.match(brokenGen.stderr, /broken symlink/i);
  const brokenCheck = runScript(GATE, ['check-coverage', '--manifest', symManifest, '--dir', lib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(brokenCheck.status, 1, 'broken symlink must fail check-coverage');
  const brokenOut = JSON.parse(brokenCheck.stdout);
  assert.ok(brokenOut.issues.some((i) => i.code === 'broken_symlinks'));
  assert.equal(brokenOut.libraries[0].item_count, 4, 'broken symlink must count toward library item_count');
  assert.deepEqual(
    { total: brokenOut.counts.total, checked: brokenOut.counts.checked, skipped: brokenOut.counts.skipped },
    { total: 4, checked: 3, skipped: 1 },
    'unresolvable symlink must count toward total and skipped',
  );
  const brokenNoManifest = runScript(GATE, ['check-coverage', '--dir', lib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(brokenNoManifest.status, 1);
  const brokenNoManOut = JSON.parse(brokenNoManifest.stdout);
  assert.ok(brokenNoManOut.issues.some((i) => i.code === 'broken_symlinks'));
  assert.deepEqual(
    { total: brokenNoManOut.counts.total, checked: brokenNoManOut.counts.checked, skipped: brokenNoManOut.counts.skipped },
    { total: 4, checked: 0, skipped: 4 },
  );
  unlinkSync(join(lib, 'broken.md'));
}

function testSelfReportHardeningHashesAndSkipReasons(ctx) {
  const { work, emptyProject, emptyHome } = ctx;
  const hardDir = join(work, 'hardening');
  const hardLib = join(hardDir, 'lib');
  mkdirSync(hardLib, { recursive: true });
  writeFileSync(join(hardLib, 'one.md'), 'original-one\n');
  writeFileSync(join(hardLib, 'two.md'), 'original-two\n');
  writeFileSync(join(hardLib, 'three.md'), 'original-three\n');

  const hardManifest = join(hardDir, 'manifest.json');
  assert.equal(
    runScript(TRIAGE, ['manifest', '--dir', hardLib, '--out', hardManifest, '--partial', '--reason', 'Testing skip and hash checks'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );

  // --skip without --reason must fail (exit 2).
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', hardManifest, '--skip', 'two.md'], { cwd: emptyProject, home: emptyHome }).status,
    2,
    '--skip without --reason must exit 2',
  );
  // --skip with blank --reason must fail (exit 2).
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', hardManifest, '--skip', 'two.md', '--reason', '   '], { cwd: emptyProject, home: emptyHome }).status,
    2,
    '--skip with blank --reason must exit 2',
  );
  // --skip-file without --reason (and without inline tab reason) must fail (exit 2).
  const skipFileNoReason = join(hardDir, 'skip-no-reason.txt');
  writeFileSync(skipFileNoReason, 'two.md\n');
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', hardManifest, '--skip-file', skipFileNoReason], { cwd: emptyProject, home: emptyHome }).status,
    2,
    '--skip-file without reason must exit 2',
  );

  // --skip-file with inline tab-separated reason and --check / --open succeed and store hashes + reason.
  const skipFileWithReason = join(hardDir, 'skip-with-reason.txt');
  writeFileSync(skipFileWithReason, 'two.md\tOut of scope for mobile\n');
  assert.equal(
    runScript(
      TRIAGE,
      ['record', '--manifest', hardManifest, '--check', 'one.md', '--open', 'one.md', '--skip-file', skipFileWithReason, '--skip', 'three.md', '--reason', 'Duplicate variant'],
      { cwd: emptyProject, home: emptyHome },
    ).status,
    0,
  );

  const saved = JSON.parse(readFileSync(hardManifest, 'utf8'));
  const expectedOneShort = createHash('sha256').update('original-one\n').digest('hex').slice(0, 12);
  assert.equal(saved.checked[0].id, 'one.md');
  assert.equal(saved.checked[0].sha256_prefix, expectedOneShort);
  assert.equal(saved.opened[0].sha256_prefix, expectedOneShort);
  assert.equal(saved.skipped.find((s) => s.id === 'two.md').reason, 'Out of scope for mobile');
  assert.equal(saved.skipped.find((s) => s.id === 'three.md').reason, 'Duplicate variant');

  // Manifest created as partial STILL requires --partial --reason on check-coverage (partial is not sticky).
  const hardNoFlag = runScript(GATE, ['check-coverage', '--manifest', hardManifest, '--dir', hardLib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(hardNoFlag.status, 1, 'manifest created as partial must still fail check-coverage without --partial --reason');
  assert.ok(JSON.parse(hardNoFlag.stdout).issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  // Clean partial manifest passes check-coverage when --partial --reason is explicitly passed.
  assert.equal(
    runScript(
      GATE,
      ['check-coverage', '--manifest', hardManifest, '--dir', hardLib, '--partial', '--reason', 'Testing skip and hash checks', '--json'],
      { cwd: emptyProject, home: emptyHome },
    ).status,
    0,
  );

  // Tamper 1: validator rejects bare-string or hashless checked/opened entries.
  const missingHashPath = join(hardDir, 'missing-hash.json');
  const mh = JSON.parse(readFileSync(hardManifest, 'utf8'));
  mh.checked = [{ id: 'one.md' }];
  writeFileSync(missingHashPath, JSON.stringify(mh));
  const mhRes = runScript(
    GATE,
    ['check-coverage', '--manifest', missingHashPath, '--dir', hardLib, '--partial', '--reason', 'Check tamper 1', '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(mhRes.status, 1);
  assert.ok(JSON.parse(mhRes.stdout).issues.some((i) => i.code === 'missing_record_hash'));

  // Tamper 2: validator rejects skipped entry without reason (or blank reason).
  const missingSkipReasonPath = join(hardDir, 'missing-skip-reason.json');
  const msr = JSON.parse(readFileSync(hardManifest, 'utf8'));
  msr.skipped = [{ id: 'two.md', reason: '  ' }];
  writeFileSync(missingSkipReasonPath, JSON.stringify(msr));
  const msrRes = runScript(
    GATE,
    ['check-coverage', '--manifest', missingSkipReasonPath, '--dir', hardLib, '--partial', '--reason', 'Check tamper 2', '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(msrRes.status, 1);
  assert.ok(JSON.parse(msrRes.stdout).issues.some((i) => i.code === 'missing_skip_reason'));

  // Tamper 3: item changes on disk AFTER check, AND someone edits manifest.items hash+bytes to match new content -> STILL FAILS (stale_recorded_hash)!
  const newContent = 'modified-after-check\n';
  writeFileSync(join(hardLib, 'one.md'), newContent);
  const editedInvPath = join(hardDir, 'edited-inventory.json');
  const editedInv = JSON.parse(readFileSync(hardManifest, 'utf8'));
  const oneInv = editedInv.items.find((i) => i.id === 'one.md');
  oneInv.sha256 = createHash('sha256').update(newContent).digest('hex');
  oneInv.bytes = Buffer.byteLength(newContent);
  writeFileSync(editedInvPath, JSON.stringify(editedInv, null, 2));
  const staleRes = runScript(
    GATE,
    ['check-coverage', '--manifest', editedInvPath, '--dir', hardLib, '--partial', '--reason', 'Check tamper 3', '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(staleRes.status, 1, 'edited inventory hash must NOT hide stale recorded check/open hash');
  const staleOut = JSON.parse(staleRes.stdout);
  assert.ok(staleOut.issues.some((i) => i.code === 'stale_recorded_hash'));
}

function testIntegrityTamperingSymlinkClisAndJevDryRun(ctx) {
  const { work, emptyProject, emptyHome, lib60, auditManifest } = ctx;

  // Integrity & tampering checks (omitted, added, removed, changed, unknown, duplicate, conflicting).
  const tamperLib = join(work, 'tamper-lib');
  mkdirSync(tamperLib, { recursive: true });
  writeFileSync(join(tamperLib, 'a.md'), 'alpha');
  writeFileSync(join(tamperLib, 'b.json'), '{"b":1}');
  writeFileSync(join(tamperLib, 'c.png'), TINY_PNG);

  const baseManifest = join(work, 'tamper-base.json');
  assert.equal(runScript(TRIAGE, ['manifest', '--dir', tamperLib, '--out', baseManifest], { cwd: emptyProject, home: emptyHome }).status, 0);
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', baseManifest, '--check', 'a.md', '--check', 'b.json', '--check', 'c.png', '--open', 'c.png'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );
  const cleanRaw = readFileSync(baseManifest, 'utf8');

  // Unknown item via CLI record must fail with exit 2.
  assert.equal(runScript(TRIAGE, ['record', '--manifest', baseManifest, '--check', 'nonexistent.md'], { cwd: emptyProject, home: emptyHome }).status, 2);

  // Omitted item -> FAIL.
  const omittedPath = join(work, 'omitted.json');
  const omitted = JSON.parse(cleanRaw);
  omitted.items = omitted.items.filter((i) => i.id !== 'b.json');
  omitted.checked = omitted.checked.filter((e) => e.id !== 'b.json');
  writeFileSync(omittedPath, JSON.stringify(omitted));
  assert.ok(JSON.parse(runScript(GATE, ['check-coverage', '--manifest', omittedPath, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).stdout).issues.some((i) => i.code === 'omitted_items'));

  // Duplicate entry in checked -> FAIL.
  const dupPath = join(work, 'dup.json');
  const dup = JSON.parse(cleanRaw);
  dup.checked = [dup.checked[0], dup.checked[0], dup.checked[0]];
  writeFileSync(dupPath, JSON.stringify(dup));
  assert.ok(JSON.parse(runScript(GATE, ['check-coverage', '--manifest', dupPath, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).stdout).issues.some((i) => i.code === 'duplicate_entries'));

  // Unknown entry in opened -> FAIL.
  const unkPath = join(work, 'unknown.json');
  const unk = JSON.parse(cleanRaw);
  unk.opened = [{ id: 'ghost.png', sha256_prefix: '0123456789ab' }];
  writeFileSync(unkPath, JSON.stringify(unk));
  assert.ok(JSON.parse(runScript(GATE, ['check-coverage', '--manifest', unkPath, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).stdout).issues.some((i) => i.code === 'unknown_entries'));

  // Conflicting entry (same ID in checked and skipped) -> FAIL.
  const conflictPath = join(work, 'conflict.json');
  const conflict = JSON.parse(cleanRaw);
  conflict.skipped = [{ id: 'a.md', reason: 'conflicting skip' }];
  writeFileSync(conflictPath, JSON.stringify(conflict));
  assert.ok(JSON.parse(runScript(GATE, ['check-coverage', '--manifest', conflictPath, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).stdout).issues.some((i) => i.code === 'conflicting_entries'));

  // Changed item on disk -> FAIL.
  writeFileSync(join(tamperLib, 'a.md'), 'alpha-modified');
  assert.ok(JSON.parse(runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).stdout).issues.some((i) => i.code === 'changed_items'));
  writeFileSync(join(tamperLib, 'a.md'), 'alpha');

  // Added item on disk -> FAIL.
  writeFileSync(join(tamperLib, 'd-new.md'), 'new item');
  assert.ok(JSON.parse(runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).stdout).issues.some((i) => i.code === 'omitted_items'));
  unlinkSync(join(tamperLib, 'd-new.md'));

  // Removed item on disk -> FAIL.
  unlinkSync(join(tamperLib, 'b.json'));
  assert.ok(JSON.parse(runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).stdout).issues.some((i) => i.code === 'removed_items'));
  writeFileSync(join(tamperLib, 'b.json'), '{"b":1}');

  // Restored -> PASS.
  assert.equal(runScript(GATE, ['check-coverage', '--manifest', baseManifest, '--dir', tamperLib, '--json'], { cwd: emptyProject, home: emptyHome }).status, 0);

  // Symlinked CLI entrypoints work cleanly.
  const symDir = join(work, 'symlinks');
  mkdirSync(symDir, { recursive: true });
  const symTriage = join(symDir, 'triage-link.mjs');
  const symGate = join(symDir, 'gate-link.mjs');
  symlinkSync(TRIAGE, symTriage);
  symlinkSync(GATE, symGate);
  const symHelp = runScript(symTriage, ['--help'], { cwd: emptyProject, home: emptyHome });
  assert.equal(symHelp.status, 0);
  assert.match(symHelp.stdout, /ref-triage\.mjs/);
  const symAudit = runScript(symGate, ['check-coverage', '--manifest', auditManifest, '--dir', lib60, '--json'], { cwd: emptyProject, home: emptyHome });
  assert.equal(symAudit.status, 0);
  assert.equal(JSON.parse(symAudit.stdout).verdict, 'PASS');

  // Existing Jev dry-run guarantee preserved on mixed library (only PNG/JPEG counted, nothing written).
  const qPath = join(work, 'jev-q.json');
  const scoresPath = join(work, 'jev-scores.jsonl');
  writeFileSync(qPath, JSON.stringify({ fit: { type: 'noul', instructions: 'Is the main task clear?' } }));
  const dry = runScript(TRIAGE, ['--dir', lib60, '--questions', qPath, '--out', scoresPath], { cwd: emptyProject, home: emptyHome });
  assert.equal(dry.status, 0, `Jev dry-run failed: ${dry.stderr}`);
  assert.match(dry.stdout, /^20 unscored images/);
  assert.match(dry.stdout, /No files sent or written\./);
  assert.equal(existsSync(scoresPath), false);
}

function testPartialModeNotStickyAcrossCheckers(ctx) {
  const { work, planPath, evidencePath, emptyProject, emptyHome } = ctx;
  const nsDir = join(work, 'non-sticky-partial');
  const lib = join(nsDir, 'lib');
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'a.md'), 'alpha\n');
  writeFileSync(join(lib, 'b.md'), 'beta\n');

  // 1) Manifest created as partial (`manifest --partial --reason ...`):
  const createdPartial = join(nsDir, 'created-partial.json');
  assert.equal(
    runScript(TRIAGE, ['manifest', '--dir', lib, '--out', createdPartial, '--partial', '--reason', 'Initial sample'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', createdPartial, '--check', 'a.md', '--open', 'a.md'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );

  // Without --partial --reason, BOTH check-coverage and check-quality must FAIL.
  const covCreatedNoFlag = runScript(GATE, ['check-coverage', '--manifest', createdPartial, '--dir', lib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(covCreatedNoFlag.status, 1, 'created-partial manifest must fail check-coverage without --partial --reason');
  assert.ok(JSON.parse(covCreatedNoFlag.stdout).issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  const qualCreatedNoFlag = runScript(
    GATE,
    ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', createdPartial, '--dir', lib, '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(qualCreatedNoFlag.status, 1, 'created-partial manifest must fail check-quality without --partial --reason');
  assert.ok(JSON.parse(qualCreatedNoFlag.stdout).coverage.issues.some((i) => i.code === 'incomplete_exhaustive_audit'));

  // With --partial --reason, BOTH check-coverage and check-quality PASS and do not overwrite manifest's stored reason.
  const createdRawBefore = readFileSync(createdPartial, 'utf8');
  const covCreatedFlag = runScript(
    GATE,
    ['check-coverage', '--manifest', createdPartial, '--dir', lib, '--partial', '--reason', 'User approved 1/2 sample', '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(covCreatedFlag.status, 0, covCreatedFlag.stdout + covCreatedFlag.stderr);
  assert.equal(JSON.parse(covCreatedFlag.stdout).partial_reason, 'User approved 1/2 sample');
  assert.equal(readFileSync(createdPartial, 'utf8'), createdRawBefore);

  const qualCreatedFlag = runScript(
    GATE,
    [
      'check-quality', '--plan', planPath, '--evidence', evidencePath,
      '--manifest', createdPartial, '--dir', lib,
      '--partial', '--reason', 'User approved 1/2 sample', '--json',
    ],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(qualCreatedFlag.status, 0, qualCreatedFlag.stdout + qualCreatedFlag.stderr);
  assert.equal(JSON.parse(qualCreatedFlag.stdout).coverage.partial_reason, 'User approved 1/2 sample');
  assert.equal(readFileSync(createdPartial, 'utf8'), createdRawBefore);

  // 2) Manifest marked partial earlier via `record --partial --reason ...`:
  const markedPartial = join(nsDir, 'marked-partial.json');
  assert.equal(
    runScript(TRIAGE, ['manifest', '--dir', lib, '--out', markedPartial], { cwd: emptyProject, home: emptyHome }).status,
    0,
  );
  assert.equal(
    runScript(
      TRIAGE,
      ['record', '--manifest', markedPartial, '--check', 'a.md', '--open', 'a.md', '--partial', '--reason', 'Marked partial earlier'],
      { cwd: emptyProject, home: emptyHome },
    ).status,
    0,
  );
  assert.equal(
    runScript(GATE, ['check-coverage', '--manifest', markedPartial, '--dir', lib, '--json'], { cwd: emptyProject, home: emptyHome }).status,
    1,
    'manifest marked partial earlier must fail check-coverage without --partial --reason',
  );
  assert.equal(
    runScript(
      GATE,
      ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', markedPartial, '--dir', lib, '--json'],
      { cwd: emptyProject, home: emptyHome },
    ).status,
    1,
    'manifest marked partial earlier must fail check-quality without --partial --reason',
  );
  assert.equal(
    runScript(
      GATE,
      [
        'check-quality', '--plan', planPath, '--evidence', evidencePath,
        '--manifest', markedPartial, '--dir', lib,
        '--partial', '--reason', 'Explicit per-run sample', '--json',
      ],
      { cwd: emptyProject, home: emptyHome },
    ).status,
    0,
  );
}

async function testLockRecoveryPidHostAndCorruptLocks(ctx) {
  const { work } = ctx;
  const lockDir = join(work, 'lock-recovery');
  mkdirSync(lockDir, { recursive: true });
  const manifestPath = join(lockDir, 'manifest.json');
  const lockPath = `${manifestPath}.lock`;
  const hostA = 'synthetic-host-alpha';
  const hostB = 'synthetic-host-beta';

  // 1) Lock payload writes PID and host while held.
  let observedPayload = null;
  withManifestLock(manifestPath, () => {
    observedPayload = JSON.parse(readFileSync(lockPath, 'utf8'));
  }, { host: hostA });
  assert.equal(observedPayload.pid, process.pid);
  assert.equal(observedPayload.host, hostA);
  assert.equal(typeof observedPayload.token, 'string');
  assert.equal(existsSync(lockPath), false, 'lock must be removed after release');

  // 2) Live same-host holder must NOT be taken over even when the lock is much older than staleMs.
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  assert.ok(Number.isInteger(holder.pid) && holder.pid > 0);
  try {
    const livePayload = JSON.stringify({
      token: 'live-holder-token',
      pid: holder.pid,
      host: hostA,
      at: Date.now() - 120_000,
    }) + '\n';
    writeFileSync(lockPath, livePayload, { mode: 0o600 });
    const oldTime = new Date(Date.now() - 120_000);
    utimesSync(lockPath, oldTime, oldTime);

    assert.throws(
      () => withManifestLock(manifestPath, () => {}, { timeoutMs: 80, staleMs: 50, host: hostA }),
      CoverageError,
      'live same-host holder must not be taken over even if lock is older than staleMs',
    );
    assert.equal(readFileSync(lockPath, 'utf8'), livePayload, 'live holder lock must stay untouched');

    // 3) Kill holder -> dead same-host holder IS recovered immediately even with a fresh lock (< staleMs).
    const exited = new Promise((resolveExit) => holder.once('exit', resolveExit));
    holder.kill('SIGKILL');
    await exited;

    const freshTime = new Date();
    utimesSync(lockPath, freshTime, freshTime);
    let ranDeadRecovery = false;
    withManifestLock(manifestPath, () => {
      ranDeadRecovery = true;
      const current = JSON.parse(readFileSync(lockPath, 'utf8'));
      assert.equal(current.pid, process.pid);
      assert.equal(current.host, hostA);
    }, { timeoutMs: 500, staleMs: 60_000, host: hostA });
    assert.equal(ranDeadRecovery, true, 'dead same-host holder lock must be recovered');
    assert.equal(existsSync(lockPath), false);
  } finally {
    if (holder.exitCode === null && holder.signalCode === null) holder.kill('SIGKILL');
  }

  // 4) Different host: fresh lock is NOT taken over; aged lock (> staleMs) IS recovered.
  const otherHostPayload = JSON.stringify({
    token: 'other-host-token',
    pid: 999_999,
    host: hostB,
    at: Date.now(),
  }) + '\n';
  writeFileSync(lockPath, otherHostPayload, { mode: 0o600 });
  assert.throws(
    () => withManifestLock(manifestPath, () => {}, { timeoutMs: 80, staleMs: 60_000, host: hostA }),
    CoverageError,
    'fresh lock from another host must not be taken over',
  );
  const oldOtherTime = new Date(Date.now() - 120_000);
  utimesSync(lockPath, oldOtherTime, oldOtherTime);
  let ranOtherHostRecovery = false;
  withManifestLock(manifestPath, () => {
    ranOtherHostRecovery = true;
  }, { timeoutMs: 500, staleMs: 30_000, host: hostA });
  assert.equal(ranOtherHostRecovery, true, 'aged lock from another host must be recovered');
  assert.equal(existsSync(lockPath), false);

  // 5) Freshly created empty lock must NOT be recovered before its writer has a chance to write it.
  writeFileSync(lockPath, '', { mode: 0o600 });
  assert.throws(
    () => withManifestLock(manifestPath, () => {}, { timeoutMs: 80, staleMs: 30_000, corruptGraceMs: 2_000, host: hostA }),
    CoverageError,
    'freshly created empty lock must not be prematurely stolen',
  );
  assert.equal(existsSync(lockPath), true, 'fresh empty lock must remain intact within grace window');

  // 6) Aged empty lock (left behind after a crash) IS recovered.
  const crashedTime = new Date(Date.now() - 5_000);
  utimesSync(lockPath, crashedTime, crashedTime);
  let ranEmptyRecovery = false;
  withManifestLock(manifestPath, () => {
    ranEmptyRecovery = true;
  }, { timeoutMs: 500, staleMs: 30_000, corruptGraceMs: 2_000, host: hostA });
  assert.equal(ranEmptyRecovery, true, 'aged empty lock must be recovered');
  assert.equal(existsSync(lockPath), false);

  // 7) Fresh half-written lock is not prematurely stolen; aged half-written lock IS recovered.
  writeFileSync(lockPath, '{"token":"half-written","pid":', { mode: 0o600 });
  assert.throws(
    () => withManifestLock(manifestPath, () => {}, { timeoutMs: 80, staleMs: 30_000, corruptGraceMs: 2_000, host: hostA }),
    CoverageError,
    'freshly created half-written lock must not be prematurely stolen',
  );
  utimesSync(lockPath, crashedTime, crashedTime);
  let ranHalfRecovery = false;
  withManifestLock(manifestPath, () => {
    ranHalfRecovery = true;
  }, { timeoutMs: 500, staleMs: 30_000, corruptGraceMs: 2_000, host: hostA });
  assert.equal(ranHalfRecovery, true, 'aged half-written lock must be recovered');
  assert.equal(existsSync(lockPath), false);
}

function testDepthExceededFailsExhaustiveAudit(ctx) {
  const { work, planPath, evidencePath, emptyProject, emptyHome } = ctx;
  const deepCaseDir = join(work, 'deep-35');
  const deepLib = join(deepCaseDir, 'lib');
  mkdirSync(deepLib, { recursive: true });
  writeFileSync(join(deepLib, 'shallow.md'), '# Shallow reference\n');

  // Build 35 nested subdirectories with a file 35 levels deep.
  let cursor = deepLib;
  for (let i = 1; i <= 35; i++) {
    cursor = join(cursor, `d${String(i).padStart(2, '0')}`);
  }
  mkdirSync(cursor, { recursive: true });
  writeFileSync(join(cursor, 'deep-ref.md'), '# Deep reference 35 levels down\n');

  // scanLibraryFiles reports depthExceeded separately from symlinkCycles.
  const scanned = scanLibraryFiles(deepLib);
  assert.equal(scanned.symlinkCycles.length, 0, 'deep directory must not be misclassified as symlinkCycles');
  assert.equal(scanned.depthExceeded.length, 1, 'deep directory beyond 32 levels must be reported in depthExceeded');
  assert.match(scanned.depthExceeded[0], /^d01\/d02\/.*\/d33$/);

  // Generate manifest (sees shallow.md) and record shallow.md checked & opened.
  const deepManifest = join(deepCaseDir, 'deep-manifest.json');
  assert.equal(
    runScript(TRIAGE, ['manifest', '--dir', deepLib, '--out', deepManifest, '--json'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );
  assert.equal(
    runScript(TRIAGE, ['record', '--manifest', deepManifest, '--check', 'shallow.md', '--open', 'shallow.md'], {
      cwd: emptyProject,
      home: emptyHome,
    }).status,
    0,
  );

  // Exhaustive check-coverage must FAIL with depth_exceeded even though shallow.md is checked.
  const covFail = runScript(GATE, ['check-coverage', '--manifest', deepManifest, '--dir', deepLib, '--json'], {
    cwd: emptyProject,
    home: emptyHome,
  });
  assert.equal(covFail.status, 1, 'file 35 levels deep must fail exhaustive check-coverage');
  const covFailOut = JSON.parse(covFail.stdout);
  assert.ok(covFailOut.issues.some((i) => i.code === 'depth_exceeded'), `expected depth_exceeded issue, got: ${covFail.stdout}`);

  // Exhaustive check-quality must also FAIL with depth_exceeded.
  const qualFail = runScript(
    GATE,
    ['check-quality', '--plan', planPath, '--evidence', evidencePath, '--manifest', deepManifest, '--dir', deepLib, '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(qualFail.status, 1, 'file 35 levels deep must fail exhaustive check-quality');
  const qualFailOut = JSON.parse(qualFail.stdout);
  assert.equal(qualFailOut.verdict, 'FAIL');
  assert.ok(qualFailOut.coverage.issues.some((i) => i.code === 'depth_exceeded'));

  // Explicit --partial --reason warns about depth_exceeded and passes.
  const covPartial = runScript(
    GATE,
    ['check-coverage', '--manifest', deepManifest, '--dir', deepLib, '--partial', '--reason', 'Shallow sample only', '--json'],
    { cwd: emptyProject, home: emptyHome },
  );
  assert.equal(covPartial.status, 0, covPartial.stdout + covPartial.stderr);
  assert.ok(JSON.parse(covPartial.stdout).warnings.some((w) => /maximum scan depth/i.test(w)));

  // Default library (.recast/references) containing ONLY a 35-level-deep file must NOT be silently ignored.
  const deepOnlyProj = join(deepCaseDir, 'deep-only-proj');
  let onlyCursor = join(deepOnlyProj, '.recast', 'references');
  for (let i = 1; i <= 35; i++) {
    onlyCursor = join(onlyCursor, `l${String(i).padStart(2, '0')}`);
  }
  mkdirSync(onlyCursor, { recursive: true });
  writeFileSync(join(onlyCursor, 'hidden-deep.md'), '# Hidden 35 levels deep\n');
  const deepOnlyCov = runScript(GATE, ['check-coverage', '--json'], {
    cwd: deepOnlyProj,
    home: emptyHome,
  });
  assert.equal(deepOnlyCov.status, 1, 'default library with only a 35-level-deep file must fail exhaustive check-coverage');
  assert.ok(JSON.parse(deepOnlyCov.stdout).issues.some((i) => i.code === 'depth_exceeded'));
}

export async function runCoverageManifestTests() {
  const work = mkdtempSync(join(tmpdir(), 'recast-coverage-'));
  try {
    const emptyHome = join(work, 'empty-home');
    const emptyProject = join(work, 'empty-project');
    mkdirSync(emptyHome, { recursive: true });
    mkdirSync(emptyProject, { recursive: true });
    const { planPath, evidencePath } = makePlanAndEvidence(work);
    const lib60 = join(work, 'lib-60');
    const all60 = populateSixtyItemLibrary(lib60);
    const auditManifest = join(work, 'audit-60.json');
    const ctx = { work, emptyHome, emptyProject, planPath, evidencePath, lib60, all60, auditManifest };

    testEmptyLibrariesPreserveBehavior(ctx);
    testExhaustiveDefaultAndPartialOptOut(ctx);
    testPartialModeNotStickyAcrossCheckers(ctx);
    testDefaultLibrariesDiscoveryAndNoBypass(ctx);
    testManifestRefusesOverwriteAndRejectsNonBooleanExhaustive(ctx);
    await testParallelRecordConcurrency(ctx);
    await testLockRecoveryPidHostAndCorruptLocks(ctx);
    testSymlinkedLibraryItemsCyclesBrokenAndWriteProtection(ctx);
    testDepthExceededFailsExhaustiveAudit(ctx);
    testSelfReportHardeningHashesAndSkipReasons(ctx);
    testIntegrityTamperingSymlinkClisAndJevDryRun(ctx);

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
