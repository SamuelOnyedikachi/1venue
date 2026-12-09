// Incoming WebSocket messages → room state.
// Core room messages (roster, waiting room, removal, meeting end) are handled here.
// Everything else is handled by feature modules: src/features/<id>/client/ws.js, served as
// /features/<id>/ws.js and loaded through the generated /features/client.js.
import { h, toast, reportClientError } from '../ui.js';
import { getHandler, chime } from './registry.js';
import '/features/client.js';

export { chime };

export function handle(R, m) {
  const roster = () => { if (m.participants) R.setPeople(m.participants); if (m.waiting) R.waiting = m.waiting; if (m.raisedHands) R.hands = m.raisedHands; };
  const feature = getHandler(m.type);
  if (feature) { if (feature(R, m, { roster }) !== false) R.changed(); return; }
  switch (m.type) {
    case 'participants': roster(); if (m.security) R.security = { ...R.security, ...m.security }; if (m.self) { R.me.role = m.self.role; } break;
    case 'participant-joined': { const before = R.peopleMap.size; roster(); if (m.participantId !== R.me.id && R.peopleMap.size > before) { const p = R.p(m.participantId); if (p && R.peopleMap.size < 16) { toast(`${p.name} joined`, { icon: 'userPlus', group: 'people', ms: 2200 }); chime(880, 0.08); } } break; }
    case 'participant-left': case 'participant-removed': roster(); break;
    case 'waiting-request': roster(); if (R.isMod()) { chime(520); const t = toast(`${m.participant.name} is waiting to join`, { icon: 'door', group: 'people', ms: 8000 }); t && t.append && t.append(h('button', { class: 'btn xs primary', onclick: () => R.send('admit-participant', { targetId: m.participant.id }) }, 'Admit')); } break;
    case 'waiting-updated': R.waiting = m.waiting || []; break;
    case 'admission-failed': toast(m.reason || `${m.participantName || 'The participant'} could not be admitted`, { icon: 'wallet', group: 'people', ms: 7000 }); return;
    case 'paid-entry-extension': if (R.paidEntry) { R.paidEntry.runtimeEndMs = Number(m.runtimeEndMs); R.paidEntryWarned = false; R.syncPaidEntry?.(); } break;
    case 'paid-entry-switch': R.showPaidSwitch?.(m); break;
    case 'paid-usage-low-balance': R.showLowBalance?.(m); break;
    case 'kicked': R.kicked?.(m); return;
    case 'credits-low': {
      const mins = Math.max(1, Math.ceil(Number(m.minutesLeft) || 1));
      const host = R.me?.role === 'host';
      toast(host
        ? `Heads up: your credits cover about ${mins} more minute${mins === 1 ? '' : 's'}${m.inFreePeriod ? ' after the free time' : ''}. Add credits now or this meeting will end for everyone.`
        : `This meeting may end in about ${mins} minute${mins === 1 ? '' : 's'} because the host is running low on credits.`, { icon: 'wallet', group: 'billing', ms: 15000 });
      chime(660, 0.1);
      return;
    }
    case 'replaced': R._leaving = true; R.destroy(); R.view.replaceChildren(h('div', { class: 'waiting' }, h('h2', null, 'You joined from another device'), h('p', { class: 'muted' }, 'This account joined the meeting somewhere else, so this tab was disconnected. The meeting is still running.'), h('a', { class: 'btn primary', href: location.pathname + location.search }, 'Rejoin here'))); return;
    case 'permissions-updated': if (R.meP()) R.meP().permissions = m.permissions; R.applyPerms(); break;
    case 'force-stop-share': R.media.setShare(false).catch(() => {}); toast('The host stopped your screen share', { icon: 'screenOff', group: 'media' }); break;
    case 'share-started': case 'share-stopped': roster(); break;
    case 'removed': R.kicked(m); return;
    case 'local-recording': R.onLocalRecording?.(m); return;
    case 'meeting-ended': R.ended(m); return;
    case 'toast': toast(m.message, { icon: 'info' }); return;
    case 'error': if (m.code === 'content-rejected') { R._presentPending = false; reportClientError('present', new Error(m.error || 'Share rejected'), { step: 'start presenting' }, { silent: true }); } toast(m.error || 'Something went wrong', { icon: 'alert' }); return;
    case 'admitted': case 'declined': return; // handled during waiting
    default: return;
  }
  R.changed();
}
