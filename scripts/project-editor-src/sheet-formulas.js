import { parseA1Range, colName } from './sheet-book.js';

export const FORMULAS = [
  { name: 'SUM', hint: 'Adds numbers in a range', insert: 'SUM(' },
  { name: 'AVERAGE', hint: 'Average of numbers in a range', insert: 'AVERAGE(' },
  { name: 'COUNT', hint: 'Counts numeric cells', insert: 'COUNT(' },
  { name: 'COUNTA', hint: 'Counts non-empty cells', insert: 'COUNTA(' },
  { name: 'MIN', hint: 'Smallest number in a range', insert: 'MIN(' },
  { name: 'MAX', hint: 'Largest number in a range', insert: 'MAX(' },
  { name: 'IF', hint: 'IF(test, value_if_true, value_if_false)', insert: 'IF(' },
  { name: 'IFERROR', hint: 'IFERROR(value, value_if_error)', insert: 'IFERROR(' },
  { name: 'ROUND', hint: 'ROUND(number, digits)', insert: 'ROUND(' },
  { name: 'SUMIF', hint: 'SUMIF(range, criteria, [sum_range])', insert: 'SUMIF(' },
  { name: 'COUNTIF', hint: 'COUNTIF(range, criteria)', insert: 'COUNTIF(' },
  { name: 'AVERAGEIF', hint: 'AVERAGEIF(range, criteria, [avg_range])', insert: 'AVERAGEIF(' },
  { name: 'VLOOKUP', hint: 'VLOOKUP(value, table, col_index, [approx])', insert: 'VLOOKUP(' },
  { name: 'XLOOKUP', hint: 'XLOOKUP(value, lookup_range, return_range)', insert: 'XLOOKUP(' },
  { name: 'INDEX', hint: 'INDEX(range, row, [column])', insert: 'INDEX(' },
  { name: 'MATCH', hint: 'MATCH(value, range, [type])', insert: 'MATCH(' },
  { name: 'CONCAT', hint: 'Joins text values', insert: 'CONCAT(' },
  { name: 'TEXT', hint: 'TEXT(value, format)', insert: 'TEXT(' },
  { name: 'LEFT', hint: 'LEFT(text, count)', insert: 'LEFT(' },
  { name: 'RIGHT', hint: 'RIGHT(text, count)', insert: 'RIGHT(' },
  { name: 'MID', hint: 'MID(text, start, count)', insert: 'MID(' },
  { name: 'LEN', hint: 'Length of text', insert: 'LEN(' },
  { name: 'TRIM', hint: 'Removes extra spaces', insert: 'TRIM(' },
  { name: 'UPPER', hint: 'Uppercase text', insert: 'UPPER(' },
  { name: 'LOWER', hint: 'Lowercase text', insert: 'LOWER(' },
  { name: 'TODAY', hint: 'Current date', insert: 'TODAY()' },
  { name: 'NOW', hint: 'Current date and time', insert: 'NOW()' },
  { name: 'DATEDIF', hint: 'DATEDIF(start, end, unit)', insert: 'DATEDIF(' },
  { name: 'PMT', hint: 'PMT(rate, periods, present)', insert: 'PMT(' },
];

function splitArgs(inner) {
  const args = [];
  let cur = '', depth = 0, q = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (q) {
      cur += ch;
      if (ch === q && inner[i - 1] !== '\\') q = null;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '(') { depth += 1; cur += ch; continue; }
    if (ch === ')') { depth -= 1; cur += ch; continue; }
    if (ch === ',' && depth === 0) { args.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim() || args.length) args.push(cur.trim());
  return args;
}

function rewriteNamed(expr, name, fn) {
  const re = new RegExp('\\b' + name + '\\s*\\(', 'gi');
  let out = '', i = 0, m;
  while ((m = re.exec(expr))) {
    const start = m.index;
    let depth = 1, j = re.lastIndex, q = null;
    for (; j < expr.length; j++) {
      const ch = expr[j];
      if (q) { if (ch === q && expr[j - 1] !== '\\') q = null; continue; }
      if (ch === '"' || ch === "'") { q = ch; continue; }
      if (ch === '(') depth += 1;
      else if (ch === ')') { depth -= 1; if (!depth) { j += 1; break; } }
    }
    const inner = expr.slice(re.lastIndex, j - 1);
    const next = fn(splitArgs(inner), inner);
    out += expr.slice(i, start) + (next == null ? expr.slice(start, j) : next);
    i = j;
    re.lastIndex = j;
  }
  return out + expr.slice(i);
}

export function rewriteFormulas(expression) {
  if (!expression || expression[0] !== '=') return expression;
  let e = expression;
  const rangeFn = (impl) => (args) => {
    if (args.length < 1) return null;
    const r = parseA1Range(args[0]);
    if (!r) return null;
    const rest = args.slice(1);
    return `${impl}(${r.x1},${r.y1},${r.x2},${r.y2}${rest.length ? ',' + rest.join(',') : ''})`;
  };
  e = rewriteNamed(e, 'SUMIF', (args) => {
    if (args.length < 2) return null;
    const a = parseA1Range(args[0]);
    if (!a) return null;
    const b = args[2] ? parseA1Range(args[2]) : a;
    if (!b) return null;
    return `SUMIF_IMPL(${a.x1},${a.y1},${a.x2},${a.y2},${args[1]},${b.x1},${b.y1},${b.x2},${b.y2})`;
  });
  e = rewriteNamed(e, 'COUNTIF', (args) => {
    if (args.length < 2) return null;
    const a = parseA1Range(args[0]);
    if (!a) return null;
    return `COUNTIF_IMPL(${a.x1},${a.y1},${a.x2},${a.y2},${args[1]})`;
  });
  e = rewriteNamed(e, 'AVERAGEIF', (args) => {
    if (args.length < 2) return null;
    const a = parseA1Range(args[0]);
    if (!a) return null;
    const b = args[2] ? parseA1Range(args[2]) : a;
    if (!b) return null;
    return `AVERAGEIF_IMPL(${a.x1},${a.y1},${a.x2},${a.y2},${args[1]},${b.x1},${b.y1},${b.x2},${b.y2})`;
  });
  e = rewriteNamed(e, 'VLOOKUP', (args) => {
    if (args.length < 3) return null;
    const r = parseA1Range(args[1]);
    if (!r) return null;
    return `VLOOKUP_IMPL(${args[0]},${r.x1},${r.y1},${r.x2},${r.y2},${args[2]}${args[3] != null ? ',' + args[3] : ',FALSE'})`;
  });
  e = rewriteNamed(e, 'XLOOKUP', (args) => {
    if (args.length < 3) return null;
    const a = parseA1Range(args[1]);
    const b = parseA1Range(args[2]);
    if (!a || !b) return null;
    const rest = args.slice(3);
    return `XLOOKUP_IMPL(${args[0]},${a.x1},${a.y1},${a.x2},${a.y2},${b.x1},${b.y1},${b.x2},${b.y2}${rest.length ? ',' + rest.join(',') : ''})`;
  });
  e = rewriteNamed(e, 'INDEX', rangeFn('INDEX_IMPL'));
  return e;
}

function cellVal(inst, x, y) {
  try {
    if (inst.getValueFromCoords) return inst.getValueFromCoords(x, y, true);
    const data = inst.getData ? inst.getData() : [];
    return data[y] && data[y][x] != null ? data[y][x] : '';
  } catch (_) { return ''; }
}

function asNum(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/[$,%\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function matchesCriteria(value, criteria) {
  const c = String(criteria || '').replace(/^["']|["']$/g, '');
  const m = c.match(/^(<=|>=|<>|=|<|>)(.*)$/);
  const op = m ? m[1] : '=';
  const rhs = m ? m[2] : c;
  const vn = asNum(value), rn = asNum(rhs);
  if (vn != null && rn != null) {
    if (op === '>') return vn > rn;
    if (op === '<') return vn < rn;
    if (op === '>=') return vn >= rn;
    if (op === '<=') return vn <= rn;
    if (op === '<>') return vn !== rn;
    return vn === rn;
  }
  const vs = String(value == null ? '' : value).toLowerCase();
  const rs = String(rhs).toLowerCase();
  if (op === '<>') return vs !== rs;
  return vs === rs;
}

function toDate(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    // Excel serial
    const d = new Date(Date.UTC(1899, 11, 30));
    d.setUTCDate(d.getUTCDate() + Math.floor(v));
    return d;
  }
  const s = String(v || '').trim();
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function installSheetFormulas(getInst) {
  const inst = () => (typeof getInst === 'function' ? getInst() : getInst);
  const root = typeof globalThis !== 'undefined' ? globalThis : {};

  root.CONCAT = function () {
    return Array.from(arguments).map((v) => (v == null ? '' : String(v))).join('');
  };

  root.DATEDIF = function (start, end, unit) {
    const a = toDate(start), b = toDate(end);
    if (!a || !b) return '#VALUE!';
    const u = String(unit || 'D').toUpperCase().replace(/["']/g, '');
    const years = b.getFullYear() - a.getFullYear();
    const months = years * 12 + (b.getMonth() - a.getMonth()) - (b.getDate() < a.getDate() ? 1 : 0);
    const days = Math.floor((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
    if (u === 'Y') return b.getMonth() > a.getMonth() || (b.getMonth() === a.getMonth() && b.getDate() >= a.getDate()) ? years : years - 1;
    if (u === 'M') return months;
    if (u === 'D') return days;
    if (u === 'YM') return ((b.getMonth() - a.getMonth() + 12) % 12) - (b.getDate() < a.getDate() ? 1 : 0);
    if (u === 'YD' || u === 'MD') {
      const aa = new Date(a); aa.setFullYear(b.getFullYear());
      if (u === 'MD') { aa.setMonth(b.getMonth()); }
      return Math.floor((b - aa) / 86400000);
    }
    return '#VALUE!';
  };

  root.SUMIF_IMPL = function (x1, y1, x2, y2, criteria, sx1, sy1, sx2, sy2) {
    let sum = 0;
    for (let y = y1, i = 0; y <= y2; y++, i++) {
      for (let x = x1, j = 0; x <= x2; x++, j++) {
        if (!matchesCriteria(cellVal(inst(), x, y), criteria)) continue;
        const n = asNum(cellVal(inst(), (sx1 ?? x1) + j, (sy1 ?? y1) + i));
        if (n != null) sum += n;
      }
    }
    return sum;
  };
  root.COUNTIF_IMPL = function (x1, y1, x2, y2, criteria) {
    let n = 0;
    for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) if (matchesCriteria(cellVal(inst(), x, y), criteria)) n += 1;
    return n;
  };
  root.AVERAGEIF_IMPL = function (x1, y1, x2, y2, criteria, sx1, sy1) {
    let sum = 0, n = 0;
    for (let y = y1, i = 0; y <= y2; y++, i++) {
      for (let x = x1, j = 0; x <= x2; x++, j++) {
        if (!matchesCriteria(cellVal(inst(), x, y), criteria)) continue;
        const v = asNum(cellVal(inst(), (sx1 ?? x1) + j, (sy1 ?? y1) + i));
        if (v != null) { sum += v; n += 1; }
      }
    }
    return n ? sum / n : 0;
  };
  root.VLOOKUP_IMPL = function (lookup, x1, y1, x2, y2, colIndex, approx) {
    const col = Math.max(1, Number(colIndex) || 1) - 1;
    const approxOn = !(approx === false || String(approx).toUpperCase() === 'FALSE' || approx === 0 || approx === '0');
    let last = '#N/A';
    for (let y = y1; y <= y2; y++) {
      const key = cellVal(inst(), x1, y);
      if (String(key) === String(lookup) || (asNum(key) != null && asNum(key) === asNum(lookup))) {
        return cellVal(inst(), x1 + col, y);
      }
      if (approxOn && asNum(key) != null && asNum(lookup) != null && asNum(key) <= asNum(lookup)) {
        last = cellVal(inst(), x1 + col, y);
      }
    }
    return last;
  };
  root.XLOOKUP_IMPL = function (lookup, ax1, ay1, ax2, ay2, bx1, by1, bx2, by2, ifMissing) {
    const lookupVals = [];
    for (let y = ay1; y <= ay2; y++) for (let x = ax1; x <= ax2; x++) lookupVals.push({ x, y, v: cellVal(inst(), x, y) });
    const ret = [];
    for (let y = by1; y <= by2; y++) for (let x = bx1; x <= bx2; x++) ret.push(cellVal(inst(), x, y));
    for (let i = 0; i < lookupVals.length; i++) {
      const key = lookupVals[i].v;
      if (String(key) === String(lookup) || (asNum(key) != null && asNum(key) === asNum(lookup))) {
        return ret[i] != null ? ret[i] : (ifMissing != null ? ifMissing : '#N/A');
      }
    }
    return ifMissing != null ? ifMissing : '#N/A';
  };
  root.INDEX_IMPL = function (x1, y1, x2, y2, row, col) {
    const r = Math.max(1, Number(row) || 1) - 1;
    const c = col == null || col === '' ? 0 : Math.max(1, Number(col) || 1) - 1;
    return cellVal(inst(), x1 + c, y1 + r);
  };
}

export function formulaPrefix(text, caret) {
  const src = String(text || '');
  const pos = caret == null ? src.length : caret;
  if (!src.startsWith('=')) return null;
  const before = src.slice(0, pos);
  const m = before.match(/(?:=|[\s+\-*/^<(,])([A-Za-z][A-Za-z0-9]*)$/);
  if (!m) return src === '=' || before === '=' ? '' : null;
  return m[1];
}

export function filterFormulas(prefix) {
  const p = String(prefix || '').toUpperCase();
  return FORMULAS.filter((f) => f.name.startsWith(p));
}

export function attachFormulaAutocomplete(field, { onInsert } = {}) {
  if (!field || field.dataset.fxAc === '1') return;
  field.dataset.fxAc = '1';
  const pop = document.createElement('div');
  pop.className = 'proj-fx-ac';
  pop.hidden = true;
  (field.closest('.proj-fx-input') || field.parentNode || document.body).append(pop);
  let items = [], idx = 0, open = false;

  const hide = () => { open = false; pop.hidden = true; pop.replaceChildren(); };
  const show = () => {
    const caret = field.selectionStart == null ? field.value.length : field.selectionStart;
    const prefix = formulaPrefix(field.value, caret);
    if (prefix == null) { hide(); return; }
    items = filterFormulas(prefix);
    if (!items.length) { hide(); return; }
    idx = 0;
    open = true;
    pop.hidden = false;
    paint();
  };
  const paint = () => {
    pop.replaceChildren();
    items.forEach((f, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'proj-fx-ac-item' + (i === idx ? ' on' : '');
      row.innerHTML = `<b>${f.name}</b><span>${f.hint}</span>`;
      row.onmousedown = (e) => { e.preventDefault(); choose(i); };
      pop.append(row);
    });
  };
  const choose = (i) => {
    const f = items[i];
    if (!f) return;
    const caret = field.selectionStart == null ? field.value.length : field.selectionStart;
    const prefix = formulaPrefix(field.value, caret) || '';
    const start = caret - prefix.length;
    const next = field.value.slice(0, start) + f.insert + field.value.slice(caret);
    const pos = start + f.insert.length;
    field.value = next;
    try { field.setSelectionRange(pos, pos); } catch (_) {}
    hide();
    if (onInsert) onInsert(next, pos);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };

  field.addEventListener('input', show);
  field.addEventListener('keyup', (e) => {
    if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
    show();
  });
  field.addEventListener('keydown', (e) => {
    if (!open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); idx = (idx + 1) % items.length; paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); idx = (idx - 1 + items.length) % items.length; paint(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); choose(idx); }
    else if (e.key === 'Escape') { e.preventDefault(); hide(); }
  }, true);
  field.addEventListener('blur', () => setTimeout(hide, 120));
  return { show, hide, pop };
}
