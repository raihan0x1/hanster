// Shared I/O and shell-parsing helpers for Hanster Suite hooks (Claude Code, Codex, Antigravity, OpenCode).
// Fail-open on malformed stdin or internal error so a hook defect never bricks unrelated work.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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

export function dropRedirects(tokens) {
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

const WIN_PATH_RE = /^(?:[A-Za-z]:\\|\\\\|\.\.?\\)/;

function stripOuterQuotes(word) {
  if (
    word.length >= 2 &&
    ((word[0] === '"' && word[word.length - 1] === '"') || (word[0] === "'" && word[word.length - 1] === "'"))
  ) {
    return word.slice(1, -1);
  }
  return null;
}

// Unquote a shell word once while preserving Windows drive/UNC/relative backslashes (which POSIX unescaping would strip).
export function unquotePathWord(word, platform = process.platform) {
  if (!word) return '';
  const inner = stripOuterQuotes(word);
  if (platform === 'win32') return inner ?? word;
  if (WIN_PATH_RE.test(word)) return word;
  if (inner !== null && WIN_PATH_RE.test(inner)) return inner;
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

// Note: other guards still parse POSIX-style command syntax; only guard-install-isolation.mjs understands PowerShell `$env:` assignments.
export function isShellTool(toolName) {
  return /^(Bash|PowerShell|run_command)$/i.test(toolName);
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
