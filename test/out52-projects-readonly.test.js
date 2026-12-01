'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const HTML = `<h1>Lagos Design Circle Conference</h1><p>A one-day gathering in Lagos.</p><table><tr><th>Block</th><th>Format</th></tr><tr><td>Opening keynote</td><td>Talk, 25 minutes</td></tr></table>`;

describe('read-only project snapshot, nav badge, and create plus', () => {
  it('does not attach Yjs for viewers and cache-busts the editor bundle', () => {
    const entry = read('scripts/project-editor-src/entry.js');
    assert.match(entry, /bindCollab = !!\(token && documentName && \(canEdit \|\| follow\)\)/);
    assert.ok(!entry.includes('applyLive'), 'viewers must not apply an empty live document over the snapshot');
    assert.match(entry, /content: bindCollab \? undefined : \(html \|\| ''\)/);
    const page = read('public/js/pages/project.js');
    assert.match(page, /vendor\/project-editor\/index\.js\?v=/);
    assert.match(page, /if \(canEdit\) \{/);
    assert.match(page, /doc\.innerHTML = snapshot\.html/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.js\?v=101/);
  });

  it('treats empty markup as meaningless and restores a snapshot from the latest commit', () => {
    const { meaningfulHtml } = require('../src/features/projects/data');
    assert.equal(meaningfulHtml(''), false);
    assert.equal(meaningfulHtml('<p></p>'), false);
    assert.equal(meaningfulHtml('<p><br></p>'), false);
    assert.equal(meaningfulHtml(HTML), true);
    const seed = read('src/features/seed/seed.js');
    assert.match(seed, /latest_snapshot_html/);
    assert.match(seed, /INSERT INTO project_commits/);
  });

  it('pins unread counts on the icon and thickens the create plus', () => {
    const app = read('public/js/app.js');
    assert.match(app, /class="nav-ic"/);
    assert.match(app, /stroke: 2\.5/);
    const live = read('public/js/messages/live.js');
    assert.match(live, /querySelector\('\.nav-ic'\) \|\| a\)\.append\(b\)/);
    const css = read('public/css/src/10-components/messages-ui.css');
    assert.match(css, /\.nav-ic\s*\{[^}]*position:\s*relative/);
    assert.match(css, /\.nav-badge\s*\{[^}]*position:\s*absolute/);
    assert.match(css, /box-shadow:\s*0 0 0 2px var\(--s1/);
    const shell = read('public/css/src/00-base/30-shell.css');
    assert.match(shell, /\.top-create \.ic[\s\S]{0,80}stroke-width:\s*2\.5/);
  });
});

test('viewers and guests see snapshot HTML, and a wiped snapshot is restored from history', { skip, timeout: 90000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const db = require('../db');
  const s = await boot();
  try {
    const a = client(s.base);
    const b = client(s.base);
    const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));
    assert.ok([200, 201].includes((await a.post('/api/signup', signupPayload({ phone: phone() }))).status));
    assert.ok([200, 201].includes((await b.post('/api/signup', signupPayload({ phone: phone() }))).status));

    const created = await a.post('/api/projects', { title: 'Lagos Design Circle — conference proposal', visibility: 'public' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    assert.equal((await a.post(`/api/projects/${project.id}/snapshot`, { html: HTML, text: 'Lagos Design Circle Conference' })).status, 200);
    const committed = await a.post(`/api/projects/${project.id}/commits`, {
      message: 'First draft of the conference proposal',
      html: HTML,
      text: 'Lagos Design Circle Conference',
    });
    assert.equal(committed.status, 200, JSON.stringify(committed.body));

    const emptySave = await a.post(`/api/projects/${project.id}/snapshot`, { html: '<p></p>', text: '' });
    assert.equal(emptySave.status, 200);
    assert.equal(emptySave.body.kept, true, 'empty autosave must not wipe a saved snapshot');
    const still = await b.get(`/api/projects/${project.slug}`);
    assert.equal(still.status, 200);
    assert.equal(still.body.canEdit, false);
    assert.match(still.body.project.latestSnapshotHtml || '', /Lagos Design Circle/);

    await db.q('UPDATE projects SET latest_snapshot_html=$1, latest_snapshot_text=$2 WHERE id=$3', ['', '', project.id]);
    const repaired = await b.get(`/api/projects/${project.slug}`);
    assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
    assert.equal(repaired.body.canEdit, false);
    assert.match(repaired.body.project.latestSnapshotHtml || '', /Opening keynote/, 'GET repairs a wiped snapshot from the latest commit');

    const anon = await fetch(s.base + `/api/projects/${project.slug}`);
    assert.equal(anon.status, 200);
    const body = await anon.json();
    assert.equal(body.canEdit, false);
    assert.match(body.project.latestSnapshotHtml || '', /Lagos Design Circle/);
  } finally {
    await s.stop();
  }
});

test('onAuthenticate uses the installed Hocuspocus connection payload and never throws for viewers', async () => {
  const types = read('node_modules/@hocuspocus/server/dist/packages/server/src/types.d.ts');
  assert.match(types, /export interface onAuthenticatePayload/);
  assert.match(types, /connection: ConnectionConfiguration/);
  assert.ok(!/connectionConfig/.test(types.split('export interface onAuthenticatePayload')[1].split('export interface')[0]), '2.15.2 payload uses connection, not connectionConfig');
  assert.match(read('node_modules/@hocuspocus/server/package.json'), /"version": "2\.15\.2"/);

  const { signToken, authenticate } = require('../src/features/projects/collab');
  const token = signToken({ projectId: 12, userId: 0, canEdit: false, name: 'Visitor', color: '#64748b' });
  const editorToken = signToken({ projectId: 12, userId: 4, canEdit: true, name: 'Adaeze', color: '#2563eb' });

  // Real 2.15.2 hook payload: { token, documentName, connection: { readOnly, requiresAuthentication, isAuthenticated } }
  const payload = {
    token,
    documentName: 'project:12',
    connection: { readOnly: false, requiresAuthentication: true, isAuthenticated: false },
  };
  const ctx = await authenticate(payload);
  assert.equal(payload.connection.readOnly, true);
  assert.equal(ctx.user.name, 'Visitor');
  assert.equal(ctx.user.id, 0);

  const edit = {
    token: editorToken,
    documentName: 'project:12',
    connection: { readOnly: false, requiresAuthentication: true, isAuthenticated: false },
  };
  await authenticate(edit);
  assert.equal(edit.connection.readOnly, false, 'editors stay writable');

  // Missing connection object must not throw (the production crash).
  await authenticate({ token, documentName: 'project:12' });
  await authenticate({ token, documentName: 'project:12', connection: undefined, connectionConfig: undefined });

  // Older connectionConfig name still works if present.
  const legacy = { token, documentName: 'project:12', connectionConfig: { readOnly: false } };
  await authenticate(legacy);
  assert.equal(legacy.connectionConfig.readOnly, true);
});
