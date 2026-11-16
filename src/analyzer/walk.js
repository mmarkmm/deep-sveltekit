const SKIP_KEYS = new Set([
  'loc', 'range', 'start', 'end', 'parent', 'metadata',
  'leadingComments', 'trailingComments', 'comments',
]);

// Walks every node that has a string `type`, so TypeScript, JSX and Svelte
// template nodes are visited too. `enter` may return false to skip children.
export function walk(root, enter, leave) {
  const ancestors = [];

  function visit(node, parent, key) {
    if (enter && enter(node, parent, key, ancestors) === false) return;
    ancestors.push(node);
    for (const k in node) {
      if (SKIP_KEYS.has(k)) continue;
      const value = node[k];
      if (value === null || typeof value !== 'object') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item.type === 'string') visit(item, node, k);
        }
      } else if (typeof value.type === 'string') {
        visit(value, node, k);
      }
    }
    ancestors.pop();
    if (leave) leave(node, parent, key, ancestors);
  }

  if (root && typeof root.type === 'string') visit(root, null, null);
}
