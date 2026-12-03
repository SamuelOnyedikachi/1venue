/**
 * Calls (plan section 5): an ephemeral LiveKit room ("call-<uuid>"), never a 1venue meeting.
 * No wallet credits. Ringing goes over the user socket (and Web Push when configured); an
 * unanswered call ends as "Missed" after CALL_RING_TIMEOUT_MS and no LiveKit room is left running.
 *
 * Plan gating (editable in /admin): callParticipants (2 = 1:1 only) and callVideo (1:1 video).
 * Group video is offered as "Open as meeting" instead.
 */
const crypto = require('crypto');
const { q, one, many } = require('../../core/db');
const config = require('../../config');
const { createLiveKitToken, isLiveKitConfigured } = require('../../livekit/tokens');
const service = require('./service');
const access = require('./access');
const socket = require('./socket');
const push = require('./push');

const { fail } = access;
let TrackSource = null;
try { TrackSource = require('livekit-server-sdk').TrackSource; } catch (_) {}
const ringMs = () => Math.max(5000, Number(process.env.CALL_RING_TIMEOUT_MS) || 40000);
const maxMinutes = () => Math.max(5, Number(process.env.CALL_MAX_MINUTES) || 240);
const timers = new Map();
const nameOf = (u) => (u && (u.displayName || u.display_name || u.username)) || 'Someone';

async function token(user, call) {
  const sources = TrackSource ? [TrackSource.MICROPHONE, ...(call.kind === 'video' ? [TrackSource.CAMERA] : [])] : undefined;
  return createLiveKitToken(`u:${user.id}`, nameOf(user), call.livekit_room, { ttl: '2h', canPublishData: false, canPublishSources: sources });
}
const aiMeta = new Map();
function callOut(c, extra = {}) {
  const ai = aiMeta.get(c.id) || {};
  return { id: c.id, conversationId: Number(c.conversation_id), kind: c.kind, state: c.state, startedBy: c.started_by == null ? null : Number(c.started_by), startedAt: c.started_at, answeredAt: c.answered_at || null, ...ai, ...extra };
}
async function getCall(id) { return one('SELECT * FROM calls WHERE id=$1', [String(id || '')]); }
async function participant(callId, userId) { return one('SELECT * FROM call_participants WHERE call_id=$1 AND user_id=$2', [callId, userId]); }
async function notifyMembers(convId, payload, exceptId = null) {
  for (const uid of await service.memberIds(convId)) if (uid !== Number(exceptId)) socket.sendToUser(uid, payload);
}
async function busy(userId, exceptCallId = '') {
  const u = await one('SELECT is_system FROM users WHERE id=$1', [userId]).catch(() => null);
  if (u && (u.is_system || u.isSystem)) return false;
  return !!(await one(`SELECT 1 AS x FROM call_participants p JOIN calls c ON c.id=p.call_id
    WHERE p.user_id=$1 AND c.state <> 'ended' AND p.state = 'joined' AND c.id <> $2 LIMIT 1`, [userId, exceptCallId]));
}
/** v111: project team calls are not plan-gated; their size cap comes from PROJECT_CALL_MAX (default 8). */
const projectCap = () => Math.max(2, Number(process.env.PROJECT_CALL_MAX) || 8);
/** Who is on (or being rung for) a call, for the participants strip and the "Call in progress" banner. */
async function people(callId) {
  const rows = await many(`SELECT p.user_id, p.state, p.joined_at, u.username, u.display_name, u.avatar_url FROM call_participants p
    LEFT JOIN users u ON u.id=p.user_id WHERE p.call_id=$1 AND p.state IN ('joined','invited') ORDER BY p.joined_at IS NULL, p.joined_at`, [callId]);
  return rows.map((r) => ({ userId: Number(r.user_id), name: nameOf(r), avatarUrl: r.avatar_url || null, state: r.state }));
}
/** Concurrent participant cap for a call in conversation c, from the caller's plan. */
async function capFor(c, starterId) {
  if (c.type === 'dm') return 2;
  if (c.project_id) return projectCap();
  return Math.max(2, Number((await service.ent(starterId)).features.callParticipants) || 2);
}

async function start(user, convId, kind = 'audio', extra = {}) {
  kind = kind === 'video' ? 'video' : 'audio';
  const notify = require('./notify');
  if (!extra.ai && !notify.isSystemUser(user)) {
    const peek = await service.convRow(user.id, convId);
    if (peek.type === 'dm') {
      const bot = await notify.systemUser().catch(() => null);
      const peer = peek.user_a_id != null ? (Number(peek.user_a_id) === Number(user.id) ? Number(peek.user_b_id) : Number(peek.user_a_id)) : null;
      if (bot && peer && Number(peer) === Number(bot.id)) {
        extra = { ...extra, ai: true, inbound: true, reason: extra.reason || 'You called Notification.', requested: true };
      }
    }
  }
  const c = await service.convRow(user.id, convId);
  if (c.type === 'meeting' || c.group_id) throw fail(400, 'This chat belongs to a meeting. Join the meeting instead.');
  const st = await service.sendState(c, user.id);
  if (!st.canSend) throw fail(403, st.reason || 'You can’t call here');
  const e = await service.ent(user.id);
  if (c.project_id) {
    if (kind === 'video') throw fail(403, 'Project calls are audio. For video, start a meeting from the project.');
  } else if (c.type !== 'dm') {
    if ((Number(e.features.callParticipants) || 2) <= 2) throw fail(403, 'Group calls are included in Premium and Organisation. Upgrade to call a group.', { upgrade: true });
    if (kind === 'video') throw fail(403, 'For group video, open the chat as a meeting.');
  } else if (kind === 'video' && !e.features.callVideo) throw fail(403, 'Video calls are included in Premium and Organisation. Upgrade, or open the chat as a meeting.', { upgrade: true });
  if (!isLiveKitConfigured()) throw fail(503, 'Calls need LiveKit to be configured on the server');
  if (await busy(user.id)) throw fail(409, 'You are already in a call');
  const open = await one("SELECT * FROM calls WHERE conversation_id=$1 AND state <> 'ended' ORDER BY started_at DESC LIMIT 1", [c.id]);
  if (open) throw fail(409, 'There is already a call in this chat', { callId: open.id });
  let members = (await service.memberIds(c.id)).filter((x) => x !== Number(user.id));
  const others = members;
  // Project calls can ring just some people (the 1:1 phone button on a contributor); everyone else on the
  // project sees "Call in progress · Join" and can join without being rung.
  if (c.project_id && Array.isArray(extra.ring) && extra.ring.length) {
    const want = new Set(extra.ring.map(Number));
    members = members.filter((x) => want.has(x));
    if (!members.length) throw fail(400, 'Choose people on this project to call');
  }
  if (c.type === 'dm' && members[0] && await busy(members[0])) throw fail(409, 'They are on another call. Try again later.');
  const id = crypto.randomUUID();
  const pextra = c.project_id ? { projectId: Number(c.project_id) } : {};
  const call = await one(`INSERT INTO calls (id, conversation_id, kind, livekit_room, started_by, state) VALUES ($1,$2,$3,$4,$5,'ringing') RETURNING *`, [id, c.id, kind, `call-${id}`, user.id]);
  await q("INSERT INTO call_participants (call_id, user_id, state, joined_at) VALUES ($1,$2,'joined',NOW())", [id, user.id]);
  for (const uid of members) await q("INSERT INTO call_participants (call_id, user_id, state) VALUES ($1,$2,'invited') ON CONFLICT DO NOTHING", [id, uid]);
  if (extra && extra.ai) aiMeta.set(id, { ai: true, reason: extra.reason || '', silenceMs: extra.silenceMs, silenceQuestionMs: extra.silenceQuestionMs });
  const from = { id: Number(user.id), name: nameOf(user), avatarUrl: user.avatarUrl || user.avatar_url || null, verified: true && extra.ai, system: !!extra.ai };
  const title = extra.ai ? (extra.reason ? `Notification · ${String(extra.reason).slice(0, 80)}` : 'Notification') : (c.type === 'dm' ? from.name : `${from.name} · ${c.title || 'Group'}`);
  for (const uid of members) {
    socket.sendToUser(uid, { type: 'call-ring', call: callOut(call, { ...pextra, from, title: extra.ai ? title : (c.type === 'dm' ? from.name : c.title || 'Group call'), group: c.type !== 'dm', reason: extra.reason || undefined }) });
    // Always (not only when offline): a background tab can't show anything itself, and the service worker
    // skips it when a 1venue tab is in view. Same tag as the in-page notification, so never two.
    push.notify(uid, { kind: 'call', title: `Incoming ${kind} call`, body: `${title} is calling you on 1venue`, url: `/messages/${c.id}?call=${id}`, tag: `call-${id}`, callId: id, conversationId: c.id, icon: from.avatarUrl || undefined }).catch(() => {});
  }
  socket.sendToUser(user.id, { type: 'call-started', call: callOut(call, pextra) });
  if (c.type !== 'dm') {
    const live = callOut(call, { ...pextra, title: c.title || 'Group call', ...(await projectBits(call, c)) });
    for (const uid of others) socket.sendToUser(uid, { type: 'call-live', call: live, conversationId: c.id });
  }
  timers.set(id, setTimeout(() => { ringTimeout(id).catch((err) => console.warn('[calls] ring timeout', err.message)); }, ringMs()).unref());
  let ai = extra.ai ? { ai: true, reason: extra.reason, silenceMs: extra.silenceMs, silenceQuestionMs: extra.silenceQuestionMs } : null;
  if (extra.inbound) {
    const bot = await require('./notify').systemUser();
    const callsAi = require('./ai-calls');
    await q(`INSERT INTO ai_calls (user_id, conversation_id, call_id, reason, state, requested, owner_id)
      VALUES ($1,$2,$3,$4,'active',$5,$6)`, [user.id, c.id, id, extra.reason || 'You called Notification.', true, require('os').hostname() + ':' + process.pid]);
    await accept(bot, id).catch((e) => console.warn('[calls] ai inbound accept', e.message));
    try { ai = await callsAi.onAccepted(user, await getCall(id)); } catch (e) { console.warn('[calls] ai inbound greet', e.message); }
    if (ai) aiMeta.set(id, { ...(aiMeta.get(id) || {}), ...ai, ai: true });
  }
  const startBits = c.type !== 'dm' ? { group: true, title: c.title || 'Group call', ...(await projectBits(call, c)) } : {};
  return { call: callOut(call, { ...pextra, ...startBits }), token: await token(user, call), url: config.LIVEKIT_URL, ai };
}
async function ringTimeout(id) {
  const call = await getCall(id);
  if (!call || call.state === 'ended') return;
  const joined = Number((await one("SELECT COUNT(*) AS n FROM call_participants WHERE call_id=$1 AND state='joined'", [id])).n);
  if (call.state === 'ringing' || joined < 2) await end(call, 'missed');
}
async function accept(user, callId) {
  const call = await getCall(callId);
  if (!call || call.state === 'ended') throw fail(404, 'This call has ended');
  const conv = await service.convRow(user.id, call.conversation_id); // still a member
  let p = await participant(call.id, user.id);
  // v111: join in progress. Any current member of a project chat can join its open call without a ring.
  if (!p && conv.project_id) {
    await q("INSERT INTO call_participants (call_id, user_id, state) VALUES ($1,$2,'invited') ON CONFLICT DO NOTHING", [call.id, user.id]);
    p = await participant(call.id, user.id);
  }
  if (!p) throw fail(403, 'You were not invited to this call');
  if (await busy(user.id, call.id)) throw fail(409, 'You are already in another call');
  if (p.state !== 'joined') {
    const c = await one('SELECT * FROM conversations WHERE id=$1', [call.conversation_id]);
    const cap = await capFor(c, call.started_by || user.id);
    const joined = Number((await one("SELECT COUNT(*) AS n FROM call_participants WHERE call_id=$1 AND state='joined'", [call.id])).n);
    if (joined >= cap) throw fail(403, `This call is full (${cap} people). Open it as a meeting for more.`);
  }
  await q("UPDATE call_participants SET state='joined', joined_at=COALESCE(joined_at, NOW()), left_at=NULL WHERE call_id=$1 AND user_id=$2", [call.id, user.id]);
  if (call.state === 'ringing') await q("UPDATE calls SET state='active', answered_at=NOW() WHERE id=$1", [call.id]);
  const fresh = await getCall(call.id);
  let ai = null;
  try { ai = await require('./ai-calls').onAccepted(user, fresh); } catch (e) { console.warn('[calls] ai accept', e.message); }
  if (ai) aiMeta.set(fresh.id, { ...(aiMeta.get(fresh.id) || {}), ...ai, ai: true });
  const parts = conv.type !== 'dm' ? { group: true, title: conv.title || 'Group call', ...(await projectBits(fresh, conv)) } : {};
  await notifyMembers(fresh.conversation_id, { type: 'call-accepted', call: callOut(fresh, parts), userId: Number(user.id), name: nameOf(user), conversationId: Number(fresh.conversation_id) });
  return { call: callOut(fresh, parts), token: await token(user, fresh), url: config.LIVEKIT_URL, ai };
}
async function decline(user, callId) {
  const call = await getCall(callId);
  if (!call || call.state === 'ended') return { ok: true };
  const p = await participant(call.id, user.id);
  if (!p) throw fail(403, 'You were not invited to this call');
  await q("UPDATE call_participants SET state='declined', left_at=NOW() WHERE call_id=$1 AND user_id=$2 AND state='invited'", [call.id, user.id]);
  const c = await one('SELECT type, project_id FROM conversations WHERE id=$1', [call.conversation_id]);
  const left = c && c.project_id && call.state === 'ringing'
    ? Number((await one("SELECT COUNT(*) AS n FROM call_participants WHERE call_id=$1 AND state='invited'", [call.id])).n) : 1;
  if (c && c.type === 'dm' && call.state === 'ringing') await end(call, 'declined');
  else if (!left) await end(call, 'declined'); // a project call where everyone rung said no
  else {
    socket.sendToUser(user.id, { type: 'call-declined', callId: call.id });
    if (c && c.project_id) await notifyMembers(call.conversation_id, { type: 'call-people', callId: call.id, conversationId: Number(call.conversation_id), ...(await projectBits(call, c)) });
  }
  return { ok: true };
}
async function leave(user, callId) {
  const call = await getCall(callId);
  if (!call || call.state === 'ended') return { ok: true };
  await q("UPDATE call_participants SET state='left', left_at=NOW() WHERE call_id=$1 AND user_id=$2 AND state='joined'", [call.id, user.id]);
  const c = await one('SELECT type FROM conversations WHERE id=$1', [call.conversation_id]);
  const joined = Number((await one("SELECT COUNT(*) AS n FROM call_participants WHERE call_id=$1 AND state='joined'", [call.id])).n);
  if (call.state === 'ringing' && Number(call.started_by) === Number(user.id)) await end(call, 'cancelled');
  else if ((c && c.type === 'dm') || joined === 0) await end(call, call.state === 'ringing' ? 'missed' : 'completed');
  else {
    const conv = await one('SELECT project_id FROM conversations WHERE id=$1', [call.conversation_id]);
    const bits = conv && conv.project_id ? await projectBits(call, conv) : { participants: await people(call.id) };
    await notifyMembers(call.conversation_id, { type: 'call-left', callId: call.id, userId: Number(user.id), conversationId: Number(call.conversation_id), ...bits });
  }
  return { ok: true };
}
/**
 * v111: add people to a call that is already going (1:1 -> group without dropping audio: same LiveKit room,
 * nobody reconnects). Only for project chats; the people must be on the project. Rings them like a new call.
 */
async function invite(user, callId, userIds = []) {
  const call = await getCall(callId);
  await joinedOrThrow(user, call);
  const c = await service.convRow(user.id, call.conversation_id);
  if (!c.project_id) throw fail(400, 'You can add people to project calls. For other chats, open the call as a meeting.');
  const members = new Set(await service.memberIds(c.id));
  const want = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).map(Number).filter((x) => x && x !== Number(user.id)))];
  if (!want.length) throw fail(400, 'Choose who to add');
  const bad = want.filter((x) => !members.has(x));
  if (bad.length) throw fail(403, 'Only people on this project can join its call');
  const cap = projectCap();
  const active = await many("SELECT user_id, state FROM call_participants WHERE call_id=$1 AND state IN ('joined','invited')", [call.id]);
  const already = new Set(active.map((r) => Number(r.user_id)));
  const add = want.filter((x) => !already.has(x));
  if (active.length + add.length > cap) throw fail(403, `Project calls can have up to ${cap} people`);
  const from = { id: Number(user.id), name: nameOf(user), avatarUrl: user.avatarUrl || user.avatar_url || null };
  const ring = callOut(call, { from, title: c.title || 'Project call', group: true, invitedBy: from.name, projectId: Number(c.project_id) });
  for (const uid of add) {
    await q(`INSERT INTO call_participants (call_id, user_id, state) VALUES ($1,$2,'invited')
      ON CONFLICT (call_id, user_id) DO UPDATE SET state='invited', left_at=NULL`, [call.id, uid]);
    socket.sendToUser(uid, { type: 'call-ring', call: ring });
    push.notify(uid, { kind: 'call', title: 'Incoming audio call', body: `${from.name} added you to a call in ${c.title || 'a project'}`, url: `/messages/${c.id}?call=${call.id}`, tag: `call-${call.id}`, callId: call.id, conversationId: c.id, icon: from.avatarUrl || undefined }).catch(() => {});
  }
  const bits = await projectBits(call, c);
  await notifyMembers(c.id, { type: 'call-people', callId: call.id, conversationId: c.id, ...bits });
  return { ok: true, added: add, call: callOut(await getCall(call.id), bits) };
}
/** Who may end a project call for everyone: the owner if they are on the call, otherwise the person who started it (if they are still on it). Anyone else can only leave. */
async function canEndUserId(call, conv = null) {
  const c = conv || await one('SELECT project_id FROM conversations WHERE id=$1', [call.conversation_id]);
  if (!c || !c.project_id) return null;
  const owner = await one('SELECT owner_id FROM projects WHERE id=$1', [c.project_id]);
  const ownerId = owner ? Number(owner.owner_id) : null;
  const joined = new Set((await many("SELECT user_id FROM call_participants WHERE call_id=$1 AND state='joined'", [call.id])).map((r) => Number(r.user_id)));
  if (ownerId && joined.has(ownerId)) return ownerId;
  const starter = call.started_by == null ? null : Number(call.started_by);
  if (starter && joined.has(starter)) return starter;
  return null;
}
async function projectBits(call, conv) {
  const bits = { participants: await people(call.id), group: true, canEndUserId: null, moderatorIds: [] };
  if (conv && conv.project_id) {
    bits.projectId = Number(conv.project_id);
    bits.canEndUserId = await canEndUserId(call, conv);
    bits.moderatorIds = await moderatorIds(call, conv);
  }
  return bits;
}
/** Who may mute or remove people on a project call: the project owner and the person who started it. */
async function moderatorIds(call, conv) {
  const owner = await one('SELECT owner_id FROM projects WHERE id=$1', [conv.project_id]);
  return [...new Set([owner && Number(owner.owner_id), call.started_by == null ? null : Number(call.started_by)].filter(Boolean))];
}
let roomClient = null;
function lkRooms() {
  if (roomClient !== null) return roomClient;
  try {
    if (!isLiveKitConfigured()) { roomClient = false; return roomClient; }
    const { RoomServiceClient } = require('livekit-server-sdk');
    roomClient = new RoomServiceClient(config.LIVEKIT_URL.replace(/^ws/, 'http'), config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET, { requestTimeout: 4 });
  } catch (_) { roomClient = false; }
  return roomClient;
}
async function lkMute(room, identity) {
  const rc = lkRooms();
  if (!rc) return false;
  try {
    const p = await rc.getParticipant(room, identity);
    let n = 0;
    for (const t of (p && p.tracks) || []) {
      const mic = (TrackSource && t.source === TrackSource.MICROPHONE) || t.type === 0;
      if (mic && !t.muted) { await rc.mutePublishedTrack(room, identity, t.sid, true); n += 1; }
    }
    return true; // reached LiveKit (n tracks muted; 0 when they were already muted)
  } catch (_) { return false; }
}
async function lkRemove(room, identity) {
  const rc = lkRooms();
  if (!rc) return false;
  try { await rc.removeParticipant(room, identity); return true; } catch (_) { return false; }
}
/**
 * Project call moderation. action: 'mute' | 'remove' (needs userId) | 'mute-all'.
 * Allowed for the project owner and the call starter while they are on the call. The starter cannot
 * moderate the owner. A muted person can unmute themselves; a removed person can be added back.
 */
async function moderate(user, callId, action, targetId) {
  const call = await getCall(callId);
  await joinedOrThrow(user, call);
  const c = await one('SELECT id, project_id FROM conversations WHERE id=$1', [call.conversation_id]);
  if (!c || !c.project_id) throw fail(400, 'You can mute or remove people on project calls.');
  if (!['mute', 'remove', 'mute-all'].includes(action)) throw fail(400, 'Choose mute, remove, or mute everyone');
  const owner = await one('SELECT owner_id FROM projects WHERE id=$1', [c.project_id]);
  const ownerId = owner ? Number(owner.owner_id) : null;
  const me = Number(user.id);
  const isOwner = me === ownerId;
  if (!isOwner && Number(call.started_by) !== me) throw fail(403, 'Only the project owner or the person who started the call can mute or remove people.');
  const joined = (await many("SELECT user_id FROM call_participants WHERE call_id=$1 AND state='joined'", [call.id])).map((r) => Number(r.user_id));
  let targets;
  if (action === 'mute-all') targets = joined.filter((id) => id !== me && (isOwner || id !== ownerId));
  else {
    const tid = Number(targetId);
    if (!tid || tid === me) throw fail(400, 'Choose someone else on the call');
    if (tid === ownerId && !isOwner) throw fail(403, 'You can’t mute or remove the project owner.');
    if (!joined.includes(tid)) throw fail(404, 'They are not on the call');
    targets = [tid];
  }
  const by = { id: me, name: nameOf(user) };
  let reached = 0;
  for (const tid of targets) {
    if (action === 'remove') {
      await q("UPDATE call_participants SET state='left', left_at=NOW() WHERE call_id=$1 AND user_id=$2 AND state='joined'", [call.id, tid]);
      if (await lkRemove(call.livekit_room, `u:${tid}`)) reached += 1;
      socket.sendToUser(tid, { type: 'call-removed', callId: call.id, by });
    } else {
      if (await lkMute(call.livekit_room, `u:${tid}`)) reached += 1;
      socket.sendToUser(tid, { type: 'call-muted', callId: call.id, by });
    }
  }
  if (action === 'remove') {
    const bits = await projectBits(call, c);
    await notifyMembers(c.id, { type: 'call-left', callId: call.id, userId: targets[0], removed: true, conversationId: Number(c.id), ...bits });
  }
  return { ok: true, action, targets, livekit: reached };
}
/** The open call in a conversation (if any), with who is on it. For the project banner. */
async function openCall(convId) {
  const call = await one("SELECT * FROM calls WHERE conversation_id=$1 AND state <> 'ended' ORDER BY started_at DESC LIMIT 1", [convId]);
  if (!call) return null;
  const c = await one('SELECT project_id FROM conversations WHERE id=$1', [convId]);
  return callOut(call, await projectBits(call, c));
}
/** v112: end a project call for everyone. Only the owner (if on the call) or the starter (if the owner is not). */
async function endForAll(user, callId) {
  const call = await getCall(callId);
  await joinedOrThrow(user, call);
  const c = await one('SELECT project_id FROM conversations WHERE id=$1', [call.conversation_id]);
  if (!c || !c.project_id) throw fail(400, 'Leave a 1:1 call to end it.');
  const who = await canEndUserId(call, c);
  if (Number(who) !== Number(user.id)) {
    throw fail(403, 'Only the project owner can end this call for everyone, or the person who started it if the owner is not on the call.');
  }
  await end(call, 'completed');
  return { ok: true };
}
async function joinedOrThrow(user, call) {
  if (!call || call.state === 'ended') throw fail(404, 'This call has ended');
  const p = await participant(call.id, user.id);
  if (!p || p.state !== 'joined') throw fail(403, 'Join the call first');
}
/** Escalate a 1:1 call to video (same room, new grants). Group video goes to a meeting. */
async function upgradeVideo(user, callId) {
  const call = await getCall(callId);
  await joinedOrThrow(user, call);
  const c = await one('SELECT type FROM conversations WHERE id=$1', [call.conversation_id]);
  if (!c || c.type !== 'dm') throw fail(403, 'For group video, open the chat as a meeting.');
  const e = await service.ent(user.id);
  if (!e.features.callVideo) throw fail(403, 'Video calls are included in Premium and Organisation. Upgrade, or open the chat as a meeting.', { upgrade: true });
  await q("UPDATE calls SET kind='video' WHERE id=$1", [call.id]);
  const fresh = await getCall(call.id);
  await notifyMembers(fresh.conversation_id, { type: 'call-upgraded', call: callOut(fresh) }, user.id);
  return { call: callOut(fresh), token: await token(user, fresh), url: config.LIVEKIT_URL };
}
async function refreshToken(user, callId) {
  const call = await getCall(callId);
  await joinedOrThrow(user, call);
  return { call: callOut(call), token: await token(user, call), url: config.LIVEKIT_URL };
}
async function current(user) {
  const rows = await many(`SELECT c.*, p.state AS my_state FROM call_participants p JOIN calls c ON c.id=p.call_id
    WHERE p.user_id=$1 AND c.state <> 'ended' AND p.state IN ('invited','joined') ORDER BY c.started_at DESC LIMIT 5`, [user.id]);
  return { calls: rows.map((r) => callOut(r, { myState: r.my_state })) };
}

const fmtDur = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);
/** End a call once: mark it, tear down the LiveKit room, post "Audio call, 4 min" / "Missed call". */
async function end(call, reason = 'completed') {
  const r = await q("UPDATE calls SET state='ended', end_reason=$2, ended_at=NOW() WHERE id=$1 AND state <> 'ended'", [call.id, reason]);
  clearTimeout(timers.get(call.id)); timers.delete(call.id);
  if (!r.rowCount) return false; // someone else ended it
  try { await require('./ai-calls').onEnded({ ...call, state: 'ended' }, reason); } catch (e) { console.warn('[calls] ai end', e.message); }
  aiMeta.delete(call.id);
  const unanswered = await many("SELECT user_id FROM call_participants WHERE call_id=$1 AND state='invited'", [call.id]).then((x) => x.map((y) => Number(y.user_id))).catch(() => []);
  await q("UPDATE call_participants SET state=CASE WHEN state='joined' THEN 'left' ELSE state END, left_at=COALESCE(left_at, NOW()) WHERE call_id=$1", [call.id]);
  try {
    const client = require('../../livekit/cleanup').roomClient();
    if (client) await client.deleteRoom(call.livekit_room).catch(() => {});
  } catch (_) {}
  const fresh = await getCall(call.id);
  const answered = !!fresh.answered_at && reason !== 'missed';
  const secs = answered ? Math.max(1, Math.round((new Date(fresh.ended_at) - new Date(fresh.answered_at)) / 1000)) : 0;
  const label = fresh.kind === 'video' ? 'Video call' : 'Audio call';
  const text = answered ? `${label}, ${fmtDur(secs)}` : reason === 'declined' ? `${label} declined` : reason === 'cancelled' ? `${label} cancelled` : `Missed ${label.toLowerCase()}`;
  const c = await one('SELECT * FROM conversations WHERE id=$1', [fresh.conversation_id]);
  if (c) {
    c.id = Number(c.id);
    const starter = fresh.started_by ? await one('SELECT id, username, display_name FROM users WHERE id=$1', [fresh.started_by]) : null;
    await service.postSystem(c, { senderUserId: starter ? Number(starter.id) : null, senderName: starter ? nameOf(starter) : '1venue', text, kind: 'call', payload: { callId: fresh.id, kind: fresh.kind, durationSec: secs, missed: !answered, reason }, notify: !answered && reason === 'missed' }).catch((e) => console.warn('[calls] log', e.message));
    await notifyMembers(c.id, { type: 'call-ended', callId: fresh.id, reason, conversationId: c.id });
    // Take the "Incoming call" notification down on phones / closed tabs (it is requireInteraction).
    if (!answered && push.enabled()) {
      const who = starter ? nameOf(starter) : 'Someone';
      for (const uid of unanswered) push.notify(uid, { kind: 'call-end', title: reason === 'declined' ? 'Call declined' : `Missed ${label.toLowerCase()}`, body: `From ${who}`, url: `/messages/${c.id}`, tag: `call-${fresh.id}`, replaceTag: `conv-${c.id}`, callId: fresh.id }).catch(() => {});
    }
  }
  return true;
}

/** Idle sweep: stale ringing calls, active rooms nobody is in, and calls past the hard cap. */
async function sweep(now = Date.now()) {
  const stale = new Date(now - ringMs() * 2);
  for (const c of await many("SELECT * FROM calls WHERE state='ringing' AND started_at < $1", [stale])) await end(c, 'missed');
  const cap = new Date(now - maxMinutes() * 60000);
  for (const c of await many("SELECT * FROM calls WHERE state='active' AND started_at < $1", [cap])) await end(c, 'completed');
  let client = null;
  try { client = require('../../livekit/cleanup').roomClient(); } catch (_) {}
  if (!client) return;
  const idle = new Date(now - 90000);
  for (const c of await many("SELECT * FROM calls WHERE state='active' AND answered_at < $1", [idle])) {
    try { const ps = await client.listParticipants(c.livekit_room); if (!ps || !ps.length) await end(c, 'completed'); } catch (e) { if (e && (e.status === 404 || e.code === 'not_found')) await end(c, 'completed'); }
  }
}
let timer = null;
function startWorker() {
  if (timer || process.env.CALL_SWEEP === 'false') return null;
  timer = setInterval(() => { sweep().catch((e) => console.warn('[calls] sweep', e.message)); }, 60000);
  timer.unref();
  return timer;
}

module.exports = { start, accept, decline, leave, endForAll, moderate, moderatorIds, invite, openCall, people, canEndUserId, upgradeVideo, refreshToken, current, end, sweep, startWorker, ringTimeout };
