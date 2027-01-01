// Finds quoted heredocs and says who receives the body, so guards can tell text from commands.
import { SHELL_WORD_RE, unquoteShellWord, unwrapCommandTokens } from './legacy-tokenizer.mjs';

const CODE_FILE_LANGS = [
  [/\.(?:mjs|cjs|jsx?|tsx?|html?|css|vue|svelte)$/i, 'js'],
  [/\.py$/i, 'python'],
  [/\.(?:ps1|cs|rs|go|java|json|ya?ml|toml|svg)$/i, 'other'],
];
const NOTE_FILE_RE = /\.(?:md|markdown|txt|rst)$/i;

export function runtimeLang(cmdName, args = []) {
  if (cmdName === 'python' || cmdName === 'python3') return 'python';
  if (cmdName === 'node' || cmdName === 'bun' || cmdName === 'deno') return 'js';
  if (cmdName === 'ardia' && args[0] === 'browse' && args[1] === 'script') return 'js';
  return null;
}

// kind: `code` (a script, run now or written to a file), `note` (a text file), `message` (git/gh text),
// or `unknown`, which callers must treat as shell commands.
function classifyOwner(ownerSeg) {
  const words = ownerSeg.match(SHELL_WORD_RE) || [];
  const [cmdName, ...args] = unwrapCommandTokens(words);
  const lang = runtimeLang(cmdName, args);
  if (lang) return { kind: 'code', lang };
  if (/^git\s(?:.*\s)?(?:commit|tag)\s(?:.*\s)?(?:-F|--file)[\s=]*-(?:\s|$)/.test(ownerSeg)) return { kind: 'message', lang: null };
  if (/^gh\s.*\s(?:-F|--body-file)[\s=]*-(?:\s|$)/.test(ownerSeg)) return { kind: 'message', lang: null };
  const redirect = ownerSeg.match(/^cat\s*>>?\s*("[^"]+"|'[^']+'|[^\s'"|;&<>()]+)\s*$/);
  const target = redirect ? unquoteShellWord(redirect[1]) : '';
  if (NOTE_FILE_RE.test(target)) return { kind: 'note', lang: null };
  const file = CODE_FILE_LANGS.find(([re]) => re.test(target));
  return file ? { kind: 'code', lang: file[1] } : { kind: 'unknown', lang: null };
}

// True when every quote, backtick, and parenthesis opened on the line also closes on it.
function isSelfContained(line) {
  const count = (ch) => line.split(ch).length - 1;
  return !line.endsWith('\\') && ['"', "'", '`'].every((ch) => count(ch) % 2 === 0) && count('(') === count(')');
}

// Inspects every unquoted heredoc on `line` (script or non-script) so non-script bodies are skipped verbatim.
function inspectLineHeredoc(line) {
  if (!line.includes('<<') && isSelfContained(line)) return null;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let segStart = 0;
  let found = null;
  let heredocCount = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (!inSingle && (ch === '`' || (ch === '$' && (next === '(' || next === '{')))) return { bail: true };
    if (!inSingle && !inDouble && ch === '$' && next === "'") return { bail: true };
    if (!inSingle && !inDouble && ch === '(' && next === '(') return { bail: true };
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '#') {
      if (line.slice(i + 1).includes('<<')) return { bail: true };
      if (i === 0 || /[\s;|&()<>`]/.test(line[i - 1])) break;
    }
    const isRedirect = line[i - 1] === '>' || (ch === '&' && next === '>');
    if (ch === ';' || ch === '(' || ch === ')' || ch === '`' || ((ch === '&' || ch === '|') && !isRedirect)) {
      if (found && found.segEnd === undefined) found.segEnd = i;
      if ((ch === '&' || ch === '|') && next === ch) i++;
      segStart = i + 1;
      continue;
    }
    if (ch === '<' && next === '<' && line[i + 2] !== '<' && line[i - 1] !== '<') {
      heredocCount++;
      const m = line.slice(i).match(/^<<(-?)\s*(?:(['"])([^'"\s]+)\2(?=$|[\s;|&()<>])|([^\s;|&()<>]+))/);
      if (!m) return { bail: true };
      if (!m[2] && /['"\\]/.test(m[4])) return { bail: true };
      found = {
        dash: m[1] === '-',
        quoted: Boolean(m[2]),
        tag: m[2] ? m[3] : m[4],
        opStart: i,
        opEnd: i + m[0].length,
        segStart,
        segEnd: undefined,
      };
      i += m[0].length - 1;
    }
  }
  if (inSingle || inDouble || escaped || heredocCount > 1) return { bail: true };
  if (!found) return null;
  if (!found.quoted) return { dash: found.dash, tag: found.tag, kind: 'unknown', lang: null };
  const ownerSeg = `${line.slice(found.segStart, found.opStart)} ${line.slice(found.opEnd, found.segEnd ?? line.length)}`.trim();
  return { dash: found.dash, tag: found.tag, ...classifyOwner(ownerSeg) };
}

// Rewrites each heredoc body with `rewrite(body, heredoc, textAfter)`. Anything it cannot parse exactly is left untouched.
export function mapHeredocBodies(command, rewrite) {
  const lines = command.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const hd = inspectLineHeredoc(lines[i]);
    if (hd?.bail) return [...out, ...lines.slice(i)].join('\n');
    out.push(lines[i]);
    if (!hd) continue;
    const end = lines.findIndex(
      (candidate, idx) => idx > i && (hd.dash ? candidate.replace(/^\t+/, '') === hd.tag : candidate === hd.tag)
    );
    if (end < 0) return [...out, ...lines.slice(i + 1)].join('\n');
    out.push(rewrite(lines.slice(i + 1, end).join('\n'), hd, lines.slice(end + 1).join('\n')), lines[end]);
    i = end;
  }
  return out.join('\n');
}
