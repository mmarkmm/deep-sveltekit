import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProject } from './helpers.js';

const KIT = { 'package.json': '{ "devDependencies": { "@sveltejs/kit": "^2.70.0" } }' };
const route = (report, file) => report.routes.find(r => r.file === file);

describe('SvelteKit routes', () => {
  it('turns every kind of route segment into a path', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/routes/[[lang]]/about/+page.svelte': '<p>about</p>\n',
      'src/routes/items/[id=integer]/+page.svelte': '<p>item</p>\n',
      'src/routes/(app)/files/[...path=notEndpoint]/+page.svelte': '<p>file</p>\n',
      'src/routes/(app)/reset/+page@.svelte': '<p>reset</p>\n',
      'src/routes/(app)/+layout@(auth).svelte': '<slot />\n',
      'src/routes/robots[x+2e]txt/+server.js': 'export const GET = () => new Response("");\n',
    }, 'src');

    assert.equal(route(report, 'routes/[[lang]]/about/+page.svelte').path, '/:lang?/about');
    assert.deepEqual(route(report, 'routes/[[lang]]/about/+page.svelte').params, ['lang']);
    assert.equal(route(report, 'routes/items/[id=integer]/+page.svelte').path, '/items/:id');
    assert.deepEqual(route(report, 'routes/items/[id=integer]/+page.svelte').matchers, { id: 'integer' });
    assert.equal(route(report, 'routes/(app)/files/[...path=notEndpoint]/+page.svelte').path, '/files/*path');
    assert.equal(route(report, 'routes/(app)/reset/+page@.svelte').type, 'page');
    assert.equal(route(report, 'routes/(app)/+layout@(auth).svelte').type, 'layout');
    assert.equal(route(report, 'routes/robots[x+2e]txt/+server.js').path, '/robots.txt');
  });

  it('reads methods, load, actions and page options from the exports', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/routes/api/+server.js': [
        '// export const DELETE = () => {};',
        'export async function GET() {}',
        'const POST = () => {};',
        'export { POST };',
        'export const QUERY = () => {};',
        'export function fallback() {}',
      ].join('\n') + '\n',
      'src/routes/+page.js': 'function load() { return {}; }\nexport { load };\nexport const prerender = true;\nexport const ssr = false;\n',
      'src/routes/+page.server.ts': 'export const actions = { default: async () => {} };\nexport const config = { runtime: "node" };\n',
    }, 'src');

    assert.deepEqual(route(report, 'routes/api/+server.js').methods, ['GET', 'POST', 'QUERY', 'fallback']);
    assert.equal(route(report, 'routes/+page.js').hasLoad, true);
    assert.deepEqual(route(report, 'routes/+page.js').options, ['prerender', 'ssr']);
    assert.equal(route(report, 'routes/+page.server.ts').hasActions, true);
    assert.deepEqual(route(report, 'routes/+page.server.ts').options, ['config']);
  });

  it('finds routes in a kit.files.routes folder and in vite-config projects', async () => {
    const report = await analyzeProject({
      'package.json': '{}',
      'vite.config.js': "import { sveltekit } from '@sveltejs/kit/vite';\nexport default { plugins: [sveltekit({ files: { routes: 'src/pages' } })] };\n",
      'src/pages/+page.svelte': '<p>home</p>\n',
      'src/lib/routes/+page.svelte': '<p>not a route</p>\n',
    }, 'src');

    assert.equal(report.meta.framework, 'sveltekit');
    assert.deepEqual(report.routes.map(r => r.file), ['pages/+page.svelte']);
  });
});

describe('file organization', () => {
  it('knows the current SvelteKit file names', async () => {
    const report = await analyzeProject({
      ...KIT,
      'svelte.config.js': 'export default {};\n',
      'src/hooks.js': 'export const reroute = () => {};\n',
      'src/params.js': 'export const params = {};\n',
      'src/instrumentation.server.js': 'export {};\n',
      'src/routes/x/+page@.svelte': '<p>x</p>\n',
      'src/routes/x/data.remote.js': 'export const q = 1;\n',
    });
    const status = path => report.insights.organization.files.find(f => f.path === path)?.status;
    for (const path of ['svelte.config.js', 'src/hooks.js', 'src/params.js', 'src/instrumentation.server.js', 'src/routes/x/+page@.svelte', 'src/routes/x/data.remote.js']) {
      assert.equal(status(path), 'correct', path);
    }
  });
});
