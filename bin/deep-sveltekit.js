#!/usr/bin/env node
import { run } from '../src/cli.js';

run(process.argv.slice(2)).catch(err => {
  process.stderr.write(`deep-sveltekit: ${err?.message ?? err}\n`);
  if (process.env.DEBUG) process.stderr.write(`${err?.stack}\n`);
  process.exitCode = 1;
});
