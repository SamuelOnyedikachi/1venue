'use strict';
// Note-style comments, Ctrl+S save and commit (with suggested message), live project events,
// file ownership and visibility, and project call moderation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { boot, client, signupPayload } = require('./helpers/server');

const skip = !process.env.DATABASE_URL && process.env.DB_DRIVER !== 'sqlite' ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const LK = { LIVEKIT_URL: 'ws://127.0.0.1:9', LIVEKIT_API_KEY: 'testkey', LIVEKIT_API_SECRET: 'testsecret-testsecret-testsecret-1234' };

test('client: hairline comment marks, notes sidebar, Ctrl+S, live events, one white doc sheet, moderation UI', () => {
  const page = read('public/js/pages/project.js');
  const css = read('public/css/src/20-pages/projects.css');
  // Comments: no yellow fill; underline only for open comments; delete removes the mark.
  assert.doesNotMatch(css, /proj-comment-mark \{ background: rgba\(250, 204, 21/);
  assert.match(css, /text-decoration-thickness: \.5px/);
  assert.match(page, /function paintCommentMarks/);
  assert.match(page, /filter\(\(c\) => !c\.resolved && c\.markId\)/);
  assert.match(page, /edApi\.removeComment\(c\.markId\)/);
  assert.match(read('scripts/project-editor-src/entry.js'), /function removeComment\(id\)/);
  // Click commented text -> filtered sidebar with a back chevron; click a note -> scroll to its text.
  assert.match(page, /commentFocus = live/);
  assert.match(page, /'data-tip': 'All comments'/);
  assert.match(page, /function jumpToComment/);
  assert.match(page, /scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/);
  // Notes layout: name + time + icon-only actions, one-line quote, then the comment; no avatar.
  const notes = page.slice(page.indexOf('async function paintComments'), page.indexOf('function paintTab'));
  assert.doesNotMatch(notes, /avatar\(/);
  for (const k of ['pc-name', 'pc-time', 'pc-acts', 'pc-quote', 'pc-body', "'Resolve'", "'Reopen'", "'Delete'"]) assert.ok(notes.includes(k), k);
  assert.match(css, /\.pc-quote \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis/);
  // Ctrl/Cmd+S: prevent the browser dialog, save now, then commit with a suggested message; history opens after.
  assert.match(page, /e\.ctrlKey \|\| e\.metaKey/);
  assert.match(page, /e\.preventDefault\(\);\s*if \(embed \|\| presenting\) return;/);
  assert.match(page, /async function saveNow/);
  assert.match(page, /key === lastSavedKey\) return false/);
  assert.match(page, /\/commit-message/);
  assert.match(page, /openSide\('history'\)/);
  // Live updates over the user socket.
  assert.match(page, /liveBus\.addEventListener\('project-event'/);
  assert.match(page, /liveBus\.removeEventListener\('project-event'/);
  // Docs: one continuous white sheet, no pagination.
  assert.doesNotMatch(read('scripts/project-editor-src/entry.js'), /extensions\.push\(PagePagination\)/);
  assert.match(css, /\.proj-page > \.proj-papers, \.proj-app\[data-kind="doc"\] \.proj-page-gap \{ display: none !important; \}/);
  // File menu: visibility options with icons, rename/delete only when allowed.
  assert.match(page, /f\.canSetVisibility/);
  assert.match(page, /canEdit && f\.canDelete/);
  assert.match(page, /contributors: \{ icon: 'users'/);
  // Call moderation UI.
  const call = read('public/js/messages/call.js');
  assert.match(call, /\/moderate`/);
  assert.match(call, /'Mute everyone else'/);
  assert.match(call, /call-removed/);
  assert.match(call, /call-muted/);
  const html = read('public/index.html');
  assert.equal((html.match(/app\.css\?v=(\d+)/) || [])[1], '114');
  assert.match(read('public/sw.js'), /VERSION = 'v128-/);
});

test('commit message fallback summarises only the given diff', () => {
  const { heuristic, parseAi } = require('../src/features/projects/commit-message');
  const r = heuristic({ file: { title: 'Plan' }, diff: { lines: [{ type: 'add', text: 'Budget is 20k' }, { type: 'equal', text: 'Intro' }] } });
  assert.equal(r.source, 'heuristic');
  assert.match(r.message, /Budget is 20k/);
  assert.match(r.description, /- Added: Budget is 20k/);
  assert.ok(r.message.length <= 72);
  const mixed = heuristic({ file: { title: 'Plan' }, diff: { lines: [{ type: 'add', text: 'a' }, { type: 'add', text: 'b' }, { type: 'del', text: 'c' }] } });
  assert.match(mixed.message, /Update Plan: 2 additions, 1 removal/);
  assert.deepEqual(parseAi('Sure! {"message":"Add budget.","description":"- Budget"}'), { message: 'Add budget', description: '- Budget' });
  assert.equal(parseAi('no json'), null);
});

test('file ownership, visibility, live events, commit suggestion and call moderation (server)', { skip, timeout: 120000 }, async (t) => {
  const s = await boot({ ...LK, CALL_SWEEP: 'false', CALL_RING_TIMEOUT_MS: '30000', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', REMINDER_WORKER: 'false', REPLAY_WORKER: 'false', MESSAGES_RETENTION_WORKER: 'false' });
  t.after(() => s.stop());
  const user = async () => {
    const c = client(s.base); const p = signupPayload();
    assert.equal((await c.post('/api/signup', p)).status, 201);
    c.me = (await c.get('/api/session')).body.user; return c;
  };
  const owner = await user(); const alice = await user(); const bob = await user();
  const created = await owner.post('/api/projects', { title: 'Ownership', visibility: 'private' });
  const project = created.body.project;
  for (const who of [alice, bob]) {
    const inv = await owner.post(`/api/projects/${project.id}/members`, { username: who.me.username, role: 'editor' });
    assert.equal(inv.status, 200, JSON.stringify(inv.body));
    assert.equal((await who.post(`/api/projects/invites/${inv.body.invite.id}/accept`)).status, 200);
  }

  // Bob listens on his user socket.
  const events = [];
  const ws = new WebSocket(s.base.replace('http', 'ws') + '/ws/me', { headers: { cookie: bob.jar.header(), origin: s.base } });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  ws.on('message', (d) => { try { const m = JSON.parse(String(d)); if (m.type === 'project-event') events.push(m); } catch (_) {} });
  t.after(() => { try { ws.close(); } catch (_) {} });
  const waitFor = async (pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const hit = events.find(pred); if (hit) return hit; await new Promise((r) => setTimeout(r, 30)); } return null; };

  await t.test('files belong to their creator; only the owner or creator can rename, delete, or change visibility', async () => {
    const mk = await alice.post(`/api/projects/${project.id}/files`, { kind: 'doc', title: 'Alice notes' });
    assert.equal(mk.status, 200, JSON.stringify(mk.body));
    const f = mk.body.file;
    assert.equal(f.createdBy, alice.me.id);
    assert.equal(f.visibility, 'public');
    assert.equal(f.canDelete, true);
    const ev = await waitFor((m) => m.kind === 'file-created' && m.fileId === f.id);
    assert.ok(ev, 'bob sees the new file live');
    assert.equal(ev.projectId, Number(project.id));

    const bobView = (await bob.get(`/api/projects/${project.id}/files`)).body.files.find((x) => x.id === f.id);
    assert.equal(bobView.canDelete, false); assert.equal(bobView.canRename, false); assert.equal(bobView.canSetVisibility, false);
    assert.equal((await bob.del(`/api/projects/${project.id}/files/${f.id}`)).status, 403, 'another contributor cannot delete it');
    assert.equal((await bob.patch(`/api/projects/${project.id}/files/${f.id}`, { title: 'Hijacked' })).status, 403);
    assert.equal((await bob.patch(`/api/projects/${project.id}/files/${f.id}`, { visibility: 'private' })).status, 403);
    assert.equal((await bob.patch(`/api/projects/${project.id}/files/${f.id}`, { theme: 'dark' })).status, 200, 'theme stays open to editors');
    assert.equal((await bob.patch(`/api/projects/${project.id}/files/${f.id}`, { html: '<p>x</p>' })).body.file.html, f.html, 'PATCH cannot overwrite content');

    // The owner can change visibility of any file; the creator can rename.
    assert.equal((await owner.patch(`/api/projects/${project.id}/files/${f.id}`, { visibility: 'contributors' })).status, 200);
    assert.equal((await alice.patch(`/api/projects/${project.id}/files/${f.id}`, { title: 'Alice plan' })).status, 200);
    assert.equal((await alice.patch(`/api/projects/${project.id}/files/${f.id}`, { visibility: 'secret' })).status, 400);

    // Private: only Alice and the owner see it; for Bob it does not exist.
    assert.equal((await alice.patch(`/api/projects/${project.id}/files/${f.id}`, { visibility: 'private' })).status, 200);
    assert.ok(await waitFor((m) => m.kind === 'file-updated' && m.fileId === f.id), 'bob is told to refresh his list');
    assert.ok(!(await bob.get(`/api/projects/${project.id}/files`)).body.files.some((x) => x.id === f.id));
    assert.equal((await bob.get(`/api/projects/${project.id}/files/${f.id}`)).status, 404);
    assert.equal((await bob.get(`/api/projects/${project.id}?file=${f.id}`)).status, 404);
    assert.equal((await bob.post(`/api/projects/${project.id}/snapshot?file=${f.id}`, { html: '<p>x</p>', text: 'x' })).status, 404);
    assert.equal((await bob.get(`/api/projects/${project.id}/collab-token?file=${f.id}`)).status, 404);
    assert.ok((await owner.get(`/api/projects/${project.id}/files`)).body.files.some((x) => x.id === f.id), 'owner sees private files');
    const page = await bob.get(`/api/projects/${project.id}`);
    assert.ok(!(page.body.files || []).some((x) => x.id === f.id));

    // Bob's own file: he can delete it; the owner can delete anyone's.
    const bf = (await bob.post(`/api/projects/${project.id}/files`, { kind: 'doc', title: 'Bob draft' })).body.file;
    assert.equal((await alice.del(`/api/projects/${project.id}/files/${bf.id}`)).status, 403);
    assert.equal((await bob.del(`/api/projects/${project.id}/files/${bf.id}`)).status, 200);
    assert.equal((await alice.post(`/api/projects/${project.id}/files/${bf.id}/restore`)).status, 403);
    assert.equal((await owner.post(`/api/projects/${project.id}/files/${bf.id}/restore`)).status, 200);
    assert.equal((await owner.del(`/api/projects/${project.id}/files/${f.id}`)).status, 200, 'owner deletes any file');
  });

  await t.test('comments and commits are pushed live; Ctrl+S suggestion covers only my changes', async () => {
    const files = (await owner.get(`/api/projects/${project.id}/files`)).body.files;
    const fid = files[0].id;
    const c = await alice.post(`/api/projects/${project.id}/comments?file=${fid}`, { markId: 'mk1', quote: 'Hello', body: 'Looks good' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.ok(await waitFor((m) => m.kind === 'comment-added' && m.fileId === fid));
    await owner.post(`/api/projects/${project.id}/comments/${c.body.comment.id}/resolve`, { resolved: true });
    assert.ok(await waitFor((m) => m.kind === 'comment-resolved'));
    await alice.del(`/api/projects/${project.id}/comments/${c.body.comment.id}`);
    assert.ok(await waitFor((m) => m.kind === 'comment-deleted'));

    const none = await alice.post(`/api/projects/${project.id}/commit-message?file=${fid}`, {});
    assert.equal(none.status, 200); assert.equal(none.body.source, 'none');
    await alice.post(`/api/projects/${project.id}/snapshot?file=${fid}`, { html: '<p>Alice adds the budget</p>', text: 'Alice adds the budget' });
    await bob.post(`/api/projects/${project.id}/snapshot?file=${fid}`, { html: '<p>Alice adds the budget</p><p>Bob adds risks</p>', text: 'Alice adds the budget\nBob adds risks' });
    const sug = await alice.post(`/api/projects/${project.id}/commit-message?file=${fid}`, {});
    assert.equal(sug.status, 200, JSON.stringify(sug.body));
    assert.equal(sug.body.source, 'heuristic', 'AI_MOCK falls back to a diff summary');
    assert.match(sug.body.message + sug.body.description, /budget/);
    assert.doesNotMatch(sug.body.message + sug.body.description, /risks/, 'never describes another contributor’s edits');
    assert.equal((await bob.post(`/api/projects/${project.id}/commit-message?file=${fid}`, {})).status, 200);
    const cm = await alice.post(`/api/projects/${project.id}/commits?file=${fid}`, { message: sug.body.message, description: sug.body.description });
    assert.equal(cm.status, 200, JSON.stringify(cm.body));
    assert.equal(cm.body.uncommitted.changes, 0);
    assert.ok(await waitFor((m) => m.kind === 'committed' && m.fileId === fid));
  });

  await t.test('only the owner and the call starter can mute or remove; the starter cannot moderate the owner', async () => {
    const convId = (await owner.get(`/api/projects/${project.id}/chat`)).body.conversationId;
    const st = await alice.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio', ring: [bob.me.id, owner.me.id] });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    const id = st.body.call.id;
    assert.deepEqual([...st.body.call.moderatorIds].sort(), [owner.me.id, alice.me.id].sort());
    assert.equal((await bob.post(`/api/messages/calls/${id}/accept`)).status, 200);
    assert.equal((await owner.post(`/api/messages/calls/${id}/accept`)).status, 200);
    const M = (who, body) => who.post(`/api/messages/calls/${id}/moderate`, body);
    assert.equal((await M(bob, { action: 'mute', userId: alice.me.id })).status, 403, 'a regular member cannot mute');
    assert.equal((await M(bob, { action: 'mute-all' })).status, 403);
    assert.equal((await M(alice, { action: 'mute', userId: owner.me.id })).status, 403, 'starter cannot mute the owner');
    assert.equal((await M(alice, { action: 'mute', userId: alice.me.id })).status, 400);
    assert.equal((await M(alice, { action: 'shout', userId: bob.me.id })).status, 400);
    const mu = await M(alice, { action: 'mute', userId: bob.me.id });
    assert.equal(mu.status, 200, JSON.stringify(mu.body));
    assert.deepEqual(mu.body.targets, [bob.me.id]);
    const all = await M(alice, { action: 'mute-all' });
    assert.deepEqual(all.body.targets, [bob.me.id], 'mute everyone skips the owner when the starter does it');
    const allOwner = await M(owner, { action: 'mute-all' });
    assert.deepEqual([...allOwner.body.targets].sort(), [alice.me.id, bob.me.id].sort());
    const rm = await M(owner, { action: 'remove', userId: bob.me.id });
    assert.equal(rm.status, 200, JSON.stringify(rm.body));
    const live = (await owner.get(`/api/projects/${project.id}/chat`)).body.call;
    assert.ok(live && !live.participants.some((p) => p.userId === bob.me.id && p.state === 'joined'), 'removed person is off the call');
    assert.equal((await M(owner, { action: 'mute', userId: bob.me.id })).status, 404);
    assert.equal((await M(bob, { action: 'mute', userId: alice.me.id })).status, 403, 'removed people must rejoin first');
    await owner.post(`/api/messages/calls/${id}/end`);
  });
});
