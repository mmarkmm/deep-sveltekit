import { walk } from './walk.js';

function getSpecifierType(specifier) {
  switch (specifier.type) {
    case 'ImportDefaultSpecifier': return 'default';
    case 'ImportNamespaceSpecifier': return 'namespace';
    case 'ImportSpecifier': return 'named';
    default: return 'named';
  }
}

function getSpecifierImported(specifier) {
  if (specifier.type === 'ImportDefaultSpecifier') return 'default';
  if (specifier.type === 'ImportNamespaceSpecifier') return '*';
  return specifier.imported?.name || specifier.local?.name;
}

const TS_DECLARATION_TYPES = {
  TSTypeAliasDeclaration: 'type',
  TSInterfaceDeclaration: 'interface',
  TSEnumDeclaration: 'enum',
  TSModuleDeclaration: 'namespace',
  TSDeclareFunction: 'function',
};

function detectDeclarationType(declaration) {
  if (!declaration) return 'const';

  switch (declaration.type) {
    case 'FunctionDeclaration': return 'function';
    case 'ClassDeclaration': return 'class';
    case 'VariableDeclaration': {
      // peek at the init to classify arrow functions, etc
      const decl = declaration.declarations?.[0];
      if (!decl?.init) return 'const';
      const init = decl.init;
      if (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression') return 'function';
      if (init.type === 'ClassExpression') return 'class';
      if (init.type === 'NewExpression') return 'const';
      return 'const';
    }
    default: return 'const';
  }
}

function extractPatternNames(pattern) {
  if (!pattern) return [];
  if (pattern.type === 'Identifier') return [pattern.name];
  if (pattern.type === 'ObjectPattern') {
    return pattern.properties.flatMap(p => {
      if (p.type === 'RestElement') return extractPatternNames(p.argument);
      return extractPatternNames(p.value);
    });
  }
  if (pattern.type === 'ArrayPattern') {
    return pattern.elements.filter(Boolean).flatMap(e => extractPatternNames(e));
  }
  if (pattern.type === 'AssignmentPattern') return extractPatternNames(pattern.left);
  if (pattern.type === 'RestElement') return extractPatternNames(pattern.argument);
  return [];
}

function extractExportNames(declaration) {
  if (!declaration) return [];

  if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
    return declaration.id ? [{ name: declaration.id.name, type: detectDeclarationType(declaration) }] : [];
  }

  if (TS_DECLARATION_TYPES[declaration.type]) {
    const name = declaration.id?.name ?? declaration.id?.value;
    return name ? [{ name, type: TS_DECLARATION_TYPES[declaration.type] }] : [];
  }

  if (declaration.type === 'VariableDeclaration') {
    const type = detectDeclarationType(declaration);
    return declaration.declarations.flatMap(d => {
      const names = extractPatternNames(d.id);
      return names.map(name => ({ name, type }));
    });
  }

  return [];
}

function walkForDynamicImports(ast) {
  const dynamicImports = [];
  walk(ast, node => {
    if (node.type === 'ImportExpression' && typeof node.source?.value === 'string') {
      dynamicImports.push({
        source: node.source.value,
        isDynamic: true,
        specifiers: [],
        line: node.loc?.start?.line || 0
      });
    }
  });
  return dynamicImports;
}

export function extractModuleInfo(ast) {
  const imports = [];
  const exports = [];

  if (!ast?.body) return { imports, exports };

  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      const typeOnly = node.importKind === 'type'
        || (node.specifiers.length > 0 && node.specifiers.every(s => s.importKind === 'type'));
      imports.push({
        source: node.source.value,
        ...(typeOnly && { typeOnly: true }),
        specifiers: node.specifiers.map(s => ({
          local: s.local.name,
          imported: getSpecifierImported(s),
          type: getSpecifierType(s)
        })),
        line: node.loc?.start?.line || 0
      });
    }

    if (node.type === 'ExportNamedDeclaration' && node.declaration) {
      const names = extractExportNames(node.declaration);
      for (const { name, type } of names) {
        exports.push({
          name,
          type,
          line: node.loc?.start?.line || 0
        });
      }
    }

    if (node.type === 'ExportNamedDeclaration' && !node.declaration && node.specifiers?.length) {
      for (const spec of node.specifiers) {
        exports.push({
          name: spec.exported?.name ?? spec.exported?.value ?? spec.local?.name,
          type: node.source ? 'reexport' : node.exportKind === 'type' || spec.exportKind === 'type' ? 'type' : 'const',
          line: node.loc?.start?.line || 0,
          ...(node.source && { source: node.source.value })
        });
      }

      if (node.source) {
        imports.push({
          source: node.source.value,
          isReExport: true,
          ...(node.exportKind === 'type' && { typeOnly: true }),
          specifiers: node.specifiers.map(s => ({
            local: s.local.name,
            imported: s.local.name,
            type: s.type === 'ExportDefaultSpecifier' ? 'default' : 'named'
          })),
          line: node.loc?.start?.line || 0
        });
      }
    }

    if (node.type === 'ExportDefaultDeclaration') {
      let type = 'default';
      if (node.declaration) {
        if (node.declaration.type === 'FunctionDeclaration') type = 'function';
        else if (node.declaration.type === 'ClassDeclaration') type = 'class';
        else if (node.declaration.type === 'ArrowFunctionExpression') type = 'function';
      }
      exports.push({
        name: node.declaration?.id?.name || 'default',
        type,
        line: node.loc?.start?.line || 0
      });
    }

    if (node.type === 'ExportAllDeclaration') {
      exports.push({
        name: node.exported?.name || '*',
        type: 'reexport-all',
        line: node.loc?.start?.line || 0,
        source: node.source.value
      });

      imports.push({
        source: node.source.value,
        isReExport: true,
        specifiers: [],
        line: node.loc?.start?.line || 0
      });
    }
  }

  // dynamic import() expressions
  const dynamicImports = walkForDynamicImports(ast);
  imports.push(...dynamicImports);

  // overload signatures and their implementation share one name
  const seen = new Set();
  const uniqueExports = exports.filter(e => {
    if (seen.has(e.name)) return false;
    seen.add(e.name);
    return true;
  });

  return { imports, exports: uniqueExports };
}
