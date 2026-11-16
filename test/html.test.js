import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateHTML } from '../src/output/html.js';

const hostile = '</script><script>alert(1)</script> $$props.onClick $& $\' $` \u2028 \u2029 <!--';

function report(name = 'demo') {
  return {
    meta: { name, version: '1.2.0' },
    files: [{ path: 'a.js', content: 'x', fullPath: '/tmp/a.js', exports: [{ name: hostile }] }],
    graph: { nodes: [], edges: [] },
    routes: [],
    insights: {},
    stats: {},
  };
}

function embeddedData(html) {
  const start = html.indexOf('window.__DEEP_SVELTEKIT__ = ') + 'window.__DEEP_SVELTEKIT__ = '.length;
  const end = html.indexOf(';</script>', start);
  return html.slice(start, end);
}

describe('html report', () => {
  it('cannot be broken out of by data inside the report', async () => {
    const html = await generateHTML(report());
    const data = embeddedData(html);

    assert.ok(!/<\/script/i.test(data), 'data must not close the script tag');
    assert.ok(!data.includes('<!--'));
    assert.ok(!data.includes('\u2028') && !data.includes('\u2029'));
    assert.equal(JSON.parse(data).files[0].exports[0].name, hostile);
  });

  it('keeps $ sequences intact', async () => {
    const html = await generateHTML(report('$&-$$-project'));
    assert.equal(JSON.parse(embeddedData(html)).files[0].exports[0].name, hostile);
    assert.ok(html.includes('<title>deep-sveltekit — $&amp;-$$-project</title>'));
  });

  it('escapes the project name', async () => {
    const html = await generateHTML(report('<img src=x onerror=alert(1)>'));
    assert.ok(!html.includes('<img src=x'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  });
});

describe('report page escaping', () => {
  it('escapes quotes so a file name cannot leave an attribute', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../src/output/template/app.js', import.meta.url), 'utf8');
    const body = src.match(/function escapeHtml\(s\) \{[\s\S]*?\n  \}/)[0];
    const escapeHtml = new Function(body + '\nreturn escapeHtml;')();

    const name = 'lib/x" onmouseover="alert(1)" data-x=\'.js';
    const attr = '<div data-insight-file="' + escapeHtml(name) + '" title=\'' + escapeHtml(name) + '\'>';
    assert.equal(attr, '<div data-insight-file="lib/x&quot; onmouseover=&quot;alert(1)&quot; data-x=&#39;.js" title=\'lib/x&quot; onmouseover=&quot;alert(1)&quot; data-x=&#39;.js\'>');
    assert.equal(escapeHtml('<a>&b'), '&lt;a&gt;&amp;b');
    assert.equal(escapeHtml(12), '12');
    assert.equal(escapeHtml(null), '');
  });
});
