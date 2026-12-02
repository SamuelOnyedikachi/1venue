'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

describe('v105 templates, public projects, uncommitted privacy, chart pins', () => {
  it('bumps cache to ?v=105 and service worker to v119-2026-12-02', () => {
    const html = read('public/index.html');
    assert.match(html, /app\.css\?v=105/);
    assert.match(html, /app\.js\?v=105/);
    assert.match(html, /name="app-version" content="v119-2026-12-02"/);
    assert.match(html, /data-asset="80"/);
    assert.match(read('public/sw.js'), /VERSION = 'v119-2026-12-02'/);
  });

  it('shows the Templates group on wide screens and hides Present for view-only slides', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /anyWidth: true/);
    assert.match(page, /templatesBtn, mobileGroups, desk/);
    assert.match(page, /if \(!isEditorMobile\(\) && !\(g0 && g0\.anyWidth\)\) return/);
    assert.match(page, /if \(!canEdit\) \{\s*slideBar\.replaceChildren\(\);\s*slideBar\.hidden = true/s);
    assert.match(page, /class: 'icon-btn proj-present-btn'/);
    assert.doesNotMatch(page, /btn primary sm proj-present-btn/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /\.proj-ribbon \.rib-group\.on \{[\s\S]*box-shadow: none/);
    assert.doesNotMatch(css, /rib-group\.on \{[\s\S]*inset 0 0 0 1\.5px/);
    assert.match(css, /\.proj-rib-sub:not\(\[hidden\]\)/);
    assert.match(css, /grid-template-columns: minmax\(0, 1fr\) minmax\(104px, 38%\)/);
    assert.match(css, /aspect-ratio: 16 \/ 10/);
  });

  it('hides uncommitted UI for non-editors and omits it from editor-only APIs', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /let uncommitted = canEdit \? \(data\.uncommitted \|\| \{ changes: 0 \}\) : null/);
    assert.match(page, /if \(!canEdit\) \{\s*uncommittedSlot\.replaceChildren\(\)/s);
    const routes = read('src/features/projects/routes.js');
    assert.match(routes, /getAuthUser\(ctx\.req, ctx\.res\)/);
    assert.match(routes, /listProjects\(null,/);
    assert.match(routes, /if \(!ctxp\.canEdit\) throw httpError\(403, 'Editors only'\)/);
    assert.match(routes, /if \(ctxp\.canEdit\) \{[\s\S]*payload\.uncommitted/);
  });

  it('converts chart pixel positions to a cell anchor and back', async () => {
    const pin = await import(pathToFileURL(path.join(root, 'scripts/project-editor-src/sheet-chart-pin.js')).href);
    const colEdges = [40, 120, 200, 280];
    const rowEdges = [24, 48, 72, 96];
    const a = pin.anchorFromOffset(130, 50, colEdges, rowEdges);
    assert.equal(a.col, 1);
    assert.equal(a.row, 1);
    assert.equal(a.dx, 10);
    assert.equal(a.dy, 2);
    assert.deepEqual(pin.offsetFromAnchor(a, colEdges, rowEdges), { x: 130, y: 50 });

    const left = pin.anchorFromOffset(10, 10, colEdges, rowEdges);
    assert.equal(left.col, 0);
    assert.equal(left.row, 0);
    assert.equal(left.dx, -30);
    assert.equal(left.dy, -14);

    const last = pin.anchorFromOffset(300, 100, colEdges, rowEdges);
    assert.equal(last.col, 2);
    assert.equal(last.row, 2);

    const dropped = pin.anchorFromOffset(45, 80, colEdges, rowEdges);
    assert.equal(dropped.col, 0);
    assert.equal(dropped.row, 2);
    assert.equal(dropped.dx, 5);
    assert.equal(dropped.dy, 8);
    assert.deepEqual(pin.offsetFromAnchor(dropped, colEdges, rowEdges), { x: 45, y: 80 });
  });
});

test('uncommitted data is hidden from viewers and guests only see public projects', { skip, timeout: 90000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));
  try {
    const owner = client(s.base);
    const viewer = client(s.base);
    const guest = client(s.base);
    const op = signupPayload({ phone: phone(), displayName: 'Owner Five', username: 'ow' + Date.now().toString(36).slice(-6) });
    const vp = signupPayload({ phone: phone(), displayName: 'View Five', username: 'vi' + Date.now().toString(36).slice(-6) });
    const so = await owner.post('/api/signup', op);
    const sv = await viewer.post('/api/signup', vp);
    assert.ok([200, 201].includes(so.status), JSON.stringify(so.body));
    assert.ok([200, 201].includes(sv.status), JSON.stringify(sv.body));

    const pub = await owner.post('/api/projects', { title: 'Public catalog', description: 'Shown to everyone', visibility: 'public' });
    const priv = await owner.post('/api/projects', { title: 'Private vault', description: 'Members only', visibility: 'private' });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    assert.equal(priv.status, 200, JSON.stringify(priv.body));
    const publicSlug = pub.body.project.slug;
    const privateSlug = priv.body.project.slug;

    const listed = await guest.get('/api/projects');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const slugs = (listed.body.projects || []).map((p) => p.slug);
    assert.ok(slugs.includes(publicSlug), 'public project must appear for logged-out users');
    assert.ok(!slugs.includes(privateSlug), 'private project must not appear for logged-out users');
    const shown = (listed.body.projects || []).find((p) => p.slug === publicSlug);
    assert.ok(shown);
    assert.notEqual(shown.role, 'owner');
    assert.notEqual(shown.role, 'editor');
    assert.ok(shown.preview, 'preview payload is attached for thumbnails');

    const mine = await guest.get('/api/projects?filter=mine');
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.equal((mine.body.projects || []).length, 0);

    const snap = await owner.post(`/api/projects/${priv.body.project.id}/snapshot`, { html: '<p>Secret draft</p>', text: 'Secret draft' });
    assert.equal(snap.status, 200, JSON.stringify(snap.body));
    assert.ok(snap.body.uncommitted && snap.body.uncommitted.changes >= 1, JSON.stringify(snap.body.uncommitted));

    const asOwner = await owner.get(`/api/projects/${priv.body.project.id}`);
    assert.equal(asOwner.status, 200);
    assert.ok(asOwner.body.uncommitted, 'editors receive uncommitted counts');
    assert.ok(asOwner.body.uncommitted.changes >= 1);

    const addView = await owner.post(`/api/projects/${priv.body.project.id}/invites`, { username: vp.username, role: 'viewer' });
    assert.equal(addView.status, 200, JSON.stringify(addView.body));
    const token = addView.body.token || (addView.body.invite && addView.body.invite.token);
    const acc = await viewer.post(`/api/projects/invite/${token}/accept`, {});
    assert.equal(acc.status, 200, JSON.stringify(acc.body));

    const asViewer = await viewer.get(`/api/projects/${priv.body.project.id}`);
    assert.equal(asViewer.status, 200, JSON.stringify(asViewer.body));
    assert.equal(asViewer.body.canEdit, false);
    assert.equal(asViewer.body.uncommitted, undefined, 'viewers must not receive uncommitted payload');

    const commits = await viewer.get(`/api/projects/${priv.body.project.id}/commits`);
    assert.equal(commits.status, 200, JSON.stringify(commits.body));
    assert.equal(commits.body.uncommitted, undefined);

    const blocked = await viewer.get(`/api/projects/${priv.body.project.id}/uncommitted`);
    assert.equal(blocked.status, 403, JSON.stringify(blocked.body));

    const ownerUncommitted = await owner.get(`/api/projects/${priv.body.project.id}/uncommitted`);
    assert.equal(ownerUncommitted.status, 200, JSON.stringify(ownerUncommitted.body));
    assert.ok(ownerUncommitted.body.changes >= 1);
  } finally {
    await s.stop();
  }
});
