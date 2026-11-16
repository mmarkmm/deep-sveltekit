import { collect } from './collect.js';

export function extractCalls(ast) {
  return ast ? collect(ast).calls : [];
}

export function extractReferences(ast) {
  return ast ? collect(ast).references : new Set();
}
