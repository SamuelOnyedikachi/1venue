'use strict';
// v113: save status sits before the globe; no-op / remote updates do not save;
// uncommitted counts and commits are per contributor.
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, client, signupPayload } = require('./helpers/server');

const skip = !process.env.DATABASE_URL && process.env.DB_DRIVER !== 'sqlite' ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

describe('v113 client: chrome order, no-op saves, per-user uncommitted', () => {
  it('puts Saved and the uncommitted pill before the globe, and hides them on mobile', () => {
    const page = read('public/js/pages/project.js');
    const right = page.slice(page.indexOf("class: 'proj-chrome-right'"), page.indexOf("class: 'proj-chrome-line1'"));
    assert.match(right, /chromeStatus/);
    assert.match(right, /uncommittedSlot/);
    assert.match(right, /visBadge/);
    assert.ok(right.indexOf('chromeStatus') < right.indexOf('uncommittedSlot'));
    assert.ok(right.indexOf('uncommittedSlot') < right.indexOf('visBadge'));
    assert.ok(right.indexOf('visBadge') < right.indexOf('presence'));
    const line2 = page.slice(page.indexOf("class: 'proj-chrome-line2'"), page.indexOf("class: 'proj-chrome' }, chromeLine1"));
    assert.doesNotMatch(line2, /chromeStatus|uncommittedSlot|visBadge/);
    assert.match(line2, /histBtn/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /\.proj-chrome-right/);
    assert.match(css, /@media \(max-width: 820px\)[\s\S]*\.proj-chrome-right \.proj-status/);
    assert.match(css, /@media \(max-width: 820px\)[\s\S]*display: none !important/);
    assert.match(css, /\[data-mode="uncommitted"\] \.proj-title/);
  });

  it('skips saves when content is unchanged or the update is remote', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /function contentKey/);
    assert.match(page, /key === lastSavedKey \|\| key === lastPushedKey/);
    assert.match(page, /local === false/);
    assert.match(page, /pushSnapshot\('', text, json, \{ local: true \}\)/);
    assert.match(page, /local !== false/);
    const entry = read('scripts/project-editor-src/entry.js');
    assert.match(entry, /getMeta\('y-sync'\)/);
    assert.match(entry, /isChangeOrigin/);
    assert.match(entry, /isUndoRedoOperation/);
    assert.match(entry, /local: false/);
    const sheet = read('scripts/project-editor-src/sheet.js');
    assert.match(sheet, /emit\(\{ silent: true \}\)/);
    assert.match(sheet, /if \(ev\.transaction && ev\.transaction\.local\) return/);
    const routes = read('src/features/projects/routes.js');
    assert.match(routes, /unchanged: true/);
    assert.match(routes, /sameSnapshot/);
    const html = read('public/index.html');
    assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 113);
    assert.match(read('public/sw.js'), /VERSION = 'v1(2[7-9]|[3-9]\d)-/);
  });
});

describe('v113 applyPatch keeps one user\'s edits off another\'s copy', () => {
  it('applies only the from→to delta onto a diverged base', () => {
    const { applyPatch, htmlPieces } = require('../src/features/projects/diff');
    assert.equal(applyPatch('A\nB', 'A\nB', 'A\nB\nC'), 'A\nB\nC');
    assert.equal(applyPatch('A\nB', 'A\nB\nC', 'A\nB\nC\nD'), 'A\nB\nD');
    assert.equal(applyPatch('Hello', 'Hello\nFrom B', 'Hello A\nFrom B'), 'Hello A');
    const from = '<p>Hello</p><p>From B</p>';
    const to = '<p>Hello A</p><p>From B</p>';
    const base = '<p>Hello</p>';
    assert.equal(applyPatch(base, from, to, htmlPieces), '<p>Hello A</p>');
  });
});

test('v113 uncommitted counts and commits are per contributor; no-op snapshot is unchanged', { skip, timeout: 90000 }, async (t) => {
  const s = await boot({ VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', REMINDER_WORKER: 'false', REPLAY_WORKER: 'false', MESSAGES_RETENTION_WORKER: 'false' });
  t.after(() => s.stop());
  const user = async () => {
    const c = client(s.base);
    const p = signupPayload();
    const r = await c.post('/api/signup', p);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    c.me = (await c.get('/api/session')).body.user;
    return c;
  };
  const owner = await user();
  const editor = await user();
  const created = await owner.post('/api/projects', { title: 'Per-user uncommitted', visibility: 'private' });
  assert.ok(created.status === 200 || created.status === 201, JSON.stringify(created.body));
  const project = created.body.project;
  const files = await owner.get(`/api/projects/${project.id}/files`);
  const fileId = files.body.files[0].id;

  const noop = await owner.post(`/api/projects/${project.id}/snapshot?file=${fileId}`, { html: files.body.files[0].html || '', text: files.body.files[0].text || '' });
  assert.equal(noop.status, 200, JSON.stringify(noop.body));
  assert.equal(noop.body.unchanged, true);
  assert.equal((noop.body.uncommitted && noop.body.uncommitted.changes) || 0, 0);

  const a1 = await owner.post(`/api/projects/${project.id}/snapshot?file=${fileId}`, { html: '<p>Owner line</p>', text: 'Owner line' });
  assert.equal(a1.status, 200, JSON.stringify(a1.body));
  assert.ok(!a1.body.unchanged, 'a real edit is not marked unchanged');
  assert.ok(a1.body.uncommitted && a1.body.uncommitted.changes >= 1, JSON.stringify(a1.body.uncommitted));

  const again = await owner.post(`/api/projects/${project.id}/snapshot?file=${fileId}`, { html: '<p>Owner line</p>', text: 'Owner line' });
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);
  assert.equal(again.body.uncommitted.changes, a1.body.uncommitted.changes);

  const inv = await owner.post(`/api/projects/${project.id}/invites`, { username: editor.me.username, role: 'editor' });
  assert.ok(inv.status === 200 || inv.status === 201, JSON.stringify(inv.body));
  const token = inv.body.token || (inv.body.invite && inv.body.invite.token);
  const acc = await editor.post(`/api/projects/invite/${token}/accept`, {});
  assert.ok(acc.status === 200 || acc.status === 201, JSON.stringify(acc.body));

  const asEditor = await editor.get(`/api/projects/${project.id}?file=${fileId}`);
  assert.equal(asEditor.status, 200, JSON.stringify(asEditor.body));
  assert.equal((asEditor.body.uncommitted && asEditor.body.uncommitted.changes) || 0, 0, 'a contributor who has not typed sees no uncommitted changes');

  const asOwner = await owner.get(`/api/projects/${project.id}?file=${fileId}`);
  assert.ok(asOwner.body.uncommitted && asOwner.body.uncommitted.changes >= 1);

  const blocked = await editor.post(`/api/projects/${project.id}/commits?file=${fileId}`, { message: 'Should not take the owner\'s draft' });
  assert.equal(blocked.status, 400, JSON.stringify(blocked.body));

  const b1 = await editor.post(`/api/projects/${project.id}/snapshot?file=${fileId}`, { html: '<p>Owner line</p><p>Editor line</p>', text: 'Owner line\nEditor line' });
  assert.equal(b1.status, 200, JSON.stringify(b1.body));
  assert.ok(b1.body.uncommitted && b1.body.uncommitted.changes >= 1, 'the editor sees only their own count');

  const ownerStill = await owner.get(`/api/projects/${project.id}/uncommitted?file=${fileId}`);
  const editorStill = await editor.get(`/api/projects/${project.id}/uncommitted?file=${fileId}`);
  assert.ok(ownerStill.body.changes >= 1);
  assert.ok(editorStill.body.changes >= 1);
  const ownerText = (ownerStill.body.lines || []).filter((l) => l.type === 'add').map((l) => l.text).join('\n');
  const editorText = (editorStill.body.lines || []).filter((l) => l.type === 'add').map((l) => l.text).join('\n');
  assert.match(ownerText, /Owner line/);
  assert.doesNotMatch(ownerText, /Editor line/);
  assert.match(editorText, /Editor line/);
  assert.doesNotMatch(editorText, /Owner line/);

  const committed = await owner.post(`/api/projects/${project.id}/commits?file=${fileId}`, { message: 'Owner draft only' });
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  const commitRow = await owner.get(`/api/projects/${project.id}/commits/${committed.body.commit.hash || committed.body.commit.id}?file=${fileId}`);
  assert.equal(commitRow.status, 200, JSON.stringify(commitRow.body));
  const committedText = ((commitRow.body.commit && (commitRow.body.commit.text || commitRow.body.commit.html)) || '') + '';
  assert.match(committedText, /Owner line/);
  assert.doesNotMatch(committedText, /Editor line/);

  const ownerAfter = await owner.get(`/api/projects/${project.id}?file=${fileId}`);
  assert.equal((ownerAfter.body.uncommitted && ownerAfter.body.uncommitted.changes) || 0, 0);
  const editorAfter = await editor.get(`/api/projects/${project.id}/uncommitted?file=${fileId}`);
  assert.ok(editorAfter.body.changes >= 1, 'the editor still has their own uncommitted work');
  const editorAdds = (editorAfter.body.lines || []).filter((l) => l.type === 'add').map((l) => l.text).join('\n');
  assert.match(editorAdds, /Editor line/);
  assert.doesNotMatch(editorAdds, /Owner line/);
});
