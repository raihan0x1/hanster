#!/usr/bin/env node
// Pure Node built-in coverage manifest inventory, recording, locking, and validation helpers.
// Zero network, zero child_process, zero external dependencies.

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, existsSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync,
  writeFileSync, writeSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_SCHEMA = 'recast-coverage-manifest/v1';
export const SHORT_HASH_LEN = 12;

const OS_JUNK_FILES = new Set(['.ds_store', 'thumbs.db']);
const MAX_WALK_DEPTH = 32;
const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_CORRUPT_LOCK_GRACE_MS = 2_000;
const SHORT_HASH_RE = new RegExp(`^[a-f0-9]{${SHORT_HASH_LEN}}$`);
const FULL_HASH_RE = /^[a-f0-9]{64}$/;
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

export class CoverageError extends Error {}

function syncSleep(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, Math.max(1, ms));
}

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

function pathKey(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

export function isPathInside(candidatePath, rootDir) {
  const cand = resolveOutputPath(candidatePath);
  const root = realPath(rootDir);
  const a = pathKey(cand);
  const b = pathKey(root);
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

export function shortHash(sha256) {
  return sha256.slice(0, SHORT_HASH_LEN);
}

export function writeFileAtomic(targetPath, content) {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.${basename(targetPath)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o600 });
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        renameSync(tmpPath, targetPath);
        return;
      } catch (err) {
        if (process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(err?.code) && attempt < 4) {
          syncSleep(10);
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors when temp file was never created or already renamed.
    }
    throw err;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function parseLockPayload(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
      Number.isInteger(parsed.pid) && parsed.pid > 0 &&
      typeof parsed.host === 'string' && parsed.host.trim().length > 0 &&
      typeof parsed.token === 'string' && parsed.token.length > 0
    ) {
      return { pid: parsed.pid, host: parsed.host.trim(), token: parsed.token, at: parsed.at };
    }
  } catch {
    // Empty or half-written lock file.
  }
  return null;
}

function shouldRecoverLock(parsed, { ageMs, lockHost, staleMs, corruptGraceMs }) {
  if (parsed) {
    if (parsed.host === lockHost) {
      // Same host: recover only if the holding PID is dead, never while alive regardless of lock age.
      return !isPidAlive(parsed.pid);
    }
    return ageMs > staleMs;
  }
  // Empty or half-written lock: give a fresh writer a grace window before recovering.
  return ageMs >= corruptGraceMs;
}

export function withManifestLock(manifestPath, fn, {
  timeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  staleMs = DEFAULT_STALE_LOCK_MS,
  corruptGraceMs = DEFAULT_CORRUPT_LOCK_GRACE_MS,
  host = hostname(),
} = {}) {
  const lockPath = `${manifestPath}.lock`;
  const lockHost = typeof host === 'string' && host.trim() ? host.trim() : hostname();
  const effectiveCorruptGraceMs = Math.max(0, corruptGraceMs);
  const token = `${process.pid}:${Date.now()}:${randomBytes(8).toString('hex')}`;
  const payload = JSON.stringify({ token, pid: process.pid, host: lockHost, at: Date.now() }) + '\n';
  const deadline = Date.now() + timeoutMs;

  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  let acquired = false;
  while (!acquired) {
    try {
      const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      try {
        writeSync(fd, payload);
      } catch (writeErr) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close errors during write failure cleanup.
        }
        try {
          unlinkSync(lockPath);
        } catch {
          // Ignore unlink errors during write failure cleanup.
        }
        throw writeErr;
      }
      closeSync(fd);
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      const st = lstatSync(lockPath, { throwIfNoEntry: false });
      if (st) {
        if (st.isSymbolicLink() || !st.isFile()) {
          throw new CoverageError(`Manifest lock path is not a regular file: ${basename(lockPath)}`);
        }
        try {
          const existing = readFileSync(lockPath, 'utf8');
          const parsed = parseLockPayload(existing);
          const ageMs = Date.now() - st.mtimeMs;
          if (shouldRecoverLock(parsed, { ageMs, lockHost, staleMs, corruptGraceMs: effectiveCorruptGraceMs })) {
            const stAgain = lstatSync(lockPath, { throwIfNoEntry: false });
            if (stAgain && !stAgain.isSymbolicLink() && stAgain.isFile()) {
              const existingAgain = readFileSync(lockPath, 'utf8');
              const ageAgain = Date.now() - stAgain.mtimeMs;
              const sameFile = existingAgain === existing &&
                stAgain.mtimeMs === st.mtimeMs &&
                stAgain.size === st.size &&
                stAgain.ino === st.ino;
              if (sameFile && shouldRecoverLock(parseLockPayload(existingAgain), {
                ageMs: ageAgain,
                lockHost,
                staleMs,
                corruptGraceMs: effectiveCorruptGraceMs,
              })) {
                unlinkSync(lockPath);
                continue;
              }
            }
          }
        } catch {
          // Another process may have already cleaned or replaced the lock.
        }
      }
      if (Date.now() >= deadline) {
        throw new CoverageError(`Timed out waiting for manifest lock: ${basename(lockPath)}`);
      }
      syncSleep(5 + Math.floor(Math.random() * 20));
    }
  }

  try {
    return fn();
  } finally {
    // Release ONLY our own lock file (verify token matches before unlinking).
    try {
      const current = readFileSync(lockPath, 'utf8');
      if (current === payload) unlinkSync(lockPath);
    } catch {
      // Lock already removed or unreadable; never unlink an unknown owner's lock.
    }
  }
}

export function scanLibraryFiles(rootDir) {
  const root = realPath(rootDir);
  const files = [];
  const brokenSymlinks = [];
  const symlinkCycles = [];
  const depthExceeded = [];
  const dirRoots = new Set([root]);
  const dirRootKeys = new Set([pathKey(root)]);

  const recordDirRoot = (rp) => {
    const k = pathKey(rp);
    if (!dirRootKeys.has(k)) {
      dirRootKeys.add(k);
      dirRoots.add(rp);
    }
  };

  const walk = (dir, relPrefix, activeAncestors, depth) => {
    if (depth > MAX_WALK_DEPTH) {
      depthExceeded.push(relPrefix || '.');
      return;
    }
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const nextReal = realPath(full);
        const nextKey = pathKey(nextReal);
        if (activeAncestors.has(nextKey)) {
          symlinkCycles.push(rel);
          continue;
        }
        recordDirRoot(nextReal);
        activeAncestors.add(nextKey);
        walk(full, rel, activeAncestors, depth + 1);
        activeAncestors.delete(nextKey);
      } else if (entry.isFile()) {
        if (OS_JUNK_FILES.has(entry.name.toLowerCase())) continue;
        const data = readFileSync(full);
        const sha256 = createHash('sha256').update(data).digest('hex');
        files.push({ path: rel, bytes: data.length, sha256 });
      } else if (entry.isSymbolicLink()) {
        let targetStat;
        try {
          targetStat = statSync(full);
        } catch (err) {
          brokenSymlinks.push({ path: rel, code: err?.code || 'BROKEN' });
          continue;
        }
        if (targetStat.isDirectory()) {
          const targetReal = realPath(full);
          const targetKey = pathKey(targetReal);
          if (activeAncestors.has(targetKey)) {
            symlinkCycles.push(rel);
            continue;
          }
          recordDirRoot(targetReal);
          activeAncestors.add(targetKey);
          walk(full, rel, activeAncestors, depth + 1);
          activeAncestors.delete(targetKey);
        } else if (targetStat.isFile()) {
          if (OS_JUNK_FILES.has(entry.name.toLowerCase())) continue;
          const data = readFileSync(full);
          const sha256 = createHash('sha256').update(data).digest('hex');
          files.push({ path: rel, bytes: data.length, sha256 });
        }
      }
    }
  };

  walk(root, '', new Set([pathKey(root)]), 0);
  files.sort((a, b) => compareStrings(a.path, b.path));
  brokenSymlinks.sort((a, b) => compareStrings(a.path, b.path));
  symlinkCycles.sort(compareStrings);
  depthExceeded.sort(compareStrings);
  const treeHash = createHash('sha256');
  for (const f of files) treeHash.update(`${f.path}\0${f.bytes}\0${f.sha256}\n`);
  return {
    root,
    dirRoots: [...dirRoots],
    files,
    brokenSymlinks,
    symlinkCycles,
    depthExceeded,
    tree_sha256: treeHash.digest('hex'),
  };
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
      const key = pathKey(rp);
      if (seenRoots.has(key)) continue;
      seenRoots.add(key);
      const scanned = scanLibraryFiles(rp);
      if (
        scanned.files.length === 0 &&
        scanned.brokenSymlinks.length === 0 &&
        scanned.symlinkCycles.length === 0 &&
        scanned.depthExceeded.length === 0
      ) continue;
      libraries.push({
        label: cand.label,
        kind: cand.kind,
        root: scanned.root,
        dirRoots: scanned.dirRoots,
        files: scanned.files,
        brokenSymlinks: scanned.brokenSymlinks,
        symlinkCycles: scanned.symlinkCycles,
        depthExceeded: scanned.depthExceeded,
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
      const key = pathKey(rp);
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
        dirRoots: scanned.dirRoots,
        files: scanned.files,
        brokenSymlinks: scanned.brokenSymlinks,
        symlinkCycles: scanned.symlinkCycles,
        depthExceeded: scanned.depthExceeded,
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

function collectAllDirRoots(libraries, { cwd = process.cwd(), env = process.env } = {}) {
  const roots = new Set();
  for (const lib of libraries) {
    if (Array.isArray(lib.dirRoots)) {
      for (const r of lib.dirRoots) roots.add(r);
    } else if (typeof lib.root === 'string' && existsSync(lib.root)) {
      roots.add(realPath(lib.root));
      try {
        for (const r of scanLibraryFiles(lib.root).dirRoots) roots.add(r);
      } catch {
        // Ignore scan errors during extra root collection.
      }
    }
  }
  for (const p of [resolve(cwd, '.recast', 'references'), resolve(resolveHomeDir(env), '.recast', 'references')]) {
    if (!existsSync(p)) continue;
    try {
      if (statSync(p).isDirectory()) {
        for (const r of scanLibraryFiles(p).dirRoots) roots.add(r);
      }
    } catch {
      roots.add(realPath(p));
    }
  }
  return [...roots];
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
  exhaustive = true,
  partialReason = null,
  includeDefault = dirs.length === 0,
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  if (typeof exhaustive !== 'boolean') {
    throw new CoverageError('Option "exhaustive" must be a boolean.');
  }
  const cleanReason = typeof partialReason === 'string' ? partialReason.trim() : '';
  if (!exhaustive && !cleanReason) {
    throw new CoverageError('Partial manifest requires a non-empty --reason.');
  }
  if (exhaustive && cleanReason) {
    throw new CoverageError('Cannot combine --exhaustive with a partial reason.');
  }

  const discovered = discoverLibraries({ dirs, includeDefault, cwd, env });
  const allBroken = [];
  const multi = discovered.libraries.length > 1;
  for (const lib of discovered.libraries) {
    for (const b of lib.brokenSymlinks) {
      allBroken.push(multi ? `${lib.label}:${b.path}` : b.path);
    }
  }
  if (allBroken.length > 0) {
    throw new CoverageError(`Broken symlink(s) in library: ${allBroken.slice(0, 10).join(', ')}`);
  }

  const roots = collectAllDirRoots(discovered.libraries, { cwd, env });
  const out = assertSafeManifestWritePath(outPath, roots, { allowExisting: false });
  const items = buildInventory(discovered.libraries);
  const now = new Date().toISOString();
  const manifest = {
    schema: MANIFEST_SCHEMA,
    created_at: now,
    updated_at: now,
    mode: discovered.mode,
    exhaustive,
    partial_reason: exhaustive ? null : cleanReason,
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
  if (parsed.partial_reason !== undefined && parsed.partial_reason !== null && typeof parsed.partial_reason !== 'string') {
    throw new CoverageError('Manifest field "partial_reason" must be a string or null.');
  }
  if (!Array.isArray(parsed.libraries) || !Array.isArray(parsed.items) ||
      !Array.isArray(parsed.checked) || !Array.isArray(parsed.shortlist) || !Array.isArray(parsed.opened) ||
      (parsed.skipped !== undefined && !Array.isArray(parsed.skipped))) {
    throw new CoverageError('Manifest is missing required arrays (libraries, items, checked, shortlist, opened).');
  }
  return parsed;
}

function resolveLibraryRootForManifest(lib, { cwd = process.cwd(), env = process.env } = {}) {
  if (!lib || typeof lib !== 'object') return null;
  if (lib.kind === 'project') return resolve(cwd, '.recast', 'references');
  if (lib.kind === 'global') return resolve(resolveHomeDir(env), '.recast', 'references');
  if (lib.kind === 'explicit' && typeof lib.root === 'string' && lib.root.trim()) return lib.root;
  return null;
}

function hashLibraryItemLive(manifest, item, { cwd = process.cwd(), env = process.env } = {}) {
  const lib = manifest.libraries.find((l) => l?.label === item.library);
  const libRoot = resolveLibraryRootForManifest(lib, { cwd, env });
  if (!libRoot || !existsSync(libRoot)) {
    throw new CoverageError(`Cannot locate library "${item.library}" on disk to hash item: ${item.id}`);
  }
  const relPath = typeof item.path === 'string' && item.path ? item.path : item.id;
  const fullPath = join(realPath(libRoot), ...relPath.split('/'));
  let st;
  try {
    st = statSync(fullPath);
  } catch {
    throw new CoverageError(`Library item missing on disk while recording: ${item.id}`);
  }
  if (!st.isFile()) {
    throw new CoverageError(`Library item is not a readable file: ${item.id}`);
  }
  const data = readFileSync(fullPath);
  return shortHash(createHash('sha256').update(data).digest('hex'));
}

function entryMapFromHashedList(list) {
  const map = new Map();
  for (const entry of list) {
    if (entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id) {
      map.set(entry.id, entry);
    }
  }
  return map;
}

function entryMapFromSkippedList(list) {
  const map = new Map();
  for (const entry of list) {
    if (entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id) {
      map.set(entry.id, entry);
    }
  }
  return map;
}

export function recordCoverageEntries({
  manifestPath,
  check = [],
  skip = [],
  shortlist = [],
  open = [],
  exhaustive,
  partialReason,
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  if (typeof manifestPath !== 'string' || !manifestPath.trim()) {
    throw new CoverageError('Manifest path is required.');
  }
  if (exhaustive === false) {
    const clean = typeof partialReason === 'string' ? partialReason.trim() : '';
    if (!clean) throw new CoverageError('Partial opt-out requires a non-empty --reason.');
  }
  const absPath = resolveOutputPath(resolve(cwd, manifestPath));

  return withManifestLock(absPath, () => {
    const manifest = readManifestObject(absPath);

    const protectedRoots = collectAllDirRoots(
      manifest.libraries.map((lib) => ({ root: resolveLibraryRootForManifest(lib, { cwd, env }) })).filter((x) => x.root),
      { cwd, env },
    );
    const safePath = assertSafeManifestWritePath(absPath, protectedRoots, { allowExisting: true });

    const itemById = new Map();
    for (const item of manifest.items) {
      if (typeof item?.id === 'string' && item.id) itemById.set(item.id, item);
    }

    const normalizeList = (values, flagName) => {
      const out = [];
      for (const raw of values) {
        const id = normalizeItemId(raw);
        if (!id) continue;
        if (!itemById.has(id)) {
          throw new CoverageError(`Unknown manifest item for ${flagName}: ${raw}`);
        }
        out.push(id);
      }
      return out;
    };

    const addChecked = normalizeList(check, '--check');
    const addShortlist = normalizeList(shortlist, '--shortlist');
    const addOpened = normalizeList(open, '--open');

    // Normalize skip entries: each must be { id, reason } with non-blank reason.
    const addSkipped = [];
    for (const entry of skip) {
      const rawId = typeof entry === 'string' ? entry : entry?.id;
      const rawReason = typeof entry === 'string' ? '' : entry?.reason;
      const id = normalizeItemId(rawId);
      if (!id) continue;
      if (!itemById.has(id)) {
        throw new CoverageError(`Unknown manifest item for --skip: ${rawId}`);
      }
      const cleanReason = typeof rawReason === 'string' ? rawReason.trim() : '';
      if (!cleanReason) {
        throw new CoverageError(`--skip requires a non-empty --reason for item: ${id}`);
      }
      addSkipped.push({ id, reason: cleanReason });
    }

    const addCheckSet = new Set(addChecked);
    const addOpenSet = new Set(addOpened);
    for (const { id } of addSkipped) {
      if (addCheckSet.has(id)) {
        throw new CoverageError(`Item cannot be both checked and skipped in the same command: ${id}`);
      }
      if (addOpenSet.has(id)) {
        throw new CoverageError(`Item cannot be both opened and skipped in the same command: ${id}`);
      }
    }

    const now = new Date().toISOString();
    const checkedMap = entryMapFromHashedList(manifest.checked);
    const openedMap = entryMapFromHashedList(manifest.opened);
    const skippedMap = entryMapFromSkippedList(manifest.skipped ?? []);
    const shortlistSet = new Set(manifest.shortlist.filter((s) => typeof s === 'string' && s));

    // Cache live hashes within this single record invocation.
    const liveHashCache = new Map();
    const getLiveShortHash = (id) => {
      if (!liveHashCache.has(id)) {
        liveHashCache.set(id, hashLibraryItemLive(manifest, itemById.get(id), { cwd, env }));
      }
      return liveHashCache.get(id);
    };

    for (const id of addChecked) {
      checkedMap.set(id, { id, sha256_prefix: getLiveShortHash(id), recorded_at: now });
      skippedMap.delete(id);
    }
    for (const id of addOpened) {
      openedMap.set(id, { id, sha256_prefix: getLiveShortHash(id), recorded_at: now });
      skippedMap.delete(id);
    }
    for (const { id, reason } of addSkipped) {
      skippedMap.set(id, { id, reason, recorded_at: now });
      checkedMap.delete(id);
      openedMap.delete(id);
    }
    for (const id of addShortlist) shortlistSet.add(id);

    manifest.checked = [...checkedMap.values()].sort((a, b) => compareStrings(a.id, b.id));
    manifest.skipped = [...skippedMap.values()].sort((a, b) => compareStrings(a.id, b.id));
    manifest.shortlist = [...shortlistSet].sort(compareStrings);
    manifest.opened = [...openedMap.values()].sort((a, b) => compareStrings(a.id, b.id));
    if (exhaustive === false) {
      manifest.exhaustive = false;
      manifest.partial_reason = partialReason.trim();
    } else if (exhaustive === true) {
      manifest.exhaustive = true;
      manifest.partial_reason = null;
    }
    manifest.updated_at = now;

    writeFileAtomic(safePath, JSON.stringify(manifest, null, 2) + '\n');

    const total = itemById.size;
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
  });
}

function sameRootPath(a, b) {
  return pathKey(realPath(a)) === pathKey(realPath(b));
}

export function validateCoverage({
  manifestPath = '',
  dirs = [],
  includeDefaultLibraries = dirs.length === 0,
  cwd = process.cwd(),
  env = process.env,
  exhaustive = false,
  partial = false,
  partialReason = '',
  requireOpened = false,
  requireOpenedIfNonEmpty = false,
} = {}) {
  if (partial && exhaustive) {
    throw new CoverageError('Cannot combine --partial and --exhaustive.');
  }
  const cliPartialReason = typeof partialReason === 'string' ? partialReason.trim() : '';
  if (partial && !cliPartialReason) {
    throw new CoverageError('--partial requires a non-empty --reason.');
  }

  let expected;
  try {
    expected = discoverLibraries({ dirs, includeDefault: includeDefaultLibraries, cwd, env });
  } catch (err) {
    return {
      applicable: true,
      ok: false,
      verdict: 'FAIL',
      exhaustive: !partial,
      partial: Boolean(partial),
      partial_reason: partial ? cliPartialReason : null,
      libraries: [],
      counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
      warnings: [],
      issues: [{ code: 'invalid_library', message: err instanceof Error ? err.message : 'Invalid library directory.' }],
    };
  }

  // If no --dir was passed and default libraries are empty/absent:
  // - Without a manifest:
  //   - If --exhaustive or --require-opened was explicitly requested, fail (no audit coverage supplied).
  //   - Otherwise coverage gate is not applicable (preserves existing empty-library behavior).
  // - With a manifest whose mode is 'explicit': validate against its recorded explicit library roots.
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
          exhaustive: true,
          partial: false,
          partial_reason: null,
          libraries: [],
          counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
          warnings: [],
          issues,
        };
      }
      return {
        applicable: false,
        ok: true,
        verdict: 'PASS',
        exhaustive: true,
        partial: false,
        partial_reason: null,
        libraries: [],
        counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
        warnings: [],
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
            exhaustive: !partial,
            partial: Boolean(partial),
            partial_reason: partial ? cliPartialReason : null,
            libraries: [],
            counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
            warnings: [],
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
  const multi = expected.libraries.length > 1;
  const brokenSymlinks = [];
  const symlinkCycles = [];
  const depthExceeded = [];
  for (const lib of expected.libraries) {
    for (const b of lib.brokenSymlinks ?? []) {
      brokenSymlinks.push(multi ? `${lib.label}:${b.path}` : b.path);
    }
    for (const c of lib.symlinkCycles ?? []) {
      symlinkCycles.push(multi ? `${lib.label}:${c}` : c);
    }
    for (const d of lib.depthExceeded ?? []) {
      depthExceeded.push(multi ? `${lib.label}:${d}` : d);
    }
  }
  const brokenCount = brokenSymlinks.length;
  const totalLive = liveById.size + brokenCount;
  const librarySummary = expected.libraries.map((l) => ({
    label: l.label,
    kind: l.kind,
    item_count: l.files.length + (l.brokenSymlinks?.length ?? 0),
  }));

  if (!manifestPath) {
    if (
      totalLive === 0 &&
      brokenSymlinks.length === 0 &&
      symlinkCycles.length === 0 &&
      depthExceeded.length === 0 &&
      !exhaustive &&
      !requireOpened
    ) {
      return {
        applicable: false,
        ok: true,
        verdict: 'PASS',
        exhaustive: !partial,
        partial: Boolean(partial),
        partial_reason: partial ? cliPartialReason : null,
        libraries: librarySummary,
        counts: { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
        warnings: [],
        issues: [],
      };
    }
    const issues = [];
    const warnings = [];
    if (brokenSymlinks.length > 0) {
      issues.push({
        code: 'broken_symlinks',
        message: `${brokenSymlinks.length} broken symlink(s) found in library.`,
        items: brokenSymlinks.slice(0, 10),
      });
    }
    if (depthExceeded.length > 0) {
      const msg = `${depthExceeded.length} directory path(s) exceeded maximum scan depth (${MAX_WALK_DEPTH}) and were not scanned.`;
      if (!partial) {
        issues.push({ code: 'depth_exceeded', message: msg, items: depthExceeded.slice(0, 10) });
      } else {
        warnings.push(msg);
      }
    }
    if (symlinkCycles.length > 0) {
      const msg = `${symlinkCycles.length} symlink cycle(s) encountered while scanning library.`;
      if (!partial) {
        issues.push({ code: 'symlink_cycles', message: msg, items: symlinkCycles.slice(0, 10) });
      } else {
        warnings.push(msg);
      }
    }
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
    const ok = issues.length === 0;
    return {
      applicable: true,
      ok,
      verdict: ok ? 'PASS' : 'FAIL',
      exhaustive: !partial,
      partial: Boolean(partial),
      partial_reason: partial ? cliPartialReason : null,
      libraries: librarySummary,
      counts: {
        total: totalLive,
        checked: 0,
        skipped: totalLive,
        explicitly_skipped: 0,
        shortlisted: 0,
        opened: 0,
      },
      warnings,
      issues,
    };
  }

  const absManifest = resolve(cwd, manifestPath);
  const allExpectedDirRoots = collectAllDirRoots(expected.libraries, { cwd, env });
  for (const dirRoot of allExpectedDirRoots) {
    if (isPathInside(absManifest, dirRoot)) {
      return {
        applicable: true,
        ok: false,
        verdict: 'FAIL',
        exhaustive: !partial,
        partial: Boolean(partial),
        partial_reason: partial ? cliPartialReason : null,
        libraries: librarySummary,
        counts: { total: totalLive, checked: 0, skipped: totalLive, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
        warnings: [],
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
      exhaustive: !partial,
      partial: Boolean(partial),
      partial_reason: partial ? cliPartialReason : null,
      libraries: librarySummary,
      counts: { total: totalLive, checked: 0, skipped: totalLive, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
      warnings: [],
      issues: [{
        code: existsSync(absManifest) ? 'invalid_manifest' : 'missing_manifest',
        message: err instanceof Error ? err.message : 'Invalid coverage manifest.',
      }],
    };
  }

  const issues = [];
  const warnings = [];

  if (brokenSymlinks.length > 0) {
    issues.push({
      code: 'broken_symlinks',
      message: `${brokenSymlinks.length} broken symlink(s) found in library.`,
      items: brokenSymlinks.slice(0, 10),
    });
  }

  // Ensure manifest is not inside any explicit root (or symlinked subdir of it) declared in manifest.
  for (const lib of manifest.libraries) {
    if (lib?.kind === 'explicit' && typeof lib.root === 'string' && existsSync(lib.root)) {
      const rootsToCheck = [lib.root];
      try {
        rootsToCheck.push(...scanLibraryFiles(lib.root).dirRoots);
      } catch {
        // Keep root check even if scan fails.
      }
      if (rootsToCheck.some((r) => isPathInside(absManifest, r))) {
        issues.push({ code: 'manifest_inside_library', message: 'Coverage manifest must live outside the read-only library directory.' });
        break;
      }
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
      typeof item.sha256 === 'string' && FULL_HASH_RE.test(item.sha256) &&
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

  // Validate recorded hashed lists (checked, opened): require object { id, sha256_prefix } matching live file hash.
  const inspectHashedList = (field, list) => {
    const seen = new Set();
    const validSet = new Set();
    const duplicates = [];
    const unknown = [];
    const missingHash = [];
    const staleHash = [];
    let invalid = 0;

    for (const entry of list) {
      if (typeof entry === 'string') {
        missingHash.push(entry);
        continue;
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          typeof entry.id !== 'string' || !entry.id.trim() || entry.id !== entry.id.trim()) {
        invalid++;
        continue;
      }
      const id = entry.id;
      if (seen.has(id)) {
        duplicates.push(id);
        continue;
      }
      seen.add(id);
      if (typeof entry.sha256_prefix !== 'string' || !SHORT_HASH_RE.test(entry.sha256_prefix)) {
        missingHash.push(id);
        continue;
      }
      const live = liveById.get(id);
      const inv = manifestById.get(id);
      if (!live || !inv) {
        unknown.push(id);
        continue;
      }
      // Compare against live content hash (detects changed content even if manifest.items was edited!).
      if (entry.sha256_prefix !== shortHash(live.sha256)) {
        staleHash.push(id);
        continue;
      }
      validSet.add(id);
    }

    if (invalid) {
      issues.push({ code: 'invalid_entries', message: `Manifest.${field} contains ${invalid} invalid entry(ies).` });
    }
    if (missingHash.length) {
      issues.push({
        code: 'missing_record_hash',
        message: `Manifest.${field} contains ${missingHash.length} entry(ies) missing a valid ${SHORT_HASH_LEN}-char content hash.`,
        items: missingHash.slice(0, 10),
      });
    }
    if (staleHash.length) {
      issues.push({
        code: 'stale_recorded_hash',
        message: `Manifest.${field} contains ${staleHash.length} entry(ies) whose content hash does not match the current library file.`,
        items: staleHash.slice(0, 10),
      });
    }
    if (duplicates.length) {
      issues.push({ code: 'duplicate_entries', message: `Manifest.${field} contains ${duplicates.length} duplicate entry(ies).`, items: duplicates.slice(0, 10) });
    }
    if (unknown.length) {
      issues.push({ code: 'unknown_entries', message: `Manifest.${field} contains ${unknown.length} unknown entry(ies).`, items: unknown.slice(0, 10) });
    }
    return validSet;
  };

  // Validate skipped list: require object { id, reason } with non-blank reason.
  const inspectSkippedList = (list) => {
    const seen = new Set();
    const validSet = new Set();
    const duplicates = [];
    const unknown = [];
    const missingReason = [];
    let invalid = 0;

    for (const entry of list) {
      if (typeof entry === 'string') {
        missingReason.push(entry);
        continue;
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          typeof entry.id !== 'string' || !entry.id.trim() || entry.id !== entry.id.trim()) {
        invalid++;
        continue;
      }
      const id = entry.id;
      if (seen.has(id)) {
        duplicates.push(id);
        continue;
      }
      seen.add(id);
      if (typeof entry.reason !== 'string' || !entry.reason.trim()) {
        missingReason.push(id);
        continue;
      }
      if (!liveById.has(id) || !manifestById.has(id)) {
        unknown.push(id);
        continue;
      }
      validSet.add(id);
    }

    if (invalid) {
      issues.push({ code: 'invalid_entries', message: `Manifest.skipped contains ${invalid} invalid entry(ies).` });
    }
    if (missingReason.length) {
      issues.push({
        code: 'missing_skip_reason',
        message: `Manifest.skipped contains ${missingReason.length} entry(ies) without a non-empty reason.`,
        items: missingReason.slice(0, 10),
      });
    }
    if (duplicates.length) {
      issues.push({ code: 'duplicate_entries', message: `Manifest.skipped contains ${duplicates.length} duplicate entry(ies).`, items: duplicates.slice(0, 10) });
    }
    if (unknown.length) {
      issues.push({ code: 'unknown_entries', message: `Manifest.skipped contains ${unknown.length} unknown entry(ies).`, items: unknown.slice(0, 10) });
    }
    return validSet;
  };

  // Validate shortlist (string item IDs).
  const inspectShortlist = (list) => {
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
        continue;
      }
      validSet.add(entry);
    }

    if (invalid) {
      issues.push({ code: 'invalid_entries', message: `Manifest.shortlist contains ${invalid} invalid entry(ies).` });
    }
    if (duplicates.length) {
      issues.push({ code: 'duplicate_entries', message: `Manifest.shortlist contains ${duplicates.length} duplicate entry(ies).`, items: duplicates.slice(0, 10) });
    }
    if (unknown.length) {
      issues.push({ code: 'unknown_entries', message: `Manifest.shortlist contains ${unknown.length} unknown entry(ies).`, items: unknown.slice(0, 10) });
    }
    return validSet;
  };

  const checkedSet = inspectHashedList('checked', manifest.checked);
  const skippedSet = inspectSkippedList(manifest.skipped ?? []);
  const shortlistSet = inspectShortlist(manifest.shortlist);
  const openedSet = inspectHashedList('opened', manifest.opened);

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

  // Exhaustive is the DEFAULT on every check run. Partial mode applies ONLY to a check invocation
  // that explicitly passes --partial --reason; a manifest marked partial earlier never stays sticky.
  const manifestPartialReason = typeof manifest.partial_reason === 'string' ? manifest.partial_reason.trim() : '';
  if (manifest.exhaustive === true && manifestPartialReason) {
    issues.push({
      code: 'invalid_manifest',
      message: 'Exhaustive manifest must not carry a partial_reason.',
    });
  }
  if (manifest.exhaustive === false && !manifestPartialReason) {
    issues.push({
      code: 'missing_partial_reason',
      message: 'Partial manifest requires an explicit non-empty partial_reason.',
    });
  }

  const effectivePartial = Boolean(partial);
  const effectiveExhaustive = !effectivePartial;
  const effectivePartialReason = effectivePartial ? cliPartialReason : null;

  if (depthExceeded.length > 0) {
    const msg = `${depthExceeded.length} directory path(s) exceeded maximum scan depth (${MAX_WALK_DEPTH}) and were not scanned.`;
    if (effectiveExhaustive) {
      issues.push({ code: 'depth_exceeded', message: msg, items: depthExceeded.slice(0, 10) });
    } else {
      warnings.push(msg);
    }
  }
  if (symlinkCycles.length > 0) {
    const msg = `${symlinkCycles.length} symlink cycle(s) encountered while scanning library.`;
    if (effectiveExhaustive) {
      issues.push({ code: 'symlink_cycles', message: msg, items: symlinkCycles.slice(0, 10) });
    } else {
      warnings.push(msg);
    }
  }

  const checkedCount = checkedSet.size;
  const skippedCount = Math.max(0, totalLive - checkedCount);
  const explicitlySkippedCount = skippedSet.size;
  const shortlistedCount = shortlistSet.size;
  const openedCount = openedSet.size;

  if (totalLive > 0 && checkedCount === 0 && !effectivePartial) {
    issues.push({
      code: 'zero_checked_items',
      message: `Library has ${totalLive} item(s) but 0 items were checked (use --partial --reason "<text>" to explicitly opt out).`,
    });
  }

  if (effectiveExhaustive && (checkedCount < totalLive || explicitlySkippedCount > 0)) {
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

  if (totalLive > 0 && checkedCount < totalLive) {
    const reasonSuffix = effectivePartialReason ? ` Reason: ${effectivePartialReason}` : '';
    warnings.push(`Partial coverage: ${checkedCount}/${totalLive} checked (${skippedCount} skipped).${reasonSuffix}`);
  }

  const ok = issues.length === 0;
  return {
    applicable: true,
    ok,
    verdict: ok ? 'PASS' : 'FAIL',
    exhaustive: effectiveExhaustive,
    partial: effectivePartial,
    partial_reason: effectivePartialReason,
    libraries: librarySummary,
    counts: {
      total: totalLive,
      checked: checkedCount,
      skipped: skippedCount,
      explicitly_skipped: explicitlySkippedCount,
      shortlisted: shortlistedCount,
      opened: openedCount,
    },
    warnings,
    issues,
  };
}
