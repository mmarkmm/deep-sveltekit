import { walk } from './walk.js';

const DECISION_NODES = new Set([
  'IfStatement', 'ConditionalExpression',
  'ForStatement', 'ForInStatement', 'ForOfStatement',
  'WhileStatement', 'DoWhileStatement',
  'CatchClause', 'LogicalExpression',
  // Svelte template branches
  'IfBlock', 'EachBlock',
]);

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

const KEYED_MEMBERS = new Set([
  'Property', 'MethodDefinition', 'PropertyDefinition', 'AccessorProperty',
  'TSPropertySignature', 'TSMethodSignature', 'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition', 'TSAbstractAccessorProperty',
]);

// parent type -> keys under which an Identifier names something instead of using it
const BINDING_KEYS = {
  VariableDeclarator: ['id'],
  FunctionDeclaration: ['id', 'params'],
  FunctionExpression: ['id', 'params'],
  ArrowFunctionExpression: ['params'],
  TSDeclareFunction: ['id', 'params'],
  ClassDeclaration: ['id'],
  ClassExpression: ['id'],
  CatchClause: ['param'],
  ArrayPattern: ['elements'],
  RestElement: ['argument'],
  AssignmentPattern: ['left'],
  AssignmentExpression: ['left'],
  ForInStatement: ['left'],
  ForOfStatement: ['left'],
  ImportSpecifier: ['imported', 'local'],
  ImportDefaultSpecifier: ['local'],
  ImportNamespaceSpecifier: ['local'],
  ExportSpecifier: ['local', 'exported'],
  ExportAllDeclaration: ['exported'],
  LabeledStatement: ['label'],
  BreakStatement: ['label'],
  ContinueStatement: ['label'],
  MetaProperty: ['meta', 'property'],
  TSInterfaceDeclaration: ['id'],
  TSTypeAliasDeclaration: ['id'],
  TSEnumDeclaration: ['id'],
  TSEnumMember: ['id'],
  TSModuleDeclaration: ['id'],
  TSTypeParameter: ['name'],
  TSQualifiedName: ['right'],
  TSIndexSignature: ['parameters'],
  TSImportEqualsDeclaration: ['id'],
  TSNamespaceExportDeclaration: ['id'],
  TSParameterProperty: ['parameter'],
  TSFunctionType: ['parameters', 'params'],
  TSConstructorType: ['parameters', 'params'],
  TSCallSignatureDeclaration: ['parameters', 'params'],
  TSConstructSignatureDeclaration: ['parameters', 'params'],
  TSMethodSignature: ['parameters', 'params'],
  TSDeclareMethod: ['params'],
  TSTypePredicate: ['parameterName'],
};

// Svelte directives that name a function in scope: use:action, transition:fade, animate:flip
const NAMED_DIRECTIVES = new Set(['UseDirective', 'TransitionDirective', 'AnimateDirective']);

function isReference(node, parent, key, grandparent) {
  if (!parent) return false;
  if (parent.type === 'MemberExpression' && key === 'property' && !parent.computed) return false;
  if (KEYED_MEMBERS.has(parent.type) && key === 'key' && !parent.computed) return false;
  if (parent.type === 'Property' && key === 'value' && grandparent?.type === 'ObjectPattern') return false;
  return !BINDING_KEYS[parent.type]?.includes(key);
}

function getParamNames(params = []) {
  return params.map(p => {
    if (p.type === 'TSParameterProperty') p = p.parameter;
    if (p.type === 'Identifier') return p.name;
    if (p.type === 'AssignmentPattern' && p.left?.name) return p.left.name;
    if (p.type === 'RestElement' && p.argument?.name) return '...' + p.argument.name;
    if (p.type === 'ObjectPattern') return '{...}';
    if (p.type === 'ArrayPattern') return '[...]';
    return '?';
  });
}

function makeLoc(node) {
  return {
    start: { line: node.loc?.start?.line || 0, col: node.loc?.start?.column || 0 },
    end: { line: node.loc?.end?.line || 0, col: node.loc?.end?.column || 0 }
  };
}

function methodKindToType(kind) {
  if (kind === 'get') return 'getter';
  if (kind === 'set') return 'setter';
  return 'method';
}

function getPropertyName(node) {
  if (node.computed) return '[computed]';
  if (node.key?.name) return node.key.name;
  if (node.key?.value !== undefined) return String(node.key.value);
  return '[unknown]';
}

function classInfo(node, name, startNode) {
  return {
    name,
    extends: node.superClass?.name || null,
    line: startNode.loc?.start?.line || 0,
    endLine: node.loc?.end?.line || 0,
    methods: node.body.body
      .filter(item => item.type === 'MethodDefinition')
      .map(item => ({
        name: getPropertyName(item),
        type: methodKindToType(item.kind),
        static: item.static || false,
        async: item.value?.async || false,
        line: item.loc?.start?.line || 0
      })),
  };
}

function resolveCallee(node) {
  if (node.type === 'Identifier') {
    return { name: node.name, type: 'direct' };
  }

  if (node.type === 'MemberExpression') {
    const parts = [];
    let current = node;
    let depth = 0;

    while (current.type === 'MemberExpression' && depth < 5) {
      if (current.property?.name) {
        parts.unshift(current.property.name);
      } else if (current.property?.value !== undefined) {
        parts.unshift(String(current.property.value));
      } else {
        parts.unshift('[computed]');
      }
      current = current.object;
      depth++;
    }

    if (current.type === 'Identifier') {
      parts.unshift(current.name);
    } else if (current.type === 'ThisExpression') {
      parts.unshift('this');
    } else if (current.type === 'CallExpression') {
      // chained call like foo().bar()
      const inner = resolveCallee(current.callee);
      parts.unshift((inner?.name ?? '[expression]') + '()');
      return { name: parts.join('.'), type: 'chained' };
    }

    return { name: parts.join('.'), type: parts.length > 1 ? 'member' : 'direct' };
  }

  return null;
}

function findClassName(ancestors, fromIndex) {
  for (let i = fromIndex - 1; i >= 0; i--) {
    const n = ancestors[i];
    if ((n.type === 'ClassDeclaration' || n.type === 'ClassExpression') && n.id) return n.id.name;
  }
  return null;
}

// ancestors runs from the root down to the call's parent
function findEnclosingFunction(ancestors) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const node = ancestors[i];
    if (node.type === 'FunctionDeclaration' && node.id) {
      return node.id.name;
    }
    if (node.type === 'MethodDefinition' || (node.type === 'Property' && ancestors[i - 1]?.type !== 'ObjectPattern')) {
      const className = findClassName(ancestors, i);
      const methodName = node.key?.name || node.key?.value || '[computed]';
      return className ? `${className}.${methodName}` : methodName;
    }
    if (
      (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') &&
      ancestors[i - 1]?.type === 'VariableDeclarator'
    ) {
      return ancestors[i - 1].id?.name || null;
    }
  }
  return null;
}

function getFunctionName(node, parent) {
  if (node.id?.name) return node.id.name;
  if (parent?.type === 'VariableDeclarator' && parent.id?.name) return parent.id.name;
  if (parent?.type === 'Property' && parent.key?.name) return parent.key.name;
  if (parent?.type === 'MethodDefinition' && parent.key?.name) return parent.key.name;
  return '<anonymous>';
}

function lineAt(node, lineStarts) {
  if (node.loc?.start?.line) return node.loc.start.line;
  if (!lineStarts || typeof node.start !== 'number') return 0;
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= node.start) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

function lineStartsOf(content) {
  const starts = [0];
  for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

// One walk over the script AST (and the Svelte template, if any) that gathers
// everything the per-file report needs.
export function collect(ast, { template = null, content = '' } = {}) {
  const classMethods = [];
  const declaredFunctions = [];
  const assignedFunctions = [];
  const classes = [];
  const calls = [];
  const callIndex = new Map();
  const references = new Set();
  const functionComplexity = [];
  const frames = [];
  let complexity = 1;

  const lineStarts = template ? lineStartsOf(content) : null;

  function enter(node, parent, key, ancestors) {
    const grandparent = ancestors[ancestors.length - 2];

    if (parent && FUNCTION_TYPES.has(parent.type) && key === 'body') {
      frames.push({ fn: parent, name: getFunctionName(parent, grandparent), complexity: 1 });
    }

    switch (node.type) {
      case 'Identifier':
        if (isReference(node, parent, key, grandparent)) references.add(node.name);
        break;
      case 'JSXIdentifier':
        if (/^[A-Z]/.test(node.name) && (parent?.type === 'JSXOpeningElement' || parent?.type === 'JSXMemberExpression')) {
          references.add(node.name);
        }
        break;
      case 'Component':
        if (typeof node.name === 'string') references.add(node.name.split('.')[0]);
        break;
      case 'ClassDeclaration':
        classes.push(classInfo(node, node.id?.name || '[anonymous]', node));
        for (const item of node.body.body) {
          if (item.type !== 'MethodDefinition') continue;
          classMethods.push({
            name: getPropertyName(item),
            type: methodKindToType(item.kind),
            class: node.id?.name || '[anonymous]',
            async: item.value?.async || false,
            generator: item.value?.generator || false,
            line: item.loc?.start?.line || 0,
            endLine: item.loc?.end?.line || 0,
            params: getParamNames(item.value?.params),
            loc: makeLoc(item)
          });
        }
        break;
      case 'FunctionDeclaration':
        declaredFunctions.push({
          name: node.id?.name || '[anonymous]',
          type: 'function',
          class: null,
          async: node.async || false,
          generator: node.generator || false,
          line: node.loc?.start?.line || 0,
          endLine: node.loc?.end?.line || 0,
          params: getParamNames(node.params),
          loc: makeLoc(node)
        });
        break;
      case 'VariableDeclarator': {
        const init = node.init;
        if (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression') {
          assignedFunctions.push({
            name: node.id?.name || '[anonymous]',
            type: init.type === 'ArrowFunctionExpression' ? 'arrow' : 'function',
            class: null,
            async: init.async || false,
            generator: init.generator || false,
            line: node.loc?.start?.line || 0,
            endLine: init.loc?.end?.line || init.body?.loc?.end?.line || 0,
            params: getParamNames(init.params),
            loc: makeLoc(node)
          });
        } else if (init?.type === 'ClassExpression') {
          classes.push(classInfo(init, node.id?.name || init.id?.name || '[anonymous]', node));
        }
        break;
      }
      case 'CallExpression': {
        const resolved = resolveCallee(node.callee);
        if (!resolved) break;
        const caller = findEnclosingFunction(ancestors);
        // one entry per caller and callee keeps big files from repeating the same call
        const key = `${caller}\0${resolved.name}`;
        const seen = callIndex.get(key);
        if (seen) {
          seen.count++;
          break;
        }
        const call = { caller, callee: resolved.name, line: lineAt(node, lineStarts), type: resolved.type, count: 1 };
        callIndex.set(key, call);
        calls.push(call);
        break;
      }
    }

    if (NAMED_DIRECTIVES.has(node.type) && typeof node.name === 'string') {
      references.add(node.name.split('.')[0]);
    }

    if (DECISION_NODES.has(node.type)) {
      complexity++;
      for (const frame of frames) frame.complexity++;
    } else if (node.type === 'SwitchCase' && node.test) {
      complexity++;
      for (const frame of frames) frame.complexity++;
    }
  }

  function leave(node, parent, key) {
    if (parent && FUNCTION_TYPES.has(parent.type) && key === 'body') {
      const frame = frames.pop();
      // single-expression arrows are callbacks, not worth listing
      if (parent.type !== 'ArrowFunctionExpression' || parent.body.type === 'BlockStatement') {
        functionComplexity.push({ name: frame.name, complexity: frame.complexity, line: parent.loc?.start?.line });
      }
    }
  }

  if (ast) walk(ast, enter, leave);
  if (template) walk(template, enter, leave);

  const seen = new Set();
  const functions = [...classMethods, ...declaredFunctions, ...assignedFunctions].filter(f => {
    const key = `${f.name}:${f.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return { functions, classes, calls, references, complexity, functionComplexity };
}
