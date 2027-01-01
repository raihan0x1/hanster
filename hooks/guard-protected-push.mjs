#!/usr/bin/env node
// PreToolUse guardrail: asks (Claude Code) or blocks (other agents) before force-pushes, direct pushes to main/master,
// and GitHub-side writes through gh (PR merges, main/master ref changes, repo deletion).
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import {
  emitAllow,
  emitAsk,
  findShellCArg,
  isShellTool,
  parseEvent,
  parseGitInvocation,
  readHookPayload,
  resolveIndirectCommands,
  splitShellSegments,
  tokenizeShellWords,
  unquotePathWord,
  unquoteShellWord,
  unwrapCommandTokens,
} from './lib.mjs';

const PROTECTED_BRANCHES = new Set(['main', 'master']);
const BRANCH_OPT_WITH_VALUE = new Set(['-U', '--unified', '--conflict', '--pathspec-from-file']);

function currentBranch(cwd) {
  try {
    return execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000,
    }).trim();
  } catch {
    return '';
  }
}

// The owner opts a repo in with `git config hanster.allowMainPush true`. Local only, so repos where main deploys stay guarded.
function allowsMainPush(cwd, env) {
  if (env.HANSTER_ALLOW_MAIN_PUSH === '1') return true;
  try {
    return execFileSync('git', ['config', '--local', '--type=bool', '--get', 'hanster.allowMainPush'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000,
    }).trim() === 'true';
  } catch {
    return false;
  }
}

const GH_API_VALUE_FLAGS = new Set([
  '-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '--input',
  '-q', '--jq', '-t', '--template', '-p', '--preview', '--cache', '--hostname',
]);
const GH_API_BODY_FLAG_RE = /^(?:-[fF]|--(?:raw-)?field|--input)/;
const GH_REPO_DELETE_REASON =
  'Blocked by Hanster guard-protected-push: deleting a GitHub repository requires explicit user confirmation (Stop Point).';

function parseGhApi(words) {
  let method = '';
  let endpoint = '';
  let hasBody = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (GH_API_BODY_FLAG_RE.test(word)) hasBody = true;
    if (word === '-X' || word === '--method') method = words[i + 1] || '';
    else if (word.startsWith('--method=')) method = word.slice('--method='.length);
    else if (/^-X./.test(word)) method = word.slice(2).replace(/^=/, '');
    if (GH_API_VALUE_FLAGS.has(word)) i++;
    else if (!word.startsWith('-') && !endpoint) endpoint = word;
  }
  return {
    method: (method || (hasBody ? 'POST' : 'GET')).toUpperCase(),
    path: endpoint.replace(/^https:\/\/api\.github\.com/, '').replace(/^\/|[?#].*$/g, ''),
  };
}

// `gh` writes to main on GitHub's side, so no `git push` ever reaches this guard.
function checkGh(tokens, cwd, env) {
  const words = [];
  let namesRepo = false;
  for (let i = 1; i < tokens.length; i++) {
    const word = unquotePathWord(tokens[i]);
    if (/^(?:-R|--repo)/.test(word)) {
      namesRepo = true;
      if (word === '-R' || word === '--repo') i++;
    } else words.push(word);
  }
  if (words.includes('--help') || words.includes('-h')) return null;

  const [group, action] = words.filter((word) => !word.startsWith('-'));
  let what = '';
  if (group === 'pr' && action === 'merge' && !words.includes('--disable-auto')) {
    what = '"gh pr merge"';
    if (words.some((word) => /^https?:/.test(word))) namesRepo = true;
  } else if (group === 'repo' && action === 'delete') {
    return GH_REPO_DELETE_REASON;
  } else if (group === 'api') {
    const { method, path } = parseGhApi(words.slice(words.indexOf('api') + 1));
    const [, owner, repo, rest = ''] = path.match(/^repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/) || [];
    if (owner && !rest && method === 'DELETE') return GH_REPO_DELETE_REASON;
    const mergeBase = words.find((word) => /^base=/.test(word))?.slice('base='.length);
    const ref = rest.match(/^git\/refs\/heads\/(.+)$/)?.[1];
    if (
      (method === 'PUT' && /^pulls\/[^/]+\/merge$/.test(rest)) ||
      (method === 'POST' && rest === 'merges' && (!mergeBase || PROTECTED_BRANCHES.has(mergeBase))) ||
      ((method === 'PATCH' || method === 'DELETE') && PROTECTED_BRANCHES.has(ref)) ||
      (path === 'graphql' && words.some((word) => /\b(?:mergePullRequest|mergeBranch)\b/.test(word)))
    ) {
      what = '"gh api" write to a protected branch';
      // Only the placeholders are certain to mean the repo whose opt-in is read below.
      namesRepo ||= !(/^(?:\{owner\}|:owner)$/.test(owner) && /^(?:\{repo\}|:repo)$/.test(repo));
    }
  }
  if (!what || env.HANSTER_ALLOW_MAIN_PUSH === '1' || (!namesRepo && allowsMainPush(cwd, env))) return null;
  return `Blocked by Hanster guard-protected-push: ${what} requires explicit user confirmation (Stop Point).`;
}

function resolveBranchSwitchTarget(subcommand, rest) {
  if (subcommand === 'checkout' && rest.includes('--')) return null;
  const createRe = subcommand === 'switch' ? /^-[a-zA-Z]*?[cC](.*)$/ : /^-[a-zA-Z]*?[bB](.*)$/;
  let afterDash = false;
  const positionals = [];
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (!afterDash) {
      if (t === '--') {
        afterDash = true;
        continue;
      }
      if (t === '-d' || t === '--detach') return null;
      if (/^--(?:orphan|create|force-create)=/.test(t)) return t.slice(t.indexOf('=') + 1);
      if (/^--(?:orphan|create|force-create)$/.test(t)) return rest[i + 1] || '';
      if (BRANCH_OPT_WITH_VALUE.has(t)) {
        i++;
        continue;
      }
      if (!t.startsWith('--')) {
        const cm = t.match(createRe);
        if (cm) return cm[1] || rest[i + 1] || '';
      }
      if (t.startsWith('-')) continue;
    }
    positionals.push(t);
  }
  if (positionals.length !== 1) return null;
  const target = positionals[0];
  if (subcommand === 'switch') return target === '-' ? null : target;
  // Non-creating `git checkout` can restore files (`.`, `README.md`, `HEAD`), so never clobber `main` with non-protected targets.
  return PROTECTED_BRANCHES.has(target) ? target : null;
}

export function checkProtectedPushEvent(ev, env = process.env, depth = 0) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command || depth > 2) return null;
  let currentDir = ev.cwd || process.cwd();
  let switchedTo = '';

  for (const seg of splitShellSegments(ev.command)) {
    const tokens = unwrapCommandTokens(tokenizeShellWords(seg));
    if (!tokens.length) continue;

    if (/^(sh|bash|zsh)$/.test(tokens[0])) {
      const codeArg = findShellCArg(tokens.slice(1));
      if (codeArg) {
        const nested = checkProtectedPushEvent({ ...ev, command: unquoteShellWord(codeArg), cwd: currentDir }, env, depth + 1);
        if (nested) return nested;
        continue;
      }
    }
    if (tokens[0] === 'cd' && tokens[1]) {
      currentDir = resolve(currentDir, unquotePathWord(tokens[1]).replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir()));
      switchedTo = '';
      continue;
    }
    if (tokens[0] === 'gh') {
      const reason = checkGh(tokens, currentDir, env);
      if (reason) return reason;
      continue;
    }
    const git = parseGitInvocation(tokens, currentDir);
    if (!git) continue;

    const { gitCwd, subcommand, rest } = git;
    if (subcommand === 'checkout' || subcommand === 'switch') {
      // The hook runs before the whole chain, so `git switch -q main && git push` has not moved HEAD yet.
      const target = resolveBranchSwitchTarget(subcommand, rest);
      if (target !== null) switchedTo = target;
      continue;
    }
    if (subcommand !== 'push') continue;
    const pushedBranch = () => switchedTo || currentBranch(gitCwd);

    if (rest.some((t) => t === '--dry-run' || t === '-n')) continue;

    const hasForce = rest.some(
      (t) =>
        /^-[a-z]*f[a-z]*$/.test(t) ||
        t === '--force' ||
        t === '--mirror' ||
        t === '--force-with-lease' ||
        t.startsWith('--force-with-lease=') ||
        t.startsWith('+')
    );
    if (hasForce && env.HANSTER_ALLOW_FORCE_PUSH !== '1') {
      return 'Blocked by Hanster guard-protected-push: force-push requires explicit user confirmation (Stop Point).';
    }

    if (rest.some((t) => t === '--all' || t === '--branches') && !allowsMainPush(gitCwd, env)) {
      return 'Blocked by Hanster guard-protected-push: pushing every branch includes main/master and requires explicit user confirmation (Stop Point).';
    }

    const positionals = rest.filter((t, i) => !t.startsWith('-') && !/^(-o|--push-option|--receive-pack|--exec)$/.test(rest[i - 1]));
    const refspecs = positionals.slice(1);
    if (!refspecs.length) {
      const branch = pushedBranch();
      if (PROTECTED_BRANCHES.has(branch) && !allowsMainPush(gitCwd, env)) {
        return `Blocked by Hanster guard-protected-push: bare "git push" on "${branch}" requires explicit user confirmation (Stop Point).`;
      }
    }
    for (const ref of refspecs) {
      const target = ref.includes(':') ? ref.split(':').pop() : ref;
      const named = target.replace(/^\+/, '').replace(/^refs\/heads\//, '');
      const clean = named === 'HEAD' || named === '@' ? pushedBranch() : named;
      if (PROTECTED_BRANCHES.has(clean) && !allowsMainPush(gitCwd, env)) {
        return `Blocked by Hanster guard-protected-push: direct push to "${clean}" requires explicit user confirmation (Stop Point).`;
      }
    }
  }
  if (depth > 0) return null;
  const resolved = resolveIndirectCommands(ev.command, ev.cwd || process.cwd());
  return resolved ? checkProtectedPushEvent({ ...ev, command: resolved }, env, 1) : null;
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isCli) {
  try {
    const ev = parseEvent(readHookPayload());
    const reason = checkProtectedPushEvent(ev);
    if (reason) emitAsk(ev, reason);
    else emitAllow();
  } catch {
    emitAllow();
  }
}
