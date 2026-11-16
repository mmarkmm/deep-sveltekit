import * as acorn from 'acorn';
import jsx from 'acorn-jsx';
import { tsPlugin } from '@sveltejs/acorn-typescript';
import { parse as parseSvelte } from 'svelte/compiler';

const jsxParser = acorn.Parser.extend(jsx());
const tsParser = acorn.Parser.extend(tsPlugin());
const tsxParser = acorn.Parser.extend(tsPlugin({ jsx: true }));

const ACORN_OPTIONS = {
  ecmaVersion: 'latest',
  sourceType: 'module',
  locations: true,
  allowReturnOutsideFunction: true,
  allowImportExportEverywhere: true,
  allowAwaitOutsideFunction: true,
  allowSuperOutsideMethod: true,
  allowHashBang: true,
};

const TS_EXTENSIONS = new Set(['ts', 'mts', 'cts']);

function parseWith(parser, code, sourceType, onToken) {
  const tokens = onToken ? [] : undefined;
  const ast = parser.parse(code, { ...ACORN_OPTIONS, sourceType, onToken: tokens });
  if (onToken) for (const t of tokens) onToken(t);
  return ast;
}

// Tries the likely grammars in order and keeps the first error, which is the
// one that matches the file type.
function parseScript(code, { ts = false, tsx = false, onToken } = {}) {
  const attempts = tsx ? [[tsxParser, 'module']]
    : ts ? [[tsParser, 'module'], [tsParser, 'script']]
    : [[jsxParser, 'module'], [acorn.Parser, 'module'], [acorn.Parser, 'script']];

  let error;
  for (const [parser, sourceType] of attempts) {
    try {
      return { ast: parseWith(parser, code, sourceType, onToken) };
    } catch (err) {
      error ??= err;
    }
  }
  return { ast: null, error };
}

// Blanks everything outside [start, end) but keeps line breaks, so positions
// and line numbers in the parsed script match the original .svelte file.
function isolate(content, start, end) {
  const blank = s => s.replace(/[^\n\r]/g, ' ');
  return blank(content.slice(0, start)) + content.slice(start, end) + blank(content.slice(end));
}

function scriptLang(attributes = []) {
  for (const attr of attributes) {
    if (attr.name !== 'lang' && attr.name !== 'type') continue;
    const value = Array.isArray(attr.value) ? attr.value[0]?.data : attr.value;
    if (typeof value === 'string' && /^(ts|typescript|text\/typescript)$/.test(value)) return 'ts';
  }
  return 'js';
}

// Used only when the Svelte compiler rejects the markup: finds top-level
// <script> blocks, allowing `>` inside quoted attributes like generics="T extends X<Y>".
function findScriptsByScanning(content) {
  const scripts = [];
  const tagRe = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/g;
  let match;
  while ((match = tagRe.exec(content)) !== null) {
    const attrs = match[1];
    if (/type\s*=\s*["']?application\/(ld\+)?json/.test(attrs)) continue;
    const start = match.index + match[0].indexOf('>') + 1;
    scripts.push({
      start,
      end: start + match[2].length,
      lang: /lang\s*=\s*["']?(ts|typescript)\b/.test(attrs) ? 'ts' : 'js',
    });
  }
  return scripts;
}

function parseSvelteFile(content, onToken) {
  let root = null;
  let templateError;
  try {
    root = parseSvelte(content, { modern: true });
  } catch (err) {
    templateError = err;
  }

  const scripts = root
    ? [root.module, root.instance].filter(Boolean).map(s => ({
      start: s.content.start,
      end: s.content.end,
      lang: scriptLang(s.attributes),
    }))
    : findScriptsByScanning(content);

  const body = [];
  for (const script of scripts) {
    const parsed = parseScript(isolate(content, script.start, script.end), { ts: script.lang === 'ts', onToken });
    if (!parsed.ast) return { ast: null, error: parsed.error };
    body.push(...parsed.ast.body);
  }

  const ast = { type: 'Program', sourceType: 'module', body, start: 0, end: content.length };
  return { ast, template: root?.fragment ?? null, error: templateError };
}

// Returns { ast, template, error }. A null ast without an error means there is
// nothing to analyze (type declarations). An error next to an ast means part
// of the file was skipped, e.g. markup the Svelte compiler rejected.
export function parseSource(content, filePath, { onToken } = {}) {
  if (/\.d\.[mc]?ts$/.test(filePath)) return { ast: null };

  const ext = filePath.split('.').pop();
  if (ext === 'svelte') return parseSvelteFile(content, onToken);

  return parseScript(content, {
    ts: TS_EXTENSIONS.has(ext),
    tsx: ext === 'tsx',
    onToken,
  });
}

export function parseFile(content, filePath) {
  return parseSource(content, filePath).ast;
}
