#!/usr/bin/env node
// Enforces Hanster Suite structural invariants across all shipped skills, manifests, hooks, and references.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { scanPrivateData } from './private-data.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

const RESERVED_BUILTIN_COMMANDS = new Set([
  'plan', 'review', 'init', 'compact', 'clear', 'help', 'doctor', 'memory',
  'cost', 'model', 'resume', 'status', 'bug', 'login', 'logout', 'mcp',
  'plugin', 'config', 'hooks', 'agents', 'permissions', 'security-review',
  'pr-comments', 'goal', 'schedule', 'browser', 'grill-me', 'teamwork',
  'learn', 'boost', 'swarm',
]);

// Expected invocation tier for shipped skills: 'orchestrator' (manual, 0 standing tokens) vs 'worker' (model-invoked).
const EXPECTED_TIERS = new Map([
  ['ask-hanster', 'orchestrator'],
  ['setup-hanster', 'orchestrator'],
  ['compass', 'orchestrator'],
  ['dojo', 'orchestrator'],
  ['canvas', 'orchestrator'],
  ['emblem', 'orchestrator'],
  ['launch', 'orchestrator'],
  ['checkup', 'orchestrator'],
  ['evolve', 'orchestrator'],
  ['xray', 'worker'],
  ['blueprint', 'worker'],
  ['recast', 'worker'],
  ['forge', 'worker'],
  ['repro', 'worker'],
  ['prove', 'worker'],
  ['verdict', 'worker'],
]);

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const block = m[1];
  const fields = {};
  for (const line of block.split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return { raw: block, fields };
}

// JSON.parse silently drops duplicate keys (e.g. a merge conflict keeping two "command" entries in one hook object).
export function findDuplicateJsonKeys(text) {
  const duplicates = [];
  let i = 0;
  const len = text.length;

  function skipWs() {
    while (i < len && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r' || text[i] === '\n')) i++;
  }

  function readString() {
    const start = i;
    i++; // opening "
    while (i < len) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        return JSON.parse(text.slice(start, i));
      }
      i++;
    }
    throw new SyntaxError('Unterminated JSON string');
  }

  function readValue(path) {
    skipWs();
    if (i >= len) throw new SyntaxError('Unexpected end of JSON');
    const ch = text[i];
    if (ch === '{') {
      i++;
      skipWs();
      const seen = new Set();
      if (text[i] === '}') {
        i++;
        return;
      }
      while (i < len) {
        skipWs();
        if (text[i] !== '"') throw new SyntaxError(`Expected string key at ${i}`);
        const keyPos = i;
        const key = readString();
        const keyPath = path ? `${path}.${key}` : key;
        if (seen.has(key)) {
          const line = text.slice(0, keyPos).split(/\r?\n/).length;
          duplicates.push({ key, path: keyPath, line });
        } else {
          seen.add(key);
        }
        skipWs();
        if (text[i] !== ':') throw new SyntaxError(`Expected ":" at ${i}`);
        i++;
        readValue(keyPath);
        skipWs();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return;
        }
        throw new SyntaxError(`Expected "," or "}" at ${i}`);
      }
      throw new SyntaxError('Unterminated JSON object');
    }
    if (ch === '[') {
      i++;
      skipWs();
      if (text[i] === ']') {
        i++;
        return;
      }
      let idx = 0;
      while (i < len) {
        readValue(`${path}[${idx++}]`);
        skipWs();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return;
        }
        throw new SyntaxError(`Expected "," or "]" at ${i}`);
      }
      throw new SyntaxError('Unterminated JSON array');
    }
    if (ch === '"') {
      readString();
      return;
    }
    const start = i;
    while (i < len && !/[\s,}\]]/.test(text[i])) i++;
    if (i === start) throw new SyntaxError(`Unexpected token at ${i}`);
  }

  readValue('');
  return duplicates;
}

function readJson(relPath, errors, root = REPO_ROOT) {
  const full = join(root, relPath);
  if (!existsSync(full)) {
    errors.push(`Missing required manifest: ${relPath}`);
    return null;
  }
  try {
    const raw = readFileSync(full, 'utf8');
    const parsed = JSON.parse(raw);
    for (const dup of findDuplicateJsonKeys(raw)) {
      errors.push(`Duplicate JSON key "${dup.key}" in ${relPath} at ${dup.path} (line ${dup.line})`);
    }
    return parsed;
  } catch (err) {
    errors.push(`Invalid JSON in ${relPath}: ${err.message}`);
    return null;
  }
}

const BUILTIN_NEXT_SLASH = new Set(['clear', 'compact']);

const FORBIDDEN_RECAST_EXT_RE = /\.(?:jsonl?|html|jpe?g|png|webp)$/i;
const FORBIDDEN_RECAST_DIRS = new Set(['shots']);

function checkRecastCleanliness(recastDir, errors) {
  if (!existsSync(recastDir)) return;
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      const rel = full.slice(recastDir.length + 1).replace(/\\/g, '/');
      if (ent.isDirectory() && FORBIDDEN_RECAST_DIRS.has(ent.name.toLowerCase())) {
        errors.push(`Forbidden private-library directory under skills/recast/: ${rel}`);
      } else if (ent.isFile() && FORBIDDEN_RECAST_EXT_RE.test(ent.name)) {
        errors.push(`Forbidden data/HTML/image file under skills/recast/: ${rel}`);
      }
      if (ent.isDirectory()) walk(full);
    }
  };
  walk(recastDir);
}

function checkRelativeLinks(root, relPath, errors) {
  const filePath = join(root, relPath);
  const text = readFileSync(filePath, 'utf8').replace(/```[\s\S]*?```/g, '');
  const dir = dirname(filePath);
  const displayPath = relPath.replace(/\\/g, '/');
  const inSkills = displayPath.startsWith('skills/');
  const skillsRoot = resolve(root, 'skills');
  const allowedOutsideSkills = new Set([resolve(root, 'LICENSE'), resolve(root, 'NOTICE.md')]);
  for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const target = match[1].split('#')[0].trim();
    if (!target || /^(https?:|mailto:|#)/.test(target)) continue;
    const resolved = resolve(dir, target);
    if (!existsSync(resolved)) {
      errors.push(`Broken relative link in ${displayPath}: "${target}"`);
      continue;
    }
    if (inSkills && !resolved.startsWith(`${skillsRoot}${sep}`) && !allowedOutsideSkills.has(resolved)) {
      errors.push(`Skill doc ${displayPath} links outside skills/ to "${target}" (only sibling skills or root LICENSE/NOTICE.md are allowed).`);
    }
  }
}

function checkNextHandoff(slug, rawMd, shippedSet, errors) {
  const body = rawMd.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Recast keeps its mandatory third-party license/credits paragraph at EOF.
  while (lines.length && /^\*License\b.*\*$/.test(lines[lines.length - 1])) {
    lines.pop();
  }

  const tail = lines.slice(-6);
  const firstNextIdx = tail.findIndex((l) => /\bNext:/.test(l));
  if (firstNextIdx < 0) {
    errors.push(`${slug}/SKILL.md must end with an explicit "Next:" closing handoff.`);
    return;
  }

  const firstLine = tail[firstNextIdx];
  const nextMatch = firstLine.match(/\bNext:/);
  const afterPos = nextMatch.index + nextMatch[0].length;
  const firstSlice =
    firstLine[afterPos] === '`'
      ? firstLine.slice(afterPos + 1)
      : nextMatch.index > 0 && firstLine[nextMatch.index - 1] === '`'
        ? `\`${firstLine.slice(afterPos)}`
        : firstLine.slice(afterPos);
  const nextText = [firstSlice, ...tail.slice(firstNextIdx + 1)].join('\n');

  // Validate slash-prefixed commands after Next: while ignoring rooted paths (/api/health) and relative paths (.scratch/...).
  const slashTokens = [];
  for (const m of nextText.matchAll(/(?:^|[\s(`\[*_"'])\/([a-z][a-z0-9_-]*)(?![a-z0-9_/-])/g)) {
    const cmd = m[1];
    slashTokens.push(cmd);
    if (BUILTIN_NEXT_SLASH.has(cmd)) continue;
    if (!shippedSet.has(cmd)) {
      errors.push(`${slug}/SKILL.md Next: handoff references unknown slash command "/${cmd}".`);
    } else if (EXPECTED_TIERS.get(cmd) !== 'orchestrator') {
      errors.push(`${slug}/SKILL.md Next: handoff prefixes Worker Skill "${cmd}" with "/" (only Orchestrator Skills use "/").`);
    }
  }

  // Require shipped skills in backticks or /command form (so ordinary prose like "report the latest verdict" cannot pass),
  // and flag backticked Orchestrator Skills that omit their leading "/".
  const codeSpans = [...nextText.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const orchestrators = [...EXPECTED_TIERS].filter(([, tier]) => tier === 'orchestrator').map(([s]) => s);
  for (const span of codeSpans) {
    for (const orch of orchestrators) {
      if (new RegExp(`(?<![a-z0-9_/-])${orch.replace(/-/g, '\\-')}(?![a-z0-9_-])`).test(span)) {
        errors.push(`${slug}/SKILL.md Next: handoff writes Orchestrator Skill "${orch}" in backticks without "/" (use "/${orch}").`);
      }
    }
  }

  const hasSlashSkill = slashTokens.some((cmd) => shippedSet.has(cmd));
  const hasBacktickedSkill = codeSpans.some((span) =>
    [...shippedSet].some((s) => new RegExp(`(?<![a-z0-9_-])/?${s.replace(/-/g, '\\-')}(?![a-z0-9_-])`).test(span))
  );
  if (!hasSlashSkill && !hasBacktickedSkill) {
    errors.push(`${slug}/SKILL.md Next: handoff must name at least one shipped skill (in backticks or /command form).`);
  }
}

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_NAME_LEN = 64;
const MAX_SKILL_DESC_LEN = 1024;
const MAX_GLOBAL_RULE_BYTES = 3584; // 3.5 KB hard cap
const MAX_SKILL_MD_BYTES = 12288;   // 12 KB hard cap
const MAX_SKILL_MD_LINES = 300;     // 300 lines hard cap
const WARN_SKILL_MD_BYTES = 7168;   // 7 KB progressive-disclosure warning

const ROOT_PATH_LEAK_RE = /(?:(?:\.\.\/)+|(?:\.\/)+|(?<![./\w-]))(?:rules\/AGENTS\.md|scripts\/(?:model-router|headless-batch|codebase-map|install)\.mjs|hooks\/guard-[a-z0-9-]+\.mjs)\b/;
const ROOT_PATH_LEAK_ALLOWLIST = new Set([
  'skills/ask-hanster/references/suite-map.md',
]);

function walkMarkdownFiles(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walkMarkdownFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.md')) out.push(full);
  }
  return out;
}

function checkNoRootPathLeaks(root, relPath, errors) {
  const displayPath = relPath.replace(/\\/g, '/');
  if (ROOT_PATH_LEAK_ALLOWLIST.has(displayPath)) return;
  const text = readFileSync(join(root, relPath), 'utf8');
  const m = text.match(ROOT_PATH_LEAK_RE);
  if (m) {
    errors.push(`Skill doc ${displayPath} references non-bundled repo-root path "${m[0]}" (move or link under skills/ask-hanster/ instead).`);
  }
}

export function checkSuite(root = REPO_ROOT) {
  // Structural diagnostics can quote filenames or excerpts from invalid files.
  const errors = scanPrivateData(root);
  const warnings = [];
  if (errors.length) return { ok: false, shipped: [], errors, warnings };
  const skillsDir = join(root, 'skills');
  const shipped = existsSync(skillsDir)
    ? readdirSync(skillsDir).filter((d) => !d.startsWith('.') && existsSync(join(skillsDir, d, 'SKILL.md'))).sort()
    : [];
  const shippedSet = new Set(shipped);

  if (!shipped.length) errors.push('No skills found under skills/');
  if (shipped.includes('ask-raihan')) {
    errors.push('Legacy skills/ask-raihan/ must be removed now that ask-hanster replaces it.');
  }
  if (shipped.includes('slice')) {
    errors.push('Legacy skills/slice/ must be removed now that /compass owns specs and vertical slices.');
  }

  // 1. Validate every shipped skill's frontmatter, tier, openai.yaml parity, and reserved-name collision
  for (const slug of shipped) {
    if (RESERVED_BUILTIN_COMMANDS.has(slug)) {
      errors.push(`Skill "${slug}" collides with a reserved built-in agent command.`);
    }

    const skillMdPath = join(skillsDir, slug, 'SKILL.md');
    const rawMd = readFileSync(skillMdPath, 'utf8');
    const fm = parseFrontmatter(rawMd);
    if (!fm) {
      errors.push(`${slug}/SKILL.md is missing YAML frontmatter.`);
      continue;
    }
    const fmName = (fm.fields.name || '').replace(/^["']|["']$/g, '');
    if (fmName !== slug) {
      errors.push(`${slug}/SKILL.md frontmatter name "${fmName}" does not match folder "${slug}".`);
    }
    if (!SKILL_NAME_RE.test(slug) || slug.length > MAX_SKILL_NAME_LEN) {
      errors.push(`${slug}/SKILL.md name must match ${SKILL_NAME_RE} and be <= ${MAX_SKILL_NAME_LEN} chars.`);
    }
    if (!fm.fields.description) {
      errors.push(`${slug}/SKILL.md is missing a frontmatter description.`);
    } else {
      const descText = fm.fields.description.replace(/^["']|["']$/g, '');
      if (descText.length > MAX_SKILL_DESC_LEN) {
        errors.push(`${slug}/SKILL.md frontmatter description exceeds ${MAX_SKILL_DESC_LEN} chars (${descText.length}).`);
      }
    }
    const skillBytes = Buffer.byteLength(rawMd, 'utf8');
    const skillLines = rawMd.split(/\r?\n/).length;
    if (skillBytes > MAX_SKILL_MD_BYTES) {
      errors.push(`${slug}/SKILL.md is ${skillBytes} bytes (hard cap: ${MAX_SKILL_MD_BYTES} bytes / 12 KB).`);
    } else if (skillBytes > WARN_SKILL_MD_BYTES) {
      warnings.push(`${slug}/SKILL.md is ${(skillBytes / 1024).toFixed(1)} KB (> 7.0 KB progressive-disclosure target).`);
    }
    if (skillLines > MAX_SKILL_MD_LINES) {
      errors.push(`${slug}/SKILL.md is ${skillLines} lines (hard cap: ${MAX_SKILL_MD_LINES} lines).`);
    }
    // Installers parse strict YAML and silently skip the skill when an unquoted value contains ": " or " #".
    for (const [key, value] of Object.entries(fm.fields)) {
      if (!/^["'|>]/.test(value) && /:(\s|$)|\s#/.test(value)) {
        errors.push(`${slug}/SKILL.md frontmatter "${key}" must be quoted: it contains ": " or " #".`);
      }
    }

    const mdManual = /disable-model-invocation:\s*true/i.test(fm.raw);
    const expectedTier = EXPECTED_TIERS.get(slug);
    if (!expectedTier) {
      errors.push(`Skill "${slug}" must be registered in EXPECTED_TIERS.`);
    }
    if (expectedTier === 'orchestrator' && !mdManual) {
      errors.push(`${slug}/SKILL.md is an Orchestrator Skill and must set disable-model-invocation: true.`);
    }
    if (expectedTier === 'worker' && mdManual) {
      errors.push(`${slug}/SKILL.md is a Worker Skill and must remain model-invoked (no disable-model-invocation: true).`);
    }

    const yamlPath = join(skillsDir, slug, 'agents', 'openai.yaml');
    if (!existsSync(yamlPath)) {
      errors.push(`Shipped skill "${slug}" must ship agents/openai.yaml.`);
    }
    if (existsSync(yamlPath)) {
      const yaml = readFileSync(yamlPath, 'utf8');
      const yamlManual = /allow_implicit_invocation:\s*false/i.test(yaml);
      if (mdManual !== yamlManual) {
        errors.push(`${slug}: SKILL.md disable-model-invocation (${mdManual}) conflicts with agents/openai.yaml allow_implicit_invocation (${!yamlManual}).`);
      }
    }

    // Check internal links and root-path leaks on every shipped skill (including nested references/ subdirs)
    checkRelativeLinks(root, `skills/${slug}/SKILL.md`, errors);
    checkNoRootPathLeaks(root, `skills/${slug}/SKILL.md`, errors);
    const refsDir = join(skillsDir, slug, 'references');
    if (existsSync(refsDir)) {
      for (const full of walkMarkdownFiles(refsDir)) {
        const refRel = relative(root, full).replace(/\\/g, '/');
        checkRelativeLinks(root, refRel, errors);
        checkNoRootPathLeaks(root, refRel, errors);
      }
    }

    // Verify every shipped skill declares an explicit closing Next: handoff
    checkNextHandoff(slug, rawMd, shippedSet, errors);
  }

  // 2. Validate 4-agent plugin manifests and version parity
  const claudePlugin = readJson('.claude-plugin/plugin.json', errors, root);
  readJson('.claude-plugin/marketplace.json', errors, root);
  const codexPlugin = readJson('.codex-plugin/plugin.json', errors, root);
  readJson('.agents/plugins/marketplace.json', errors, root);
  const agyPlugin = readJson('plugin.json', errors, root);
  const agyHooks = readJson('hooks.json', errors, root);
  const ccHooks = readJson('hooks/claude-codex-hooks.json', errors, root);
  const codexHooks = readJson('hooks/codex-hooks.json', errors, root);

  if (claudePlugin && codexPlugin && claudePlugin.version !== codexPlugin.version) {
    errors.push(`Plugin version mismatch: .claude-plugin (${claudePlugin.version}) vs .codex-plugin (${codexPlugin.version}).`);
  }
  if (claudePlugin && agyPlugin && claudePlugin.version !== agyPlugin.version) {
    errors.push(`Plugin version mismatch: .claude-plugin (${claudePlugin.version}) vs root plugin.json (${agyPlugin.version}).`);
  }

  if (claudePlugin && Array.isArray(claudePlugin.skills)) {
    const manifestSlugs = claudePlugin.skills.map((s) => s.replace(/^\.\/skills\//, '').replace(/\/$/, '')).sort();
    if (JSON.stringify(manifestSlugs) !== JSON.stringify(shipped)) {
      errors.push(`.claude-plugin/plugin.json skills [${manifestSlugs.join(', ')}] do not match shipped skills [${shipped.join(', ')}].`);
    }
  } else if (claudePlugin) {
    errors.push('.claude-plugin/plugin.json must declare a skills array.');
  }

  if (codexPlugin && codexPlugin.hooks !== './hooks/codex-hooks.json') {
    errors.push(`.codex-plugin/plugin.json hooks must point to "./hooks/codex-hooks.json" (got "${codexPlugin.hooks}").`);
  }

  if (agyPlugin && !agyPlugin.name) {
    errors.push('Root plugin.json must declare a non-empty name.');
  }

  // 3. Validate required guardrail files, unified root license/notice, and hook script targets
  for (const rel of [
    'LICENSE',
    'NOTICE.md',
    'rules/AGENTS.md',
    'GLOSSARY.md',
    'skills/ask-hanster/references/brief-contract.md',
    'skills/ask-hanster/references/worker.md',
    'skills/ask-hanster/references/harness-adapter.md',
    'skills/ask-hanster/references/stack-guides/typescript-react.md',
    'skills/ask-hanster/references/stack-guides/python.md',
    'skills/ask-hanster/references/stack-guides/postgres-supabase.md',
    'skills/ask-hanster/references/stack-guides/rust.md',
    'skills/ask-hanster/scripts/model-router.mjs',
    'scripts/codebase-map.mjs',
    'scripts/headless-batch.mjs',
    'scripts/install.mjs',
    'hooks/lib.mjs',
    'hooks/lib/io.mjs',
    'hooks/lib/legacy-tokenizer.mjs',
    'hooks/lib/analyzer.mjs',
    'hooks/lib/indirect-commands.mjs',
    'hooks/guard-secrets.mjs',
    'hooks/guard-delete-outside.mjs',
    'hooks/guard-protected-push.mjs',
    'hooks/guard-wsl-disk.mjs',
    'hooks/guard-headless-agents.mjs',
    'hooks/guard-install-isolation.mjs',
    'hooks/session-context.mjs',
    'hooks/opencode-guards.mjs',
    'hooks/codex-hooks.json',
    'docs/adr/0001-self-contained-suite.md',
    'docs/adr/0002-three-tier-architecture.md',
    'docs/adr/0003-flow-map-and-design-reference.md',
    'docs/adr/0004-suite-hub-and-action-first.md',
  ]) {
    if (!existsSync(join(root, rel))) errors.push(`Missing required Suite file: ${rel}`);
  }

  for (const forbidden of [
    'scripts/model-router.mjs',
    'skills/ask-hanster/NOTICE.md',
    'skills/recast/LICENSE',
    'skills/recast/NOTICE.md',
    'skills/recast/LICENSES/Apache-2.0.txt',
  ]) {
    if (existsSync(join(root, forbidden))) {
      errors.push(`Removed/legacy file must not exist: ${forbidden}`);
    }
  }
  const globalRulePath = join(root, 'rules', 'AGENTS.md');
  if (existsSync(globalRulePath)) {
    const ruleBytes = Buffer.byteLength(readFileSync(globalRulePath, 'utf8'), 'utf8');
    if (ruleBytes > MAX_GLOBAL_RULE_BYTES) {
      errors.push(`rules/AGENTS.md is ${ruleBytes} bytes (hard cap: ${MAX_GLOBAL_RULE_BYTES} bytes / 3.5 KB).`);
    }
  }
  checkRecastCleanliness(join(root, 'skills', 'recast'), errors);

  // Check relative links in root and user-facing docs
  for (const docRel of ['README.md', 'NOTICE.md', 'docs/panduan.md', 'docs/installation.md']) {
    const docPath = join(root, docRel);
    if (existsSync(docPath)) checkRelativeLinks(root, docRel, errors);
  }

  if (agyHooks) {
    const raw = JSON.stringify(agyHooks);
    for (const m of raw.matchAll(/\.\/hooks\/([a-z0-9-]+\.mjs)/g)) {
      if (!existsSync(join(root, 'hooks', m[1]))) {
        errors.push(`hooks.json references missing hook script: ./hooks/${m[1]}`);
      }
    }
    const agySecretsGroup = (agyHooks['hanster-suite']?.PreToolUse || []).find((g) =>
      (g.hooks || []).some((h) => String(h.command || '').includes('guard-secrets.mjs'))
    );
    if (!agySecretsGroup || !String(agySecretsGroup.matcher || '').split('|').includes('grep_search')) {
      errors.push('hooks.json guard-secrets matcher must include grep_search.');
    }
    const agyWslDiskGroup = (agyHooks['hanster-suite']?.PreToolUse || []).find((g) =>
      (g.hooks || []).some((h) => String(h.command || '').includes('guard-wsl-disk.mjs'))
    );
    const agyWslMatchers = String(agyWslDiskGroup?.matcher || '').split('|');
    if (!agyWslDiskGroup || !['run_command', 'write_file', 'edit_file'].every((t) => agyWslMatchers.includes(t))) {
      errors.push('hooks.json guard-wsl-disk matcher must include run_command, write_file, and edit_file.');
    }
  }
  for (const [manifestRel, manifestObj] of [
    ['hooks/claude-codex-hooks.json', ccHooks],
    ['hooks/codex-hooks.json', codexHooks],
  ]) {
    if (!manifestObj) continue;
    const raw = JSON.stringify(manifestObj);
    for (const m of raw.matchAll(/hooks\/([a-z0-9-]+\.mjs)/g)) {
      if (!existsSync(join(root, 'hooks', m[1]))) {
        errors.push(`${manifestRel} references missing hook script: hooks/${m[1]}`);
      }
    }
    const secretsGroup = (manifestObj.hooks?.PreToolUse || []).find((g) =>
      (g.hooks || []).some((h) => String(h.command || '').includes('guard-secrets.mjs'))
    );
    if (!secretsGroup || !String(secretsGroup.matcher || '').split('|').includes('Grep')) {
      errors.push(`${manifestRel} guard-secrets matcher must include Grep.`);
    }
    for (const group of manifestObj.hooks?.PreToolUse || []) {
      const rawMatcher = String(group.matcher || '');
      if (rawMatcher) {
        let partialRe;
        let fullRe;
        try {
          partialRe = new RegExp(rawMatcher);
          fullRe = new RegExp(`^(?:${rawMatcher})$`);
        } catch {
          errors.push(`${manifestRel} PreToolUse matcher "${rawMatcher}" is not a valid regular expression.`);
        }
        if (partialRe && fullRe && (partialRe.test('Bash') || fullRe.test('Bash')) && !fullRe.test('PowerShell')) {
          errors.push(`${manifestRel} PreToolUse matcher "${rawMatcher}" includes Bash without PowerShell.`);
        }
      }
      if (manifestRel === 'hooks/codex-hooks.json') {
        for (const h of group.hooks || []) {
          const cmd = String(h.command || '');
          if (/hooks\/guard-[a-z0-9-]+\.mjs/.test(cmd) && !/--client\s+codex\b/.test(cmd)) {
            errors.push(`${manifestRel} guard hook command must pass "--client codex": ${cmd}`);
          }
        }
      }
    }
  }
  if (ccHooks && codexHooks) {
    const ccMatchers = (ccHooks.hooks?.PreToolUse || []).map((g) => g.matcher);
    const codexMatchers = (codexHooks.hooks?.PreToolUse || []).map((g) => g.matcher);
    if (JSON.stringify(ccMatchers) !== JSON.stringify(codexMatchers)) {
      errors.push(`hooks/codex-hooks.json PreToolUse matchers [${codexMatchers.join(', ')}] do not match hooks/claude-codex-hooks.json [${ccMatchers.join(', ')}].`);
    }
    const ccWslDiskGroup = (ccHooks.hooks?.PreToolUse || []).find((g) =>
      (g.hooks || []).some((h) => String(h.command || '').includes('guard-wsl-disk.mjs'))
    );
    const ccWslMatchers = String(ccWslDiskGroup?.matcher || '').split('|');
    if (!ccWslDiskGroup || !['Bash', 'PowerShell', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].every((t) => ccWslMatchers.includes(t))) {
      errors.push('hooks/claude-codex-hooks.json guard-wsl-disk matcher must include Bash, PowerShell, Write, Edit, MultiEdit, and NotebookEdit.');
    }
    const codexWslDiskGroup = (codexHooks.hooks?.PreToolUse || []).find((g) =>
      (g.hooks || []).some((h) => String(h.command || '').includes('guard-wsl-disk.mjs'))
    );
    if (!codexWslDiskGroup) {
      errors.push('hooks/codex-hooks.json must register guard-wsl-disk.mjs.');
    }
  }

  // 4. Verify suite-map.md lists every shipped skill as Shipped
  const mapPath = join(root, 'skills', 'ask-hanster', 'references', 'suite-map.md');
  if (existsSync(mapPath)) {
    const mapText = readFileSync(mapPath, 'utf8');
    for (const slug of shipped) {
      const re = new RegExp(`\`/?${slug.replace(/-/g, '\\-')}\`[^\\n]*\\|\\s*Shipped`);
      if (!re.test(mapText)) {
        errors.push(`suite-map.md does not mark shipped skill "${slug}" as Shipped.`);
      }
    }
  } else {
    errors.push('Missing skills/ask-hanster/references/suite-map.md');
  }

  return { ok: errors.length === 0, shipped, errors, warnings };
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

const isCli = process.argv[1] && realPath(process.argv[1]) === realPath(import.meta.filename);
if (isCli) {
  const res = checkSuite();
  if (!res.ok) {
    console.error('check-suite FAILED:');
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  if (res.warnings.length) {
    console.warn(`check-suite WARNINGS (${res.warnings.length}):`);
    for (const w of res.warnings) console.warn(`  - ${w}`);
  }
  console.log(`check-suite PASSED (${res.shipped.length} shipped skills: ${res.shipped.join(', ')})`);
}
