export { scanDirectory } from './scanner.js';
export { analyzeFile, analyzeAll } from './analyzer/index.js';
export { detectFramework } from './frameworks/detect.js';
export { analyzeSvelteKitRoutes } from './frameworks/sveltekit.js';
export { buildGraph } from './graph/builder.js';
export { runInsights } from './insights/index.js';
export { generateHTML } from './output/html.js';
export { generateJSON, writeJSON } from './output/json.js';
export { loadProject } from './project.js';

import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { scanDirectory } from './scanner.js';
import { analyzeAll } from './analyzer/index.js';
import { detectFramework } from './frameworks/detect.js';
import { analyzeSvelteKitRoutes } from './frameworks/sveltekit.js';
import { buildGraph } from './graph/builder.js';
import { runInsights } from './insights/index.js';
import { loadProject } from './project.js';

export async function getVersion() {
  try {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf-8'));
    return pkg.version;
  } catch {
    return '0.0.0';
  }
}

export async function analyze(directory, options = {}) {
  const rootDir = resolve(directory);
  const files = await scanDirectory(rootDir, { depth: options.depth });
  const analyzed = analyzeAll(files);
  const project = await loadProject(rootDir);
  const framework = options.framework
    || (project.isSvelteKit ? 'sveltekit' : (await detectFramework(rootDir, files)).name);

  const routes = framework === 'sveltekit' ? analyzeSvelteKitRoutes(files, analyzed, project) : [];
  const graph = buildGraph(analyzed, { rootDir, project });
  const insights = runInsights(graph, analyzed, routes, framework, project);

  return {
    meta: {
      name: basename(rootDir),
      root: rootDir,
      framework,
      generatedAt: new Date().toISOString(),
      version: await getVersion(),
    },
    files: analyzed,
    graph,
    routes,
    insights,
    stats: {
      totalFiles: analyzed.length,
      totalFunctions: analyzed.reduce((sum, f) => sum + f.functions.length, 0),
      totalDependencies: graph.edges.length,
      totalExports: analyzed.reduce((sum, f) => sum + f.exports.length, 0),
      parseErrors: analyzed.filter(f => f.parseError).length,
    },
  };
}
