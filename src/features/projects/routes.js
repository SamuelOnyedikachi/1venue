const data = require('./data');
const files = require('./files');
const invites = require('./invites');
const projectMeetings = require('./meetings');
const collab = require('./collab');
const { exportProject } = require('./export');
const plans = require('../../lib/plans');
const { siteUrl } = require('../../config');
const live = require('./live');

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
    await files.ensureProjectFiles(projectRow);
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

  function accessOf(ctxp, file) {
    return files.fileAccess(file, { userId: ctxp.user && ctxp.user.id, ownerId: ctxp.row.owner_id, member: !!ctxp.member });
  }
  /** Adds what this person can do with the file, for the file menu. */
  function withAccess(ctxp, file) {
    if (!file) return file;
    const a = accessOf(ctxp, file);
    return { ...file, mine: a.isCreator, canRename: a.rename && ctxp.canEdit, canDelete: a.remove && ctxp.canEdit, canSetVisibility: a.setVisibility && ctxp.canEdit };
  }
  async function visibleFiles(ctxp, opts) {
    const list = await files.listFiles(ctxp.project.id, opts);
    return list.filter((f) => accessOf(ctxp, f).see).map((f) => withAccess(ctxp, f));
  }
  /** A file this person may open, or 404 (private files look like they do not exist). */
  async function seeFile(ctxp, fileId, opts = {}) {
    const file = await files.getFile(ctxp.project.id, Number(fileId), { includeSnapshot: true, ...opts });
    if (!file || !accessOf(ctxp, file).see) throw httpError(404, 'File not found');
    return file;
  }

  async function currentFile(ctx, ctxp, body) {
    const raw = (body && (body.fileId || body.file)) || ctx.url.searchParams.get('file') || ctx.url.searchParams.get('fileId');
    let file = await files.resolveFile(ctxp.project.id, raw ? Number(raw) : 0, { includeSnapshot: true });
    if (raw && !file) throw httpError(404, 'File not found');
    if (file && !accessOf(ctxp, file).see) {
      if (raw && Number(raw) === Number(file.id)) throw httpError(404, 'File not found');
      const first = (await visibleFiles(ctxp))[0];
      file = first ? await files.getFile(ctxp.project.id, first.id, { includeSnapshot: true }) : null;
    }
    return file;
  }

  function snapOf(file, row) {
    if (!file) return row;
    return { ...row, latest_snapshot_html: file.html || '', latest_snapshot_text: file.text || '', latest_snapshot_json: file.json || '', updated_at: file.updatedAt };
  }

  async function uncommittedPayload(ctxp, file, snap) {
    if (!ctxp.canEdit || !ctxp.user) return null;
    const head = await data.latestCommit(ctxp.project.id, file && file.id);
    if (file) return data.uncommittedForUser(file, ctxp.user.id, head, file.kind);
    const d = data.uncommittedDiff(snap || snapOf(file, ctxp.row), head, { kind: file && file.kind });
    return { additions: d.additions, deletions: d.deletions, changes: d.changes };
  }

  function shapeShare(row, file, extra = {}) {
    if (!row) return null;
    return {
      id: row.id ? Number(row.id) : undefined,
      projectId: Number(row.project_id || (extra.project && extra.project.id) || extra.projectId),
      slug: row.slug || (extra.project && extra.project.slug),
      title: row.title || (extra.project && extra.project.title),
      mode: row.mode,
      code: row.code,
      fileId: (file && file.id) || (row.file_id ? Number(row.file_id) : null),
      fileKind: (file && file.kind) || extra.fileKind || null,
      fileTitle: (file && file.title) || extra.fileTitle || null,
      presentIndex: Number(row.present_index || extra.presentIndex || 0) || 0,
      sharedBy: extra.sharedBy || row.shared_by || null,
    };
  }

  route('GET', '/api/projects', async (ctx) => {
    const u = await getAuthUser(ctx.req, ctx.res);
    const q = ctx.url.searchParams.get('q') || '';
    const filter = ctx.url.searchParams.get('filter') || 'all';
    const sort = ctx.url.searchParams.get('sort') || 'updated';
    if (!u) {
      const projects = await data.listProjects(null, { q, filter, sort });
      return { projects, owned: 0, cap: 0, remaining: null, filter, sort, q, guest: true };
    }
    const ent = await plans.entitlements(u.id);
    const cap = Number(ent.limits.projects || 0);
    const owned = await data.countOwned(u.id);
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
    const file = await currentFile(ctx, ctxp);
    const fileList = await visibleFiles(ctxp);
    const snap = snapOf(file, ctxp.row);
    const [members, head, comments] = await Promise.all([
      data.members(ctxp.project.id),
      data.latestCommit(ctxp.project.id, file && file.id),
      data.listComments(ctxp.project.id, file && file.id),
    ]);
    const pending = ctxp.user && !ctxp.member && ctxp.project.visibility === 'public'
      ? await data.pendingRequest(ctxp.project.id, ctxp.user.id)
      : null;
    const payload = {
      project: ctxp.project,
      files: fileList,
      file,
      members,
      canEdit: ctxp.canEdit,
      canManage: ctxp.canManage,
      latestCommit: head ? data.shapeCommit(head, { includeText: true }) : null,
      comments,
      joinRequested: !!(pending && pending.status === 'pending'),
      meetingShare: ctxp.meetingShare ? shapeShare(ctxp.meetingShare, file ? await files.getFile(ctxp.project.id, ctxp.meetingShare.file_id) : null) : null,
    };
    if (ctxp.canEdit) {
      payload.uncommitted = await uncommittedPayload(ctxp, file, snap);
    }
    return payload;
  });

  route('PATCH', '/api/projects/([^/]+)', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    const b = (await ctx.body().catch(() => ({}))) || {};
    const patch = {};
    if (b.html != null || b.text != null || b.json != null) {
      requireEdit(ctxp);
      const file = await currentFile(ctx, ctxp, b);
      if (file) {
        await files.updateFile(ctxp.project.id, file.id, { html: b.html, text: b.text, json: b.json });
      } else {
        if (b.html != null) patch.html = b.html;
        if (b.text != null) patch.text = b.text;
      }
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
    const text = String(await files.allText(ctxp.project.id) || ctxp.row.latest_snapshot_text || '').trim();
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
    const file = await currentFile(ctx, ctxp, b);
    const snap = snapOf(file, ctxp.row);
    const csv = require('./sheet-csv');
    const bookMod = require('./sheet-book');
    const kind = file && file.kind;
    if (kind === 'sheet') {
      if (b.json != null && String(b.json).trim()) b.text = csv.sheetToText(b.json);
      else b.text = csv.compactSheetText(b.text || '');
    }
    const hasJson = !!(kind === 'sheet' && b.json != null && String(b.json).trim() && bookMod.workbookHasContent(b.json));
    const incomingEmpty = !data.meaningfulHtml(b.html) && !String(b.text || '').trim() && !hasJson;
    let existingMeaningful = data.meaningfulHtml(snap.latest_snapshot_html || snap.latest_snapshot_text);
    if (kind === 'sheet') {
      existingMeaningful = bookMod.workbookHasContent(snap.latest_snapshot_json || '') || !!csv.compactSheetText(snap.latest_snapshot_text || '').trim();
    }
    const incoming = { html: b.html || '', text: b.text || '', json: b.json };
    if (incomingEmpty && existingMeaningful) {
      return { ok: true, updatedAt: snap.updated_at, uncommitted: await uncommittedPayload(ctxp, file, snap), kept: true, fileId: file && file.id };
    }
    if (file && data.sameSnapshot(incoming, { html: snap.latest_snapshot_html, text: snap.latest_snapshot_text, json: (file && file.json) || snap.latest_snapshot_json, latest_snapshot_html: snap.latest_snapshot_html, latest_snapshot_text: snap.latest_snapshot_text, latest_snapshot_json: (file && file.json) || snap.latest_snapshot_json }, kind)) {
      return { ok: true, updatedAt: snap.updated_at, uncommitted: await uncommittedPayload(ctxp, file, snap), unchanged: true, fileId: file && file.id };
    }
    const head = await data.latestCommit(ctxp.project.id, file && file.id);
    let uncommitted;
    if (file) {
      uncommitted = await data.recordUserEdit({ file: { ...file, html: snap.latest_snapshot_html, text: snap.latest_snapshot_text, json: file.json || snap.latest_snapshot_json || '' }, userId: ctxp.user.id, kind, incoming, head });
      await files.updateFile(ctxp.project.id, file.id, { html: b.html, text: b.text, json: b.json });
    } else {
      await data.update(ctxp.project.id, { html: b.html, text: b.text });
      const d = data.uncommittedDiff({ latest_snapshot_html: b.html, latest_snapshot_text: b.text, latest_snapshot_json: b.json, kind }, head, { kind });
      uncommitted = { additions: d.additions, deletions: d.deletions, changes: d.changes };
    }
    const next = file ? await files.getFile(ctxp.project.id, file.id, { includeSnapshot: true }) : null;
    return { ok: true, updatedAt: (next && next.updatedAt) || undefined, uncommitted, fileId: file && file.id };
  });

  route('GET', '/api/projects/([^/]+)/collab-token', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const color = ctxp.member && ctxp.member.color || (ctxp.user ? data.colorFor(ctxp.user.id) : '#64748b');
    const name = (ctxp.user && (ctxp.user.displayName || ctxp.user.display_name || ctxp.user.username)) || 'Visitor';
    const avatarUrl = (ctxp.user && (ctxp.user.avatarUrl || ctxp.user.avatar_url))
      || (ctxp.member && (ctxp.member.avatarUrl || ctxp.member.avatar_url))
      || null;
    const file = await currentFile(ctx, ctxp);
    // Sheets in a meeting share are view/follow only.
    let canEdit = ctxp.canEdit;
    if (file && file.kind === 'sheet' && ctxp.meetingShare) canEdit = false;
    const token = collab.signToken({
      projectId: ctxp.project.id,
      fileId: file && file.id,
      userId: ctxp.user && ctxp.user.id,
      canEdit,
      name,
      color,
      avatarUrl,
    });
    return {
      token,
      document: file ? `file:${file.id}` : `project:${ctxp.project.id}`,
      canEdit,
      color,
      name,
      avatarUrl,
      expiresIn: 7200,
      fileId: file && file.id,
      kind: file && file.kind,
    };
  });

  // v111: the project's group chat + any call going on in it. Members only (owner, editors, viewers who
  // were added); public visitors and meeting-share viewers are refused here and in Messages.
  route('GET', '/api/projects/([^/]+)/chat', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    if (!ctxp.member) throw httpError(403, 'Only people on this project can open its chat');
    const chat = require('./chat');
    const conversationId = await chat.ensure(ctxp.project.id);
    if (!conversationId) throw httpError(500, 'Project chat could not be opened');
    const svc = require('../messages/service');
    const conversation = await svc.getConversation(ctxp.user.id, conversationId).then((r) => r.conversation || r).catch(() => null);
    const call = await require('../messages/calls').openCall(conversationId);
    return { conversationId, conversation, call, callMax: Math.max(2, Number(process.env.PROJECT_CALL_MAX) || 8) };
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
    requireEdit(ctxp);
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

  route('POST', '/api/projects/([^/]+)/invites/(\\d+)/revoke', async (ctx, [id, iid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    return invites.revoke(ctxp.project, Number(iid));
  });

  route('DELETE', '/api/projects/([^/]+)/invites/(\\d+)', async (ctx, [id, iid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    return invites.revoke(ctxp.project, Number(iid));
  });

  route('POST', '/api/projects/([^/]+)/presentations', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    if (!ctxp.canEdit) throw httpError(403, 'Only contributors can schedule a presentation');
    const b = (await ctx.body().catch(() => ({}))) || {};
    const file = await files.pickPresentationFile(ctxp.project.id, b.fileId || b.file);
    return projectMeetings.schedulePresentation(ctxp.project, ctxp.user, { ...b, fileId: file && file.id });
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
    const file = await currentFile(ctx, ctxp);
    const qstr = ctx.url.searchParams.get('q') || '';
    const limit = Number(ctx.url.searchParams.get('limit')) || 200;
    const commits = await data.listCommits(ctxp.project.id, { limit, q: qstr, fileId: file && file.id });
    const out = { commits };
    if (ctxp.canEdit) out.uncommitted = await uncommittedPayload(ctxp, file, snapOf(file, ctxp.row));
    return out;
  });

  route('POST', '/api/projects/([^/]+)/commits', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const file = await currentFile(ctx, ctxp, b);
    const snapshot = await data.loadDocument(ctxp.project.id, file && file.id);
    const snap = snapOf(file, ctxp.row);
    const commit = await data.createCommit({
      projectId: ctxp.project.id,
      authorId: ctxp.user.id,
      fileId: file && file.id,
      message: b.message,
      description: b.description,
      html: b.html != null ? b.html : snap.latest_snapshot_html,
      text: b.text != null ? b.text : snap.latest_snapshot_text,
      json: b.json,
      snapshot,
    });
    live.publish(ctxp.project.id, 'committed', { file, by: ctxp.user.id });
    const head = await data.latestCommit(ctxp.project.id, file && file.id);
    const uncommitted = file ? await data.uncommittedForUser(file, ctxp.user.id, head, file.kind) : { additions: 0, deletions: 0, changes: 0 };
    return { commit, fileId: file && file.id, uncommitted };
  });

  /** Ctrl+S → commit overlay: a suggested message and description for this person's own uncommitted changes. */
  route('POST', '/api/projects/([^/]+)/commit-message', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const file = await currentFile(ctx, ctxp, b);
    const row = file ? await require('./uncommitted').loadPersonal(file.id, ctxp.user.id) : null;
    if (!row) return { message: '', description: '', source: 'none', changes: 0 };
    const head = await data.latestCommit(ctxp.project.id, file.id);
    const d = data.uncommittedDiff({ latest_snapshot_html: row.html, latest_snapshot_text: row.text, latest_snapshot_json: row.json, kind: file.kind }, head, { kind: file.kind });
    if (!d.changes) return { message: '', description: '', source: 'none', changes: 0 };
    const out = await require('./commit-message').suggest({ file, diff: d, userId: ctxp.user.id });
    return { ...out, changes: d.changes };
  });

  route('GET', '/api/projects/([^/]+)/uncommitted', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    if (!ctxp.canEdit) throw httpError(403, 'Editors only');
    const file = await currentFile(ctx, ctxp);
    const head = await data.latestCommit(ctxp.project.id, file && file.id);
    const mine = await uncommittedPayload(ctxp, file, snapOf(file, ctxp.row));
    const row = mine && mine.changes ? await require('./uncommitted').loadPersonal(file && file.id, ctxp.user.id) : null;
    const d = row
      ? data.uncommittedDiff({ latest_snapshot_html: row.html, latest_snapshot_text: row.text, latest_snapshot_json: row.json, kind: file && file.kind }, head, { kind: file && file.kind })
      : { additions: 0, deletions: 0, changes: 0, truncated: false, lines: [] };
    return { additions: d.additions, deletions: d.deletions, changes: d.changes, truncated: d.truncated, lines: d.lines, against: head ? data.shapeCommit(head) : null, fileId: file && file.id };
  });

  route('GET', '/api/projects/([^/]+)/compare', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const fromRef = ctx.url.searchParams.get('from') || ctx.url.searchParams.get('a');
    const toRef = ctx.url.searchParams.get('to') || ctx.url.searchParams.get('b');
    if (!fromRef || !toRef) throw httpError(400, 'Choose two versions to compare');
    const working = /^(working|working-copy|working_copy|uncommitted)$/i;
    if ((working.test(fromRef) || working.test(toRef)) && !ctxp.canEdit) throw httpError(403, 'Editors only');
    const file = await currentFile(ctx, ctxp);
    const a = await data.resolveCompareRef(ctxp.project.id, fromRef, file && file.id);
    const b = await data.resolveCompareRef(ctxp.project.id, toRef, file && file.id);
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
    const fileId = row.file_id || (await currentFile(ctx, ctxp, b) || {}).id;
    if (row.snapshot) await data.saveDocument(ctxp.project.id, row.snapshot, fileId);
    const commit = await data.createCommit({
      projectId: ctxp.project.id,
      authorId: ctxp.user.id,
      fileId,
      message: b.message || `Restore to ${String(row.hash).slice(0, 7)}`,
      description: b.description || `Restored the project to “${row.message}” (${String(row.hash).slice(0, 7)}).`,
      html: row.html,
      text: row.plain_text,
      snapshot: row.snapshot,
    });
    await collab.closeDocument(ctxp.project.id, fileId);
    return { commit, html: row.html, text: row.plain_text };
  });

  route('POST', '/api/projects/([^/]+)/commits/([^/]+)/revert', async (ctx, [id, hash]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const row = await data.getCommit(ctxp.project.id, hash);
    if (!row) throw httpError(404, 'Commit not found');
    const fileId = row.file_id || (await currentFile(ctx, ctxp) || {}).id;
    const parent = row.parent_id ? await data.getCommit(ctxp.project.id, row.parent_id) : null;
    const head = await data.latestCommit(ctxp.project.id, fileId);
    const source = parent || { html: '', plain_text: '', snapshot: null };
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (head && Number(head.id) !== Number(row.id) && (ctxp.row.latest_snapshot_text || '') !== (row.plain_text || '')) {
      // Only a clean revert of the current version; otherwise restore the parent of this commit.
    }
    if (source.snapshot) await data.saveDocument(ctxp.project.id, source.snapshot, fileId);
    else if (!parent) await data.saveDocument(ctxp.project.id, null, fileId);
    const commit = await data.createCommit({
      projectId: ctxp.project.id,
      authorId: ctxp.user.id,
      fileId,
      message: b.message || `Revert ${String(row.hash).slice(0, 7)}`,
      description: b.description || `Reverted “${row.message}” (${String(row.hash).slice(0, 7)}).`,
      html: source.html || '',
      text: source.plain_text || '',
      snapshot: source.snapshot || null,
    });
    await collab.closeDocument(ctxp.project.id, fileId);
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
    const file = await currentFile(ctx, ctxp);
    return { comments: await data.listComments(ctxp.project.id, file && file.id), fileId: file && file.id };
  });

  route('POST', '/api/projects/([^/]+)/comments', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    if (!ctxp.member && !ctxp.canEdit) throw httpError(403, 'Join this project to comment');
    const b = (await ctx.body().catch(() => ({}))) || {};
    const file = await currentFile(ctx, ctxp, b);
    const comment = await data.addComment(ctxp.project.id, ctxp.user.id, { ...b, fileId: file && file.id });
    live.publish(ctxp.project.id, 'comment-added', { file, by: ctxp.user.id, extra: { commentId: comment && Number(comment.id) } });
    return { comment };
  });

  route('POST', '/api/projects/([^/]+)/comments/(\\d+)/resolve', async (ctx, [id, cid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const comment = await data.resolveComment(ctxp.project.id, Number(cid), b.resolved !== false);
    live.publish(ctxp.project.id, 'comment-resolved', { fileId: comment && comment.fileId, by: ctxp.user.id, extra: { commentId: Number(cid), resolved: b.resolved !== false } });
    return { comment };
  });

  route('DELETE', '/api/projects/([^/]+)/comments/(\\d+)', async (ctx, [id, cid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    await data.removeComment(ctxp.project.id, Number(cid), ctxp.user.id, ctxp.canManage);
    live.publish(ctxp.project.id, 'comment-deleted', { by: ctxp.user.id, extra: { commentId: Number(cid) } });
    return { ok: true };
  });


  async function applyImport(ctxp, b, { replaceFile } = {}) {
    const importer = require('./import-file');
    const uploadImage = async (buf, filename, mime) => {
      const storage = require('../../venue/storage');
      const rec = await storage.save(buf, {
        filename: filename || 'image.png',
        mime: mime || 'image/png',
        ownerUserId: ctxp.user && ctxp.user.id,
        purpose: 'content',
      });
      try {
        await data.addMedia(ctxp.project.id, ctxp.user.id, {
          id: rec.id,
          filename: rec.filename,
          url: rec.url,
          mime: rec.mime,
          size: rec.size,
        });
      } catch (_) {}
      return rec.url;
    };
    const parsed = await importer.parseImport({
      format: b.format || (b.filename && importer.extOf(b.filename)),
      filename: b.filename,
      base64: b.base64 || b.data,
      text: b.text || b.csv || b.md || '',
      html: b.html,
      uploadImage,
    });
    const title = importer.titleFromName(b.filename, parsed.kind === 'sheet' ? 'Spreadsheet' : parsed.kind === 'slides' ? 'Presentation' : 'Document');
    if (replaceFile) {
      if (replaceFile.kind !== parsed.kind) {
        throw httpError(400, 'This file is a ' + replaceFile.kind + ', and that import is a ' + parsed.kind);
      }
      const next = await files.updateFile(ctxp.project.id, replaceFile.id, {
        html: parsed.html || '',
        text: parsed.text || '',
        json: parsed.json || '',
        title: b.rename ? title : undefined,
      });
      live.publish(ctxp.project.id, 'file-updated', { file: next, by: ctxp.user.id });
      return { file: withAccess(ctxp, next), truncated: !!parsed.truncated, created: false };
    }
    const created = await files.createFile(ctxp.project.id, {
      kind: parsed.kind,
      title,
      html: parsed.html || '',
      text: parsed.text || '',
      json: parsed.json || '',
      createdBy: ctxp.user.id,
    });
    live.publish(ctxp.project.id, 'file-created', { file: created, by: ctxp.user.id });
    return { file: withAccess(ctxp, created), truncated: !!parsed.truncated, created: true };
  }

  route('POST', '/api/projects/([^/]+)/files/import', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    let replaceFile = null;
    if (b.replaceFileId || b.fileId) {
      replaceFile = await seeFile(ctxp, Number(b.replaceFileId || b.fileId));
    }
    return applyImport(ctxp, b, { replaceFile });
  });

  route('POST', '/api/projects/([^/]+)/files/(\\d+)/import', async (ctx, [id, fid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const file = await seeFile(ctxp, fid);
    const b = (await ctx.body().catch(() => ({}))) || {};
    return applyImport(ctxp, b, { replaceFile: file });
  });

  route('GET', '/api/projects/([^/]+)/export', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const format = ctx.url.searchParams.get('format') || 'pdf';
    try {
      const wantZip = String(format).toLowerCase() === 'zip';
      const file = wantZip ? null : await currentFile(ctx, ctxp);
      const snap = snapOf(file, ctxp.row);
      // Per-format exports are for the selected file only. Sibling files are loaded just for the zip, or to resolve
      // a sheet embedded in this document; they are never exported themselves.
      let packFiles = [];
      const needsSiblings = wantZip || (file && file.kind === 'doc' && /data-type="sheet-embed"/.test(file.html || ''));
      if (needsSiblings) {
        const list = await visibleFiles(ctxp);
        for (const f of list) {
          const full = await files.getFile(ctxp.project.id, f.id, { includeSnapshot: true });
          if (full) packFiles.push(full);
        }
      }
      const out = await exportProject({
        ...ctxp.project,
        title: (file && file.title) || ctxp.project.title,
        html: snap.latest_snapshot_html,
        text: snap.latest_snapshot_text,
        // The exporters prefer latestSnapshot*; the project row's copy is the all-files rollup (refreshed by any
        // file PATCH), so single-file exports must override it with this file's own content.
        latestSnapshotHtml: snap.latest_snapshot_html,
        latestSnapshotText: snap.latest_snapshot_text,
        json: file && file.json,
        kind: (file && file.kind) || 'doc',
        theme: file && file.theme,
        pageSetup: file && file.pageSetup,
        files: packFiles,
        singleFile: !wantZip,
      }, format);
      const inline = ctx.url.searchParams.get('download') === '0';
      return fileResponse(out.raw, out.type, out.filename, inline);
    } catch (e) {
      console.error('[projects] export', format, e && e.cause || e);
      const err = httpError(e.status || 500, e.message || `Couldn't export this project as ${format}. Please try again.`);
      err.expose = true;
      throw err;
    }
  });

  // Presenting a project file: hosts/co-hosts, or anyone the host lets present (screen share permission).
  async function requireMeetingPresenter(ctx, code) {
    const u = await requireUser(ctx.req, ctx.res);
    const { getMeeting } = require('../../rooms/store');
    const meeting = getMeeting(code);
    if (!meeting) throw httpError(404, 'That meeting is not live');
    const rp = roomParticipant(ctx.req, code);
    const actor = (rp && rp.participant) || [...meeting.participants.values()].find((p) => Number(p.userId) === Number(u.id));
    if (!actor) throw httpError(403, 'Join the meeting to present');
    const mod = actor.role === 'host' || actor.role === 'cohost' || !!actor.isHost;
    if (!mod && !require('../../lib/permissions').can(meeting, actor, 'screenShare')) throw httpError(403, 'The host controls who can present');
    return { u, meeting, actor, mod };
  }
  /** Who can present a project in a meeting: public projects, or private ones you own or edit. */
  const canPresentProject = (projectRow, member) => projectRow.visibility === 'public' || data.canEdit(member);
  // Sharer or a host can turn pages / stop a project they presented.
  async function requireShareControl(ctx, code) {
    const r = await requireMeetingPresenter(ctx, code);
    if (r.mod) return r;
    const s = r.meeting.projectShare;
    if (!s || Number(s.sharedBy) !== Number(r.u.id)) throw httpError(403, 'Only the host or whoever is presenting can do that');
    return r;
  }

  route('GET', '/api/meeting/([A-Za-z0-9-]+)/presentable-projects', async (ctx, [code]) => {
    const { u } = await requireMeetingPresenter(ctx, code);
    const q = String(ctx.url.searchParams.get('q') || '').slice(0, 80);
    const rows = await data.listProjects(u.id, { q, filter: 'all', sort: 'updated', limit: 60 });
    const projects = rows.filter((p) => p.visibility === 'public' || p.role === 'owner' || p.role === 'editor');
    return { projects };
  });


  route('GET', '/api/projects/([^/]+)/files', async (ctx, [id]) => {
    const ctxp = await load(ctx, id);
    const trash = ctx.url.searchParams.get('trash') === '1' || ctx.url.searchParams.get('trash') === 'true';
    return { files: await visibleFiles(ctxp, { trash }) };
  });

  route('POST', '/api/projects/([^/]+)/files', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    if (b.kind && !files.KINDS.has(b.kind)) throw httpError(400, 'Choose a document, spreadsheet, or presentation');
    const vis = files.VISIBILITIES.has(b.visibility) ? b.visibility : 'public';
    const file = await files.createFile(ctxp.project.id, { kind: b.kind, title: b.title, theme: b.theme, html: b.html, text: b.text, json: b.json, createdBy: ctxp.user.id, visibility: vis });
    live.publish(ctxp.project.id, 'file-created', { file, by: ctxp.user.id });
    return { file: withAccess(ctxp, file) };
  });

  route('POST', '/api/projects/([^/]+)/files/reorder', async (ctx, [id]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    await files.reorderFiles(ctxp.project.id, b.ids || b.files);
    live.publish(ctxp.project.id, 'files-reordered', { by: ctxp.user.id });
    return { files: await visibleFiles(ctxp) };
  });

  route('GET', '/api/projects/([^/]+)/files/(\\d+)', async (ctx, [id, fid]) => {
    const ctxp = await load(ctx, id);
    const file = await seeFile(ctxp, fid, { includeDeleted: true });
    return { file: withAccess(ctxp, file) };
  });

  route('PATCH', '/api/projects/([^/]+)/files/(\\d+)', async (ctx, [id, fid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const cur = await seeFile(ctxp, fid);
    const a = accessOf(ctxp, cur);
    if (b.title != null && !a.rename) throw httpError(403, 'Only the project owner or the person who added this file can rename it');
    if (b.visibility != null) {
      if (!a.setVisibility) throw httpError(403, 'Only the project owner or the person who added this file can change who sees it');
      if (!files.VISIBILITIES.has(b.visibility)) throw httpError(400, 'Choose public, contributors only, or private');
    }
    const patch = {};
    if (b.title != null) patch.title = b.title;
    if (b.theme != null) patch.theme = b.theme;
    if (b.visibility != null) patch.visibility = b.visibility;
    // Page setup (size, orientation, margins) is formatting, like the theme: any editor may change it.
    if (b.pageSetup != null) {
      if (!cur || (cur.kind !== 'doc' && cur.kind !== 'sheet')) throw httpError(400, 'Page setup is for documents and spreadsheets');
      patch.pageSetup = b.pageSetup;
    }
    const file = await files.updateFile(ctxp.project.id, Number(fid), patch);
    // Everyone on the project refetches the list (the server filters it), so a file that became private disappears for them.
    live.publish(ctxp.project.id, 'file-updated', { fileId: file.id, by: ctxp.user.id });
    return { file: withAccess(ctxp, file) };
  });

  route('DELETE', '/api/projects/([^/]+)/files/(\\d+)', async (ctx, [id, fid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const cur = await seeFile(ctxp, fid);
    if (!accessOf(ctxp, cur).remove) throw httpError(403, 'Only the project owner or the person who added this file can delete it');
    await files.softDeleteFile(ctxp.project.id, Number(fid));
    await collab.closeDocument(ctxp.project.id, Number(fid));
    live.publish(ctxp.project.id, 'file-deleted', { file: cur, by: ctxp.user.id });
    return { ok: true };
  });

  route('POST', '/api/projects/([^/]+)/files/(\\d+)/restore', async (ctx, [id, fid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    const cur = await seeFile(ctxp, fid, { includeDeleted: true });
    if (!accessOf(ctxp, cur).remove) throw httpError(403, 'Only the project owner or the person who added this file can restore it');
    const file = await files.restoreFile(ctxp.project.id, Number(fid));
    live.publish(ctxp.project.id, 'file-restored', { file, by: ctxp.user.id });
    return { file: withAccess(ctxp, file) };
  });

  route('POST', '/api/projects/([^/]+)/files/(\\d+)/duplicate', async (ctx, [id, fid]) => {
    const ctxp = await load(ctx, id, { auth: true });
    requireEdit(ctxp);
    await seeFile(ctxp, fid);
    const file = await files.duplicateFile(ctxp.project.id, Number(fid), ctxp.user.id);
    live.publish(ctxp.project.id, 'file-created', { file, by: ctxp.user.id });
    return { file: withAccess(ctxp, file) };
  });

  route('GET', '/api/meeting/([A-Za-z0-9-]+)/project-share', async (ctx, [code]) => {
    const share = await data.activeShare(code);
    if (!share) return { share: null };
    const file = share.file_id ? await files.getFile(share.project_id, share.file_id) : await files.pickPresentationFile(share.project_id);
    return { share: shapeShare(share, file, { projectId: share.project_id }) };
  });

  route('POST', '/api/meeting/([A-Za-z0-9-]+)/project-share', async (ctx, [code]) => {
    const { u, meeting, mod } = await requireMeetingPresenter(ctx, code);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const projectRow = await data.getBySlugOrId(b.projectId || b.slug);
    if (!projectRow) throw httpError(404, 'Project not found');
    const member = await data.membership(projectRow.id, u.id);
    if (!canPresentProject(projectRow, member)) throw httpError(403, 'You can present public projects, or private ones you own or edit');
    if (!mod && meeting.projectShare && Number(meeting.projectShare.sharedBy) !== Number(u.id)) throw httpError(409, 'Someone else is presenting a project. Ask the host to stop it first');
    const file = await files.pickPresentationFile(projectRow.id, b.fileId || b.file);
    if (b.fileId && (!file || Number(file.id) !== Number(b.fileId))) throw httpError(404, 'File not found in that project');
    // Editable sharing lets the room edit, so it needs edit rights; everyone else presents read only.
    const mode = b.mode === 'editable' && data.canEdit(member) ? 'editable' : 'readonly';
    const row = await data.shareInMeeting({ code, historyId: meeting.historyId || null, projectId: projectRow.id, mode, sharedBy: u.id, fileId: file && file.id, presentIndex: b.presentIndex });
    const share = shapeShare({ ...row, slug: projectRow.slug, title: projectRow.title }, file, { project: projectRow, sharedBy: u.id });
    meeting.projectShare = share;
    try { require('../../rooms/store').broadcast(code, { type: 'project-share', share }); } catch (_) {}
    return { share };
  });

  route('POST', '/api/meeting/([A-Za-z0-9-]+)/project-share/present', async (ctx, [code]) => {
    const { meeting } = await requireShareControl(ctx, code);
    const b = (await ctx.body().catch(() => ({}))) || {};
    const row = await data.updateSharePresent(code, b.index ?? b.presentIndex);
    if (!row) throw httpError(404, 'No project is being shared');
    const file = row.file_id ? await files.getFile(row.project_id, row.file_id) : null;
    const share = shapeShare(row, file, { presentIndex: b.index ?? b.presentIndex });
    meeting.projectShare = { ...(meeting.projectShare || {}), ...share, presentIndex: share.presentIndex };
    try { require('../../rooms/store').broadcast(code, { type: 'project-share-present', presentIndex: share.presentIndex, share: meeting.projectShare }); } catch (_) {}
    return { share: meeting.projectShare };
  });

  route('DELETE', '/api/meeting/([A-Za-z0-9-]+)/project-share', async (ctx, [code]) => {
    const { meeting } = await requireShareControl(ctx, code);
    await data.endShare(code);
    meeting.projectShare = null;
    try { require('../../rooms/store').broadcast(code, { type: 'project-share-end' }); } catch (_) {}
    return { ok: true };
  });
};
