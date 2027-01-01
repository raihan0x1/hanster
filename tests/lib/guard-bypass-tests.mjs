// Guards must see through eval, xargs, find -exec, variables, and loops, and cover GitHub-side writes to main.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { checkDeleteOutsideEvent } from '../../hooks/guard-delete-outside.mjs';
import { checkHeadlessAgentsEvent } from '../../hooks/guard-headless-agents.mjs';
import { checkProtectedPushEvent } from '../../hooks/guard-protected-push.mjs';
import { checkSecretsEvent } from '../../hooks/guard-secrets.mjs';

export async function runGuardBypassTests({ test }) {
  await test('guard-headless-agents stops unreadable input only when an agent run is visible', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'hanster-unread-'));
    const write = (name, body) => writeFileSync(join(scratch, name), body);
    const check = (command) => checkHeadlessAgentsEvent({ toolName: 'Bash', command, cwd: scratch });
    try {
      write('empty.sh', '');
      write('huge.sh', `# ${'a'.repeat(260 * 1024)}\necho hi\n`);
      write('huge-agent.sh', `# ${'a'.repeat(260 * 1024)}\nclaude -p hi\n`);
      write('huge.bin', `\0${'a'.repeat(260 * 1024)}\nclaude -p hi\n`);
      write('agent.sh', 'claude -p hi\n');
      write('agent.py', "import os\nos.system('claude -p hi')\n");
      write('mentions.py', "TEXT = 'claude -p hi'\nprint(TEXT)\n");
      for (const [chain, last] of [['d', 'echo deep'], ['a', 'claude -p hi']]) {
        for (let i = 1; i < 4; i++) write(`${chain}${i}.sh`, `bash ${chain}${i + 1}.sh\n`);
        write(`${chain}4.sh`, `${last}\n`);
      }
      for (const command of [
        "cat > t.py <<'E'\nprint(1)\nE\npython3 t.py",
        "printf 'echo ok\\n' > new.sh && bash new.sh",
        "sed -i '' s/a/b/ mentions.py && python3 mentions.py",
        'bash missing.sh',
        `bash /${'x'.repeat(5000)}.sh`,
        'python3 missing.py',
        'bash empty.sh',
        'bash huge.sh',
        './huge.bin --help',
        'bash d1.sh',
        'base64 -d | sh',
        'bash <<< "$CMD"',
        'bash -c "$X build"',
        'PY=$(which python3); "$PY" -m pytest',
        'PSQL=psql; "$PSQL" -p 5432',
        'for f in a b; do node "$f.mjs"; done',
        'pwsh -File missing.ps1',
        'S=~/.claude/skills/recast/scripts; node "$S/page-check.mjs" a.html',
        'O=orca; "$O" agent launch --agent claude --prompt hi',
        'bun run "$SCRIPT"',
        'deno run -A https://example.com/mod.ts',
      ]) assert.equal(check(command), null, `Expected allow for: ${command}`);
      for (const command of [
        "cat > t.py <<'E'\nimport os; os.system('claude -p hi')\nE\npython3 t.py",
        "printf 'claude -p hi\\n' > new.sh && bash new.sh",
        'chmod +x agent.sh && sed -i s/hi/yo/ agent.sh && ./agent.sh',
        "sed -i '' s/hi/yo/ agent.py && python3 agent.py",
        'bash huge-agent.sh',
        'bash a1.sh',
        'CMD="claude -p"; $CMD hi',
        'CC=$(which claude); "$CC" -p hi',
        '"$CODEX" exec hi',
        'RUN="codex exec"; bash -c "$RUN hi"',
      ]) assert.ok(check(command), `Expected stop for: ${command}`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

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
      const approvable = [
        'gh pr merge 31 --merge',
        'gh pr merge --squash --auto',
        'N=31; gh pr merge "$N"',
        'gh pr merge 31 --squash --body "see --help"',
        'gh api -X PUT repos/{owner}/{repo}/pulls/31/merge',
        'gh api --method=PUT /repos/:owner/:repo/pulls/31/merge -f merge_method=squash',
        'gh api repos/{owner}/{repo}/merges -f base=main -f head=feat',
        'gh api -XPATCH repos/{owner}/{repo}/git/refs/heads/main -f sha=abc',
        'gh api -X DELETE "repos/{owner}/{repo}/git/refs/heads/master"',
        'gh pr merge 31 -R other/repo',
        'gh pr -R other/repo merge 31',
        'gh pr merge https://github.com/other/repo/pull/31',
        'gh api -X PUT repos/o/r/pulls/31/merge',
        "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
      ];
      const never = ['gh repo delete o/r --yes', 'gh api -X DELETE repos/o/r'];
      for (const command of [...approvable, ...never]) assert.ok(check(command), `Expected guard for: ${command}`);
      for (const command of approvable) assert.equal(check(`HANSTER_USER_APPROVED=1 ${command.replace(/^N=31; /, '')}`), null, `Expected approval for: ${command}`);
      for (const command of never) assert.ok(check(`HANSTER_USER_APPROVED=1 ${command}`), `Approval must not cover: ${command}`);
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
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  await test('guard-secrets tells a name inside script text from a line that opens the file', () => {
    const check = (command) => checkSecretsEvent({ toolName: 'Bash', command, cwd: '/work/repo' });
    const write = (file, body, after = '') => `cat > ${file} <<'E'\n${body}\nE${after}`;
    const python = (body) => `python3 - <<'E'\n${body}\nE`;
    for (const command of [
      python('s = s.replace("""a""", """\n  if (e.key === "Enter") go();\n""")'),
      python("s = s.replace('a', '''\n/// Keeps the `.env` setting.\n''')\nopen('a.rs', 'w').write(s)"),
      write('/tmp/a.ps1', '$x | ForEach-Object { $_.Value + $_.Key }'),
      write('app.html', "<script>\n$('#q').on('keydown', (e) => { if (e.key === 'Escape') close(); });\n</script>"),
      `V=$(date)\n${write('app.js', "if (['ArrowUp'].includes(e.key)) return;", '\nnode app.js')}`,
      write('/tmp/report.md', 'Copy `.env.example` to `.env` first.', '\nls /tmp'),
      "git commit -q -F - <<'E'\nfix: stop reading .env twice\nE",
      "gh pr create --title x --body-file - <<'E'\nNever commit server.pem\nE",
      "cat README.md; echo '--- .env'; git ls-files .env | head",
      'cat .gitignore; ls -la .env 2>/dev/null',
      "find . -name '*.pem' -o -name '.env*' | head",
    ]) assert.equal(check(command), null, `Expected allow for: ${command}`);
    for (const command of [
      python("print(open('.env').read())"),
      python("p = '.env'\nprint(open(p).read())"),
      python("print(open(\n  '.env'\n).read())"),
      python('import os\ncmd = """\ncat .env\n"""\nos.system(cmd)'),
      python("import subprocess\nsubprocess.run(['cat', '.env'])"),
      write('/tmp/a.mjs', "import fs from 'node:fs';\nconsole.log(fs.readFileSync('.env', 'utf8'));", '\nnode /tmp/a.mjs'),
      write('/tmp/a.ps1', 'Get-Content server.pem'),
      write('/tmp/a.sh', 'cat .env', '\nbash /tmp/a.sh'),
      write('/tmp/a.md', 'cat .env', '\nbash /tmp/a.md'),
      "git commit -q -F - <<E\n$(cat .env)\nE",
      "git commit -q -F - <<'E'\nfix\nE\ncat .env",
      "echo 'keys'; cat .env",
      'ls .env | xargs cat',
      'ls .env | while read f; do cat "$f"; done',
      'cat $(ls .env)',
      "find . -name '.env' -exec cat {} +",
      "find . -name '.env' | tar -cf - -T -",
      'echo "cat .env" | sh',
    ]) assert.match(check(command) || '', /guard-secrets/, `Expected deny for: ${command}`);
  });

  await test('guard-delete-outside ignores rm inside text and allows deletes that resolve into the temp folder', () => {
    const check = (command) => checkDeleteOutsideEvent({ toolName: 'Bash', command, cwd: '/work/repo' }, {})?.action;
    for (const command of [
      "cat > /tmp/p.py <<'E'\ntext = '''\nrm -rf ~\n'''\nE",
      "git commit -q -F - <<'E'\nrm -rf / is now blocked\nE",
      'cd /tmp/build && rm -rf out',
    ]) assert.equal(check(command), undefined, `Expected allow for: ${command}`);
    for (const command of [
      "bash <<'E'\nrm -rf ~\nE",
      "cat > /tmp/a.sh <<'E'\nrm -rf ~\nE",
      "git commit -q -F - <<'E'\nfix\nE\nrm -rf ~",
    ]) assert.equal(check(command), 'deny', `Expected deny for: ${command}`);
    for (const command of ['cd /tmp && rm -rf ../opt/x', 'cd /tmp/a && rm -rf ~/Documents']) {
      assert.equal(check(command), 'ask', `Expected ask for: ${command}`);
    }
  });
}
