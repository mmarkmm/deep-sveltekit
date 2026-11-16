import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProject } from './helpers.js';

describe('one bad file does not stop the scan', () => {
  it('keeps going past files that used to crash the analysis', async () => {
    const report = await analyzeProject({
      'chained.js': 'export const x = (a || b)().c();\n',
      'curried.js': 'export const y = make()()();\n',
      'view.jsx': 'export function View() {\n  return <div onClick={() => go()}>hi</div>;\n}\n',
      'numeric.js': 'export const z = () => import(1);\n',
      'ok.js': 'export function fine() { return 1; }\n',
    });

    assert.equal(report.stats.totalFiles, 5);
    const ok = report.files.find(f => f.path === 'ok.js');
    assert.deepEqual(ok.functions.map(f => f.name), ['fine']);
    const chained = report.files.find(f => f.path === 'chained.js');
    assert.ok(chained.calls.some(c => c.callee.endsWith('.c')));
  });

  it('lists files it could not parse with the reason and line', async () => {
    const report = await analyzeProject({
      'broken.js': 'export const a = 1;\n\nexport const b = ;\n',
      'ok.js': 'export const c = 2;\n',
    });

    assert.equal(report.stats.parseErrors, 1);
    assert.equal(report.insights.unparsedFiles.length, 1);
    const [entry] = report.insights.unparsedFiles;
    assert.equal(entry.file, 'broken.js');
    assert.equal(entry.line, 3);
    assert.match(entry.message, /Unexpected token/);
  });
});
