#!/usr/bin/env node
// PreToolUse guardrail: asks (Claude Code) or blocks (other agents) before headless agent CLI runs,
// live-guard probes, or unapproved headless batch runs. Points to visible Orca sessions or scripts/headless-batch.mjs.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { planBatch, planSummary } from '../scripts/headless-batch.mjs';
import {
  emitAllow,
  emitAsk,
  findShellCArg,
  isShellTool,
  parseEvent,
  readHookPayload,
  splitShellSegments,
  tokenizeShellWords,
  unquotePathWord,
  unquoteShellWord,
  unwrapCommandTokens,
} from './lib.mjs';

const MAX_SCRIPT_BYTES = 256 * 1024;
const MAX_DEPTH = 3;

const AGENT_CLIS = new Set(['claude', 'codex', 'agy', 'opencode']);
const SHELL_BINS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const CODE_RUNTIMES = new Set(['node', 'bun', 'deno', 'tsx', 'python', 'python3', 'ruby', 'perl']);
const NPX_BINS = new Set(['npx', 'bunx', 'pnpx']);
const TRANSPARENT_WRAPPERS = new Set([
  'sudo', 'env', 'command', 'exec', 'time', 'timeout', 'nice', 'nohup', 'xargs', 'parallel',
]);
const RTK_PASSTHROUGH_SUBCOMMANDS = new Set(['bypass', 'proxy', 'err', 'summary']);
const SHELL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!']);
const WRAPPER_OPT_WITH_VALUE =
  /^-[A-Za-z]*[uUgCsIa]$|^--(?:unset|chdir|split-string|user|group|signal|kill-after|max-args|max-procs|replace)$/;

const HELP_OR_VERSION_RE = /^(?:--help|-h|--version|-V)$/;
const AGY_SAFE_SUBCOMMANDS = new Set([
  'plugin', 'mcp', 'config', 'auth', 'login', 'logout', 'update', 'status', 'doctor', 'help', 'version',
]);
const CODEX_VALUE_FLAGS = new Set([
  '-c', '--config', '-m', '--model', '-p', '--profile', '-C', '--cd', '-s', '--sandbox',
  '-a', '--ask-for-approval', '--add-dir', '--local-provider', '-i', '--image', '--output-schema', '--color',
]);
const OPENCODE_VALUE_FLAGS = new Set([
  '-m', '--model', '-c', '--config', '-d', '--dir', '--cwd', '--port', '--hostname', '--log-level',
]);
const RUNTIME_VALUE_FLAGS = new Set([
  '-r', '--require', '--preload', '--import', '--conditions', '--input-type', '--loader', '--experimental-loader',
  '-C', '--cwd', '--config', '--env-file', '--env-file-if-exists', '--ext', '-m', '-W', '-X', '-I',
  '-c', '--cert', '--import-map', '--lock', '--tsconfig',
]);
const NPX_VALUE_FLAGS = new Set(['-p', '--package', '--node-arg', '--cache', '--userconfig', '--prefix']);
const SHELL_LONG_OPT_WITH_VALUE = new Set(['--rcfile', '--init-file']);

const NON_EXEC_HEREDOC_EXT_RE = /\.(?:md|markdown|txt|rst|json|ya?ml|toml|csv|html?|css|svg|xml)$/i;
const CODE_EXT_RE = /\.(?:[cm]?js|[cm]?tsx?|py|rb|pl)$/i;
const CODE_SHEBANG_RE = /^#![^\n]*\b(?:node|bun|deno|tsx|python3?|ruby|perl)\b/;
const NON_EXEC_HEREDOC_CMDS = new Set([
  'git', 'gh', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'jq', 'sort', 'wc', 'diff',
  'tr', 'cut', 'head', 'tail', 'pgrep', 'pkill', 'echo', 'printf',
]);
const SYSTEM_BIN_PREFIX_RE = /^(?:\/(?:usr\/)?s?bin\/|\/opt\/homebrew\/bin\/)/;
const ALLOW_SPECIAL = Symbol('allow-special');

function reasonForHeadless(detail, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: headless agent run "${detail}"${where} requires explicit user confirmation (Stop Point). ` +
    'Prefer a visible Orca session (`orca agent launch` or an Orca chat/terminal tab the user can watch), ' +
    'or use the approved batch runner (`node scripts/headless-batch.mjs plan|run ...`) with hard caps.'
  );
}

function reasonForProbe(sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: running tests/probe-live-guards.mjs${where} launches real logged-in agent CLIs ` +
    'and requires explicit user confirmation (Stop Point). Use a visible Orca session (`orca agent launch`) or run it manually with ' +
    '`--live` and `HANSTER_LIVE_PROBE_APPROVED=1`.'
  );
}

function reasonForBatchRun(plan, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: headless batch run${where} (${planSummary(plan)}) requires explicit user confirmation (Stop Point). ` +
    'Prefer a visible Orca session (`orca agent launch` or an Orca chat/terminal tab the user can watch) if interactivity works.'
  );
}

function reasonForInvalidBatchRun(err, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: headless batch run${where} has an invalid or unreadable plan (${err.message}) ` +
    'and requires explicit user confirmation (Stop Point). Verify caps with `node scripts/headless-batch.mjs plan ...` ' +
    'or use a visible Orca session (`orca agent launch`).'
  );
}

function normalizeBinName(raw) {
  return String(raw || '')
    .replace(/^\\+/, '')
    .replace(/^.*[/\\]/, '')
    .replace(/\.(?:exe|cmd|bat)$/i, '')
    .toLowerCase();
}

function normalizePackageBin(raw) {
  const clean = String(raw || '').trim();
  const atIdx = clean.lastIndexOf('@');
  const withoutVer = atIdx > 0 ? clean.slice(0, atIdx) : clean;
  const lower = withoutVer.toLowerCase();
  if (lower === '@anthropic-ai/claude-code' || lower === 'claude-code' || lower === 'claude') return 'claude';
  if (lower === '@openai/codex' || lower === 'codex') return 'codex';
  if (lower === 'agy' || lower === 'antigravity') return 'agy';
  if (lower === 'opencode' || lower === 'opencode-ai') return 'opencode';
  return normalizeBinName(withoutVer);
}

function dropRedirects(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (/^(\d*|&)[<>]/.test(tokens[i])) {
      if (/^(\d*|&)[<>]+(?:&!?|[|!])?$/.test(tokens[i])) i++;
      continue;
    }
    out.push(tokens[i]);
  }
  return out;
}

function unwrapPackageRunner(args) {
  let i = 0;
  while (i < args.length) {
    const arg = unquoteShellWord(args[i]);
    if (arg === '--') {
      i++;
      break;
    }
    if ((arg === '-c' || arg === '--call') && args[i + 1]) {
      return { rawCmd: 'sh', cmd: 'sh', args: ['-c', args[i + 1]] };
    }
    if (arg.startsWith('--call=')) {
      return { rawCmd: 'sh', cmd: 'sh', args: ['-c', arg.slice('--call='.length)] };
    }
    if (NPX_VALUE_FLAGS.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith('-')) {
      i++;
      continue;
    }
    break;
  }
  if (i >= args.length) return null;
  const rawPkg = unquotePathWord(args[i]);
  return { rawCmd: rawPkg, cmd: normalizePackageBin(rawPkg), args: args.slice(i + 1) };
}

function unwrapSegment(quotedTokens) {
  const rawTokens = dropRedirects(quotedTokens);
  let i = 0;
  while (i < rawTokens.length) {
    const rawUnquoted = unquotePathWord(rawTokens[i]);
    const tok = normalizeBinName(rawUnquoted);
    if (SHELL_KEYWORDS.has(rawTokens[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[i])) {
      i++;
      continue;
    }
    if (tok === 'rtk') {
      // Delegate `rtk run -c ...` to lib.mjs so its flag parsing stays in one place.
      const subIdx = (() => {
        let j = i + 1;
        while (j < rawTokens.length && unquoteShellWord(rawTokens[j]).startsWith('-')) j++;
        return j;
      })();
      const sub = subIdx < rawTokens.length ? normalizeBinName(unquotePathWord(rawTokens[subIdx])) : '';
      if (sub === 'run') {
        const delegated = unwrapCommandTokens(rawTokens.slice(i));
        if (!delegated.length) return null;
        if (delegated[0] === 'sh' && delegated[1] === '-c') {
          return { rawCmd: 'sh', cmd: 'sh', args: delegated.slice(1) };
        }
        // Skip `rtk run [flags]` while preserving the raw path of the wrapped command.
        let j = subIdx + 1;
        while (j < rawTokens.length) {
          const a = unquoteShellWord(rawTokens[j]);
          if (a === '--') {
            j++;
            break;
          }
          if (a === '--shell') {
            j += 2;
            continue;
          }
          if (a.startsWith('-')) {
            j++;
            continue;
          }
          break;
        }
        i = j;
        continue;
      }
      i = RTK_PASSTHROUGH_SUBCOMMANDS.has(sub) ? subIdx + 1 : subIdx;
      continue;
    }
    if (TRANSPARENT_WRAPPERS.has(tok)) {
      i++;
      while (i < rawTokens.length) {
        const a = unquoteShellWord(rawTokens[i]);
        if (a === '--') {
          i++;
          break;
        }
        if (/^(-|\d+(\.\d+)?[smhd]?$)/.test(a)) {
          i += WRAPPER_OPT_WITH_VALUE.test(a) ? 2 : 1;
          continue;
        }
        break;
      }
      continue;
    }
    if (NPX_BINS.has(tok)) {
      return unwrapPackageRunner(rawTokens.slice(i + 1));
    }
    if ((tok === 'pnpm' || tok === 'yarn') && rawTokens[i + 1] && unquoteShellWord(rawTokens[i + 1]) === 'dlx') {
      return unwrapPackageRunner(rawTokens.slice(i + 2));
    }
    if (tok === 'npm' && rawTokens[i + 1] && unquoteShellWord(rawTokens[i + 1]) === 'exec') {
      return unwrapPackageRunner(rawTokens.slice(i + 2));
    }
    break;
  }
  if (i >= rawTokens.length) return null;
  const rawCmd = unquotePathWord(rawTokens[i]);
  return { rawCmd, cmd: normalizeBinName(rawCmd), args: rawTokens.slice(i + 1) };
}

function checkAgentCli(cmd, rawArgs) {
  if (!AGENT_CLIS.has(cmd)) return null;
  const args = rawArgs.map(unquoteShellWord);

  if (cmd === 'claude' || cmd === 'agy') {
    let hasPrint = false;
    let firstPositional = '';
    for (const arg of args) {
      if (arg === '--') break;
      if (HELP_OR_VERSION_RE.test(arg)) return null;
      if (arg === '-p' || arg === '--print' || arg.startsWith('--print=')) {
        hasPrint = true;
      } else if (!arg.startsWith('-') && !firstPositional) {
        firstPositional = arg;
      }
    }
    if (!hasPrint) return null;
    if (cmd === 'agy' && AGY_SAFE_SUBCOMMANDS.has(firstPositional)) return null;
    return `${cmd} -p`;
  }

  const valueFlags = cmd === 'codex' ? CODEX_VALUE_FLAGS : OPENCODE_VALUE_FLAGS;
  const targetSub = cmd === 'codex' ? 'exec' : 'run';
  let subIdx = -1;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (HELP_OR_VERSION_RE.test(arg)) return null;
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && valueFlags.has(arg)) i++;
      continue;
    }
    subIdx = i;
    break;
  }
  if (subIdx < 0 || args[subIdx] !== targetSub) return null;
  for (let i = subIdx + 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (HELP_OR_VERSION_RE.test(arg)) return null;
  }
  return `${cmd} ${targetSub}`;
}

function checkSpecialScript(rawPath, extraArgs, currentDir, sourceLabel) {
  const base = basename(String(rawPath || '').replace(/\\/g, '/')).toLowerCase();
  if (base === 'probe-live-guards.mjs') return reasonForProbe(sourceLabel);
  if (base === 'headless-batch.mjs') {
    const mode = extraArgs[0] ? unquoteShellWord(extraArgs[0]) : '';
    if (!mode || mode === '--help' || mode === '-h' || mode === 'plan') return ALLOW_SPECIAL;
    if (mode === 'run') {
      const batchArgs = extraArgs.slice(1).map((a) => unquotePathWord(a));
      try {
        const plan = planBatch(batchArgs, currentDir);
        return reasonForBatchRun(plan, sourceLabel);
      } catch (err) {
        return reasonForInvalidBatchRun(err, sourceLabel);
      }
    }
    return ALLOW_SPECIAL;
  }
  return null;
}

function findShellScriptArg(rawArgs) {
  for (let i = 0; i < rawArgs.length; i++) {
    const a = unquoteShellWord(rawArgs[i]);
    if (a === '--' || a === '-') {
      return i + 1 < rawArgs.length ? rawArgs[i + 1] : null;
    }
    if (!a.startsWith('-') && !a.startsWith('+')) return rawArgs[i];
    if (a.startsWith('--')) {
      if (SHELL_LONG_OPT_WITH_VALUE.has(a)) i++;
      continue;
    }
    const flags = a.slice(1);
    if (a.startsWith('-') && flags.includes('s')) return null;
    if (/[oO]/.test(flags)) i++;
  }
  return null;
}

function findRuntimeScriptArg(cmd, rawArgs) {
  let i = 0;
  if (cmd === 'deno') {
    const sub = rawArgs[0] ? unquoteShellWord(rawArgs[0]) : '';
    if (sub === 'eval') {
      for (let j = 1; j < rawArgs.length; j++) {
        const a = unquoteShellWord(rawArgs[j]);
        if (a === '--') return j + 1 < rawArgs.length ? { kind: 'eval', code: unquoteShellWord(rawArgs[j + 1]) } : null;
        if (a.startsWith('-')) {
          if (RUNTIME_VALUE_FLAGS.has(a)) j++;
          continue;
        }
        return { kind: 'eval', code: a };
      }
      return null;
    }
    if (sub !== 'run') return null;
    i = 1;
  }

  for (; i < rawArgs.length; i++) {
    const a = unquoteShellWord(rawArgs[i]);
    if (a === '--') {
      return i + 1 < rawArgs.length
        ? { kind: 'file', file: unquotePathWord(rawArgs[i + 1]), rest: rawArgs.slice(i + 2) }
        : null;
    }
    if ((cmd === 'node' || cmd === 'bun') && (/^-[ep]+$/.test(a) || a === '--eval' || a === '--print')) {
      return i + 1 < rawArgs.length ? { kind: 'eval', code: unquoteShellWord(rawArgs[i + 1]) } : null;
    }
    if ((cmd === 'node' || cmd === 'bun') && /^--(?:eval|print)=/.test(a)) {
      return { kind: 'eval', code: a.slice(a.indexOf('=') + 1) };
    }
    if ((cmd === 'python' || cmd === 'python3') && a === '-c') {
      return i + 1 < rawArgs.length ? { kind: 'eval', code: unquoteShellWord(rawArgs[i + 1]) } : null;
    }
    if ((cmd === 'ruby' || cmd === 'perl') && a === '-e') {
      return i + 1 < rawArgs.length ? { kind: 'eval', code: unquoteShellWord(rawArgs[i + 1]) } : null;
    }
    if (a.startsWith('-')) {
      if (!a.includes('=') && RUNTIME_VALUE_FLAGS.has(a)) i++;
      continue;
    }
    return { kind: 'file', file: unquotePathWord(rawArgs[i]), rest: rawArgs.slice(i + 1) };
  }
  return null;
}

function expandHomePath(p) {
  return p.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
}

function resolveScriptFile(rawFile, currentDir, scriptDir, visited) {
  const expanded = expandHomePath(unquotePathWord(rawFile));
  if (!expanded) return null;
  const candidates = [resolve(currentDir, expanded)];
  if (scriptDir) {
    candidates.push(resolve(scriptDir, expanded));
    // Handle common shell idioms like `$(dirname "$0")/run.sh` or `${0:A:h}/run.sh`.
    const relFromSelf = expanded.match(/(?:\$\(dirname\s+["']?\$0["']?\)|\$\{0(?::[^}]+|%\/\*)\})\/(.+)$/);
    if (relFromSelf) candidates.push(resolve(scriptDir, relFromSelf[1]));
  }
  for (const candidate of candidates) {
    let real;
    try {
      const st = statSync(candidate);
      if (!st.isFile() || st.size === 0 || st.size > MAX_SCRIPT_BYTES) continue;
      real = realpathSync(candidate);
    } catch {
      continue;
    }
    if (visited.has(real)) return null;
    try {
      const buf = readFileSync(real);
      if (buf.includes(0)) continue;
      visited.add(real);
      return { path: real, content: buf.toString('utf8') };
    } catch {
      continue;
    }
  }
  return null;
}

// Extracts top-level (non-string, non-comment) spawn/exec call argument lists from JS/TS/Python/Ruby/Perl code.
const SPAWN_CALL_NAMES = new Set([
  'spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync',
  'Command', 'Popen', 'run', 'call', 'check_call', 'check_output', 'system', 'popen',
]);

function extractCodeCalls(code) {
  const calls = [];
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inSingle || inDouble || inTemplate) {
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (inSingle && ch === "'") inSingle = false;
      else if (inDouble && ch === '"') inDouble = false;
      else if (inTemplate && ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      const nl = code.indexOf('\n', i);
      if (nl < 0) break;
      i = nl;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (ch === '#') {
      const nl = code.indexOf('\n', i);
      if (nl < 0) break;
      i = nl;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_$]/.test(code[j])) j++;
      const ident = code.slice(i, j);
      if (SPAWN_CALL_NAMES.has(ident)) {
        let k = j;
        while (k < code.length && /\s/.test(code[k])) k++;
        if (code[k] === '(') {
          let depth = 1;
          let m = k + 1;
          let s1 = false;
          let s2 = false;
          let s3 = false;
          let esc = false;
          const limit = Math.min(code.length, k + 2000);
          for (; m < limit && depth > 0; m++) {
            const c = code[m];
            if (esc) {
              esc = false;
              continue;
            }
            if (s1 || s2 || s3) {
              if (c === '\\') {
                esc = true;
                continue;
              }
              if (s1 && c === "'") s1 = false;
              else if (s2 && c === '"') s2 = false;
              else if (s3 && c === '`') s3 = false;
              continue;
            }
            if (c === "'") s1 = true;
            else if (c === '"') s2 = true;
            else if (c === '`') s3 = true;
            else if (c === '(') depth++;
            else if (c === ')') depth--;
          }
          if (depth === 0) {
            calls.push({ name: ident, body: code.slice(k + 1, m - 1) });
          }
        }
      }
      i = j - 1;
    }
  }
  return calls;
}

function extractStringLiterals(src) {
  const out = [];
  for (const m of src.matchAll(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`/g)) {
    out.push(m[1] ?? m[2] ?? m[3] ?? '');
  }
  return out;
}

function scanCodeText(code, ctx) {
  if (!code || ctx.depth > MAX_DEPTH) return null;
  for (const { name, body } of extractCodeCalls(code)) {
    if (/\bprobe-live-guards\.mjs\b/.test(body)) {
      return reasonForProbe(ctx.sourceLabel);
    }
    if (name === 'exec' || name === 'execSync' || name === 'system' || name === 'popen') {
      const firstStr = body.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
      const cmdStr = firstStr ? (firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '') : '';
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...ctx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
      continue;
    }
    const arrayArg = body.match(/^\s*\[([^\]]*)\]/);
    if (arrayArg) {
      const parts = extractStringLiterals(arrayArg[1]);
      if (parts.length) {
        const hit = checkCodeArgv(parts[0], parts.slice(1), ctx);
        if (hit) return hit;
      }
      continue;
    }
    const binAndArray = body.match(/^\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)\s*,\s*\[([^\]]*)\]/);
    if (binAndArray) {
      const bin = binAndArray[1] ?? binAndArray[2] ?? binAndArray[3] ?? '';
      const argList = extractStringLiterals(binAndArray[4]);
      const hit = checkCodeArgv(bin, argList, ctx);
      if (hit) return hit;
      continue;
    }
    const firstStr = body.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
    if (firstStr && (name === 'run' || name === 'Popen' || name === 'call' || name === 'check_call' || name === 'check_output')) {
      const cmdStr = firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '';
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...ctx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
    }
  }
  return null;
}

function checkCodeArgv(rawBin, rawArgs, ctx) {
  const unwrapped = unwrapSegment([rawBin, ...rawArgs]);
  if (!unwrapped) return null;
  const cmd = normalizePackageBin(unwrapped.rawCmd);
  const args = unwrapped.args;
  const detected = checkAgentCli(cmd, args);
  if (detected) return reasonForHeadless(detected, ctx.sourceLabel);
  const directSpecial = checkSpecialScript(unwrapped.rawCmd, args, ctx.cwd, ctx.sourceLabel);
  if (directSpecial && directSpecial !== ALLOW_SPECIAL) return directSpecial;
  if (CODE_RUNTIMES.has(cmd)) {
    const rt = findRuntimeScriptArg(cmd, args);
    if (rt?.kind === 'file') {
      const sp = checkSpecialScript(rt.file, rt.rest, ctx.cwd, ctx.sourceLabel);
      if (sp && sp !== ALLOW_SPECIAL) return sp;
    }
  }
  if (SHELL_BINS.has(cmd)) {
    const cArg = findShellCArg(args);
    if (cArg) return checkCommandText(cArg, { ...ctx, depth: ctx.depth + 1 });
  }
  return null;
}

function findLineHeredoc(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '#' && (i === 0 || /[\s;|&()<>`]/.test(line[i - 1]))) break;
    if (ch === '<' && next === '<' && line[i + 2] !== '<' && line[i - 1] !== '<') {
      const m = line.slice(i).match(/^<<(-?)\s*(?:(['"])([^'"\s]+)\2|([^\s;|&()<>]+))/);
      if (!m) return null;
      return { dash: m[1] === '-', tag: m[2] ? m[3] : m[4] };
    }
  }
  return null;
}

function extractHeredocs(command) {
  const lines = command.split(/\r?\n/);
  const kept = [];
  const heredocs = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hd = findLineHeredoc(line);
    if (!hd) {
      kept.push(line);
      continue;
    }
    const end = lines.findIndex(
      (candidate, idx) => idx > i && (hd.dash ? candidate.replace(/^\t+/, '') === hd.tag : candidate === hd.tag)
    );
    if (end < 0) {
      kept.push(line);
      continue;
    }
    kept.push(line);
    heredocs.push({ headerLine: line, body: lines.slice(i + 1, end).join('\n') });
    i = end;
  }
  return { strippedCommand: kept.join('\n'), heredocs };
}

function inspectHeredocTarget(headerLine) {
  const ownerSeg = splitShellSegments(headerLine).find((s) => /<<[^<]/.test(s)) || headerLine;
  const words = tokenizeShellWords(ownerSeg);
  const unwrapped = unwrapSegment(words);
  const cmd = unwrapped?.cmd || '';
  let targetFile = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^>>?$/.test(w) && words[i + 1]) {
      targetFile = unquotePathWord(words[i + 1]);
      break;
    }
    if (/^>>?[^>&]/.test(w)) {
      targetFile = unquotePathWord(w.replace(/^>>?/, ''));
      break;
    }
  }
  if (!targetFile && cmd === 'tee' && unwrapped?.args?.length) {
    const pos = unwrapped.args.find((a) => !unquoteShellWord(a).startsWith('-'));
    if (pos) targetFile = unquotePathWord(pos);
  }
  const pipedToExec = /\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|node|bun|deno|python3?|ruby|perl)\b/.test(headerLine);
  return { cmd, targetFile, pipedToExec };
}

function joinLineContinuations(command) {
  let out = '';
  let inSingle = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "'" && (i === 0 || command[i - 1] !== '\\')) {
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (!inSingle && ch === '\\') {
      if (command[i + 1] === '\n') {
        i += 1;
        out += ' ';
        continue;
      }
      if (command[i + 1] === '\r' && command[i + 2] === '\n') {
        i += 2;
        out += ' ';
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function checkCommandText(command, ctx) {
  if (!command || ctx.depth > MAX_DEPTH) return null;
  const { strippedCommand, heredocs } = extractHeredocs(command);
  const joined = joinLineContinuations(strippedCommand);
  let currentDir = ctx.cwd;

  for (const seg of splitShellSegments(joined)) {
    const words = tokenizeShellWords(seg);
    if (!words.length) continue;
    const unwrapped = unwrapSegment(words);
    if (!unwrapped) continue;
    const { rawCmd, cmd, args } = unwrapped;

    if (cmd === 'cd' && args[0]) {
      currentDir = resolve(currentDir, expandHomePath(unquotePathWord(args[0])));
      continue;
    }

    if (cmd === 'eval' && args.length) {
      const hit = checkCommandText(args.map(unquoteShellWord).join(' '), {
        ...ctx,
        cwd: currentDir,
        depth: ctx.depth + 1,
      });
      if (hit) return hit;
      continue;
    }

    const detected = checkAgentCli(cmd, args);
    if (detected) return reasonForHeadless(detected, ctx.sourceLabel);

    const directSpecial = checkSpecialScript(rawCmd, args, currentDir, ctx.sourceLabel);
    if (directSpecial === ALLOW_SPECIAL) continue;
    if (directSpecial) return directSpecial;

    if (SHELL_BINS.has(cmd)) {
      const codeArg = findShellCArg(args);
      if (codeArg) {
        const hit = checkCommandText(unquoteShellWord(codeArg), {
          ...ctx,
          cwd: currentDir,
          depth: ctx.depth + 1,
        });
        if (hit) return hit;
        continue;
      }
      const scriptArg = findShellScriptArg(args);
      if (scriptArg) {
        const sp = checkSpecialScript(unquotePathWord(scriptArg), [], currentDir, ctx.sourceLabel);
        if (sp === ALLOW_SPECIAL) continue;
        if (sp) return sp;
        const file = resolveScriptFile(scriptArg, currentDir, ctx.scriptDir, ctx.visited);
        if (file) {
          const hit = scanScriptFile(file, unquotePathWord(scriptArg), currentDir, ctx);
          if (hit) return hit;
        }
      }
      continue;
    }

    if ((cmd === 'source' || cmd === '.') && args[0]) {
      const file = resolveScriptFile(args[0], currentDir, ctx.scriptDir, ctx.visited);
      if (file) {
        const hit = scanScriptFile(file, unquotePathWord(args[0]), currentDir, ctx);
        if (hit) return hit;
      }
      continue;
    }

    if (CODE_RUNTIMES.has(cmd)) {
      const rt = findRuntimeScriptArg(cmd, args);
      if (!rt) continue;
      if (rt.kind === 'eval') {
        const hit = scanCodeText(rt.code, { ...ctx, cwd: currentDir, depth: ctx.depth + 1 });
        if (hit) return hit;
        continue;
      }
      const sp = checkSpecialScript(rt.file, rt.rest, currentDir, ctx.sourceLabel);
      if (sp === ALLOW_SPECIAL) continue;
      if (sp) return sp;
      const file = resolveScriptFile(rt.file, currentDir, ctx.scriptDir, ctx.visited);
      if (file) {
        const hit = scanCodeText(file.content, {
          ...ctx,
          cwd: currentDir,
          scriptDir: dirname(file.path),
          sourceLabel: rt.file,
          depth: ctx.depth + 1,
        });
        if (hit) return hit;
      }
      continue;
    }

    if (
      !AGENT_CLIS.has(cmd) &&
      !SYSTEM_BIN_PREFIX_RE.test(rawCmd) &&
      (rawCmd.includes('/') || rawCmd.includes('\\') || rawCmd.startsWith('~'))
    ) {
      const file = resolveScriptFile(rawCmd, currentDir, ctx.scriptDir, ctx.visited);
      if (file) {
        const hit = scanScriptFile(file, rawCmd, currentDir, ctx);
        if (hit) return hit;
      }
    }
  }

  for (const { headerLine, body } of heredocs) {
    const { cmd, targetFile, pipedToExec } = inspectHeredocTarget(headerLine);
    if (NON_EXEC_HEREDOC_CMDS.has(cmd) && !pipedToExec) continue;
    if ((cmd === 'cat' || cmd === 'tee') && targetFile && NON_EXEC_HEREDOC_EXT_RE.test(targetFile) && !pipedToExec) {
      continue;
    }
    const label = targetFile || 'heredoc';
    const isCode =
      CODE_RUNTIMES.has(cmd) ||
      (targetFile && CODE_EXT_RE.test(targetFile)) ||
      CODE_SHEBANG_RE.test(body);
    const hit = isCode
      ? scanCodeText(body, { ...ctx, cwd: currentDir, sourceLabel: label, depth: ctx.depth + 1 })
      : checkCommandText(body, { ...ctx, cwd: currentDir, sourceLabel: label, depth: ctx.depth + 1 });
    if (hit) return hit;
  }

  return null;
}

function scanScriptFile(file, label, currentDir, ctx) {
  const isCode = CODE_SHEBANG_RE.test(file.content) || CODE_EXT_RE.test(file.path);
  const nextCtx = {
    ...ctx,
    cwd: currentDir,
    scriptDir: dirname(file.path),
    sourceLabel: label,
    depth: ctx.depth + 1,
  };
  return isCode ? scanCodeText(file.content, nextCtx) : checkCommandText(file.content, nextCtx);
}

export function checkHeadlessAgentsEvent(ev, _env = process.env, depth = 0) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command || depth > MAX_DEPTH) return null;
  return checkCommandText(ev.command, {
    cwd: ev.cwd || process.cwd(),
    scriptDir: '',
    sourceLabel: '',
    depth,
    visited: new Set(),
  });
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isCli) {
  try {
    const ev = parseEvent(readHookPayload());
    const reason = checkHeadlessAgentsEvent(ev);
    if (reason) emitAsk(ev, reason);
    else emitAllow();
  } catch {
    emitAllow();
  }
}
