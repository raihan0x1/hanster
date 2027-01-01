// Rewrites indirect shell forms (eval, sh -c, xargs, find -exec, $VAR, for loops) into the plain commands they run,
// so a guard can judge them with the same rules it applies to commands written out directly.
//
// shortcut: only values visible in the command text are resolved. Unset variables, command output, and file lists
// stay unknown and are not flagged; revisit if a real incident comes through one of those.
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { analyzeShellCommand, extractRedirections, tokenizeBalancedWords, unwrapSegment } from './analyzer.mjs';
import { USER_APPROVED } from './io.mjs';
import { unquotePathWord } from './legacy-tokenizer.mjs';

const GUARDED_COMMANDS = new Set(['rm', 'find', 'git', 'gh']);
const DECLARE_COMMANDS = new Set(['export', 'local', 'declare', 'typeset', 'readonly']);
// Guards expand these themselves, including the case where a command reassigns TMPDIR.
const GUARD_OWNED_VARS = new Set(['HOME', 'TMPDIR']);
const LEADING_GUARD_VAR_RE = /^\$(?:HOME|TMPDIR|\{HOME\}|\{TMPDIR\})(?=\/|$)/;
// $NAME, ${NAME}, and the "must be set" forms ${NAME:?msg} / ${NAME?msg}.
const VAR_RE = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?\?[^}]*)?\})/;
const FIND_EXEC_RE = /^-(?:exec|execdir|ok|okdir)$/;
const MAX_VALUES = 50;

function usedVars(raw, vars) {
  const names = [];
  for (const m of raw.matchAll(/\$\{?([A-Za-z_]\w*)/g)) if (vars.has(m[1])) names.push(m[1]);
  return names;
}

// Expands one raw shell word to the word(s) it becomes, honoring quotes and word splitting.
function expandWord(raw, vars, split = true) {
  const used = usedVars(raw, vars);
  if (!used.length) return [unquotePathWord(raw)];
  const multi = used.find((name) => vars.get(name).length > 1);
  if (multi) {
    return vars.get(multi).flatMap((value) => expandWord(raw, new Map(vars).set(multi, [value]), split));
  }

  const words = [''];
  const append = (text) => {
    words[words.length - 1] += text;
  };
  let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else append(ch);
      continue;
    }
    if (ch === '\\' && process.platform !== 'win32' && i + 1 < raw.length) {
      append(raw[++i]);
      continue;
    }
    if (ch === '"' || (ch === "'" && !quote)) {
      quote = quote ? '' : ch;
      continue;
    }
    const ref = ch === '$' ? raw.slice(i).match(VAR_RE) : null;
    const name = ref && (ref[1] || ref[2]);
    if (!name || !vars.has(name)) {
      append(ch);
      continue;
    }
    const [value] = vars.get(name);
    if (quote || !split) append(value);
    else {
      const [first, ...rest] = value.split(/\s+/);
      append(first);
      words.push(...rest);
    }
    i += ref[0].length - 1;
  }
  return words;
}

const isStatic = (value) => !/[$`]/.test(value.replace(LEADING_GUARD_VAR_RE, ''));

function setVar(vars, name, values) {
  if (GUARD_OWNED_VARS.has(name)) return;
  const known = values.filter(isStatic).slice(0, MAX_VALUES);
  if (known.length) vars.set(name, known);
  else vars.delete(name);
}

function quoteWord(word) {
  if (!word.includes("'")) return `'${word}'`;
  return /["$`\\]/.test(word) ? `'${word.replaceAll("'", `'\\''`)}'` : `"${word}"`;
}

function parseStage(stage) {
  return unwrapSegment(extractRedirections(tokenizeBalancedWords(stage)).cleanWords);
}

// The words a literal `echo`/`printf` feeds to xargs, or null when the source is not literal text.
function pipedWords(stage, vars) {
  const source = parseStage(stage);
  if (source?.cmd !== 'echo' && source?.cmd !== 'printf') return null;
  let words = source.rawArgs.flatMap((word) => expandWord(word, vars));
  if (source.cmd === 'echo') while (/^-[neE]+$/.test(words[0] || '')) words = words.slice(1);
  else if (words[0]?.includes('%')) words = words.slice(1);
  return words.flatMap((word) => word.split(/\s+|\\n|\\0/)).filter(Boolean);
}

function findDelete(rawArgs, vars) {
  const words = rawArgs.flatMap((word) => expandWord(word, vars));
  const exec = words.findIndex((word) => FIND_EXEC_RE.test(word));
  return ['find', ...(exec < 0 ? words : words.slice(0, exec)), '-delete'];
}

// Returns newline-separated plain commands, limited to the programs the delete and push guards inspect.
export function resolveIndirectCommands(command, cwd) {
  const { segments } = analyzeShellCommand(command, { cwd, includeAssignments: true, shouldSkipScript: () => true });
  const vars = new Map();
  const lines = [];
  const dirs = [resolve(cwd)];
  let emittedDir = dirs[0];
  let openFind = null;
  let sshDepth = -1;

  const emit = (words, approved = false) => {
    const dir = dirs[dirs.length - 1];
    if (dir !== emittedDir) {
      lines.push(`cd ${quoteWord(dir)}`);
      emittedDir = dir;
    }
    lines.push(`${approved ? `${USER_APPROVED} ` : ''}${words.map(quoteWord).join(' ')}`);
  };

  for (const seg of segments) {
    // A nested shell starts in its parent's directory and its own `cd` ends with it.
    dirs.length = Math.min(dirs.length, seg.depth + 1);
    while (dirs.length < seg.depth + 1) dirs.push(dirs[dirs.length - 1]);
    if (openFind && seg.depth <= openFind.depth) openFind = null;
    // Paths and repos inside `ssh host '...'` belong to the other machine.
    if (sshDepth >= 0 && seg.depth > sshDepth) continue;
    sshDepth = seg.cmd === 'ssh' ? seg.depth : -1;

    if (seg.isAssignmentOnly) {
      for (const [name, value] of seg.assignments) setVar(vars, name, expandWord(value, vars, false));
      continue;
    }
    if (DECLARE_COMMANDS.has(seg.cmd)) {
      for (const arg of seg.rawArgs) {
        const m = arg.match(/^([A-Za-z_]\w*)=([\s\S]*)$/);
        if (m) setVar(vars, m[1], expandWord(m[2], vars, false));
      }
      continue;
    }
    if (seg.cmd === 'for' && seg.rawArgs[1] === 'in') {
      setVar(vars, seg.rawArgs[0], seg.rawArgs.slice(2).flatMap((word) => expandWord(word, vars)));
      continue;
    }

    const head = seg.dynamicHead.isDynamic ? expandWord(seg.rawToken, vars) : [seg.cmd];
    let words = [...head, ...seg.rawArgs.flatMap((word) => expandWord(word, vars))];
    if (seg.cmd === 'cd' && words[1]) {
      dirs[dirs.length - 1] = resolve(dirs[dirs.length - 1], words[1].replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir()));
      continue;
    }
    if (!seg.dynamicHead.isDynamic && !GUARDED_COMMANDS.has(seg.cmd)) continue;

    if (seg.cmd === 'find') openFind = { depth: seg.depth, rawArgs: seg.rawArgs };
    if (seg.cmd === 'rm' && openFind) emit(findDelete(openFind.rawArgs, vars));
    if (seg.wrappers.includes('xargs') && seg.upstreamStages.length) {
      const piped = pipedWords(seg.upstreamStages[seg.upstreamStages.length - 1], vars);
      if (piped) {
        words = words.some((word) => word.includes('{}'))
          ? words.flatMap((word) => (word.includes('{}') ? piped.map((item) => word.replaceAll('{}', item)) : [word]))
          : [...words, ...piped];
      } else if (seg.cmd === 'rm') {
        const source = seg.upstreamStages.map(parseStage).find((stage) => stage?.cmd === 'find');
        if (source) emit(findDelete(source.rawArgs, vars));
      }
    }
    emit(words, seg.assignments.some((pair) => pair.join('=') === USER_APPROVED));
  }
  return lines.join('\n');
}
