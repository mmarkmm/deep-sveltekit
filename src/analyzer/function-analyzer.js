import { collect } from './collect.js';

export function extractFunctions(ast) {
  const { functions, classes } = collect(ast);
  return { functions, classes };
}
