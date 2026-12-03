// 1:1 and small-group calls from Messages. Short-lived LiveKit rooms; ringing arrives over the user
// socket (live.js). One call at a time per tab. Calls never touch wallet credits.
import { h, api, toast, toastErr, avatar } from '../ui.js';
import { icon } from '../icons.js';
import { loadLiveKit } from '../room/media.js';
import { startRingtone } from './tones.js';
import { startCallAlert, stopCallAlert } from './call-alert.js';

let cur = null;      // { call, room, el, video, muted, camOn, t0, timer, title }
let ringing = null;  // { call, el, stop }
const ib = (ic, label, run, cls = '') => h('button', { class: `icon-btn ${cls}`, type: 'button', 'aria-label': label, 'data-tip': label, onclick: run, html: icon(ic, { size: 20 }) });
const me = () => import('../app.js').then((a) => a.state.user);
export const inCall = () => !!cur;
/** v111: the id of the call this tab is on (the project banner shows "You're in this call"). */
export const currentCallId = () => (cur && cur.call && cur.call.id) || null;
export const isRinging = () => !!ringing;

/** The Document PiP window, if the app-wide pop-out is open. */
function pipWin() {
  try {
    const w = window.documentPictureInPicture && window.documentPictureInPicture.window;
    return w && !w.closed ? w : null;
  } catch { return null; }
}
function pipCallSlot() {
  const w = pipWin();
  return (w && w.document && w.document.querySelector('.app-pip-call')) || null;
}
function callHost() {
  const slot = pipCallSlot();
  if (slot) return slot;
  // While the pop-out is opening, the slot may not exist yet. Don't fall back to
  // the PiP body (that docks the bar as an overlay). Retry after the slot is in.
  if (pipWin()) return null;
  return document.body;
}
/** After moving a bar between documents, resume media so video/audio keep playing. */
function resumeMedia(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('video, audio').forEach((m) => {
    if (m.paused && !m.ended) m.play().catch(() => {});
  });
}
/** Move (do not clone) the call/ring UI into the PiP window when it is open, else back to the page. */
export function placeCallUi(el = (cur && cur.el) || (ringing && ringing.el)) {
  if (!el) return;
  const host = callHost();
  if (!host) return;
  const inPip = host.classList && host.classList.contains('app-pip-call');
  el.classList.toggle('in-pip', inPip);
  if (el.parentNode !== host) {
    host.append(el);
    resumeMedia(el);
  }
}
export function placeAllCallUi() {
  if (cur && cur.el) placeCallUi(cur.el);
  if (ringing && ringing.el) placeCallUi(ringing.el);
}
function watchPip() {
  if (typeof window === 'undefined' || !('documentPictureInPicture' in window) || watchPip.done) return;
  watchPip.done = true;
  window.documentPictureInPicture.addEventListener('enter', (e) => {
    placeAllCallUi();
    const w = e.window;
    if (!w) return;
    const leave = () => { w.removeEventListener('pagehide', leave); placeAllCallUi(); };
    w.addEventListener('pagehide', leave);
  });
}
watchPip();

const ringtone = () => startRingtone();
function dismissRing() { if (!ringing) return; ringing.stop(); ringing.el.remove(); stopCallAlert(ringing.call.id); ringing = null; }

/** Incoming call (from the user socket). */
export function incoming(call) {
  if (cur || (ringing && ringing.call.id === call.id)) return;
  dismissRing();
  const from = call.from || {};
  const el = h('div', { class: 'call-ring', role: 'alertdialog', 'aria-label': `Incoming call from ${call.title || from.name}` },
    avatar(from.name || call.title, from.avatarUrl, 'lg'),
    h('div', { class: 'call-ring-txt' }, h('b', null, call.title || from.name || 'Call'), h('span', null, call.ai || call.reason
      ? (call.reason ? `Notification is calling · ${String(call.reason).slice(0, 140)}` : 'Notification is calling you')
      : `Incoming ${call.kind === 'video' ? 'video' : 'audio'} call${call.group && from.name ? ` · ${from.name}` : ''}`)),
    h('div', { class: 'call-ring-act' },
      h('button', { class: 'call-btn decline', type: 'button', 'aria-label': 'Decline', html: icon('phoneOff', { size: 22 }), onclick: () => decline(call) }),
      h('button', { class: 'call-btn accept', type: 'button', 'aria-label': 'Accept', html: icon(call.kind === 'video' ? 'video' : 'phone', { size: 22 }), onclick: () => accept(call) })));
  placeCallUi(el);
  ringing = { call, el, stop: ringtone() };
  // Being added to a call that is already going: stop ringing after 45 s (counts as "not now").
  if (call.invitedBy) setTimeout(() => { if (ringing && ringing.call.id === call.id) decline(call); }, 45000);
  startCallAlert(call, { onAnswer: () => accept(call), onDecline: () => decline(call) }); // background tab: notification, title, PiP
}
/** Answer straight away (from the notification's Answer button). */
export function answerCall(call) { return accept(call); }

// Answer / Decline / click on the system notification (relayed by the service worker).
if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type !== 'call-action' || !ringing || ringing.call.id !== d.callId) return;
    if (d.action === 'answer') accept(ringing.call);
    else if (d.action === 'decline') decline(ringing.call);
    else stopCallAlert(d.callId); // a plain click focused the tab: the ring sheet takes over
  });
}
async function decline(call) { dismissRing(); await api(`/api/messages/calls/${call.id}/decline`, { method: 'POST' }).catch(() => {}); }
async function accept(call) {
  dismissRing();
  try { const r = await api(`/api/messages/calls/${call.id}/accept`, { method: 'POST' }); await join(r, call.title || r.call?.title || call.from?.name, { ai: r.ai || r.call }); }
  catch (e) { toastErr(e); }
}
/** v111: join a group call that is already going ("Call in progress · Join"), or rejoin after a reload. */
export async function joinCall(call) {
  if (cur && cur.call.id === call.id) return;
  if (cur) return toast('You are already in a call', { icon: 'phone' });
  if (ringing && ringing.call.id === call.id) dismissRing();
  await accept(call);
}

/** Start a call in a conversation. */
export async function startCall(conversationId, kind, title, { ring } = {}) {
  if (cur) return toast('You are already in a call', { icon: 'phone' });
  const r = await api(`/api/messages/conversations/${conversationId}/calls`, { method: 'POST', body: { kind, ...(ring ? { ring } : {}) } });
  await join(r, title, { outgoing: true, ai: r.ai || r.call });
}

async function connect(r, video) {
  const LK = await loadLiveKit();
  if (!cur) throw new Error('Call ended');
  const room = new LK.Room({ adaptiveStream: true, dynacast: true });
  const owner = cur;
  owner.pendingRoom = room; // so hanging up while still connecting also drops the LiveKit connection
  const media = cur.el.querySelector('.call-media');
  room.on(LK.RoomEvent.TrackSubscribed, (track, _pub, p) => {
    if (!cur || cur !== owner) { try { track.detach(); } catch { /* ignore */ } return; }
    const el = track.attach(); el.dataset.p = p.identity;
    if (track.kind === 'video') { el.className = 'call-video'; media.append(el); cur.el.classList.add('has-video'); } else { el.hidden = true; cur.el.append(el); }
  });
  room.on(LK.RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach((x) => x.remove()); if (!media.querySelector('video')) cur?.el.classList.remove('has-video'); });
  room.on(LK.RoomEvent.ParticipantConnected, () => { connected(); paintPeople(); });
  room.on(LK.RoomEvent.ParticipantDisconnected, () => paintPeople());
  room.on(LK.RoomEvent.ActiveSpeakersChanged, (sp) => { if (cur) { cur.speaking = new Set((sp || []).map((p) => p.identity)); paintPeople(); } });
  room.on(LK.RoomEvent.Reconnecting, () => { if (cur) { cur.reconnecting = true; paint(); } });
  room.on(LK.RoomEvent.Reconnected, () => { if (cur) { cur.reconnecting = false; paint(); } });
  room.on(LK.RoomEvent.Disconnected, () => { if (cur && cur.room === room && !cur.switching) teardown('Call ended'); });
  await room.connect(r.url, r.token);
  if (!cur || cur !== owner) { try { room.disconnect(); } catch { /* ignore */ } throw new Error('Call ended'); }
  await room.localParticipant.setMicrophoneEnabled(!cur.muted).catch(() => toast('Microphone is blocked', { icon: 'micOff' }));
  if (!cur || cur !== owner) { try { room.disconnect(); } catch { /* ignore */ } throw new Error('Call ended'); }
  if (video && cur.camOn) {
    await room.localParticipant.setCameraEnabled(true).catch(() => { cur.camOn = false; toast('Camera is blocked', { icon: 'videoOff' }); });
    const t = [...room.localParticipant.videoTrackPublications.values()][0]?.track;
    if (t) { const v = t.attach(); v.className = 'call-video self'; v.muted = true; media.append(v); cur.el.classList.add('has-video'); }
  }
  if (room.remoteParticipants.size) connected();
  setTimeout(paintPeople, 0);
  return room;
}
function setServerPeople(list) {
  if (!cur) return;
  me().then((u) => {
    if (!cur) return;
    cur.server = (list || []).map((p) => ({ ...p, me: u && Number(p.userId) === Number(u.id) }));
    cur.invited = cur.server.filter((p) => p.state === 'invited');
    paintPeople();
  }).catch(() => {});
}
/** Group calls: who is on the call (LiveKit participants), who is speaking, and who is still being rung. */
function paintPeople() {
  if (!cur || !cur.group) return;
  const box = cur.el.querySelector('.call-people');
  if (!box) return;
  const room = cur.room;
  const list = [];
  const live = room && room.localParticipant && room.state === 'connected';
  if (live) {
    list.push({ id: room.localParticipant.identity, name: 'You', me: true });
    for (const p of room.remoteParticipants.values()) list.push({ id: p.identity, name: p.name || 'Guest' });
  } else {
    // Not (yet) connected to the media server: show who the server says is on the call.
    for (const p of cur.server || []) if (p.state === 'joined') list.push({ id: `u:${p.userId}`, name: p.me ? 'You' : p.name, me: !!p.me });
  }
  const here = new Set(list.map((p) => p.id));
  const ringingP = (cur.invited || []).filter((p) => !here.has(`u:${p.userId}`));
  const mod = canModerate();
  const person = (p) => {
    const uid = Number(String(p.id).replace(/^u:/, ''));
    const kids = [avatar(p.name, null, 'sm'), h('small', { class: 'ellipsis' }, p.me ? 'You' : p.name.split(' ')[0])];
    const cls = 'call-person' + (cur.speaking && cur.speaking.has(p.id) ? ' speaking' : '');
    if (!mod || p.me || !uid || uid === ownerOf()) return h('span', { class: cls, 'data-tip': p.me ? 'You' : p.name }, ...kids);
    return h('button', { class: cls + ' is-mod', type: 'button', 'data-tip': `${p.name}: mute or remove`, 'aria-label': `${p.name}: mute or remove`, onclick: (e) => moderateMenu(e.currentTarget, uid, p.name) }, ...kids);
  };
  box.replaceChildren(
    ...list.map(person),
    ...ringingP.map((p) => h('span', { class: 'call-person ringing', 'data-tip': `Ringing ${p.name}` }, avatar(p.name, p.avatarUrl, 'sm'), h('small', { class: 'ellipsis' }, 'Ringing…'))),
  );
  const n = list.length;
  const cnt = cur.el.querySelector('.call-count');
  if (cnt) cnt.textContent = n > 1 ? `${n} in call` : '';
}
/** v114: the project owner and the call starter can mute or remove people (server-enforced). */
function canModerate() {
  return !!(cur && cur.group && cur.meId && Array.isArray(cur.call.moderatorIds) && cur.call.moderatorIds.map(Number).includes(Number(cur.meId)));
}
function ownerOf() {
  // The starter cannot moderate the owner; the owner is the moderator who is not the starter (or the starter when they are the same).
  const ids = (cur && cur.call && cur.call.moderatorIds) || [];
  const starter = cur && cur.call && Number(cur.call.startedBy);
  if (Number(cur.meId) !== starter) return null; // I am the owner: I can moderate anyone
  const other = ids.map(Number).find((x) => x !== starter);
  return other || null;
}
async function moderateMenu(anchor, userId, name) {
  const { menu } = await import('../ui.js');
  menu(anchor, [
    { label: `Mute ${name}`, icon: 'micOff', run: () => moderate('mute', userId, name) },
    { label: `Remove ${name} from the call`, icon: 'userX', group: 'admin', run: () => moderate('remove', userId, name) },
  ]);
}
async function moderate(action, userId, name) {
  if (!cur) return;
  try {
    const r = await api(`/api/messages/calls/${cur.call.id}/moderate`, { method: 'POST', body: { action, userId } });
    const n = (r.targets || []).length;
    toast(action === 'remove' ? `${name} was removed from the call` : action === 'mute-all' ? (n ? `Muted ${n} ${n === 1 ? 'person' : 'people'}` : 'Nobody else to mute') : `${name} is muted`, { icon: action === 'remove' ? 'userX' : 'micOff', ms: 1600 });
  } catch (e) { toastErr(e); }
}
/** Project calls: ring more contributors into this call (1:1 becomes a group call, same room). */
async function addPeople(anchor) {
  if (!cur || !cur.projectId) return;
  try {
    const [{ conversationId }, mem] = await Promise.all([
      api(`/api/projects/${cur.projectId}/chat`),
      api(`/api/projects/${cur.projectId}/members`),
    ]);
    const here = new Set();
    if (cur.room) { here.add(cur.room.localParticipant.identity); for (const p of cur.room.remoteParticipants.values()) here.add(p.identity); }
    for (const p of cur.invited || []) here.add(`u:${p.userId}`);
    const meId = (await me())?.id;
    const people = (mem.members || []).filter((m) => Number(m.userId || m.id) !== Number(meId) && !here.has(`u:${m.userId || m.id}`));
    if (!conversationId) return;
    if (!people.length) return toast('Everyone on the project is already on the call', { icon: 'users' });
    const { menu } = await import('../ui.js');
    menu(anchor, [
      ...people.map((m) => ({ label: m.name || m.displayName || m.username || 'Contributor', icon: 'userPlus', run: () => invitePeople([Number(m.userId || m.id)]) })),
      people.length > 1 ? '-' : null,
      people.length > 1 ? { label: `Ring everyone (${people.length})`, icon: 'users', run: () => invitePeople(people.map((m) => Number(m.userId || m.id))) } : null,
    ].filter(Boolean));
  } catch (e) { toastErr(e); }
}
async function invitePeople(ids) {
  if (!cur) return;
  try {
    const r = await api(`/api/messages/calls/${cur.call.id}/invite`, { method: 'POST', body: { userIds: ids } });
    setServerPeople((r.call && r.call.participants) || []);
    toast(ids.length > 1 ? 'Ringing them now' : 'Ringing now', { icon: 'phone', ms: 1500 });
  } catch (e) { toastErr(e); }
}
function connected() {
  if (!cur || cur.t0) return;
  cur.t0 = Date.now(); paint();
  cur.timer = setInterval(paint, 1000);
}
function paint() {
  if (!cur) return;
  const s = cur.t0 ? Math.floor((Date.now() - cur.t0) / 1000) : 0;
  cur.el.querySelector('.call-state').textContent = cur.reconnecting ? 'Reconnecting…' : cur.t0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : cur.outgoing ? 'Ringing…' : 'Connecting…';
  cur.el.querySelector('[data-k="mute"]').replaceWith(ib(cur.muted ? 'micOff' : 'mic', cur.muted ? 'Unmute' : 'Mute', toggleMute, cur.muted ? 'on' : ''));
  const v = cur.el.querySelector('[data-k="cam"]'); v && v.replaceWith(ib(cur.camOn ? 'video' : 'videoOff', cur.camOn ? 'Turn camera off' : 'Turn camera on', toggleCam, cur.camOn ? '' : 'on'));
  const endSlot = cur.el.querySelector('[data-k="endall"]');
  const muteAll = cur.el.querySelector('[data-k="muteall"]');
  if (muteAll) {
    muteAll.replaceWith(canModerate()
      ? ib('volumeX', 'Mute everyone else', () => moderate('mute-all', null, ''), 'call-mute-all')
      : h('span', { 'data-k': 'muteall' }));
    const b = cur.el.querySelector('.call-mute-all'); if (b) b.dataset.k = 'muteall';
  }
  if (endSlot) {
    const allowed = cur.call && cur.call.canEndUserId != null && Number(cur.call.canEndUserId) === Number(cur.meId);
    endSlot.replaceWith(allowed
      ? h('button', { class: 'call-btn decline sm call-end-all', type: 'button', 'data-k': 'endall', 'aria-label': 'End call for everyone', 'data-tip': 'End call for everyone', html: icon('stop', { size: 18 }), onclick: endForAll })
      : h('span', { 'data-k': 'endall' }));
  }
  if (!cur.group) cur.el.querySelectorAll('.call-ctl .icon-btn').forEach((b, i) => { b.dataset.k = ['mute', 'cam', 'meet', 'hang'][i]; });
  else { const m = cur.el.querySelector('.call-ctl .icon-btn'); if (m) m.dataset.k = 'mute'; }
}
async function join(r, title, { outgoing = false, ai = null } = {}) {
  const video = r.call.kind === 'video';
  const isAi = !!(ai && (ai.ai || ai.greeting || r.call?.ai));
  const group = !isAi && !!(r.call && (r.call.group || r.call.projectId));
  const projectId = (r.call && r.call.projectId) || null;
  const el = h('div', { class: 'call-bar' + (isAi ? ' is-ai' : '') + (group ? ' is-group' : ''), role: 'region', 'aria-label': 'Call' },
    h('div', { class: 'call-media' }),
    h('div', { class: 'call-head' }, h('span', { class: 'call-dot' }), h('b', { class: 'ellipsis' }, title || (isAi ? 'Notification' : 'Call')), h('span', { class: 'call-state' }, ''), group ? h('span', { class: 'call-count' }) : null),
    group ? h('div', { class: 'call-people', 'aria-label': 'People on the call' }) : null,
    isAi ? h('div', { class: 'call-ai' },
      h('span', { class: 'call-level', title: 'Microphone level', 'aria-hidden': 'true' }, h('i')),
      h('span', { class: 'call-ai-state' }, 'Connecting…')) : null,
    h('div', { class: 'call-ctl' },
      h('span', { 'data-k': 'mute' }), isAi || group ? null : h('span', { 'data-k': 'cam' }),
      projectId ? ib('userPlus', 'Add people to this call', (e) => addPeople(e.currentTarget), 'call-add') : null,
      isAi || group ? null : ib('users', 'Make it a meeting (screen share, more people)', toMeeting),
      group ? h('span', { 'data-k': 'muteall' }) : null,
      group ? h('span', { 'data-k': 'endall' }) : null,
      h('button', { class: 'call-btn decline sm', type: 'button', 'aria-label': 'Leave', 'data-tip': 'Leave', html: icon('phoneOff', { size: 20 }), onclick: hangUp })));
  placeCallUi(el);
  cur = { call: r.call, el, title, outgoing, muted: false, camOn: video, t0: 0, timer: null, room: null, ai: isAi ? (r.ai || ai) : null,
    group, projectId, invited: ((r.call && r.call.participants) || []).filter((p) => p.state === 'invited'), speaking: new Set(), server: [], meId: null };
  me().then((u) => { if (cur && cur.call && cur.call.id === r.call.id) { cur.meId = u && u.id; paint(); paintPeople(); } }).catch(() => {});
  setServerPeople((r.call && r.call.participants) || []);
  paint();
  try {
    cur.room = await connect(r, video && !isAi);
    if (isAi) await startAiAgent(r.ai || ai, r.call);
  } catch (e) {
    if (!cur || cur.call.id !== r.call.id) return; // hung up while connecting
    await api(`/api/messages/calls/${r.call.id}/leave`, { method: 'POST' }).catch(() => {}); teardown(); toastErr(e);
  }
}
async function toggleMute() { if (!cur) return; cur.muted = !cur.muted; await cur.room?.localParticipant.setMicrophoneEnabled(!cur.muted).catch(() => {}); paint(); }
async function toggleCam() {
  if (!cur) return;
  if (cur.call.kind !== 'video') {
    try { await api(`/api/messages/calls/${cur.call.id}/video`, { method: 'POST' }); } catch (e) { return toastErr(e); }
    return; // call-upgraded arrives over the socket and reconnects everyone with camera rights
  }
  cur.camOn = !cur.camOn;
  await cur.room?.localParticipant.setCameraEnabled(cur.camOn).catch(() => { cur.camOn = false; });
  if (!cur.camOn) cur.el.querySelectorAll('.call-video.self').forEach((v) => v.remove());
  else { const t = [...cur.room.localParticipant.videoTrackPublications.values()][0]?.track; if (t) { const v = t.attach(); v.className = 'call-video self'; v.muted = true; cur.el.querySelector('.call-media').append(v); cur.el.classList.add('has-video'); } }
  paint();
}
async function reconnectWithVideo(call) {
  if (!cur || cur.call.id !== call.id) return;
  try {
    const r = await api(`/api/messages/calls/${call.id}/token`, { method: 'POST' });
    cur.switching = true; await cur.room?.disconnect(); cur.switching = false;
    cur.call = r.call; cur.el.querySelector('.call-media').replaceChildren();
    cur.room = await connect(r, true); paint();
  } catch (e) { toastErr(e); }
}
async function toMeeting() {
  if (!cur) return;
  const { call, title } = cur;
  sessionStorage.setItem('venue.intent', JSON.stringify({ create: true, name: title ? `Call with ${title}` : 'Meeting', thread: call.conversationId }));
  await hangUp();
  (await import('../app.js')).navigate('/new');
  const pip = (() => { try { return window.documentPictureInPicture && window.documentPictureInPicture.window; } catch { return null; } })();
  const { bringMainToFront } = await import('../bring-main.js');
  bringMainToFront(pip && !pip.closed ? pip.document : null);
}
async function hangUp() {
  if (!cur) return;
  const id = cur.call.id;
  teardown();
  await api(`/api/messages/calls/${id}/leave`, { method: 'POST' }).catch(() => {});
}
async function endForAll() {
  if (!cur) return;
  const id = cur.call.id;
  try {
    await api(`/api/messages/calls/${id}/end`, { method: 'POST' });
    teardown('Call ended');
  } catch (e) { toastErr(e); }
}
function teardown(msg) {
  if (!cur) return;
  const c = cur; cur = null;
  clearInterval(c.timer);
  try { c.stopAi && c.stopAi(); } catch { /* ignore */ }
  try { c.room && c.room.disconnect(); } catch { /* ignore */ }
  try { if (c.pendingRoom && c.pendingRoom !== c.room) c.pendingRoom.disconnect(); } catch { /* ignore */ }
  c.el.remove();
  if (msg) toast(msg, { icon: 'phoneOff' });
}

/** Call events from the user socket. */
export async function onEvent(m) {
  const id = m.callId || m.call?.id;
  if (ringing && ringing.call.id === id && ['call-ended', 'call-declined'].includes(m.type)) dismissRing();
  if (m.type === 'call-accepted' && ringing && ringing.call.id === id && Number(m.userId) === Number((await me())?.id)) dismissRing(); // answered on another device
  if (!cur || cur.call.id !== id) return;
  if (m.type === 'call-removed') { teardown(`${(m.by && m.by.name) || 'A moderator'} removed you from the call`); return; }
  if (m.type === 'call-muted') {
    cur.muted = true;
    await cur.room?.localParticipant.setMicrophoneEnabled(false).catch(() => {});
    paint();
    toast(`${(m.by && m.by.name) || 'A moderator'} muted you. Unmute when you’re ready.`, { icon: 'micOff' });
    return;
  }
  const mods = (m.call && m.call.moderatorIds) || m.moderatorIds;
  if (Array.isArray(mods)) { cur.call.moderatorIds = mods; paint(); paintPeople(); }
  if (m.call && m.call.canEndUserId !== undefined) { cur.call.canEndUserId = m.call.canEndUserId; paint(); }
  else if (m.canEndUserId !== undefined) { cur.call.canEndUserId = m.canEndUserId; paint(); }
  if (cur.group && Array.isArray(m.participants || m.call?.participants)) { setServerPeople(m.participants || m.call.participants); paintPeople(); }
  if (m.type === 'call-accepted') connected();
  else if (m.type === 'call-upgraded') { cur.camOn = true; reconnectWithVideo(m.call); }
  else if (m.type === 'call-ended') teardown(m.reason === 'declined' ? 'Call declined' : m.reason === 'missed' ? 'No answer' : 'Call ended');
}


async function playUrl(url, text) {
  if (!cur) return;
  cur.player && cur.player.pause();
  if (url) {
    const a = new Audio(url);
    cur.player = a;
    try { await a.play(); await new Promise((res) => { a.onended = res; a.onerror = res; }); } catch { /* blocked */ }
    return;
  }
  if (text && window.speechSynthesis) {
    await new Promise((res) => {
      const u = new SpeechSynthesisUtterance(text);
      u.onend = res; u.onerror = res;
      cur.player = { paused: false, pause() { this.paused = true; try { speechSynthesis.cancel(); } catch { /* */ } res(); } };
      speechSynthesis.speak(u);
    });
  }
}

async function startAiAgent(ai, call) {
  if (!cur) return;
  connected();
  const settings = ai && (ai.silenceMs || ai.silenceQuestionMs) ? ai : await api('/api/messages/ai-calls/settings').catch(() => ({ silenceMs: 1500, silenceQuestionMs: 800 }));
  let silenceMs = Math.min(4000, Math.max(800, Number(settings.silenceMs) || 1500));
  const extraQ = Math.max(0, Number(settings.silenceQuestionMs) || 0);
  const callId = call.id;
  const aiId = (ai && ai.aiCallId) || callId;
  const setAi = (state, err, { toastError = false } = {}) => {
    if (!cur || cur.call.id !== callId) return;
    cur.aiState = state;
    const label = err || ({ listening: 'Listening', thinking: 'Thinking…', speaking: 'Speaking' }[state] || '');
    const el = cur.el.querySelector('.call-ai-state');
    if (el) el.textContent = label;
    cur.el.dataset.aiState = state;
    if (err && toastError) toast(err, { icon: 'mic' });
  };
  const setLevel = (lvl) => {
    if (!cur) return;
    const bar = cur.el.querySelector('.call-level i');
    if (bar) bar.style.transform = `scaleX(${Math.min(1, Math.max(0.04, lvl * 8))})`;
  };
  setAi('speaking');
  if (ai && (ai.audioUrl || ai.greeting)) {
    const asked = /\?\s*$/.test(ai.greeting || '');
    if (asked) silenceMs = Math.min(4000, silenceMs + extraQ);
    await playUrl(ai.audioUrl, ai.greeting);
  }
  let stream, ctx, rec, speaking = false, lastVoice = 0, voiceSince = 0, chunks = [], sending = false, stopped = false, ignoreUntil = 0, reuseLk = false;
  try {
    const lkTrack = [...(cur.room?.localParticipant?.audioTrackPublications?.values?.() || [])][0]?.track?.mediaStreamTrack;
    if (lkTrack && lkTrack.readyState === 'live') { stream = new MediaStream([lkTrack]); reuseLk = true; }
    else stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
  } catch (e) {
    setAi('listening', 'Microphone is needed so Notification can hear you. You can also type in the chat.', { toastError: true });
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  ctx = new AC();
  try { await ctx.resume(); } catch { /* */ }
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  src.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');
  const startRec = () => {
    chunks = [];
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.start(200);
    } catch (e) { console.warn('ai-call recorder', e); }
  };
  startRec();
  const rms = () => {
    analyser.getByteTimeDomainData(data);
    let s = 0;
    for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; s += v * v; }
    return Math.sqrt(s / data.length);
  };
  const playing = () => {
    if (!cur || !cur.player) return false;
    if (typeof cur.player.paused === 'boolean') return cur.player.paused === false;
    return true;
  };
  const flush = async () => {
    if (sending || stopped || !cur || cur.call.id !== callId) return;
    sending = true;
    setAi('thinking');
    try {
      const recRef = rec;
      if (recRef && recRef.state === 'recording') recRef.stop();
      const blob = await new Promise((res) => {
        const t = setTimeout(() => res(new Blob(chunks, { type: recRef && recRef.mimeType || mime || 'audio/webm' })), 800);
        if (recRef) recRef.onstop = () => { clearTimeout(t); res(new Blob(chunks, { type: recRef.mimeType || mime || 'audio/webm' })); };
      });
      startRec();
      if (blob.size < 400) { setAi('listening'); return; }
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const b64 = btoa(bin);
      const filler = setTimeout(() => {
        setAi('thinking', 'One moment…');
        try {
          if (window.speechSynthesis) {
            const u = new SpeechSynthesisUtterance('One moment');
            u.rate = 1.05;
            speechSynthesis.cancel();
            speechSynthesis.speak(u);
            ignoreUntil = Date.now() + 1600;
          }
        } catch { /* */ }
      }, 2800);
      let r;
      try {
        r = await api(`/api/messages/ai-calls/${aiId}/turn`, { method: 'POST', body: { audio: b64, mime: blob.type || mime || 'audio/webm' }, timeoutMs: 25000 });
      } finally {
        clearTimeout(filler);
        try { speechSynthesis.cancel(); } catch { /* */ }
      }
      if (!cur || cur.call.id !== callId) return;
      if (r && r.silenceMs) silenceMs = Math.min(4000, Math.max(800, Number(r.silenceMs) || silenceMs));
      if (!r || r.wait) { setAi('listening', r && r.wait ? 'Didn’t catch that, try again' : null); return; }
      if (r.audioUrl || r.text) {
        setAi('speaking');
        ignoreUntil = Date.now() + 400;
        await playUrl(r.audioUrl, r.text);
        ignoreUntil = Date.now() + 350;
      }
      setAi('listening');
    } catch (e) {
      console.warn('ai-call turn', e);
      setAi('listening', e.message || 'Could not send what you said', { toastError: true });
    } finally { sending = false; speaking = false; }
  };
  setAi('listening');
  const tick = () => {
    if (stopped || !cur || cur.call.id !== callId) return;
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    const lvl = rms();
    setLevel(lvl);
    const now = Date.now();
    const ttsOn = playing();
    const thresh = ttsOn ? 0.12 : 0.02;
    const voice = !cur.muted && lvl > thresh && now >= ignoreUntil;
    if (ttsOn && !voice) { lastVoice = 0; voiceSince = 0; speaking = false; }
    else if (voice) {
      if (!voiceSince) voiceSince = now;
      lastVoice = now;
      if (now - voiceSince >= 80) {
        if (cur.player) { try { cur.player.pause(); } catch { /* */ } cur.player = null; }
        speaking = true;
        if (cur.aiState !== 'thinking') setAi('listening');
      }
    } else {
      voiceSince = 0;
      if (speaking && now - lastVoice >= silenceMs) {
        speaking = false;
        flush();
      }
    }
    cur.aiTick = requestAnimationFrame(tick);
  };
  cur.aiTick = requestAnimationFrame(tick);
  cur.stopAi = () => {
    stopped = true;
    if (cur.aiTick) cancelAnimationFrame(cur.aiTick);
    try { rec && rec.state !== 'inactive' && rec.stop(); } catch { /* */ }
    try { if (!reuseLk && stream) stream.getTracks().forEach((tr) => tr.stop()); } catch { /* */ }
    try { ctx && ctx.close(); } catch { /* */ }
    try { cur.player && cur.player.pause(); } catch { /* */ }
  };
}

