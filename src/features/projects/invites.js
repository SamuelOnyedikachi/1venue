'use strict';
const { q, one, many } = require('../../core/db');
const { siteUrl } = require('../../config');
const { rateLimit } = require('../../lib/http');
const data = require('./data');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_INVITE_MS = 7 * 24 * 60 * 60 * 1000;

function fail(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

function looksLikeEmail(s) {
  return EMAIL_RE.test(String(s || '').trim());
}

async function resolveInvitee({ userId, username, email } = {}) {
  if (userId) {
    const u = await one('SELECT id, email, display_name, username FROM users WHERE id=$1', [Number(userId)]);
    if (!u) throw fail(404, 'No account with that id');
    return u;
  }
  const raw = String(username || email || '').trim();
  if (!raw) return null;
  if (looksLikeEmail(raw) || email) {
    const e = String(email || raw).trim().toLowerCase();
    if (!looksLikeEmail(e)) throw fail(400, 'Enter a valid email address');
    const u = await one('SELECT id, email, display_name, username FROM users WHERE LOWER(email)=LOWER($1)', [e]);
    return u || { id: null, email: e, display_name: null, username: null };
  }
  const handle = raw.replace(/^@/, '');
  const u = await one(
    `SELECT id, email, display_name, username FROM users
      WHERE LOWER(username)=LOWER($1) OR LOWER(COALESCE(handle,''))=LOWER($1)
      LIMIT 1`,
    [handle]
  );
  if (!u) throw fail(404, 'No account with that username');
  return u;
}

function publicInvite(inv, { includeToken = false } = {}) {
  const shaped = data.shapeInvite(inv);
  if (!includeToken && shaped) delete shaped.token;
  return shaped;
}

async function issue(project, actor, body = {}) {
  const role = body.role === 'viewer' ? 'viewer' : 'editor';
  const target = await resolveInvitee(body);
  const email = target && target.email ? String(target.email).trim().toLowerCase() : (body.email ? String(body.email).trim().toLowerCase() : null);
  const invitedUserId = target && target.id ? Number(target.id) : null;

  if (invitedUserId && Number(invitedUserId) === Number(actor.id)) {
    throw fail(400, 'You already own or belong to this project');
  }
  if (invitedUserId) {
    const mem = await data.membership(project.id, invitedUserId);
    if (mem) throw fail(409, 'Already a member of this project');
  }

  if (invitedUserId || email) {
    const existing = await data.findPendingInvite(project.id, { userId: invitedUserId, email: invitedUserId ? null : email });
    if (existing && data.inviteStatus(existing) === 'pending') {
      return { invite: publicInvite(existing, { includeToken: true }), pending: true, url: siteUrl(`/p/invite/${existing.token}`), reused: true };
    }
  }

  const expiresAt = (!invitedUserId && email) ? new Date(Date.now() + EMAIL_INVITE_MS).toISOString() : null;
  const inv = await data.createInvite({
    projectId: project.id,
    invitedBy: actor.id,
    role,
    email: email || null,
    invitedUserId,
    expiresAt,
  });
  const packed = await data.inviteById(inv.id);
  const url = siteUrl(`/p/invite/${inv.token}`);
  const inviter = actor.displayName || actor.display_name || actor.username || 'Someone';
  const title = project.title || packed.title || 'a project';

  if (invitedUserId) {
    try {
      const notify = require('../messages/notify');
      await notify.send(invitedUserId, {
        text: `${inviter} invited you to ${packed.role === 'viewer' ? 'view' : 'edit'} “${title}”.`,
        links: [{ href: url, label: 'Review invite' }],
        card: {
          type: 'project_invite',
          title,
          inviteId: Number(inv.id),
          slug: packed.slug,
          role: packed.role,
          inviter,
          status: 'pending',
        },
      });
    } catch (_) {}
  }
  if (email) {
    try {
      const mail = require('../mail/mailer');
      const link = invitedUserId ? url : siteUrl(`/login?next=${encodeURIComponent(`/p/invite/${inv.token}`)}`);
      await mail.send('projectInvite', email, {
        name: (target && (target.display_name || target.username)) || '',
        inviter,
        project: title,
        role: packed.role,
        link,
      });
    } catch (e) {
      console.warn('[projects] invite mail', e.message);
    }
  }
  return { invite: publicInvite(packed, { includeToken: true }), pending: true, url, role: packed.role, token: inv.token };
}

async function loadForUser(user, tokenOrId) {
  const inv = /^\d+$/.test(String(tokenOrId)) && String(tokenOrId).length < 12
    ? await data.inviteById(tokenOrId)
    : await data.inviteByToken(tokenOrId);
  if (!inv) throw fail(404, 'This invite is not valid');
  if (!data.canRespondToInvite(inv, user)) {
    if (inv.invited_user_id) throw fail(403, 'This invite is for another account');
    if (inv.email) throw fail(403, `This invite was sent to ${inv.email}. Sign in with that email to accept it.`);
    throw fail(403, 'This invite is not valid');
  }
  return inv;
}

async function updateInviteCards(userId, inviteId, status) {
  try {
    const { conversation } = await require('../messages/notify').ensureThread(userId);
    const threadId = conversation && conversation.dm_thread_id;
    if (!threadId) return;
    const rows = await many("SELECT id, payload FROM dm_messages WHERE thread_id=$1 AND kind='card'", [threadId]);
    for (const row of rows) {
      let p = row.payload;
      if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { continue; } }
      if (!p || p.type !== 'project_invite' || Number(p.inviteId) !== Number(inviteId)) continue;
      await q('UPDATE dm_messages SET payload=$2 WHERE id=$1', [row.id, JSON.stringify({ ...p, status })]);
    }
  } catch (e) { console.warn('[projects] update invite cards', e.message); }
}

async function accept(user, tokenOrId) {
  const inv = await loadForUser(user, tokenOrId);
  const project = await data.acceptInvite(inv, user);
  await updateInviteCards(user.id, inv.id, 'accepted');
  return { ok: true, status: 'accepted', project };
}

async function decline(user, tokenOrId, comment, { silentOwner = false } = {}) {
  const note = String(comment || '').trim();
  if (note.length < 2) throw fail(400, 'Please add a short comment to decline');
  const inv = await loadForUser(user, tokenOrId);
  const status = data.inviteStatus(inv);
  if (status === 'accepted') throw fail(409, 'This invite has already been used');
  if (status === 'expired') throw fail(410, 'This invite has expired');
  if (status !== 'declined') {
    await q('UPDATE project_invites SET declined_at=NOW(), decline_comment=$2 WHERE id=$1', [inv.id, note.slice(0, 500)]);
    await updateInviteCards(user.id, inv.id, 'declined');
    if (!silentOwner) {
      try {
        const name = user.displayName || user.display_name || user.username || 'Someone';
        await require('../messages/notify').send(inv.invited_by, {
          text: `${name} declined the invite to “${inv.title}”.`,
          style: 'compact',
        });
      } catch (_) {}
    }
  }
  return { ok: true, status: 'declined' };
}

async function report(user, tokenOrId, { reason, comment } = {}) {
  if (!rateLimit('project-invite-report:' + user.id, 8)) throw fail(429, 'Please wait before sending another report');
  const why = String(reason || comment || '').trim();
  if (why.length < 3) throw fail(400, 'Please say why you’re reporting this invite');
  const note = String(comment || '').trim();
  // Decline first (and notify the owner of the decline only — never that it was reported).
  const inv = await loadForUser(user, tokenOrId);
  const status = data.inviteStatus(inv);
  if (status === 'accepted') throw fail(409, 'This invite has already been used');
  if (status !== 'declined' && status !== 'expired') {
    await decline(user, tokenOrId, note.length >= 2 ? note : why);
  }
  const r = await one(
    `INSERT INTO project_invite_reports (invite_id, project_id, reporter_id, invited_by, reason, comment)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [inv.id, inv.project_id, user.id, inv.invited_by, why.slice(0, 80), (note && note !== why ? note.slice(0, 500) : null)]
  );
  return { ok: true, id: Number(r.id), status: 'declined' };
}


async function revoke(project, inviteId) {
  const inv = await data.inviteById(inviteId);
  if (!inv || Number(inv.project_id) !== Number(project.id)) throw fail(404, 'This invite is not valid');
  const shaped = await data.revokeInvite(inv.id);
  return { ok: true, invite: publicInvite(shaped) };
}

async function listMine(user) {
  return { invites: await data.listInvitesForUser(user) };
}

async function listForProject(projectId, status) {
  return { invites: await data.listInvitesForProject(projectId, status || 'pending') };
}

async function listReports(status = 'open') {
  const rows = await many(
    `SELECT r.*, u.username AS reporter, u.display_name AS reporter_name,
        iv.username AS inviter, iv.display_name AS inviter_name,
        p.title AS project_title, p.slug AS project_slug
      FROM project_invite_reports r
      LEFT JOIN users u ON u.id=r.reporter_id
      LEFT JOIN users iv ON iv.id=r.invited_by
      LEFT JOIN projects p ON p.id=r.project_id
     WHERE ($1='all' OR r.status=$1)
     ORDER BY r.id DESC LIMIT 100`,
    [status]
  );
  return rows.map((r) => ({
    id: Number(r.id), status: r.status, reason: r.reason, comment: r.comment, createdAt: r.created_at,
    reporter: r.reporter_name || r.reporter, inviter: r.inviter_name || r.inviter, invitedBy: r.invited_by,
    projectTitle: r.project_title, projectSlug: r.project_slug, note: r.admin_note, reviewedAt: r.reviewed_at,
  }));
}

async function reviewReport(adminId, id, b = {}) {
  const status = ['dismissed', 'actioned', 'open'].includes(b.status) ? b.status : null;
  if (!status) throw fail(400, 'Choose dismissed, actioned or open');
  const r = await q(
    'UPDATE project_invite_reports SET status=$2, admin_note=$3, reviewed_by=$4, reviewed_at=NOW() WHERE id=$1',
    [id, status, String(b.note || '').slice(0, 500) || null, adminId]
  );
  if (!r.rowCount) throw fail(404, 'Report not found');
  return { ok: true };
}

module.exports = {
  issue, accept, decline, revoke, report, listMine, listForProject, listReports, reviewReport,
  loadForUser, resolveInvitee, looksLikeEmail, EMAIL_INVITE_MS,
};
