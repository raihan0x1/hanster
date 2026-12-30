// Generic recursive shell command & script analyzer shared across guard hooks.
// Unwraps POSIX/Windows shells (sh/bash/zsh/dash/ksh/fish, cmd/cmd.exe, pwsh/powershell including iex and Start-Process),
// transparent launchers, package runners, heredocs, pipelines, inline runtimes, and local scripts with explicit fail-closed status.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { findShellCArg, unquotePathWord, unquoteShellWord, unwrapCommandTokens } from './legacy-tokenizer.mjs';

const DEFAULT_MAX_DEPTH = 3;
const DEFAULT_MAX_SCRIPT_BYTES = 256 * 1024;

const ANALYZER_SHELL_BINS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const ANALYZER_CMD_BINS = new Set(['cmd']);
const ANALYZER_POWERSHELL_BINS = new Set(['pwsh', 'powershell']);
const ANALYZER_CODE_RUNTIMES = new Set(['node', 'bun', 'deno', 'tsx', 'python', 'python3', 'ruby', 'perl']);
const ANALYZER_NPX_BINS = new Set(['npx', 'bunx', 'pnpx']);
const ANALYZER_TRANSPARENT_WRAPPERS = new Set([
  'sudo', 'doas', 'command', 'exec', 'time', 'timeout', 'nice', 'nohup', 'xargs', 'parallel', 'setsid', 'chrt',
]);
const ANALYZER_SHELL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!']);
const ANALYZER_RTK_PASSTHROUGH_SUBCOMMANDS = new Set(['bypass', 'proxy', 'err', 'summary']);
const ANALYZER_SHELL_LONG_OPT_WITH_VALUE = new Set(['--rcfile', '--init-file']);
const ANALYZER_WRAPPER_OPT_WITH_VALUE =
  /^-[A-Za-z]*[uUgCIa]$|^--(?:unset|chdir|user|group|signal|kill-after|max-args|max-procs|replace)$/;
const ANALYZER_NPX_VALUE_FLAGS = new Set(['-p', '--package', '--node-arg', '--cache', '--userconfig', '--prefix']);
const ANALYZER_RUNTIME_VALUE_FLAGS = new Set([
  '-r', '--require', '--preload', '--import', '--conditions', '--input-type', '--loader', '--experimental-loader',
  '-C', '--cwd', '--config', '--env-file', '--env-file-if-exists', '--ext', '-m', '-W', '-X', '-I',
  '-c', '--cert', '--import-map', '--lock', '--tsconfig',
]);
const ANALYZER_SSH_VALUE_FLAGS = new Set([
  '-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l',
  '-m', '-O', '-o', '-P', '-p', '-Q', '-R', '-S', '-W', '-w',
]);
const ANALYZER_POWERSHELL_VALUE_FLAGS = new Set([
  '-executionpolicy', '-ep', '-ex', '-windowstyle', '-w', '-inputformat', '-if',
  '-outputformat', '-of', '-configurationname', '-config', '-settingsfile', '-custompipename',
]);
const ANALYZER_START_PROCESS_VALUE_FLAGS = new Set([
  '-credential', '-cred', '-domain', '-redirectstandarderror', '-rse', '-redirectstandardinput', '-rsi',
  '-redirectstandardoutput', '-rso', '-verb', '-windowstyle', '-ws', '-environment', '-username',
]);
const ANALYZER_CMD_START_BOOL_FLAGS = new Set([
  '/b', '/i', '/min', '/max', '/wait', '/w', '/separate', '/shared',
  '/low', '/normal', '/high', '/realtime', '/abovenormal', '/belownormal',
]);
const ANALYZER_CMD_START_VALUE_FLAGS = new Set(['/d', '/node', '/affinity', '/machine']);
const ANALYZER_PS_START_FLAG_RE =
  /^-(?:fp|filepath|args|argumentlist|wd|workdir|workingdirectory|nonewwindow|wait|passthru|windowstyle|ws|verb|credential|cred|redirectstandard(?:error|input|output)|rse|rsi|rso)(?:[:=]|$)/i;
const ANALYZER_PAREN_FREE_SPAWN_NAMES = new Set([
  'exec', 'system', 'spawn', 'popen', 'capture2', 'capture2e', 'capture3', 'popen2', 'popen2e', 'popen3',
]);
const ANALYZER_NON_EXEC_HEREDOC_CMDS = new Set([
  'git', 'gh', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'jq', 'sort', 'wc', 'diff',
  'tr', 'cut', 'head', 'tail', 'pgrep', 'pkill', 'echo', 'printf',
]);
const ANALYZER_NON_EXEC_HEREDOC_EXT_RE = /\.(?:md|markdown|txt|rst|json|ya?ml|toml|csv|html?|css|svg|xml)$/i;
const ANALYZER_SCRIPT_EXT_RE = /\.(?:sh|bash|zsh|ksh|dash|fish|ps1|psm1|cmd|bat|[cm]?js|[cm]?tsx?|py|rb|pl)$/i;
const ANALYZER_CODE_EXT_RE = /\.(?:[cm]?js|[cm]?tsx?|py|rb|pl)$/i;
const ANALYZER_CODE_SHEBANG_RE = /^#![^\n]*\b(?:node|bun|deno|tsx|python3?|ruby|perl)\b/;
const ANALYZER_SYSTEM_BIN_PREFIX_RE = /^(?:\/(?:usr\/(?:local\/)?)?s?bin\/|\/opt\/homebrew\/bin\/)/;
const ANALYZER_IGNORE_DEV_PATH_RE = /^\/dev\/(?:null|stdout|stderr|tty|stdin|fd\/\d+)$/;
const ANALYZER_SPAWN_CALL_NAMES = new Set([
  'spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync',
  'Command', 'Popen', 'run', 'call', 'check_call', 'check_output', 'system', 'popen',
  'capture2', 'capture2e', 'capture3', 'popen2', 'popen2e', 'popen3',
]);

// Normalizes a command token to its lowercase executable basename (stripping leading escapes, paths, and Windows suffixes).
export function normalizeBinName(raw) {
  return String(raw || '')
    .replace(/^\\+/, '')
    .replace(/^.*[/\\]/, '')
    .replace(/\.(?:exe|cmd|bat)$/i, '')
    .toLowerCase();
}

function stripPackageVersion(raw) {
  const clean = String(raw || '').trim();
  const atIdx = clean.lastIndexOf('@');
  return atIdx > 0 ? clean.slice(0, atIdx) : clean;
}

function expandHomePath(p) {
  return p.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
}

// Scans a raw shell word outside single quotes for unescaped command substitutions or variable expansions.
export function analyzeWordExpansion(rawWord) {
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
export function splitStatements(command) {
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

// Splits a single statement into pipeline stages on | and |& (preserving >| clobber redirects and nested groups).
export function splitPipeline(stmt) {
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
export function tokenizeBalancedWords(stage) {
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
      if ((ch === '<' || ch === '>') && buf && !/^(?:\d+|&|[<>]+)$/.test(buf)) {
        flush();
      }
    }
    buf += ch;
  }
  flush();
  return words;
}

// Extracts embedded $(...), <(...), >(...), and `...` substitution bodies outside single quotes.
export function extractEmbeddedSubstitutions(src) {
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

// Separates shell redirections (<, >, >>, >|, &>, <<<, <<, <(...), >(...)) from command words.
export function extractRedirections(tokens) {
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
    if (/^0?<<<$/.test(t)) {
      if (tokens[i + 1] !== undefined) hereStrings.push(tokens[++i]);
      else hasDanglingInput = true;
      continue;
    }
    if (/^0?<<<(.+)$/.test(t)) {
      hereStrings.push(t.replace(/^0?<<</, ''));
      continue;
    }
    if (/^0?<<-?$/.test(t)) {
      hasHeredoc = true;
      if (tokens[i + 1] !== undefined) i++;
      continue;
    }
    if (/^0?<<-?.+$/.test(t)) {
      hasHeredoc = true;
      continue;
    }
    if (/^0?<$/.test(t)) {
      if (tokens[i + 1] !== undefined) {
        const target = tokens[++i];
        if (!ANALYZER_IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) inputFiles.push(target);
      } else {
        hasDanglingInput = true;
      }
      continue;
    }
    const inAttached = t.match(/^0?<([^<&].*)$/);
    if (inAttached) {
      const target = inAttached[1];
      if (!ANALYZER_IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) inputFiles.push(target);
      continue;
    }
    if (/^(?:\d*|&)>>?\|?$/.test(t)) {
      if (tokens[i + 1] !== undefined) {
        const target = tokens[++i];
        if (!/^(?:&\d|-)$/.test(target) && !ANALYZER_IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) {
          outputFiles.push(target);
        }
      }
      continue;
    }
    const outAttached = t.match(/^(?:\d*|&)>>?\|?([^>&|!].*)$/);
    if (outAttached) {
      const target = outAttached[1];
      if (!ANALYZER_IGNORE_DEV_PATH_RE.test(unquotePathWord(target))) outputFiles.push(target);
      continue;
    }
    if (/^(\d*|&)[<>]/.test(t)) {
      if (/^(\d*|&)[<>]+(?:&!?|[|!])?$/.test(t)) i++;
      continue;
    }
    cleanWords.push(t);
  }

  return { cleanWords, inputFiles, outputFiles, hereStrings, processSubInputs, hasHeredoc, hasDanglingInput };
}

function makeUnwrapped(rawToken, rawCmd, cmd, rawArgs, wrappers, envMeta = null) {
  const args = rawArgs.map((a) => unquotePathWord(a));
  return {
    rawToken,
    rawCmd,
    cmd,
    args,
    rawArgs,
    argv: [cmd, ...args],
    wrappers,
    envClean: Boolean(envMeta?.clean),
    envUnset: envMeta?.unset ? [...envMeta.unset] : [],
  };
}

function unwrapPackageRunner(rawArgs, wrappers, envMeta = null) {
  let i = 0;
  while (i < rawArgs.length) {
    const arg = unquoteShellWord(rawArgs[i]);
    if (arg === '--') {
      i++;
      break;
    }
    if ((arg === '-c' || arg === '--call') && rawArgs[i + 1]) {
      return makeUnwrapped('sh', 'sh', 'sh', ['-c', rawArgs[i + 1]], wrappers, envMeta);
    }
    if (arg.startsWith('--call=')) {
      return makeUnwrapped('sh', 'sh', 'sh', ['-c', arg.slice('--call='.length)], wrappers, envMeta);
    }
    if (ANALYZER_NPX_VALUE_FLAGS.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith('-')) {
      i++;
      continue;
    }
    break;
  }
  if (i >= rawArgs.length) return null;
  const rawToken = rawArgs[i];
  const rawPkg = unquotePathWord(rawToken);
  return makeUnwrapped(rawToken, rawPkg, normalizeBinName(stripPackageVersion(rawPkg)), rawArgs.slice(i + 1), wrappers, envMeta);
}

function quoteEnvSplitToken(text, hasEnvVarExp) {
  if (!text) return "''";
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) {
    const eq = text.indexOf('=');
    const name = text.slice(0, eq);
    const val = text.slice(eq + 1);
    if (!val || (!hasEnvVarExp && /^[^\s'"\\$`]+$/.test(val))) return text;
    return `${name}=${quoteEnvSplitToken(val, hasEnvVarExp)}`;
  }
  if (!hasEnvVarExp && /^[^\s'"\\$`]+$/.test(text)) return text;
  if (hasEnvVarExp) {
    if (!/[\s'"\\]/.test(text)) return text;
    return `"${text.replace(/([\\"])/g, '\\$1')}"`;
  }
  if (!text.includes("'")) return `'${text}'`;
  if (!/[\\"$`]/.test(text)) return `"${text}"`;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

// Parses GNU/BSD `env -S` / `--split-string` arguments, honoring `\_` separators, `\t`/`\n`/`\r`/`\f`/`\v`,
// `\\`/`\"`/`\'`/`\#`/`\$`, `\c` (stop processing), `#` word-start comments, and single/double quotes.
function parseEnvSplitString(str) {
  const tokens = [];
  let buf = '';
  let inWord = false;
  let hasEnvVarExp = false;
  let inSingle = false;
  let inDouble = false;

  const flush = () => {
    if (inWord) {
      tokens.push(quoteEnvSplitToken(buf, hasEnvVarExp));
      buf = '';
      inWord = false;
      hasEnvVarExp = false;
    }
  };

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const next = str[i + 1];

    if (inSingle) {
      if (ch === '\\' && (next === "'" || next === '\\')) {
        buf += next;
        i++;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
        continue;
      }
      buf += ch;
      continue;
    }

    if (inDouble) {
      if (ch === '\\' && next !== undefined) {
        if (next === '_') { buf += ' '; i++; continue; }
        if (next === 't') { buf += '\t'; i++; continue; }
        if (next === 'n') { buf += '\n'; i++; continue; }
        if (next === 'r') { buf += '\r'; i++; continue; }
        if (next === 'f') { buf += '\f'; i++; continue; }
        if (next === 'v') { buf += '\v'; i++; continue; }
        if (next === '\\' || next === '"' || next === "'" || next === '#' || next === '$') {
          buf += next;
          i++;
          continue;
        }
        if (next === 'c') {
          flush();
          return tokens;
        }
      }
      if (ch === '"') {
        inDouble = false;
        continue;
      }
      if (ch === '$' && next === '{') hasEnvVarExp = true;
      buf += ch;
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      flush();
      continue;
    }
    if (ch === '#' && !inWord) {
      break;
    }
    if (ch === "'") {
      inSingle = true;
      inWord = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      inWord = true;
      continue;
    }
    if (ch === '\\' && next !== undefined) {
      if (next === 'c') {
        flush();
        return tokens;
      }
      if (next === '_') {
        flush();
        i++;
        continue;
      }
      inWord = true;
      if (next === 't') { buf += '\t'; i++; continue; }
      if (next === 'n') { buf += '\n'; i++; continue; }
      if (next === 'r') { buf += '\r'; i++; continue; }
      if (next === 'f') { buf += '\f'; i++; continue; }
      if (next === 'v') { buf += '\v'; i++; continue; }
      if (next === '\\' || next === '"' || next === "'" || next === '#' || next === '$') {
        buf += next;
        i++;
        continue;
      }
      buf += next;
      i++;
      continue;
    }
    if (ch === '$' && next === '{') hasEnvVarExp = true;
    inWord = true;
    buf += ch;
  }
  flush();
  return tokens;
}

// Strips shell keywords, leading assignments, and transparent/package wrappers (sudo, doas, env, command, exec, time,
// timeout, nice, nohup, xargs, parallel, setsid, stdbuf, script, ionice, chrt, taskset, flock, busybox, su, runuser,
// rtk, npx/bunx/pnpx/pnpm dlx/yarn dlx/npm exec) from clean words.
export function unwrapSegment(cleanWords, assignmentsOut = null, envMetaOut = null) {
  let rawTokens = cleanWords;
  const wrappers = [];
  const envMeta = envMetaOut || { clean: false, unset: [] };
  if (!Array.isArray(envMeta.unset)) envMeta.unset = [];
  let allowQuotedAssign = false;
  let envSplitCount = 0;
  let i = 0;
  while (i < rawTokens.length) {
    const rawTok = rawTokens[i];
    if (ANALYZER_SHELL_KEYWORDS.has(rawTok)) {
      i++;
      continue;
    }
    let assignTok = rawTok;
    if (allowQuotedAssign && /^['"][A-Za-z_][A-Za-z0-9_]*=/.test(rawTok)) {
      assignTok =
        rawTok.length >= 2 && rawTok[0] === rawTok[rawTok.length - 1]
          ? rawTok.slice(1, -1)
          : unquoteShellWord(rawTok);
    }
    const assignMatch = assignTok.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (assignMatch) {
      if (assignmentsOut) assignmentsOut.push([assignMatch[1], assignMatch[2]]);
      i++;
      continue;
    }
    allowQuotedAssign = false;
    const rawUnquoted = unquotePathWord(rawTok);
    const tok = normalizeBinName(rawUnquoted);

    if (tok === 'rtk') {
      wrappers.push('rtk');
      let subIdx = i + 1;
      while (subIdx < rawTokens.length && unquoteShellWord(rawTokens[subIdx]).startsWith('-')) subIdx++;
      const sub = subIdx < rawTokens.length ? normalizeBinName(unquotePathWord(rawTokens[subIdx])) : '';
      if (sub === 'run') {
        const delegated = unwrapCommandTokens(rawTokens.slice(i));
        if (!delegated.length) return null;
        if (delegated[0] === 'sh' && delegated[1] === '-c') {
          return makeUnwrapped('sh', 'sh', 'sh', delegated.slice(1), wrappers, envMeta);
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
      i = ANALYZER_RTK_PASSTHROUGH_SUBCOMMANDS.has(sub) ? subIdx + 1 : subIdx;
      continue;
    }

    if (tok === 'stdbuf') {
      wrappers.push('stdbuf');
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

    if (tok === 'ionice') {
      wrappers.push('ionice');
      i++;
      while (i < rawTokens.length) {
        const a = unquoteShellWord(rawTokens[i]);
        if (a === '--') {
          i++;
          break;
        }
        if (/^-[cnpPu]$/.test(a) || /^--(?:class|classdata|pid|pgid|uid)$/.test(a)) {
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

    if (tok === 'taskset') {
      wrappers.push('taskset');
      i++;
      let sawCpuList = false;
      let sawPid = false;
      while (i < rawTokens.length) {
        const a = unquoteShellWord(rawTokens[i]);
        if (a === '--') {
          i++;
          break;
        }
        if (a === '-c' || a === '--cpu-list') {
          sawCpuList = true;
          i += 2;
          continue;
        }
        if (a.startsWith('--cpu-list=') || (a.startsWith('-c') && a.length > 2)) {
          sawCpuList = true;
          i++;
          continue;
        }
        if (a === '-p' || a === '--pid') {
          sawPid = true;
          i++;
          continue;
        }
        if (a.startsWith('-')) {
          i++;
          continue;
        }
        break;
      }
      if (!sawCpuList && i < rawTokens.length && /^(?:0x[0-9a-fA-F]+|\d+(?:[-,]\d+)*)$/.test(unquoteShellWord(rawTokens[i]))) {
        i++;
      }
      if (sawPid && i >= rawTokens.length) return null;
      continue;
    }

    if (tok === 'flock') {
      wrappers.push('flock');
      let j = i + 1;
      let afterDashDash = false;
      let sawTarget = false;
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
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', rawTokens[j + 1]], wrappers, envMeta);
          }
          if (a.startsWith('--command=')) {
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', a.slice('--command='.length)], wrappers, envMeta);
          }
          if (/^-[wE]$/.test(a) || /^--(?:timeout|wait|conflict-exit-code)$/.test(a)) {
            j += 2;
            continue;
          }
          if (a.startsWith('-')) {
            j++;
            continue;
          }
        }
        if (!sawTarget) {
          sawTarget = true;
          j++;
          continue;
        }
        break;
      }
      if (sawTarget && j < rawTokens.length) {
        const nextFlag = unquoteShellWord(rawTokens[j]);
        if ((nextFlag === '-c' || nextFlag === '--command') && rawTokens[j + 1]) {
          return makeUnwrapped('sh', 'sh', 'sh', ['-c', rawTokens[j + 1]], wrappers, envMeta);
        }
        if (nextFlag.startsWith('--command=')) {
          return makeUnwrapped('sh', 'sh', 'sh', ['-c', nextFlag.slice('--command='.length)], wrappers, envMeta);
        }
        i = j;
        continue;
      }
      return null;
    }

    if (tok === 'busybox') {
      const next = rawTokens[i + 1] ? unquoteShellWord(rawTokens[i + 1]) : '';
      if (next && !next.startsWith('-')) {
        wrappers.push('busybox');
        i++;
        continue;
      }
      break;
    }

    if (tok === 'su' || tok === 'runuser') {
      wrappers.push(tok);
      let j = i + 1;
      let sawUser = false;
      while (j < rawTokens.length) {
        const a = unquoteShellWord(rawTokens[j]);
        if (a === '--') {
          j++;
          if (j < rawTokens.length) {
            i = j;
            break;
          }
          return null;
        }
        if ((a === '-c' || a === '--command' || a === '--session-command') && rawTokens[j + 1]) {
          return makeUnwrapped('sh', 'sh', 'sh', ['-c', rawTokens[j + 1]], wrappers, envMeta);
        }
        if (a.startsWith('--command=') || a.startsWith('--session-command=')) {
          return makeUnwrapped('sh', 'sh', 'sh', ['-c', a.slice(a.indexOf('=') + 1)], wrappers, envMeta);
        }
        if (
          /^-[ugGsw]$/.test(a) ||
          /^--(?:user|group|supp-group|shell|whitelist-environment)$/.test(a)
        ) {
          j += 2;
          continue;
        }
        if (a.startsWith('-')) {
          j++;
          continue;
        }
        if (!sawUser) {
          sawUser = true;
          j++;
          continue;
        }
        break;
      }
      if (i === j && j < rawTokens.length) continue;
      return null;
    }

    if (tok === 'script') {
      wrappers.push('script');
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
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', rawTokens[j + 1]], wrappers, envMeta);
          }
          if (a.startsWith('--command=')) {
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', a.slice('--command='.length)], wrappers, envMeta);
          }
          if (a.startsWith('-c') && a.length > 2) {
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', a.slice(2)], wrappers, envMeta);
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

    if (tok === 'env') {
      wrappers.push('env');
      let j = i + 1;
      let splitUsed = false;
      const markEnvClean = () => {
        envMeta.clean = true;
        envMeta.unset.length = 0;
        if (assignmentsOut) assignmentsOut.length = 0;
      };
      while (j < rawTokens.length) {
        const rawArg = rawTokens[j];
        const a = unquoteShellWord(rawArg);
        if (a === '--') {
          j++;
          break;
        }
        if (a === '-' || a === '-i' || a === '--ignore-environment' || /^-[v0]*i[v0]*$/.test(a)) {
          markEnvClean();
          j++;
          continue;
        }
        let splitStr = null;
        let afterSplitIdx = j + 1;
        if (a === '--split-string' && rawTokens[j + 1] !== undefined) {
          splitStr = unquoteShellWord(rawTokens[j + 1]);
          afterSplitIdx = j + 2;
        } else if (a.startsWith('--split-string=')) {
          splitStr = a.slice('--split-string='.length);
          afterSplitIdx = j + 1;
        } else if (/^-[iv0]*S/.test(a)) {
          const sIdx = a.indexOf('S');
          if (a.slice(1, sIdx).includes('i')) markEnvClean();
          if (sIdx === a.length - 1) {
            if (rawTokens[j + 1] !== undefined) {
              splitStr = unquoteShellWord(rawTokens[j + 1]);
              afterSplitIdx = j + 2;
            }
          } else {
            splitStr = a.slice(sIdx + 1);
            afterSplitIdx = j + 1;
          }
        }
        if (splitStr !== null && envSplitCount < 4) {
          envSplitCount++;
          const splitTokens = parseEnvSplitString(splitStr);
          rawTokens = [...splitTokens, ...rawTokens.slice(afterSplitIdx)];
          j = 0;
          splitUsed = true;
          continue;
        }
        if ((a === '-u' || a === '--unset') && rawTokens[j + 1] !== undefined) {
          envMeta.unset.push(unquoteShellWord(rawTokens[j + 1]));
          j += 2;
          continue;
        }
        if (a.startsWith('--unset=')) {
          envMeta.unset.push(a.slice('--unset='.length));
          j++;
          continue;
        }
        if (
          /^-[uCPa]$/.test(a) ||
          /^--(?:unset|chdir|argv0|default-signal|ignore-signal|block-signal)$/.test(a)
        ) {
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
      allowQuotedAssign = true;
      if (splitUsed && i >= rawTokens.length) return null;
      continue;
    }

    if (ANALYZER_TRANSPARENT_WRAPPERS.has(tok)) {
      wrappers.push(tok);
      i++;
      while (i < rawTokens.length) {
        const a = unquoteShellWord(rawTokens[i]);
        if (a === '--') {
          i++;
          break;
        }
        if (/^(-|\d+(\.\d+)?[smhd]?$)/.test(a)) {
          i += ANALYZER_WRAPPER_OPT_WITH_VALUE.test(a) ? 2 : 1;
          continue;
        }
        break;
      }
      continue;
    }

    if (ANALYZER_NPX_BINS.has(tok)) {
      wrappers.push(tok);
      return unwrapPackageRunner(rawTokens.slice(i + 1), wrappers, envMeta);
    }
    if (tok === 'pnpm' || tok === 'yarn') {
      let subIdx = i + 1;
      while (subIdx < rawTokens.length && unquoteShellWord(rawTokens[subIdx]).startsWith('-')) subIdx++;
      if (subIdx < rawTokens.length && unquoteShellWord(rawTokens[subIdx]) === 'dlx') {
        wrappers.push(`${tok} dlx`);
        return unwrapPackageRunner(rawTokens.slice(subIdx + 1), wrappers, envMeta);
      }
    }
    if (tok === 'npm') {
      let subIdx = i + 1;
      while (subIdx < rawTokens.length && unquoteShellWord(rawTokens[subIdx]).startsWith('-')) subIdx++;
      const sub = subIdx < rawTokens.length ? unquoteShellWord(rawTokens[subIdx]) : '';
      if (sub === 'exec' || sub === 'x') {
        wrappers.push(`npm ${sub}`);
        return unwrapPackageRunner(rawTokens.slice(subIdx + 1), wrappers, envMeta);
      }
    }
    break;
  }
  if (i >= rawTokens.length) return null;
  const rawToken = rawTokens[i];
  const rawCmd = unquotePathWord(rawToken);
  return makeUnwrapped(rawToken, rawCmd, normalizeBinName(rawCmd), rawTokens.slice(i + 1), wrappers, envMeta);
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

// Extracts heredoc blocks from a command string, returning `{ strippedCommand, heredocs }`.
export function extractHeredocs(command) {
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
    heredocs.push({
      headerLine: line,
      body: lines.slice(i + 1, end).join('\n'),
      quoted: hd.quoted,
      tag: hd.tag,
      dash: hd.dash,
    });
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
  if (!targetFile && cmd === 'tee' && unwrapped?.rawArgs?.length) {
    const pos = unwrapped.rawArgs.find((a) => !unquoteShellWord(a).startsWith('-'));
    if (pos) targetFile = unquotePathWord(pos);
  }
  const isPiped = ownerIdx >= 0 && ownerIdx < stages.length - 1;
  const downstreamStages = isPiped ? stages.slice(ownerIdx + 1) : [];
  const pipedToExec = downstreamStages.some((st) => {
    const u = unwrapSegment(extractRedirections(tokenizeBalancedWords(st)).cleanWords);
    return Boolean(
      u &&
        (ANALYZER_SHELL_BINS.has(u.cmd) ||
          ANALYZER_CMD_BINS.has(u.cmd) ||
          ANALYZER_POWERSHELL_BINS.has(u.cmd) ||
          ANALYZER_CODE_RUNTIMES.has(u.cmd))
    );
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

function findShellScriptArg(rawArgs) {
  for (let i = 0; i < rawArgs.length; i++) {
    const a = unquoteShellWord(rawArgs[i]);
    if (a === '--' || a === '-') {
      return i + 1 < rawArgs.length ? rawArgs[i + 1] : null;
    }
    if (!a.startsWith('-') && !a.startsWith('+')) return rawArgs[i];
    if (a.startsWith('--')) {
      if (ANALYZER_SHELL_LONG_OPT_WITH_VALUE.has(a)) i++;
      continue;
    }
    const flags = a.slice(1);
    if (a.startsWith('-') && flags.includes('s')) return null;
    if (/[oO]/.test(flags)) i++;
  }
  return null;
}

// Parses code-runtime arguments (node, bun, deno, tsx, python/python3, ruby, perl) into inline eval or script file info.
export function findRuntimeScriptArg(cmd, rawArgs) {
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
          if (ANALYZER_RUNTIME_VALUE_FLAGS.has(a)) j++;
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
      if (!a.includes('=') && ANALYZER_RUNTIME_VALUE_FLAGS.has(a)) i++;
      continue;
    }
    return { kind: 'file', rawFile: rawArgs[i], file: unquotePathWord(rawArgs[i]), rest: rawArgs.slice(i + 1) };
  }
  return null;
}

// Unquotes a nested command argument (ssh, powershell -Command, cmd /c, iex) consistently across POSIX and Windows:
// preserves Windows path backslashes (C:\..., $env:USERPROFILE\...) while still unescaping `\"` inside double-quoted
// shell command strings on Windows (where unquotePathWord intentionally skips backslash unescaping for file paths).
function unquoteCommandArg(word) {
  if (!word) return '';
  if (word.length >= 2 && word[0] === "'" && word[word.length - 1] === "'") {
    return word.slice(1, -1);
  }
  if (word.length >= 2 && word[0] === '"' && word[word.length - 1] === '"') {
    if (word.slice(1, -1).includes('\\"')) return unquoteShellWord(word);
  }
  return unquotePathWord(word);
}

function findCmdAction(rawArgs) {
  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const a = unquoteShellWord(raw);
    const lower = a.toLowerCase();
    if (lower === '/?' || lower === '--help' || lower === '-h') return { kind: 'none' };
    if (lower === '/c' || lower === '/k') {
      const rest = rawArgs.slice(i + 1);
      if (!rest.length) return { kind: 'none' };
      const code = rest.length === 1 ? unquoteCommandArg(rest[0]) : rest.join(' ');
      return { kind: 'command', flag: lower, code };
    }
    if (/^\/[ck].+$/i.test(a)) {
      const rest = [a.slice(2), ...rawArgs.slice(i + 1)];
      const code = rest.length === 1 ? unquoteCommandArg(rest[0]) : rest.join(' ');
      return { kind: 'command', flag: lower.slice(0, 2), code };
    }
    if (/^\/[a-z](?::[^\s]*)?$/i.test(a)) continue;
    break;
  }
  return { kind: 'none' };
}

function isPowerShellPrefix(lower, full) {
  return lower.length >= 2 && full.startsWith(lower);
}

function findPowerShellAction(rawArgs) {
  let workingDir = '';
  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const a = unquoteShellWord(raw);
    const sepMatch = a.match(/^(-[A-Za-z]+)[:=]([\s\S]*)$/);
    const lower = (sepMatch ? sepMatch[1] : a).toLowerCase();
    const inlineVal = sepMatch ? sepMatch[2] : null;
    const rawInlineSep = raw.match(/^(-[A-Za-z]+)[:=]([\s\S]*)$/);
    const rawInlineVal = rawInlineSep ? rawInlineSep[2] : null;

    if (lower === '--' && inlineVal === null) {
      if (i + 1 >= rawArgs.length) return { kind: 'none', workingDir };
      const rest = rawArgs.slice(i + 1);
      const first = unquotePathWord(rest[0]);
      if (rest.length === 1 && !/\s/.test(first) && (ANALYZER_SCRIPT_EXT_RE.test(first) || first.includes('/') || first.includes('\\'))) {
        return { kind: 'file', rawFile: rest[0], file: first, rest: [], workingDir };
      }
      return {
        kind: 'command',
        rawArgs: rest,
        code: rest.map((w) => unquoteCommandArg(w)).join(' '),
        hasCmdSubst: rest.some((w) => analyzeWordExpansion(w).hasCmdSubst),
        workingDir,
      };
    }

    if (lower === '-h' || lower === '--help' || lower === '-?' || lower === '--version') {
      return { kind: 'none', workingDir };
    }
    if (lower === '-v' || lower === '-version') {
      if (inlineVal !== null) continue;
      if (rawArgs[i + 1] && /^\d/.test(unquoteShellWord(rawArgs[i + 1]))) {
        i++;
        continue;
      }
      return { kind: 'none', workingDir };
    }
    if (lower === '-workingdirectory' || lower === '-wd') {
      if (inlineVal !== null) {
        workingDir = unquotePathWord(rawInlineVal ?? inlineVal);
        continue;
      }
      if (rawArgs[i + 1]) {
        workingDir = unquotePathWord(rawArgs[++i]);
        continue;
      }
    }
    if (isPowerShellPrefix(lower, '-file')) {
      if (inlineVal !== null) {
        const rawFile = rawInlineVal ?? inlineVal;
        const file = unquotePathWord(rawFile);
        if (!file || file === '-') return { kind: 'stdin', workingDir };
        return { kind: 'file', rawFile, file, rest: rawArgs.slice(i + 1), workingDir };
      }
      if (i + 1 >= rawArgs.length) return { kind: 'stdin', workingDir };
      const rawFile = rawArgs[i + 1];
      const file = unquotePathWord(rawFile);
      if (file === '-') return { kind: 'stdin', workingDir };
      return { kind: 'file', rawFile, file, rest: rawArgs.slice(i + 2), workingDir };
    }
    if (isPowerShellPrefix(lower, '-command')) {
      const cmdRawArgs = inlineVal !== null ? [rawInlineVal ?? inlineVal, ...rawArgs.slice(i + 1)] : rawArgs.slice(i + 1);
      if (!cmdRawArgs.length) return { kind: 'stdin', workingDir };
      if (cmdRawArgs.length === 1 && unquoteShellWord(cmdRawArgs[0]) === '-') {
        return { kind: 'stdin', workingDir };
      }
      return {
        kind: 'command',
        rawArgs: cmdRawArgs,
        code: cmdRawArgs.map((w) => unquoteCommandArg(w)).join(' '),
        hasCmdSubst: cmdRawArgs.some((w) => analyzeWordExpansion(w).hasCmdSubst),
        workingDir,
      };
    }
    if (lower === '-ec' || lower === '-enc' || isPowerShellPrefix(lower, '-encodedcommand')) {
      const rawArg = inlineVal !== null ? (rawInlineVal ?? inlineVal) : rawArgs[i + 1];
      if (!rawArg) {
        return { kind: 'encoded-invalid', rawArg: '', reason: 'missing -EncodedCommand payload', workingDir };
      }
      const exp = analyzeWordExpansion(rawArg);
      if (exp.hasCmdSubst || exp.hasVarExp) {
        return { kind: 'encoded-invalid', rawArg, reason: 'encoded command contains shell expansion', workingDir };
      }
      const b64 = unquoteShellWord(rawArg).replace(/\s+/g, '');
      if (!b64 || b64.length % 4 === 1 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) {
        return { kind: 'encoded-invalid', rawArg, reason: 'cannot decode -EncodedCommand payload', workingDir };
      }
      const buf = Buffer.from(b64, 'base64');
      if (!buf.length || buf.length % 2 !== 0) {
        return { kind: 'encoded-invalid', rawArg, reason: 'cannot decode -EncodedCommand payload', workingDir };
      }
      const decoded = buf.toString('utf16le').replace(/\0+$/, '').trim();
      if (!decoded || /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFD]/.test(decoded) || !/[\x20-\x7E]/.test(decoded)) {
        return { kind: 'encoded-invalid', rawArg, reason: 'cannot decode -EncodedCommand payload as UTF-16LE text', workingDir };
      }
      return { kind: 'command', rawArgs: [rawArg], code: decoded, hasCmdSubst: false, workingDir, fromEncoded: true };
    }
    if (ANALYZER_POWERSHELL_VALUE_FLAGS.has(lower)) {
      if (inlineVal === null) i++;
      continue;
    }
    if (lower.startsWith('-')) continue;

    // Positional argument without -File or -Command.
    const rest = rawArgs.slice(i);
    const first = unquotePathWord(rest[0]);
    if (rest.length === 1 && !/\s/.test(first) && (ANALYZER_SCRIPT_EXT_RE.test(first) || first.includes('/') || first.includes('\\'))) {
      return { kind: 'file', rawFile: rest[0], file: first, rest: [], workingDir };
    }
    return {
      kind: 'command',
      rawArgs: rest,
      code: rest.map((w) => unquoteCommandArg(w)).join(' '),
      hasCmdSubst: rest.some((w) => analyzeWordExpansion(w).hasCmdSubst),
      workingDir,
    };
  }
  return { kind: 'none', workingDir };
}

function hasPowerShellDynamicOutsideSingleQuotes(src) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle) continue;
    if (ch === '$' || ch === '`') return true;
    if (!inDouble && (ch === '(' || ch === '[' || ch === '+')) return true;
  }
  return false;
}

function extractIexPayload(rawArgs) {
  const exprTokens = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const a = unquoteShellWord(raw);
    const sepMatch = a.match(/^(-[A-Za-z]+)[:=]([\s\S]*)$/);
    const lower = (sepMatch ? sepMatch[1] : a).toLowerCase();
    if (isPowerShellPrefix(lower, '-command')) {
      if (sepMatch) {
        const rawInline = raw.slice(raw.search(/[:=]/) + 1);
        if (rawInline) exprTokens.push(rawInline);
      }
      continue;
    }
    exprTokens.push(raw);
  }
  if (!exprTokens.length) return { kind: 'stdin', code: '' };

  if (exprTokens.length === 1) {
    const tok = exprTokens[0];
    if (tok.length >= 2 && tok[0] === "'" && tok[tok.length - 1] === "'") {
      return { kind: 'static', code: tok.slice(1, -1).replace(/''/g, "'") };
    }
    if (tok.length >= 2 && tok[0] === '"' && tok[tok.length - 1] === '"') {
      const inner = tok.slice(1, -1);
      if (/[`$]/.test(inner)) {
        return {
          kind: 'dynamic',
          code: inner,
          reason: 'PowerShell Invoke-Expression payload contains dynamic expansion',
        };
      }
      return { kind: 'static', code: inner };
    }
    if (hasPowerShellDynamicOutsideSingleQuotes(tok)) {
      return {
        kind: 'dynamic',
        code: unquotePathWord(tok),
        reason: 'PowerShell Invoke-Expression payload cannot be statically decoded',
      };
    }
    return { kind: 'static', code: unquotePathWord(tok) };
  }

  const joinedRaw = exprTokens.join(' ');
  const decoded = exprTokens.map((w) => unquotePathWord(w)).join(' ');
  if (hasPowerShellDynamicOutsideSingleQuotes(joinedRaw)) {
    return {
      kind: 'dynamic',
      code: decoded,
      reason: 'PowerShell Invoke-Expression expression cannot be statically decoded',
    };
  }
  return { kind: 'static', code: decoded };
}

function splitPowerShellCommaList(rawTokens) {
  let joined = rawTokens.join(' ').trim();
  if (joined.startsWith('@(') && joined.endsWith(')')) {
    joined = joined.slice(2, -1).trim();
  }
  const items = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (ch === '`' && !inSingle) {
      escaped = true;
      buf += ch;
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
    if (!inSingle && !inDouble && ch === ',') {
      if (buf.trim()) items.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) items.push(buf.trim());

  if (items.length === 1) {
    const unquoted = unquotePathWord(items[0]);
    if (/\s/.test(unquoted)) return tokenizeBalancedWords(unquoted);
  }
  return items;
}

function parseStartProcessArgs(rawArgs) {
  let filePath = '';
  let argTokens = [];
  let workingDir = '';
  const collectArgList = (firstRaw, startIdx) => {
    const collected = [firstRaw];
    let j = startIdx;
    while (j < rawArgs.length) {
      const prev = collected[collected.length - 1];
      const next = rawArgs[j];
      if (prev.endsWith(',') || next.startsWith(',')) {
        collected.push(next);
        j++;
      } else {
        break;
      }
    }
    return { collected, nextIdx: j };
  };

  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const a = unquoteShellWord(raw);
    const sepMatch = a.match(/^(-[A-Za-z]+)[:=]([\s\S]*)$/);
    const lower = (sepMatch ? sepMatch[1] : a).toLowerCase();
    const inlineVal = sepMatch ? sepMatch[2] : null;
    const rawInlineSep = raw.match(/^(-[A-Za-z]+)[:=]([\s\S]*)$/);
    const rawInlineVal = rawInlineSep ? rawInlineSep[2] : null;

    if (lower === '-fp' || isPowerShellPrefix(lower, '-filepath')) {
      if (inlineVal !== null) {
        filePath = rawInlineVal ?? inlineVal;
      } else if (rawArgs[i + 1]) {
        filePath = rawArgs[++i];
      }
      continue;
    }
    if (lower === '-args' || isPowerShellPrefix(lower, '-argumentlist')) {
      if (inlineVal !== null) {
        const { collected, nextIdx } = collectArgList(rawInlineVal ?? inlineVal, i + 1);
        argTokens.push(...splitPowerShellCommaList(collected));
        i = nextIdx - 1;
      } else if (rawArgs[i + 1]) {
        const { collected, nextIdx } = collectArgList(rawArgs[i + 1], i + 2);
        argTokens.push(...splitPowerShellCommaList(collected));
        i = nextIdx - 1;
      }
      continue;
    }
    if (lower === '-wd' || lower === '-workdir' || isPowerShellPrefix(lower, '-workingdirectory')) {
      if (inlineVal !== null) {
        workingDir = unquotePathWord(rawInlineVal ?? inlineVal);
      } else if (rawArgs[i + 1]) {
        workingDir = unquotePathWord(rawArgs[++i]);
      }
      continue;
    }
    if (ANALYZER_START_PROCESS_VALUE_FLAGS.has(lower)) {
      if (inlineVal === null) i++;
      continue;
    }
    if (lower.startsWith('-')) continue;

    if (!filePath) {
      filePath = raw;
    } else if (!argTokens.length) {
      const { collected, nextIdx } = collectArgList(raw, i + 1);
      argTokens.push(...splitPowerShellCommaList(collected));
      i = nextIdx - 1;
    }
  }
  return { filePath, argTokens, workingDir };
}

function isQuotedShellToken(raw) {
  return (
    raw.length >= 2 &&
    ((raw[0] === '"' && raw[raw.length - 1] === '"') || (raw[0] === "'" && raw[raw.length - 1] === "'"))
  );
}

function isGluedCmdStartDirFlag(raw) {
  return /^\/d(?:[:=]|["']|[A-Za-z]:|\\|\/|\.)/i.test(raw);
}

function parseCmdStartArgs(rawArgs) {
  // In PowerShell, `start` is an alias for `Start-Process`; delegate if PowerShell named flags are used.
  if (rawArgs.some((r) => ANALYZER_PS_START_FLAG_RE.test(unquoteShellWord(r)))) {
    const sp = parseStartProcessArgs(rawArgs);
    return { cmdTokens: sp.filePath ? [sp.filePath, ...sp.argTokens] : [], workingDir: sp.workingDir };
  }

  let workingDir = '';
  let skippedTitle = false;
  let i = 0;
  while (i < rawArgs.length) {
    const raw = rawArgs[i];
    const a = unquoteShellWord(raw);
    const lower = a.toLowerCase();
    if (lower === '/?' || lower === '--help' || lower === '-h') {
      return { cmdTokens: [], workingDir };
    }
    if (lower === '/d') {
      if (rawArgs[i + 1] !== undefined) workingDir = unquotePathWord(rawArgs[++i]);
      i++;
      continue;
    }
    if (/^\/d[:=]/i.test(raw)) {
      workingDir = unquotePathWord(raw.slice(3));
      i++;
      continue;
    }
    if (isGluedCmdStartDirFlag(raw)) {
      workingDir = unquotePathWord(raw.slice(2));
      i++;
      continue;
    }
    if (ANALYZER_CMD_START_VALUE_FLAGS.has(lower)) {
      if (rawArgs[i + 1] !== undefined) i++;
      i++;
      continue;
    }
    if (ANALYZER_CMD_START_BOOL_FLAGS.has(lower)) {
      i++;
      continue;
    }
    // Windows `start` treats the first quoted argument before the command as the window title
    // (e.g. `start "" claude -p hi` or `start "My Title" /b claude -p hi`).
    if (!skippedTitle && isQuotedShellToken(raw)) {
      if (a === '') {
        skippedTitle = true;
        i++;
        continue;
      }
      let look = i + 1;
      while (look < rawArgs.length) {
        const lraw = rawArgs[look];
        const la = unquoteShellWord(lraw).toLowerCase();
        if (ANALYZER_CMD_START_VALUE_FLAGS.has(la)) {
          look += 2;
          continue;
        }
        if (ANALYZER_CMD_START_BOOL_FLAGS.has(la) || isGluedCmdStartDirFlag(lraw)) {
          look++;
          continue;
        }
        break;
      }
      if (look < rawArgs.length && !unquoteShellWord(rawArgs[look]).startsWith('-')) {
        skippedTitle = true;
        i++;
        continue;
      }
    }
    break;
  }
  return { cmdTokens: rawArgs.slice(i), workingDir };
}

function addWrittenPath(rawPath, currentDir, writtenPaths) {
  if (!rawPath || !writtenPaths) return;
  const expanded = expandHomePath(unquotePathWord(rawPath));
  if (!expanded || ANALYZER_IGNORE_DEV_PATH_RE.test(expanded)) return;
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
  if (/^\.\.?\\/.test(expanded)) {
    const posixResolved = resolve(currentDir, expanded.replace(/\\/g, '/'));
    if (writtenPaths.has(posixResolved)) return true;
  }
  try {
    if (writtenPaths.has(realpathSync(resolved))) return true;
  } catch {}
  return false;
}

function recordWrittenFiles(cmd, rawArgs, outputFiles, currentDir, writtenPaths) {
  for (const f of outputFiles) addWrittenPath(f, currentDir, writtenPaths);
  if (!cmd) return;

  if (cmd === 'tee' || cmd === 'touch') {
    for (const a of rawArgs) {
      const u = unquoteShellWord(a);
      if (!u.startsWith('-')) addWrittenPath(a, currentDir, writtenPaths);
    }
    return;
  }
  if (cmd === 'cp' || cmd === 'mv' || cmd === 'install') {
    const positionals = [];
    for (let i = 0; i < rawArgs.length; i++) {
      const u = unquoteShellWord(rawArgs[i]);
      if (u === '-t' || u === '--target-directory') {
        i++;
        continue;
      }
      if (!u.startsWith('-')) positionals.push(rawArgs[i]);
    }
    if (positionals.length >= 2) {
      addWrittenPath(positionals[positionals.length - 1], currentDir, writtenPaths);
    }
    return;
  }
  if (cmd === 'dd') {
    for (const a of rawArgs) {
      const u = unquoteShellWord(a);
      if (u.startsWith('of=')) addWrittenPath(u.slice(3), currentDir, writtenPaths);
    }
    return;
  }
  if (cmd === 'curl') {
    for (let i = 0; i < rawArgs.length; i++) {
      const u = unquoteShellWord(rawArgs[i]);
      if ((u === '-o' || u === '--output') && rawArgs[i + 1]) {
        addWrittenPath(rawArgs[++i], currentDir, writtenPaths);
      } else if (u.startsWith('--output=')) {
        addWrittenPath(u.slice('--output='.length), currentDir, writtenPaths);
      }
    }
    return;
  }
  if (cmd === 'wget') {
    for (let i = 0; i < rawArgs.length; i++) {
      const u = unquoteShellWord(rawArgs[i]);
      if ((u === '-O' || u === '--output-document') && rawArgs[i + 1]) {
        addWrittenPath(rawArgs[++i], currentDir, writtenPaths);
      } else if (u.startsWith('--output-document=')) {
        addWrittenPath(u.slice('--output-document='.length), currentDir, writtenPaths);
      }
    }
    return;
  }
  if (cmd === 'sed') {
    const inPlace = rawArgs.some((a) => {
      const u = unquoteShellWord(a);
      return u === '-i' || u.startsWith('-i') || u === '--in-place' || u.startsWith('--in-place=');
    });
    if (inPlace) {
      for (const a of rawArgs) {
        const u = unquoteShellWord(a);
        if (!u.startsWith('-')) addWrittenPath(a, currentDir, writtenPaths);
      }
    }
  }
}

// Resolves and reads a script file safely, returning an explicit status:
// 'ok', 'visited', 'missing', 'unreadable', 'empty', 'too-large', 'binary', 'created-or-modified-in-same-command', or 'too-deep'.
export function resolveScriptFile(
  rawFile,
  {
    cwd = process.cwd(),
    scriptDir = '',
    maxScriptBytes = DEFAULT_MAX_SCRIPT_BYTES,
    visited = null,
    writtenPaths = null,
    depth = 0,
    maxDepth = DEFAULT_MAX_DEPTH,
  } = {}
) {
  const unquoted = unquotePathWord(rawFile);
  const expanded = expandHomePath(unquoted);
  if (!expanded) {
    return { status: 'unreadable', verified: false, rawPath: unquoted, path: '', reason: 'empty script path', content: null };
  }
  if (isWrittenInCommand(rawFile, cwd, writtenPaths)) {
    return {
      status: 'created-or-modified-in-same-command',
      verified: false,
      rawPath: unquoted,
      path: resolve(cwd, expanded),
      reason: 'written or modified in the same command',
      content: null,
    };
  }
  if (depth > maxDepth) {
    return {
      status: 'too-deep',
      verified: false,
      rawPath: unquoted,
      path: resolve(cwd, expanded),
      reason: `exceeds maximum inspection depth (${maxDepth})`,
      content: null,
    };
  }

  const candidateSet = new Set([resolve(cwd, expanded)]);
  if (/^\.\.?\\/.test(expanded)) candidateSet.add(resolve(cwd, expanded.replace(/\\/g, '/')));
  if (scriptDir) {
    candidateSet.add(resolve(scriptDir, expanded));
    if (/^\.\.?\\/.test(expanded)) candidateSet.add(resolve(scriptDir, expanded.replace(/\\/g, '/')));
    const relFromSelf = expanded.match(/(?:\$\(dirname\s+["']?\$0["']?\)|\$\{0(?::[^}]+|%\/\*)\})\/(.+)$/);
    if (relFromSelf) candidateSet.add(resolve(scriptDir, relFromSelf[1]));
  }
  const candidates = [...candidateSet];

  let lastFailure = null;
  for (const candidate of candidates) {
    let st;
    try {
      st = statSync(candidate);
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        lastFailure = { status: 'unreadable', path: candidate, reason: 'unreadable file' };
      }
      continue;
    }
    if (!st.isFile()) {
      lastFailure = { status: 'unreadable', path: candidate, reason: 'not a regular file' };
      continue;
    }
    if (st.size === 0) {
      lastFailure = { status: 'empty', path: candidate, reason: 'empty script' };
      continue;
    }
    if (st.size > maxScriptBytes) {
      lastFailure = {
        status: 'too-large',
        path: candidate,
        reason: `exceeds ${Math.round(maxScriptBytes / 1024)} KB inspection limit`,
      };
      continue;
    }
    let real;
    try {
      real = realpathSync(candidate);
    } catch {
      lastFailure = { status: 'unreadable', path: candidate, reason: 'cannot resolve real path' };
      continue;
    }
    if (visited && visited.has(real)) {
      return { status: 'visited', verified: true, rawPath: unquoted, path: real, reason: '', content: null };
    }
    try {
      const buf = readFileSync(real);
      if (buf.includes(0)) {
        lastFailure = { status: 'binary', path: real, reason: 'binary file' };
        continue;
      }
      if (visited) visited.add(real);
      return { status: 'ok', verified: true, rawPath: unquoted, path: real, reason: '', content: buf.toString('utf8') };
    } catch {
      lastFailure = { status: 'unreadable', path: real, reason: 'unreadable file' };
    }
  }

  if (lastFailure) {
    return { ...lastFailure, verified: false, rawPath: unquoted, content: null };
  }
  return {
    status: 'missing',
    verified: false,
    rawPath: unquoted,
    path: candidates[0],
    reason: 'script file not found',
    content: null,
  };
}

// Extracts top-level (non-string, non-comment) process-spawn/exec call argument lists from JS/TS/Python/Ruby/Perl source.
// When Ruby/Perl options are set, also extracts backticks, Ruby `%x(...)`, Perl `qx{}`/`qx//`, and Perl `open`.
export function extractCodeCalls(code, options = {}) {
  const {
    allowBacktickExec = false,
    allowPercentX = false,
    allowPerlQx = false,
    allowPerlOpen = false,
  } = options;
  const calls = [];
  const scanDelimitedBody = (startIdx) => {
    if (startIdx >= code.length) return null;
    const open = code[startIdx];
    if (/[A-Za-z0-9_\s]/.test(open)) return null;
    const pairs = { '(': ')', '[': ']', '{': '}', '<': '>' };
    const close = pairs[open] || open;
    const paired = Boolean(pairs[open]);
    let m = startIdx + 1;
    let depth = 1;
    let esc = false;
    const limit = Math.min(code.length, startIdx + 2000);
    for (; m < limit && depth > 0; m++) {
      const c = code[m];
      if (esc) {
        esc = false;
        continue;
      }
      if (c === '\\') {
        esc = true;
        continue;
      }
      if (paired && c === open) depth++;
      else if (c === close) depth--;
    }
    if (depth !== 0) return null;
    return { body: code.slice(startIdx + 1, m - 1), endIdx: m - 1 };
  };
  const scanParenArgs = (openIdx) => {
    let depth = 1;
    let m = openIdx + 1;
    let s1 = false;
    let s2 = false;
    let s3 = false;
    let esc = false;
    const limit = Math.min(code.length, openIdx + 2000);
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
    return depth === 0 ? { body: code.slice(openIdx + 1, m - 1), endIdx: m - 1 } : null;
  };
  const scanStatementTail = (startIdx) => {
    let m = startIdx;
    let s1 = false;
    let s2 = false;
    let esc = false;
    const limit = Math.min(code.length, startIdx + 2000);
    for (; m < limit; m++) {
      const c = code[m];
      if (esc) {
        esc = false;
        continue;
      }
      if (s1 || s2) {
        if (c === '\\') {
          esc = true;
          continue;
        }
        if (s1 && c === "'") s1 = false;
        else if (s2 && c === '"') s2 = false;
        continue;
      }
      if (c === "'") s1 = true;
      else if (c === '"') s2 = true;
      else if (c === ';' || c === '\n' || c === ')' || c === '}') break;
    }
    return { body: code.slice(startIdx, m).trim(), endIdx: m - 1 };
  };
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
      if (allowBacktickExec) {
        let m = i + 1;
        let esc = false;
        const limit = Math.min(code.length, i + 2000);
        for (; m < limit; m++) {
          const c = code[m];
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
        if (m < limit && code[m] === '`') {
          calls.push({ name: 'backtick', body: code.slice(i + 1, m) });
          i = m;
          continue;
        }
      }
      inTemplate = true;
      continue;
    }
    if (allowPercentX && ch === '%' && next === 'x') {
      const res = scanDelimitedBody(i + 2);
      if (res) {
        calls.push({ name: 'percentX', body: res.body });
        i = res.endIdx;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_$]/.test(code[j])) j++;
      const ident = code.slice(i, j);
      if (allowPerlQx && ident === 'qx') {
        const prevChar = i > 0 ? code[i - 1] : '';
        if (prevChar !== '$' && prevChar !== '@' && prevChar !== '%' && prevChar !== '>' && prevChar !== '.') {
          let dIdx = j;
          if (dIdx < code.length && /\s/.test(code[dIdx])) {
            let k = dIdx;
            while (k < code.length && /\s/.test(code[k])) k++;
            if (k < code.length && /[{\/(\[<!'"]/.test(code[k])) dIdx = k;
          }
          const res = scanDelimitedBody(dIdx);
          if (res) {
            calls.push({ name: 'qx', body: res.body });
            i = res.endIdx;
            continue;
          }
        }
      }
      if (allowPerlOpen && ident === 'open') {
        let k = j;
        while (k < code.length && /\s/.test(code[k])) k++;
        if (code[k] === '(') {
          const res = scanParenArgs(k);
          if (res) calls.push({ name: 'perlOpen', body: res.body });
        } else if (k > j && k < code.length && /[A-Za-z_$'"\\]/.test(code[k])) {
          const res = scanStatementTail(k);
          if (res.body) calls.push({ name: 'perlOpen', body: res.body });
          i = Math.max(j - 1, res.endIdx);
          continue;
        }
      } else if (ANALYZER_SPAWN_CALL_NAMES.has(ident)) {
        let k = j;
        while (k < code.length && /\s/.test(code[k])) k++;
        if (code[k] === '(') {
          const res = scanParenArgs(k);
          if (res) calls.push({ name: ident, body: res.body });
        } else if (
          ANALYZER_PAREN_FREE_SPAWN_NAMES.has(ident) &&
          k > j &&
          k < code.length &&
          (code[k] === '"' || code[k] === "'" || (allowPercentX && code[k] === '['))
        ) {
          const res = scanStatementTail(k);
          if (res.body) calls.push({ name: ident, body: res.body });
          i = Math.max(j - 1, res.endIdx);
          continue;
        }
      }
      i = j - 1;
    }
  }
  return calls;
}

// Extracts single-, double-, and backtick-quoted string literals from a code snippet.
export function extractStringLiterals(src) {
  const out = [];
  for (const m of src.matchAll(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`/g)) {
    out.push(m[1] ?? m[2] ?? m[3] ?? '');
  }
  return out;
}

function buildDynamicHeadInfo(rawToken, rawCmd, assignedVars) {
  const { hasCmdSubst, hasVarExp } = analyzeWordExpansion(rawToken);
  // Treat a simple leading $HOME/${HOME}/static-path prefix as non-dynamic.
  const isHomeStaticPath = !hasCmdSubst && /^(?:["'])?(?:\$HOME|\$\{HOME\})\/[^$`]+["']?$/.test(rawToken);
  // Parenthesized command head (e.g. PowerShell `& (Get-Command claude) -p hi`) is dynamic.
  const isParenExpr = rawToken.startsWith('(') && rawToken.endsWith(')');
  const isDynamic = ((hasCmdSubst || hasVarExp) && !isHomeStaticPath) || isParenExpr;

  let varName = null;
  let assignedRhs = null;
  let assignedRhsHasCmdSubst = false;
  const bareVar = rawCmd.match(/^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/);
  if (bareVar) {
    varName = bareVar[1] || bareVar[2];
    if (assignedVars && assignedVars.has(varName)) {
      assignedRhs = assignedVars.get(varName);
      assignedRhsHasCmdSubst = analyzeWordExpansion(assignedRhs).hasCmdSubst;
    }
  }

  return {
    isDynamic,
    hasCmdSubst,
    hasVarExp,
    varName,
    assignedRhs,
    assignedRhsHasCmdSubst,
  };
}

// Recursively analyzes a shell command into normalized segments, heredocs, resolved scripts, written paths,
// and explicit fail-closed `unverified` findings (never silently ignoring unreadable, dynamic, or too-deep inputs).
export function analyzeShellCommand(command, options = {}) {
  const {
    cwd = process.cwd(),
    maxDepth = DEFAULT_MAX_DEPTH,
    maxScriptBytes = DEFAULT_MAX_SCRIPT_BYTES,
    scriptDir = '',
    sourceLabel = '',
    depth = 0,
    fromEvalOrC = false,
    shouldSkipScript = null,
    includeAssignments = false,
    _shared = null,
  } = options;

  const state = _shared || {
    segments: [],
    heredocs: [],
    scripts: [],
    unverified: [],
    visited: new Set(),
    writtenPaths: new Set(),
    assignedVars: new Map(),
    depthExceeded: false,
  };

  const addUnverified = (item) => {
    state.unverified.push(item);
  };

  if (!command) {
    return {
      segments: state.segments,
      heredocs: state.heredocs,
      scripts: state.scripts,
      unverified: state.unverified,
      writtenPaths: [...state.writtenPaths],
      depthExceeded: state.depthExceeded,
    };
  }

  if (depth > maxDepth) {
    state.depthExceeded = true;
    addUnverified({
      kind: 'too-deep',
      status: 'too-deep',
      label: sourceLabel || 'command',
      reason: `exceeds maximum inspection depth (${maxDepth})`,
      sourceLabel,
      depth,
    });
    return {
      segments: state.segments,
      heredocs: state.heredocs,
      scripts: state.scripts,
      unverified: state.unverified,
      writtenPaths: [...state.writtenPaths],
      depthExceeded: state.depthExceeded,
    };
  }

  const recurse = (nestedText, overrides = {}) =>
    analyzeShellCommand(nestedText, {
      cwd,
      maxDepth,
      maxScriptBytes,
      scriptDir,
      sourceLabel,
      fromEvalOrC: false,
      shouldSkipScript,
      includeAssignments,
      ...overrides,
      _shared: state,
    });

  const inspectAndTrackScript = (rawFile, kind, seg, currentDir, extraArgs = [], forceCode = false) => {
    const rawPath = unquotePathWord(rawFile);
    if (
      typeof shouldSkipScript === 'function' &&
      shouldSkipScript({ kind, rawPath, extraArgs, cmd: seg.cmd, cwd: currentDir, sourceLabel: seg.sourceLabel })
    ) {
      return null;
    }
    const res = resolveScriptFile(rawFile, {
      cwd: currentDir,
      scriptDir,
      maxScriptBytes,
      visited: state.visited,
      writtenPaths: state.writtenPaths,
      depth: depth + 1,
      maxDepth,
    });
    const isCode =
      forceCode ||
      (res.status === 'ok' &&
        (ANALYZER_CODE_SHEBANG_RE.test(res.content) || ANALYZER_CODE_EXT_RE.test(res.path)));
    const isDirectNativeBinary =
      kind === 'direct-path' && res.status === 'binary' && !ANALYZER_SCRIPT_EXT_RE.test(rawPath);

    const record = {
      kind,
      rawPath,
      path: res.path,
      status: res.status,
      verified: res.verified,
      reason: res.reason,
      content: res.content,
      isCode,
      isNativeBinary: isDirectNativeBinary,
      sourceLabel: seg.sourceLabel,
      depth,
      extraArgs,
    };
    seg.scripts.push(record);
    state.scripts.push(record);

    if (!res.verified && !isDirectNativeBinary) {
      if (res.status === 'too-deep') state.depthExceeded = true;
      addUnverified({
        kind: res.status === 'too-deep' ? 'too-deep' : 'script',
        status: res.status,
        label: rawPath,
        reason: res.reason,
        sourceLabel: seg.sourceLabel,
        depth,
        scriptKind: kind,
        rawPath,
      });
      return record;
    }

    if (res.status === 'ok' && !isCode) {
      recurse(res.content, {
        cwd: currentDir,
        scriptDir: dirname(res.path),
        sourceLabel: rawPath,
        fromEvalOrC: false,
        depth: depth + 1,
      });
    }
    return record;
  };

  const extractStaticEchoOrPrintf = (stageStr) => {
    const upWords = tokenizeBalancedWords(stageStr);
    const upRedir = extractRedirections(upWords);
    const upUnwrapped = unwrapSegment(upRedir.cleanWords);
    if (!upUnwrapped) return { kind: 'none', upRedir, upUnwrapped: null };
    if (upUnwrapped.cmd !== 'echo' && upUnwrapped.cmd !== 'printf') {
      return { kind: 'other', upRedir, upUnwrapped };
    }
    if (
      upRedir.inputFiles.length ||
      upRedir.hereStrings.length ||
      upRedir.processSubInputs.length ||
      upRedir.hasDanglingInput
    ) {
      return { kind: 'unverified', reason: 'piped text uses dynamic input redirection' };
    }
    const upRawArgs = upUnwrapped.rawArgs;
    let payloadArgs = upRawArgs;
    if (upUnwrapped.cmd === 'echo') {
      let idx = 0;
      let interpretEscapes = false;
      while (idx < upRawArgs.length && /^-[neE]+$/.test(unquoteShellWord(upRawArgs[idx]))) {
        if (unquoteShellWord(upRawArgs[idx]).includes('e')) interpretEscapes = true;
        idx++;
      }
      if (interpretEscapes) {
        return { kind: 'unverified', reason: 'echo -e escape sequences piped to interpreter cannot be statically verified' };
      }
      payloadArgs = upRawArgs.slice(idx);
    } else {
      if (!upRawArgs.length) return { kind: 'empty' };
      const fmt = unquoteShellWord(upRawArgs[0]);
      if (/\\(?:[0-7]|x|u|U)/.test(fmt)) {
        return { kind: 'unverified', reason: 'printf escape sequences piped to interpreter cannot be statically verified' };
      }
      if (/%[^%sn]/.test(fmt)) {
        return { kind: 'unverified', reason: 'printf formatting piped to interpreter cannot be statically verified' };
      }
    }
    for (const a of payloadArgs) {
      const exp = analyzeWordExpansion(a);
      if (exp.hasCmdSubst || exp.hasVarExp) {
        return { kind: 'unverified', reason: 'piped text contains shell expansion and cannot be statically determined' };
      }
    }
    return { kind: 'ok', text: payloadArgs.map(unquoteShellWord).join(' ') };
  };

  const inspectPipedToInterpreter = (seg, currentDir, isCodeRuntime) => {
    const label = `pipe -> ${seg.cmd}`;
    if (seg.upstreamStages.length === 2) {
      const midRedir = extractRedirections(tokenizeBalancedWords(seg.upstreamStages[1]));
      const midUnwrapped = unwrapSegment(midRedir.cleanWords);
      const isBase64Decode =
        midUnwrapped?.cmd === 'base64' &&
        !midRedir.inputFiles.length &&
        !midRedir.hereStrings.length &&
        !midRedir.processSubInputs.length &&
        !midRedir.hasHeredoc &&
        !midRedir.hasDanglingInput &&
        midUnwrapped.args.some((a) => a === '--decode' || /^-[A-Za-z]*[dD][A-Za-z]*$/.test(a)) &&
        midUnwrapped.args.every((a) => a === '-' || a.startsWith('-'));
      if (isBase64Decode) {
        const up = extractStaticEchoOrPrintf(seg.upstreamStages[0]);
        if (up.kind === 'ok') {
          const b64 = up.text.replace(/\s+/g, '');
          if (b64 && b64.length % 4 !== 1 && /^[A-Za-z0-9+/]+=*$/.test(b64)) {
            const decoded = Buffer.from(b64, 'base64').toString('utf8');
            if (decoded && !/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFD]/.test(decoded) && /[\x20-\x7E]/.test(decoded)) {
              seg.pipedText = decoded;
              if (isCodeRuntime) {
                seg.inlineCode = { runtime: seg.cmd, code: decoded, rawCode: decoded, hasCmdSubst: false };
              } else {
                seg.nestedCommands.push(decoded);
                recurse(decoded, { cwd: currentDir, sourceLabel: `${label} (base64)`, fromEvalOrC: false, depth: depth + 1 });
              }
              return;
            }
          }
        }
      }
      addUnverified({
        kind: 'dynamic-pipe',
        status: 'unverified',
        label,
        reason: 'piped text into interpreter cannot be statically determined',
        sourceLabel: seg.sourceLabel,
        depth,
      });
      return;
    }

    if (seg.upstreamStages.length !== 1) {
      addUnverified({
        kind: 'dynamic-pipe',
        status: 'unverified',
        label,
        reason: 'piped text into interpreter cannot be statically determined',
        sourceLabel: seg.sourceLabel,
        depth,
      });
      return;
    }

    const up = extractStaticEchoOrPrintf(seg.upstreamStages[0]);
    if (up.kind === 'empty') return;
    if (up.kind === 'unverified') {
      addUnverified({
        kind: 'dynamic-pipe',
        status: 'unverified',
        label,
        reason: up.reason,
        sourceLabel: seg.sourceLabel,
        depth,
      });
      return;
    }
    if (up.kind === 'ok') {
      seg.pipedText = up.text;
      if (isCodeRuntime) {
        seg.inlineCode = { runtime: seg.cmd, code: up.text, rawCode: up.text, hasCmdSubst: false };
      } else {
        seg.nestedCommands.push(up.text);
        recurse(up.text, { cwd: currentDir, sourceLabel: label, fromEvalOrC: false, depth: depth + 1 });
      }
      return;
    }
    if (up.kind === 'none') {
      addUnverified({
        kind: 'dynamic-pipe',
        status: 'unverified',
        label,
        reason: 'piped text into interpreter cannot be statically determined',
        sourceLabel: seg.sourceLabel,
        depth,
      });
      return;
    }

    const { upRedir, upUnwrapped } = up;
    // `cat <<'EOF' | bash` is handled by the heredoc scanner.
    if (upUnwrapped.cmd === 'cat' && upRedir.hasHeredoc && upUnwrapped.rawArgs.length === 0) {
      return;
    }

    if (upUnwrapped.cmd === 'cat' && upUnwrapped.rawArgs.length > 0) {
      const files = upUnwrapped.rawArgs.filter((a) => !unquoteShellWord(a).startsWith('-'));
      if (!files.length) {
        addUnverified({
          kind: 'dynamic-pipe',
          status: 'unverified',
          label,
          reason: 'piped cat input cannot be statically determined',
          sourceLabel: seg.sourceLabel,
          depth,
        });
        return;
      }
      for (const f of files) {
        inspectAndTrackScript(f, 'piped-cat', seg, currentDir, [], isCodeRuntime);
      }
      return;
    }

    addUnverified({
      kind: 'dynamic-pipe',
      status: 'unverified',
      label,
      reason: 'piped text into interpreter cannot be statically determined',
      sourceLabel: seg.sourceLabel,
      depth,
    });
  };

  const inspectInterpreterStdin = (seg, currentDir, isCodeRuntime) => {
    const r = seg.redirections;
    if (r.processSubInputs.length || r.hasDanglingInput) {
      addUnverified({
        kind: 'dynamic-stdin',
        status: 'unverified',
        label: `${seg.cmd} stdin`,
        reason: 'process substitution or dynamic stdin cannot be statically verified',
        sourceLabel: seg.sourceLabel,
        depth,
      });
    }
    for (const hs of r.hereStrings) {
      const exp = analyzeWordExpansion(hs);
      if (exp.hasCmdSubst || exp.hasVarExp) {
        addUnverified({
          kind: 'dynamic-herestring',
          status: 'unverified',
          label: `${seg.cmd} <<<`,
          reason: 'here-string contains shell expansion and cannot be statically verified',
          sourceLabel: seg.sourceLabel,
          depth,
        });
        continue;
      }
      const text = unquoteShellWord(hs);
      seg.hereStringTexts.push(text);
      if (isCodeRuntime) {
        seg.inlineCode = { runtime: seg.cmd, code: text, rawCode: hs, hasCmdSubst: false };
      } else {
        seg.nestedCommands.push(text);
        recurse(text, { cwd: currentDir, sourceLabel: `${seg.cmd} <<<`, fromEvalOrC: false, depth: depth + 1 });
      }
    }
    for (const inf of r.inputFiles) {
      inspectAndTrackScript(inf, 'stdin-redirect', seg, currentDir, [], isCodeRuntime);
    }
    if (seg.isPipedIn) {
      inspectPipedToInterpreter(seg, currentDir, isCodeRuntime);
    }
  };

  const analyzeStageWords = (
    words,
    stageText,
    currentDir,
    statementIndex,
    pipelineIndex,
    pipelineLength,
    upstreamStages,
    stageSourceLabel,
    stageDepth,
    stageFromEvalOrC,
    stageHeredocs = []
  ) => {
    if (!words.length) return currentDir;
    if (stageDepth > maxDepth) {
      state.depthExceeded = true;
      addUnverified({
        kind: 'too-deep',
        status: 'too-deep',
        label: stageSourceLabel || 'command',
        reason: `exceeds maximum inspection depth (${maxDepth})`,
        sourceLabel: stageSourceLabel,
        depth: stageDepth,
      });
      return currentDir;
    }

    const redir = extractRedirections(words);
    const assignments = [];
    const envMeta = { clean: false, unset: [] };
    const unwrapped = unwrapSegment(redir.cleanWords, assignments, envMeta);

    if (assignments.length) {
      for (const [k, v] of assignments) state.assignedVars.set(k, v);
    }
    recordWrittenFiles(unwrapped?.cmd || '', unwrapped?.rawArgs || [], redir.outputFiles, currentDir, state.writtenPaths);

    if (!unwrapped) {
      if (includeAssignments && (assignments.length || envMeta.clean || envMeta.unset.length)) {
        state.segments.push({
          cmd: '',
          rawCmd: '',
          rawToken: '',
          args: [],
          rawArgs: [],
          argv: [],
          wrappers: [],
          cwd: currentDir,
          nextCwd: currentDir,
          statementIndex,
          pipelineIndex,
          pipelineLength,
          isPipedIn: pipelineIndex > 0,
          upstreamStages,
          redirections: {
            inputFiles: redir.inputFiles,
            outputFiles: redir.outputFiles,
            hereStrings: redir.hereStrings,
            processSubInputs: redir.processSubInputs,
            hasHeredoc: redir.hasHeredoc,
            hasDanglingInput: redir.hasDanglingInput,
          },
          embeddedSubstitutions: stageText ? extractEmbeddedSubstitutions(stageText) : [],
          assignments,
          envClean: Boolean(envMeta.clean),
          envUnset: [...envMeta.unset],
          stageText,
          isAssignmentOnly: true,
          dynamicHead: {
            isDynamic: false,
            hasCmdSubst: false,
            hasVarExp: false,
            varName: null,
            assignedRhs: null,
            assignedRhsHasCmdSubst: false,
          },
          depth: stageDepth,
          sourceLabel: stageSourceLabel,
          fromEvalOrC: stageFromEvalOrC,
          scripts: [],
          inlineCode: null,
          nestedCommands: [],
          pipedText: null,
          hereStringTexts: [],
          heredocs: stageHeredocs,
        });
      }
      return currentDir;
    }

    const embeddedSubstitutions = stageText ? extractEmbeddedSubstitutions(stageText) : [];
    const dynamicHead = buildDynamicHeadInfo(unwrapped.rawToken, unwrapped.rawCmd, state.assignedVars);
    let nextCwd = currentDir;
    if (unwrapped.cmd === 'cd' && unwrapped.rawArgs[0]) {
      nextCwd = resolve(currentDir, expandHomePath(unquotePathWord(unwrapped.rawArgs[0])));
    }

    const seg = {
      cmd: unwrapped.cmd,
      rawCmd: unwrapped.rawCmd,
      rawToken: unwrapped.rawToken,
      args: unwrapped.args,
      rawArgs: unwrapped.rawArgs,
      argv: unwrapped.argv,
      wrappers: unwrapped.wrappers,
      cwd: currentDir,
      nextCwd,
      statementIndex,
      pipelineIndex,
      pipelineLength,
      isPipedIn: pipelineIndex > 0,
      upstreamStages,
      redirections: {
        inputFiles: redir.inputFiles,
        outputFiles: redir.outputFiles,
        hereStrings: redir.hereStrings,
        processSubInputs: redir.processSubInputs,
        hasHeredoc: redir.hasHeredoc,
        hasDanglingInput: redir.hasDanglingInput,
      },
      embeddedSubstitutions,
      assignments,
      envClean: unwrapped.envClean,
      envUnset: unwrapped.envUnset,
      stageText,
      isAssignmentOnly: false,
      dynamicHead,
      depth: stageDepth,
      sourceLabel: stageSourceLabel,
      fromEvalOrC: stageFromEvalOrC,
      scripts: [],
      inlineCode: null,
      nestedCommands: [],
      pipedText: null,
      hereStringTexts: [],
      heredocs: stageHeredocs,
    };
    state.segments.push(seg);

    const { cmd, rawCmd, rawArgs } = seg;

    if (cmd === 'cd') return nextCwd;

    if (cmd === 'eval' && rawArgs.length) {
      const evalCode = rawArgs.map(unquoteShellWord).join(' ');
      seg.nestedCommands.push(evalCode);
      recurse(evalCode, {
        cwd: currentDir,
        fromEvalOrC: true,
        sourceLabel: stageSourceLabel,
        depth: stageDepth + 1,
      });
      return nextCwd;
    }

    if (cmd === 'iex' || cmd === 'invoke-expression') {
      const payload = extractIexPayload(rawArgs);
      if (payload.kind === 'stdin') {
        inspectInterpreterStdin(seg, currentDir, false);
        return nextCwd;
      }
      if (payload.code) {
        seg.nestedCommands.push(payload.code);
        recurse(payload.code, {
          cwd: currentDir,
          fromEvalOrC: true,
          sourceLabel: stageSourceLabel || cmd,
          depth: stageDepth + 1,
        });
      }
      if (payload.kind === 'dynamic') {
        addUnverified({
          kind: 'dynamic-iex',
          status: 'unverified',
          label: cmd,
          reason: payload.reason,
          sourceLabel: stageSourceLabel,
          depth: stageDepth,
        });
      }
      return nextCwd;
    }

    if (cmd === 'start-process' || cmd === 'saps') {
      const sp = parseStartProcessArgs(rawArgs);
      const effectiveDir = sp.workingDir
        ? resolve(currentDir, expandHomePath(sp.workingDir))
        : currentDir;
      if (sp.filePath) {
        analyzeStageWords(
          [sp.filePath, ...sp.argTokens],
          '',
          effectiveDir,
          0,
          0,
          1,
          [],
          stageSourceLabel || cmd,
          stageDepth + 1,
          stageFromEvalOrC
        );
      }
      return nextCwd;
    }

    if (cmd === 'start' && !rawCmd.includes('/') && !rawCmd.includes('\\')) {
      const st = parseCmdStartArgs(rawArgs);
      const effectiveDir = st.workingDir
        ? resolve(currentDir, expandHomePath(st.workingDir))
        : currentDir;
      if (st.cmdTokens.length) {
        analyzeStageWords(
          st.cmdTokens,
          '',
          effectiveDir,
          0,
          0,
          1,
          [],
          stageSourceLabel || cmd,
          stageDepth + 1,
          stageFromEvalOrC
        );
      }
      return nextCwd;
    }

    if (cmd === 'call' && !rawCmd.includes('/') && !rawCmd.includes('\\')) {
      if (rawArgs.length) {
        const first = unquoteShellWord(rawArgs[0]);
        if (first && first !== '/?' && !first.startsWith(':')) {
          analyzeStageWords(
            rawArgs,
            '',
            currentDir,
            0,
            0,
            1,
            [],
            stageSourceLabel || cmd,
            stageDepth + 1,
            stageFromEvalOrC
          );
        }
      }
      return nextCwd;
    }

    if (cmd === 'find') {
      for (let j = 0; j < rawArgs.length; j++) {
        const flag = unquoteShellWord(rawArgs[j]);
        if (flag === '-exec' || flag === '-execdir' || flag === '-ok' || flag === '-okdir') {
          const execWords = [];
          j++;
          while (j < rawArgs.length) {
            const w = unquoteShellWord(rawArgs[j]);
            if (w === ';' || w === '+') break;
            execWords.push(rawArgs[j]);
            j++;
          }
          if (execWords.length) {
            analyzeStageWords(
              execWords,
              '',
              currentDir,
              0,
              0,
              1,
              [],
              stageSourceLabel || `find ${flag}`,
              stageDepth + 1,
              false
            );
          }
        }
      }
      return nextCwd;
    }

    if (cmd === 'ssh') {
      let j = 0;
      let afterDashDash = false;
      while (j < rawArgs.length) {
        const a = unquoteShellWord(rawArgs[j]);
        if (!afterDashDash && a === '--') {
          afterDashDash = true;
          j++;
          continue;
        }
        if (!afterDashDash && a.startsWith('-') && a.length > 1) {
          if (ANALYZER_SSH_VALUE_FLAGS.has(a)) j += 2;
          else j++;
          continue;
        }
        break;
      }
      const remoteArgs = j + 1 < rawArgs.length ? rawArgs.slice(j + 1) : [];
      if (remoteArgs.length) {
        const remoteCmd = remoteArgs.map((w) => unquoteCommandArg(w)).join(' ');
        seg.nestedCommands.push(remoteCmd);
        recurse(remoteCmd, {
          cwd: currentDir,
          sourceLabel: stageSourceLabel || 'ssh',
          fromEvalOrC: false,
          depth: stageDepth + 1,
        });
      }
      return nextCwd;
    }

    if (ANALYZER_SHELL_BINS.has(cmd)) {
      const codeArg = findShellCArg(rawArgs);
      if (codeArg) {
        const nestedCode = unquoteShellWord(codeArg);
        seg.nestedCommands.push(nestedCode);
        recurse(nestedCode, {
          cwd: currentDir,
          fromEvalOrC: true,
          sourceLabel: stageSourceLabel,
          depth: stageDepth + 1,
        });
        return nextCwd;
      }
      const scriptArg = findShellScriptArg(rawArgs);
      if (scriptArg) {
        inspectAndTrackScript(scriptArg, 'shell', seg, currentDir, [], false);
        return nextCwd;
      }
      inspectInterpreterStdin(seg, currentDir, false);
      return nextCwd;
    }

    if (ANALYZER_CMD_BINS.has(cmd)) {
      const action = findCmdAction(rawArgs);
      if (action.kind === 'command') {
        seg.nestedCommands.push(action.code);
        recurse(action.code, {
          cwd: currentDir,
          fromEvalOrC: true,
          sourceLabel: stageSourceLabel || `${cmd} ${action.flag}`,
          depth: stageDepth + 1,
        });
        return nextCwd;
      }
      inspectInterpreterStdin(seg, currentDir, false);
      return nextCwd;
    }

    if (ANALYZER_POWERSHELL_BINS.has(cmd)) {
      const action = findPowerShellAction(rawArgs);
      const effectiveDir = action.workingDir
        ? resolve(currentDir, expandHomePath(action.workingDir))
        : currentDir;

      if (action.kind === 'file') {
        inspectAndTrackScript(action.rawFile, 'powershell', seg, effectiveDir, action.rest || [], false);
        return nextCwd;
      }
      if (action.kind === 'command') {
        seg.nestedCommands.push(action.code);
        recurse(action.code, {
          cwd: effectiveDir,
          fromEvalOrC: true,
          sourceLabel: stageSourceLabel || `${cmd} -Command`,
          depth: stageDepth + 1,
        });
        return nextCwd;
      }
      if (action.kind === 'encoded-invalid') {
        addUnverified({
          kind: 'dynamic-encoded-command',
          status: 'unverified',
          label: `${cmd} -EncodedCommand`,
          reason: action.reason,
          sourceLabel: stageSourceLabel,
          depth: stageDepth,
        });
        return nextCwd;
      }
      if (action.kind === 'stdin') {
        if (!redir.inputFiles.length && !redir.hereStrings.length && !seg.isPipedIn && !redir.hasHeredoc) {
          addUnverified({
            kind: 'dynamic-stdin',
            status: 'unverified',
            label: `${cmd} stdin`,
            reason: 'interactive or dynamic PowerShell stdin cannot be statically verified',
            sourceLabel: stageSourceLabel,
            depth: stageDepth,
          });
          return nextCwd;
        }
      }
      inspectInterpreterStdin(seg, effectiveDir, false);
      return nextCwd;
    }

    if (cmd === 'source' || cmd === '.') {
      if (redir.processSubInputs.length) {
        addUnverified({
          kind: 'dynamic-stdin',
          status: 'unverified',
          label: `${cmd} <(...)`,
          reason: 'process substitution cannot be statically verified',
          sourceLabel: stageSourceLabel,
          depth: stageDepth,
        });
        return nextCwd;
      }
      if (rawArgs[0]) {
        inspectAndTrackScript(rawArgs[0], 'source', seg, currentDir, rawArgs.slice(1), false);
      }
      return nextCwd;
    }

    if (ANALYZER_CODE_RUNTIMES.has(cmd)) {
      const rt = findRuntimeScriptArg(cmd, rawArgs);
      if (rt) {
        if (rt.kind === 'eval') {
          const hasCmdSubst = Boolean(rt.rawCode && analyzeWordExpansion(rt.rawCode).hasCmdSubst);
          seg.inlineCode = { runtime: cmd, code: rt.code, rawCode: rt.rawCode || '', hasCmdSubst };
          if (hasCmdSubst) {
            addUnverified({
              kind: 'dynamic-inline-code',
              status: 'unverified',
              label: `${cmd} eval`,
              reason: 'command substitution in inline code cannot be statically verified',
              sourceLabel: stageSourceLabel,
              depth: stageDepth,
            });
          }
          return nextCwd;
        }
        inspectAndTrackScript(rt.rawFile || rt.file, 'runtime', seg, currentDir, rt.rest || [], true);
        return nextCwd;
      }
      inspectInterpreterStdin(seg, currentDir, true);
      return nextCwd;
    }

    if (
      !dynamicHead.isDynamic &&
      !ANALYZER_SYSTEM_BIN_PREFIX_RE.test(rawCmd) &&
      (rawCmd.includes('/') || rawCmd.includes('\\') || rawCmd.startsWith('~'))
    ) {
      inspectAndTrackScript(rawCmd, 'direct-path', seg, currentDir, rawArgs, false);
    }

    return nextCwd;
  };

  const { strippedCommand, heredocs } = extractHeredocs(command);
  const analyzedHeredocs = heredocs.map((hd) => {
    const target = inspectHeredocTarget(hd.headerLine);
    const isNonExec =
      (ANALYZER_NON_EXEC_HEREDOC_CMDS.has(target.cmd) && !target.pipedToExec) ||
      ((target.cmd === 'cat' || target.cmd === 'tee') &&
        Boolean(target.targetFile) &&
        ANALYZER_NON_EXEC_HEREDOC_EXT_RE.test(target.targetFile) &&
        !target.pipedToExec) ||
      (hd.quoted && target.cmd === 'cat' && !target.targetFile && !target.isPiped && !target.inCommandSubst);
    const isCode =
      ANALYZER_CODE_RUNTIMES.has(target.cmd) ||
      (Boolean(target.targetFile) && ANALYZER_CODE_EXT_RE.test(target.targetFile)) ||
      ANALYZER_CODE_SHEBANG_RE.test(hd.body);
    return {
      ...hd,
      ...target,
      isCode,
      isNonExec,
      sourceLabel,
      depth,
    };
  });
  for (const hd of analyzedHeredocs) state.heredocs.push(hd);
  let heredocCursor = 0;

  const joined = joinLineContinuations(strippedCommand);
  let currentDir = cwd;

  const statements = splitStatements(joined);
  for (let stmtIdx = 0; stmtIdx < statements.length; stmtIdx++) {
    const stages = splitPipeline(statements[stmtIdx]);
    for (let sIdx = 0; sIdx < stages.length; sIdx++) {
      const stage = stages[sIdx];
      if (stage.startsWith('(') && stage.endsWith(')')) {
        recurse(stage.slice(1, -1), {
          cwd: currentDir,
          fromEvalOrC: false,
          sourceLabel,
          depth: depth + 1,
        });
        continue;
      }

      const words = tokenizeBalancedWords(stage);
      if (!words.length) continue;
      const stageRedir = extractRedirections(words);
      const stageHeredocs = [];
      if (stageRedir.hasHeredoc && heredocCursor < analyzedHeredocs.length) {
        stageHeredocs.push(analyzedHeredocs[heredocCursor++]);
      }

      currentDir = analyzeStageWords(
        words,
        stage,
        currentDir,
        stmtIdx,
        sIdx,
        stages.length,
        sIdx > 0 ? stages.slice(0, sIdx) : [],
        sourceLabel,
        depth,
        fromEvalOrC,
        stageHeredocs
      );

      for (const sub of extractEmbeddedSubstitutions(stage)) {
        recurse(sub, {
          cwd: currentDir,
          fromEvalOrC: false,
          sourceLabel,
          depth: depth + 1,
        });
      }
    }
  }

  for (const hd of analyzedHeredocs) {
    if (hd.isNonExec) continue;
    const label = hd.targetFile || 'heredoc';
    const feedsInterpreter =
      hd.pipedToExec ||
      ANALYZER_SHELL_BINS.has(hd.cmd) ||
      ANALYZER_CMD_BINS.has(hd.cmd) ||
      ANALYZER_POWERSHELL_BINS.has(hd.cmd) ||
      ANALYZER_CODE_RUNTIMES.has(hd.cmd);
    if (!hd.quoted && feedsInterpreter && /(?:\$|`)/.test(hd.body)) {
      addUnverified({
        kind: 'dynamic-heredoc',
        status: 'unverified',
        label,
        reason: 'unquoted heredoc with shell expansion fed to interpreter',
        sourceLabel,
        depth,
      });
      continue;
    }
    if (!hd.isCode) {
      recurse(hd.body, {
        cwd: currentDir,
        sourceLabel: label,
        fromEvalOrC: false,
        depth: depth + 1,
      });
    }
  }

  return {
    segments: state.segments,
    heredocs: state.heredocs,
    scripts: state.scripts,
    unverified: state.unverified,
    writtenPaths: [...state.writtenPaths],
    depthExceeded: state.depthExceeded,
  };
}
