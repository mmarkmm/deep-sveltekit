import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findCircularDependencies } from '../src/insights/circular-deps.js';

const graph = pairs => ({ edges: pairs.map(([source, target, type = 'import']) => ({ source, target, type, external: false })) });

describe('circular dependencies', () => {
  it('finds two- and three-file cycles', () => {
    const cycles = findCircularDependencies(graph([
      ['a', 'b'], ['b', 'a'], ['b', 'a'],
      ['x', 'y'], ['y', 'z'], ['z', 'x'],
      ['p', 'q'],
    ]));
    assert.deepEqual(cycles.map(c => c.cycle.join(' > ')), ['a > b > a', 'x > y > z > x']);
    assert.deepEqual(cycles.map(c => c.severity), ['error', 'warning']);
  });

  it('ignores dynamic and type-only edges', () => {
    assert.deepEqual(findCircularDependencies(graph([['a', 'b'], ['b', 'a', 'dynamic'], ['c', 'd'], ['d', 'c', 'type']])), []);
  });

  it('handles a chain of 10,000 files without running out of stack', () => {
    const pairs = [];
    for (let i = 0; i < 10000; i++) pairs.push([`f${i}`, `f${i + 1}`]);
    pairs.push(['f10000', 'f0']);
    const cycles = findCircularDependencies(graph(pairs));
    assert.equal(cycles.length, 1);
    assert.equal(cycles[0].length, 10001);
  });
});
