'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

describe('projects editor, GitHub-style history, and meeting share', () => {
  it('wires routes, plan cap, collab, tools, and versions', () => {
    assert.match(read('src/lib/plans.js'), /'projects'/);
    assert.match(read('src/lib/plans.js'), /projects: 3/);
    assert.match(read('src/ws/hub.js'), /pathname === '\/collab'/);
    assert.match(read('src/lib/codes.js'), /'projects'/);
    assert.match(read('public/js/app.js'), /\/projects/);
    assert.match(read('public/js/app.js'), /pages\/project\.js/);
    assert.match(read('public/js/pages/profile.js'), /\['projects', 'Projects'/);
    assert.match(read('public/js/room/panels.js'), /\['projects', 'Projects'/);
    assert.match(read('public/js/room/tools.js'), /projects\(\) \{/);
    assert.match(read('public/js/pages/project.js'), /Commit changes/);
    assert.match(read('public/js/pages/project.js'), /uncommitted change/);
    assert.match(read('public/js/pages/project.js'), /Restore this version/);
    assert.match(read('src/features/projects/routes.js'), /\/restore/);
    assert.match(read('src/features/projects/routes.js'), /\/revert/);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'migrations/sqlite/034_projects.sql')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'src/features/projects/migrations/20261129010000_projects.sql')));
    assert.match(read('migrations/sqlite/034_projects.sql'), /description TEXT NOT NULL DEFAULT ''/);
    assert.match(read('migrations/sqlite/034_projects.sql'), /hash TEXT NOT NULL UNIQUE/);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/vendor/project-editor/index.js')));
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
    assert.match(read('public/index.html'), /app\.js\?v=101/);
  });

  it('diffs lines with GitHub-style +N/−N counts', () => {
    const { diffLines } = require('../src/features/projects/diff');
    const d = diffLines('hello\nworld', 'hello\nthere\nworld');
    assert.equal(d.additions, 1);
    assert.equal(d.deletions, 0);
    assert.deepEqual(d.lines.map((l) => l.type), ['equal', 'add', 'equal']);
    const d2 = diffLines('alpha\nbeta\ngamma', 'alpha\ngamma');
    assert.equal(d2.additions, 0);
    assert.equal(d2.deletions, 1);
  });

  it('paid plans have unlimited projects (cap 0)', () => {
    const plans = require('../src/lib/plans');
    const s = plans.envDefaults();
    assert.equal(plans.limitsFor(s, 'free').projects, 3);
    assert.equal(plans.limitsFor(s, 'pro').projects, 0);
    assert.equal(plans.limitsFor(s, 'business').projects, 0);
    assert.equal(plans.limitsFor(s, 'organisation').projects, 0);
  });
});

test('users can create, commit, compare, restore and export a project', { skip, timeout: 90000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const b = client(s.base);
    const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));
    const ap = signupPayload({ phone: phone() });
    const bp = signupPayload({ phone: phone() });
    const sa = await a.post('/api/signup', ap);
    const sb = await b.post('/api/signup', bp);
    assert.ok([200, 201].includes(sa.status), JSON.stringify(sa.body));
    assert.ok([200, 201].includes(sb.status), JSON.stringify(sb.body));

    const created = await a.post('/api/projects', { title: 'Launch plan', description: 'First draft', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    assert.equal(project.title, 'Launch plan');
    assert.equal(project.visibility, 'private');
    assert.ok(project.slug);

    const denied = await b.get(`/api/projects/${project.slug}`);
    assert.ok(denied.status === 403 || denied.status === 401, JSON.stringify(denied.body));

    const snap = await a.post(`/api/projects/${project.id}/snapshot`, { html: '<p>Hello world</p>', text: 'Hello world' });
    assert.equal(snap.status, 200, JSON.stringify(snap.body));
    assert.ok(snap.body.uncommitted.changes >= 1);

    const c1 = await a.post(`/api/projects/${project.id}/commits`, { message: 'First draft', description: 'Opening paragraph.', html: '<p>Hello world</p>', text: 'Hello world' });
    assert.equal(c1.status, 200, JSON.stringify(c1.body));
    assert.equal(c1.body.commit.message, 'First draft');
    assert.equal(c1.body.commit.description, 'Opening paragraph.');
    assert.equal(c1.body.commit.shortHash.length, 7);
    assert.ok(c1.body.commit.additions >= 1);

    const c2 = await a.post(`/api/projects/${project.id}/commits`, { message: 'Add a line', html: '<p>Hello world</p><p>Next step</p>', text: 'Hello world\nNext step' });
    assert.equal(c2.status, 200, JSON.stringify(c2.body));
    assert.ok(c2.body.commit.hash !== c1.body.commit.hash);
    assert.ok(c2.body.commit.additions >= 1);

    const detail = await a.get(`/api/projects/${project.id}/commits/${c2.body.commit.hash}`);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.ok(detail.body.diff.lines.some((l) => l.type === 'add'));
    assert.ok(detail.body.diff.additions >= 1);

    const cmp = await a.get(`/api/projects/${project.id}/compare?from=${c1.body.commit.hash}&to=${c2.body.commit.hash}`);
    assert.equal(cmp.status, 200, JSON.stringify(cmp.body));
    assert.equal(cmp.body.from.hash, c1.body.commit.hash);
    assert.equal(cmp.body.to.hash, c2.body.commit.hash);

    const restored = await a.post(`/api/projects/${project.id}/commits/${c1.body.commit.hash}/restore`, {});
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.match(restored.body.commit.message, /Restore/);
    assert.ok(restored.body.commit.hash !== c1.body.commit.hash);
    assert.equal(restored.body.text, 'Hello world');

    const history = await a.get(`/api/projects/${project.id}/commits`);
    assert.equal(history.status, 200);
    assert.ok(history.body.commits.length >= 3);

    const mdRes = await fetch(s.base + `/api/projects/${project.id}/export?format=md`, { headers: { cookie: a.jar.header() } });
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.match(mdText, /Launch plan/);

    const pub = await a.patch(`/api/projects/${project.id}`, { visibility: 'public' });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    const seen = await b.get(`/api/projects/${project.slug}`);
    assert.equal(seen.status, 200, JSON.stringify(seen.body));
    assert.equal(seen.body.canEdit, false);

    const join = await b.post(`/api/projects/${project.id}/join`, {});
    assert.equal(join.status, 200, JSON.stringify(join.body));
    const reqs = await a.get(`/api/projects/${project.id}/requests`);
    assert.equal(reqs.status, 200);
    assert.equal(reqs.body.requests.length, 1);
    const approve = await a.post(`/api/projects/${project.id}/requests/${reqs.body.requests[0].id}`, { action: 'approve' });
    assert.equal(approve.status, 200, JSON.stringify(approve.body));
    const asEditor = await b.get(`/api/projects/${project.slug}`);
    assert.equal(asEditor.status, 200);
    assert.equal(asEditor.body.canEdit, true);

    const inv = await a.post(`/api/projects/${project.id}/invites`, { role: 'viewer' });
    assert.equal(inv.status, 200, JSON.stringify(inv.body));
    assert.ok(inv.body.token);
    assert.match(inv.body.url, /\/p\/invite\//);
  } finally {
    await s.stop();
  }
});
