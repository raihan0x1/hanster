#!/usr/bin/env node
// Behavioral tests for the Hanster Suite: check-suite, codebase-map, dual-protocol guard hooks, and 4-agent installer.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import hansterGuards, { checkOpenCodeTool } from '../hooks/opencode-guards.mjs';
import { checkDeleteOutsideEvent } from '../hooks/guard-delete-outside.mjs';
import { checkHeadlessAgentsEvent } from '../hooks/guard-headless-agents.mjs';
import { checkInstallIsolationEvent } from '../hooks/guard-install-isolation.mjs';
import { checkProtectedPushEvent } from '../hooks/guard-protected-push.mjs';
import { checkSecretsEvent } from '../hooks/guard-secrets.mjs';
import { checkWslDiskEvent } from '../hooks/guard-wsl-disk.mjs';
import {
  analyzeShellCommand as directAnalyzeShellCommand,
  analyzeWordExpansion as directAnalyzeWordExpansion,
  extractCodeCalls as directExtractCodeCalls,
  extractHeredocs as directExtractHeredocs,
  extractRedirections as directExtractRedirections,
  findRuntimeScriptArg as directFindRuntimeScriptArg,
  normalizeBinName as directNormalizeBinName,
  resolveScriptFile as directResolveScriptFile,
  splitPipeline as directSplitPipeline,
  splitStatements as directSplitStatements,
  tokenizeBalancedWords as directTokenizeBalancedWords,
  unwrapSegment as directUnwrapSegment,
} from '../hooks/lib/analyzer.mjs';
import {
  detectExplicitClient as directDetectExplicitClient,
  isMainModule as directIsMainModule,
} from '../hooks/lib/io.mjs';
import {
  findShellCArg as directFindShellCArg,
  unquotePathWord as directUnquotePathWord,
} from '../hooks/lib/legacy-tokenizer.mjs';
import {
  analyzeShellCommand,
  analyzeWordExpansion,
  extractCodeCalls,
  extractEmbeddedSubstitutions,
  extractHeredocs,
  extractRedirections,
  extractStringLiterals,
  isMainModule,
  isShellTool,
  normalizeBinName,
  parseGitInvocation,
  resolveScriptFile,
  splitPipeline,
  splitStatements,
  tokenizeBalancedWords,
  tokenizeShellWords,
  unquotePathWord,
  unwrapSegment,
} from '../hooks/lib.mjs';
import { scanPrivateData } from './private-data.mjs';
import { checkSuite, findDuplicateJsonKeys } from './check-suite.mjs';
import { buildCodebaseMap } from '../scripts/codebase-map.mjs';
import { planBatch, planSummary, runBatch } from '../scripts/headless-batch.mjs';
import { proveInstallIsolation } from './lib/install-regression.mjs';
import { createInstallRunner } from './lib/install-test-runner.mjs';
import { detectTools, formatReport, readCodexQuota, recommend } from '../skills/ask-hanster/scripts/model-router.mjs';
import { scanPrivacy } from '../skills/recast/scripts/privacy-gate.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
// Push cases need a repo without `hanster.allowMainPush`; the maintainer may have opted this checkout in.
const GUARDED_REPO = mkdtempSync(join(tmpdir(), 'hanster-guarded-'));
execFileSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: GUARDED_REPO });
process.on('exit', () => rmSync(GUARDED_REPO, { recursive: true, force: true }));
// Hooks read the client from the environment, so a run started inside Codex or Claude would skew client detection tests.
for (const key of Object.keys(process.env)) {
  if (/^(?:CODEX_|CLAUDE_PROJECT_DIR$|CLAUDE_CODE_ENTRYPOINT$|CLAUDECODE$|HANSTER_HOOK_CLIENT$)/.test(key)) {
    delete process.env[key];
  }
}
// Keep suite fixtures independent of per-machine privacy rules and CI secrets.
for (const key of ['HANSTER_PRIVATE_DATA', 'HANSTER_PRIVATE_DATA_2', 'HANSTER_PRIVATE_DATA_3', 'HANSTER_PRIVATE_DATA_4']) {
  delete process.env[key];
}
process.env.XDG_CONFIG_HOME = join(GUARDED_REPO, 'config');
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

function runHook(scriptRel, payload, envExtra = {}, extraArgs = []) {
  const env = { ...process.env };
  // Keep hook tests hermetic with respect to inherited USERPROFILE.
  if (process.platform === 'win32') env.USERPROFILE = userInfo().homedir;
  else delete env.USERPROFILE;
  for (const [k, v] of Object.entries(envExtra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const out = execFileSync(process.execPath, [join(REPO_ROOT, scriptRel), ...extraArgs], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env,
  });
  return JSON.parse(out.trim());
}

console.log('Running Hanster Suite tests...');

await test('check-suite invariants pass on repository', () => {
  const res = checkSuite(REPO_ROOT);
  assert.equal(res.ok, true, `Errors:\n${res.errors.join('\n')}`);
  assert.deepEqual(res.shipped, [
    'ask-hanster', 'blueprint', 'canvas', 'checkup', 'compass', 'evolve', 'forge',
    'launch', 'prove', 'recast', 'repro', 'setup-hanster', 'slice',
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

await test('codebase-map extracts multi-language symbols, prioritizes shared dirs, and skips tests/node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hanster-map-'));
  try {
    mkdirSync(join(dir, 'src/app'), { recursive: true });
    mkdirSync(join(dir, 'src/identity'), { recursive: true });
    mkdirSync(join(dir, 'src/entitlements'), { recursive: true });
    mkdirSync(join(dir, 'src/utils'), { recursive: true });
    mkdirSync(join(dir, 'src/domain'), { recursive: true });
    mkdirSync(join(dir, 'src/entities'), { recursive: true });
    mkdirSync(join(dir, 'src/features'), { recursive: true });
    mkdirSync(join(dir, 'node_modules/pkg'), { recursive: true });
    mkdirSync(join(dir, 'tests'), { recursive: true });

    writeFileSync(join(dir, 'src/app/page.ts'), 'export function AppPage() {}\n');
    writeFileSync(join(dir, 'src/app/paymentItem.ts'), 'export function renderPaymentItem() {}\n');
    writeFileSync(join(dir, 'src/identity/session.ts'), 'export function loadIdentity() {}\n');
    writeFileSync(join(dir, 'src/entitlements/plan.ts'), 'export function checkEntitlement() {}\n');
    writeFileSync(join(dir, 'src/utils/format.ts'), 'export function formatMoney(n: number) { return String(n); }\nexport const CURRENCY = "IDR";\n');
    writeFileSync(join(dir, 'src/domain/order.ts'), 'export class Order {}\nexport function orderTotal() { return 0; }\n');
    writeFileSync(join(dir, 'src/entities/user.ts'), 'export class UserEntity {}\n');
    writeFileSync(join(dir, 'src/features/orders.py'), 'def create_order(items):\n    pass\nclass OrderRepo:\n    pass\n');
    writeFileSync(join(dir, 'src/features/engine.rs'), 'pub fn compute_total() {}\npub struct Cart {}\npub(crate) fn internal_helper() {}\n');
    mkdirSync(join(dir, '.recast/mockups'), { recursive: true });
    writeFileSync(join(dir, '.recast/mockups/preview.js'), 'export function shouldSkipRecastMockup() {}\n');
    writeFileSync(join(dir, 'node_modules/pkg/index.js'), 'export function shouldSkipVendor() {}\n');
    writeFileSync(join(dir, 'tests/order.test.ts'), 'export function shouldSkipTest() {}\n');

    const map = buildCodebaseMap(dir);
    assert.match(map, /src\/utils\/: formatMoney, CURRENCY/);
    assert.match(map, /src\/domain\/: Order, orderTotal/);
    assert.match(map, /src\/entities\/: UserEntity/);
    const featLine = map.split('\n').find((l) => l.startsWith('src/features/:')) || '';
    for (const sym of ['create_order', 'OrderRepo', 'compute_total', 'Cart', 'internal_helper']) {
      assert.match(featLine, new RegExp(`\\b${sym}\\b`), `Expected ${sym} in "${featLine}"`);
    }
    assert.doesNotMatch(map, /shouldSkipVendor/);
    assert.doesNotMatch(map, /shouldSkipTest/);
    assert.doesNotMatch(map, /shouldSkipRecastMockup/);
    for (const shared of ['src/domain/', 'src/entities/', 'src/utils/']) {
      for (const nonShared of ['src/app/', 'src/entitlements/', 'src/identity/', 'src/features/']) {
        assert.ok(
          map.indexOf(shared) < map.indexOf(nonShared),
          `Expected ${shared} to appear before non-shared ${nonShared}`
        );
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('guard-secrets blocks sensitive files and allows safe templates in BOTH Antigravity and Claude/Codex protocols', () => {
  // Antigravity Read .env -> deny
  const agyEnv = runHook('hooks/guard-secrets.mjs', {
    conversationId: 'c1',
    cwd: REPO_ROOT,
    toolCall: { name: 'read_file', args: { Path: '/app/.env.local' } },
  });
  assert.equal(agyEnv.decision, 'deny');

  // Antigravity Read .env.example -> allow ({})
  const agyExample = runHook('hooks/guard-secrets.mjs', {
    conversationId: 'c1',
    cwd: REPO_ROOT,
    toolCall: { name: 'read_file', args: { Path: '/app/.env.example' } },
  });
  assert.deepEqual(agyExample, {});

  // Claude Code Bash cat ~/.ssh/id_ed25519 -> deny
  const ccSsh = runHook('hooks/guard-secrets.mjs', {
    cwd: REPO_ROOT,
    tool_name: 'Bash',
    tool_input: { command: 'cat ~/.ssh/id_ed25519' },
  });
  assert.equal(ccSsh.hookSpecificOutput?.permissionDecision, 'deny');

  // Claude Code Bash cat .env -> deny
  const ccEnv = runHook('hooks/guard-secrets.mjs', {
    cwd: REPO_ROOT,
    tool_name: 'Bash',
    tool_input: { command: 'cat .env | head -5' },
  });
  assert.equal(ccEnv.hookSpecificOutput?.permissionDecision, 'deny');

  // Inline python/node script reading .env -> deny; .env.example -> allow
  const pyEnv = runHook('hooks/guard-secrets.mjs', {
    cwd: REPO_ROOT,
    tool_name: 'Bash',
    tool_input: { command: "python3 -c \"print(open('.env').read())\"" },
  });
  assert.equal(pyEnv.hookSpecificOutput?.permissionDecision, 'deny');

  const nodeEnv = runHook('hooks/guard-secrets.mjs', {
    cwd: REPO_ROOT,
    tool_name: 'Bash',
    tool_input: { command: "node -e \"fs.readFileSync('.env.local')\"" },
  });
  assert.equal(nodeEnv.hookSpecificOutput?.permissionDecision, 'deny');

  const pyExample = runHook('hooks/guard-secrets.mjs', {
    cwd: REPO_ROOT,
    tool_name: 'Bash',
    tool_input: { command: "python3 -c \"open('.env.example').read()\"" },
  });
  assert.deepEqual(pyExample, {});

  // Claude Code Bash normal test run -> allow
  const ccNormal = runHook('hooks/guard-secrets.mjs', {
    cwd: REPO_ROOT,
    tool_name: 'Bash',
    tool_input: { command: 'npm test' },
  });
  assert.deepEqual(ccNormal, {});

  // Malformed stdin fails open
  const malformed = runHook('hooks/guard-secrets.mjs', '{not json');
  assert.deepEqual(malformed, {});
});

await test('guard-secrets protects agent login files, patches, and every file tool name, but not harmless auth.json files', () => {
  const check = (toolName, fields) => checkSecretsEvent({ toolName, command: '', filePath: '', cwd: '/work/repo', ...fields });
  for (const filePath of [
    '/u/.codex/auth.json',
    '/u/.codex/profiles/work/auth.json',
    '/u/.gemini/oauth_creds.json',
    '/u/.gemini/antigravity-cli/antigravity-oauth-token',
    '/u/.claude/.credentials.json',
    '/u/.local/share/opencode/auth.json',
    '/u/.config/opencode/service.json',
  ]) {
    assert.ok(check('Read', { filePath }), `Expected deny for: ${filePath}`);
    assert.ok(check('Bash', { command: `jq . ${filePath}` }), `Expected deny for: jq ${filePath}`);
  }
  for (const filePath of ['src/locales/en/auth.json', 'packages/api/service.json', '/u/.config/opencode/opencode.jsonc']) {
    assert.equal(check('Read', { filePath }), null, `Expected allow for: ${filePath}`);
  }
  for (const tool of ['grep_search', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']) {
    assert.ok(check(tool, { filePath: '/app/.env' }), `Expected deny for Antigravity tool: ${tool}`);
  }
  const patch = (file) => `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch`;
  assert.ok(check('apply_patch', { command: patch('apps/web/.env.local') }));
  assert.equal(check('apply_patch', { command: patch('docs/setup.md').replace('+b', '+copy .env.example to .env') }), null);

  // OpenCode routes through the same check: shell, read/grep paths, and patches
  assert.match(checkOpenCodeTool('shell', { command: 'cat .env' }, '/work/repo', {}), /guard-secrets/);
  assert.match(checkOpenCodeTool('read', { path: '.env' }, '/work/repo', {}), /guard-secrets/);
  assert.match(checkOpenCodeTool('grep', { pattern: 'KEY', path: '.env.local' }, '/work/repo', {}), /guard-secrets/);
  assert.match(checkOpenCodeTool('patch', { patchText: patch('.env') }, '/work/repo', {}), /guard-secrets/);
  assert.equal(checkOpenCodeTool('patch', { patchText: patch('.env.example') }, '/work/repo', {}), null);
});

await test('guard-secrets allows jq fields named key but still blocks key files around the same commands', () => {
  const check = (command) => checkSecretsEvent({ toolName: 'Bash', command, filePath: '', cwd: '/work/repo' });
  const note = (header, after = '') => `${header}\nThe jq field is \`.key\`, for example .licenseInfo.key\nEOF${after}`;
  for (const cmd of [
    `gh repo list --json licenseInfo --jq '.[]|(.licenseInfo.key // "none")'`,
    `gh repo list --json licenseInfo --jq='.[].licenseInfo.key'`,
    `rtk gh api repos/o/r -q .license.key`,
    `jq -r '.sec|to_entries|map(select(.value=="enabled").key)|join("+")' repo.json`,
    `jq .key data.json`,
    `jq --arg a b --indent 2 '.items[].key' data.json | sort`,
    note(`cat > notes.md <<'EOF'`),
    note(`cat <<'EOF' >> "docs/notes.md"`, '\ngit status'),
  ]) {
    assert.equal(check(cmd), null, `Expected allow for: ${cmd}`);
  }
  for (const cmd of [
    'cat server.key',
    'cat ~/.ssh/id_ed25519',
    `cat certs/server.key | jq -R '.'`,
    `jq -R '.key' server.key`,
    `jq -R '.key' < server.key`,
    `jq -n --rawfile k server.key '$k'`,
    `jq -Rf prog.jq server.key`,
    'jq -R "$(cat server.key)" data.json',
    `jq '.a'"$(cat server.key)" data.json`,
    `gh api x --jq '.key'; cat server.key`,
    `gh api x --input server.key --jq '.key'`,
    `bash -c "jq .key a.json; cat server.key"`,
    note(`cat > notes.md <<'EOF'`, '\ncat server.key'),
    note(`cat > notes.md <<'EOF'`, '\nbash notes.md'),
    note(`cat > run.sh <<'EOF'`),
    `cat > notes.md <<EOF\n$(cat server.key)\nEOF`,
    `cat > notes.md <<<'EOF'\ncat server.key\nEOF`,
    `cat > notes.md <<'EOF'\nEOF\ncat server.key\nEOF`,
  ]) {
    assert.ok(check(cmd), `Expected deny for: ${cmd}`);
  }
});

await test('guard-secrets allows unquoted .key property access in inline code/script heredocs while still blocking real .key and .env reads', () => {
  const check = (command) => checkSecretsEvent({ toolName: 'Bash', command, filePath: '', cwd: '/work/repo' });
  const allowed = [
    `bun --preload ./scripts/preload-env.cjs -e '\nfor (const o of out.Contents ?? []) localMap.set(o.Key, o.Size ?? 0);\nconsole.log(localMap.size);\n'`,
    `node -e 'const keys = items.map(o => o.key); console.log(keys.sort());'`,
    `node -e 'el.addEventListener("keydown", e => { if (e.key === "Escape") close(); });'`,
    `node -e 'console.log(items[0].key, getObj().key)'`,
    `node -pe 'o.key'`,
    `node --input-type module -e 'console.log(o.key)'`,
    `node --eval='console.log(o.key)'`,
    `node --print='o.key'`,
    `deno eval 'console.log(o.key)'`,
    `python3 -c 'print([item.key for item in rows])'`,
    `node -e "// don't break\nconsole.log(o.key)"`,
    `python3 -c "# don't break\nprint(o.key)"`,
    `node <<'EOF'\n// don't mutate\nconsole.log(o.key, (o.size / 1024 / 1024).toFixed(2));\nEOF`,
    `bun <<'EOF'\nconst s = \`prefix=\${o.key}\`;\nconsole.log(o.Key);\nEOF`,
    `python3 <<'EOF'\n# user's items\nprint([x.key for x in rows])\nEOF`,
    `ardia browse script --close --out "$OUT" <<'EOF'\n// user's objects\nfor (const o of data.objects || []) { allObjects.push({ key: o.key, size: o.size }); }\nEOF`,
    `bash -euo pipefail -c 'node -e "console.log(o.key)"'`,
    `sh -c -- 'node -e "console.log(o.key)"'`,
    `# don't fail on shell comment\nnode -e 'console.log(o.key)'`,
    String.raw`rtk bypass sh -c '
OUT="/tmp/s3.json"
ardia browse script --close --out "$OUT" <<'\''EOF'\''
allObjects.push({ key: o.key, size: o.size });
EOF
bun -e '\''
for (const o of items) map.set(o.Key, o.Size);
'\'' "$OUT"
'`,
  ];
  for (const cmd of allowed) {
    assert.equal(check(cmd), null, `Expected allow for inline property access: ${cmd}`);
  }
  assert.equal(
    checkOpenCodeTool('shell', { workdir: '/tmp/app', command: "node <<'EOF'\nconsole.log(o.key)\nEOF" }, '/work/repo', {}),
    null,
    'Expected OpenCode workdir + node heredoc with o.key to be allowed'
  );

  const denied = [
    `bun -e 'import fs from "node:fs"; console.log(fs.readFileSync(".env", "utf8"));'`,
    `bun -e 'import fs from "node:fs"; console.log(fs.readFileSync("o.Key", "utf8"));'`,
    `node -e 'fs.readFileSync("o.key", "utf8")'`,
    `node -e "fs.readFileSync('./certs/server.key', 'utf8')"`,
    `node -e 'require("child_process").execSync("cat o.key")'`,
    `node -e 'console.log(o.key)' server.key`,
    `node -e "$(cat server.key)"`,
    `python3 -c 'print(open("o.key").read())'`,
    `ardia browse script <<'EOF'\nreturn await fetch("server.key");\nEOF`,
    `node <<EOF\n$(cat server.key)\nEOF`,
    `sh -c 'cat o.key'`,
    `sh -c 'echo ok' < .env`,
    `sh -c 'cat "$1"' _ server.key`,
    String.raw`rtk bypass sh -c 'bun -e '\''fs.readFileSync("o.Key")'\'''`,
    // Compound heredoc header & quoted heredoc tag bypasses
    `node -v; sh <<'EOF'\ncat server.key\nEOF`,
    `node -e 0 && sh <<'EOF'\ncat server.key\nEOF`,
    `node -e "console.log('<<\\"EOF\\"')"\ncat server.key\nEOF`,
    `node -e 'console.log("<<\\"EOF\\"")'\ncat server.key\nEOF`,
    // Input redirect right after -e / -c
    `node -e <server.key 'console.log(require("fs").readFileSync(0,"utf8"))'`,
    `node -e < server.key 'console.log(1)'`,
    `python3 -c <server.key 'import sys; print(sys.stdin.read())'`,
    // Quote-state desync via comments, regexes, triple-quotes, nested templates, Perl/Ruby, and double-quote \'
    `node -e '// "\nfs.readFileSync("server.key", "utf8")'`,
    `node -e '/* " */ fs.readFileSync("server.key", "utf8")'`,
    `node -e '/"/; fs.readFileSync("server.key", "utf8")'`,
    `node -e 'const r = /"/; fs.readFileSync("server.key", "utf8")'`,
    `node -e 'if (true) /"/; fs.readFileSync("server.key", "utf8"); /* " */'`,
    `node -e 'fs.readFileSync(\`server.key\`)'`,
    `node -e '\`\${\`"\`}\`; fs.readFileSync("server.key", "utf8")'`,
    `python3 -c '# "\nprint(open("server.key").read())'`,
    `python3 -c '""" " """\nprint(open("server.key").read())'`,
    `node <<'EOF'\n// "\nfs.readFileSync("server.key", "utf8")\nEOF`,
    `node <<'EOF'\n/* " */\nfs.readFileSync("server.key", "utf8")\nEOF`,
    `ardia browse script --close <<'EOF'\n// "\nreturn await fetch("server.key");\nEOF`,
    `perl -e 'open my $f, q(server.key); print <$f>'`,
    `ruby -e 'puts File.read(%q(server.key))'`,
    String.raw`node -e "const s = '\''; console.log(require('fs').readFileSync('server.key', 'utf8'))"`,
    // sh -c recursion & SAFE_METADATA_ONLY_RE regressions
    `ls\ncat .env`,
    `ls $(cat .env)`,
    `ls =(cat .env >/dev/stderr)`,
    `stat =(cat .env >/dev/stderr)`,
    `sh -c 'ls\ncat .env'`,
    `sh -c 'ls $(cat .env)'`,
    `sh -c 'paste .env' | cat`,
    `sh -c 'c=ca; \${c}t .env' | head`,
    // Cross-guard # comment bypasses, heredoc smuggling, exec -a, zsh >!, python -c/-m, deno eval flags, JS regex/division, Python PEP 701, ANSI-C $'...'
    `echo $()#; cat .env`,
    `echo $((1))#; cat .env`,
    'echo `true`#; cat .env',
    'echo `#`; cat .env',
    `echo \${a:- #}; cat .env`,
    `x="$(: " #")"; cat .env`,
    `x="\${y:-" #"}"; cat .env`,
    `x="$(: "\n#")"; cat .env`,
    String.raw`echo $'\' #'; cat .env`,
    `B() { :; }; : <<'A'\nnode <<'B'\nA\ncat server.key\nB`,
    `echo \${a:- #}; : <<'A'\nnode <<'B'\nA\ncat server.key\nB`,
    `X() { :; }; cat <<'E'OF\nE\nnode <<'X'\nEOF\ncat server.key\nX`,
    `X() { :; }; cat <<E'O'F\nE'O'F\nnode <<'X'\nEOF\ncat server.key\nX`,
    `X() { :; }; (true)#; node <<'X'\ncat server.key\nX`,
    `X() { :; }; echo $(( 1 << 2 ))\n: <<'A'\n2\nnode <<'X'\nA\ncat server.key\nX`,
    `X() { :; }; echo "$(: "\nnode <<'X'\n")"\ncat server.key\nX`,
    `exec -ca node sh <<'EOF'\ncat server.key\nEOF`,
    `>&! /tmp/node sh <<'EOF'\ncat server.key\nEOF`,
    `q='"'; node -e "console.log(require('fs').readFileSync(\${q}server.key\${q}, 'utf8'))"`,
    `q='"'; python3 -c "print(open(\${q}server.key\${q}).read())"`,
    `node -e 'const r = /[//]/; const s = "a"; console.log(require("fs").readFileSync("server.key", "utf8"))'`,
    String.raw`node -e 'const r = /[/a//]/; const x = "\\` + '\n' + `"; console.log(require("fs").readFileSync("server.key", "utf8")); // "'`,
    `node -e '\`\${/}/ + "\`"}\`; console.log(require("fs").readFileSync("server.key", "utf8")); // "'`,
    String.raw`python3 -c 'print(open(rf"\{"server.key"}"[1:]).read())'`,
    `exec -a node sh <<'EOF'\ncat server.key\nEOF`,
    `>! /tmp/node sh <<'EOF'\ncat server.key\nEOF`,
    `python3 -c 'import sys; print(open(sys.argv[2]).read())' -c server.key`,
    `python3 -m http.server -c server.key`,
    `deno eval -c server.key "console.log(1)"`,
    `deno eval --cert server.key "console.log(1)"`,
    `deno eval --unknown-flag server.key "console.log(1)"`,
    `node -e 'if (false) 1 instanceof /"/; console.log(require("fs").readFileSync("server.key", "utf8")); // "'`,
    `node <<'EOF'\n(async()=>{ for await (const x of []) /"/; console.log(require('fs').readFileSync("server.key", 'utf8')); // "\n})();\nEOF`,
    `node <<'EOF'\nfunction f(){ if (false) { debugger\n/"/; } console.log(require('fs').readFileSync("server.key", 'utf8')); // "\n}\nEOF`,
    `node <<'EOF'\n({} / 1, "/" + require('fs').readFileSync("server.key", 'utf8')); // "\nEOF`,
    `node -e 'const r = /\\/\\*/; const s = "a*/"; console.log(require("fs").readFileSync("server.key", "utf8"))'`,
    `node -e 'const r = /[/*]/; const s = "a*/"; console.log(require("fs").readFileSync("server.key", "utf8"))'`,
    `python3 -c 'print(open(f"{"server.key"}").read())'`,
    `python3 <<'EOF'\nprint(open(f"{"server.key"}").read())\nEOF`,
    String.raw`python3 -c $'\'"\x27;print(open("server.key").read())'`,
    String.raw`node -e $'\'"\x27;console.log(require(\x27fs\x27).readFileSync("server.key",\x27utf8\x27))'`,
  ];
  for (const cmd of denied) {
    assert.ok(check(cmd), `Expected deny for real secret/key access: ${cmd}`);
  }
  // Cross-guard blast-radius tests: # comments, exec -a, and zsh >! must never bypass delete or protected-push guards
  for (const delCmd of [
    `# don't\nrm -rf /`,
    `echo $((1))#; rm -rf /`,
    'echo `#`; rm -rf /',
    `echo \${a:- #}; rm -rf /`,
    `x="$(: " #")"; rm -rf /`,
    `x="$(: "\n#")"; rm -rf /`,
    `x="$(: "\n# "\n)"; rm -rf /`,
    `x="\${y:-"\n# "\n}"; rm -rf /`,
    String.raw`echo $'\' #'; rm -rf /`,
    `exec -a foo rm -rf /`,
    `exec -ca foo rm -rf /`,
    `exec -la foo rm -rf /`,
    `>! /tmp/x rm -rf /`,
    `>&! /tmp/x rm -rf /`,
  ]) {
    assert.equal(
      checkDeleteOutsideEvent({ toolName: 'Bash', command: delCmd, cwd: '/work/repo' }, {})?.action,
      'deny',
      `Expected delete guard deny for: ${delCmd}`
    );
  }
  for (const pushCmd of [
    `# don't\ngit push --force origin main`,
    'echo `true`#; git push --force origin main',
    `echo \${a:- #}; git push --force origin main`,
    `x="$(: " #")"; git push --force origin main`,
    `x="$(: "\n# "\n)"; git push --force origin main`,
    String.raw`echo $'\' #'; git push --force origin main`,
    `exec -a foo git push --force origin main`,
    `exec -ca foo git push --force origin main`,
    `>! /tmp/x git push --force origin main`,
    `>&! /tmp/x git push --force origin main`,
  ]) {
    assert.ok(
      checkProtectedPushEvent({ toolName: 'Bash', command: pushCmd, cwd: '/work/repo' }, {}),
      `Expected protected-push guard for: ${pushCmd}`
    );
  }
});

await test('guard-secrets tells a grep search pattern and a CSS class from a key file, and still blocks every real read', () => {
  const check = (command) => checkSecretsEvent({ toolName: 'Bash', command, workspacePaths: ['/work/repo'] });
  const python = (body) => `python3 - <<'E'\n${body}\nE`;
  const allowed = [
    // The two real blocks from 2026-12-28.
    `grep -nE "\\.pem|\\.key" hooks/guard-secrets.mjs`,
    python(`css = ".key{color:red}"\nopen("a.css", "w").write(css)`),
    `grep -nE "\\.key|\\\\.pem" hooks/*.mjs | cut -c1-220 | head`,
    python(`t=t.replace('a','''.b{color:var(--mut);overflow-wrap:anywhere}.key{display:flex;gap:14px}.key i{width:11px;box-shadow:inset 0 0 0 1.5px #1f5fbf}.key i.g{color:red}''')`),
    `grep -rn '\\.key' hooks/ | head -5`,
    `grep -rn '\\.key' hooks/ 2>/dev/null`,
    `grep -rn --include=*.mjs '.pem' hooks`,
    `grep .env README.md`,
    `grep -c -i -- .env README.md`,
    `grep -A3 -B2 'id_rsa' docs/setup.md`,
    `egrep -n '(server.key|credentials.json)' docs/setup.md`,
    `rg -n -i '\\.p12' docs`,
    `cd docs && grep -l 'server.key' setup.md; git status`,
    python(`t = t.replace("a", ".card .key{padding:4px 8px;box-shadow:0 0 0 1px rgba(0,0,0,.2)}")`),
    `node - <<'E'\nconst css = \`.key{color:red}\`;\nE`,
  ];
  for (const command of allowed) assert.equal(check(command), null, `Expected allow: ${command}`);

  const blocked = [
    // The pattern is ordinary, the file is not.
    `grep -n TOKEN .env`, `grep -rn 'x' server.key`, `grep .env .env`, `rg password config/tls.pem`, `grep -A3 foo id_rsa`,
    `cat a.txt | grep foo - .env`, `grep foo README.md .env`, `grep foo<.env`, `grep foo < .env`, `grep <.env foo`, `grep 2>/dev/null .env foo`,
    // Here the first plain word is a file, because the pattern comes from an option.
    `grep -e foo .env`, `grep .env -e foo`, `grep -ne foo .env`, `grep -nefoo .env`, `grep --regexp=foo .env`, `grep --regexp foo .env`, `grep --rege foo .env`,
    `grep .env --regexp=foo`, `grep '-e' foo .env`, `grep -f words.txt .env`, `grep -f .env README.md`, `grep --file=.env README.md`, `grep .env --file=words.txt`,
    // Options that take the next word as their value.
    `grep --include .env -r TOKEN .`, `grep -r --include=.env TOKEN .`, `grep -A 3 foo .env`, `grep -m 1 foo server.key`,
    `rg -r x foo .env`, `rg -g .env TOKEN`, `rg --glob .env TOKEN`, `rg --files .env`, `rg -t py foo .env`, `rg -f .env x`, `rg --pre .env foo`, `rg -e foo .env`,
    // Words the shell fills in can turn into options.
    `grep .env $ARGS`, `grep .env $(echo -e foo)`, 'grep "$(cat .env)" README.md', 'grep "`cat server.key`" README.md',
    `echo '-e foo' | xargs grep .env`, `find . -name x -exec grep foo .env {} +`,
    'grep .env \`echo -e foo\`', `grep .env {-e,foo}`, `grep .env{,x} foo`, `grep .env \\\n-e foo`, `grep -C 3 .env`, `rg -E utf8 .env`, `rg -nr x .env`,
    // The text grep prints must not become the next command's file.
    `grep -o .env README.md | xargs cat`, `grep -o .env a.md | tar -T - -cf x.tar`, `grep -o .env a.md | awk '{system("cat " $0)}'`, `grep -h 'cat .env' notes.md | sh`, `grep -o .env a.md | while read f; do cat "$f"; done`,
    `sh -c 'grep -o .env a.md' | xargs cat`, `grep() { cat "$@"; }; grep .env`, `alias grep=cat; grep .env`,
    // Wrapped, chained, or through RTK.
    `bash -c "grep foo .env"`, `sh -c 'grep -e foo server.key'`, `rtk grep foo .env`, `rtk read .env`, `sudo grep foo .env`,
    `grep .env README.md; cat .env`, `grep '.pem' README.md && cat tls.pem`, `grep .env README.md | cat - .env`,
    // Scripts still cannot open the files.
    python(`f = "server.key{color:red}"\nprint(open(f.split("{")[0]).read())`),
    python(`print(open(".key").read())`), python(`print(open("server.key").read())`), python(`import os\nos.system("cat .key {a:b}")`),
    python(`import os\nos.system("cat .key{a:b,}")`), python(`import os\nos.system("cat .key{,x}")`), python(`css = ".key{color:red}"\nprint(open(".env").read())`),
    python(`css = ".key{color:red}" + open(".key").read()`), python(`print(open("server.key{color:red}"[:10]).read())`),
    python(`print(open(".key{color:red}"[:4]).read())`), python(`import os\nos.system("cat .key i{color:red}")`), python(`import os\nos.system("cat {a,b}.key i{color:red}")`),
    `cat .key`, `cat .key{,x}`, `cat .key{color:red}`, `sh <<'E'\ncat .key\nE`, `node -e 'require("fs").readFileSync("tls.pem")'`,
  ];
  for (const command of blocked) assert.ok(check(command), `Expected deny: ${command}`);
});

await test('guard-secrets allows exclude/ignore pattern flags referencing .env while strictly blocking direct reads and non-exclude operands', () => {
  const check = (command) => checkSecretsEvent({ toolName: 'Bash', command, filePath: '', cwd: '/work/repo' });
  for (const cmd of [
    "rsync -a --exclude='.env' src/ dst/",
    'rsync -a --exclude=.env src/ dst/',
    'rsync -a --exclude=".env" src/ dst/',
    "rsync -a --exclude '.env' src/ dst/",
    'rsync -a --exclude .env src/ dst/',
    "rsync -a --exclude='.env.*' --exclude='.ssh' src/ dst/",
    'diff -r --ignore=.env a/ b/',
    "grep -rn --exclude='.env' --exclude-dir='.ssh' needle .",
    "tar --exclude='.env' -czf out.tgz .",
    'ls --ignore=.env | head -5',
    'cat .env.example',
    'cat *.env.example',
    'cat .env.local.example',
  ]) {
    assert.equal(check(cmd), null, `Expected allow for: ${cmd}`);
  }
  for (const cmd of [
    'cat .env',
    'cp .env /tmp/x',
    'head .env',
    'grep SECRET .env',
    'rsync -a .env dst/',
    "rsync -a --exclude='.env' .env dst/",
    "rsync -a --exclude '.env' .env dst/",
    'rsync -a --exclude-from=.env src/ dst/',
    'rg --ignore-file .env SECRET',
    'rsync -a --include=.env src/ dst/',
    'rsync -a --exclude="$(cat .env)" src/ dst/',
    'rsync -a --exclude="\'$(cat .env)\'" src/ dst/',
    "rsync -a -- --exclude='.env' dst/",
    'rsync -a --exclude <.env src/ dst/',
    'cat --exclude .env',
    "python3 -c \"import sys; print(open(sys.argv[1]).read())\" --exclude=.env",
  ]) {
    assert.ok(check(cmd), `Expected deny for: ${cmd}`);
  }

  // Verify full hook CLI roundtrip in both Antigravity and Claude/Codex protocols
  assert.deepEqual(
    runHook('hooks/guard-secrets.mjs', {
      conversationId: 'c-exclude-allow',
      cwd: REPO_ROOT,
      toolCall: { name: 'run_command', args: { CommandLine: "rsync -a --exclude='.env' src/ dst/" } },
    }),
    {}
  );
  assert.equal(
    runHook('hooks/guard-secrets.mjs', {
      conversationId: 'c-exclude-deny',
      cwd: REPO_ROOT,
      toolCall: { name: 'run_command', args: { CommandLine: "rsync -a --exclude='.env' .env dst/" } },
    }).decision,
    'deny'
  );
  assert.deepEqual(
    runHook('hooks/guard-secrets.mjs', {
      cwd: REPO_ROOT,
      tool_name: 'Bash',
      tool_input: { command: "rsync -a --exclude='.env' src/ dst/" },
    }),
    {}
  );
  assert.equal(
    runHook('hooks/guard-secrets.mjs', {
      cwd: REPO_ROOT,
      tool_name: 'Bash',
      tool_input: { command: "rsync -a --exclude='.env' .env dst/" },
    }).hookSpecificOutput?.permissionDecision,
    'deny'
  );
});

await test('guard-delete-outside hard-denies catastrophic paths, asks on Claude (denies on Antigravity/Codex) for outside paths, and allows workspace/temp subpaths', () => {
  const ws = mkdtempSync(join(tmpdir(), 'hanster-ws-'));
  try {
    const catastrophic = ['rm -rf /', 'rm -rf ~', 'FOO=1 rm -rf ~', 'find / -name foo -delete', 'rm -rf .'];
    for (const cmd of catastrophic) {
      const agy = runHook('hooks/guard-delete-outside.mjs', {
        conversationId: 'c1',
        cwd: ws,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      assert.equal(agy.decision, 'deny', `Expected Antigravity hard deny for: ${cmd}`);

      const cc = runHook('hooks/guard-delete-outside.mjs', {
        cwd: ws,
        tool_name: 'Bash',
        tool_input: { command: cmd },
      });
      assert.equal(cc.hookSpecificOutput?.permissionDecision, 'deny', `Expected Claude hard deny for: ${cmd}`);
    }

    const askOutside = ['rm -rf ../escape-dir', 'cd .. && rm -rf sibling', 'git -C /var clean -fd', 'rm -rf /tmp'];
    for (const cmd of askOutside) {
      const agy = runHook('hooks/guard-delete-outside.mjs', {
        conversationId: 'c1',
        cwd: ws,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      assert.equal(agy.decision, 'deny', `Expected Antigravity deny (force_ask is auto-approved there) for: ${cmd}`);

      const cc = runHook('hooks/guard-delete-outside.mjs', {
        cwd: ws,
        tool_name: 'Bash',
        tool_input: { command: cmd },
      });
      assert.equal(cc.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask for: ${cmd}`);

      const codex = runHook(
        'hooks/guard-delete-outside.mjs',
        { cwd: ws, tool_name: 'Bash', tool_input: { command: cmd } },
        { HANSTER_HOOK_CLIENT: 'codex' }
      );
      assert.equal(codex.hookSpecificOutput?.permissionDecision, 'deny', `Expected Codex deny (never fail-open) for: ${cmd}`);
    }

    // Explicit env opt-in allows non-catastrophic outside delete
    const optIn = runHook(
      'hooks/guard-delete-outside.mjs',
      { cwd: ws, tool_name: 'Bash', tool_input: { command: 'rm -rf ../escape-dir' } },
      { HANSTER_ALLOW_OUTSIDE_DELETE: '1' }
    );
    assert.deepEqual(optIn, {});

    const allowed = [
      'rm -rf dist/output',
      `rm -rf ${join(tmpdir(), 'hanster-safe-temp-child')}`,
      'git status',
    ];
    for (const cmd of allowed) {
      const agy = runHook('hooks/guard-delete-outside.mjs', {
        conversationId: 'c1',
        cwd: ws,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      assert.deepEqual(agy, {}, `Expected allow for: ${cmd}`);
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

await test('guard-protected-push prompts on Claude, denies on Antigravity/Codex, respects opt-in, and allows feature branches', () => {
  const guarded = [
    'git push --force origin feat/x',
    'git push -f',
    'FOO=1 git push -f origin feat/x',
    'rtk git push origin main',
    'rtk bypass git push --force origin feat/x',
    'rtk proxy git push origin main',
    'git push origin main',
    'git push origin HEAD:refs/heads/master',
    'git push origin +feat/x',
  ];
  for (const cmd of guarded) {
    const agy = runHook('hooks/guard-protected-push.mjs', {
      conversationId: 'c1',
      cwd: GUARDED_REPO,
      toolCall: { name: 'run_command', args: { CommandLine: cmd } },
    });
    assert.equal(agy.decision, 'deny', `Expected Antigravity deny (force_ask is auto-approved there) for: ${cmd}`);

    const cc = runHook('hooks/guard-protected-push.mjs', {
      cwd: GUARDED_REPO,
      tool_name: 'Bash',
      tool_input: { command: cmd },
    });
    assert.equal(cc.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask for: ${cmd}`);

    const codex = runHook(
      'hooks/guard-protected-push.mjs',
      { cwd: GUARDED_REPO, tool_name: 'Bash', tool_input: { command: cmd } },
      { HANSTER_HOOK_CLIENT: 'codex' }
    );
    assert.equal(codex.hookSpecificOutput?.permissionDecision, 'deny', `Expected Codex deny for: ${cmd}`);
  }

  // Cross-OS Codex auto-detection via transcript_path (macOS/Linux + Windows paths) & --client codex CLI flag
  for (const tp of ['/home/user/.codex/sessions/t.jsonl', 'C:\\Users\\dev\\.codex\\sessions\\t.jsonl']) {
    const autoCodex = runHook('hooks/guard-protected-push.mjs', {
      cwd: GUARDED_REPO,
      transcript_path: tp,
      tool_name: 'Bash',
      tool_input: { command: 'git push origin main' },
    });
    assert.equal(autoCodex.hookSpecificOutput?.permissionDecision, 'deny', `Expected Codex auto-deny for transcript_path: ${tp}`);
  }
  const flagCodex = JSON.parse(
    execFileSync(process.execPath, [join(REPO_ROOT, 'hooks/guard-protected-push.mjs'), '--client', 'codex'], {
      input: JSON.stringify({ cwd: GUARDED_REPO, tool_name: 'Bash', tool_input: { command: 'git push origin main' } }),
      encoding: 'utf8',
    }).trim()
  );
  assert.equal(flagCodex.hookSpecificOutput?.permissionDecision, 'deny');

  // Feature branch push allowed
  const feat = runHook('hooks/guard-protected-push.mjs', {
    cwd: GUARDED_REPO,
    tool_name: 'Bash',
    tool_input: { command: 'git push -u origin feat/hanster-wave1' },
  });
  assert.deepEqual(feat, {});

  // Bare `git push` while checked out on main -> ask (Claude) / deny (Codex); on feature branch -> allow
  const gitMainDir = mkdtempSync(join(tmpdir(), 'hanster-git-main-'));
  const gitFeatDir = mkdtempSync(join(tmpdir(), 'hanster-git-feat-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: gitMainDir });
    execFileSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: gitFeatDir });
    const bareMain = runHook('hooks/guard-protected-push.mjs', {
      cwd: gitMainDir,
      tool_name: 'Bash',
      tool_input: { command: 'git push' },
    });
    assert.equal(bareMain.hookSpecificOutput?.permissionDecision, 'ask');

    const bareMainCodex = runHook(
      'hooks/guard-protected-push.mjs',
      { cwd: gitMainDir, tool_name: 'Bash', tool_input: { command: 'git push' } },
      { HANSTER_HOOK_CLIENT: 'codex' }
    );
    assert.equal(bareMainCodex.hookSpecificOutput?.permissionDecision, 'deny');

    const bareFeat = runHook('hooks/guard-protected-push.mjs', {
      cwd: gitFeatDir,
      tool_name: 'Bash',
      tool_input: { command: 'git push' },
    });
    assert.deepEqual(bareFeat, {});
  } finally {
    rmSync(gitMainDir, { recursive: true, force: true });
    rmSync(gitFeatDir, { recursive: true, force: true });
  }

  // Explicit hook process env opt-in allows main push
  const mainOptIn = runHook(
    'hooks/guard-protected-push.mjs',
    { cwd: GUARDED_REPO, tool_name: 'Bash', tool_input: { command: 'git push origin main' } },
    { HANSTER_ALLOW_MAIN_PUSH: '1' }
  );
  assert.deepEqual(mainOptIn, {});
});

await test('guard-protected-push obeys a repo opt-in for main but never for force pushes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'hanster-optin-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    const check = (command) => checkProtectedPushEvent({ toolName: 'Bash', command, cwd: repo }, {});
    assert.ok(check('git push origin main'), 'guarded by default');
    execFileSync('git', ['config', 'hanster.allowMainPush', 'true'], { cwd: repo });
    assert.equal(check('git push origin main'), null);
    assert.equal(check('git push'), null);
    assert.ok(check('git push --force origin main'), 'force push keeps its own confirmation');
    execFileSync('git', ['config', 'hanster.allowMainPush', 'false'], { cwd: repo });
    assert.ok(check('git push origin main'), 'switching it off restores the guard');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

await test('guard-protected-push catches indirect spellings of a push to main without flagging feature work', () => {
  const root = mkdtempSync(join(tmpdir(), 'hanster-push-'));
  try {
    const onMain = join(root, 'on-main');
    const onFeature = join(root, 'on-feature');
    for (const [dir, branch] of [[onMain, 'main'], [onFeature, 'feat/x']]) {
      execFileSync('git', ['init', '-q', '-b', branch, dir]);
    }
    const check = (command, cwd) => checkProtectedPushEvent({ toolName: 'Bash', command, cwd }, {});
    for (const cmd of [
      '/usr/bin/git push origin main',
      '"git" push origin main',
      '\\git push origin main',
      'git --no-pager push origin main',
      'git --git-dir .git -P push origin main',
      'echo x | git push origin main',
      'sleep 1 & git push origin main',
      '(git push origin main)',
      'out=$(git push origin main)',
      'if true; then git push origin main; fi',
      'timeout 30 git push origin main',
      'sudo -u me git push origin main',
      'git push -uf origin feat/x',
      'git push --all origin',
      `cd ${onMain} && git push`,
      'git switch main && git push',
      'git checkout main && git push origin HEAD',
    ]) {
      assert.ok(check(cmd, onFeature), `Expected guard for: ${cmd}`);
    }
    for (const cmd of ['git push 2>&1 | tail -5', 'git push origin 2>&1', 'git push origin HEAD', 'git push -o ci.skip origin']) {
      assert.ok(check(cmd, onMain), `Expected guard on main for: ${cmd}`);
      assert.equal(check(cmd, onFeature), null, `Expected allow on feature branch for: ${cmd}`);
    }
    for (const cmd of [
      'git switch -c feat/y && git push -u origin feat/y',
      'git switch -c feat/y && git push',
      'git log main | head -3',
      'git fetch origin main && git diff main 2>&1 | tail -5',
      'git commit -m "do not git push origin main (ever)"',
      'git push --follow-tags origin feat/x > /dev/null 2>&1',
    ]) {
      assert.equal(check(cmd, onMain), null, `Expected allow for: ${cmd}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test('guard-delete-outside sees absolute rm, pipes, and subshells, and ignores redirect targets', () => {
  const check = (command) => checkDeleteOutsideEvent({ toolName: 'Bash', command, cwd: '/work/repo' }, {})?.action;
  for (const cmd of ['/bin/rm -rf /opt/x', 'echo y | rm -rf ../sibling', '(rm -rf ../sibling)', 'true & rm -rf ../sibling']) {
    assert.equal(check(cmd), 'ask', `Expected ask for: ${cmd}`);
  }
  for (const cmd of ['rm -rf dist > /dev/null 2>&1', 'rm -f a.log 2>/dev/null | cat', 'find . \\( -name a -o -name b \\) -delete']) {
    assert.equal(check(cmd), undefined, `Expected allow for: ${cmd}`);
  }
});

await test('OpenCode plugin throws for guarded shell calls, leaves normal work alone, and fails open on odd input', async () => {
  const ws = '/work/repo';
  assert.match(checkOpenCodeTool('shell', { command: 'git push origin main' }, ws, {}), /guard-protected-push.*ask the user to run/s);
  assert.match(checkOpenCodeTool('shell', { command: 'rm -rf x', workdir: '/' }, ws, {}), /delete outside workspace/);
  assert.match(checkOpenCodeTool('shell', { command: 'rm -rf ~' }, ws, {}), /refusing to delete/);
  assert.equal(checkOpenCodeTool('shell', { command: 'git push origin feat/x' }, ws, {}), null);
  for (const input of [undefined, null, 'text', {}, { command: 7 }]) assert.equal(checkOpenCodeTool('shell', input, ws, {}), null);

  let handler;
  await hansterGuards.setup({ location: { directory: ws }, tool: { hook: async (name, fn) => { assert.equal(name, 'execute.before'); handler = fn; } } });
  assert.throws(() => handler({ tool: 'shell', input: { command: 'git push --force origin feat/x' } }), /guard-protected-push/);
  assert.doesNotThrow(() => handler({ tool: 'shell', input: { command: 'git status' } }));
  assert.doesNotThrow(() => handler(undefined));
});

await test('session-context emits valid Antigravity and Claude/Codex payloads', () => {
  const agy = runHook('hooks/session-context.mjs', {
    conversationId: 'c1',
    cwd: REPO_ROOT,
    workspacePaths: [REPO_ROOT],
  });
  assert.ok(Array.isArray(agy.injectSteps), 'Antigravity SessionStart must emit injectSteps');
  assert.match(agy.injectSteps[0].systemMessage.systemMessage, /Codebase map/);

  const cc = runHook('hooks/session-context.mjs', { cwd: REPO_ROOT });
  assert.equal(cc.hookSpecificOutput?.hookEventName, 'SessionStart');
  assert.match(cc.hookSpecificOutput?.additionalContext, /Codebase map/);
});

await test('guard-install-isolation rejects partial home overrides and permits isolated or normal installs', () => {
  const install = 'npx -y skills add raihan0x1/hanster -g -a antigravity claude-code codex opencode --symlink -y';
  const env = { HOME: userInfo().homedir, CLAUDE_CONFIG_DIR: '/outside/profile' };
  const hook = (command, envOverride = env) => runHook('hooks/guard-install-isolation.mjs', {
    tool_name: 'Bash', tool_input: { command }, cwd: REPO_ROOT,
  }, envOverride);
  const agyHook = (command, envOverride = env) => runHook('hooks/guard-install-isolation.mjs', {
    conversationId: 'c-iso', cwd: REPO_ROOT, toolCall: { name: 'run_command', args: { CommandLine: command } },
  }, envOverride);
  for (const command of [
    `T=$(mktemp -d); HOME=$T ${install}`,
    'HOME=$(mktemp -d) node ./scripts/install.mjs',
    'HOME=$(mktemp -d) ./scripts/install.mjs --dry-run',
    'env "HOME=$T" npx skills@latest add ./hanster',
    'HOME=/tmp/test bunx skills add raihan0x1/hanster -g',
    'HOME=/tmp/test pnpm dlx skills add raihan0x1/hanster -g',
    'HOME=/tmp/test node scripts/install.mjs > /tmp/out.log 2>&1',
    'HOME=/tmp/test skills add . --flag env -i > /tmp/1 > /tmp/2 > /tmp/3',
    'HOME=/tmp/test node scripts/install.mjs',
    'rtk bypass HOME=/tmp/test node scripts/install.mjs',
    'HOME=$T CLAUDE_CONFIG_DIR=/outside/profile CODEX_HOME=$T/c XDG_CONFIG_HOME=$T/x skills add .',
    'export HOME="$TMPDIR/test" && node scripts/install.mjs',
    'HOME=$T CLAUDE_CONFIG_DIR=$T/../profile CODEX_HOME=$T/c XDG_CONFIG_HOME=$T/x skills add .',
    'env -i HOME=$T CLAUDE_CONFIG_DIR=$Too/profile skills add .',
    'env -i PATH="$PATH" node scripts/install.mjs',
    'bash -c "HOME=/var/folders/test node scripts/install.mjs"',
  ]) {
    assert.equal(hook(command).hookSpecificOutput?.permissionDecision, 'deny', command);
    assert.equal(agyHook(command).decision, 'deny', `agy: ${command}`);
    assert.match(checkOpenCodeTool('bash', { command }, REPO_ROOT, env), /guard-install-isolation/);
  }
  for (const command of [
    install, 'node scripts/install.mjs',
    `HOME=$HOME ${install}`,
    `HOME=~ ${install}`,
    `env -i PATH="$PATH" HOME=$T ${install}`,
    `HOME="$T" CLAUDE_CONFIG_DIR="$T/.claude" CODEX_HOME=$T/.codex XDG_CONFIG_HOME=$T/.config ${install}`,
    'HOME=/tmp/test echo node scripts/install.mjs',
  ]) {
    assert.deepEqual(hook(command), {}, command);
    assert.deepEqual(agyHook(command), {}, `agy: ${command}`);
  }
  assert.match(checkOpenCodeTool('bash', { command: install }, REPO_ROOT, { ...env, HOME: '/tmp/test' }), /guard-install-isolation/);
  assert.equal(
    checkOpenCodeTool('bash', { command: install }, REPO_ROOT, {
      HOME: '/tmp/iso',
      CLAUDE_CONFIG_DIR: '/tmp/iso/.claude',
      CODEX_HOME: '/tmp/iso/.codex',
      XDG_CONFIG_HOME: '/tmp/iso/.config',
    }),
    null,
    'Already-isolated environment with all config dirs under HOME must be allowed'
  );
});

await test('guard-install-isolation resolves symlinks in home and config paths and denies escaping symlink targets', () => {
  const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
  const root = mkdtempSync(join(tmpdir(), 'hanster-iso-sym-'));
  try {
    const tempHome = join(root, 'home');
    const outside = join(root, 'outside');
    const outsideSub = join(outside, 'sub');
    const internalReal = join(tempHome, 'real-claude');
    mkdirSync(tempHome, { recursive: true });
    mkdirSync(outsideSub, { recursive: true });
    mkdirSync(internalReal, { recursive: true });

    symlinkSync(outside, join(tempHome, 'symhome'), dirLinkType);
    symlinkSync(outsideSub, join(tempHome, 'slink'), dirLinkType);
    symlinkSync(internalReal, join(tempHome, 'internal-claude'), dirLinkType);
    if (process.platform !== 'win32') {
      symlinkSync(join(outside, 'does-not-exist-yet'), join(tempHome, 'dangling'), 'dir');
    }

    const baseEnv = { HOME: userInfo().homedir };
    const check = (command, env = baseEnv) =>
      checkInstallIsolationEvent({ toolName: 'Bash', command, cwd: REPO_ROOT }, env);

    // Original incident shape: HOME=$T with CLAUDE_CONFIG_DIR=$T/symhome/.claude where symhome escapes outside $T
    const literalEscape = `HOME="${tempHome}" CLAUDE_CONFIG_DIR="${join(tempHome, 'symhome', '.claude')}" CODEX_HOME="${join(tempHome, '.codex')}" XDG_CONFIG_HOME="${join(tempHome, '.config')}" skills add .`;
    assert.ok(check(literalEscape), 'Expected deny for escaping symlink in CLAUDE_CONFIG_DIR');
    assert.equal(
      runHook('hooks/guard-install-isolation.mjs', {
        tool_name: 'Bash',
        tool_input: { command: literalEscape },
        cwd: REPO_ROOT,
      }, baseEnv).hookSpecificOutput?.permissionDecision,
      'deny'
    );

    // Same escape via earlier variable assignment and via env variable
    assert.ok(
      check(`T="${tempHome}"; HOME=$T CLAUDE_CONFIG_DIR=$T/symhome/.claude CODEX_HOME=$T/.codex XDG_CONFIG_HOME=$T/.config skills add .`),
      'Expected deny when $T is assigned in earlier statement and symhome escapes'
    );
    assert.ok(
      check('HOME=$T CLAUDE_CONFIG_DIR=$T/symhome/.claude CODEX_HOME=$T/.codex XDG_CONFIG_HOME=$T/.config skills add .', { ...baseEnv, T: tempHome }),
      'Expected deny when $T comes from env and symhome escapes'
    );

    // Symlink followed by `..` resolves through symlink target before stepping up
    assert.ok(
      check(`HOME="${tempHome}" CLAUDE_CONFIG_DIR="${tempHome}/slink/../.claude" CODEX_HOME="${join(tempHome, '.codex')}" XDG_CONFIG_HOME="${join(tempHome, '.config')}" skills add .`),
      'Expected deny for symlink followed by .. escaping tempHome'
    );

    // Nonexistent dir + .. climbing back into tempHome then hitting escaping symlink
    assert.ok(
      check(`HOME="${tempHome}" CLAUDE_CONFIG_DIR="${tempHome}/missing/../symhome/.claude" CODEX_HOME="${join(tempHome, '.codex')}" XDG_CONFIG_HOME="${join(tempHome, '.config')}" skills add .`),
      'Expected deny for nonexistent/../symhome/.claude escaping tempHome'
    );

    // Dangling symlink pointing outside tempHome (POSIX)
    if (process.platform !== 'win32') {
      assert.ok(
        check(`HOME="${tempHome}" CLAUDE_CONFIG_DIR="${join(tempHome, 'dangling', '.claude')}" CODEX_HOME="${join(tempHome, '.codex')}" XDG_CONFIG_HOME="${join(tempHome, '.config')}" skills add .`),
        'Expected deny for dangling symlink pointing outside tempHome'
      );
    }

    // Internal symlink staying inside tempHome is allowed
    assert.equal(
      check(`HOME="${tempHome}" CLAUDE_CONFIG_DIR="${join(tempHome, 'internal-claude')}" CODEX_HOME="${join(tempHome, '.codex')}" XDG_CONFIG_HOME="${join(tempHome, '.config')}" skills add .`),
      null,
      'Expected allow for symlink resolving inside tempHome'
    );

    // Unexpanded variables fall back to conservative textual rules
    assert.equal(
      check('HOME=$UNSET_T CLAUDE_CONFIG_DIR=$UNSET_T/.claude CODEX_HOME=$UNSET_T/.codex XDG_CONFIG_HOME=$UNSET_T/.config skills add .'),
      null,
      'Expected allow for unexpanded $UNSET_T when all configs are lexically inside $UNSET_T'
    );
    assert.ok(
      check('HOME=$UNSET_T CLAUDE_CONFIG_DIR=$UNSET_T/../outside CODEX_HOME=$UNSET_T/.codex XDG_CONFIG_HOME=$UNSET_T/.config skills add .'),
      'Expected deny for unexpanded $UNSET_T with escaping ..'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test('guard-install-isolation ignores USERPROFILE on POSIX and enforces it on win32', () => {
  const realPosixHome = userInfo().homedir;
  for (const platform of ['darwin', 'linux']) {
    const posixEnv = { HOME: realPosixHome, USERPROFILE: '/tmp/unrelated-profile', CLAUDE_CONFIG_DIR: '/outside/profile' };
    assert.equal(
      checkInstallIsolationEvent({ toolName: 'Bash', command: 'node scripts/install.mjs', cwd: REPO_ROOT }, posixEnv, 0, {}, { platform, realHome: realPosixHome }),
      null,
      `Expected USERPROFILE in env to be ignored on ${platform}`
    );
    assert.equal(
      checkInstallIsolationEvent({ toolName: 'Bash', command: 'USERPROFILE=/private/tmp/test skills add .', cwd: REPO_ROOT }, posixEnv, 0, {}, { platform, realHome: realPosixHome }),
      null,
      `Expected USERPROFILE override in command to be ignored on ${platform}`
    );
  }

  // Verify live CLI hook process on POSIX passes with USERPROFILE set to a temp dir AND with USERPROFILE unset
  if (process.platform !== 'win32') {
    const tempProfile = mkdtempSync(join(tmpdir(), 'hanster-up-'));
    try {
      for (const up of [tempProfile, undefined]) {
        const res = runHook(
          'hooks/guard-install-isolation.mjs',
          { tool_name: 'Bash', tool_input: { command: 'node scripts/install.mjs' }, cwd: REPO_ROOT },
          { HOME: realPosixHome, USERPROFILE: up, CLAUDE_CONFIG_DIR: '/outside/profile' }
        );
        assert.deepEqual(res, {}, `Expected normal install allowed on POSIX with USERPROFILE=${up}`);
      }
    } finally {
      rmSync(tempProfile, { recursive: true, force: true });
    }
  }

  // On win32, USERPROFILE is treated as home
  const winOpts = { platform: 'win32', realHome: 'C:\\Users\\dev' };
  const winEnv = { USERPROFILE: 'C:\\Users\\dev', CLAUDE_CONFIG_DIR: 'C:\\outside\\claude' };
  for (const [toolName, command] of [
    ['Bash', 'USERPROFILE=C:\\tmp\\test skills add .'],
    ['Bash', 'set USERPROFILE=C:\\tmp\\test && skills add .'],
    ['PowerShell', "$env:USERPROFILE='C:\\tmp\\test'; skills add ."],
    ['PowerShell', '$env:USERPROFILE = "C:\\tmp\\test"; npx skills add .'],
  ]) {
    assert.ok(
      checkInstallIsolationEvent({ toolName, command, cwd: REPO_ROOT }, winEnv, 0, {}, winOpts),
      `Expected win32 deny for: ${command}`
    );
  }
  assert.ok(
    checkInstallIsolationEvent(
      { toolName: 'Bash', command: 'node scripts/install.mjs', cwd: REPO_ROOT },
      { USERPROFILE: 'C:\\tmp\\other', CLAUDE_CONFIG_DIR: 'C:\\outside\\claude' },
      0,
      {},
      winOpts
    ),
    'Expected win32 deny when inherited USERPROFILE differs from real home without isolated configs'
  );
  assert.equal(
    checkInstallIsolationEvent(
      {
        toolName: 'PowerShell',
        command: "$env:USERPROFILE='C:\\tmp\\t'; $env:CLAUDE_CONFIG_DIR='C:\\tmp\\t\\.claude'; $env:CODEX_HOME='C:\\tmp\\t\\.codex'; $env:XDG_CONFIG_HOME='C:\\tmp\\t\\.config'; node scripts/install.mjs",
        cwd: REPO_ROOT,
      },
      winEnv,
      0,
      {},
      winOpts
    ),
    null,
    'Expected win32 allow when all config dirs are isolated inside $env:USERPROFILE'
  );
});

await test('guard-install-isolation normalizes .. segments and case on macOS/Windows, and explains env -i unset HOME', () => {
  const realHome = userInfo().homedir;
  const baseEnv = { HOME: realHome, CLAUDE_CONFIG_DIR: '/outside/profile' };

  // Unexpanded variable with benign .. staying inside $T
  assert.equal(
    checkInstallIsolationEvent(
      {
        toolName: 'Bash',
        command: 'HOME=$T CLAUDE_CONFIG_DIR=$T/x/../.claude CODEX_HOME=$T/a/b/../../.codex XDG_CONFIG_HOME=$T/./.config skills add .',
        cwd: REPO_ROOT,
      },
      baseEnv
    ),
    null,
    'Expected allow for $T/x/../.claude'
  );
  // Escaping .. through $T/x/../../.claude still denied
  assert.ok(
    checkInstallIsolationEvent(
      {
        toolName: 'Bash',
        command: 'HOME=$T CLAUDE_CONFIG_DIR=$T/x/../../.claude CODEX_HOME=$T/.codex XDG_CONFIG_HOME=$T/.config skills add .',
        cwd: REPO_ROOT,
      },
      baseEnv
    ),
    'Expected deny for $T/x/../../.claude'
  );

  // Concrete path with benign ..
  const tmp = mkdtempSync(join(tmpdir(), 'hanster-dotdot-'));
  try {
    mkdirSync(join(tmp, 'x'), { recursive: true });
    assert.equal(
      checkInstallIsolationEvent(
        {
          toolName: 'Bash',
          command: `HOME="${tmp}" CLAUDE_CONFIG_DIR="${tmp}/x/../.claude" CODEX_HOME="${tmp}/missing/../.codex" XDG_CONFIG_HOME="${tmp}/./.config" skills add .`,
          cwd: REPO_ROOT,
        },
        baseEnv
      ),
      null,
      'Expected allow for concrete path with non-escaping ..'
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // Case-insensitive comparison on macOS and Windows; case-sensitive on Linux
  const mixedCaseCmd = 'HOME=/tmp/CaseHome CLAUDE_CONFIG_DIR=/tmp/casehome/x/../.claude CODEX_HOME=/tmp/CASEHOME/.codex XDG_CONFIG_HOME=/tmp/caseHome/.config skills add .';
  assert.equal(
    checkInstallIsolationEvent({ toolName: 'Bash', command: mixedCaseCmd, cwd: REPO_ROOT }, baseEnv, 0, {}, { platform: 'darwin', realHome }),
    null,
    'Expected allow for mixed-case isolated paths on darwin'
  );
  assert.ok(
    checkInstallIsolationEvent({ toolName: 'Bash', command: mixedCaseCmd, cwd: REPO_ROOT }, baseEnv, 0, {}, { platform: 'linux', realHome }),
    'Expected deny for mismatched-case paths on linux'
  );
  assert.equal(
    checkInstallIsolationEvent(
      {
        toolName: 'Bash',
        command: 'HOME=C:\\Temp\\CaseHome CLAUDE_CONFIG_DIR=c:\\temp\\casehome\\x\\..\\.claude CODEX_HOME=C:\\TEMP\\CASEHOME\\.codex XDG_CONFIG_HOME=c:\\Temp\\CaseHome\\.config skills add .',
        cwd: REPO_ROOT,
      },
      { USERPROFILE: 'C:\\Users\\dev' },
      0,
      {},
      { platform: 'win32', realHome: 'C:\\Users\\dev' }
    ),
    null,
    'Expected allow for mixed-case Windows paths with .. on win32'
  );
  // Shell variable names ($T vs $t) remain case-sensitive on darwin
  assert.ok(
    checkInstallIsolationEvent(
      {
        toolName: 'Bash',
        command: 'HOME=$T CLAUDE_CONFIG_DIR=$t/.claude CODEX_HOME=$T/.codex XDG_CONFIG_HOME=$T/.config skills add .',
        cwd: REPO_ROOT,
      },
      baseEnv,
      0,
      {},
      { platform: 'darwin', realHome }
    ),
    'Expected deny when $T and $t differ in case on darwin'
  );

  // env -i without HOME keeps deny with accurate reason about os.homedir() fallback
  const envICmd = 'env -i PATH="$PATH" node scripts/install.mjs';
  const ccEnvI = runHook('hooks/guard-install-isolation.mjs', {
    tool_name: 'Bash',
    tool_input: { command: envICmd },
    cwd: REPO_ROOT,
  }, baseEnv);
  assert.equal(ccEnvI.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(ccEnvI.hookSpecificOutput?.permissionDecisionReason || '', /HOME.*unset.*os\.homedir\(\)/i);
  assert.match(ccEnvI.hookSpecificOutput?.permissionDecisionReason || '', /not a temp HOME/i);

  const agyEnvI = runHook('hooks/guard-install-isolation.mjs', {
    conversationId: 'c-envi',
    cwd: REPO_ROOT,
    toolCall: { name: 'run_command', args: { CommandLine: envICmd } },
  }, baseEnv);
  assert.equal(agyEnvI.decision, 'deny');
  assert.match(agyEnvI.reason || '', /HOME.*unset.*os\.homedir\(\)/i);
});

await test('guard-install-isolation handles -- in hasSkillsAdd, npm x, pnpm dlx, PowerShell tool, and Windows set/$env: forms', () => {
  const realHome = userInfo().homedir;
  const env = { HOME: realHome, CLAUDE_CONFIG_DIR: '/outside/profile' };

  // -- skipping in hasSkillsAdd + npm x + pnpm dlx
  for (const command of [
    'HOME=/tmp/test npm exec skills -- add .',
    'HOME=/tmp/test npm exec -- skills add .',
    'HOME=/tmp/test npm x skills -- add .',
    'HOME=/tmp/test npm x skills add .',
    'HOME=/tmp/test npm -y x skills -- add .',
    'HOME=/tmp/test pnpm dlx skills -- add .',
    'HOME=/tmp/test npx skills -- add .',
    'HOME=/tmp/test skills -- add .',
  ]) {
    assert.ok(
      checkInstallIsolationEvent({ toolName: 'Bash', command, cwd: REPO_ROOT }, env),
      `Expected deny for: ${command}`
    );
  }
  for (const command of [
    'npm exec skills -- add .',
    'npm x skills -- add .',
    'pnpm dlx skills -- add .',
    'HOME=/tmp/test npm run build',
  ]) {
    assert.equal(
      checkInstallIsolationEvent({ toolName: 'Bash', command, cwd: REPO_ROOT }, env),
      null,
      `Expected allow for: ${command}`
    );
  }

  // PowerShell recognized as shell tool in isShellTool and across guards
  assert.equal(isShellTool('PowerShell'), true);
  assert.equal(isShellTool('powershell'), true);
  assert.ok(checkSecretsEvent({ toolName: 'PowerShell', command: 'cat .env', filePath: '', cwd: REPO_ROOT }));
  assert.equal(checkSecretsEvent({ toolName: 'PowerShell', command: 'echo ok', filePath: '', cwd: REPO_ROOT }), null);
  assert.equal(checkDeleteOutsideEvent({ toolName: 'PowerShell', command: 'rm -rf /', cwd: REPO_ROOT }, {})?.action, 'deny');
  assert.ok(checkProtectedPushEvent({ toolName: 'PowerShell', command: 'git push --force origin main', cwd: GUARDED_REPO }, {}));
  assert.ok(checkHeadlessAgentsEvent({ toolName: 'PowerShell', command: 'claude -p hi', cwd: REPO_ROOT }));
  assert.equal(checkHeadlessAgentsEvent({ toolName: 'PowerShell', command: 'echo ok', cwd: REPO_ROOT }), null);

  // Windows set HOME=... and PowerShell $env:HOME=... forms
  for (const [toolName, command] of [
    ['Bash', 'set HOME=/tmp/test && node scripts/install.mjs'],
    ['Bash', 'set "HOME=/tmp/test" && node scripts/install.mjs'],
    ['PowerShell', "$env:HOME='/tmp/test'; node scripts/install.mjs"],
    ['PowerShell', '$env:HOME = "/tmp/test"; skills add .'],
    ['Bash', '$env:HOME=/tmp/test; npx skills add .'],
  ]) {
    assert.ok(
      checkInstallIsolationEvent({ toolName, command, cwd: REPO_ROOT }, env),
      `Expected deny for Windows form (${toolName}): ${command}`
    );
    const res = runHook('hooks/guard-install-isolation.mjs', {
      tool_name: toolName,
      tool_input: { command },
      cwd: REPO_ROOT,
    }, env);
    assert.equal(res.hookSpecificOutput?.permissionDecision, 'deny', `CLI deny for (${toolName}): ${command}`);
  }

  // Properly isolated Windows forms and POSIX `set -e` remain allowed
  for (const [toolName, command] of [
    ['PowerShell', "$env:HOME='/tmp/t'; $env:CLAUDE_CONFIG_DIR='/tmp/t/.claude'; $env:CODEX_HOME='/tmp/t/.codex'; $env:XDG_CONFIG_HOME='/tmp/t/.config'; node scripts/install.mjs"],
    ['Bash', 'set HOME=/tmp/t && set CLAUDE_CONFIG_DIR=/tmp/t/.claude && set CODEX_HOME=/tmp/t/.codex && set XDG_CONFIG_HOME=/tmp/t/.config && node scripts/install.mjs'],
    ['Bash', 'set -e && node scripts/install.mjs'],
  ]) {
    assert.equal(
      checkInstallIsolationEvent({ toolName, command, cwd: REPO_ROOT }, env),
      null,
      `Expected allow for (${toolName}): ${command}`
    );
  }
});

await test('guard-install-isolation denies PowerShell tool_name payloads installing outside isolation', () => {
  const realHome = userInfo().homedir;
  const baseEnv = { HOME: realHome, CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined, XDG_CONFIG_HOME: undefined };

  const psEnvOverride = runHook('hooks/guard-install-isolation.mjs', {
    tool_name: 'PowerShell',
    tool_input: { command: "$env:HOME='C:\\x'; npx skills add raihan0x1/hanster -g" },
    cwd: REPO_ROOT,
  }, baseEnv);
  assert.equal(
    psEnvOverride.hookSpecificOutput?.permissionDecision,
    'deny',
    'Expected PowerShell $env:HOME override without isolated config dirs to be denied'
  );

  const psBadIsolation = runHook('hooks/guard-install-isolation.mjs', {
    tool_name: 'PowerShell',
    tool_input: { command: 'npx skills add raihan0x1/hanster -g' },
    cwd: REPO_ROOT,
  }, { HOME: join(tmpdir(), 'hanster-ps-isolated'), CLAUDE_CONFIG_DIR: '/outside/profile', CODEX_HOME: undefined, XDG_CONFIG_HOME: undefined });
  assert.equal(
    psBadIsolation.hookSpecificOutput?.permissionDecision,
    'deny',
    'Expected PowerShell plain install with isolated HOME and outside CLAUDE_CONFIG_DIR to be denied'
  );
});

await test('guard-install-isolation denies generic shell-bypass forms via shared analyzer and allows safe equivalents', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-iso-bypass-'));
  try {
    writeFileSync(join(scratch, 'install.sh'), '#!/usr/bin/env bash\nHOME=/tmp/test node scripts/install.mjs\n');
    writeFileSync(join(scratch, 'setup.sh'), '#!/usr/bin/env bash\nnode scripts/install.mjs\n');
    writeFileSync(join(scratch, 'safe.sh'), '#!/usr/bin/env bash\necho "safe script"\n');
    if (process.platform !== 'win32') {
      chmodSync(join(scratch, 'setup.sh'), 0o755);
      chmodSync(join(scratch, 'safe.sh'), 0o755);
    }

    const env = { HOME: userInfo().homedir, CLAUDE_CONFIG_DIR: '/outside/profile' };
    const hook = (command, envOverride = env) =>
      runHook('hooks/guard-install-isolation.mjs', {
        tool_name: 'Bash',
        tool_input: { command },
        cwd: scratch,
      }, envOverride);
    const agyHook = (command, envOverride = env) =>
      runHook('hooks/guard-install-isolation.mjs', {
        conversationId: 'c-iso-bypass',
        cwd: scratch,
        toolCall: { name: 'run_command', args: { CommandLine: command } },
      }, envOverride);

    const bypasses = [
      ['pipe-to-shell', 'echo "HOME=/tmp/test node scripts/install.mjs" | sh'],
      ['base64|sh', 'echo SE9NRT0vdG1wL3Rlc3Qgbm9kZSBzY3JpcHRzL2luc3RhbGwubWpz | base64 -d | sh'],
      ['here-string', 'bash <<< "HOME=/tmp/test node scripts/install.mjs"'],
      ['eval', 'eval "HOME=/tmp/test node scripts/install.mjs"'],
      ['setsid', 'setsid env HOME=/tmp/test node scripts/install.mjs'],
      ['stdbuf', 'stdbuf -oL env HOME=/tmp/test node scripts/install.mjs'],
      ['script -c', 'script -q /dev/null -c "HOME=/tmp/test node scripts/install.mjs"'],
      ['find -exec', 'find . -maxdepth 0 -exec env HOME=/tmp/test node scripts/install.mjs \\;'],
      ['xargs', 'echo scripts/install.mjs | xargs env HOME=/tmp/test node'],
      ['node -e child_process', 'node -e "require(\'child_process\').execFileSync(\'node\', [\'scripts/install.mjs\'], { env: { ...process.env, HOME: \'/tmp/test\' } })"'],
      ['bash ./install.sh script reading', 'bash ./install.sh'],
      ['direct script execution', 'HOME=/tmp/x ./setup.sh'],
      ['nested bash -c depth > 2', 'bash -c "bash -c \'bash -c \\"bash -c \\\\\\"HOME=/tmp/test node scripts/install.mjs\\\\\\"\\"\'"'],
    ];
    assert.equal(bypasses.length, 13);

    for (const [label, command] of bypasses) {
      assert.equal(
        hook(command).hookSpecificOutput?.permissionDecision,
        'deny',
        `Expected Bash deny for ${label}: ${command}`
      );
      assert.equal(
        agyHook(command).decision,
        'deny',
        `Expected Antigravity deny for ${label}: ${command}`
      );
      assert.match(
        checkOpenCodeTool('bash', { command }, scratch, env) || '',
        /guard-install-isolation/,
        `Expected OpenCode deny for ${label}: ${command}`
      );
    }

    // Missing script under partial HOME override fails closed too
    assert.equal(
      hook('HOME=/tmp/x ./missing-setup.sh').hookSpecificOutput?.permissionDecision,
      'deny',
      'Expected deny for unverified missing script under partial HOME override'
    );

    // Safe equivalents stay allowed
    const allowed = [
      'echo "echo ok" | sh',
      'echo ZWNobyBvaw== | base64 -d | sh',
      'bash <<< "echo ok"',
      'eval "echo ok"',
      'bash ./safe.sh',
      'HOME=/tmp/x ./safe.sh',
      'HOME=/tmp/x echo ok; node scripts/install.mjs',
      'node -e "require(\'child_process\').execFileSync(\'node\', [\'--version\'], { env: { ...process.env, HOME: \'/tmp/test\' } })"',
      'node -e "require(\'child_process\').execFileSync(\'node\', [\'scripts/install.mjs\'], { env: { ...process.env, HOME: \'/tmp/t\', CLAUDE_CONFIG_DIR: \'/tmp/t/.claude\', CODEX_HOME: \'/tmp/t/.codex\', XDG_CONFIG_HOME: \'/tmp/t/.config\' } })"',
      'node -e "require(\'child_process\').execFileSync(\'node\', [\'scripts/install.mjs\'], { env: { PATH: process.env.PATH, HOME: \'/tmp/t\' } })"',
    ];
    for (const command of allowed) {
      assert.deepEqual(hook(command), {}, `Expected Bash allow for safe command: ${command}`);
      assert.deepEqual(agyHook(command), {}, `Expected Antigravity allow for safe command: ${command}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test('check-suite fails when hooks/claude-codex-hooks.json or codex-hooks.json matches Bash without PowerShell (literal or regex)', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'hanster-ps-matcher-'));
  try {
    for (const rel of [
      'skills', 'rules', 'scripts', 'docs', 'hooks', '.claude-plugin', '.codex-plugin', '.agents', '.github',
      'plugin.json', 'hooks.json', 'LICENSE', 'NOTICE.md', 'GLOSSARY.md', 'CONSTRAINTS.md', 'README.md',
    ]) {
      cpSync(join(REPO_ROOT, rel), join(fixture, rel), { recursive: true });
    }
    const ccPath = join(fixture, 'hooks/claude-codex-hooks.json');
    const codexPath = join(fixture, 'hooks/codex-hooks.json');
    const ccOrig = readFileSync(ccPath, 'utf8');
    const codexOrig = readFileSync(codexPath, 'utf8');

    // Baseline literal matchers (including Bash|PowerShell) pass
    assert.equal(checkSuite(fixture).ok, true, 'Baseline Bash|PowerShell literal matchers must pass');

    // Plain literal Bash without PowerShell
    writeFileSync(ccPath, ccOrig.replaceAll('Bash|PowerShell', 'Bash'));
    let res = checkSuite(fixture);
    assert.equal(res.ok, false, 'Expected checkSuite to fail when Bash matchers omit PowerShell');
    assert.ok(
      res.errors.some(e => e.includes('PreToolUse matcher "Bash|Read|Write|Edit|MultiEdit|Grep" includes Bash without PowerShell')),
      `Expected guard-secrets Bash-without-PowerShell error, got:\n${res.errors.join('\n')}`
    );
    assert.ok(
      res.errors.some(e => e.includes('PreToolUse matcher "Bash" includes Bash without PowerShell')),
      `Expected shell guards Bash-without-PowerShell error, got:\n${res.errors.join('\n')}`
    );

    // Regex matchers hiding a missing PowerShell must be rejected in both manifests
    for (const badMatcher of ['(Bash)', '^Bash$', 'Bash*', 'Bash+', 'B.sh', '(Bash|Read)', 'Bash|Power', 'Bash|', '[B]ash']) {
      const replaceShellGroup = (raw) => raw.replace('"matcher": "Bash|PowerShell"', `"matcher": "${badMatcher}"`);
      writeFileSync(ccPath, replaceShellGroup(ccOrig));
      writeFileSync(codexPath, replaceShellGroup(codexOrig));
      res = checkSuite(fixture);
      assert.equal(res.ok, false, `Expected checkSuite to reject regex matcher "${badMatcher}"`);
      assert.ok(
        res.errors.some(e => e.includes(`hooks/claude-codex-hooks.json PreToolUse matcher "${badMatcher}" includes Bash without PowerShell`)),
        `Expected claude-codex-hooks error for "${badMatcher}", got:\n${res.errors.join('\n')}`
      );
      assert.ok(
        res.errors.some(e => e.includes(`hooks/codex-hooks.json PreToolUse matcher "${badMatcher}" includes Bash without PowerShell`)),
        `Expected codex-hooks error for "${badMatcher}", got:\n${res.errors.join('\n')}`
      );
    }

    // Invalid regex syntax in a matcher must also fail
    const badRegex = '[Bash';
    writeFileSync(ccPath, ccOrig.replace('"matcher": "Bash|PowerShell"', `"matcher": "${badRegex}"`));
    writeFileSync(codexPath, codexOrig.replace('"matcher": "Bash|PowerShell"', `"matcher": "${badRegex}"`));
    res = checkSuite(fixture);
    assert.equal(res.ok, false, 'Expected checkSuite to reject invalid regex matcher');
    assert.ok(
      res.errors.some(e => e.includes(`PreToolUse matcher "${badRegex}" is not a valid regular expression`)),
      `Expected invalid regex error, got:\n${res.errors.join('\n')}`
    );

    // Valid non-Bash literal matcher group (e.g. Read|Write) plus valid Bash|PowerShell group passes
    const addNonBashGroup = (raw) => {
      const parsed = JSON.parse(raw);
      parsed.hooks.PreToolUse.push({ matcher: 'Read|Write', hooks: [] });
      return JSON.stringify(parsed, null, 2);
    };
    writeFileSync(ccPath, addNonBashGroup(ccOrig));
    writeFileSync(codexPath, addNonBashGroup(codexOrig));
    res = checkSuite(fixture);
    assert.equal(res.ok, true, `Expected valid Bash|PowerShell + Read|Write matchers to pass, got:\n${res.errors.join('\n')}`);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

await test('check-suite fails on duplicate JSON keys in hooks.json and hooks/claude-codex-hooks.json', () => {
  // Direct parser unit checks
  const dups = findDuplicateJsonKeys('{"hooks":[{"type":"command","command":"a","command":"b"},{"command":"c"}]}');
  assert.equal(dups.length, 1);
  assert.equal(dups[0].key, 'command');
  assert.equal(dups[0].path, 'hooks[0].command');
  const unicodeDups = findDuplicateJsonKeys('{"command":"a","comm\\u0061nd":"b"}');
  assert.equal(unicodeDups.length, 1);
  assert.equal(unicodeDups[0].key, 'command');
  assert.deepEqual(findDuplicateJsonKeys('{"a":[{"command":"1"},{"command":"2"}]}'), []);

  // End-to-end checkSuite fixture replicating a conflict merge keeping duplicate "command" keys
  const fixture = mkdtempSync(join(tmpdir(), 'hanster-dupkey-'));
  try {
    for (const rel of [
      'skills', 'rules', 'scripts', 'docs', 'hooks', '.claude-plugin', '.codex-plugin', '.agents',
      'plugin.json', 'hooks.json', 'LICENSE', 'NOTICE.md', 'GLOSSARY.md', 'README.md',
    ]) {
      cpSync(join(REPO_ROOT, rel), join(fixture, rel), { recursive: true });
    }
    const agyRaw = readFileSync(join(fixture, 'hooks.json'), 'utf8');
    writeFileSync(
      join(fixture, 'hooks.json'),
      agyRaw.replace(
        '"command": "node ./hooks/guard-protected-push.mjs",',
        '"command": "node ./hooks/guard-protected-push.mjs",\n            "command": "node ./hooks/guard-install-isolation.mjs",'
      )
    );
    const ccRaw = readFileSync(join(fixture, 'hooks/claude-codex-hooks.json'), 'utf8');
    writeFileSync(
      join(fixture, 'hooks/claude-codex-hooks.json'),
      ccRaw.replace(
        '"command": "node \\"${CLAUDE_PLUGIN_ROOT}/hooks/guard-protected-push.mjs\\"",',
        '"command": "node \\"${CLAUDE_PLUGIN_ROOT}/hooks/guard-protected-push.mjs\\"",\n            "command": "node \\"${CLAUDE_PLUGIN_ROOT}/hooks/guard-install-isolation.mjs\\"",'
      )
    );

    const res = checkSuite(fixture);
    assert.equal(res.ok, false, 'Expected checkSuite to fail on duplicate JSON keys');
    assert.ok(
      res.errors.some(e => e.includes('Duplicate JSON key "command" in hooks.json')),
      `Expected duplicate key error for hooks.json, got:\n${res.errors.join('\n')}`
    );
    assert.ok(
      res.errors.some(e => e.includes('Duplicate JSON key "command" in hooks/claude-codex-hooks.json')),
      `Expected duplicate key error for hooks/claude-codex-hooks.json, got:\n${res.errors.join('\n')}`
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

await test('install runner isolates inherited Claude profiles and rejects symlink escapes', proveInstallIsolation);

await test('install.mjs and guard-install-isolation.mjs still execute when invoked through symlinks', () => {
  const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';

  // 1. scripts/install.mjs via directory symlink inside runner temp root
  const dirRunner = createInstallRunner();
  try {
    const linkedRepo = join(dirRunner.home, 'linked-repo');
    symlinkSync(REPO_ROOT, linkedRepo, dirLinkType);
    const out = dirRunner.exec(process.execPath, [join(linkedRepo, 'scripts/install.mjs'), '--agents', 'codex', '--with-hooks']);
    assert.match(out, /hanster install:/);
    assert.equal(lstatSync(join(dirRunner.home, '.agents/skills/ask-hanster')).isSymbolicLink(), true);
    assert.equal(lstatSync(join(dirRunner.home, '.codex/hooks.json')).isFile(), true);
  } finally {
    dirRunner.cleanup();
  }

  // 2. scripts/install.mjs via file symlink inside runner temp root (POSIX)
  if (process.platform !== 'win32') {
    const fileRunner = createInstallRunner();
    try {
      const installLink = join(fileRunner.home, 'install-link.mjs');
      symlinkSync(join(REPO_ROOT, 'scripts/install.mjs'), installLink);
      const out = fileRunner.exec(process.execPath, [installLink, '--agents', 'codex', '--with-hooks']);
      assert.match(out, /hanster install:/);
      assert.equal(lstatSync(join(fileRunner.home, '.agents/skills/ask-hanster')).isSymbolicLink(), true);
      assert.equal(lstatSync(join(fileRunner.home, '.codex/hooks.json')).isFile(), true);
    } finally {
      fileRunner.cleanup();
    }
  }

  // 3. hooks/guard-install-isolation.mjs via directory and file symlinks still denies unsafe installs
  const tmp = mkdtempSync(join(tmpdir(), 'hanster-guard-link-'));
  try {
    const linkedRepo = join(tmp, 'repo-link');
    symlinkSync(REPO_ROOT, linkedRepo, dirLinkType);
    const targets = [join(linkedRepo, 'hooks/guard-install-isolation.mjs')];
    if (process.platform !== 'win32') {
      const hookLink = join(tmp, 'guard-install-isolation-link.mjs');
      symlinkSync(join(REPO_ROOT, 'hooks/guard-install-isolation.mjs'), hookLink);
      targets.push(hookLink);
    }
    const env = { ...process.env, HOME: userInfo().homedir, CLAUDE_CONFIG_DIR: '/outside/profile' };
    if (process.platform === 'win32') env.USERPROFILE = userInfo().homedir;
    else delete env.USERPROFILE;
    const unsafePayload = JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'T=$(mktemp -d); HOME=$T npx -y skills add raihan0x1/hanster -g -a claude-code --symlink -y' },
      cwd: REPO_ROOT,
    });
    const safePayload = JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'npx -y skills add raihan0x1/hanster -g -a claude-code --symlink -y' },
      cwd: REPO_ROOT,
    });
    for (const target of targets) {
      const denied = JSON.parse(execFileSync(process.execPath, [target], { input: unsafePayload, encoding: 'utf8', env }).trim());
      assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny', `Expected deny via symlink ${target}`);
      const allowed = JSON.parse(execFileSync(process.execPath, [target], { input: safePayload, encoding: 'utf8', env }).trim());
      assert.deepEqual(allowed, {}, `Expected allow via symlink ${target}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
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
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } }, null, 2)
    );
    mkdirSync(join(fakeHome, '.gemini/config'), { recursive: true });
    writeFileSync(
      join(fakeHome, '.gemini/config/hooks.json'),
      JSON.stringify({ 'orca-status': { PreInvocation: [{ type: 'command', command: 'echo ok' }] } }, null, 2)
    );

    // Dry-run changes nothing
    const dry = runner.runInstall({ dryRun: true, withGlobalRule: true, withHooks: true });
    assert.equal(dry.skills.length, 15);
    assert.equal(existsSync(join(fakeHome, '.claude/skills/ask-hanster')), false);

    // Real install across all 4 agents + global rule + hooks
    const installed = runner.runInstall({ withGlobalRule: true, withHooks: true });
    for (const p of [
      '.claude/skills/ask-hanster',
      '.claude/skills/setup-hanster',
      '.claude/skills/recast',
      '.agents/skills/ask-hanster',
      '.agents/skills/recast',
      '.gemini/config/skills/ask-hanster',
      '.config/opencode/skills/ask-hanster',
    ]) {
      assert.equal(lstatSync(join(fakeHome, p)).isSymbolicLink(), true, `Expected symlink at ${p}`);
    }
    // Verify hooks merged cleanly while preserving existing rtk & orca-status hooks
    const claudeCfg = JSON.parse(readFileSync(join(fakeHome, '.claude/settings.json'), 'utf8'));
    const claudePreCmds = claudeCfg.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
    assert.ok(claudePreCmds.includes('rtk hook claude'), 'Existing rtk hook must be preserved');
    assert.ok(claudePreCmds.some((c) => c.includes('guard-secrets.mjs')), 'Hanster guard-secrets must be installed');
    assert.ok(claudePreCmds.some((c) => c.includes('guard-wsl-disk.mjs')), 'Hanster guard-wsl-disk must be installed');
    assert.ok(claudePreCmds.some((c) => c.includes('guard-headless-agents.mjs')), 'Hanster guard-headless-agents must be installed');
    assert.ok(claudePreCmds.some((c) => c.includes('guard-install-isolation.mjs')), 'Hanster guard-install-isolation must be installed');
    const codexCfg = JSON.parse(readFileSync(join(fakeHome, '.codex/hooks.json'), 'utf8'));
    const codexPreCmds = codexCfg.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
    assert.ok(codexPreCmds.some((c) => c.includes('--client codex')), 'Codex hooks must include --client codex');
    const agyCfg = JSON.parse(readFileSync(join(fakeHome, '.gemini/config/hooks.json'), 'utf8'));
    assert.ok(agyCfg['orca-status'] && agyCfg['hanster-suite'], 'Antigravity hooks must preserve orca-status and add hanster-suite');
    const openCodePlugin = join(fakeHome, '.config/opencode/plugins/hanster-guards.js');
    assert.ok(readFileSync(openCodePlugin, 'utf8').includes(pathToFileURL(join(REPO_ROOT, 'hooks/opencode-guards.mjs')).href));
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
    const rerun = runner.runInstall({ withGlobalRule: true, withHooks: true });
    assert.ok(rerun.actions.every((a) => a.op === 'ok'), 'Second install run should converge with no changes');

    // Uninstall removes only Hanster symlinks & hooks and leaves ardia, rtk, and orca-status untouched
    runner.runInstall({ uninstall: true, withGlobalRule: true, withHooks: true });
    assert.equal(existsSync(join(fakeHome, '.claude/skills/ask-hanster')), false);
    assert.equal(existsSync(join(fakeHome, '.agents/skills/ask-hanster')), false);
    assert.equal(existsSync(join(fakeHome, '.agents/skills/ardia/SKILL.md')), true, 'External Tool Skill ardia must stay untouched');
    const claudeAfter = JSON.parse(readFileSync(join(fakeHome, '.claude/settings.json'), 'utf8'));
    const claudeAfterCmds = claudeAfter.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
    assert.deepEqual(claudeAfterCmds, ['rtk hook claude']);
    const agyAfter = JSON.parse(readFileSync(join(fakeHome, '.gemini/config/hooks.json'), 'utf8'));
    assert.ok(agyAfter['orca-status'] && !agyAfter['hanster-suite']);
    assert.equal(existsSync(openCodePlugin), false, 'Uninstall must remove the OpenCode guard plugin');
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

await test('guard-secrets catches Antigravity TargetFile/AbsolutePath aliases, Keychain dumps, service accounts, and .ssh archives', () => {
  const agyTargetFile = runHook('hooks/guard-secrets.mjs', {
    conversationId: 'c2',
    cwd: REPO_ROOT,
    toolCall: { name: 'edit_file', args: { TargetFile: '/app/.env.production' } },
  });
  assert.equal(agyTargetFile.decision, 'deny');

  const agyAbsPath = runHook('hooks/guard-secrets.mjs', {
    conversationId: 'c3',
    cwd: REPO_ROOT,
    toolCall: { name: 'view_file', args: { AbsolutePath: '/opt/example/.ssh/id_rsa' } },
  });
  assert.equal(agyAbsPath.decision, 'deny');

  const agyPypirc = runHook('hooks/guard-secrets.mjs', {
    conversationId: 'c4',
    cwd: REPO_ROOT,
    toolCall: { name: 'read_file', args: { Path: '/opt/example/.pypirc' } },
  });
  assert.equal(agyPypirc.decision, 'deny');

  for (const cmd of [
    'security find-generic-password -s typesafe-api-key -w',
    'cat ./secrets/service-account.json',
    'tar czf /tmp/keys.tgz ~/.ssh',
    'bash -c "cat .env"',
  ]) {
    const res = runHook('hooks/guard-secrets.mjs', {
      cwd: REPO_ROOT,
      tool_name: 'Bash',
      tool_input: { command: cmd },
    });
    assert.equal(res.hookSpecificOutput?.permissionDecision, 'deny', `Expected deny for: ${cmd}`);
  }

  // The other 6 hooks must fail-open cleanly ({}) on empty or malformed stdin.
  // guard-headless-agents.mjs is intentionally carved out: it fails closed (ask/deny) so malformed input
  // can never bypass the headless subscription-quota gate.
  for (const hook of ['hooks/guard-secrets.mjs', 'hooks/guard-delete-outside.mjs', 'hooks/guard-protected-push.mjs', 'hooks/guard-install-isolation.mjs', 'hooks/guard-wsl-disk.mjs', 'hooks/session-context.mjs']) {
    for (const bad of ['', '{broken json', 'null']) {
      assert.deepEqual(runHook(hook, bad), {}, `Expected {} fail-open for ${hook} on "${bad}"`);
    }
  }
  for (const bad of ['', '{broken json', 'null']) {
    // Ambiguous client (no client flag/env and unparseable stdin): emit dual-client response so Antigravity
    // honors `decision: "deny"` (instead of failing open on Claude-only JSON) while Claude Code sees `ask`.
    const unknownBad = runHook('hooks/guard-headless-agents.mjs', bad);
    assert.equal(unknownBad.decision, 'deny', `Expected Antigravity-safe deny on unknown client for "${bad}"`);
    assert.equal(unknownBad.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask on unknown client for "${bad}"`);
    const ccBad = runHook('hooks/guard-headless-agents.mjs', bad, { HANSTER_HOOK_CLIENT: 'claude' });
    assert.equal(ccBad.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask fail-closed for guard-headless-agents.mjs on "${bad}"`);
    assert.equal(ccBad.decision, undefined, `Expected pure Claude shape when client is explicitly claude on "${bad}"`);
    const codexBad = runHook('hooks/guard-headless-agents.mjs', bad, { HANSTER_HOOK_CLIENT: 'codex' });
    assert.equal(codexBad.hookSpecificOutput?.permissionDecision, 'deny', `Expected deny fail-closed for guard-headless-agents.mjs (codex) on "${bad}"`);
    const agyExplicitBad = runHook('hooks/guard-headless-agents.mjs', bad, { HANSTER_HOOK_CLIENT: 'antigravity' });
    assert.equal(agyExplicitBad.decision, 'deny', `Expected Antigravity deny fail-closed on explicit antigravity client for "${bad}"`);
    assert.equal(agyExplicitBad.hookSpecificOutput, undefined, `Expected pure Antigravity shape when client is explicitly antigravity on "${bad}"`);
  }
  const agyBad = runHook('hooks/guard-headless-agents.mjs', '{"toolCall":{"name":"run_command"');
  assert.equal(agyBad.decision, 'deny', 'Expected Antigravity deny fail-closed on truncated toolCall JSON');
  assert.equal(agyBad.hookSpecificOutput, undefined, 'Expected pure Antigravity shape on truncated toolCall JSON');

  // Safe ~/.ssh/config and echo text mentioning ~/.ssh/config remain allowed
  for (const cmd of [
    'grep -i myhost ~/.ssh/config',
    'echo "=== Check ~/.ssh/config ===" && grep -i myhost ~/.ssh/config',
  ]) {
    assert.deepEqual(
      runHook('hooks/guard-secrets.mjs', { cwd: REPO_ROOT, tool_name: 'Bash', tool_input: { command: cmd } }),
      {},
      `Expected allow for safe ssh config command: ${cmd}`
    );
  }

  for (const cmd of [
    'python3 -c "import shutil; shutil.rmtree(\'/opt/outside/dir\')"',
    'node -e "require(\'fs\').rmSync(\'/opt/outside/dir\',{recursive:true})"',
    'bash -c "cd / && rm -rf opt"',
  ]) {
    const res = runHook('hooks/guard-delete-outside.mjs', {
      cwd: REPO_ROOT,
      tool_name: 'Bash',
      tool_input: { command: cmd },
    });
    assert.equal(res.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask for: ${cmd}`);
  }

  // Dry-run push to main must remain allowed; --mirror and sh -c force push must ask on Claude / deny on Codex
  const dryPush = runHook('hooks/guard-protected-push.mjs', {
    cwd: GUARDED_REPO,
    tool_name: 'Bash',
    tool_input: { command: 'git push --dry-run origin main' },
  });
  assert.deepEqual(dryPush, {});

  for (const cmd of [
    'git push --mirror origin',
    'sh -c "git push --force origin feat"',
  ]) {
    const res = runHook('hooks/guard-protected-push.mjs', {
      cwd: GUARDED_REPO,
      tool_name: 'Bash',
      tool_input: { command: cmd },
    });
    assert.equal(res.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask for: ${cmd}`);
  }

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

  const returnReportLine = askSkill.split(/\r?\n/).find((line) => line.includes('Report when the user comes back:'));
  assert.ok(returnReportLine, 'ask-hanster/SKILL.md must define the return-report format');
  assert.match(returnReportLine, /one sentence.*waiting on the user/i, 'Return report must open with one sentence about what is waiting on the user');
  assert.match(returnReportLine, /summarize what happened/i, 'Return report must briefly summarize what happened');
  assert.match(returnReportLine, /decisions.*belong to the user/i, 'Return report must list decisions that belong to the user');
  assert.match(returnReportLine, /recommendation.*evidence.*risk/i, 'Return report must include recommendation, evidence, and risk');
  assert.match(returnReportLine, /one reply/i, 'Return report must let the user decide everything in one reply');

  const recallLine = askSkill.split(/\r?\n/).find((line) => line.includes('Recall before starting or resuming work:'));
  assert.ok(recallLine, 'ask-hanster/SKILL.md must define the pre-work recall brief');
  assert.match(recallLine, /time range and topic/i, 'Recall brief must set the time range and topic');
  assert.match(recallLine, /PRs and branches.*`git` or `gh`/i, 'Recall brief must check PRs and branches with git or gh');
  assert.match(recallLine, /short summary/i, 'Recall brief must include a short summary');
  assert.match(recallLine, /status of each thread/i, 'Recall brief must include the status of each thread');
  assert.match(recallLine, /recurring problems/i, 'Recall brief must include recurring problems');
  assert.match(recallLine, /one next step/i, 'Recall brief must end with one next step');

  const buildLeverLine = globalRule.split(/\r?\n/).find((line) => line.includes('Build the lever:'));
  assert.ok(buildLeverLine, 'rules/AGENTS.md must define the Build the lever guardrail');
  assert.match(buildLeverLine, /first unit by hand/i, 'Build the lever must start with the first unit by hand');
  assert.match(buildLeverLine, /smallest rerunnable tool/i, 'Build the lever must build the smallest rerunnable tool');
  assert.match(buildLeverLine, /rerunning on that same unit/i, 'Build the lever must prove the tool on that same unit');

  const blueprintSkill = readFileSync(join(REPO_ROOT, 'skills/blueprint/SKILL.md'), 'utf8');
  const idempotentLine = blueprintSkill.split(/\r?\n/).find((line) => line.includes('Make operations idempotent:'));
  assert.ok(idempotentLine, 'blueprint/SKILL.md must define the idempotent operations rule');
  assert.match(idempotentLine, /derive each step from the current state/i, 'Idempotent rule must derive each step from current state');
  assert.match(idempotentLine, /leftovers.*earlier run.*stale/i, 'Idempotent rule must require earlier-run leftovers to be recognizable as stale');
  assert.match(idempotentLine, /temp file.*rename/i, 'Idempotent rule must write to a temp file then rename');
  assert.match(idempotentLine, /runs twice or crashes at each point/i, 'Idempotent rule must ask what happens if it runs twice or crashes at each point');

  const forgeSkill = readFileSync(join(REPO_ROOT, 'skills/forge/SKILL.md'), 'utf8');
  const multiAttemptLine = forgeSkill.split(/\r?\n/).find((line) => line.startsWith('4. ') && line.includes('more than one approach'));
  assert.ok(multiAttemptLine, 'forge/SKILL.md must define step 4 for competing approaches');
  assert.match(multiAttemptLine, /before trying.*three to six criteria you can score/i, 'Forge step 4 must require three to six scorable criteria before trying');
  assert.match(multiAttemptLine, /score each attempt against each criterion/i, 'Forge step 4 must require scoring each attempt against each criterion');
  assert.match(multiAttemptLine, /only when the quota for an extra model is approved/i, 'Forge step 4 must require approved quota before running an extra judge model');
  assert.match(multiAttemptLine, /different model.*took no part in the attempts/i, 'Forge step 4 must use a judge on a different model that took no part in the attempts');
  assert.ok(multiAttemptLine.includes('../ask-hanster/references/model-router.md'), 'Forge step 4 must link ../ask-hanster/references/model-router.md for picking the judge model');
  assert.match(multiAttemptLine, /criteria.*diffs\/results.*never the authors' self-scores/i, 'Forge step 4 must give the judge only criteria and candidate diffs/results, never authors\' self-scores');
  assert.match(multiAttemptLine, /pick a different winner or (?:say to |recommend )?combin/i, 'Forge step 4 must allow the judge to pick a different winner or combine parts');
  assert.match(multiAttemptLine, /otherwise.*score.*yourself.*same-model judge/i, 'Forge step 4 must fall back to self-scoring and note same-model judge when extra-model quota is not approved');
  assert.match(multiAttemptLine, /\.scratch\/<task>\/decisions\.md.*creating it if missing.*append-only/i, 'Forge step 4 must record the verdict in .scratch/<task>/decisions.md (creating if missing, append-only)');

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
  const personalModeMatch = evolveSkill.match(/## Personal Working-Style Mode \(`<handle>-mode`\)[\s\S]*$/);
  assert.ok(personalModeMatch, 'evolve/SKILL.md must define a Personal Working-Style Mode (`<handle>-mode`) section');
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
  const evolveSec3 = evolveSec3Match[0];
  assert.match(evolveSec3, /skill trigger test/i, 'Section 3 must define a skill trigger test');
  assert.match(evolveSec3, /should-trigger requests and similar near-miss requests that must not load the skill/i, 'Section 3 must test should-trigger requests and near-miss requests that must not load the skill');
  assert.match(evolveSec3, /check for route collisions where two or more skills claim the same request/i, 'Section 3 must check for route collisions where two or more skills claim the same request');
  assert.match(evolveSec3, /all skills in `skills\/` at once, not one skill alone/i, 'Section 3 must run across all skills in the suite at once');
  assert.match(evolveSec3, /real user requests from older sessions via \[session-sources\.md\]/i, 'Section 3 must draw real requests from older sessions via session-sources.md');
  assert.match(evolveSec3, /count three misses: missed should-trigger requests, false triggers, and route collisions/i, 'Section 3 must count missed should-trigger requests, false triggers, and route collisions');
  assert.match(evolveSec3, /recommend keeping the new description only if none of the three goes up and at least one goes down; otherwise recommend discarding it/i, 'Section 3 must keep a description only when no miss goes up and at least one goes down, otherwise recommend discarding it');
  assert.match(evolveSec3, /for a brand-new skill, compare against the suite without that skill/i, 'Section 3 must compare a brand-new skill against the suite without that skill');
  assert.match(evolveSec3, /show the trigger test result as part of the proposal in section 4, and apply or keep the description only after the user's explicit approval/i, 'Section 3 must present the trigger test result in the proposal and apply the description only after user approval');
  assert.match(evolveSec3, /extra agent runs this test needs require quota approval first/i, 'Section 3 must require quota approval first for extra agent runs');
  assert.doesNotMatch(evolveSec3, /do(?:es)? not require quota approval|no quota approval/i, 'Section 3 must not waive quota approval');
  assert.doesNotMatch(evolveSec3, /may load/i, 'Section 3 must not let near-miss requests load the skill');
  assert.doesNotMatch(evolveSec3, /\beither\b/i, 'Section 3 keep rule must not weaken to either condition');
  assert.doesNotMatch(evolveSec3, /\b\d+ shipped skills\b/i, 'Section 3 must not hard-code the shipped skill count');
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
  const evolveAblationLine = evolveSec3.split(/\r?\n/).find((line) => line.startsWith('- **Rule ablation test:**'));
  assert.ok(evolveAblationLine, 'evolve/SKILL.md section 3 must define a Rule ablation test bullet');
  assert.match(evolveAblationLine, /run this only when the user asks for it, and only after the number of runs and their estimated cost are approved, per the Stop Point quota rule in `rules\/AGENTS\.md`/i, 'Rule ablation must run only on user request and only after run count and estimated cost are approved');
  assert.match(evolveAblationLine, /replay the user's real tasks, mined from old sessions via \[session-sources\.md\]\(\.\/references\/session-sources\.md\), not invented ones/i, 'Rule ablation must use real tasks mined from old sessions, not invented ones');
  assert.match(evolveAblationLine, /on the weakest model the user actually runs; ask the user which models they run if it is not known/i, 'Rule ablation must test on the weakest model the user actually runs and ask which models they run if unknown');
  assert.match(evolveAblationLine, /score each rule separately by comparing the same task with the rule and without it/i, 'Rule ablation must score each rule separately with and without the rule');
  assert.match(evolveAblationLine, /report results in separate categories, and keep `untested` \(no task exercised the rule\) apart from `no difference`/i, 'Rule ablation must report separate categories and keep untested apart from no difference');
  assert.match(evolveAblationLine, /a rule that is violated both with and without it becomes a hook or a test, per the gate ladder in section 2; it is not deleted/i, 'Rule ablation must turn a rule violated in both arms into a hook or test, not delete it');
  assert.match(evolveAblationLine, /removing a rule is only a proposal, presented in section 4 and applied only after the user's explicit approval/i, 'Rule ablation must present rule removal as a proposal applied only after explicit user approval');
  assert.doesNotMatch(evolveAblationLine, /without (?:user |quota )?approval|may skip quota|skip(?:ping)? (?:the )?quota/i, 'Rule ablation must not allow running or removing without approval');
  assert.doesNotMatch(evolveAblationLine, /delete the rule|remove the rule automatically|automatically (?:delete|remove)/i, 'Rule ablation must not delete rules on its own');
  assert.doesNotMatch(evolveAblationLine, /invented tasks are|made-up tasks/i, 'Rule ablation must not fall back to invented tasks');
  assert.match(evolveAblationLine, /build the no-rule variant in a temporary copy or worktree outside the repo, and never edit the real rule files \(`AGENTS\.md` and rules files\) during the test/i, 'Rule ablation must build the no-rule variant outside the repo and never edit the real rule files');
  assert.doesNotMatch(evolveAblationLine, /edit `?AGENTS\.md`? directly|remove the rule from the real file|edit the real (?:rule )?files? (?:in place|directly)/i, 'Rule ablation must not edit the real rule files directly');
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
  const sharpenLine = askSkill.split(/\r?\n/).find((line) => line.includes('Sharpen before big work:'));
  assert.ok(sharpenLine, 'ask-hanster/SKILL.md must define a sharpen step before big work');
  assert.match(sharpenLine, /before big work/i, 'Sharpen step must trigger before big work');
  assert.match(sharpenLine, /deeper.*not bigger/i, 'Sharpen step must make the request deeper, not bigger');
  assert.match(sharpenLine, /brief/i, 'Sharpen step must output the rewritten request as a brief');
  assert.match(sharpenLine, /ready to send/i, 'Sharpen step must output a brief ready to send to an agent');
  assert.match(sharpenLine, /rules\/AGENTS\.md/, 'Sharpen step must reference rules/AGENTS.md by name');

  const phaseBoundaries = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/phase-boundaries.md'), 'utf8');
  const handoffLine = phaseBoundaries.split(/\r?\n/).find((line) => line.includes('**Handoff note**'));
  assert.ok(handoffLine, 'phase-boundaries.md must define the Handoff note entry');
  assert.match(handoffLine, /rules\/AGENTS\.md/, 'Handoff note must reference rules/AGENTS.md by name');
  assert.match(handoffLine, /next skill/i, 'Handoff note must require naming the next skill');

  for (const forbidden of [/leave out the method/i, /the method/i, /list of steps or skills/i, /step\/skill lists/i, /guessed cause/i]) {
    assert.doesNotMatch(
      askSkill,
      forbidden,
      `ask-hanster/SKILL.md must reference rules/AGENTS.md instead of repeating forbidden-list wording: ${forbidden}`
    );
    assert.doesNotMatch(
      phaseBoundaries,
      forbidden,
      `phase-boundaries.md must reference rules/AGENTS.md instead of repeating forbidden-list wording: ${forbidden}`
    );
  }

  const sliceTemplates = readFileSync(join(REPO_ROOT, 'skills/slice/references/slice-templates.md'), 'utf8');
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

await test('checkup regressions: subshell flags, Claude Grep, CODEX_HOME detection, $TMPDIR/git-clean/bun, switch flags, matcher parity, budget, and all-skill hygiene', () => {
  // 1. Subshell -c flags (-lc, -cl, -c -l, -oc pipefail, --rcfile ... -c, -c --, -c -) must not bypass delete or protected-push guards
  const ws = '/work/repo';
  for (const cmd of [
    'bash -lc "rm -rf /"',
    'bash -cl "rm -rf /"',
    'bash -c -l "rm -rf /"',
    'bash -oc pipefail "rm -rf /"',
    'bash --rcfile /dev/null -c "rm -rf /"',
    'bash -euo pipefail -c "rm -rf ~"',
    'sh -c -- "rm -rf /"',
    'sh -c - "rm -rf /"',
  ]) {
    assert.equal(
      checkDeleteOutsideEvent({ toolName: 'Bash', command: cmd, cwd: ws }, {})?.action,
      'deny',
      `Expected delete deny for: ${cmd}`
    );
  }
  for (const cmd of [
    'bash -lc "git push --force origin feat/x"',
    'bash -cl "git push --force origin feat/x"',
    'bash -c -l "git push --force origin feat/x"',
    'bash -oc pipefail "git push --force origin feat/x"',
    'bash --rcfile /dev/null -c "git push --force origin feat/x"',
    'bash -euo pipefail -c "git push origin main"',
    'sh -c -- "git push --force origin feat/x"',
    'sh -c - "git push --force origin feat/x"',
  ]) {
    assert.ok(
      checkProtectedPushEvent({ toolName: 'Bash', command: cmd, cwd: GUARDED_REPO }, {}),
      `Expected push guard for: ${cmd}`
    );
  }

  // 2. Claude Code Grep and OpenCode grep (path + glob/include, including braces/brackets and negated globs)
  for (const tool_input of [
    { pattern: 'SECRET', path: '/app/.env' },
    { pattern: 'BEGIN', path: '/u/.ssh/id_ed25519' },
    { pattern: 'SECRET', path: '/app', glob: '.env*' },
    { pattern: 'SECRET', path: '/app', glob: '*.key' },
    { pattern: 'SECRET', path: '/app', glob: '{.env,README.md}' },
    { pattern: 'SECRET', path: '/app', glob: '*.{pem,key}' },
    { pattern: 'SECRET', path: '/app', glob: '*.{key,ts}' },
    { pattern: 'SECRET', path: '/app', glob: '.{env,env.local}' },
    { pattern: 'SECRET', path: '/app', glob: '.en{v,v.local}' },
    { pattern: 'SECRET', path: '/app', glob: 'id_{rsa,ed25519}' },
    { pattern: 'SECRET', path: '/app', glob: '**/.{ssh,gnupg}/*' },
    { pattern: 'SECRET', path: '/app', glob: '*.env' },
    { pattern: 'SECRET', path: '/app', glob: '*id_rsa' },
    { pattern: 'SECRET', path: '/app', glob: '[.]env' },
    { pattern: 'SECRET', path: '/app', glob: '*.[k]ey' },
  ]) {
    const res = runHook('hooks/guard-secrets.mjs', { cwd: REPO_ROOT, tool_name: 'Grep', tool_input });
    assert.equal(res.hookSpecificOutput?.permissionDecision, 'deny', `Expected Grep deny for ${JSON.stringify(tool_input)}`);
  }
  for (const tool_input of [
    { pattern: 'API_KEY', path: '/app/.env.example' },
    { pattern: 'export', path: '/app/src', glob: '*.ts' },
    { pattern: 'export', path: '/app/src', glob: '*.env.ts' },
    { pattern: 'export', path: '/app/src', glob: '*.env.example' },
    { pattern: 'export', path: '/app/src', glob: '!*.key' },
    { pattern: 'export', path: '/app/src', glob: '!**/.env' },
    { pattern: 'export', path: '/app/src', glob: '!**/.ssh/*' },
    { pattern: 'export', path: '/app/src', glob: '!.env' },
    { pattern: 'Host', path: '/u/.ssh/config' },
  ]) {
    const res = runHook('hooks/guard-secrets.mjs', { cwd: REPO_ROOT, tool_name: 'Grep', tool_input });
    assert.deepEqual(res, {}, `Expected Grep allow for ${JSON.stringify(tool_input)}`);
  }
  assert.match(checkOpenCodeTool('grep', { pattern: 'SECRET', include: '.env*' }, ws, {}), /guard-secrets/);
  assert.match(checkOpenCodeTool('grep', { pattern: 'SECRET', glob: '*.{pem,key}' }, ws, {}), /guard-secrets/);
  assert.equal(checkOpenCodeTool('grep', { pattern: 'export', glob: '!*.key' }, ws, {}), null);
  assert.equal(checkOpenCodeTool('grep', { pattern: 'export', include: '*.ts' }, ws, {}), null);

  // 3. Claude Code stays interactive (ask) even when CODEX_HOME is exported globally
  const ccWithCodexHomeTranscript = runHook(
    'hooks/guard-protected-push.mjs',
    {
      cwd: GUARDED_REPO,
      transcript_path: '/Users/dev/.claude/projects/repo/t.jsonl',
      tool_name: 'Bash',
      tool_input: { command: 'git push origin main' },
    },
    { CODEX_HOME: '/Users/dev/.codex' }
  );
  assert.equal(ccWithCodexHomeTranscript.hookSpecificOutput?.permissionDecision, 'ask');

  const ccWithCodexHomeEnv = runHook(
    'hooks/guard-protected-push.mjs',
    { cwd: GUARDED_REPO, tool_name: 'Bash', tool_input: { command: 'git push origin main' } },
    { CODEX_HOME: '/Users/dev/.codex', CLAUDE_PROJECT_DIR: REPO_ROOT }
  );
  assert.equal(ccWithCodexHomeEnv.hookSpecificOutput?.permissionDecision, 'ask');

  // 4. guard-delete-outside: Windows path preservation, no double-unquoting, unset/overridden $TMPDIR, quoted git flags, -Xf, --work-tree, bun/deno
  assert.equal(unquotePathWord('C:\\Windows\\System32'), 'C:\\Windows\\System32');
  assert.equal(unquotePathWord('"C:\\Windows\\System32"'), 'C:\\Windows\\System32');
  assert.equal(unquotePathWord('C:\\'), 'C:\\');
  assert.equal(unquotePathWord('\\\\server\\share\\file'), '\\\\server\\share\\file');
  assert.equal(unquotePathWord('..\\escape-dir'), '..\\escape-dir');
  assert.equal(unquotePathWord('.\\child'), '.\\child');
  assert.equal(unquotePathWord('foo\\bar', 'win32'), 'foo\\bar');
  const winGit = parseGitInvocation(tokenizeShellWords('git --work-tree=C:\\Windows clean -fd'), 'C:\\work\\repo', (d) => d);
  assert.equal(winGit.workTree, 'C:\\Windows', 'parseGitInvocation must preserve Windows backslashes in --work-tree=C:\\...');
  assert.equal(
    checkDeleteOutsideEvent({ toolName: 'Bash', command: `rm -rf "'..'"`, cwd: ws }, {}),
    null,
    'Literal quoted filename inside workspace must not be double-unquoted into parent traversal'
  );

  const customTmp = join(tmpdir(), 'hanster-custom-tmp');
  const tmpEnv = { TMPDIR: customTmp };
  const macTmpEnv = { TMPDIR: `${customTmp}/` };
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf $TMPDIR/safe-child', cwd: ws }, tmpEnv), null);
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf ${TMPDIR}/safe-child', cwd: ws }, tmpEnv), null);
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'find $TMPDIR/safe-child -delete', cwd: ws }, tmpEnv), null);
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf $TMPDIR', cwd: ws }, tmpEnv)?.action, 'ask');
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf $TMPDIR/../../etc', cwd: ws }, tmpEnv)?.action, 'ask');
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf ${TMPDIR}../../etc', cwd: ws }, macTmpEnv)?.action, 'ask');
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'find $TMPDIR/../../etc -delete', cwd: ws }, tmpEnv)?.action, 'ask');
  // Unset or reassigned TMPDIR must never silently allow deletes (including bare $TMPDIR and across sh -c)
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf $TMPDIR/etc', cwd: ws }, {})?.action, 'ask');
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf ${TMPDIR}/etc', cwd: ws }, {})?.action, 'ask');
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'find $TMPDIR/etc -delete', cwd: ws }, {})?.action, 'ask');
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf $TMPDIR/', cwd: ws }, {})?.action, 'deny');
  for (const cmd of [
    'TMPDIR=/; rm -rf $TMPDIR/etc',
    'TMPDIR=/; rm -rf $TMPDIR',
    'TMPDIR=/; rm -rf ${TMPDIR}',
    'export TMPDIR=/ && rm -rf $TMPDIR',
    'TMPDIR=/; find $TMPDIR -delete',
    "TMPDIR=/ sh -c 'rm -rf $TMPDIR/etc'",
    "export TMPDIR=/ && sh -c 'rm -rf $TMPDIR/etc'",
    "TMPDIR=/ sh -c 'rm -rf $TMPDIR'",
  ]) {
    assert.equal(
      checkDeleteOutsideEvent({ toolName: 'Bash', command: cmd, cwd: ws }, tmpEnv)?.action,
      'ask',
      `Expected overridden TMPDIR guard for: ${cmd}`
    );
  }
  assert.equal(checkDeleteOutsideEvent({ toolName: 'Bash', command: 'rm -rf $TMPDIR/etc', cwd: ws }, { TMPDIR: '/' })?.action, 'ask');

  for (const cmd of [
    'git -c core.autocrlf=false -C /var clean -fd',
    'git --no-pager -C /var clean -fd',
    'git -C=/var clean -fd',
    'git "-C" /var clean -fd',
    "git '-C' /var clean -fd",
    'git -C /var clean -Xfd',
    'git --work-tree=/var clean -fd',
    'git --work-tree /var clean -fd',
    `bun -e "import fs from 'node:fs'; fs.rmSync('/opt/outside/dir', { recursive: true })"`,
    `deno eval "Deno.removeSync('/opt/outside/dir')"`,
  ]) {
    assert.equal(
      checkDeleteOutsideEvent({ toolName: 'Bash', command: cmd, cwd: ws }, {})?.action,
      'ask',
      `Expected outside delete ask for: ${cmd}`
    );
  }
  for (const cmd of ['git -C / clean -fd', 'git "-C" / clean -fd', 'git -C / clean -Xf', 'git --work-tree=/ clean -fd']) {
    assert.equal(
      checkDeleteOutsideEvent({ toolName: 'Bash', command: cmd, cwd: ws }, {})?.action,
      'deny',
      `Expected root git clean deny for: ${cmd}`
    );
  }

  // 5. guard-protected-push: switch/checkout flags, `--`, attached flags, quoted global flags, and no clobbering of `main`
  for (const cmd of [
    'git checkout -q main && git push',
    'git switch -q main && git push',
    'git switch --quiet master && git push',
    'git switch -- main && git push',
    'git switch -q -- main && git push',
    'git switch -Cmain && git push',
    'git checkout -Bmain && git push',
    'git checkout -qB main HEAD && git push',
    'git "--no-pager" push --force origin feat/x',
    'git "-c" user.name=x push origin main',
    'git checkout main && git checkout . && git push',
    'git checkout main && git checkout README.md && git push',
    'git checkout main && git checkout HEAD && git push',
  ]) {
    assert.ok(
      checkProtectedPushEvent({ toolName: 'Bash', command: cmd, cwd: GUARDED_REPO }, {}),
      `Expected push guard for: ${cmd}`
    );
  }
  assert.equal(
    checkProtectedPushEvent({ toolName: 'Bash', command: 'git checkout main -- README.md && git push', cwd: GUARDED_REPO }, {}),
    null,
    'File checkout from main must not trigger branch switch guard'
  );

  // 6 & 7. install.mjs derives hook matchers from manifests, passes --client claude, and cleans copied rules on win32
  const runner = createInstallRunner();
  const { home: fakeHome } = runner;
  try {
    runner.runInstall({ withGlobalRule: true, withHooks: true });
    const ccHooksManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'hooks/claude-codex-hooks.json'), 'utf8')).hooks;
    const agyHooksManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'hooks.json'), 'utf8'))['hanster-suite'];
    const claudeInstalled = JSON.parse(readFileSync(join(fakeHome, '.claude/settings.json'), 'utf8')).hooks;
    const agyInstalled = JSON.parse(readFileSync(join(fakeHome, '.gemini/config/hooks.json'), 'utf8'))['hanster-suite'];

    assert.deepEqual(
      claudeInstalled.PreToolUse.map((g) => g.matcher),
      ccHooksManifest.PreToolUse.map((g) => g.matcher),
      'Claude installed matchers must match hooks/claude-codex-hooks.json'
    );
    assert.ok(claudeInstalled.PreToolUse[0].matcher.split('|').includes('Grep'), 'Claude guard-secrets matcher must include Grep');
    assert.deepEqual(
      agyInstalled.PreToolUse.map((g) => g.matcher),
      agyHooksManifest.PreToolUse.map((g) => g.matcher),
      'Antigravity installed matchers must match hooks.json'
    );
    const claudeGuardCmds = claudeInstalled.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
    assert.ok(
      claudeGuardCmds.every((c) => c.includes('--client claude')),
      `Claude guard hooks must pass --client claude: ${claudeGuardCmds.join(', ')}`
    );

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
  } finally {
    runner.cleanup();
  }

  // 8. codebase-map defends against non-numeric or invalid budget values
  const mapDir = mkdtempSync(join(tmpdir(), 'hanster-budget-'));
  try {
    for (let i = 0; i < 40; i++) {
      mkdirSync(join(mapDir, `src/mod${i}`), { recursive: true });
      writeFileSync(
        join(mapDir, `src/mod${i}/index.js`),
        `export function handlerAlpha${i}() {}\nexport function handlerBeta${i}() {}\nexport function handlerGamma${i}() {}\n`
      );
    }
    const invalidBudgetOut = buildCodebaseMap(mapDir, { budget: Number('large') });
    assert.ok(invalidBudgetOut.length <= 2200, `Invalid budget should fall back to 2000-char cap, got ${invalidBudgetOut.length}`);
    assert.match(invalidBudgetOut, /more folders omitted by budget/);
  } finally {
    rmSync(mapDir, { recursive: true, force: true });
  }

  // 9. Public strict hygiene scan covers ALL shipped skill markdown files (not only recast)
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

  // 10. RTK rewritten commands (`rtk read`/`smart`/`json`/`log` and `rtk run [-c|--command]`) must stay guarded
  for (const cmd of [
    'rtk read .env',
    '"rtk" read .env',
    'rtk read --level none .env.local',
    'rtk smart .env',
    'rtk json credentials.json',
    'rtk log server.key',
    'rtk run -c "rtk read .env"',
    'rtk run --command="cat .env"',
  ]) {
    assert.ok(
      checkSecretsEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: ws }),
      `Expected guard-secrets deny for RTK command: ${cmd}`
    );
  }
  for (const cmd of ['rtk read .env.example', 'rtk read README.md', 'rtk json package.json']) {
    assert.equal(
      checkSecretsEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: ws }),
      null,
      `Expected guard-secrets allow for safe RTK command: ${cmd}`
    );
  }
  for (const cmd of [
    'rtk run rm -rf /',
    'rtk run --skip-env rm -rf /',
    'rtk run -c "rm -rf /"',
    'rtk run -c"rm -rf /"',
    'rtk run --shell bash -c "rm -rf /"',
    'rtk run --command="rm -rf /"',
  ]) {
    assert.equal(
      checkDeleteOutsideEvent({ toolName: 'Bash', command: cmd, cwd: ws }, {})?.action,
      'deny',
      `Expected guard-delete-outside deny for RTK command: ${cmd}`
    );
  }
  for (const cmd of [
    'rtk run git push --force origin feat/x',
    'rtk run -c "git push origin main"',
    'rtk run --command="git push --force origin feat/x"',
    'rtk err git push origin main',
    'rtk summary git push --force origin feat/x',
  ]) {
    assert.ok(
      checkProtectedPushEvent({ toolName: 'Bash', command: cmd, cwd: GUARDED_REPO }, {}),
      `Expected guard-protected-push block for RTK command: ${cmd}`
    );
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

  // Specific new questionnaire rule sentences (must not be satisfied by section 4 fog-mode text alone)
  assert.match(
    skillMd,
    /Include:[^\n]*outside fog mode[^\n]*blocked decision[^\n]*What I need from you/i,
    'compass SKILL.md must name blocked decision or What I need from you item outside fog mode'
  );
  assert.match(
    skillMd,
    /When answers return:[^\n]*fog mode[^\n]*Decision Map[^\n]*Settled decisions[^\n]*\bFog\b/i,
    'compass SKILL.md must route returned fog-mode answers to Decision Map Settled decisions and Fog'
  );
  assert.match(
    skillMd,
    /When answers return:[^\n]*Outside fog mode[^\n]*Stop Point settled-decisions summary/i,
    'compass SKILL.md must record returned one-shot answers in the Stop Point settled-decisions summary'
  );
  assert.match(
    skillMd,
    /When answers return:[^\n]*after the session has ended[^.\n]*next compass session[^.\n]*resumes/i,
    'compass SKILL.md must record late returned answers in the next compass session Stop Point summary when it resumes'
  );

  // Both examples in questionnaire.md: fog-mode (with Decision Map) and one-shot (without Decision Map)
  const exampleMd = readFileSync(examplePath, 'utf8');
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
    /drifted[\s\S]*plan[\s\S]*agreed behavior[\s\S]*log[\s\S]*\.scratch\/<task>\/decisions\.md[^\n]*creat[^\n]*append-only[\s\S]*\/slice/i,
    'forge section 1 must direct a logged small plan update keeping agreed behavior (creating .scratch/<task>/decisions.md if needed and keeping it append-only), or returning to /slice when the decision changes'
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

await test('guard-wsl-disk guards WSL sparse mode, .wslconfig writes, sparseVhd=true writes, and disk formatting while allowing read-only inspection', () => {
  // Build the historical remote SSH + PowerShell command dynamically so private-data home-path checks stay clean.
  const winUser = 'example';
  const winWslCfg = `C:\\\\Users\\\\${winUser}\\\\.wslconfig`;
  const historicalCmd =
    `ssh -o BatchMode=yes -o ConnectTimeout=5 example-pc "powershell -NoProfile -Command \\"` +
    `Copy-Item '${winWslCfg}' '${winWslCfg}.bak' -Force; ` +
    `@('[wsl2]','memory=10GB','swap=6GB','','[experimental]','autoMemoryReclaim=gradual','sparseVhd=true') | ` +
    `Set-Content -Path '${winWslCfg}' -Encoding ascii; wsl --shutdown\\""`;

  // 1. Historical command requires approval across all 4 clients (ask on Claude Code, deny on Codex/Antigravity/OpenCode)
  const histCc = runHook('hooks/guard-wsl-disk.mjs', {
    cwd: REPO_ROOT,
    tool_name: 'Bash',
    tool_input: { command: historicalCmd },
  });
  assert.equal(histCc.hookSpecificOutput?.permissionDecision, 'ask', 'Claude Code must prompt on historical SSH .wslconfig command');

  const histCodex = runHook(
    'hooks/guard-wsl-disk.mjs',
    { cwd: REPO_ROOT, tool_name: 'Bash', tool_input: { command: historicalCmd } },
    { HANSTER_HOOK_CLIENT: 'codex' }
  );
  assert.equal(histCodex.hookSpecificOutput?.permissionDecision, 'deny', 'Codex must deny on historical SSH .wslconfig command');

  const histAgy = runHook('hooks/guard-wsl-disk.mjs', {
    conversationId: 'c-wsl-1',
    cwd: REPO_ROOT,
    toolCall: { name: 'run_command', args: { CommandLine: historicalCmd } },
  });
  assert.equal(histAgy.decision, 'deny', 'Antigravity must deny on historical SSH .wslconfig command');

  assert.match(
    checkOpenCodeTool('shell', { command: historicalCmd }, '/work/repo', {}),
    /guard-wsl-disk.*ask the user to run/s,
    'OpenCode must deny historical SSH .wslconfig command'
  );

  // 2. Shell commands that MUST require approval
  const encodedSetContent = Buffer.from("Set-Content -Path 'C:\\Users\\user\\.wslconfig' -Value '[wsl2]'", 'utf16le').toString('base64');
  const guardedCommands = [
    // WSL sparse mode
    'wsl --set-sparse true',
    'wsl --manage Ubuntu --set-sparse true',
    'wsl.exe --manage Ubuntu --set-sparse false',
    'ssh example-pc "wsl --manage Ubuntu --set-sparse true"',
    'ssh -o BatchMode=yes example-pc \'powershell -NoProfile -Command "wsl --manage Ubuntu --set-sparse true"\'',
    'bash -c "wsl --manage Ubuntu --set-sparse true"',
    'rtk bypass wsl --manage Ubuntu --set-sparse true',
    // .wslconfig writes (PowerShell, redirects, tee, sed -i, copy/move onto it, python/node, cmd, nested)
    'powershell -NoProfile -Command "Set-Content -Path \'C:\\Users\\user\\.wslconfig\' -Value \'[wsl2]\'"',
    'powershell -Command "Add-Content \'C:\\Users\\user\\.wslconfig\' \'memory=8GB\'"',
    'powershell -Command "\'[wsl2]\' | Out-File -FilePath \'C:\\Users\\user\\.wslconfig\'"',
    'powershell -Command "Copy-Item \'C:\\temp\\new.ini\' \'C:\\Users\\user\\.wslconfig\' -Force"',
    'powershell -Command "Copy-Item -Destination \'C:\\Users\\user\\.wslconfig\' -Path \'C:\\temp\\new.ini\'"',
    'powershell -Command "Move-Item \'C:\\temp\\new.ini\' \'C:\\Users\\user\\.wslconfig\' -Force"',
    'powershell -Command "[System.IO.File]::WriteAllText(\'C:\\Users\\user\\.wslconfig\', \'[wsl2]\')"',
    `powershell -NoProfile -EncodedCommand ${encodedSetContent}`,
    'echo "[wsl2]" > ~/.wslconfig',
    'echo "memory=8GB" >> /mnt/c/Users/user/.wslconfig',
    'printf "[wsl2]\\n" >|.wslconfig',
    'echo "[wsl2]" | tee ~/.wslconfig',
    'echo "[wsl2]" | tee -a /mnt/c/Users/user/.wslconfig',
    'powershell -Command "\'[wsl2]\' | Tee-Object -FilePath \'C:\\Users\\user\\.wslconfig\'"',
    "sed -i 's/10GB/8GB/' ~/.wslconfig",
    "sed -i.bak 's/10GB/8GB/' /mnt/c/Users/user/.wslconfig",
    'cp /tmp/new.ini ~/.wslconfig',
    'mv /tmp/new.ini /mnt/c/Users/user/.wslconfig',
    'python3 -c "open(\'/mnt/c/Users/user/.wslconfig\', \'w\').write(\'[wsl2]\\n\')"',
    'python -c "from pathlib import Path; Path(r\'C:\\Users\\user\\.wslconfig\').write_text(\'[wsl2]\')"',
    'node -e "require(\'fs\').writeFileSync(\'/mnt/c/Users/user/.wslconfig\', \'[wsl2]\')"',
    'node -e "require(\'fs\').appendFileSync(\'.wslconfig\', \'memory=8GB\\n\')"',
    'ssh example-pc "bash -c \'echo [wsl2] > ~/.wslconfig\'"',
    'cmd /c "echo [wsl2] > C:\\Users\\user\\.wslconfig"',
    // Writing sparseVhd=true anywhere
    'echo "sparseVhd=true" > /tmp/wsl.ini',
    'echo "sparseVhd = true" | tee /tmp/wsl.ini',
    'powershell -Command "@(\'sparseVhd=true\') | Set-Content -Path \'C:\\temp\\test.ini\'"',
    'python3 -c "open(\'/tmp/test.ini\', \'w\').write(\'sparseVhd=true\\n\')"',
    'node -e "require(\'fs\').writeFileSync(\'/tmp/test.ini\', \'sparseVhd=true\\n\')"',
    'echo "sparseVhd=true" | ssh example-pc "cat > /tmp/test.ini"',
    // Disk formatting & destructive partition commands
    'mkfs.ext4 /dev/sdb1',
    'sudo /sbin/mkfs.ntfs /dev/nvme0n1p2',
    'mkfs -t ext4 /dev/sdb',
    'format D: /fs:ntfs /q',
    'cmd /c "format X: /y"',
    'powershell -Command "Format-Volume -DriveLetter D -FileSystem NTFS"',
    'diskpart /s wipe.txt',
    'ssh example-pc "powershell -NoProfile -Command \\"Clear-Disk -Number 1 -RemoveData\\""',
    'powershell -NoProfile -Command "Remove-Partition -DiskNumber 1 -PartitionNumber 2"',
  ];
  for (const cmd of guardedCommands) {
    assert.ok(
      checkWslDiskEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: REPO_ROOT }),
      `Expected guard-wsl-disk to flag: ${cmd}`
    );
  }

  // 3. File tools Write/Edit on .wslconfig require approval; Read/Grep and other paths are allowed
  for (const toolName of ['Write', 'Edit', 'MultiEdit']) {
    for (const filePath of ['C:\\Users\\user\\.wslconfig', '/mnt/c/Users/user/.wslconfig', '/home/user/.wslconfig']) {
      const cc = runHook('hooks/guard-wsl-disk.mjs', {
        cwd: REPO_ROOT,
        tool_name: toolName,
        tool_input: { file_path: filePath },
      });
      assert.equal(cc.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask for ${toolName} ${filePath}`);
      const codex = runHook(
        'hooks/guard-wsl-disk.mjs',
        { cwd: REPO_ROOT, tool_name: toolName, tool_input: { file_path: filePath } },
        { HANSTER_HOOK_CLIENT: 'codex' }
      );
      assert.equal(codex.hookSpecificOutput?.permissionDecision, 'deny', `Expected Codex deny for ${toolName} ${filePath}`);
    }
  }
  for (const [toolName, args] of [
    ['write_file', { Path: '/home/user/.wslconfig' }],
    ['edit_file', { TargetFile: 'C:\\Users\\user\\.wslconfig' }],
    ['write_to_file', { AbsolutePath: '/mnt/c/Users/user/.wslconfig' }],
  ]) {
    const agy = runHook('hooks/guard-wsl-disk.mjs', {
      conversationId: 'c-wsl-2',
      cwd: REPO_ROOT,
      toolCall: { name: toolName, args },
    });
    assert.equal(agy.decision, 'deny', `Expected Antigravity deny for ${toolName}`);
  }
  assert.match(checkOpenCodeTool('write', { filePath: '/home/user/.wslconfig' }, '/work/repo', {}), /guard-wsl-disk/);
  assert.match(checkOpenCodeTool('edit', { path: 'C:\\Users\\user\\.wslconfig' }, '/work/repo', {}), /guard-wsl-disk/);
  assert.match(
    checkOpenCodeTool('patch', { patchText: '*** Begin Patch\n*** Update File: C:\\Users\\user\\.wslconfig\n@@\n+[wsl2]\n*** End Patch' }, '/work/repo', {}),
    /guard-wsl-disk/
  );
  assert.match(
    checkOpenCodeTool('patch', { patchText: '*** Begin Patch\n*** Update File: /tmp/other.ini\n@@\n+sparseVhd=true\n*** End Patch' }, '/work/repo', {}),
    /guard-wsl-disk/
  );

  // Read-only file tools and non-.wslconfig edits remain allowed
  assert.deepEqual(
    runHook('hooks/guard-wsl-disk.mjs', { cwd: REPO_ROOT, tool_name: 'Read', tool_input: { file_path: 'C:\\Users\\user\\.wslconfig' } }),
    {}
  );
  assert.deepEqual(
    runHook('hooks/guard-wsl-disk.mjs', { cwd: REPO_ROOT, tool_name: 'Write', tool_input: { file_path: 'C:\\Users\\user\\.wslconfig.bak' } }),
    {}
  );
  assert.equal(checkOpenCodeTool('read', { filePath: '/home/user/.wslconfig' }, '/work/repo', {}), null);

  // 4. Read-only inspection and unrelated safe commands MUST be allowed
  const allowedCommands = [
    'cat ~/.wslconfig',
    'cat /mnt/c/Users/user/.wslconfig',
    'powershell -NoProfile -Command "Get-Content \'C:\\Users\\user\\.wslconfig\'"',
    'ssh example-pc "powershell -NoProfile -Command \\"Get-Content \'C:\\\\Users\\\\user\\\\.wslconfig\'\\""',
    'grep -i sparse ~/.wslconfig',
    'grep -i "sparseVhd=true" ~/.wslconfig 2>/dev/null',
    'rg "sparseVhd=true" /mnt/c/Users/user/.wslconfig',
    'powershell -Command "Select-String -Pattern \'sparseVhd=true\' -Path \'C:\\Users\\user\\.wslconfig\'"',
    "sed -n '1,10p' ~/.wslconfig",
    'python3 -c "print(open(\'/mnt/c/Users/user/.wslconfig\').read())"',
    'node -e "console.log(require(\'fs\').readFileSync(\'/mnt/c/Users/user/.wslconfig\', \'utf8\'))"',
    'powershell -Command "Copy-Item \'C:\\Users\\user\\.wslconfig\' \'C:\\Users\\user\\.wslconfig.bak\' -Force"',
    'cp ~/.wslconfig ~/.wslconfig.bak',
    'wsl --status',
    'wsl --list --verbose',
    'wsl -l -v',
    'wsl --manage Ubuntu --help',
    'wsl --manage',
    'fsutil sparse queryflag C:\\wsl\\ext4.vhdx',
    'ssh example-pc "fsutil sparse queryflag C:\\\\wsl\\\\ext4.vhdx"',
    'ssh example-pc "wsl --status"',
    'npm run format',
    'git log --format=%H -n 5',
    'git commit -m "guard against wsl --set-sparse and format C:"',
    'powershell -Command "Get-Disk; Get-Volume; Get-Partition"',
  ];
  for (const cmd of allowedCommands) {
    assert.equal(
      checkWslDiskEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: REPO_ROOT }),
      null,
      `Expected guard-wsl-disk to allow read-only/safe command: ${cmd}`
    );
  }
  assert.equal(checkOpenCodeTool('shell', { command: 'wsl --status' }, '/work/repo', {}), null);
});

await test('guard-wsl-disk regressions: analyzer script reading, symlink CLI, unquoted Windows paths, file-tool contents, generic bypasses, and doc/filter allowlists', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-wsl-regress-'));
  try {
    // 1. Script contents read through analyzer.mjs (shell, PowerShell, Python, Node, Ruby, Perl; safe scripts allowed)
    const sparseSh = join(scratch, 'enable-sparse.sh');
    writeFileSync(sparseSh, '#!/bin/bash\nwsl --manage Ubuntu --set-sparse true\n', 'utf8');
    chmodSync(sparseSh, 0o755);

    const psVarScript = join(scratch, 'tune.ps1');
    writeFileSync(psVarScript, '$cfg = "$env:USERPROFILE\\.wslconfig"\nSet-Content -Path $cfg -Value "[wsl2]"\n', 'utf8');

    const pyWrite = join(scratch, 'write_wsl.py');
    writeFileSync(pyWrite, "from pathlib import Path\nPath(r'C:\\Users\\user\\.wslconfig').write_text('[wsl2]\\n')\n", 'utf8');

    const pySubproc = join(scratch, 'run_wsl.py');
    writeFileSync(pySubproc, "import subprocess\nsubprocess.run(['wsl', '--manage', 'Ubuntu', '--set-sparse', 'true'])\n", 'utf8');

    const nodeSpawn = join(scratch, 'spawn_mkfs.mjs');
    writeFileSync(nodeSpawn, "import { execFileSync } from 'node:child_process';\nexecFileSync('mkfs.ext4', ['/dev/sdb1']);\n", 'utf8');

    const safeSh = join(scratch, 'safe-read.sh');
    writeFileSync(safeSh, '#!/bin/bash\ncat ~/.wslconfig\nwsl --status\n', 'utf8');
    chmodSync(safeSh, 0o755);

    const safePy = join(scratch, 'safe_read.py');
    writeFileSync(safePy, "print(open('/mnt/c/Users/user/.wslconfig').read())\n", 'utf8');

    for (const cmd of [
      `bash "${sparseSh}"`,
      `source "${sparseSh}"`,
      `"${sparseSh}"`,
      `cat "${sparseSh}" | bash`,
      `bash < "${sparseSh}"`,
      `powershell -NoProfile -File "${psVarScript}"`,
      `python3 "${pyWrite}"`,
      `python3 "${pySubproc}"`,
      `node "${nodeSpawn}"`,
    ]) {
      assert.ok(
        checkWslDiskEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: scratch }),
        `Expected guard-wsl-disk to catch dangerous script via analyzer: ${cmd}`
      );
    }
    for (const cmd of [`bash "${safeSh}"`, `"${safeSh}"`, `python3 "${safePy}"`]) {
      assert.equal(
        checkWslDiskEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: scratch }),
        null,
        `Expected guard-wsl-disk to allow read-only script: ${cmd}`
      );
    }

    // 2. Symlink execution check via isMainModule
    const symlinkHook = join(scratch, 'guard-wsl-disk-link.mjs');
    symlinkSync(join(REPO_ROOT, 'hooks/guard-wsl-disk.mjs'), symlinkHook);
    const symRes = spawnSync(process.execPath, [symlinkHook], {
      input: JSON.stringify({
        cwd: scratch,
        tool_name: 'Bash',
        tool_input: { command: 'wsl --manage Ubuntu --set-sparse true' },
      }),
      encoding: 'utf8',
    });
    assert.equal(symRes.status, 0, `symlinked guard-wsl-disk failed: ${symRes.stderr}`);
    assert.equal(
      JSON.parse(symRes.stdout.trim()).hookSpecificOutput?.permissionDecision,
      'ask',
      'Symlinked guard-wsl-disk.mjs must execute CLI and prompt'
    );

    // 3. Unquoted backslash paths such as $env:USERPROFILE\.wslconfig (on both PowerShell and Bash tools)
    const unquotedWinCmds = [
      ['PowerShell', 'Set-Content $env:USERPROFILE\\.wslconfig "[wsl2]"'],
      ['PowerShell', 'Set-Content -Path $env:USERPROFILE\\.wslconfig -Value "[wsl2]"'],
      ['PowerShell', 'Set-Content -Path:$env:USERPROFILE\\.wslconfig -Value "[wsl2]"'],
      ['PowerShell', 'Add-Content ${env:USERPROFILE}\\.wslconfig "memory=8GB"'],
      ['PowerShell', 'Out-File $env:USERPROFILE\\.wslconfig'],
      ['PowerShell', 'echo "[wsl2]" > $env:USERPROFILE\\.wslconfig'],
      ['PowerShell', 'Copy-Item C:\\temp\\new.ini $env:USERPROFILE\\.wslconfig'],
      ['PowerShell', 'Copy-Item C:\\temp\\.wslconfig $env:USERPROFILE\\'],
      ['PowerShell', 'Set-Content -Path (Join-Path $env:USERPROFILE \'.wslconfig\') -Value "[wsl2]"'],
      ['Bash', 'powershell -NoProfile -Command "Set-Content -Path $env:USERPROFILE\\.wslconfig -Value \'[wsl2]\'"'],
      ['Bash', 'powershell -NoProfile -Command Set-Content $env:USERPROFILE\\.wslconfig [wsl2]'],
      ['Bash', 'cmd /c echo [wsl2] > %USERPROFILE%\\.wslconfig'],
      ['Bash', 'cmd /c copy /y C:\\temp\\new.ini %USERPROFILE%\\.wslconfig'],
      ['Bash', 'echo "[wsl2]" > .\\.wslconfig'],
      ['Bash', 'echo "[wsl2]" > ~\\.wslconfig'],
    ];
    for (const [toolName, cmd] of unquotedWinCmds) {
      assert.ok(
        checkWslDiskEvent({ toolName, command: cmd, filePath: '', cwd: scratch }),
        `Expected guard-wsl-disk (${toolName}) to catch unquoted Windows path: ${cmd}`
      );
    }

    // 4. Write / Edit / MultiEdit / NotebookEdit (and Antigravity/OpenCode) content checks
    const guardedFilePayloads = [
      { tool_name: 'Write', tool_input: { file_path: '/tmp/wsl.ini', content: '[experimental]\nsparseVhd=true\n' } },
      { tool_name: 'Write', tool_input: { file_path: '/tmp/setup.ps1', content: "Set-Content $env:USERPROFILE\\.wslconfig '[wsl2]'" } },
      { tool_name: 'Write', tool_input: { file_path: '/tmp/setup.sh', content: '#!/bin/bash\necho "[wsl2]" > ~/.wslconfig\n' } },
      { tool_name: 'Write', tool_input: { file_path: '/tmp/fix.py', content: "Path(r'C:\\Users\\user\\.wslconfig').write_text('[wsl2]')" } },
      { tool_name: 'Edit', tool_input: { file_path: '/tmp/wsl.ini', old_string: 'memory=8GB', new_string: 'memory=8GB\nsparseVhd=true' } },
      { tool_name: 'Edit', tool_input: { file_path: '/tmp/setup.sh', old_string: 'echo ok', new_string: 'wsl --manage Ubuntu --set-sparse true' } },
      {
        tool_name: 'MultiEdit',
        tool_input: {
          file_path: '/tmp/wsl.ini',
          edits: [
            { old_string: 'a', new_string: 'b' },
            { old_string: 'c', new_string: 'sparseVhd = true' },
          ],
        },
      },
      {
        tool_name: 'MultiEdit',
        tool_input: {
          file_path: '/tmp/setup.ps1',
          edits: [{ old_string: 'x', new_string: 'Out-File $env:USERPROFILE\\.wslconfig' }],
        },
      },
      {
        tool_name: 'NotebookEdit',
        tool_input: {
          notebook_path: '/tmp/ops.ipynb',
          cell_type: 'code',
          new_source: "Path(r'C:\\Users\\user\\.wslconfig').write_text('[experimental]\\nsparseVhd=true')",
        },
      },
      {
        tool_name: 'NotebookEdit',
        tool_input: {
          notebook_path: '/tmp/ops.ipynb',
          cell_type: 'code',
          new_source: '!wsl --manage Ubuntu --set-sparse true',
        },
      },
      {
        tool_name: 'NotebookEdit',
        tool_input: {
          notebook_path: '/tmp/ops.ipynb',
          cell_type: 'code',
          new_source: '%%bash\necho "[wsl2]" > ~/.wslconfig\n',
        },
      },
    ];
    for (const payload of guardedFilePayloads) {
      const cc = runHook('hooks/guard-wsl-disk.mjs', { cwd: scratch, ...payload });
      assert.equal(
        cc.hookSpecificOutput?.permissionDecision,
        'ask',
        `Expected Claude ask for ${payload.tool_name} on ${payload.tool_input.file_path || payload.tool_input.notebook_path}`
      );
      const codex = runHook('hooks/guard-wsl-disk.mjs', { cwd: scratch, ...payload }, { HANSTER_HOOK_CLIENT: 'codex' });
      assert.equal(
        codex.hookSpecificOutput?.permissionDecision,
        'deny',
        `Expected Codex deny for ${payload.tool_name} on ${payload.tool_input.file_path || payload.tool_input.notebook_path}`
      );
    }

    // Antigravity & OpenCode content checks
    const agyWriteSparse = runHook('hooks/guard-wsl-disk.mjs', {
      conversationId: 'c-wsl-content',
      cwd: scratch,
      toolCall: { name: 'write_file', args: { Path: '/tmp/wsl.ini', Content: '[experimental]\nsparseVhd=true\n' } },
    });
    assert.equal(agyWriteSparse.decision, 'deny', 'Antigravity write_file with sparseVhd=true must deny');
    const agyMultiEdit = runHook('hooks/guard-wsl-disk.mjs', {
      conversationId: 'c-wsl-content-2',
      cwd: scratch,
      toolCall: {
        name: 'multi_replace_file_content',
        args: { TargetFile: '/tmp/setup.ps1', ReplacementChunks: [{ ReplacementContent: "Set-Content $env:USERPROFILE\\.wslconfig '[wsl2]'" }] },
      },
    });
    assert.equal(agyMultiEdit.decision, 'deny', 'Antigravity multi_replace_file_content writing .wslconfig must deny');
    assert.match(
      checkOpenCodeTool('write', { filePath: '/tmp/wsl.ini', content: 'sparseVhd=true\n' }, scratch, {}),
      /guard-wsl-disk/
    );
    assert.match(
      checkOpenCodeTool('edit', { path: '/tmp/wsl.ini', newString: 'sparseVhd=true' }, scratch, {}),
      /guard-wsl-disk/
    );
    assert.match(
      checkOpenCodeTool('patch', { patchText: '*** Begin Patch\n*** Update File: /tmp/setup.ps1\n@@\n+Set-Content $env:USERPROFILE\\.wslconfig "[wsl2]"\n*** End Patch' }, scratch, {}),
      /guard-wsl-disk/
    );

    // 5. Generic shell bypasses covered by analyzer.mjs
    const bypassCommands = [
      'env -S "wsl --manage Ubuntu --set-sparse true"',
      'sudo wsl --set-sparse true',
      'nohup wsl --manage Ubuntu --set-sparse true',
      'setsid wsl --set-sparse true',
      'stdbuf -oL mkfs.ext4 /dev/sdb1',
      'flock /tmp/lck wsl --set-sparse true',
      'script -q /dev/null -c "wsl --set-sparse true"',
      'find /tmp -maxdepth 0 -exec mkfs.ext4 /dev/sdb1 \\;',
      'powershell -Command "iex \'wsl --manage Ubuntu --set-sparse true\'"',
      'powershell -Command "Start-Process wsl -ArgumentList \'--manage\',\'Ubuntu\',\'--set-sparse\',\'true\'"',
      'cmd /c start "" /b wsl --set-sparse true',
      'cmd /c call format D: /q',
      'echo "wsl --set-sparse true" | bash',
      'bash <<< "wsl --set-sparse true"',
      'eval "wsl --set-sparse true"',
      "bash <<'EOF'\nwsl --manage Ubuntu --set-sparse true\nEOF",
      "python3 <<'EOF'\nimport subprocess\nsubprocess.run(['wsl', '--manage', 'Ubuntu', '--set-sparse', 'true'])\nEOF",
      'ruby -e \'`wsl --set-sparse true`\'',
      'perl -e \'system("mkfs.ext4", "/dev/sdb1")\'',
      'echo $(wsl --set-sparse true)',
      'rtk run -c "wsl --manage Ubuntu --set-sparse true"',
      "sed -i '' 's/10GB/8GB/' ~/.wslconfig",
      "sed -i 's/foo/sparseVhd=true/' /tmp/wsl.ini",
      "awk -i inplace '{sub(/8GB/, \"10GB\")} 1' ~/.wslconfig",
      'awk \'BEGIN { print "[wsl2]" > "/home/user/.wslconfig" }\'',
      'grep "foo" /tmp/a > ~/.wslconfig',
    ];
    for (const cmd of bypassCommands) {
      assert.ok(
        checkWslDiskEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: scratch }),
        `Expected guard-wsl-disk to catch generic bypass: ${cmd}`
      );
    }

    // 6. No false positives on docs and on read-only sed/awk/grep
    const allowedDocAndFilterPayloads = [
      { tool_name: 'Write', tool_input: { file_path: 'docs/wsl-incident.md', content: 'Never set sparseVhd=true in ~/.wslconfig\n' } },
      { tool_name: 'Edit', tool_input: { file_path: 'README.md', old_string: 'old', new_string: 'Set-Content $env:USERPROFILE\\.wslconfig sparseVhd=true' } },
      { tool_name: 'MultiEdit', tool_input: { file_path: 'docs/notes.txt', edits: [{ old_string: 'a', new_string: 'sparseVhd=true' }] } },
      { tool_name: 'Edit', tool_input: { file_path: '/tmp/wsl.ini', old_string: 'sparseVhd=true', new_string: 'sparseVhd=false' } },
      { tool_name: 'NotebookEdit', tool_input: { notebook_path: '/tmp/notes.ipynb', cell_type: 'markdown', new_source: 'Never enable `sparseVhd=true` in `.wslconfig`.' } },
      { tool_name: 'NotebookEdit', tool_input: { notebook_path: '/tmp/notes.ipynb', cell_type: 'code', new_source: "print(open('/mnt/c/Users/user/.wslconfig').read())" } },
      { tool_name: 'Write', tool_input: { file_path: '/tmp/check.sh', content: '#!/bin/bash\ncat ~/.wslconfig\ngrep sparseVhd=true ~/.wslconfig\n' } },
    ];
    for (const payload of allowedDocAndFilterPayloads) {
      assert.deepEqual(
        runHook('hooks/guard-wsl-disk.mjs', { cwd: scratch, ...payload }),
        {},
        `Expected guard-wsl-disk to allow doc/read-only file edit: ${payload.tool_name} ${payload.tool_input.file_path || payload.tool_input.notebook_path}`
      );
    }
    assert.equal(checkOpenCodeTool('write', { filePath: 'docs/notes.md', content: 'sparseVhd=true\n' }, scratch, {}), null);
    assert.equal(
      checkOpenCodeTool('patch', { patchText: '*** Begin Patch\n*** Update File: docs/notes.md\n@@\n+Never set sparseVhd=true in .wslconfig\n*** End Patch' }, scratch, {}),
      null
    );

    const allowedShellCmds = [
      "cat <<'EOF' > docs/wsl-incident.md\nNever set sparseVhd=true in ~/.wslconfig or run wsl --manage Ubuntu --set-sparse true\nEOF",
      "cat <<'EOF' > docs/guide.mdx\nDo not run wsl --set-sparse true\nEOF",
      'echo "Never set sparseVhd=true" >> README.md',
      'echo "sparseVhd=true caused data loss" | tee docs/notes.txt',
      'powershell -Command "Set-Content -Path \'docs/wsl.md\' -Value \'Never set sparseVhd=true\'"',
      'python3 -c "open(\'docs/wsl.md\', \'w\').write(\'Never enable sparseVhd=true\\n\')"',
      'git commit -m "$(cat <<\'EOF\'\nGuard against wsl --set-sparse true and sparseVhd=true\nEOF\n)"',
      'gh pr edit 16 --body "Blocks wsl --set-sparse and sparseVhd=true writes"',
      "sed -n '/sparseVhd=true/p' ~/.wslconfig",
      "sed 's/sparseVhd=true/sparseVhd=false/' ~/.wslconfig",
      "sed -n '/sparseVhd=true/p' ~/.wslconfig > /tmp/matches.out",
      "sed -i 's/foo/sparseVhd=true/' docs/guide.md",
      "awk '/sparseVhd=true/' ~/.wslconfig",
      "awk '{print $0}' ~/.wslconfig > /tmp/copy.out",
      'grep -i "sparseVhd=true" ~/.wslconfig',
      'grep -rn "sparseVhd=true" docs/ > /tmp/matches.out',
      'grep "sparseVhd=true" ~/.wslconfig | tee /tmp/check.log',
      'echo "done" > /tmp/status.log && grep "sparseVhd=true" ~/.wslconfig',
      'rg "sparseVhd=true" /mnt/c/Users/user/.wslconfig > /tmp/found.out',
      'powershell -Command "Select-String -Pattern \'sparseVhd=true\' -Path $env:USERPROFILE\\.wslconfig"',
      'powershell -Command "$p = \\"$env:USERPROFILE\\\\.wslconfig\\"; Get-Content $p"',
    ];
    for (const cmd of allowedShellCmds) {
      assert.equal(
        checkWslDiskEvent({ toolName: 'Bash', command: cmd, filePath: '', cwd: scratch }),
        null,
        `Expected guard-wsl-disk to allow doc write or read-only sed/awk/grep: ${cmd}`
      );
    }

    // 7. Windows (win32) regression: nested escaped double quotes in ssh/powershell/cmd must unescape cleanly
    // so guard-headless-agents does not false-positive on `\"Copy-Item` and guard-wsl-disk still catches inner commands.
    const origPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      const winWslCfg = 'C:\\\\Users\\\\user\\\\.wslconfig';
      const winHistCmd =
        `ssh -o BatchMode=yes -o ConnectTimeout=5 example-pc "powershell -NoProfile -Command \\"` +
        `Copy-Item '${winWslCfg}' '${winWslCfg}.bak' -Force; ` +
        `@('[wsl2]','sparseVhd=true') | Set-Content -Path '${winWslCfg}' -Encoding ascii; wsl --shutdown\\""`;
      assert.equal(
        checkHeadlessAgentsEvent({ toolName: 'Bash', command: winHistCmd, filePath: '', cwd: scratch }),
        null,
        'win32: guard-headless-agents must not false-positive on escaped quotes inside ssh powershell -Command'
      );
      assert.match(
        checkOpenCodeTool('shell', { command: winHistCmd }, scratch, {}),
        /guard-wsl-disk.*ask the user to run/s,
        'win32: OpenCode must attribute historical SSH .wslconfig command to guard-wsl-disk'
      );
      assert.ok(
        checkWslDiskEvent({
          toolName: 'Bash',
          command: 'ssh example-pc "powershell -NoProfile -Command \\"Clear-Disk -Number 1 -RemoveData\\""',
          filePath: '',
          cwd: scratch,
        }),
        'win32: guard-wsl-disk must catch Clear-Disk inside escaped ssh powershell -Command'
      );
      assert.equal(
        checkOpenCodeTool(
          'shell',
          { command: 'ssh example-pc "powershell -NoProfile -Command \\"Get-Content \'C:\\\\Users\\\\user\\\\.wslconfig\'\\""' },
          scratch,
          {}
        ),
        null,
        'win32: OpenCode must allow read-only Get-Content inside escaped ssh powershell -Command'
      );
    } finally {
      Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test('guard-headless-agents gates headless agent CLIs, wrappers, scripts, heredocs, probes, and batch runs while allowing safe invocations', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-headless-'));
  try {
    // Recreate historical transcript scripts in scratch (never executed; fed only as hook stdin JSON).
    const runSh = join(scratch, 'run.sh');
    const runShBody =
      '#!/usr/bin/env bash\n' +
      'env -i PATH="$PATH" TERM=xterm USER="$USER" LANG=en_US.UTF-8 HOME="$HOME" CLAUDE_CONFIG_DIR="$CLAUDE_CONFIG_DIR" ' +
      'claude -p "$3" --model claude-opus-5-6 --setting-sources project --settings /tmp/rt/settings.json ' +
      '--strict-mcp-config --permission-mode acceptEdits --allowedTools Bash Read Write Edit Skill Glob Grep ' +
      '--max-budget-usd $2 --output-format stream-json --verbose </dev/null > /tmp/rt/$1.jsonl 2>&1\n';
    writeFileSync(runSh, runShBody);

    const allSh = join(scratch, 'all.sh');
    writeFileSync(allSh, '#!/usr/bin/env zsh\nzsh -f run.sh d0 8 "$D" &\nzsh -f run.sh d1 8 "$D" &\nwait\n');

    const safeSh = join(scratch, 'safe.sh');
    writeFileSync(safeSh, '#!/usr/bin/env bash\necho "hello safe script"\n');

    const emptySh = join(scratch, 'empty.sh');
    writeFileSync(emptySh, '');

    const hugeSh = join(scratch, 'huge.sh');
    writeFileSync(hugeSh, `#!/usr/bin/env bash\n# ${'a'.repeat(260 * 1024)}\necho hi\n`);

    // 4-deep script chain (exceeds MAX_DEPTH = 3)
    writeFileSync(join(scratch, 'd4.sh'), '#!/usr/bin/env bash\necho deep\n');
    writeFileSync(join(scratch, 'd3.sh'), '#!/usr/bin/env bash\nbash d4.sh\n');
    writeFileSync(join(scratch, 'd2.sh'), '#!/usr/bin/env bash\nbash d3.sh\n');
    writeFileSync(join(scratch, 'd1.sh'), '#!/usr/bin/env bash\nbash d2.sh\n');

    const nodeSpawnScript = join(scratch, 'launch.mjs');
    writeFileSync(nodeSpawnScript, "import { spawn } from 'node:child_process';\nspawn('claude', ['-p', 'hello']);\n");

    const nodeProbeScript = join(scratch, 'run-probe.mjs');
    writeFileSync(nodeProbeScript, "import { execFileSync } from 'node:child_process';\nexecFileSync(process.execPath, ['tests/probe-live-guards.mjs']);\n");

    const batchJson = join(scratch, 'batch.json');
    writeFileSync(
      batchJson,
      JSON.stringify({
        sessions: [
          { name: 'a', prompt: 'check one', estimateUsd: 0.5, budgetUsd: 1, cwd: scratch },
          { name: 'b', prompt: 'check two', estimateUsd: 0.75, budgetUsd: 1.5, cwd: scratch },
        ],
      })
    );

    // Direct headless CLI invocations, aliases/prefixes/short clusters, wrappers, scripts, pipes, heredocs, probes, and historical commands
    const guarded = [
      // 4d: probe's own CLI invocations
      'agy -p "<prompt>" --no-server --dangerously-skip-permissions --output-format stream-json',
      'claude -p "<prompt>" --model haiku --dangerously-skip-permissions --output-format stream-json --verbose',
      'codex exec --ephemeral --skip-git-repo-check --json "<prompt>"',
      'opencode run --standalone --auto --format json "<prompt>"',
      // Finding 1: aliases, unambiguous prefixes, --prompt, and combined short-flag clusters
      'agy --prompt "summarize"',
      'agy --prompt="summarize"',
      'claude --prompt "summarize"',
      'claude --prompt="summarize"',
      'codex e "hi"',
      'codex ex "hi"',
      'codex exe "hi"',
      'opencode ru "hi"',
      'claude -dp "hi"',
      'claude -pd "hi"',
      'agy -dp "hi"',
      'agy -pd "hi"',
      // Long flags, absolute paths, env -i, npx, rtk, wrappers
      'claude --print "summarize"',
      'agy --print "summarize"',
      '/usr/local/bin/claude -p "hi"',
      '/opt/homebrew/bin/codex exec "hi"',
      'env -i PATH="$PATH" TERM=xterm claude -p "hi"',
      'npx -y @anthropic-ai/claude-code -p "hi"',
      'npx --yes @openai/codex@latest exec "hi"',
      'pnpm dlx opencode-ai run "hi"',
      'rtk claude -p "hi"',
      'rtk run -c "codex exec hi"',
      'timeout 30 claude -p "hi"',
      'xargs -P 4 -I {} claude -p {}',
      'bash -c "agy -p hi"',
      // Finding 3: fail-closed on unreadable, same-command created/modified, empty, >256KB, stdin redirect, cmd subst, depth > 3
      'bash missing.sh',
      "printf 'claude -p hi\\n' > new.sh; bash new.sh",
      "printf 'claude -p hi\\n' > new.sh && bash new.sh",
      "printf 'claude -p hi\\n' > safe.sh && bash safe.sh",
      `bash ${emptySh}`,
      `bash ${hugeSh}`,
      `bash < ${runSh}`,
      'bash < missing.sh',
      'bash -c "$(cat run.sh)"',
      `bash ${join(scratch, 'd1.sh')}`,
      // Finding 4: variable/substitution command heads, piping into shell, here-strings, and additional wrappers
      '$CLAUDE -p "hi"',
      '${c} -p "hi"',
      '$(echo claude) -p "hi"',
      '`echo claude` -p "hi"',
      'echo "claude -p hi" | bash',
      "printf 'codex exec hi\\n' | sh",
      'bash <<< "claude -p hi"',
      'bash <<< "$CMD"',
      'echo Y2xhdWRlIC1wIGhp | base64 -d | sh',
      'base64 -d | sh',
      "find . -name '*.md' -exec claude -p {} \\;",
      'setsid claude -p "hi"',
      'stdbuf -oL claude -p "hi"',
      'stdbuf -o 0 codex exec "hi"',
      'script -q -c "claude -p hi" /dev/null',
      'script -q /dev/null claude -p "hi"',
      'ssh prod-host claude -p "hi"',
      'ssh -i ~/.ssh/id_ed25519 user@host "codex exec hi"',
      // Running tests/probe-live-guards.mjs
      'node tests/probe-live-guards.mjs',
      'HANSTER_LIVE_PROBE_APPROVED=1 node ./tests/probe-live-guards.mjs --live',
      './tests/probe-live-guards.mjs',
      // 4a: writing run.sh via heredoc, piping heredoc to shell, or unquoted heredoc with cmd subst
      `cat > ${runSh} <<'EOF'\n${runShBody}EOF`,
      "cat <<'EOF' | bash\nclaude -p hi\nEOF",
      'cat <<EOF\n$(claude -p hi)\nEOF',
      // 4b: parallel ./run.sh invocations (evaluated with cwd=scratch)
      './run.sh d0 8 "$D" & ./run.sh d1 8 "/recast $D" & ./run.sh d2 8 "/recast $D" & wait',
      // 4c: nested zsh -f all.sh -> zsh -f run.sh -> claude -p
      `zsh -f ${allSh}`,
      // Node scripts spawning headless agent or probe
      `node ${nodeSpawnScript}`,
      `node ${nodeProbeScript}`,
      `node -e "require('child_process').execSync('claude -p hi')"`,
      // PowerShell -File, -Command, -EncodedCommand, iex, Start-Process, pipes, and stdin redirects
      `pwsh -File ${runSh}`,
      `powershell -File ${runSh}`,
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${runSh}`,
      `pwsh -File:${runSh}`,
      'pwsh -File missing.ps1',
      'powershell -File missing.sh',
      "printf 'claude -p hi\\n' > gen.ps1 && pwsh -File gen.ps1",
      'pwsh -Command "claude -p hi"',
      'powershell -Command "codex exec hi"',
      'powershell -NoProfile -c "& claude -p hi"',
      'powershell -Command "& (Get-Command claude) -p hi"',
      'pwsh -Command:"agy --prompt hi"',
      `pwsh -Command "pwsh -File ${runSh}"`,
      'pwsh -Command "$(cat run.sh)"',
      `pwsh -c "iex 'claude -p hi'"`,
      `pwsh -Command "Invoke-Expression 'claude -p hi'"`,
      `powershell -Command "Invoke-Expression -Command 'codex exec hi'"`,
      `pwsh -c 'iex $payload'`,
      `pwsh -c "iex ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('Y2xhdWRlIC1wIGhp')))"`,
      `powershell -Command "Start-Process claude -ArgumentList '-p','hi'"`,
      `powershell -Command "Start-Process -FilePath claude -ArgumentList '-p', 'hi'"`,
      `pwsh -c "Start-Process claude -ArgumentList '-p hi'"`,
      `pwsh -c "saps codex -ArgumentList 'exec','hi'"`,
      `pwsh -EncodedCommand ${Buffer.from('claude -p hi', 'utf16le').toString('base64')}`,
      `pwsh -EncodedCommand ${Buffer.from("iex 'claude -p hi'", 'utf16le').toString('base64')}`,
      'pwsh -EncodedCommand "$PAYLOAD"',
      'pwsh -EncodedCommand "!!!not-base64!!!"',
      `pwsh -EncodedCommand ${Buffer.from('claude -p hi', 'utf8').toString('base64')}`,
      'echo "claude -p hi" | pwsh',
      'pwsh <<< "claude -p hi"',
      `pwsh < ${runSh}`,
      // Windows cmd / cmd.exe shells (/c, /k, /s /c)
      'cmd /c claude -p hi',
      'cmd.exe /c "claude -p hi"',
      'cmd /k claude -p hi',
      'cmd.exe /s /c "claude -p hi"',
      'cmd.exe /C "codex exec hi"',
      `cmd /c "pwsh -c \\"iex 'claude -p hi'\\""`,
      // Additional launchers and inline runtimes
      'ionice -c 3 claude -p hi',
      'ionice -c idle -n 7 codex exec hi',
      'doas claude -p hi',
      'doas -u root claude -p hi',
      'flock /tmp/lock claude -p hi',
      'flock -n /tmp/lock -c "claude -p hi"',
      'chrt -f 10 claude -p hi',
      'taskset -c 0-3 claude -p hi',
      'taskset 0x1 claude -p hi',
      'busybox sh -c "claude -p hi"',
      'fish -c "claude -p hi"',
      'su -c "claude -p hi"',
      'su - root -c "claude -p hi"',
      'runuser -c "claude -p hi"',
      'runuser -u app -- claude -p hi',
      'echo hi | xargs claude -p',
      `perl -e 'system("claude -p hi")'`,
      `perl -e 'system("claude", "-p", "hi")'`,
      `ruby -e 'system("claude -p hi")'`,
      `ruby -e 'exec("claude", "-p", "hi")'`,
      `bun -e "Bun.spawn(['claude', '-p', 'hi'])"`,
      `deno eval "new Deno.Command('claude', { args: ['-p', 'hi'] }).outputSync()"`,
    ];

    for (const cmd of guarded) {
      const agy = runHook('hooks/guard-headless-agents.mjs', {
        conversationId: 'c1',
        cwd: scratch,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      assert.equal(agy.decision, 'deny', `Expected Antigravity deny for: ${cmd}`);
      assert.match(agy.reason, /guard-headless-agents/, `Expected hook name in reason for: ${cmd}`);
      assert.match(agy.reason, /orca agent launch/i, `Expected Orca session guidance in reason for: ${cmd}`);

      const cc = runHook('hooks/guard-headless-agents.mjs', {
        cwd: scratch,
        tool_name: 'Bash',
        tool_input: { command: cmd },
      });
      assert.equal(cc.hookSpecificOutput?.permissionDecision, 'ask', `Expected Claude ask for: ${cmd}`);

      const codex = runHook(
        'hooks/guard-headless-agents.mjs',
        { cwd: scratch, tool_name: 'Bash', tool_input: { command: cmd } },
        { HANSTER_HOOK_CLIENT: 'codex' }
      );
      assert.equal(codex.hookSpecificOutput?.permissionDecision, 'deny', `Expected Codex deny for: ${cmd}`);

      const oc = checkOpenCodeTool('shell', { command: cmd }, scratch, {});
      assert.match(oc || '', /guard-headless-agents.*ask the user to run/s, `Expected OpenCode deny for: ${cmd}`);
    }

    // Approved batch runner: `run` (with or without --approved) asks with plan numbers; `plan` and `--help` pass
    for (const extra of ['', ' --approved']) {
      const batchRunCmd = `node scripts/headless-batch.mjs run --batch "${batchJson}" --max-sessions 2 --max-cost-usd 5 --timeout-min 5${extra}`;
      const batchRunCc = runHook('hooks/guard-headless-agents.mjs', {
        cwd: REPO_ROOT,
        tool_name: 'Bash',
        tool_input: { command: batchRunCmd },
      });
      assert.equal(batchRunCc.hookSpecificOutput?.permissionDecision, 'ask', `Expected ask for: ${batchRunCmd}`);
      assert.match(
        batchRunCc.hookSpecificOutput?.permissionDecisionReason || '',
        /2 headless Claude session\(s\).*estimated cost \$1\.25.*hard caps: 2 session\(s\), \$5\.00 total, 5 min per session/,
        'Batch run ask reason must display the plan numbers'
      );
    }

    const badBatchRunCc = runHook('hooks/guard-headless-agents.mjs', {
      cwd: REPO_ROOT,
      tool_name: 'Bash',
      tool_input: { command: 'node scripts/headless-batch.mjs run --batch /nonexistent/batch.json --max-sessions 1 --max-cost-usd 1 --timeout-min 1' },
    });
    assert.equal(badBatchRunCc.hookSpecificOutput?.permissionDecision, 'ask');
    assert.match(badBatchRunCc.hookSpecificOutput?.permissionDecisionReason || '', /invalid or unreadable plan/i);

    // Pass cases (must not false positive)
    const allowed = [
      'claude --help',
      'claude -h',
      'claude --version',
      'claude -v',
      'claude -V',
      'claude',
      'claude --model sonnet',
      'claude mcp list',
      'agy --version',
      'agy --help',
      'agy --prompt --help',
      'agy',
      'agy plugin install https://github.com/raihan0x1/hanster',
      'codex --help',
      'codex --version',
      'codex',
      'codex exec --help',
      'codex exec -h',
      'codex e --help',
      'codex ex --help',
      'opencode --help',
      'opencode --version',
      'opencode',
      'opencode run --help',
      'opencode run -h',
      'opencode ru --help',
      "pgrep -f 'claude -p'",
      "pgrep -fl 'agy -p|claude -p|codex exec|probe-live-guards'",
      "grep 'claude -p' README.md",
      "rg 'claude -p' hooks/",
      'echo "claude -p"',
      "git log --grep='claude -p'",
      'git status',
      'git commit -m "gate claude -p and codex exec"',
      "git commit -F - <<'EOF'\nBlock claude -p and codex exec\nEOF",
      `cat > ${join(scratch, 'notes.md')} <<'EOF'\nclaude -p "example in markdown"\nEOF`,
      // Optional 6: print-only quoted heredoc (no file redirect, not piped) stays allowed
      "cat <<'EOF'\nclaude -p \"example printed only\"\nEOF",
      `bash ${safeSh}`,
      `fish ${safeSh}`,
      `pwsh -File ${safeSh}`,
      `powershell -File ${safeSh}`,
      'pwsh -Command "Write-Output hello"',
      `pwsh -c "iex 'Write-Output hello'"`,
      `powershell -Command "Start-Process notepad.exe -ArgumentList 'notes.txt'"`,
      'powershell -NoProfile -Command "Get-Date"',
      'pwsh --help',
      'cmd /c echo hello',
      'cmd.exe /c "dir"',
      'cmd /s /c "echo ok"',
      `node scripts/headless-batch.mjs plan --batch "${batchJson}" --max-sessions 2 --max-cost-usd 5 --timeout-min 5`,
      'node scripts/headless-batch.mjs --help',
      'node scripts/headless-batch.mjs -h',
      'node tests/test-hanster.mjs',
    ];
    for (const cmd of allowed) {
      assert.equal(
        checkHeadlessAgentsEvent({ toolName: 'Bash', command: cmd, cwd: REPO_ROOT }),
        null,
        `Expected allow for safe command: ${cmd}`
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test('guard-headless-agents unwraps cmd start/call and env -S/--split-string on both Bash and PowerShell', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-start-env-'));
  try {
    const subDir = join(scratch, 'sub');
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(subDir, 'launch.sh'), '#!/usr/bin/env bash\nclaude -p hi\n');

    const guarded = [
      // Item 1: cmd start / bare start / start flags & quoted title / call
      'cmd /c start claude -p hi',
      'cmd /c start /b claude -p hi',
      'start "" claude -p hi',
      'start claude -p hi',
      'cmd /c call claude -p hi',
      'cmd /c start /b /min /max /wait /i "Window Title" claude -p hi',
      `cmd /c start /d "${subDir}" ./launch.sh`,
      'start /b "" codex exec hi',
      'cmd.exe /c "start /b claude -p hi"',
      `start -FilePath claude -ArgumentList '-p','hi'`,
      // Item 2: env -S and env --split-string
      "env -S 'claude -p hi'",
      "env --split-string='claude -p hi'",
      "env --split-string 'claude -p hi'",
      "env -iS 'FOO=1 claude -p hi'",
      `env -S 'bash -c "claude -p hi"'`,
      "env --split-string='codex exec hi'",
    ];

    for (const cmd of guarded) {
      for (const toolName of ['Bash', 'PowerShell']) {
        const cc = runHook('hooks/guard-headless-agents.mjs', {
          cwd: scratch,
          tool_name: toolName,
          tool_input: { command: cmd },
        });
        assert.equal(
          cc.hookSpecificOutput?.permissionDecision,
          'ask',
          `Expected Claude ask on ${toolName} for: ${cmd}`
        );

        const codex = runHook(
          'hooks/guard-headless-agents.mjs',
          { cwd: scratch, tool_name: toolName, tool_input: { command: cmd } },
          {},
          ['--client', 'codex']
        );
        assert.equal(
          codex.hookSpecificOutput?.permissionDecision,
          'deny',
          `Expected Codex deny on ${toolName} for: ${cmd}`
        );
      }

      const agy = runHook('hooks/guard-headless-agents.mjs', {
        conversationId: 'c-start-env',
        cwd: scratch,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      assert.equal(agy.decision, 'deny', `Expected Antigravity deny for: ${cmd}`);
    }

    const allowed = [
      'cmd /c start "" notepad.exe',
      'cmd /c dir',
      'cmd /c start /b /min /wait "" notepad.exe',
      'cmd /c start /?',
      'cmd /c call :subroutine',
      "env -S 'ls -la'",
      "env --split-string='FOO=1 ls -la'",
    ];
    for (const cmd of allowed) {
      for (const toolName of ['Bash', 'PowerShell']) {
        const res = runHook('hooks/guard-headless-agents.mjs', {
          cwd: scratch,
          tool_name: toolName,
          tool_input: { command: cmd },
        });
        assert.deepEqual(res, {}, `Expected allow on ${toolName} for: ${cmd}`);
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test('guard-headless-agents handles GNU env -S escapes and glued start /D<path> on both Bash and PowerShell', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-env-s-start-d-'));
  try {
    const subDir = join(scratch, 'sub');
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(subDir, 'launch.sh'), '#!/usr/bin/env bash\nclaude -p hi\n');

    const guarded = [
      "env -S 'claude\\_-p\\_hi'",
      "env --split-string='claude\\_-p\\_hi'",
      "env -S 'FOO=1\\_claude\\_-p\\_hi'",
      `env -S 'bash\\_-c\\_"claude\\t-p\\thi"'`,
      `env -S 'bash\\_-c\\_"echo ok\\nclaude -p hi"'`,
      "env -S 'claude\\_-p\\_hi\\c ignored'",
      "env -S 'claude\\_-p\\_\\#tag'",
      "env -S 'claude\\_-p\\_\\$HOME'",
      `env -S 'bash\\_-c\\_"claude\\_-p\\_\\"hi\\""'`,
      "env -S 'claude\\_-p\\_a\\\\b'",
      `env -S "claude\\_-p\\_\\'hi\\'"`,
      'start /D"C:\\x" claude -p hi',
      'cmd /c start /D"C:\\x" claude -p hi',
      'start "Title" /D"C:\\x" claude -p hi',
      `start /D"${subDir}" ./launch.sh`,
    ];

    for (const cmd of guarded) {
      for (const toolName of ['Bash', 'PowerShell']) {
        const cc = runHook('hooks/guard-headless-agents.mjs', {
          cwd: scratch,
          tool_name: toolName,
          tool_input: { command: cmd },
        });
        assert.equal(
          cc.hookSpecificOutput?.permissionDecision,
          'ask',
          `Expected Claude ask on ${toolName} for: ${cmd}`
        );
        assert.match(
          cc.hookSpecificOutput?.permissionDecisionReason || '',
          /claude/i,
          `Expected reason to identify claude (not unverified flag) on ${toolName} for: ${cmd}`
        );

        const codex = runHook(
          'hooks/guard-headless-agents.mjs',
          { cwd: scratch, tool_name: toolName, tool_input: { command: cmd } },
          {},
          ['--client', 'codex']
        );
        assert.equal(
          codex.hookSpecificOutput?.permissionDecision,
          'deny',
          `Expected Codex deny on ${toolName} for: ${cmd}`
        );
      }

      const agy = runHook('hooks/guard-headless-agents.mjs', {
        conversationId: 'c-env-s-start-d',
        cwd: scratch,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      assert.equal(agy.decision, 'deny', `Expected Antigravity deny for: ${cmd}`);
    }

    const allowed = [
      "env -S 'ls -la'",
      "env -S 'ls\\_-la'",
      "env -S 'echo\\_hi\\c\\_claude\\_-p\\_hi'",
      "env -S 'echo hi # claude -p hi'",
      "env -S 'claude\\_--help'",
      "env -S 'claude\\_mcp\\_list'",
      'start /D"C:\\x" notepad.exe',
      'cmd /c start /D"C:\\x" notepad.exe',
      'start "Title" /D"C:\\x" notepad.exe',
    ];
    for (const cmd of allowed) {
      for (const toolName of ['Bash', 'PowerShell']) {
        const res = runHook('hooks/guard-headless-agents.mjs', {
          cwd: scratch,
          tool_name: toolName,
          tool_input: { command: cmd },
        });
        assert.deepEqual(res, {}, `Expected allow on ${toolName} for: ${cmd}`);
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test('guard-headless-agents catches paren-free perl/ruby exec, ruby backticks, and ruby %x(...) on both Bash and PowerShell', () => {
  const guarded = [
    `perl -e 'exec "claude -p hi"'`,
    "ruby -e '`claude -p hi`'",
    `ruby -e 'exec "claude -p hi"'`,
    `ruby -e '%x(claude -p hi)'`,
    `ruby -e '%x{claude -p hi}'`,
    "perl -e '`claude -p hi`'",
    `perl -e 'qx{claude -p hi}'`,
    `perl -e 'qx/claude -p hi/'`,
    `perl -e 'open(my $fh, "-|", "claude", "-p", "hi")'`,
    `perl -e 'open my $fh, "-|", "claude -p hi"'`,
    `perl -e 'open(my $fh, "claude -p hi |")'`,
    `perl -e 'open my $fh, "claude -p hi |"'`,
    `ruby -e 'spawn("claude -p hi")'`,
    `ruby -e 'Process.spawn("claude", "-p", "hi")'`,
    `ruby -e 'require "open3"; Open3.capture2("claude -p hi")'`,
    `ruby -e 'require "open3"; Open3.capture2e("claude", "-p", "hi")'`,
    `ruby -e 'require "open3"; Open3.capture3("claude -p hi")'`,
    `ruby -e 'require "open3"; Open3.popen2("claude -p hi")'`,
    `ruby -e 'require "open3"; Open3.popen2e("claude", "-p", "hi")'`,
    `ruby -e 'require "open3"; Open3.popen3("claude -p hi")'`,
    `ruby -e 'IO.popen(["claude", "-p", "hi"])'`,
    `ruby -e 'IO.popen(["claude", "-p", "hi"], "r")'`,
  ];

  for (const cmd of guarded) {
    for (const toolName of ['Bash', 'PowerShell']) {
      const cc = runHook('hooks/guard-headless-agents.mjs', {
        cwd: REPO_ROOT,
        tool_name: toolName,
        tool_input: { command: cmd },
      });
      assert.equal(
        cc.hookSpecificOutput?.permissionDecision,
        'ask',
        `Expected Claude ask on ${toolName} for: ${cmd}`
      );

      const codex = runHook(
        'hooks/guard-headless-agents.mjs',
        { cwd: REPO_ROOT, tool_name: toolName, tool_input: { command: cmd } },
        {},
        ['--client', 'codex']
      );
      assert.equal(
        codex.hookSpecificOutput?.permissionDecision,
        'deny',
        `Expected Codex deny on ${toolName} for: ${cmd}`
      );
    }
  }

  const allowed = [
    `perl -e 'exec "ls -la"'`,
    "ruby -e '`ls -la`'",
    `ruby -e 'exec "ls -la"'`,
    `ruby -e '%x(ls -la)'`,
    "node -e 'console.log(`claude -p hi`)'",
    `perl -e 'qx{ls -la}'`,
    `perl -e 'qx/ls -la/'`,
    `perl -e 'open(my $fh, "<", "claude.txt")'`,
    `perl -e 'open(my $fh, "-|", "ls", "-la")'`,
    `perl -e 'open(my $fh, "ls -la |")'`,
    `ruby -e 'spawn("ls -la")'`,
    `ruby -e 'Process.spawn("ls", "-la")'`,
    `ruby -e 'require "open3"; Open3.capture3("ls -la")'`,
    `ruby -e 'require "open3"; Open3.popen3("ls", "-la")'`,
    `ruby -e 'IO.popen(["ls", "-la"])'`,
  ];
  for (const cmd of allowed) {
    for (const toolName of ['Bash', 'PowerShell']) {
      const res = runHook('hooks/guard-headless-agents.mjs', {
        cwd: REPO_ROOT,
        tool_name: toolName,
        tool_input: { command: cmd },
      });
      assert.deepEqual(res, {}, `Expected allow on ${toolName} for: ${cmd}`);
    }
  }
});

await test('codex plugin hooks manifest passes --client codex and check-suite validates hooks/codex-hooks.json', () => {
  const codexPlugin = JSON.parse(readFileSync(join(REPO_ROOT, '.codex-plugin/plugin.json'), 'utf8'));
  assert.equal(codexPlugin.hooks, './hooks/codex-hooks.json');

  const codexHooks = JSON.parse(readFileSync(join(REPO_ROOT, 'hooks/codex-hooks.json'), 'utf8'));
  const preCmds = codexHooks.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
  assert.ok(preCmds.length >= 5, 'Expected all PreToolUse guard hooks in hooks/codex-hooks.json');
  for (const cmd of preCmds) {
    assert.match(cmd, /--client codex\b/, `Expected --client codex in Codex plugin hook: ${cmd}`);
  }

  // Simulating Codex plugin hook invocation (--client codex, no env vars): must emit deny (never ask) on headless & malformed stdin
  for (const bad of ['', '{broken json', 'null']) {
    const res = runHook('hooks/guard-headless-agents.mjs', bad, {}, ['--client', 'codex']);
    assert.equal(res.hookSpecificOutput?.permissionDecision, 'deny', `Expected Codex deny on malformed input "${bad}"`);
    assert.equal(res.decision, undefined, `Expected pure Codex PreToolUse shape on "${bad}"`);
  }

  // install.mjs --agents codex --with-hooks matches hooks/codex-hooks.json
  const runner = createInstallRunner();
  try {
    runner.runInstall({ agents: ['codex'], withHooks: true });
    const installed = JSON.parse(readFileSync(join(runner.home, '.codex/hooks.json'), 'utf8')).hooks;
    assert.deepEqual(
      installed.PreToolUse.map((g) => g.matcher),
      codexHooks.hooks.PreToolUse.map((g) => g.matcher)
    );
    const installedCmds = installed.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
    assert.ok(installedCmds.every((c) => c.includes('--client codex')));
  } finally {
    runner.cleanup();
  }

  // check-suite rejects hooks/codex-hooks.json missing --client codex or missing PowerShell matcher
  const fixture = mkdtempSync(join(tmpdir(), 'hanster-codex-hooks-'));
  try {
    for (const rel of [
      'skills', 'rules', 'scripts', 'docs', 'hooks', '.claude-plugin', '.codex-plugin', '.agents',
      'plugin.json', 'hooks.json', 'LICENSE', 'NOTICE.md', 'GLOSSARY.md', 'README.md',
    ]) {
      cpSync(join(REPO_ROOT, rel), join(fixture, rel), { recursive: true });
    }
    const codexHooksPath = join(fixture, 'hooks/codex-hooks.json');
    const orig = readFileSync(codexHooksPath, 'utf8');
    writeFileSync(codexHooksPath, orig.replace(' --client codex', ''));
    const missingClient = checkSuite(fixture);
    assert.equal(missingClient.ok, false);
    assert.ok(
      missingClient.errors.some((e) => e.includes('hooks/codex-hooks.json guard hook command must pass "--client codex"')),
      `Expected missing --client codex error, got:\n${missingClient.errors.join('\n')}`
    );

    writeFileSync(codexHooksPath, orig.replaceAll('Bash|PowerShell', 'Bash'));
    const missingPs = checkSuite(fixture);
    assert.equal(missingPs.ok, false);
    assert.ok(
      missingPs.errors.some((e) => e.includes('hooks/codex-hooks.json PreToolUse matcher') && e.includes('without PowerShell')),
      `Expected missing PowerShell matcher error for hooks/codex-hooks.json, got:\n${missingPs.errors.join('\n')}`
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

await test('guard-headless-agents executes properly when invoked through a symlink', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-hook-link-'));
  try {
    const linkPath = join(scratch, 'guard-headless-link.mjs');
    symlinkSync(join(REPO_ROOT, 'hooks/guard-headless-agents.mjs'), linkPath);

    const invokeLink = (payload, envExtra = {}) => {
      const out = execFileSync(process.execPath, [linkPath], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env: { ...process.env, ...envExtra },
      });
      return JSON.parse(out.trim());
    };

    const cc = invokeLink({ cwd: scratch, tool_name: 'Bash', tool_input: { command: 'claude -p hi' } });
    assert.equal(cc.hookSpecificOutput?.permissionDecision, 'ask', 'Symlinked hook must ask on Claude Code');

    const agy = invokeLink({
      conversationId: 'c-link',
      cwd: scratch,
      toolCall: { name: 'run_command', args: { CommandLine: 'agy --prompt hi' } },
    });
    assert.equal(agy.decision, 'deny', 'Symlinked hook must deny on Antigravity');

    const codex = invokeLink(
      { cwd: scratch, tool_name: 'Bash', tool_input: { command: 'codex e hi' } },
      { HANSTER_HOOK_CLIENT: 'codex' }
    );
    assert.equal(codex.hookSpecificOutput?.permissionDecision, 'deny', 'Symlinked hook must deny on Codex');

    const safe = invokeLink({ cwd: scratch, tool_name: 'Bash', tool_input: { command: 'git status' } });
    assert.deepEqual(safe, {}, 'Symlinked hook must still allow safe commands');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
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

await test('hooks/lib split modules export direct analyzer, io, and legacy-tokenizer public functions', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-lib-split-'));
  try {
    assert.equal(directNormalizeBinName('C:\\Windows\\System32\\cmd.exe'), 'cmd');
    assert.deepEqual(directAnalyzeWordExpansion('$CMD'), { hasCmdSubst: false, hasVarExp: true });
    assert.deepEqual(directSplitStatements('cmd /c echo a && echo b'), ['cmd /c echo a', 'echo b']);
    assert.deepEqual(directSplitPipeline('echo a | cat'), ['echo a', 'cat']);
    assert.deepEqual(directTokenizeBalancedWords('pwsh -c "iex \'echo hi\'"'), ['pwsh', '-c', `"iex 'echo hi'"`]);
    assert.deepEqual(directExtractRedirections(['sh', '<', 'a.sh']).inputFiles, ['a.sh']);
    assert.equal(directExtractHeredocs("cat <<'EOF'\nhi\nEOF").heredocs[0].body, 'hi');
    assert.equal(directFindRuntimeScriptArg('deno', ['eval', '"1+1"']).kind, 'eval');
    assert.equal(directExtractCodeCalls("new Deno.Command('claude', { args: ['-p'] })")[0].name, 'Command');

    const uw = directUnwrapSegment(['ionice', '-c', '3', 'taskset', '-c', '0-1', 'doas', '-u', 'root', 'mytool', '--x']);
    assert.equal(uw.cmd, 'mytool');
    assert.deepEqual(uw.wrappers, ['ionice', 'taskset', 'doas']);

    const cmdAnalysis = directAnalyzeShellCommand('cmd.exe /s /c "mytool --win"', { cwd: scratch });
    assert.ok(cmdAnalysis.segments.some((s) => s.cmd === 'mytool' && s.args.includes('--win')));

    const iexAnalysis = directAnalyzeShellCommand(`pwsh -c "iex 'mytool --iex'"`, { cwd: scratch });
    assert.ok(iexAnalysis.segments.some((s) => s.cmd === 'mytool' && s.args.includes('--iex')));

    const spAnalysis = directAnalyzeShellCommand(`powershell -Command "Start-Process mytool -ArgumentList '--sp','1'"`, { cwd: scratch });
    assert.ok(spAnalysis.segments.some((s) => s.cmd === 'mytool' && s.args[0] === '--sp' && s.args[1] === '1'));

    const missingFile = directResolveScriptFile('no-such-file.sh', { cwd: scratch });
    assert.equal(missingFile.status, 'missing');

    // io.mjs & legacy-tokenizer.mjs direct exports
    assert.equal(directDetectExplicitClient({ HANSTER_HOOK_CLIENT: 'antigravity' }, []), 'antigravity');
    assert.equal(directDetectExplicitClient({}, []), null);
    assert.equal(directIsMainModule(import.meta.url, import.meta.filename), true);
    assert.equal(directFindShellCArg(['-c', 'echo hi']), 'echo hi');
    assert.equal(directUnquotePathWord('C:\\Tools\\run.cmd', 'darwin'), 'C:\\Tools\\run.cmd');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test('guard-headless-agents documents deferred shell-expansion and launcher gaps as visible TODOs', () => {
  const deferred = [
    ['shell-expansion', 'ANSI-C quoting', "$'claude' -p hi"],
    ['shell-expansion', 'brace expansion', '{claude,-p} hi'],
    ['shell-expansion', 'IFS word splitting', 'claude${IFS}-p hi'],
    ['launcher', 'systemd-run', 'systemd-run --user claude -p hi'],
    ['launcher', 'unshare', 'unshare -r claude -p hi'],
    ['launcher', 'watch', 'watch -n 5 claude -p hi'],
    ['launcher', 'coproc', 'coproc claude -p hi'],
    ['launcher', 'tmux new -d', 'tmux new -d "claude -p hi"'],
    ['launcher', 'alias', 'alias c=claude; c -p hi'],
  ];
  for (const [category, label, cmd] of deferred) {
    const verdict = checkHeadlessAgentsEvent({ toolName: 'Bash', command: cmd, cwd: REPO_ROOT });
    if (verdict === null) {
      console.log(`  TODO  [deferred: ${category}] ${label}: ${cmd}`);
    }
  }
});

await test('lib.mjs shared helpers: isMainModule, unquotePathWord Windows paths, and analyzeShellCommand', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hanster-lib-shared-'));
  try {
    // 1. isMainModule resolves symlinks and fails safely on missing/invalid inputs
    const realEntry = join(scratch, 'entry.mjs');
    const otherEntry = join(scratch, 'other.mjs');
    writeFileSync(realEntry, 'export const ok = true;\n');
    writeFileSync(otherEntry, 'export const ok = false;\n');
    const fileLink = join(scratch, 'entry-link.mjs');
    symlinkSync(realEntry, fileLink);
    const subDir = join(scratch, 'real-dir');
    mkdirSync(subDir);
    const subEntry = join(subDir, 'mod.mjs');
    writeFileSync(subEntry, 'export const sub = true;\n');
    const dirLink = join(scratch, 'dir-link');
    symlinkSync(subDir, dirLink, process.platform === 'win32' ? 'junction' : 'dir');

    assert.equal(isMainModule(pathToFileURL(realEntry).href, realEntry), true);
    assert.equal(isMainModule(pathToFileURL(realEntry).href, fileLink), true);
    assert.equal(isMainModule(pathToFileURL(join(dirLink, 'mod.mjs')).href, subEntry), true);
    assert.equal(isMainModule(pathToFileURL(realEntry).href, otherEntry), false);
    assert.equal(isMainModule(pathToFileURL(realEntry).href, ''), false);
    assert.equal(isMainModule(pathToFileURL(realEntry).href, undefined), false);
    assert.equal(isMainModule('', realEntry), false);
    assert.equal(isMainModule('file://invalid-url', realEntry), false);

    // 2. unquotePathWord preserves Windows path backslashes on non-Windows while still unescaping POSIX escapes
    const winCases = [
      ['$env:USERPROFILE\\.wslconfig', '$env:USERPROFILE\\.wslconfig'],
      ['"$env:USERPROFILE\\.wslconfig"', '$env:USERPROFILE\\.wslconfig'],
      ["'$env:USERPROFILE\\.wslconfig'", '$env:USERPROFILE\\.wslconfig'],
      ['"$env:USERPROFILE"\\.wslconfig', '$env:USERPROFILE\\.wslconfig'],
      ['${env:USERPROFILE}\\.wslconfig', '${env:USERPROFILE}\\.wslconfig'],
      ['$Env:APPDATA\\Microsoft\\file', '$Env:APPDATA\\Microsoft\\file'],
      ['%USERPROFILE%\\.wslconfig', '%USERPROFILE%\\.wslconfig'],
      ['"%USERPROFILE%\\.wslconfig"', '%USERPROFILE%\\.wslconfig'],
      ['%LOCALAPPDATA%\\Packages\\distro\\ext4.vhdx', '%LOCALAPPDATA%\\Packages\\distro\\ext4.vhdx'],
      ['C:\\Users\\dev\\.wslconfig', 'C:\\Users\\dev\\.wslconfig'],
      ['C:\\Program\\ Files\\App\\run.exe', 'C:\\Program Files\\App\\run.exe'],
      ['C:/Users\\dev\\.wslconfig', 'C:/Users\\dev\\.wslconfig'],
      ['\\\\wsl$\\Ubuntu\\etc\\wsl.conf', '\\\\wsl$\\Ubuntu\\etc\\wsl.conf'],
      ['\\\\wsl.localhost\\Ubuntu\\etc\\wsl.conf', '\\\\wsl.localhost\\Ubuntu\\etc\\wsl.conf'],
      ['.\\scripts\\run.ps1', '.\\scripts\\run.ps1'],
      ['..\\parent\\.wslconfig', '..\\parent\\.wslconfig'],
      ['~\\.wslconfig', '~\\.wslconfig'],
      ['$HOME\\.wslconfig', '$HOME\\.wslconfig'],
    ];
    for (const [input, expected] of winCases) {
      assert.equal(unquotePathWord(input, 'darwin'), expected, `Expected darwin unquotePathWord(${input}) -> ${expected}`);
      assert.equal(unquotePathWord(input, 'linux'), expected, `Expected linux unquotePathWord(${input}) -> ${expected}`);
    }
    assert.equal(unquotePathWord('foo\\ bar', 'darwin'), 'foo bar');
    assert.equal(unquotePathWord('foo\\ bar/baz\\ qux', 'linux'), 'foo bar/baz qux');
    assert.equal(unquotePathWord('\\git', 'darwin'), 'git');
    assert.equal(unquotePathWord('\\(', 'darwin'), '(');
    assert.equal(unquotePathWord('foo\\bar', 'win32'), 'foo\\bar');

    // 3. Generic building blocks
    assert.deepEqual(splitStatements('echo a; echo b && echo c || echo d & echo e'), [
      'echo a', 'echo b', 'echo c', 'echo d', 'echo e',
    ]);
    assert.deepEqual(splitPipeline('cat a | grep foo |& wc -l'), ['cat a', 'grep foo', 'wc -l']);
    assert.deepEqual(tokenizeBalancedWords('bash<run.sh >out.txt'), ['bash', '<run.sh', '>out.txt']);
    assert.deepEqual(extractEmbeddedSubstitutions('echo "$(cmd1)" `cmd2`'), ['cmd1', 'cmd2']);
    const redir = extractRedirections(['bash', '<', 'in.sh', '<<<', 'hi', '>', 'out.log']);
    assert.deepEqual(redir.cleanWords, ['bash']);
    assert.deepEqual(redir.inputFiles, ['in.sh']);
    assert.deepEqual(redir.hereStrings, ['hi']);
    assert.deepEqual(redir.outputFiles, ['out.log']);
    assert.deepEqual(analyzeWordExpansion('$TOOL'), { hasCmdSubst: false, hasVarExp: true });
    assert.deepEqual(analyzeWordExpansion('$(which tool)'), { hasCmdSubst: true, hasVarExp: false });
    assert.equal(normalizeBinName('C:\\Tools\\MyApp.EXE'), 'myapp');

    const hd = extractHeredocs("cat > a.sh <<'EOF'\necho hi\nEOF\necho done");
    assert.equal(hd.heredocs.length, 1);
    assert.equal(hd.heredocs[0].body, 'echo hi');
    assert.equal(hd.heredocs[0].quoted, true);

    const unwrapped = unwrapSegment(['sudo', '-u', 'root', 'env', 'FOO=1', 'timeout', '10', 'setsid', 'stdbuf', '-oL', 'mytool', '--flag']);
    assert.equal(unwrapped.cmd, 'mytool');
    assert.deepEqual(unwrapped.argv, ['mytool', '--flag']);
    assert.deepEqual(unwrapped.wrappers, ['sudo', 'env', 'timeout', 'setsid', 'stdbuf']);

    const calls = extractCodeCalls("spawn('mytool', ['-x', '1']); // spawn('ignored', [])");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'spawn');
    assert.deepEqual(extractStringLiterals("'-x', '1'"), ['-x', '1']);

    // 4. analyzeShellCommand: wrappers, cd tracking, pipelines, embedded subst, dynamic head, nested PowerShell
    const sub = join(scratch, 'sub');
    mkdirSync(sub);
    writeFileSync(join(sub, 'inner.sh'), '#!/usr/bin/env bash\nmytool --from-inner\n');
    writeFileSync(join(scratch, 'empty.sh'), '');
    writeFileSync(join(scratch, 'big.sh'), 'echo ' + 'x'.repeat(2048) + '\n');
    writeFileSync(join(scratch, 'bin.sh'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]));
    writeFileSync(join(scratch, 'safe.sh'), '#!/usr/bin/env bash\necho ok\n');
    writeFileSync(join(scratch, 'ps.ps1'), 'Set-Content $env:USERPROFILE\\.wslconfig "[wsl2]"\n');
    writeFileSync(join(scratch, 'node-script.mjs'), "console.log('hi');\n");
    writeFileSync(join(scratch, 'py-script.py'), "print('hi')\n");
    // Mutual cycle terminates cleanly via 'visited'
    writeFileSync(join(scratch, 'cyc-a.sh'), 'source cyc-b.sh\n');
    writeFileSync(join(scratch, 'cyc-b.sh'), 'source cyc-a.sh\n');
    // Depth chain (exceeds maxDepth = 2)
    writeFileSync(join(scratch, 'dep3.sh'), 'echo bottom\n');
    writeFileSync(join(scratch, 'dep2.sh'), 'bash dep3.sh\n');
    writeFileSync(join(scratch, 'dep1.sh'), 'bash dep2.sh\n');

    // cd + script resolution + wrapper + ssh + find -exec + nested pwsh -Command preserving Windows path
    const cdAnalysis = analyzeShellCommand('cd sub && bash inner.sh', { cwd: scratch });
    assert.equal(cdAnalysis.unverified.length, 0);
    assert.equal(cdAnalysis.scripts[0].status, 'ok');
    assert.equal(cdAnalysis.segments[1].cwd, sub);
    assert.ok(cdAnalysis.segments.some((s) => s.cmd === 'mytool' && s.args.includes('--from-inner')));

    const wrapAnalysis = analyzeShellCommand(
      'ssh host "mytool --ssh"; find . -name "*.txt" -exec mytool --find {} \\;; script -q -c "mytool --script" /dev/null; pnpm dlx mypkg@2.0 --dlx',
      { cwd: scratch }
    );
    assert.ok(wrapAnalysis.segments.some((s) => s.cmd === 'mytool' && s.args.includes('--ssh') && s.sourceLabel === 'ssh'));
    assert.ok(wrapAnalysis.segments.some((s) => s.cmd === 'mytool' && s.args.includes('--find') && s.sourceLabel === 'find -exec'));
    assert.ok(wrapAnalysis.segments.some((s) => s.cmd === 'mytool' && s.args.includes('--script')));
    assert.ok(wrapAnalysis.segments.some((s) => s.cmd === 'mypkg' && s.wrappers.includes('pnpm dlx')));

    const psCmdAnalysis = analyzeShellCommand('pwsh -Command "Set-Content $env:USERPROFILE\\.wslconfig \'[wsl2]\'"', { cwd: scratch });
    const setContentSeg = psCmdAnalysis.segments.find((s) => s.cmd === 'set-content');
    assert.ok(setContentSeg, 'pwsh -Command must recursively analyze inner PowerShell statement');
    assert.equal(setContentSeg.args[0], '$env:USERPROFILE\\.wslconfig');

    const psFileAnalysis = analyzeShellCommand('powershell -File ps.ps1', { cwd: scratch });
    assert.equal(psFileAnalysis.scripts[0].status, 'ok');
    assert.ok(psFileAnalysis.segments.some((s) => s.cmd === 'set-content' && s.args[0] === '$env:USERPROFILE\\.wslconfig'));

    const pipeAnalysis = analyzeShellCommand('echo a | grep a | wc -l', { cwd: scratch });
    assert.equal(pipeAnalysis.segments[2].pipelineIndex, 2);
    assert.equal(pipeAnalysis.segments[2].pipelineLength, 3);
    assert.equal(pipeAnalysis.segments[2].isPipedIn, true);
    assert.deepEqual(pipeAnalysis.segments[2].upstreamStages, ['echo a', 'grep a']);

    const dynAnalysis = analyzeShellCommand('TOOL=$(gen); $TOOL --go; $(echo other) --run', { cwd: scratch });
    const varSeg = dynAnalysis.segments.find((s) => s.rawToken === '$TOOL');
    assert.equal(varSeg.dynamicHead.isDynamic, true);
    assert.equal(varSeg.dynamicHead.varName, 'TOOL');
    assert.equal(varSeg.dynamicHead.assignedRhs, '$(gen)');
    assert.equal(varSeg.dynamicHead.assignedRhsHasCmdSubst, true);
    const subSeg = dynAnalysis.segments.find((s) => s.rawToken === '$(echo other)');
    assert.equal(subSeg.dynamicHead.isDynamic, true);
    assert.equal(subSeg.dynamicHead.hasCmdSubst, true);

    // 5. All script statuses reported explicitly (fail closed via `unverified`)
    assert.equal(analyzeShellCommand('bash missing.sh', { cwd: scratch }).scripts[0].status, 'missing');
    assert.equal(analyzeShellCommand('bash missing.sh', { cwd: scratch }).unverified[0].status, 'missing');

    assert.equal(analyzeShellCommand('bash empty.sh', { cwd: scratch }).scripts[0].status, 'empty');
    assert.equal(analyzeShellCommand('bash empty.sh', { cwd: scratch }).unverified[0].status, 'empty');

    assert.equal(analyzeShellCommand('bash big.sh', { cwd: scratch, maxScriptBytes: 512 }).scripts[0].status, 'too-large');
    assert.equal(analyzeShellCommand('bash big.sh', { cwd: scratch, maxScriptBytes: 512 }).unverified[0].status, 'too-large');

    assert.equal(analyzeShellCommand('bash bin.sh', { cwd: scratch }).scripts[0].status, 'binary');
    assert.equal(analyzeShellCommand('bash bin.sh', { cwd: scratch }).unverified[0].status, 'binary');

    // Directory is unreadable as a script
    assert.equal(analyzeShellCommand('bash sub', { cwd: scratch }).scripts[0].status, 'unreadable');
    assert.equal(analyzeShellCommand('bash sub', { cwd: scratch }).unverified[0].status, 'unreadable');
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const noPerm = join(scratch, 'noperm.sh');
      writeFileSync(noPerm, 'echo secret\n');
      chmodSync(noPerm, 0o000);
      try {
        assert.equal(resolveScriptFile(noPerm, { cwd: scratch }).status, 'unreadable');
      } finally {
        chmodSync(noPerm, 0o644);
      }
    }

    // Created or modified in same command (redirect, tee, sed -i, cp, mv)
    for (const modCmd of [
      'echo hi > safe.sh && bash safe.sh',
      'echo hi | tee safe.sh && bash safe.sh',
      "sed -i 's/ok/bad/' safe.sh && bash safe.sh",
      'cp safe.sh copy.sh && bash copy.sh',
      'mv safe.sh moved.sh && bash moved.sh',
    ]) {
      const res = analyzeShellCommand(modCmd, { cwd: scratch });
      assert.equal(res.scripts[0].status, 'created-or-modified-in-same-command', `Expected created-or-modified for: ${modCmd}`);
      assert.equal(res.unverified[0].status, 'created-or-modified-in-same-command');
    }

    // Too-deep chain
    const deepRes = analyzeShellCommand('bash dep1.sh', { cwd: scratch, maxDepth: 2 });
    assert.equal(deepRes.depthExceeded, true);
    assert.ok(deepRes.scripts.some((s) => s.status === 'too-deep'));
    assert.ok(deepRes.unverified.some((u) => u.status === 'too-deep'));

    // Cycle terminates cleanly without failing closed
    const cycRes = analyzeShellCommand('source cyc-a.sh', { cwd: scratch });
    assert.equal(cycRes.unverified.length, 0);
    assert.ok(cycRes.scripts.some((s) => s.status === 'visited'));

    // Node & Python & stdin redirect script resolution
    assert.equal(analyzeShellCommand('node node-script.mjs', { cwd: scratch }).scripts[0].status, 'ok');
    assert.equal(analyzeShellCommand('python3 py-script.py', { cwd: scratch }).scripts[0].status, 'ok');
    assert.equal(analyzeShellCommand('bash < safe.sh', { cwd: scratch }).scripts[0].status, 'ok');
    assert.equal(analyzeShellCommand('bash < missing.sh', { cwd: scratch }).scripts[0].status, 'missing');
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

await test('probe-live-guards.mjs is strictly opt-in (--live + HANSTER_LIVE_PROBE_APPROVED=1) and docs/rules stay aligned', () => {
  // Static inspection only — never execute tests/probe-live-guards.mjs in automated tests.
  const probeSrc = readFileSync(join(REPO_ROOT, 'tests/probe-live-guards.mjs'), 'utf8');
  const gateIdx = probeSrc.indexOf("process.env.HANSTER_LIVE_PROBE_APPROVED === '1'");
  const flagIdx = probeSrc.indexOf("cliArgs.includes('--live')");
  const exitIdx = probeSrc.indexOf('process.exit(2)');
  const mkdtempIdx = probeSrc.indexOf('mkdtempSync(');
  const spawnCallIdx = probeSrc.indexOf('spawn(bin');
  assert.ok(flagIdx > 0, 'probe-live-guards.mjs must require --live');
  assert.ok(gateIdx > 0, 'probe-live-guards.mjs must require HANSTER_LIVE_PROBE_APPROVED=1');
  assert.ok(exitIdx > gateIdx, 'probe-live-guards.mjs must exit immediately when unapproved');
  assert.ok(exitIdx < mkdtempIdx && exitIdx < spawnCallIdx, 'approval gate must run before creating temp dirs or spawning anything');

  const repoAgents = readFileSync(join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(repoAgents, /HANSTER_LIVE_PROBE_APPROVED=1[^\n]*--live/);
  assert.match(repoAgents, /Do not run `tests\/probe-live-guards\.mjs` by default/i);

  const installDoc = readFileSync(join(REPO_ROOT, 'docs/installation.md'), 'utf8');
  assert.match(installDoc, /guard-headless-agents\.mjs/);
  assert.match(installDoc, /HANSTER_LIVE_PROBE_APPROVED=1[^\n]*--live/);

  const suiteMap = readFileSync(join(REPO_ROOT, 'skills/ask-hanster/references/suite-map.md'), 'utf8');
  assert.match(suiteMap, /guard-headless-agents\.mjs/);
  assert.match(suiteMap, /headless-batch\.mjs/);

  const globalRule = readFileSync(join(REPO_ROOT, 'rules/AGENTS.md'), 'utf8');
  assert.match(globalRule, /parallel headless agent CLI/i);
  assert.doesNotMatch(globalRule, /hooks\/guard-headless-agents\.mjs|scripts\/headless-batch\.mjs/, 'global rules/AGENTS.md must not leak Hanster-repo-only script/hook paths');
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.error(`\n${failed.length} of ${results.length} tests failed.`);
  process.exit(1);
}
console.log(`\nAll ${results.length} Hanster Suite tests passed.`);
