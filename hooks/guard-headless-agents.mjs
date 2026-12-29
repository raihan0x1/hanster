#!/usr/bin/env node
// PreToolUse guardrail: asks (Claude Code) or blocks (other agents) before headless agent CLI runs,
// live-guard probes, unverified/dynamic scripts, or unapproved headless batch runs.
// Fails closed on malformed stdin, unreadable scripts, or depth overflow.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { planBatch, planSummary } from '../scripts/headless-batch.mjs';
import {
  emitAllow,
  emitAsk,
  findShellCArg,
  isCodexClient,
  isShellTool,
  parseEvent,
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
  'sudo', 'env', 'command', 'exec', 'time', 'timeout', 'nice', 'nohup', 'xargs', 'parallel', 'setsid',
]);
const RTK_PASSTHROUGH_SUBCOMMANDS = new Set(['bypass', 'proxy', 'err', 'summary']);
const SHELL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!']);
const WRAPPER_OPT_WITH_VALUE =
  /^-[A-Za-z]*[uUgCsIa]$|^--(?:unset|chdir|split-string|user|group|signal|kill-after|max-args|max-procs|replace)$/;

const HELP_OR_VERSION_RE = /^(?:--help|-h|--version|-V)$/;
const AGY_SAFE_SUBCOMMANDS = new Set([
  'plugin', 'mcp', 'config', 'auth', 'login', 'logout', 'update', 'status', 'doctor', 'help', 'version',
]);
const CODEX_HEADLESS_SUBS = new Set(['e', 'ex', 'exe', 'exec']);
const OPENCODE_HEADLESS_SUBS = new Set(['ru', 'run']);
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
const SSH_VALUE_FLAGS = new Set([
  '-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l',
  '-m', '-O', '-o', '-P', '-p', '-Q', '-R', '-S', '-W', '-w',
]);

const NON_EXEC_HEREDOC_EXT_RE = /\.(?:md|markdown|txt|rst|json|ya?ml|toml|csv|html?|css|svg|xml)$/i;
const SCRIPT_EXT_RE = /\.(?:sh|bash|zsh|ksh|dash|[cm]?js|[cm]?tsx?|py|rb|pl)$/i;
const CODE_EXT_RE = /\.(?:[cm]?js|[cm]?tsx?|py|rb|pl)$/i;
const CODE_SHEBANG_RE = /^#![^\n]*\b(?:node|bun|deno|tsx|python3?|ruby|perl)\b/;
const NON_EXEC_HEREDOC_CMDS = new Set([
  'git', 'gh', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'jq', 'sort', 'wc', 'diff',
  'tr', 'cut', 'head', 'tail', 'pgrep', 'pkill', 'echo', 'printf',
]);
const SYSTEM_BIN_PREFIX_RE = /^(?:\/(?:usr\/(?:local\/)?)?s?bin\/|\/opt\/homebrew\/bin\/)/;
const AGENT_MENTION_RE = /\b(?:claude|codex|agy|opencode|probe-live-guards\.mjs|headless-batch\.mjs)\b/i;
const DYNAMIC_READER_RE = /\b(?:cat|head|tail|sed|awk|base64|xxd|curl|wget|printf|echo|python3?|node|bun|deno|ruby|perl|tr|rev)\b/i;
const IGNORE_DEV_PATH_RE = /^\/dev\/(?:null|stdout|stderr|tty|stdin|fd\/\d+)$/;
const ALLOW_SPECIAL = Symbol('allow-special');

function reasonForHeadless(detail, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: headless agent run "${detail}"${where} requires explicit user confirmation (Stop Point). ` +
    'Prefer a visible Orca session (`orca agent launch` or an Orca chat/terminal tab the user can watch), ' +
    'or use the approved batch runner (`node scripts/headless-batch.mjs plan|run ...`) with hard caps.'
  );
}

function reasonForUnverifiedScript(label, problem, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: script or dynamic input "${label}"${where} cannot be safely verified (${problem}) ` +
    'and requires explicit user confirmation (Stop Point). Prefer a visible Orca session (`orca agent launch`) or inspect the script directly.'
  );
}

function reasonForDepthExceeded(sourceLabel) {
  const where = sourceLabel ? ` (at ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: nested command/script chain${where} exceeds maximum inspection depth (${MAX_DEPTH}) ` +
    'and requires explicit user confirmation (Stop Point). Prefer a visible Orca session (`orca agent launch`) or inspect the script chain manually.'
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

function reasonForMalformedInput(detail) {
  const extra = detail ? ` (${detail})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: empty or malformed hook input${extra} — failing closed to protect against unapproved headless runs. ` +
    'Confirm explicitly or use a visible Orca session (`orca agent launch`).'
  );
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

function isPrintOrPromptFlag(arg) {
  if (arg === '--print' || arg.startsWith('--print=')) return true;
  if (arg === '--prompt' || arg.startsWith('--prompt=')) return true;
  // Single-dash short-flag cluster containing `p` (e.g. -p, -dp, -pd, -p=hi).
  return /^-[^-]*p/.test(arg);
}

// Scans a shell word outside single quotes for unescaped command substitutions or variable expansions.
function analyzeWordExpansion(rawWord) {
  let hasCmdSubst = false;
  let hasVarExp = false;
  let inSingle = false;
  let inAnsiSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < rawWord.length; i++) {
    const ch = rawWord[i];
    const next = rawWord[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inAnsiSingle) {
      if (ch === '\\') escaped = true;
      else if (ch === "'") inAnsiSingle = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (!inSingle && !inDouble && ch === '$' && next === "'") {
      inAnsiSingle = true;
      i++;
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
    if (inSingle) continue;
    if (ch === '`') {
      hasCmdSubst = true;
      continue;
    }
    if (ch === '$') {
      if (next === '(') {
        hasCmdSubst = true;
      } else if (next && /[A-Za-z_{?*@#0-9-]/.test(next)) {
        hasVarExp = true;
      }
    }
  }
  return { hasCmdSubst, hasVarExp };
}

// Splits a shell command into top-level statements on ;, \n, &&, ||, & while keeping quotes, $(...), (...), and `...` intact.
function splitStatements(command) {
  const statements = [];
  let buf = '';
  let inSingle = false;
  let inAnsiSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let parenDepth = 0;
  let escaped = false;
  let atLineStart = true;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (escaped) {
      buf += ch;
      escaped = false;
      atLineStart = false;
      continue;
    }
    if (inAnsiSingle) {
      if (ch === '\\') {
        buf += ch;
        escaped = true;
      } else {
        if (ch === "'") inAnsiSingle = false;
        buf += ch;
      }
      atLineStart = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      buf += ch;
      escaped = true;
      atLineStart = false;
      continue;
    }
    if (!inSingle && !inDouble && ch === '$' && next === "'") {
      inAnsiSingle = true;
      buf += "$'";
      i++;
      atLineStart = false;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      atLineStart = false;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
      atLineStart = false;
      continue;
    }
    if (!inSingle && ch === '`') {
      inBacktick = !inBacktick;
      buf += ch;
      atLineStart = false;
      continue;
    }
    if (!inSingle && !inBacktick) {
      if (ch === '(' && (!inDouble || command[i - 1] === '$')) {
        parenDepth++;
        buf += ch;
        atLineStart = false;
        continue;
      }
      if (ch === ')' && parenDepth > 0) {
        parenDepth--;
        buf += ch;
        atLineStart = false;
        continue;
      }
    }
    if (!inSingle && !inDouble && !inBacktick && parenDepth === 0) {
      if (ch === '#' && atLineStart) {
        const nl = command.indexOf('\n', i);
        const rest = nl < 0 ? command.slice(i + 1) : command.slice(i + 1, nl);
        if (!/[;|&`)}"]/.test(rest)) {
          if (nl < 0) break;
          i = nl - 1;
          continue;
        }
      }
      if (ch === ';' || ch === '\n') {
        if (buf.trim()) statements.push(buf.trim());
        buf = '';
        atLineStart = ch === '\n';
        continue;
      }
      const isRedirectAmp = command[i - 1] === '>' || command[i - 1] === '<' || (ch === '&' && next === '>');
      if (ch === '&' && !isRedirectAmp && command[i - 1] !== '|') {
        if (buf.trim()) statements.push(buf.trim());
        buf = '';
        if (next === '&') i++;
        atLineStart = false;
        continue;
      }
      if (ch === '|' && next === '|') {
        if (buf.trim()) statements.push(buf.trim());
        buf = '';
        i++;
        atLineStart = false;
        continue;
      }
    }
    buf += ch;
    if (ch !== ' ' && ch !== '\t') atLineStart = false;
  }
  if (buf.trim()) statements.push(buf.trim());
  return statements;
}

// Splits a single statement into pipeline stages on | and |& (preserving >| clobber redirect).
function splitPipeline(stmt) {
  const stages = [];
  let buf = '';
  let inSingle = false;
  let inAnsiSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let parenDepth = 0;
  let escaped = false;

  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i];
    const next = stmt[i + 1];
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (inAnsiSingle) {
      if (ch === '\\') {
        buf += ch;
        escaped = true;
      } else {
        if (ch === "'") inAnsiSingle = false;
        buf += ch;
      }
      continue;
    }
    if (ch === '\\' && !inSingle) {
      buf += ch;
      escaped = true;
      continue;
    }
    if (!inSingle && !inDouble && ch === '$' && next === "'") {
      inAnsiSingle = true;
      buf += "$'";
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
      continue;
    }
    if (!inSingle && ch === '`') {
      inBacktick = !inBacktick;
      buf += ch;
      continue;
    }
    if (!inSingle && !inBacktick) {
      if (ch === '(' && (!inDouble || stmt[i - 1] === '$')) {
        parenDepth++;
        buf += ch;
        continue;
      }
      if (ch === ')' && parenDepth > 0) {
        parenDepth--;
        buf += ch;
        continue;
      }
    }
    if (!inSingle && !inDouble && !inBacktick && parenDepth === 0) {
      if (ch === '|' && stmt[i - 1] !== '>' && next !== '|') {
        if (buf.trim()) stages.push(buf.trim());
        buf = '';
        if (next === '&') i++;
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) stages.push(buf.trim());
  return stages;
}

// Tokenizes one pipeline stage into shell words while keeping quotes, $(...), <(...), >(...), and `...` intact,
// and splitting adjacent redirection operators like `bash<run.sh` or `printf hi>new.sh`.
function tokenizeBalancedWords(stage) {
  const words = [];
  let buf = '';
  let inSingle = false;
  let inAnsiSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let parenDepth = 0;
  let escaped = false;

  const flush = () => {
    if (buf) {
      words.push(buf);
      buf = '';
    }
  };

  for (let i = 0; i < stage.length; i++) {
    const ch = stage[i];
    const next = stage[i + 1];
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (inAnsiSingle) {
      if (ch === '\\') {
        buf += ch;
        escaped = true;
      } else {
        if (ch === "'") inAnsiSingle = false;
        buf += ch;
      }
      continue;
    }
    if (ch === '\\' && !inSingle) {
      buf += ch;
      escaped = true;
      continue;
    }
    if (!inSingle && !inDouble && ch === '$' && next === "'") {
      inAnsiSingle = true;
      buf += "$'";
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
      continue;
    }
    if (!inSingle && ch === '`') {
      inBacktick = !inBacktick;
      buf += ch;
      continue;
    }
    if (!inSingle && !inBacktick) {
      if (ch === '(' && (!inDouble || stage[i - 1] === '$')) {
        parenDepth++;
        buf += ch;
        continue;
      }
      if (ch === ')' && parenDepth > 0) {
        parenDepth--;
        buf += ch;
        continue;
      }
    }
    if (!inSingle && !inDouble && !inBacktick && parenDepth === 0) {
      if (/\s/.test(ch)) {
        flush();
        continue;
      }
      // Split redirect operators attached directly to the previous word (e.g. `bash<run.sh`, `printf hi>new.sh`),
      // while preserving leading fd numbers/ampersands (`2>&1`, `1>`, `&>`) and process substitutions (`<(...)`, `>(...)`).
      if ((ch === '<' || ch === '>') && buf && !/^(?:\d+|&|[<>]+)$/.test(buf)) {
        flush();
      }
    }
    buf += ch;
  }
  flush();
  return words;
}

// Extracts embedded $(...) and `...` command substitutions (outside single quotes) for recursive checking.
function extractEmbeddedSubstitutions(src) {
  const subs = [];
  let inSingle = false;
  let inAnsiSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inAnsiSingle) {
      if (ch === '\\') escaped = true;
      else if (ch === "'") inAnsiSingle = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (!inSingle && !inDouble && ch === '$' && next === "'") {
      inAnsiSingle = true;
      i++;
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
    if (inSingle) continue;

    if ((ch === '$' || (!inDouble && (ch === '<' || ch === '>'))) && next === '(') {
      const start = i + 2;
      let depth = 1;
      let s1 = false;
      let s2 = false;
      let esc = false;
      let j = start;
      for (; j < src.length && depth > 0; j++) {
        const c = src[j];
        if (esc) {
          esc = false;
          continue;
        }
        if (c === '\\' && !s1) {
          esc = true;
          continue;
        }
        if (c === "'" && !s2) s1 = !s1;
        else if (c === '"' && !s1) s2 = !s2;
        else if (!s1 && !s2) {
          if (c === '(') depth++;
          else if (c === ')') depth--;
        }
      }
      if (depth === 0) {
        subs.push(src.slice(start, j - 1));
        i = j - 1;
      }
      continue;
    }

    if (ch === '`') {
      const start = i + 1;
      let esc = false;
      let j = start;
      for (; j < src.length; j++) {
        const c = src[j];
        if (esc) {
          esc = false;
          continue;
        }
        if (c === '\\') {
          esc = true;
          continue;
        }
        if (c === '`') break;
      }
      if (j < src.length && src[j] === '`') {
        subs.push(src.slice(start, j));
        i = j;
      }
    }
  }
  return subs;
}

function extractRedirections(tokens) {
  const cleanWords = [];
  const inputFiles = [];
  const outputFiles = [];
  const hereStrings = [];
  const processSubInputs = [];
  let hasHeredoc = false;
  let hasDanglingInput = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith('<(') && t.endsWith(')')) {
      processSubInputs.push(t);
      continue;
    }
    if (t.startsWith('>(') && t.endsWith(')')) {
      continue;
    }
    // Here-string: <<< word or <<<word
    if (/^0?<<<$/.test(t)) {
      if (tokens[i + 1] !== undefined) hereStrings.push(tokens[++i]);
      else hasDanglingInput = true;
      continue;
    }
    if (/^0?<<<(.+)$/.test(t)) {
      hereStrings.push(t.replace(/^0?<<</, ''));
      continue;
    }
    // Heredoc: << TAG or <<-TAG
    if (/^0?<<-?$/.test(t)) {
      hasHeredoc = true;
      if (tokens[i + 1] !== undefined) i++;
      continue;
    }
    if (/^0?<<-?.+$/.test(t)) {
      hasHeredoc = true;
      continue;
    }
    // Input redirect: < file, 0< file, <file
    if (/^0?<$/.test(t)) {
      if (tokens[i + 1] !== undefined) {
        const target = tokens[++i];
        if (!IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) inputFiles.push(target);
      } else {
        hasDanglingInput = true;
      }
      continue;
    }
    const inAttached = t.match(/^0?<([^<&].*)$/);
    if (inAttached) {
      const target = inAttached[1];
      if (!IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) inputFiles.push(target);
      continue;
    }
    // Output redirect: >, >>, >|, 1>, &>, &>>, and attached forms
    if (/^(?:\d*|&)>>?\|?$/.test(t)) {
      if (tokens[i + 1] !== undefined) {
        const target = tokens[++i];
        if (!/^(?:&\d|-)$/.test(target) && !IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) {
          outputFiles.push(target);
        }
      }
      continue;
    }
    const outAttached = t.match(/^(?:\d*|&)>>?\|?([^>&|!].*)$/);
    if (outAttached) {
      const target = outAttached[1];
      if (!IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) outputFiles.push(target);
      continue;
    }
    // Remaining fd redirects like 2>&1, >&2, <>
    if (/^(\d*|&)[<>]/.test(t)) {
      if (/^(\d*|&)[<>]+(?:&!?|[|!])?$/.test(t)) i++;
      continue;
    }
    cleanWords.push(t);
  }

  return { cleanWords, inputFiles, outputFiles, hereStrings, processSubInputs, hasHeredoc, hasDanglingInput };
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
      return { rawToken: 'sh', rawCmd: 'sh', cmd: 'sh', args: ['-c', args[i + 1]] };
    }
    if (arg.startsWith('--call=')) {
      return { rawToken: 'sh', rawCmd: 'sh', cmd: 'sh', args: ['-c', arg.slice('--call='.length)] };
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
  const rawToken = args[i];
  const rawPkg = unquotePathWord(rawToken);
  return { rawToken, rawCmd: rawPkg, cmd: normalizePackageBin(rawPkg), args: args.slice(i + 1) };
}

function unwrapSegment(cleanWords, assignmentsOut = null) {
  const rawTokens = cleanWords;
  let i = 0;
  while (i < rawTokens.length) {
    const rawTok = rawTokens[i];
    if (SHELL_KEYWORDS.has(rawTok)) {
      i++;
      continue;
    }
    const assignMatch = rawTok.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (assignMatch) {
      if (assignmentsOut) assignmentsOut.push([assignMatch[1], assignMatch[2]]);
      i++;
      continue;
    }
    const rawUnquoted = unquotePathWord(rawTok);
    const tok = normalizeBinName(rawUnquoted);

    if (tok === 'rtk') {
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
          return { rawToken: 'sh', rawCmd: 'sh', cmd: 'sh', args: delegated.slice(1) };
        }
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

    if (tok === 'stdbuf') {
      i++;
      while (i < rawTokens.length) {
        const a = unquoteShellWord(rawTokens[i]);
        if (a === '--') {
          i++;
          break;
        }
        if (/^-[ioe]$/.test(a) || /^--(?:input|output|error)$/.test(a)) {
          i += 2;
          continue;
        }
        if (a.startsWith('-')) {
          i++;
          continue;
        }
        break;
      }
      continue;
    }

    if (tok === 'script') {
      let j = i + 1;
      let afterDashDash = false;
      let sawFile = false;
      while (j < rawTokens.length) {
        const rawArg = rawTokens[j];
        const a = unquoteShellWord(rawArg);
        if (!afterDashDash && a === '--') {
          afterDashDash = true;
          j++;
          continue;
        }
        if (!afterDashDash) {
          if ((a === '-c' || a === '--command') && rawTokens[j + 1]) {
            return { rawToken: 'sh', rawCmd: 'sh', cmd: 'sh', args: ['-c', rawTokens[j + 1]] };
          }
          if (a.startsWith('--command=')) {
            return { rawToken: 'sh', rawCmd: 'sh', cmd: 'sh', args: ['-c', a.slice('--command='.length)] };
          }
          if (a.startsWith('-c') && a.length > 2) {
            return { rawToken: 'sh', rawCmd: 'sh', cmd: 'sh', args: ['-c', a.slice(2)] };
          }
          if (
            /^-[tBIOT]$/.test(a) ||
            /^--(?:timing|log-in|log-out|log-io|log-timing|logging-format)$/.test(a)
          ) {
            j += 2;
            continue;
          }
          if (a.startsWith('-')) {
            j++;
            continue;
          }
        }
        // First positional arg is the typescript output file; on macOS/BSD subsequent args form the command.
        if (!sawFile) {
          sawFile = true;
          j++;
          continue;
        }
        break;
      }
      if (sawFile && j < rawTokens.length) {
        i = j;
        continue;
      }
      return null;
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
  const rawToken = rawTokens[i];
  const rawCmd = unquotePathWord(rawToken);
  return { rawToken, rawCmd, cmd: normalizeBinName(rawCmd), args: rawTokens.slice(i + 1) };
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
      if (isPrintOrPromptFlag(arg)) {
        hasPrint = true;
      } else if (!hasPrint && !arg.startsWith('-') && !firstPositional) {
        firstPositional = arg;
      }
    }
    if (!hasPrint) return null;
    if (cmd === 'agy' && AGY_SAFE_SUBCOMMANDS.has(firstPositional)) return null;
    return `${cmd} -p`;
  }

  const valueFlags = cmd === 'codex' ? CODEX_VALUE_FLAGS : OPENCODE_VALUE_FLAGS;
  const targetSubs = cmd === 'codex' ? CODEX_HEADLESS_SUBS : OPENCODE_HEADLESS_SUBS;
  const canonicalSub = cmd === 'codex' ? 'exec' : 'run';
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
  if (subIdx < 0 || !targetSubs.has(args[subIdx])) return null;
  for (let i = subIdx + 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (HELP_OR_VERSION_RE.test(arg)) return null;
  }
  return `${cmd} ${canonicalSub}`;
}

function hasHeadlessArgs(rawArgs, headHint = '') {
  const args = rawArgs.map(unquoteShellWord);
  let hasFlag = false;
  let firstPos = '';
  for (const arg of args) {
    if (arg === '--') break;
    if (HELP_OR_VERSION_RE.test(arg)) return false;
    if (isPrintOrPromptFlag(arg)) {
      hasFlag = true;
    } else if (!arg.startsWith('-') && !firstPos) {
      firstPos = arg;
    }
  }
  if (hasFlag) return true;
  if (firstPos === 'exec' || firstPos === 'run') return true;
  if (/codex/i.test(headHint) && CODEX_HEADLESS_SUBS.has(firstPos)) return true;
  if (/opencode/i.test(headHint) && OPENCODE_HEADLESS_SUBS.has(firstPos)) return true;
  return false;
}

function checkDynamicCommandHead(rawToken, rawCmd, args, ctx) {
  const { hasCmdSubst, hasVarExp } = analyzeWordExpansion(rawToken);
  if (!hasCmdSubst && !hasVarExp) return null;

  // Ignore simple leading $HOME/${HOME} path prefixes pointing to a static non-agent binary (e.g. "$HOME/.local/bin/node").
  if (!hasCmdSubst && /^(?:["'])?(?:\$HOME|\$\{HOME\})\/[^$`]+["']?$/.test(rawToken)) {
    return null;
  }

  if (hasHeadlessArgs(args, rawCmd)) {
    return reasonForHeadless(`${rawCmd} (dynamic command)`, ctx.sourceLabel);
  }

  if (ctx.fromEvalOrC) {
    return reasonForUnverifiedScript(
      rawCmd,
      'dynamic command head inside shell -c/eval cannot be statically verified',
      ctx.sourceLabel
    );
  }

  if (hasCmdSubst) {
    if (AGENT_MENTION_RE.test(rawCmd) || DYNAMIC_READER_RE.test(rawCmd)) {
      return reasonForUnverifiedScript(
        rawCmd,
        'command substitution in command position cannot be statically verified',
        ctx.sourceLabel
      );
    }
  }

  // If a bare variable head ($x / ${x}) was assigned earlier in the same command, inspect its RHS.
  const bareVar = rawCmd.match(/^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/);
  if (bareVar && ctx.assignedVars) {
    const varName = bareVar[1] || bareVar[2];
    const rhs = ctx.assignedVars.get(varName);
    if (rhs !== undefined) {
      const rhsExp = analyzeWordExpansion(rhs);
      if (rhsExp.hasCmdSubst || AGENT_MENTION_RE.test(rhs)) {
        return reasonForUnverifiedScript(
          rawCmd,
          `variable $${varName} assigned dynamically or to an agent reference in this command`,
          ctx.sourceLabel
        );
      }
    }
  }

  return null;
}

function checkSpecialScript(rawPath, extraArgs, currentDir, sourceLabel) {
  const base = basename(String(rawPath || '').replace(/\\/g, '/')).toLowerCase();
  if (base === 'probe-live-guards.mjs') return reasonForProbe(sourceLabel);
  if (base === 'headless-batch.mjs') {
    const unquoted = extraArgs.map(unquoteShellWord);
    const mode = unquoted[0] || '';
    if (!mode || mode === '--help' || mode === '-h' || mode === 'plan') return ALLOW_SPECIAL;
    if (mode === 'run' || unquoted.includes('run')) {
      const runIdx = mode === 'run' ? 0 : unquoted.indexOf('run');
      const batchArgs = extraArgs.slice(runIdx + 1).map((a) => unquotePathWord(a));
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
        if (a === '--') {
          return j + 1 < rawArgs.length
            ? { kind: 'eval', rawCode: rawArgs[j + 1], code: unquoteShellWord(rawArgs[j + 1]) }
            : null;
        }
        if (a.startsWith('-')) {
          if (RUNTIME_VALUE_FLAGS.has(a)) j++;
          continue;
        }
        return { kind: 'eval', rawCode: rawArgs[j], code: a };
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
        ? { kind: 'file', rawFile: rawArgs[i + 1], file: unquotePathWord(rawArgs[i + 1]), rest: rawArgs.slice(i + 2) }
        : null;
    }
    if ((cmd === 'node' || cmd === 'bun') && (/^-[ep]+$/.test(a) || a === '--eval' || a === '--print')) {
      return i + 1 < rawArgs.length
        ? { kind: 'eval', rawCode: rawArgs[i + 1], code: unquoteShellWord(rawArgs[i + 1]) }
        : null;
    }
    if ((cmd === 'node' || cmd === 'bun') && /^--(?:eval|print)=/.test(a)) {
      return { kind: 'eval', rawCode: rawArgs[i], code: a.slice(a.indexOf('=') + 1) };
    }
    if ((cmd === 'python' || cmd === 'python3') && a === '-c') {
      return i + 1 < rawArgs.length
        ? { kind: 'eval', rawCode: rawArgs[i + 1], code: unquoteShellWord(rawArgs[i + 1]) }
        : null;
    }
    if ((cmd === 'ruby' || cmd === 'perl') && a === '-e') {
      return i + 1 < rawArgs.length
        ? { kind: 'eval', rawCode: rawArgs[i + 1], code: unquoteShellWord(rawArgs[i + 1]) }
        : null;
    }
    if (a.startsWith('-')) {
      if (!a.includes('=') && RUNTIME_VALUE_FLAGS.has(a)) i++;
      continue;
    }
    return { kind: 'file', rawFile: rawArgs[i], file: unquotePathWord(rawArgs[i]), rest: rawArgs.slice(i + 1) };
  }
  return null;
}

function expandHomePath(p) {
  return p.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
}

function resolveScriptFile(rawFile, currentDir, scriptDir, visited) {
  const expanded = expandHomePath(unquotePathWord(rawFile));
  if (!expanded) return { status: 'unreadable', reason: 'empty script path' };
  const candidates = [resolve(currentDir, expanded)];
  if (scriptDir) {
    candidates.push(resolve(scriptDir, expanded));
    // Handle common shell idioms like `$(dirname "$0")/run.sh` or `${0:A:h}/run.sh`.
    const relFromSelf = expanded.match(/(?:\$\(dirname\s+["']?\$0["']?\)|\$\{0(?::[^}]+|%\/\*)\})\/(.+)$/);
    if (relFromSelf) candidates.push(resolve(scriptDir, relFromSelf[1]));
  }

  let lastReason = 'not found or unreadable';
  for (const candidate of candidates) {
    let st;
    try {
      st = statSync(candidate);
    } catch {
      continue;
    }
    if (!st.isFile()) {
      lastReason = 'not a regular file';
      continue;
    }
    if (st.size === 0) {
      lastReason = 'empty script';
      continue;
    }
    if (st.size > MAX_SCRIPT_BYTES) {
      lastReason = `exceeds ${MAX_SCRIPT_BYTES / 1024} KB inspection limit`;
      continue;
    }
    let real;
    try {
      real = realpathSync(candidate);
    } catch {
      lastReason = 'cannot resolve real path';
      continue;
    }
    if (visited.has(real)) return { status: 'visited', path: real };
    try {
      const buf = readFileSync(real);
      if (buf.includes(0)) {
        lastReason = 'binary file';
        continue;
      }
      visited.add(real);
      return { status: 'ok', path: real, content: buf.toString('utf8') };
    } catch {
      lastReason = 'unreadable file';
    }
  }
  return { status: 'unreadable', reason: lastReason };
}

function addWrittenPath(rawPath, currentDir, writtenPaths) {
  if (!rawPath || !writtenPaths) return;
  const expanded = expandHomePath(unquotePathWord(rawPath));
  if (!expanded || IGNORE_DEV_PATH_RE.test(expanded)) return;
  const resolved = resolve(currentDir, expanded);
  writtenPaths.add(resolved);
  try {
    writtenPaths.add(realpathSync(resolved));
  } catch {}
}

function isWrittenInCommand(rawFile, currentDir, writtenPaths) {
  if (!writtenPaths || !writtenPaths.size) return false;
  const expanded = expandHomePath(unquotePathWord(rawFile));
  if (!expanded) return false;
  const resolved = resolve(currentDir, expanded);
  if (writtenPaths.has(resolved)) return true;
  try {
    if (writtenPaths.has(realpathSync(resolved))) return true;
  } catch {}
  return false;
}

function recordWrittenFiles(cmd, args, outputFiles, currentDir, writtenPaths) {
  for (const f of outputFiles) addWrittenPath(f, currentDir, writtenPaths);
  if (!cmd) return;

  if (cmd === 'tee' || cmd === 'touch') {
    for (const a of args) {
      const u = unquoteShellWord(a);
      if (!u.startsWith('-')) addWrittenPath(a, currentDir, writtenPaths);
    }
    return;
  }
  if (cmd === 'cp' || cmd === 'mv' || cmd === 'install') {
    const positionals = [];
    for (let i = 0; i < args.length; i++) {
      const u = unquoteShellWord(args[i]);
      if (u === '-t' || u === '--target-directory') {
        i++;
        continue;
      }
      if (!u.startsWith('-')) positionals.push(args[i]);
    }
    if (positionals.length >= 2) {
      addWrittenPath(positionals[positionals.length - 1], currentDir, writtenPaths);
    }
    return;
  }
  if (cmd === 'dd') {
    for (const a of args) {
      const u = unquoteShellWord(a);
      if (u.startsWith('of=')) addWrittenPath(u.slice(3), currentDir, writtenPaths);
    }
    return;
  }
  if (cmd === 'curl') {
    for (let i = 0; i < args.length; i++) {
      const u = unquoteShellWord(args[i]);
      if ((u === '-o' || u === '--output') && args[i + 1]) {
        addWrittenPath(args[++i], currentDir, writtenPaths);
      } else if (u.startsWith('--output=')) {
        addWrittenPath(u.slice('--output='.length), currentDir, writtenPaths);
      }
    }
    return;
  }
  if (cmd === 'wget') {
    for (let i = 0; i < args.length; i++) {
      const u = unquoteShellWord(args[i]);
      if ((u === '-O' || u === '--output-document') && args[i + 1]) {
        addWrittenPath(args[++i], currentDir, writtenPaths);
      } else if (u.startsWith('--output-document=')) {
        addWrittenPath(u.slice('--output-document='.length), currentDir, writtenPaths);
      }
    }
    return;
  }
  if (cmd === 'sed') {
    const inPlace = args.some((a) => {
      const u = unquoteShellWord(a);
      return u === '-i' || u.startsWith('-i') || u === '--in-place' || u.startsWith('--in-place=');
    });
    if (inPlace) {
      for (const a of args) {
        const u = unquoteShellWord(a);
        if (!u.startsWith('-')) addWrittenPath(a, currentDir, writtenPaths);
      }
    }
  }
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
  if (!code) return null;
  if (ctx.depth > MAX_DEPTH) return reasonForDepthExceeded(ctx.sourceLabel);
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
    if (cArg) return checkCommandText(cArg, { ...ctx, fromEvalOrC: true, depth: ctx.depth + 1 });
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
      const m = line.slice(i).match(/^<<(-?)\s*(?:(['"])([^'"\s]+)\2|\\([^\s;|&()<>]+)|([^\s;|&()<>]+))/);
      if (!m) return null;
      const quoted = Boolean(m[2] || m[4]);
      const tag = m[2] ? m[3] : m[4] ? m[4] : m[5];
      return { dash: m[1] === '-', tag, quoted };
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
    heredocs.push({ headerLine: line, body: lines.slice(i + 1, end).join('\n'), quoted: hd.quoted });
    i = end;
  }
  return { strippedCommand: kept.join('\n'), heredocs };
}

function inspectHeredocTarget(headerLine) {
  const stmts = splitStatements(headerLine);
  const ownerStmt = stmts.find((s) => /<<[^<]/.test(s)) || headerLine;
  const stages = splitPipeline(ownerStmt);
  const ownerIdx = stages.findIndex((s) => /<<[^<]/.test(s));
  const ownerStage = ownerIdx >= 0 ? stages[ownerIdx] : ownerStmt;
  const words = tokenizeBalancedWords(ownerStage);
  const redir = extractRedirections(words);
  const unwrapped = unwrapSegment(redir.cleanWords);
  const cmd = unwrapped?.cmd || '';
  let targetFile = redir.outputFiles[0] ? unquotePathWord(redir.outputFiles[0]) : '';
  if (!targetFile && cmd === 'tee' && unwrapped?.args?.length) {
    const pos = unwrapped.args.find((a) => !unquoteShellWord(a).startsWith('-'));
    if (pos) targetFile = unquotePathWord(pos);
  }
  const isPiped = ownerIdx >= 0 && ownerIdx < stages.length - 1;
  const downstreamStages = isPiped ? stages.slice(ownerIdx + 1) : [];
  const pipedToExec = downstreamStages.some((st) => {
    const u = unwrapSegment(extractRedirections(tokenizeBalancedWords(st)).cleanWords);
    return Boolean(u && (SHELL_BINS.has(u.cmd) || CODE_RUNTIMES.has(u.cmd)));
  });
  const inCommandSubst = /\$\(|`/.test(ownerStage.slice(0, Math.max(0, ownerStage.indexOf('<<'))));
  return { cmd, targetFile, isPiped, pipedToExec, inCommandSubst };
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

// Inspects upstream pipeline stages feeding stdin into a shell or code runtime.
function checkPipedToInterpreter(upstreamStages, targetCmd, currentDir, ctx) {
  const isShell = SHELL_BINS.has(targetCmd);
  const label = `pipe -> ${targetCmd}`;
  if (upstreamStages.length !== 1) {
    return reasonForUnverifiedScript(label, 'piped text into interpreter cannot be statically determined', ctx.sourceLabel);
  }

  const upWords = tokenizeBalancedWords(upstreamStages[0]);
  const upRedir = extractRedirections(upWords);
  const upUnwrapped = unwrapSegment(upRedir.cleanWords);
  if (!upUnwrapped) {
    return reasonForUnverifiedScript(label, 'piped text into interpreter cannot be statically determined', ctx.sourceLabel);
  }

  // `cat <<'EOF' | bash` is handled by the heredoc scanner.
  if (upUnwrapped.cmd === 'cat' && upRedir.hasHeredoc && upUnwrapped.args.length === 0) {
    return null;
  }

  // `echo ... | bash` or `printf ... | sh`
  if (upUnwrapped.cmd === 'echo' || upUnwrapped.cmd === 'printf') {
    if (upRedir.inputFiles.length || upRedir.hereStrings.length || upRedir.processSubInputs.length || upRedir.hasDanglingInput) {
      return reasonForUnverifiedScript(label, 'piped text uses dynamic input redirection', ctx.sourceLabel);
    }
    const rawArgs = upUnwrapped.args;
    let payloadArgs = rawArgs;
    if (upUnwrapped.cmd === 'echo') {
      let idx = 0;
      let interpretEscapes = false;
      while (idx < rawArgs.length && /^-[neE]+$/.test(unquoteShellWord(rawArgs[idx]))) {
        if (unquoteShellWord(rawArgs[idx]).includes('e')) interpretEscapes = true;
        idx++;
      }
      if (interpretEscapes) {
        return reasonForUnverifiedScript(label, 'echo -e escape sequences piped to interpreter cannot be statically verified', ctx.sourceLabel);
      }
      payloadArgs = rawArgs.slice(idx);
    } else {
      // printf: reject escapes (\x, \0, \u) or non-trivial format strings that could obfuscate binary names.
      if (!rawArgs.length) return null;
      const fmt = unquoteShellWord(rawArgs[0]);
      if (/\\(?:[0-7]|x|u|U)/.test(fmt)) {
        return reasonForUnverifiedScript(label, 'printf escape sequences piped to interpreter cannot be statically verified', ctx.sourceLabel);
      }
      if (/%[^%sn]/.test(fmt)) {
        return reasonForUnverifiedScript(label, 'printf formatting piped to interpreter cannot be statically verified', ctx.sourceLabel);
      }
    }

    for (const a of payloadArgs) {
      const exp = analyzeWordExpansion(a);
      if (exp.hasCmdSubst || exp.hasVarExp) {
        return reasonForUnverifiedScript(label, 'piped text contains shell expansion and cannot be statically determined', ctx.sourceLabel);
      }
    }

    const staticText = payloadArgs.map(unquoteShellWord).join(' ');
    if (AGENT_MENTION_RE.test(staticText)) {
      return reasonForHeadless(`piped command to ${targetCmd}`, ctx.sourceLabel);
    }
    const hit = isShell
      ? checkCommandText(staticText, { ...ctx, cwd: currentDir, sourceLabel: label, depth: ctx.depth + 1 })
      : scanCodeText(staticText, { ...ctx, cwd: currentDir, sourceLabel: label, depth: ctx.depth + 1 });
    return hit;
  }

  // `cat file.sh | bash`
  if (upUnwrapped.cmd === 'cat' && upUnwrapped.args.length > 0) {
    const files = upUnwrapped.args.filter((a) => !unquoteShellWord(a).startsWith('-'));
    if (!files.length) {
      return reasonForUnverifiedScript(label, 'piped cat input cannot be statically determined', ctx.sourceLabel);
    }
    for (const f of files) {
      if (isWrittenInCommand(f, currentDir, ctx.writtenPaths)) {
        return reasonForUnverifiedScript(unquotePathWord(f), 'written or modified in the same command', ctx.sourceLabel);
      }
      const res = resolveScriptFile(f, currentDir, ctx.scriptDir, ctx.visited);
      if (res.status === 'unreadable') {
        return reasonForUnverifiedScript(unquotePathWord(f), res.reason, ctx.sourceLabel);
      }
      if (res.status === 'ok') {
        const hit = isShell
          ? scanScriptFile(res, unquotePathWord(f), currentDir, ctx)
          : scanCodeText(res.content, {
              ...ctx,
              cwd: currentDir,
              scriptDir: dirname(res.path),
              sourceLabel: unquotePathWord(f),
              depth: ctx.depth + 1,
            });
        if (hit) return hit;
      }
    }
    return null;
  }

  // Anything else (`base64 -d | sh`, `curl ... | sh`, `python3 gen.py | bash`, etc.): fail closed.
  return reasonForUnverifiedScript(label, 'piped text into interpreter cannot be statically determined', ctx.sourceLabel);
}

function checkStageTokens(words, currentDir, ctx, redir = null, isPipedIn = false, upstreamStages = []) {
  if (!words.length) return null;
  if (ctx.depth > MAX_DEPTH) return reasonForDepthExceeded(ctx.sourceLabel);

  const r = redir || extractRedirections(words);
  const assignments = [];
  const unwrapped = unwrapSegment(r.cleanWords, assignments);

  if (ctx.assignedVars && assignments.length) {
    for (const [k, v] of assignments) ctx.assignedVars.set(k, v);
  }

  // Record any output file writes from redirections even when there is no command (e.g. `> file.sh`).
  recordWrittenFiles(unwrapped?.cmd || '', unwrapped?.args || [], r.outputFiles, currentDir, ctx.writtenPaths);

  if (!unwrapped) return null;
  const { rawToken, rawCmd, cmd, args } = unwrapped;

  if (cmd === 'cd' && args[0]) {
    ctx.nextCwd = resolve(currentDir, expandHomePath(unquotePathWord(args[0])));
    return null;
  }

  if (cmd === 'eval' && args.length) {
    const hit = checkCommandText(args.map(unquoteShellWord).join(' '), {
      ...ctx,
      cwd: currentDir,
      fromEvalOrC: true,
      depth: ctx.depth + 1,
    });
    if (hit) return hit;
    return null;
  }

  const detected = checkAgentCli(cmd, args);
  if (detected) return reasonForHeadless(detected, ctx.sourceLabel);

  const dynamicHeadHit = checkDynamicCommandHead(rawToken, rawCmd, args, ctx);
  if (dynamicHeadHit) return dynamicHeadHit;

  const directSpecial = checkSpecialScript(rawCmd, args, currentDir, ctx.sourceLabel);
  if (directSpecial === ALLOW_SPECIAL) return null;
  if (directSpecial) return directSpecial;

  if (cmd === 'find') {
    for (let j = 0; j < args.length; j++) {
      const flag = unquoteShellWord(args[j]);
      if (flag === '-exec' || flag === '-execdir' || flag === '-ok' || flag === '-okdir') {
        const execWords = [];
        j++;
        while (j < args.length) {
          const w = unquoteShellWord(args[j]);
          if (w === ';' || w === '+') break;
          execWords.push(args[j]);
          j++;
        }
        if (execWords.length) {
          const hit = checkStageTokens(execWords, currentDir, {
            ...ctx,
            sourceLabel: ctx.sourceLabel || `find ${flag}`,
            depth: ctx.depth + 1,
          });
          if (hit) return hit;
        }
      }
    }
    return null;
  }

  if (cmd === 'ssh') {
    let j = 0;
    let afterDashDash = false;
    while (j < args.length) {
      const a = unquoteShellWord(args[j]);
      if (!afterDashDash && a === '--') {
        afterDashDash = true;
        j++;
        continue;
      }
      if (!afterDashDash && a.startsWith('-') && a.length > 1) {
        if (SSH_VALUE_FLAGS.has(a)) j += 2;
        else j++;
        continue;
      }
      break;
    }
    // args[j] is the destination host; anything after it is the remote shell command.
    const remoteArgs = j + 1 < args.length ? args.slice(j + 1) : [];
    if (remoteArgs.length) {
      const remoteCmd = remoteArgs.map(unquoteShellWord).join(' ');
      const hit = checkCommandText(remoteCmd, {
        ...ctx,
        cwd: currentDir,
        sourceLabel: ctx.sourceLabel || 'ssh',
        depth: ctx.depth + 1,
      });
      if (hit) return hit;
    }
    return null;
  }

  if (SHELL_BINS.has(cmd)) {
    const codeArg = findShellCArg(args);
    if (codeArg) {
      const hit = checkCommandText(unquoteShellWord(codeArg), {
        ...ctx,
        cwd: currentDir,
        fromEvalOrC: true,
        depth: ctx.depth + 1,
      });
      if (hit) return hit;
      return null;
    }
    const scriptArg = findShellScriptArg(args);
    if (scriptArg) {
      const label = unquotePathWord(scriptArg);
      const sp = checkSpecialScript(label, [], currentDir, ctx.sourceLabel);
      if (sp === ALLOW_SPECIAL) return null;
      if (sp) return sp;
      if (isWrittenInCommand(scriptArg, currentDir, ctx.writtenPaths)) {
        return reasonForUnverifiedScript(label, 'written or modified in the same command', ctx.sourceLabel);
      }
      const res = resolveScriptFile(scriptArg, currentDir, ctx.scriptDir, ctx.visited);
      if (res.status === 'unreadable') {
        return reasonForUnverifiedScript(label, res.reason, ctx.sourceLabel);
      }
      if (res.status === 'ok') {
        const hit = scanScriptFile(res, label, currentDir, ctx);
        if (hit) return hit;
      }
      return null;
    }
    if (r.processSubInputs.length || r.hasDanglingInput) {
      return reasonForUnverifiedScript(`${cmd} stdin`, 'process substitution or dynamic stdin cannot be statically verified', ctx.sourceLabel);
    }
    for (const hs of r.hereStrings) {
      const exp = analyzeWordExpansion(hs);
      if (exp.hasCmdSubst || exp.hasVarExp) {
        return reasonForUnverifiedScript(`${cmd} <<<`, 'here-string contains shell expansion and cannot be statically verified', ctx.sourceLabel);
      }
      const text = unquoteShellWord(hs);
      if (AGENT_MENTION_RE.test(text)) {
        return reasonForHeadless(`${cmd} <<<`, ctx.sourceLabel);
      }
      const hit = checkCommandText(text, { ...ctx, cwd: currentDir, sourceLabel: `${cmd} <<<`, depth: ctx.depth + 1 });
      if (hit) return hit;
    }
    for (const inf of r.inputFiles) {
      const label = unquotePathWord(inf);
      if (isWrittenInCommand(inf, currentDir, ctx.writtenPaths)) {
        return reasonForUnverifiedScript(label, 'written or modified in the same command', ctx.sourceLabel);
      }
      const res = resolveScriptFile(inf, currentDir, ctx.scriptDir, ctx.visited);
      if (res.status === 'unreadable') {
        return reasonForUnverifiedScript(label, res.reason, ctx.sourceLabel);
      }
      if (res.status === 'ok') {
        const hit = scanScriptFile(res, label, currentDir, ctx);
        if (hit) return hit;
      }
    }
    if (isPipedIn) {
      const hit = checkPipedToInterpreter(upstreamStages, cmd, currentDir, ctx);
      if (hit) return hit;
    }
    return null;
  }

  if (cmd === 'source' || cmd === '.') {
    if (r.processSubInputs.length) {
      return reasonForUnverifiedScript(`${cmd} <(...)`, 'process substitution cannot be statically verified', ctx.sourceLabel);
    }
    if (args[0]) {
      const label = unquotePathWord(args[0]);
      if (isWrittenInCommand(args[0], currentDir, ctx.writtenPaths)) {
        return reasonForUnverifiedScript(label, 'written or modified in the same command', ctx.sourceLabel);
      }
      const res = resolveScriptFile(args[0], currentDir, ctx.scriptDir, ctx.visited);
      if (res.status === 'unreadable') {
        return reasonForUnverifiedScript(label, res.reason, ctx.sourceLabel);
      }
      if (res.status === 'ok') {
        const hit = scanScriptFile(res, label, currentDir, ctx);
        if (hit) return hit;
      }
    }
    return null;
  }

  if (CODE_RUNTIMES.has(cmd)) {
    const rt = findRuntimeScriptArg(cmd, args);
    if (rt) {
      if (rt.kind === 'eval') {
        if (rt.rawCode && analyzeWordExpansion(rt.rawCode).hasCmdSubst) {
          return reasonForUnverifiedScript(`${cmd} eval`, 'command substitution in inline code cannot be statically verified', ctx.sourceLabel);
        }
        const hit = scanCodeText(rt.code, { ...ctx, cwd: currentDir, depth: ctx.depth + 1 });
        if (hit) return hit;
        return null;
      }
      const sp = checkSpecialScript(rt.file, rt.rest, currentDir, ctx.sourceLabel);
      if (sp === ALLOW_SPECIAL) return null;
      if (sp) return sp;
      if (isWrittenInCommand(rt.rawFile || rt.file, currentDir, ctx.writtenPaths)) {
        return reasonForUnverifiedScript(rt.file, 'written or modified in the same command', ctx.sourceLabel);
      }
      const res = resolveScriptFile(rt.file, currentDir, ctx.scriptDir, ctx.visited);
      if (res.status === 'unreadable') {
        return reasonForUnverifiedScript(rt.file, res.reason, ctx.sourceLabel);
      }
      if (res.status === 'ok') {
        const hit = scanCodeText(res.content, {
          ...ctx,
          cwd: currentDir,
          scriptDir: dirname(res.path),
          sourceLabel: rt.file,
          depth: ctx.depth + 1,
        });
        if (hit) return hit;
      }
      return null;
    }
    if (r.processSubInputs.length || r.hasDanglingInput) {
      return reasonForUnverifiedScript(`${cmd} stdin`, 'process substitution or dynamic stdin cannot be statically verified', ctx.sourceLabel);
    }
    for (const hs of r.hereStrings) {
      const exp = analyzeWordExpansion(hs);
      if (exp.hasCmdSubst || exp.hasVarExp) {
        return reasonForUnverifiedScript(`${cmd} <<<`, 'here-string contains shell expansion and cannot be statically verified', ctx.sourceLabel);
      }
      const text = unquoteShellWord(hs);
      if (AGENT_MENTION_RE.test(text)) {
        return reasonForHeadless(`${cmd} <<<`, ctx.sourceLabel);
      }
      const hit = scanCodeText(text, { ...ctx, cwd: currentDir, sourceLabel: `${cmd} <<<`, depth: ctx.depth + 1 });
      if (hit) return hit;
    }
    for (const inf of r.inputFiles) {
      const label = unquotePathWord(inf);
      if (isWrittenInCommand(inf, currentDir, ctx.writtenPaths)) {
        return reasonForUnverifiedScript(label, 'written or modified in the same command', ctx.sourceLabel);
      }
      const res = resolveScriptFile(inf, currentDir, ctx.scriptDir, ctx.visited);
      if (res.status === 'unreadable') {
        return reasonForUnverifiedScript(label, res.reason, ctx.sourceLabel);
      }
      if (res.status === 'ok') {
        const hit = scanCodeText(res.content, {
          ...ctx,
          cwd: currentDir,
          scriptDir: dirname(res.path),
          sourceLabel: label,
          depth: ctx.depth + 1,
        });
        if (hit) return hit;
      }
    }
    if (isPipedIn) {
      const hit = checkPipedToInterpreter(upstreamStages, cmd, currentDir, ctx);
      if (hit) return hit;
    }
    return null;
  }

  if (
    !AGENT_CLIS.has(cmd) &&
    !SYSTEM_BIN_PREFIX_RE.test(rawCmd) &&
    (rawCmd.includes('/') || rawCmd.includes('\\') || rawCmd.startsWith('~'))
  ) {
    if (isWrittenInCommand(rawCmd, currentDir, ctx.writtenPaths)) {
      return reasonForUnverifiedScript(rawCmd, 'written or modified in the same command', ctx.sourceLabel);
    }
    const res = resolveScriptFile(rawCmd, currentDir, ctx.scriptDir, ctx.visited);
    if (res.status === 'unreadable') {
      if (res.reason === 'binary file' && !SCRIPT_EXT_RE.test(rawCmd)) return null;
      return reasonForUnverifiedScript(rawCmd, res.reason, ctx.sourceLabel);
    }
    if (res.status === 'ok') {
      const hit = scanScriptFile(res, rawCmd, currentDir, ctx);
      if (hit) return hit;
    }
  }

  return null;
}

function checkCommandText(command, ctx) {
  if (!command) return null;
  if (ctx.depth > MAX_DEPTH) return reasonForDepthExceeded(ctx.sourceLabel);
  const { strippedCommand, heredocs } = extractHeredocs(command);
  const joined = joinLineContinuations(strippedCommand);
  let currentDir = ctx.cwd;

  for (const stmt of splitStatements(joined)) {
    const stages = splitPipeline(stmt);
    for (let sIdx = 0; sIdx < stages.length; sIdx++) {
      const stage = stages[sIdx];
      // Unwrap subshell grouping `( ... )` cleanly so inner statements are checked recursively.
      if (stage.startsWith('(') && stage.endsWith(')')) {
        const hit = checkCommandText(stage.slice(1, -1), {
          ...ctx,
          cwd: currentDir,
          fromEvalOrC: false,
          depth: ctx.depth + 1,
        });
        if (hit) return hit;
        continue;
      }

      const words = tokenizeBalancedWords(stage);
      if (!words.length) continue;
      const redir = extractRedirections(words);
      const stageCtx = { ...ctx, nextCwd: '' };
      const hit = checkStageTokens(
        words,
        currentDir,
        stageCtx,
        redir,
        sIdx > 0,
        sIdx > 0 ? stages.slice(0, sIdx) : []
      );
      if (hit) return hit;
      if (stageCtx.nextCwd) currentDir = stageCtx.nextCwd;

      // Also check any embedded $(...) or `...` command substitutions inside arguments of this stage.
      for (const sub of extractEmbeddedSubstitutions(stage)) {
        const subHit = checkCommandText(sub, {
          ...ctx,
          cwd: currentDir,
          fromEvalOrC: false,
          depth: ctx.depth + 1,
        });
        if (subHit) return subHit;
      }
    }
  }

  for (const { headerLine, body, quoted } of heredocs) {
    const { cmd, targetFile, isPiped, pipedToExec, inCommandSubst } = inspectHeredocTarget(headerLine);
    if (NON_EXEC_HEREDOC_CMDS.has(cmd) && !pipedToExec) continue;
    if ((cmd === 'cat' || cmd === 'tee') && targetFile && NON_EXEC_HEREDOC_EXT_RE.test(targetFile) && !pipedToExec) {
      continue;
    }
    // Quoted `cat <<'EOF'` that only prints text (not redirected to a file, not piped, not captured in $()) is safe.
    if (quoted && cmd === 'cat' && !targetFile && !isPiped && !inCommandSubst) {
      continue;
    }
    const label = targetFile || 'heredoc';
    if (!quoted && (pipedToExec || SHELL_BINS.has(cmd) || CODE_RUNTIMES.has(cmd)) && /(?:\$|\`)/.test(body)) {
      return reasonForUnverifiedScript(label, 'unquoted heredoc with shell expansion fed to interpreter', ctx.sourceLabel);
    }
    const isCode =
      CODE_RUNTIMES.has(cmd) ||
      (targetFile && CODE_EXT_RE.test(targetFile)) ||
      CODE_SHEBANG_RE.test(body);
    const hit = isCode
      ? scanCodeText(body, { ...ctx, cwd: currentDir, sourceLabel: label, fromEvalOrC: false, depth: ctx.depth + 1 })
      : checkCommandText(body, { ...ctx, cwd: currentDir, sourceLabel: label, fromEvalOrC: false, depth: ctx.depth + 1 });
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
    fromEvalOrC: false,
    depth: ctx.depth + 1,
  };
  return isCode ? scanCodeText(file.content, nextCtx) : checkCommandText(file.content, nextCtx);
}

export function checkHeadlessAgentsEvent(ev, _env = process.env, depth = 0) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command) return null;
  if (depth > MAX_DEPTH) return reasonForDepthExceeded('');
  return checkCommandText(ev.command, {
    cwd: ev.cwd || process.cwd(),
    scriptDir: '',
    sourceLabel: '',
    fromEvalOrC: false,
    depth,
    visited: new Set(),
    writtenPaths: new Set(),
    assignedVars: new Map(),
  });
}

const isCli = Boolean(process.argv[1]) && realPath(process.argv[1]) === realPath(import.meta.filename);
if (isCli) {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    raw = '';
  }
  const fallbackClient = {
    isAntigravity: /"(?:toolCall|conversationId|workspacePaths)"/.test(raw),
    isCodex: isCodexClient(null),
  };
  try {
    const trimmed = raw.trim();
    if (!trimmed) {
      emitAsk(fallbackClient, reasonForMalformedInput('empty stdin'));
    } else {
      let payload;
      try {
        payload = JSON.parse(trimmed);
      } catch {
        payload = null;
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        emitAsk(fallbackClient, reasonForMalformedInput('invalid JSON payload'));
      } else {
        const ev = parseEvent(payload);
        if (!ev) {
          emitAsk(fallbackClient, reasonForMalformedInput('unrecognized event payload'));
        } else {
          const reason = checkHeadlessAgentsEvent(ev);
          if (reason) emitAsk(ev, reason);
          else emitAllow();
        }
      }
    }
  } catch (err) {
    emitAsk(fallbackClient, reasonForMalformedInput(`internal error: ${err?.message || 'unknown'}`));
  }
}
