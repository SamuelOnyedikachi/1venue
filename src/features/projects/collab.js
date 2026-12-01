const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const { Hocuspocus } = require('@hocuspocus/server');
const { Database } = require('@hocuspocus/extension-database');
const Y = require('yjs');
const config = require('../../config');
const data = require('./data');
const ydoc = require('./ydoc');

let instance = null;
let wss = null;

function parseName(name) {
  const s = String(name || '');
  const f = /^file:(\d+)$/.exec(s);
  if (f) return { fileId: Number(f[1]) };
  const m = /^project:(\d+)$/.exec(s);
  if (m) return { projectId: Number(m[1]) };
  return null;
}

function signToken({ projectId, fileId, userId, canEdit, name, color, avatarUrl }) {
  return jwt.sign(
    {
      typ: 'proj',
      pid: Number(projectId),
      fid: fileId ? Number(fileId) : 0,
      uid: userId ? Number(userId) : 0,
      canEdit: !!canEdit,
      name: String(name || 'Visitor').slice(0, 80),
      color: color || '#2563eb',
      avatar: avatarUrl ? String(avatarUrl).slice(0, 500) : '',
    },
    config.JWT_SECRET,
    { expiresIn: '2h' }
  );
}

function verifyToken(token) {
  const p = jwt.verify(String(token || ''), config.JWT_SECRET);
  if (p.typ !== 'proj' || !p.pid) throw new Error('Invalid collaboration token');
  return p;
}

function markReadOnly(payload) {
  // Hocuspocus 2.x passes `connection` (ConnectionConfiguration). Some docs
  // and older snippets used `connectionConfig`. Never throw if either is missing.
  const targets = [];
  if (payload && typeof payload === 'object') {
    if (payload.connection && typeof payload.connection === 'object') targets.push(payload.connection);
    if (payload.connectionConfig && typeof payload.connectionConfig === 'object') targets.push(payload.connectionConfig);
  }
  for (const t of targets) {
    try { t.readOnly = true; } catch (_) {}
  }
}

async function authenticate(payload = {}) {
  const token = payload.token;
  const documentName = payload.documentName;
  let claims;
  try { claims = verifyToken(token); } catch (_) {
    throw new Error('Sign in again to continue editing');
  }
  const parsed = parseName(documentName);
  if (!parsed) throw new Error('This document is not available');
  if (parsed.fileId) {
    if (claims.fid && Number(claims.fid) !== parsed.fileId) throw new Error('This document is not available');
    const file = await require('./files').getFileById(parsed.fileId);
    if (!file || Number(file.project_id) !== Number(claims.pid)) throw new Error('This document is not available');
  } else if (Number(claims.pid) !== parsed.projectId) {
    throw new Error('This document is not available');
  }
  if (!claims.canEdit) markReadOnly(payload);
  return {
    user: {
      id: claims.uid || 0,
      name: claims.name || 'Visitor',
      color: claims.color || '#2563eb',
      avatarUrl: claims.avatar || claims.avatarUrl || null,
    },
  };
}

function getServer() {
  if (instance) return instance;
  instance = new Hocuspocus({
    debounce: 2000,
    maxDebounce: 10000,
    quiet: true,
    extensions: [
      new Database({
        fetch: async ({ documentName }) => {
          const parsed = parseName(documentName);
          if (!parsed) return null;
          const buf = parsed.fileId
            ? await require('./files').loadFileDocument(parsed.fileId)
            : await data.loadDocument(parsed.projectId);
          return buf ? Buffer.from(buf) : null;
        },
        store: async ({ documentName, state }) => {
          const parsed = parseName(documentName);
          if (!parsed) return;
          const buf = Buffer.from(state);
          if (parsed.fileId) await require('./files').saveFileDocument(parsed.fileId, buf);
          else await data.saveDocument(parsed.projectId, buf);
        },
      }),
    ],
    async onAuthenticate(payload) {
      return authenticate(payload);
    },
    // Runs after the Database extension has applied any stored Yjs state
    // (the configuration hook is appended last). Seed only when still empty.
    async onLoadDocument({ document, documentName }) {
      const parsed = parseName(documentName);
      if (!parsed) return;
      const files = require('./files');
      let projectId, fileId, html, text;
      if (parsed.fileId) {
        const file = await files.getFileById(parsed.fileId);
        if (!file) return;
        projectId = Number(file.project_id);
        fileId = Number(file.id);
        const filled = await data.ensureFileSnapshot(file);
        html = filled.latest_snapshot_html;
        text = filled.latest_snapshot_text;
        if (file.kind === 'sheet') {
          const bookMod = require('./sheet-book');
          const current = bookMod.readWorkbookFromY(document);
          const snap = bookMod.asWorkbook(filled.latest_snapshot_json || '');
          if (!bookMod.workbookHasContent(current) && bookMod.workbookHasContent(snap)) {
            document.transact(() => bookMod.writeWorkbookToY(document, snap));
            const buf = Buffer.from(Y.encodeStateAsUpdate(document));
            await files.saveFileDocument(fileId, buf);
          }
          return;
        }
        if (!(data.meaningfulHtml(html) || data.meaningfulHtml(text))) {
          const seed = files.defaultContent(file.kind);
          html = seed.html;
          text = seed.text;
        }
      } else {
        projectId = parsed.projectId;
        const row = await data.ensureSnapshot(await data.getBySlugOrId(String(projectId)));
        if (!row) return;
        html = row.latest_snapshot_html;
        text = row.latest_snapshot_text;
        const f = await files.defaultFile(projectId);
        fileId = f && f.id;
      }
      const head = await data.latestCommit(projectId, fileId);
      const result = await ydoc.seedOrRepair(document, {
        html,
        text,
        commitHtml: head && head.html,
        commitText: head && head.plain_text,
      });
      if (result.changed) {
        const buf = Buffer.from(Y.encodeStateAsUpdate(document));
        if (fileId) await files.saveFileDocument(fileId, buf);
        else await data.saveDocument(projectId, buf);
      }
      if (result.snapshotHtml != null && result.snapshotText != null) {
        if (fileId) await files.updateFile(projectId, fileId, { html: result.snapshotHtml, text: result.snapshotText });
        else await data.update(projectId, { html: result.snapshotHtml, text: result.snapshotText });
      }
    },
  });
  return instance;
}

function handleUpgrade(req, socket, head) {
  if (!wss) wss = new WebSocketServer({ noServer: true });
  const server = getServer();
  wss.handleUpgrade(req, socket, head, (ws) => {
    try { server.handleConnection(ws, req); } catch (e) {
      console.warn('[collab] connection', e.message);
      try { ws.close(); } catch (_) {}
    }
  });
}

async function closeDocument(projectId, fileId) {
  if (!instance) return;
  const names = [];
  if (fileId) names.push(`file:${fileId}`);
  else {
    names.push(`project:${projectId}`);
    try {
      const list = await require('./files').listFiles(projectId);
      for (const f of list) names.push(`file:${f.id}`);
    } catch (_) {}
  }
  for (const name of names) {
    try { await instance.closeConnections(name); } catch (_) {}
  }
}

module.exports = { signToken, verifyToken, authenticate, markReadOnly, handleUpgrade, closeDocument, getServer, parseName };
