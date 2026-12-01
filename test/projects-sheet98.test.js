'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

describe('sheet formula bar, sizes and reference picking', () => {
  it('ships a distinct schedule-presentation icon, formula bar, size menu and formula picking', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /calendarScreen/);
    assert.match(page, /'data-tip': 'Schedule presentation'/);
    assert.match(page, /class: 'proj-fx'/);
    assert.match(page, /Formula bar/);
    assert.match(page, /attachFormulaBar/);
    const icons = read('public/js/icons.js');
    assert.match(icons, /calendarScreen:/);
    const sheet = read('scripts/project-editor-src/sheet.js');
    assert.match(sheet, /function attachFormulaBar/);
    assert.match(sheet, /Column width/);
    assert.match(sheet, /Row height/);
    assert.match(sheet, /colWidths/);
    assert.match(sheet, /rowHeights/);
    assert.match(sheet, /insertRef/);
    assert.match(sheet, /proj-sheet-ref/);
    assert.match(sheet, /fullscreenElement/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /proj-fx-field/);
    assert.match(css, /proj-size-pop/);
    assert.match(css, /proj-sheet-ref/);
    assert.match(read('src/features/projects/sheet-xlsx.js'), /colWidths/);
    assert.match(read('src/features/projects/sheet-xlsx.js'), /rowHeights/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
  });
});

test('formula references insert, replace and colour like Excel', async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, '../scripts/project-editor-src/sheet-fx.js')).href);
  const { insertRef, parseRefs, refExpected, rangeA1, mirrorHtml, REF_COLORS } = mod;
  assert.equal(rangeA1(0, 0, 1, 2), 'A1:B3');
  assert.equal(rangeA1(1, 2, 0, 0), 'A1:B3');
  assert.equal(refExpected('=', 1), true);
  assert.equal(refExpected('=SUM(', 5), true);
  assert.equal(refExpected('=A1', 3), false);
  let next = insertRef('=', 1, null, 'B4');
  assert.equal(next.text, '=B4');
  next = insertRef(next.text, next.caret, next.pending, 'C5');
  assert.equal(next.text, '=C5');
  next = insertRef('=SUM(', 5, null, 'A1:B3');
  assert.equal(next.text, '=SUM(A1:B3');
  const refs = parseRefs('=A1+B2:C3');
  assert.equal(refs.length, 2);
  assert.equal(refs[0].color, REF_COLORS[0]);
  assert.equal(refs[1].color, REF_COLORS[1]);
  assert.match(mirrorHtml('=A1+B2'), /<span style="color:#4485F5">A1<\/span>/);
});

test('xlsx export and import keep column widths and row heights', async () => {
  const { toXlsx, fromXlsx } = require('../src/features/projects/sheet-xlsx');
  const json = {
    rows: 3, cols: 3,
    data: [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']],
    colWidths: { 0: 160, 2: 80 },
    rowHeights: { 1: 40 },
  };
  const raw = await toXlsx(json, 'Sizes');
  const parsed = await fromXlsx(raw);
  assert.equal(parsed.colWidths[0], 160);
  assert.equal(parsed.colWidths[2], 80);
  assert.ok(parsed.rowHeights[1] >= 38 && parsed.rowHeights[1] <= 42);
});
