const data = require('./data');
const invites = require('./invites');
const projectMeetings = require('./meetings');
const collab = require('./collab');
const { exportProject } = require('./export');
const plans = require('../../lib/plans');
const { siteUrl } = require('../../config');

module.exports = function routes(route, { requireUser, getAuthUser, httpError, roomParticipant }) {
  function fileResponse(raw, type, filename, inline = false) {
    return {
      raw,
      type,
      headers: {
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
        'Content-Length': String(raw.length),
        'Cache-Control': 'private, max-age=30',
      },
    };
  }

  async function load(ctx, idOrSlug, { auth = false } = {}) {
    const projectRow = await data.ensureSnapshot(await data.getBySlugOrId(idOrSlug));
    if (!projectRow) throw httpError(404, 'Project not found');
    const user = auth ? await requireUser(ctx.req, ctx.res) : await getAuthUser(ctx.req, ctx.res);
    const member = user ? await data.membership(projectRow.id, user.id) : null;
    const shareCode = ctx.url.searchParams.get('meeting') || ctx.url.searchParams.get('share') || '';
    const meetingShare = shareCode ? await data.activeShare(shareCode) : null;
    const shareOk = meetingShare && Number(meetingShare.project_id) === Number(projectRow.id);
    if (!data.canRead(projectRow, member, { meetingShare: shareOk ? meetingShare : null })) {
      throw httpError(user ? 403 : 401, user ? 'This project is private' : 'Sign in to open this project');
    }
    const signedIn = !!user;
    const canEdit = data.canEdit(member, { meetingShare: shareOk ? meetingShare : null, signedIn });
    const project = data.shapeProject(projectRow, { role: member ? member.role : (shareOk ? 'viewer' : (projectRow.visibility === 'public' ? 'viewer' : null)) });
    return { project, row: projectRow, user, member, meetingShare: shareOk ? meetingShare : null, canEdit, canManage: data.canManage(member) };
  }

  function requireEdit(ctxPack) {
    if (!ctxPack.canEdit) throw httpError(403, 'You can view this project, but you cannot edit it');
  }
  function requireManage(ctxPack) {
    if (!ctxPack.canManage) throw httpError(403, 'Only the owner can do that');
  }

  route('GET', '/api/projects', async (ctx) => {
    const u = await requireUser(ctx.req, ctx.res);
    const ent = await plans.entitlements(u.id);
    const cap = Number(ent.limits.projects || 0);
    const owned = await data.countOwned(u.id);
    const q = ctx.url.searchParams.get('q') || '';
    const filter = ctx.url.searchParams.get('filter') || 'all';
    const sort = ctx.url.searchParams.get('sort') || 'updated';
    const projects = await data.listProjects(u.id, { q, filter, sort });
    return { projects, owned, cap, remaining: cap > 0 ? Math.max(0, cap - owned) : null, filter, sort, q };
  });

  route('POST', '/api/projects', async (ctx) => {
    const u = await requireUser(ctx.req, ctx.res);
    const ent = await plans.entitlements(u.id);
    const cap = Number(ent.limits.projects || 0);
    if (cap > 0) {
      const owned = await data.countOwned(u.id);
      if (owned >= cap) {
        const e = httpError(403, `Your ${ent.plan} plan includes ${cap} project${cap === 1 ? '' : 's'}. Upgrade to add more.`);
        e.upgrade = true;
        throw e;
      }
    }
    const b = (await ctx.body().catch(() => ({}))) || {};
    const project = await data.create({
      ownerId: u.id,
      title: b.title,
      description: b.description,
      visibility: b.visibility,
    });
    return { project };
  });

  route('GET', '/api/projects/invites/mine', async (ctx) => {
    const u = await requireUser(ctx.req, ctx.res);
    return invites.listMine(u);
  });

  route('POST', '/api/projects/invites/(\\d+)/(accept|decline|report)', async (ctx, [id, action]) => {
    const u = await requireUser(ctx.req, ctx.res);
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (action === 'accept') return invites.accept(u, id);
    if (action === 'decline') return invites.decline(u, id, b.comment || b.reason);
    return invites.report(u, id, b);
  });

  const admin = async (ctx) => { const u = await requireUser(ctx.req, ctx.res); if (!u.isAdmin) throw httpError(403, 'Admins only'); return u; };
  route('GET', '/api/admin/project-invite-reports', async (ctx) => { await admin(ctx); return { reports: await invites.listReports(ctx.url.searchParams.get('status') || 'open') }; });
  route('POST', '/api/admin/project-invite-reports/(\\d+)', async (ctx, [id]) => { const u = await admin(ctx); return invites.reviewReport(u.id, Number(id), await ctx.body()); });

  route('GET', '/api/projects/invite/([A-Za-z0-9_-]+)', async (ctx, [token]) => {
    const inv = await data.inviteByToken(token);
    if (!inv) throw httpError(404, 'This invite is not valid');
    const status = data.inviteStatus(inv);
    return {
      title: inv.title,
      slug: inv.slug,
      role: inv.role,
      visibility: inv.visibility,
      status,
      accepted: status === 'accepted',
      declined: status === 'declined',
      expired: status === 'expired',
      expiresAt: inv.expires_at || null,
      inviter: inv.inviter_name || inv.inviter_username || null,
    };
  });

  route('POST', '/api/projects/invite/([A-Za-z0-9_-]+)/(accept|decline|report)', async (ctx, [token, action]) => {
    const u = await requireUser(ctx.req, ctx.res);
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (action === 'accept') return invites.accept(u, token);
    if (action === 'decline') return invites.decline(u, token, b.comment || b.reason);
    return invites.report(u, token, b);
  });

  route('GET', '/api/users/([\\w.-]+)/projects', async (ctx, [idOrName]) => {
    const viewer = await getAuthUser(ctx.req, ctx.res);
    const { one } = require('../../core/db');
    const row = /^\d+$/.test(idOrName)
      ? await one('SELECT id, username FROM users WHERE id=$1', [Number(idOrName)])
      : await one('SELECT id, username FROM users WHERE LOWER(username)=LOWER($1)', [idOrName]);
    if (!row) throw httpError(404, 'Account not found');
    const isMe = viewer && Number(viewer.id) === Number(row.id);
    const projects = await data.listPublicForUser(row.id, { includePrivate: isMe });
    return { projects, isMe: !!isMe };
  });

  route('GET', '/api/projects/([^/]+)', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const [members, head, uncommitted, comments] = await Promise.all([
      data.members(ctxp.project.id),
      data.latestCommit(ctxp.project.id),
      Promise.resolve(null),
      data.listComments(ctxp.project.id),
    ]);
    const pending = ctxp.user && !ctxp.member && ctxp.project.visibility === 'public'
      ? await data.pendingRequest(ctxp.project.id, ctxp.user.id)
      : null;
    const diff = data.uncommittedDiff(ctxp.row, head);
    return {
      project: ctxp.project,
      members,
      canEdit: ctxp.canEdit,
      canManage: ctxp.canManage,
      latestCommit: head ? data.shapeCommit(head, { includeText: true }) : null,
      uncommitted: { additions: diff.additions, deletions: diff.deletions, changes: diff.changes },
      comments,
      joinRequested: !!(pending && pending.status === 'pending'),
      meetingShare: ctxp.meetingShare ? { mode: ctxp.meetingShare.mode, code: ctxp.meetingShare.code } : null,
    };
  });

  route('PATCH', '/api/projects/([^/]+)', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    const b = (await ctx.body().catch(() => ({}))) || {};
    const patch = {};
    if (b.html != null || b.text != null) {
      requireEdit(ctxp);
      if (b.html != null) patch.html = b.html;
      if (b.text != null) patch.text = b.text;
    }
    if (b.title != null || b.description != null || b.visibility != null) {
      requireManage(ctxp);
      if (b.title != null) patch.title = b.title;
      if (b.description != null) patch.description = b.description;
      if (b.visibility != null) patch.visibility = b.visibility;
    }
    const project = await data.update(ctxp.project.id, patch);
    return { project: data.shapeProject(project, { role: ctxp.member && ctxp.member.role }) };
  });

  route('POST', '/api/projects/([^/]+)/excerpt', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    const text = String(ctxp.row.latest_snapshot_text || '').trim();
    if (!text && !data.meaningfulHtml(ctxp.row.latest_snapshot_html)) {
      throw httpError(400, 'Write some content first, then generate an excerpt');
    }
    const t = await plans.takeAi({ kind: 'summary', ownerId: ctxp.user.id });
    if (!t.ok) {
      throw httpError(
        t.topUp ? 402 : (t.needSignIn ? 401 : 429),
        t.needSignIn ? 'Sign in to continue' : t.topUp ? 'Add credits to generate an excerpt' : (t.guestCap ? 'You’ve reached today’s AI limit. Try again tomorrow.' : 'You’ve used today’s AI allowance. Try again tomorrow.'),
      );
    }
    let r;
    try {
      r = await require('../../venue/ai').excerpt(text, ctxp.project.title);
    } catch (e) {
      await t.refund();
      throw e;
    }
    const excerpt = data.tidyExcerpt(r && r.text);
    if (!excerpt) {
      await t.refund();
      throw httpError(502, 'The excerpt could not be generated. Try again.');
    }
    const project = await data.update(ctxp.project.id, { excerpt, excerptGeneratedAt: new Date().toISOString() });
    return { project, excerpt, provider: r.provider, mock: !!r.mock };
  });

  route('DELETE', '/api/projects/([^/]+)', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    await data.remove(ctxp.project.id);
    return { ok: true };
  });

  route('POST', '/api/projects/([^/]+)/snapshot', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (!data.meaningfulHtml(b.html) && !String(b.text || '').trim() && data.meaningfulHtml(ctxp.row.latest_snapshot_html)) {
      const head = await data.latestCommit(ctxp.project.id);
      const diff = data.uncommittedDiff(ctxp.row, head);
      return { ok: true, updatedAt: ctxp.row.updated_at, uncommitted: { additions: diff.additions, deletions: diff.deletions, changes: diff.changes }, kept: true };
    }
    const project = await data.update(ctxp.project.id, { html: b.html, text: b.text });
    const head = await data.latestCommit(ctxp.project.id);
    const diff = data.uncommittedDiff({ ...ctxp.row, latest_snapshot_html: b.html, latest_snapshot_text: b.text }, head);
    return { ok: true, updatedAt: project && project.updated_at, uncommitted: { additions: diff.additions, deletions: diff.deletions, changes: diff.changes } };
  });

  route('GET', '/api/projects/([^/]+)/collab-token', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const color = ctxp.member && ctxp.member.color || (ctxp.user ? data.colorFor(ctxp.user.id) : '#64748b');
    const name = (ctxp.user && (ctxp.user.displayName || ctxp.user.display_name || ctxp.user.username)) || 'Visitor';
    const avatarUrl = (ctxp.user && (ctxp.user.avatarUrl || ctxp.user.avatar_url))
      || (ctxp.member && (ctxp.member.avatarUrl || ctxp.member.avatar_url))
      || null;
    const token = collab.signToken({
      projectId: ctxp.project.id,
      userId: ctxp.user && ctxp.user.id,
      canEdit: ctxp.canEdit,
      name,
      color,
      avatarUrl,
    });
    return { token, document: `project:${ctxp.project.id}`, canEdit: ctxp.canEdit, color, name, avatarUrl, expiresIn: 7200 };
  });

  route('GET', '/api/projects/([^/]+)/members', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    return { members: await data.members(ctxp.project.id) };
  });

  route('POST', '/api/projects/([^/]+)/members', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (!b.userId && !b.username && !b.email) throw httpError(400, 'Choose someone to invite');
    return invites.issue(ctxp.project, ctxp.user, b);
  });

  route('PATCH', '/api/projects/([^/]+)/members/(\\d+)', async (ctx, [id, uid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const member = await data.setRole(ctxp.project.id, Number(uid), b.role);
    return { member };
  });

  route('DELETE', '/api/projects/([^/]+)/members/(\\d+)', async (ctx, [id, uid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    const target = Number(uid);
    if (ctxp.user && target === Number(ctxp.user.id)) {
      if (ctxp.member && ctxp.member.role === 'owner') throw httpError(400, 'The owner cannot leave the project');
      await data.removeMember(ctxp.project.id, target);
      return { ok: true };
    }
    requireManage(ctxp);
    await data.removeMember(ctxp.project.id, target);
    return { ok: true };
  });

  route('GET', '/api/projects/([^/]+)/invites', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    return invites.listForProject(ctxp.project.id, ctx.url.searchParams.get('status') || 'pending');
  });

  route('POST', '/api/projects/([^/]+)/invites', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (b.userId || b.username || b.email) return invites.issue(ctxp.project, ctxp.user, b);
    const inv = await data.createInvite({
      projectId: ctxp.project.id,
      invitedBy: ctxp.user.id,
      role: b.role,
    });
    const url = siteUrl(`/p/invite/${inv.token}`);
    return { token: inv.token, url, role: inv.role, pending: true };
  });

  route('POST', '/api/projects/([^/]+)/presentations', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    if (!ctxp.canEdit) throw httpError(403, 'Only contributors can schedule a presentation');
    const b = (await ctx.body().catch(() => ({}))) || {};
    return projectMeetings.schedulePresentation(ctxp.project, ctxp.user, b);
  });

  route('POST', '/api/projects/([^/]+)/meetings', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    if (!ctxp.canEdit) throw httpError(403, 'Only contributors can start or schedule a meeting');
    const b = (await ctx.body().catch(() => ({}))) || {};
    return projectMeetings.scheduleMeeting(ctxp.project, ctxp.user, b);
  });

  route('POST', '/api/projects/([^/]+)/join', async (ctx, [id]) => {
    const u = await requireUser(ctx.req, ctx.res);
    const projectRow = await data.getBySlugOrId(id);
    if (!projectRow) throw httpError(404, 'Project not found');
    if (projectRow.visibility !== 'public') throw httpError(403, 'This project is private. Ask the owner for an invite.');
    const already = await data.membership(projectRow.id, u.id);
    if (already) return { ok: true, role: already.role };
    const b = (await ctx.body().catch(() => ({}))) || {};
    await data.requestJoin(projectRow.id, u.id, b.message);
    try {
      const notify = require('../messages/notify');
      await notify.send(projectRow.owner_id, {
        text: `${u.displayName || u.display_name || 'Someone'} asked to edit “${projectRow.title}”.`,
        links: [{ href: siteUrl(`/p/${projectRow.slug}?tab=share`), label: 'Review request' }],
      });
    } catch (_) {}
    return { ok: true, status: 'pending' };
  });

  route('GET', '/api/projects/([^/]+)/requests', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    const rows = await data.listRequests(ctxp.project.id, 'pending');
    return {
      requests: rows.map((r) => ({
        id: Number(r.id),
        message: r.message || '',
        createdAt: r.created_at,
        user: { id: Number(r.user_id), name: r.display_name, username: r.username, avatarUrl: r.avatar_url },
      })),
    };
  });

  route('POST', '/api/projects/([^/]+)/requests/(\\d+)', async (ctx, [id, rid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireManage(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const action = b.action === 'approve' ? 'approve' : 'reject';
    const result = await data.resolveRequest(Number(rid), ctxp.project.id, action);
    return result;
  });

  route('GET', '/api/projects/([^/]+)/commits', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const qstr = ctx.url.searchParams.get('q') || '';
    const limit = Number(ctx.url.searchParams.get('limit')) || 200;
    const commits = await data.listCommits(ctxp.project.id, { limit, q: qstr });
    const head = await data.latestCommit(ctxp.project.id);
    const uncommitted = data.uncommittedDiff(ctxp.row, head);
    return { commits, uncommitted: { additions: uncommitted.additions, deletions: uncommitted.deletions, changes: uncommitted.changes } };
  });

  route('POST', '/api/projects/([^/]+)/commits', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const snapshot = await data.loadDocument(ctxp.project.id);
    const commit = await data.createCommit({
      projectId: ctxp.project.id,
      authorId: ctxp.user.id,
      message: b.message,
      description: b.description,
      html: b.html != null ? b.html : ctxp.row.latest_snapshot_html,
      text: b.text != null ? b.text : ctxp.row.latest_snapshot_text,
      snapshot,
    });
    return { commit };
  });

  route('GET', '/api/projects/([^/]+)/uncommitted', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const head = await data.latestCommit(ctxp.project.id);
    const d = data.uncommittedDiff(ctxp.row, head);
    return { additions: d.additions, deletions: d.deletions, changes: d.changes, truncated: d.truncated, lines: d.lines, against: head ? data.shapeCommit(head) : null };
  });

  route('GET', '/api/projects/([^/]+)/compare', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const fromRef = ctx.url.searchParams.get('from') || ctx.url.searchParams.get('a');
    const toRef = ctx.url.searchParams.get('to') || ctx.url.searchParams.get('b');
    if (!fromRef || !toRef) throw httpError(400, 'Choose two versions to compare');
    const a = await data.resolveCompareRef(ctxp.project.id, fromRef);
    const b = await data.resolveCompareRef(ctxp.project.id, toRef);
    if (!a || !b) throw httpError(404, 'Commit not found');
    return data.compareCommits(a, b);
  });

  route('GET', '/api/projects/([^/]+)/commits/([^/]+)', async (ctx, [id, hash]) => {
    const ctxp = await load(ctx, id);
    const row = await data.getCommit(ctxp.project.id, hash);
    if (!row) throw httpError(404, 'Commit not found');
    const parent = row.parent_id ? await data.getCommit(ctxp.project.id, row.parent_id) : null;
    const diff = parent || row.plain_text
      ? data.compareCommits(parent || { plain_text: '', hash: null, message: '', description: '', additions: 0, deletions: 0, author_id: row.author_id, author_name: '', author_username: '', author_avatar: null, created_at: row.created_at, id: 0 }, row)
      : { lines: [], additions: row.additions, deletions: row.deletions };
    return { commit: data.shapeCommit(row, { includeText: true }), diff };
  });

  route('POST', '/api/projects/([^/]+)/commits/([^/]+)/restore', async (ctx, [id, hash]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const row = await data.getCommit(ctxp.project.id, hash);
    if (!row) throw httpError(404, 'Commit not found');
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (row.snapshot) await data.saveDocument(ctxp.project.id, row.snapshot);
    const commit = await data.createCommit({
      projectId: ctxp.project.id,
      authorId: ctxp.user.id,
      message: b.message || `Restore to ${String(row.hash).slice(0, 7)}`,
      description: b.description || `Restored the project to “${row.message}” (${String(row.hash).slice(0, 7)}).`,
      html: row.html,
      text: row.plain_text,
      snapshot: row.snapshot,
    });
    await collab.closeDocument(ctxp.project.id);
    return { commit, html: row.html, text: row.plain_text };
  });

  route('POST', '/api/projects/([^/]+)/commits/([^/]+)/revert', async (ctx, [id, hash]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const row = await data.getCommit(ctxp.project.id, hash);
    if (!row) throw httpError(404, 'Commit not found');
    const parent = row.parent_id ? await data.getCommit(ctxp.project.id, row.parent_id) : null;
    const head = await data.latestCommit(ctxp.project.id);
    const source = parent || { html: '', plain_text: '', snapshot: null };
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (head && Number(head.id) !== Number(row.id) && (ctxp.row.latest_snapshot_text || '') !== (row.plain_text || '')) {
      // Only a clean revert of the current version; otherwise restore the parent of this commit.
    }
    if (source.snapshot) await data.saveDocument(ctxp.project.id, source.snapshot);
    else if (!parent) await data.saveDocument(ctxp.project.id, null);
    const commit = await data.createCommit({
      projectId: ctxp.project.id,
      authorId: ctxp.user.id,
      message: b.message || `Revert ${String(row.hash).slice(0, 7)}`,
      description: b.description || `Reverted “${row.message}” (${String(row.hash).slice(0, 7)}).`,
      html: source.html || '',
      text: source.plain_text || '',
      snapshot: source.snapshot || null,
    });
    await collab.closeDocument(ctxp.project.id);
    return { commit, html: source.html || '', text: source.plain_text || '' };
  });

  route('GET', '/api/projects/([^/]+)/media', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const rows = await data.listMedia(ctxp.project.id);
    return {
      media: rows.map((r) => ({
        id: Number(r.id),
        fileId: r.file_id,
        filename: r.filename,
        url: r.url,
        mime: r.mime,
        size: Number(r.size || 0),
        createdAt: r.created_at,
        author: { name: r.author_name, username: r.author_username, avatarUrl: r.author_avatar },
      })),
    };
  });

  route('POST', '/api/projects/([^/]+)/media', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const { one } = require('../../core/db');
    const file = b.fileId ? await one('SELECT * FROM files WHERE id=$1', [b.fileId]) : null;
    if (!file) throw httpError(400, 'Upload a file first');
    const url = b.url || file.url;
    const rec = await data.addMedia(ctxp.project.id, ctxp.user.id, {
      id: file.id,
      filename: file.filename || b.filename || 'file',
      url,
      mime: file.mime || b.mime || '',
      size: file.size_bytes || file.size || b.size || 0,
    });
    return { media: { id: Number(rec.id), fileId: rec.file_id, filename: rec.filename, url: rec.url, mime: rec.mime, size: Number(rec.size || 0), createdAt: rec.created_at } };
  });

  route('DELETE', '/api/projects/([^/]+)/media/(\\d+)', async (ctx, [id, mid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    const rec = await data.getMedia(ctxp.project.id, Number(mid));
    if (!rec) throw httpError(404, 'File not found');
    if (!ctxp.canManage && Number(rec.user_id) !== Number(ctxp.user.id) && !ctxp.canEdit) throw httpError(403, 'You cannot remove this file');
    if (!ctxp.canEdit) throw httpError(403, 'You cannot remove this file');
    await data.removeMedia(ctxp.project.id, Number(mid));
    return { ok: true };
  });

  route('GET', '/api/projects/([^/]+)/comments', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    return { comments: await data.listComments(ctxp.project.id) };
  });

  route('POST', '/api/projects/([^/]+)/comments', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    if (!ctxp.member && !ctxp.canEdit) throw httpError(403, 'Join this project to comment');
    const b = (await ctx.body().catch(() => ({}))) || {};
    const comment = await data.addComment(ctxp.project.id, ctxp.user.id, b);
    return { comment };
  });

  route('POST', '/api/projects/([^/]+)/comments/(\\d+)/resolve', async (ctx, [id, cid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const comment = await data.resolveComment(ctxp.project.id, Number(cid), b.resolved !== false);
    return { comment };
  });

  route('DELETE', '/api/projects/([^/]+)/comments/(\\d+)', async (ctx, [id, cid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    await data.removeComment(ctxp.project.id, Number(cid), ctxp.user.id, ctxp.canManage);
    return { ok: true };
  });

  route('GET', '/api/projects/([^/]+)/export', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const format = ctx.url.searchParams.get('format') || 'pdf';
    try {
      const out = await exportProject({ ...ctxp.project, html: ctxp.row.latest_snapshot_html, text: ctxp.row.latest_snapshot_text }, format);
      const inline = ctx.url.searchParams.get('download') === '0';
      return fileResponse(out.raw, out.type, out.filename, inline);
    } catch (e) {
      console.error('[projects] export', format, e && e.cause || e);
      const err = httpError(e.status || 500, e.message || `Couldn't export this project as ${format}. Please try again.`);
      err.expose = true;
      throw err;
    }
  });

  async function requireMeetingMod(ctx, code) {
    const u = await requireUser(ctx.req, ctx.res);
    const { getMeeting } = require('../../rooms/store');
    const meeting = getMeeting(code);
    if (!meeting) throw httpError(404, 'That meeting is not live');
    const rp = roomParticipant(ctx.req, code);
    const actor = (rp && rp.participant) || [...meeting.participants.values()].find((p) => Number(p.userId) === Number(u.id));
    if (!actor || (actor.role !== 'host' && actor.role !== 'cohost' && !actor.isHost)) {
      throw httpError(403, 'Only the host or a co-host can share a project');
    }
    return { u, meeting };
  }

  route('GET', '/api/meeting/([A-Za-z0-9-]+)/project-share', async (ctx, [code]) => {
    const share = await data.activeShare(code);
    if (!share) return { share: null };
    return { share: { projectId: Number(share.project_id), slug: share.slug, title: share.title, mode: share.mode, code: share.code } };
  });

  route('POST', '/api/meeting/([A-Za-z0-9-]+)/project-share', async (ctx, [code]) => {
    const { u, meeting } = await requireMeetingMod(ctx, code);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const projectRow = await data.getBySlugOrId(b.projectId || b.slug);
    if (!projectRow) throw httpError(404, 'Project not found');
    const member = await data.membership(projectRow.id, u.id);
    if (!data.canRead(projectRow, member, {})) throw httpError(403, 'You cannot share a project you cannot open');
    const mode = b.mode === 'editable' ? 'editable' : 'readonly';
    const row = await data.shareInMeeting({ code, historyId: meeting.historyId || null, projectId: projectRow.id, mode, sharedBy: u.id });
    const share = { id: Number(row.id), projectId: Number(projectRow.id), slug: projectRow.slug, title: projectRow.title, mode, sharedBy: u.id };
    meeting.projectShare = share;
    try { require('../../rooms/store').broadcast(code, { type: 'project-share', share }); } catch (_) {}
    return { share };
  });

  route('DELETE', '/api/meeting/([A-Za-z0-9-]+)/project-share', async (ctx, [code]) => {
    const { meeting } = await requireMeetingMod(ctx, code);
    await data.endShare(code);
    meeting.projectShare = null;
    try { require('../../rooms/store').broadcast(code, { type: 'project-share-end' }); } catch (_) {}
    return { ok: true };
  });
};
