'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));

describe('project pending invites and autosuggest', () => {
  it('ships invite migrations, mail template, and accept/decline/report UI', () => {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'migrations/sqlite/036_project_invites_pending.sql')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'src/features/projects/migrations/20261130130000_project_invites_pending.sql')));
    assert.match(read('migrations/sqlite/036_project_invites_pending.sql'), /project_invite_reports/);
    assert.match(read('migrations/sqlite/036_project_invites_pending.sql'), /expires_at/);
    assert.match(read('src/features/projects/invites.js'), /EMAIL_INVITE_MS/);
    assert.match(read('src/features/projects/invites.js'), /declined the invite/);
    assert.match(read('src/features/mail/templates.js'), /projectInvite:/);
    assert.match(read('public/js/pages/project-invite.js'), /Decline/);
    assert.match(read('public/js/pages/project-invite.js'), /Report/);
    assert.match(read('public/js/pages/messages.js'), /project_invite/);
    assert.match(read('public/js/pages/project.js'), /users\/search/);
    assert.match(read('public/js/pages/project.js'), /proj-suggest/);
    assert.match(read('public/js/pages/admin.js'), /project-invite-reports/);
    assert.match(read('src/features/social/data.js'), /allowEmail/);
  });
});

test('invites stay pending until accept, decline, or report; search matches name, username, and exact email', { skip, timeout: 120000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const adminEmail = `admin-${Date.now()}@ex.test`;
  const s = await boot({ ADMIN_EMAILS: adminEmail });
  try {
    const a = client(s.base);
    const b = client(s.base);
    const c = client(s.base);
    const admin = client(s.base);
    const sa = await a.post('/api/signup', signupPayload({ phone: phone(), displayName: 'Ada Owner', username: 'adaown' + Date.now().toString(36).slice(-6) }));
    const bp = signupPayload({ phone: phone(), displayName: 'Zora Nightingale', username: 'zora' + Date.now().toString(36).slice(-6) });
    const sb = await b.post('/api/signup', bp);
    const cp = signupPayload({ phone: phone(), displayName: 'Casey Guest', username: 'casey' + Date.now().toString(36).slice(-6) });
    const sc = await c.post('/api/signup', cp);
    const adp = signupPayload({ phone: phone(), email: adminEmail, displayName: 'Site Admin', username: 'adm' + Date.now().toString(36).slice(-6) });
    const sad = await admin.post('/api/signup', adp);
    assert.ok([200, 201].includes(sa.status), JSON.stringify(sa.body));
    assert.ok([200, 201].includes(sb.status), JSON.stringify(sb.body));
    assert.ok([200, 201].includes(sc.status), JSON.stringify(sc.body));
    assert.ok([200, 201].includes(sad.status), JSON.stringify(sad.body));

    const db = require('../db');
    await db.q('UPDATE users SET email_verified_at=NOW() WHERE LOWER(email)=LOWER($1)', [adminEmail]);

    const created = await a.post('/api/projects', { title: 'Collab draft', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;

    const byName = await a.get('/api/users/search?q=Zora Nightingale');
    assert.equal(byName.status, 200, JSON.stringify(byName.body));
    assert.ok((byName.body.users || []).some((u) => u.username === bp.username), JSON.stringify(byName.body));

    const byUser = await a.get('/api/users/search?q=' + encodeURIComponent(bp.username));
    assert.ok((byUser.body.users || []).some((u) => u.username === bp.username));

    const byEmail = await a.get('/api/users/search?q=' + encodeURIComponent(bp.email));
    assert.equal(byEmail.status, 200);
    const emailHit = (byEmail.body.users || []).find((u) => u.username === bp.username);
    assert.ok(emailHit, 'signed-in exact email should resolve: ' + JSON.stringify(byEmail.body));
    assert.equal(emailHit.email, undefined);

    const anon = await fetch(s.base + '/api/users/search?q=' + encodeURIComponent(bp.email));
    const anonBody = await anon.json();
    assert.equal((anonBody.users || []).length, 0, 'signed-out email search must not enumerate: ' + JSON.stringify(anonBody));

    const invited = await a.post(`/api/projects/${project.id}/members`, { username: bp.username, role: 'editor' });
    assert.equal(invited.status, 200, JSON.stringify(invited.body));
    assert.equal(invited.body.pending, true);
    assert.ok(invited.body.token);
    assert.ok(!invited.body.member, 'must not auto-add a member');

    const membersAfter = await a.get(`/api/projects/${project.id}/members`);
    assert.equal(membersAfter.status, 200);
    assert.equal((membersAfter.body.members || []).length, 1, JSON.stringify(membersAfter.body));
    assert.equal(membersAfter.body.members[0].role, 'owner');

    const denied = await b.get(`/api/projects/${project.slug}`);
    assert.ok(denied.status === 403 || denied.status === 401, JSON.stringify(denied.body));

    const preview = await b.get(`/api/projects/invite/${invited.body.token}`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.status, 'pending');

    const accepted = await b.post(`/api/projects/invite/${invited.body.token}/accept`, {});
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    const asMember = await b.get(`/api/projects/${project.slug}`);
    assert.equal(asMember.status, 200);
    assert.equal(asMember.body.canEdit, true);

    const inviteC = await a.post(`/api/projects/${project.id}/invites`, { username: cp.username, role: 'viewer' });
    assert.equal(inviteC.status, 200, JSON.stringify(inviteC.body));
    const membersMid = await a.get(`/api/projects/${project.id}/members`);
    assert.ok((membersMid.body.members || []).every((m) => m.username !== cp.username));

    const badReport = await c.post(`/api/projects/invite/${inviteC.body.token}/report`, { reason: 'no' });
    assert.equal(badReport.status, 400, JSON.stringify(badReport.body));

    const reported = await c.post(`/api/projects/invite/${inviteC.body.token}/report`, { reason: 'unwanted invite', comment: 'I did not ask to join this project' });
    assert.equal(reported.status, 200, JSON.stringify(reported.body));
    assert.equal(reported.body.status, 'declined');

    const stillOut = await c.get(`/api/projects/${project.slug}`);
    assert.ok(stillOut.status === 403 || stillOut.status === 401, JSON.stringify(stillOut.body));

    const mine = await c.get('/api/projects/invites/mine');
    assert.equal(mine.status, 200);
    const mineInv = (mine.body.invites || []).find((i) => Number(i.id) === Number(inviteC.body.invite.id));
    assert.ok(mineInv);
    assert.equal(mineInv.status, 'declined');

    const convs = await a.get('/api/messages/conversations');
    assert.equal(convs.status, 200, JSON.stringify(convs.body));
    const texts = [];
    for (const conv of convs.body.conversations || []) {
      const msgs = await a.get(`/api/messages/conversations/${conv.id}/messages`);
      for (const m of msgs.body.messages || []) texts.push(String(m.text || ''));
    }
    const blob = texts.join('\n');
    assert.match(blob, /declined the invite/i);
    assert.doesNotMatch(blob, /report/i);

    const adminSession = await admin.get('/api/session');
    assert.equal(adminSession.body.user && adminSession.body.user.isAdmin, true, JSON.stringify(adminSession.body));
    const reports = await admin.get('/api/admin/project-invite-reports?status=open');
    assert.equal(reports.status, 200, JSON.stringify(reports.body));
    assert.ok((reports.body.reports || []).some((r) => /unwanted invite/i.test(r.reason) && r.projectSlug === project.slug), JSON.stringify(reports.body));

    const offEmail = `offplat-${Date.now()}@ex.test`;
    const off = await a.post(`/api/projects/${project.id}/invites`, { email: offEmail, role: 'editor' });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.ok(off.body.invite && off.body.invite.expiresAt, JSON.stringify(off.body));
    const exp = Date.parse(off.body.invite.expiresAt);
    assert.ok(exp - Date.now() > 6 * 864e5 && exp - Date.now() < 8 * 864e5, String(off.body.invite.expiresAt));
    const mail = await s.mailLink(offEmail, /invited you/, { timeout: 4000 });
    assert.ok(mail, 'expected a project invite email link, output=\n' + s.output());

    const stranger = client(s.base);
    const sp = signupPayload({ phone: phone(), email: `other-${Date.now()}@ex.test` });
    assert.ok([200, 201].includes((await stranger.post('/api/signup', sp)).status));
    const wrong = await stranger.post(`/api/projects/invite/${off.body.token}/accept`, {});
    assert.equal(wrong.status, 403, JSON.stringify(wrong.body));

    const intended = client(s.base);
    const ip = signupPayload({ phone: phone(), email: offEmail });
    assert.ok([200, 201].includes((await intended.post('/api/signup', ip)).status));
    const offAccept = await intended.post(`/api/projects/invite/${off.body.token}/accept`, {});
    assert.equal(offAccept.status, 200, JSON.stringify(offAccept.body));

    const expiredMail = `exp-${Date.now()}@ex.test`;
    const dying = await a.post(`/api/projects/${project.id}/invites`, { email: expiredMail, role: 'editor' });
    assert.equal(dying.status, 200, JSON.stringify(dying.body));
    await db.q('UPDATE project_invites SET expires_at=$2 WHERE token=$1', [dying.body.token, new Date(Date.now() - 1000).toISOString()]);
    const expUser = client(s.base);
    assert.ok([200, 201].includes((await expUser.post('/api/signup', signupPayload({ phone: phone(), email: expiredMail }))).status));
    const stale = await expUser.post(`/api/projects/invite/${dying.body.token}/accept`, {});
    assert.equal(stale.status, 410, JSON.stringify(stale.body));
  } finally {
    await s.stop();
  }
});
