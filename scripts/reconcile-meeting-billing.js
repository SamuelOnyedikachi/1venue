#!/usr/bin/env node
'use strict';
/**
 * v110 one-off: find host-funded meetings whose billing went wrong around redeploys.
 *
 *   node scripts/reconcile-meeting-billing.js                 # dry-run report (default)
 *   node scripts/reconcile-meeting-billing.js --since=2026-11-25 --json
 *   node scripts/reconcile-meeting-billing.js --apply         # also close stale rows (no money moves)
 *
 * Reports, from existing data only (credit_billing_sessions, credit_ledger, meeting_history):
 *   1. billed-after-end   usage debited for time after the meeting ended (prorated from the ledger)
 *   2. still-billing      billing row still 'active' although the meeting is ended (the bug)
 *   3. unbilled-live      billable time (after the free minutes) that has no debit: the clock was
 *                         advanced without charging, or the meeting ran past where billing stopped.
 *                         This is a LOWER-BOUND estimate at the base room rate.
 *
 * It NEVER refunds, charges or edits wallets/ledger. --apply only closes "still-billing" rows at
 * their already-accounted time (no debit), so they stop charging; refunds or back-charges are a
 * separate, manual decision (see scripts/refund-post-deploy-usage.js for refunds).
 *
 * Options: --since=<ISO date | ms> (default: all), --min-gap-sec=60, --json, --apply,
 *          --include-guests (guest rooms are never charged, so they are skipped by default).
 * Uses DATABASE_URL (Postgres) or DB_DRIVER=sqlite + SQLITE_PATH, like the server.
 */
const path = require('path');
process.chdir(path.join(__dirname, '..'));

function parseArgs(argv) {
  const out = { apply: false, json: false, since: 0, minGapMs: 60000, guests: false };
  for (const a of argv.slice(2)) {
    if (a === '--apply') out.apply = true;
    else if (a === '--json') out.json = true;
    else if (a === '--include-guests') out.guests = true;
    else if (a.startsWith('--since=')) {
      const v = a.slice(8);
      const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
      if (!Number.isFinite(n)) { console.error('Bad --since: ' + v); process.exit(1); }
      out.since = n;
    } else if (a.startsWith('--min-gap-sec=')) out.minGapMs = Math.max(0, Number(a.slice(14)) || 0) * 1000;
    else if (a === '-h' || a === '--help') {
      console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(2, 25).join('\n'));
      process.exit(0);
    } else { console.error('Unknown option ' + a); process.exit(1); }
  }
  return out;
}

const ms = (v) => (v == null ? null : typeof v === 'number' ? v : new Date(v).getTime());
const iso = (v) => (v == null ? '-' : new Date(v).toISOString());
const mins = (x) => Math.round((x / 60000) * 10) / 10;

/** Pure analysis of one session + its ledger; exported for tests. */
function analyse(s, ledger, { now = Date.now(), minGapMs = 60000, unitsPerMsBase, U = 60000 } = {}) {
  const started = Number(s.started_ms);
  const freeUntil = Number(s.free_until_ms || s.started_ms);
  const accounted = Number(s.accounted_ms);
  const historyEnd = ms(s.history_ended_at);
  const end = historyEnd ?? (s.state !== 'active' && s.ended_ms != null ? Number(s.ended_ms) : null);
  const billFrom = Math.max(started, freeUntil);
  const out = { id: Number(s.id), code: s.code, userId: s.user_id == null ? null : Number(s.user_id), state: s.state, endReason: s.end_reason || null,
    startedAt: iso(started), endedAt: iso(end), chargedUnits: Number(s.charged_units || 0), deferred: !!Number(s.deferred || 0),
    billedAfterEndUnits: 0, billedAfterEndMs: 0, stillBilling: false, unbilledMs: 0, unbilledGaps: [] };
  // 1. billed after end (prorate each checkpoint interval that crosses the end)
  let prev = billFrom;
  for (const l of ledger) {
    const through = Number(l.through_ms);
    const units = -Number(l.delta_units);
    if (end != null && through > end && units > 0) {
      const span = Math.max(1, through - prev);
      const after = Math.min(span, through - Math.max(prev, end));
      out.billedAfterEndUnits += Math.round(units * after / span);
      out.billedAfterEndMs += after;
    }
    prev = Math.max(prev, through);
  }
  // 2. still billing although ended
  out.stillBilling = s.state === 'active' && historyEnd != null;
  // 3. unbilled live time (lower bound at the base rate); skip paid-usage rows (meters bill those)
  if (!out.deferred && unitsPerMsBase > 0) {
    const windowEnd = end != null ? end : (s.state === 'active' ? now : accounted);
    let cursor = billFrom;
    const gap = (from, to, kind) => {
      const lo = Math.max(from, billFrom); const hi = Math.min(to, windowEnd);
      if (hi - lo >= minGapMs) { out.unbilledMs += hi - lo; out.unbilledGaps.push({ from: iso(lo), to: iso(hi), minutes: mins(hi - lo), kind }); }
    };
    for (const l of ledger) {
      const through = Number(l.through_ms);
      if (through <= cursor) continue;
      const coveredMax = (-Number(l.delta_units)) / unitsPerMsBase; // upper bound on ms this debit paid for
      const span = through - cursor;
      if (span - coveredMax >= minGapMs) gap(cursor, cursor + (span - coveredMax), 'skipped-without-debit');
      cursor = through;
    }
    if (accounted > cursor) gap(cursor, accounted, 'clock-advanced-without-debit');
    cursor = Math.max(cursor, accounted);
    if (windowEnd > cursor && s.state !== 'active') gap(cursor, windowEnd, 'meeting-ran-after-billing-stopped');
  }
  out.unbilledMinutes = mins(out.unbilledMs);
  out.unbilledCreditsEstimate = Math.round((out.unbilledMs * unitsPerMsBase / U) * 100) / 100;
  out.billedAfterEndCredits = Math.round((out.billedAfterEndUnits / U) * 100) / 100;
  return out;
}

async function main() {
  const opts = parseArgs(process.argv);
  const db = require('../db');
  const rates = require('../src/features/wallet/rates');
  const U = rates.UNITS_PER_CREDIT || 60000;
  const unitsPerMsBase = (rates.roomCreditsPerMin() * U) / 60000;
  await db.ensureReady();
  const sessions = (await db.q(
    `SELECT s.*, h.ended_at AS history_ended_at FROM credit_billing_sessions s
       LEFT JOIN meeting_history h ON h.id = s.history_id
      WHERE s.started_ms >= $1 ORDER BY s.started_ms`, [opts.since])).rows;
  const report = [];
  const now = Date.now();
  for (const s of sessions) {
    if (s.user_id == null && !opts.guests) continue;
    const ledger = (await db.q("SELECT through_ms, delta_units FROM credit_ledger WHERE billing_session_id=$1 AND kind='usage' ORDER BY through_ms", [s.id])).rows;
    const r = analyse(s, ledger, { now, minGapMs: opts.minGapMs, unitsPerMsBase, U });
    if (r.billedAfterEndUnits > 0 || r.stillBilling || r.unbilledMs > 0) report.push(r);
  }
  let closed = 0;
  if (opts.apply) {
    for (const r of report.filter((x) => x.stillBilling)) {
      const res = await db.q(
        `UPDATE credit_billing_sessions SET state='closing', ended_ms=accounted_ms, end_reason='reconcile-history-ended', cleanup_until_ms=$2
          WHERE id=$1 AND state='active'`, [r.id, now + 11 * 60 * 1000]);
      if (res.rowCount) { closed++; r.closedByApply = true; }
    }
  }
  const totals = {
    sessionsChecked: sessions.length,
    flagged: report.length,
    billedAfterEnd: { sessions: report.filter((r) => r.billedAfterEndUnits > 0).length, units: report.reduce((a, r) => a + r.billedAfterEndUnits, 0) },
    stillBilling: report.filter((r) => r.stillBilling).length,
    unbilledLive: { sessions: report.filter((r) => r.unbilledMs > 0).length, minutes: mins(report.reduce((a, r) => a + r.unbilledMs, 0)) },
    mode: opts.apply ? 'APPLY (closed stale rows only, no money moved)' : 'DRY-RUN (nothing changed)',
    closedRows: closed,
  };
  totals.billedAfterEnd.credits = Math.round((totals.billedAfterEnd.units / U) * 100) / 100;
  if (opts.json) {
    process.stdout.write(JSON.stringify({ totals, sessions: report }, null, 2) + '\n');
  } else {
    console.log(`Meeting billing reconciliation — ${totals.mode}`);
    console.log(`Checked ${totals.sessionsChecked} billing session(s)${opts.since ? ' since ' + iso(opts.since) : ''}; flagged ${totals.flagged}.`);
    for (const r of report) {
      const bits = [];
      if (r.stillBilling) bits.push('STILL BILLING after end' + (r.closedByApply ? ' (closed by --apply)' : ''));
      if (r.billedAfterEndUnits > 0) bits.push(`billed after end: ${r.billedAfterEndUnits} units (${r.billedAfterEndCredits} credits, ${mins(r.billedAfterEndMs)} min)`);
      if (r.unbilledMs > 0) bits.push(`unbilled live time >= ${r.unbilledMinutes} min (~${r.unbilledCreditsEstimate} credits at base rate)`);
      console.log(`- session ${r.id} code=${r.code} user=${r.userId} state=${r.state}${r.endReason ? '/' + r.endReason : ''} started=${r.startedAt} ended=${r.endedAt}`);
      console.log('    ' + bits.join('; '));
      for (const g of r.unbilledGaps) console.log(`    gap ${g.from} -> ${g.to} (${g.minutes} min, ${g.kind})`);
    }
    console.log(`Totals: billed-after-end ${totals.billedAfterEnd.units} units (${totals.billedAfterEnd.credits} credits) in ${totals.billedAfterEnd.sessions} session(s); still-billing ${totals.stillBilling}; unbilled-live ${totals.unbilledLive.minutes} min in ${totals.unbilledLive.sessions} session(s).`);
    if (opts.apply) console.log(`Applied: closed ${closed} still-billing row(s). No wallet or ledger changes.`);
    else console.log('Dry-run: no changes. Re-run with --apply to close still-billing rows (no refunds/charges).');
  }
  await db.close();
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { analyse };
