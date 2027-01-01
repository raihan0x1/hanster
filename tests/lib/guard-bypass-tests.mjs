// Guards must see through eval, xargs, find -exec, variables, and loops, and cover GitHub-side writes to main.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { checkDeleteOutsideEvent } from '../../hooks/guard-delete-outside.mjs';
import { checkInstallIsolationEvent } from '../../hooks/guard-install-isolation.mjs';
import { checkProtectedPushEvent } from '../../hooks/guard-protected-push.mjs';

export async function runGuardBypassTests({ test }) {
  await test('guard-delete-outside sees deletes behind eval, xargs, find -exec, variables, and loops', () => {
    const check = (command) => checkDeleteOutsideEvent({ toolName: 'Bash', command, cwd: '/work/repo' }, {})?.action;
    for (const command of [
      'eval "rm -rf ~"',
      'echo ~ | xargs rm -rf',
      'find ~ -exec rm -rf {} +',
      'find ~ -name "*.log" | xargs rm -f',
      'find -L ~ -delete',
      'D=~; rm -rf "$D"',
      'D=$HOME; rm -rf $D',
      'export D=/ && rm -rf "${D}"',
      'D=~; eval "rm -rf $D"',
      'CMD="rm -rf ~"; $CMD',
    ]) assert.equal(check(command), 'deny', `Expected deny for: ${command}`);
    for (const command of [
      'echo ~/Documents | xargs rm -rf',
      'echo ../other | xargs -I{} rm -rf {}',
      "printf '%s\\n' /opt/a /opt/b | xargs rm -rf",
      'D=~/Documents; echo "$D" | xargs rm -rf',
      'find /opt/x -type f -exec rm {} \\;',
      "find /opt/x -exec sh -c 'rm -rf \"$1\"' _ {} \\;",
      'find /opt/x -name a | sort | xargs rm',
      'D=~/Documents; rm -rf "$D"',
      'A=~/a; B=$A/b; rm -rf "${B:?}"/c',
      'D="build /opt/x"; rm -rf $D',
      'for d in dist ~/Documents; do rm -rf "$d"; done',
      'cd /opt && eval "rm -rf x"',
      "ssh host 'ls /srv'; D=/opt/x; rm -rf \"$D\"",
      'D=/opt; cd "$D" && rm -rf x',
      'D=/opt; git -C "$D" clean -fd',
    ]) assert.equal(check(command), 'ask', `Expected ask for: ${command}`);
    for (const command of [
      'eval "rm -rf dist"',
      'echo dist | xargs rm -rf',
      'find . -name "*.log" -exec rm {} +',
      'find . -name "*.log" | xargs rm -f',
      'find /etc -name hosts -exec grep rm {} +',
      'git ls-files -d | xargs rm -f',
      'D=dist; rm -rf "$D"',
      'D=$(mktemp -d); rm -rf "$D"',
      'D=~/x; D=$(mktemp -d); rm -rf "$D"',
      'D=/tmp/work; rm -rf "$D"',
      'for d in dist build; do rm -rf "$d"; done',
      "D=~/Documents; echo 'rm -rf $D'",
      "D=~/Documents; rm -rf '$D'",
      'D=~/Documents; ls "$D"; rm -rf dist',
      'rm -rf "$UNKNOWN_DIR"',
      "ssh host 'cd /srv/app && rm -rf old'",
      'git commit -m "explain: D=~; rm -rf $D"',
    ]) assert.equal(check(command), undefined, `Expected allow for: ${command}`);
  });

  await test('guard-protected-push sees pushes behind eval, xargs, and variables', () => {
    const root = mkdtempSync(join(tmpdir(), 'hanster-push-indirect-'));
    try {
      const [onMain, onFeature] = ['main', 'feat/x'].map((branch, i) => {
        const dir = join(root, String(i));
        execFileSync('git', ['init', '-q', '-b', branch, dir]);
        return dir;
      });
      const check = (command, cwd = onFeature) => checkProtectedPushEvent({ toolName: 'Bash', command, cwd }, {});
      for (const command of [
        'eval "git push origin main"',
        'echo main | xargs git push origin',
        'B=main; git push origin $B',
        'B=main; git push origin "HEAD:$B"',
        'F=--force; git push $F origin feat/x',
        'git switch main && eval "git push"',
        `D='${onMain}'; cd "$D" && git push`,
      ]) assert.ok(check(command), `Expected guard for: ${command}`);
      for (const command of [
        'eval "git push origin feat/x"',
        'B=feat/x; git push -u origin "$B"',
        'B=main; git log "$B"',
        'B=$(git branch --show-current); git push origin "$B"',
      ]) assert.equal(check(command), null, `Expected allow for: ${command}`);
      assert.equal(check('git switch -c feat/y && eval "git push"', onMain), null, 'a branch switch still counts before eval');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await test('guard-protected-push covers merges and branch writes made through gh', () => {
    const repo = mkdtempSync(join(tmpdir(), 'hanster-gh-'));
    try {
      execFileSync('git', ['init', '-q', '-b', 'feat/x', repo]);
      const check = (command) => checkProtectedPushEvent({ toolName: 'Bash', command, cwd: repo }, {});
      const merges = [
        'gh pr merge 31 --merge',
        'gh pr merge --squash --auto',
        'N=31; gh pr merge "$N"',
        'gh pr merge 31 --squash --body "see --help"',
        'gh api -X PUT repos/{owner}/{repo}/pulls/31/merge',
        'gh api --method=PUT /repos/:owner/:repo/pulls/31/merge -f merge_method=squash',
        'gh api repos/{owner}/{repo}/merges -f base=main -f head=feat',
        'gh api -XPATCH repos/{owner}/{repo}/git/refs/heads/main -f sha=abc',
        'gh api -X DELETE "repos/{owner}/{repo}/git/refs/heads/master"',
      ];
      const always = [
        'gh pr merge 31 -R other/repo',
        'gh pr -R other/repo merge 31',
        'gh pr merge https://github.com/other/repo/pull/31',
        'gh api -X PUT repos/o/r/pulls/31/merge',
        "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
        'gh repo delete o/r --yes',
        'gh api -X DELETE repos/o/r',
      ];
      for (const command of [...merges, ...always]) assert.ok(check(command), `Expected guard for: ${command}`);
      for (const command of [
        'gh pr view 31',
        'gh pr checks 31 --watch',
        'gh pr create --title "gh pr merge" --body "x"',
        'gh pr merge 31 --disable-auto',
        'gh pr merge --help',
        'gh api repos/o/r/pulls/31/merge',
        'gh api repos/o/r/git/refs/heads/main',
        'gh api -X DELETE repos/o/r/git/refs/heads/feat/x',
        'gh api repos/o/r/issues -f title=merge',
        "gh api graphql -f query='query { viewer { login } }'",
        'gh repo view o/r',
      ]) assert.equal(check(command), null, `Expected allow for: ${command}`);
      execFileSync('git', ['config', 'hanster.allowMainPush', 'true'], { cwd: repo });
      for (const command of merges) assert.equal(check(command), null, `The opt-in covers this repo: ${command}`);
      for (const command of always) assert.ok(check(command), `The opt-in must not cover: ${command}`);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  await test('guard-install-isolation only treats an actual "skills add" as an install mention', () => {
    const env = { HOME: userInfo().homedir };
    const check = (body) =>
      checkInstallIsolationEvent(
        { toolName: 'Bash', command: `cat > a.py <<'PY'\n${body}\nPY\npython3 a.py`, cwd: tmpdir() },
        env
      );
    for (const body of [
      "names = 'forge skills'\nseen = set()\nseen.add(1)",
      'skills = set(); skills.add(1)',
      '# skills: read each one, then add it up',
    ]) assert.equal(check(body), null, `Expected allow for script: ${body}`);
    for (const body of [
      "import subprocess\nsubprocess.run(['npx', 'skills', 'add', '.'])",
      "run('npx skills@latest add .')",
      "run('npx skills -- add .')",
      "run('node node_modules/skills/bin/cli.mjs add .')",
      "run('node scripts/install.mjs')",
    ]) assert.match(check(body) || '', /cannot verify/, `Expected deny for script: ${body}`);
  });
}
