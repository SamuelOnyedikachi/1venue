'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

describe('multi-file projects and slides (round 1)', () => {
  it('ships migrations, file routes, slide editor, and meeting share renderer', () => {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'migrations/sqlite/038_project_files.sql')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'src/features/projects/migrations/20261130150000_project_files.sql')));
    const sqlite = read('migrations/sqlite/038_project_files.sql');
    const pg = read('src/features/projects/migrations/20261130150000_project_files.sql');
    for (const sql of [sqlite, pg]) {
      assert.match(sql, /CREATE TABLE IF NOT EXISTS project_files/);
      assert.match(sql, /kind TEXT NOT NULL DEFAULT 'doc' CHECK \(kind IN \('doc','sheet','slides'\)\)/);
      assert.match(sql, /deleted_at/);
      assert.match(sql, /INSERT INTO project_files/);
      assert.match(sql, /NOT EXISTS \(SELECT 1 FROM project_files/);
      assert.match(sql, /UPDATE project_commits/);
    }
    assert.match(read('src/features/projects/files.js'), /softDeleteFile/);
    assert.match(read('src/features/projects/files.js'), /restoreFile/);
    assert.match(read('src/features/projects/files.js'), /allText/);
    assert.match(read('src/features/projects/routes.js'), /\/api\/projects\/\(\[\^\/\]\+\)\/files/);
    const app = read('public/js/app.js');
    assert.ok(app.includes('fileId') && app.includes('pages/project.js'), 'file route missing');
    const editorSrc = read('scripts/project-editor-src/extensions.js');
    assert.match(editorSrc, /name: 'slide'/);
    assert.match(read('scripts/project-editor-src/entry.js'), /kind === 'slides'/);
    assert.match(read('public/vendor/project-editor/index.js'), /data-type":"slide"|data-type = "slide"|proj-slide/);
    assert.match(read('src/features/projects/export.js'), /toSlidesPdf/);
    assert.match(read('public/js/room/stage.js'), /key.startsWith\('project:'\)/);
    assert.match(read('public/js/room/room.js'), /renderProjectShare/);
    const page = read('public/js/pages/project.js');
    assert.match(page, /createKind\('slides'\)/);
    assert.match(page, /project-present-goto/);
    assert.match(page, /Move to trash|Trash/);
    assert.match(read('public/css/src/20-pages/projects.css'), /\.proj-files/);
    assert.match(read('public/css/src/20-pages/projects.css'), /\.proj-slide/);
  });
});

test('backfill, file CRUD, permissions, soft-delete restore, and slides presenter sync', { skip, timeout: 120000 }, async () => {
  const { boot, client, signupPayload, fundTestWallet } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const b = client(s.base);
    const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));
    const sa = await a.post('/api/signup', signupPayload({ phone: phone() }));
    const sb = await b.post('/api/signup', signupPayload({ phone: phone() }));
    assert.ok([200, 201].includes(sa.status), JSON.stringify(sa.body));
    assert.ok([200, 201].includes(sb.status), JSON.stringify(sb.body));
    const session = await a.get('/api/session');
    const ownerId = session.body.user && session.body.user.id;
    assert.ok(ownerId, JSON.stringify(session.body));

    const created = await a.post('/api/projects', { title: 'Deck work', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;

    const opened = await a.get(`/api/projects/${project.id}`);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.ok(Array.isArray(opened.body.files));
    assert.equal(opened.body.files.length, 1);
    assert.equal(opened.body.files[0].kind, 'doc');
    assert.ok(opened.body.file);
    assert.equal(opened.body.file.kind, 'doc');
    const docId = opened.body.file.id;

    // Idempotent backfill: a legacy project with snapshot text and no files is given one doc.
    const db = require('../db');
    const slug = 'legacyfile' + Math.random().toString(36).slice(2, 8);
    await db.q(
      `INSERT INTO projects (slug, title, description, visibility, owner_id, latest_snapshot_html, latest_snapshot_text)
       VALUES ($1,$2,'','private',$3,$4,$5)`,
      [slug, 'Legacy memo', ownerId, '<p>Recovered body</p>', 'Recovered body']
    );
    const { one } = require('../src/core/db');
    const legacy = await one('SELECT * FROM projects WHERE slug=$1', [slug]);
    assert.ok(legacy, 'legacy project inserted');
    await db.q(
      `INSERT INTO project_members (project_id, user_id, role, color) VALUES ($1,$2,'owner',$3)`,
      [legacy.id, ownerId, '#2563eb']
    );
    const before = await one('SELECT COUNT(*)::int AS n FROM project_files WHERE project_id=$1', [legacy.id]);
    assert.equal(Number(before.n) || 0, 0);
    const recovered = await a.get(`/api/projects/${legacy.id}`);
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.equal(recovered.body.files.length, 1);
    assert.equal(recovered.body.files[0].kind, 'doc');
    assert.match(recovered.body.file.text || recovered.body.file.html || '', /Recovered body/);
    const recoveredAgain = await a.get(`/api/projects/${legacy.id}`);
    assert.equal(recoveredAgain.body.files.length, 1, 'backfill must be idempotent');

    // CRUD
    const slides = await a.post(`/api/projects/${project.id}/files`, { kind: 'slides', title: 'Kickoff deck' });
    assert.equal(slides.status, 200, JSON.stringify(slides.body));
    assert.equal(slides.body.file.kind, 'slides');
    const slidesId = slides.body.file.id;
    const renamed = await a.patch(`/api/projects/${project.id}/files/${slidesId}`, { title: 'Opening deck', theme: 'dark' });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.file.title, 'Opening deck');
    assert.equal(renamed.body.file.theme, 'dark');

    const sheet = await a.post(`/api/projects/${project.id}/files`, { kind: 'sheet', title: 'Budget' });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
    const seed = JSON.parse(sheet.body.file.json);
    assert.equal(seed.rows, 100);

    const listed = await a.get(`/api/projects/${project.id}/files`);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.files.length, 3);

    const order = await a.post(`/api/projects/${project.id}/files/reorder`, { ids: [slidesId, sheet.body.file.id, docId] });
    assert.equal(order.status, 200, JSON.stringify(order.body));
    assert.deepEqual(order.body.files.map((f) => Number(f.id)), [slidesId, sheet.body.file.id, docId].map(Number));

    const snapHtml = '<section data-type="slide" data-layout="title" class="proj-slide"><h1>Hello</h1><p>One</p></section><section data-type="slide" data-layout="title-body" class="proj-slide"><h2>Two</h2><p>Second slide</p></section>';
    const snap = await a.post(`/api/projects/${project.id}/snapshot?file=${slidesId}`, { html: snapHtml, text: 'Hello\nOne\nTwo\nSecond slide' });
    assert.equal(snap.status, 200, JSON.stringify(snap.body));
    assert.equal(Number(snap.body.fileId), Number(slidesId));

    const token = await a.get(`/api/projects/${project.id}/collab-token?file=${slidesId}`);
    assert.equal(token.status, 200, JSON.stringify(token.body));
    assert.equal(token.body.document, `file:${slidesId}`);
    assert.equal(token.body.kind, 'slides');

    const pdfRes = await fetch(s.base + `/api/projects/${project.id}/export?format=pdf&file=${slidesId}`, { headers: { cookie: a.jar.header() } });
    assert.equal(pdfRes.status, 200, await pdfRes.clone().text().then((t) => t.slice(0, 200)).catch(() => String(pdfRes.status)));
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.slice(0, 5).toString(), '%PDF-');

    // Permissions: a signed-in non-member cannot list or edit files
    const forbidden = await b.post(`/api/projects/${project.id}/files`, { kind: 'doc' });
    assert.ok([401, 403].includes(forbidden.status), JSON.stringify(forbidden.body));
    const hidden = await b.get(`/api/projects/${project.id}/files`);
    assert.ok([401, 403].includes(hidden.status), JSON.stringify(hidden.body));

    // Soft-delete + restore
    const trashed = await a.del(`/api/projects/${project.id}/files/${sheet.body.file.id}`);
    assert.equal(trashed.status, 200, JSON.stringify(trashed.body));
    const afterTrash = await a.get(`/api/projects/${project.id}/files`);
    assert.equal(afterTrash.body.files.length, 2);
    assert.ok(!afterTrash.body.files.some((f) => Number(f.id) === Number(sheet.body.file.id)));
    const bin = await a.get(`/api/projects/${project.id}/files?trash=1`);
    assert.equal(bin.status, 200, JSON.stringify(bin.body));
    assert.ok(bin.body.files.some((f) => Number(f.id) === Number(sheet.body.file.id)));
    const restored = await a.post(`/api/projects/${project.id}/files/${sheet.body.file.id}/restore`, {});
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.ok(!restored.body.file.deletedAt);
    const afterRestore = await a.get(`/api/projects/${project.id}/files`);
    assert.ok(afterRestore.body.files.some((f) => Number(f.id) === Number(sheet.body.file.id)));

    // Cannot trash the last remaining file
    const leftover = (await a.get(`/api/projects/${project.id}/files`)).body.files;
    for (const f of leftover.slice(1)) {
      const d = await a.del(`/api/projects/${project.id}/files/${f.id}`);
      assert.equal(d.status, 200, JSON.stringify(d.body));
    }
    const last = leftover[0];
    const blocked = await a.del(`/api/projects/${project.id}/files/${last.id}`);
    assert.equal(blocked.status, 400, JSON.stringify(blocked.body));

    // Restore one slides file for presenter sync if we deleted it
    const trashList = (await a.get(`/api/projects/${project.id}/files?trash=1`)).body.files;
    const deck = trashList.find((f) => f.kind === 'slides') || leftover.find((f) => f.kind === 'slides');
    let liveDeck = leftover.find((f) => f.kind === 'slides');
    if (!liveDeck && deck) {
      const r = await a.post(`/api/projects/${project.id}/files/${deck.id}/restore`, {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      liveDeck = r.body.file;
    }
    if (!liveDeck) {
      const r = await a.post(`/api/projects/${project.id}/files`, { kind: 'slides', title: 'Sync deck' });
      liveDeck = r.body.file;
    }

    const scheduled = await a.post(`/api/projects/${project.id}/presentations`, {
      title: 'Kickoff walkthrough',
      startsAt: new Date(Date.now() + 3600000).toISOString(),
      fileId: liveDeck.id,
    });
    assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body));
    assert.equal(Number(scheduled.body.event.projectId), Number(project.id));
    assert.equal(Number(scheduled.body.event.projectFileId), Number(liveDeck.id));

    await fundTestWallet(s.base, a.jar.header(), 120);
    const live = await a.post('/api/create', {
      name: 'Deck share room',
      stage: true,
      participantName: 'Pat Owner',
    });
    assert.equal(live.status, 200, JSON.stringify(live.body));
    const shared = await a.post(`/api/meeting/${live.body.code}/project-share`, { projectId: project.id, fileId: liveDeck.id, mode: 'readonly' });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.equal(Number(shared.body.share.fileId), Number(liveDeck.id));
    assert.equal(shared.body.share.fileKind, 'slides');

    const stepped = await a.post(`/api/meeting/${live.body.code}/project-share/present`, { index: 1 });
    assert.equal(stepped.status, 200, JSON.stringify(stepped.body));
    assert.equal(Number(stepped.body.share.presentIndex), 1);
    const got = await a.get(`/api/meeting/${live.body.code}/project-share`);
    assert.equal(got.status, 200, JSON.stringify(got.body));
    assert.equal(Number(got.body.share.presentIndex), 1);
    assert.equal(Number(got.body.share.fileId), Number(liveDeck.id));
  } finally {
    await s.stop();
  }
});
