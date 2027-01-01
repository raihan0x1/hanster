// Thin re-export barrel for Hanster Suite hook helpers (Claude Code, Codex, Antigravity, OpenCode).
//
// Fail-open vs fail-closed contract per hook:
// - hooks/session-context.mjs:         Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-secrets.mjs:           Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-delete-outside.mjs:    Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-protected-push.mjs:    Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-install-isolation.mjs: Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-wsl-disk.mjs:          Fail-open (`{}`) on empty/malformed stdin or internal error.
// - hooks/guard-headless-agents.mjs:   Fail-closed on empty/malformed stdin or internal error; unreadable
//                                      scripts stop only when an agent run is visible (asks on Claude Code, denies on Codex
//                                      and Antigravity, and emits dual-client deny+ask when client is unknown).
// - hooks/opencode-guards.mjs:         Runs the six PreToolUse guards in-process (throws to deny); wrapper errors fail open.
export {
  denyInsteadOfAsk,
  detectExplicitClient,
  emitAllow,
  emitAsk,
  emitDeny,
  emitFailClosedUnknownClient,
  emitSessionContext,
  isCodexClient,
  isFileTool,
  isMainModule,
  isShellTool,
  parseEvent,
  readHookPayload,
  USER_APPROVED,
} from './lib/io.mjs';

export {
  dropRedirects,
  findShellCArg,
  parseGitInvocation,
  SHELL_WORD_RE,
  splitShellSegments,
  tokenizeShellWords,
  unquotePathWord,
  unquoteShellWord,
  unwrapCommandTokens,
} from './lib/legacy-tokenizer.mjs';

export { resolveIndirectCommands } from './lib/indirect-commands.mjs';

export {
  analyzeShellCommand,
  analyzeWordExpansion,
  extractCodeCalls,
  extractEmbeddedSubstitutions,
  extractHeredocs,
  extractRedirections,
  extractStringLiterals,
  findRuntimeScriptArg,
  normalizeBinName,
  resolveScriptFile,
  scanCodeParenArgs,
  scanCodeStatementTail,
  skipCodeCommentForward,
  skipCodeStringForward,
  skipJsRegexLiteralForward,
  splitPipeline,
  splitStatements,
  tokenizeBalancedWords,
  unwrapSegment,
} from './lib/analyzer.mjs';
