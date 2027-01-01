#!/usr/bin/env node
// PreToolUse guardrail: hard-blocks root/home/workspace deletes; asks (Claude Code) or blocks (other agents) for deletes outside the workspace.
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, normalize, parse, relative, resolve } from 'node:path';
import {
  emitAllow,
  emitAsk,
  emitDeny,
  findShellCArg,
  isShellTool,
  mapHeredocBodies,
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

const HOME = resolve(homedir());
const TMP_ROOTS = [...new Set([resolve('/tmp'), resolve('/private/tmp'), resolve(tmpdir()), realTmpDir()])];
const KNOWN_DELETE_ENV_RE = /^(?:\$HOME(?:\/|$)|\$\{HOME\}|\$TMPDIR(?:\/|$)|\$\{TMPDIR\})/;
const TMPDIR_ASSIGN_RE = /(?:^|[\s;|&(])(?:export\s+)?TMPDIR=/;

// macOS reports the temp folder as /var/... while tools print /private/var/...
function realTmpDir() {
  try {
    return realpathSync(tmpdir());
  } catch {
    return resolve(tmpdir());
  }
}

// Script source, notes, and git messages are not shell commands, even when a line in them starts with `rm`.
function dropHeredocText(command) {
  return mapHeredocBodies(command, (body, hd) => (hd.kind === 'unknown' ? body : ''));
}

function isRootPath(absPath) {
  return absPath === '/' || absPath === parse(absPath).root;
}

function isInside(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function rawEnvTmpDir(env) {
  return typeof env?.TMPDIR === 'string' && env.TMPDIR.trim() ? env.TMPDIR.trim() : '';
}

function isSafeTmpRoot(absPath, workspace) {
  return Boolean(absPath) && !isRootPath(absPath) && absPath !== HOME && absPath !== workspace;
}

// `raw` must already be unquoted once (never double-unquote).
function isExplicitTempSubpath(raw, absPath, env, workspace, tmpdirOverridden = false) {
  if (raw.startsWith('$TMPDIR/') || raw.startsWith('${TMPDIR}')) {
    if (tmpdirOverridden) return false;
    const rawTmp = rawEnvTmpDir(env);
    if (!rawTmp) return false;
    const resolvedTmp = resolve(rawTmp);
    return isSafeTmpRoot(resolvedTmp, workspace) && isInside(resolvedTmp, absPath);
  }
  // `cd /tmp/build && rm -rf out` is a temp delete, but from a workspace that is itself in temp, `cd .. && rm -rf x` is not.
  const climbs = /^[$~]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw);
  if (!isAbsolute(raw) && (climbs || TMP_ROOTS.some((tmp) => isInside(tmp, workspace)))) return false;
  const rawTmp = tmpdirOverridden ? '' : rawEnvTmpDir(env);
  const resolvedTmp = rawTmp ? resolve(rawTmp) : '';
  const roots = isSafeTmpRoot(resolvedTmp, workspace) ? [...new Set([...TMP_ROOTS, resolvedTmp])] : TMP_ROOTS;
  return roots.some((tmp) => isInside(tmp, absPath));
}

// `target` must already be unquoted once (never double-unquote, or Windows backslashes and literal quotes break).
function expandTarget(target, baseDir, env, tmpdirOverridden = false) {
  if (!target) return null;
  let token = target;
  if (token === '~' || token === '$HOME' || token === '${HOME}') return HOME;
  if (token.startsWith('~/')) token = resolve(HOME, token.slice(2));
  else if (token.startsWith('$HOME/')) token = resolve(HOME, token.slice(6));
  else if (token.startsWith('${HOME}')) token = `${HOME}${token.slice(7)}`;
  else if (token === '$TMPDIR' || token === '${TMPDIR}') {
    const rawTmp = tmpdirOverridden ? '' : rawEnvTmpDir(env);
    return rawTmp ? resolve(rawTmp) : null;
  } else if (token.startsWith('$TMPDIR/') || token.startsWith('${TMPDIR}')) {
    // When TMPDIR is unset (normal on Linux/Docker), POSIX shell expands `$TMPDIR/etc` to `/etc` and `$TMPDIR/` to `/`.
    const rest = token.startsWith('$TMPDIR/') ? token.slice(7) : token.slice(9);
    const rawTmp = tmpdirOverridden ? '' : rawEnvTmpDir(env);
    token = rawTmp ? `${rawTmp}${rest}` : rest;
  }
  if (!token) return null;
  return normalize(isAbsolute(token) ? token : resolve(baseDir, token));
}

export function checkDeleteOutsideEvent(ev, env = process.env, depth = 0, parentTmpdirOverridden = false) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command || depth > 2) return null;
  const command = dropHeredocText(ev.command);
  const workspace = resolve(ev.cwd || process.cwd());
  let currentDir = workspace;
  const tmpdirOverridden = parentTmpdirOverridden || TMPDIR_ASSIGN_RE.test(command);

  for (const seg of splitShellSegments(command)) {
    const tokens = unwrapCommandTokens(tokenizeShellWords(seg));
    if (!tokens.length) continue;

    if (/^(sh|bash|zsh)$/.test(tokens[0])) {
      const codeArg = findShellCArg(tokens.slice(1));
      if (codeArg) {
        const nested = checkDeleteOutsideEvent(
          { ...ev, command: unquoteShellWord(codeArg), cwd: currentDir },
          env,
          depth + 1,
          tmpdirOverridden
        );
        if (nested) return nested;
        continue;
      }
    }

    // Track `cd <dir>` inside chained commands so subsequent relative deletes resolve accurately.
    if (tokens[0] === 'cd' && tokens[1]) {
      const next = expandTarget(unquotePathWord(tokens[1]), currentDir, env, tmpdirOverridden);
      if (next) currentDir = next;
      continue;
    }

    if (tokens[0] === 'rm') {
      const targets = [];
      let afterDash = false;
      for (const rawTok of tokens.slice(1)) {
        const tok = unquotePathWord(rawTok);
        if (!afterDash && tok === '--') {
          afterDash = true;
          continue;
        }
        if (!afterDash && tok.startsWith('-')) continue;
        targets.push(tok);
      }
      for (const raw of targets) {
        if (/^\$|\$\{/.test(raw) && !KNOWN_DELETE_ENV_RE.test(raw)) continue;
        if (tmpdirOverridden && (raw === '$TMPDIR' || raw === '${TMPDIR}')) {
          return {
            action: 'ask',
            reason: `Confirm delete of reassigned "${raw}" (cannot verify target stays inside "${workspace}").`,
          };
        }
        const abs = expandTarget(raw, currentDir, env, tmpdirOverridden);
        if (!abs) continue;
        if (isRootPath(abs) || abs === HOME || abs === workspace) {
          return {
            action: 'deny',
            reason: `Blocked by Hanster guard-delete-outside: refusing to delete root/home/workspace path "${raw}".`,
          };
        }
        if (!isInside(workspace, abs) && !isExplicitTempSubpath(raw, abs, env, workspace, tmpdirOverridden)) {
          return {
            action: 'ask',
            reason: `Confirm delete outside workspace: "${raw}" resolves to "${abs}" (outside "${workspace}").`,
          };
        }
      }
    }

    if (tokens[0] === 'find' && tokens.some((t) => unquotePathWord(t) === '-delete')) {
      const paths = [];
      for (const rawTok of tokens.slice(1)) {
        const tok = unquotePathWord(rawTok);
        if (!paths.length && /^-[HLPEXdsx]+$/.test(tok)) continue;
        // `\\(` is a find operator, but Windows would resolve it as a path at the drive root.
        if (/^(-|\\?[(!])/.test(tok)) break;
        paths.push(tok);
      }
      const checkList = paths.length ? paths : ['.'];
      for (const raw of checkList) {
        if (/^\$|\$\{/.test(raw) && !KNOWN_DELETE_ENV_RE.test(raw)) continue;
        if (tmpdirOverridden && (raw === '$TMPDIR' || raw === '${TMPDIR}')) {
          return {
            action: 'ask',
            reason: `Confirm "find ... -delete" on reassigned "${raw}" (cannot verify target stays inside "${workspace}").`,
          };
        }
        const abs = expandTarget(raw, currentDir, env, tmpdirOverridden);
        if (!abs) continue;
        if (isRootPath(abs) || abs === HOME) {
          return {
            action: 'deny',
            reason: `Blocked by Hanster guard-delete-outside: refusing "find ... -delete" on root/home path "${abs}".`,
          };
        }
        if (!isInside(workspace, abs) && abs !== workspace && !isExplicitTempSubpath(raw, abs, env, workspace, tmpdirOverridden)) {
          return {
            action: 'ask',
            reason: `Confirm "find ... -delete" outside workspace: targets "${abs}" (outside "${workspace}").`,
          };
        }
      }
    }

    const git = parseGitInvocation(tokens, currentDir, (dir, base) => expandTarget(dir, base, env, tmpdirOverridden));
    if (git && git.subcommand === 'clean' && git.rest.some((t) => /^-[a-zA-Z]*f[a-zA-Z]*$|^--force$/.test(t))) {
      const cleanDir = git.workTree || git.gitCwd;
      if (isRootPath(cleanDir) || cleanDir === HOME) {
        return {
          action: 'deny',
          reason: `Blocked by Hanster guard-delete-outside: refusing "git clean" on root/home path "${cleanDir}".`,
        };
      }
      if (cleanDir !== workspace && !isInside(workspace, cleanDir)) {
        return {
          action: 'ask',
          reason: `Confirm "git clean" outside workspace: targets "${cleanDir}" (outside "${workspace}").`,
        };
      }
    }

    // Catch inline script deletion calls (Python shutil.rmtree/os.remove/unlink, Node/Bun/Deno fs.rmSync/rmdirSync/unlinkSync/removeSync).
    if (/^(python|python3|node|bun|deno|ruby|perl)$/.test(tokens[0])) {
      const callRe = /\b(?:rmtree|removeSync|remove|unlink|rmSync|rmdirSync|unlinkSync|rm)\s*\(\s*(['"])([^'"]+)\1/g;
      for (const m of seg.matchAll(callRe)) {
        const raw = m[2];
        const abs = expandTarget(raw, currentDir, env, tmpdirOverridden);
        if (!abs) continue;
        if (isRootPath(abs) || abs === HOME || abs === workspace) {
          return {
            action: 'deny',
            reason: `Blocked by Hanster guard-delete-outside: inline script refuses to delete root/home/workspace path "${raw}".`,
          };
        }
        if (!isInside(workspace, abs) && !isExplicitTempSubpath(raw, abs, env, workspace, tmpdirOverridden)) {
          return {
            action: 'ask',
            reason: `Confirm inline script delete outside workspace: targets "${abs}" (outside "${workspace}").`,
          };
        }
      }
    }
  }
  if (depth > 0) return null;
  const resolved = resolveIndirectCommands(command, workspace);
  return resolved ? checkDeleteOutsideEvent({ ...ev, command: resolved }, env, 1, tmpdirOverridden) : null;
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isCli) {
  try {
    const ev = parseEvent(readHookPayload());
    const verdict = checkDeleteOutsideEvent(ev);
    if (!verdict) emitAllow();
    else if (verdict.action === 'deny') emitDeny(ev.isAntigravity, verdict.reason);
    else emitAsk(ev, verdict.reason);
  } catch {
    emitAllow();
  }
}
