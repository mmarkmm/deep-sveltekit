import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { analyze, getVersion } from './index.js';
import { generateHTML } from './output/html.js';
import { writeJSON } from './output/json.js';
import { exec } from 'child_process';

const c = {
  bold: s => `\x1b[1m${s}\x1b[0m`,
  dim: s => `\x1b[2m${s}\x1b[0m`,
  green: s => `\x1b[32m${s}\x1b[0m`,
  cyan: s => `\x1b[36m${s}\x1b[0m`,
  yellow: s => `\x1b[33m${s}\x1b[0m`,
  red: s => `\x1b[31m${s}\x1b[0m`,
  reset: '\x1b[0m'
};

function parseArgs(args) {
  const opts = {
    directory: null,
    output: 'deep-sveltekit-report.html',
    format: 'html',
    framework: null,
    depth: undefined,
    open: true,
    version: false,
    help: false
  };

  let i = 0;
  while (i < args.length) {
    const arg = args[i];

    if (arg === '-h' || arg === '--help') { opts.help = true; i++; continue; }
    if (arg === '-v' || arg === '--version') { opts.version = true; i++; continue; }
    if (arg === '--no-open') { opts.open = false; i++; continue; }

    if ((arg === '-o' || arg === '--output') && args[i + 1]) {
      opts.output = args[++i]; i++; continue;
    }
    if ((arg === '-f' || arg === '--format') && args[i + 1]) {
      opts.format = args[++i]; i++; continue;
    }
    if (arg === '--framework' && args[i + 1]) {
      opts.framework = args[++i]; i++; continue;
    }
    if (arg === '--depth' && args[i + 1]) {
      opts.depth = parseInt(args[++i], 10); i++; continue;
    }

    if (!arg.startsWith('-')) {
      opts.directory = arg;
    }
    i++;
  }

  if (opts.format === 'json' && opts.output === 'deep-sveltekit-report.html') {
    opts.output = 'deep-sveltekit-report.json';
  }

  return opts;
}

function printHelp(version) {
  process.stdout.write(`
${c.bold(`deep-sveltekit v${version}`)} - Static analysis for SvelteKit

${c.bold('Usage:')}
  deep-sveltekit <directory> [options]

${c.bold('Options:')}
  -o, --output <file>     Output file path ${c.dim('(default: deep-sveltekit-report.html)')}
  -f, --format <type>     Output format: html, json ${c.dim('(default: html)')}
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

function openInBrowser(filePath) {
  const cmd = process.platform === 'darwin' ? 'open' :
    process.platform === 'win32' ? 'start' : 'xdg-open';

  exec(`${cmd} "${filePath}"`, () => {
    // ignore errors, not critical
  });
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
