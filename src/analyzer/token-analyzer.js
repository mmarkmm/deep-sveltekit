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
  // import lists look alike everywhere and carry no logic
  if (type.keyword) return [type.keyword, type.keyword !== 'import'];
  const text = typeof token.value === 'string' ? token.value : type.label;
  return [text, CODE_PUNCTUATION.has(text)];
}

export function createTokenSink(table) {
  let ids = new Uint32Array(256);
  let lines = new Uint32Array(256);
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
      }
      const [text, isCode] = normalize(token);
      ids[length] = table.idOf(text, isCode);
      lines[length] = token.loc?.start.line ?? 0;
      length++;
    },
    finish() {
      return { ids: ids.slice(0, length), lines: lines.slice(0, length) };
    },
  };
}
