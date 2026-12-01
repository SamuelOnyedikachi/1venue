'use strict';
/**
 * One-account join rules: same room is a rejoin, a different live meeting is a
 * choice (leave & join / rejoin current), and ghost seats from a closed tab or
 * crashed client do not block the host from opening or entering a room.
 */
const WS_OPEN = 1;
const JOIN_CONNECT_GRACE_MS = 60_000;

function isSocketLive(clients, participantId) {
  if (!clients || participantId == null) return false;
  const get = typeof clients.get === 'function' ? clients.get.bind(clients) : null;
  const ws = get ? get(participantId) : clients[participantId];
  return !!(ws && (ws.readyState === WS_OPEN || ws.readyState === 'open'));
}

function statusHoldsSeat(status) {
  return status === 'ACTIVE' || status === 'WAITING' || status === 'APPROVED';
}

function sameUser(a, b) {
  if (a == null || b == null) return false;
  return String(a) === String(b);
}

/** True when this seat still counts as the account being in the room. */
function participantIsPresent(p, clients, now = Date.now()) {
  if (!p || !statusHoldsSeat(p.status)) return false;
  if (isSocketLive(clients, p.id)) return true;
  return now < Number(p.joinReservedUntil || 0);
}

function findParticipantsForUser(meeting, userId) {
  if (!meeting || !meeting.participants || userId == null) return [];
  const out = [];
  for (const p of meeting.participants.values()) {
    if (sameUser(p.userId, userId) || sameUser(p.pendingAccountId, userId)) out.push(p);
  }
  return out;
}

function meetingIsLive(meeting, clients, now = Date.now()) {
  if (!meeting || !meeting.participants) return false;
  for (const p of meeting.participants.values()) {
    if (participantIsPresent(p, clients, now)) return true;
  }
  return false;
}

function iterMeetings(meetings) {
  if (!meetings) return [];
  if (typeof meetings.values === 'function') return [...meetings.values()];
  return Object.values(meetings);
}

function codeOf(meeting) {
  return meeting && (meeting.code || meeting.id) || null;
}

function findMeetingsForUser(meetings, userId, clients, now = Date.now()) {
  const live = [];
  const ghosts = [];
  if (userId == null) return { live, ghosts };
  for (const meeting of iterMeetings(meetings)) {
    const seats = findParticipantsForUser(meeting, userId);
    if (!seats.length) continue;
    const present = seats.filter((p) => participantIsPresent(p, clients, now));
    const hit = { code: codeOf(meeting), meeting, seats, present };
    if (present.length) live.push(hit);
    else ghosts.push(hit);
  }
  return { live, ghosts };
}

/**
 * Join of this room: reuse the existing seat for this account (rejoin) even if
 * a grace reservation is still open. Only a *different* participant with a live
 * socket in this same room is a take-over (still allowed as rejoin).
 */
function resolveJoin(meeting, userId, { clients, now = Date.now(), exceptId } = {}) {
  const seats = findParticipantsForUser(meeting, userId);
  const preferred = seats.find((p) => p.id === exceptId) || seats.find((p) => participantIsPresent(p, clients, now)) || seats[0] || null;
  return {
    sameRoom: seats.length > 0,
    rejoin: preferred,
    takeOver: seats.filter((p) => p !== preferred && isSocketLive(clients, p.id)),
  };
}

/**
 * Opening or joining a *different* room while this account already holds a live
 * seat elsewhere. Ghosts are listed so the caller can end them first.
 */
function openingConflict(meetings, userId, { clients, now = Date.now(), exceptCode } = {}) {
  const { live, ghosts } = findMeetingsForUser(meetings, userId, clients, now);
  const others = live.filter((h) => String(h.code).toLowerCase() !== String(exceptCode || '').toLowerCase());
  const stale = ghosts.filter((h) => String(h.code).toLowerCase() !== String(exceptCode || '').toLowerCase());
  if (!others.length) return { ok: true, ghosts: stale, live: [] };
  const hit = others[0];
  const meeting = hit.meeting;
  return {
    ok: false,
    ghosts: stale,
    live: others,
    error: otherMeetingError(meeting),
  };
}

function otherMeetingError(meeting) {
  const historyId = meeting && meeting.historyId != null ? Number(meeting.historyId) : null;
  const err = Object.assign(new Error('You already have an open meeting.'), {
    status: 409,
    expose: true,
    activeMeeting: {
      historyId,
      code: codeOf(meeting),
      name: meeting && meeting.name || null,
      sameRoom: false,
    },
  });
  return err;
}

function conflictBody(error, extras = {}) {
  const active = (error && error.activeMeeting) || extras.activeMeeting || null;
  return {
    error: (error && error.message) || 'You already have an open meeting.',
    activeMeeting: active,
    actions: ['rejoin', 'leaveAndJoin'],
    ...extras,
  };
}

module.exports = {
  JOIN_CONNECT_GRACE_MS,
  WS_OPEN,
  isSocketLive,
  participantIsPresent,
  meetingIsLive,
  findParticipantsForUser,
  findMeetingsForUser,
  resolveJoin,
  openingConflict,
  otherMeetingError,
  conflictBody,
  sameUser,
};
