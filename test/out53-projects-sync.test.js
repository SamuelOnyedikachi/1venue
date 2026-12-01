'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Y = require('yjs');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const ydoc = require('../src/features/projects/ydoc');
const { uncommittedDiff, normalizeText } = require('../src/features/projects/data');

describe('out53: no client seed into Yjs, uncommitted vs commit, avatars, badge', () => {
  it('seeds Yjs only on the server and never setContent into a collaborative doc', () => {
    const entry = read('scripts/project-editor-src/entry.js');
    assert.match(entry, /export async function createProjectEditor/);
    assert.match(entry, /await waitSynced\(provider\)/);
    assert.match(entry, /proj-doc-placeholder/);
    assert.match(entry, /if \(bindCollab\) return;/);
    assert.match(entry, /Never seed a live collaborative document/);
    // fillIfEmpty / setContent must not run on the collaborative path
    const bindStart = entry.indexOf('if (!bindCollab)');
    assert.ok(bindStart > 0);
    const bindBlock = entry.slice(bindStart, entry.indexOf('function destroy'));
    assert.match(bindBlock, /fillIfEmpty/);
    const elseCollab = entry.includes("provider.on('synced', fillIfEmpty)");
    assert.equal(elseCollab, false, 'editors must not setContent on synced');
    assert.match(read('src/features/projects/collab.js'), /async onLoadDocument/);
    assert.match(read('src/features/projects/collab.js'), /seedOrRepair/);
    assert.match(read('src/features/projects/ydoc.js'), /ydoc\.transact/);
    const page = read('public/js/pages/project.js');
    assert.match(page, /await createProjectEditor/);
    assert.match(page, /const isLive = !!\(edApi && edApi.provider\)/);
    assert.match(page, /if \(!isSheet && !isLive && snapshot\.html/);
    assert.match(page, /if \(canEdit && allowSave\) pushSnapshot/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.js\?v=101/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
  });

  it('compares uncommitted changes to the latest commit after normalizing', () => {
    const head = { plain_text: 'Line one\nLine two\n' };
    const clean = uncommittedDiff({ latest_snapshot_text: 'Line one\nLine two' }, head);
    assert.equal(clean.changes, 0);
    assert.equal(clean.additions, 0);
    assert.equal(clean.deletions, 0);
    const dirty = uncommittedDiff({ latest_snapshot_text: 'Line one\nLine two\nLine one\nLine two' }, head);
    assert.ok(dirty.changes > 0);
    assert.equal(normalizeText('  a  \n\n\nb  '), 'a\n\nb');
  });

  it('seeds an empty Y.Doc once and does not double content on reload', async () => {
    const html = '<p>Line one</p><p>Line two</p>';
    const text = 'Line one\nLine two';
    const d = new Y.Doc();
    const first = await ydoc.seedOrRepair(d, { html, text, commitHtml: html, commitText: text });
    assert.equal(first.seeded, true);
    assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(d)), text);
    const stored = Y.encodeStateAsUpdate(d);
    const d2 = new Y.Doc();
    Y.applyUpdate(d2, stored);
    const second = await ydoc.seedOrRepair(d2, { html, text, commitHtml: html, commitText: text });
    assert.equal(second.changed, false);
    assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(d2)), text);
  });

  it('repairs a document that is an exact 2x or 4x copy of the latest commit', async () => {
    const html = '<p>Line one</p><p>Line two</p>';
    const text = 'Line one\nLine two';
    const schema = await ydoc.editorSchema();
    const d = new Y.Doc();
    ydoc.fillFromHtml(d, schema, html + html);
    const r = await ydoc.seedOrRepair(d, {
      html: html + html,
      text: text + '\n' + text,
      commitHtml: html,
      commitText: text,
    });
    assert.equal(r.repaired, true);
    assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(d)), text);
    assert.equal(r.snapshotText, text);
  });

  it('shows profile images in presence and history, not initials when a photo is set', () => {
    const entry = read('scripts/project-editor-src/entry.js');
    assert.match(entry, /avatarUrl: u\.avatarUrl \|\| u\.avatar \|\| null/);
    assert.match(entry, /avatarUrl: user\.avatarUrl \|\| user\.avatar \|\| null/);
    const page = read('public/js/pages/project.js');
    assert.match(page, /avatar\(p\.name, p\.avatarUrl/);
    assert.doesNotMatch(page, /avatar\(p\.name, null/);
    assert.match(page, /avatar\(c\.author\.name, c\.author\.avatarUrl \|\| c\.author\.avatar_url/);
    const routes = read('src/features/projects/routes.js');
    assert.match(routes, /avatarUrl,/);
    assert.match(routes, /signToken\(\{[\s\S]*avatarUrl/);
    const data = read('src/features/projects/data.js');
    assert.match(data, /avatarUrl: row\.author_avatar/);
    assert.match(data, /avatarUrl: row\.avatar_url \|\| row\.author_avatar/);
  });

  it('shrinks the nav unread badge a little', () => {
    const css = read('public/css/src/10-components/messages-ui.css');
    assert.match(css, /\.nav-badge\s*\{[^}]*min-width:\s*14px/);
    assert.match(css, /\.nav-badge\s*\{[^}]*height:\s*14px/);
    assert.match(css, /\.nav-badge\s*\{[^}]*padding:\s*0 3px/);
    assert.match(css, /\.nav-badge\s*\{[^}]*font:\s*700 \.55rem\/1/);
  });
});

test('leave-and-return three times with two tabs does not duplicate content', { skip, timeout: 120000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const data = require('../src/features/projects/data');
  const s = await boot();
  try {
    const a = client(s.base);
    const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));
    const payload = signupPayload({ phone: phone(), displayName: 'Oluebube Ogb' });
    const signed = await a.post('/api/signup', payload);
    assert.ok([200, 201].includes(signed.status), JSON.stringify(signed.body));
    const me = await a.get('/api/session');
    const user = me.body.user || me.body;
    const avatarUrl = 'https://files.1venue.live/avatars/test-oo.png';
    const db = require('../db');
    await db.q('UPDATE users SET avatar_url=$2, display_name=$3 WHERE id=$1', [user.id, avatarUrl, 'Oluebube Ogb']);

    const created = await a.post('/api/projects', { title: 'Leave and return', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    const html = '<p>Line one</p><p>Line two</p>';
    const text = 'Line one\nLine two';
    assert.equal((await a.post(`/api/projects/${project.id}/snapshot`, { html, text })).status, 200);
    const committed = await a.post(`/api/projects/${project.id}/commits`, { message: 'Two lines', html, text });
    assert.equal(committed.status, 200, JSON.stringify(committed.body));
    assert.equal(committed.body.commit.author.avatarUrl, avatarUrl);

    const members = await a.get(`/api/projects/${project.id}/members`);
    assert.equal(members.status, 200);
    const meMember = (members.body.members || []).find((m) => Number(m.userId) === Number(user.id));
    assert.ok(meMember, 'owner should be a member');
    assert.equal(meMember.avatarUrl, avatarUrl);

    const tokenRes = await a.get(`/api/projects/${project.id}/collab-token`);
    assert.equal(tokenRes.status, 200, JSON.stringify(tokenRes.body));
    assert.equal(tokenRes.body.avatarUrl, avatarUrl);

    const history = await a.get(`/api/projects/${project.id}/commits`);
    assert.equal(history.body.commits[0].author.avatarUrl, avatarUrl);

    const clean = await a.get(`/api/projects/${project.id}/uncommitted`);
    assert.equal(clean.body.changes, 0, JSON.stringify(clean.body));

    // The server seeds a single Y.Doc once, then both tabs load that stored state.
    // Never seed two empty docs independently and merge them — that is what used to
    // duplicate content, and it is not how Hocuspocus loads a document.
    async function seedArgs() {
      const row = await data.ensureSnapshot(await data.getBySlugOrId(String(project.id)));
      const head = await data.latestCommit(project.id);
      return {
        html: row.latest_snapshot_html,
        text: row.latest_snapshot_text,
        commitHtml: head && head.html,
        commitText: head && head.plain_text,
      };
    }
    async function loadFromStore() {
      const doc = new Y.Doc();
      const buf = await data.loadDocument(project.id);
      if (buf) Y.applyUpdate(doc, Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
      const result = await ydoc.seedOrRepair(doc, await seedArgs());
      if (result.changed) await data.saveDocument(project.id, Buffer.from(Y.encodeStateAsUpdate(doc)));
      return { doc, result };
    }
    function sync(aDoc, bDoc) {
      Y.applyUpdate(bDoc, Y.encodeStateAsUpdate(aDoc));
      Y.applyUpdate(aDoc, Y.encodeStateAsUpdate(bDoc));
    }

    const first = await loadFromStore();
    assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(first.doc)), text);
    first.doc.destroy();
    let tabA = (await loadFromStore()).doc;
    let tabB = (await loadFromStore()).doc;
    sync(tabA, tabB);
    await data.saveDocument(project.id, Buffer.from(Y.encodeStateAsUpdate(tabA)));
    assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(tabA)), text);
    assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(tabB)), text);

    for (let i = 0; i < 3; i++) {
      await data.saveDocument(project.id, Buffer.from(Y.encodeStateAsUpdate(tabA)));
      tabA.destroy();
      tabB.destroy();
      tabA = (await loadFromStore()).doc;
      tabB = (await loadFromStore()).doc;
      assert.equal((await ydoc.seedOrRepair(tabA, await seedArgs())).seeded, undefined, `cycle ${i + 1} must not re-seed`);
      assert.equal((await ydoc.seedOrRepair(tabB, await seedArgs())).seeded, undefined);
      sync(tabA, tabB);
      await data.saveDocument(project.id, Buffer.from(Y.encodeStateAsUpdate(tabA)));
      assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(tabA)), text, `tab A cycle ${i + 1}`);
      assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(tabB)), text, `tab B cycle ${i + 1}`);
    }

    // Simulate the old client bug (snapshot merged into existing Yjs), then repair on load.
    const schema = await ydoc.editorSchema();
    ydoc.fillFromHtml(tabA, schema, html + html);
    await data.saveDocument(project.id, Buffer.from(Y.encodeStateAsUpdate(tabA)));
    await data.update(project.id, { html: html + html, text: text + '\n' + text });
    const broken = await a.get(`/api/projects/${project.id}`);
    // ensureSnapshot should have collapsed the snapshot against the commit
    assert.equal(broken.body.uncommitted.changes, 0, JSON.stringify(broken.body.uncommitted));
    const repaired = await loadFromStore();
    assert.equal(ydoc.normalizeText(ydoc.textFromYDoc(repaired.doc)), text);
    repaired.doc.destroy();
    tabA.destroy();
    tabB.destroy();

  } finally {
    await s.stop();
  }
});
