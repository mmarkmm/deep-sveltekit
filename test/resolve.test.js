import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProject } from './helpers.js';

const edge = (report, source, target) =>
  report.graph.edges.find(e => e.source === source && e.target === target);
const orphanPaths = report => report.insights.orphans.map(o => o.file);

describe('import resolution', () => {
  it('resolves Vite query imports to the file itself', async () => {
    const report = await analyzeProject({
      'src/build.js': "import tpl from './tpl.js?raw';\nimport W from './worker.js?worker';\nimport u from './asset.js?url&inline';\nexport default [tpl, W, u];\n",
      'src/tpl.js': 'export default 1;\n',
      'src/worker.js': 'self.onmessage = () => {};\n',
      'src/asset.js': 'export default 2;\n',
    }, 'src');

    assert.ok(edge(report, 'build.js', 'tpl.js'));
    assert.ok(edge(report, 'build.js', 'worker.js'));
    assert.ok(edge(report, 'build.js', 'asset.js'));
    for (const f of ['tpl.js', 'worker.js', 'asset.js']) assert.ok(!orphanPaths(report).includes(f), f);
  });

  it('reads kit.alias from svelte.config.js', async () => {
    const report = await analyzeProject({
      'package.json': '{ "devDependencies": { "@sveltejs/kit": "^2.70.0" } }',
      'svelte.config.js': "import adapter from '@sveltejs/adapter-node';\nexport default {\n  kit: {\n    adapter: adapter(),\n    alias: { $stores: 'src/stores', '$services/*': 'src/lib/services/*' }\n  }\n};\n",
      'src/routes/+page.js': "import { theme } from '$stores/theme.js';\nimport { get } from '$services/api';\nexport const load = () => get(theme);\n",
      'src/stores/theme.js': 'export const theme = 1;\n',
      'src/lib/services/api.js': 'export const get = x => x;\n',
    }, 'src');

    assert.ok(edge(report, 'routes/+page.js', 'stores/theme.js'));
    assert.ok(edge(report, 'routes/+page.js', 'lib/services/api.js'));
    assert.deepEqual(orphanPaths(report), []);
  });

  it('reads the vite.config sveltekit() options and package.json imports', async () => {
    const report = await analyzeProject({
      'package.json': '{ "imports": { "#lib": "./src/lib/index.js", "#lib/*": "./src/lib/*" } }',
      'vite.config.js': "import { sveltekit } from '@sveltejs/kit/vite';\nexport default { plugins: [sveltekit({ alias: { $ui: 'src/ui' } })] };\n",
      'src/routes/+page.js': "import { a } from '#lib/a.js';\nimport { b } from '#lib';\nimport { c } from '$ui/c.js';\nexport const load = () => [a, b, c];\n",
      'src/lib/a.js': 'export const a = 1;\n',
      'src/lib/index.js': 'export const b = 1;\n',
      'src/ui/c.js': 'export const c = 1;\n',
    }, 'src');

    assert.ok(edge(report, 'routes/+page.js', 'lib/a.js'));
    assert.ok(edge(report, 'routes/+page.js', 'lib/index.js'));
    assert.ok(edge(report, 'routes/+page.js', 'ui/c.js'));
  });

  it('follows tsconfig extends for paths', async () => {
    const report = await analyzeProject({
      'tsconfig.json': '{ "extends": "./config/tsconfig.base.json" }',
      'config/tsconfig.base.json': '{\n  // shared\n  "compilerOptions": { "paths": { "$events/*": ["../src/events/*"] } }\n}',
      'src/main.js': "import { emit } from '$events/bus.js';\nemit();\n",
      'src/events/bus.js': 'export function emit() {}\n',
    }, 'src');

    assert.ok(edge(report, 'main.js', 'events/bus.js'));
  });

  it('maps a .js specifier onto the .ts file and handles root-relative imports', async () => {
    const report = await analyzeProject({
      'package.json': '{}',
      'src/a.js': "import { x } from './x.js';\nimport { y } from '/src/y.js';\nexport default x + y;\n",
      'src/x.ts': 'export const x = 1;\n',
      'src/y.js': 'export const y = 1;\n',
    }, 'src');

    assert.ok(edge(report, 'a.js', 'x.ts'));
    assert.ok(edge(report, 'a.js', 'y.js'));
  });

  it('reports imports that point at nothing', async () => {
    const report = await analyzeProject({
      'package.json': '{}',
      'src/lib/utils/index.js': "export * from './crypto';\nexport * from './time.js';\n",
      'src/lib/utils/time.js': 'export const now = 1;\n',
      'src/routes/+page.ts': "import type { PageLoad } from './$types';\nexport const load: PageLoad = () => ({});\n",
      'src/app.js': "import './app.css';\nimport logo from './logo.svg';\nimport { now } from '$lib/utils';\nimport missing from '$lib/nope.js';\nexport default [logo, now, missing];\n",
      'src/app.css': 'body {}\n',
      'src/logo.svg': '<svg/>\n',
    }, 'src');

    const unresolved = report.insights.unresolvedImports.map(u => `${u.file} ${u.source} ${u.line}`);
    assert.deepEqual(unresolved.sort(), [
      'app.js $lib/nope.js 4',
      'lib/utils/index.js ./crypto 1',
    ]);
  });
});

describe('vite and vitest aliases', () => {
  it('reads resolve.alias and test.alias but leaves $env to the framework', async () => {
    const report = await analyzeProject({
      'package.json': '{ "devDependencies": { "@sveltejs/kit": "^2.70.0" } }',
      'vitest.config.js': "import { fileURLToPath } from 'node:url';\nexport default {\n  test: {\n    alias: {\n      '$env/dynamic/private': fileURLToPath(new URL('./testing/env.js', import.meta.url)),\n      $testing: fileURLToPath(new URL('./testing', import.meta.url))\n    }\n  },\n  resolve: { alias: [{ find: '$shared', replacement: './src/shared' }, { find: 'react', replacement: 'preact/compat' }] }\n};\n",
      'testing/env.js': 'export const env = {};\n',
      'testing/db.js': 'export const db = 1;\n',
      'src/shared/a.js': 'export const a = 1;\n',
      'src/a.test.js': "import { db } from '$testing/db.js';\nimport { env } from '$env/dynamic/private';\nimport { a } from '$shared/a.js';\nimport React from 'react';\nexport default [db, env, a, React];\n",
    }, 'src');

    const targets = report.graph.edges.filter(e => e.source === 'a.test.js').map(e => [e.target, e.external]);
    assert.deepEqual(targets, [
      ['../testing/db.js', false],
      ['$env/dynamic/private', true],
      ['shared/a.js', false],
      ['react', true],
    ]);
    assert.deepEqual(report.insights.unresolvedImports, []);
  });
});
