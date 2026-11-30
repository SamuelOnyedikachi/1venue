'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));

describe('project contributors and presentations', () => {
  it('renames Share to Contributors and wires Message, Call, meetings, and presentations', () => {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'migrations/sqlite/037_project_presentations.sql')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'src/features/projects/migrations/20261130140000_project_presentations.sql')));
    assert.match(read('migrations/sqlite/037_project_presentations.sql'), /events ADD COLUMN project_id/);
    const editor = read('public/js/pages/project.js');
    assert.match(editor, /Contributors/);
    assert.match(editor, /openDraftMessage/);
    assert.match(editor, /does not auto-send|draft=/);
    assert.match(editor, /startMemberCall/);
    assert.match(editor, /'data-tip': 'Start meeting'/);
    assert.match(editor, /'data-tip': 'Schedule meeting'/);
    assert.match(editor, /'data-tip': 'Start presentation'/);
    assert.match(editor, /'data-tip': 'Schedule presentation'/);
    assert.match(editor, /icon-btn sm/);
    assert.match(editor, /visibility: v/);
    assert.match(editor, /unlisted/);
    assert.match(read('public/js/pages/messages.js'), /params\.draft/);
    assert.match(read('src/features/projects/routes.js'), /\/presentations/);
    assert.match(read('src/features/projects/meetings.js'), /visibilityOf/);
    assert.match(read('src/core/room-routes.js'), /project share on start/);
    assert.match(read('src/features/events/data.js'), /projectId: r\.project_id/);
  });
});

test('presentation is unlisted by default, can be public, attaches the project, and only contributors can schedule', { skip, timeout: 120000 }, async () => {
  const { boot, client, signupPayload, fundTestWallet } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const b = client(s.base);
    const c = client(s.base);
    const ap = signupPayload({ phone: phone(), displayName: 'Pat Owner' });
    const bp = signupPayload({ phone: phone(), displayName: 'Ed Iitor' });
    const cp = signupPayload({ phone: phone(), displayName: 'Vie Wer' });
    assert.ok([200, 201].includes((await a.post('/api/signup', ap)).status));
    assert.ok([200, 201].includes((await b.post('/api/signup', bp)).status));
    assert.ok([200, 201].includes((await c.post('/api/signup', cp)).status));

    const created = await a.post('/api/projects', { title: 'Stage deck', visibility: 'public' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;

    const invited = await a.post(`/api/projects/${project.id}/invites`, { username: bp.username, role: 'editor' });
    assert.equal(invited.status, 200, JSON.stringify(invited.body));
    assert.equal((await b.post(`/api/projects/invite/${invited.body.token}/accept`, {})).status, 200);

    const asViewer = await c.get(`/api/projects/${project.slug}`);
    assert.equal(asViewer.status, 200);
    assert.equal(asViewer.body.canEdit, false);

    const forbiddenPres = await c.post(`/api/projects/${project.id}/presentations`, { title: 'Nope', startsAt: new Date(Date.now() + 3600000).toISOString() });
    assert.equal(forbiddenPres.status, 403, JSON.stringify(forbiddenPres.body));
    const forbiddenMeet = await c.post(`/api/projects/${project.id}/meetings`, { startNow: true });
    assert.equal(forbiddenMeet.status, 403, JSON.stringify(forbiddenMeet.body));

    const ownerId = (await a.get('/api/session')).body.user.id;
    const dm = await c.post('/api/messages/dm', { userId: ownerId });
    assert.ok(dm.status < 300, JSON.stringify(dm.body));
    assert.ok(dm.body.conversation && dm.body.conversation.id);
    const leaked = await c.get(`/api/messages/conversations/${dm.body.conversation.id}/messages`);
    const sentByViewer = (leaked.body.messages || []).filter((m) => m.mine && m.text);
    assert.equal(sentByViewer.length, 0, 'opening a DM must not auto-send: ' + JSON.stringify(leaked.body));

    const unlisted = await a.post(`/api/projects/${project.id}/presentations`, {
      title: 'Private walkthrough of Stage deck',
      startsAt: new Date(Date.now() + 2 * 3600000).toISOString(),
    });
    assert.equal(unlisted.status, 200, JSON.stringify(unlisted.body));
    assert.equal(unlisted.body.event.category, 'presentation');
    assert.equal(unlisted.body.event.visibility, 'unlisted');
    assert.equal(Number(unlisted.body.event.projectId), Number(project.id));

    const listedHidden = await c.get('/api/discover?q=' + encodeURIComponent('Private walkthrough of Stage deck'));
    assert.equal(listedHidden.status, 200);
    assert.ok(!(listedHidden.body.events || []).some((e) => e.id === unlisted.body.event.id), 'unlisted presentations must not be discoverable: ' + JSON.stringify(listedHidden.body));

    const pub = await b.post(`/api/projects/${project.id}/presentations`, {
      title: 'Open talk on Stage deck butterflies',
      startsAt: new Date(Date.now() + 3 * 3600000).toISOString(),
      visibility: 'public',
    });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    assert.equal(pub.body.event.visibility, 'public');
    assert.equal(Number(pub.body.event.projectId), Number(project.id));

    const listed = await c.get('/api/discover?q=' + encodeURIComponent('Open talk on Stage deck butterflies'));
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.ok((listed.body.events || []).some((e) => e.id === pub.body.event.id), 'public presentations should be discoverable: ' + JSON.stringify(listed.body));

    const evGet = await c.get(`/api/events/${pub.body.event.slug}`);
    assert.equal(evGet.status, 200, JSON.stringify(evGet.body));
    assert.equal(Number(evGet.body.projectId), Number(project.id));

    await fundTestWallet(s.base, a.jar.header(), 120);
    const live = await a.post('/api/create', {
      name: unlisted.body.event.title,
      eventId: unlisted.body.event.id,
      stage: true,
      participantName: 'Pat Owner',
    });
    assert.equal(live.status, 200, JSON.stringify(live.body));
    assert.ok(live.body.code);
    const share = await a.get(`/api/meeting/${live.body.code}/project-share`);
    assert.equal(share.status, 200, JSON.stringify(share.body));
    assert.ok(share.body.share, JSON.stringify(share.body));
    assert.equal(Number(share.body.share.projectId), Number(project.id));
    assert.equal(share.body.share.slug, project.slug);
  } finally {
    await s.stop();
  }
});
