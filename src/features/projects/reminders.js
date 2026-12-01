'use strict';
/**
 * Project-contributor reminders for scheduled presentations (events with
 * project_id) and scheduled project meetings. Uses the existing reminder_sends
 * claim/deliver path so sends are idempotent. Leads are 24 hours and 15 minutes,
 * independent of the host's paid "reminders" plan — this is a collaboration
 * notice, not a marketing feature.
 *
 * Reschedule/cancel: call resetSends(type, id) so leads can fire again (or not
 * at all after cancel).
 */
const { q, many } = require('../../core/db');
const reminders = require('../recurring/reminders');

const PROJECT_REMINDER_LEADS = [1440, 15];

function leads() { return PROJECT_REMINDER_LEADS.filter((x) => x > 0); }

async function resetSends(type, id) {
  if (!type || id == null) return 0;
  const r = await q('DELETE FROM reminder_sends WHERE target_type=$1 AND target_id=$2', [type, id]);
  return r.rowCount || 0;
}

function when(d) {
  const tz = process.env.REMINDER_TIMEZONE || 'Africa/Lagos';
  try { return new Date(d).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: tz, timeZoneName: 'short' }); } catch (_) { return new Date(d).toUTCString(); }
}
const label = (l) => (l % 1440 === 0 ? `${l / 1440 === 1 ? '24 hours' : l / 1440 + ' days'}` : l % 60 === 0 ? `${l / 60} hour${l === 60 ? '' : 's'}` : `${l} minutes`);

async function membersOf(projectId) {
  return require('./data').members(projectId);
}

async function tick(now = new Date(), counts = { sent: 0, skipped: 0, failed: 0 }) {
  const leadList = leads();
  if (!leadList.length) return counts;
  const horizon = new Date(now.getTime() + Math.max(...leadList) * 60000);
  const config = require('../../config');
  const site = config.PUBLIC_URL || 'https://1venue.live';

  const events = await many(
    `SELECT id, slug, title, starts_at, host_user_id, project_id FROM events
      WHERE status='scheduled' AND project_id IS NOT NULL
        AND starts_at > $1 AND starts_at <= $2
      ORDER BY starts_at LIMIT 200`,
    [now, horizon]
  ).catch(() => []);
  for (const ev of events) {
    const lead = reminders.dueLead(new Date(ev.starts_at).getTime(), now.getTime(), leadList);
    if (!lead) continue;
    const people = await membersOf(ev.project_id);
    const link = new URL(`/e/${ev.slug}`, site).href;
    const msg = {
      kind: 'event', name: ev.title, when: when(ev.starts_at), link,
      title: `${ev.title} starts in ${label(lead)}`,
      intro: `Reminder: “${ev.title}” starts ${when(ev.starts_at)}.`,
      button: 'Open presentation',
    };
    for (const m of people) {
      const uid = m.userId || m.user_id;
      if (uid == null) continue;
      await reminders.deliver({ type: 'project-event', id: ev.id, lead, channel: 'inapp', recipient: 'user:' + uid, userId: uid }, msg, counts);
    }
  }

  const meetings = await many(
    `SELECT id, code, name, scheduled_start, host_user_id, project_id FROM scheduled_meetings
      WHERE status='scheduled' AND project_id IS NOT NULL
        AND scheduled_start > $1 AND scheduled_start <= $2
      ORDER BY scheduled_start LIMIT 200`,
    [now, horizon]
  ).catch(() => []);
  for (const row of meetings) {
    const lead = reminders.dueLead(new Date(row.scheduled_start).getTime(), now.getTime(), leadList);
    if (!lead) continue;
    const people = await membersOf(row.project_id);
    const link = new URL(`/${row.code}`, site).href;
    const msg = {
      kind: 'meeting', name: row.name, when: when(row.scheduled_start), link,
      title: `${row.name} starts in ${label(lead)}`,
      intro: `Reminder: “${row.name}” starts ${when(row.scheduled_start)}.`,
      button: 'Join meeting',
    };
    for (const m of people) {
      const uid = m.userId || m.user_id;
      if (uid == null) continue;
      await reminders.deliver({ type: 'project-meeting', id: row.id, lead, channel: 'inapp', recipient: 'user:' + uid, userId: uid }, msg, counts);
    }
  }
  return counts;
}

module.exports = { PROJECT_REMINDER_LEADS, leads, resetSends, tick };
