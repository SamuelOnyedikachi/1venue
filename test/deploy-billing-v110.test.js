'use strict';
// v110: meetings that span a redeploy. Two real server processes share one database
// (Coolify starts the new container before stopping the old one), and the old one is
// stopped with SIGTERM or killed. Billing must stop when a meeting ends on either
// process, never double bill, and never leave a live meeting unbilled.
// Needs DB_DRIVER=sqlite (or DATABASE_URL).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { boot, client, signupPayload, fundTestWallet } = require('./helpers/server');

const skip = !process.env.DATABASE_URL && process.env.DB_DRIVER !== 'sqlite' ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
const root = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function sharedEnv(extra = {}) {
  const env = {
    BILLING_FREE_MINUTES: '0',
    MEETING_ROOM_CREDITS_PER_MIN: '1', // 1 unit per ms for a 1-2 person room
    RESTART_ADOPT_GRACE_MS: '3000',
    SNAPSHOT_INTERVAL_MS: '1000',
    SHUTDOWN_GRACE_MS: '200',
    ...extra,
  };
  if (process.env.DB_DRIVER === 'sqlite') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-v110-'));
    env.DB_DRIVER = 'sqlite';
    env.SQLITE_PATH = path.join(dir, 't.sqlite');
    env.STORAGE_DIR = path.join(dir, 'up');
  }
  return env;
}

async function sql(env, query, params = []) {
  const script = "const db=require('./db'); db.ensureReady().then(()=>db.q(process.argv[1], JSON.parse(process.argv[2]||'[]'))).then(r=>{process.stdout.write(JSON.stringify(r.rows||[]));return db.close();}).catch(e=>{console.error(e.stack||e.message);process.exit(1);});";
  const { stdout } = await execFile(process.execPath, ['-e', script, query, JSON.stringify(params)], { cwd: root, env: { ...process.env, ...env }, timeout: 20000 });
  return JSON.parse(stdout || '[]');
}

const row = async (env, code) => (await sql(env, 'SELECT * FROM credit_billing_sessions WHERE code=$1 ORDER BY id DESC', [code]))[0];
const history = async (env, code) => (await sql(env, 'SELECT * FROM meeting_history WHERE code=$1 ORDER BY id DESC', [code]))[0];
const ledger = async (env, id) => sql(env, "SELECT through_ms, delta_units FROM credit_ledger WHERE billing_session_id=$1 AND kind='usage' ORDER BY through_ms", [id]);
const endedMs = (h) => (h && h.ended_at ? new Date(h.ended_at).getTime() : null);

async function hostMeeting(s, env, name) {
  const host = client(s.base);
  const su = await host.post('/api/signup', signupPayload());
  assert.ok(su.status === 200 || su.status === 201, JSON.stringify(su.body));
  await fundTestWallet(s.base, host.jar.header(), 120, env);
  const created = await host.post('/api/create', { name, participantName: 'Host Person' });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return { host, code: created.body.code };
}

async function until(fn, ms = 10000, step = 200) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await wait(step);
  }
  return last;
}

/** Every debit covers exactly the ms since the previous checkpoint (1 unit/ms), so no interval is billed twice. */
function assertNoDoubleBilling(rows, startMs) {
  let prev = startMs;
  for (const l of rows) {
    const through = Number(l.through_ms);
    const units = -Number(l.delta_units);
    assert.ok(through > prev, `ledger checkpoints must strictly increase (${through} <= ${prev})`);
    assert.ok(units <= through - prev + 1, `debit ${units} covers more than its interval ${through - prev}`);
    prev = through;
  }
}

test('host ends on the old server while the new server owns billing: billing stops at the end', { skip, timeout: 90000 }, async () => {
  const env = sharedEnv();
  const a = await boot(env);
  let b;
  try {
    const { host, code } = await hostMeeting(a, env, 'Overlap end');
    b = await boot(env); // new container starts while the old one is still serving
    // A guest or reconnecting client hits the new server first: it takes over billing.
    const onB = await client(b.base, host.jar).get('/api/meeting/' + code);
    assert.equal(onB.status, 200, JSON.stringify(onB.body));
    await wait(1500);
    const ended = await client(a.base, host.jar).post('/api/meeting/' + code + '/end', {});
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
    const h = await history(env, code);
    assert.ok(h.ended_at, 'history must be ended');
    const closed = await until(async () => { const r = await row(env, code); return r.state !== 'active' ? r : null; }, 8000);
    assert.ok(closed, 'billing must stop after the host ended the meeting: ' + JSON.stringify(await row(env, code)));
    const charged = Number(closed.charged_units);
    await wait(3000);
    const later = await row(env, code);
    assert.equal(Number(later.charged_units), charged, 'no charges after the end');
    assert.ok(Number(later.accounted_ms) <= endedMs(h) + 1500, 'nothing billed past the end time');
    assertNoDoubleBilling(await ledger(env, later.id), Number(later.started_ms));
    // The new server must drop its copy: the meeting is gone everywhere.
    const gone = await until(async () => ((await client(b.base, host.jar).get('/api/meeting/' + code)).status !== 200), 6000);
    assert.ok(gone, 'ended meeting must not stay live on the other server');
  } finally {
    await a.stop();
    if (b) await b.stop();
  }
});

test('host ends on the new server while the old server still owns billing: closed at once, old copy dropped', { skip, timeout: 90000 }, async () => {
  const env = sharedEnv();
  const a = await boot(env);
  let b;
  try {
    const { host, code } = await hostMeeting(a, env, 'End on new');
    b = await boot(env);
    await wait(1500);
    assert.equal((await row(env, code)).owner_id !== null, true);
    const ended = await client(b.base, host.jar).post('/api/meeting/' + code + '/end', {});
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
    const r = await row(env, code);
    assert.notEqual(r.state, 'active', 'ending on any server must close billing immediately: ' + JSON.stringify(r));
    const h = await history(env, code);
    await wait(3000);
    const later = await row(env, code);
    assert.equal(Number(later.charged_units), Number(r.charged_units), 'old server must not keep billing');
    assert.ok(Number(later.accounted_ms) <= endedMs(h) + 1500);
    const gone = await until(async () => ((await client(a.base, host.jar).get('/api/meeting/' + code)).status !== 200), 6000);
    assert.ok(gone, 'old server must drop its copy of the ended meeting');
    assertNoDoubleBilling(await ledger(env, later.id), Number(later.started_ms));
  } finally {
    await a.stop();
    if (b) await b.stop();
  }
});

test('rolling deploy (overlap, then SIGTERM old): no missing minutes and no double billing', { skip, timeout: 90000 }, async () => {
  const env = sharedEnv();
  const a = await boot(env);
  let b;
  try {
    const { code } = await hostMeeting(a, env, 'Rolling deploy');
    await wait(2500);
    b = await boot(env);
    await wait(2000);
    await a.stop(); // SIGTERM: flush billing + mark stopped; the meeting is not ended
    const flushed = await row(env, code);
    assert.equal(flushed.state, 'active', 'deploy must not end the meeting');
    assert.ok(Date.now() - Number(flushed.accounted_ms) < 2500, 'old server should flush billing up to shutdown');
    // New server adopts after the adopt grace and keeps billing.
    const adopted = await until(async () => { const r = await row(env, code); return r.owner_id !== flushed.owner_id && Date.now() - Number(r.accounted_ms) < 6000 ? r : null; }, 15000);
    assert.ok(adopted, 'new server must adopt and continue billing: ' + JSON.stringify(await row(env, code)));
    await wait(2500);
    const r = await row(env, code);
    assert.equal(r.state, 'active');
    const covered = Number(r.accounted_ms) - Number(r.started_ms);
    const charged = Number(r.charged_units);
    assert.ok(Math.abs(charged - covered) < 200, `every accounted ms is paid exactly once (charged ${charged} vs covered ${covered})`);
    assert.ok(Date.now() - Number(r.accounted_ms) < 6000, 'billing is current after the deploy (ticks settle every 5s)');
    assertNoDoubleBilling(await ledger(env, r.id), Number(r.started_ms));
  } finally {
    await a.stop();
    if (b) await b.stop();
  }
});

test('crash (SIGKILL, no flush) then a later restart: handover gap with people present is billed', { skip, timeout: 90000 }, async () => {
  const env = sharedEnv();
  const a = await boot(env);
  let b;
  try {
    const { code } = await hostMeeting(a, env, 'Crash restart');
    await wait(6000); // at least one presence stamp
    a.child.kill('SIGKILL');
    await wait(2000);
    const before = await row(env, code);
    b = await boot(env);
    const after = await until(async () => { const r = await row(env, code); return r.owner_id !== before.owner_id && Date.now() - Number(r.accounted_ms) < 6000 ? r : null; }, 15000);
    assert.ok(after, 'restarted server adopts the meeting: ' + JSON.stringify(await row(env, code)));
    const covered = Number(after.accounted_ms) - Number(after.started_ms);
    assert.ok(Math.abs(Number(after.charged_units) - covered) < 200, `gap billed, nothing twice (charged ${after.charged_units} vs covered ${covered})`);
    assertNoDoubleBilling(await ledger(env, after.id), Number(after.started_ms));
  } finally {
    if (a.child.exitCode === null && !a.child.signalCode) await a.stop();
    if (b) await b.stop();
  }
});

test('true downtime with nobody seen is not billed', { skip, timeout: 90000 }, async () => {
  const env = sharedEnv({ BILLING_PRESENCE_GRACE_MS: '5000' });
  let s = await boot(env);
  try {
    const { code } = await hostMeeting(s, env, 'Downtime');
    await s.stop();
    const past = Date.now() - 120000;
    await sql(env, 'UPDATE credit_billing_sessions SET accounted_ms=$1, last_seen_ms=$2, charged_units=0, started_ms=$2, free_until_ms=$2 WHERE code=$3', [past, past - 60000, code]);
    await sql(env, 'UPDATE credit_wallets SET balance_units=$1', [120 * 60000]);
    s = await boot(env);
    const r = await until(async () => { const x = await row(env, code); return Date.now() - Number(x.accounted_ms) < 6000 ? x : null; }, 10000);
    assert.ok(r, 'meeting resumes');
    assert.ok(Number(r.charged_units) < 10000, 'the 2-minute gap with nobody seen must not be billed: ' + r.charged_units);
  } finally {
    await s.stop();
  }
});

test('meeting ended before the restart stays ended; ended after the restart stops billing', { skip, timeout: 90000 }, async () => {
  const env = sharedEnv();
  let a = await boot(env);
  let b;
  try {
    const one = await hostMeeting(a, env, 'Ended before');
    await wait(1500);
    assert.equal((await client(a.base, one.host.jar).post('/api/meeting/' + one.code + '/end', {})).status, 200);
    const closed = await row(env, one.code);
    await a.stop();
    b = await boot(env);
    await wait(3500);
    const r1 = await row(env, one.code);
    assert.notEqual(r1.state, 'active', 'ended meeting must not be reopened by the restart');
    assert.equal(Number(r1.charged_units), Number(closed.charged_units), 'no charge after the end');
    assert.notEqual((await client(b.base, one.host.jar).get('/api/meeting/' + one.code)).status, 200, 'not restored');
    const snaps = await sql(env, 'SELECT code FROM meeting_snapshots WHERE code=$1', [one.code]);
    assert.equal(snaps.length, 0, 'ended meeting leaves no snapshot');

    // Second meeting: survives the restart, then ends on the new server.
    const two = await hostMeeting(b, env, 'Ended after');
    await wait(1500);
    await b.stop();
    a = await boot(env);
    await until(async () => ((await client(a.base, two.host.jar).get('/api/meeting/' + two.code)).status === 200), 8000);
    assert.equal((await client(a.base, two.host.jar).post('/api/meeting/' + two.code + '/end', {})).status, 200);
    const r2 = await row(env, two.code);
    assert.notEqual(r2.state, 'active');
    await wait(2500);
    assert.equal(Number((await row(env, two.code)).charged_units), Number(r2.charged_units));
    assert.equal((await sql(env, 'SELECT code FROM meeting_history WHERE code=$1 AND ended_at IS NULL', [two.code])).length, 0, 'not on the active sessions page');
  } finally {
    await a.stop();
    if (b) await b.stop();
  }
});

test('two overlapping processes serving the same meeting never double bill', { skip, timeout: 90000 }, async () => {
  const env = sharedEnv();
  const a = await boot(env);
  const b = await boot(env);
  try {
    const { host, code } = await hostMeeting(a, env, 'Ping pong');
    // Clients bounce between servers; each GET may take billing ownership (forced takeover).
    const t0 = Date.now();
    let i = 0;
    while (Date.now() - t0 < 8000) {
      const s = i++ % 2 ? a : b;
      const res = await client(s.base, host.jar).get('/api/meeting/' + code);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      await wait(300);
    }
    await wait(1200);
    const r = await row(env, code);
    assert.equal(r.state, 'active');
    const covered = Number(r.accounted_ms) - Number(r.started_ms);
    assert.ok(Math.abs(Number(r.charged_units) - covered) < 300, `charged ${r.charged_units} vs covered ${covered}`);
    assert.ok(Date.now() - Number(r.accounted_ms) < 6000, 'no missing minutes while both run');
    assertNoDoubleBilling(await ledger(env, r.id), Number(r.started_ms));
  } finally {
    await a.stop();
    await b.stop();
  }
});

test('a restart-lost close while people are still in the room is reopened and billed', { skip, timeout: 60000 }, async () => {
  const env = sharedEnv();
  const s = await boot(env);
  try {
    const { code } = await hostMeeting(s, env, 'Lost but live');
    await wait(1200);
    const now = Date.now();
    await sql(env, "UPDATE credit_billing_sessions SET state='closing', end_reason='restart-lost', ended_ms=$1, cleanup_until_ms=$2 WHERE code=$3", [now, now + 660000, code]);
    await sql(env, 'UPDATE meeting_history SET ended_at=$1 WHERE code=$2', [new Date(now).toISOString(), code]);
    const r = await until(async () => { const x = await row(env, code); return x.state === 'active' && Number(x.accounted_ms) > now + 1000 ? x : null; }, 8000);
    assert.ok(r, 'live room must not run unbilled on a closed row: ' + JSON.stringify(await row(env, code)));
    assert.equal((await history(env, code)).ended_at, null, 'back on the active sessions page');
  } finally {
    await s.stop();
  }
});

test('reconcile script: dry-run reports billed-after-end, still-billing and unbilled time; --apply only closes rows', { skip, timeout: 60000 }, async () => {
  const env = sharedEnv();
  const s = await boot(env);
  let code1; let code2;
  try {
    ({ code: code1 } = await hostMeeting(s, env, 'Over billed'));
    ({ code: code2 } = await hostMeeting(s, env, 'Under billed'));
  } finally {
    await s.stop();
  }
  const r1 = await row(env, code1);
  const r2 = await row(env, code2);
  const t = Date.now() - 3600000;
  // Session 1: ended at t+10min, but billed through t+20min and still active (the bug).
  await sql(env, "UPDATE credit_billing_sessions SET state='active', started_ms=$1, free_until_ms=$1, accounted_ms=$2, charged_units=1200000 WHERE id=$3", [t, t + 1200000, r1.id]);
  await sql(env, 'UPDATE meeting_history SET ended_at=$1 WHERE id=$2', [new Date(t + 600000).toISOString(), r1.history_id]);
  await sql(env, "INSERT INTO credit_ledger(user_id,billing_session_id,through_ms,kind,delta_units,balance_after_units) VALUES($1,$2,$3,'usage',$4,$5)", [r1.user_id, r1.id, t + 1200000, -1200000, 0]);
  // Session 2: 45 min meeting, 20 free, nothing billed (clock skipped).
  await sql(env, "UPDATE credit_billing_sessions SET state='closed', started_ms=$1, free_until_ms=$2, accounted_ms=$3, charged_units=0, end_reason='host-ended', ended_ms=$3 WHERE id=$4", [t, t + 1200000, t + 2700000, r2.id]);
  await sql(env, 'UPDATE meeting_history SET ended_at=$1 WHERE id=$2', [new Date(t + 2700000).toISOString(), r2.history_id]);
  const wallets = await sql(env, 'SELECT user_id, balance_units FROM credit_wallets ORDER BY user_id');
  const run = (args) => execFile(process.execPath, ['scripts/reconcile-meeting-billing.js', ...args], { cwd: root, env: { ...process.env, ...env }, timeout: 20000 });
  const dry = JSON.parse((await run(['--json'])).stdout);
  assert.match(dry.totals.mode, /DRY-RUN/);
  const s1 = dry.sessions.find((x) => x.id === Number(r1.id));
  const s2 = dry.sessions.find((x) => x.id === Number(r2.id));
  assert.ok(s1 && s1.stillBilling, 'still billing flagged');
  assert.ok(Math.abs(s1.billedAfterEndUnits - 600000) < 1000, 'billed after end ~10 min: ' + s1.billedAfterEndUnits);
  assert.ok(s2 && Math.abs(s2.unbilledMinutes - 25) < 0.5, 'unbilled ~25 min: ' + JSON.stringify(s2));
  assert.equal((await row(env, code1)).state, 'active', 'dry-run changes nothing');
  const text = (await run([])).stdout;
  assert.match(text, /STILL BILLING/);
  assert.match(text, /unbilled live time/);
  const applied = (await run(['--apply'])).stdout;
  assert.match(applied, /closed 1 still-billing/);
  const after = await row(env, code1);
  assert.equal(after.state, 'closing');
  assert.equal(Number(after.charged_units), 1200000, 'no refund or charge');
  assert.deepEqual(await sql(env, 'SELECT user_id, balance_units FROM credit_wallets ORDER BY user_id'), wallets, 'wallets untouched');
});
