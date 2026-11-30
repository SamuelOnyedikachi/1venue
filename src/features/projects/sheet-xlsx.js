'use strict';
const ExcelJS = require('exceljs');
const { sheetToJson, MAX_ROWS, MAX_COLS } = require('./sheet-csv');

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

async function toXlsx(json, title = 'Sheet') {
  const wb = new ExcelJS.Workbook();
  const name = String(title || 'Sheet').slice(0, 31) || 'Sheet';
  const ws = wb.addWorksheet(name);
  const sheet = sheetToJson(json);
  for (const row of sheet.data) {
    const values = row.map((cell) => {
      const s = cell == null ? '' : String(cell);
      if (/^=/.test(s)) return { formula: s.slice(1) };
      return s;
    });
    ws.addRow(values);
  }
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

async function fromXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return sheetToJson({ data: [['']] });
  const data = [];
  let truncated = false;
  const lastRow = Math.min(ws.rowCount || 0, MAX_ROWS);
  if ((ws.rowCount || 0) > MAX_ROWS) truncated = true;
  const lastCol = Math.min(ws.columnCount || 1, MAX_COLS);
  if ((ws.columnCount || 0) > MAX_COLS) truncated = true;
  for (let r = 1; r <= lastRow; r++) {
    const row = ws.getRow(r);
    const vals = [];
    for (let c = 1; c <= lastCol; c++) vals.push(cellText(row.getCell(c)));
    data.push(vals);
  }
  const json = sheetToJson({ data });
  return { ...json, truncated };
}

module.exports = { toXlsx, fromXlsx };
