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

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

function keyName(prop) {
  if (prop.type !== 'Property' || prop.computed) return null;
  return prop.key.type === 'Identifier' ? prop.key.name : typeof prop.key.value === 'string' ? prop.key.value : null;
}

// { a, b: c } -> ['a', 'b']; null when a rest element or computed key hides the names
function patternKeys(pattern) {
  const names = [];
  for (const prop of pattern.properties) {
    const name = keyName(prop);
    if (name === null) return null;
    names.push(name);
  }
  return names;
}

// Which properties of `name` does `scope` read? null if it is used any other way.
// `scope` may be a list of roots: a component's script and its template.
function memberNames(scope, name, seen = new Set([name])) {
  const names = new Set();
  let opaque = false;
  for (const root of [scope].flat()) walk(root, (node, parent, key, ancestors) => {
    if (opaque) return false;
    // Svelte gives <Dialog.Root> as the plain string 'Dialog.Root'
    if (node.type === 'Component' && node.name.startsWith(name + '.')) {
      names.add(node.name.slice(name.length + 1).split('.')[0]);
      return;
    }
    if (node.type !== 'Identifier' || node.name !== name) return;
    // the binding itself, inside a destructuring pattern
    if (parent?.type === 'ArrayPattern' || parent?.type === 'RestElement') return;
    if (parent?.type === 'ImportNamespaceSpecifier') return;
    if (parent?.type === 'Property' && key === 'value' && ancestors.at(-2)?.type === 'ObjectPattern') return;
    if (parent?.type === 'MemberExpression' && key === 'object') {
      if (!parent.computed) names.add(parent.property.name);
      else if (typeof parent.property.value === 'string') names.add(parent.property.value);
      else opaque = true;
      return;
    }
    if (parent?.type === 'VariableDeclarator' && key === 'id') return;
    if (parent?.type === 'VariableDeclarator' && key === 'init' && parent.id.type === 'ObjectPattern') {
      const keys = patternKeys(parent.id);
      if (keys) keys.forEach(k => names.add(k));
      else opaque = true;
      return;
    }
    if (FUNCTION_TYPES.has(parent?.type) && key === 'params') return;
    if (parent?.type === 'Property' && key === 'key' && !parent.computed) return;
    if (parent?.type === 'AssignmentExpression' && key === 'left') return;
    // `mod || {}` and `mod ?? {}` hand the module on, so follow the variable it lands in
    if (parent?.type === 'LogicalExpression' && key === 'left' && parent.operator !== '&&') {
      const holder = ancestors.at(-2);
      const id = holder?.type === 'VariableDeclarator' && holder.init === parent ? holder.id : null;
      let more = null;
      if (id?.type === 'ObjectPattern') more = patternKeys(id);
      else if (id?.type === 'Identifier' && !seen.has(id.name)) more = memberNames(scope, id.name, seen.add(id.name));
      if (more) more.forEach(k => names.add(k));
      else opaque = true;
      return;
    }
    // `if (!mod)`, `mod && …` and `mod ? … : …` only look at the binding, they do not pass it on
    if (TEST_POSITIONS[parent?.type]?.includes(key)) return;
    if (parent?.type === 'UnaryExpression' || parent?.type === 'BinaryExpression') return;
    opaque = true;
  });
  return opaque ? null : [...names];
}

const TEST_POSITIONS = {
  IfStatement: ['test'],
  ConditionalExpression: ['test'],
  LogicalExpression: ['left'],
  WhileStatement: ['test'],
};

function bindingNames(id, scope) {
  if (id?.type === 'ObjectPattern') return patternKeys(id);
  if (id?.type === 'Identifier') return memberNames(scope, id.name);
  return null;
}

function nearestScope(ancestors, fallback) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (FUNCTION_TYPES.has(ancestors[i].type)) return ancestors[i].body;
  }
  return fallback;
}

const PASS_THROUGH = new Set([
  'ParenthesizedExpression', 'LogicalExpression', 'TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression',
]);

function isPromiseAll(callee) {
  return callee.type === 'MemberExpression' && !callee.computed
    && callee.object.name === 'Promise' && ['all', 'allSettled'].includes(callee.property.name);
}

// The export names an import() call ends up using, [] for a bare side-effect
// load, or null when the module object escapes and we cannot tell.
function dynamicImportNames(node, ancestors, roots) {
  let current = node;
  let i = ancestors.length - 1;
  let awaited = false;
  let index = null;

  while (i >= 0) {
    const parent = ancestors[i];
    if (parent.type === 'AwaitExpression') {
      awaited = true;
    } else if (PASS_THROUGH.has(parent.type) || (parent.type === 'ConditionalExpression' && parent.test !== current)) {
      // the value flows through unchanged
    } else if (parent.type === 'ArrayExpression' && index === null && !awaited) {
      // const [a, b] = await Promise.all([import('./a'), import('./b')])
      const call = ancestors[i - 1];
      if (call?.type !== 'CallExpression' || call.arguments[0] !== parent || !isPromiseAll(call.callee)) return null;
      index = parent.elements.indexOf(current);
      current = call;
      i -= 2;
      continue;
    } else {
      break;
    }
    current = parent;
    i--;
  }

  const holder = ancestors[i];
  if (holder?.type === 'ExpressionStatement') return [];

  if (!awaited) {
    if (index !== null || holder?.type !== 'MemberExpression' || holder.object !== current) return null;
    if (holder.computed || holder.property.name !== 'then') return null;
    const call = ancestors[i - 1];
    const callback = call?.type === 'CallExpression' && call.callee === holder ? call.arguments[0] : null;
    if (!FUNCTION_TYPES.has(callback?.type)) return null;
    return callback.params[0] ? bindingNames(callback.params[0], callback.body) : [];
  }

  let target;
  if (holder?.type === 'VariableDeclarator' && holder.init === current) {
    target = holder.id;
  } else if (holder?.type === 'AssignmentExpression' && holder.right === current) {
    target = holder.left;
  } else if (holder?.type === 'MemberExpression' && holder.object === current && index === null) {
    if (!holder.computed) return [holder.property.name];
    return typeof holder.property.value === 'string' ? [holder.property.value] : null;
  } else {
    return null;
  }

  if (index !== null) {
    if (target.type !== 'ArrayPattern') return null;
    target = target.elements[index];
    if (!target) return [];
  }
  // `mod = await import(...)` into a variable declared elsewhere, as in test setup hooks
  if (holder.type === 'AssignmentExpression' && target.type === 'Identifier') return memberNames(roots, target.name);
  return bindingNames(target, nearestScope(ancestors.slice(0, i), roots));
}

function literalString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

function objectOption(node, name) {
  if (node?.type !== 'ObjectExpression') return undefined;
  const prop = node.properties.find(p => keyName(p) === name);
  if (!prop) return undefined;
  return prop.value.type === 'Literal' ? prop.value.value : null;
}

// Vite's import.meta.glob('./posts/*.md', { eager, import }). Vite only accepts literals here.
function globImport(node) {
  const callee = node.callee;
  if (callee?.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'glob') return null;
  if (callee.object.type !== 'MetaProperty' || callee.object.meta.name !== 'import') return null;

  const arg = node.arguments[0];
  const patterns = arg?.type === 'ArrayExpression' ? arg.elements.map(literalString) : [literalString(arg)];
  if (!patterns.length || patterns.some(p => p === null)) return null;

  const options = node.arguments[1];
  const name = objectOption(options, 'import');
  return {
    source: patterns.join(', '),
    glob: patterns,
    ...(objectOption(options, 'eager') !== true && { isDynamic: true }),
    specifiers: typeof name === 'string' ? [{ local: name, imported: name, type: name === 'default' ? 'default' : 'named' }] : [],
    ...(typeof name !== 'string' && { namesUnknown: true }),
    line: node.loc?.start?.line || 0,
  };
}

function walkForDynamicImports(ast, roots) {
  const dynamicImports = [];
  walk(ast, (node, parent, key, ancestors) => {
    if (node.type === 'CallExpression') {
      const glob = globImport(node);
      if (glob) dynamicImports.push(glob);
      return;
    }
    if (node.type !== 'ImportExpression' || typeof node.source?.value !== 'string') return;
    const names = dynamicImportNames(node, ancestors, roots);
    dynamicImports.push({
      source: node.source.value,
      isDynamic: true,
      specifiers: (names ?? []).map(name => ({ local: name, imported: name, type: name === 'default' ? 'default' : 'named' })),
      ...(names === null && { namesUnknown: true }),
      line: node.loc?.start?.line || 0
    });
  });
  return dynamicImports;
}

// `template` is the Svelte markup, where imported bindings may also be used
export function extractModuleInfo(ast, template = null) {
  const imports = [];
  const exports = [];

  if (!ast?.body) return { imports, exports };
  const roots = [ast, template].filter(Boolean);

  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      const typeOnly = node.importKind === 'type'
        || (node.specifiers.length > 0 && node.specifiers.every(s => s.importKind === 'type'));
      imports.push({
        source: node.source.value,
        ...(typeOnly && { typeOnly: true }),
        specifiers: node.specifiers.map(s => {
          const spec = { local: s.local.name, imported: getSpecifierImported(s), type: getSpecifierType(s) };
          // import * as ns: which ns.x does the file read?
          if (s.type === 'ImportNamespaceSpecifier') {
            const members = memberNames(roots, s.local.name);
            if (members) spec.members = members;
          }
          return spec;
        }),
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
        exportAll: node.exported ? (node.exported.name ?? node.exported.value) : true,
        specifiers: [],
        line: node.loc?.start?.line || 0
      });
    }
  }

  // dynamic import() expressions
  const dynamicImports = walkForDynamicImports(ast, roots);
  imports.push(...dynamicImports);

  // overload signatures and their implementation share one name
  const seen = new Set();
  const uniqueExports = exports.filter(e => {
    if (e.name === '*') return true;
    if (seen.has(e.name)) return false;
    seen.add(e.name);
    return true;
  });

  return { imports, exports: uniqueExports };
}
