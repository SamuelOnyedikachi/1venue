'use strict';
/**
 * Live project updates over each member's user socket (/ws/me), so file and comment changes show up
 * for everyone on the project without a refresh, including while the call bar or chat panel is open.
 * Event: { type: 'project-event', projectId, kind, fileId, by } where kind is one of
 * file-created, file-updated, file-deleted, file-restored, files-reordered,
 * comment-added, comment-resolved, comment-deleted, committed.
 */
const { many, one } = require('../../core/db');

async function recipients(projectId, file) {
  const rows = await many('SELECT user_id FROM project_members WHERE project_id=$1', [projectId]);
  let ids = rows.map((r) => Number(r.user_id));
  if (file && file.visibility === 'private') {
    const p = await one('SELECT owner_id FROM projects WHERE id=$1', [projectId]);
    const allowed = new Set([Number(p && p.owner_id), Number(file.createdBy)]);
    ids = ids.filter((id) => allowed.has(id));
  }
  return [...new Set(ids)];
}

/** Fire and forget: never fails the request that caused it. Returns how many sockets got it. */
async function publish(projectId, kind, { fileId = null, file = null, by = null, extra = {} } = {}) {
  try {
    const socket = require('../messages/socket');
    const payload = { type: 'project-event', projectId: Number(projectId), kind, fileId: fileId != null ? Number(fileId) : (file ? Number(file.id) : null), by: by != null ? Number(by) : null, ...extra };
    let n = 0;
    for (const uid of await recipients(projectId, file)) n += socket.sendToUser(uid, payload);
    return n;
  } catch (_) {
    return 0;
  }
}

module.exports = { publish, recipients };
