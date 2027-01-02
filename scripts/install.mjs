#!/usr/bin/env node
// Local symlink installer connecting this repo's skills (and opt-in global rule) to Claude Code, Codex, Antigravity, and OpenCode.
// Never touches skills, hooks or MCP servers that belong to other tools.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SKILLS_ROOT = join(REPO_ROOT, 'skills');
const GLOBAL_RULE_SRC = join(REPO_ROOT, 'rules', 'AGENTS.md');
const ALL_AGENTS = ['claude-code', 'codex', 'antigravity', 'opencode'];

export function agentSkillDirs(home) {
  return {
    'claude-code': join(home, '.claude', 'skills'),
    codex: join(home, '.agents', 'skills'),
    antigravity: join(home, '.gemini', 'config', 'skills'),
    opencode: join(home, '.config', 'opencode', 'skills'),
  };
}

export function agentGlobalRuleTargets(home) {
  return {
    'claude-code': join(home, '.claude', 'rules', 'hanster-AGENTS.md'),
    codex: join(home, '.codex', 'AGENTS.md'),
    antigravity: join(home, '.gemini', 'config', 'rules', 'hanster-AGENTS.md'),
    opencode: join(home, '.config', 'opencode', 'AGENTS.md'),
  };
}

export function agentHookTargets(home) {
  return {
    antigravity: join(home, '.gemini', 'config', 'hooks.json'),
    'claude-code': join(home, '.claude', 'settings.json'),
    codex: join(home, '.codex', 'hooks.json'),
    opencode: join(home, '.config', 'opencode', 'plugins', 'hanster-guards.js'),
  };
}

function sameFile(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

// Finds a rule the user already wired another way, so the same text is never loaded twice.
function findExistingRule(agent, home, src, dest) {
  if (sameFile(dest, src)) return dest;
  if (agent === 'antigravity' && existsSync(dirname(dest))) {
    return readdirSync(dirname(dest)).map((name) => join(dirname(dest), name)).find((p) => sameFile(p, src));
  }
  const claudeMd = join(home, '.claude', 'CLAUDE.md');
  if (agent === 'claude-code' && existsSync(claudeMd)) {
    const imports = [...readFileSync(claudeMd, 'utf8').matchAll(/^@(\S+)/gm)].map((m) => m[1]);
    const wired = imports.some((p) => sameFile(p.startsWith('~/') ? join(home, p.slice(2)) : resolve(dirname(claudeMd), p), src));
    return wired ? claudeMd : undefined;
  }
  return undefined;
}

// Claude Code never loads ~/.claude/hanster-AGENTS.md, where earlier versions put the rule.
function removeLegacyClaudeRule(home, repoRoot, { dryRun, actions }) {
  const legacy = join(home, '.claude', 'hanster-AGENTS.md');
  if (!pointsInto(legacy, repoRoot)) return;
  actions.push({ op: 'unlink', dest: legacy });
  if (!dryRun) unlinkSync(legacy);
}

// The Suite no longer ships hooks. Older installs still point at the deleted files, so every run clears those entries.
const RETIRED_HOOK_RE = /hooks[\\/](session-context|guard-secrets|guard-delete-outside|guard-protected-push|guard-headless-agents|guard-install-isolation|guard-wsl-disk)\.mjs\b/;

function removeRetiredHooks(agent, home, repoRoot, { dryRun, actions, backupRoot }) {
  const dest = agentHookTargets(home)[agent];
  if (!existsSync(dest)) return;
  const raw = readFileSync(dest, 'utf8');
  if (agent === 'opencode') {
    if (!raw.startsWith('// Managed by Hanster Suite')) return;
    actions.push({ op: 'hooks-remove', dest });
    if (!dryRun) unlinkSync(dest);
    return;
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    return; // Not ours to repair, and linking skills must still work.
  }
  // Other tools may use the same file names, so the path must also belong to a Hanster checkout.
  const isRetired = (hook) => {
    const command = String(hook?.command || '');
    return RETIRED_HOOK_RE.test(command) && (/hanster/i.test(command) || command.includes(join(repoRoot, 'hooks')));
  };
  let removed = false;
  if (agent === 'antigravity') {
    removed = Boolean(config?.['hanster-suite']);
    if (removed) delete config['hanster-suite'];
  } else {
    for (const [event, groups] of Object.entries(config?.hooks || {})) {
      if (!Array.isArray(groups) || !groups.some((group) => group?.hooks?.some?.(isRetired))) continue;
      removed = true;
      const kept = groups
        .map((group) => (group?.hooks?.some?.(isRetired) ? { ...group, hooks: group.hooks.filter((h) => !isRetired(h)) } : group))
        .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0);
      if (kept.length) config.hooks[event] = kept;
      else delete config.hooks[event];
    }
  }
  if (!removed) return;
  const backup = join(backupRoot, agent, `${basename(dest)}.bak`);
  actions.push({ op: 'hooks-remove', dest, backup });
  if (dryRun) return;
  mkdirSync(dirname(backup), { recursive: true });
  copyFileSync(dest, backup);
  writeFileSync(dest, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

export function discoverShippedSkills(repoRoot = REPO_ROOT) {
  const root = join(repoRoot, 'skills');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => !name.startsWith('.') && existsSync(join(root, name, 'SKILL.md')))
    .sort();
}

function pointsInto(linkPath, repoRoot) {
  try {
    if (!lstatSync(linkPath).isSymbolicLink()) return false;
    const raw = readlinkSync(linkPath);
    const resolved = resolve(dirname(linkPath), raw);
    const absRepo = resolve(repoRoot);
    return resolved === absRepo || resolved.startsWith(`${absRepo}/`) || resolved.startsWith(`${absRepo}\\`);
  } catch {
    return false;
  }
}

function createLink(src, dest) {
  const isDir = statSync(src).isDirectory();
  if (process.platform === 'win32') {
    if (isDir) {
      symlinkSync(src, dest, 'junction');
      return 'link';
    }
    try {
      symlinkSync(src, dest, 'file');
      return 'link';
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        copyFileSync(src, dest);
        return 'copy';
      }
      throw err;
    }
  }
  symlinkSync(src, dest);
  return 'link';
}

function ensureSymlink(src, dest, { dryRun, actions, backupRoot, agent }) {
  if (existsSync(dest) || isSymlink(dest)) {
    if (isSymlink(dest)) {
      const current = resolve(dirname(dest), readlinkSync(dest));
      if (current === resolve(src)) {
        actions.push({ op: 'ok', dest, src });
        return;
      }
      actions.push({ op: 'relink', dest, src });
      if (!dryRun) {
        unlinkSync(dest);
        createLink(src, dest);
      }
      return;
    }
    // On Windows without symlink privileges, single-file rules fall back to copy; stay idempotent on reruns.
    if (process.platform === 'win32' && !statSync(src).isDirectory() && !statSync(dest).isDirectory()) {
      if (readFileSync(dest, 'utf8') === readFileSync(src, 'utf8')) {
        actions.push({ op: 'ok', dest, src });
        return;
      }
    }
    // Store backups outside agent skill/rule scan roots so agents never discover .bak copies as duplicate skills.
    const backupDir = join(backupRoot, agent);
    const base = basename(dest);
    const backup = existsSync(join(backupDir, base))
      ? join(backupDir, `${base}.${Date.now()}`)
      : join(backupDir, base);
    actions.push({ op: 'backup-and-link', dest, src, backup });
    if (!dryRun) {
      mkdirSync(backupDir, { recursive: true });
      renameSync(dest, backup);
      createLink(src, dest);
    }
    return;
  }
  actions.push({ op: 'link', dest, src });
  if (!dryRun) {
    mkdirSync(dirname(dest), { recursive: true });
    createLink(src, dest);
  }
}

function isSymlink(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function isCopiedGlobalRule(dest, src, platform) {
  if (platform !== 'win32') return false;
  try {
    const st = lstatSync(dest);
    if (!st.isFile() || st.isSymbolicLink()) return false;
    return existsSync(src) && readFileSync(dest, 'utf8') === readFileSync(src, 'utf8');
  } catch {
    return false;
  }
}

export function runInstall({
  home = homedir(),
  repoRoot = REPO_ROOT,
  agents = ALL_AGENTS,
  dryRun = false,
  uninstall = false,
  withGlobalRule = false,
  platform = process.platform,
} = {}) {
  const actions = [];
  const skills = discoverShippedSkills(repoRoot);
  const dirs = agentSkillDirs(home);
  const ruleTargets = agentGlobalRuleTargets(home);
  const backupRoot = join(home, '.hanster-backups', new Date().toISOString().replace(/[:.]/g, '-'));

  // Prune stale symlinks pointing into this repo's skills/ dir for retired skills (e.g. slice, ask-raihan).
  const skillsSubdir = join(repoRoot, 'skills');
  const shippedSet = new Set(skills);

  for (const agent of agents) {
    const dir = dirs[agent];
    if (!dir) throw new Error(`Unknown agent: ${agent}. Valid: ${ALL_AGENTS.join(', ')}`);
    removeRetiredHooks(agent, home, repoRoot, { dryRun, actions, backupRoot });

    if (uninstall) {
      if (existsSync(dir)) {
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          if (pointsInto(full, repoRoot)) {
            actions.push({ op: 'unlink', dest: full });
            if (!dryRun) unlinkSync(full);
          }
        }
      }
      const ruleSrc = join(repoRoot, 'rules', 'AGENTS.md');
      const ruleDest = ruleTargets[agent];
      if (withGlobalRule && agent === 'claude-code') removeLegacyClaudeRule(home, repoRoot, { dryRun, actions });
      if (withGlobalRule && ruleDest && (pointsInto(ruleDest, repoRoot) || isCopiedGlobalRule(ruleDest, ruleSrc, platform))) {
        actions.push({ op: 'unlink', dest: ruleDest });
        if (!dryRun) unlinkSync(ruleDest);
      }
      continue;
    }

    if (existsSync(dir)) {
      for (const entry of readdirSync(dir)) {
        if (shippedSet.has(entry)) continue;
        const full = join(dir, entry);
        if (pointsInto(full, skillsSubdir)) {
          actions.push({ op: 'prune', dest: full });
          if (!dryRun) unlinkSync(full);
        }
      }
    }

    for (const skill of skills) {
      const src = join(repoRoot, 'skills', skill);
      const dest = join(dir, skill);
      ensureSymlink(src, dest, { dryRun, actions, backupRoot, agent });
    }

    if (withGlobalRule) {
      const ruleSrc = join(repoRoot, 'rules', 'AGENTS.md');
      const ruleDest = ruleTargets[agent];
      if (agent === 'claude-code') removeLegacyClaudeRule(home, repoRoot, { dryRun, actions });
      if (existsSync(ruleSrc) && ruleDest) {
        const existing = findExistingRule(agent, home, ruleSrc, ruleDest);
        if (existing) actions.push({ op: 'ok', dest: existing, src: ruleSrc });
        else ensureSymlink(ruleSrc, ruleDest, { dryRun, actions, backupRoot, agent });
      }
    }
  }

  return { skills, agents, dryRun, uninstall, withGlobalRule, actions };
}

function parseArgs(argv) {
  const opts = {
    home: homedir(),
    agents: ALL_AGENTS,
    dryRun: false,
    uninstall: false,
    withGlobalRule: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--uninstall') opts.uninstall = true;
    else if (a === '--with-global-rule') opts.withGlobalRule = true;
    else if (a === '--home' && argv[i + 1]) opts.home = resolve(argv[++i]);
    else if (a === '--agents' && argv[i + 1]) {
      opts.agents = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node scripts/install.mjs [--agents claude-code,codex,antigravity,opencode] [--with-global-rule] [--dry-run] [--uninstall] [--home <dir>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

function realPath(filePath) {
  try {
    return realpathSync.native(filePath);
  } catch {
    try {
      return realpathSync(filePath);
    } catch {
      return resolve(filePath);
    }
  }
}

const isCli = process.argv[1] && realPath(process.argv[1]) === realPath(import.meta.filename);
if (isCli) {
  const res = runInstall(parseArgs(process.argv.slice(2)));
  const mode = res.uninstall ? 'uninstall' : 'install';
  console.log(
    `hanster ${mode}${res.dryRun ? ' (dry-run)' : ''}: ${res.skills.length} skill(s) [${res.skills.join(', ')}] across ${res.agents.join(', ')}`
  );
  for (const act of res.actions) {
    console.log(
      `  [${act.op}] ${act.dest}${act.src ? ` -> ${act.src}` : ''}${act.backup ? ` (backup: ${act.backup})` : ''}`
    );
  }
}
