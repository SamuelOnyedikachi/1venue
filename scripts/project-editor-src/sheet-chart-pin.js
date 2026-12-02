/** Convert between a chart's pixel position and a cell anchor + inset. */
export function anchorFromOffset(x, y, colEdges, rowEdges) {
  const col = edgeIndex(x, colEdges);
  const row = edgeIndex(y, rowEdges);
  return {
    col,
    row,
    dx: x - (colEdges[col] || 0),
    dy: y - (rowEdges[row] || 0),
  };
}

export function offsetFromAnchor(anchor, colEdges, rowEdges) {
  const col = clampIndex(anchor && anchor.col, colEdges);
  const row = clampIndex(anchor && anchor.row, rowEdges);
  return {
    x: (colEdges[col] || 0) + (Number(anchor && anchor.dx) || 0),
    y: (rowEdges[row] || 0) + (Number(anchor && anchor.dy) || 0),
  };
}

function edgeIndex(v, edges) {
  if (!edges || edges.length < 2) return 0;
  const n = edges.length - 1;
  if (v < edges[0]) return 0;
  for (let i = 0; i < n; i++) {
    if (v >= edges[i] && v < edges[i + 1]) return i;
  }
  return n - 1;
}

function clampIndex(i, edges) {
  const n = edges && edges.length ? Math.max(0, edges.length - 2) : 0;
  const v = Number(i);
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.min(n, Math.floor(v));
}
