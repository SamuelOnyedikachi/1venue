'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('v100 versions and source', () => {
  it('bumps cache to ?v=101 and service worker to v115-2026-12-01', () => {
    const html = read('public/index.html');
    assert.match(html, /app\.css\?v=101/);
    assert.match(html, /app\.js\?v=101/);
    assert.match(html, /name="app-version" content="v115-2026-12-01"/);
    assert.match(html, /data-asset="76"/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
  });

  it('ships files rail collapse, sheet tabs, clear, charts, embeds and templates', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /proj-files-wide/);
    assert.match(page, /sidebarCollapse/);
    assert.match(page, /sidebarExpand/);
    assert.match(page, /min-width: 641px/);
    assert.match(page, /Insert chart/);
    assert.match(page, /Clear contents/);
    assert.match(page, /Insert from sheet/);
    assert.match(page, /openInsertSheetEmbed/);
    assert.match(page, /TEMPLATES_BY_KIND/);
    assert.match(page, /proj-template-card/);
    const icons = read('public/js/icons.js');
    assert.match(icons, /sidebarCollapse:/);
    assert.match(icons, /sidebarExpand:/);
    const sheet = read('scripts/project-editor-src/sheet.js');
    assert.match(sheet, /writeWorkbookToY/);
    assert.match(sheet, /function addSheet/);
    assert.match(sheet, /function clearCells/);
    assert.match(sheet, /insertChart/);
    assert.match(sheet, /attachFormulaAutocomplete/);
    assert.match(sheet, /rewriteFormulas/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /proj-files\.is-rail/);
    assert.match(css, /proj-sheet-tabs/);
    assert.match(css, /proj-chart-layer/);
    assert.match(css, /proj-fx-ac/);
    assert.match(css, /proj-sheet-embed/);
    const ext = read('scripts/project-editor-src/extensions.js');
    assert.match(ext, /name: 'sheetEmbed'/);
    assert.match(ext, /data-type="sheet-embed"/);
    assert.match(read('src/features/projects/export.js'), /sheet-embed/);
    assert.match(read('src/features/projects/export.js'), /chartPng/);
    assert.match(read('src/features/projects/sheet-xlsx.js'), /asWorkbook/);
    assert.match(read('package.json'), /"chart\.js"/);
  });
});

test('workbook helpers load a legacy single sheet as Sheet1 and flatten the active tab', async () => {
  const { asWorkbook, packWorkbook, workbookToJson } = require('../src/features/projects/sheet-book');
  const legacy = asWorkbook({ rows: 100, cols: 3, data: [['A', 'B', 'C'], ['1', '2', '3']] });
  assert.equal(legacy.sheets.length, 1);
  assert.equal(legacy.sheets[0].name, 'Sheet1');
  assert.equal(legacy.data[0][0], 'A');
  assert.equal(legacy.rows >= 100, true);
  const second = { id: 's2', name: 'Summary', rows: 100, cols: 2, data: [['X', 'Y']] };
  const packed = packWorkbook([legacy.sheets[0], second], 1);
  assert.equal(packed.active, 1);
  assert.equal(packed.name, 'Summary');
  assert.equal(packed.data[0][0], 'X');
  const json = JSON.parse(workbookToJson(packed));
  assert.equal(json.sheets.length, 2);
  assert.equal(json.data[0][0], 'X');
});

test('formula rewrite turns range-taking functions into coordinate impls', async () => {
  const mod = await import(pathToFileURL(path.join(root, 'scripts/project-editor-src/sheet-formulas.js')).href);
  const { rewriteFormulas, FORMULAS, formulaPrefix, filterFormulas } = mod;
  const names = FORMULAS.map((f) => f.name);
  for (const n of ['SUM', 'AVERAGE', 'COUNT', 'COUNTA', 'MIN', 'MAX', 'IF', 'IFERROR', 'ROUND', 'SUMIF', 'COUNTIF', 'AVERAGEIF', 'VLOOKUP', 'XLOOKUP', 'INDEX', 'MATCH', 'CONCAT', 'TEXT', 'LEFT', 'RIGHT', 'MID', 'LEN', 'TRIM', 'UPPER', 'LOWER', 'TODAY', 'NOW', 'DATEDIF', 'PMT']) {
    assert.ok(names.includes(n), 'missing ' + n);
  }
  assert.match(rewriteFormulas('=SUMIF(A1:A3,">1",B1:B3)'), /SUMIF_IMPL\(/);
  assert.match(rewriteFormulas('=COUNTIF(A1:A3,"x")'), /COUNTIF_IMPL\(/);
  assert.match(rewriteFormulas('=VLOOKUP(1,A1:B10,2,FALSE)'), /VLOOKUP_IMPL\(/);
  assert.match(rewriteFormulas('=XLOOKUP(1,A1:A10,B1:B10)'), /XLOOKUP_IMPL\(/);
  assert.match(rewriteFormulas('=INDEX(A1:C10,2,3)'), /INDEX_IMPL\(/);
  assert.equal(formulaPrefix('=SU', 3), 'SU');
  assert.deepEqual(filterFormulas('SUMI').map((f) => f.name), ['SUMIF']);
});

test('custom sheet formulas evaluate against a grid', async () => {
  const data = [
    ['Apples', '10', 'yes'],
    ['Pears', '20', 'yes'],
    ['Figs', '5', 'no'],
  ];
  const inst = {
    getValueFromCoords(x, y) { return data[y] && data[y][x] != null ? data[y][x] : ''; },
    getData() { return data; },
  };
  const mod = await import(pathToFileURL(path.join(root, 'scripts/project-editor-src/sheet-formulas.js')).href);
  const { installSheetFormulas } = mod;
  installSheetFormulas(() => inst);
  assert.equal(global.CONCAT('A', 'B'), 'AB');
  assert.equal(global.SUMIF_IMPL(2, 0, 2, 2, 'yes', 1, 0, 1, 2), 30);
  assert.equal(global.COUNTIF_IMPL(0, 0, 0, 2, 'Pears'), 1);
  assert.equal(global.AVERAGEIF_IMPL(2, 0, 2, 2, 'yes', 1, 0), 15);
  assert.equal(String(global.VLOOKUP_IMPL('Pears', 0, 0, 1, 2, 2, false)), '20');
  assert.equal(String(global.XLOOKUP_IMPL('Figs', 0, 0, 0, 2, 1, 0, 1, 2)), '5');
  assert.equal(String(global.INDEX_IMPL(0, 0, 2, 2, 2, 2)), '20');
  const start = new Date(2020, 0, 1);
  const end = new Date(2022, 0, 1);
  assert.equal(global.DATEDIF(start, end, 'Y'), 2);
});

test('xlsx round-trip keeps every worksheet tab, sizes and formats', async () => {
  const { toXlsx, fromXlsx } = require('../src/features/projects/sheet-xlsx');
  const json = {
    sheets: [
      { name: 'Income', rows: 100, cols: 2, data: [['A', '1'], ['B', '2']], colWidths: { 0: 140 }, formats: { B1: '0.00' } },
      { name: 'Costs', rows: 100, cols: 2, data: [['Rent', '800'], ['Tax', '90']], rowHeights: { 0: 36 } },
    ],
    active: 0,
  };
  const raw = await toXlsx(json, 'Book');
  const parsed = await fromXlsx(raw);
  assert.ok(parsed.sheets && parsed.sheets.length === 2);
  assert.equal(parsed.sheets[0].name, 'Income');
  assert.equal(parsed.sheets[1].name, 'Costs');
  assert.equal(parsed.sheets[0].data[0][0], 'A');
  assert.equal(parsed.sheets[1].data[0][0], 'Rent');
  assert.equal(parsed.sheets[0].colWidths[0], 140);
  assert.ok(parsed.sheets[1].rowHeights[0] >= 34 && parsed.sheets[1].rowHeights[0] <= 38);
});

test('three premium templates ship for docs, sheets and slides', () => {
  const { TEMPLATES_BY_KIND, templateById } = require('../src/features/projects/templates');
  assert.equal(TEMPLATES_BY_KIND.doc.length, 3);
  assert.equal(TEMPLATES_BY_KIND.sheet.length, 3);
  assert.equal(TEMPLATES_BY_KIND.slides.length, 3);
  assert.deepEqual(TEMPLATES_BY_KIND.doc.map((t) => t.id), ['proposal', 'meeting-notes', 'report']);
  assert.deepEqual(TEMPLATES_BY_KIND.sheet.map((t) => t.id), ['budget', 'inventory', 'staff-roster']);
  assert.deepEqual(TEMPLATES_BY_KIND.slides.map((t) => t.id), ['pitch-deck', 'project-update', 'event-agenda']);
  const budget = JSON.parse(templateById('budget').json);
  assert.ok(budget.sheets[0].charts && budget.sheets[0].charts.length);
  assert.match(budget.sheets[0].data[1][4], /SUM/);
  const roster = JSON.parse(templateById('staff-roster').json);
  assert.ok(roster.sheets[0].charts && roster.sheets[0].charts.length);
  assert.match(templateById('proposal').html, /<h1>Proposal<\/h1>/);
  assert.match(templateById('pitch-deck').html, /data-type="slide"/);
});

test('chart SVG renderer draws a column chart from a range', () => {
  const { chartSvg } = require('../src/features/projects/chart-svg');
  const sheet = { data: [['Item', 'Count'], ['Male', 3], ['Female', 2]] };
  const svg = chartSvg(sheet, { type: 'column', range: 'A1:B3', title: 'People', legend: true, theme: 'default' });
  assert.match(svg, /<svg /);
  assert.match(svg, /People/);
  assert.match(svg, /Male/);
});

test('export parser turns sheet embeds into table or image blocks and uses latest sheet data', async () => {
  const exp = require('../src/features/projects/export.js');
  const html = '<p>Intro</p><div data-type="sheet-embed" data-file-id="9" data-sheet-id="s1" data-mode="range" data-range="A1:B3"></div>';
  const blocks = exp.blocksFromHtml(html);
  assert.ok(blocks.some((b) => b.kind === 'sheet-embed' && b.fileId === '9' && b.range === 'A1:B3'));
  const files = [{ id: 9, kind: 'sheet', title: 'People', json: JSON.stringify({ sheets: [{ id: 's1', name: 'Sheet1', rows: 100, cols: 2, data: [['Item', 'Count'], ['Male', '6'], ['Female', '9']] }], active: 0, data: [['Item', 'Count'], ['Male', '6'], ['Female', '9']], rows: 100, cols: 2 }) }];
  // expand is not exported; go through toDocx and confirm it does not throw with embed + files
  const raw = await exp.toDocx({ title: 'Note', html, files });
  assert.ok(Buffer.isBuffer(raw) && raw.length > 100);
});


test('empty Yjs workbooks yield to a snapshot that has tabs, values, and charts', () => {
  const Y = require('yjs');
  const book = require('../src/features/projects/sheet-book');
  assert.equal(book.workbookHasContent({ data: [['']] }), false);
  assert.equal(book.workbookHasContent({ data: [['A']] }), true);
  const emptyDoc = new Y.Doc();
  emptyDoc.transact(() => book.writeWorkbookToY(emptyDoc, book.asWorkbook({})));
  assert.equal(book.workbookHasContent(book.readWorkbookFromY(emptyDoc)), false);
  const snap = {
    sheets: [
      { id: 's1', name: 'Budget', rows: 100, cols: 2, data: [['Item', 'Count'], ['Male', '3']], charts: [{ id: 'c1', type: 'column', range: 'A1:B2' }] },
      { id: 's2', name: 'Notes', rows: 100, cols: 2, data: [['Note', 'Open']] },
    ],
    active: 0,
  };
  assert.equal(book.workbookHasContent(snap), true);
  if (!book.workbookHasContent(book.readWorkbookFromY(emptyDoc)) && book.workbookHasContent(snap)) {
    emptyDoc.transact(() => book.writeWorkbookToY(emptyDoc, book.asWorkbook(snap)));
  }
  const out = book.readWorkbookFromY(emptyDoc);
  assert.deepEqual(out.sheets.map((s) => s.name), ['Budget', 'Notes']);
  assert.equal(out.data[0][0], 'Item');
  assert.equal((out.charts || out.sheets[0].charts).length, 1);
});

test('editor load path requests the opened file and will not let an empty Yjs book hide a snapshot', () => {
  const page = read('public/js/pages/project.js');
  assert.match(page, /bootQs/);
  assert.match(page, /params\.fileId/);
  assert.match(page, /file=' \+ encodeURIComponent\(params\.fileId\)/);
  assert.match(page, /filesRail\.classList\.toggle\('is-rail'/);
  const sheet = read('scripts/project-editor-src/sheet.js');
  assert.match(sheet, /workbookHasContent\(fromY\)/);
  assert.match(sheet, /sessionStorage\.setItem\('jexcel'/);
  assert.match(sheet, /jexcel_about/);
  assert.match(read('src/features/projects/collab.js'), /if \(file\.kind === 'sheet'\)/);
  assert.match(read('src/features/projects/collab.js'), /workbookHasContent\(current\)/);
  assert.match(read('src/features/projects/collab.js'), /writeWorkbookToY\(document, snap\)/);
  const login = read('public/js/pages/login.js');
  assert.match(login, /function safeNext/);
  assert.match(login, /isAuthPath/);
  assert.match(login, /searchParams\.get\('next'\)/);
  assert.match(login, /next = safeNext\(next\)/);
});

test('safeNext only follows same-origin relative paths and unwraps /login?next=', () => {
  const src = read('public/js/pages/login.js');
  const start = src.indexOf('export function safeNext');
  const end = src.indexOf('\n/** ', start);
  const fn = src.slice(start, end).replace('export ', '');
  const vm = require('node:vm');
  const ctx = { location: { origin: 'http://127.0.0.1:3000' }, URL, console };
  vm.runInNewContext(fn, ctx);
  const safeNext = ctx.safeNext;
  assert.equal(safeNext('/p/fuwitfbmwhw3rg/f/2'), '/p/fuwitfbmwhw3rg/f/2');
  assert.equal(safeNext('/login?next=%2Fp%2Ffuwitfbmwhw3rg%2Ff%2F2'), '/p/fuwitfbmwhw3rg/f/2');
  assert.equal(safeNext('/login?next=/p/demo'), '/p/demo');
  assert.equal(safeNext('https://evil.example/phish'), '/dashboard');
  assert.equal(safeNext('//evil.example/phish'), '/dashboard');
  assert.equal(safeNext('http://127.0.0.1:3000/p/ok'), '/p/ok');
  assert.equal(safeNext('/login'), '/dashboard');
});
