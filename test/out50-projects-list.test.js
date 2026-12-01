'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const TAGLINE = 'A document you can write, share live, and export to Word, PDF or Markdown.';

describe('projects list page, nav, and seed samples', () => {
  it('uses a Discover-style header with search and filters, and no tagline', () => {
    const page = read('public/js/pages/projects.js');
    assert.match(page, /dataset\.page = 'projects'/);
    assert.match(page, /class: 'dz-head'/);
    assert.match(page, /class: 'dz-title'/);
    assert.match(page, /icon\('fileText', \{ size: 22 \}\)/);
    assert.match(page, /Search projects\.\.\./);
    assert.match(page, /filterBar/);
    assert.match(page, /\['all', 'All'/);
    assert.match(page, /\['mine', 'Mine'/);
    assert.match(page, /\['shared', 'Shared with me'/);
    assert.match(page, /\['public', 'Public'/);
    assert.match(page, /Recently updated/);
    assert.match(page, /New project/);
    assert.ok(!page.includes(TAGLINE), 'list page must not show the tagline');
    assert.ok(!page.includes('Your plan includes'), 'plan cap copy stays in the create dialog, not the header');
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /grid-area:\s*actions/);
    assert.match(css, /"title search filters actions"/);
  });

  it('adds Projects to the header nav after Dashboard, and highlights /p/ routes', () => {
    const app = read('public/js/app.js');
    assert.match(
      app,
      /'\/dashboard', 'dashboard', 'Dashboard'\],\s*\['\/projects', 'fileText', 'Projects'\]/
    );
    assert.match(app, /path\.startsWith\('\/projects'\) \|\| path\.startsWith\('\/p\/'\)/);
    assert.match(app, /label: 'Projects', icon: 'fileText'/);
    assert.match(app, /class: 'bottomnav'[\s\S]*data-nav': '\/me'/);
    assert.ok(!/class: 'bottomnav'[\s\S]{0,900}data-nav': '\/projects'/.test(app), 'do not squeeze Projects into the five-item phone bar');
  });

  it('ships three idempotent public seed projects with real content', () => {
    const fix = read('src/features/seed/fixtures.js');
    assert.match(fix, /const PROJECTS = \[/);
    assert.match(fix, /slug: 'seed-event-plan'/);
    assert.match(fix, /slug: 'seed-meeting-minutes'/);
    assert.match(fix, /slug: 'seed-conference-proposal'/);
    assert.match(fix, /Sunday Praise Night/);
    assert.match(fix, /Meeting minutes template/);
    assert.match(fix, /Lagos Design Circle/);
    assert.match(fix, /module\.exports = \{[^}]*PROJECTS/);
    const seed = read('src/features/seed/seed.js');
    assert.match(seed, /for \(const \[i, proj\] of F\.PROJECTS\.entries\(\)\)/);
    assert.match(seed, /INSERT INTO projects/);
    assert.match(seed, /INSERT INTO project_commits/);
    assert.match(seed, /projects: F\.PROJECTS\.length/);
  });

  it('has no leftover tagline and bumps the cache version', () => {
    for (const rel of [
      'public/js/pages/projects.js',
      'public/js/pages/project.js',
      'public/js/app.js',
      'public/js/pages/upgrade.js',
      'src/lib/plans.js',
    ]) {
      const t = read(rel);
      assert.ok(!t.includes(TAGLINE), `tagline still in ${rel}`);
      assert.ok(!t.includes('A document you can write, share, and export'), `tagline variant still in ${rel}`);
    }
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
    assert.match(read('public/index.html'), /app\.js\?v=101/);
    assert.match(read('scripts/project-editor-src/entry.js'), /fillIfEmpty/);
    assert.match(read('scripts/project-editor-src/entry.js'), /setContent\(html, false\)/);
  });
});

test('list API searches, filters and sorts projects', { skip, timeout: 90000 }, async () => {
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

    const priv = await a.post('/api/projects', { title: 'Private launch notes', description: 'Internal draft', visibility: 'private' });
    assert.equal(priv.status, 200, JSON.stringify(priv.body));
    const pub = await a.post('/api/projects', { title: 'Open event plan', description: 'A public Sunday gathering outline', visibility: 'public' });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));

    const allA = await a.get('/api/projects?filter=all');
    assert.equal(allA.status, 200, JSON.stringify(allA.body));
    const titlesA = (allA.body.projects || []).map((p) => p.title);
    assert.ok(titlesA.includes('Private launch notes'));
    assert.ok(titlesA.includes('Open event plan'));

    const mine = await a.get('/api/projects?filter=mine');
    assert.deepEqual((mine.body.projects || []).map((p) => p.title).sort(), ['Open event plan', 'Private launch notes']);

    const sharedA = await a.get('/api/projects?filter=shared');
    assert.equal((sharedA.body.projects || []).length, 0);

    const allB = await b.get('/api/projects?filter=all');
    assert.equal(allB.status, 200);
    const titlesB = (allB.body.projects || []).map((p) => p.title);
    assert.ok(titlesB.includes('Open event plan'), 'public projects appear in All');
    assert.ok(!titlesB.includes('Private launch notes'), 'private projects stay hidden from others');

    const pubB = await b.get('/api/projects?filter=public');
    assert.ok((pubB.body.projects || []).some((p) => p.title === 'Open event plan'));
    assert.ok(!(pubB.body.projects || []).some((p) => p.title === 'Private launch notes'));

    const search = await b.get('/api/projects?q=' + encodeURIComponent('Sunday gathering'));
    assert.ok((search.body.projects || []).some((p) => p.title === 'Open event plan'), 'search matches description');
    const miss = await b.get('/api/projects?q=zzzz-no-such-project');
    assert.equal((miss.body.projects || []).length, 0);

    const newest = await a.get('/api/projects?filter=mine&sort=newest');
    assert.equal(newest.status, 200);
    const newestTitles = (newest.body.projects || []).map((p) => p.title);
    assert.equal(newestTitles[0], 'Open event plan', 'newest sorts by created_at');

    const join = await b.post(`/api/projects/${pub.body.project.id}/join`, {});
    assert.equal(join.status, 200, JSON.stringify(join.body));
    const reqs = await a.get(`/api/projects/${pub.body.project.id}/requests`);
    assert.equal(reqs.status, 200);
    const approve = await a.post(`/api/projects/${pub.body.project.id}/requests/${reqs.body.requests[0].id}`, { action: 'approve' });
    assert.equal(approve.status, 200, JSON.stringify(approve.body));

    const sharedB = await b.get('/api/projects?filter=shared');
    assert.ok((sharedB.body.projects || []).some((p) => p.title === 'Open event plan'), 'approved editor sees it under Shared with me');
    const mineB = await b.get('/api/projects?filter=mine');
    assert.ok(!(mineB.body.projects || []).some((p) => p.title === 'Open event plan'));
  } finally {
    await s.stop();
  }
});
