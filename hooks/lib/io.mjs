// Shared I/O, client detection, and response helpers for Hanster Suite hooks (Claude Code, Codex, Antigravity, OpenCode).
//
// Fail-open vs fail-closed contract per hook:
// - hooks/session-context.mjs:       Fail-open (`{}`) on empty/malformed stdin or internal error (advisory codebase map only).
// - hooks/guard-secrets.mjs:         Fail-open (`{}`) on empty/malformed stdin or internal error so a hook defect never bricks unrelated work.
// - hooks/guard-delete-outside.mjs:  Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-protected-push.mjs:  Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-install-isolation.mjs: Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-wsl-disk.mjs:          Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-headless-agents.mjs: Fail-closed on empty/malformed stdin or internal error; unreadable scripts stop only when an agent run is visible
//                                    (asks on Claude Code, denies on Codex/Antigravity, and emits a dual-client deny+ask payload when client
//                                    identity is unknown so Antigravity honors `decision: "deny"` while Claude Code reads `hookSpecificOutput`).
// - hooks/opencode-guards.mjs:       Runs the six PreToolUse guards in-process (throws to deny); unexpected wrapper errors fail open.
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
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

// Detects the active agent client from explicit CLI flags or environment variables, or returns null when ambiguous.
export function detectExplicitClient(env = process.env, argv = process.argv) {
  const clientIdx = Array.isArray(argv) ? argv.indexOf('--client') : -1;
  if (clientIdx >= 0 && argv[clientIdx + 1]) {
    const flag = argv[clientIdx + 1];
    if (flag === 'codex' || flag === 'claude' || flag === 'antigravity') return flag;
  }
  if (
    env.HANSTER_HOOK_CLIENT === 'codex' ||
    env.HANSTER_HOOK_CLIENT === 'claude' ||
    env.HANSTER_HOOK_CLIENT === 'antigravity'
  ) {
    return env.HANSTER_HOOK_CLIENT;
  }
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return 'codex';
  // Check positive Claude Code env before falling back to CODEX_HOME, which multi-agent users often export globally.
  if (env.CLAUDE_PROJECT_DIR || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDECODE) return 'claude';
  if (env.CODEX_HOME) return 'codex';
  return null;
}

export function isCodexClient(payload, env = process.env, argv = process.argv) {
  const clientIdx = Array.isArray(argv) ? argv.indexOf('--client') : -1;
  if (clientIdx >= 0 && argv[clientIdx + 1]) {
    if (argv[clientIdx + 1] === 'codex') return true;
    if (argv[clientIdx + 1] === 'claude' || argv[clientIdx + 1] === 'antigravity') return false;
  }
  if (env.HANSTER_HOOK_CLIENT === 'codex') return true;
  if (env.HANSTER_HOOK_CLIENT === 'claude' || env.HANSTER_HOOK_CLIENT === 'antigravity') return false;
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
              : typeof args.NotebookPath === 'string'
                ? args.NotebookPath
                : typeof args.SearchPath === 'string'
                  ? args.SearchPath
                  : '',
      globPattern: '',
      toolInput: args,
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
      : typeof input.notebook_path === 'string' && input.notebook_path
        ? input.notebook_path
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
    toolInput: input,
    cwd: typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd(),
  };
}

// Note: delete/push/secrets still parse POSIX-style syntax; guard-install-isolation understands PowerShell `$env:` assignments,
// and guard-headless-agents unwraps pwsh/powershell, iex, and Start-Process via analyzer.mjs.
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

// Put in front of one command after the user approved it in chat. A hook cannot read the chat, so the agent vouches for it.
export const USER_APPROVED = 'HANSTER_USER_APPROVED=1';

// Only Claude Code reliably shows a hook confirmation. Codex does not support PreToolUse "ask", OpenCode
// plugins can only block, and Antigravity auto-approves force_ask under --dangerously-skip-permissions.
export function denyInsteadOfAsk(reason) {
  if (reason.includes(USER_APPROVED)) return reason;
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

// Used when a fail-closed hook receives empty or unparseable stdin and no client flag/env identifies the host.
// Antigravity user/workspace PreToolUse hooks honor an explicit valid top-level `decision` ("deny") while ignoring
// unknown keys (whereas Claude-only JSON fails protojson parsing and fails open); Claude Code reads `hookSpecificOutput`.
export function emitFailClosedUnknownClient(reason) {
  process.stdout.write(
    `${JSON.stringify({
      decision: 'deny',
      reason: denyInsteadOfAsk(reason),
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
