import { parseSource } from './parser.js';
import { extractModuleInfo } from './module-analyzer.js';
import { collect } from './collect.js';
import { createTokenSink, importRanges } from './token-analyzer.js';
import { calculateMetrics } from '../graph/metrics.js';
import { dirname } from 'path';

function describeError(stage, err) {
  return {
    stage,
    message: String(err?.message ?? err).split('\n')[0].replace(/\s*\(\d+:\d+\)$/, ''),
    line: err?.loc?.line ?? err?.start?.line ?? null,
    column: err?.loc?.column ?? err?.start?.column ?? null,
  };
}

// With a TokenTable, the file's token stream is kept for clone detection. It
// stays off the enumerable fields so it never ends up in a report.
export function analyzeFile(scannedFile, { tokenTable } = {}) {
  const base = {
    path: scannedFile.path,
    directory: dirname(scannedFile.path),
    extension: scannedFile.extension,
    lines: scannedFile.lines,
    size: scannedFile.size,
  };
  const empty = {
    imports: [],
    exports: [],
    functions: [],
    classes: [],
    calls: [],
    references: new Set(),
    metrics: { complexity: 0, maintainability: 0, functionComplexity: [], linesOfCode: scannedFile.lines, linesOfLogic: 0 },
  };

  const sink = tokenTable ? createTokenSink(tokenTable) : null;
  let parsed;
  try {
    parsed = parseSource(scannedFile.content, scannedFile.path, { onToken: sink?.onToken });
  } catch (err) {
    parsed = { ast: null, error: err };
  }

  if (!parsed.ast) {
    const result = { ...base, ...empty, parseError: !!parsed.error };
    if (parsed.error) result.error = describeError('parse', parsed.error);
    return result;
  }

  // Each step runs on its own so a bug in one keeps the others' results.
  let error = parsed.error ? describeError('template', parsed.error) : undefined;
  const step = (stage, fn, fallback) => {
    try {
      return fn();
    } catch (err) {
      error ??= describeError(stage, err);
      return fallback;
    }
  };

  const { ast, template } = parsed;
  const content = scannedFile.content;
  const moduleInfo = step('modules', () => extractModuleInfo(ast, template), { imports: [], exports: [] });
  const collected = step('walk', () => collect(ast, { template, content }), null);
  const metrics = step('metrics', () => calculateMetrics({ ast, content, collected }), empty.metrics);
  const { functions, classes, calls, references } = collected ?? empty;

  const result = {
    ...base,
    imports: moduleInfo.imports,
    exports: moduleInfo.exports,
    functions,
    classes,
    calls,
    references,
    metrics,
    parseError: false,
  };
  if (error) result.error = error;
  if (sink) Object.defineProperty(result, 'tokens', { value: sink.finish(importRanges(ast)), enumerable: false });
  return result;
}

export function analyzeAll(files, options = {}) {
  return files.map(f => analyzeFile(f, options));
}
