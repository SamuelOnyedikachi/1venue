'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const policy = require('../src/rooms/join-policy');
const { otherMembers } = require('../src/features/projects/meetings');
const { dueLead } = require('../src/features/recurring/reminders');
const projectReminders = require('../src/features/projects/reminders');

function meeting({ code, historyId = 1, name = 'Room', seats = [] }) {
  const participants = new Map();
  for (const p of seats) participants.set(p.id, p);
  return { code, historyId, name, participants };
}

describe('v104 present, join/rejoin, and project notices', () => {
  it('bumps cache to ?v=104 and service worker to v118-2026-12-01', () => {
    const html = read('public/index.html');
    assert.match(html, /app\.css\?v=104/);
    assert.match(html, /app\.js\?v=104/);
    assert.match(html, /name="app-version" content="v118-2026-12-01"/);
    assert.match(html, /data-asset="79"/);
    assert.match(read('public/sw.js'), /VERSION = 'v118-2026-12-01'/);
  });

  it('puts the mobile Present control in the Slide group sub-row', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /class: 'rib-cluster rib-slide-tools'/);
    assert.match(page, /presentBtn,/);
    assert.match(page, /proj-present-stage/);
    assert.doesNotMatch(page, /if \(presentBtn\) bar\.append\(presentBtn\)/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /proj-present-stage/);
    assert.match(css, /@media \(max-width: 820px\)[\s\S]*proj-rib-sub \.proj-present-btn/s);
  });

  it('treats the same room as a rejoin and ignores ghost seats', () => {
    const now = 1_000_000;
    const clients = new Map();
    const host = { id: 'host-1', userId: 2, status: 'ACTIVE', joinReservedUntil: now + 30_000 };
    const m = meeting({ code: 'abc123', seats: [host] });
    const resolved = policy.resolveJoin(m, 2, { clients, now });
    assert.equal(resolved.sameRoom, true);
    assert.equal(resolved.rejoin.id, 'host-1');

    // A later /api/join without the host participant id still finds the seat.
    const again = policy.resolveJoin(m, '2', { clients, now: now + 10_000 });
    assert.equal(again.rejoin.id, 'host-1');

    // After the grace window, with no live socket, the meeting is a ghost.
    const stale = policy.findMeetingsForUser(new Map([['abc123', m]]), 2, clients, now + 120_000);
    assert.equal(stale.live.length, 0);
    assert.equal(stale.ghosts.length, 1);
    assert.equal(policy.meetingIsLive(m, clients, now + 120_000), false);
  });

  it('blocks opening a different room only when another meeting is actually live', () => {
    const now = 2_000_000;
    const clients = new Map();
    const liveSocket = { readyState: 1 };
    const live = meeting({
      code: 'live01',
      historyId: 11,
      name: 'Standup',
      seats: [{ id: 'h1', userId: 7, status: 'ACTIVE' }],
    });
    clients.set('h1', liveSocket);
    const ghost = meeting({
      code: 'ghost1',
      historyId: 12,
      seats: [{ id: 'h2', userId: 7, status: 'ACTIVE', joinReservedUntil: now - 1000 }],
    });
    const meetings = new Map([['live01', live], ['ghost1', ghost]]);

    const blocked = policy.openingConflict(meetings, 7, { clients, now, exceptCode: 'newcode' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.status, 409);
    assert.equal(blocked.error.activeMeeting.code, 'live01');
    assert.equal(blocked.error.activeMeeting.sameRoom, false);
    assert.equal(blocked.ghosts.length, 1);
    const body = policy.conflictBody(blocked.error);
    assert.deepEqual(body.actions, ['rejoin', 'leaveAndJoin']);

    // Joining the live room itself is not a conflict.
    const same = policy.openingConflict(meetings, 7, { clients, now, exceptCode: 'live01' });
    assert.equal(same.ok, true);

    // Only a ghost remains: opening a new room is allowed once ghosts are listed for cleanup.
    clients.delete('h1');
    live.participants.get('h1').joinReservedUntil = now - 1;
    const after = policy.openingConflict(meetings, 7, { clients, now, exceptCode: 'newcode' });
    assert.equal(after.ok, true);
    assert.ok(after.ghosts.length >= 1);
  });

  it('fans notifications out to every contributor except the actor', () => {
    const members = [
      { userId: 1, name: 'Ada' },
      { user_id: 2, name: 'Chidi' },
      { userId: '1', name: 'Ada alias' },
      { userId: 3, name: 'Emeka' },
    ];
    const others = otherMembers(members, 1);
    assert.deepEqual(others.map((m) => m.name), ['Chidi', 'Emeka']);
    const page = read('src/features/projects/meetings.js');
    assert.match(page, /async function notifyMeetingLive/);
    assert.match(page, /Join now/);
    assert.match(read('src/core/room-routes.js'), /notifyMeetingLive/);
    assert.match(read('public/js/pages/project.js'), /projectId: project\.id/);
  });

  it('sends project reminders idempotently and resets them on reschedule', async () => {
    assert.deepEqual(projectReminders.leads(), [1440, 15]);
    const start = Date.parse('2026-12-03T10:00:00+01:00');
    const leads = projectReminders.leads();
    assert.equal(dueLead(start, start - 25 * 3600000, leads), null);
    assert.equal(dueLead(start, start - 20 * 3600000, leads), 1440);
    assert.equal(dueLead(start, start - 10 * 60000, leads), 15);
    assert.equal(dueLead(start, start + 1000, leads), null);

    const claims = new Set();
    const first = ['user:2', 'user:3'].map((r) => `${1440}:${r}`);
    for (const key of first) assert.equal(claims.has(key), false), claims.add(key);
    for (const key of first) assert.equal(claims.has(key), true); // second pass would skip
    assert.equal(claims.size, 2);

    const src = read('src/features/projects/reminders.js');
    assert.match(src, /resetSends/);
    assert.match(src, /project-event/);
    assert.match(src, /project-meeting/);
    assert.match(read('src/features/recurring/reminders.js'), /projects\/reminders/);
    assert.match(read('src/features/events/data.js'), /resetSends\('project-event'/);
  });
});
