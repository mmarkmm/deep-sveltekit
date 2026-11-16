import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { analyze } from '../src/index.js';

export function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'deep-sveltekit-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function analyzeProject(files, scan = '.', options) {
  const dir = project(files);
  return analyze(join(dir, scan), options);
}
