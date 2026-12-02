/** Pure border planning for the sheet: which edge of which cell gets a spec (or is cleared). */
export const SIDES = ['top', 'bottom', 'left', 'right'];
const OPP = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const DX = { left: -1, right: 1, top: 0, bottom: 0 };
const DY = { top: -1, bottom: 1, left: 0, right: 0 };

export function widthPx(width) {
  return width === 'thick' ? 3 : width === 'medium' ? 2 : 1;
}

export function borderCss(color, width) {
  return `${widthPx(width)}px solid ${color}`;
}

function sideOn(mode, c, side, b) {
  if (mode === 'none') return true; // every edge is cleared
  if (mode === 'all') return true;
  if (mode === side) return true;
  if (mode === 'outer') {
    return (side === 'left' && c.x === b.x0) || (side === 'right' && c.x === b.x1)
      || (side === 'top' && c.y === b.y0) || (side === 'bottom' && c.y === b.y1);
  }
  if (mode === 'inner') {
    return (side === 'left' && c.x !== b.x0) || (side === 'right' && c.x !== b.x1)
      || (side === 'top' && c.y !== b.y0) || (side === 'bottom' && c.y !== b.y1);
  }
  return false;
}

/**
 * @param cells [{x,y}] selected cells
 * @returns Map<"x,y", {top?,bottom?,left?,right?}> where a value is a spec ({w,color,style}) or null (= clear).
 * The shared edge of the neighbouring cell is always written too, so the result is the same whichever
 * cell "owns" the line (and `none` also removes borders that a neighbour set on the shared edge).
 */
export function planBorders({ mode, cells, color = '#111827', width = 'thin', maxX = Infinity, maxY = Infinity }) {
  const out = new Map();
  if (!cells || !cells.length) return out;
  const xs = cells.map((c) => c.x), ys = cells.map((c) => c.y);
  const b = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const spec = mode === 'none' ? null : { w: widthPx(width), color, style: borderCss(color, width) };
  const put = (x, y, side) => {
    if (x < 0 || y < 0 || x > maxX || y > maxY) return;
    const k = x + ',' + y;
    const cur = out.get(k) || {};
    cur[side] = spec;
    out.set(k, cur);
  };
  for (const c of cells) {
    for (const side of SIDES) {
      if (!sideOn(mode, c, side, b)) continue;
      put(c.x, c.y, side);
      put(c.x + DX[side], c.y + DY[side], OPP[side]);
    }
  }
  return out;
}

/** Apply a plan to a { A1: {top,...} } store. `nameOf(x,y)` gives the A1 name. Returns the touched names. */
export function applyPlan(store, plan, nameOf) {
  const touched = [];
  for (const [k, sides] of plan) {
    const [x, y] = k.split(',').map(Number);
    const name = nameOf(x, y);
    const cur = Object.assign({}, store[name] || {});
    for (const side of SIDES) {
      if (!(side in sides)) continue;
      if (sides[side]) cur[side] = sides[side];
      else delete cur[side];
    }
    if (Object.keys(cur).length) store[name] = cur;
    else delete store[name];
    touched.push(name);
  }
  return touched;
}
