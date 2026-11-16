// Turns parser tokens into a compact stream for clone detection. Names become
// one symbol, literals another, so renamed copies still match.

const CODE_PUNCTUATION = new Set(['=', '.', '?.', '=>', '&&', '||', '??']);

export class TokenTable {
  constructor() {
    this.ids = new Map();
    this.code = [];
  }

  idOf(text, isCode) {
    let id = this.ids.get(text);
    if (id === undefined) {
      id = this.ids.size;
      this.ids.set(text, id);
      this.code[id] = isCode;
    }
    return id;
  }
}

function normalize(token) {
  const { type } = token;
  switch (type.label) {
    case 'name':
    case 'privateId':
    case 'jsxName':
      return ['I', false];
    case 'string':
    case 'template':
    case 'jsxText':
      return ['S', false];
    case 'num':
    case 'bigint':
      return ['N', false];
    case 'regexp':
      return ['R', false];
  }
  if (type.keyword) return [type.keyword, true];
  const text = typeof token.value === 'string' ? token.value : type.label;
  return [text, CODE_PUNCTUATION.has(text)];
}

export function createTokenSink(table) {
  let ids = new Uint32Array(256);
  let lines = new Uint32Array(256);
  let starts = new Uint32Array(256);
  let length = 0;

  return {
    onToken(token) {
      if (token.type.label === 'eof') return;
      if (length === ids.length) {
        const grow = (arr) => {
          const next = new Uint32Array(arr.length * 2);
          next.set(arr);
          return next;
        };
        ids = grow(ids);
        lines = grow(lines);
        starts = grow(starts);
      }
      const [text, isCode] = normalize(token);
      ids[length] = table.idOf(text, isCode);
      lines[length] = token.loc?.start.line ?? 0;
      starts[length] = token.start;
      length++;
    },
    // `skip` holds sorted [start, end) offsets whose tokens are left out
    finish(skip = []) {
      if (!skip.length) return { ids: ids.slice(0, length), lines: lines.slice(0, length) };
      const keepIds = new Uint32Array(length);
      const keepLines = new Uint32Array(length);
      let kept = 0;
      let r = 0;
      for (let i = 0; i < length; i++) {
        while (r < skip.length && skip[r][1] <= starts[i]) r++;
        if (r < skip.length && starts[i] >= skip[r][0]) continue;
        keepIds[kept] = ids[i];
        keepLines[kept] = lines[i];
        kept++;
      }
      return { ids: keepIds.slice(0, kept), lines: keepLines.slice(0, kept) };
    },
  };
}

const IMPORT_LIKE = new Set(['ImportDeclaration', 'TSImportEqualsDeclaration', 'ExportAllDeclaration']);

// Import lists and re-exports look alike everywhere and carry no logic.
export function importRanges(ast) {
  const ranges = [];
  for (const node of ast?.body ?? []) {
    if (IMPORT_LIKE.has(node.type) || (node.type === 'ExportNamedDeclaration' && node.source)) {
      ranges.push([node.start, node.end]);
    }
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}
