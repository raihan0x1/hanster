// OpenCode 2.x plugin: runs the same five guards in-process. OpenCode plugins cannot ask for confirmation, but
// an error thrown from execute.before stops the tool call. Guard defects fail open, like the other hooks.
import { checkDeleteOutsideEvent } from './guard-delete-outside.mjs';
import { checkHeadlessAgentsEvent } from './guard-headless-agents.mjs';
import { checkInstallIsolationEvent } from './guard-install-isolation.mjs';
import { checkProtectedPushEvent } from './guard-protected-push.mjs';
import { checkSecretsEvent } from './guard-secrets.mjs';
import { denyInsteadOfAsk } from './lib.mjs';

export function checkOpenCodeTool(tool, input, directory, env = process.env) {
  if (!input || typeof input !== 'object') return null;
  if (/^(shell|bash)$/i.test(tool)) {
    // workdir is chosen by the model, so it must count as a `cd` and never as the trusted workspace.
    const command = input.workdir ? `cd "${input.workdir}" && ${input.command || ''}` : String(input.command || '');
    const ev = { toolName: 'Bash', command, filePath: '', cwd: directory };
    const secret = checkSecretsEvent(ev);
    if (secret) return secret;
    const deletion = checkDeleteOutsideEvent(ev, env);
    if (deletion) return deletion.action === 'deny' ? deletion.reason : denyInsteadOfAsk(deletion.reason);
    const install = checkInstallIsolationEvent(ev, env);
    if (install) return install;
    const push = checkProtectedPushEvent(ev, env);
    if (push) return denyInsteadOfAsk(push);
    const headless = checkHeadlessAgentsEvent(ev, env);
    return headless ? denyInsteadOfAsk(headless) : null;
  }
  if (input.patchText) return checkSecretsEvent({ toolName: 'apply_patch', command: String(input.patchText), filePath: '', cwd: directory });
  return checkSecretsEvent({
    toolName: 'Read',
    command: '',
    filePath: String(input.path || input.filePath || ''),
    globPattern: String(input.glob || input.include || ''),
    cwd: directory,
  });
}

export default {
  id: 'hanster-guards',
  async setup(ctx) {
    const directory = ctx.location?.directory || process.cwd();
    await ctx.tool.hook('execute.before', (event) => {
      let reason = null;
      try {
        reason = checkOpenCodeTool(String(event?.tool || ''), event?.input, directory);
      } catch {}
      if (reason) throw new Error(reason);
    });
  },
};
