'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

describe('project spreadsheets (round 2)', () => {
  it('vendors jspreadsheet-ce (MIT) and ships CSV helpers, Yjs cell binding, and the 1000x50 cap', () => {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/vendor/jspreadsheet/jspreadsheet.js')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/vendor/jspreadsheet/jsuites.js')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/vendor/jspreadsheet/jspreadsheet.css')));
    assert.match(read('public/vendor/jspreadsheet/jspreadsheet.js'), /MIT License/);
    assert.match(read('public/vendor/jspreadsheet/jsuites.LICENSE'), /MIT License/);
    const pkg = JSON.parse(read('package.json'));
    assert.ok(pkg.dependencies['jspreadsheet-ce']);
    assert.ok(pkg.dependencies.jsuites);
    const csv = read('src/features/projects/sheet-csv.js');
    assert.match(csv, /MAX_ROWS = 1000/);
    assert.match(csv, /MAX_COLS = 50/);
    assert.match(read('scripts/project-editor-src/sheet.js'), /getMap\('cells'\)/);
    assert.match(read('scripts/project-editor-src/sheet.js'), /createProjectSheet/);
    assert.match(read('public/vendor/project-editor/index.js'), /createProjectSheet/);
    assert.match(read('public/js/pages/project.js'), /importCsv/);
    assert.match(read('src/features/projects/export.js'), /fmt === 'csv'/);
    assert.match(read('src/features/projects/collab.js'), /file.kind === 'sheet'/);
  });
});

test('sheet cell snapshots, CSV import/export, and the grid cap', { skip, timeout: 90000 }, async () => {
  const { parseCsv, toCsv, sheetToJson, sheetToText, MAX_ROWS, MAX_COLS } = require('../src/features/projects/sheet-csv');

  const parsed = parseCsv('Name,Qty\nApples,2\n"Tea, green",4\n');
  assert.equal(parsed.cols, 2);
  assert.equal(parsed.rows, 3);
  assert.deepEqual(parsed.data[2], ['Tea, green', '4']);
  assert.equal(parseCsv(toCsv(parsed.data)).data[2][0], 'Tea, green');

  const wide = parseCsv('a,' + Array.from({ length: 60 }, (_, i) => 'c' + i).join(','));
  assert.equal(wide.cols, MAX_COLS);
  assert.equal(wide.truncated, true);

  const tall = parseCsv(Array.from({ length: 1005 }, (_, i) => 'r' + i).join('\n'));
  assert.equal(tall.rows, MAX_ROWS);
  assert.equal(tall.truncated, true);

  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const su = await a.post('/api/signup', signupPayload({ phone: '+23480' + String(Math.floor(10000000 + Math.random() * 89999999)) }));
    assert.ok([200, 201].includes(su.status), JSON.stringify(su.body));

    const created = await a.post('/api/projects', { title: 'Numbers', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    const sheet = await a.post(`/api/projects/${project.id}/files`, { kind: 'sheet', title: 'Q1' });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
    const fileId = sheet.body.file.id;

    const json = JSON.stringify({ rows: 3, cols: 3, data: [['Item', 'Qty', 'Total'], ['Apples', '2', '=SUM(B2)'], ['Pears', '5', '=B2+B3']] });
    const text = sheetToText(json);
    const snap = await a.post(`/api/projects/${project.id}/snapshot?file=${fileId}`, { html: '', text, json });
    assert.equal(snap.status, 200, JSON.stringify(snap.body));
    assert.equal(Number(snap.body.fileId), Number(fileId));

    const got = await a.get(`/api/projects/${project.id}/files/${fileId}`);
    assert.equal(got.status, 200, JSON.stringify(got.body));
    const stored = sheetToJson(got.body.file.json);
    assert.deepEqual(stored.data[0], ['Item', 'Qty', 'Total']);
    assert.equal(stored.data[1][2], '=SUM(B2)');
    assert.match(got.body.file.text, /Apples/);

    const csvRes = await fetch(s.base + `/api/projects/${project.id}/export?format=csv&file=${fileId}`, { headers: { cookie: a.jar.header() } });
    assert.equal(csvRes.status, 200, await csvRes.clone().text().then((t) => t.slice(0, 200)));
    const csv = await csvRes.text();
    const again = parseCsv(csv);
    assert.equal(again.data[1][0], 'Apples');
    assert.equal(again.data[2][0], 'Pears');
    assert.equal(again.data[1][2], '=SUM(B2)');

    const commit = await a.post(`/api/projects/${project.id}/commits?file=${fileId}`, { message: 'Add quantities', text, json });
    assert.equal(commit.status, 200, JSON.stringify(commit.body));
    assert.equal(Number(commit.body.fileId), Number(fileId));

    const token = await a.get(`/api/projects/${project.id}/collab-token?file=${fileId}`);
    assert.equal(token.status, 200, JSON.stringify(token.body));
    assert.equal(token.body.document, `file:${fileId}`);
    assert.equal(token.body.kind, 'sheet');
  } finally {
    await s.stop();
  }
});
