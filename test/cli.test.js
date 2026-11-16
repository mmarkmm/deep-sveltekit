import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { openInBrowser, parseArgs } from '../src/cli.js';
import { project } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/deep-sveltekit.js', import.meta.url));
const cli = (args, cwd) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });

describe('cli arguments', () => {
  it('rejects bad values instead of ignoring them', () => {
    assert.throws(() => parseArgs(['.', '--depth', 'abc']), /--depth/);
    assert.throws(() => parseArgs(['.', '-o']), /output/);
    assert.throws(() => parseArgs(['.', '--bogus']), /bogus/);
    assert.throws(() => parseArgs(['.', '-f', 'xml']), /format/);
    assert.throws(() => parseArgs(['.', '--clone-min-tokens', '1.5']), /clone-min-tokens/);
    assert.equal(parseArgs(['.', '--clone-min-tokens', '0']).cloneMinTokens, 0);
  });

  it('exits with an error message, not a stack trace', () => {
    const result = cli(['.', '--depth', 'abc']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^deep-sveltekit: .*--depth/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  });

  it('creates the output folder', () => {
    const dir = project({ 'a.js': 'export const a = 1;\n' });
    const result = cli(['.', '-f', 'json', '-o', 'out/nested/report.json', '--no-open'], dir);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(dir, 'out/nested/report.json')));
  });

  it('opens the report without going through a shell', () => {
    const calls = [];
    openInBrowser('/tmp/a "b" $(touch x).html', (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { on() { return this; }, unref() {} };
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes('/tmp/a "b" $(touch x).html'));
    assert.ok(!calls[0].opts?.shell);
  });
});
