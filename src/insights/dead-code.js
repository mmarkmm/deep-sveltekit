import { posix, relative, resolve, sep } from 'node:path';

const TEST_PATTERNS = /\.(test|spec|e2e)\.[cm]?[jt]sx?$|(^|\/)__tests__\//;
const TOOL_CONFIG = /^(\.?[\w-]+\.config|\.?[\w-]+rc)\.[cm]?[jt]s$/;
const SCRIPT_EXT = '(?:\\.(?:svelte\\.)?[cm]?[jt]sx?)';
// a `remote` segment in the file name marks remote functions: data.remote.ts, remote.ts
const REMOTE_MODULE = /(^|[./])remote\.[cm]?[jt]s$/;

export function isTestFile(path) {
  return TEST_PATTERNS.test(path);
}

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Paths in the project config are relative to the project root; files are
// relative to the scanned folder.
export function createEntryContext(project) {
  const known = !!project?.projectRoot;
  const toScan = p => relative(project.scanRoot, resolve(project.projectRoot, p)).split(sep).join('/') || '.';
  // without a project we cannot tell where src/ is, so accept both layouts
  const variants = p => (known ? [toScan(p)] : [p, p.replace(/^src\//, '')]);
  const kit = project?.kitFiles ?? {
    routes: 'src/routes', params: 'src/params', serviceWorker: 'src/service-worker',
    hooksServer: 'src/hooks.server', hooksClient: 'src/hooks.client', hooksUniversal: 'src/hooks',
  };

  const patterns = [];
  const bases = [kit.hooksServer, kit.hooksClient, kit.hooksUniversal, kit.serviceWorker, 'src/instrumentation.server', 'src/params'];
  for (const base of bases) {
    for (const v of variants(base)) patterns.push(`${escapeRe(v)}(${SCRIPT_EXT}|/index${SCRIPT_EXT})`);
  }
  for (const v of variants(kit.params)) patterns.push(`${escapeRe(v)}/[^/]+${SCRIPT_EXT}`);

  return {
    routes: variants(kit.routes).map(v => (v === '.' ? '' : v + '/')),
    entryRe: new RegExp(`^(${patterns.join('|')})$`),
    rootPrefix: known ? toScan('.') : '.',
    // the scanned folder as seen from the project root, '' when they are the same
    scanPrefix: known ? relative(project.projectRoot, project.scanRoot).split(sep).join('/') : '',
    packageEntries: new Set(known ? project.entries.map(e => relative(project.scanRoot, e).split(sep).join('/')) : []),
  };
}

export function isEntryPoint(filePath, ctx = createEntryContext()) {
  const name = posix.basename(filePath);
  const dir = posix.dirname(filePath);

  if (isTestFile(filePath)) return true;
  if (/\.d\.[cm]?ts$/.test(filePath)) return true;
  if (name.startsWith('+') && ctx.routes.some(r => filePath.startsWith(r))) return true;
  if (ctx.entryRe.test(filePath)) return true;
  if (REMOTE_MODULE.test(name)) return true;
  if (ctx.packageEntries.has(filePath)) return true;

  // tool configs and package scripts only count at the project root
  const fromRoot = posix.join(ctx.scanPrefix, filePath);
  if (dir === ctx.rootPrefix && TOOL_CONFIG.test(name)) return true;
  if (/^(bin|scripts|static)\//.test(fromRoot)) return true;
  if (/^(src\/)?(index|main|app|server)\.[cm]?[jt]s$/.test(fromRoot)) return true;
  return false;
}

function emptyUsage() {
  return { prod: new Set(), test: new Set(), uncertain: false, importers: 0 };
}

function specifierNames(edge) {
  if (edge.namesUnknown) {
    // a lazily loaded component is used for its default export
    return edge.target.endsWith('.svelte') ? ['default'] : null;
  }
  return edge.specifiers.flatMap(s => {
    if (typeof s !== 'object') return [s];
    if (s.imported === '*' && s.members) return s.members;
    return [s.imported || s.local || '*'];
  });
}

// Which export names of each file are used, split by whether the user is a test.
function collectUsage(graph, analyzedFiles, ctx) {
  const usage = new Map();
  const get = path => {
    if (!usage.has(path)) usage.set(path, emptyUsage());
    return usage.get(path);
  };
  const ownExports = new Map(analyzedFiles.map(f => [f.path, new Set((f.exports || []).map(e => e.name))]));
  const barrels = [];

  for (const edge of graph.edges) {
    if (edge.external || edge.unresolved) continue;
    const u = get(edge.target);
    u.importers++;

    if (edge.exportAll) {
      barrels.push(edge);
      continue;
    }
    const names = specifierNames(edge);
    if (names === null) {
      u.uncertain = true;
      continue;
    }
    const bucket = isTestFile(edge.source) ? u.test : u.prod;
    for (const name of names) bucket.add(name);
  }

  // a package entry is public API, so all of it counts as used
  for (const f of analyzedFiles) {
    if (ctx.packageEntries.has(f.path)) get(f.path).prod.add('*');
  }

  // export * passes on whatever is asked of the barrel and not defined there
  let changed = true;
  for (let round = 0; changed && round < 1000; round++) {
    changed = false;
    for (const edge of barrels) {
      const from = get(edge.source);
      const to = get(edge.target);
      const own = ownExports.get(edge.source) ?? new Set();
      for (const bucket of ['prod', 'test']) {
        let names;
        if (edge.exportAll === true) {
          names = from[bucket].has('*') ? ['*'] : [...from[bucket]].filter(n => !own.has(n) && n !== 'default');
        } else {
          names = from[bucket].has('*') || from[bucket].has(edge.exportAll) ? ['*'] : [];
        }
        for (const n of names) {
          if (to[bucket].has(n)) continue;
          to[bucket].add(n);
          changed = true;
        }
      }
      if (from.uncertain && !to.uncertain) {
        to.uncertain = true;
        changed = true;
      }
    }
  }
  return usage;
}

function internalNames(file) {
  const used = new Set(file.references || []);
  for (const call of file.calls || []) {
    if (!call.callee) continue;
    used.add(call.callee);
    used.add(call.callee.split('.')[0]);
  }
  return used;
}

export function findDeadExports(graph, analyzedFiles, ctx = createEntryContext()) {
  const usage = collectUsage(graph, analyzedFiles, ctx);
  const deadExports = [];
  const testOnlyExports = [];
  const localOnlyExports = [];

  for (const file of analyzedFiles) {
    const exports = (file.exports || []).filter(e => e.name !== '*');
    if (!exports.length) continue;
    if (isEntryPoint(file.path, ctx)) continue;

    const u = usage.get(file.path);
    // not imported by anyone → belongs in orphans, not here
    if (!u) continue;
    if (u.prod.has('*')) continue;
    // svelte components: default-imported means all named exports are accessible via bind:this
    if (file.path.endsWith('.svelte') && u.prod.has('default')) continue;

    const internallyUsed = internalNames(file);

    for (const exp of exports) {
      const name = exp.name;
      if (u.prod.has(name)) continue;
      if (name === 'default' && u.prod.size > 0) continue;
      if (internallyUsed.has(name)) {
        if (!u.uncertain && !u.test.has(name) && !u.test.has('*')) localOnlyExports.push({ file: file.path, export: name, type: exp.type || 'named', line: exp.line });
        continue;
      }

      const entry = {
        file: file.path,
        export: name,
        type: exp.type || 'named',
        line: exp.line,
        importedBy: u.importers,
      };
      if (u.uncertain) entry.uncertain = true;
      if (u.test.has(name) || u.test.has('*')) testOnlyExports.push(entry);
      else deadExports.push(entry);
    }
  }

  return { deadExports, testOnlyExports, localOnlyExports };
}

export function findOrphanFiles(graph, analyzedFiles, routes = [], ctx = createEntryContext()) {
  const importedByProd = new Set();
  const importedByTest = new Set();
  for (const edge of graph.edges) {
    if (edge.external) continue;
    (isTestFile(edge.source) ? importedByTest : importedByProd).add(edge.target);
  }

  const routeFiles = new Set(routes.map(r => r.file));
  const orphans = [];
  const testOnlyFiles = [];

  for (const file of analyzedFiles) {
    if (importedByProd.has(file.path)) continue;
    if (isEntryPoint(file.path, ctx)) continue;
    if (routeFiles.has(file.path)) continue;

    if (importedByTest.has(file.path)) {
      testOnlyFiles.push({ file: file.path, exports: (file.exports || []).length });
      continue;
    }

    orphans.push({
      file: file.path,
      reason: file.exports?.length === 0 ? 'No exports and not imported' : 'Not imported by any other file',
      exports: (file.exports || []).length,
    });
  }

  return { orphans, testOnlyFiles };
}
