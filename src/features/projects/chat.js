'use strict';
// v111: one group conversation per project in Messages ("project chat").
// Membership mirrors project_members: the owner is the chat admin, every other member (editor or
// viewer) is a member. Removing someone from the project sets left_at, so history stays in place.
// Everything is idempotent and lazy, so existing projects are backfilled the first time anyone
// opens the project, the Messages list or the chat endpoint.
const { q, one, many } = require('../../core/db');

const nameOf = (u) => (u && (u.display_name || u.username)) || 'Someone';
const titleFor = (p) => String((p && p.title) || 'Project').trim().slice(0, 80) || 'Project';
let socketMod = null;
const socket = () => { try { socketMod = socketMod || require('../messages/socket'); } catch (_) { socketMod = { sendToUser() {} }; } return socketMod; };

/** Make sure the project's conversation exists and its members match project_members. Returns the conversation id. */
async function ensure(projectId, { quiet = false } = {}) {
  const p = await one('SELECT id, title, owner_id, created_at FROM projects WHERE id=$1', [projectId]);
  if (!p) return null;
  await q(`INSERT INTO conversations (type, project_id, title, created_by, last_message_at, created_at) VALUES ('group',$1,$2,$3,NOW(),NOW())
    ON CONFLICT (project_id) DO NOTHING`, [p.id, titleFor(p), p.owner_id]);
  const c = await one('SELECT id, title FROM conversations WHERE project_id=$1', [p.id]);
  if (!c) return null;
  const convId = Number(c.id);
  if (c.title !== titleFor(p)) await q('UPDATE conversations SET title=$2 WHERE id=$1', [convId, titleFor(p)]);
  const pm = await many('SELECT user_id, role FROM project_members WHERE project_id=$1', [p.id]);
  const cm = await many('SELECT user_id, role, left_at FROM conversation_members WHERE conversation_id=$1', [convId]);
  const have = new Map(cm.map((r) => [Number(r.user_id), r]));
  const want = new Set();
  const joined = [];
  for (const m of pm) {
    const uid = Number(m.user_id); want.add(uid);
    const role = m.role === 'owner' ? 'admin' : 'member';
    const cur = have.get(uid);
    if (!cur) {
      await q('INSERT INTO conversation_members (conversation_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (conversation_id, user_id) DO UPDATE SET left_at=NULL, role=EXCLUDED.role', [convId, uid, role]);
      joined.push(uid);
    } else if (cur.left_at || cur.role !== role) {
      await q('UPDATE conversation_members SET left_at=NULL, role=$3, joined_at=CASE WHEN left_at IS NULL THEN joined_at ELSE NOW() END WHERE conversation_id=$1 AND user_id=$2', [convId, uid, role]);
      if (cur.left_at) joined.push(uid);
    }
  }
  const left = [];
  for (const [uid, r] of have) if (!want.has(uid) && !r.left_at) {
    await q('UPDATE conversation_members SET left_at=NOW() WHERE conversation_id=$1 AND user_id=$2', [convId, uid]);
    left.push(uid);
  }
  if (!quiet && (joined.length || left.length)) await announce(convId, joined, left, p.owner_id, cm.length === 0).catch(() => {});
  return convId;
}

/** "X joined the project" / "X left the project" lines, so the chat shows who came and went. */
async function announce(convId, joined, left, ownerId, fresh) {
  const svc = require('../messages/service');
  const c = await one('SELECT * FROM conversations WHERE id=$1', [convId]);
  if (!c) return;
  c.id = Number(c.id);
  const users = await many('SELECT id, username, display_name FROM users WHERE id = ANY($1::int[])', [[...joined, ...left]]);
  const byId = new Map(users.map((u) => [Number(u.id), u]));
  if (fresh) {
    // New chat (a new project, or a backfill of an older one): one intro line, not a "joined" line per member.
    await svc.postSystem(c, { text: `Project chat for “${c.title}”. Everyone on the project is here.` });
    joined = [];
  }
  for (const uid of joined) await svc.postSystem(c, { senderUserId: uid, senderName: nameOf(byId.get(uid)), text: `${nameOf(byId.get(uid))} joined the project` });
  for (const uid of left) {
    await svc.postSystem(c, { senderUserId: uid, senderName: nameOf(byId.get(uid)), text: `${nameOf(byId.get(uid))} left the project` });
    socket().sendToUser(uid, { type: 'conversation-removed', conversationId: convId });
  }
}

/** Safe wrapper for hooks in data.js: a chat failure must never break project writes. */
async function sync(projectId) {
  try { return await ensure(projectId); } catch (e) { console.warn('[project-chat] sync failed for project', projectId, e.message); return null; }
}

/** Backfill: every project this user belongs to has its chat (cheap, idempotent). */
async function syncForUser(userId) {
  const rows = await many(`SELECT pm.project_id FROM project_members pm LEFT JOIN conversations c ON c.project_id=pm.project_id
    LEFT JOIN conversation_members cm ON cm.conversation_id=c.id AND cm.user_id=pm.user_id AND cm.left_at IS NULL
    WHERE pm.user_id=$1 AND cm.user_id IS NULL LIMIT 100`, [userId]).catch(() => []);
  for (const r of rows) await sync(Number(r.project_id));
}

async function conversationId(projectId) {
  const c = await one('SELECT id FROM conversations WHERE project_id=$1', [projectId]);
  return c ? Number(c.id) : null;
}

module.exports = { ensure, sync, syncForUser, conversationId, titleFor };
