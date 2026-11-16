export function findCircularDependencies(graph) {
  const adj = new Map();

  for (const edge of graph.edges) {
    if (edge.external) continue;
    // dynamic imports break the init-order cycle
    if (edge.type === 'dynamic') continue;
    // types are erased, so they never take part in load order
    if (edge.type === 'type') continue;
    if (!adj.has(edge.source)) adj.set(edge.source, []);
    adj.get(edge.source).push(edge.target);
  }

  const cycles = [];
  const seenCycles = new Set();
  const visited = new Set();
  const stackIndex = new Map();
  const stack = [];

  // iterative DFS: long import chains would overflow the call stack
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const work = [{ node: start, next: 0 }];
    visited.add(start);
    stackIndex.set(start, stack.length);
    stack.push(start);

    while (work.length) {
      const frame = work[work.length - 1];
      const neighbors = adj.get(frame.node) || [];
      if (frame.next < neighbors.length) {
        const next = neighbors[frame.next++];
        if (!visited.has(next)) {
          visited.add(next);
          stackIndex.set(next, stack.length);
          stack.push(next);
          work.push({ node: next, next: 0 });
        } else if (stackIndex.has(next)) {
          addCycle(cycles, seenCycles, stack.slice(stackIndex.get(next)));
        }
        continue;
      }
      work.pop();
      stack.pop();
      stackIndex.delete(frame.node);
    }
  }

  cycles.sort((a, b) => a.length - b.length);
  return cycles;
}

function addCycle(cycles, seenCycles, cycle) {
  const normalized = normalizeCycle(cycle);
  normalized.push(normalized[0]);

  const key = normalized.join(' -> ');
  if (seenCycles.has(key)) return;
  seenCycles.add(key);

  cycles.push({
    cycle: normalized,
    length: normalized.length - 1,
    severity: normalized.length - 1 <= 2 ? 'error' : 'warning',
  });
}

function normalizeCycle(nodes) {
  let minIdx = 0;
  for (let i = 1; i < nodes.length; i++) {
    if (nodes[i] < nodes[minIdx]) minIdx = i;
  }
  return [...nodes.slice(minIdx), ...nodes.slice(0, minIdx)];
}
