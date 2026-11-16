import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseFile } from './analyzer/parser.js';
import { walk } from './analyzer/walk.js';

const SVELTE_CONFIGS = ['svelte.config.js', 'svelte.config.mjs', 'svelte.config.ts'];
const VITE_CONFIGS = ['vite.config.js', 'vite.config.mjs', 'vite.config.ts', 'vite.config.mts'];
const VITE_LIKE_CONFIG = /^(vite|vitest)(\.[\w-]+)?\.config\.(js|mjs|ts|mts)$/;
const ROOT_MARKERS = ['package.json', ...SVELTE_CONFIGS, ...VITE_CONFIGS, 'tsconfig.json', 'jsconfig.json'];

const KIT_FILE_DEFAULTS = {
  routes: 'src/routes',
  lib: 'src/lib',
  params: 'src/params',
  serviceWorker: 'src/service-worker',
  hooksServer: 'src/hooks.server',
  hooksClient: 'src/hooks.client',
  hooksUniversal: 'src/hooks',
};

async function readText(path) {
  try {
    return await readFile(path, 'utf-8');
  } catch {
    return null;
  }
}

function parseJsonc(raw) {
  const noComments = raw.replace(/("(?:[^"\\]|\\.)*")|\/\/.*$|\/\*[\s\S]*?\*\//gm, (m, str) => str || '');
  return JSON.parse(noComments.replace(/,(\s*[}\]])/g, '$1'));
}

async function findProjectRoot(scanRoot) {
  let dir = scanRoot;
  for (let i = 0; i < 6; i++) {
    if (ROOT_MARKERS.some(name => existsSync(join(dir, name)))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function stringValue(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  // path.resolve('src/lib'), fileURLToPath(new URL('./x', import.meta.url)): the last string argument is the path
  if (node.type === 'CallExpression' || node.type === 'NewExpression') {
    const strings = node.arguments.map(stringValue).filter(v => v !== null);
    return strings.at(-1) ?? null;
  }
  return null;
}

function propertyName(prop) {
  if (prop.type !== 'Property' || prop.computed) return null;
  return prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value);
}

function objectProperty(obj, name) {
  if (obj?.type !== 'ObjectExpression') return null;
  return obj.properties.find(p => propertyName(p) === name)?.value ?? null;
}

// Reads kit options without running the config file: we only need string literals.
function readKitOptions(ast) {
  const found = [];
  walk(ast, node => {
    if (node.type === 'Property' && propertyName(node) === 'kit' && node.value.type === 'ObjectExpression') {
      found.push(node.value);
    }
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'sveltekit'
      && node.arguments[0]?.type === 'ObjectExpression') {
      found.push(node.arguments[0]);
    }
  });

  const alias = {};
  const files = {};
  for (const options of found) {
    const aliasObj = objectProperty(options, 'alias');
    for (const prop of aliasObj?.properties ?? []) {
      const key = propertyName(prop);
      const value = stringValue(prop.value);
      if (key && value) alias[key] = value;
    }

    const filesObj = objectProperty(options, 'files');
    for (const key of ['routes', 'lib', 'params', 'serviceWorker']) {
      const value = stringValue(objectProperty(filesObj, key));
      if (value) files[key] = value;
    }
    const hooks = objectProperty(filesObj, 'hooks');
    for (const [key, name] of [['server', 'hooksServer'], ['client', 'hooksClient'], ['universal', 'hooksUniversal']]) {
      const value = stringValue(objectProperty(hooks, key));
      if (value) files[name] = value;
    }
  }
  return { found: found.length > 0, alias, files };
}

// resolve.alias and test.alias in vite/vitest configs, as an object or as [{ find, replacement }]
function readViteAliases(ast) {
  const alias = {};
  walk(ast, node => {
    if (node.type !== 'Property' || propertyName(node) !== 'alias') return;
    if (node.value.type === 'ObjectExpression') {
      for (const prop of node.value.properties) {
        const key = propertyName(prop);
        const value = stringValue(prop.value);
        if (key && value) alias[key] ??= value;
      }
    } else if (node.value.type === 'ArrayExpression') {
      for (const item of node.value.elements) {
        const key = stringValue(objectProperty(item, 'find'));
        const value = stringValue(objectProperty(item, 'replacement'));
        if (key && value) alias[key] ??= value;
      }
    }
  });
  return alias;
}

async function readConfigFile(projectRoot, names) {
  for (const name of names) {
    const content = await readText(join(projectRoot, name));
    if (content === null) continue;
    const ast = parseFile(content, name);
    return { name, content, ast };
  }
  return null;
}

async function readTsconfigPaths(file, seen = new Set()) {
  if (seen.has(file) || seen.size > 10) return null;
  seen.add(file);

  const raw = await readText(file);
  if (raw === null) return null;
  let config;
  try {
    config = parseJsonc(raw);
  } catch {
    return null;
  }

  let inherited = null;
  for (const ext of [config.extends].flat().filter(Boolean)) {
    if (!ext.startsWith('.')) continue;
    const target = resolve(dirname(file), ext.endsWith('.json') ? ext : ext + '.json');
    inherited = (await readTsconfigPaths(target, seen)) ?? inherited;
  }

  const options = config.compilerOptions ?? {};
  if (!options.paths) {
    if (options.baseUrl && inherited) inherited = { ...inherited, base: resolve(dirname(file), options.baseUrl) };
    return inherited;
  }
  const base = resolve(dirname(file), options.baseUrl ?? '.');
  return { paths: options.paths, base };
}

function firstImportTarget(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(firstImportTarget).find(Boolean) ?? null;
  if (value && typeof value === 'object') {
    for (const key of ['svelte', 'import', 'default', 'node', ...Object.keys(value)]) {
      const target = firstImportTarget(value[key]);
      if (target) return target;
    }
  }
  return null;
}

function packageEntries(pkg) {
  const entries = new Set();
  const add = value => {
    if (typeof value === 'string') entries.add(value);
    else if (Array.isArray(value)) value.forEach(add);
    else if (value && typeof value === 'object') Object.values(value).forEach(add);
  };
  for (const key of ['main', 'module', 'svelte', 'browser', 'exports', 'bin']) add(pkg?.[key]);
  return [...entries].filter(e => e.startsWith('.') || !e.includes(':'));
}

// Each alias is { pattern, target } where both may hold one `*`. A null target
// means the import belongs to the framework and is external on purpose.
function addAlias(aliases, pattern, target) {
  if (aliases.some(a => a.pattern === pattern)) return;
  aliases.push({ pattern, target });
}

function addDirectoryAlias(aliases, key, target) {
  if (key.endsWith('/*')) {
    addAlias(aliases, key, target.endsWith('/*') ? target : target + '/*');
    return;
  }
  addAlias(aliases, key, target);
  addAlias(aliases, key + '/*', target + '/*');
}

export async function loadProject(scanRoot) {
  scanRoot = resolve(scanRoot);
  const projectRoot = await findProjectRoot(scanRoot);
  const project = {
    scanRoot,
    projectRoot,
    packageJson: null,
    configFile: null,
    isSvelteKit: false,
    kitFiles: { ...KIT_FILE_DEFAULTS },
    aliases: [],
    entries: [],
  };
  if (!projectRoot) return project;

  const pkgRaw = await readText(join(projectRoot, 'package.json'));
  try {
    project.packageJson = pkgRaw ? JSON.parse(pkgRaw) : null;
  } catch {
    project.packageJson = null;
  }
  const pkg = project.packageJson;
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies, ...pkg?.peerDependencies };

  const svelteConfig = await readConfigFile(projectRoot, SVELTE_CONFIGS);
  const viteConfig = await readConfigFile(projectRoot, VITE_CONFIGS);
  const kitAlias = {};
  for (const config of [viteConfig, svelteConfig]) {
    if (!config?.ast) continue;
    const kit = readKitOptions(config.ast);
    if (!kit.found) continue;
    project.configFile ??= config.name;
    Object.assign(kitAlias, kit.alias);
    Object.assign(project.kitFiles, kit.files);
  }

  project.isSvelteKit = !!svelteConfig
    || !!deps['@sveltejs/kit']
    || !!viteConfig?.content.includes('@sveltejs/kit/vite');

  const abs = p => resolve(projectRoot, p);
  const aliases = project.aliases;

  for (const [key, target] of Object.entries(kitAlias)) addDirectoryAlias(aliases, key, abs(target));
  for (const pattern of ['$app', '$app/*', '$env/*', '$service-worker']) addAlias(aliases, pattern, null);

  for (const [pattern, value] of Object.entries(pkg?.imports ?? {})) {
    const target = firstImportTarget(value);
    if (target?.startsWith('.')) addAlias(aliases, pattern, abs(target));
  }

  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const ts = await readTsconfigPaths(join(projectRoot, name));
    if (!ts) continue;
    for (const [pattern, targets] of Object.entries(ts.paths)) {
      const target = [targets].flat()[0];
      if (typeof target === 'string') addAlias(aliases, pattern, resolve(ts.base, target));
    }
    break;
  }

  addDirectoryAlias(aliases, '$lib', abs(project.kitFiles.lib));

  const viteConfigs = (await readdir(projectRoot)).filter(name => VITE_LIKE_CONFIG.test(name)).sort();
  for (const name of viteConfigs) {
    const config = await readConfigFile(projectRoot, [name]);
    if (!config?.ast) continue;
    for (const [key, target] of Object.entries(readViteAliases(config.ast))) {
      // an alias to another package (react -> preact/compat) is not a path in this project
      if (key.startsWith('$app') || key.startsWith('$env') || !existsSync(abs(target.replace(/\/\*$/, '')))) continue;
      addDirectoryAlias(aliases, key, abs(target));
    }
  }

  project.entries = packageEntries(pkg).map(abs);
  return project;
}
