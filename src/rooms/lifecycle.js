const db = require('../../db');
const config = require('../config');
const {
  getMeeting,
  deleteMeeting,
  allMeetings,
  getClient,
  deleteClient,
  touchMeeting,
} = require('./store');

const ending = new Map();
function endMeeting(code, reason = 'ended') {
  if (ending.has(code)) return ending.get(code);
  const meeting = getMeeting(code);
  const requested = meeting && meeting.paidEntry && meeting.paidEntry.enabled
    ? (meeting._paidEndRequested ||= { reason, endedAt: Date.now() })
    : { reason, endedAt: Date.now() };
  const promise = finishMeeting(code,requested.reason,requested.endedAt).finally(() => ending.delete(code));
  ending.set(code,promise);
  return promise;
}
async function finishMeeting(code, reason, endedAt) {
  const meeting = getMeeting(code);
  if (!meeting) return;
  const billing = require('../features/wallet/billing');
  const session = await billing.end(meeting,reason,endedAt);
  if (session?.end_reason) reason=session.end_reason;
  if (meeting.paidEntry && meeting.paidEntry.enabled) {
    try { await require('../features/wallet/paid-entry').settle(code, endedAt); }
    catch (e) { console.error('[paid entry] settlement', code, e.message); }
  }
  clearInterval(meeting.content?.slideshowTimer);
  if (meeting.historyId) {
    try {
      await db.endMeetingHistory(meeting.historyId);
    } catch (_) {}
    // An ended meeting must never be restored by another process (or after a redeploy).
    try { await db.q('DELETE FROM meeting_snapshots WHERE history_id=$1', [meeting.historyId]); } catch (_) {}
    try {
      // Phase 1: permanent Artifact for ended meetings
      await db.ensureArtifactForHistory(meeting.historyId, code);
    } catch (e) {
      console.warn('[artifact] create on end', e.message);
    }
  }
  if (meeting.scheduledId) {
    try {
      await db.updateScheduledStatus(meeting.scheduledId, 'ended', {
        endedAt: new Date().toISOString(),
      });
    } catch (_) {}
  }
  if (meeting.eventId) {
    try { await require('../venue/data').markEventEnded(meeting.eventId); } catch (e) { console.warn('[event end]', e.message); }
  }
  try { await require('../features/certificates/service').issueForMeeting(meeting); }
  catch (e) { console.warn('[certs] issue', e.message); }
  if (meeting.venue) {
    try { await require('../venue/data').markVenueClosed(code); } catch (e) { console.warn('[venue close]', e.message); }
  }
  for (const [pid] of meeting.participants) {
    const ws = getClient(pid);
    if (ws) {
      try {
        ws.send(JSON.stringify({ type: 'meeting-ended', reason, historyId: meeting.historyId || null, eventSlug: meeting.eventSlug || null }));
        ws.close();
      } catch (_) {}
      deleteClient(pid);
    }
  }
  deleteMeeting(code);
  if (session) billing.closeMedia(session).catch(e => console.warn('[billing] queued media cleanup', e.message));
  console.log(`[meeting] ended ${code} (${reason})`);
}

/** Live viewer counts for event cards; one cheap UPDATE per live event every 15s. */
function syncViewerCounts() {
  for (const [, meeting] of allMeetings()) {
    if (!meeting.eventId) continue;
    let live = 0;
    for (const [pid, p] of meeting.participants) if (p.status === 'ACTIVE' && getClient(pid)) live++;
    const joined = Math.max(0, meeting.participants.size - (meeting._joinsCounted || 0));
    meeting._joinsCounted = meeting.participants.size;
    if (live === meeting._lastViewers && !joined) continue;
    meeting._lastViewers = live;
    require('../venue/data').updateViewers(meeting.eventId, live, joined).catch(() => {});
  }
}

function cleanupInactiveMeetings() {
  const now = Date.now();
  for (const [code, meeting] of allMeetings()) {
    const last = meeting.lastActivity || meeting.createdAt || 0;
    if (now - last >= config.MEETING_INACTIVITY_MS) {
      Promise.resolve(endMeeting(code, 'inactivity')).catch(() => {});
    }
  }
}

/**
 * Forget participants who left more than LEFT_PARTICIPANT_PRUNE_MINUTES ago so long events with
 * lots of churn don't grow without bound. Hosts and co-hosts are kept (they keep their role when
 * they come back); blocks live in meeting.blocked, and rejoin history lives in meeting_membership.
 */
function pruneLeftParticipants(now = Date.now()) {
  const grace = config.MEMORY.leftPruneMs;
  if (!grace) return 0;
  let n = 0;
  for (const [, meeting] of allMeetings()) {
    for (const [pid, p] of meeting.participants) {
      if (p.status !== 'LEFT' || p.role === 'host' || p.role === 'cohost') continue;
      if (getClient(pid)) continue;
      if (now - (p.leftAt || 0) < grace) continue;
      meeting.participants.delete(pid);
      n++;
    }
  }
  return n;
}

module.exports = {
  pruneLeftParticipants,
  syncViewerCounts,
  endMeeting,
  cleanupInactiveMeetings,
  touchMeeting,
};
