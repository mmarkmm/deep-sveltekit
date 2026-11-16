import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { analyze } from '../src/index.js';
import { analyzeProject, project } from './helpers.js';

const KIT = { 'package.json': '{ "devDependencies": { "@sveltejs/kit": "^2.70.0" } }' };
const dead = report => report.insights.deadExports.map(d => `${d.file}#${d.export}`).sort();
const orphans = report => report.insights.orphans.map(o => o.file).sort();

describe('dead exports', () => {
  it('follows the names taken from dynamic imports', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/crm.js': 'export const used = 1;\nexport const unused = 2;\n',
      'src/lib/m.js': 'export function a() {}\nexport function b() {}\n',
      'src/lib/t.js': 'export const c = 1;\nexport const d = 2;\n',
      'src/lib/u.js': 'export const e = 1;\n',
      'src/lib/side.js': 'export const f = 1;\n',
      'src/lib/p1.js': 'export const p1 = 1;\nexport const p1dead = 2;\n',
      'src/lib/p2.js': 'export const p2 = 1;\nexport const p2dead = 2;\n',
      'src/lib/maybe.js': 'export const h = 1;\nexport const hdead = 2;\n',
      'src/lib/warm.js': 'export const g = 1;\n',
      'src/routes/+page.js': [
        "import './../lib/side.js';",
        'export async function load() {',
        "  const { used } = await import('$lib/crm.js');",
        "  const mod = await import('$lib/m.js');",
        '  mod.a();',
        "  const c = await import('$lib/t.js').then(({ c }) => c);",
        "  const loaders = [import('$lib/u.js')];",
        "  import('$lib/warm.js');",
        "  const [{ p1 }, second] = await Promise.all([import('$lib/p1.js'), import('$lib/p2.js')]);",
        "  const { h } = cond ? await import('$lib/maybe.js') : { h: 0 };",
        '  second.p2();',
        '  return { used, c, loaders };',
        '}',
      ].join('\n') + '\n',
      'src/lib/crm.test.js': "it('x', async () => { const { unused } = await import('./crm.js'); });\n",
      'src/lib/db.js': 'export const open = 1;\nexport const close = 2;\nexport const drop = 3;\n',
      'src/lib/db.test.js': "let db;\nbeforeAll(async () => { db = await import('./db.js'); });\nafterAll(() => { if (!db) return; if (db) db.close(); });\n",
      'src/lib/db-user.js': "import { open } from './db.js';\nopen();\n",
    }, 'src');

    assert.deepEqual(dead(report), [
      'lib/db.js#drop',
      'lib/m.js#b',
      'lib/maybe.js#hdead',
      'lib/p1.js#p1dead',
      'lib/p2.js#p2dead',
      'lib/side.js#f',
      'lib/t.js#d',
      'lib/u.js#e',
      'lib/warm.js#g',
    ]);
    assert.equal(report.insights.deadExports.find(d => d.export === 'e').uncertain, true);
    assert.equal(report.insights.deadExports.find(d => d.export === 'b').uncertain, undefined);
    assert.equal(report.insights.deadExports.find(d => d.export === 'g').uncertain, undefined);
    for (const name of ['p1dead', 'p2dead', 'hdead']) {
      assert.equal(report.insights.deadExports.find(d => d.export === name).uncertain, undefined, name);
    }
    assert.deepEqual(report.insights.testOnlyExports.map(d => `${d.file}#${d.export}`).sort(), ['lib/crm.js#unused', 'lib/db.js#close']);
  });

  it('lists files only tests import, apart from orphans', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/report.js': 'export function build() {}\n',
      'src/lib/report.test.js': "import { build } from './report.js';\nbuild();\n",
    }, 'src');

    assert.deepEqual(report.insights.testOnlyFiles.map(f => f.file), ['lib/report.js']);
    assert.deepEqual(orphans(report), []);
  });

  it('only counts the names a barrel passes on through export *', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/time/time.js': 'export const now = 1;\nexport const later = 2;\nexport const earlier = 3;\n',
      'src/lib/time/fmt.js': 'export const short = 1;\nexport const long = 2;\n',
      'src/lib/time/ns.js': 'export const unusedNs = 1;\n',
      'src/lib/time/index.js': "export * from './time.js';\nexport * as fmt from './fmt.js';\nexport * as ns from './ns.js';\nexport const own = 1;\nexport const later = 4;\n",
      'src/lib/index.js': "export * from './time/index.js';\n",
      'src/routes/+page.js': "import { now, fmt, later } from '$lib';\nexport const load = () => [now, fmt, later];\n",
    }, 'src');

    assert.deepEqual(dead(report), [
      'lib/time/index.js#ns',
      'lib/time/index.js#own',
      'lib/time/ns.js#unusedNs',
      'lib/time/time.js#earlier',
      'lib/time/time.js#later',
    ]);
  });
});

describe('import.meta.glob', () => {
  it('treats files matched by a glob as imported', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/posts/a.js': 'export const title = 1;\nexport default 1;\n',
      'src/lib/posts/b.js': 'export const title = 2;\nexport default 2;\n',
      'src/lib/posts/draft.js': 'export const title = 3;\n',
      'src/lib/posts/nested/c.js': 'export const title = 4;\n',
      'src/lib/widgets/One.svelte': '<p>one</p>\n',
      'src/lib/setup/x.js': 'export function setup() {}\nexport const extra = 1;\n',
      'src/routes/+page.js': [
        "const posts = import.meta.glob(['$lib/posts/*.js', '!**/draft.js'], { eager: true });",
        "const widgets = import.meta.glob('../lib/widgets/*.svelte');",
        "const setups = import.meta.glob(`/src/lib/setup/*.js`, { import: 'setup', eager: true });",
        'export const load = () => ({ posts, widgets, setups });',
      ].join('\n') + '\n',
    }, 'src');

    assert.deepEqual(orphans(report), ['lib/posts/draft.js', 'lib/posts/nested/c.js']);
    // without an `import` option we cannot tell which names the glob result gives out
    assert.deepEqual(dead(report), [
      'lib/posts/a.js#default',
      'lib/posts/a.js#title',
      'lib/posts/b.js#default',
      'lib/posts/b.js#title',
      'lib/setup/x.js#extra',
    ]);
    for (const d of report.insights.deadExports) assert.equal(d.uncertain, d.export === 'extra' ? undefined : true, d.file);
    assert.ok(report.graph.edges.some(e => e.target === 'lib/widgets/One.svelte' && e.type === 'dynamic'));
    assert.ok(report.graph.edges.some(e => e.target === 'lib/posts/a.js' && e.type === 'import'));
  });
});

describe('entry points', () => {
  it('uses SvelteKit entry files instead of name patterns', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/hooks.js': 'export const reroute = () => {};\n',
      'src/hooks.server.js': 'export const handle = () => {};\n',
      'src/service-worker.js': 'self.addEventListener("fetch", () => {});\n',
      'src/instrumentation.server.js': 'export {};\n',
      'src/params.js': 'export const params = {};\n',
      'src/params/integer.js': 'export const match = v => /^\\d+$/.test(v);\n',
      'src/routes/x/+page@.svelte': '<p>x</p>\n',
      'src/routes/x/data.remote.js': 'export const get = () => 1;\n',
      'src/routes/x/helpers.js': 'export const unusedHelper = 1;\n',
      'src/lib/utils/index.js': 'export const unusedBarrel = 1;\n',
      'src/lib/config/ticket.config.js': 'export default {};\n',
      'svelte.config.js': 'export default { kit: {} };\n',
    }, 'src');

    assert.deepEqual(orphans(report), [
      'lib/config/ticket.config.js',
      'lib/utils/index.js',
      'routes/x/helpers.js',
    ]);
  });

  it('reads entry names from the project root, not the working folder', async () => {
    const dir = project({
      'package.json': '{ "name": "p1" }',
      'src/server.js': 'console.log(1);\n',
      'src/hooks.server.js': 'export const handle = () => {};\n',
      'src/lib/lost.js': 'export const lost = 1;\n',
      'src/scripts/seed.js': 'console.log(2);\n',
    });
    const cwd = process.cwd();
    try {
      for (const where of [dir, join(dir, 'src'), cwd]) {
        process.chdir(where);
        assert.deepEqual(orphans(await analyze(join(dir, 'src'))), ['lib/lost.js', 'scripts/seed.js'], where);
      }
    } finally {
      process.chdir(cwd);
    }
  });

  it('reads moved folders from kit.files', async () => {
    const report = await analyzeProject({
      ...KIT,
      'svelte.config.js': "export default { kit: { files: { routes: 'src/pages', hooks: { server: 'src/server/hooks' } } } };\n",
      'src/pages/+page.svelte': '<p>home</p>\n',
      'src/server/hooks.js': 'export const handle = () => {};\n',
    }, 'src');

    assert.deepEqual(orphans(report), []);
  });
});

describe('namespace imports and local-only exports', () => {
  it('counts only the members read from a namespace import, in script and markup', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/cfg.js': 'export const A = 1;\nexport const B = 2;\nexport const C = 3;\nexport const D = 4;\n',
      'src/lib/all.js': 'export const x = 1;\nexport const y = 2;\n',
      'src/routes/+page.js': "import * as cfg from '$lib/cfg.js';\nimport * as all from '$lib/all.js';\nexport const load = () => [cfg.A, Object.keys(all)];\n",
      'src/routes/+page.svelte': "<script>\n  import * as cfg from '$lib/cfg.js';\n</script>\n<p>{cfg.B}</p>\n",
    }, 'src');

    assert.deepEqual(dead(report), ['lib/cfg.js#C', 'lib/cfg.js#D']);
  });

  it('counts <Dialog.Root> in markup as a use of Root', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/ui/dialog.js': 'export const Root = 1;\nexport const Item = 2;\nexport const Sub = 3;\nexport const Unused = 4;\n',
      'src/routes/+page.svelte': [
        '<script>',
        "  import * as Dialog from '$lib/ui/dialog.js';",
        '</script>',
        '<Dialog.Root><Dialog.Item>x</Dialog.Item><Dialog.Sub.Part /></Dialog.Root>',
      ].join('\n') + '\n',
    }, 'src');

    assert.deepEqual(dead(report), ['lib/ui/dialog.js#Unused']);
  });

  it('follows a module object passed on through || and ??', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/logic.js': 'export const used1 = 1;\nexport const unused1 = 2;\n',
      'src/lib/opts.js': 'export const x = 1;\nexport const unused2 = 2;\n',
      'src/lib/guard.js': 'export const g = 1;\nexport const unused3 = 2;\n',
      'src/routes/+page.js': [
        'export async function load() {',
        "  const m = await import('$lib/logic.js');",
        '  const api = m || {};',
        '  api.used1();',
        "  const ns = await import('$lib/opts.js');",
        '  const { x } = ns ?? {};',
        "  const guard = await import('$lib/guard.js');",
        '  return [x, guard && guard.g];',
        '}',
      ].join('\n') + '\n',
    }, 'src');

    assert.deepEqual(dead(report), ['lib/guard.js#unused3', 'lib/logic.js#unused1', 'lib/opts.js#unused2']);
    for (const d of report.insights.deadExports) assert.equal(d.uncertain, undefined, d.export);
  });

  it('lists exports that only their own file uses', async () => {
    const report = await analyzeProject({
      ...KIT,
      'src/lib/limits.js': 'export const MAX = 5;\nexport function clamp(v) { return Math.min(v, MAX); }\n',
      'src/routes/+page.js': "import { clamp } from '$lib/limits.js';\nexport const load = () => clamp(9);\n",
    }, 'src');

    assert.deepEqual(dead(report), []);
    assert.deepEqual(report.insights.localOnlyExports.map(d => `${d.file}#${d.export}`), ['lib/limits.js#MAX']);
  });
});
