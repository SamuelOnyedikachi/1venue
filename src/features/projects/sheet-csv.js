'use strict';

const MAX_ROWS = 1000;
const MIN_ROWS = 100;
const MAX_COLS = 50;

function capGrid(data, { maxRows = MAX_ROWS, maxCols = MAX_COLS } = {}) {
  const rows = Array.isArray(data) ? data.slice(0, maxRows) : [];
  const width = Math.min(maxCols, rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0) || 1);
  return rows.map((r) => {
    const row = Array.isArray(r) ? r : [];
    const out = [];
    for (let c = 0; c < width; c++) out.push(row[c] == null ? '' : String(row[c]));
    return out;
  });
}

function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', i = 0, inQ = false;
  const pushCell = () => { row.push(cell); cell = ''; };
  const pushRow = () => { pushCell(); if (row.some((c) => String(c).length)) rows.push(row); row = []; };
  while (i < src.length) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQ = false; i += 1; continue;
      }
      cell += ch; i += 1; continue;
    }
    if (ch === '"') { inQ = true; i += 1; continue; }
    if (ch === ',') { pushCell(); i += 1; continue; }
    if (ch === '\n') { pushRow(); i += 1; continue; }
    if (ch === '\r') { if (src[i + 1] === '\n') i += 1; pushRow(); i += 1; continue; }
    cell += ch; i += 1;
  }
  if (cell.length || row.length) pushRow();
  const grid = capGrid(rows);
  return {
    data: grid,
    rows: grid.length,
    cols: grid[0] ? grid[0].length : 0,
    truncated: String(text || '').split(/\r?\n/).filter((l) => l.length).length > MAX_ROWS
      || rows.some((r) => r.length > MAX_COLS),
  };
}

function toCsv(data) {
  const grid = capGrid(data);
  return grid.map((row) => row.map((cell) => {
    const s = String(cell == null ? '' : cell);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }).join(',')).join('\n');
}

function sheetToJson(input) {
  let data = input;
  if (typeof input === 'string') {
    try { data = JSON.parse(input); } catch (_) { data = { data: [] }; }
  }
  const raw = data && Array.isArray(data.data) ? data.data : (Array.isArray(data) ? data : []);
  const grid = capGrid(raw);
  const rows = Math.min(MAX_ROWS, Math.max(grid.length, Number(data && data.rows) || grid.length || 1));
  const cols = Math.min(MAX_COLS, Math.max(grid[0] ? grid[0].length : 0, Number(data && data.cols) || 1));
  while (grid.length < rows) grid.push(Array(cols).fill(''));
  for (const row of grid) while (row.length < cols) row.push('');
  return { rows, cols, data: grid.slice(0, rows).map((r) => r.slice(0, cols)) };
}

function compactSheetText(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const hasValue = (line) => String(line || '').replace(/"/g, '').split(',').some((c) => c.trim() !== '');
  while (lines.length && !hasValue(lines[lines.length - 1])) lines.pop();
  return lines.join('\n');
}

function sheetToText(json) {
  return compactSheetText(toCsv(sheetToJson(json).data));
}

module.exports = { MAX_ROWS, MIN_ROWS, MAX_COLS, capGrid, parseCsv, toCsv, sheetToJson, sheetToText, compactSheetText };
