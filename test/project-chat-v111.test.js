'use strict';
// v111: project group chat + project group calls.
// Every project has one group conversation in Messages that mirrors project_members (auto-created,
// backfilled, auto add/remove keeping history). Project calls reuse the Messages call system: a 1:1
// ring can grow into a group call (same LiveKit room, nobody reconnects), other contributors can join
// a call in progress, only project members get in, and a call survives a server redeploy.
// Needs DB_DRIVER=sqlite (or DATABASE_URL).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const WebSocket = require('ws');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { boot, client, signupPayload } = require('./helpers/server');

const skip = !process.env.DATABASE_URL && process.env.DB_DRIVER !== 'sqlite' ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
const root = path.join(__dirname, '..');
const LK = { LIVEKIT_URL: 'ws://127.0.0.1:9', LIVEKIT_API_KEY: 'testkey', LIVEKIT_API_SECRET: 'testsecret-testsecret-testsecret-1234' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function sharedEnv() {
  const env = { ...LK, CALL_SWEEP: 'false', CALL_RING_TIMEOUT_MS: '30000', PROJECT_CALL_MAX: '3', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', REMINDER_WORKER: 'false', REPLAY_WORKER: 'false', MESSAGES_RETENTION_WORKER: 'false', SHUTDOWN_GRACE_MS: '200' };
  if (process.env.DB_DRIVER === 'sqlite') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-v111-'));
    Object.assign(env, { DB_DRIVER: 'sqlite', SQLITE_PATH: path.join(dir, 't.sqlite'), STORAGE_DIR: path.join(dir, 'up') });
  }
  return env;
}
async function sql(env, query, params = []) {
  const script = "const db=require('./db'); db.ensureReady().then(()=>db.q(process.argv[1], JSON.parse(process.argv[2]||'[]'))).then(r=>{process.stdout.write(JSON.stringify(r.rows||[]));return db.close();}).catch(e=>{console.error(e.stack||e.message);process.exit(1);});";
  const { stdout } = await execFile(process.execPath, ['-e', script, query, JSON.stringify(params)], { cwd: root, env: { ...process.env, ...env }, timeout: 20000 });
  return JSON.parse(stdout || '[]');
}
/** A user socket that records every event, like the browser's /ws/me. */
function listen(base, c) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws/me', { headers: { cookie: c.jar.header() } });
  const events = [];
  ws.on('message', (d) => { try { events.push(JSON.parse(d)); } catch (_) {} });
  const opened = new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  return {
    events, opened, close: () => ws.close(),
    async next(pred, ms = 5000) {
      const end = Date.now() + ms;
      while (Date.now() < end) { const hit = events.find(pred); if (hit) { events.splice(events.indexOf(hit), 1); return hit; } await wait(25); }
      throw new Error('no matching socket event; saw ' + JSON.stringify(events.map((e) => e.type)));
    },
  };
}

test('v111 project chat and project calls (multi-user, with a redeploy)', { skip, timeout: 180000 }, async (t) => {
  const env = sharedEnv();
  let s = await boot(env);
  t.after(() => s && s.stop());
  const user = async (label) => {
    const c = client(s.base); const p = signupPayload();
    assert.equal((await c.post('/api/signup', p)).status, 201);
    c.me = (await c.get('/api/session')).body.user; c.label = label; return c;
  };
  const [A, B, C, D, E, F] = [await user('owner'), await user('editor'), await user('viewer'), await user('outsider'), await user('public'), await user('fourth')];
  const join = async (project, who, role = 'editor') => {
    const inv = await A.post(`/api/projects/${project.id}/members`, { username: who.me.username, role });
    assert.equal(inv.status, 200, JSON.stringify(inv.body));
    const id = inv.body.invite && inv.body.invite.id;
    assert.ok(id, 'invite id ' + JSON.stringify(inv.body));
    const acc = await who.post(`/api/projects/invites/${id}/accept`);
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
  };
  const msgs = async (c, id) => (await c.get(`/api/messages/conversations/${id}/messages`)).body.messages || [];

  let project, convId;
  await t.test('creating a project creates its group chat with the owner as admin', async () => {
    const r = await A.post('/api/projects', { title: 'Launch plan', visibility: 'private' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    project = r.body.project;
    const chat = await A.get(`/api/projects/${project.id}/chat`);
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    convId = chat.body.conversationId;
    assert.ok(convId);
    assert.equal(chat.body.conversation.subtype, 'project');
    assert.equal(chat.body.conversation.title, 'Launch plan');
    assert.equal(chat.body.conversation.projectId, Number(project.id));
    assert.equal(chat.body.conversation.memberCount, 1);
    assert.equal(chat.body.conversation.role, 'admin');
    assert.equal(chat.body.call, null);
    const rows = await sql(env, 'SELECT COUNT(*) AS n FROM conversations WHERE project_id=$1', [project.id]);
    assert.equal(Number(rows[0].n), 1, 'exactly one conversation per project');
  });

  await t.test('new contributors are added automatically (editors and invited viewers) and see it in Messages', async () => {
    await join(project, B, 'editor');
    await join(project, C, 'viewer');
    const chat = (await A.get(`/api/projects/${project.id}/chat`)).body;
    assert.equal(chat.conversation.memberCount, 3);
    const list = (await B.get('/api/messages/conversations')).body.conversations;
    const mine = list.find((c) => c.id === convId);
    assert.ok(mine, 'project chat is on the Messages page for the new contributor');
    assert.equal(mine.subtype, 'project'); assert.equal(mine.projectSlug, project.slug); assert.equal(mine.role, 'member');
    const texts = (await msgs(A, convId)).map((m) => m.text);
    assert.ok(texts.some((x) => /joined the project/.test(x)), 'join is announced: ' + JSON.stringify(texts));
  });

  await t.test('permissions: only project members reach the chat and its calls (server enforced)', async () => {
    assert.equal((await D.get(`/api/projects/${project.id}/chat`)).status, 403);
    assert.equal((await D.get(`/api/messages/conversations/${convId}/messages`)).status, 404);
    assert.equal((await D.post(`/api/messages/conversations/${convId}/messages`, { text: 'let me in' })).status, 404);
    assert.equal((await D.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio' })).status, 404);
    assert.equal((await client(s.base).get(`/api/projects/${project.id}/chat`)).status, 401);
    // Public projects: anyone may read the files, but the chat stays members-only.
    assert.equal((await A.patch(`/api/projects/${project.id}`, { visibility: 'public' })).status, 200);
    assert.equal((await E.get(`/api/projects/${project.id}`)).status, 200, 'public viewer can open the project');
    assert.equal((await E.get(`/api/projects/${project.id}/chat`)).status, 403);
    assert.equal((await E.get(`/api/messages/conversations/${convId}`)).status, 404);
    // Membership is managed by the project, never by hand in Messages.
    const add = await A.post(`/api/messages/conversations/${convId}/members`, { userId: D.me.id });
    assert.equal(add.status, 400); assert.match(add.body.error, /project/i);
    const leave = await B.del(`/api/messages/conversations/${convId}/members/${B.me.id}`);
    assert.equal(leave.status, 400); assert.match(leave.body.error, /project/i);
    assert.equal((await A.patch(`/api/messages/conversations/${convId}`, { title: 'Hijack' })).status, 400);
  });

  let fileMsg, textMsg;
  await t.test('messaging: text, files, replies, reactions, pins, edits and deletes reach every member live', async () => {
    const wsA = listen(s.base, A); await wsA.opened;
    textMsg = (await B.post(`/api/messages/conversations/${convId}/messages`, { text: 'Draft is up @' + A.me.username })).body.message;
    assert.ok(textMsg && textMsg.id);
    const live = await wsA.next((e) => e.type === 'message' && e.conversationId === convId && e.message.id === textMsg.id);
    assert.equal(live.message.text, textMsg.text);
    const up = await fetch(`${s.base}/api/files`, { method: 'POST', headers: { cookie: C.jar.header(), 'content-type': 'application/pdf', 'x-file-name': 'brief.pdf' }, body: Buffer.from('%PDF-1.4 tiny') });
    const f = await up.json(); assert.equal(up.status, 200, JSON.stringify(f));
    const fm = await C.post(`/api/messages/conversations/${convId}/messages`, { text: 'Brief attached', attachment: { kind: 'file', url: f.url, name: 'brief.pdf', mime: 'application/pdf', size: 13 } });
    assert.equal(fm.status, 201, JSON.stringify(fm.body)); fileMsg = fm.body.message;
    assert.equal(fileMsg.attachment.name, 'brief.pdf');
    const reply = await A.post(`/api/messages/conversations/${convId}/messages`, { text: 'Thanks, reading', replyToId: fileMsg.id });
    assert.equal(reply.body.message.replyToId, fileMsg.id);
    const react = await B.post(`/api/messages/conversations/${convId}/messages/${fileMsg.id}/reactions`, { emoji: '👍' });
    assert.equal(react.status, 200);
    const pin = await C.post(`/api/messages/conversations/${convId}/messages/${fileMsg.id}/pin`);
    assert.equal(pin.status, 200, JSON.stringify(pin.body));
    await wsA.next((e) => e.type === 'pins' && e.conversationId === convId);
    const conv = (await A.get(`/api/messages/conversations/${convId}`)).body;
    const pins = (conv.conversation || conv).pins || [];
    assert.ok(pins.some((p) => Number(p.messageId || p.id) === fileMsg.id), 'pin is shared with everyone: ' + JSON.stringify(pins));
    const ed = await B.patch(`/api/messages/conversations/${convId}/messages/${textMsg.id}`, { text: 'Draft v2 is up' });
    assert.equal(ed.status, 200); assert.ok(ed.body.message.editedAt);
    const del = await A.post(`/api/messages/conversations/${convId}/messages`, { text: 'oops' });
    assert.equal((await A.del(`/api/messages/conversations/${convId}/messages/${del.body.message.id}`)).status, 200);
    const seen = await msgs(C, convId);
    assert.ok(seen.find((m) => m.id === textMsg.id && m.text === 'Draft v2 is up'));
    assert.ok(seen.find((m) => m.id === del.body.message.id && m.deleted));
    // unread counts on the Messages badge / sidebar badge
    const un = (await C.get('/api/messages/unread')).body;
    assert.ok(un.total >= 1);
    assert.equal((await C.post(`/api/messages/conversations/${convId}/read`, {})).status, 200);
    wsA.close();
  });

  await t.test('renaming the project renames its chat', async () => {
    assert.equal((await A.patch(`/api/projects/${project.id}`, { title: 'Launch plan v2' })).status, 200);
    assert.equal((await B.get(`/api/projects/${project.id}/chat`)).body.conversation.title, 'Launch plan v2');
  });

  await t.test('removing a contributor removes them from the chat but keeps the history', async () => {
    assert.equal((await A.del(`/api/projects/${project.id}/members/${C.me.id}`)).status, 200);
    assert.equal((await C.get(`/api/messages/conversations/${convId}/messages`)).status, 404);
    assert.equal((await C.get(`/api/projects/${project.id}/chat`)).status, 403);
    assert.ok(!(await C.get('/api/messages/conversations')).body.conversations.some((c) => c.id === convId));
    const hist = await msgs(A, convId);
    assert.ok(hist.find((m) => m.id === fileMsg.id), 'their messages stay');
    assert.ok(hist.some((m) => /left the project/.test(m.text)));
    await join(project, C, 'editor');
    assert.ok((await msgs(C, convId)).find((m) => m.id === fileMsg.id), 'back on the project, back in the chat');
  });

  await t.test('backfill: projects made before v111 get their chat lazily (Messages list or project)', async () => {
    const r = await A.post('/api/projects', { title: 'Old project', visibility: 'private' });
    const old = r.body.project;
    await join(old, B);
    await sql(env, 'DELETE FROM conversations WHERE project_id=$1', [old.id]); // as before the migration
    await wait(16000); // the Messages projection sync is throttled to once per 15s per user
    const list = (await B.get('/api/messages/conversations')).body.conversations;
    const found = list.find((c) => c.projectId === Number(old.id));
    assert.ok(found, 'recreated from the Messages page');
    assert.equal(found.memberCount, 2);
    await sql(env, 'DELETE FROM conversations WHERE project_id=$1', [old.id]);
    const chat = await A.get(`/api/projects/${old.id}/chat`);
    assert.equal(chat.status, 200); assert.equal(chat.body.conversation.memberCount, 2, 'recreated from the project page');
  });

  let call;
  await t.test('a 1:1 project call (free plan) rings one person; the rest see it in progress and can join', async () => {
    const wsB = listen(s.base, B), wsC = listen(s.base, C); await wsB.opened; await wsC.opened;
    const vid = await A.post(`/api/messages/conversations/${convId}/calls`, { kind: 'video' });
    assert.equal(vid.status, 403, 'project calls are audio');
    const st = await A.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio', ring: [B.me.id] });
    assert.equal(st.status, 201, JSON.stringify(st.body)); call = st.body.call;
    const room = jwt.verify(st.body.token, LK.LIVEKIT_API_SECRET).video.room;
    const ring = await wsB.next((e) => e.type === 'call-ring' && e.call.id === call.id);
    assert.equal(ring.call.group, true);
    const live = await wsC.next((e) => e.type === 'call-live' && e.call.id === call.id);
    assert.equal(live.conversationId, convId);
    assert.ok(!wsC.events.some((e) => e.type === 'call-ring'), 'C is not rung');
    const banner = (await C.get(`/api/projects/${project.id}/chat`)).body.call;
    assert.equal(banner.id, call.id); assert.deepEqual(banner.participants.map((p) => [p.userId, p.state]), [[A.me.id, 'joined'], [B.me.id, 'invited']]);
    const acc = await B.post(`/api/messages/calls/${call.id}/accept`);
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    assert.equal(jwt.verify(acc.body.token, LK.LIVEKIT_API_SECRET).video.room, room);
    // join in progress
    const cj = await C.post(`/api/messages/calls/${call.id}/accept`);
    assert.equal(cj.status, 200, JSON.stringify(cj.body));
    assert.equal(jwt.verify(cj.body.token, LK.LIVEKIT_API_SECRET).video.room, room, 'same room, so nobody drops');
    assert.equal(cj.body.call.participants.filter((p) => p.state === 'joined').length, 3);
    await wsB.next((e) => e.type === 'call-accepted' && e.userId === C.me.id && e.call.participants.length === 3);
    assert.equal((await D.post(`/api/messages/calls/${call.id}/accept`)).status, 404, 'outsiders cannot join');
    assert.equal((await E.post(`/api/messages/calls/${call.id}/accept`)).status, 404, 'public viewers cannot join');
    // cap (PROJECT_CALL_MAX=3)
    await join(project, F);
    const full = await F.post(`/api/messages/calls/${call.id}/accept`);
    assert.equal(full.status, 403); assert.match(full.body.error, /full/);
    // leave: the call continues until the last person leaves
    assert.equal((await B.post(`/api/messages/calls/${call.id}/leave`)).status, 200);
    const left = await wsC.next((e) => e.type === 'call-left' && e.userId === B.me.id);
    assert.equal(left.participants.filter((p) => p.state === 'joined').length, 2);
    assert.equal((await sql(env, 'SELECT state FROM calls WHERE id=$1', [call.id]))[0].state, 'active');
    await A.post(`/api/messages/calls/${call.id}/leave`);
    await C.post(`/api/messages/calls/${call.id}/leave`);
    const row = (await sql(env, 'SELECT state, end_reason FROM calls WHERE id=$1', [call.id]))[0];
    assert.deepEqual({ ...row }, { state: 'ended', end_reason: 'completed' });
    await wsB.next((e) => e.type === 'call-ended' && e.callId === call.id);
    const log = (await msgs(B, convId)).filter((m) => m.kind === 'call').pop();
    assert.match(log.text, /^Audio call, /, 'the call is logged in the project chat');
    assert.equal((await A.get(`/api/projects/${project.id}/chat`)).body.call, null);
    wsB.close(); wsC.close();
  });

  await t.test('upgrade: invite more people into a going 1:1 call (same room) and members-only invites', async () => {
    const wsC = listen(s.base, C); await wsC.opened;
    const st = await A.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio', ring: [B.me.id] });
    assert.equal(st.status, 201, JSON.stringify(st.body)); const id = st.body.call.id;
    await B.post(`/api/messages/calls/${id}/accept`);
    assert.equal((await C.post(`/api/messages/calls/${id}/invite`, { userIds: [F.me.id] })).status, 403, 'join first to invite');
    assert.equal((await A.post(`/api/messages/calls/${id}/invite`, { userIds: [D.me.id] })).status, 403, 'only project members');
    const inv = await A.post(`/api/messages/calls/${id}/invite`, { userIds: [C.me.id] });
    assert.equal(inv.status, 200, JSON.stringify(inv.body)); assert.deepEqual(inv.body.added, [C.me.id]);
    const ring = await wsC.next((e) => e.type === 'call-ring' && e.call.id === id);
    assert.match(ring.call.invitedBy, /./);
    const acc = await C.post(`/api/messages/calls/${id}/accept`);
    assert.equal(acc.status, 200);
    assert.equal(jwt.verify(acc.body.token, LK.LIVEKIT_API_SECRET).video.room, `call-${id}`);
    const over = await B.post(`/api/messages/calls/${id}/invite`, { userIds: [F.me.id] });
    assert.equal(over.status, 403, 'cap applies to invites too'); assert.match(over.body.error, /up to 3/);
    const dm = (await A.post('/api/messages/dm', { userId: B.me.id })).body.conversation;
    if (dm) {
      const ds = await A.post(`/api/messages/calls/${id}/leave`); assert.equal(ds.status, 200);
      const dmCall = await A.post(`/api/messages/conversations/${dm.id}/calls`, { kind: 'audio' });
      if (dmCall.status === 201) {
        assert.equal((await A.post(`/api/messages/calls/${dmCall.body.call.id}/invite`, { userIds: [C.me.id] })).status, 400, 'DM calls are not changed');
        await A.post(`/api/messages/calls/${dmCall.body.call.id}/leave`);
      }
    }
    await B.post(`/api/messages/calls/${id}/leave`); await C.post(`/api/messages/calls/${id}/leave`);
    assert.equal((await sql(env, 'SELECT state FROM calls WHERE id=$1', [id]))[0].state, 'ended');
    wsC.close();
  });

  await t.test('decline: a rung-only project call ends as declined', async () => {
    const st = await A.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio', ring: [B.me.id] });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.equal((await B.post(`/api/messages/calls/${st.body.call.id}/decline`)).status, 200);
    const row = (await sql(env, 'SELECT state, end_reason FROM calls WHERE id=$1', [st.body.call.id]))[0];
    assert.deepEqual({ ...row }, { state: 'ended', end_reason: 'declined' });
  });

  await t.test('redeploy: a call in progress survives a server restart and people can still join', async () => {
    const st = await A.post(`/api/messages/conversations/${convId}/calls`, { kind: 'audio' });
    assert.equal(st.status, 201, JSON.stringify(st.body)); const id = st.body.call.id;
    assert.equal((await B.post(`/api/messages/calls/${id}/accept`)).status, 200);
    const b2 = await boot(env); // the new container starts while the old one still serves
    await s.stop(); s = b2;
    for (const c of [A, B, C, D, E, F]) Object.assign(c, client(s.base, c.jar)); // same cookies, new server
    const [A2, B2, C2] = [A, B, C];
    const chat = await C2.get(`/api/projects/${project.id}/chat`);
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    assert.equal(chat.body.call && chat.body.call.id, id, 'banner still shows the call after the redeploy');
    assert.equal(chat.body.call.state, 'active');
    const tok = await A2.post(`/api/messages/calls/${id}/token`);
    assert.equal(tok.status, 200, 'reconnect: a fresh token for the same room'); assert.equal(jwt.verify(tok.body.token, LK.LIVEKIT_API_SECRET).video.room, `call-${id}`);
    const cj = await C2.post(`/api/messages/calls/${id}/accept`);
    assert.equal(cj.status, 200, JSON.stringify(cj.body));
    const ws = listen(s.base, B2); await ws.opened;
    await A2.post(`/api/messages/calls/${id}/leave`);
    await ws.next((e) => e.type === 'call-left' && e.callId === id);
    await B2.post(`/api/messages/calls/${id}/leave`); await C2.post(`/api/messages/calls/${id}/leave`);
    assert.equal((await sql(env, 'SELECT state FROM calls WHERE id=$1', [id]))[0].state, 'ended');
    ws.close();
  });

  await t.test('deleting a project deletes its chat', async () => {
    const r = await A.post('/api/projects', { title: 'Temp', visibility: 'private' });
    const cid = (await A.get(`/api/projects/${r.body.project.id}/chat`)).body.conversationId;
    assert.equal((await A.del(`/api/projects/${r.body.project.id}`)).status, 200);
    assert.equal((await sql(env, 'SELECT COUNT(*) AS n FROM conversations WHERE id=$1', [cid]))[0].n * 1, 0);
  });
});

test('v111 client wiring: embedded Messages thread, sidebar chat, call banner, versions', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const msgs = read('public/js/pages/messages.js');
  assert.match(msgs, /export function mountThread\(host, conversationId/, 'the project panel reuses the Messages thread');
  assert.match(msgs, /if \(EMB\) return; \/\/ embedded thread: no chat list/);
  const proj = read('public/js/pages/project.js');
  assert.match(proj, /pchat\.chatButton\('proj-files-chat'\)/, 'chat button in the Files sidebar');
  assert.match(proj, /sticky\.insertBefore\(pchat\.banner, ribbon\)/, 'call banner under the chrome');
  assert.match(proj, /return pchat\.callMember\(userId, name\)/, '1:1 calls on a project go through the project chat');
  const pc = read('public/js/pages/project-chat.js');
  assert.match(pc, /overlayHost\(\)/); assert.match(pc, /'data-tip': CHAT_TIP/); assert.match(pc, /Call in progress/);
  const call = read('public/js/messages/call.js');
  assert.match(call, /export async function joinCall/); assert.match(call, /Add people to this call/);
  const html = read('public/index.html');
  assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 111);
  assert.ok(Number((html.match(/app\.js\?v=(\d+)/) || [])[1]) >= 111);
  assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 125);
  assert.match(read('public/css/app.css'), /\.pchat-dock/, 'CSS rebuilt from src');
});
