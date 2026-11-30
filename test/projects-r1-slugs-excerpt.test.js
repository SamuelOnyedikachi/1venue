'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

describe('project slugs, excerpts, and editor chrome', () => {
  it('ships migrations, random slugs, excerpt field, and editor UX', () => {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'migrations/sqlite/035_project_slugs_excerpts.sql')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'src/features/projects/migrations/20261130120000_project_slugs_excerpts.sql')));
    const sqlite = read('migrations/sqlite/035_project_slugs_excerpts.sql');
    assert.match(sqlite, /excerpt TEXT NOT NULL DEFAULT ''/);
    assert.match(sqlite, /project_slug_aliases/);
    assert.match(read('src/features/projects/data.js'), /uniqueRandomSlug/);
    assert.match(read('src/features/projects/data.js'), /ensureCanonicalSlug/);
    assert.match(read('src/features/projects/routes.js'), /\/excerpt/);
    assert.match(read('src/venue/ai.js'), /excerpt: \(text, title\)/);
    assert.match(read('src/venue/ai.js'), /case 'excerpt'/);
    assert.match(read('src/features/projects/routes.js'), /kind: 'summary'/);
    const editor = read('public/js/pages/project.js');
    assert.match(editor, /replace: true/);
    assert.match(editor, /Generate excerpt|Regenerate excerpt/);
    assert.match(editor, /requestFullscreen/);
    assert.match(editor, /proj-focus/);
    assert.match(editor, /proj-sticky/);
    assert.match(editor, /proj-invite-add/);
    assert.match(read('public/js/pages/projects.js'), /p\.excerpt \|\| p\.description/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /\.proj-sticky/);
    assert.match(css, /body\.proj-focus/);
    assert.match(css, /\.proj-invite-add/);
    assert.match(css, /max-height: calc\(100dvh/);
  });
});

test('new projects get 14-char slugs; aliases resolve reminted legacy slugs; excerpts use content', { skip, timeout: 90000 }, async () => {
  const { boot, client, signupPayload, fundTestWallet } = require('./helpers/server');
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

    const created = await a.post('/api/projects', { title: 'Launch plan', description: 'This old blurb must not appear in the excerpt.', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    assert.match(project.slug, /^[a-z0-9]{14}$/);
    assert.notEqual(project.slug, 'launch-plan');
    assert.ok('excerpt' in project);

    const other = await a.post('/api/projects', { title: 'Launch plan', description: 'Second', visibility: 'private' });
    assert.equal(other.status, 200, JSON.stringify(other.body));
    assert.match(other.body.project.slug, /^[a-z0-9]{14}$/);
    assert.notEqual(other.body.project.slug, project.slug);

    const renamed = await a.patch(`/api/projects/${project.id}`, { title: 'Brand new title' });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.project.slug, project.slug);
    assert.equal(renamed.body.project.title, 'Brand new title');

    const db = require('../db');
    await db.q('UPDATE projects SET slug=$2 WHERE id=$1', [project.id, 'legacy-launch-plan']);
    const reminted = await a.get(`/api/projects/legacy-launch-plan`);
    assert.equal(reminted.status, 200, JSON.stringify(reminted.body));
    const canon = reminted.body.project.slug;
    assert.match(canon, /^[a-z0-9]{14}$/);
    assert.notEqual(canon, 'legacy-launch-plan');

    const viaAlias = await a.get(`/api/projects/legacy-launch-plan`);
    assert.equal(viaAlias.status, 200, JSON.stringify(viaAlias.body));
    assert.equal(viaAlias.body.project.slug, canon);

    const viaCanon = await a.get(`/api/projects/${canon}`);
    assert.equal(viaCanon.status, 200, JSON.stringify(viaCanon.body));
    assert.equal(viaCanon.body.project.id, project.id);

    const emptyEx = await a.post(`/api/projects/${project.id}/excerpt`, {});
    assert.equal(emptyEx.status, 400, JSON.stringify(emptyEx.body));

    const snap = await a.post(`/api/projects/${project.id}/snapshot`, {
      html: '<p>Aurora meadows will host the pioneer butterfly survey next April. Volunteers will log wing patterns at dawn.</p>',
      text: 'Aurora meadows will host the pioneer butterfly survey next April. Volunteers will log wing patterns at dawn.',
    });
    assert.equal(snap.status, 200, JSON.stringify(snap.body));

    const denied = await b.post(`/api/projects/${project.id}/excerpt`, {});
    assert.ok(denied.status === 403 || denied.status === 401, JSON.stringify(denied.body));

    await fundTestWallet(s.base, a.jar.header(), 120);
    const excerpt = await a.post(`/api/projects/${project.id}/excerpt`, {});
    assert.equal(excerpt.status, 200, JSON.stringify(excerpt.body));
    assert.ok(excerpt.body.excerpt, JSON.stringify(excerpt.body));
    assert.match(excerpt.body.excerpt, /Aurora meadows|butterfly|pioneer/i);
    assert.doesNotMatch(excerpt.body.excerpt, /This old blurb/);
    assert.ok(excerpt.body.project.excerpt);
    assert.ok(excerpt.body.project.excerptGeneratedAt || excerpt.body.project.excerpt_generated_at);

    const listed = await a.get('/api/projects?q=butterfly');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const hit = (listed.body.projects || listed.body.items || []).find((p) => p.id === project.id);
    assert.ok(hit, 'search finds the project by excerpt: ' + JSON.stringify(listed.body));
    assert.match(hit.excerpt, /Aurora meadows|butterfly|pioneer/i);
  } finally {
    await s.stop();
  }
});
