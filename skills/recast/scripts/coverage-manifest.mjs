#!/usr/bin/env node
// Pure Node built-in coverage manifest inventory, recording, and validation helpers.
// Zero network, zero child_process, zero external dependencies.

import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_SCHEMA = 'recast-coverage-manifest/v1';
const OS_JUNK_FILES = new Set(['.ds_store', 'thumbs.db']);

export class CoverageError extends Error {}

export function realPath(filePath) {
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

export function isCliEntry(metaUrl) {
  if (!process.argv[1] || !existsSync(process.argv[1])) return false;
  return realPath(process.argv[1]) === realPath(fileURLToPath(metaUrl));
}

export function resolveHomeDir(env = process.env) {
  const raw = process.platform === 'win32'
    ? (env.USERPROFILE || env.HOME)
    : (env.HOME || env.USERPROFILE);
  return raw && raw.trim() ? raw.trim() : homedir();
}

export function resolveOutputPath(targetPath) {
  const abs = resolve(targetPath);
  let parent = dirname(abs);
  while (!existsSync(parent)) {
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  return resolve(realPath(parent), relative(parent, abs));
}

export function isPathInside(candidatePath, rootDir) {
  const cand = resolveOutputPath(candidatePath);
  const root = realPath(rootDir);
  const a = process.platform === 'win32' ? cand.toLowerCase() : cand;
  const b = process.platform === 'win32' ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function normalizeItemId(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text) return '';
  // Split optional library prefix (e.g. "global:screens/a.png") without mistaking a Windows drive letter.
  let prefix = '';
  const colonIdx = text.indexOf(':');
  if (colonIdx > 1) {
    prefix = text.slice(0, colonIdx + 1);
    text = text.slice(colonIdx + 1);
  }
  text = text.replace(/\\/g, '/');
  while (text.startsWith('./')) text = text.slice(2);
  return prefix + text;
}

export function scanLibraryFiles(rootDir) {
  const root = realPath(rootDir);
  const files = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        if (OS_JUNK_FILES.has(entry.name.toLowerCase())) continue;
        const rel = relative(root, full).split(sep).join('/');
        const data = readFileSync(full);
        const sha256 = createHash('sha256').update(data).digest('hex');
        files.push({ path: rel, bytes: data.length, sha256 });
      }
    }
  };
  walk(root);
  files.sort((a, b) => compareStrings(a.path, b.path));
  const treeHash = createHash('sha256');
  for (const f of files) treeHash.update(`${f.path}\0${f.bytes}\0${f.sha256}\n`);
  return { root, files, tree_sha256: treeHash.digest('hex') };
}

export function discoverLibraries({ dirs = [], cwd = process.cwd(), env = process.env, includeDefault = dirs.length === 0 } = {}) {
  const libraries = [];
  const seenRoots = new Set();

  if (includeDefault) {
    const candidates = [
      { label: 'project', kind: 'project', path: resolve(cwd, '.recast', 'references') },
      { label: 'global', kind: 'global', path: resolve(resolveHomeDir(env), '.recast', 'references') },
    ];
    for (const cand of candidates) {
      if (!existsSync(cand.path)) continue;
      let st;
      try {
        st = statSync(cand.path);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      const rp = realPath(cand.path);
      const key = process.platform === 'win32' ? rp.toLowerCase() : rp;
      if (seenRoots.has(key)) continue;
      seenRoots.add(key);
      const scanned = scanLibraryFiles(rp);
      if (scanned.files.length === 0) continue;
      libraries.push({
        label: cand.label,
        kind: cand.kind,
        root: scanned.root,
        files: scanned.files,
        tree_sha256: scanned.tree_sha256,
      });
    }
  }

  if (dirs.length > 0) {
    const explicitDirs = [];
    for (const dir of dirs) {
      if (typeof dir !== 'string' || !dir.trim()) {
        throw new CoverageError('Library directory path must be non-empty.');
      }
      const abs = resolve(cwd, dir);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) {
        throw new CoverageError(`Library directory not found or not a directory: ${dir}`);
      }
      const rp = realPath(abs);
      const key = process.platform === 'win32' ? rp.toLowerCase() : rp;
      if (seenRoots.has(key)) continue;
      seenRoots.add(key);
      explicitDirs.push(rp);
    }
    const multiTotal = libraries.length + explicitDirs.length > 1;
    for (let i = 0; i < explicitDirs.length; i++) {
      const scanned = scanLibraryFiles(explicitDirs[i]);
      libraries.push({
        label: multiTotal ? `dir${i + 1}` : 'library',
        kind: 'explicit',
        root: scanned.root,
        files: scanned.files,
        tree_sha256: scanned.tree_sha256,
      });
    }
  }

  const mode = dirs.length === 0 ? 'default' : includeDefault ? 'combined' : 'explicit';
  return { mode, libraries };
}

export function buildInventory(libraries) {
  const multi = libraries.length > 1;
  const items = [];
  for (const lib of libraries) {
    for (const file of lib.files) {
      const id = multi ? `${lib.label}:${file.path}` : file.path;
      items.push({
        id,
        library: lib.label,
        path: file.path,
        bytes: file.bytes,
        sha256: file.sha256,
      });
    }
  }
  items.sort((a, b) => compareStrings(a.id, b.id));
  return items;
}

export function assertSafeManifestWritePath(outPath, libraryRoots, { allowExisting = false } = {}) {
  if (typeof outPath !== 'string' || !outPath.trim()) {
    throw new CoverageError('Manifest path is required.');
  }
  const resolved = resolveOutputPath(outPath);
  if (!/\.json$/i.test(basename(resolved))) {
    throw new CoverageError('Choose a .json manifest destination outside the library directory.');
  }
  for (const root of libraryRoots) {
    if (isPathInside(resolved, root)) {
      throw new CoverageError('Manifest destination must be outside the read-only library directory.');
    }
  }
  const st = lstatSync(resolved, { throwIfNoEntry: false });
  if (st) {
    if (!allowExisting) {
      throw new CoverageError('Manifest destination already exists. Choose a new file path.');
    }
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
      throw new CoverageError('Manifest destination must be a regular file without links.');
    }
  }
  return resolved;
}

export function createCoverageManifest({
  dirs = [],
  outPath,
  exhaustive = false,
  includeDefault = dirs.length === 0,
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  const discovered = discoverLibraries({ dirs, includeDefault, cwd, env });
  const roots = discovered.libraries.map((l) => l.root);
  // Also protect default directories when writing.
  for (const p of [resolve(cwd, '.recast', 'references'), resolve(resolveHomeDir(env), '.recast', 'references')]) {
    if (existsSync(p)) roots.push(realPath(p));
  }
  const out = assertSafeManifestWritePath(outPath, roots, { allowExisting: false });
  const items = buildInventory(discovered.libraries);
  const now = new Date().toISOString();
  const manifest = {
    schema: MANIFEST_SCHEMA,
    created_at: now,
    updated_at: now,
    mode: discovered.mode,
    exhaustive: Boolean(exhaustive),
    libraries: discovered.libraries.map((lib) => {
      const entry = {
        label: lib.label,
        kind: lib.kind,
        item_count: lib.files.length,
        tree_sha256: lib.tree_sha256,
      };
      if (lib.kind === 'explicit') entry.root = lib.root;
      return entry;
    }),
    items,
    checked: [],
    skipped: [],
    shortlist: [],
    opened: [],
  };
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err?.code === 'EEXIST') {
      throw new CoverageError('Manifest destination already exists. Choose a new file path.');
    }
    throw err;
  }
  return { out, manifest };
}

function readManifestObject(manifestPath) {
  const st = lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.isSymbolicLink()) {
    throw new CoverageError('Manifest must be an existing regular file.');
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new CoverageError('Manifest file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schema !== MANIFEST_SCHEMA) {
    throw new CoverageError(`Manifest schema must be "${MANIFEST_SCHEMA}".`);
  }
  if (typeof parsed.exhaustive !== 'boolean') {
    throw new CoverageError('Manifest field "exhaustive" must be a boolean.');
  }
  if (!Array.isArray(parsed.libraries) || !Array.isArray(parsed.items) ||
      !Array.isArray(parsed.checked) || !Array.isArray(parsed.shortlist) || !Array.isArray(parsed.opened) ||
      (parsed.skipped !== undefined && !Array.isArray(parsed.skipped))) {
    throw new CoverageError('Manifest is missing required arrays (libraries, items, checked, shortlist, opened).');
  }
  return parsed;
}

export function recordCoverageEntries({
  manifestPath,
  check = [],
  skip = [],
  shortlist = [],
  open = [],
  exhaustive,
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  if (typeof manifestPath !== 'string' || !manifestPath.trim()) {
    throw new CoverageError('Manifest path is required.');
  }
  const absPath = resolve(cwd, manifestPath);
  const manifest = readManifestObject(absPath);

  const protectedRoots = [];
  for (const lib of manifest.libraries) {
    if (lib?.kind === 'explicit' && typeof lib.root === 'string' && existsSync(lib.root)) {
      protectedRoots.push(realPath(lib.root));
    }
  }
  for (const p of [resolve(cwd, '.recast', 'references'), resolve(resolveHomeDir(env), '.recast', 'references')]) {
    if (existsSync(p)) protectedRoots.push(realPath(p));
  }
  const safePath = assertSafeManifestWritePath(absPath, protectedRoots, { allowExisting: true });

  const knownIds = new Set();
  for (const item of manifest.items) {
    if (typeof item?.id === 'string' && item.id) knownIds.add(item.id);
  }

  const normalizeList = (values, flagName) => {
    const out = [];
    for (const raw of values) {
      const id = normalizeItemId(raw);
      if (!id) continue;
      if (!knownIds.has(id)) {
        throw new CoverageError(`Unknown manifest item for ${flagName}: ${raw}`);
      }
      out.push(id);
    }
    return out;
  };

  const addChecked = normalizeList(check, '--check');
  const addSkipped = normalizeList(skip, '--skip');
  const addShortlist = normalizeList(shortlist, '--shortlist');
  const addOpened = normalizeList(open, '--open');

  const addCheckSet = new Set(addChecked);
  for (const id of addSkipped) {
    if (addCheckSet.has(id)) {
      throw new CoverageError(`Item cannot be both checked and skipped in the same command: ${id}`);
    }
  }
  const addOpenSet = new Set(addOpened);
  for (const id of addSkipped) {
    if (addOpenSet.has(id)) {
      throw new CoverageError(`Item cannot be both opened and skipped in the same command: ${id}`);
    }
  }

  const checkedSet = new Set(manifest.checked);
  const skippedSet = new Set(manifest.skipped ?? []);
  const shortlistSet = new Set(manifest.shortlist);
  const openedSet = new Set(manifest.opened);

  for (const id of addChecked) {
    checkedSet.add(id);
    skippedSet.delete(id);
  }
  for (const id of addSkipped) {
    skippedSet.add(id);
    checkedSet.delete(id);
    openedSet.delete(id);
  }
  for (const id of addShortlist) shortlistSet.add(id);
  for (const id of addOpened) {
    openedSet.add(id);
    skippedSet.delete(id);
  }

  manifest.checked = [...checkedSet].sort(compareStrings);
  manifest.skipped = [...skippedSet].sort(compareStrings);
  manifest.shortlist = [...shortlistSet].sort(compareStrings);
  manifest.opened = [...openedSet].sort(compareStrings);
  if (typeof exhaustive === 'boolean') manifest.exhaustive = exhaustive;
  manifest.updated_at = new Date().toISOString();

  writeFileSync(safePath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  const total = knownIds.size;
  const checkedCount = manifest.checked.length;
  return {
    out: safePath,
    manifest,
    counts: {
      total,
      checked: checkedCount,
      skipped: Math.max(0, total - checkedCount),
      explicitly_skipped: manifest.skipped.length,
      shortlisted: manifest.shortlist.length,
      opened: manifest.opened.length,
    },
  };
}

function sameRootPath(a, b) {
  const ra = realPath(a);
  const rb = realPath(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

export function validateCoverage({
  manifestPath = '',
  dirs = [],
  includeDefaultLibraries = dirs.length === 0,
  cwd = process.cwd(),
  env = process.env,
  exhaustive = false,
  requireOpened = false,
  requireOpenedIfNonEmpty = false,
} = {}) {
  let expected;
  try {
    expected = discoverLibraries({ dirs, includeDefault: includeDefaultLibraries, cwd, env });
  } catch (err) {
    return {
      applicable: true,
      ok: false,
      verdict: 'FAIL',
      exhaustive: Boolean(exhaustive),
      libraries: [],
      counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
      issues: [{ code: 'invalid_library', message: err instanceof Error ? err.message : 'Invalid library directory.' }],
    };
  }

  // If no --dir was passed and default libraries are empty/absent:
  // - Without a manifest:
  //   - If --exhaustive or --require-opened was explicitly requested, fail (no audit coverage supplied).
  //   - Otherwise coverage gate is not applicable (preserves existing empty-library behavior).
  // - With a manifest whose mode is 'explicit' or 'combined': validate against its recorded explicit library roots.
  if (dirs.length === 0 && expected.libraries.length === 0) {
    if (!manifestPath) {
      if (exhaustive || requireOpened) {
        const issues = [];
        if (exhaustive) {
          issues.push({
            code: 'missing_manifest',
            message: 'Exhaustive check requires a coverage manifest; none was supplied.',
          });
        }
        if (requireOpened) {
          issues.push({
            code: 'no_opened_references',
            message: 'Opened references were required, but no coverage manifest was supplied.',
          });
        }
        return {
          applicable: true,
          ok: false,
          verdict: 'FAIL',
          exhaustive: Boolean(exhaustive),
          libraries: [],
          counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
          issues,
        };
      }
      return {
        applicable: false,
        ok: true,
        verdict: 'PASS',
        exhaustive: false,
        libraries: [],
        counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
        issues: [],
      };
    }
    try {
      const peek = readManifestObject(resolve(cwd, manifestPath));
      if (peek.mode === 'explicit' && peek.libraries.length > 0) {
        const roots = peek.libraries.map((l) => l?.root).filter((r) => typeof r === 'string' && r.trim());
        if (roots.length !== peek.libraries.length) {
          return {
            applicable: true,
            ok: false,
            verdict: 'FAIL',
            exhaustive: Boolean(exhaustive || peek.exhaustive),
            libraries: [],
            counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
            issues: [{ code: 'invalid_manifest', message: 'Explicit manifest library entry is missing its root directory.' }],
          };
        }
        expected = discoverLibraries({ dirs: roots, includeDefault: false, cwd, env });
      }
    } catch {
      // Fall through to standard manifest parsing error handling below.
    }
  }

  const liveItems = buildInventory(expected.libraries);
  const liveById = new Map(liveItems.map((item) => [item.id, item]));
  const totalLive = liveById.size;
  const librarySummary = expected.libraries.map((l) => ({
    label: l.label,
    kind: l.kind,
    item_count: l.files.length,
  }));

  if (!manifestPath) {
    if (totalLive === 0 && !exhaustive && !requireOpened) {
      return {
        applicable: false,
        ok: true,
        verdict: 'PASS',
        exhaustive: false,
        libraries: librarySummary,
        counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
        issues: [],
      };
    }
    const issues = [];
    if (totalLive > 0 || exhaustive) {
      issues.push({
        code: 'missing_manifest',
        message: totalLive > 0
          ? `Non-empty reference library (${totalLive} item(s)) requires a coverage manifest.`
          : 'Exhaustive check requires a coverage manifest; none was supplied.',
      });
    }
    if (requireOpened) {
      issues.push({
        code: 'no_opened_references',
        message: 'Opened references were required, but no coverage manifest was supplied.',
      });
    }
    return {
      applicable: true,
      ok: false,
      verdict: 'FAIL',
      exhaustive: Boolean(exhaustive),
      libraries: librarySummary,
      counts: {
        total: totalLive,
        checked: 0,
        skipped: totalLive,
        explicitly_skipped: 0,
        shortlisted: 0,
        opened: 0,
      },
      issues,
    };
  }

  const absManifest = resolve(cwd, manifestPath);
  for (const lib of expected.libraries) {
    if (isPathInside(absManifest, lib.root)) {
      return {
        applicable: true,
        ok: false,
        verdict: 'FAIL',
        exhaustive: Boolean(exhaustive),
        libraries: librarySummary,
        counts: { total: totalLive, checked: 0, skipped: totalLive, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
        issues: [{ code: 'manifest_inside_library', message: 'Coverage manifest must live outside the read-only library directory.' }],
      };
    }
  }

  let manifest;
  try {
    manifest = readManifestObject(absManifest);
  } catch (err) {
    return {
      applicable: true,
      ok: false,
      verdict: 'FAIL',
      exhaustive: Boolean(exhaustive),
      libraries: librarySummary,
      counts: { total: totalLive, checked: 0, skipped: totalLive, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
      issues: [{
        code: existsSync(absManifest) ? 'invalid_manifest' : 'missing_manifest',
        message: err instanceof Error ? err.message : 'Invalid coverage manifest.',
      }],
    };
  }

  const issues = [];

  // Ensure manifest is not inside any explicit root it declared either.
  for (const lib of manifest.libraries) {
    if (lib?.kind === 'explicit' && typeof lib.root === 'string' && existsSync(lib.root) && isPathInside(absManifest, lib.root)) {
      issues.push({ code: 'manifest_inside_library', message: 'Coverage manifest must live outside the read-only library directory.' });
    }
  }

  // Validate library set matches expected libraries.
  const matchedManifestIdx = new Set();
  const seenManifestLabels = new Set();
  for (const manLib of manifest.libraries) {
    if (!manLib || typeof manLib !== 'object' || typeof manLib.label !== 'string' || !manLib.label.trim()) {
      issues.push({ code: 'invalid_manifest', message: 'Manifest contains an invalid library entry.' });
      continue;
    }
    if (seenManifestLabels.has(manLib.label)) {
      issues.push({ code: 'duplicate_libraries', message: `Duplicate library label in manifest: ${manLib.label}` });
    }
    seenManifestLabels.add(manLib.label);
  }

  for (const expLib of expected.libraries) {
    let foundIdx = -1;
    for (let i = 0; i < manifest.libraries.length; i++) {
      if (matchedManifestIdx.has(i)) continue;
      const manLib = manifest.libraries[i];
      if (!manLib || typeof manLib !== 'object') continue;
      const matchesDefaultKind = (expLib.kind === 'project' || expLib.kind === 'global') && manLib.kind === expLib.kind;
      const matchesExplicitRoot = manLib.kind === 'explicit' && typeof manLib.root === 'string' &&
        existsSync(manLib.root) && sameRootPath(manLib.root, expLib.root);
      const matchesSingleExplicit = expLib.kind === 'explicit' && expected.libraries.length === 1 &&
        manifest.libraries.length === 1 && manLib.label === expLib.label;
      if (matchesDefaultKind || matchesExplicitRoot || matchesSingleExplicit) {
        foundIdx = i;
        break;
      }
    }
    if (foundIdx >= 0) matchedManifestIdx.add(foundIdx);
    else {
      issues.push({
        code: 'missing_library',
        message: `Manifest is missing active library "${expLib.label}" (${expLib.files.length} item(s)).`,
      });
    }
  }

  if (matchedManifestIdx.size < manifest.libraries.length) {
    const extraCount = manifest.libraries.length - matchedManifestIdx.size;
    issues.push({
      code: 'unexpected_library',
      message: `Manifest lists ${extraCount} unexpected or unmatched library entry(ies).`,
    });
  }

  // Validate manifest items against current library on disk.
  const manifestById = new Map();
  const duplicateItemIds = [];
  const invalidItemCount = [];
  for (const item of manifest.items) {
    const valid = Boolean(
      item && typeof item === 'object' && !Array.isArray(item) &&
      typeof item.id === 'string' && item.id.length > 0 && item.id === item.id.trim() &&
      typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256) &&
      Number.isInteger(item.bytes) && item.bytes >= 0
    );
    if (!valid) {
      invalidItemCount.push(item);
      continue;
    }
    if (manifestById.has(item.id)) {
      duplicateItemIds.push(item.id);
    } else {
      manifestById.set(item.id, item);
    }
  }

  if (invalidItemCount.length) {
    issues.push({ code: 'invalid_entries', message: `Manifest contains ${invalidItemCount.length} malformed item entry(ies).` });
  }
  if (duplicateItemIds.length) {
    issues.push({ code: 'duplicate_entries', message: `Duplicate item IDs in manifest.items (${duplicateItemIds.length}).`, items: duplicateItemIds.slice(0, 10) });
  }

  const omitted = [];
  const changed = [];
  const removed = [];
  for (const [id, live] of liveById) {
    const recorded = manifestById.get(id);
    if (!recorded) {
      omitted.push(id);
    } else if (recorded.sha256 !== live.sha256 || recorded.bytes !== live.bytes) {
      changed.push(id);
    }
  }
  for (const id of manifestById.keys()) {
    if (!liveById.has(id)) removed.push(id);
  }

  if (omitted.length) {
    issues.push({ code: 'omitted_items', message: `${omitted.length} library item(s) missing from manifest (omitted or added on disk).`, items: omitted.slice(0, 10) });
  }
  if (changed.length) {
    issues.push({ code: 'changed_items', message: `${changed.length} library item(s) changed on disk since manifest creation.`, items: changed.slice(0, 10) });
  }
  if (removed.length) {
    issues.push({ code: 'removed_items', message: `${removed.length} manifest item(s) no longer exist in the library.`, items: removed.slice(0, 10) });
  }

  // Validate recorded lists strictly (never trust self-declared counts).
  const inspectRecordedList = (field, list) => {
    const seen = new Set();
    const validSet = new Set();
    const duplicates = [];
    const unknown = [];
    let invalid = 0;
    for (const entry of list) {
      if (typeof entry !== 'string' || !entry.trim() || entry !== entry.trim()) {
        invalid++;
        continue;
      }
      if (seen.has(entry)) {
        duplicates.push(entry);
        continue;
      }
      seen.add(entry);
      if (!liveById.has(entry) || !manifestById.has(entry)) {
        unknown.push(entry);
      } else {
        validSet.add(entry);
      }
    }
    if (invalid) {
      issues.push({ code: 'invalid_entries', message: `Manifest.${field} contains ${invalid} invalid entry(ies).` });
    }
    if (duplicates.length) {
      issues.push({ code: 'duplicate_entries', message: `Manifest.${field} contains ${duplicates.length} duplicate entry(ies).`, items: duplicates.slice(0, 10) });
    }
    if (unknown.length) {
      issues.push({ code: 'unknown_entries', message: `Manifest.${field} contains ${unknown.length} unknown entry(ies).`, items: unknown.slice(0, 10) });
    }
    return validSet;
  };

  const checkedSet = inspectRecordedList('checked', manifest.checked);
  const skippedSet = inspectRecordedList('skipped', manifest.skipped ?? []);
  const shortlistSet = inspectRecordedList('shortlist', manifest.shortlist);
  const openedSet = inspectRecordedList('opened', manifest.opened);

  const conflicts = [];
  for (const id of skippedSet) {
    if (checkedSet.has(id) || openedSet.has(id)) conflicts.push(id);
  }
  if (conflicts.length) {
    issues.push({
      code: 'conflicting_entries',
      message: `${conflicts.length} item(s) marked both skipped and checked/opened.`,
      items: conflicts.slice(0, 10),
    });
  }

  const checkedCount = checkedSet.size;
  const skippedCount = Math.max(0, totalLive - checkedCount);
  const explicitlySkippedCount = skippedSet.size;
  const shortlistedCount = shortlistSet.size;
  const openedCount = openedSet.size;
  const isExhaustive = manifest.exhaustive === true || exhaustive === true;

  if (isExhaustive && (checkedCount < totalLive || explicitlySkippedCount > 0)) {
    issues.push({
      code: 'incomplete_exhaustive_audit',
      message: `Exhaustive audit incomplete: ${checkedCount}/${totalLive} checked (${skippedCount} skipped).`,
    });
  }

  if ((requireOpened && openedCount === 0) || (requireOpenedIfNonEmpty && totalLive > 0 && openedCount === 0)) {
    issues.push({
      code: 'no_opened_references',
      message: `Reference library has ${totalLive} item(s) but 0 opened references were recorded.`,
    });
  }

  const ok = issues.length === 0;
  return {
    applicable: true,
    ok,
    verdict: ok ? 'PASS' : 'FAIL',
    exhaustive: isExhaustive,
    libraries: librarySummary,
    counts: {
      total: totalLive,
      checked: checkedCount,
      skipped: skippedCount,
      explicitly_skipped: explicitlySkippedCount,
      shortlisted: shortlistedCount,
      opened: openedCount,
    },
    issues,
  };
}
