import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateJSON } from '../src/output/json.js';
import { generateHTML } from '../src/output/html.js';
import { analyzeProject } from './helpers.js';

const FILES = {
  'a.js': "import { b } from './b.js';\nexport function run() {\n  b(); b(); b();\n  console.log(1); console.log(2);\n}\n",
  'b.js': 'export function b() {}\n',
};

describe('report output', () => {
  it('writes each file once and leaves internals out of the JSON', async () => {
    const report = await analyzeProject(FILES);
    const json = generateJSON(report);
    const parsed = JSON.parse(json);

    assert.ok(!json.includes('\n'), 'JSON is written without indentation');
    for (const node of parsed.graph.nodes) assert.equal(node.data, undefined);
    for (const file of parsed.files) {
      assert.equal(file.content, undefined);
      assert.equal(file.references, undefined);
    }
  });

  it('keeps one call per caller and callee, with a count', async () => {
    const report = await analyzeProject(FILES);
    const calls = report.files.find(f => f.path === 'a.js').calls;
    assert.deepEqual(calls.map(c => `${c.caller} ${c.callee} ${c.line} ${c.count}`), [
      'run b 3 3',
      'run console.log 4 2',
    ]);
  });

  it('leaves out of the HTML what the page never reads', async () => {
    const report = await analyzeProject(FILES);
    const html = await generateHTML(report);
    assert.ok(!html.includes('"_detail"'));
    assert.ok(!html.includes('"functionComplexity"'));
    assert.ok(!html.includes('"organization"'));
    assert.ok(html.includes('"run"'));
  });

  it('puts only the biggest copied blocks into the HTML', async () => {
    const report = await analyzeProject(FILES);
    const fragment = { file: 'a.js', startLine: 1, endLine: 2 };
    report.insights.duplicates = {
      percent: 12.5,
      groups: [
        ...Array.from({ length: 60 }, () => ({ tokens: 80, lines: 2, fragments: [fragment, fragment] })),
        { tokens: 70, lines: 2, fragments: [fragment, fragment], test: true },
      ],
    };
    const html = await generateHTML(report);
    const start = html.indexOf('window.__DEEP_SVELTEKIT__ = ') + 'window.__DEEP_SVELTEKIT__ = '.length;
    const { duplicates } = JSON.parse(html.slice(start, html.indexOf(';</script>', start))).insights;
    assert.equal(duplicates.groups.length, 50);
    assert.equal(duplicates.totalGroups, 60);
    assert.equal(duplicates.testGroups, 1);
  });
});
