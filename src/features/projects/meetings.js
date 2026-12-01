'use strict';
const db = require('../../../db');
const { q } = require('../../core/db');
const { siteUrl } = require('../../config');
const events = require('../events/data');

function fail(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

function visibilityOf(v, fallback = 'unlisted') {
  return v === 'public' || v === 'unlisted' || v === 'private' ? v : fallback;
}

function otherMembers(members, actorId) {
  return (members || []).filter((m) => Number(m.userId || m.user_id) !== Number(actorId));
}

async function notifyMembers(project, actor, { text, card, links }) {
  const members = otherMembers(await require('./data').members(project.id), actor.id);
  const notify = require('../messages/notify');
  const name = actor.displayName || actor.display_name || actor.username || 'Someone';
  for (const m of members) {
    try {
      await notify.send(m.userId || m.user_id, { text: text.replace('{name}', name), card, links, style: 'compact' });
    } catch (_) {}
  }
}

async function schedulePresentation(project, actor, body = {}) {
  const title = String(body.title || `${project.title} presentation`).trim().slice(0, 120);
  if (title.length < 2) throw fail(400, 'Give the presentation a title');
  const visibility = visibilityOf(body.visibility, 'unlisted');
  const startsAt = body.startsAt ? new Date(body.startsAt) : (body.startNow ? new Date() : null);
  if (body.startsAt && Number.isNaN(startsAt.getTime())) throw fail(400, 'Choose a valid start time');
  const ev = await events.createEvent(actor, {
    title,
    category: 'presentation',
    visibility,
    startsAt: (startsAt || new Date(Date.now() + 3600000)).toISOString(),
    description: body.description || `Presentation of “${project.title}”. Attendees join as the audience; the host can grant stage access.`,
  }, { quiet: visibility !== 'public' });
  const fileId = body.fileId ? Number(body.fileId) : null;
  await q('UPDATE events SET project_id=$2, project_file_id=$3 WHERE id=$1', [ev.id, project.id, fileId]);
  ev.projectId = Number(project.id);
  ev.projectFileId = fileId;
  const url = siteUrl(`/e/${ev.slug}`);
  await notifyMembers(project, actor, {
    text: `{name} scheduled a presentation of “${project.title}”.`,
    card: { type: 'event', title: ev.title, slug: ev.slug, when: ev.startsAt, link: url },
    links: [{ href: url, label: 'Open presentation' }],
  });
  return { event: { ...ev, projectId: Number(project.id), projectFileId: fileId }, url, startNow: !!body.startNow };
}

async function scheduleMeeting(project, actor, body = {}) {
  const title = String(body.title || `${project.title} meeting`).trim().slice(0, 120);
  if (title.length < 2) throw fail(400, 'Give the meeting a name');
  if (body.startNow) {
    return { action: 'create', name: title, startNow: true };
  }
  const start = body.startsAt ? new Date(body.startsAt) : new Date(Date.now() + 3600000);
  if (Number.isNaN(start.getTime())) throw fail(400, 'Choose a valid start time');
  const duration = Math.max(15, Math.min(240, Number(body.durationMin) || 60));
  const row = await db.createScheduledMeeting({
    code: require('../../rooms/store').generateCode(),
    name: title,
    hostUserId: actor.id,
    hostDisplayName: actor.displayName || actor.display_name || actor.username,
    scheduledStart: start.toISOString(),
    scheduledEnd: new Date(start.getTime() + duration * 60000).toISOString(),
  });
  await q('UPDATE scheduled_meetings SET project_id=$2, kind=$3 WHERE id=$1', [row.id, project.id, 'meeting']).catch(() => {});
  const url = siteUrl(`/${row.code}`);
  await notifyMembers(project, actor, {
    text: `{name} scheduled a meeting for “${project.title}”.`,
    card: { type: 'schedule', title, startsAt: start.toISOString(), durationMin: duration, link: url, code: row.code },
    links: [{ href: url, label: 'Open meeting' }],
  });
  return { meeting: { id: Number(row.id), code: row.code, title, startsAt: start.toISOString(), durationMin: duration, projectId: Number(project.id) }, url };
}


async function notifyMeetingLive(projectId, actor, { code, name, inviteToken, kind = 'meeting' } = {}) {
  const pdata = require('./data');
  const project = await pdata.getBySlugOrId(projectId);
  if (!project) return null;
  const path = inviteToken ? `/${code}?key=${inviteToken}` : `/${code}`;
  const url = siteUrl(path);
  const noun = kind === 'presentation' ? 'presentation' : 'meeting';
  await notifyMembers(project, actor, {
    text: `{name} started a ${noun} for “${project.title}”.`,
    card: { type: 'meeting', title: name || project.title, code, link: url, live: true },
    links: [{ href: url, label: 'Join now' }],
  });
  return { url, projectId: Number(project.id) };
}

module.exports = { schedulePresentation, scheduleMeeting, notifyMembers, notifyMeetingLive, otherMembers, visibilityOf };
