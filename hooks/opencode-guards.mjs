// OpenCode 2.x plugin: runs the same six guards in-process. OpenCode plugins cannot ask for confirmation, but
// an error thrown from execute.before stops the tool call. Guard defects fail open, like the other hooks.
import { checkDeleteOutsideEvent } from './guard-delete-outside.mjs';
import { checkHeadlessAgentsEvent } from './guard-headless-agents.mjs';
import { checkInstallIsolationEvent } from './guard-install-isolation.mjs';
import { checkProtectedPushEvent } from './guard-protected-push.mjs';
import { checkSecretsEvent } from './guard-secrets.mjs';
import { checkWslDiskEvent } from './guard-wsl-disk.mjs';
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
    if (headless) return denyInsteadOfAsk(headless);
    const wslDisk = checkWslDiskEvent(ev, env);
    return wslDisk ? denyInsteadOfAsk(wslDisk) : null;
  }
  if (input.patchText) {
    const ev = { toolName: 'apply_patch', command: String(input.patchText), filePath: '', cwd: directory };
    const secret = checkSecretsEvent(ev);
    if (secret) return secret;
    const wslDisk = checkWslDiskEvent(ev, env);
    return wslDisk ? denyInsteadOfAsk(wslDisk) : null;
  }
  const filePath = String(input.path || input.filePath || input.file_path || input.notebook_path || '');
  const secret = checkSecretsEvent({
    toolName: 'Read',
    command: '',
    filePath,
    globPattern: String(input.glob || input.include || ''),
    cwd: directory,
  });
  if (secret) return secret;
  const wslDisk = checkWslDiskEvent({ toolName: tool, command: '', filePath, toolInput: input, cwd: directory }, env);
  return wslDisk ? denyInsteadOfAsk(wslDisk) : null;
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
