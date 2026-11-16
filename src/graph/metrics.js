import { collect } from '../analyzer/collect.js';

export function calculateComplexity(ast) {
  if (!ast) return { total: 1, functions: [] };
  const { complexity, functionComplexity } = collect(ast);
  return { total: complexity, functions: functionComplexity };
}

function countLinesOfLogic(content) {
  if (!content) return 0;
  const lines = content.split('\n');
  let count = 0;
  let inBlockComment = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      continue;
    }

    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      continue;
    }

    if (trimmed.startsWith('//')) continue;
    count++;
  }
  return count;
}

// Simplified Halstead volume based on operator/operand counts
function estimateHalsteadVolume(content) {
  if (!content) return 1;

  const operators = content.match(/[+\-*/%=<>!&|^~?:;,.{}()\[\]]/g) || [];
  const operands = content.match(/\b\w+\b/g) || [];

  const n1 = new Set(operators).size || 1;
  const n2 = new Set(operands).size || 1;
  const N1 = operators.length || 1;
  const N2 = operands.length || 1;

  const N = N1 + N2;
  const n = n1 + n2;
  return N * Math.log2(n || 2);
}

// `collected` is the result of collect() when the caller already walked the file
export function calculateMetrics({ ast, content, collected }) {
  const loc = content ? content.split('\n').length : 0;
  const locLogic = countLinesOfLogic(content);

  const complexityData = collected
    ? { total: collected.complexity, functions: collected.functionComplexity }
    : calculateComplexity(ast);
  const halsteadVol = estimateHalsteadVolume(content);

  // Maintainability Index formula (normalized to 0-100)
  let mi = 171
    - 5.2 * Math.log(halsteadVol || 1)
    - 0.23 * complexityData.total
    - 16.2 * Math.log(loc || 1);

  mi = Math.max(0, Math.min(100, mi * (100 / 171)));

  return {
    complexity: complexityData.total,
    maintainability: Math.round(mi * 10) / 10,
    functionComplexity: complexityData.functions,
    linesOfCode: loc,
    linesOfLogic: locLogic,
  };
}
