'use strict';
const { q, one, many } = require('../../core/db');

const KINDS = new Set(['doc', 'sheet', 'slides']);
const THEMES = new Set(['light', 'dark', 'accent', 'muted']);
/** Who can open a file: anyone who can open the project, people on the project, or only its creator and the owner. */
const VISIBILITIES = new Set(['public', 'contributors', 'private']);
const TITLES = { doc: 'Document', sheet: 'Spreadsheet', slides: 'Presentation' };
const { MIN_ROWS } = require('./sheet-csv');

const pageSetup = require('./page-setup');

function fail(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

function shapeFile(row, extra = {}) {
  if (!row) return null;
  return {
    id: Number(row.id),
    projectId: Number(row.project_id),
    kind: row.kind,
    title: row.title,
    position: Number(row.position) || 0,
    theme: row.theme || 'light',
    createdBy: row.created_by != null ? Number(row.created_by) : null,
    visibility: VISIBILITIES.has(row.visibility) ? row.visibility : 'public',
    pageSetup: pageSetup.normalize(row.page_setup || null),
    html: extra.includeSnapshot ? (row.latest_snapshot_html || '') : undefined,
    text: extra.includeSnapshot ? (row.latest_snapshot_text || '') : undefined,
    json: extra.includeSnapshot ? (row.latest_snapshot_json || '') : undefined,
    deletedAt: row.deleted_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listFiles(projectId, { trash = false } = {}) {
  const rows = trash
    ? await many(
      `SELECT * FROM project_files WHERE project_id=$1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC`,
      [projectId]
    )
    : await many(
      `SELECT * FROM project_files WHERE project_id=$1 AND deleted_at IS NULL ORDER BY position, id`,
      [projectId]
    );
  return rows.map((r) => shapeFile(r));
}

async function getFileById(fileId, { includeDeleted = false } = {}) {
  const row = await one(
    includeDeleted ? 'SELECT * FROM project_files WHERE id=$1' : 'SELECT * FROM project_files WHERE id=$1 AND deleted_at IS NULL',
    [fileId]
  );
  return row;
}

async function getFile(projectId, fileId, { includeSnapshot = false, includeDeleted = false } = {}) {
  const row = await one(
    includeDeleted
      ? `SELECT * FROM project_files WHERE id=$1 AND project_id=$2`
      : `SELECT * FROM project_files WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL`,
    [fileId, projectId]
  );
  return shapeFile(row, { includeSnapshot });
}

async function getFileRow(projectId, fileId, { includeDeleted = false } = {}) {
  return one(
    includeDeleted
      ? `SELECT * FROM project_files WHERE id=$1 AND project_id=$2`
      : `SELECT * FROM project_files WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL`,
    [fileId, projectId]
  );
}

async function defaultFile(projectId, { prefer = null } = {}) {
  if (prefer === 'slides' || prefer === 'sheet' || prefer === 'doc') {
    const row = await one(
      `SELECT * FROM project_files WHERE project_id=$1 AND deleted_at IS NULL AND kind=$2 ORDER BY position, id LIMIT 1`,
      [projectId, prefer]
    );
    if (row) return shapeFile(row, { includeSnapshot: true });
  }
  const row = await one(
    `SELECT * FROM project_files WHERE project_id=$1 AND deleted_at IS NULL ORDER BY position, id LIMIT 1`,
    [projectId]
  );
  return shapeFile(row, { includeSnapshot: true });
}

async function resolveFile(projectId, fileId, { prefer = null, includeSnapshot = true } = {}) {
  if (fileId) {
    const f = await getFile(projectId, fileId, { includeSnapshot });
    if (f) return f;
  }
  return defaultFile(projectId, { prefer });
}

async function nextPosition(projectId) {
  const row = await one(`SELECT COALESCE(MAX(position), -1) + 1 AS n FROM project_files WHERE project_id=$1 AND deleted_at IS NULL`, [projectId]);
  return Number(row && row.n) || 0;
}

function defaultContent(kind) {
  if (kind === 'slides') {
    return {
      html: '<section data-type="slide" data-layout="title" class="proj-slide"><h1>Title</h1><p></p></section><section data-type="slide" data-layout="title-body" class="proj-slide"><h2>Topic</h2><p></p></section>',
      text: 'Title\n\nTopic',
      json: '',
    };
  }
  if (kind === 'sheet') {
    return { html: '', text: '', json: JSON.stringify({ rows: MIN_ROWS, cols: 8, data: [] }) };
  }
  return { html: '', text: '', json: '' };
}

async function createFile(projectId, { kind = 'doc', title, theme, html, text, json, createdBy = null, visibility = 'public' } = {}) {
  const k = KINDS.has(kind) ? kind : 'doc';
  const name = String(title || TITLES[k] || 'Untitled').trim().slice(0, 120) || TITLES[k] || 'Untitled';
  const th = THEMES.has(theme) ? theme : 'light';
  const seed = defaultContent(k);
  const position = await nextPosition(projectId);
  const row = await one(
    `INSERT INTO project_files
       (project_id, kind, title, position, theme, latest_snapshot_html, latest_snapshot_text, latest_snapshot_json, created_by, visibility)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [projectId, k, name, position, th, html != null ? String(html) : seed.html, text != null ? String(text) : seed.text, json != null ? String(json) : seed.json,
      createdBy ? Number(createdBy) : null, VISIBILITIES.has(visibility) ? visibility : 'public']
  );
  await q(`INSERT INTO project_file_documents (file_id, data) VALUES ($1, NULL)`, [row.id]);
  await touchProject(projectId);
  return shapeFile(row, { includeSnapshot: true });
}

async function updateFile(projectId, fileId, patch = {}) {
  const row = await getFileRow(projectId, fileId);
  if (!row) throw fail(404, 'File not found');
  const sets = [];
  const vals = [];
  const add = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (patch.title != null) add('title', String(patch.title).trim().slice(0, 120) || row.title || 'Untitled');
  if (patch.theme != null && THEMES.has(patch.theme)) add('theme', patch.theme);
  if (patch.visibility != null && VISIBILITIES.has(patch.visibility)) add('visibility', patch.visibility);
  if (patch.pageSetup != null) add('page_setup', JSON.stringify(pageSetup.normalize(patch.pageSetup)));
  if (patch.position != null && Number.isFinite(Number(patch.position))) add('position', Number(patch.position));
  if (patch.html != null) add('latest_snapshot_html', String(patch.html));
  if (patch.text != null) add('latest_snapshot_text', String(patch.text));
  if (patch.json != null) add('latest_snapshot_json', typeof patch.json === 'string' ? patch.json : JSON.stringify(patch.json));
  if (!sets.length) return shapeFile(row, { includeSnapshot: true });
  vals.push(fileId, projectId);
  const next = await one(
    `UPDATE project_files SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length - 1} AND project_id=$${vals.length} RETURNING *`,
    vals
  );
  await rollupProject(projectId);
  return shapeFile(next, { includeSnapshot: true });
}

async function softDeleteFile(projectId, fileId) {
  const row = await getFileRow(projectId, fileId);
  if (!row) throw fail(404, 'File not found');
  const others = await one(
    `SELECT COUNT(*)::int AS n FROM project_files WHERE project_id=$1 AND deleted_at IS NULL AND id<>$2`,
    [projectId, fileId]
  );
  if (!Number(others && others.n)) throw fail(400, 'A project needs at least one file');
  await q(`UPDATE project_files SET deleted_at=NOW(), updated_at=NOW() WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL`, [fileId, projectId]);
  await rollupProject(projectId);
  return { ok: true };
}

async function restoreFile(projectId, fileId) {
  const row = await getFileRow(projectId, fileId, { includeDeleted: true });
  if (!row) throw fail(404, 'File not found');
  if (!row.deleted_at) return shapeFile(row, { includeSnapshot: true });
  const position = await nextPosition(projectId);
  const next = await one(
    `UPDATE project_files SET deleted_at=NULL, position=$3, updated_at=NOW() WHERE id=$1 AND project_id=$2 RETURNING *`,
    [fileId, projectId, position]
  );
  await rollupProject(projectId);
  return shapeFile(next, { includeSnapshot: true });
}

async function reorderFiles(projectId, ids) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => n > 0);
  const existing = await listFiles(projectId);
  const have = new Set(existing.map((f) => f.id));
  let pos = 0;
  for (const id of list) {
    if (!have.has(id)) continue;
    await q(`UPDATE project_files SET position=$3, updated_at=NOW() WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL`, [id, projectId, pos]);
    pos += 1;
    have.delete(id);
  }
  for (const f of existing) {
    if (!have.has(f.id)) continue;
    await q(`UPDATE project_files SET position=$3, updated_at=NOW() WHERE id=$1 AND project_id=$2`, [f.id, projectId, pos]);
    pos += 1;
  }
  return listFiles(projectId);
}

async function saveFileDocument(fileId, data) {
  await q(
    `INSERT INTO project_file_documents (file_id, data, updated_at) VALUES ($1,$2,NOW())
     ON CONFLICT (file_id) DO UPDATE SET data=EXCLUDED.data, updated_at=NOW()`,
    [fileId, data]
  );
}

async function loadFileDocument(fileId) {
  const row = await one('SELECT data FROM project_file_documents WHERE file_id=$1', [fileId]);
  return row && row.data ? row.data : null;
}

async function allText(projectId) {
  const rows = await many(
    `SELECT kind, title, latest_snapshot_text FROM project_files WHERE project_id=$1 AND deleted_at IS NULL ORDER BY position, id`,
    [projectId]
  );
  return rows
    .map((r) => {
      const body = String(r.latest_snapshot_text || '').trim();
      if (!body) return '';
      return r.title ? `${r.title}\n${body}` : body;
    })
    .filter(Boolean)
    .join('\n\n');
}

async function rollupProject(projectId) {
  const rows = await many(
    `SELECT latest_snapshot_html, latest_snapshot_text FROM project_files WHERE project_id=$1 AND deleted_at IS NULL ORDER BY position, id`,
    [projectId]
  );
  const html = rows.map((r) => r.latest_snapshot_html || '').filter(Boolean).join('\n');
  const text = rows.map((r) => String(r.latest_snapshot_text || '').trim()).filter(Boolean).join('\n\n');
  await q(`UPDATE projects SET latest_snapshot_html=$2, latest_snapshot_text=$3, updated_at=NOW() WHERE id=$1`, [projectId, html, text]);
}

async function touchProject(projectId) {
  await q(`UPDATE projects SET updated_at=NOW() WHERE id=$1`, [projectId]);
}

async function ensureProjectFiles(project) {
  if (!project || !project.id) return null;
  const existing = await defaultFile(project.id);
  if (existing) return existing;
  return createFile(project.id, {
    kind: 'doc',
    title: project.title || 'Document',
    html: project.latest_snapshot_html || project.latestSnapshotHtml || '',
    text: project.latest_snapshot_text || project.latestSnapshotText || '',
  });
}

async function pickPresentationFile(projectId, fileId) {
  if (fileId) {
    const f = await getFile(projectId, fileId, { includeSnapshot: true });
    if (f) return f;
  }
  return (await defaultFile(projectId, { prefer: 'slides' })) || null;
}


async function duplicateFile(projectId, fileId, createdBy = null) {
  const src = await getFile(projectId, fileId, { includeSnapshot: true });
  if (!src) throw fail(404, 'File not found');
  const others = await listFiles(projectId);
  const taken = new Set(others.map((f) => String(f.title || '')));
  const stem = String(src.title || TITLES[src.kind] || 'Untitled').trim() || 'Untitled';
  let title = `${stem} (copy)`;
  if (taken.has(title)) {
    let n = 2;
    while (taken.has(`${stem} (copy ${n})`)) n += 1;
    title = `${stem} (copy ${n})`;
  }
  const created = await createFile(projectId, {
    kind: src.kind,
    title,
    theme: src.theme,
    html: src.html,
    text: src.text,
    json: src.json,
    createdBy,
    visibility: src.visibility,
  });
  if (src.pageSetup) await one('UPDATE project_files SET page_setup=$1 WHERE id=$2 RETURNING id', [JSON.stringify(src.pageSetup), created.id]);
  created.pageSetup = src.pageSetup || created.pageSetup;
  const doc = await loadFileDocument(fileId);
  if (doc) await saveFileDocument(created.id, doc);
  return created;
}

/**
 * What a person may do with a file. ownerId is the project owner; member is true for anyone on the project.
 * Owner: everything. Creator: see, rename, delete, change visibility of their own file. Others: see it if its
 * visibility allows; never rename, delete, or change visibility.
 */
function fileAccess(file, { userId = null, ownerId = null, member = false } = {}) {
  const uid = userId ? Number(userId) : 0;
  const isOwner = !!uid && Number(ownerId) === uid;
  const isCreator = !!uid && file && file.createdBy != null && Number(file.createdBy) === uid;
  const vis = (file && file.visibility) || 'public';
  const see = isOwner || isCreator || vis === 'public' || (vis === 'contributors' && !!member);
  return { see, rename: isOwner || isCreator, remove: isOwner || isCreator, setVisibility: isOwner || isCreator, isOwner, isCreator };
}

module.exports = {
  KINDS, THEMES, TITLES, VISIBILITIES, fileAccess,
  shapeFile, listFiles, getFile, getFileById, getFileRow, defaultFile, resolveFile,
  createFile, updateFile, duplicateFile, softDeleteFile, restoreFile, reorderFiles,
  saveFileDocument, loadFileDocument, allText, rollupProject, ensureProjectFiles,
  pickPresentationFile, defaultContent,
};
