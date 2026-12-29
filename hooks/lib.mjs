// Shared I/O and shell-parsing helpers for Hanster Suite hooks (Claude Code, Codex, Antigravity, OpenCode).
// Fail-open on malformed stdin or internal error so a hook defect never bricks unrelated work.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function safeRealPath(filePath) {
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

// Returns true when metaUrl refers to the current process entry point, resolving symlinks safely.
export function isMainModule(metaUrl, argv1 = process.argv[1]) {
  if (!metaUrl || !argv1) return false;
  try {
    const modPath = typeof metaUrl === 'string' && metaUrl.startsWith('file:')
      ? fileURLToPath(metaUrl)
      : String(metaUrl);
    return safeRealPath(argv1) === safeRealPath(modPath);
  } catch {
    return false;
  }
}

export function readHookPayload() {
  try {
    const raw = readFileSync(0, 'utf8').trim();
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function isCodexClient(payload, env = process.env, argv = process.argv) {
  const clientIdx = Array.isArray(argv) ? argv.indexOf('--client') : -1;
  if (clientIdx >= 0 && argv[clientIdx + 1]) {
    if (argv[clientIdx + 1] === 'codex') return true;
    if (argv[clientIdx + 1] === 'claude') return false;
  }
  if (env.HANSTER_HOOK_CLIENT === 'codex') return true;
  if (env.HANSTER_HOOK_CLIENT === 'claude') return false;
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return true;
  if (payload && typeof payload === 'object') {
    if ('codex_thread_id' in payload) return true;
    if (typeof payload.transcript_path === 'string') {
      if (/(^|[\\/])\.codex([\\/]|$)/i.test(payload.transcript_path)) return true;
      if (/(^|[\\/])\.claude([\\/]|$)/i.test(payload.transcript_path)) return false;
    }
  }
  // Check positive Claude Code env before falling back to CODEX_HOME, which multi-agent users often export globally.
  if (env.CLAUDE_PROJECT_DIR || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDECODE) return false;
  if (env.CODEX_HOME) return true;
  return false;
}

export function parseEvent(payload, env = process.env) {
  if (!payload || typeof payload !== 'object') return null;
  const isAntigravity =
    'toolCall' in payload ||
    'workspacePaths' in payload ||
    'conversationId' in payload ||
    'artifactDirectoryPath' in payload;

  if (isAntigravity) {
    const tc = payload.toolCall || {};
    const args = tc.args || {};
    return {
      isAntigravity: true,
      isCodex: false,
      toolName: String(tc.name || ''),
      command: typeof args.CommandLine === 'string' ? args.CommandLine : '',
      filePath:
        typeof args.Path === 'string'
          ? args.Path
          : typeof args.AbsolutePath === 'string'
            ? args.AbsolutePath
            : typeof args.TargetFile === 'string'
              ? args.TargetFile
              : typeof args.SearchPath === 'string'
                ? args.SearchPath
                : '',
      globPattern: '',
      cwd:
        typeof payload.cwd === 'string' && payload.cwd
          ? payload.cwd
          : Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]
            ? String(payload.workspacePaths[0])
            : process.cwd(),
    };
  }

  const input = payload.tool_input || {};
  const filePath =
    typeof input.file_path === 'string' && input.file_path
      ? input.file_path
      : typeof input.path === 'string' && input.path
        ? input.path
        : '';
  return {
    isAntigravity: false,
    isCodex: isCodexClient(payload, env),
    toolName: String(payload.tool_name || ''),
    command: typeof input.command === 'string' ? input.command : '',
    filePath,
    globPattern: typeof input.glob === 'string' ? input.glob : '',
    cwd: typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd(),
  };
}

export function splitShellSegments(command) {
  const segments = [];
  let buf = '';
  let inSingle = false;
  let inAnsiSingle = false;
  let inDouble = false;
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
    if (!inSingle && !inDouble) {
      // Only skip full-line leading comments with no command/substitution closers or double quotes on the line (fail-closed).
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
        if (buf.trim()) segments.push(buf.trim());
        buf = '';
        atLineStart = ch === '\n';
        continue;
      }
      // Pipes, background jobs, and subshells each start a new command; `2>&1`, `&>` and `>|` are redirects.
      const isRedirect = command[i - 1] === '>' || (ch === '&' && next === '>');
      if ((ch === '&' || ch === '|') && !isRedirect) {
        if (buf.trim()) segments.push(buf.trim());
        buf = '';
        if (next === ch) i++;
        atLineStart = false;
        continue;
      }
      if (ch === '(' || ch === ')' || ch === '`') {
        if (buf.trim()) segments.push(buf.trim());
        buf = '';
        atLineStart = false;
        continue;
      }
    }
    buf += ch;
    if (ch !== ' ' && ch !== '\t') atLineStart = false;
  }
  if (buf.trim()) segments.push(buf.trim());
  return segments;
}

const TRANSPARENT_WRAPPERS = new Set([
  'sudo', 'env', 'command', 'exec', 'time', 'timeout', 'nice', 'nohup', 'xargs',
]);
const RTK_PASSTHROUGH_SUBCOMMANDS = new Set(['bypass', 'proxy', 'err', 'summary']);
const SHELL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!']);
const WRAPPER_OPTION_WITH_VALUE = /^-[A-Za-z]*[uUgCsIa]$/;

// An absolute path, quotes, or a leading backslash still run the same program.
function commandName(token) {
  return token.replace(/^['"\\]+|['"]+$/g, '').replace(/^.*\//, '');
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

export function unwrapCommandTokens(quotedTokens) {
  const rawTokens = dropRedirects(quotedTokens);
  let i = 0;
  while (i < rawTokens.length) {
    const tok = commandName(rawTokens[i]);
    if (SHELL_KEYWORDS.has(rawTokens[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[i])) {
      i++;
      continue;
    }
    if (tok === 'rtk') {
      i++;
      while (i < rawTokens.length && unquoteShellWord(rawTokens[i]).startsWith('-')) i++;
      const sub = i < rawTokens.length ? commandName(rawTokens[i]) : '';
      if (RTK_PASSTHROUGH_SUBCOMMANDS.has(sub)) {
        i++;
        continue;
      }
      if (sub === 'run') {
        i++;
        while (i < rawTokens.length) {
          const rawArg = rawTokens[i];
          const outer = stripOuterQuotes(rawArg);
          const splitSource = outer ?? rawArg;
          const arg = unquoteShellWord(rawArg);
          if (arg === '--') {
            i++;
            break;
          }
          if ((arg === '-c' || arg === '--command') && rawTokens[i + 1]) {
            return ['sh', '-c', rawTokens[i + 1]];
          }
          if (splitSource.startsWith('--command=')) {
            return ['sh', '-c', splitSource.slice('--command='.length)];
          }
          if (splitSource.startsWith('-c') && splitSource.length > 2) {
            return ['sh', '-c', splitSource[2] === '=' ? splitSource.slice(3) : splitSource.slice(2)];
          }
          if (arg === '--shell') {
            i += 2;
            continue;
          }
          if (arg.startsWith('-')) {
            i++;
            continue;
          }
          break;
        }
        continue;
      }
      continue;
    }
    if (TRANSPARENT_WRAPPERS.has(tok)) {
      i++;
      while (i < rawTokens.length && /^(-|\d+(\.\d+)?[smhd]?$)/.test(rawTokens[i])) {
        i += WRAPPER_OPTION_WITH_VALUE.test(rawTokens[i]) ? 2 : 1;
      }
      continue;
    }
    break;
  }
  const rest = rawTokens.slice(i);
  if (rest.length) rest[0] = commandName(rest[0]);
  return rest;
}

export const SHELL_WORD_RE = /(?:'[^']*'|"(?:\\.|[^"\\])*"|\\[\s\S]?|[^\s'"\\])+/g;

export function tokenizeShellWords(segment) {
  return segment.match(SHELL_WORD_RE) || [];
}

export function unquoteShellWord(word) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    const next = word[i + 1];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      if (!inDouble || next === '$' || next === '`' || next === '"' || next === '\\' || next === '\n') {
        escaped = true;
        continue;
      }
      out += ch;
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
    out += ch;
  }
  return out;
}

// Matches Windows-style paths (drive letters, UNC, relative .\ / ..\, PowerShell $env:NAME\, CMD %VAR%\, or home-var with backslash).
const WIN_PATH_RE =
  /^(?:[A-Za-z]:\\|[A-Za-z]:\/[^\n]*\\|\\\\|\.\.?\\|\$(?:env:[A-Za-z_][A-Za-z0-9_]*|\{env:[^}]+\})\\|%[A-Za-z_][A-Za-z0-9_()]*%\\|(?:~|\$(?:HOME|USERPROFILE)|\$\{(?:HOME|USERPROFILE)\})\\)/i;

function stripOuterQuotes(word) {
  if (
    word.length >= 2 &&
    ((word[0] === '"' && word[word.length - 1] === '"') || (word[0] === "'" && word[word.length - 1] === "'"))
  ) {
    return word.slice(1, -1);
  }
  return null;
}

function stripQuotesPreservingWinBackslash(word) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '\\' && !inSingle && !inDouble && word[i + 1] === ' ') {
      out += ' ';
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

// Unquote a shell word once while preserving Windows-style path backslashes (drive, UNC, relative, $env:NAME\, %VAR%\, home\)
// and still unescaping POSIX escapes such as `foo\ bar`.
export function unquotePathWord(word, platform = process.platform) {
  if (!word) return '';
  const inner = stripOuterQuotes(word);
  if (platform === 'win32') return inner ?? word;
  if (WIN_PATH_RE.test(word)) return word.replace(/(?<!\\)\\ /g, ' ');
  if (inner !== null && WIN_PATH_RE.test(inner)) return inner;
  if (inner === null && (word.includes('"') || word.includes("'"))) {
    const unquotedWin = stripQuotesPreservingWinBackslash(word);
    if (WIN_PATH_RE.test(unquotedWin)) return unquotedWin;
  }
  return unquoteShellWord(word);
}

const SHELL_LONG_OPT_WITH_VALUE = new Set(['--rcfile', '--init-file']);

export function findShellCArg(args) {
  let hasC = false;
  for (let i = 0; i < args.length; i++) {
    const a = unquoteShellWord(args[i]);
    if (a === '--' || a === '-') {
      return hasC && i + 1 < args.length ? args[i + 1] : null;
    }
    if (!a.startsWith('-') && !a.startsWith('+')) {
      return hasC ? args[i] : null;
    }
    if (a.startsWith('--')) {
      if (SHELL_LONG_OPT_WITH_VALUE.has(a)) i++;
      continue;
    }
    const flags = a.slice(1);
    if (a.startsWith('-') && flags.includes('c')) hasC = true;
    if (/[oO]/.test(flags)) i++;
  }
  return null;
}

const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);

export function parseGitInvocation(tokens, baseDir, resolveDir = (dir, base) => resolve(base, dir)) {
  if (tokens[0] !== 'git') return null;
  let gitCwd = baseDir;
  let workTree = '';
  let idx = 1;
  while (idx < tokens.length) {
    const rawTok = tokens[idx];
    const outer = stripOuterQuotes(rawTok);
    const splitSource = outer ?? rawTok;
    const eqIdx = splitSource.indexOf('=');
    const optName = eqIdx > 0 ? unquotePathWord(splitSource.slice(0, eqIdx)) : unquotePathWord(rawTok);
    if (!optName.startsWith('-')) break;
    if (optName === '--' && eqIdx < 0) {
      idx++;
      break;
    }
    if (optName === '-C' && eqIdx < 0 && tokens[idx + 1]) {
      gitCwd = resolveDir(unquotePathWord(tokens[idx + 1]), gitCwd) || gitCwd;
      idx += 2;
      continue;
    }
    if (optName === '-C' && eqIdx > 0) {
      const rawDir = unquotePathWord(splitSource.slice(eqIdx + 1));
      if (rawDir) gitCwd = resolveDir(rawDir, gitCwd) || gitCwd;
      idx++;
      continue;
    }
    if (optName.startsWith('-C') && optName.length > 2 && eqIdx < 0) {
      const rawDir = unquotePathWord(splitSource.slice(2));
      if (rawDir) gitCwd = resolveDir(rawDir, gitCwd) || gitCwd;
      idx++;
      continue;
    }
    if (optName === '--work-tree' && eqIdx < 0 && tokens[idx + 1]) {
      workTree = resolveDir(unquotePathWord(tokens[idx + 1]), gitCwd) || workTree;
      idx += 2;
      continue;
    }
    if (optName === '--work-tree' && eqIdx > 0) {
      const rawDir = unquotePathWord(splitSource.slice(eqIdx + 1));
      if (rawDir) workTree = resolveDir(rawDir, gitCwd) || workTree;
      idx++;
      continue;
    }
    idx += eqIdx < 0 && GIT_OPTIONS_WITH_VALUE.has(optName) ? 2 : 1;
  }
  const subcommand = idx < tokens.length ? unquotePathWord(tokens[idx]) : '';
  const rest = idx < tokens.length ? tokens.slice(idx + 1).map((t) => unquotePathWord(t)) : [];
  return { gitCwd, workTree, subcommand, rest };
}

export function isShellTool(toolName) {
  return /^(Bash|run_command)$/i.test(toolName);
}

export function isFileTool(toolName) {
  return /^(Read|Write|Edit|MultiEdit|Grep|read_file|write_file|edit_file|view_file|grep_search|write_to_file|replace_file_content|multi_replace_file_content)$/i.test(
    toolName
  );
}

export function emitDeny(isAntigravity, reason) {
  if (isAntigravity) {
    process.stdout.write(`${JSON.stringify({ decision: 'deny', reason })}\n`);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })}\n`
  );
}

// Only Claude Code reliably shows a hook confirmation. Codex does not support PreToolUse "ask", OpenCode
// plugins can only block, and Antigravity auto-approves force_ask under --dangerously-skip-permissions.
export function denyInsteadOfAsk(reason) {
  return `${reason} This agent cannot show a confirmation prompt, so do not retry or work around it: ask the user to run the command themselves.`;
}

export function emitAsk(ev, reason) {
  if (ev?.isAntigravity || ev?.isCodex) {
    emitDeny(ev.isAntigravity, denyInsteadOfAsk(reason));
    return;
  }
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: reason,
      },
    })}\n`
  );
}

export function emitAllow() {
  process.stdout.write('{}\n');
}

export function emitSessionContext(isAntigravity, text) {
  if (!text) {
    process.stdout.write('{}\n');
    return;
  }
  if (isAntigravity) {
    process.stdout.write(
      `${JSON.stringify({
        injectSteps: [{ systemMessage: { systemMessage: text } }],
      })}\n`
    );
    return;
  }
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: text,
      },
    })}\n`
  );
}

// --- Generic shell command & script analysis helpers shared across guard hooks ---

const DEFAULT_MAX_DEPTH = 3;
const DEFAULT_MAX_SCRIPT_BYTES = 256 * 1024;

const ANALYZER_SHELL_BINS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const ANALYZER_POWERSHELL_BINS = new Set(['pwsh', 'powershell']);
const ANALYZER_CODE_RUNTIMES = new Set(['node', 'bun', 'deno', 'tsx', 'python', 'python3', 'ruby', 'perl']);
const ANALYZER_NPX_BINS = new Set(['npx', 'bunx', 'pnpx']);
const ANALYZER_TRANSPARENT_WRAPPERS = new Set([
  'sudo', 'env', 'command', 'exec', 'time', 'timeout', 'nice', 'nohup', 'xargs', 'parallel', 'setsid',
]);
const ANALYZER_WRAPPER_OPT_WITH_VALUE =
  /^-[A-Za-z]*[uUgCsIa]$|^--(?:unset|chdir|split-string|user|group|signal|kill-after|max-args|max-procs|replace)$/;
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
const ANALYZER_NON_EXEC_HEREDOC_CMDS = new Set([
  'git', 'gh', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'jq', 'sort', 'wc', 'diff',
  'tr', 'cut', 'head', 'tail', 'pgrep', 'pkill', 'echo', 'printf',
]);
const ANALYZER_NON_EXEC_HEREDOC_EXT_RE = /\.(?:md|markdown|txt|rst|json|ya?ml|toml|csv|html?|css|svg|xml)$/i;
const ANALYZER_SCRIPT_EXT_RE = /\.(?:sh|bash|zsh|ksh|dash|ps1|psm1|cmd|bat|[cm]?js|[cm]?tsx?|py|rb|pl)$/i;
const ANALYZER_CODE_EXT_RE = /\.(?:[cm]?js|[cm]?tsx?|py|rb|pl)$/i;
const ANALYZER_CODE_SHEBANG_RE = /^#![^\n]*\b(?:node|bun|deno|tsx|python3?|ruby|perl)\b/;
const ANALYZER_SYSTEM_BIN_PREFIX_RE = /^(?:\/(?:usr\/(?:local\/)?)?s?bin\/|\/opt\/homebrew\/bin\/)/;
const ANALYZER_IGNORE_DEV_PATH_RE = /^\/dev\/(?:null|stdout|stderr|tty|stdin|fd\/\d+)$/;
const ANALYZER_SPAWN_CALL_NAMES = new Set([
  'spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync',
  'Command', 'Popen', 'run', 'call', 'check_call', 'check_output', 'system', 'popen',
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

function makeUnwrapped(rawToken, rawCmd, cmd, rawArgs, wrappers) {
  const args = rawArgs.map((a) => unquotePathWord(a));
  return { rawToken, rawCmd, cmd, args, rawArgs, argv: [cmd, ...args], wrappers };
}

function unwrapPackageRunner(rawArgs, wrappers) {
  let i = 0;
  while (i < rawArgs.length) {
    const arg = unquoteShellWord(rawArgs[i]);
    if (arg === '--') {
      i++;
      break;
    }
    if ((arg === '-c' || arg === '--call') && rawArgs[i + 1]) {
      return makeUnwrapped('sh', 'sh', 'sh', ['-c', rawArgs[i + 1]], wrappers);
    }
    if (arg.startsWith('--call=')) {
      return makeUnwrapped('sh', 'sh', 'sh', ['-c', arg.slice('--call='.length)], wrappers);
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
  return makeUnwrapped(rawToken, rawPkg, normalizeBinName(stripPackageVersion(rawPkg)), rawArgs.slice(i + 1), wrappers);
}

// Strips shell keywords, leading assignments, and transparent/package wrappers (sudo, env, command, exec, time, timeout,
// nice, nohup, xargs, parallel, setsid, stdbuf, script, rtk, npx/bunx/pnpx/pnpm dlx/yarn dlx/npm exec) from clean words.
export function unwrapSegment(cleanWords, assignmentsOut = null) {
  const rawTokens = cleanWords;
  const wrappers = [];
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
      wrappers.push('rtk');
      let subIdx = i + 1;
      while (subIdx < rawTokens.length && unquoteShellWord(rawTokens[subIdx]).startsWith('-')) subIdx++;
      const sub = subIdx < rawTokens.length ? normalizeBinName(unquotePathWord(rawTokens[subIdx])) : '';
      if (sub === 'run') {
        const delegated = unwrapCommandTokens(rawTokens.slice(i));
        if (!delegated.length) return null;
        if (delegated[0] === 'sh' && delegated[1] === '-c') {
          return makeUnwrapped('sh', 'sh', 'sh', delegated.slice(1), wrappers);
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
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', rawTokens[j + 1]], wrappers);
          }
          if (a.startsWith('--command=')) {
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', a.slice('--command='.length)], wrappers);
          }
          if (a.startsWith('-c') && a.length > 2) {
            return makeUnwrapped('sh', 'sh', 'sh', ['-c', a.slice(2)], wrappers);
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
      return unwrapPackageRunner(rawTokens.slice(i + 1), wrappers);
    }
    if ((tok === 'pnpm' || tok === 'yarn') && rawTokens[i + 1] && unquoteShellWord(rawTokens[i + 1]) === 'dlx') {
      wrappers.push(`${tok} dlx`);
      return unwrapPackageRunner(rawTokens.slice(i + 2), wrappers);
    }
    if (tok === 'npm' && rawTokens[i + 1] && unquoteShellWord(rawTokens[i + 1]) === 'exec') {
      wrappers.push('npm exec');
      return unwrapPackageRunner(rawTokens.slice(i + 2), wrappers);
    }
    break;
  }
  if (i >= rawTokens.length) return null;
  const rawToken = rawTokens[i];
  const rawCmd = unquotePathWord(rawToken);
  return makeUnwrapped(rawToken, rawCmd, normalizeBinName(rawCmd), rawTokens.slice(i + 1), wrappers);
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
        (ANALYZER_SHELL_BINS.has(u.cmd) || ANALYZER_POWERSHELL_BINS.has(u.cmd) || ANALYZER_CODE_RUNTIMES.has(u.cmd))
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
      if (SHELL_LONG_OPT_WITH_VALUE.has(a)) i++;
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
        code: rest.map((w) => unquotePathWord(w)).join(' '),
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
        code: cmdRawArgs.map((w) => unquotePathWord(w)).join(' '),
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
      if (!b64 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) {
        return { kind: 'encoded-invalid', rawArg, reason: 'cannot decode -EncodedCommand payload', workingDir };
      }
      const buf = Buffer.from(b64, 'base64');
      if (!buf.length || buf.length % 2 !== 0) {
        return { kind: 'encoded-invalid', rawArg, reason: 'cannot decode -EncodedCommand payload', workingDir };
      }
      const decoded = buf.toString('utf16le').replace(/\0+$/, '').trim();
      if (!decoded) {
        return { kind: 'encoded-invalid', rawArg, reason: 'empty -EncodedCommand payload', workingDir };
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
      code: rest.map((w) => unquotePathWord(w)).join(' '),
      hasCmdSubst: rest.some((w) => analyzeWordExpansion(w).hasCmdSubst),
      workingDir,
    };
  }
  return { kind: 'none', workingDir };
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
export function extractCodeCalls(code) {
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
      if (ANALYZER_SPAWN_CALL_NAMES.has(ident)) {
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
  const isDynamic = (hasCmdSubst || hasVarExp) && !isHomeStaticPath;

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

  const inspectPipedToInterpreter = (seg, currentDir, isCodeRuntime) => {
    const label = `pipe -> ${seg.cmd}`;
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

    const upWords = tokenizeBalancedWords(seg.upstreamStages[0]);
    const upRedir = extractRedirections(upWords);
    const upUnwrapped = unwrapSegment(upRedir.cleanWords);
    if (!upUnwrapped) {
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

    // `cat <<'EOF' | bash` is handled by the heredoc scanner.
    if (upUnwrapped.cmd === 'cat' && upRedir.hasHeredoc && upUnwrapped.rawArgs.length === 0) {
      return;
    }

    if (upUnwrapped.cmd === 'echo' || upUnwrapped.cmd === 'printf') {
      if (
        upRedir.inputFiles.length ||
        upRedir.hereStrings.length ||
        upRedir.processSubInputs.length ||
        upRedir.hasDanglingInput
      ) {
        addUnverified({
          kind: 'dynamic-pipe',
          status: 'unverified',
          label,
          reason: 'piped text uses dynamic input redirection',
          sourceLabel: seg.sourceLabel,
          depth,
        });
        return;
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
          addUnverified({
            kind: 'dynamic-pipe',
            status: 'unverified',
            label,
            reason: 'echo -e escape sequences piped to interpreter cannot be statically verified',
            sourceLabel: seg.sourceLabel,
            depth,
          });
          return;
        }
        payloadArgs = upRawArgs.slice(idx);
      } else {
        if (!upRawArgs.length) return;
        const fmt = unquoteShellWord(upRawArgs[0]);
        if (/\\(?:[0-7]|x|u|U)/.test(fmt)) {
          addUnverified({
            kind: 'dynamic-pipe',
            status: 'unverified',
            label,
            reason: 'printf escape sequences piped to interpreter cannot be statically verified',
            sourceLabel: seg.sourceLabel,
            depth,
          });
          return;
        }
        if (/%[^%sn]/.test(fmt)) {
          addUnverified({
            kind: 'dynamic-pipe',
            status: 'unverified',
            label,
            reason: 'printf formatting piped to interpreter cannot be statically verified',
            sourceLabel: seg.sourceLabel,
            depth,
          });
          return;
        }
      }

      for (const a of payloadArgs) {
        const exp = analyzeWordExpansion(a);
        if (exp.hasCmdSubst || exp.hasVarExp) {
          addUnverified({
            kind: 'dynamic-pipe',
            status: 'unverified',
            label,
            reason: 'piped text contains shell expansion and cannot be statically determined',
            sourceLabel: seg.sourceLabel,
            depth,
          });
          return;
        }
      }

      const staticText = payloadArgs.map(unquoteShellWord).join(' ');
      seg.pipedText = staticText;
      if (isCodeRuntime) {
        seg.inlineCode = { runtime: seg.cmd, code: staticText, rawCode: staticText, hasCmdSubst: false };
      } else {
        seg.nestedCommands.push(staticText);
        recurse(staticText, { cwd: currentDir, sourceLabel: label, fromEvalOrC: false, depth: depth + 1 });
      }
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
    const unwrapped = unwrapSegment(redir.cleanWords, assignments);

    if (assignments.length) {
      for (const [k, v] of assignments) state.assignedVars.set(k, v);
    }
    recordWrittenFiles(unwrapped?.cmd || '', unwrapped?.rawArgs || [], redir.outputFiles, currentDir, state.writtenPaths);

    if (!unwrapped) return currentDir;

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
        const remoteCmd = remoteArgs.map((w) => unquotePathWord(w)).join(' ');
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
