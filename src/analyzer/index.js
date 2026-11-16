import { parseSource } from './parser.js';
import { extractModuleInfo } from './module-analyzer.js';
import { extractFunctions } from './function-analyzer.js';
import { extractCalls, extractReferences } from './call-analyzer.js';
import { calculateMetrics } from '../graph/metrics.js';
import { dirname } from 'path';

function describeError(stage, err) {
  return {
    stage,
    message: String(err?.message ?? err).replace(/\s*\(\d+:\d+\)$/, ''),
    line: err?.loc?.line ?? null,
    column: err?.loc?.column ?? null,
  };
}

export function analyzeFile(scannedFile) {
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

  let parsed;
  try {
    parsed = parseSource(scannedFile.content, scannedFile.path);
  } catch (err) {
    parsed = { ast: null, error: err };
  }

  if (!parsed.ast) {
    const result = { ...base, ...empty, parseError: !!parsed.error };
    if (parsed.error) result.error = describeError('parse', parsed.error);
    return result;
  }

  // Each step runs on its own so a walker bug in one keeps the others' results.
  let error;
  const step = (stage, fn, fallback) => {
    try {
      return fn();
    } catch (err) {
      error ??= describeError(stage, err);
      return fallback;
    }
  };

  const { ast } = parsed;
  const moduleInfo = step('modules', () => extractModuleInfo(ast), { imports: [], exports: [] });
  const { functions, classes } = step('functions', () => extractFunctions(ast, scannedFile.content), { functions: [], classes: [] });
  const calls = step('calls', () => extractCalls(ast), []);
  const references = step('references', () => extractReferences(ast), new Set());
  const metrics = step('metrics', () => calculateMetrics({ ast, content: scannedFile.content, path: scannedFile.path }), empty.metrics);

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
  return result;
}

export function analyzeAll(files) {
  return files.map(f => analyzeFile(f));
}
