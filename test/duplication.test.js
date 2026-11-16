import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProject } from './helpers.js';

const body = (fn, list, total, item) => [
  `export function ${fn}(${list}) {`,
  `  let ${total} = 0;`,
  `  for (const ${item} of ${list}) {`,
  `    if (${item}.active && ${item}.price > 0) {`,
  `      ${total} += ${item}.price * (${item}.qty ?? 1);`,
  `    } else if (${item}.refund) {`,
  `      ${total} -= ${item}.refund.amount;`,
  '    }',
  '  }',
  `  return Math.round(${total} * 100) / 100;`,
  '}',
].join('\n');

const translations = words => 'export default {\n' + words.map((w, i) => `  key${i}: '${w}',\n  nested${i}: { title: '${w}', body: '${w} ${w}' },`).join('\n') + '\n};\n';

describe('duplicated code', () => {
  it('finds a copied function even after its names were changed', async () => {
    const report = await analyzeProject({
      'cart.js': "import { x } from './x.js';\n\n" + body('cartTotal', 'items', 'sum', 'it') + '\n',
      'orders.js': '// orders\n' + body('orderTotal', 'lines', 'acc', 'line') + '\n',
      'x.js': 'export const x = 1;\n',
    });

    const { groups } = report.insights.duplicates;
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].fragments, [
      { file: 'cart.js', startLine: 3, endLine: 13 },
      { file: 'orders.js', startLine: 2, endLine: 12 },
    ]);
    assert.ok(report.insights.duplicates.files.some(f => f.file === 'cart.js' && f.duplicatedLines === 11));
    assert.equal(report.insights.duplicates.percent, Math.round((22 / 29) * 1000) / 10);
  });

  it('does not treat translation tables as copies', async () => {
    const words = Array.from({ length: 30 }, (_, i) => `word${i}`);
    const report = await analyzeProject({
      'en.js': translations(words),
      'tr.js': translations(words.map(w => w + 'tr')),
    });
    assert.deepEqual(report.insights.duplicates.groups, []);
  });

  it('finds copies inside Svelte and TypeScript files', async () => {
    const report = await analyzeProject({
      'Cart.svelte': '<script lang="ts">\n' + body('total', 'items', 'sum', 'it').replace('export ', '').replace('(items)', '(items: any[])') + '\n</script>\n<p>{total([])}</p>\n',
      'orders.ts': body('total2', 'rows', 'acc', 'row').replace('(rows)', '(rows: Row[])') + '\n',
      'a.test.js': body('t1', 'a', 'b', 'c') + '\n',
      'b.test.js': body('t2', 'd', 'e', 'f') + '\n',
    });
    const { groups } = report.insights.duplicates;
    const shared = groups.find(g => g.fragments.some(f => f.file === 'Cart.svelte') && g.fragments.some(f => f.file === 'orders.ts'));
    assert.ok(shared, JSON.stringify(groups));
    assert.equal(shared.fragments.find(f => f.file === 'Cart.svelte').startLine, 2);
    assert.equal(shared.test, undefined);
  });

  it('ignores import lists, which look alike everywhere', async () => {
    const imports = Array.from({ length: 20 }, (_, i) => `import { thing${i}, other${i} } from './m${i}.js';`).join('\n');
    const report = await analyzeProject({ 'a.js': imports + '\nexport const a = 1;\n', 'b.js': imports + '\nexport const b = 2;\n' });
    assert.deepEqual(report.insights.duplicates.groups, []);
  });

  it('does not count import lines as part of a copy', async () => {
    const page = (prefix, extra) => Array.from({ length: 12 }, (_, i) => `import { ${prefix}${i} } from '$lib/${prefix}/${i}.js';`).join('\n')
      + '\nlet { data } = $props();\nconst currentUser = $derived(data.currentUser);\nconst isAdmin = $derived(data.user?.role === \'admin\');\n' + extra + '\n';
    const report = await analyzeProject({
      'a.js': page('alpha', 'export const a = currentUser.id + alpha0;'),
      'b.js': page('beta', 'export function b() { return [currentUser, beta1]; }'),
    });
    assert.deepEqual(report.insights.duplicates.groups, []);
  });

  it('marks copies that only live in tests', async () => {
    const report = await analyzeProject({
      'a.test.js': body('t1', 'a', 'b', 'c') + '\n',
      'b.test.js': body('t2', 'd', 'e', 'f') + '\n',
    });
    assert.equal(report.insights.duplicates.groups[0].test, true);
    assert.equal(report.insights.duplicates.percent, 0, 'test copies stay out of the total');
  });

  it('reports a repeated pattern once, not once per shift', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `  await repo${i}.ensureIndexes({ name: 'n${i}', unique: true }, options);`).join('\n');
    const report = await analyzeProject({
      'init.js': `export async function init(options) {\n${rows}\n}\n`,
      'setup.js': `export async function setup(options) {\n${rows}\n}\n`,
    });
    const { groups } = report.insights.duplicates;
    assert.equal(groups.length, 1, JSON.stringify(groups));
    for (const file of ['init.js', 'setup.js']) {
      const parts = groups[0].fragments.filter(f => f.file === file);
      for (let i = 1; i < parts.length; i++) assert.ok(parts[i].startLine > parts[i - 1].endLine, JSON.stringify(parts));
    }
  });

  it('never lists overlapping copies of one file in a group', async () => {
    const row = i => `    repo${i}.ensureIndexes().catch((err) => {\n      logger.error({ err }, 'Failed to initialize ${i}');\n    }),`;
    const rows = n => Array.from({ length: n }, (_, i) => row(i)).join('\n');
    // runs of different length between unrelated calls, as in a big index setup file
    const blocks = [[4, 'flush(),'], [10, 'warm(cache, 3),'], [3, 'Promise.resolve(config.ready),'], [9, 'done(),']];
    const body = blocks.map(([n, call]) => rows(n) + '\n    ' + call).join('\n');
    const report = await analyzeProject({
      'init.js': `export async function init(dev, config) {\n  await Promise.all([\n${body}\n  ]);\n}\n`,
    });
    for (const group of report.insights.duplicates.groups) {
      for (let i = 1; i < group.fragments.length; i++) {
        const p = group.fragments[i - 1];
        const q = group.fragments[i];
        assert.ok(p.file !== q.file || q.startLine >= p.endLine, JSON.stringify(group.fragments));
      }
    }
  });

  it('does not match a repeated block against itself', async () => {
    const block = Array.from({ length: 40 }, (_, i) => `  if (a.k${i} && b.k${i}) total += a.k${i} * b.k${i};`).join('\n');
    const report = await analyzeProject({ 'rules.js': `export function score(a, b) {\n  let total = 0;\n${block}\n  return total;\n}\n` });
    for (const group of report.insights.duplicates.groups) {
      const [p, q] = group.fragments;
      assert.ok(p.endLine < q.startLine, JSON.stringify(group.fragments));
    }
  });

  it('can be switched off', async () => {
    const report = await analyzeProject({
      'cart.js': body('cartTotal', 'items', 'sum', 'it') + '\n',
      'orders.js': body('orderTotal', 'lines', 'acc', 'line') + '\n',
    }, '.', { cloneMinTokens: 0 });
    assert.deepEqual(report.insights.duplicates.groups, []);
  });
});
