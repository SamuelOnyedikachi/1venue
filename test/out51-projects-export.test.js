'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const RICH = `<h1>Hello</h1>
<p>Sunday Praise Night — event plan with a comment <span data-comment-id="abc">mark</span>.</p>
<table><thead><tr><th>Time</th><th>Who</th></tr></thead>
<tbody><tr><td>18:00</td><td>Adaeze</td></tr></tbody></table>
<ul data-type="taskList">
  <li data-type="taskItem" data-checked="true"><p>Confirm the set list</p></li>
  <li data-type="taskItem" data-checked="false"><p>Upload the lyrics deck</p></li>
</ul>
<img src="https://example.invalid/missing-logo.png" alt="Event logo" />
<p>Closing notes.</p>`;

describe('project PDF export, read-only snapshot, and title bar', () => {
  it('builds PDFs with bundled fonts, tables, checklists, and skipped images', async () => {
    const src = read('src/features/projects/export.js');
    assert.match(src, /PDFDocument\.create\(/);
    assert.ok(!/new PDFDocument\s*\(/.test(src), 'pdf-lib documents must be created with PDFDocument.create()');
    assert.match(src, /SourceSans3-Regular\.ttf/);
    assert.match(src, /assets\/fonts/);

    const { blocksFromHtml, toPdf, exportProject } = require('../src/features/projects/export');
    const blocks = blocksFromHtml(RICH);
    assert.ok(blocks.some((b) => b.kind === 'table' && b.rows && b.rows[0][0] === 'Time'));
    assert.ok(blocks.some((b) => b.kind === 'task' && b.checked && /set list/.test(b.text)));
    assert.ok(blocks.some((b) => b.kind === 'task' && !b.checked && /lyrics/.test(b.text)));
    assert.ok(blocks.some((b) => b.kind === 'img' && /missing-logo/.test(b.src)));

    const pdf = await toPdf({ title: 'Sunday Praise Night — event plan', latestSnapshotHtml: RICH });
    assert.ok(pdf.length > 500);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');

    const { PROJECTS } = require('../src/features/seed/fixtures');
    assert.ok(PROJECTS.length >= 3);
    for (const p of PROJECTS) {
      const out = await exportProject({ title: p.title, latestSnapshotHtml: p.html }, 'pdf');
      assert.equal(out.type, 'application/pdf');
      assert.equal(out.raw.subarray(0, 5).toString(), '%PDF-');
    }
  });

  it('shows the saved snapshot immediately for read-only viewers', () => {
    const entry = read('scripts/project-editor-src/entry.js');
    assert.match(entry, /bindCollab = !!\(token && documentName && \(canEdit \|\| follow\)\)/);
    assert.match(entry, /content: bindCollab \? undefined : \(html \|\| ''\)/);
    assert.match(entry, /Read-only views never attach Yjs/);
    assert.match(entry, /await waitSynced\(provider\)/);
    const page = read('public/js/pages/project.js');
    assert.match(page, /html: snapshot\.html/);
    assert.match(page, /class: 'proj-title-row'/);
    assert.match(page, /title: project\.title/);
    assert.match(page, /j\.error \|\| j\.message/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /\.proj-title-row/);
    assert.match(css, /text-overflow:\s*ellipsis/);
    assert.match(css, /\.proj-title-row \.proj-vis[^}]*flex:\s*0 0 auto/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
  });
});

test('export and public read-only payload work over HTTP', { skip, timeout: 90000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const b = client(s.base);
    const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));
    const sa = await a.post('/api/signup', signupPayload({ phone: phone() }));
    const sb = await b.post('/api/signup', signupPayload({ phone: phone() }));
    assert.ok([200, 201].includes(sa.status), JSON.stringify(sa.body));
    assert.ok([200, 201].includes(sb.status), JSON.stringify(sb.body));

    const created = await a.post('/api/projects', {
      title: 'Sunday Praise Night — event plan',
      description: 'Run of show',
      visibility: 'public',
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    const snap = await a.post(`/api/projects/${project.id}/snapshot`, { html: RICH, text: 'Sunday Praise Night' });
    assert.equal(snap.status, 200, JSON.stringify(snap.body));

    const pdf = await fetch(s.base + `/api/projects/${project.id}/export?format=pdf`, { headers: { cookie: a.jar.header() } });
    if (pdf.status !== 200) assert.equal(pdf.status, 200, await pdf.text().then((t) => t.slice(0, 300)));
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get('content-type') || '', /pdf/i);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');

    const asViewer = await b.get(`/api/projects/${project.slug}`);
    assert.equal(asViewer.status, 200, JSON.stringify(asViewer.body));
    assert.equal(asViewer.body.canEdit, false);
    assert.ok((asViewer.body.project.latestSnapshotHtml || '').includes('Adaeze'), 'viewers receive the saved HTML snapshot');

    const viewerPdf = await fetch(s.base + `/api/projects/${project.id}/export?format=pdf`, { headers: { cookie: b.jar.header() } });
    assert.equal(viewerPdf.status, 200);
    assert.equal(Buffer.from(await viewerPdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  } finally {
    await s.stop();
  }
});
