import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProject } from './helpers.js';

const file = (report, path) => report.files.find(f => f.path === path);

describe('TypeScript and Svelte parsing', () => {
  it('parses the TypeScript that regex stripping broke on', async () => {
    const report = await analyzeProject({
      'store.ts': [
        "import { type Theme, applyTheme } from './apply';",
        'interface Outer {',
        '  inner: { a: string; b: number };',
        '}',
        'export function pick(x: Theme | null): Outer | null {',
        '  const pair = [1, "a"] as [number, string];',
        '  const list = (x as unknown as string[]);',
        '  return x ? applyTheme(x)!.value : null;',
        '}',
        'export enum Mode { Light, Dark }',
        'export type { Theme };',
        'export abstract class Base { abstract run(): void; private n!: number }',
        'export function over(a: string): void;',
        'export function over(a: unknown) { return a; }',
      ].join('\n') + '\n',
      'apply.ts': 'export type Theme = { value: string };\nexport function applyTheme(t: Theme) { return t; }\n',
      'types.mts': 'export const m = 1;\n',
    });

    assert.deepEqual(report.insights.unparsedFiles, []);
    const store = file(report, 'store.ts');
    assert.equal(store.functions.find(f => f.name === 'pick').line, 5);
    assert.deepEqual(
      store.exports.map(e => `${e.name}:${e.type}`),
      ['pick:function', 'Mode:enum', 'Theme:type', 'Base:class', 'over:function'],
    );
    assert.ok(file(report, 'types.mts'), '.mts files are scanned');
  });

  it('parses Svelte components with generics, typed props and JSON-LD', async () => {
    const report = await analyzeProject({
      'List.svelte': [
        '<script lang="ts" generics="T extends { id: number }">',
        "  import Row from './Row.svelte';",
        '  let { items }: { items: T[] } = $props();',
        '  function label(item: T) { return item.id > 0 ? String(item.id) : null; }',
        '</script>',
        '',
        '<svelte:head>',
        '  <script type="application/ld+json">{ "@type": "ItemList" }</script>',
        '</svelte:head>',
        '',
        '{#each items as item (item.id)}',
        '  <Row text={label(item)} />',
        '{/each}',
        '{@render footer?.()}',
      ].join('\n') + '\n',
      'Row.svelte': '<script>\n  let { text } = $props();\n</script>\n<p>{text}</p>\n',
    });

    assert.deepEqual(report.insights.unparsedFiles, []);
    const list = file(report, 'List.svelte');
    assert.equal(list.functions.find(f => f.name === 'label').line, 4);
    const label = list.calls.find(c => c.callee === 'label');
    assert.equal(label?.line, 12, 'calls in the template are seen');
    assert.ok(list.imports.some(i => i.source === './Row.svelte'));
    assert.ok(report.graph.edges.some(e => e.source === 'List.svelte' && e.target === 'Row.svelte'));
  });

  it('puts the real line on functions in .svelte and .ts files', async () => {
    const report = await analyzeProject({
      'A.svelte': '<p>hi</p>\n\n<script>\n  function later() {}\n</script>\n',
      'b.ts': 'interface X {\n  a: string;\n}\n\nexport function five() {}\n',
    });
    assert.equal(file(report, 'A.svelte').functions[0].line, 4);
    assert.equal(file(report, 'b.ts').functions[0].line, 5);
  });

  it('walks JSX without failing', async () => {
    const report = await analyzeProject({
      'View.jsx': 'export function View({ go }) {\n  return <Panel onClick={() => go()}>hi</Panel>;\n}\n',
    });
    assert.deepEqual(report.insights.unparsedFiles, []);
    assert.ok(file(report, 'View.jsx').calls.some(c => c.callee === 'go'));
  });

  it('adds type-only imports to the graph without making cycles', async () => {
    const report = await analyzeProject({
      'package.json': '{}',
      'src/theme/types.ts': "import { applyTheme } from './apply';\nexport type Theme = ReturnType<typeof applyTheme>;\n",
      'src/theme/apply.ts': "import type { Theme } from './types';\nexport function applyTheme(t?: Theme) { return t; }\n",
      'src/main.ts': "import { applyTheme } from './theme/apply';\napplyTheme();\n",
    }, 'src');

    const typeEdge = report.graph.edges.find(e => e.source === 'theme/apply.ts' && e.target === 'theme/types.ts');
    assert.equal(typeEdge?.type, 'type');
    assert.ok(!report.insights.orphans.some(o => o.file === 'theme/types.ts'));
    assert.deepEqual(report.insights.circular, []);
  });
});
