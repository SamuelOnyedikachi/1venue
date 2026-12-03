import shapesCore from '../../src/features/projects/shapes.js';
const normalizeSheetShape = (s) => shapesCore.normalizeSheetShape(s);
import { MIN_ROWS, MAX_ROWS, MAX_COLS, capGrid, sheetToJson } from './sheet-csv.js';

export function newSheetId() {
  return 's' + Math.random().toString(36).slice(2, 10);
}

export function newChartId() {
  return 'c' + Math.random().toString(36).slice(2, 10);
}

function extras(raw = {}) {
  const out = {};
  for (const k of ['styles', 'merge', 'formats', 'wrap', 'borders', 'colWidths', 'rowHeights']) {
    if (raw[k] && typeof raw[k] === 'object' && Object.keys(raw[k]).length) out[k] = raw[k];
  }
  return out;
}

export function normalizeSheet(raw = {}, fallbackName = 'Sheet1') {
  const base = sheetToJson(raw);
  const rows = Math.max(MIN_ROWS, Math.min(MAX_ROWS, Number(raw.rows) || base.rows || MIN_ROWS));
  const cols = Math.max(1, Math.min(MAX_COLS, Number(raw.cols) || base.cols || 1));
  const data = capGrid(base.data, { maxRows: rows, maxCols: cols });
  while (data.length < rows) data.push(Array(cols).fill(''));
  for (const row of data) while (row.length < cols) row.push('');
  const charts = Array.isArray(raw.charts) ? raw.charts.map(normalizeChart).filter(Boolean) : [];
  const shapes = Array.isArray(raw.shapes) ? raw.shapes.map(normalizeSheetShape).filter(Boolean).slice(0, 200) : [];
  return {
    id: String(raw.id || newSheetId()),
    name: String(raw.name || fallbackName).trim().slice(0, 31) || fallbackName,
    rows,
    cols,
    data,
    ...extras(raw),
    charts,
    ...(shapes.length ? { shapes } : {}),
  };
}

export function normalizeChart(c) {
  if (!c || typeof c !== 'object') return null;
  const type = ['bar', 'column', 'line', 'pie', 'doughnut', 'area'].includes(c.type) ? c.type : 'column';
  const pin = c.pin === 'float' ? 'float' : 'cell';
  const anchorCol = c.anchorCol != null ? Number(c.anchorCol) : (c.anchor && c.anchor.col != null ? Number(c.anchor.col) : null);
  const anchorRow = c.anchorRow != null ? Number(c.anchorRow) : (c.anchor && c.anchor.row != null ? Number(c.anchor.row) : null);
  return {
    id: String(c.id || newChartId()),
    type,
    range: String(c.range || 'A1:B5').toUpperCase(),
    x: Math.max(0, Number(c.x) || 48),
    y: Math.max(0, Number(c.y) || 48),
    w: Math.max(180, Number(c.w) || 360),
    h: Math.max(140, Number(c.h) || 240),
    title: String(c.title || '').slice(0, 120),
    legend: c.legend !== false,
    theme: String(c.theme || 'default'),
    switchRowsCols: !!c.switchRowsCols,
    pin,
    anchorCol: Number.isFinite(anchorCol) ? Math.max(0, Math.floor(anchorCol)) : null,
    anchorRow: Number.isFinite(anchorRow) ? Math.max(0, Math.floor(anchorRow)) : null,
    anchorDx: Number.isFinite(Number(c.anchorDx != null ? c.anchorDx : c.anchor && c.anchor.dx)) ? Number(c.anchorDx != null ? c.anchorDx : c.anchor.dx) : 0,
    anchorDy: Number.isFinite(Number(c.anchorDy != null ? c.anchorDy : c.anchor && c.anchor.dy)) ? Number(c.anchorDy != null ? c.anchorDy : c.anchor.dy) : 0,
  };
}

export function asWorkbook(input) {
  let data = input;
  if (typeof input === 'string') {
    try { data = JSON.parse(input); } catch { data = {}; }
  }
  if (!data || typeof data !== 'object') data = {};
  if (Array.isArray(data.sheets) && data.sheets.length) {
    const sheets = data.sheets.map((s, i) => normalizeSheet(s, 'Sheet' + (i + 1)));
    let active = 0;
    if (data.active != null) {
      const byId = sheets.findIndex((s) => s.id === data.active);
      if (byId >= 0) active = byId;
      else if (Number.isFinite(Number(data.active))) active = Math.max(0, Math.min(sheets.length - 1, Number(data.active)));
    }
    return packWorkbook(sheets, active);
  }
  return packWorkbook([normalizeSheet(data, 'Sheet1')], 0);
}

export function packWorkbook(sheets, active = 0) {
  const list = (sheets && sheets.length ? sheets : [normalizeSheet({}, 'Sheet1')]).map((s, i) => normalizeSheet(s, 'Sheet' + (i + 1)));
  const idx = Math.max(0, Math.min(list.length - 1, Number(active) || 0));
  const cur = list[idx];
  return {
    sheets: list,
    active: idx,
    activeId: cur.id,
    // Flattened active sheet so older readers still see a single grid.
    id: cur.id,
    name: cur.name,
    rows: cur.rows,
    cols: cur.cols,
    data: cur.data,
    styles: cur.styles,
    merge: cur.merge,
    formats: cur.formats,
    wrap: cur.wrap,
    borders: cur.borders,
    colWidths: cur.colWidths,
    rowHeights: cur.rowHeights,
    charts: cur.charts,
    shapes: cur.shapes,
  };
}

export function workbookToJson(wb) {
  const book = asWorkbook(wb);
  return JSON.stringify({
    sheets: book.sheets,
    active: book.active,
    rows: book.rows,
    cols: book.cols,
    data: book.data,
    styles: book.styles,
    merge: book.merge,
    formats: book.formats,
    wrap: book.wrap,
    borders: book.borders,
    colWidths: book.colWidths,
    rowHeights: book.rowHeights,
    charts: book.charts,
    shapes: book.shapes,
  });
}

export function uniqueSheetName(sheets, base) {
  const taken = new Set((sheets || []).map((s) => String(s.name || '').toLowerCase()));
  let name = String(base || 'Sheet').slice(0, 31) || 'Sheet';
  if (!taken.has(name.toLowerCase())) return name;
  let n = 2;
  while (taken.has(`${name} (${n})`.toLowerCase())) n += 1;
  return `${name} (${n})`.slice(0, 31);
}

export function colName(x, y) {
  let n = Number(x) + 1, s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return y == null ? s : s + (Number(y) + 1);
}

export function parseA1Range(text) {
  const m = String(text || '').trim().toUpperCase().match(/^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/);
  if (!m) return null;
  const col = (letters) => {
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  };
  const x1 = col(m[1]), y1 = Number(m[2]) - 1;
  const x2 = m[3] ? col(m[3]) : x1;
  const y2 = m[4] ? Number(m[4]) - 1 : y1;
  return {
    x1: Math.min(x1, x2),
    y1: Math.min(y1, y2),
    x2: Math.max(x1, x2),
    y2: Math.max(y1, y2),
  };
}

export function gridRange(sheet, range, cap) {
  const r = typeof range === 'string' ? parseA1Range(range) : range;
  if (!r) return { headers: [], rows: [], x1: 0, y1: 0, x2: 0, y2: 0, capped: false };
  const data = (sheet && sheet.data) || [];
  let x2 = r.x2, y2 = r.y2, capped = false;
  if (cap) {
    if (x2 - r.x1 + 1 > cap.cols) { x2 = r.x1 + cap.cols - 1; capped = true; }
    if (y2 - r.y1 + 1 > cap.rows) { y2 = r.y1 + cap.rows - 1; capped = true; }
  }
  const rows = [];
  for (let y = r.y1; y <= y2; y++) {
    const row = [];
    for (let x = r.x1; x <= x2; x++) row.push(data[y] && data[y][x] != null ? data[y][x] : '');
    rows.push(row);
  }
  return { ...r, x2, y2, rows, capped };
}

/** Read a workbook out of a Y.Doc (new book maps, or legacy cells/meta). */
export function readWorkbookFromY(ydoc) {
  if (!ydoc) return asWorkbook({});
  const book = ydoc.getMap('book');
  const orderRaw = book && book.get('order');
  let order = [];
  try { order = JSON.parse(orderRaw || '[]'); } catch { order = []; }
  if (Array.isArray(order) && order.length) {
    const names = (() => { try { return JSON.parse(book.get('names') || '{}'); } catch { return {}; } })();
    const meta = (() => { try { return JSON.parse(book.get('meta') || '{}'); } catch { return {}; } })();
    const sheets = order.map((id, i) => {
      const cells = ydoc.getMap('cells:' + id);
      const info = meta[id] || {};
      const rows = Math.max(MIN_ROWS, Number(info.rows) || MIN_ROWS);
      const cols = Math.max(1, Number(info.cols) || 8);
      const data = [];
      for (let r = 0; r < rows; r++) {
        const row = [];
        for (let c = 0; c < cols; c++) row.push(cells.get(r + ',' + c) || '');
        data.push(row);
      }
      return normalizeSheet({ ...info, id, name: names[id] || ('Sheet' + (i + 1)), data, rows, cols }, names[id] || ('Sheet' + (i + 1)));
    });
    const activeId = book.get('active');
    const active = Math.max(0, sheets.findIndex((s) => s.id === activeId));
    return packWorkbook(sheets, active < 0 ? 0 : active);
  }
  // Legacy single-sheet maps.
  const ycells = ydoc.getMap('cells');
  const ymeta = ydoc.getMap('meta');
  if (ymeta && (ymeta.get('rows') || (ycells && ycells.size))) {
    const rows = Math.max(MIN_ROWS, Math.min(MAX_ROWS, Number(ymeta.get('rows')) || MIN_ROWS));
    const cols = Math.max(1, Math.min(MAX_COLS, Number(ymeta.get('cols')) || 1));
    const data = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) row.push(ycells.get(r + ',' + c) || '');
      data.push(row);
    }
    const pick = (k) => { try { return JSON.parse(ymeta.get(k) || 'null') || undefined; } catch { return undefined; } };
    return packWorkbook([normalizeSheet({
      id: 's1', name: 'Sheet1', rows, cols, data,
      styles: pick('styles'), merge: pick('merge'), formats: pick('formats'),
      wrap: pick('wrap'), borders: pick('borders'), colWidths: pick('colWidths'),
      rowHeights: pick('rowHeights'), charts: pick('charts') || [], shapes: pick('shapes') || [],
    }, 'Sheet1')], 0);
  }
  return asWorkbook({});
}

export function writeWorkbookToY(ydoc, wb) {
  const book = asWorkbook(wb);
  const ybook = ydoc.getMap('book');
  const meta = {};
  const names = {};
  for (const s of book.sheets) {
    names[s.id] = s.name;
    meta[s.id] = {
      rows: s.rows, cols: s.cols,
      styles: s.styles, merge: s.merge, formats: s.formats,
      wrap: s.wrap, borders: s.borders, colWidths: s.colWidths,
      rowHeights: s.rowHeights, charts: s.charts, shapes: s.shapes,
    };
    const cells = ydoc.getMap('cells:' + s.id);
    const keep = new Set();
    for (let r = 0; r < s.rows; r++) {
      for (let c = 0; c < s.cols; c++) {
        const v = s.data[r][c];
        const k = r + ',' + c;
        keep.add(k);
        const cur = cells.get(k);
        if ((v || '') !== (cur || '')) {
          if (v) cells.set(k, v);
          else if (cur != null) cells.delete(k);
        }
      }
    }
    for (const k of [...cells.keys()]) if (!keep.has(k)) cells.delete(k);
  }
  ybook.set('order', JSON.stringify(book.sheets.map((s) => s.id)));
  ybook.set('names', JSON.stringify(names));
  ybook.set('meta', JSON.stringify(meta));
  ybook.set('active', book.sheets[book.active].id);
}

export function workbookHasContent(input) {
  const book = asWorkbook(input || {});
  for (const s of book.sheets || []) {
    if (s.charts && s.charts.length) return true;
    if (s.shapes && s.shapes.length) return true;
    for (const row of s.data || []) {
      for (const cell of row || []) {
        if (cell != null && String(cell).trim() !== '') return true;
      }
    }
  }
  return false;
}

export { MIN_ROWS, MAX_ROWS, MAX_COLS };
