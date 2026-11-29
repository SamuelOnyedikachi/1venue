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
  const m = /^project:(\d+)$/.exec(String(name || ''));
  return m ? Number(m[1]) : null;
}

function signToken({ projectId, userId, canEdit, name, color, avatarUrl }) {
  return jwt.sign(
    {
      typ: 'proj',
      pid: Number(projectId),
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
  const pid = parseName(documentName);
  if (!pid || Number(claims.pid) !== pid) throw new Error('This document is not available');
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
          const id = parseName(documentName);
          if (!id) return null;
          const buf = await data.loadDocument(id);
          return buf ? Buffer.from(buf) : null;
        },
        store: async ({ documentName, state }) => {
          const id = parseName(documentName);
          if (!id) return;
          await data.saveDocument(id, Buffer.from(state));
        },
      }),
    ],
    async onAuthenticate(payload) {
      return authenticate(payload);
    },
    // Runs after the Database extension has applied any stored Yjs state
    // (the configuration hook is appended last). Seed only when still empty.
    async onLoadDocument({ document, documentName }) {
      const id = parseName(documentName);
      if (!id) return;
      const row = await data.ensureSnapshot(await data.getBySlugOrId(String(id)));
      if (!row) return;
      const head = await data.latestCommit(id);
      const result = await ydoc.seedOrRepair(document, {
        html: row.latest_snapshot_html,
        text: row.latest_snapshot_text,
        commitHtml: head && head.html,
        commitText: head && head.plain_text,
      });
      if (result.changed) {
        await data.saveDocument(id, Buffer.from(Y.encodeStateAsUpdate(document)));
      }
      if (result.snapshotHtml != null && result.snapshotText != null) {
        await data.update(id, { html: result.snapshotHtml, text: result.snapshotText });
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

async function closeDocument(projectId) {
  if (!instance) return;
  const name = `project:${projectId}`;
  try { await instance.closeConnections(name); } catch (_) {}
}

module.exports = { signToken, verifyToken, authenticate, markReadOnly, handleUpgrade, closeDocument, getServer, parseName };
