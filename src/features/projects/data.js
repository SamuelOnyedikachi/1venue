const crypto = require('node:crypto');
const { q, one, many, tx } = require('../../core/db');
const { diffLines } = require('./diff');
/** v111: keep the project's Messages group in step with project_members (never throws). */
const chatSync = (projectId) => require('./chat').sync(projectId);
const { normalizeText, isRepeatOf } = require('./ydoc');

const ROLES = ['owner', 'editor', 'viewer'];
const COLORS = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#ca8a04'];
const colorFor = (id) => COLORS[Math.abs(Number(id) || 0) % COLORS.length];

const USER_COLS = `u.id AS author_id, u.display_name AS author_name, u.username AS author_username, u.avatar_url AS author_avatar`;

function slugify(title) {
  const base = String(title || 'project')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48) || 'project';
  return base;
}

async function uniqueSlug(title) {
  const base = slugify(title);
  let slug = base;
  for (let i = 0; i < 8; i++) {
    if (!(await slugTaken(slug))) return slug;
    slug = `${base}-${crypto.randomBytes(2).toString('hex')}`;
  }
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

const CANONICAL_SLUG = /^[a-z0-9]{14}$/;
const SLUG_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
function isCanonicalSlug(s) {
  return CANONICAL_SLUG.test(String(s || ''));
}
function randomSlug() {
  let s = '';
  for (let i = 0; i < 14; i++) s += SLUG_CHARS[crypto.randomInt(SLUG_CHARS.length)];
  return s;
}
async function slugTaken(slug) {
  return !!(await one(
    'SELECT slug FROM projects WHERE slug=$1 UNION ALL SELECT slug FROM project_slug_aliases WHERE slug=$1 LIMIT 1',
    [slug]
  ));
}
async function uniqueRandomSlug() {
  for (let i = 0; i < 16; i++) {
    const slug = randomSlug();
    if (!(await slugTaken(slug))) return slug;
  }
  throw Object.assign(new Error('Could not allocate a project id'), { status: 500 });
}
async function rememberAlias(projectId, oldSlug) {
  if (!oldSlug) return;
  await q(
    `INSERT INTO project_slug_aliases (slug, project_id) VALUES ($1,$2)
     ON CONFLICT (slug) DO NOTHING`,
    [oldSlug, projectId]
  );
}
async function ensureCanonicalSlug(row) {
  if (!row || isCanonicalSlug(row.slug)) return row;
  const next = await uniqueRandomSlug();
  const old = row.slug;
  await rememberAlias(row.id, old);
  await q('UPDATE projects SET slug=$2 WHERE id=$1', [row.id, next]);
  return { ...row, slug: next };
}

function makeHash() {
  return crypto.randomBytes(6).toString('hex'); // 12-char, GitHub-like short hash
}

async function uniqueHash() {
  for (let i = 0; i < 8; i++) {
    const hash = makeHash();
    if (!(await one('SELECT id FROM project_commits WHERE hash=$1', [hash]))) return hash;
  }
  return crypto.randomBytes(8).toString('hex');
}

function tidyExcerpt(text) {
  let s = String(text || '')
    .replace(/_Generated locally:[^\n]*_?/g, '')
    .replace(/^#+\s+/gm, '')
    .replace(/\*\*?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = s.split(/(?<=[.!?])\s+/).filter(Boolean);
  s = (parts.slice(0, 2).join(' ') || s).trim();
  if (s.length > 400) s = s.slice(0, 397).replace(/\s+\S*$/, '') + '…';
  return s;
}

function meaningfulHtml(html) {
  const text = String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0;
}

async function ensureSnapshot(row) {
  if (!row) return row;
  const head = await latestCommit(row.id);
  if (meaningfulHtml(row.latest_snapshot_html) || meaningfulHtml(row.latest_snapshot_text)) {
    if (head && isRepeatOf(row.latest_snapshot_text, head.plain_text)) {
      const html = head.html || '';
      const text = head.plain_text || '';
      await q('UPDATE projects SET latest_snapshot_html=$2, latest_snapshot_text=$3 WHERE id=$1', [row.id, html, text]);
      return { ...row, latest_snapshot_html: html, latest_snapshot_text: text };
    }
    return row;
  }
  if (!head || !(meaningfulHtml(head.html) || meaningfulHtml(head.plain_text))) return row;
  const html = head.html || '';
  const text = head.plain_text || '';
  await q('UPDATE projects SET latest_snapshot_html=$2, latest_snapshot_text=$3 WHERE id=$1', [row.id, html, text]);
  return { ...row, latest_snapshot_html: html, latest_snapshot_text: text };
}

async function ensureFileSnapshot(file) {
  if (!file) return file;
  const head = await latestCommit(file.project_id, file.id);
  if (meaningfulHtml(file.latest_snapshot_html) || meaningfulHtml(file.latest_snapshot_text) || meaningfulHtml(file.latest_snapshot_json)) {
    if (head && isRepeatOf(file.latest_snapshot_text, head.plain_text)) {
      const html = head.html || '';
      const text = head.plain_text || '';
      await require('./files').updateFile(file.project_id, file.id, { html, text });
      return { ...file, latest_snapshot_html: html, latest_snapshot_text: text };
    }
    return file;
  }
  if (!head || !(meaningfulHtml(head.html) || meaningfulHtml(head.plain_text))) return file;
  const html = head.html || '';
  const text = head.plain_text || '';
  await require('./files').updateFile(file.project_id, file.id, { html, text });
  return { ...file, latest_snapshot_html: html, latest_snapshot_text: text };
}

function shapeProject(row, extras = {}) {
  if (!row) return null;
  return {
    id: Number(row.id),
    slug: row.slug,
    title: row.title,
    description: row.description || '',
    excerpt: row.excerpt || '',
    excerptGeneratedAt: row.excerpt_generated_at || null,
    visibility: row.visibility,
    ownerId: Number(row.owner_id),
    ownerName: row.owner_name || null,
    ownerUsername: row.owner_username || null,
    ownerAvatar: row.owner_avatar || null,
    latestSnapshotHtml: row.latest_snapshot_html || '',
    latestSnapshotText: row.latest_snapshot_text || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    role: row.role || extras.role || null,
    ...extras,
  };
}

function shapeMember(row) {
  return {
    userId: Number(row.user_id),
    role: row.role,
    color: row.color,
    name: row.display_name || row.author_name || '',
    username: row.username || row.author_username || '',
    avatarUrl: row.avatar_url || row.author_avatar || null,
    joinedAt: row.joined_at,
  };
}

function shapeCommit(row, { includeText = false } = {}) {
  if (!row) return null;
  return {
    id: Number(row.id),
    hash: row.hash,
    shortHash: String(row.hash || '').slice(0, 7),
    message: row.message,
    description: row.description || '',
    parentId: row.parent_id != null ? Number(row.parent_id) : null,
    additions: Number(row.additions || 0),
    deletions: Number(row.deletions || 0),
    createdAt: row.created_at,
    author: {
      id: Number(row.author_id),
      name: row.author_name || 'Someone',
      username: row.author_username || '',
      avatarUrl: row.author_avatar || null,
    },
    ...(includeText ? { html: row.html || '', text: row.plain_text || '' } : {}),
  };
}

async function membership(projectId, userId) {
  if (!userId) return null;
  return one(
    `SELECT m.*, u.display_name, u.username, u.avatar_url
       FROM project_members m JOIN users u ON u.id=m.user_id
      WHERE m.project_id=$1 AND m.user_id=$2`,
    [projectId, userId]
  );
}

async function getBySlugOrId(idOrSlug) {
  const raw = String(idOrSlug || '');
  const byId = /^\d+$/.test(raw)
    ? await one(
      `SELECT p.*, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
         FROM projects p JOIN users o ON o.id=p.owner_id WHERE p.id=$1`,
      [Number(raw)]
    )
    : null;
  const bySlug = byId || await one(
    `SELECT p.*, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
       FROM projects p JOIN users o ON o.id=p.owner_id WHERE p.slug=$1`,
    [raw]
  );
  const row = bySlug || await one(
    `SELECT p.*, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
       FROM project_slug_aliases a
       JOIN projects p ON p.id=a.project_id
       JOIN users o ON o.id=p.owner_id
      WHERE a.slug=$1`,
    [raw]
  );
  return row ? ensureCanonicalSlug(row) : null;
}

function canRead(project, member, { meetingShare } = {}) {
  if (member) return true;
  if (project.visibility === 'public') return true;
  if (meetingShare && Number(meetingShare.project_id) === Number(project.id)) return true;
  return false;
}

function canEdit(member, { meetingShare, signedIn } = {}) {
  if (meetingShare && meetingShare.mode === 'editable' && signedIn) return true;
  return !!(member && (member.role === 'owner' || member.role === 'editor'));
}

function canManage(member) {
  return !!(member && member.role === 'owner');
}


async function listProjects(userId, { q = '', filter = 'all', sort = 'updated', limit = 80 } = {}) {
  const f = ['all', 'mine', 'shared', 'public'].includes(filter) ? filter : 'all';
  const order = sort === 'newest' ? 'p.created_at DESC, p.id DESC' : 'p.updated_at DESC, p.id DESC';
  const cap = Math.min(200, Math.max(1, Number(limit) || 80));
  const terms = String(q || '').trim();
  if (!userId) {
    if (f === 'mine' || f === 'shared') return [];
    const params = [];
    const where = ["p.visibility='public'"];
    if (terms) {
      params.push('%' + terms.replace(/[%_\\]/g, '') + '%');
      where.push(`(p.title ILIKE $${params.length} OR COALESCE(p.description,'') ILIKE $${params.length} OR COALESCE(p.excerpt,'') ILIKE $${params.length})`);
    }
    const rows = await many(
      `SELECT p.*, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
         FROM projects p
         JOIN users o ON o.id=p.owner_id
        WHERE ${where.join(' AND ')}
        ORDER BY ${order}
        LIMIT ${cap}`,
      params
    );
    const out = [];
    for (const r of rows) {
      out.push(shapeProject(await ensureCanonicalSlug(r), { role: null }));
    }
    return out;
  }
  const params = [userId];
  const where = [];
  if (f === 'mine') where.push('p.owner_id=$1');
  else if (f === 'shared') where.push("m.user_id IS NOT NULL AND m.role <> 'owner'");
  else if (f === 'public') where.push("p.visibility='public'");
  else where.push("(m.user_id IS NOT NULL OR p.visibility='public')");
  if (terms) {
    params.push('%' + terms.replace(/[%_\\]/g, '') + '%');
    where.push(`(p.title ILIKE $${params.length} OR COALESCE(p.description,'') ILIKE $${params.length} OR COALESCE(p.excerpt,'') ILIKE $${params.length})`);
  }
  const rows = await many(
    `SELECT p.*, m.role, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
       FROM projects p
       JOIN users o ON o.id=p.owner_id
       LEFT JOIN project_members m ON m.project_id=p.id AND m.user_id=$1
      WHERE ${where.join(' AND ')}
      ORDER BY ${order}
      LIMIT ${cap}`,
    params
  );
  const out = [];
  for (const r of rows) {
    out.push(shapeProject(await ensureCanonicalSlug(r), { role: r.role || (r.visibility === 'public' ? 'viewer' : null) }));
  }
  return out;
}

async function listForUser(userId) {
  const rows = await many(
    `SELECT p.*, m.role, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
       FROM project_members m
       JOIN projects p ON p.id=m.project_id
       JOIN users o ON o.id=p.owner_id
      WHERE m.user_id=$1
      ORDER BY p.updated_at DESC`,
    [userId]
  );
  return rows.map((r) => shapeProject(r, { role: r.role }));
}

async function listPublicForUser(userId, { includePrivate = false } = {}) {
  const rows = includePrivate
    ? await many(
      `SELECT p.*, m.role, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
         FROM project_members m
         JOIN projects p ON p.id=m.project_id
         JOIN users o ON o.id=p.owner_id
        WHERE m.user_id=$1
        ORDER BY p.updated_at DESC`,
      [userId]
    )
    : await many(
      `SELECT p.*, 'viewer' AS role, o.display_name AS owner_name, o.username AS owner_username, o.avatar_url AS owner_avatar
         FROM projects p JOIN users o ON o.id=p.owner_id
        WHERE p.owner_id=$1 AND p.visibility='public'
        ORDER BY p.updated_at DESC`,
      [userId]
    );
  return rows.map((r) => shapeProject(r, { role: r.role }));
}

async function countOwned(userId) {
  const row = await one('SELECT COUNT(*)::int AS n FROM projects WHERE owner_id=$1', [userId]);
  return Number(row && row.n) || 0;
}

async function create({ ownerId, title, description = '', visibility = 'private' }) {
  const vis = visibility === 'public' ? 'public' : 'private';
  const slug = await uniqueRandomSlug();
  const name = String(title || 'Untitled').trim().slice(0, 120) || 'Untitled';
  const desc = String(description || '').slice(0, 500);
  const project = await one(
    `INSERT INTO projects (slug, title, description, visibility, owner_id)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [slug, name, desc, vis, ownerId]
  );
  await q(
    `INSERT INTO project_members (project_id, user_id, role, color) VALUES ($1,$2,'owner',$3)`,
    [project.id, ownerId, colorFor(ownerId)]
  );
  await q(`INSERT INTO project_documents (project_id, data) VALUES ($1, NULL)`, [project.id]);
  await require('./files').createFile(project.id, { kind: 'doc', title: name, createdBy: ownerId });
  const owner = await one('SELECT display_name AS owner_name, username AS owner_username, avatar_url AS owner_avatar FROM users WHERE id=$1', [ownerId]);
  await chatSync(project.id);
  return shapeProject({ ...project, ...owner }, { role: 'owner' });
}

async function update(projectId, patch) {
  const sets = [];
  const vals = [];
  const add = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (patch.title != null) add('title', String(patch.title).trim().slice(0, 120) || 'Untitled');
  if (patch.description != null) add('description', String(patch.description).slice(0, 500));
  if (patch.excerpt != null) add('excerpt', String(patch.excerpt).slice(0, 400));
  if (patch.excerptGeneratedAt != null) add('excerpt_generated_at', patch.excerptGeneratedAt);
  if (patch.visibility === 'public' || patch.visibility === 'private') add('visibility', patch.visibility);
  if (patch.html != null) add('latest_snapshot_html', String(patch.html));
  if (patch.text != null) add('latest_snapshot_text', String(patch.text));
  if (!sets.length) return getBySlugOrId(projectId);
  vals.push(projectId);
  await q(`UPDATE projects SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals);
  if (patch.title != null) await chatSync(projectId);
  return getBySlugOrId(projectId).then(shapeProject);
}

async function remove(projectId) {
  // The project chat's messages live in chat_messages keyed by conversation_id (no FK), so clear them first.
  await q('DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM conversations WHERE project_id=$1)', [projectId]).catch(() => {});
  await q('DELETE FROM conversations WHERE project_id=$1', [projectId]).catch(() => {});
  await q('DELETE FROM projects WHERE id=$1', [projectId]);
}

async function members(projectId) {
  const rows = await many(
    `SELECT m.*, u.display_name, u.username, u.avatar_url
       FROM project_members m JOIN users u ON u.id=m.user_id
      WHERE m.project_id=$1
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, m.joined_at`,
    [projectId]
  );
  return rows.map(shapeMember);
}

async function addMember(projectId, userId, role = 'editor') {
  const r = ['editor', 'viewer'].includes(role) ? role : 'editor';
  await q(
    `INSERT INTO project_members (project_id, user_id, role, color) VALUES ($1,$2,$3,$4)
     ON CONFLICT (project_id, user_id) DO UPDATE SET role=EXCLUDED.role`,
    [projectId, userId, r, colorFor(userId)]
  );
  await chatSync(projectId);
  return membership(projectId, userId).then(shapeMember);
}

async function setRole(projectId, userId, role) {
  if (!['editor', 'viewer'].includes(role)) throw Object.assign(new Error('Role must be editor or viewer'), { status: 400, expose: true });
  const mem = await membership(projectId, userId);
  if (!mem) throw Object.assign(new Error('Not a member'), { status: 404, expose: true });
  if (mem.role === 'owner') throw Object.assign(new Error('The owner role cannot be changed'), { status: 400, expose: true });
  await q('UPDATE project_members SET role=$3 WHERE project_id=$1 AND user_id=$2', [projectId, userId, role]);
  return membership(projectId, userId).then(shapeMember);
}

async function removeMember(projectId, userId) {
  const mem = await membership(projectId, userId);
  if (!mem) return;
  if (mem.role === 'owner') throw Object.assign(new Error('The owner cannot be removed'), { status: 400, expose: true });
  await q('DELETE FROM project_members WHERE project_id=$1 AND user_id=$2', [projectId, userId]);
  await chatSync(projectId);
}

function inviteStatus(inv) {
  if (!inv) return 'invalid';
  if (inv.accepted_at) return 'accepted';
  if (inv.revoked_at) return 'revoked';
  if (inv.declined_at) return 'declined';
  if (inv.expires_at && new Date(inv.expires_at) <= new Date()) return 'expired';
  return 'pending';
}

function inviteFail(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

async function createInvite({ projectId, invitedBy, role = 'editor', email = null, invitedUserId = null, expiresAt = null }) {
  const r = role === 'viewer' ? 'viewer' : 'editor';
  const token = crypto.randomBytes(18).toString('base64url');
  const row = await one(
    `INSERT INTO project_invites (project_id, token, role, email, invited_user_id, invited_by, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [projectId, token, r, email ? String(email).trim().toLowerCase().slice(0, 160) : null, invitedUserId || null, invitedBy, expiresAt || null]
  );
  return row;
}

const INVITE_SELECT = `SELECT i.*, p.title, p.slug, p.visibility, p.owner_id,
      iv.display_name AS inviter_name, iv.username AS inviter_username,
      iu.display_name AS invitee_name, iu.username AS invitee_username, iu.email AS invitee_account_email
    FROM project_invites i
    JOIN projects p ON p.id=i.project_id
    LEFT JOIN users iv ON iv.id=i.invited_by
    LEFT JOIN users iu ON iu.id=i.invited_user_id`;

async function inviteByToken(token) {
  return one(`${INVITE_SELECT} WHERE i.token=$1`, [String(token || '')]);
}

async function inviteById(id) {
  return one(`${INVITE_SELECT} WHERE i.id=$1`, [Number(id)]);
}

function canRespondToInvite(inv, user) {
  if (!inv || !user) return false;
  if (inv.invited_user_id) return Number(inv.invited_user_id) === Number(user.id);
  if (inv.email) return String(user.email || '').toLowerCase() === String(inv.email).toLowerCase();
  return true;
}

function shapeInvite(inv, extra = {}) {
  if (!inv) return null;
  return {
    id: Number(inv.id),
    token: inv.token,
    role: inv.role,
    email: inv.email || null,
    invitedUserId: inv.invited_user_id ? Number(inv.invited_user_id) : null,
    invitedBy: Number(inv.invited_by),
    status: inviteStatus(inv),
    expiresAt: inv.expires_at || null,
    acceptedAt: inv.accepted_at || null,
    declinedAt: inv.declined_at || null,
    revokedAt: inv.revoked_at || null,
    title: inv.title,
    slug: inv.slug,
    visibility: inv.visibility,
    projectId: Number(inv.project_id),
    inviter: inv.inviter_name || inv.inviter_username || null,
    invitee: inv.invitee_name || inv.invitee_username || inv.email || null,
    ...extra,
  };
}

async function acceptInvite(tokenOrInvite, user) {
  const inv = typeof tokenOrInvite === 'object' && tokenOrInvite && tokenOrInvite.id
    ? tokenOrInvite
    : await inviteByToken(tokenOrInvite);
  const userId = user && user.id != null ? user.id : user;
  const actor = user && user.email !== undefined ? user : await one('SELECT id, email, display_name, username FROM users WHERE id=$1', [userId]);
  if (!inv) throw inviteFail(404, 'This invite is not valid');
  const status = inviteStatus(inv);
  if (status === 'accepted') throw inviteFail(409, 'This invite has already been used');
  if (status === 'revoked') throw inviteFail(410, 'This invite is no longer valid');
  if (status === 'declined') throw inviteFail(409, 'This invite was declined');
  if (status === 'expired') throw inviteFail(410, 'This invite has expired');
  if (!canRespondToInvite(inv, actor)) {
    if (inv.invited_user_id) throw inviteFail(403, 'This invite is for another account');
    if (inv.email) throw inviteFail(403, `This invite was sent to ${inv.email}. Sign in with that email to accept it.`);
    throw inviteFail(403, 'This invite is for another account');
  }
  await addMember(inv.project_id, actor.id, inv.role);
  await q('UPDATE project_invites SET accepted_at=NOW() WHERE id=$1', [inv.id]);
  return getBySlugOrId(inv.project_id).then((p) => shapeProject(p, { role: inv.role }));
}


async function revokeInvite(id) {
  const inv = await inviteById(id);
  if (!inv) throw inviteFail(404, 'This invite is not valid');
  const status = inviteStatus(inv);
  if (status === 'accepted') throw inviteFail(409, 'This invite has already been used');
  if (status !== 'pending') throw inviteFail(409, 'This invite is no longer pending');
  await q('UPDATE project_invites SET revoked_at=NOW() WHERE id=$1', [inv.id]);
  return { ...inv, revoked_at: new Date().toISOString() };
}

async function findPendingInvite(projectId, { userId, email } = {}) {
  if (userId) {
    return one(
      `${INVITE_SELECT} WHERE i.project_id=$1 AND i.invited_user_id=$2 AND i.accepted_at IS NULL AND i.declined_at IS NULL AND i.revoked_at IS NULL ORDER BY i.id DESC`,
      [projectId, userId]
    );
  }
  if (email) {
    return one(
      `${INVITE_SELECT} WHERE i.project_id=$1 AND LOWER(i.email)=LOWER($2) AND i.accepted_at IS NULL AND i.declined_at IS NULL AND i.revoked_at IS NULL ORDER BY i.id DESC`,
      [projectId, String(email).trim().toLowerCase()]
    );
  }
  return null;
}

async function listInvitesForProject(projectId, status = 'pending') {
  const rows = await many(`${INVITE_SELECT} WHERE i.project_id=$1 ORDER BY i.id DESC`, [projectId]);
  return rows.map((r) => shapeInvite(r)).filter((r) => status === 'all' || r.status === status);
}

async function listInvitesForUser(user) {
  const email = String(user.email || '').toLowerCase();
  const rows = await many(
    `${INVITE_SELECT} WHERE i.invited_user_id=$1 OR (i.email IS NOT NULL AND LOWER(i.email)=$2) ORDER BY i.id DESC LIMIT 100`,
    [user.id, email]
  );
  return rows.map((r) => shapeInvite(r));
}

async function requestJoin(projectId, userId, message = '') {
  const existing = await one(
    'SELECT * FROM project_join_requests WHERE project_id=$1 AND user_id=$2',
    [projectId, userId]
  );
  if (existing && existing.status === 'pending') return existing;
  if (existing) {
    return one(
      `UPDATE project_join_requests SET status='pending', message=$3, created_at=NOW()
        WHERE id=$1 RETURNING *`,
      [existing.id, projectId, String(message || '').slice(0, 300)]
    );
  }
  return one(
    `INSERT INTO project_join_requests (project_id, user_id, message) VALUES ($1,$2,$3) RETURNING *`,
    [projectId, userId, String(message || '').slice(0, 300)]
  );
}

async function listRequests(projectId, status = 'pending') {
  return many(
    `SELECT r.*, u.display_name, u.username, u.avatar_url
       FROM project_join_requests r JOIN users u ON u.id=r.user_id
      WHERE r.project_id=$1 AND r.status=$2
      ORDER BY r.created_at`,
    [projectId, status]
  );
}

async function resolveRequest(requestId, projectId, action) {
  const row = await one('SELECT * FROM project_join_requests WHERE id=$1 AND project_id=$2', [requestId, projectId]);
  if (!row) throw Object.assign(new Error('Request not found'), { status: 404, expose: true });
  if (action === 'approve') {
    await addMember(projectId, row.user_id, 'editor');
    await q(`UPDATE project_join_requests SET status='approved' WHERE id=$1`, [row.id]);
  } else {
    await q(`UPDATE project_join_requests SET status='rejected' WHERE id=$1`, [row.id]);
  }
  return { ok: true, status: action === 'approve' ? 'approved' : 'rejected' };
}

async function pendingRequest(projectId, userId) {
  if (!userId) return null;
  return one(
    `SELECT * FROM project_join_requests WHERE project_id=$1 AND user_id=$2 AND status='pending'`,
    [projectId, userId]
  );
}

async function saveDocument(projectId, data, fileId) {
  await q(
    `INSERT INTO project_documents (project_id, data, updated_at) VALUES ($1,$2,NOW())
     ON CONFLICT (project_id) DO UPDATE SET data=EXCLUDED.data, updated_at=NOW()`,
    [projectId, data]
  );
  const files = require('./files');
  let fid = fileId ? Number(fileId) : 0;
  if (!fid) {
    const f = await files.defaultFile(projectId);
    fid = f && f.id;
  }
  if (fid) await files.saveFileDocument(fid, data);
}

async function loadDocument(projectId, fileId) {
  const files = require('./files');
  let fid = fileId ? Number(fileId) : 0;
  if (!fid) {
    const f = await files.defaultFile(projectId);
    fid = f && f.id;
  }
  if (fid) {
    const data = await files.loadFileDocument(fid);
    if (data) return data;
  }
  const row = await one('SELECT data FROM project_documents WHERE project_id=$1', [projectId]);
  return row && row.data ? row.data : null;
}

function fileClause(fileId, param) {
  if (!fileId) return { sql: '', params: [] };
  return { sql: ` AND c.file_id=$${param}`, params: [Number(fileId)] };
}

async function latestCommit(projectId, fileId) {
  if (fileId) {
    return one(
      `SELECT c.*, ${USER_COLS}
         FROM project_commits c JOIN users u ON u.id=c.author_id
        WHERE c.project_id=$1 AND c.file_id=$2
        ORDER BY c.id DESC LIMIT 1`,
      [projectId, Number(fileId)]
    );
  }
  return one(
    `SELECT c.*, ${USER_COLS}
       FROM project_commits c JOIN users u ON u.id=c.author_id
      WHERE c.project_id=$1
      ORDER BY c.id DESC LIMIT 1`,
    [projectId]
  );
}

async function getCommit(projectId, idOrHash) {
  const raw = String(idOrHash || '');
  const row = /^\d+$/.test(raw)
    ? await one(
      `SELECT c.*, ${USER_COLS} FROM project_commits c JOIN users u ON u.id=c.author_id
        WHERE c.project_id=$1 AND c.id=$2`,
      [projectId, Number(raw)]
    )
    : await one(
      `SELECT c.*, ${USER_COLS} FROM project_commits c JOIN users u ON u.id=c.author_id
        WHERE c.project_id=$1 AND (c.hash=$2 OR c.hash LIKE $3)`,
      [projectId, raw, raw + '%']
    );
  return row;
}

async function listCommits(projectId, { limit = 200, q = '', fileId = null } = {}) {
  const cap = Math.min(500, Math.max(1, Number(limit) || 200));
  const query = String(q || '').trim();
  const fid = fileId ? Number(fileId) : 0;
  const fileSql = fid ? ' AND c.file_id=$' + (query ? '4' : '3') : '';
  let rows;
  if (query) {
    const like = `%${query.replace(/[%_\\]/g, '')}%`;
    const params = fid ? [projectId, cap, like, fid] : [projectId, cap, like];
    rows = await many(
      `SELECT c.*, ${USER_COLS}
         FROM project_commits c JOIN users u ON u.id=c.author_id
        WHERE c.project_id=$1
          AND (
            c.message ILIKE $3
            OR COALESCE(c.description, '') ILIKE $3
            OR c.hash ILIKE $3
            OR u.display_name ILIKE $3
            OR u.username ILIKE $3
          )${fileSql}
        ORDER BY c.id DESC
        LIMIT $2`,
      params
    );
  } else {
    const params = fid ? [projectId, cap, fid] : [projectId, cap];
    rows = await many(
      `SELECT c.*, ${USER_COLS}
         FROM project_commits c JOIN users u ON u.id=c.author_id
        WHERE c.project_id=$1${fileSql}
        ORDER BY c.id DESC
        LIMIT $2`,
      params
    );
  }
  return rows.map((r) => shapeCommit(r));
}

const COMPARE_LATEST = new Set(['latest', 'head', 'current']);
const COMPARE_WORKING = new Set(['working', 'working-copy', 'working_copy', 'uncommitted']);

async function resolveCompareRef(projectId, ref, fileId) {
  const raw = String(ref || '').trim();
  if (!raw) return null;
  const key = raw.toLowerCase();
  if (COMPARE_LATEST.has(key)) return latestCommit(projectId, fileId);
  if (COMPARE_WORKING.has(key)) {
    if (fileId) {
      const f = await require('./files').getFileRow(projectId, fileId);
      if (!f) return null;
      return {
        id: 0,
        hash: 'working',
        message: 'Working copy',
        description: '',
        plain_text: f.latest_snapshot_text || '',
        html: f.latest_snapshot_html || '',
        author_id: null,
        author_name: 'Working copy',
        author_username: '',
        author_avatar: null,
        created_at: f.updated_at,
      };
    }
    const row = await one('SELECT * FROM projects WHERE id=$1', [projectId]);
    if (!row) return null;
    return {
      id: 0,
      hash: 'working',
      message: 'Working copy',
      description: '',
      plain_text: row.latest_snapshot_text || '',
      html: row.latest_snapshot_html || '',
      author_id: null,
      author_name: 'Working copy',
      author_username: '',
      author_avatar: null,
      created_at: row.updated_at,
    };
  }
  return getCommit(projectId, raw);
}

async function createCommit({ projectId, authorId, message, description = '', html = '', text = '', snapshot = null, parentId = null, fileId = null, json = null }) {
  const files = require('./files');
  const uncommitted = require('./uncommitted');
  let fid = fileId ? Number(fileId) : 0;
  if (!fid) {
    const f = await files.defaultFile(projectId);
    fid = f && f.id;
  }
  const file = fid ? await files.getFile(projectId, fid, { includeSnapshot: true }) : null;
  const kind = file && file.kind;
  const parent = parentId
    ? await one('SELECT * FROM project_commits WHERE id=$1 AND project_id=$2', [parentId, projectId])
    : await latestCommit(projectId, fid);
  if (file && (html != null || text != null || json != null)) {
    await uncommitted.recordUserEdit({
      file,
      userId: authorId,
      kind,
      incoming: {
        html: html != null ? html : (file.html || ''),
        text: text != null ? text : (file.text || ''),
        json: json != null ? json : (file.json || ''),
      },
      head: parent,
    });
  }
  const personal = fid ? await uncommitted.loadPersonal(fid, authorId) : null;
  if (file && (!personal || !(Number(personal.additions || 0) + Number(personal.deletions || 0)))) {
    const err = new Error('Nothing to commit');
    err.status = 400;
    err.expose = true;
    throw err;
  }
  const htmlOut = personal ? String(personal.html || '') : String(html || '');
  const after = personal ? String(personal.text || '') : String(text || '');
  const jsonOut = personal ? personal.json : json;
  const msg = String(message || '').trim().slice(0, 160) || 'Update';
  const desc = String(description || '').trim().slice(0, 2000);
  const before = parent ? parent.plain_text || '' : '';
  const d = diffLines(before, after);
  const hash = await uniqueHash();
  const storedSnapshot = uncommitted.encodeSnapshot({ html: htmlOut, json: jsonOut, kind }) || snapshot || null;
  const row = await one(
    `INSERT INTO project_commits
       (project_id, author_id, hash, message, description, parent_id, snapshot, html, plain_text, additions, deletions, file_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING *`,
    [projectId, authorId, hash, msg, desc, parent ? parent.id : null, storedSnapshot, htmlOut, after, d.additions, d.deletions, fid || null]
  );
  if (fid) await uncommitted.clearUser(fid, authorId);
  if (fid) await uncommitted.rebaseUncommitted(fid, { html: htmlOut, text: after, json: jsonOut }, parent, kind);
  const others = fid ? await uncommitted.remainingOnFile(fid) : false;
  if (fid && !others) {
    const patch = { html: htmlOut, text: after };
    if (jsonOut != null) patch.json = jsonOut;
    await files.updateFile(projectId, fid, patch);
  } else if (!fid) {
    await q(
      `UPDATE projects SET latest_snapshot_html=$2, latest_snapshot_text=$3, updated_at=NOW() WHERE id=$1`,
      [projectId, htmlOut, after]
    );
  }
  const full = await getCommit(projectId, row.id);
  return shapeCommit(full, { includeText: false });
}

function compareCommits(a, b) {
  const d = diffLines(a.plain_text || '', b.plain_text || '');
  return {
    from: shapeCommit(a),
    to: shapeCommit(b),
    additions: d.additions,
    deletions: d.deletions,
    truncated: d.truncated,
    lines: d.lines,
  };
}

function uncommittedDiff(project, head, opts) {
  let before = normalizeText(head ? head.plain_text || '' : '');
  let after = normalizeText(project.latest_snapshot_text || '');
  const kind = (opts && opts.kind) || project.kind || ((project.latest_snapshot_json || project.json) ? 'sheet' : '');
  if (kind === 'sheet') {
    const { compactSheetText } = require('./sheet-csv');
    before = compactSheetText(before);
    after = compactSheetText(after);
  }
  if (before === after) return { additions: 0, deletions: 0, changes: 0, lines: [], truncated: false };
  const d = diffLines(before, after);
  return { additions: d.additions, deletions: d.deletions, changes: d.additions + d.deletions, lines: d.lines, truncated: d.truncated };
}

async function listMedia(projectId) {
  return many(
    `SELECT m.*, u.display_name AS author_name, u.username AS author_username, u.avatar_url AS author_avatar
       FROM project_media m JOIN users u ON u.id=m.user_id
      WHERE m.project_id=$1
      ORDER BY m.id DESC`,
    [projectId]
  );
}

async function addMedia(projectId, userId, file) {
  return one(
    `INSERT INTO project_media (project_id, file_id, user_id, filename, url, mime, size)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [projectId, file.id, userId, file.filename, file.url, file.mime || '', file.size || 0]
  );
}

async function getMedia(projectId, mediaId) {
  return one('SELECT * FROM project_media WHERE id=$1 AND project_id=$2', [mediaId, projectId]);
}

async function removeMedia(projectId, mediaId) {
  await q('DELETE FROM project_media WHERE id=$1 AND project_id=$2', [mediaId, projectId]);
}

async function activeShare(code) {
  return one(
    `SELECT s.*, p.slug, p.title, p.visibility
       FROM meeting_project_shares s JOIN projects p ON p.id=s.project_id
      WHERE s.code=$1 AND s.ended_at IS NULL`,
    [code]
  );
}

async function shareInMeeting({ code, historyId, projectId, mode, sharedBy, fileId = null, presentIndex = 0 }) {
  const files = require('./files');
  const file = await files.pickPresentationFile(projectId, fileId);
  const fid = file && file.id;
  // Sheets are view/follow only in v1, even if the host asked for editable.
  const wantEdit = mode === 'editable' && (!file || file.kind !== 'sheet');
  const m = wantEdit ? 'editable' : 'readonly';
  await q(`UPDATE meeting_project_shares SET ended_at=NOW() WHERE code=$1 AND ended_at IS NULL`, [code]);
  return one(
    `INSERT INTO meeting_project_shares (code, history_id, project_id, mode, shared_by, file_id, present_index)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [code, historyId || null, projectId, m, sharedBy, fid || null, Math.max(0, Number(presentIndex) || 0)]
  );
}

async function updateSharePresent(code, presentIndex) {
  const idx = Math.max(0, Number(presentIndex) || 0);
  await q(`UPDATE meeting_project_shares SET present_index=$2 WHERE code=$1 AND ended_at IS NULL`, [code, idx]);
  return activeShare(code);
}

async function endShare(code) {
  await q(`UPDATE meeting_project_shares SET ended_at=NOW() WHERE code=$1 AND ended_at IS NULL`, [code]);
}


async function listComments(projectId, fileId) {
  const fid = fileId ? Number(fileId) : 0;
  const rows = await many(
    fid
      ? `SELECT c.*, u.display_name, u.username, u.avatar_url
           FROM project_comments c JOIN users u ON u.id=c.user_id
          WHERE c.project_id=$1 AND (c.file_id=$2 OR c.file_id IS NULL)
          ORDER BY c.id`
      : `SELECT c.*, u.display_name, u.username, u.avatar_url
           FROM project_comments c JOIN users u ON u.id=c.user_id
          WHERE c.project_id=$1
          ORDER BY c.id`,
    fid ? [projectId, fid] : [projectId]
  );
  return rows.map((r) => ({
    id: Number(r.id),
    fileId: r.file_id ? Number(r.file_id) : null,
    markId: r.mark_id,
    quote: r.quote || '',
    body: r.body,
    resolved: !!r.resolved_at,
    resolvedAt: r.resolved_at,
    createdAt: r.created_at,
    author: { id: Number(r.user_id), name: r.display_name, username: r.username, avatarUrl: r.avatar_url },
  }));
}

async function addComment(projectId, userId, { markId, quote = '', body, fileId = null }) {
  const text = String(body || '').trim().slice(0, 2000);
  if (!text) throw Object.assign(new Error('Write a comment'), { status: 400, expose: true });
  const row = await one(
    `INSERT INTO project_comments (project_id, user_id, mark_id, quote, body, file_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [projectId, userId, String(markId || crypto.randomBytes(6).toString('hex')).slice(0, 40), String(quote || '').slice(0, 500), text, fileId ? Number(fileId) : null]
  );
  const scoped = await listComments(projectId, fileId);
  const found = scoped.find((x) => x.id === Number(row.id));
  if (found) return found;
  const all = await listComments(projectId);
  return all.find((x) => x.id === Number(row.id)) || null;
}

async function resolveComment(projectId, commentId, resolved = true) {
  if (resolved) await q(`UPDATE project_comments SET resolved_at=NOW() WHERE id=$1 AND project_id=$2 AND resolved_at IS NULL`, [commentId, projectId]);
  else await q(`UPDATE project_comments SET resolved_at=NULL WHERE id=$1 AND project_id=$2`, [commentId, projectId]);
  const all = await listComments(projectId);
  return all.find((c) => c.id === Number(commentId)) || null;
}

async function removeComment(projectId, commentId, userId, isOwner) {
  const row = await one('SELECT * FROM project_comments WHERE id=$1 AND project_id=$2', [commentId, projectId]);
  if (!row) return;
  if (!isOwner && Number(row.user_id) !== Number(userId)) {
    throw Object.assign(new Error('You can only delete your own comments'), { status: 403, expose: true });
  }
  await q('DELETE FROM project_comments WHERE id=$1', [commentId]);
}

module.exports = {
  tidyExcerpt, meaningfulHtml, ensureSnapshot, ensureFileSnapshot, normalizeText,
  ROLES, colorFor, shapeProject, shapeMember, shapeCommit,
  uniqueSlug, uniqueRandomSlug, isCanonicalSlug, randomSlug, rememberAlias, ensureCanonicalSlug,
  membership, getBySlugOrId, canRead, canEdit, canManage,
  listForUser, listProjects, listPublicForUser, countOwned, create, update, remove,
  members, addMember, setRole, removeMember,
  createInvite, inviteByToken, inviteById, acceptInvite, revokeInvite, inviteStatus, canRespondToInvite, shapeInvite,
  findPendingInvite, listInvitesForProject, listInvitesForUser, inviteFail,
  requestJoin, listRequests, resolveRequest, pendingRequest,
  saveDocument, loadDocument,
  latestCommit, getCommit, listCommits, resolveCompareRef, createCommit, compareCommits, uncommittedDiff,
  uncommittedForUser: require("./uncommitted").uncommittedForUser,
  recordUserEdit: require("./uncommitted").recordUserEdit,
  sameSnapshot: require("./uncommitted").sameSnapshot,
  emptyUncommitted: require("./uncommitted").emptyUncommitted,
  listMedia, addMedia, getMedia, removeMedia,
  activeShare, shareInMeeting, updateSharePresent, endShare,
  listComments, addComment, resolveComment, removeComment,
  tx, q, one, many,
};
