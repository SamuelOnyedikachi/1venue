'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

describe('project export polish (round 3)', () => {
  it('ships XLSX, PPTX, zip export, last-opened files, and a presentation file picker', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.ok(pkg.dependencies.exceljs);
    assert.ok(pkg.dependencies.pptxgenjs);
    assert.ok(pkg.dependencies.jszip);
    assert.match(read('src/features/projects/sheet-xlsx.js'), /fromXlsx/);
    assert.match(read('src/features/projects/export.js'), /toPptx/);
    assert.match(read('src/features/projects/export.js'), /toProjectZip/);
    assert.match(read('src/features/projects/routes.js'), /\/import/);
    const page = read('public/js/pages/project.js');
    assert.match(page, /proj-last-file:/);
    assert.match(page, /fileSelect/);
    assert.match(page, /importSheetXlsx/);
    assert.match(page, /All files \(\.zip\)/);
    assert.match(read('public/js/room/tools.js'), /Choose a file to share/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
    assert.match(read('public/sw.js'), /v115-2026-12-01/);
  });
});

test('XLSX round-trip, PPTX, and a zip of every file', { skip, timeout: 90000 }, async () => {
  const { toXlsx, fromXlsx } = require('../src/features/projects/sheet-xlsx');
  const raw = await toXlsx({ data: [['Name', 'Qty', 'Note'], ['Apples', '2', 'Fresh'], ['Pears', '=B2+1', 'OK']] }, 'Q1');
  assert.equal(raw.slice(0, 2).toString(), 'PK');
  const parsed = await fromXlsx(raw);
  assert.deepEqual(parsed.data[0], ['Name', 'Qty', 'Note']);
  assert.equal(parsed.data[1][0], 'Apples');
  assert.equal(parsed.data[2][2], 'OK');
  assert.equal(parsed.data[2][1], '=B2+1');

  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const su = await a.post('/api/signup', signupPayload({ phone: '+23480' + String(Math.floor(10000000 + Math.random() * 89999999)) }));
    assert.ok([200, 201].includes(su.status), JSON.stringify(su.body));
    const created = await a.post('/api/projects', { title: 'Export pack', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;

    const sheet = await a.post(`/api/projects/${project.id}/files`, { kind: 'sheet', title: 'Q1' });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
    const imported = await a.post(`/api/projects/${project.id}/files/${sheet.body.file.id}/import`, {
      format: 'xlsx',
      base64: raw.toString('base64'),
    });
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    const stored = JSON.parse(imported.body.file.json);
    assert.equal(stored.data[1][0], 'Apples');
    assert.equal(stored.data[2][1], '=B2+1');

    const xlsxRes = await fetch(s.base + `/api/projects/${project.id}/export?format=xlsx&file=${sheet.body.file.id}`, { headers: { cookie: a.jar.header() } });
    assert.equal(xlsxRes.status, 200, await xlsxRes.clone().text().then((t) => t.slice(0, 180)));
    const exported = Buffer.from(await xlsxRes.arrayBuffer());
    const again = await fromXlsx(exported);
    assert.equal(again.data[1][0], 'Apples');
    assert.equal(again.data[2][1], '=B2+1');
    assert.equal(again.data[0][2], 'Note');

    const slides = await a.post(`/api/projects/${project.id}/files`, { kind: 'slides', title: 'Kickoff' });
    assert.equal(slides.status, 200, JSON.stringify(slides.body));
    await a.post(`/api/projects/${project.id}/snapshot?file=${slides.body.file.id}`, {
      html: '<section data-type="slide" class="proj-slide"><h1>Hello</h1><p>World</p></section>',
      text: 'Hello\nWorld',
    });
    const pptxRes = await fetch(s.base + `/api/projects/${project.id}/export?format=pptx&file=${slides.body.file.id}`, { headers: { cookie: a.jar.header() } });
    assert.equal(pptxRes.status, 200, await pptxRes.clone().text().then((t) => t.slice(0, 180)));
    const pptx = Buffer.from(await pptxRes.arrayBuffer());
    assert.equal(pptx.slice(0, 2).toString(), 'PK');

    const zipRes = await fetch(s.base + `/api/projects/${project.id}/export?format=zip`, { headers: { cookie: a.jar.header() } });
    assert.equal(zipRes.status, 200, await zipRes.clone().text().then((t) => t.slice(0, 180)));
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.slice(0, 2).toString(), 'PK');
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(zipBuf);
    const names = Object.keys(zip.files);
    assert.ok(names.some((n) => /q1\.xlsx$/i.test(n)), names.join(', '));
    const q1 = names.find((n) => /q1\.xlsx$/i.test(n));
    const fromZip = await fromXlsx(await zip.file(q1).async('nodebuffer'));
    assert.equal(fromZip.data[1][0], 'Apples');
    assert.ok(names.some((n) => /kickoff\.pdf$/i.test(n) || /kickoff\.pptx$/i.test(n)), names.join(', '));
    assert.ok(names.some((n) => /\.pdf$|\.docx$/.test(n)), names.join(', '));
  } finally {
    await s.stop();
  }
});
