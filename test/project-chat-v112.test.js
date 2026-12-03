'use strict';
// v112: desktop project chat pushes the editor aside; C toggles it; only the owner (if on the call)
// or the starter (if the owner is not) can end a project call for everyone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot, client, signupPayload } = require('./helpers/server');

const skip = !process.env.DATABASE_URL && process.env.DB_DRIVER !== 'sqlite' ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
const root = path.join(__dirname, '..');
const LK = { LIVEKIT_URL: 'ws://127.0.0.1:9', LIVEKIT_API_KEY: 'testkey', LIVEKIT_API_SECRET: 'testsecret-testsecret-testsecret-1234' };

test('v112 client: push column, Chat (C) shortcut, leave vs end-for-everyone', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const pc = read('public/js/pages/project-chat.js');
  assert.match(pc, /CHAT_TIP = 'Chat \(C\)'/);
  assert.match(pc, /e\.key !== 'c' && e\.key !== 'C'/);
  assert.match(pc, /ctrlKey \|\| e\.metaKey \|\| e\.altKey/);
  assert.match(pc, /typingTarget/);
  assert.match(pc, /isContentEditable/);
  assert.match(pc, /jexcel/);
  assert.match(pc, /ProseMirror/);
  assert.match(pc, /classList\.add\('has-pchat'\)/);
  assert.match(pc, /is-push/);
  assert.match(pc, /dispatchEvent\(new Event\('resize'\)\)/, 'editors relayout after the column animates');
  assert.match(pc, /is-sheet/, 'mobile stays a sheet');
  const css = read('public/css/src/20-pages/project-chat.css');
  assert.match(css, /\.pchat-dock\.is-push/);
  assert.match(css, /\.proj-app\.has-pchat/);
  assert.doesNotMatch(css, /\.pchat-dock\.is-push[^{]*\{[^}]*position:\s*fixed/, 'the desktop column is not an overlay');
  const call = read('public/js/messages/call.js');
  assert.match(call, /End call for everyone/);
  assert.match(call, /\/calls\/\$\{id\}\/end/);
  assert.match(call, /'data-tip': 'Leave'/);
  const html = read('public/index.html');
  const ver = Number((html.match(/app\.css\?v=(\d+)/) || [])[1] || 0);
  assert.ok(ver >= 112, 'cache-bust is v112 or later, got ' + ver);
  assert.match(read('public/sw.js'), /VERSION = 'v12[6-9]-|VERSION = 'v1[3-9]\d-/);
});

test('v112 end-for-everyone is enforced on the server', { skip, timeout: 90000 }, async (t) => {
  const s = await boot({ ...LK, CALL_SWEEP: 'false', CALL_RING_TIMEOUT_MS: '30000', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', REMINDER_WORKER: 'false', REPLAY_WORKER: 'false', MESSAGES_RETENTION_WORKER: 'false' });
  t.after(() => s.stop());
  const user = async (label) => {
    const c = client(s.base); const p = signupPayload();
    assert.equal((await c.post('/api/signup', p)).status, 201);
    c.me = (await c.get('/api/session')).body.user; c.label = label; return c;
  };
  const [owner, starter, other] = [await user('owner'), await user('starter'), await user('other')];
  const created = await owner.post('/api/projects', { title: 'End-call rules', visibility: 'private' });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const project = created.body.project;
  const join = async (who) => {
    const inv = await owner.post(`/api/projects/${project.id}/members`, { username: who.me.username, role: 'editor' });
    assert.equal(inv.status, 200, JSON.stringify(inv.body));
    assert.equal((await who.post(`/api/projects/invites/${inv.body.invite.id}/accept`)).status, 200);
  };
  await join(starter); await join(other);
  const convId = (await owner.get(`/api/projects/${project.id}/chat`)).body.conversationId;

  await t.test('starter can end the call when the owner is not on it; a third person cannot', async () => {
    const st = await starter.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio', ring: [other.me.id] });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    const id = st.body.call.id;
    assert.equal(st.body.call.canEndUserId, starter.me.id, 'starter is the only one on the call');
    assert.equal((await other.post(`/api/messages/calls/${id}/accept`)).status, 200);
    assert.equal((await other.post(`/api/messages/calls/${id}/end`)).status, 403, 'a regular member cannot end it for everyone');
    assert.equal((await starter.post(`/api/messages/calls/${id}/end`)).status, 200, 'starter ends it for everyone while the owner is away');
    assert.equal((await other.get(`/api/projects/${project.id}/chat`)).body.call, null);
    const st2 = await starter.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio', ring: [other.me.id] });
    assert.equal(st2.status, 201, JSON.stringify(st2.body));
    const id2 = st2.body.call.id;
    assert.equal((await other.post(`/api/messages/calls/${id2}/accept`)).status, 200);
    // Starter leaves, owner is not present: the call continues.
    assert.equal((await starter.post(`/api/messages/calls/${id2}/leave`)).status, 200);
    const live = (await other.get(`/api/projects/${project.id}/chat`)).body.call;
    assert.ok(live && live.id === id2 && live.state !== 'ended', 'call continues after the starter leaves');
    assert.equal(live.canEndUserId, null, 'nobody on the call may end it for everyone');
    assert.equal((await other.post(`/api/messages/calls/${id2}/end`)).status, 403);
    assert.equal((await starter.post(`/api/messages/calls/${id2}/end`)).status, 403, 'must be on the call to end it');
    await other.post(`/api/messages/calls/${id2}/leave`);
  });

  await t.test('once the owner joins, only the owner can end it; after they leave, the starter can again', async () => {
    const st = await starter.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio', ring: [other.me.id] });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    const id = st.body.call.id;
    assert.equal((await other.post(`/api/messages/calls/${id}/accept`)).status, 200);
    const acc = await owner.post(`/api/messages/calls/${id}/accept`);
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    assert.equal(acc.body.call.canEndUserId, owner.me.id, 'owner on the call takes end rights');
    assert.equal((await starter.post(`/api/messages/calls/${id}/end`)).status, 403, 'starter cannot end it while the owner is on it');
    assert.equal((await other.post(`/api/messages/calls/${id}/end`)).status, 403);
    // Owner leaves: rights fall back to the starter (who is still on the call).
    assert.equal((await owner.post(`/api/messages/calls/${id}/leave`)).status, 200);
    const mid = (await starter.get(`/api/projects/${project.id}/chat`)).body.call;
    assert.ok(mid && mid.id === id);
    assert.equal(mid.canEndUserId, starter.me.id);
    const ended = await starter.post(`/api/messages/calls/${id}/end`);
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
    assert.equal((await owner.get(`/api/projects/${project.id}/chat`)).body.call, null);
  });

  await t.test('the owner can end a call they did not start, and DM calls reject /end', async () => {
    const st = await starter.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio' });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    const id = st.body.call.id;
    await other.post(`/api/messages/calls/${id}/accept`);
    const acc = await owner.post(`/api/messages/calls/${id}/accept`);
    assert.equal(acc.body.call.canEndUserId, owner.me.id);
    assert.equal((await owner.post(`/api/messages/calls/${id}/end`)).status, 200);
    // A 1:1 DM is ended by leaving, not /end.
    const dm = (await owner.post('/api/messages/dm', { userId: starter.me.id })).body.conversation;
    if (dm) {
      const dmCall = await owner.post(`/api/messages/conversations/${dm.id}/calls`, { kind: 'audio' });
      if (dmCall.status === 201) {
        assert.equal((await owner.post(`/api/messages/calls/${dmCall.body.call.id}/end`)).status, 400);
        await owner.post(`/api/messages/calls/${dmCall.body.call.id}/leave`);
      }
    }
  });
});
