import { findCircularDependencies } from './circular-deps.js';
import { createEntryContext, findDeadExports, findOrphanFiles } from './dead-code.js';
import { findComplexityIssues } from './complexity.js';
import { analyzeCoupling } from './coupling.js';
import { analyzeOrganization } from './organization.js';
import { findDuplicates } from './duplication.js';

export function runInsights(graph, analyzedFiles, routes = [], framework = 'generic', project = null, { tokenTable, minTokens } = {}) {
  const entries = createEntryContext(project);
  const circular = findCircularDependencies(graph);
  const { deadExports, testOnlyExports, localOnlyExports } = findDeadExports(graph, analyzedFiles, entries);
  const { orphans, testOnlyFiles } = findOrphanFiles(graph, analyzedFiles, routes, entries);
  const complexFiles = findComplexityIssues(analyzedFiles);
  const couplingIssues = analyzeCoupling(graph);
  const organization = framework === 'sveltekit'
    ? analyzeOrganization(analyzedFiles, routes, framework)
    : null;

  const unparsedFiles = analyzedFiles
    .filter(f => f.error)
    .map(f => ({ file: f.path, ...f.error }));

  const unresolvedImports = graph.edges
    .filter(e => e.unresolved)
    .map(e => ({ file: e.source, source: e.importSource, line: e.line }));

  return {
    unparsedFiles,
    unresolvedImports,
    duplicates: findDuplicates(analyzedFiles, tokenTable, { minTokens }),
    circular,
    deadExports,
    testOnlyExports,
    localOnlyExports,
    orphans,
    testOnlyFiles,
    complexFiles: complexFiles.complexFiles,
    couplingIssues: couplingIssues.highCoupling,
    organization,
    _detail: {
      complexity: complexFiles,
      coupling: couplingIssues,
    },
  };
}

export function summarizeInsights(insights) {
  const issues = [];

  if (insights.circular.length) {
    const errors = insights.circular.filter(c => c.severity === 'error').length;
    const warnings = insights.circular.length - errors;
    issues.push(`${insights.circular.length} circular dependencies (${errors} critical)`);
  }

  if (insights.deadExports.length) {
    issues.push(`${insights.deadExports.length} unused exports`);
  }

  if (insights.orphans.length) {
    issues.push(`${insights.orphans.length} orphan files`);
  }

  if (insights.complexFiles.length) {
    issues.push(`${insights.complexFiles.length} complex files`);
  }

  if (insights.couplingIssues.length) {
    issues.push(`${insights.couplingIssues.length} high-coupling files`);
  }

  if (insights.organization && insights.organization.summary.misplaced > 0) {
    issues.push(`${insights.organization.summary.misplaced} misplaced files`);
  }

  return issues;
}
