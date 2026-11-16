import { posix, relative, resolve, sep } from 'node:path';

// +page.svelte, +page@.svelte, +layout@(group).svelte, +page.server.ts, +server.js, +error.svelte
const ROUTE_FILE = /^\+(page|layout|server|error)(@[^.]*)?(\.server)?\.(svelte|[cm]?[jt]s)$/;
const PARAM = /\[\[(\w+)(?:=(\w+))?\]\]|\[(\.\.\.)?(\w+)(?:=(\w+))?\]/g;
const TYPES = { page: 'page', layout: 'layout', server: 'api', error: 'error' };

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'QUERY', 'fallback'];
const PAGE_OPTIONS = ['prerender', 'ssr', 'csr', 'trailingSlash', 'config', 'entries'];

export function routeFileType(name) {
  const m = ROUTE_FILE.exec(name);
  if (!m) return null;
  const [, kind, , server, ext] = m;
  if (kind === 'server' && (server || ext === 'svelte')) return null;
  if (kind === 'error' && ext !== 'svelte') return null;
  return TYPES[kind];
}

function decodeEscapes(segment) {
  return segment
    .replace(/\[x\+([0-9a-f]{2})\]/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\[u\+([0-9a-f]{4,6}(?:-[0-9a-f]{4,6})*)\]/gi, (_, hex) =>
      String.fromCodePoint(...hex.split('-').map(h => parseInt(h, 16))));
}

// routes/api/users/[id]/+server.js -> /api/users/:id
export function routePath(dir) {
  const params = [];
  const matchers = {};
  const segments = [];

  for (const raw of dir.split('/').filter(Boolean)) {
    if (/^\(.+\)$/.test(raw)) continue;
    // [[optional]], [...rest], [name] — each may carry a matcher: [id=integer]
    const segment = decodeEscapes(raw).replace(PARAM, (_, optName, optMatcher, rest, name, matcher) => {
      const param = optName ?? name;
      params.push(param);
      if (optMatcher ?? matcher) matchers[param] = optMatcher ?? matcher;
      if (optName) return ':' + param + '?';
      return (rest ? '*' : ':') + param;
    });
    segments.push(segment);
  }

  return { path: '/' + segments.join('/'), params, matchers };
}

function routesDirOf(project) {
  if (!project?.projectRoot) return null;
  const rel = relative(project.scanRoot, resolve(project.projectRoot, project.kitFiles.routes)).split(sep).join('/');
  return rel === '' ? '' : rel + '/';
}

export function analyzeSvelteKitRoutes(files, analyzedFiles, project = null) {
  const exportsByPath = new Map((analyzedFiles || []).map(f => [f.path, new Set((f.exports || []).map(e => e.name))]));
  const routesDir = routesDirOf(project);
  const routes = [];

  for (const file of files) {
    const fileName = posix.basename(file.path);
    const type = routeFileType(fileName);
    if (!type) continue;

    let dir;
    if (routesDir !== null) {
      if (routesDir && !file.path.startsWith(routesDir)) continue;
      dir = posix.dirname(file.path.slice(routesDir.length));
    } else {
      const m = file.path.match(/(?:^|\/)routes\/(.*)$/);
      if (!m) continue;
      dir = posix.dirname(m[1]);
    }

    const { path, params, matchers } = routePath(dir === '.' ? '' : dir);
    const exported = exportsByPath.get(file.path) ?? new Set();

    const route = {
      path,
      file: file.path,
      type,
      methods: type === 'api' ? HTTP_METHODS.filter(m => exported.has(m)) : [],
      hasLoad: exported.has('load'),
      hasActions: exported.has('actions'),
      params,
    };
    if (Object.keys(matchers).length) route.matchers = matchers;
    const options = PAGE_OPTIONS.filter(o => exported.has(o));
    if (options.length) route.options = options;
    routes.push(route);
  }

  routes.sort((a, b) => a.path.localeCompare(b.path) || a.file.localeCompare(b.file));
  return routes;
}
