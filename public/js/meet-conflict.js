// Shared "already in a meeting" chooser used by the room prejoin and by
// project start-meeting, so every create/join path offers the same way out.
import { h, sheet, api } from './ui.js';
import { navigate } from './app.js';

export function saveRoomSeat(code, v) {
  if (!code) return;
  let s = {};
  try { s = JSON.parse(localStorage.getItem('venue.rooms') || '{}') || {}; } catch { s = {}; }
  s[code] = { ...s[code], ...v, at: Date.now() };
  try { localStorage.setItem('venue.rooms', JSON.stringify(s)); } catch {}
}

export function offerMeetingConflict({ message, activeMeeting } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const s = sheet({
      title: 'You’re already in a meeting',
      icon: 'video',
      group: 'admin',
      onClose: () => { if (!done) resolve(null); },
    });
    const name = (activeMeeting && (activeMeeting.name || activeMeeting.code)) || 'your current meeting';
    s.body.append(
      h('p', { class: 'muted', style: { marginBottom: '.75rem' } }, message || 'You already have an open meeting.'),
      h('p', { class: 'small', style: { marginBottom: '1rem' } }, `Current: ${name}`),
      h('div', { class: 'col', style: { display: 'flex', flexDirection: 'column', gap: '.5rem' } },
        h('button', { type: 'button', class: 'btn primary', onclick: () => { done = true; s.close(); resolve('rejoin'); } }, 'Rejoin current'),
        h('button', { type: 'button', class: 'btn', onclick: () => { done = true; s.close(); resolve('leave'); } }, 'Leave other & join'),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => s.close() }, 'Cancel'),
      ),
    );
  });
}

export async function resolveMeetingConflict(err, { retry } = {}) {
  const data = (err && (err.data || err.body)) || {};
  const active = data.activeMeeting || (err && err.activeMeeting);
  if (!active && !(err && err.status === 409)) throw err;
  const choice = await offerMeetingConflict({ message: err.message || data.error, activeMeeting: active });
  if (choice === 'rejoin' && active && (active.code || active.historyId)) {
    if (active.code) navigate('/' + String(active.code).replace(/^\//, ''));
    else navigate('/session/' + active.historyId);
    return { action: 'rejoin', active };
  }
  if (choice === 'leave' && retry) {
    if (active && active.code) {
      try { await api(`/api/meeting/${encodeURIComponent(active.code)}/end`, { method: 'POST' }); } catch {}
    } else if (active && active.historyId) {
      try { await api(`/api/sessions/${active.historyId}/end`, { method: 'POST' }); } catch {}
    }
    return retry({ leaveOther: true, active });
  }
  return null;
}
