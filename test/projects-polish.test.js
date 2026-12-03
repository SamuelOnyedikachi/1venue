'use strict';
const { describe, it, test } = require('node:test');
// SQLite helper shares SQLITE_PATH per process; keep HTTP cases serial.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));

describe('project polish (invites, overlays, toolbars, import)', () => {
  it('ships revoke, fullscreen on documentElement, icon header, sheet toolbar, pages and Inter', () => {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'migrations/sqlite/039_project_invites_revoke.sql')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'src/features/projects/migrations/20261130160000_project_invites_revoke.sql')));
    assert.match(read('migrations/sqlite/039_project_invites_revoke.sql'), /revoked_at/);
    const invites = read('src/features/projects/invites.js');
    const data = read('src/features/projects/data.js');
    const routes = read('src/features/projects/routes.js');
    const page = read('public/js/pages/project.js');
    const ui = read('public/js/ui.js');
    const css = read('public/css/src/20-pages/projects.css');
    const ext = read('scripts/project-editor-src/extensions.js');
    const entry = read('scripts/project-editor-src/entry.js');
    assert.match(invites, /async function revoke/);
    assert.match(data, /revoked_at/);
    assert.match(data, /This invite is no longer valid/);
    assert.ok(routes.includes('/invites/') && routes.includes('/revoke'), 'revoke route missing');
    assert.match(routes, /files\/import/);
    assert.match(ui, /export function overlayHost/);
    assert.match(ui, /fullscreenElement/);
    assert.match(page, /document\.documentElement/);
    assert.match(page, /requestFullscreen/);
    assert.match(page, /headerAction\('history', 'History'/);
    assert.match(page, /headerAction\('upload', 'Import'/);
    assert.match(page, /headerAction\('download', 'Export'/);
    assert.doesNotMatch(page, /Import CSV/);
    assert.doesNotMatch(page, /html: icon\('history'.+'History'/);
    assert.match(page, /function buildSheetRibbon/);
    assert.match(page, /function changeVisibility/);
    assert.match(page, /function uniquePeople/);
    assert.match(page, /data-tip': 'Pending'/);
    assert.match(page, /data-tip': 'Revoke'/);
    assert.match(page, /Add slide/);
    assert.match(page, /insertSlide/);
    assert.match(ext, /\$from\.after\(depth\)/);
    assert.match(ext, /PagePagination/);
    assert.match(ext, /proj-page-gap/);
    assert.match(entry, /PagePagination/);
    assert.match(css, /proj-paper/);
    assert.match(css, /proj-page-skeleton/);
    // v115: Word-like pages by default; Web Layout hides the paper blocks.
    assert.match(css, /\.proj-page\[data-layout="web"\] > \.proj-papers \{ display: none; \}/);
    assert.match(css, /proj-present-btn/);
    assert.match(css, /icon-btn\.primary:hover/);
    assert.match(css, /fill: currentColor/);
    assert.match(page, /function showDocShell/);
    assert.match(page, /preparePageShell/);
    assert.match(page, /proj-present-btn/);
    assert.match(page, /'data-tip': 'Start meeting'/);
    assert.match(page, /function colorWell/);
    assert.match(page, /unsetColor/);
    assert.match(page, /unsetHighlight/);
    assert.match(page, /No colour/);
    assert.match(page, /Custom…/);
    assert.match(page, /overlayHost/);
    assert.match(page, /ic: 'globe'/);
    assert.match(page, /ic: 'lock'/);
    assert.match(css, /proj-color-pop/);
    assert.match(css, /proj-color-swatch\.is-clear/);
    assert.match(page, /'data-tip': 'Schedule presentation'/);
    assert.match(css, /proj-select/);
    assert.match(css, /font-family: Inter/);
    assert.doesNotMatch(css, /Calibri/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
  });
});

test('revoke invites and import files', { skip, timeout: 180000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const ed = client(s.base);
    const guest = client(s.base);
    const viewer = client(s.base);
    const ap = signupPayload({ phone: phone(), displayName: 'Pat Owner', username: 'own' + Date.now().toString(36).slice(-5) });
    const ep = signupPayload({ phone: phone(), displayName: 'Ed Itor', username: 'ed' + Date.now().toString(36).slice(-5) });
    const gp = signupPayload({ phone: phone(), displayName: 'Gemma Guest', username: 'gem' + Date.now().toString(36).slice(-5) });
    const vp = signupPayload({ phone: phone(), displayName: 'Vi Ewer', username: 'vi' + Date.now().toString(36).slice(-5) });
    const sa = await a.post('/api/signup', ap);
    const se = await ed.post('/api/signup', ep);
    const sg = await guest.post('/api/signup', gp);
    const sv = await viewer.post('/api/signup', vp);
    assert.ok([200, 201].includes(sa.status), JSON.stringify(sa.body));
    assert.ok([200, 201].includes(se.status), JSON.stringify(se.body));
    assert.ok([200, 201].includes(sg.status), JSON.stringify(sg.body));
    assert.ok([200, 201].includes(sv.status), JSON.stringify(sv.body));

    const created = await a.post('/api/projects', { title: 'Invite revoke', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;

    const addEd = await a.post(`/api/projects/${project.id}/invites`, { username: ep.username, role: 'editor' });
    assert.equal(addEd.status, 200, JSON.stringify(addEd.body));
    const edToken = addEd.body.token || (addEd.body.invite && addEd.body.invite.token);
    const accEd = await ed.post(`/api/projects/invite/${edToken}/accept`, {});
    assert.equal(accEd.status, 200, JSON.stringify(accEd.body));

    const addView = await a.post(`/api/projects/${project.id}/invites`, { username: vp.username, role: 'viewer' });
    const viewToken = addView.body.token || (addView.body.invite && addView.body.invite.token);
    const accView = await viewer.post(`/api/projects/invite/${viewToken}/accept`, {});
    assert.equal(accView.status, 200, JSON.stringify(accView.body));

    const issued = await a.post(`/api/projects/${project.id}/invites`, { username: gp.username, role: 'editor' });
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    const invite = issued.body.invite || issued.body;
    assert.ok(invite.id, JSON.stringify(issued.body));
    const token = issued.body.token || invite.token;

    const listed = await ed.get(`/api/projects/${project.id}/invites?status=pending`);
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.ok((listed.body.invites || []).some((i) => Number(i.id) === Number(invite.id)), JSON.stringify(listed.body));

    const viewerRevoke = await viewer.post(`/api/projects/${project.id}/invites/${invite.id}/revoke`, {});
    assert.equal(viewerRevoke.status, 403, JSON.stringify(viewerRevoke.body));

    const revoked = await ed.post(`/api/projects/${project.id}/invites/${invite.id}/revoke`, {});
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal((revoked.body.invite && revoked.body.invite.status) || 'revoked', 'revoked');

    const listed2 = await a.get(`/api/projects/${project.id}/invites?status=pending`);
    assert.equal(listed2.status, 200);
    assert.ok(!(listed2.body.invites || []).some((i) => Number(i.id) === Number(invite.id)), JSON.stringify(listed2.body));

    const accept = await guest.post(`/api/projects/invite/${token}/accept`, {});
    assert.ok(accept.status >= 400, JSON.stringify(accept.body));
    assert.match(String((accept.body && (accept.body.message || accept.body.error)) || ''), /no longer valid|not valid|revoked/i);
  } finally {
    await s.stop();
  }

  // Import (second boot after the first has closed)
  const s2 = await boot();
  try {
    const a = client(s2.base);
    const su = await a.post('/api/signup', signupPayload({ phone: phone(), displayName: 'Imp Orter' }));
    assert.ok([200, 201].includes(su.status), JSON.stringify(su.body));
    const created = await a.post('/api/projects', { title: 'Import pack', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    const opened = await a.get(`/api/projects/${project.id}`);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const original = (opened.body.files && opened.body.files[0]) || opened.body.file;

    const md = await a.post(`/api/projects/${project.id}/files/import`, {
      filename: 'notes.md',
      format: 'md',
      text: '# Hello\n\nImported **doc**.',
    });
    assert.equal(md.status, 200, JSON.stringify(md.body));
    assert.equal(md.body.created, true);
    assert.equal(md.body.file.kind, 'doc');
    assert.match(md.body.file.html, /<h1>Hello<\/h1>/);
    assert.match(md.body.file.html, /<strong>doc<\/strong>/);

    const csv = await a.post(`/api/projects/${project.id}/files/import`, {
      filename: 'grid.csv',
      format: 'csv',
      text: 'A,B\n1,2\n3,4',
    });
    assert.equal(csv.status, 200, JSON.stringify(csv.body));
    assert.equal(csv.body.file.kind, 'sheet');
    const grid = JSON.parse(csv.body.file.json);
    assert.equal(grid.data[0][0], 'A');
    assert.equal(grid.data[1][1], '2');

    const deck = await a.post(`/api/projects/${project.id}/files/import`, {
      filename: 'talk.json',
      format: 'json',
      text: JSON.stringify({ slides: [{ title: 'One', body: 'First point' }, { title: 'Two', body: 'Second' }] }),
    });
    assert.equal(deck.status, 200, JSON.stringify(deck.body));
    assert.equal(deck.body.file.kind, 'slides');
    assert.match(deck.body.file.html, /data-type="slide"/);
    assert.match(deck.body.file.html, /One/);
    assert.match(deck.body.file.html, /Second/);

    const targetId = original && original.id;
    assert.ok(targetId, 'expected a default document to replace');
    const replaced = await a.post(`/api/projects/${project.id}/files/import`, {
      filename: 'replace.txt',
      format: 'txt',
      text: 'Replaced body',
      replaceFileId: targetId,
    });
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
    assert.equal(replaced.body.created, false);
    assert.equal(Number(replaced.body.file.id), Number(targetId));
    assert.match(replaced.body.file.html, /Replaced body/);
    assert.match(replaced.body.file.text, /Replaced body/);
  } finally {
    await s2.stop();
  }
});
