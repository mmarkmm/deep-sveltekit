import { isTestFile } from './dead-code.js';

// Winnowing over rolling hashes of token windows (the MOSS approach): every
// copy of at least `minTokens` tokens shares at least one fingerprint.
const WINNOW = 16;
const MIN_CODE_TOKENS = 6;
const BUCKET_LIMIT = 64;
const BASE = 0x01000193;

function scramble(id) {
  return Math.imul(id + 1, 0x9e3779b1) >>> 0;
}

function windowHashes(ids, k) {
  const count = ids.length - k + 1;
  const hashes = new Uint32Array(count);
  let power = 1;
  for (let i = 1; i < k; i++) power = Math.imul(power, BASE);

  let h = 0;
  for (let i = 0; i < k; i++) h = (Math.imul(h, BASE) + scramble(ids[i])) >>> 0;
  hashes[0] = h;
  for (let i = 1; i < count; i++) {
    h = (h - Math.imul(scramble(ids[i - 1]), power)) >>> 0;
    h = (Math.imul(h, BASE) + scramble(ids[i + k - 1])) >>> 0;
    hashes[i] = h;
  }
  return hashes;
}

// Picks the smallest hash in every run of WINNOW windows, skipping windows
// that are mostly data (long string tables, translation files).
function fingerprints(ids, table, k, visit) {
  if (ids.length < k) return;
  const hashes = windowHashes(ids, k);

  const codePrefix = new Uint32Array(ids.length + 1);
  for (let i = 0; i < ids.length; i++) codePrefix[i + 1] = codePrefix[i] + (table.code[ids[i]] ? 1 : 0);
  const usable = i => codePrefix[i + k] - codePrefix[i] >= MIN_CODE_TOKENS;

  const deque = [];
  let last = -1;
  for (let i = 0; i < hashes.length; i++) {
    if (usable(i)) {
      while (deque.length && hashes[deque[deque.length - 1]] >= hashes[i]) deque.pop();
      deque.push(i);
    }
    while (deque.length && deque[0] <= i - WINNOW) deque.shift();
    if (i >= WINNOW - 1 && deque.length && deque[0] !== last) {
      last = deque[0];
      visit(hashes[last], last);
    }
  }
}

function runKey(ids, start, length) {
  let h = 0x811c9dc5;
  for (let i = start; i < start + length; i++) h = Math.imul(h ^ ids[i], BASE) >>> 0;
  return `${length}:${h}`;
}

export function findDuplicates(analyzedFiles, table, { minTokens = 60 } = {}) {
  const empty = { groups: [], files: [], duplicatedLines: 0, percent: 0 };
  if (!table) return empty;

  const files = analyzedFiles.filter(f => f.tokens?.ids.length >= minTokens);
  const buckets = new Map();
  const crowded = new Set();

  files.forEach((file, fileIndex) => {
    fingerprints(file.tokens.ids, table, minTokens, (hash, pos) => {
      if (crowded.has(hash)) return;
      let bucket = buckets.get(hash);
      if (!bucket) buckets.set(hash, bucket = []);
      bucket.push(fileIndex, pos);
      // boilerplate that shows up everywhere says nothing useful
      if (bucket.length > BUCKET_LIMIT * 2) {
        buckets.delete(hash);
        crowded.add(hash);
      }
    });
  });

  // A group is one exact token sequence and every place it occurs, so three
  // copies of a block become one group of three.
  const groups = new Map();
  const covered = new Map();
  const place = (fileIndex, start, length) => ({ file: fileIndex, start, end: start + length });

  for (const bucket of buckets.values()) {
    if (bucket.length < 4) continue;
    for (let x = 0; x < bucket.length; x += 2) {
      for (let y = x + 2; y < bucket.length; y += 2) {
        const fa = bucket[x], pa = bucket[x + 1];
        const fb = bucket[y], pb = bucket[y + 1];
        const a = files[fa].tokens.ids;
        const b = files[fb].tokens.ids;

        const pairKey = `${fa}:${fb}:${pb - pa}`;
        const seen = covered.get(pairKey);
        if (seen?.some(([s, e]) => pa >= s && pa < e)) continue;

        let same = 0;
        while (same < minTokens && a[pa + same] === b[pb + same]) same++;
        if (same < minTokens) continue; // hash collision

        let back = 0;
        while (pa - back > 0 && pb - back > 0 && a[pa - back - 1] === b[pb - back - 1]) back++;
        let length = back + minTokens;
        while (pa - back + length < a.length && pb - back + length < b.length
          && a[pa - back + length] === b[pb - back + length]) length++;

        const sa = pa - back;
        const sb = pb - back;
        if (fa === fb && Math.abs(sb - sa) < length) continue; // a block matching itself, shifted

        (seen ?? covered.set(pairKey, []).get(pairKey)).push([sa, sa + length]);
        const key = runKey(a, sa, length);
        if (!groups.has(key)) groups.set(key, new Map());
        const members = groups.get(key);
        members.set(`${fa}:${sa}`, place(fa, sa, length));
        members.set(`${fb}:${sb}`, place(fb, sb, length));
      }
    }
  }

  // Biggest first; a smaller group whose every copy mostly overlaps one
  // already kept adds nothing. Repetitive code (rows of near-identical calls) would
  // otherwise show up once for every shift.
  const ordered = [...groups.values()]
    .map(group => [...group.values()].sort((p, q) => p.file - q.file || p.start - q.start))
    .sort((p, q) => (q[0].end - q[0].start) - (p[0].end - p[0].start));
  const kept = new Map();
  const mostlyKept = f => (kept.get(f.file) ?? []).some(k => Math.min(f.end, k.end) - Math.max(f.start, k.start) >= (f.end - f.start) / 2);

  const dupLines = new Map();
  const result = [];
  for (const group of ordered) {

    // the same sequence can repeat with a shift inside one file; keep copies apart
    const members = group.filter((f, i) => i === 0 || f.file !== group[i - 1].file || f.start >= group[i - 1].end);
    if (members.length < 2 || members.every(mostlyKept)) continue;
    for (const f of members) {
      if (!kept.has(f.file)) kept.set(f.file, []);
      kept.get(f.file).push(f);
    }

    const parts = members.map(f => {
      const { path, tokens } = files[f.file];
      const startLine = tokens.lines[f.start];
      const endLine = tokens.lines[f.end - 1];
      if (!dupLines.has(path)) dupLines.set(path, new Set());
      for (let line = startLine; line <= endLine; line++) dupLines.get(path).add(line);
      return { file: path, startLine, endLine };
    });
    parts.sort((p, q) => p.file.localeCompare(q.file) || p.startLine - q.startLine);
    result.push({
      tokens: members[0].end - members[0].start,
      lines: Math.max(...parts.map(p => p.endLine - p.startLine + 1)),
      fragments: parts,
      ...(parts.every(p => isTestFile(p.file)) && { test: true }),
    });
  }
  result.sort((p, q) => q.tokens * (q.fragments.length - 1) - p.tokens * (p.fragments.length - 1));

  const byPath = new Map(analyzedFiles.map(f => [f.path, f]));
  const perFile = [...dupLines].map(([file, lines]) => ({
    file,
    duplicatedLines: lines.size,
    percent: Math.round((lines.size / Math.max(byPath.get(file)?.lines || 1, 1)) * 1000) / 10,
  })).sort((p, q) => q.duplicatedLines - p.duplicatedLines);

  // the totals leave tests out, as the summary does
  const totalLines = analyzedFiles.filter(f => !isTestFile(f.path)).reduce((sum, f) => sum + (f.lines || 0), 0);
  const duplicatedLines = perFile.filter(f => !isTestFile(f.file)).reduce((sum, f) => sum + f.duplicatedLines, 0);
  return {
    groups: result,
    files: perFile,
    duplicatedLines,
    percent: totalLines ? Math.round((duplicatedLines / totalLines) * 1000) / 10 : 0,
  };
}
