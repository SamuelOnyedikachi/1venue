'use strict';
const ExcelJS = require('exceljs');
const { sheetToJson, MAX_ROWS, MAX_COLS } = require('./sheet-csv');
const { asWorkbook, packWorkbook, normalizeSheet, workbookToJson } = require('./sheet-book');

function colName(x, y) {
  let n = Number(x), s = '';
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s + (Number(y) + 1);
}

function argbToCss(color) {
  if (!color) return null;
  const raw = String(color.argb || color.theme != null ? '' : color).replace(/^#/, '');
  const argb = color.argb || (raw.length === 6 || raw.length === 8 ? raw : '');
  if (!argb) return null;
  const hex = argb.length === 8 ? argb.slice(2) : argb;
  if (!/^[0-9A-Fa-f]{6}$/.test(hex)) return null;
  return '#' + hex.toUpperCase();
}

function cssToArgb(css) {
  const m = String(css || '').replace('#', '').match(/^([0-9A-Fa-f]{6})$/);
  return m ? 'FF' + m[1].toUpperCase() : 'FF111827';
}

function borderWidthToExcel(w) {
  const n = parseFloat(w);
  if (n >= 3) return 'thick';
  if (n >= 2) return 'medium';
  return 'thin';
}

function excelBorderToCss(side) {
  if (!side || !side.style || side.style === 'none') return null;
  const w = side.style === 'thick' ? 3 : side.style === 'medium' ? 2 : 1;
  const color = argbToCss(side.color) || '#111827';
  return { w, color, style: `${w}px solid ${color}` };
}

function parseCssBorder(css) {
  const s = String(css || '');
  const w = /(\d+(?:\.\d+)?)px/.exec(s);
  const c = /#([0-9A-Fa-f]{3,8})/.exec(s);
  if (!s || s === 'none' || s === '0') return null;
  let color = c ? c[0] : '#111827';
  if (color.length === 4) color = '#' + color.slice(1).split('').map((ch) => ch + ch).join('');
  return { w: w ? Number(w[1]) : 1, color, style: s };
}

function cellText(cell) {
  if (!cell) return '';
  if (cell.formula) return '=' + cell.formula;
  const v = cell.value;
  if (v == null || v === '') return '';
  if (typeof v === 'object') {
    if (v.formula) return '=' + v.formula;
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text || '').join('');
    if (v.text != null) return String(v.text);
    if (v.result != null) return String(v.result);
    if (v instanceof Date) return v.toISOString();
    if (typeof v.toString === 'function' && v.toString !== Object.prototype.toString) return v.toString();
    return '';
  }
  return String(v);
}

function extrasFromJson(json) {
  const raw = typeof json === 'string' ? (() => { try { return JSON.parse(json); } catch { return {}; } })() : (json || {});
  return {
    styles: raw.styles || {},
    merge: raw.merge || {},
    formats: raw.formats || {},
    wrap: raw.wrap || {},
    borders: raw.borders || {},
    colWidths: raw.colWidths || {},
    rowHeights: raw.rowHeights || {},
  };
}


function colIndex(letters) {
  let n = 0;
  for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}


function writeWorksheet(wb, sheet, title) {
  const name = String((sheet && sheet.name) || title || 'Sheet').slice(0, 31) || 'Sheet';
  const ws = wb.addWorksheet(name);
  const grid = sheetToJson(sheet);
  const extra = extrasFromJson(sheet);
  for (const row of grid.data) {
    const values = row.map((cell) => {
      const s = cell == null ? '' : String(cell);
      if (/^=/.test(s)) return { formula: s.slice(1) };
      return s;
    });
    ws.addRow(values);
  }

  for (const [i, w] of Object.entries(extra.colWidths || {})) {
    const n = parseInt(w, 10);
    if (n > 0) {
      try { ws.getColumn(Number(i) + 1).width = Math.max(1, n / 8); } catch (_) {}
    }
  }
  for (const [i, h] of Object.entries(extra.rowHeights || {})) {
    const n = parseInt(h, 10);
    if (n > 0) {
      try { ws.getRow(Number(i) + 1).height = n * 0.75; } catch (_) {}
    }
  }

  for (let y = 0; y < grid.rows; y++) {
    for (let x = 0; x < grid.cols; x++) {
      const nameA1 = colName(x, y);
      const cell = ws.getCell(y + 1, x + 1);
      const fmt = extra.formats[nameA1] || (extra.formats.cols && extra.formats.cols[x]);
      if (fmt) cell.numFmt = String(fmt);
      const wrapOn = extra.wrap[nameA1] === true || (extra.styles[nameA1] && /white-space\s*:\s*pre-wrap/.test(extra.styles[nameA1]));
      const wrapOff = extra.wrap[nameA1] === false;
      if (wrapOn) cell.alignment = Object.assign({}, cell.alignment, { wrapText: true });
      if (wrapOff) cell.alignment = Object.assign({}, cell.alignment, { wrapText: false });

      const sides = extra.borders[nameA1] || {};
      const border = {};
      for (const side of ['top', 'bottom', 'left', 'right']) {
        const spec = sides[side] || (extra.styles[nameA1] && parseCssBorder((extra.styles[nameA1].match(new RegExp('border-' + side + '\\s*:\\s*([^;]+)')))?.[1]));
        if (spec) {
          const parsed = typeof spec === 'string' ? parseCssBorder(spec) : spec;
          if (parsed) border[side] = { style: borderWidthToExcel(parsed.w), color: { argb: cssToArgb(parsed.color) } };
        }
      }
      if (Object.keys(border).length) cell.border = border;

      const css = extra.styles[nameA1];
      if (css) {
        if (/font-weight\s*:\s*bold/.test(css)) cell.font = Object.assign({}, cell.font, { bold: true });
        if (/font-style\s*:\s*italic/.test(css)) cell.font = Object.assign({}, cell.font, { italic: true });
        const color = css.match(/(?:^|;)\s*color\s*:\s*(#[0-9A-Fa-f]{6})/);
        if (color) cell.font = Object.assign({}, cell.font, { color: { argb: cssToArgb(color[1]) } });
        const fill = css.match(/background(?:-color)?\s*:\s*(#[0-9A-Fa-f]{6})/);
        if (fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: cssToArgb(fill[1]) } };
        const align = css.match(/text-align\s*:\s*(left|center|right)/);
        if (align) cell.alignment = Object.assign({}, cell.alignment, { horizontal: align[1] });
      }
    }
  }

  if (extra.merge && typeof extra.merge === 'object') {
    for (const [start, span] of Object.entries(extra.merge)) {
      const cols = Array.isArray(span) ? Number(span[0]) : 1;
      const rows = Array.isArray(span) ? Number(span[1]) : 1;
      const m = String(start).match(/^([A-Z]+)(\d+)$/i);
      if (!m || (cols <= 1 && rows <= 1)) continue;
      const x = colIndex(m[1]);
      const y = Number(m[2]) - 1;
      const end = colName(x + cols - 1, y + rows - 1);
      try { ws.mergeCells(start + ':' + end); } catch (_) {}
    }
  }
  return ws;
}

async function toXlsx(json, title = 'Sheet') {
  const wb = new ExcelJS.Workbook();
  const book = asWorkbook(json);
  for (const sheet of book.sheets) writeWorksheet(wb, sheet, title);
  if (!wb.worksheets.length) writeWorksheet(wb, book, title);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

function readWorksheet(ws) {
  const data = [];
  const formats = {};
  const wrap = {};
  const borders = {};
  const styles = {};
  let truncated = false;
  const lastRow = Math.min(ws.rowCount || 0, MAX_ROWS);
  if ((ws.rowCount || 0) > MAX_ROWS) truncated = true;
  const lastCol = Math.min(ws.columnCount || 1, MAX_COLS);
  if ((ws.columnCount || 0) > MAX_COLS) truncated = true;
  for (let r = 1; r <= lastRow; r++) {
    const row = ws.getRow(r);
    const vals = [];
    for (let c = 1; c <= lastCol; c++) {
      const cell = row.getCell(c);
      vals.push(cellText(cell));
      const name = colName(c - 1, r - 1);
      if (cell.numFmt && cell.numFmt !== 'General') formats[name] = String(cell.numFmt);
      if (cell.alignment && cell.alignment.wrapText) wrap[name] = true;
      if (cell.border) {
        const sides = {};
        for (const side of ['top', 'bottom', 'left', 'right']) {
          const parsed = excelBorderToCss(cell.border[side]);
          if (parsed) sides[side] = parsed;
        }
        if (Object.keys(sides).length) borders[name] = sides;
      }
      const css = [];
      if (cell.font && cell.font.bold) css.push('font-weight:bold');
      if (cell.font && cell.font.italic) css.push('font-style:italic');
      if (cell.font && cell.font.color) {
        const col = argbToCss(cell.font.color);
        if (col) css.push('color:' + col);
      }
      if (cell.fill && (cell.fill.fgColor || cell.fill.bgColor)) {
        const col = argbToCss(cell.fill.fgColor || cell.fill.bgColor);
        if (col) css.push('background-color:' + col);
      }
      if (cell.alignment && cell.alignment.horizontal) css.push('text-align:' + cell.alignment.horizontal);
      if (wrap[name]) css.push('white-space:pre-wrap');
      if (borders[name]) {
        for (const [side, spec] of Object.entries(borders[name])) css.push('border-' + side + ':' + spec.style);
      }
      if (css.length) styles[name] = css.join(';');
    }
    data.push(vals);
  }
  const colWidths = {};
  const rowHeights = {};
  for (let c = 1; c <= lastCol; c++) {
    const col = ws.getColumn(c);
    if (col && col.width) colWidths[c - 1] = Math.round(Number(col.width) * 8);
  }
  for (let r = 1; r <= lastRow; r++) {
    const row = ws.getRow(r);
    if (row && row.height) rowHeights[r - 1] = Math.round(Number(row.height) / 0.75);
  }
  const json = sheetToJson({ data });
  const merge = {};
  if (ws.model && Array.isArray(ws.model.merges)) {
    for (const range of ws.model.merges) {
      const [start, end] = String(range).split(':');
      if (!start || !end) continue;
      const a = start.match(/^([A-Z]+)(\d+)$/i);
      const b = end.match(/^([A-Z]+)(\d+)$/i);
      if (!a || !b) continue;
      const x0 = colIndex(a[1]), y0 = Number(a[2]) - 1;
      const x1 = colIndex(b[1]), y1 = Number(b[2]) - 1;
      merge[start] = [x1 - x0 + 1, y1 - y0 + 1];
    }
  }
  return {
    name: String(ws.name || 'Sheet').slice(0, 31),
    ...json,
    truncated,
    formats: Object.keys(formats).length ? formats : undefined,
    wrap: Object.keys(wrap).length ? wrap : undefined,
    borders: Object.keys(borders).length ? borders : undefined,
    styles: Object.keys(styles).length ? styles : undefined,
    merge: Object.keys(merge).length ? merge : undefined,
    colWidths: Object.keys(colWidths).length ? colWidths : undefined,
    rowHeights: Object.keys(rowHeights).length ? rowHeights : undefined,
  };
}

async function fromXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const list = (wb.worksheets || []).map((ws) => readWorksheet(ws)).filter(Boolean);
  if (!list.length) return sheetToJson({ data: [['']] });
  const book = packWorkbook(list.map((s, i) => normalizeSheet(s, s.name || ('Sheet' + (i + 1)))), 0);
  book.truncated = list.some((s) => s.truncated);
  return book;
}

module.exports = { toXlsx, fromXlsx, colName, workbookToJson };
