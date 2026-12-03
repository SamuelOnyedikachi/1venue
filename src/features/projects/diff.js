/** Line-level diff, GitHub-style: green additions, red deletions, and +N/−N counts. */
function linesOf(text) {
  const s = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!s) return [''];
  return s.split('\n');
}

function lcsMatrix(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp;
}

function diffLines(before, after) {
  const a = linesOf(before), b = linesOf(after);
  // Cap huge docs so a compare stays responsive.
  const MAX = 8000;
  const aa = a.length > MAX ? a.slice(0, MAX) : a;
  const bb = b.length > MAX ? b.slice(0, MAX) : b;
  const dp = lcsMatrix(aa, bb);
  const hunks = [];
  let i = aa.length, j = bb.length;
  const raw = [];
  while (i > 0 && j > 0) {
    if (aa[i - 1] === bb[j - 1]) { raw.push({ type: 'equal', text: aa[i - 1] }); i--; j--; }
    else if (dp[i - 1][j] >= dp[i][j - 1]) { raw.push({ type: 'del', text: aa[i - 1] }); i--; }
    else { raw.push({ type: 'add', text: bb[j - 1] }); j--; }
  }
  while (i > 0) { raw.push({ type: 'del', text: aa[--i] }); }
  while (j > 0) { raw.push({ type: 'add', text: bb[--j] }); }
  raw.reverse();
  let additions = 0, deletions = 0;
  for (const row of raw) {
    if (row.type === 'add') additions++;
    else if (row.type === 'del') deletions++;
  }
  return { lines: raw, additions, deletions, truncated: a.length > MAX || b.length > MAX };
}

/** Split HTML into tag-leading pieces so a one-line document can still be patched. */
function htmlPieces(s) {
  const str = String(s || '');
  if (!str) return [''];
  if (str.includes('\n')) return linesOf(str);
  const parts = str.split(/(?=<)/).filter((p, i) => p !== '' || i > 0);
  return parts.length ? parts : [''];
}

function joinPieces(parts, split) {
  const arr = Array.isArray(parts) ? parts : [];
  if (split === htmlPieces) return arr.join('');
  return arr.join('\n');
}

function diffPieces(a, b) {
  const aa = Array.isArray(a) ? a : linesOf(a);
  const bb = Array.isArray(b) ? b : linesOf(b);
  const MAX = 8000;
  const aUse = aa.length > MAX ? aa.slice(0, MAX) : aa;
  const bUse = bb.length > MAX ? bb.slice(0, MAX) : bb;
  const dp = lcsMatrix(aUse, bUse);
  const raw = [];
  let i = aUse.length, j = bUse.length;
  while (i > 0 && j > 0) {
    if (aUse[i - 1] === bUse[j - 1]) { raw.push({ type: 'equal', text: aUse[i - 1] }); i--; j--; }
    else if (dp[i - 1][j] >= dp[i][j - 1]) { raw.push({ type: 'del', text: aUse[i - 1] }); i--; }
    else { raw.push({ type: 'add', text: bUse[j - 1] }); j--; }
  }
  while (i > 0) raw.push({ type: 'del', text: aUse[--i] });
  while (j > 0) raw.push({ type: 'add', text: bUse[--j] });
  raw.reverse();
  let additions = 0, deletions = 0;
  for (const row of raw) {
    if (row.type === 'add') additions++;
    else if (row.type === 'del') deletions++;
  }
  return { lines: raw, additions, deletions, truncated: aa.length > MAX || bb.length > MAX };
}

/** Map each index of `from` to the matching index of `base` via LCS, or -1. */
function mapIndices(fromArr, baseArr) {
  const dp = lcsMatrix(fromArr, baseArr);
  const map = new Array(fromArr.length).fill(-1);
  let i = fromArr.length, j = baseArr.length;
  while (i > 0 && j > 0) {
    if (fromArr[i - 1] === baseArr[j - 1]) { map[i - 1] = j - 1; i--; j--; }
    else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
    else j--;
  }
  return map;
}

/**
 * Apply the change from `fromText` → `toText` onto `baseText`.
 * When base === from this is just `to`. Used to keep a per-user working copy
 * that does not pick up someone else's edits to the shared document.
 */
function applyPatch(baseText, fromText, toText, split) {
  const cut = typeof split === 'function' ? split : linesOf;
  const baseS = String(baseText || '');
  const fromS = String(fromText || '');
  const toS = String(toText || '');
  if (fromS === toS) return baseS;
  if (baseS === fromS) return toS;
  if (baseS === toS) return baseS;
  const base = cut(baseS);
  const from = cut(fromS);
  const to = cut(toS);
  const d = diffPieces(from, to);
  const map = mapIndices(from, base);
  const insertsAt = Array.from({ length: from.length + 1 }, () => []);
  const deleted = new Set();
  let fi = 0;
  for (const row of d.lines) {
    if (row.type === 'equal') fi += 1;
    else if (row.type === 'del') { deleted.add(fi); fi += 1; }
    else if (row.type === 'add') insertsAt[fi].push(row.text);
  }
  const out = [];
  const used = new Set();
  let baseCursor = 0;
  const takeBaseUntil = (idx) => {
    while (baseCursor < idx) {
      if (!used.has(baseCursor)) {
        out.push(base[baseCursor]);
        used.add(baseCursor);
      }
      baseCursor += 1;
    }
  };
  for (let i = 0; i <= from.length; i++) {
    for (const add of insertsAt[i]) out.push(add);
    if (i === from.length) break;
    if (deleted.has(i)) {
      const bi = map[i];
      if (bi >= 0) {
        takeBaseUntil(bi);
        used.add(bi);
        if (baseCursor === bi) baseCursor += 1;
      }
      continue;
    }
    const bi = map[i];
    if (bi >= 0) {
      takeBaseUntil(bi);
      if (!used.has(bi)) {
        out.push(base[bi]);
        used.add(bi);
      }
      if (baseCursor === bi) baseCursor += 1;
    }
  }
  while (baseCursor < base.length) {
    if (!used.has(baseCursor)) out.push(base[baseCursor]);
    baseCursor += 1;
  }
  return joinPieces(out, cut);
}

module.exports = { linesOf, diffLines, diffPieces, htmlPieces, applyPatch, mapIndices };
