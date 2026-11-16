import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { analyze, getVersion } from './index.js';
import { generateHTML } from './output/html.js';
import { writeJSON } from './output/json.js';
import { spawn } from 'node:child_process';
import { parseArgs as parseCliArgs } from 'node:util';

const c = {
  bold: s => `\x1b[1m${s}\x1b[0m`,
  dim: s => `\x1b[2m${s}\x1b[0m`,
  green: s => `\x1b[32m${s}\x1b[0m`,
  cyan: s => `\x1b[36m${s}\x1b[0m`,
  yellow: s => `\x1b[33m${s}\x1b[0m`,
  red: s => `\x1b[31m${s}\x1b[0m`,
  reset: '\x1b[0m'
};

const FORMATS = ['html', 'json'];

export function parseArgs(args) {
  const { values, positionals } = parseCliArgs({
    args,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      format: { type: 'string', short: 'f', default: 'html' },
      framework: { type: 'string' },
      depth: { type: 'string' },
      'no-open': { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (!FORMATS.includes(values.format)) {
    throw new Error(`--format must be one of ${FORMATS.join(', ')}, got "${values.format}"`);
  }
  let depth;
  if (values.depth !== undefined) {
    depth = Number(values.depth);
    if (!Number.isInteger(depth) || depth < 0) throw new Error(`--depth needs a whole number, got "${values.depth}"`);
  }
  if (positionals.length > 1) throw new Error(`expected one directory, got ${positionals.join(' ')}`);

  return {
    directory: positionals[0] ?? null,
    output: values.output ?? `deep-sveltekit-report.${values.format}`,
    format: values.format,
    framework: values.framework ?? null,
    depth,
    open: !values['no-open'],
    version: values.version,
    help: values.help,
  };
}

function printHelp(version) {
  process.stdout.write(`
${c.bold(`deep-sveltekit v${version}`)} - Static analysis for SvelteKit

${c.bold('Usage:')}
  deep-sveltekit <directory> [options]

${c.bold('Options:')}
  -o, --output <file>     Output file path ${c.dim('(default: deep-sveltekit-report.<format>)')}
  -f, --format <type>     Output format: html, json ${c.dim('(default: html)')}
  --framework <name>      Skip detection: sveltekit, svelte or generic
  --depth <n>             Max directory depth
  --no-open               Don't open report in browser
  -v, --version           Show version
  -h, --help              Show help

${c.bold('Examples:')}
  deep-sveltekit .
  deep-sveltekit ./src
  deep-sveltekit ./src -o report.html
`);
}

export function openInBrowser(filePath, run = spawn) {
  const [cmd, ...args] = process.platform === 'darwin' ? ['open']
    : process.platform === 'win32' ? ['cmd', '/c', 'start', '""']
    : ['xdg-open'];

  // the path goes in as an argument, never through a shell
  const child = run(cmd, [...args, filePath], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function printUnparsed(unparsed) {
  if (!unparsed.length) return;
  process.stdout.write(`  ${c.yellow('skipped')} ${plural(unparsed.length, 'file')} with errors (listed in the report)\n`);
  for (const u of unparsed.slice(0, 5)) {
    const where = u.line ? `${u.file}:${u.line}` : u.file;
    process.stdout.write(`    ${c.dim(where)} ${u.message}\n`);
  }
  if (unparsed.length > 5) process.stdout.write(`    ${c.dim(`…and ${unparsed.length - 5} more`)}\n`);
}


export async function run(args) {
  const opts = parseArgs(args);
  const version = await getVersion();

  if (opts.version) {
    process.stdout.write(`deep-sveltekit v${version}\n`);
    return;
  }

  if (opts.help) {
    printHelp(version);
    return;
  }

  const rootDir = resolve(opts.directory || '.');

  process.stdout.write(`\n${c.bold(`deep-sveltekit v${version}`)}\n`);
  process.stdout.write(`${c.dim('Scanning')} ${rootDir}\n\n`);

  const reportData = await analyze(rootDir, { depth: opts.depth, framework: opts.framework });
  const { stats, graph, routes, insights } = reportData;

  process.stdout.write(`  ${c.green('found')} ${stats.totalFiles} files\n`);
  if (stats.totalFiles === 0) {
    process.stdout.write(`\n${c.yellow('No supported files found.')} Check the directory path.\n`);
    return;
  }

  process.stdout.write(`  ${c.green('analyzed')} ${stats.totalFiles} files (${stats.totalFunctions} functions)`);
  if (stats.parseErrors > 0) {
    process.stdout.write(` ${c.yellow(`[${stats.parseErrors} parse errors]`)}`);
  }
  process.stdout.write('\n');
  printUnparsed(insights.unparsedFiles);
  process.stdout.write(`  ${c.green('framework')} ${reportData.meta.framework}\n`);
  if (routes.length > 0) {
    const paths = new Set(routes.map(r => r.path)).size;
    process.stdout.write(`  ${c.green('routes')} ${plural(paths, 'path')} in ${plural(routes.length, 'file')}\n`);
  }
  process.stdout.write(`  ${c.green('graph')} ${graph.nodes.length} nodes, ${graph.edges.length} edges\n`);

  const outputPath = resolve(opts.output);
  await mkdir(dirname(outputPath), { recursive: true });
  if (opts.format === 'json') {
    await writeJSON(reportData, outputPath);
  } else {
    await writeFile(outputPath, await generateHTML(reportData), 'utf-8');
  }

  process.stdout.write(`\n${c.bold('Summary:')}\n`);
  process.stdout.write(`  Files:        ${stats.totalFiles}\n`);
  process.stdout.write(`  Functions:    ${stats.totalFunctions}\n`);
  process.stdout.write(`  Dependencies: ${graph.edges.length}\n`);
  process.stdout.write(`  Circular:     ${insights.circular.length}\n`);
  process.stdout.write(`  Orphans:      ${insights.orphans.length}\n`);
  process.stdout.write(`  Dead exports: ${insights.deadExports.length}\n`);
  process.stdout.write(`  Test-only:    ${plural(insights.testOnlyFiles.length, 'file')}, ${plural(insights.testOnlyExports.length, 'export')}\n`);
  if (insights.unresolvedImports.length) {
    process.stdout.write(`  ${c.red('Broken imports:')} ${insights.unresolvedImports.length}\n`);
  }
  process.stdout.write(`\n  ${c.cyan('report')} ${outputPath}\n\n`);

  if (opts.open && opts.format === 'html') {
    openInBrowser(outputPath);
  }
}
