'use strict';
/** Per-contributor uncommitted working copies for a project file. */
const { q, one, many } = require('../../core/db');
const { applyPatch, htmlPieces } = require('./diff');
const { normalizeText } = require('./ydoc');

function emptyUncommitted() {
  return { additions: 0, deletions: 0, changes: 0 };
}

function shapeCounts(row) {
  if (!row) return emptyUncommitted();
  const additions = Number(row.additions || 0);
  const deletions = Number(row.deletions || 0);
  return { additions, deletions, changes: additions + deletions };
}

function sameSnapshot(a = {}, b = {}, kind) {
  const norm = (s) => normalizeText(s || '');
  if (kind === 'sheet') {
    const { compactSheetText } = require('./sheet-csv');
    const ta = compactSheetText(a.text || '');
    const tb = compactSheetText(b.text || b.latest_snapshot_text || '');
    if (ta !== tb) return false;
    const ja = String(a.json == null ? '' : typeof a.json === 'string' ? a.json : JSON.stringify(a.json));
    const jb = String(b.json == null ? (b.latest_snapshot_json || '') : typeof b.json === 'string' ? b.json : JSON.stringify(b.json));
    if (ja && jb) {
      try {
        const { asWorkbook } = require('./sheet-book');
        return JSON.stringify(asWorkbook(ja)) === JSON.stringify(asWorkbook(jb));
      } catch (_) { return ja === jb; }
    }
    return ja === jb;
  }
  return norm(a.html || '') === norm(b.html || b.latest_snapshot_html || '')
    && norm(a.text || '') === norm(b.text || b.latest_snapshot_text || '');
}

function incomingOf(file, incoming = {}) {
  return {
    html: incoming.html != null ? String(incoming.html) : String((file && (file.html || file.latest_snapshot_html)) || ''),
    text: incoming.text != null ? String(incoming.text) : String((file && (file.text || file.latest_snapshot_text)) || ''),
    json: incoming.json != null ? incoming.json : ((file && (file.json || file.latest_snapshot_json)) || ''),
  };
}

function sharedOf(file) {
  return {
    html: String((file && (file.html || file.latest_snapshot_html)) || ''),
    text: String((file && (file.text || file.latest_snapshot_text)) || ''),
    json: (file && (file.json || file.latest_snapshot_json)) || '',
  };
}

function applyJsonPatch(baseJson, fromJson, toJson) {
  const str = (v) => {
    if (v == null || v === '') return '';
    return typeof v === 'string' ? v : JSON.stringify(v);
  };
  const a = str(baseJson), b = str(fromJson), c = str(toJson);
  if (b === c) return a;
  if (a === b) return c;
  try {
    const { asWorkbook, packWorkbook } = require('./sheet-book');
    const base = asWorkbook(a || {});
    const from = asWorkbook(b || {});
    const to = asWorkbook(c || {});
    const byId = (wb) => Object.fromEntries((wb.sheets || []).map((s) => [s.id, s]));
    const B = byId(base), F = byId(from), T = byId(to);
    const order = [];
    const seen = new Set();
    for (const s of base.sheets || []) { order.push(s.id); seen.add(s.id); }
    for (const s of to.sheets || []) { if (!seen.has(s.id)) { order.push(s.id); seen.add(s.id); } }
    const sheets = [];
    for (const id of order) {
      if (F[id] && !T[id]) continue; // user removed this sheet
      const next = applySheet(B[id], F[id], T[id]);
      if (next) sheets.push(next);
    }
    if (!sheets.length) return a;
    const activeId = (to.sheets && to.sheets[to.active] && to.sheets[to.active].id) || (sheets[0] && sheets[0].id);
    const active = Math.max(0, sheets.findIndex((s) => s.id === activeId));
    return JSON.stringify(packWorkbook(sheets, active));
  } catch (_) {
    return a;
  }
}

function cell(sheet, r, c) {
  return (sheet && sheet.data && sheet.data[r] && sheet.data[r][c] != null) ? sheet.data[r][c] : '';
}

function applySheet(baseS, fromS, toS) {
  if (!toS) return null;
  if (!fromS) return toS;
  if (!baseS) return toS;
  const rows = Math.max(baseS.rows || 0, toS.rows || 0, (baseS.data || []).length, (toS.data || []).length);
  const cols = Math.max(baseS.cols || 0, toS.cols || 0, ...[...(baseS.data || []), ...(toS.data || [])].map((r) => (r || []).length), 0);
  const data = (baseS.data || []).map((r) => (r || []).slice());
  while (data.length < rows) data.push([]);
  for (let r = 0; r < rows; r++) {
    if (!data[r]) data[r] = [];
    while (data[r].length < cols) data[r].push('');
    for (let c = 0; c < cols; c++) {
      if (String(cell(fromS, r, c)) !== String(cell(toS, r, c))) data[r][c] = cell(toS, r, c);
    }
  }
  const extras = {};
  for (const k of ['styles', 'merge', 'formats', 'wrap', 'borders', 'colWidths', 'rowHeights']) {
    const fv = JSON.stringify(fromS[k] || {});
    const tv = JSON.stringify(toS[k] || {});
    extras[k] = fv === tv ? baseS[k] : toS[k];
  }
  extras.charts = JSON.stringify(fromS.charts || []) === JSON.stringify(toS.charts || []) ? baseS.charts : toS.charts;
  return {
    ...baseS,
    ...extras,
    id: baseS.id,
    name: fromS.name !== toS.name ? toS.name : baseS.name,
    rows,
    cols,
    data,
  };
}

function applyPersonal(base, from, to, kind) {
  const next = {
    html: applyPatch(base.html || '', from.html || '', to.html || '', htmlPieces),
    text: applyPatch(base.text || '', from.text || '', to.text || ''),
    json: kind === 'sheet' ? applyJsonPatch(base.json, from.json, to.json) : (base.json || ''),
  };
  return next;
}

function encodeSnapshot({ html, json, kind }) {
  try {
    const Y = require('yjs');
    const doc = new Y.Doc();
    if (kind === 'sheet') {
      const { writeWorkbookToY, asWorkbook } = require('./sheet-book');
      writeWorkbookToY(doc, asWorkbook(json || {}));
    } else {
      const ydoc = require('./ydoc');
      ydoc.fillFromHtml(doc, ydoc.editorSchema, html || '');
    }
    return Buffer.from(Y.encodeStateAsUpdate(doc));
  } catch (_) {
    return null;
  }
}

async function uncommittedForUser(file, userId, head, kind) {
  if (!file || !file.id || !userId) return emptyUncommitted();
  const row = await one(
    'SELECT additions, deletions, html, text, json FROM project_file_uncommitted WHERE file_id=$1 AND user_id=$2',
    [file.id, userId]
  );
  if (!row) return emptyUncommitted();
  const data = require('./data');
  const d = data.uncommittedDiff({
    latest_snapshot_html: row.html,
    latest_snapshot_text: row.text,
    latest_snapshot_json: row.json,
    kind: kind || file.kind,
  }, head, { kind: kind || file.kind });
  return { additions: d.additions, deletions: d.deletions, changes: d.changes };
}

async function recordUserEdit({ file, userId, kind, incoming, head }) {
  if (!file || !file.id || !userId) return emptyUncommitted();
  const k = kind || file.kind;
  const data = require('./data');
  const shared = sharedOf(file);
  const nextIn = incomingOf(file, incoming);
  if (sameSnapshot(nextIn, shared, k)) {
    return uncommittedForUser(file, userId, head, k);
  }
  const existing = await one('SELECT * FROM project_file_uncommitted WHERE file_id=$1 AND user_id=$2', [file.id, userId]);
  const base = existing
    ? { html: existing.html || '', text: existing.text || '', json: existing.json || '' }
    : { html: (head && head.html) || '', text: (head && head.plain_text) || '', json: '' };
  const personal = applyPersonal(base, shared, nextIn, k);
  const d = data.uncommittedDiff({
    latest_snapshot_html: personal.html,
    latest_snapshot_text: personal.text,
    latest_snapshot_json: personal.json,
    kind: k,
  }, head, { kind: k });
  if (!d.changes) {
    if (existing) await q('DELETE FROM project_file_uncommitted WHERE file_id=$1 AND user_id=$2', [file.id, userId]);
    return emptyUncommitted();
  }
  await q(
    `INSERT INTO project_file_uncommitted (file_id, user_id, additions, deletions, html, text, json, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
     ON CONFLICT (file_id, user_id) DO UPDATE SET
       additions=EXCLUDED.additions, deletions=EXCLUDED.deletions,
       html=EXCLUDED.html, text=EXCLUDED.text, json=EXCLUDED.json, updated_at=NOW()`,
    [file.id, userId, d.additions, d.deletions, personal.html, personal.text, personal.json == null ? '' : String(typeof personal.json === 'string' ? personal.json : JSON.stringify(personal.json))]
  );
  return { additions: d.additions, deletions: d.deletions, changes: d.changes };
}

async function loadPersonal(fileId, userId) {
  if (!fileId || !userId) return null;
  return one('SELECT * FROM project_file_uncommitted WHERE file_id=$1 AND user_id=$2', [fileId, userId]);
}

async function clearUser(fileId, userId) {
  if (!fileId || !userId) return;
  await q('DELETE FROM project_file_uncommitted WHERE file_id=$1 AND user_id=$2', [fileId, userId]);
}

async function remainingOnFile(fileId) {
  if (!fileId) return false;
  const row = await one('SELECT 1 AS n FROM project_file_uncommitted WHERE file_id=$1 LIMIT 1', [fileId]);
  return !!row;
}

async function rebaseUncommitted(fileId, newHead, oldHead, kind) {
  if (!fileId) return;
  const rows = await many('SELECT * FROM project_file_uncommitted WHERE file_id=$1', [fileId]);
  if (!rows.length) return;
  const data = require('./data');
  const from = { html: (oldHead && oldHead.html) || '', text: (oldHead && oldHead.plain_text) || '', json: '' };
  const onto = { html: newHead.html || '', text: newHead.text || '', json: newHead.json || '' };
  for (const row of rows) {
    const personal = applyPersonal(onto, from, { html: row.html || '', text: row.text || '', json: row.json || '' }, kind);
    const d = data.uncommittedDiff({
      latest_snapshot_html: personal.html,
      latest_snapshot_text: personal.text,
      latest_snapshot_json: personal.json,
      kind,
    }, { plain_text: onto.text, html: onto.html }, { kind });
    if (!d.changes) {
      await q('DELETE FROM project_file_uncommitted WHERE file_id=$1 AND user_id=$2', [fileId, row.user_id]);
      continue;
    }
    await q(
      `UPDATE project_file_uncommitted
          SET additions=$3, deletions=$4, html=$5, text=$6, json=$7, updated_at=NOW()
        WHERE file_id=$1 AND user_id=$2`,
      [fileId, row.user_id, d.additions, d.deletions, personal.html, personal.text, personal.json == null ? '' : String(typeof personal.json === 'string' ? personal.json : JSON.stringify(personal.json))]
    );
  }
}

module.exports = {
  emptyUncommitted, shapeCounts, sameSnapshot, sharedOf, incomingOf,
  applyJsonPatch, applyPersonal, encodeSnapshot,
  uncommittedForUser, recordUserEdit, loadPersonal, clearUser, remainingOnFile, rebaseUncommitted,
};
