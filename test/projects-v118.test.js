'use strict';
// Meetings that ended for everyone without notice (v118).
//  - joining/creating a room used to END every other room where the account merely had no live socket,
//    including the room being rejoined and rooms full of other people (stale-presence).
//  - LiveKit tokens lived 60 seconds, so a reconnect a minute in could not resume the call.
//  - every end path now logs "[meeting-end]"; low credits warn the room before the cut-off.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('token TTL survives reconnects and ghost rooms are only ended when empty', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-v118-'));
  const script = `
    const db = require('./db');
    const store = require('./src/rooms/store');
    const endControl = require('./src/rooms/end-control');
    const billing = require('./src/features/wallet/billing');
    const billingData = require('./src/features/wallet/billing-data');
    const warns = [];
    const origWarn = console.warn; console.warn = (...a) => { warns.push(a.join(' ')); };
    const live = () => ({ readyState: 1, sent: [], send(m) { this.sent.push(JSON.parse(m)); }, close() {} });
    const mk = (code, people) => {
      const participants = new Map();
      for (const p of people) participants.set(p.id, { id: p.id, userId: p.userId, role: p.role || 'participant', status: p.status || 'ACTIVE', joinReservedUntil: 0 });
      const m = { code, name: code, hostId: people[0].id, participants, createdAt: Date.now(), lastActivity: Date.now(), settings: {} };
      store.setMeeting(code, m);
      for (const p of people) if (p.ws) store.setClient(p.id, p.ws);
      return m;
    };
    (async () => {
      await db.ensureReady();
      const out = {};
      out.ttl = [billingData.tokenTtl(1), billingData.tokenTtl(300), billingData.tokenTtl(1e9)];

      // 1) user 7 is only an attendee whose socket dropped; others are still talking -> must NOT end for them
      const wsHost = live();
      mk('aaa111', [{ id: 'h1', userId: 1, role: 'host', ws: wsHost }, { id: 'u7', userId: 7 }]);
      let r = await endControl.endStaleMeetingsForUser(7, { trigger: 'test' });
      out.keptWithPeople = !!store.getMeeting('aaa111') && r.ended.length === 0 && wsHost.sent.every((x) => x.type !== 'meeting-ended');

      // 2) rejoining the same room: its own ghost seat must not end it, even if nobody else is there
      mk('bbb222', [{ id: 'u8', userId: 8 }]);
      r = await endControl.endStaleMeetingsForUser(8, { exceptCode: 'bbb222', trigger: 'join:bbb222' });
      out.rejoinKept = !!store.getMeeting('bbb222') && r.ended.length === 0;

      // 3) a seat the user LEFT in a room that still has people is not a reason to end that room
      mk('ccc333', [{ id: 'h3', userId: 3, role: 'host', ws: live() }, { id: 'u9', userId: 9, status: 'LEFT' }]);
      r = await endControl.endStaleMeetingsForUser(9, { trigger: 'create-meeting' });
      out.leftSeatKept = !!store.getMeeting('ccc333') && r.ended.length === 0;

      // 4) a genuinely empty ghost room is still cleaned up, and the end is logged with a reason
      mk('ddd444', [{ id: 'u10', userId: 10 }]);
      r = await endControl.endStaleMeetingsForUser(10, { trigger: 'create-meeting' });
      out.emptyEnded = !store.getMeeting('ddd444') && r.ended.join() === 'ddd444';
      out.endLog = warns.filter((w) => w.startsWith('[meeting-end]'));

      // 5) low credits warn the room before the cut-off (once per step)
      const wsA = live(), wsB = live();
      const m = mk('eee555', [{ id: 'h5', userId: 5, role: 'host', ws: wsA }, { id: 'g5', userId: null, ws: wsB }]);
      const U = require('./src/features/wallet/rules').UNITS_PER_CREDIT;
      const row = { id: 99, user_id: 5, free_until_ms: Date.now() - 1000, started_ms: Date.now() - 3600000 };
      billing.warnLowCredit(m, row, 3 * U, { publishers: 2, viewers: 0 }, Date.now()); // ~2 min at 1.5/min
      billing.warnLowCredit(m, row, 3 * U, { publishers: 2, viewers: 0 }, Date.now()); // same step: no repeat
      billing.warnLowCredit(m, row, 20 * U, { publishers: 2, viewers: 0 }, Date.now()); // plenty left: silent
      out.lowSent = wsA.sent.filter((x) => x.type === 'credits-low').length + ':' + wsB.sent.filter((x) => x.type === 'credits-low').length;
      out.lowMin = (wsA.sent.find((x) => x.type === 'credits-low') || {}).minutesLeft;
      console.warn = origWarn;
      process.stdout.write(JSON.stringify(out));
      await db.close();
    })().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
  `;
  const { stdout } = await execFile(process.execPath, ['-e', script], {
    cwd: root, timeout: 30000,
    env: { ...process.env, DB_DRIVER: 'sqlite', SQLITE_PATH: path.join(dir, 't.sqlite'), STORAGE_DIR: path.join(dir, 'up'), NODE_ENV: 'test', SNAPSHOT_INTERVAL_MS: '0' },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  const out = JSON.parse(stdout.slice(stdout.indexOf('{')));
  assert.deepEqual(out.ttl, [600, 600, 7200], 'media tokens last at least 10 minutes (they were capped at 60s)');
  assert.ok(out.keptWithPeople, 'a room with other people in it is never ended because one account has no live socket');
  assert.ok(out.rejoinKept, 'rejoining a room never ends that room');
  assert.ok(out.leftSeatKept, 'an account that left a room does not end it for the others by joining or creating elsewhere');
  assert.ok(out.emptyEnded, 'a room nobody is in is still cleaned up');
  assert.ok(out.endLog.some((l) => /ending reason=stale-presence code=ddd444 .*by=user:10 trigger=create-meeting/.test(l)), 'the end names its reason, room and trigger: ' + JSON.stringify(out.endLog));
  assert.equal(out.lowSent, '1:1', 'host and guest are each warned once');
  assert.ok(out.lowMin <= 2.1 && out.lowMin > 1, 'warning carries the minutes left');
});

test('the client explains every end and gets the call back after a drop', () => {
  const room = read('public/js/room/room.js');
  assert.match(room, /function endNotice\(m, isHost\)/);
  for (const reason of ['credits-exhausted', 'host-ended', 'inactivity', 'empty', 'stale-presence', 'restart-lost', 'removed', 'gone']) assert.ok(room.includes(`case '${reason}'`), reason);
  assert.doesNotMatch(room, /'The session has ended'/);
  assert.match(room, /retryMedia\(why\)/, 'an unexpected media drop retries with a fresh token');
  assert.match(room, /ended\(\{ reason: e\.code === 4403 \? 'removed' : 'gone' \}\)/);
  assert.match(room, /if \(ev && ev\.persisted\) return;/, 'a frozen/bfcache page does not tell the server it left');
  const ws = read('public/js/room/wsHandlers.js');
  assert.match(ws, /case 'credits-low'/);
  assert.match(ws, /case 'replaced'/);
  const html = read('public/index.html');
  assert.ok(Number((html.match(/app\.js\?v=(\d+)/) || [])[1]) >= 118);
  assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 132);
});

test('server logs every end path and last-person-out has a grace period', () => {
  assert.match(read('src/rooms/lifecycle.js'), /logEnd\('ending'/);
  assert.match(read('src/features/wallet/billing-data.js'), /logEnd\('billing-closed'/);
  assert.match(read('src/ws/hub.js'), /logDisconnect\('ws-refused'/);
  assert.match(read('src/livekit/cleanup.js'), /media-room-delete/);
  const routes = read('src/core/room-routes.js');
  assert.match(routes, /MEETING_EMPTY_GRACE_SECONDS/);
  assert.doesNotMatch(routes, /await endMeeting\(code, 'empty'\)/);
});
