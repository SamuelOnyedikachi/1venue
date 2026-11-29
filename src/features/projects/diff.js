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

module.exports = { linesOf, diffLines };
