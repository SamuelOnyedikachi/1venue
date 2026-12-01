'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

describe('mobile99: comments, files menu, collab token, and Replicate default', () => {
  it('fixes the add-comment sheet so submit is not dropped by onClose, and refreshes the sidebar', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /let settled = false/);
    assert.match(page, /const finish = \(v\) => \{ if \(settled\) return; settled = true; resolve\(v\); \}/);
    assert.match(page, /onClose: \(\) => finish\(null\)/);
    assert.match(page, /finish\(v \|\| null\); s\.close\(\)/);
    assert.doesNotMatch(page, /s\.close\(\); resolve\(v/);
    assert.match(page, /if \(r && r\.comment\)/);
    assert.match(page, /notifyCommentsChanged\(\)/);
    assert.match(page, /function paintComments\(\)[\s\S]*if \(!body\) return/);
  });

  it('always passes a refreshable collab token into every Hocuspocus provider', () => {
    const client = read('scripts/project-editor-src/collab-client.js');
    assert.match(client, /export function createCollabProvider/);
    assert.match(client, /token: resolveToken/);
    assert.match(client, /onAuthenticationFailed/);
    assert.match(client, /provider\.connect/);
    const entry = read('scripts/project-editor-src/entry.js');
    const sheet = read('scripts/project-editor-src/sheet.js');
    for (const src of [entry, sheet]) {
      assert.match(src, /createCollabProvider/);
      assert.match(src, /const bindCollab = !!\(documentName && token\)/);
      assert.doesNotMatch(src, /new HocuspocusProvider/);
      assert.match(src, /function sendStateless/);
    }
    const page = read('public/js/pages/project.js');
    assert.match(page, /async function fetchCollabAuth/);
    assert.match(page, /token = async \(\) => \(await fetchCollabAuth\(\)\)\.token/);
    assert.doesNotMatch(page, /if \(!canEdit && !embed\) \{ token = null/);
    assert.match(page, /onStateless: onCollabStateless/);
  });

  it('moves Trash and a collapse chevron into the mobile Files header, and adds a per-file menu', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /FILES_OPEN_KEY = 'proj-files-expanded'/);
    assert.match(page, /return !isMobile\(\)/);
    assert.match(page, /proj-files-toggle/);
    assert.match(page, /icon\('chevronDown'/);
    assert.match(page, /class: 'icon-btn proj-files-trash'/);
    assert.match(page, /'data-tip': 'Trash'/);
    assert.match(page, /'aria-label': 'Trash'/);
    assert.match(page, /function openFileMenu/);
    assert.match(page, /label: 'Rename'/);
    assert.match(page, /label: 'Duplicate'/);
    assert.match(page, /label: 'Download \/ Export'/);
    assert.match(page, /function startInlineRename/);
    assert.match(page, /proj-file-more/);
    assert.match(page, /\/files\/\$\{f\.id\}\/duplicate/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /proj-files-toggle\[aria-expanded="true"\] svg/);
    assert.match(css, /transform: rotate\(180deg\)/);
    assert.match(css, /@media \(max-width: 640px\)[\s\S]*proj-files-head \.proj-files-trash/);
    assert.match(css, /\.proj-file-more/);
    const routes = read('src/features/projects/routes.js');
    assert.match(routes, /\/duplicate/);
    assert.match(read('src/features/projects/files.js'), /async function duplicateFile/);
  });

  it('ships cache v99 and the current Granite Replicate default', () => {
    assert.match(read('public/sw.js'), /VERSION = 'v113-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.js\?v=99/);
    assert.match(read('public/index.html'), /app\.css\?v=99/);
    const { DEFAULT_LLM, resolveLlm, messageFor } = require('../src/lib/replicate');
    assert.equal(DEFAULT_LLM, 'ibm-granite/granite-3.3-8b-instruct');
    assert.equal(resolveLlm('meta/llama-4-scout-instruct'), DEFAULT_LLM);
    assert.match(messageFor(422), /no longer available/i);
  });
});

test('new comments are returned by POST and listed for that file', { skip, timeout: 90000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const b = client(s.base);
    const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));
    const sa = await a.post('/api/signup', signupPayload({ phone: phone() }));
    const sb = await b.post('/api/signup', signupPayload({ phone: phone() }));
    assert.ok([200, 201].includes(sa.status), JSON.stringify(sa.body));
    assert.ok([200, 201].includes(sb.status), JSON.stringify(sb.body));

    const created = await a.post('/api/projects', { title: 'Comment doc', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;
    const opened = await a.get(`/api/projects/${project.id}`);
    const fileId = opened.body.file && opened.body.file.id;
    assert.ok(fileId, JSON.stringify(opened.body));

    const other = await a.post(`/api/projects/${project.id}/files`, { kind: 'doc', title: 'Second' });
    assert.equal(other.status, 200, JSON.stringify(other.body));
    const fileB = other.body.file.id;

    const posted = await a.post(`/api/projects/${project.id}/comments?file=${fileId}`, {
      markId: 'm1ab23cd',
      quote: 'hello world',
      body: 'A note on the first file',
    });
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    assert.ok(posted.body.comment, 'POST must return the new comment');
    assert.equal(posted.body.comment.body, 'A note on the first file');
    assert.equal(Number(posted.body.comment.fileId), Number(fileId));

    const listed = await a.get(`/api/projects/${project.id}/comments?file=${fileId}`);
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const ids = (listed.body.comments || []).map((c) => Number(c.id));
    assert.ok(ids.includes(Number(posted.body.comment.id)), 'author can list the new comment for this file');

    const otherList = await a.get(`/api/projects/${project.id}/comments?file=${fileB}`);
    const otherIds = (otherList.body.comments || []).map((c) => Number(c.id));
    assert.ok(!otherIds.includes(Number(posted.body.comment.id)), 'file-scoped list does not include another file’s comments');

    const pub = await a.patch(`/api/projects/${project.id}`, { visibility: 'public' });
    assert.ok(pub.status < 300, JSON.stringify(pub.body));
    const asB = await b.get(`/api/projects/${project.id}/comments?file=${fileId}`);
    assert.equal(asB.status, 200, JSON.stringify(asB.body));
    const bIds = (asB.body.comments || []).map((c) => Number(c.id));
    assert.ok(bIds.includes(Number(posted.body.comment.id)), 'another reader can see the new comment');

    const copy = await a.post(`/api/projects/${project.id}/files/${fileId}/duplicate`);
    assert.equal(copy.status, 200, JSON.stringify(copy.body));
    assert.ok(copy.body.file);
    assert.notEqual(Number(copy.body.file.id), Number(fileId));
    assert.match(copy.body.file.title || '', /copy/i);
    assert.equal(copy.body.file.kind, 'doc');

    const denied = await b.post(`/api/projects/${project.id}/files/${fileId}/duplicate`);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
  } finally {
    await s.stop();
  }
});
