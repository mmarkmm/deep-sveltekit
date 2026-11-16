import { existsSync } from 'node:fs';
import { posix, relative, resolve, sep } from 'node:path';

const { dirname, join } = posix;

const RESOLVE_EXTENSIONS = ['.js', '.ts', '.mjs', '.mts', '.cjs', '.cts', '.jsx', '.tsx', '.svelte'];
const INDEX_FILES = RESOLVE_EXTENSIONS.map(ext => 'index' + ext);
// TypeScript lets `./x.js` point at `./x.ts`
const TS_SOURCE_FOR = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'], '.jsx': ['.tsx'] };

const toPosix = p => p.split(sep).join('/');

// Without a loaded project (plain API use) fall back to guessing from file paths.
function guessAliases(allFilePaths) {
  const paths = [...allFilePaths];
  const lib = paths.some(p => p.startsWith('src/lib/')) ? 'src/lib' : paths.some(p => p.startsWith('lib/')) ? 'lib' : 'src/lib';
  return [
    { pattern: '$lib', target: lib },
    { pattern: '$lib/*', target: lib + '/*' },
    { pattern: '$app', target: null },
    { pattern: '$app/*', target: null },
    { pattern: '$env/*', target: null },
    { pattern: '$service-worker', target: null },
  ];
}

function prepareAliases(project, allFilePaths) {
  const aliases = project?.aliases
    ? project.aliases.map(a => ({
      pattern: a.pattern,
      target: a.target === null ? null : toPosix(relative(project.scanRoot, a.target)) || '.',
    }))
    : guessAliases(allFilePaths);

  const hasSrcDir = [...allFilePaths].some(p => p.startsWith('src/'));
  for (const pattern of ['~', '@']) {
    if (!aliases.some(a => a.pattern === pattern || a.pattern === pattern + '/*')) {
      aliases.push({ pattern: pattern + '/*', target: (hasSrcDir ? 'src' : '.') + '/*' });
    }
  }

  // most specific first: exact patterns, then the longest prefix
  return aliases.sort((a, b) => {
    const wa = a.pattern.includes('*');
    const wb = b.pattern.includes('*');
    if (wa !== wb) return wa ? 1 : -1;
    return b.pattern.indexOf('*') - a.pattern.indexOf('*') || b.pattern.length - a.pattern.length;
  });
}

function matchAlias(source, aliases) {
  for (const alias of aliases) {
    const star = alias.pattern.indexOf('*');
    if (star === -1) {
      if (source === alias.pattern) return { alias, target: alias.target };
      continue;
    }
    const prefix = alias.pattern.slice(0, star);
    const suffix = alias.pattern.slice(star + 1);
    if (source.length >= prefix.length + suffix.length && source.startsWith(prefix) && source.endsWith(suffix)) {
      const captured = source.slice(prefix.length, source.length - suffix.length);
      return { alias, target: alias.target === null ? null : alias.target.replace('*', captured) };
    }
  }
  return null;
}

function packageName(source) {
  const parts = source.split('/');
  return source.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function probe(target, allFilePaths) {
  if (allFilePaths.has(target)) return target;
  for (const ext of RESOLVE_EXTENSIONS) {
    if (allFilePaths.has(target + ext)) return target + ext;
  }
  for (const [ext, alternatives] of Object.entries(TS_SOURCE_FOR)) {
    if (!target.endsWith(ext)) continue;
    for (const alt of alternatives) {
      const candidate = target.slice(0, -ext.length) + alt;
      if (allFilePaths.has(candidate)) return candidate;
    }
  }
  for (const idx of INDEX_FILES) {
    if (allFilePaths.has(target + '/' + idx)) return target + '/' + idx;
  }
  return null;
}

function existsOutsideScan(target, scanRoot) {
  if (!scanRoot) return target.startsWith('../');
  const abs = resolve(scanRoot, target);
  if (existsSync(abs)) return true;
  return RESOLVE_EXTENSIONS.some(ext => existsSync(abs + ext));
}

// ctx: { allFilePaths, aliases, knownDirs, scanRoot, projectRoot }
export function resolveImport(importSource, fromFile, allFilePaths, aliases, knownDirs, ctx = {}) {
  const queryAt = importSource.search(/[?#]/);
  const source = queryAt > 0 ? importSource.slice(0, queryAt) : importSource;

  if (/^(node|virtual|data|https?):/.test(source) || source.startsWith('\0')) {
    return { resolved: source, external: true };
  }

  let target;
  if (source.startsWith('.')) {
    target = join(dirname(fromFile), source);
  } else if (source.startsWith('/')) {
    target = ctx.projectRoot && ctx.scanRoot
      ? toPosix(relative(ctx.scanRoot, resolve(ctx.projectRoot, source.slice(1))))
      : source.slice(1);
  } else {
    const aliased = matchAlias(source, aliases);
    if (aliased) {
      if (aliased.target === null) return { resolved: source, external: true };
      target = posix.normalize(aliased.target);
    } else if (knownDirs?.has(source.split('/')[0]) && probe(source, allFilePaths)) {
      target = source;
    } else {
      return { resolved: packageName(source), external: true };
    }
  }

  const found = probe(target, allFilePaths);
  if (found) return { resolved: found, external: false };

  if (existsOutsideScan(target, ctx.scanRoot)) {
    return { resolved: target, external: false, outside: true };
  }
  return { resolved: target, external: false, unresolved: true };
}

function getImportType(imp) {
  if (imp.isDynamic) return 'dynamic';
  if (imp.isReExport) return 'reexport';
  return 'import';
}

function classifyFile(filePath, inDegree, analyzedFile) {
  if (inDegree === 0) {
    if (filePath.includes('routes/') || filePath.includes('pages/')) return 'entry';
    if (filePath.match(/^(bin|scripts)\//)) return 'entry';
    if (filePath.match(/(index|main|app|server)\.(js|ts|mjs)$/)) return 'entry';
  }
  return 'source';
}

export function buildGraph(analyzedFiles, options = {}) {
  const allFilePaths = new Set(analyzedFiles.map(f => f.path));
  const project = options.project;
  const aliases = prepareAliases(project, allFilePaths);
  const ctx = { scanRoot: project?.scanRoot ?? options.rootDir, projectRoot: project?.projectRoot };

  const knownDirs = new Set();
  for (const f of analyzedFiles) {
    const first = f.path.split('/')[0];
    if (first) knownDirs.add(first);
  }

  const nodes = [];
  const edges = [];
  const externalPackages = new Set();

  const inDegreeMap = {};
  const outDegreeMap = {};

  for (const file of analyzedFiles) {
    outDegreeMap[file.path] = 0;
    if (!inDegreeMap[file.path]) inDegreeMap[file.path] = 0;

    const imports = file.imports || [];
    for (const imp of imports) {
      if (typeof imp.source !== 'string') continue;
      const { resolved, external, unresolved, outside } = resolveImport(
        imp.source, file.path, allFilePaths, aliases, knownDirs, ctx
      );

      if (external) {
        externalPackages.add(resolved);
      }

      if (resolved && !external) {
        inDegreeMap[resolved] = (inDegreeMap[resolved] || 0) + 1;
      }
      outDegreeMap[file.path]++;

      const edge = {
        source: file.path,
        target: resolved || imp.source,
        type: getImportType(imp),
        specifiers: imp.specifiers || [],
        external: !!external,
        line: imp.line,
      };
      if (unresolved) {
        edge.unresolved = true;
        edge.importSource = imp.source;
      }
      if (outside) edge.outside = true;
      edges.push(edge);
    }
  }

  for (const file of analyzedFiles) {
    const inDeg = inDegreeMap[file.path] || 0;
    const outDeg = outDegreeMap[file.path] || 0;

    nodes.push({
      id: file.path,
      path: file.path,
      directory: dirname(file.path),
      type: classifyFile(file.path, inDeg, file),
      data: file,
      metrics: {
        complexity: file.metrics?.complexity || 0,
        maintainability: file.metrics?.maintainability || 100,
        inDegree: inDeg,
        outDegree: outDeg,
      },
    });
  }

  if (options.includeExternal) {
    for (const pkg of externalPackages) {
      nodes.push({
        id: pkg,
        path: pkg,
        directory: 'node_modules',
        type: 'external',
        data: null,
        metrics: { complexity: 0, maintainability: 100, inDegree: 0, outDegree: 0 },
      });
    }
  }

  return { nodes, edges };
}
