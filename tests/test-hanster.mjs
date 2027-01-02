#!/usr/bin/env node
// Behavioral tests for the Hanster Suite: check-suite, private-data scan, headless batch runner, and 4-agent installer.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanPrivateData } from './private-data.mjs';
import { checkSuite, findDuplicateJsonKeys } from './check-suite.mjs';
import { planBatch, planSummary, runBatch } from '../scripts/headless-batch.mjs';
import { proveInstallIsolation } from './lib/install-regression.mjs';
import { createInstallRunner } from './lib/install-test-runner.mjs';
import { runSuiteContractTests } from './lib/suite-contract-tests.mjs';
import { scanPrivacy } from '../skills/recast/scripts/privacy-gate.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const TEST_HOME = mkdtempSync(join(tmpdir(), 'hanster-test-home-'));
process.on('exit', () => rmSync(TEST_HOME, { recursive: true, force: true }));
// Keep suite fixtures independent of per-machine privacy rules and CI secrets.
for (const key of ['HANSTER_PRIVATE_DATA', 'HANSTER_PRIVATE_DATA_2', 'HANSTER_PRIVATE_DATA_3', 'HANSTER_PRIVATE_DATA_4']) {
  delete process.env[key];
}
process.env.XDG_CONFIG_HOME = join(TEST_HOME, 'config');
const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  }
}

console.log('Running Hanster Suite tests...');

await test('check-suite invariants pass on repository', () => {
  const res = checkSuite(REPO_ROOT);
  assert.equal(res.ok, true, `Errors:\n${res.errors.join('\n')}`);
  assert.deepEqual(res.shipped, [
    'ask-hanster', 'blueprint', 'canvas', 'checkup', 'compass', 'dojo', 'emblem', 'evolve', 'forge',
    'launch', 'prove', 'recast', 'repro', 'setup-hanster',
    'verdict', 'xray',
  ]);
});

await test('private data scan covers tracked names, binary content and nested snapshots without disclosing matches', () => {
  const root = mkdtempSync(join(tmpdir(), 'hanster-scan-'));
  const env = { XDG_CONFIG_HOME: root, HANSTER_PRIVATE_DATA: '' };
  const scan = () => scanPrivateData(root, env);
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const account = 'synthetic-42';
    const paths = ['/Users/', '/home/', 'C:\\Users\\'].map(prefix => prefix + account);
    writeFileSync(join(root, 'README.md'), ['/Users/alice', '/home/dev', '/home/workspace', '/Users/Shared',
      'C:\\Users\\Public', '/home/<name>', ...paths].join('\n'));
    const snapshot = join(root, 'snapshot');
    mkdirSync(snapshot);
    writeFileSync(join(snapshot, 'file'), paths[0]);
    assert.deepEqual(scan(), []);
    assert.deepEqual(scanPrivateData(snapshot, env), ['file:1: home path']);
    execFileSync('git', ['add', 'README.md'], { cwd: root });
    assert.deepEqual(scan(), [7, 8, 9].map(n => `README.md:${n}: home path`));

    const term = 'fixture+[42]';
    const bytes = Buffer.from([0, 255, 1, 128]);
    const hash = createHash('sha256').update(bytes).digest('hex');
    mkdirSync(join(root, 'hanster'));
    const file = join(root, 'hanster/private-data.json');
    writeFileSync(file, JSON.stringify({ terms: [term], sha256: [hash] }));
    env.HANSTER_PRIVATE_DATA = JSON.stringify({ terms: ['mock-label'], sha256: [] });
    mkdirSync(join(root, 'tests'));
    writeFileSync(join(root, 'tests/data.bin'), bytes);
    writeFileSync(join(root, 'tests', term), `\0MOCK-LABEL\n${hash.toUpperCase()}\n${term.toUpperCase()}`);
    execFileSync('git', ['add', 'tests'], { cwd: root });
    const result = scan().join('\n');
    assert.match(result, /tests\/data.bin:1: private file hash/);
    assert.match(result, /\[redacted file \d+\]:1: filename contains private term/);
    assert.match(result, /:1: private term/);
    assert.match(result, /:2: private hash/);
    assert.match(result, /:3: private term/);
    for (const value of [term, account, hash, 'mock-label']) assert.ok(!result.toLowerCase().includes(value));

    if (process.platform !== 'win32') {
      symlinkSync('../README.md', join(snapshot, 'outside'));
      symlinkSync(paths[0], join(snapshot, 'target'));
      assert.deepEqual(scanPrivateData(snapshot, env).sort(), ['file:1: home path', 'target:1: home path']);
    }
    const invalid = ['Invalid or unreadable private-data configuration'];
    env.HANSTER_PRIVATE_DATA = term;
    assert.deepEqual(scan(), invalid);
    env.HANSTER_PRIVATE_DATA = '';
    writeFileSync(file, JSON.stringify({ terms: [], sha256: [term] }));
    assert.deepEqual(scan(), invalid);
    writeFileSync(file, term);
    assert.deepEqual(scan(), invalid);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test('private data scan merges optional HANSTER_PRIVATE_DATA_2..4 and fails closed on malformed values', () => {
  const root = mkdtempSync(join(tmpdir(), 'hanster-scan-env-'));
  try {
    const target = join(root, 'snapshot');
    mkdirSync(target);
    const bytes2 = Buffer.from([7, 8, 9, 10]);
    const hash2 = createHash('sha256').update(bytes2).digest('hex');
    writeFileSync(join(target, 'doc.txt'), 'token-one\ntoken-two\ntoken-three\ntoken-four\n');
    writeFileSync(join(target, 'blob.bin'), bytes2);

    const baseEnv = {
      XDG_CONFIG_HOME: join(root, 'empty-config'),
      HANSTER_PRIVATE_DATA: '',
      HANSTER_PRIVATE_DATA_2: '',
      HANSTER_PRIVATE_DATA_3: '',
      HANSTER_PRIVATE_DATA_4: '',
    };
    assert.deepEqual(scanPrivateData(target, baseEnv), []);

    const mergedEnv = {
      ...baseEnv,
      HANSTER_PRIVATE_DATA: JSON.stringify({ terms: ['token-one'], sha256: [] }),
      HANSTER_PRIVATE_DATA_2: JSON.stringify({ terms: ['token-two'], sha256: [hash2] }),
      HANSTER_PRIVATE_DATA_3: JSON.stringify({ terms: ['token-three'], sha256: [] }),
      HANSTER_PRIVATE_DATA_4: JSON.stringify({ terms: ['token-four'], sha256: [] }),
    };
    const merged = scanPrivateData(target, mergedEnv).sort();
    assert.deepEqual(merged, [
      'blob.bin:1: private file hash',
      'doc.txt:1: private term',
      'doc.txt:2: private term',
      'doc.txt:3: private term',
      'doc.txt:4: private term',
    ]);
    for (const secret of ['token-one', 'token-two', 'token-three', 'token-four', hash2]) {
      assert.ok(!merged.join('\n').includes(secret));
    }

    const invalid = ['Invalid or unreadable private-data configuration'];
    for (const key of ['HANSTER_PRIVATE_DATA_2', 'HANSTER_PRIVATE_DATA_3', 'HANSTER_PRIVATE_DATA_4']) {
      for (const bad of ['not-json', '   ', JSON.stringify({ terms: ['ok'] })]) {
        const res = scanPrivateData(target, { ...baseEnv, [key]: bad });
        assert.deepEqual(res, invalid, `Expected redacted failure for malformed ${key}`);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test('private data scan detects staged index and HEAD content after working-tree cleanup or deletion', () => {
  const root = mkdtempSync(join(tmpdir(), 'hanster-scan-git-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (msg) => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-q', '-m', msg);
  const env = {
    XDG_CONFIG_HOME: join(root, 'empty-config'),
    HANSTER_PRIVATE_DATA: JSON.stringify({ terms: ['synth-secret-term'], sha256: [] }),
    HANSTER_PRIVATE_DATA_2: '',
    HANSTER_PRIVATE_DATA_3: '',
    HANSTER_PRIVATE_DATA_4: '',
  };
  try {
    git('init', '-q');

    // 1. Staged private content, then working tree cleaned without staging
    writeFileSync(join(root, 'staged.txt'), 'synth-secret-term\n');
    git('add', 'staged.txt');
    writeFileSync(join(root, 'staged.txt'), 'clean working copy\n');
    let res = scanPrivateData(root, env);
    assert.ok(res.some((e) => e.startsWith('staged.txt:1: private term') && e.includes('index')), `Expected index match, got: ${res}`);
    assert.ok(!res.join('\n').includes('synth-secret-term'));

    // 2. Clean index and working tree -> passes
    git('add', 'staged.txt');
    assert.deepEqual(scanPrivateData(root, env), []);

    // 3. Committed private content, then cleaned in working tree without staging -> caught in index/HEAD
    writeFileSync(join(root, 'committed.txt'), 'synth-secret-term\n');
    git('add', 'committed.txt');
    commit('add committed secret');
    writeFileSync(join(root, 'committed.txt'), 'clean now\n');
    res = scanPrivateData(root, env);
    assert.ok(res.some((e) => e.startsWith('committed.txt:1: private term') && e.includes('index') && e.includes('HEAD')), `Expected index/HEAD match, got: ${res}`);
    assert.ok(!res.join('\n').includes('synth-secret-term'));

    // 4. Staged clean copy without committing -> still caught in HEAD
    git('add', 'committed.txt');
    res = scanPrivateData(root, env);
    assert.ok(res.some((e) => e.startsWith('committed.txt:1: private term') && e.includes('HEAD')), `Expected HEAD match, got: ${res}`);
    assert.ok(!res.join('\n').includes('synth-secret-term'));

    // 5. Committed private content, git rm from index and working tree -> still caught in HEAD
    git('rm', '-qf', 'committed.txt');
    res = scanPrivateData(root, env);
    assert.ok(res.some((e) => e.startsWith('committed.txt:1: private term') && e.includes('HEAD')), `Expected HEAD match after git rm, got: ${res}`);

    // 6. Commit the removal so HEAD is clean again
    commit('remove committed secret');
    assert.deepEqual(scanPrivateData(root, env), []);

    // 7. Committed file with private filename removed via git rm -> redacted filename match still caught in HEAD
    writeFileSync(join(root, 'synth-secret-term.txt'), 'ok\n');
    git('add', 'synth-secret-term.txt');
    commit('add private filename');
    git('rm', '-qf', 'synth-secret-term.txt');
    res = scanPrivateData(root, env);
    assert.ok(res.some((e) => /^\[redacted file \d+\]:1: filename contains private term$/.test(e)), `Expected redacted HEAD filename match, got: ${res}`);
    assert.ok(!res.join('\n').includes('synth-secret-term'));
    commit('remove private filename');
    assert.deepEqual(scanPrivateData(root, env), []);

    // 6. Tracked file with private binary hash in index, working tree cleaned -> caught
    const bin = Buffer.from([1, 2, 3, 4, 5]);
    const binHash = createHash('sha256').update(bin).digest('hex');
    const hashEnv = {
      ...env,
      HANSTER_PRIVATE_DATA_2: JSON.stringify({ terms: [], sha256: [binHash] }),
    };
    writeFileSync(join(root, 'blob.bin'), bin);
    git('add', 'blob.bin');
    writeFileSync(join(root, 'blob.bin'), 'clean text');
    res = scanPrivateData(root, hashEnv);
    assert.ok(res.some((e) => e.startsWith('blob.bin:1: private file hash') && e.includes('index')), `Expected index file hash match, got: ${res}`);
    assert.ok(!res.join('\n').includes(binHash));
    git('rm', '-qf', 'blob.bin');

    // 7. Tracked file deleted from working tree: private retained Git content is caught without false read error
    writeFileSync(join(root, 'deleted-secret.txt'), 'synth-secret-term\n');
    git('add', 'deleted-secret.txt');
    rmSync(join(root, 'deleted-secret.txt'));
    res = scanPrivateData(root, env);
    assert.ok(res.some((e) => e.startsWith('deleted-secret.txt:1: private term')), `Expected retained secret match, got: ${res}`);
    assert.ok(!res.some((e) => e.includes('cannot safely read file')), `Unexpected read error on normal deletion: ${res}`);
    git('rm', '-qf', 'deleted-secret.txt');

    // 8. Tracked file (and parent directory) deleted from working tree with clean Git content -> passes
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'nested/clean.txt'), 'perfectly clean\n');
    git('add', 'nested/clean.txt');
    commit('add clean nested file');
    rmSync(join(root, 'nested'), { recursive: true, force: true });
    assert.deepEqual(scanPrivateData(root, env), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test('private-data.mjs and check-suite.mjs run when invoked via symlinks and stay silent when imported', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hanster-cli-link-'));
  try {
    const cleanEnv = {
      ...process.env,
      XDG_CONFIG_HOME: join(tmp, 'empty-config'),
      HANSTER_PRIVATE_DATA: '',
      HANSTER_PRIVATE_DATA_2: '',
      HANSTER_PRIVATE_DATA_3: '',
      HANSTER_PRIVATE_DATA_4: '',
    };
    const dirtyDir = join(tmp, 'dirty');
    const cleanDir = join(tmp, 'clean');
    mkdirSync(dirtyDir);
    mkdirSync(cleanDir);
    writeFileSync(join(dirtyDir, 'leak.txt'), ['/Users/', 'synthetic-link-99/file\n'].join(''));
    writeFileSync(join(cleanDir, 'ok.txt'), 'hello\n');

    // Symlinked directory (junction on Windows, symlink on POSIX)
    const linkedRepo = join(tmp, 'repo-link');
    symlinkSync(REPO_ROOT, linkedRepo, process.platform === 'win32' ? 'junction' : 'dir');

    const scanTargets = [join(linkedRepo, 'tests/private-data.mjs')];
    const suiteTargets = [join(linkedRepo, 'tests/check-suite.mjs')];
    if (process.platform !== 'win32') {
      const scanFileLink = join(tmp, 'scan-link.mjs');
      const suiteFileLink = join(tmp, 'suite-link.mjs');
      symlinkSync(join(REPO_ROOT, 'tests/private-data.mjs'), scanFileLink);
      symlinkSync(join(REPO_ROOT, 'tests/check-suite.mjs'), suiteFileLink);
      scanTargets.push(scanFileLink);
      suiteTargets.push(suiteFileLink);
    }

    for (const script of scanTargets) {
      const dirtyRun = spawnSync(process.execPath, [script, dirtyDir], { encoding: 'utf8', env: cleanEnv });
      assert.equal(dirtyRun.status, 1, `Expected exit 1 via symlink ${script}, got ${dirtyRun.status}`);
      assert.match(dirtyRun.stderr, /leak\.txt:1: home path/);

      const cleanRun = spawnSync(process.execPath, [script, cleanDir], { encoding: 'utf8', env: cleanEnv });
      assert.equal(cleanRun.status, 0, `Expected exit 0 via symlink ${script}, stderr: ${cleanRun.stderr}`);
      assert.equal(cleanRun.stderr.trim(), '');
    }

    for (const script of suiteTargets) {
      const suiteRun = spawnSync(process.execPath, [script], { encoding: 'utf8', env: cleanEnv });
      assert.equal(suiteRun.status, 0, `Expected check-suite exit 0 via symlink ${script}, stderr: ${suiteRun.stderr}`);
      assert.match(suiteRun.stdout, /check-suite PASSED/);
    }

    // Importing either script as a module must not execute CLI logic
    const importRun = spawnSync(
      process.execPath,
      [
        '-e',
        `await import(${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'tests/private-data.mjs')).href)});` +
        `await import(${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'tests/check-suite.mjs')).href)});`,
      ],
      { encoding: 'utf8', env: cleanEnv }
    );
    assert.equal(importRun.status, 0, importRun.stderr);
    assert.equal(importRun.stdout.trim(), '');
    assert.equal(importRun.stderr.trim(), '');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test('check-suite fails on duplicate JSON keys in plugin manifests', () => {
  // Direct parser unit checks
  const dups = findDuplicateJsonKeys('{"hooks":[{"type":"command","command":"a","command":"b"},{"command":"c"}]}');
  assert.equal(dups.length, 1);
  assert.equal(dups[0].key, 'command');
  assert.equal(dups[0].path, 'hooks[0].command');
  const unicodeDups = findDuplicateJsonKeys('{"command":"a","comm\\u0061nd":"b"}');
  assert.equal(unicodeDups.length, 1);
  assert.equal(unicodeDups[0].key, 'command');
  assert.deepEqual(findDuplicateJsonKeys('{"a":[{"command":"1"},{"command":"2"}]}'), []);

  // End-to-end checkSuite fixture replicating a conflict merge keeping duplicate "version" keys
  const fixture = mkdtempSync(join(tmpdir(), 'hanster-dupkey-'));
  try {
    for (const rel of [
      'skills', 'rules', 'scripts', 'docs', '.claude-plugin', '.codex-plugin', '.agents',
      'plugin.json', 'LICENSE', 'NOTICE.md', 'GLOSSARY.md', 'README.md',
    ]) {
      cpSync(join(REPO_ROOT, rel), join(fixture, rel), { recursive: true });
    }
    for (const rel of ['plugin.json', '.claude-plugin/plugin.json']) {
      const raw = readFileSync(join(fixture, rel), 'utf8');
      writeFileSync(join(fixture, rel), raw.replace(/^(\s*"version": .*)$/m, '$1\n$1'));
    }

    const res = checkSuite(fixture);
    assert.equal(res.ok, false, 'Expected checkSuite to fail on duplicate JSON keys');
    for (const rel of ['plugin.json', '.claude-plugin/plugin.json']) {
      assert.ok(
        res.errors.some(e => e.includes(`Duplicate JSON key "version" in ${rel}`)),
        `Expected duplicate key error for ${rel}, got:\n${res.errors.join('\n')}`
      );
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

await test('install runner isolates inherited Claude profiles and rejects symlink escapes', proveInstallIsolation);

await test('install.mjs still executes when invoked through symlinks', () => {
  const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';

  // 1. scripts/install.mjs via directory symlink inside runner temp root
  const dirRunner = createInstallRunner();
  try {
    const linkedRepo = join(dirRunner.home, 'linked-repo');
    symlinkSync(REPO_ROOT, linkedRepo, dirLinkType);
    const out = dirRunner.exec(process.execPath, [join(linkedRepo, 'scripts/install.mjs'), '--agents', 'codex']);
    assert.match(out, /hanster install:/);
    assert.equal(lstatSync(join(dirRunner.home, '.agents/skills/ask-hanster')).isSymbolicLink(), true);
  } finally {
    dirRunner.cleanup();
  }

  // 2. scripts/install.mjs via file symlink inside runner temp root (POSIX)
  if (process.platform !== 'win32') {
    const fileRunner = createInstallRunner();
    try {
      const installLink = join(fileRunner.home, 'install-link.mjs');
      symlinkSync(join(REPO_ROOT, 'scripts/install.mjs'), installLink);
      const out = fileRunner.exec(process.execPath, [installLink, '--agents', 'codex']);
      assert.match(out, /hanster install:/);
      assert.equal(lstatSync(join(fileRunner.home, '.agents/skills/ask-hanster')).isSymbolicLink(), true);
    } finally {
      fileRunner.cleanup();
    }
  }
});

await test('install.mjs roundtrip links all 4 agents, backs up existing files, preserves Tool Skills, and cleanly uninstalls', () => {
  const runner = createInstallRunner();
  const { home: fakeHome } = runner;
  try {
    // Seed an external Tool Skill (ardia), an existing copied recast dir, and an existing global AGENTS.md
    const extSkillDir = join(fakeHome, '.agents/skills/ardia');
    mkdirSync(extSkillDir, { recursive: true });
    writeFileSync(join(extSkillDir, 'SKILL.md'), '# external tool skill\n');

    const oldRecastDir = join(fakeHome, '.agents/skills/recast');
    mkdirSync(oldRecastDir, { recursive: true });
    writeFileSync(join(oldRecastDir, 'SKILL.md'), '# old copied recast\n');

    mkdirSync(join(fakeHome, '.codex'), { recursive: true });
    writeFileSync(join(fakeHome, '.codex/AGENTS.md'), '# old codex rules\n');
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    writeFileSync(
      join(fakeHome, '.claude/settings.json'),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }, { type: 'command', command: 'node "/old/hanster/hooks/guard-install-isolation.mjs"' }] }] } }, null, 2)
    );
    mkdirSync(join(fakeHome, '.gemini/config'), { recursive: true });
    writeFileSync(
      join(fakeHome, '.gemini/config/hooks.json'),
      JSON.stringify({
        'orca-status': { PreInvocation: [{ type: 'command', command: 'echo ok' }] },
        'hanster-suite': { SessionStart: [{ type: 'command', command: 'node "/old/hanster/hooks/session-context.mjs"' }] },
      }, null, 2)
    );
    // Another tool's hook can share a file name with a retired Hanster hook; it must survive.
    const foreignHook = 'node "/opt/other-tool/hooks/guard-secrets.mjs"';
    writeFileSync(
      join(fakeHome, '.codex/hooks.json'),
      JSON.stringify({ hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'node "/old/hanster/hooks/session-context.mjs"' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: foreignHook }] }],
      } }, null, 2)
    );
    const openCodePlugin = join(fakeHome, '.config/opencode/plugins/hanster-guards.js');
    mkdirSync(join(fakeHome, '.config/opencode/plugins'), { recursive: true });
    writeFileSync(openCodePlugin, '// Managed by Hanster Suite (scripts/install.mjs --with-hooks).\n');

    // Dry-run changes nothing
    const dry = runner.runInstall({ dryRun: true, withGlobalRule: true });
    assert.equal(dry.skills.length, 16);
    assert.equal(existsSync(join(fakeHome, '.claude/skills/ask-hanster')), false);
    assert.equal(existsSync(openCodePlugin), true, 'dry-run must not remove retired hooks');

    // Real install across all 4 agents + global rule
    const installed = runner.runInstall({ withGlobalRule: true });
    for (const p of [
      '.claude/skills/ask-hanster',
      '.claude/skills/dojo',
      '.claude/skills/setup-hanster',
      '.claude/skills/recast',
      '.agents/skills/ask-hanster',
      '.agents/skills/recast',
      '.gemini/config/skills/ask-hanster',
      '.config/opencode/skills/ask-hanster',
    ]) {
      assert.equal(lstatSync(join(fakeHome, p)).isSymbolicLink(), true, `Expected symlink at ${p}`);
    }
    // Hooks are retired: install clears old Hanster entries and leaves every other tool's hooks alone
    const claudeCfg = JSON.parse(readFileSync(join(fakeHome, '.claude/settings.json'), 'utf8'));
    assert.deepEqual(claudeCfg.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command)), ['rtk hook claude']);
    const codexCfg = JSON.parse(readFileSync(join(fakeHome, '.codex/hooks.json'), 'utf8'));
    assert.deepEqual(codexCfg.hooks, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: foreignHook }] }] });
    const agyCfg = JSON.parse(readFileSync(join(fakeHome, '.gemini/config/hooks.json'), 'utf8'));
    assert.deepEqual(Object.keys(agyCfg), ['orca-status']);
    assert.equal(existsSync(openCodePlugin), false, 'Install must remove the retired OpenCode guard plugin');
    assert.equal(existsSync(join(fakeHome, '.claude/rules/hanster-AGENTS.md')), true, 'Claude Code only auto-loads user rules from ~/.claude/rules');

    // Backups must live outside agent skill scan directories (no *.bak inside ~/.agents/skills/)
    const skillEntries = readdirSync(join(fakeHome, '.agents/skills'));
    assert.equal(skillEntries.some((n) => n.includes('.bak')), false, 'Backups must not sit inside skills scan dir');
    const ruleBackup = installed.actions.find((a) => a.dest === join(fakeHome, '.codex/AGENTS.md'))?.backup;
    const recastBackup = installed.actions.find((a) => a.dest === join(fakeHome, '.agents/skills/recast'))?.backup;
    assert.ok(ruleBackup && existsSync(ruleBackup), 'Old AGENTS.md must be backed up under ~/.hanster-backups');
    assert.equal(readFileSync(ruleBackup, 'utf8'), '# old codex rules\n');
    assert.ok(recastBackup && existsSync(join(recastBackup, 'SKILL.md')), 'Old recast dir must be backed up outside skills dir');

    // Idempotent second run reports 'ok'
    const rerun = runner.runInstall({ withGlobalRule: true });
    assert.ok(rerun.actions.every((a) => a.op === 'ok'), 'Second install run should converge with no changes');

    // Stale retired-skill symlinks into REPO_ROOT/skills/ (e.g. slice from v1.4.0) are pruned on upgrade,
    // while unrelated external symlinks and Tool Skills stay untouched.
    const staleSliceLink = join(fakeHome, '.claude/skills/slice');
    const externalTarget = mkdtempSync(join(tmpdir(), 'hanster-ext-skill-'));
    const externalLink = join(fakeHome, '.claude/skills/custom-tool');
    try {
      symlinkSync(join(REPO_ROOT, 'skills/slice'), staleSliceLink, process.platform === 'win32' ? 'junction' : 'dir');
      symlinkSync(externalTarget, externalLink, process.platform === 'win32' ? 'junction' : 'dir');
      const dryPrune = runner.runInstall({ dryRun: true });
      assert.ok(dryPrune.actions.some((a) => a.op === 'prune' && a.dest === staleSliceLink), 'dry-run must report pruning stale slice symlink');
      assert.equal(lstatSync(staleSliceLink).isSymbolicLink(), true, 'dry-run must not delete stale symlink');

      const pruned = runner.runInstall({});
      assert.ok(pruned.actions.some((a) => a.op === 'prune' && a.dest === staleSliceLink), 'install must prune stale slice symlink');
      assert.equal(existsSync(staleSliceLink), false);
      assert.throws(() => lstatSync(staleSliceLink), 'stale slice symlink must be unlinked');
      assert.equal(lstatSync(externalLink).isSymbolicLink(), true, 'external symlink outside Hanster repo must stay untouched');
    } finally {
      rmSync(externalTarget, { recursive: true, force: true });
    }

    // Uninstall removes only Hanster symlinks and leaves ardia untouched
    runner.runInstall({ uninstall: true, withGlobalRule: true });
    assert.equal(existsSync(join(fakeHome, '.claude/skills/ask-hanster')), false);
    assert.equal(existsSync(join(fakeHome, '.agents/skills/ask-hanster')), false);
    assert.equal(existsSync(join(fakeHome, '.agents/skills/ardia/SKILL.md')), true, 'External Tool Skill ardia must stay untouched');
    assert.equal(existsSync(join(fakeHome, '.claude/rules/hanster-AGENTS.md')), false);
  } finally {
    runner.cleanup();
  }
});

// Windows needs elevated rights for file symlinks, and this wiring only exists on machines that have them.
if (process.platform !== 'win32') {
  await test('install.mjs does not load the global rule twice when it is already wired, and removes the dead legacy link', () => {
    const runner = createInstallRunner();
    const { home } = runner;
    try {
      const rule = join(REPO_ROOT, 'rules/AGENTS.md');
      const hub = join(home, '.agents/AGENTS.md');
      for (const d of ['.agents', '.claude', '.codex', '.gemini/config/rules', '.config/opencode']) mkdirSync(join(home, d), { recursive: true });
      symlinkSync(rule, hub);
      for (const p of ['.codex/AGENTS.md', '.gemini/config/rules/AGENTS.md', '.config/opencode/AGENTS.md']) symlinkSync(hub, join(home, p));
      writeFileSync(join(home, '.claude/CLAUDE.md'), '@~/.agents/AGENTS.md\n@RTK.md\n');
      symlinkSync(rule, join(home, '.claude/hanster-AGENTS.md'));

      const { actions } = runner.runInstall({ withGlobalRule: true });
      assert.deepEqual(
        actions.filter((a) => !a.dest.includes('skills/')).map((a) => a.op).sort(),
        ['ok', 'ok', 'ok', 'ok', 'unlink']
      );
      assert.equal(existsSync(join(home, '.claude/rules/hanster-AGENTS.md')), false);
      assert.equal(existsSync(join(home, '.gemini/config/rules/hanster-AGENTS.md')), false);
    } finally {
      runner.cleanup();
    }
  });
}

await test('skill contracts hold for setup, ask, launch, compass, blueprint, forge, verdict, evolve, and global rules', () => {
  const setupSkill = readFileSync(join(REPO_ROOT, 'skills/setup-hanster/SKILL.md'), 'utf8');
  for (const required of [
    'docs/agents/tracker.md',
    'Keep by default',
    'Not being part of Hanster is never a reason to remove them',
    '~/.hanster-backups/setup-hanster/',
    '.git/info/exclude',
    '.gitignore',
    'git ls-files',
    'Stop Point',
    'Empty or new folder:',
  ]) {
    assert.ok(setupSkill.includes(required), `setup-hanster/SKILL.md missing contract phrase: ${required}`);
  }

  const askSkill = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/SKILL.md'), 'utf8');
  const launchSkill = readFileSync(join(REPO_ROOT, 'skills/launch/SKILL.md'), 'utf8');
  for (const required of ['.recast/brief.md', 'docs/agents/tracker.md', 'docs/HANDOFF.md']) {
    assert.ok(askSkill.includes(required), `ask-hanster/SKILL.md must check active milestone pointer: ${required}`);
    assert.ok(launchSkill.includes(required), `launch/SKILL.md must check active milestone pointer: ${required}`);
  }
  const globalRule = readFileSync(join(REPO_ROOT, 'rules/AGENTS.md'), 'utf8');
  assert.doesNotMatch(globalRule, /^---\r?\n/, 'rules/AGENTS.md must stay free of client-specific YAML frontmatter');
  assert.match(globalRule, /failed fixes or flat iterations sharing one assumption or inherited constraint/i);
  assert.match(globalRule, /parallel headless agent CLI/i);
  const briefContractDoc = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/brief-contract.md'), 'utf8');
  assert.match(briefContractDoc, /## 2\. Decision Notes on Long Work/, 'brief-contract.md must define Decision notes on long work');
  assert.ok(briefContractDoc.includes('.scratch/<task>/decisions.md'), 'Decision notes must name .scratch/<task>/decisions.md');
  assert.match(briefContractDoc, /separate from the issue tracker/i, 'Decision notes must stay separate from the issue tracker');
  assert.doesNotMatch(briefContractDoc, /existing tracker/i, 'Decision notes must not be placed in the issue tracker');
  assert.match(briefContractDoc, /decision points only.*not every action/i, 'Decision notes must log decision points only, not every action');
  assert.match(briefContractDoc, /evidence pointer.*path, command, or commit.*not prose/i, 'Decision notes must require an evidence pointer (path, command, or commit, not prose)');
  assert.match(briefContractDoc, /and the result/i, 'Decision notes must include the result');
  assert.match(briefContractDoc, /append-only.*never edit or delete earlier lines/i, 'Decision notes must be append-only and never edit or delete earlier lines');
  assert.match(briefContractDoc, /new line that names the line it corrects/i, 'Decision notes must fix mistakes with a new line naming the corrected line');

  const modesReturnDoc = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/modes-and-return.md'), 'utf8');
  assert.ok(askSkill.includes('./references/modes-and-return.md'), 'ask-hanster/SKILL.md must link ./references/modes-and-return.md');
  assert.ok(askSkill.includes('./references/worker.md'), 'ask-hanster/SKILL.md must link ./references/worker.md');
  assert.ok(askSkill.includes('./references/harness-adapter.md'), 'ask-hanster/SKILL.md must link ./references/harness-adapter.md');

  const returnReportLine = modesReturnDoc.split(/\r?\n/).find((line) => line.includes('Report when the user comes back:'));
  assert.ok(returnReportLine, 'modes-and-return.md must define the return-report format');
  assert.match(returnReportLine, /one sentence.*waiting on the user/i, 'Return report must open with one sentence about what is waiting on the user');
  assert.match(returnReportLine, /summarize what happened/i, 'Return report must briefly summarize what happened');
  assert.match(returnReportLine, /decisions.*belong to the user/i, 'Return report must list decisions that belong to the user');
  assert.match(returnReportLine, /recommendation.*evidence.*risk/i, 'Return report must include recommendation, evidence, and risk');
  assert.match(returnReportLine, /one reply/i, 'Return report must let the user decide everything in one reply');

  const recallLine = modesReturnDoc.split(/\r?\n/).find((line) => line.includes('Recall before starting or resuming work:'));
  assert.ok(recallLine, 'modes-and-return.md must define the pre-work recall brief');
  assert.match(recallLine, /time range and topic/i, 'Recall brief must set the time range and topic');
  assert.match(recallLine, /PRs and branches.*`git` or `gh`/i, 'Recall brief must check PRs and branches with git or gh');
  assert.match(recallLine, /short summary/i, 'Recall brief must include a short summary');
  assert.match(recallLine, /status of each thread/i, 'Recall brief must include the status of each thread');
  assert.match(recallLine, /recurring problems/i, 'Recall brief must include recurring problems');
  assert.match(recallLine, /one next step/i, 'Recall brief must end with one next step');

  const memoryLine = globalRule.split(/\r?\n/).find((line) => line.includes('Memory is a lead, not a decision:'));
  assert.ok(memoryLine, 'rules/AGENTS.md must define the memory guardrail so it applies without any skill');
  assert.match(memoryLine, /never write.*until the user confirms/i, 'Memory guardrail must block unconfirmed recalled plans from project files');
  const emptyFolderLine = setupSkill.split(/\r?\n/).find((line) => line.includes('Empty or new folder:'));
  assert.match(emptyFolderLine, /purpose.*only from agent memory.*ask/i, 'setup-hanster must ask before writing a purpose known only from memory');

  const buildLeverLine = globalRule.split(/\r?\n/).find((line) => line.includes('Build the lever:'));
  assert.ok(buildLeverLine, 'rules/AGENTS.md must define the Build the lever guardrail');
  assert.match(buildLeverLine, /first unit by hand/i, 'Build the lever must start with the first unit by hand');
  assert.match(buildLeverLine, /smallest rerunnable tool/i, 'Build the lever must build the smallest rerunnable tool');
  assert.match(buildLeverLine, /rerunning on that same unit/i, 'Build the lever must prove the tool on that same unit');

  const compassSkill = readFileSync(join(REPO_ROOT, 'skills/compass/SKILL.md'), 'utf8');
  const compassInterview = readFileSync(join(REPO_ROOT, 'skills/compass/references/interview.md'), 'utf8');
  const worthBuilding = readFileSync(join(REPO_ROOT, 'skills/compass/references/worth-building.md'), 'utf8');
  assert.ok(compassSkill.includes('./references/interview.md'), 'compass/SKILL.md must link ./references/interview.md');
  const digAt = compassSkill.indexOf('**Dig first');
  assert.ok(digAt > 0 && digAt < compassSkill.indexOf('./references/worth-building.md'), 'compass must dig into the user\'s situation before the kill / maybe / go verdict');
  assert.match(compassSkill, /carry every unanswered question/i, 'compass must carry unanswered questions into the next round');
  assert.match(compassSkill, /recommendation is not a decision until the user accepts it/i, 'compass must not treat its own recommendation as settled');
  assert.match(compassSkill, /always ask.*product form.*stack/i, 'compass must ask about product form and stack instead of choosing silently');
  assert.match(compassSkill, /While any decision is open.*Never name another skill/i, 'compass must not hand off to another skill while decisions are open');
  assert.match(compassSkill, /nothing is silently assumed/i, 'compass must finish only when nothing is silently assumed');
  assert.match(compassSkill, /Conviction check/, 'compass must run the conviction check before approval');
  assert.match(compassInterview, /^## Conviction Check$/m, 'compass interview.md must define the conviction check');
  assert.match(worthBuilding, /after the discovery round/i, 'worth-building.md must run after the discovery round');
  assert.doesNotMatch(worthBuilding, /before any design question/i, 'worth-building.md must not put the verdict ahead of every question');

  const blueprintSkill = readFileSync(join(REPO_ROOT, 'skills/blueprint/SKILL.md'), 'utf8');
  const idempotentLine = blueprintSkill.split(/\r?\n/).find((line) => line.includes('Make operations idempotent:'));
  assert.ok(idempotentLine, 'blueprint/SKILL.md must define the idempotent operations rule');
  assert.match(idempotentLine, /derive each step from the current state/i, 'Idempotent rule must derive each step from current state');
  assert.match(idempotentLine, /leftovers.*earlier run.*stale/i, 'Idempotent rule must require earlier-run leftovers to be recognizable as stale');
  assert.match(idempotentLine, /temp file.*rename/i, 'Idempotent rule must write to a temp file then rename');
  assert.match(idempotentLine, /runs twice or crashes at each point/i, 'Idempotent rule must ask what happens if it runs twice or crashes at each point');

  const forgeSkill = readFileSync(join(REPO_ROOT, 'skills/forge/SKILL.md'), 'utf8');
  const forgeNotes = readFileSync(join(REPO_ROOT, 'skills/forge/references/execution-notes.md'), 'utf8');
  assert.ok(forgeSkill.includes('./references/execution-notes.md'), 'forge/SKILL.md must link ./references/execution-notes.md');
  assert.ok(forgeSkill.includes('../ask-hanster/references/worker.md'), 'forge/SKILL.md must link ../ask-hanster/references/worker.md for subagent worktrees');
  assert.match(forgeNotes, /before trying.*three to six criteria you can score/i, 'Forge execution-notes must require three to six scorable criteria before trying');
  assert.match(forgeNotes, /score each attempt against each criterion/i, 'Forge execution-notes must require scoring each attempt against each criterion');
  assert.match(forgeNotes, /only when the quota for an extra model is approved/i, 'Forge execution-notes must require approved quota before running an extra judge model');
  assert.match(forgeNotes, /different model.*took no part in the attempts/i, 'Forge execution-notes must use a judge on a different model that took no part in the attempts');
  assert.ok(forgeNotes.includes('../../ask-hanster/references/model-router.md'), 'Forge execution-notes must link ../../ask-hanster/references/model-router.md for picking the judge model');
  assert.match(forgeNotes, /criteria.*diffs\/results.*never the authors' self-scores/i, 'Forge execution-notes must give the judge only criteria and candidate diffs/results, never authors\' self-scores');
  assert.match(forgeNotes, /pick a different winner or (?:say to |recommend )?combin/i, 'Forge execution-notes must allow the judge to pick a different winner or combine parts');
  assert.match(forgeNotes, /otherwise.*score.*yourself.*same-model judge/i, 'Forge execution-notes must fall back to self-scoring and note same-model judge when extra-model quota is not approved');
  assert.match(forgeNotes, /\.scratch\/<task>\/decisions\.md.*creating it if missing.*append-only/i, 'Forge execution-notes must record the verdict in .scratch/<task>/decisions.md (creating if missing, append-only)');

  const verdictSkill = readFileSync(join(REPO_ROOT, 'skills/verdict/SKILL.md'), 'utf8');
  const missingTestLine = verdictSkill.split(/\r?\n/).find((line) => line.startsWith('4. **Missing Test:**'));
  assert.ok(missingTestLine, 'verdict/SKILL.md must define Axis A item 4 (Missing Test)');
  assert.match(missingTestLine, /checks the diff made weaker/i, 'Verdict item 4 must check for weakened tests or checks');
  assert.match(missingTestLine, /git diff <base>\.\.\.HEAD/, 'Verdict item 4 must instruct reading plain git diff <base>...HEAD');
  assert.match(missingTestLine, /tests, CI config, snapshots, timeouts, retries or skips/i, 'Verdict item 4 must enumerate weakened test and check targets');
  assert.match(missingTestLine, /lint or type suppressions.*eslint-disable.*@ts-ignore.*noqa.*\.skip.*xfail/i, 'Verdict item 4 must enumerate lint and type suppressions');
  assert.match(missingTestLine, /report each weakening as a finding unless a behavior change in the same diff explains it/i, 'Verdict item 4 must report unexplained weakenings as findings');

  const noticeDoc = readFileSync(join(REPO_ROOT, 'NOTICE.md'), 'utf8');
  const mitNoticeSection = noticeDoc.match(/## 2\. Third-Party Material Under MIT[\s\S]*?(?=^## 3\.)/m)?.[0] || '';
  assert.match(mitNoticeSection, /\*\*`garrytan\/gstack`\*\* — https:\/\/github\.com\/garrytan\/gstack/, 'NOTICE.md Section 2 must credit garrytan/gstack');
  assert.match(mitNoticeSection, /Copyright \(c\) 2026 Garry Tan/, 'NOTICE.md Section 2 must preserve Garry Tan copyright for garrytan/gstack');

  const evolveSkill = readFileSync(join(REPO_ROOT, 'skills/evolve/SKILL.md'), 'utf8');
  const evolveEvalMode = readFileSync(join(REPO_ROOT, 'skills/evolve/references/eval-and-mode.md'), 'utf8');
  assert.ok(evolveSkill.includes('./references/eval-and-mode.md'), 'evolve/SKILL.md must link ./references/eval-and-mode.md');
  assert.match(evolveSkill, /## Personal Working-Style Mode \(`<handle>-mode`\)/, 'evolve/SKILL.md must keep Personal Working-Style Mode pointer');

  const personalModeMatch = evolveEvalMode.match(/## 3\. Personal Working-Style Mode \(`<handle>-mode`\)[\s\S]*$/);
  assert.ok(personalModeMatch, 'eval-and-mode.md must define Personal Working-Style Mode (`<handle>-mode`)');
  const personalMode = personalModeMatch[0];
  assert.match(personalMode, /recurring mistakes.*gate flow/i, 'Personal working-style mode must separate itself from evolve gate flow');
  assert.match(personalMode, /one personal working-style skill named `<handle>-mode`/i, 'Mode must create or update one <handle>-mode skill');
  assert.match(personalMode, /if it exists, update it.*never create a second/i, 'Mode must update an existing skill and never create a second one');
  assert.match(personalMode, /chat history from this workspace only/i, 'Mode must mine chat history from this workspace only');
  assert.match(personalMode, /2–4 weeks or.*since.*last changed/i, 'Mode must scope history to 2-4 weeks or since last changed');
  for (const area of [/answer style/i, /delegation habits/i, /verification standards/i, /code and prose discipline/i, /git and PR process/i]) {
    assert.match(personalMode, area, `Mode must look for pattern area: ${area}`);
  }
  assert.match(personalMode, /at least twice/i, 'Mode must record a new pattern only if it appears at least twice');
  assert.match(personalMode, /1–2 multiple-choice questions.*one open question/i, 'Mode must ask 1-2 multiple-choice questions then one open question');
  assert.match(personalMode, /short and operational/i, 'Mode must keep the skill short and operational');
  assert.match(personalMode, /reference other skills by path instead of copying/i, 'Mode must reference other skills by path instead of copying them');
  assert.match(personalMode, /add a section only when.*non-default rule/i, 'Mode must add sections only for non-default rules');
  assert.match(personalMode, /not auto-activated and is invoked explicitly/i, 'Mode must keep the skill explicitly invoked, not auto-activated');
  assert.match(personalMode, /user review/i, 'Mode must have the user review the result');
  assert.match(personalMode, /branch or PR.*never.*directly to `main`/i, 'Mode must land via a branch or PR, never directly on main');
  assert.match(personalMode, /whichever skill folder the user's agent uses/i, 'Mode must use agent-neutral skill placement');
  assert.doesNotMatch(personalMode, /\bcursor\b|\.cursor|AskQuestion|create-skill|unslop|agent-transcripts|poteto-mode/i, 'Mode must not require Cursor-specific tools, skills, or folders');
  const askWorkingStyleRoute = askSkill.split(/\r?\n/).find((line) => /working style.*`\/evolve`/i.test(line));
  assert.ok(askWorkingStyleRoute, 'ask-hanster/SKILL.md routing list must route working-style skill requests to /evolve');
  const personalModeStep5 = personalMode.split(/\r?\n/).find((line) => /^5\.\s/.test(line));
  assert.ok(personalModeStep5, 'Personal Working-Style Mode must define step 5');
  assert.match(personalModeStep5, /when the skill folder lives in a git repository.*branch or PR/i, 'Mode step 5 must scope the branch/PR rule to a git repository');
  assert.match(personalModeStep5, /user-scope.*outside a git repository.*write the file only after the user approves the draft/i, 'Mode step 5 must write user-scope files outside a git repo only after user approval');
  assert.match(personalModeStep5, /do not create a new (?:git )?repo(?:sitory)? or branch/i, 'Mode step 5 must not create a new repo or branch in user scope');
  assert.doesNotMatch(personalModeStep5, /~\/\.claude|~\/\.codex|~\/\.gemini|\.cursor/i, 'Mode step 5 must stay agent-neutral');
  const evolveClosingMatch = evolveSkill.match(/## Closing\b[\s\S]*$/);
  assert.ok(evolveClosingMatch, 'evolve/SKILL.md must end with a shared Closing section');
  const evolveClosing = evolveClosingMatch[0];
  assert.match(evolveClosing, /gate flow.*sections 1–4/i, 'Shared closing must cover the gate flow (sections 1–4)');
  assert.match(evolveClosing, /Personal Working-Style Mode/i, 'Shared closing must cover Personal Working-Style Mode');
  assert.match(evolveClosing, /`Next: \/launch`/, 'Shared closing must keep Next: /launch handoff');
  assert.match(evolveClosing, /`Next: Done`/, 'Shared closing must keep Next: Done handoff');
  const evolveSec3Match = evolveSkill.match(/## 3\.[\s\S]*?(?=## 4\.)/);
  assert.ok(evolveSec3Match, 'evolve/SKILL.md must contain section 3 before section 4');
  assert.match(evolveSec3Match[0], /skill trigger test/i, 'Section 3 must link the skill trigger test');
  assert.match(evolveSec3Match[0], /rule ablation test/i, 'Section 3 must link the rule ablation test');

  const triggerSec = evolveEvalMode.match(/## 1\. Skill Trigger Test[\s\S]*?(?=## 2\.)/)?.[0] || '';
  assert.match(triggerSec, /should-trigger requests and similar near-miss requests that must not load the skill/i);
  assert.match(triggerSec, /check for route collisions where two or more skills claim the same request/i);
  assert.match(triggerSec, /all skills in `skills\/` at once, not one skill alone/i);
  assert.match(triggerSec, /real user requests from older sessions via \[session-sources\.md\]/i);
  assert.match(triggerSec, /count three misses: missed should-trigger requests, false triggers, and route collisions/i);
  assert.match(triggerSec, /recommend keeping the new description only if none of the three goes up and at least one goes down; otherwise recommend discarding it/i);
  assert.match(triggerSec, /for a brand-new skill, compare against the suite without that skill/i);
  assert.match(triggerSec, /show the trigger test result as part of the proposal in `\/evolve` section 4, and apply or keep the description only after the user's explicit approval/i);
  assert.match(triggerSec, /extra agent runs this test needs require quota approval first/i);
  assert.doesNotMatch(triggerSec, /do(?:es)? not require quota approval|no quota approval/i);
  assert.doesNotMatch(triggerSec, /may load/i);
  assert.doesNotMatch(triggerSec, /\beither\b/i);
  assert.doesNotMatch(triggerSec, /\b\d+ shipped skills\b/i);
  assert.match(evolveSkill, /^\*License, modifications & credits:.*anthropics\/skills.*Apache-2\.0.*bmad-eval.*NOTICE\.md.*\*$/m, 'evolve/SKILL.md must carry the license and modification footer for the adapted trigger test idea');
  const notice = readFileSync(join(REPO_ROOT, 'NOTICE.md'), 'utf8');
  const anthropicNotice = notice.match(/### `anthropics\/skills` \(`skill-creator`\)[\s\S]*?(?=\n### |\nNo endorsement)/);
  assert.ok(anthropicNotice, 'NOTICE.md must credit anthropics/skills skill-creator');
  assert.match(anthropicNotice[0], /\*\*Copyright:\*\* `Copyright 2026 Anthropic, PBC\.`/, 'anthropics/skills NOTICE entry must keep its copyright line');
  assert.match(anthropicNotice[0], /\*\*License:\*\* Apache-2\.0/, 'anthropics/skills NOTICE entry must state Apache-2.0');
  const bmadNotice = notice.match(/- \*\*`bmad-code-org\/BMAD-METHOD` \(`bmad-eval`\)\*\*[\s\S]*?(?=\n- \*\*|\n\n)/);
  assert.ok(bmadNotice, 'NOTICE.md must credit BMAD-METHOD bmad-eval');
  assert.match(bmadNotice[0], /Copyright \(c\) 2025 BMad Code, LLC/, 'BMAD NOTICE entry must keep its copyright line');
  assert.match(bmadNotice[0], /LICENSE is MIT/, 'BMAD NOTICE entry must state MIT');

  const ablationSec = evolveEvalMode.match(/## 2\. Rule Ablation Test[\s\S]*?(?=## 3\.)/)?.[0] || '';
  assert.match(ablationSec, /only when the user asks for it.*only after the number of runs and their estimated cost are approved/i);
  assert.match(ablationSec, /replay the user's real tasks, mined from old sessions via \[session-sources\.md\]\(\.\/session-sources\.md\), not invented ones/i);
  assert.match(ablationSec, /on the weakest model the user actually runs; ask the user which models they run if it is not known/i);
  assert.match(ablationSec, /score each rule separately by comparing the same task with the rule and without it/i);
  assert.match(ablationSec, /report results in separate categories, and keep `untested` \(no task exercised the rule\) apart from `no difference`/i);
  assert.match(ablationSec, /a rule that is violated both with and without it becomes a hook or a test, per the gate ladder in `\/evolve` section 2; it is not deleted/i);
  assert.match(ablationSec, /removing a rule is only a proposal, presented in `\/evolve` section 4 and applied only after the user's explicit approval/i);
  assert.doesNotMatch(ablationSec, /without (?:user |quota )?approval|may skip quota|skip(?:ping)? (?:the )?quota/i);
  assert.doesNotMatch(ablationSec, /delete the rule|remove the rule automatically|automatically (?:delete|remove)/i);
  assert.doesNotMatch(ablationSec, /invented tasks are|made-up tasks/i);
  assert.match(ablationSec, /build the no-rule variant in a temporary copy or worktree outside the repo, and never edit the real rule files \(`AGENTS\.md` and rules files\) during the test/i);
  assert.doesNotMatch(ablationSec, /edit `?AGENTS\.md`? directly|remove the rule from the real file|edit the real (?:rule )?files? (?:in place|directly)/i);
  assert.match(evolveSkill, /^\*License, modifications & credits:.*coleam00\/skills.*ablate-ai-layer.*\(MIT\).*NOTICE\.md.*\*$/m, 'evolve/SKILL.md footer must name coleam00/skills ablate-ai-layer (MIT)');
  const coleNotice = notice.match(/- \*\*`coleam00\/skills` \(`ablate-ai-layer`\)\*\*[\s\S]*?(?=\n- \*\*|\n\n)/);
  assert.ok(coleNotice, 'NOTICE.md must credit coleam00/skills ablate-ai-layer');
  assert.match(coleNotice[0], /502ed5557c482435bb732397a75de129950ab4cf/, 'coleam00 NOTICE entry must link the pinned source commit');
  assert.match(coleNotice[0], /\*\*Copyright:\*\* `Copyright \(c\) 2026 Cole Medin`/, 'coleam00 NOTICE entry must keep its copyright line');
  assert.match(coleNotice[0], /adapted and rewritten in Hanster's own words, no text copied/, 'coleam00 NOTICE entry must state adapted and rewritten, no text copied');
  assert.match(coleNotice[0], /License checked 2026-12-29: repository LICENSE is MIT/, 'coleam00 NOTICE entry must state MIT and the check date');
  const phaseBoundaries = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/phase-boundaries.md'), 'utf8');
  assert.match(phaseBoundaries, /screenshot sweeps/i);
  assert.match(phaseBoundaries, /parallel headless agent CLI/i);
  assert.match(phaseBoundaries, /## Pause Safely/, 'phase-boundaries.md must include Pause Safely');
  assert.match(phaseBoundaries, /`wip:` commit/i, 'Pause Safely must direct a wip: commit for unfinished edits');
});

await test('win32 uninstall removes the copied global rule, and all skill docs pass strict public hygiene', () => {
  // Windows copy-fallback uninstall (simulated via platform override)
  const winRunner = createInstallRunner();
  const { home: winHome } = winRunner;
  try {
    const ruleDest = join(winHome, '.codex/AGENTS.md');
    mkdirSync(join(winHome, '.codex'), { recursive: true });
    writeFileSync(ruleDest, readFileSync(join(REPO_ROOT, 'rules/AGENTS.md'), 'utf8'));
    winRunner.runInstall({ agents: ['codex'], uninstall: true, withGlobalRule: true, platform: 'win32' });
    assert.equal(existsSync(ruleDest), false, 'win32 uninstall must remove copied global rule matching rules/AGENTS.md');
  } finally {
    winRunner.cleanup();
  }

  // Public strict hygiene scan covers ALL shipped skill markdown files (not only recast)
  const mdFiles = [];
  const walkMd = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) walkMd(full);
      else if (ent.isFile() && ent.name.endsWith('.md')) mdFiles.push(full);
    }
  };
  walkMd(join(REPO_ROOT, 'skills'));
  assert.ok(mdFiles.length >= 25, `Expected all shipped skill docs to be scanned, found ${mdFiles.length}`);
  for (const full of mdFiles) {
    const rel = full.slice(REPO_ROOT.length + 1).replace(/\\/g, '/');
    const res = scanPrivacy(readFileSync(full, 'utf8'), { strictPublic: true, sourcePath: rel });
    assert.equal(res.ok, true, `Strict public hygiene failed on ${rel}: ${JSON.stringify(res.blocking)}`);
  }
});

await test('scripts/install.mjs executes CLI properly when invoked through a symlink', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-install-link-'));
  try {
    const linkPath = join(scratch, 'install-link.mjs');
    symlinkSync(join(REPO_ROOT, 'scripts/install.mjs'), linkPath);
    const res = spawnSync(process.execPath, [linkPath, '--help'], { encoding: 'utf8' });
    assert.equal(res.status, 0, `Symlinked install.mjs --help should exit 0:\n${res.stderr}`);
    assert.match(res.stdout, /Usage: node scripts\/install\.mjs/, 'Symlinked install.mjs must run CLI rather than silently no-op');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test('headless-batch plans without running anything, validates caps, and enforces cost/missing-cost stops with a fake claude stub', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hanster-batch-'));
  try {
    const batchFile = join(dir, 'batch.json');
    const writeBatch = (obj) => writeFileSync(batchFile, JSON.stringify(obj));

    // Rejects non-claude agent, over-cap sessions, over-cap cost, estimate > budget
    writeBatch({ sessions: [{ agent: 'codex', prompt: 'hi', estimateUsd: 0.5, budgetUsd: 1, cwd: dir }] });
    assert.throws(
      () => planBatch(['--batch', batchFile, '--max-sessions', '1', '--max-cost-usd', '2', '--timeout-min', '1'], dir),
      /does not report a dollar cost/
    );

    writeBatch({
      sessions: [
        { name: 'one', prompt: 'first', estimateUsd: 0.5, budgetUsd: 1, cwd: dir },
        { name: 'two', prompt: 'second', estimateUsd: 0.5, budgetUsd: 1, cwd: dir },
      ],
    });
    assert.throws(
      () => planBatch(['--batch', batchFile, '--max-sessions', '1', '--max-cost-usd', '5', '--timeout-min', '1'], dir),
      /above --max-sessions/
    );
    assert.throws(
      () => planBatch(['--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '1.5', '--timeout-min', '1'], dir),
      /above --max-cost-usd/
    );

    // Supports both --flag value and --flag=value
    const plan = planBatch([`--batch=${batchFile}`, '--max-sessions=2', '--max-cost-usd', '2', '--timeout-min=1'], dir);
    assert.match(planSummary(plan), /2 headless Claude session\(s\)/);

    // CLI `plan` succeeds even with empty PATH and creates no results directory
    const planOut = execFileSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/headless-batch.mjs'), 'plan', '--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '2', '--timeout-min', '1'],
      { encoding: 'utf8', env: { ...process.env, PATH: '' } }
    );
    assert.match(planOut, /2 headless Claude session\(s\)/);
    assert.equal(existsSync(`${batchFile}.results`), false, 'plan must never create results dir or run anything');

    // Fake claude stub in a private bin dir proves sequential execution and cost-cap enforcement without touching any real CLI
    const fakeBin = join(dir, 'fake-bin');
    mkdirSync(fakeBin, { recursive: true });
    const fakeJs = join(fakeBin, 'fake-claude.mjs');
    writeFileSync(
      fakeJs,
      'process.stdin.resume();\n' +
        'process.stdin.on("end", () => {\n' +
        '  const mode = process.env.FAKE_CLAUDE_MODE || "ok";\n' +
        '  if (mode === "nocost") { console.log("not json"); process.exit(0); }\n' +
        '  const cost = Number(process.env.FAKE_CLAUDE_COST || "0.4");\n' +
        '  const subtype = process.env.FAKE_CLAUDE_SUBTYPE || undefined;\n' +
        '  console.log(JSON.stringify({ type: "result", total_cost_usd: cost, is_error: false, ...(subtype ? { subtype } : {}) }));\n' +
        '});\n'
    );
    if (process.platform === 'win32') {
      writeFileSync(join(fakeBin, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${fakeJs}" %*\r\n`);
    } else {
      const shBin = join(fakeBin, 'claude');
      writeFileSync(shBin, `#!/bin/sh\nexec "${process.execPath}" "${fakeJs}" "$@"\n`);
      chmodSync(shBin, 0o755);
    }

    const logs = [];
    const okRes = await runBatch(plan, { env: { PATH: fakeBin, FAKE_CLAUDE_COST: '0.4' }, log: (m) => logs.push(m) });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.started, 2);
    assert.equal(okRes.skipped, 0);
    assert.ok(Math.abs(okRes.spentUsd - 0.8) < 1e-6);

    // Exhausting cost cap on session 1 skips session 2
    const cappedRes = await runBatch(plan, { env: { PATH: fakeBin, FAKE_CLAUDE_COST: '2.0' }, log: () => {} });
    assert.equal(cappedRes.ok, false);
    assert.equal(cappedRes.started, 1);
    assert.equal(cappedRes.skipped, 1);
    assert.match(cappedRes.halted, /cost cap is used up/);

    // Session reporting more than its per-session budget (1.2 > 1.0) halts and refuses further sessions even while total < maxCostUsd (2.0)
    const overBudgetRes = await runBatch(plan, { env: { PATH: fakeBin, FAKE_CLAUDE_COST: '1.2' }, log: () => {} });
    assert.equal(overBudgetRes.ok, false);
    assert.equal(overBudgetRes.started, 1);
    assert.equal(overBudgetRes.skipped, 1);
    assert.match(overBudgetRes.halted, /exceeding its \$1\.00 per-session budget/);

    // Exceeding total cost cap even on a single-session batch marks the run failed/halted
    const singlePlan = planBatch(
      ['--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '2', '--timeout-min', '1'],
      dir
    );
    singlePlan.sessions = singlePlan.sessions.slice(0, 1);
    const overCapSingleRes = await runBatch(singlePlan, { env: { PATH: fakeBin, FAKE_CLAUDE_COST: '2.5' }, log: () => {} });
    assert.equal(overCapSingleRes.ok, false);
    assert.equal(overCapSingleRes.started, 1);
    assert.match(overCapSingleRes.halted, /cost cap is exceeded/);

    // Missing cost report halts immediately after session 1
    const noCostRes = await runBatch(plan, { env: { PATH: fakeBin, FAKE_CLAUDE_MODE: 'nocost' }, log: () => {} });
    assert.equal(noCostRes.ok, false);
    assert.equal(noCostRes.started, 1);
    assert.equal(noCostRes.skipped, 1);
    assert.match(noCostRes.halted, /reported no cost/);

    // Non-TTY `run` without --approved refuses to start anything
    rmSync(`${batchFile}.results`, { recursive: true, force: true });
    const unapprovedRun = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/headless-batch.mjs'), 'run', '--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '2', '--timeout-min', '1'],
      { encoding: 'utf8', env: { ...process.env, PATH: fakeBin, FAKE_CLAUDE_COST: '0.4' } }
    );
    assert.equal(unapprovedRun.status, 2, 'Non-TTY run without --approved must exit 2');
    assert.match(unapprovedRun.stderr, /--approved/, 'Non-TTY run without --approved must explain the required flag');
    assert.equal(existsSync(`${batchFile}.results`), false, 'Unapproved non-TTY run must not create results dir or start sessions');

    // Non-TTY `run` with --approved executes cleanly against fakeBin
    const approvedRun = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/headless-batch.mjs'), 'run', '--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '2', '--timeout-min', '1', '--approved'],
      { encoding: 'utf8', env: { ...process.env, PATH: fakeBin, FAKE_CLAUDE_COST: '0.4' } }
    );
    assert.equal(approvedRun.status, 0, `Approved non-TTY run should succeed:\n${approvedRun.stderr}\n${approvedRun.stdout}`);
    assert.equal(existsSync(`${batchFile}.results`), true, 'Approved non-TTY run should write results');

    // Batch stopped by total cost cap (--max-cost-usd) must exit non-zero
    const totalCapRun = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/headless-batch.mjs'), 'run', '--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '2', '--timeout-min', '1', '--approved'],
      { encoding: 'utf8', env: { ...process.env, PATH: fakeBin, FAKE_CLAUDE_COST: '2.0' } }
    );
    assert.equal(totalCapRun.status, 1, `Batch stopped by total cost cap must exit 1:\n${totalCapRun.stdout}\n${totalCapRun.stderr}`);
    assert.match(totalCapRun.stdout, /Stopped:.*cost cap is used up/);

    // Batch stopped by per-session budgetUsd overrun must exit non-zero
    const sessionBudgetRun = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/headless-batch.mjs'), 'run', '--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '2', '--timeout-min', '1', '--approved'],
      { encoding: 'utf8', env: { ...process.env, PATH: fakeBin, FAKE_CLAUDE_COST: '1.2' } }
    );
    assert.equal(sessionBudgetRun.status, 1, `Batch stopped by per-session budget must exit 1:\n${sessionBudgetRun.stdout}\n${sessionBudgetRun.stderr}`);
    assert.match(sessionBudgetRun.stdout, /Stopped:.*per-session budget/);

    // Session stopped by Claude --max-budget-usd (subtype: error_max_budget_usd, is_error: false, exit 0) must exit non-zero
    const maxBudgetSubtypeRun = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/headless-batch.mjs'), 'run', '--batch', batchFile, '--max-sessions', '2', '--max-cost-usd', '2', '--timeout-min', '1', '--approved'],
      { encoding: 'utf8', env: { ...process.env, PATH: fakeBin, FAKE_CLAUDE_COST: '0.95', FAKE_CLAUDE_SUBTYPE: 'error_max_budget_usd' } }
    );
    assert.equal(maxBudgetSubtypeRun.status, 1, `Batch with error_max_budget_usd subtype must exit 1:\n${maxBudgetSubtypeRun.stdout}\n${maxBudgetSubtypeRun.stderr}`);
    assert.match(maxBudgetSubtypeRun.stdout, /FAILED \(error_max_budget_usd\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await runSuiteContractTests({ test, REPO_ROOT });

const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.error(`\n${failed.length} of ${results.length} tests failed.`);
  process.exit(1);
}
console.log(`\nAll ${results.length} Hanster Suite tests passed.`);
