// The live room: pre-join → join/create → waiting → room. The footer command bar doubles as the dock.
import { creditBadge, refreshCredits } from '../credits.js';
import { h, esc, api, toast, toastErr, sheet, menu, confirmDlg, promptDlg, copy, isMobile, avatar } from '../ui.js';
import { icon, LOGO } from '../icons.js';
import { state, navigate, requireLogin, toggleTheme, extraPref, setExtraPref } from '../app.js';
import { registerCommands, unregisterCommands, setBarContext, refreshBar, focusBar } from '../commands.js';
import { QUICK, emojiName, emojiPopover, pushRecent, searchEmoji } from '../emoji.js';
import { searchSounds } from './sounds.js';
import { Media, listDevices, devicePrefs, AUDIO_CONSTRAINTS, saveDevicePref } from './media.js';
import { pickWorking, tryNext, optionLabel, playTestSound, startWatchdog, saveWorkingPair, bindDevicePicker, deviceChoice } from './devices.js';
import { createPanel } from './panels.js';
import { buildTools } from './tools.js';
import { createStage } from './stage.js';
import { Captioner } from './captions.js';
import { LocalRecorder } from './recorder.js';
import { handle, chime } from './wsHandlers.js';
import { maybeShowBanner } from '../pwa.js';
import { setRoomBridge, roomMicChanged } from '../voice.js';
import { fmtCode, wantsCreate } from './intent.js';
import { resolveMeetingConflict } from '../meet-conflict.js';
import { surahCommands, loadSurahs, looksLikeQuran } from '../quran-cmd.js';
import { pageApi, bindMediaSession, release as releaseSession, syncChrome, startAutoPip, trackLiveMeeting } from './session.js';
import { openGiftSheet } from '../gift.js';

export const isRoom = true;
const roomsStore = () => { try { return JSON.parse(localStorage.getItem('venue.rooms')) || {}; } catch { return {}; } };
const saveRoom = (code, v) => { const s = roomsStore(); s[code] = { ...v, at: Date.now() }; for (const k of Object.keys(s)) if (Date.now() - s[k].at > 864e5 * 2) delete s[k]; localStorage.setItem('venue.rooms', JSON.stringify(s)); };
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const deviceKind = () => (/iPhone|Android.+Mobile/.test(navigator.userAgent) ? 'mobile' : /iPad|Android/.test(navigator.userAgent) ? 'tablet' : 'desktop');
const ibtn = (ic, tip, run, { group = '', cls = '', kbd = '' } = {}) => h('button', { class: `icon-btn ${cls}`, 'data-group': group, 'data-tip': tip, 'data-kbd': kbd || null, 'aria-label': tip, type: 'button', onclick: run, html: icon(ic, { size: 18 }) });

export async function mount(view, params) {
  const room = new Room(view, params);
  await room.start();
  return pageApi(room);
}

class Room {
  constructor(view, params) {
    this.view = view; this.params = params;
    this.code = params.code ? fmtCode(params.code) : null;
    this.config = state.config || {};
    this.intent = lsGetSession('venue.intent');
    this.alive = true;
  }
  /* ------------------------------------------------------------------ pre-join */
  async start() {
    document.title = (this.code ? fmtCode(this.code) : 'New room') + ' · 1venue';
    setBarContext({ placeholders: ['Search meeting controls…'], pinned: () => [] });
    if (!this.code && !(this.intent && this.intent.create)) this.intent = { create: true, name: 'Instant meeting' };
    const intent = this.intent;
    const creating = wantsCreate(intent, this.code, this.params);
    if (this.code && intent && intent.create && !creating) {
      try { sessionStorage.removeItem('venue.intent'); } catch {}
      this.intent = null;
    }
    // quick rejoin if we already joined this room (e.g. refresh)
    const saved = this.code && roomsStore()[this.code];
    if (!creating && saved && saved.wsCredential && Date.now() - saved.at < 6 * 3600e3 && this.params.fresh == null) {
      this.joinRes = null; this.prefill = saved;
    }
    let ev = null;
    if (this.code && !creating) { ev = await api(`/api/events/${this.code}?optional=1`).catch(() => null); }
    this.event = ev;
    this.meetingInfo = this.code && !creating ? await api(`/api/meeting/${this.code}`).catch(() => null) : null;
    if (this.code && !creating && !ev) {
      const vr = await api(`/api/venues/by-code/${this.code}`).catch(() => null);
      if (vr && vr.venue && vr.venue.isOwner) { this.venueOwnerSlug = vr.venue.slug; this.venueName = vr.venue.name; }
    }
    this.prejoin({ creating, ev });
  }
  prejoin({ creating, ev }) {
    const prefs = lsGet('venue.prejoin', { mic: true, cam: false, spk: true });
    const stageEvent = (ev && ev.category && ev.category !== 'meeting') || (this.intent && this.intent.stage);
    const audience = stageEvent && !creating && !(ev && ev.isHost);
    let mic = audience ? false : prefs.mic !== false, cam = audience ? false : !!prefs.cam, spk = prefs.spk !== false, reports = { audioinput: [], videoinput: [] };
    let devKind = 'audioinput';
    let probeDone = !!audience, checking = !audience, skipMissing = false, picked = {};
    const video = h('video', { autoplay: true, playsinline: true, muted: true, class: 'pj-video mirror' });
    const name = h('input', { class: 'au-pill pj-field', placeholder: 'Display name', maxlength: 40, value: state.user?.displayName || state.user?.name || this.prefill?.name || lsGet('venue.name', ''), autocomplete: 'name', 'aria-label': 'Display name' });
    const meter = h('div', { class: 'pj-meter' }, h('i'));
    const status = h('div', { class: 'pj-status tiny muted' });
    const devSel = h('select', { class: 'au-pill pj-field pj-dev-sel', 'aria-label': 'Device' });
    const warnMsg = h('div', { class: 'pj-warn-msg' });
    const warnAgain = h('button', { class: 'btn sm', type: 'button' }, 'Try again');
    const warnGo = h('button', { class: 'btn sm primary', type: 'button' }, 'Continue without mic/camera');
    const warn = h('div', { class: 'pj-warn', hidden: true }, warnMsg, h('div', { class: 'row wrap gap-s' }, warnAgain, warnGo));
    let ac, raf, lists = {}, previewRequest = 0, setupClosed = false;
    const setupTracks = new Map();
    const resetPreview = () => {
      previewRequest++;
      cancelAnimationFrame(raf);
      ac?.close().catch(() => {});
      ac = null;
      video.srcObject = null;
    };
    const setupTrack = (kind) => {
      const t = setupTracks.get(kind);
      const selected = devicePrefs()[kind === 'audio' ? 'audioinput' : 'videoinput'];
      const actual = t?.getSettings?.().deviceId;
      if (t?.readyState === 'live' && (!selected || selected === 'default' || !actual || actual === selected)) return t;
      return null;
    };
    const fillSel = (sel, kind, items, pickedId) => {
      const cur = pickedId || (kind === 'audiooutput' ? lsGet('venue.speaker', '') : devicePrefs()[kind]);
      const reps = reports[kind] || [];
      sel.replaceChildren(...(items || []).map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === cur }, optionLabel(d, reps.find((r) => r.deviceId === d.deviceId)) || d.label || `${kind} ${i + 1}`)));
    };
    const showDev = () => {
      fillSel(devSel, devKind, lists[devKind] || []);
      const labels = { audioinput: 'Microphone', videoinput: 'Camera', audiooutput: 'Speaker' };
      devSel.setAttribute('aria-label', labels[devKind] || 'Device');
      tryB.dataset.tip = 'Try next ' + (labels[devKind] || 'device').toLowerCase();
      devPicker && devPicker.refresh();
    };
    const refreshSels = async () => { lists = await listDevices().catch(() => ({})); showDev(); };
    const hasWorking = (kind) => !!picked[kind];
    const missingList = () => {
      const out = [];
      if (mic && !hasWorking('audioinput')) out.push('mic');
      if (cam && !hasWorking('videoinput')) out.push('camera');
      return out;
    };
    const joinLabel = creating ? 'Start now' : ev && ev.isHost && !ev.live ? 'Go live' : audience ? 'Join the audience' : 'Join now';
    const paintJoin = () => {
      const miss = missingList();
      const blocked = !audience && (!probeDone || checking || (miss.length && !skipMissing));
      joinB.classList.toggle('loading', checking && !audience);
      joinB.innerHTML = icon(creating ? 'zap' : 'login', { size: 18 }) + `<span>${checking && !audience ? 'Checking devices…' : joinLabel}</span>`;
      joinB.disabled = blocked;
      if (!miss.length || skipMissing || checking || audience) { warn.hidden = true; return; }
      warn.hidden = false;
      const lines = [];
      if (miss.includes('mic')) lines.push('Couldn’t open your microphone. Check browser permissions or choose another input.');
      if (miss.includes('camera')) lines.push('No working camera found.');
      warnMsg.replaceChildren(...lines.map((t) => h('p', null, t)));
      warnGo.textContent = miss.includes('mic') && miss.includes('camera') ? 'Continue without mic/camera' : miss.includes('mic') ? 'Continue without mic' : 'Continue without camera';
    };
    const preview = async () => {
      if (setupClosed) return;
      resetPreview();
      const request = previewRequest;
      pv.classList.remove('has-video');
      for (const t of setupTracks.values()) t.enabled = false;
      if (!mic && !cam) return;
      let captured, captureError;
      try {
        const d = devicePrefs();
        const audio = mic && !setupTrack('audio') ? { ...AUDIO_CONSTRAINTS, deviceId: d.audioinput === 'default' ? undefined : d.audioinput } : false;
        const videoOptions = cam && !setupTrack('video') ? { width: { ideal: 1280 }, height: { ideal: 720 }, deviceId: d.videoinput } : false;
        if (audio || videoOptions) {
          try {
            captured = await navigator.mediaDevices.getUserMedia({ audio, video: videoOptions });
          } catch (error) {
            if (!audio || !videoOptions || request !== previewRequest || error.name === 'NotAllowedError') throw error;
            captured = await navigator.mediaDevices.getUserMedia({ audio, video: false });
          }
        }
      } catch (error) { captureError = error; }
      if (request !== previewRequest) {
        captured?.getTracks().forEach((track) => track.stop());
        return;
      }
      for (const track of captured?.getTracks() || []) {
        setupTracks.get(track.kind)?.stop();
        setupTracks.set(track.kind, track);
      }
      const micTrack = mic && setupTrack('audio');
      const camTrack = cam && setupTrack('video');
      const previewTracks = [micTrack, camTrack].filter(Boolean);
      for (const t of previewTracks) t.enabled = true;
      const stream = previewTracks.length ? new MediaStream(previewTracks) : null;
      video.srcObject = stream;
      pv.classList.toggle('has-video', !!camTrack);
      if (cam) picked.videoinput = camTrack ? (camTrack.getSettings?.().deviceId || devicePrefs().videoinput || 'default') : null;
      if (mic) picked.audioinput = micTrack ? (micTrack.getSettings?.().deviceId || devicePrefs().audioinput || 'default') : null;
      paintJoin();
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!micTrack || !AudioCtx) return captureError;
      try {
        ac = new AudioCtx();
        // Safari and Chromium can defer this until the user interacts with the page.
        ac.resume().catch(() => {});
        const an = ac.createAnalyser();
        an.fftSize = 256;
        ac.createMediaStreamSource(stream).connect(an);
        const samples = new Uint8Array(an.fftSize);
        const loop = () => {
          an.getByteTimeDomainData(samples);
          let peak = 0;
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128));
          meter.firstChild.style.width = Math.min(100, peak * 1.6) + '%';
          raf = requestAnimationFrame(loop);
        };
        loop();
      } catch { /* Capturing audio does not depend on the optional level meter. */ }
      return captureError;
    };
    devSel.onchange = async (e) => {
      const id = e.target.value;
      if (devKind === 'audiooutput') { lsSet('venue.speaker', id); saveDevicePref('audiooutput', id); return spk ? playTestSound(id) : undefined; }
      saveDevicePref(devKind, id);
      if (devKind === 'audioinput') picked.audioinput = id;
      if (devKind === 'videoinput') picked.videoinput = id;
      skipMissing = false;
      paintJoin();
      await preview();
    };
    const tryKind = async (kind = devKind) => {
      status.textContent = 'Trying the next device…';
      tryB.classList.add('busy');
      const cur = kind === 'audiooutput' ? (devSel.value || lsGet('venue.speaker', '')) : (devSel.value || devicePrefs()[kind]);
      const next = await tryNext(kind, cur);
      if (setupClosed) return;
      status.textContent = '';
      tryB.classList.remove('busy');
      if (!next) return toast('No other working ' + (kind === 'audioinput' ? 'microphone' : kind === 'videoinput' ? 'camera' : 'speaker') + ' found', { icon: 'alert' });
      if (kind === 'audiooutput') { lsSet('venue.speaker', next.deviceId); showDev(); return spk ? playTestSound(next.deviceId) : undefined; }
      picked[kind] = next.deviceId;
      skipMissing = false;
      showDev();
      paintJoin();
      await preview();
    };
    const selectKind = (kind) => {
      devKind = kind;
      paint(); showDev();
    };
    const toggleMedia = (kind) => {
      if (audience && kind !== 'audiooutput') return toast('You’ll join as audience - request to speak once inside', { icon: 'stage' });
      if (kind === 'audioinput') { mic = !mic; if (mic) skipMissing = false; }
      else if (kind === 'videoinput') { cam = !cam; if (cam) skipMissing = false; }
      else { spk = !spk; }
      paint(); paintJoin();
      if (kind !== 'audiooutput') preview();
    };
    const runProbe = async () => {
      if (audience) { probeDone = true; checking = false; paintJoin(); return; }
      checking = true; probeDone = false; skipMissing = false;
      tryB.classList.add('busy');
      paintJoin();
      status.textContent = 'Finding a working mic and camera…';
      try {
        const error = await preview();
        const wantAudio = mic && !setupTrack('audio');
        const wantVideo = cam && !setupTrack('video');
        if (!setupClosed && (wantAudio || wantVideo) && !['NotAllowedError', 'SecurityError'].includes(error?.name)) {
          const r = await pickWorking({ wantAudio, wantVideo });
          reports = r.reports || reports;
          await preview();
        }
      } catch { /* keep last-known prefs */ }
      if (setupClosed) return;
      status.textContent = '';
      tryB.classList.remove('busy');
      await refreshSels();
      checking = false; probeDone = true;
      paintJoin();
    };
    const micB = h('button', { class: 'pj-circ', type: 'button', 'data-group': 'media', 'aria-label': 'Choose microphone', onclick: () => selectKind('audioinput') });
    const camB = h('button', { class: 'pj-circ', type: 'button', 'data-group': 'media', 'aria-label': 'Choose camera', onclick: () => selectKind('videoinput') });
    const outB = h('button', { class: 'pj-circ', type: 'button', 'data-group': 'media', 'aria-label': 'Choose speakers', 'data-tip': 'Choose speakers', onclick: () => selectKind('audiooutput') });
    const muteB = h('button', { class: 'pj-btn', type: 'button', 'data-group': 'media', onclick: () => toggleMedia('audioinput') });
    const camTB = h('button', { class: 'pj-btn', type: 'button', 'data-group': 'media', onclick: () => toggleMedia('videoinput') });
    const spkB = h('button', { class: 'pj-btn', type: 'button', 'data-group': 'media', onclick: () => toggleMedia('audiooutput') });
    const tryB = h('button', { class: 'pj-circ pj-try', type: 'button', 'data-tip': 'Try next', 'aria-label': 'Try next device', onclick: () => tryKind(), html: icon('refresh', { size: 18 }) });
    const devRow = h('div', { class: 'pj-dev-row' }, devSel);
    const devPicker = bindDevicePicker(devSel, {
      getItems: () => (lists[devKind] || []).map((d) => ({ ...deviceChoice(d, (reports[devKind] || []).find((r) => r.deviceId === d.deviceId)), selected: d.deviceId === devSel.value })),
      onPick: (id) => { devSel.value = id; devSel.dispatchEvent(new Event('change')); },
    });
    const paint = () => {
      micB.innerHTML = icon('mic'); micB.classList.toggle('on', devKind === 'audioinput'); micB.dataset.tip = 'Choose microphone';
      camB.innerHTML = icon('video'); camB.classList.toggle('on', devKind === 'videoinput'); camB.dataset.tip = 'Choose camera';
      outB.innerHTML = icon('headphones'); outB.classList.toggle('on', devKind === 'audiooutput'); outB.dataset.tip = 'Choose speakers';
      muteB.innerHTML = icon(mic ? 'mic' : 'micOff'); muteB.classList.toggle('off', !mic); muteB.dataset.tip = mic ? 'Mute mic' : 'Unmute mic'; muteB.setAttribute('aria-label', muteB.dataset.tip);
      camTB.innerHTML = icon(cam ? 'video' : 'videoOff'); camTB.classList.toggle('off', !cam); camTB.dataset.tip = cam ? 'Turn camera off' : 'Turn camera on'; camTB.setAttribute('aria-label', camTB.dataset.tip);
      spkB.innerHTML = icon(spk ? 'volume' : 'volumeOff'); spkB.classList.toggle('off', !spk); spkB.dataset.tip = spk ? 'Mute speaker' : 'Unmute speaker'; spkB.setAttribute('aria-label', spkB.dataset.tip);
      meter.hidden = !mic;
    };
    const pv = h('div', { class: 'pj-preview' }, status,
      h('div', { class: 'pj-av' }, avatar(name.value || 'You', state.user?.avatarUrl, 'xl')),
      video,
      h('div', { class: 'pj-controls' }, meter, h('div', { class: 'pj-ctl' }, muteB, camTB, spkB)));
    name.addEventListener('input', () => pv.querySelector('.pj-av').replaceChildren(avatar(name.value || 'You', state.user?.avatarUrl, 'xl')));
    const rawCode = fmtCode(this.code || this.intent?.code || ev?.code || '');
    const codeTxt = rawCode.length === 6 ? rawCode.slice(0, 3) + '-' + rawCode.slice(3) : rawCode;
    const infoName = String((this.meetingInfo && this.meetingInfo.name) || '').trim();
    const namedTitle = infoName && fmtCode(infoName) !== rawCode ? infoName : '';
    const title = creating ? (this.intent.name || 'New room') : ev ? ev.title : (namedTitle || this.roomName || (rawCode ? rawCode : 'Meeting'));
    const joinB = h('button', { class: 'btn primary lg block pulse-btn pj-join', type: 'submit', disabled: !audience, html: icon(creating ? 'zap' : 'login', { size: 18 }) + `<span>${audience ? joinLabel : 'Checking devices…'}</span>` });
    warnAgain.onclick = () => { skipMissing = false; runProbe(); };
    warnGo.onclick = () => {
      const miss = missingList();
      if (miss.includes('mic')) mic = false;
      if (miss.includes('camera')) cam = false;
      skipMissing = true;
      paint(); paintJoin(); preview();
    };
    const form = h('form', { class: 'pj-form', onsubmit: async (e) => {
      e.preventDefault();
      const n = name.value.trim(); if (n.length < 1) { name.focus(); return toast('Enter your name', { icon: 'user' }); }
      if (!audience && !probeDone) return toast('Still checking devices…', { icon: 'headphones' });
      if ((mic && !setupTrack('audio')) || (cam && !setupTrack('video'))) {
        if (mic && !setupTrack('audio')) picked.audioinput = null;
        if (cam && !setupTrack('video')) picked.videoinput = null;
        paintJoin();
        return;
      }
      if (!audience && missingList().length && !skipMissing) { paintJoin(); return; }
      lsSet('venue.name', n); if (!audience) lsSet('venue.prejoin', { mic, cam, spk });
      saveWorkingPair({ ...devicePrefs(), audiooutput: devKind === 'audiooutput' ? devSel.value : (lsGet('venue.speaker', '') || undefined) });
      joinB.disabled = true; joinB.classList.add('loading');
      try { await this.join({ name: n, spk, creating }); }
      catch (err) { if (err.status === 401) requireLogin(); toastErr(err); }
      finally { if (this.alive && !this.inRoom && !this.waitingMode) paintJoin(); }
    } },
      h('div', { class: 'eyebrow' }, 'Joining'),
      h('h1', { class: 'pj-title' }, title),
      codeTxt ? h('div', { class: 'pj-code' }, codeTxt) : null,
      h('label', { class: 'pj-name' }, h('span', { class: 'sr-only' }, 'Display name'), name),
      h('div', { class: 'pj-icons' }, micB, camB, outB, tryB),
      devRow,
      warn,
      ev && ev.host ? h('div', { class: 'row gap-s muted small' }, avatar(ev.host.name, ev.host.avatarUrl, 'xs'), `Hosted by ${ev.host.name}`) : null,
      !state.user ? h('p', { class: 'tiny muted' }, 'Joining as a guest. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); requireLogin('Sign in to keep your history'); } }, 'Sign in'), ' to save transcripts and history.') : null,
      (creating && this.intent?.meetingAccessMode === 'paid_entry') || (this.meetingInfo?.paidEntry?.enabled) || (ev?.meetingAccessMode === 'paid_entry')
        ? h('p', { class: 'small muted' }, (this.meetingInfo?.paidEntry?.model === 'usage' || (creating && this.intent?.meetingAccessMode === 'paid_entry' && !this.intent?.meetingEntryPriceCredits))
          ? 'Paid Entry: everyone, including the host, is billed per minute from their own credits while they are connected. Sign in with credits to join.'
          : `Paid entry: ${this.intent?.meetingEntryPriceCredits || this.meetingInfo?.paidEntry?.entryCredits || ev?.meetingEntryPriceCredits} credits for ${this.intent?.meetingDurationMin || this.meetingInfo?.paidEntry?.durationMin || ev?.meetingDurationMin} minutes. Sign in; credits are charged when the host accepts you. Your payment covers rejoining this meeting.`)
        : null,
      joinB,
      h('div', { class: 'row gap-s tiny muted center' }, h('span', { html: icon('lock', { size: 12 }) }), 'Recordings stay on your device. Captions are processed privately.'));
    this.view.replaceChildren(h('div', { class: 'prejoin' }, h('div', { class: 'pj-art', 'aria-hidden': 'true' }), pv, form));
    this.cleanupPrejoin = ({ keepInputs = false } = {}) => {
      this.cleanupPrejoin = null;
      setupClosed = true;
      this.prejoinInputs = keepInputs ? [setupTrack('audio'), setupTrack('video')].filter(Boolean) : [];
      for (const track of setupTracks.values()) {
        if (!this.prejoinInputs.includes(track)) track.stop();
      }
      setupTracks.clear();
      devPicker.destroy();
      resetPreview();
    };
    paint();
    paintJoin();
    runProbe();
  }
  /* ------------------------------------------------------------------ join */
  async join({ name, spk = true, creating, leaveOther } = {}) {
    const saved = this.code ? roomsStore()[this.code] : null;
    const pid = saved?.participantId || undefined;
    let r;
    if (creating) {
      const it = this.intent;
      try {
        r = await api('/api/create', { method: 'POST', body: { name: it.name || 'Meeting', participantName: name, eventId: it.eventId, venue: it.venue || undefined, code: it.venue ? (it.code || this.code || undefined) : undefined, stage: !!it.stage, speakerSeats: it.speakerSeats, waitingRoom: !!it.waitingRoom, meetingAccessMode: it.meetingAccessMode, meetingDurationMin: it.meetingDurationMin, meetingEntryPriceCredits: it.meetingEntryPriceCredits, device: deviceKind(), projectId: it.projectId, leaveOther: !!leaveOther || !!it.leaveOther } });
      } catch (e) {
        if (e.status === 401) { requireLogin(); return; }
        if (e.status === 409 && e.data?.activeMeeting) {
          const out = await resolveMeetingConflict(e, { retry: () => this.join({ name, spk, creating: true, leaveOther: true }) });
          return out;
        }
        if (e.status === 409 && (e.data?.code || it.code)) { this.code = e.data?.code || it.code; sessionStorage.removeItem('venue.intent'); return this.join({ name, spk, creating: false }); }
        throw e;
      }
      sessionStorage.removeItem('venue.intent');
      this.code = r.code; this.inviteKey = r.inviteToken;
      // Started from a Messages thread: post the meeting card there (host only; best effort).
      if (it.thread) api(`/api/messages/conversations/${Number(it.thread)}/cards`, { method: 'POST', body: { type: 'meeting', code: r.code, key: r.inviteToken || '' } }).catch(() => {});
      history.replaceState({}, '', '/' + fmtCode(r.code));
    } else {
      try {
        r = await api('/api/join', { method: 'POST', body: { code: this.code, participantName: name, key: this.params.key, participantId: pid, wsCredential: saved?.wsCredential, device: deviceKind(), leaveOther: !!leaveOther } });
      } catch (e) {
        if (e.status === 401 && e.data?.signInRequired) { requireLogin(); return; }
        if (e.status === 409 && e.data?.activeMeeting) {
          const out = await resolveMeetingConflict(e, { retry: () => this.join({ name, spk, creating: false, leaveOther: true }) });
          return out;
        }
        if (e.status === 404 && this.event && this.event.isHost) {
          if (await confirmDlg('This event isn’t live yet. Start it now?', { ok: 'Go live' })) { this.intent = { create: true, eventId: this.event.id, name: this.event.title, stage: this.event.category !== 'meeting', speakerSeats: this.event.speakerSeats, code: this.event.code, meetingAccessMode: this.event.meetingAccessMode, meetingDurationMin: this.event.meetingDurationMin, meetingEntryPriceCredits: this.event.meetingEntryPriceCredits }; return this.join({ name, spk, creating: true }); }
        }
        if (e.status === 404 && this.venueOwnerSlug) { this.intent = { create: true, venue: this.venueOwnerSlug, code: this.code, waitingRoom: true, name: this.venueName || 'Meeting' }; return this.join({ name, spk, creating: true }); }
        if (e.status === 404 && this.event) throw new Error('This event hasn’t started yet - we’ll be here when it goes live.');
        if (e.status === 403 && e.data && e.data.ticketRequired && e.data.eventSlug) { toast('You need a ticket for this event', { icon: 'ticket' }); location.assign('/e/' + e.data.eventSlug); return; }
        throw e;
      }
      if (this.params.key) this.inviteKey = this.params.key;
    }
    if (!this.alive) return;
    this.joinRes = r;
    this.billingFreeUntil = Number(r.freeUntilMs || 0) || null;
    this.paidEntry = r.paidEntry || this.paidEntry || null;
    this.me = { id: r.participantId, name, role: r.role || 'participant' };
    this.wsCredential = r.wsCredential;
    saveRoom(this.code, { participantId: r.participantId, wsCredential: r.wsCredential, name });
    this.want = { spk };
    if (r.status === 'WAITING') return this.waitingScreen(r);
    this.enter(r);
  }
  waitingScreen(r) {
    this.cleanupPrejoin?.({ keepInputs: true });
    this.view.replaceChildren(h('div', { class: 'waiting' }, h('div', { class: 'wait-orb', html: LOGO(64) }), h('h2', null, r.venue ? `You’re at ${r.venue.name}` : 'Waiting for the host to let you in'), h('p', { class: 'muted' }, r.venue ? `The host will let you in to ${r.name || 'the meeting'} shortly - this venue always uses a waiting room.` : r.paidEntry?.enabled ? (r.paidEntry.model === 'usage' ? 'The host must accept you. You will be billed per minute from your credits once you are in.' : `The host must accept you. ${r.paidEntry.paid ? 'Your entry is paid; rejoining this meeting will not charge you again.' : `${r.paidEntry.entryCredits} credits will be charged when the host accepts you.`}`) : `${r.name || fmtCode(this.code)} · we’ll bring you in automatically.`),
      h('div', { class: 'dots-loader' }, h('i'), h('i'), h('i')), h('button', { class: 'btn ghost', onclick: () => { this.destroy(); navigate('/'); } }, 'Cancel')));
    this.waitingMode = true;
    this.connectWs((m) => {
      if (m.type === 'admitted') {
        chime(880);
        api('/api/join', { method: 'POST', body: { code: this.code, participantName: this.me.name, participantId: this.me.id, wsCredential: this.wsCredential, key: this.params.key, device: deviceKind() } }).then((r2) => {
          this.waitingMode = false;
          this.wsCredential = r2.wsCredential || this.wsCredential;
          saveRoom(this.code, { participantId: this.me.id, wsCredential: this.wsCredential, name: this.me.name });
          this.joinRes = r2;
          const waitingSocket = this.ws;
          this.ws = null;
          waitingSocket?.close();
          this.enter(r2);
        }).catch(toastErr);
        return true;
      }
      if (m.type === 'admission-payment-failed') { toast(m.reason || 'The host could not admit you. Check your wallet and ask them to try again.', { icon: 'wallet', group: 'people', ms: 7000 }); return true; }
      if (m.type === 'declined') { this.view.replaceChildren(h('div', { class: 'waiting' }, h('h2', null, 'The host declined your request'), h('a', { class: 'btn primary', href: '/' }, 'Back home'))); this.destroy(); return true; }
      return false;
    });
  }
  /* ------------------------------------------------------------------ websocket */
  connectWs(pre) {
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/';
    let tries = 0;
    let authFails = 0;
    let restartRetries = 0; // a deploy/restart is in progress: the room comes back once the new server restores it
    const open = () => {
      if (!this.alive) return;
      const ws = this.ws = new WebSocket(url);
      this.wsState = 'connecting';
      ws.onopen = () => { tries = 0; this.wsState = 'open'; ws.send(JSON.stringify({ type: 'register', participantId: this.me.id, code: this.code, wsCredential: this.wsCredential })); this.queue && this.queue.splice(0).forEach((x) => ws.send(x)); this.netBanner && this.netBanner(false); };
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'server-restarting') { this.serverRestarting = Date.now(); this.netBanner && this.netBanner(true, 'Reconnecting…'); return; }
        if (m.type === 'participants' && this.serverRestarting) { this.serverRestarting = 0; restartRetries = 0; }
        if (pre && pre(m)) return;
        if (!this.waitingMode && this.inRoom) handle(this, m);
      };
      ws.onclose = (e) => {
        this.wsState = 'closed';
        if (!this.alive || this.ws !== ws) return;
        const restarting = e.code === 1012 || (this.serverRestarting && Date.now() - this.serverRestarting < 120000);
        if ((e.code === 4403 || e.code === 4404) && !(restarting && restartRetries < 6)) { if (this.inRoom) this.ended({ reason: e.code === 4403 ? 'removed' : 'gone' }); return; }
        if (e.code === 4401 && ++authFails >= 3) { this.netBanner && this.netBanner(true, 'Your session expired. Reload the page to rejoin.', true); toast('Your session for this meeting expired, so live updates stopped. Reload the page to rejoin.', { icon: 'alert', ms: 12000 }); return; }
        if (e.code === 4404) restartRetries++;
        this.netBanner && this.netBanner(true, 'Reconnecting…');
        // Server restarts reconnect fast (with jitter so a full room doesn't stampede); network drops back off to 15s.
        const delay = restarting ? 800 + Math.random() * 1500 + restartRetries * 1000 + Math.min(tries++, 10) * 500 : Math.min(15000, 600 * 2 ** tries++);
        setTimeout(open, delay);
      };
    };
    open();
  }
  send(type, obj = {}) {
    const s = JSON.stringify({ type, ...obj });
    if (this.ws && this.ws.readyState === 1) this.ws.send(s); else (this.queue ||= []).push(s);
  }
  headers() { return { 'X-Room-Code': this.code, 'X-Participant-Id': this.me.id, 'X-Room-Credential': this.wsCredential }; }
}
/** Why a call ended, in words a person can act on. Never a bare "session has ended". */
function endNotice(m, isHost) {
  switch (m.reason) {
    case 'server-message': return m.message || 'This meeting has ended.';
    case 'credits-exhausted': return isHost ? 'This meeting ended because your credits ran out. Add credits to start again.' : 'This meeting ended because the host ran out of credits.';
    case 'credits-required': return 'The free meeting time ended. Sign in and use credits before starting another meeting.';
    case 'host-ended': return isHost ? 'You ended the meeting for everyone.' : 'The host ended the meeting for everyone.';
    case 'admin-ended': return 'A co-host closed the room.';
    case 'admin-countdown': return 'An admin ended this meeting after the end-in-2-minutes warning.';
    case 'inactivity': return 'This meeting ended because nobody was active in it for too long.';
    case 'empty': return 'This meeting ended because everyone left.';
    case 'stale-presence': case 'host-switched': return 'This meeting was closed because the host opened or joined another meeting.';
    case 'advertised-duration-ended': return 'This paid-entry meeting reached its advertised end time.';
    case 'restart-lost': case 'restart-expired': return 'This meeting ended because the server restarted and could not bring it back. You can start it again.';
    case 'removed': return 'You were disconnected from this meeting. You may have been removed, or you joined from another device.';
    case 'gone': return 'This meeting is no longer running on the server (it ended or the server restarted). You can rejoin or start it again.';
    case 'history-ended': return 'This meeting was already ended.';
    default: return m.reason ? `This meeting ended (${m.reason}).` : 'This meeting ended.';
  }
}
function lsGetSession(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } }
export { Room, fmtCode, ibtn, lsGet, lsSet, deviceKind };

/* ======================================================================= in-room state & layout */
Object.assign(Room.prototype, {
  async syncBilling() {
    if (!this.alive || !this.billingFreeUntil || this.me?.role !== 'host') return;
    const left = this.billingFreeUntil - Date.now();
    if (left <= 2 * 60 * 1000 && !this.billingWarned) {
      this.billingWarned = true;
      toast('Your free 15 minutes end soon. Make sure your wallet has credits to continue.', { icon: 'wallet', group: 'billing', ms: 7000 });
    }
    if (left <= 0) { clearInterval(this.billingSyncTimer); return; }
    if (this.billingClaimed || this.billingClaimBusy) return;
    this.billingClaimBusy = true;
    try {
      const claim = await api('/api/meeting/billing/claim', { method: 'POST', body: { code: this.code, participantId: this.me.id, wsCredential: this.wsCredential } });
      if (claim.claimed) {
        this.billingFreeUntil = Number(claim.freeUntilMs || this.billingFreeUntil);
        this.billingClaimed = true;
      }
    } catch (_) { /* keep the room available; the timer still ends at the server deadline */ }
    finally { this.billingClaimBusy = false; }
  },
  enter(r) {
    if (!this.alive) return;
    this.creditControl?.unsubscribe();
    this.cleanupPrejoin?.({ keepInputs: true });
    this.inRoom = true;
    this.eventId = r.eventId || this.eventId || (this.event && this.event.id) || null;
    this.settings = { ...(this.settings || {}), certs: r.certs || (this.settings && this.settings.certs) || {} };
    this.billingFreeUntil = Number(r.freeUntilMs || this.billingFreeUntil || 0) || null;
    this.roomName = r.name || fmtCode(this.code);
    this.data = { chat: [], dms: [], groups: new Map(), polls: [], questions: [], comments: [], captions: [], activity: [] };
    this.unread = { chat: 0, dm: 0, engage: 0, comments: 0 };
    Object.assign(this, { dmNames: {}, dmRead: {}, drafts: {}, replyOpen: new Set(), speaking: new Set(), quality: {}, viewFrames: {}, boards: [], groupOpen: null, dmWith: null });
    this.security = r.security || {}; this.maxParticipants = this.security.maxParticipants || this.config.maxParticipants;
    this.waiting = r.waiting || []; this.hands = r.raisedHands || [];
    this.stage = { enabled: false, requests: [], speakers: [] };
    this.timeline = { items: [], slideshow: false, selected: 0 };
    this.content = r.content || null; this.scripture = null; this.stageView = null; this.projectShare = this.projectShare || null;
    api('/api/meeting/' + this.code + '/project-share').then((s) => { if (s && s.share) { this.projectShare = s.share; this.renderProjectShare && this.renderProjectShare(); } }).catch(() => {});
    this.layout = lsGet('venue.layout', 'grid'); this.pinned = null; this.mirror = lsGet('venue.mirror', true);
    this.isMobile = isMobile(); this.showCaptions = extraPref('showMeetingCaptions', lsGet('venue.showCaptions', false)); this.remoteRecorders = new Set();
    this.cameraSwitchOnMobile = matchMedia('(pointer: coarse)').matches;
    this.myBoard = lsGet('venue.myboard2', null) || { strokes: lsGet('venue.myboard', []) }; this.myBoardRef = state.user ? lsGet('venue.myboard.ref', null) : null; this.boardSharing = false; this.teamStrokes = [];
    this.peopleMap = new Map(); this.setPeople(r.participants || []);
    this.startedAt = Date.now(); this.recording = null; this.transcribe = false;
    this.media = new Media({
      onTrack: (id, track, source, isLocal) => this.onTrack(id === '__local' ? this.me.id : id, track, source, isLocal),
      onTrackGone: (id, track, source) => this.onTrackGone(id === '__local' ? this.me.id : id, track, source),
      onSpeakers: (ids) => { this.speaking = new Set(ids); this.stageR.paintAll(); if (this.panel.tab === 'people') this.panel.refresh(); },
      onQuality: (id, q) => { this.quality[id] = String(q).toLowerCase(); this.stageR.paintAll(); },
      onState: (status, reason) => this.onMediaState(status, reason),
      onLocal: ({ mic }) => {
        if (!mic) this.captioner?.onMic(false);
        this.stageR.paintAll(); refreshBar(); this.paintHead();
      },
    });
    // Keep staging captures in their current state. They stay local until the user turns them on.
    this.media.prepareInputs(this.prejoinInputs || [], { preserveEnabled: true });
    this.prejoinInputs = null;
    this.captioner = new Captioner(this);
    // Voice typing in the / bar: muted -> local-only capture (never published); mic open -> clone of the
    // published track, or your own caption lines when captions are already transcribing you.
    setRoomBridge({
      code: this.code,
      headers: () => this.headers(),
      micOn: () => !!(this.media && this.media.mic),
      micTrack: () => this.media && this.media.micTrack(),
      captionsActive: () => !!(this.captioner && this.captioner.on && this.captioner.mode === 'stt' && this.media && this.media.mic),
      lang: () => this.captionLang(),
    });
    this.recorder = new LocalRecorder(this.media); this.recorder.onChange = () => { this.paintHead(); refreshBar(); this.panel.refresh(); };
    this.tools = buildTools(this);
    this.panel = createPanel(this);
    this.stageR = createStage(this);
    if (!this._projectPresentBound) {
      this._projectPresentBound = true;
      window.addEventListener('message', (e) => {
        if (e.origin && e.origin !== location.origin) return;
        const d = e.data;
        if (!d || d.type !== 'project-present' || !this.projectShare) return;
        if (!this.ownsProjectShare || !this.ownsProjectShare()) return;
        const idx = Number(d.index) || 0;
        if (this.projectShare.presentIndex === idx) return;
        this.projectShare.presentIndex = idx;
        this.send('project-share-present', { index: idx });
      });
    }
    this.buildUi();
    trackLiveMeeting(this);
    this.connectWs();
    if (this.want?.spk === false) this.setCallMuted(true, { silent: true });
    this.mediaReady = this.connectMedia().then(() => {
      if (!this.alive) return;
      saveWorkingPair(devicePrefs());
      this.stopDeviceWatch && this.stopDeviceWatch();
      this.stopDeviceWatch = startWatchdog(this);
      // Register after media is up — auto enterpictureinpicture needs a live mic or camera track.
      bindMediaSession(this);
    });
    this.registerCmds();
    if (this.cameraSwitchOnMobile) {
      this.onCameraDeviceChange = () => { this.cameraDevices = null; this.refreshCameraDevices(); };
      navigator.mediaDevices?.addEventListener?.('devicechange', this.onCameraDeviceChange);
    }
    this.tick = setInterval(() => this.paintHead(), 1000);
    if (this.me.role === 'host' && this.billingFreeUntil) {
      this.billingSyncTimer = setInterval(() => this.syncBilling(), 8000);
      this.syncBilling();
    }
    this.onKey = (e) => this.shortcut(e); window.addEventListener('keydown', this.onKey);
    this.onUnload = (ev) => {
      if (ev && ev.persisted) return; // the page is only being frozen (back/forward cache, phone app switch); it can come back
      try { if (this.recorder && this.recorder.state !== 'idle') this.recorder.trySave(); } catch { /* may be blocked */ }
      this.announceRecording(false);
      navigator.sendBeacon && navigator.sendBeacon('/api/leave', new Blob([JSON.stringify({ code: this.code, participantId: this.me.id, wsCredential: this.wsCredential })], { type: 'application/json' }));
    };
    window.addEventListener('pagehide', this.onUnload);
    this.onResize = () => { const m = isMobile(); if (m !== this.isMobile) { this.isMobile = m; this.renderStage(true); } }; window.addEventListener('resize', this.onResize);
    if (this.peopleMap.size <= 1) setTimeout(() => this.peopleMap.size <= 1 && this.alive && toast('You’re first here. Share an invite.', { icon: 'userPlus', group: 'people', ms: 4000 }), 1500);
    bindMediaSession(this);
  },
  setPeople(list) { this.peopleMap = new Map(list.filter((p) => p.status !== 'WAITING').map((p) => [p.id, p])); const mp = this.peopleMap.get(this.me.id); if (mp) this.me.role = mp.role; if (this.remoteRecorders) for (const id of [...this.remoteRecorders]) if (!this.peopleMap.has(id)) this.remoteRecorders.delete(id); this.maybeAutoRecord && this.maybeAutoRecord(); },
  people() { return [...this.peopleMap.values()].sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0)); },
  p(id) { return this.peopleMap.get(id) || (id === this.me?.id ? this.me : null); },
  meP() { return this.peopleMap.get(this.me.id); },
  isMod() { const r = this.meP()?.role || this.me.role; return r === 'host' || r === 'cohost'; },
  /** Hosts, or whoever is presenting the shared project, can turn its pages and stop it. */
  ownsProjectShare() { const s = this.projectShare; if (!s) return false; if (this.isMod()) return true; const uid = this.meP()?.userId; return !!uid && Number(s.sharedBy) === Number(uid); },
  isSpeaker(id) { if (!this.stage.enabled) return true; const p = this.p(id); if (p && (p.role === 'host' || p.role === 'cohost')) return true; return (this.stage.speakers || []).some((s) => (s.id || s) === id); },
  perm(k) { const p = this.meP(); return !p || !p.permissions || p.permissions[k] !== false; },
  mediaState(id) {
    if (id === this.me.id) return { mic: this.media.mic, cam: this.media.cam };
    const rp = this.media.room && this.media.room.remoteParticipants && this.media.room.remoteParticipants.get(id);
    return rp ? { mic: rp.isMicrophoneEnabled, cam: rp.isCameraEnabled } : { mic: false, cam: false };
  },
  scrCorpus(tr) { return /^quran_/i.test(tr || this.scripture?.translation || '') ? 'quran' : 'bible'; },
  bibleTr() {
    const v = lsGet('venue.bibleTr', this.config.bible?.defaultTranslation || 'kjv');
    return this.scrCorpus(v) === 'quran' ? (this.config.bible?.defaultTranslation || 'kjv') : v;
  },
  quranTr() {
    const v = lsGet('venue.quranTr', null);
    if (v && this.scrCorpus(v) === 'quran') return v;
    const prev = lsGet('venue.bibleTr', '');
    return this.scrCorpus(prev) === 'quran' ? prev : 'quran_en_sahih';
  },
  corpusTr(corpus) { return corpus === 'quran' ? this.quranTr() : this.bibleTr(); },
  setCorpusTr(corpus, v) {
    if (corpus === 'quran') lsSet('venue.quranTr', v);
    else lsSet('venue.bibleTr', v);
    if (this.scripture && this.scrCorpus() === corpus) {
      if (this.canScripture()) this.showScripture(this.scripture.reference, { translation: v });
      else this.renderStage(true);
    }
  },
  setBibleTr(v) { this.setCorpusTr(this.scrCorpus(v), v); },
  canScripture() { return this.isMod() || (this.stage.enabled && this.isSpeaker(this.me.id)); },
  /** Translation everyone reads a shared passage in: the sharer's, unless this viewer picked their own. */
  scrTr() { return (this.scripture && !this.scrOwnTr && this.scripture.translation) || this.corpusTr(this.scrCorpus()); },
  /** Broadcast (or re-broadcast) the shared passage; chapter / translation / placement changes all go through here. */
  showScripture(reference, { translation, mode } = {}) {
    if (!reference) return;
    this.send('scripture-show', { reference, translation: translation || this.scrTr(), mode: mode || this.scripture?.mode || 'side' });
  },
  captionLang() { return lsGet('venue.captionLang', 'en'); },
  setCaptionLang(v) { lsSet('venue.captionLang', v); if (this.captioner.on) { this.captioner.stop(); this.captioner.start(); } },
  anyoneRecording() {
    return (this.recorder && this.recorder.state !== 'idle')
      || !!(this.remoteRecorders && this.remoteRecorders.size)
      || !!(this.recording && this.recording.status && this.recording.status !== 'stopped');
  },
  announceRecording(on) {
    this.send('local-recording', { on: !!on });
  },
  onLocalRecording(m) {
    this.remoteRecorders = this.remoteRecorders || new Set();
    const id = m.participantId;
    if (id && id !== this.me.id) {
      if (m.on) this.remoteRecorders.add(id); else this.remoteRecorders.delete(id);
    }
    this.paintHead();
  },
  maybeAutoRecord() {
    if (!this.alive || !this.isMod()) return;
    if (this._autoRecordTried) return;
    if (!this.recorder || this.recorder.state !== 'idle') return;
    if (!extraPref('autoRecordMeetings', true)) return;
    this._autoRecordTried = true;
    const getVideos = () => {
      const root = (this.stageR && this.stageR.el) || this.root || document;
      return [...root.querySelectorAll('video')];
    };
    this.recorder.startLocal({ name: (this.roomName || this.code || 'meeting').toString().slice(0, 40), getVideos })
      .then(() => { this.announceRecording(true); this.paintHead(); })
      .catch((e) => { this._autoRecordTried = false; console.warn('auto-record', e); });
  },
  setShowCaptions(v) { this.showCaptions = !!v; lsSet('venue.showCaptions', this.showCaptions); setExtraPref('showMeetingCaptions', this.showCaptions); this.stageR.paintCaps(); },
  onCaptionMode(mode) { this.captionMode = mode; this.panel.refresh(); },
  // My board: kept on this device; when it came from (or was saved to) your account, edits autosave there too.
  saveMyBoard() {
    clearTimeout(this.mbT);
    this.mbT = setTimeout(() => {
      try { lsSet('venue.myboard2', this.myBoard); } catch { /* storage full: account copy still saves */ }
      const ref = this.myBoardRef;
      if (ref && state.user) api(`/api/whiteboards/${ref.id}`, { method: 'PUT', body: { data: this.myBoard } }).catch((e) => { if (e.status === 404) { this.myBoardRef = null; lsSet('venue.myboard.ref', null); } else toastErr(e); });
    }, 700);
  },
  boardFrame() { const d = this.myBoard || {}; const pages = d.pages || [{ strokes: d.strokes || [] }]; const i = Math.min(d.activePage || 0, pages.length - 1); const p = pages[i] || {}; return { page: i, pages: pages.length, bg: d.bg || 'dots', strokes: (p.strokes || []).slice(-1500), images: p.images || [], texts: p.texts || [] }; },
  // Live view for others: single strokes go out at once; page changes / edits as a throttled full frame.
  sendBoardFrame(info) {
    if (!this.boardSharing) return;
    if (info && info.type === 'stroke') { this.send('pboard-frame', { append: true, page: this.boardFrame().page, strokes: [info.stroke] }); return; }
    clearTimeout(this.bfT); const wait = Math.max(0, 300 - (Date.now() - (this.bfAt || 0)));
    this.bfT = setTimeout(() => { this.bfAt = Date.now(); this.send('pboard-frame', this.boardFrame()); }, wait);
  },
  setMyBoard(doc, ref) { this.myBoard = doc; this.myBoardRef = ref || null; lsSet('venue.myboard.ref', this.myBoardRef); this.saveMyBoard(); this.sendBoardFrame(); if (this.stageView === 'my-board') this.renderStage(true); },
  async openSavedBoard() {
    if (!state.user) return requireLogin('Sign in to open your saved boards');
    const s = sheet({ title: 'Open a saved board', icon: 'board', group: 'content' });
    s.body.append(h('p', { class: 'small muted' }, 'Loading…'));
    try {
      const { boards = [] } = await api('/api/whiteboards');
      s.body.replaceChildren(boards.length ? h('div', { class: 'stack-s' }, ...boards.map((b) => h('button', { class: 'list-item', type: 'button', onclick: async () => { try { const r = await api(`/api/whiteboards/${b.id}`); this.setMyBoard(r.data || {}, { id: r.id, title: r.title }); s.close(); toast(`Opened “${r.title}”`, { icon: 'board', group: 'content' }); } catch (e) { toastErr(e); } } },
        h('span', { class: 'ico-tile sm', 'data-group': 'content', html: icon('board', { size: 16 }) }), h('div', { class: 'grow' }, h('b', null, b.title), h('div', { class: 'tiny muted' }, `${b.pages || 1} page${(b.pages || 1) === 1 ? '' : 's'}`)), h('span', { html: icon('chevronRight', { size: 16 }) }))))
        : h('p', { class: 'small muted' }, 'No saved boards yet. Draw here and use “Save to my boards”.'));
    } catch (e) { s.body.replaceChildren(h('p', { class: 'small muted' }, e.message || 'Could not load your boards')); }
  },
  async saveBoardToAccount() {
    if (!state.user) return requireLogin('Sign in to save boards');
    const title = await promptDlg('Save board as', { value: `${this.event?.title || "Meeting"} board`, ok: 'Save' });
    if (title == null) return;
    try { const r = await api('/api/whiteboards', { method: 'POST', body: { title: title.trim() || 'Meeting board', data: this.myBoard } }); this.myBoardRef = { id: r.id, title: r.title }; lsSet('venue.myboard.ref', this.myBoardRef); toast('Saved to My boards - edits now autosave', { icon: 'check', group: 'content' }); if (this.stageView === 'my-board') this.renderStage(true); } catch (e) { toastErr(e); }
  },
  refreshBar() { refreshBar(); },
  toolBadge(id) { return (id === 'record' && this.recorder.state !== 'idle') || (id === 'captions' && this.captioner.on) || (id === 'boards' && this.boardSharing) || (id === 'present' && !!this.content) || (id === 'projects' && !!this.projectShare) || ((id === 'bible' || id === 'quran') && !!this.scripture && this.scrCorpus() === id); },
  recountDm() { const inc = {}; this.data.dms.forEach((e) => { if (e.fromId !== this.me.id) inc[e.fromId] = (inc[e.fromId] || 0) + 1; }); this.unread.dm = Object.keys(inc).reduce((s, k) => s + Math.max(0, inc[k] - (this.dmRead[k] || 0)), 0); },
  changed() {
    cancelAnimationFrame(this.rafC);
    this.rafC = requestAnimationFrame(() => { if (!this.alive) return; this.stageR.render(); this.stageR.paintAll(); this.panel.refresh(); this.paintHead(); refreshBar(); });
  },
  renderStage(force) { this.stageR.render(force); },
  renderProjectShare() {
    this.stageR && this.stageR.render(true);
    const frame = this._projectShareFrame;
    const share = this.projectShare;
    if (frame && frame.contentWindow && share) {
      try { frame.contentWindow.postMessage({ type: 'project-present-goto', index: share.presentIndex || 0 }, location.origin); } catch (_) {}
    }
  },

  cycleLayout(dir = 1) { const L = ['grid', 'spotlight', 'speaker', 'screenshare']; this.setLayout(L[(L.indexOf(this.layout) + dir + 4) % 4]); },
  setLayout(l, { fromHost = false } = {}) {
    if (this.security?.forceLayout && !this.isMod() && !fromHost) {
      return toast('The host controls the display view', { icon: 'lock', group: 'media', ms: 1600 });
    }
    this.layout = l; if (!fromHost) lsSet('venue.layout', l);
    this.renderStage(true); this.paintHead(); refreshBar();
    if (this.isMod() && this.security?.forceLayout) this.send('force-layout', { layout: l, presentKey: this.stageR?.presentKey || null, pick: this.stageR?.pick || null });
    if (!fromHost) toast({ grid: 'Grid view', spotlight: 'Spotlight view', speaker: 'Speaker view', screenshare: 'Screenshare view' }[l] || 'Layout', { icon: l === 'grid' ? 'grid' : l === 'spotlight' ? 'spotlight' : 'speaker', group: 'media', ms: 1200 });
  },
  pin(id) {
    this.pinned = id;
    if (id && (this.layout === 'grid' || this.layout === 'screenshare')) {
      this.layout = 'spotlight';
      this.paintHead();
    }
    if (id && this.stageR.screens().length) this.stageR.setPick('cameras');
    else this.renderStage(true);
  },
  applyPerms() {
    if (!this.perm('microphone') && (this.media.mic || this.media.pendingInputs.has('audio'))) this.media.setMic(false);
    if (!this.perm('camera') && (this.media.cam || this.media.pendingInputs.has('video'))) this.media.setCam(false);
    if (!this.perm('screenShare') && this.media.sharing) this.toggleShare(false);
  },
  promoted() { this.reconnectMedia(true); this.maybeAutoRecord && this.maybeAutoRecord(); },
  demoted() { this.media.setMic(false).catch(() => {}); this.media.setCam(false).catch(() => {}); if (this.media.sharing) this.toggleShare(false); },

  /* --------------------------------------------------------------- media */
  onMediaState(status, reason) {
    if (!this.alive || this._leaving) return;
    this.mediaStatus = status;
    this.paintHead();
    if (status === 'connected') {
      this._mediaRetries = 0;
      clearTimeout(this._mediaRetryTimer);
      this.netBanner(false);
    } else if (status === 'disconnected' && !this.switchingRoom && !(this.endingUntil > Date.now())) {
      const R = this.media.LK?.DisconnectReason;
      const why = R && reason != null ? Object.keys(R).find((k) => R[k] === reason && Number.isNaN(Number(k))) : null;
      console.warn('[meeting] media disconnected', why || reason);
      if (R && reason === R.DUPLICATE_IDENTITY) { // this account joined the call again somewhere else; retrying would just fight it
        this.netBanner(true, 'Audio/video moved to another device', true);
        toast('Your audio and video moved to another device or tab where you joined this call.', { icon: 'alert', ms: 10000 });
        return;
      }
      if (this.media.isExpectedDisconnect(reason)) {
        // Room deleted / removed by the server. If the meeting really ended, the ws "meeting-ended" notice lands first;
        // otherwise try to get back in and let the token endpoint tell us the real reason.
        clearTimeout(this._mediaRetryTimer);
        this._mediaRetryTimer = setTimeout(() => this.retryMedia(why || 'room closed'), 4000);
        return;
      }
      this.netBanner(true, 'Media disconnected - reconnecting…');
      this.retryMedia(why || 'connection lost');
    }
  },
  /** Get the call back after an unexpected drop: fresh token, a few tries with backoff, then say so out loud. */
  retryMedia(why) {
    if (!this.alive || this._leaving || this._mediaRetrying) return;
    const n = this._mediaRetries = (this._mediaRetries || 0) + 1;
    if (n > 6) {
      this.netBanner(true, 'Audio/video disconnected. Tools › Diagnostics to reconnect.', true);
      toast(`Audio and video disconnected (${why}) and could not reconnect. Open Tools › Diagnostics to try again.`, { icon: 'wifi', ms: 12000 });
      return;
    }
    this._mediaRetrying = true;
    clearTimeout(this._mediaRetryTimer);
    this._mediaRetryTimer = setTimeout(async () => {
      try {
        if (!this.alive || this._leaving) return;
        await api('/api/livekit-token', { method: 'POST', body: { code: this.code, participantId: this.me.id, participantName: this.me.name, wsCredential: this.wsCredential, room: this.breakoutRoom || undefined } }); // probe: the server answers 410/404 if the meeting is over
        if (!this.alive || this._leaving) return;
        this._mediaRetrying = false;
        await this.reconnectMedia(true);
      } catch (e) {
        if (!this.alive) return;
        if (e && (e.status === 410 || e.status === 404)) { this._mediaRetrying = false; this.ended({ reason: e.status === 410 ? 'server-message' : 'gone', message: e.message }); return; }
        if (e && e.status === 403) { this._mediaRetrying = false; this.ended({ reason: 'removed' }); return; }
      } finally {
        this._mediaRetrying = false;
        if (this.alive && !this._leaving && this.mediaStatus !== 'connected' && !this.switchingRoom) this._mediaRetryTimer = setTimeout(() => this.retryMedia(why), 2000 * (this._mediaRetries || 1));
      }
    }, Math.min(1000 * 2 ** (n - 1), 15000));
  },
  async connectMedia(roomOverride) {
    if (!this.config.livekitConfigured) { await this.media.fallback(); this.mediaStatus = 'local'; this.netNote = 'Live audio/video server not configured - local preview only'; this.paintHead(); return; }
    try {
      const t = await api('/api/livekit-token', { method: 'POST', body: { code: this.code, participantId: this.me.id, participantName: this.me.name, wsCredential: this.wsCredential, room: roomOverride || undefined } });
      if (!this.alive) return;
      await this.media.connect({ url: t.url, token: t.token, media: t.media || this.config.media });
      if (!this.alive) { await this.media.disconnect(); return; }
      const lr = this.media.room;
      if (lr && lr.canPlaybackAudio === false) this.audioBlocked();
      if (lr) lr.on && lr.on('audioPlaybackChanged', () => { if (lr.canPlaybackAudio === false) this.audioBlocked(); });
      // tracks already published by others
      lr && lr.remoteParticipants && lr.remoteParticipants.forEach((rp) => rp.trackPublications.forEach((pub) => pub.track && pub.isSubscribed && this.onTrack(rp.identity, pub.track, pub.source)));
      this.captioner && this.captioner.autoSync();
      this.maybeAutoRecord();
    } catch (e) {
      if (!this.alive) return;
      console.warn('media', e);
      toast('Couldn’t connect audio/video - retrying from Tools › Diagnostics', { icon: 'wifi', group: 'media' });
      await this.media.disconnect({ keepInputs: true });
      if (this.alive) await this.media.fallback().catch(() => {});
    }
  },
  audioBlocked() {
    if (this.audioBtn) return;
    this.audioBtn = h('button', { class: 'audio-unlock btn primary', onclick: async () => { await this.media.room.startAudio().catch(() => {}); this.audioBtn.remove(); this.audioBtn = null; }, html: icon('volume', { size: 18 }) + '<span>Tap to hear the room</span>' });
    this.root.append(this.audioBtn);
  },
  async reconnectMedia(silent) {
    this.switchingRoom = true;
    this.captioner?.onMic(false);
    this.stopDeviceWatch?.();
    this.mediaReady = this.media.disconnect({ keepInputs: true }).then(async () => {
      if (!this.alive) return;
      this.audioEls?.forEach((a) => a.remove());
      this.audioEls = new Map();
      await this.connectMedia(this.breakoutRoom);
      if (!this.alive) return;
      this.stopDeviceWatch = startWatchdog(this);
      if (!silent) toast('Media reconnected', { icon: 'refresh', group: 'settings' });
    }).finally(() => { this.switchingRoom = false; });
    await this.mediaReady;
  },
  onTrack(id, track, source) {
    if (track.kind === 'audio') {
      if (id === this.me.id) return;
      this.audioEls ||= new Map();
      let a = this.audioEls.get(id + source); if (!a) { a = h('audio', { autoplay: true, hidden: true }); this.root.append(a); this.audioEls.set(id + source, a); }
      track.attach(a); const out = lsGet('venue.speaker', null); if (out && a.setSinkId) a.setSinkId(out).catch(() => {});
      if (this.callMuted || (this.want && this.want.spk === false)) { a.muted = true; try { a.volume = 0; } catch { /* */ } if (track.setVolume) try { track.setVolume(0); } catch { /* */ } }
      this.stageR.paintAll(); return;
    }
    this.stageR.setTrack(id, track, source); this.stageR.render();
    if (source === 'screen_share' && id !== this.me.id) toast(`${this.p(id)?.name || 'Someone'} is presenting`, { icon: 'screen', group: 'media', ms: 1800 });
  },
  onTrackGone(id, track, source) {
    if (track && track.kind === 'audio') { const a = this.audioEls && this.audioEls.get(id + source); if (a) { try { track.detach(a); } catch { /* */ } } this.stageR.paintAll(); return; }
    this.stageR.clearTrack(id, source);
  },
  async toggleMic(force) {
    await this.mediaReady;
    if (!this.alive) return;
    const on = typeof force === 'boolean' ? force : !this.media.mic;
    if (on && !this.isSpeaker(this.me.id)) { toast('You’re in the audience - request to speak first', { icon: 'stage', group: 'engage' }); return; }
    if (on && !this.perm('microphone') && !this.isMod()) { toast('The host has disabled microphones', { icon: 'micOff' }); return; }
    if (on && this.meP()?.mutedByHost && !this.isMod()) this.send('unmute-self', {});
    try { await this.media.setMic(on); this.captioner.autoSync(); roomMicChanged(); } catch (e) { toastErr(e); }
    this.changed();
    bindMediaSession(this);
    syncChrome(this);
  },
  setCallMuted(on, { silent } = {}) {
    this.callMuted = !!on;
    this.want = { ...(this.want || {}), spk: !this.callMuted };
    this.audioEls && this.audioEls.forEach((a) => { a.muted = this.callMuted; try { a.volume = this.callMuted ? 0 : 1; } catch { /* */ } });
    try {
      const lr = this.media && this.media.room;
      lr && lr.remoteParticipants && lr.remoteParticipants.forEach((rp) => {
        const pubs = rp.trackPublications || rp.audioTrackPublications;
        pubs && pubs.forEach((pub) => {
          const t = pub.track;
          if (t && t.kind === 'audio' && t.setVolume) try { t.setVolume(this.callMuted ? 0 : 1); } catch { /* */ }
        });
      });
    } catch { /* */ }
    this.paintHead();
    refreshBar();
    syncChrome(this);
    if (!silent) toast(this.callMuted ? 'Call muted' : 'Call audio on', { icon: this.callMuted ? 'volumeOff' : 'volume', group: 'media', ms: 1400 });
  },
  toggleCallAudio(force) {
    const on = typeof force === 'boolean' ? force : !this.callMuted;
    this.setCallMuted(on);
  },
  async toggleCam(force) {
    await this.mediaReady;
    if (!this.alive) return;
    const on = typeof force === 'boolean' ? force : !this.media.cam;
    if (on && !this.isSpeaker(this.me.id)) { toast('You’re in the audience - request to speak first', { icon: 'stage', group: 'engage' }); return; }
    if (on && !this.perm('camera') && !this.isMod()) { toast('The host has disabled cameras', { icon: 'videoOff' }); return; }
    try {
      if (await this.media.setCam(on)) await this.refreshCameraDevices();
    } catch (e) { toastErr(e); }
    this.changed();
    bindMediaSession(this);
  },
  async refreshCameraDevices() {
    if (!this.cameraSwitchOnMobile || !this.media.cam) return;
    const { videoinput } = await listDevices();
    if (!this.alive) return;
    this.cameraDevices = videoinput;
    refreshBar();
  },
  async switchCamera() {
    if (!this.alive || !this.cameraSwitchOnMobile || !this.media.cam || this.media.cameraSwitch) return;
    try { await this.media.switchCamera(this.media.nextCamera(this.cameraDevices || [])); }
    catch { if (this.alive) toast('Couldn’t switch cameras', { icon: 'alert', group: 'media' }); }
    if (this.alive) this.changed();
  },
  async toggleShare(force) {
    if (typeof force !== 'boolean' && this.media.sharing) return this.confirmStopShare();
    const on = typeof force === 'boolean' ? force : !this.media.sharing;
    if (on && !this.perm('screenShare') && !this.isMod()) { this.send('request-permission', { action: 'screenShare', detail: 'share screen' }); toast('Request sent to host', { icon: 'screen' }); return; }
    if (on && !navigator.mediaDevices?.getDisplayMedia) { toast('Screen sharing isn’t supported on this device', { icon: 'alert' }); return; }
    try {
      await this.media.setShare(on, lsGet('venue.shareQuality', 'auto'));
      if (on) this.setLayout('screenshare');
      this.send(on ? 'start-share' : 'stop-share', {});
    } catch (e) { if (e && e.name !== 'NotAllowedError') toastErr(e); }
    this.changed();
  },
  requestStage() { promptDlg('Want to speak? Add a short note for the host (optional).', { placeholder: 'e.g. A question about the budget', ok: 'Request' }).then((note) => { if (note === null) return; this.send('stage-request', { note }); toast('Request sent - you’ll be notified when it’s your turn', { icon: 'hand', group: 'engage' }); }); },
  raiseHand() {
    if (this.stage.enabled && !this.isSpeaker(this.me.id)) { const mine = (this.stage.requests || []).some((q) => q.id === this.me.id); if (mine) this.send('stage-cancel', {}); else this.requestStage(); return; }
    const up = this.meP()?.handRaised; this.send(up ? 'lower-hand' : 'raise-hand', {});
  },
  react(emoji) {
    if (this.security.reactions === false && !this.isMod()) return toast('Reactions are off', { icon: 'smile' });
    this.send('reaction', { emoji });
    if (emoji !== this.lastEmoji()) { lsSet('venue.react.last', emoji); pushRecent(emoji); refreshBar(); }
  },
  lastEmoji() { return lsGet('venue.react.last', '👏'); },
  reactMenu() {
    const EM = [...new Set([this.lastEmoji(), ...QUICK])].slice(0, 10);
    const s = sheet({ title: 'React', icon: 'smile', group: 'engage' });
    const box = h('div', { class: 'react-pop' }, EM.map((e) => h('button', { type: 'button', class: 'react-b', 'aria-label': emojiName(e), onclick: () => { this.react(e); } }, e)));
    const more = h('button', { class: 'btn sm block', type: 'button', html: icon('search', { size: 16 }) + '<span>Search all emoji</span>' });
    more.onclick = () => emojiPopover(more, (e) => this.react(e), { keepOpen: true });
    s.body.append(box, more);
  },
  playRoomSound(id) {
    if (this.security.sounds === false && !this.isMod()) return toast('The host has turned off sounds', { icon: 'volumeX' });
    this.send('sound', { id });
  },
});

/* ======================================================================= chrome, commands, lifecycle */
Object.assign(Room.prototype, {
  syncPaidEntry() {
    if (!this.alive || !this.paidEntry?.enabled || this.paidEntry.model === 'usage') return;
    const leftMs = Number(this.paidEntry.runtimeEndMs || this.paidEntry.advertisedEndMs) - Date.now();
    const leftMin = Math.max(0, Math.ceil(leftMs / 60000));
    if (leftMs <= 0) { clearInterval(this.paidEntrySyncTimer); return; }
    if (this.me?.role === 'host' && leftMs <= 10 * 60000 && leftMs > 0 && !this.paidEntryWarned) {
      this.paidEntryWarned = true;
      toast(`This paid-entry meeting ends in about ${leftMin} minutes.`, {
        icon: 'wallet', group: 'wallet', ms: 10000,
        action: { label: 'Extend 15 min', run: () => this.extendPaidEntry() },
      });
    }
  },
  async extendPaidEntry() {
    if (this.paidEntryExtending) return;
    if (!(await confirmDlg('Add 15 minutes to this meeting for 15 credits?', { ok: 'Extend meeting' }))) return;
    this.paidEntryExtending = true;
    try {
      const result = await api('/api/meeting/paid-entry/extend', { method: 'POST', body: { code: this.code, participantId: this.me.id, wsCredential: this.wsCredential, minutes: 15 } });
      this.paidEntry.runtimeEndMs = Number(result.session.runtimeEndMs);
      this.paidEntryWarned = false;
      this.syncPaidEntry();
      refreshCredits();
      toast(`Meeting extended by 15 minutes. ${result.balanceCredits} credits remain in your wallet.`, { icon: 'wallet', ms: 6000 });
    } catch (error) {
      toast(error.message || 'Could not extend this meeting', { icon: 'alert', ms: 6000 });
    } finally {
      this.paidEntryExtending = false;
    }
  },

  async enablePaidEntry() {
    if (!(await confirmDlg('Switch this meeting to Paid Entry? Everyone already in will get 5 minutes to accept. You and they will be billed per minute from your own credits while connected. There are no refunds.', { ok: 'Switch to Paid Entry' }))) return;
    try {
      const r = await api('/api/meeting/paid-entry/enable', { method: 'POST', body: { code: this.code, participantId: this.me.id, wsCredential: this.wsCredential } });
      this.paidEntry = r.paidEntry;
      toast('This meeting is now Paid Entry. You are billed from this moment.', { icon: 'wallet', ms: 6000 });
      refreshCredits();
    } catch (e) { toastErr(e); }
  },
  showPaidSwitch(m) {
    this.paidEntry = this.paidEntry || { enabled: true, model: 'usage' };
    this.paidEntry.switchDeadlineMs = Number(m.deadlineMs);
    if (this.me?.role === 'host' || this.me?.id === m.hostId) return;
    this.openPaidSwitchModal(Number(m.deadlineMs));
  },
  openPaidSwitchModal(deadlineMs) {
    if (this._paidSwitchEl) this._paidSwitchEl.remove();
    const time = h('p', { class: 'paid-switch-time' }, '');
    const tick = () => {
      const left = Math.max(0, deadlineMs - Date.now());
      const s = Math.ceil(left / 1000);
      time.textContent = s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left to decide` : 'Time is up';
      if (left <= 0) clearInterval(this._paidSwitchTick);
    };
    tick();
    this._paidSwitchTick = setInterval(tick, 250);
    const card = h('div', { class: 'paid-switch-card' },
      h('h3', null, 'This meeting is now Paid Entry'),
      h('p', { class: 'small' }, 'Everyone pays per minute from their own credits while they are connected, at the same rate the host pays. Billing starts when you accept. There are no refunds.'),
      time,
      h('div', { class: 'row gap-s' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => this.acceptPaidUsage() }, 'Accept and continue'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => this.leavePaidUsage() }, 'Leave')));
    const wrap = h('div', { class: 'paid-switch-scrim', role: 'dialog', 'aria-modal': 'true' }, card);
    this._paidSwitchEl = wrap;
    (this.root || this.view).append(wrap);
  },
  async acceptPaidUsage() {
    const go = async () => {
      const r = await api('/api/meeting/paid-entry/accept', { method: 'POST', body: { code: this.code, participantId: this.me.id, wsCredential: this.wsCredential } });
      if (this._paidSwitchTick) clearInterval(this._paidSwitchTick);
      this._paidSwitchEl?.remove();
      this._paidSwitchEl = null;
      toast('You are in. Billing starts now, only for time you stay connected.', { icon: 'wallet', ms: 5000 });
      refreshCredits();
      return r;
    };
    try {
      if (!state.user) {
        const { openAuth } = await import('../pages/login.js');
        openAuth({ next: location.pathname + location.search, stay: true, onSignedIn: async () => {
          try {
            await api('/api/meeting/account/claim', { method: 'POST', body: { code: this.code, participantId: this.me.id, wsCredential: this.wsCredential, acceptPaid: true } });
            if (this._paidSwitchTick) clearInterval(this._paidSwitchTick);
            this._paidSwitchEl?.remove();
            this._paidSwitchEl = null;
            toast('You are in. Billing starts now, only for time you stay connected.', { icon: 'wallet', ms: 5000 });
            refreshCredits();
          } catch (e) {
            if (e.status === 402) this.showLowBalance({ graceUntilMs: Date.now() + 120000 });
            else toastErr(e);
          }
        } });
        return;
      }
      await go();
    } catch (e) {
      if (e.status === 402) this.showLowBalance({ graceUntilMs: Date.now() + 120000 });
      else toastErr(e);
    }
  },
  leavePaidUsage() {
    if (this._paidSwitchTick) clearInterval(this._paidSwitchTick);
    this._paidSwitchEl?.remove();
    this.destroy?.();
    navigate('/');
  },
  showLowBalance(m) {
    const until = Number(m.graceUntilMs || 0);
    if (this._lowEl) this._lowEl.remove();
    const time = h('p', { class: 'paid-switch-time' }, '');
    const tick = () => {
      const left = Math.max(0, until - Date.now());
      const s = Math.ceil(left / 1000);
      time.textContent = s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} to add credits` : 'Time is up';
      if (left <= 0) clearInterval(this._lowTick);
    };
    tick();
    this._lowTick = setInterval(tick, 250);
    const card = h('div', { class: 'paid-switch-card' },
      h('h3', null, 'Your credits have run out'),
      h('p', { class: 'small' }, 'Add credits in the next 2 minutes to stay in this meeting. You will not be billed during this pause.'),
      time,
      h('div', { class: 'row gap-s' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => this.openInCallTopup() }, 'Add credits'),
        !state.user ? h('button', { class: 'btn ghost', type: 'button', onclick: () => this.openInCallAccount() }, 'Sign in') : null));
    const wrap = h('div', { class: 'paid-switch-scrim', role: 'dialog', 'aria-modal': 'true' }, card);
    this._lowEl = wrap;
    (this.root || this.view).append(wrap);
  },
  async openInCallAccount({ acceptPaid = false } = {}) {
    const { openAuth } = await import('../pages/login.js');
    openAuth({ next: location.pathname + location.search, stay: true, onSignedIn: async () => {
      try {
        const r = await api('/api/meeting/account/claim', { method: 'POST', body: { code: this.code, participantId: this.me.id, wsCredential: this.wsCredential, acceptPaid } });
        if (r.claimed && r.freeUntilMs) this.billingFreeUntil = Number(r.freeUntilMs);
        toast('Your account is connected to this call.', { icon: 'check' });
        refreshCredits();
      } catch (e) { toastErr(e); }
    } });
  },
  async openInCallTopup() {
    try {
      const credits = 30;
      const start = await api('/api/wallet/checkout', { method: 'POST', body: { credits } });
      if (!start?.authorizationUrl) throw new Error('Checkout is unavailable');
      window.open(start.authorizationUrl, 'venue-topup');
      toast('Finish payment in the new tab. This call stays open.', { icon: 'wallet', ms: 6000 });
      const t0 = Date.now();
      const poll = async () => {
        if (Date.now() - t0 > 15 * 60 * 1000) return;
        try {
          if (start.reference) await api('/api/wallet/payments/' + encodeURIComponent(start.reference) + '/verify', { method: 'POST' }).catch(() => null);
          const w = await api('/api/wallet');
          if ((w.balanceCredits || 0) > 0) {
            if (this._lowTick) clearInterval(this._lowTick);
            this._lowEl?.remove();
            this._lowEl = null;
            toast('Credits added. You can stay in the meeting.', { icon: 'check' });
            refreshCredits();
            return;
          }
        } catch { /* keep polling */ }
        setTimeout(poll, 2500);
      };
      setTimeout(poll, 2500);
    } catch (e) { toastErr(e); }
  },
  buildUi() {
    this.headEl = h('header', { class: 'room-head' });
    this.creditControl=creditBadge({inRoom:true,roomCode:this.code});
    refreshCredits();
    this.peekHost = h('div', { class: 'peeks', 'aria-live': 'polite' });
    this.netEl = h('div', { class: 'net-banner', hidden: true });
    this.main = h('div', { class: 'room-main' }, this.stageR.el, this.stageR.sideEl, this.panel.el);
    this.root = h('div', { class: 'room', 'data-layout': this.layout }, h('div', { class: 'room-art', 'aria-hidden': 'true' }), this.headEl, this.creditControl.notice, this.netEl, this.main, this.peekHost);
    this.view.replaceChildren(this.root);
    if (this.paidEntry?.enabled) {
      this.syncPaidEntry();
      this.paidEntrySyncTimer = setInterval(() => this.syncPaidEntry(), 10000);
    }
    this.paintHead(true); this.renderStage(true);
    if (this.netNote) this.netBanner(true, this.netNote, true);
  },
  paintHead(full) {
    if (!this.headEl || !this.alive) return;
    const secs = Math.floor((Date.now() - this.startedAt) / 1000);
    const tstr = `${Math.floor(secs / 3600) ? Math.floor(secs / 3600) + ':' : ''}${String(Math.floor(secs / 60) % 60).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
    if (!full && this.headEl.firstChild) {
      const t = this.headEl.querySelector('.rh-timer'); if (t) t.textContent = tstr;
      const rec = this.anyoneRecording();
      const recEl = this.headEl.querySelector('.rh-rec'); if (recEl) recEl.hidden = !rec;
      this.headEl.querySelector('.rh-count').textContent = this.peopleMap.size;
      this.headEl.querySelector('.rh-lock').hidden = !this.security.locked;
      const cams = this.headEl.querySelector('.rh-cams'); if (cams) { cams.hidden = !this.stageR.screens().length; cams.classList.toggle('on', this.stageR.pick === 'cameras'); }
      this.headEl.querySelectorAll('[data-lay]').forEach((b) => b.classList.toggle('on', b.dataset.lay === this.layout));
      this.root.dataset.layout = this.layout;
      const mutedEl = this.headEl.querySelector('.rh-call-muted'); if (mutedEl) mutedEl.hidden = !this.callMuted;
      const spk = this.headEl.querySelector('.rh-spk');
      if (spk) {
        spk.innerHTML = icon(this.callMuted ? 'volumeOff' : 'volume', { size: 18 });
        spk.classList.toggle('off', !!this.callMuted);
        const tip = this.callMuted ? 'Unmute call audio' : 'Mute call audio';
        spk.dataset.tip = tip; spk.setAttribute('aria-label', tip);
      }
      syncChrome(this);
      return;
    }
    const lay = (l, ic, tip) => h('button', { class: 'seg-b', 'data-lay': l, 'data-group': 'media', 'data-tip': tip, type: 'button', onclick: () => this.setLayout(l), html: icon(ic, { size: 20 }) });
    this.headEl.replaceChildren(
      h('div', { class: 'rh-info' },
      h('a', { class: 'rh-logo', href: '/', 'aria-label': '1venue home', onclick: (e) => { e.preventDefault(); this.leave(); }, html: LOGO(26) }),
      h('div', { class: 'rh-title' }, h('b', { class: 'ellipsis' }, this.roomName), h('div', { class: 'tiny muted row gap-xs' }, h('span', { class: 'rh-timer' }, tstr), '·', h('button', { class: 'linkish', type: 'button', 'data-tip': 'Copy room code', 'data-group': 'people', onclick: () => copy(location.origin + '/' + fmtCode(this.code)).then(() => toast('Link copied', { icon: 'link' })) }, fmtCode(this.code)))),
      h('span', { class: 'pill rec rh-rec', hidden: !this.anyoneRecording() }, h('i', { class: 'rec-dot' }), 'Recording'),
      h('span', { class: 'pill rh-call-muted', hidden: !this.callMuted }, 'Call muted'),
      h('span', { class: 'pill rh-lock', 'data-group': 'admin', hidden: true, html: icon('lock', { size: 13 }) })),
      h('div', { class: 'grow' }),
      h('div', { class: 'rh-controls' },
      this.creditControl.badge,
      h('div', { class: 'seg rh-lay hide-sm' }, lay('grid', 'grid', 'Grid'), lay('spotlight', 'spotlight', 'Spotlight'), lay('speaker', 'speaker', 'Speaker'), lay('screenshare', 'screen', 'Screenshare')),
      h('button', { class: 'icon-btn rh-cams', 'data-group': 'media', 'data-tip': 'Cameras on the big screen', 'aria-label': 'Cameras', type: 'button', hidden: true, onclick: () => this.stageR.setPick(this.stageR.pick === 'cameras' ? null : 'cameras'), html: icon('video', { size: 16 }) }),
      h('button', { class: 'pill rh-people', 'data-group': 'people', 'data-tip': 'People', type: 'button', onclick: () => this.panel.toggle('people'), html: icon('users', { size: 14 }) + '<span class="rh-count"></span>' }),
      ibtn(this.callMuted ? 'volumeOff' : 'volume', this.callMuted ? 'Unmute call audio' : 'Mute call audio', () => this.toggleCallAudio(), { group: 'media', cls: 'rh-spk' + (this.callMuted ? ' off' : '') }),
      ibtn('userPlus', 'Invite', () => this.invite(), { group: 'people', cls: 'rh-invite hide-xs' }),
      this.bellBtn = h('button', { class: 'icon-btn rh-bell', 'data-tip': 'Activity', type: 'button', onclick: () => this.openActivity(), html: icon('bell', { size: 16 }) + '<em class="badge rh-bell-badge"></em>' }),
      ibtn('pip', 'Picture-in-Picture', () => this.popOutMeeting(), { group: 'media', cls: 'rh-pip', kbd: 'O' }),
      this.menuBtn = h('button', { class: 'icon-btn rh-menu', 'data-group': 'nav', 'data-tip': 'Meeting menu', 'aria-label': 'Meeting menu', 'aria-haspopup': 'menu', type: 'button', onclick: () => this.openRoomMenu(), html: icon('menu', { size: 19 }) }),
      ibtn('phoneOff', 'Leave', () => this.leaveMenu(), { group: 'danger', cls: 'danger' })));
    this.paintHead(); this.updateBell && this.updateBell();
  },
  openRoomMenu() {
    const layouts = [
      ['grid', 'Grid view', 'grid'],
      ['spotlight', 'Spotlight view', 'spotlight'],
      ['speaker', 'Speaker view', 'speaker'],
      ['screenshare', 'Screenshare view', 'screen'],
    ];
    menu(this.menuBtn, [
      ...layouts.map(([layout, label, ic]) => ({
        label,
        icon: ic,
        group: 'media',
        hint: this.layout === layout ? 'Current' : '',
        run: () => this.setLayout(layout),
      })),
      '-',
      this.stageR.screens().length ? {
        label: 'Cameras on the big screen',
        icon: 'video',
        group: 'media',
        run: () => this.stageR.setPick(this.stageR.pick === 'cameras' ? null : 'cameras'),
      } : null,
      { label: `People (${this.peopleMap.size})`, icon: 'users', group: 'people', run: () => this.panel.toggle('people') },
      { label: 'Invite people', icon: 'userPlus', group: 'people', run: () => this.invite() },
      { label: this.callMuted ? 'Unmute call audio' : 'Mute call audio', icon: this.callMuted ? 'volumeOff' : 'volume', group: 'media', run: () => this.toggleCallAudio() },
      { label: 'Picture-in-Picture', icon: 'pip', group: 'media', kbd: 'O', run: () => this.popOutMeeting() },
      { label: 'Fullscreen', icon: 'maximize', group: 'media', run: () => this.fullscreen() },
    ].filter(Boolean));
  },
  netBanner(on, text = 'Reconnecting…', sticky = false) {
    if (!this.netEl) return;
    this.netEl.hidden = !on; if (on) this.netEl.replaceChildren(h('span', { html: icon(sticky ? 'info' : 'wifi', { size: 15 }) }), h('span', null, text), sticky ? h('button', { class: 'linkish', onclick: () => { this.netEl.hidden = true; } }, 'Dismiss') : h('span', { class: 'dots-loader sm' }, h('i'), h('i'), h('i')));
  },
  peek(title, text, onClick) {
    if (!this.peekHost) return;
    const el = h('button', { class: 'peek', type: 'button', onclick: () => { el.remove(); onClick ? onClick() : this.panel.open('chat'); } }, h('b', null, title), h('span', { class: 'ellipsis' }, String(text).slice(0, 120)));
    this.peekHost.append(el); while (this.peekHost.children.length > 2) this.peekHost.firstChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, 4200);
  },
  ring(from) {
    if (this.ringEl) return;
    let n = 0; const tone = setInterval(() => { chime(n++ % 2 ? 660 : 880, 0.18); if (n > 10) stop(); }, 700);
    const stop = () => { clearInterval(tone); this.ringEl && this.ringEl.remove(); this.ringEl = null; };
    this.ringEl = h('div', { class: 'ring-overlay', onclick: stop }, h('div', { class: 'ring-card' }, h('span', { class: 'ring-ico', html: icon('bellRing', { size: 34 }) }), h('b', null, `${from || 'The host'} is calling you`), h('button', { class: 'btn primary', onclick: stop }, 'I’m here')));
    this.root.append(this.ringEl); navigator.vibrate && navigator.vibrate([200, 100, 200]);
  },
  invite() {
    const link = location.origin + '/' + fmtCode(this.code) + (this.inviteKey && this.security.requireInviteKey ? '?key=' + this.inviteKey : '');
    const dark = document.documentElement.dataset.theme === 'dark';
    const qr = `/api/qr.svg?text=${encodeURIComponent(link)}&title=${encodeURIComponent(this.roomName)}&subtitle=${encodeURIComponent(fmtCode(this.code))}${dark ? '&dark=1' : ''}`;
    const s = sheet({ title: 'Invite people', icon: 'userPlus', group: 'people' });
    const share = navigator.share ? h('button', { class: 'btn', 'data-group': 'social', onclick: () => navigator.share({ title: this.roomName, text: `Join me on 1venue: ${this.roomName}`, url: link }).catch(() => {}), html: icon('share', { size: 16 }) + 'Share' }) : null;
    s.body.append(h('div', { class: 'stack' },
      h('div', { class: 'invite-link' }, h('input', { class: 'input', readonly: true, value: link, onclick: (e) => e.target.select() }), h('button', { class: 'btn primary', 'data-group': 'people', onclick: () => copy(link).then(() => toast('Invite link copied', { icon: 'check' })), html: icon('copy', { size: 16 }) + 'Copy' })),
      h('div', { class: 'qr-wrap' }, h('img', { src: qr, alt: 'Room QR code', style: { width: '100%', maxWidth: '300px' } })),
      h('div', { class: 'row gap-s center wrap' }, share, h('a', { class: 'btn', href: qr + '&download=1', download: `1venue-${this.code}.svg`, html: icon('download', { size: 16 }) + 'QR' }),
        h('button', { class: 'btn', 'data-group': 'content', onclick: () => import('../pages/event.js').then((m) => m.qrMaker(link)), html: icon('palette', { size: 16 }) + 'Customise QR' }),
        this.isMod() ? h('button', { class: 'btn', 'data-group': 'people', onclick: () => { this.send('ring-all', {}); toast('Ringing everyone', { icon: 'bellRing' }); }, html: icon('bellRing', { size: 16 }) + 'Ring all' }) : null),
      h('p', { class: 'tiny muted center' }, `Room code ${fmtCode(this.code)} - anyone can type it in the search bar to join.`)));
  },
  async deviceSheet(after) {
    const s = sheet({ title: 'Audio & video devices', icon: 'headphones', group: 'media' });
    const list = await listDevices().catch(() => ({}));
    const prefs = devicePrefs();
    const applyOut = (id) => { lsSet('venue.speaker', id); saveDevicePref('audiooutput', id); this.audioEls && this.audioEls.forEach((a) => a.setSinkId && a.setSinkId(id).catch(() => {})); };
    const sel = (kind, label, items) => {
      const select = h('select', { class: 'input', onchange: async (e) => { if (kind === 'audiooutput') applyOut(e.target.value); else { try { await this.media?.switchDevice(kind, e.target.value); } catch (err) { toastErr(err); } } after && after(); } },
        (items || []).map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === (kind === 'audiooutput' ? lsGet('venue.speaker', '') : prefs[kind]) }, optionLabel(d) || d.label || `${label} ${i + 1}`)));
      const tryB = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
        const cur = select.value;
        const next = await tryNext(kind, cur);
        if (!next) return toast('No other working ' + label.toLowerCase() + ' found', { icon: 'alert' });
        select.value = next.deviceId;
        if (kind === 'audiooutput') { applyOut(next.deviceId); return playTestSound(next.deviceId); }
        try { await this.media?.switchDevice(kind, next.deviceId); } catch (err) { toastErr(err); }
        after && after();
      } }, 'Try next');
      return h('div', { class: 'pj-dev-row' }, h('label', { class: 'field grow' }, h('span', { class: 'lbl' }, label), select), tryB);
    };
    s.body.append(h('div', { class: 'stack' }, sel('audioinput', 'Microphone', list.audioinput), sel('videoinput', 'Camera', list.videoinput), list.audiooutput && list.audiooutput.length ? h('div', { class: 'stack gap-s' }, sel('audiooutput', 'Speaker', list.audiooutput), h('button', { class: 'btn', type: 'button', onclick: () => playTestSound(lsGet('venue.speaker', '')) }, 'Play test sound')) : null,
      h('label', { class: 'switch-row' }, h('span', { class: 'grow' }, 'Mirror my camera'), h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: this.mirror, onchange: (e) => { this.mirror = e.target.checked; lsSet('venue.mirror', this.mirror); this.stageR?.paintAll(); } }), h('span'))),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Screen share quality'), h('select', { class: 'input', onchange: (e) => lsSet('venue.shareQuality', e.target.value) }, [['auto', 'Auto (balanced)'], ['text', 'Sharp text & slides'], ['motion', 'Smooth video']].map(([v, l]) => h('option', { value: v, selected: lsGet('venue.shareQuality', 'auto') === v }, l))))));
  },

  /* boards / timeline / breakouts */
  openMyBoard() { this.stageView = this.stageView === 'my-board' ? null : 'my-board'; this.renderStage(true); refreshBar(); },
  openTeamBoard() { this.stageView = this.stageView === 'team-board' ? null : 'team-board'; this.renderStage(true); refreshBar(); },
  viewBoard(ownerId) { this.send('pboard-view', { ownerId }); this.stageView = 'pboard:' + ownerId; this.renderStage(true); this.panel.isOpen() && this.isMobile && this.panel.close(); },
  shareBoard(on) { this.boardSharing = on; this.send('pboard-share', { on }); if (on) this.send('pboard-frame', this.boardFrame()); toast(on ? 'Your board is now viewable by others' : 'Board is private again', { icon: on ? 'eye' : 'eyeOff', group: 'content' }); this.panel.refresh(); },
  snapshotToTimeline() {
    const root = this.stageR && this.stageR.el;
    if (!root) return toast('Nothing visual to snapshot yet', { icon: 'camera' });
    const videos = [...root.querySelectorAll('video')].filter((v) => v.videoWidth > 0 && v.readyState >= 2);
    const v = videos.find((x) => x.closest('.tile.screen, .present')) || videos[0];
    let canvas;
    if (v) {
      const sc = Math.min(1, 1280 / v.videoWidth);
      canvas = h('canvas', { width: Math.round(v.videoWidth * sc), height: Math.round(v.videoHeight * sc) });
      canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    } else {
      const c = root.querySelector('.present canvas, canvas');
      if (c && c.width) {
        const sc = Math.min(1, 1280 / c.width);
        canvas = h('canvas', { width: Math.round(c.width * sc), height: Math.round(c.height * sc) });
        const g = canvas.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.drawImage(c, 0, 0, canvas.width, canvas.height);
      }
    }
    if (!canvas) return toast('Nothing visual to snapshot yet - share a screen or open a board', { icon: 'camera' });
    let dataUrl;
    try { dataUrl = canvas.toDataURL('image/jpeg', 0.72); } catch (e) { return toast('Could not capture that frame', { icon: 'alert' }); }
    if (!dataUrl || dataUrl.length < 100) return toast('Capture was empty', { icon: 'alert' });
    this.send('screen-timeline-add', { item: { dataUrl, title: (this.content?.title || 'Snapshot') + ' · ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } });
    toast('Added to the timeline', { icon: 'timeline', group: 'content' });
  },
  shareCardToTimeline(kind, item) {
    const canvas = document.createElement('canvas');
    canvas.width = 960; canvas.height = 540;
    const g = canvas.getContext('2d');
    g.fillStyle = '#0f172a'; g.fillRect(0, 0, 960, 540);
    g.fillStyle = '#38bdf8'; g.font = 'bold 28px system-ui, sans-serif';
    g.fillText(kind === 'poll' ? 'POLL' : 'Q&A', 48, 70);
    g.fillStyle = '#f8fafc'; g.font = 'bold 36px system-ui, sans-serif';
    const title = (kind === 'poll' ? item.question : item.body) || 'Shared item';
    const wrap = (text, max) => {
      const words = String(text).split(/\s+/); const lines = []; let line = '';
      for (const w of words) { const test = line ? line + ' ' + w : w; if (g.measureText(test).width > max) { lines.push(line); line = w; } else line = test; }
      if (line) lines.push(line); return lines.slice(0, 6);
    };
    wrap(title, 860).forEach((ln, i) => g.fillText(ln, 48, 140 + i * 48));
    if (kind === 'poll' && item.options) {
      g.font = '24px system-ui, sans-serif'; g.fillStyle = '#cbd5e1';
      item.options.slice(0, 5).forEach((o, i) => g.fillText('• ' + o, 48, 360 + i * 36));
    }
    let dataUrl;
    try { dataUrl = canvas.toDataURL('image/jpeg', 0.8); } catch { return toast('Could not share', { icon: 'alert' }); }
    this.send('screen-timeline-add', { item: { dataUrl, title: (kind === 'poll' ? 'Poll: ' : 'Q&A: ') + title.slice(0, 80) } });
    toast('Shared to the timeline', { icon: 'timeline', group: 'content' });
  },
  async joinBreakout(room) { this.breakoutRoom = room ? (room.livekitRoom || room.id) : null; this.root.dataset.breakout = room ? room.name : ''; await this.reconnectMedia(true); toast(room ? `You’re in ${room.name}` : 'Main room', { icon: 'split', group: 'people' }); },
  /* leaving */
  leaveMenu() {
    if (!this.isMod() || this.me.role !== 'host') return this.leave();
    const s = sheet({ title: 'Leave the room?', icon: 'phoneOff', group: 'danger' });
    s.body.append(h('div', { class: 'stack' }, h('button', { class: 'btn block', onclick: () => { s.close(); this.leave(); }, html: icon('logout', { size: 16 }) + 'Leave (room stays open)' }),
      h('button', { class: 'btn danger block', onclick: () => { s.close(); this.endForAll(); }, html: icon('phoneOff', { size: 16 }) + 'End for everyone' })));
  },
  async endForAll() {
    if (!await confirmDlg('End the session for everyone? Transcripts and summaries will be saved.', { ok: 'End session', danger: true })) return;
    this.endingUntil = Date.now() + 10000;
    this.send('end-meeting', {});
  },
  async leave() {
    if (!(await confirmDlg('Leave this meeting? You will be disconnected from the call. You can rejoin while it is still active.', { ok: 'Leave meeting', danger: true }))) return;
    this._leaving = true;
    if (this.recorder.state !== 'idle') { this.announceRecording(false); this.recorder.stop(); await new Promise((r) => setTimeout(r, 600)); }
    api('/api/leave', { method: 'POST', body: { code: this.code, participantId: this.me.id, wsCredential: this.wsCredential } }).catch(() => {});
    const s = roomsStore(); delete s[this.code]; localStorage.setItem('venue.rooms', JSON.stringify(s));
    this.destroy(); navigate(state.user ? '/dashboard' : '/'); setTimeout(() => maybeShowBanner('after-room'), 1200);
  },
  ended(m) {
    if (!this.alive) return;
    this._leaving = true;
    const openWallet = m.reason === 'credits-exhausted' && this.me?.role === 'host';
    if (this.recorder.state !== 'idle') {
      this.announceRecording(false);
      if (m.historyId && !openWallet) this.recorder.stopForSession(m.historyId);
      else this.recorder.stop();
    }
    const s = roomsStore(); delete s[this.code]; localStorage.setItem('venue.rooms', JSON.stringify(s));
    this.destroy();
    refreshCredits();
    const creditEnded = m.reason === 'credits-exhausted' || m.reason === 'credits-required';
    toast(endNotice(m, this.me?.role === 'host'), { icon: 'phoneOff', ms: creditEnded ? 12000 : 9000 });
    if (openWallet) { navigate('/wallet'); return; }
    navigate(m.historyId ? '/session/' + m.historyId : m.eventSlug ? '/e/' + m.eventSlug : '/'); setTimeout(() => maybeShowBanner('after-room'), 1500);
  },
  kicked(m) {
    this._leaving = true;
    this.destroy();
    this.view.replaceChildren(h('div', { class: 'waiting' }, h('span', { class: 'ico-tile lg', 'data-group': 'danger', html: icon('userX', { size: 30 }) }), h('h2', null, 'You were removed from the room'), h('p', { class: 'muted' }, m.byName ? `Removed by ${m.byName}` : ''), m.paidUsage ? h('p', { class: 'small muted' }, 'Billing for your time has stopped. You were not charged for the time after you left.') : m.paidEntryRefundPending ? h('p', { class: 'small muted' }, 'If you stay out, the unused portion of your advertised time will be refunded after the meeting ends. If the host accepts you again, your original payment covers rejoining.') : null, h('a', { class: 'btn primary', href: '/' }, 'Back home')));
  },
  destroy() {
    if (!this.alive) return; this.alive = false;
    releaseSession(this);
    if (this._visPip) document.removeEventListener('visibilitychange', this._visPip);
    this.stopDeviceWatch && this.stopDeviceWatch();
    if (this.onCameraDeviceChange) navigator.mediaDevices?.removeEventListener?.('devicechange', this.onCameraDeviceChange);
    this.creditControl?.unsubscribe();
    this.cleanupPrejoin && this.cleanupPrejoin();
    this.prejoinInputs?.forEach((track) => track.stop());
    this.prejoinInputs = null;
    clearInterval(this.tick); clearInterval(this.billingSyncTimer); clearInterval(this.paidEntrySyncTimer); window.removeEventListener('keydown', this.onKey); window.removeEventListener('pagehide', this.onUnload); window.removeEventListener('resize', this.onResize);
    try { this.ws && this.ws.close(); } catch { /* */ }
    this.captioner && this.captioner.stop(); this.media && this.media.disconnect().catch(() => {});
    setRoomBridge(null);
    unregisterCommands('room');
    if (this.onFsChange) { document.removeEventListener('fullscreenchange', this.onFsChange); document.documentElement.classList.remove('room-fs'); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }
    this.stopShareEl && this.stopShareEl.remove();
  },
  /* keyboard */
  shortcut(e) {
    const tag = document.activeElement?.tagName; if (/INPUT|TEXTAREA|SELECT/.test(tag) || document.activeElement?.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    // O is the site-wide pop-out key (see pip-hotkey.js). Leave it alone so it never clashes with People (P).
    if (k === 'o') return;
    const map = { m: () => this.toggleMic(), v: () => this.toggleCam(), s: () => this.toggleShare(), h: () => this.raiseHand(), c: () => this.panel.toggle('chat'), p: () => this.panel.toggle('people'), e: () => this.panel.toggle('engage'), t: () => this.panel.toggle('tools'), g: () => this.cycleLayout(1), f: () => this.fullscreen(), i: () => this.invite() };
    if (map[k]) { e.preventDefault(); map[k](); }
  },
  popOutMeeting(reason = 'command') {
    return startAutoPip(this, reason);
  },
  // Fullscreen the whole page (not just .room): keeps the soft site background, the top rail and the
  // dynamic search / command bar, plus menus & toasts that live on <body>. CSS pads it (html.room-fs).
  fullscreen() {
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
    const de = document.documentElement;
    if (de.requestFullscreen) de.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    if (!this.onFsChange) { this.onFsChange = () => document.documentElement.classList.toggle('room-fs', !!document.fullscreenElement && this.alive); document.addEventListener('fullscreenchange', this.onFsChange); }
  },
  /** Ask before ending a screenshare (S / toolbar) so a stray key doesn't cut the presentation. */
  canControlContent() { const c = this.content; return !!c && (c.ownerId === this.me.id || c.remoteHolderId === this.me.id); },
  setContentPage(page) {
    const c = this.content;
    if (!this.canControlContent() || (c.type !== 'slides' && c.type !== 'doc')) return;
    page = Math.max(1, Math.min(c.type === 'doc' ? c.pageCount || 1 : c.pages.length, Math.round(Number(page)) || 1));
    this.send('content-update', { page });
    // The server doesn't echo doc updates back to the presenter (scroll would bounce), so turn the page here.
    if (c.type === 'doc' && page !== c.page) {
      this.content = { ...c, page, scroll: null };
      if (this.applyPage) this.applyPage(page);
      if (this.panel && this.panel.refresh) this.panel.refresh('tools');
    }
  },
  /** Replace slide pages live (add/remove/reorder) without stopping the share. */
  setContentPages(pages, { page } = {}) {
    const c = this.content;
    if (!this.canControlContent() || c.type !== 'slides') return;
    const list = (Array.isArray(pages) ? pages : []).filter((u) => typeof u === 'string' && /^(\/files\/|https:\/\/)/.test(u)).slice(0, 200); // server re-checks (local /files/ or the R2 public URL)
    if (!list.length) return toast('Keep at least one image in the deck', { icon: 'alert' });
    const nextPage = page != null ? page : Math.min(c.page || 1, list.length);
    this.send('content-update', { pages: list, page: nextPage });
  },
  toggleSlideshow(on) {
    if (this.canControlContent() && this.content.type === 'slides') this.send('content-update', { slideshow: !!on });
  },
  confirmStopContent() {
    if (this.stopContentEl) return;
    const close = (stop) => { document.removeEventListener('keydown', key, true); this.stopContentEl && this.stopContentEl.remove(); this.stopContentEl = null; if (stop) this.send('content-stop', {}); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(true); } };
    const ok = h('button', { class: 'btn danger', type: 'button', onclick: () => close(true), html: icon('stop', { size: 16 }) + '<span>Stop presenting</span>' });
    this.stopContentEl = h('div', { class: 'share-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Stop presenting?', onclick: (e) => { if (e.target === this.stopContentEl) close(false); } },
      h('div', { class: 'share-confirm-card' }, h('span', { class: 'sc-ic', html: icon('presentation', { size: 22 }) }), h('b', null, 'Stop presenting?'), h('p', { class: 'muted small' }, 'Everyone will stop seeing this content.'),
        h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => close(false) }, 'Keep presenting'), ok)));
    document.body.append(this.stopContentEl); document.addEventListener('keydown', key, true); setTimeout(() => ok.focus(), 30);
  },
  openActivity() {
    const items = [];
    if (this.unread.chat) items.push({ label: this.unread.chat + ' new chat', icon: 'chat', run: () => this.panel.open('chat') });
    if (this.unread.dm) items.push({ label: this.unread.dm + ' new direct', icon: 'chat', run: () => this.panel.open('chat') });
    if (this.unread.engage) items.push({ label: this.unread.engage + ' new poll/Q&A', icon: 'poll', run: () => this.panel.open('engage') });
    if (this.unread.comments) items.push({ label: this.unread.comments + ' new comments', icon: 'heart', run: () => this.panel.open('engage') });
    if (this.waiting && this.waiting.length && this.isMod()) items.push({ label: this.waiting.length + ' waiting', icon: 'users', run: () => this.panel.open('people') });
    if (!items.length) items.push({ label: 'No new activity', icon: 'check', run: () => {} });
    import('../ui.js').then(({ menu }) => menu(this.bellBtn, items));
  },
  updateBell() {
    if (!this.bellBtn) return;
    const n = (this.unread.chat || 0) + (this.unread.dm || 0) + (this.unread.engage || 0) + (this.unread.comments || 0) + (this.isMod() ? (this.waiting || []).length : 0);
    const b = this.bellBtn.querySelector('.rh-bell-badge');
    if (b) { b.classList.toggle('on', n > 0); b.textContent = n > 99 ? '99+' : String(n); }
  },
  confirmStopShare() {
    if (this.stopShareEl) return;
    const close = (stop) => { document.removeEventListener('keydown', key, true); this.stopShareEl && this.stopShareEl.remove(); this.stopShareEl = null; if (stop) this.toggleShare(false); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(true); } else if (e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); } };
    const ok = h('button', { class: 'btn danger', type: 'button', onclick: () => close(true), html: icon('screenOff', { size: 16 }) + '<span>End screenshare</span>' });
    this.stopShareEl = h('div', { class: 'share-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'End screenshare?', onclick: (e) => { if (e.target === this.stopShareEl) close(false); } },
      h('div', { class: 'share-confirm-card' }, h('span', { class: 'sc-ic', html: icon('screen', { size: 22 }) }), h('b', null, 'End screenshare?'), h('p', { class: 'muted small' }, 'Everyone will stop seeing your screen.'),
        h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => close(false) }, 'Keep sharing'), ok)));
    document.body.append(this.stopShareEl); document.addEventListener('keydown', key, true); setTimeout(() => ok.focus(), 30);
  },
});

/* ======================================================================= the footer bar = the dock */
Object.assign(Room.prototype, {
  registerCmds() {
    const R = this;
    const mod = () => R.isMod(), host = () => R.me.role === 'host';
    const tool = (id) => () => R.panel.open('tools', id);
    const cmds = [
      { id: 'r-mic', label: 'Microphone on/off', short: () => (R.media.mic ? 'Mute' : 'Unmute'), icon: () => (R.media.mic ? 'mic' : 'micOff'), group: 'media', kbd: 'M', active: () => R.media.mic, keywords: 'mute unmute audio voice talk sound', run: () => R.toggleMic() },
      { id: 'r-cam', label: 'Camera on/off', short: () => (R.media.cam ? 'Stop video' : 'Video'), icon: () => (R.media.cam ? 'video' : 'videoOff'), group: 'media', kbd: 'V', active: () => R.media.cam, keywords: 'camera webcam face video', run: () => R.toggleCam() },
      { id: 'r-switch-camera', label: 'Switch camera', short: 'Flip camera', icon: 'cameraSwitch', group: 'media',
        when: () => R.cameraSwitchOnMobile && !!R.media.nextCamera(R.cameraDevices || []),
        keywords: 'flip switch front back rear camera', run: () => R.switchCamera() },
      { id: 'r-spk', label: 'Mute call audio', short: () => (R.callMuted ? 'Call muted' : 'Mute call'), icon: () => (R.callMuted ? 'volumeOff' : 'volume'), group: 'media', active: () => !!R.callMuted, keywords: 'speaker volume mute call audio listen headphone deafen', run: () => R.toggleCallAudio() },
      { id: 'r-share', label: 'Share screen', short: () => (R.media.sharing ? 'Stop share' : 'Share'), icon: () => (R.media.sharing ? 'screenOff' : 'screen'), group: 'media', kbd: 'S', active: () => R.media.sharing, keywords: 'present screen share display slides', when: () => !R.stage.enabled || R.isSpeaker(R.me.id), run: () => R.toggleShare() },
      { id: 'r-hand', label: 'Raise hand / request to speak', short: () => (R.stage.enabled && !R.isSpeaker(R.me.id) ? ((R.stage.requests || []).some((q) => q.id === R.me.id) ? 'Queued' : 'Ask to speak') : R.meP()?.handRaised ? 'Lower' : 'Hand'), icon: () => (R.stage.enabled && !R.isSpeaker(R.me.id) ? 'stage' : 'hand'), group: 'engage', kbd: 'H', active: () => !!R.meP()?.handRaised || (R.stage.requests || []).some((q) => q.id === R.me.id), keywords: 'raise hand question speak stage queue mic request', run: () => R.raiseHand() },
      { id: 'r-react', label: 'React', short: 'React', icon: 'smile', group: 'engage', keywords: 'emoji reaction clap love like', run: () => R.reactMenu() },
      { id: 'r-again', label: () => `Send ${R.lastEmoji()} again`, tip: () => `Send ${R.lastEmoji()} again`, short: 'Again', glyph: () => R.lastEmoji(), group: 'engage', keywords: 'emoji again repeat last reaction', run: () => R.react(R.lastEmoji()) },
      { id: 'r-chat', label: 'Chat', short: () => 'Chat' + (R.unread.chat + R.unread.dm ? ` ·${R.unread.chat + R.unread.dm}` : ''), icon: 'chat', group: 'social', kbd: 'C', active: () => R.panel.tab === 'chat', keywords: 'message talk dm private group', run: () => R.panel.toggle('chat') },
      { id: 'r-people', label: 'People', short: () => `People ${R.peopleMap.size}`, icon: 'users', group: 'people', kbd: 'P', active: () => R.panel.tab === 'people', keywords: 'participants attendees roster waiting audience speakers', run: () => R.panel.toggle('people') },
      { id: 'r-engage', label: 'Polls, Q&A & comments', short: () => 'Engage' + (R.unread.engage ? ` ·${R.unread.engage}` : ''), icon: 'poll', group: 'engage', kbd: 'E', active: () => R.panel.tab === 'engage', keywords: 'engage engagement poll vote question qa comments feed', run: () => R.panel.toggle('engage') },
      { id: 'r-tools', label: 'Tools', short: 'Tools', icon: 'wand', group: 'content', kbd: 'T', active: () => R.panel.tab === 'tools', keywords: 'tools bible quran scripture captions ai board record more', run: () => R.panel.toggle('tools') },
      { id: 'r-layout', label: 'Change layout', short: () => ({ grid: 'Grid', spotlight: 'Spotlight', speaker: 'Speaker' }[R.layout]), icon: () => ({ grid: 'grid', spotlight: 'spotlight', speaker: 'speaker' }[R.layout]), group: 'media', kbd: 'G', keywords: 'view layout grid spotlight speaker gallery tiles', run: () => R.cycleLayout(1) },
      { id: 'r-force-view', label: () => (R.security?.forceLayout ? 'Stop forcing audience view' : 'Force audience view'), short: () => (R.security?.forceLayout ? 'Unforce view' : 'Force view'), icon: 'lock', group: 'admin', keywords: 'force audience view layout lock grid speaker screenshare everyone follows host forced view', when: () => mod(), active: () => !!R.security?.forceLayout, run: () => {
        const on = !R.security?.forceLayout;
        R.send('update-security', { settings: { forceLayout: on } });
        if (on) R.send('force-layout', { layout: R.layout, presentKey: R.stageR?.presentKey || null, pick: R.stageR?.pick || null });
        toast(on ? 'Audience view locked to yours' : 'Audience can choose their own view', { icon: 'lock', group: 'admin' });
      } },
      { id: 'r-more', label: 'More', short: 'More', icon: 'more', group: 'nav', keywords: 'more menu options', run: () => R.moreMenu() },
      { id: 'r-leave', label: 'Leave room', short: 'Leave', icon: 'phoneOff', group: 'danger', keywords: 'leave exit hang up quit end', run: () => R.leaveMenu() },
      // searchable
      { id: 'r-grid', label: 'Grid view', icon: 'grid', group: 'media', keywords: 'gallery tiles everyone', run: () => R.setLayout('grid') },
      { id: 'r-spot', label: 'Spotlight view', icon: 'spotlight', group: 'media', keywords: 'focus big pin', run: () => R.setLayout('spotlight') },
      { id: 'r-speaker', label: 'Speaker view', icon: 'speaker', group: 'media', keywords: 'active speaker talking', run: () => R.setLayout('speaker') },
      { id: 'r-captions', label: 'Live captions & transcript', icon: 'captions', group: 'content', keywords: 'subtitles cc transcript speech text stt transcription yoruba igbo hausa pidgin', run: () => { if (!R.captioner.on) R.captioner.start(); R.panel.open('tools', 'captions'); } },
      { id: 'r-cc-toggle', label: 'Show/hide captions overlay', icon: 'captions', group: 'content', keywords: 'subtitles hide show', run: () => R.setShowCaptions(!R.showCaptions) },
      { id: 'r-record', label: 'Record on this device', icon: 'record', group: 'media', keywords: 'record recording save video audio capture', run: tool('record') },
      { id: 'r-pip', label: 'Picture-in-Picture', short: 'PiP', icon: 'pip', group: 'media', kbd: 'O', keywords: 'pip float mini window popout', run: () => R.popOutMeeting() },
      { id: 'r-invite', label: 'Invite people / QR code', icon: 'qr', group: 'people', kbd: 'I', keywords: 'invite link share qr code add people', run: () => R.invite() },
      { id: 'r-copy', label: 'Copy room link', icon: 'link', group: 'people', keywords: 'copy link url code', run: () => copy(location.origin + '/' + fmtCode(R.code)).then(() => toast('Link copied', { icon: 'link' })) },
      { id: 'r-bible', label: 'Bible', icon: 'bookOpen', group: 'faith', keywords: 'bible scripture verse kjv web passage sermon john psalm', run: tool('bible') },
      { id: 'r-quran', label: 'Qur’an', icon: 'book', group: 'faith', keywords: 'quran qur’an koran surah ayah islam scripture verse', run: tool('quran') },
      { id: 'r-poll', label: 'Create a poll', icon: 'poll', group: 'engage', keywords: 'poll vote survey', run: () => R.panel.open('engage', 'polls') },
      { id: 'r-qa', label: 'Q&A', icon: 'question', group: 'engage', keywords: 'questions ask qa', run: () => R.panel.open('engage', 'qa') },
      { id: 'r-comments', label: 'Comments', icon: 'chats', group: 'social', keywords: 'comments feed social reply like', run: () => R.panel.open('engage', 'comments') },
      { id: 'r-myboard', label: 'My whiteboard', icon: 'pen', group: 'content', active: () => R.stageView === 'my-board', keywords: 'whiteboard draw sketch personal board notes', run: () => R.openMyBoard() },
      { id: 'r-teamboard', label: 'Team whiteboard', icon: 'board', group: 'content', active: () => R.stageView === 'team-board', keywords: 'shared whiteboard collaborate draw', run: () => R.openTeamBoard() },
      { id: 'r-boards', label: 'Shared boards', icon: 'eye', group: 'content', keywords: 'view boards others', run: tool('boards') },
      { id: 'r-present', label: 'Present YouTube, slides or an image', icon: 'presentation', group: 'content', keywords: 'present pdf slides youtube watch together image file deck', run: tool('present') },
      { id: 'r-timeline', label: 'Screen timeline', icon: 'timeline', group: 'content', keywords: 'timeline snapshots slides history slideshow', run: tool('timeline') },
      { id: 'r-snap', label: 'Snapshot to timeline', icon: 'camera', group: 'content', keywords: 'screenshot capture snapshot', run: () => R.snapshotToTimeline() },
      { id: 'r-sounds', label: 'Sounds: applause, drum roll, suspense…', icon: 'music', group: 'engage', keywords: 'sounds sound effects sfx applause clap drum roll suspense laugh cheers ding boo crickets tada', run: tool('sounds') },
      { id: 'r-ai', label: 'AI assistant', icon: 'sparkles', group: 'ai', keywords: 'ai ask summary catch up translate assistant gpt', run: tool('ai') },
      { id: 'r-catchup', label: 'AI catch-up: what did I miss?', icon: 'sparkles', group: 'ai', keywords: 'summary recap missed catch up', run: () => R.panel.open('tools', 'ai') },
      { id: 'r-devices', label: 'Audio & video devices', icon: 'headphones', group: 'media', keywords: 'microphone camera speaker device settings input output', run: () => R.deviceSheet() },
      { id: 'r-full', label: 'Full screen', icon: 'maximize', group: 'media', kbd: 'F', keywords: 'fullscreen maximize', run: () => R.fullscreen() },
      { id: 'r-diag', label: 'Connection diagnostics', icon: 'activity', group: 'settings', keywords: 'network quality stats bitrate diagnostics lag', run: tool('diagnostics') },
      { id: 'r-keys', label: 'Keyboard shortcuts', icon: 'keyboard', group: 'settings', keywords: 'shortcuts keys hotkeys', run: tool('shortcuts') },
      { id: 'r-theme', label: 'Toggle dark/light theme', icon: 'moon', group: 'settings', keywords: 'theme dark light mode', run: () => toggleTheme() },
      { id: 'r-activity', label: 'Activity log', icon: 'history', group: 'admin', keywords: 'activity log history events', run: tool('activity') },
      { id: 'r-lock', label: 'Lock / unlock room', icon: () => (R.security.locked ? 'unlock' : 'lock'), group: 'admin', when: mod, keywords: 'lock unlock security', run: () => R.send(R.security.locked ? 'unlock-meeting' : 'lock-meeting', {}) },
      { id: 'r-muteall', label: 'Mute everyone', icon: 'micOff', group: 'admin', when: mod, keywords: 'mute all silence', run: () => R.send('mute-all', {}) },
      { id: 'r-lowerall', label: 'Lower all hands', icon: 'hand', group: 'admin', when: mod, keywords: 'hands clear lower', run: () => R.send('lower-all-hands', {}) },
      { id: 'r-admitall', label: 'Admit everyone waiting', icon: 'userCheck', group: 'admin', when: () => mod() && R.waiting.length > 0, keywords: 'admit waiting lobby', run: () => R.send('admit-all', {}) },
      { id: 'r-security', label: 'Security & permissions', icon: 'shield', group: 'admin', when: mod, keywords: 'security permissions waiting room guests chat lock invite key', run: tool('security') },
      { id: 'r-stagecfg', label: 'Stage & speaker seats', icon: 'stage', group: 'engage', when: mod, keywords: 'stage speakers seats audience webinar', run: () => R.panel.open('people') },
      { id: 'r-breakouts', label: 'Breakout rooms', icon: 'split', group: 'people', keywords: 'breakout groups rooms split', run: tool('breakouts') },
      { id: 'r-ringall', label: 'Ring everyone', icon: 'bellRing', group: 'people', when: mod, keywords: 'ring call notify alert', run: () => R.send('ring-all', {}) },
      { id: 'r-transcript', label: 'Save transcript for summary', icon: 'fileText', group: 'content', when: mod, active: () => R.transcribe, keywords: 'transcript save summary minutes notes', run: () => R.send('transcript-toggle', { on: !R.transcribe }) },
      { id: 'r-gift', label: 'Send a gift', short: 'Gift', icon: 'heart', group: 'engage', when: () => R.me && R.me.role !== 'host', keywords: 'donate tip support host gift credits thank', run: () => openGiftSheet({ eventId: (R.event && R.event.id), meetingCode: R.code }) },
      { id: 'r-end', label: 'End session for everyone', icon: 'phoneOff', group: 'danger', when: host, keywords: 'end close finish stop meeting', run: () => R.endForAll() },
    ];
    registerCommands('room', cmds);
    const by = (id) => cmds.find((c) => c.id === id);
    setBarContext({
      placeholders: ['Search meeting controls…', 'Search people in this meeting…', 'Search scripture and verses…', 'Search sounds and reactions…', 'Search tools and shared content…'],
      pinned: () => ['r-mic', 'r-cam', 'r-switch-camera', 'r-spk', 'r-share', 'r-hand', 'r-react', 'r-again', 'r-chat', 'r-people', 'r-engage', 'r-tools', 'r-layout', 'r-more', 'r-leave'].map(by),
      dynamic: (q) => {
        const out = [];
        const em = q.match(/^(\p{Extended_Pictographic}\uFE0F?)$/u); if (em) out.push({ id: 'dyn-react', label: 'React ' + em[1], glyph: em[1], short: 'React', group: 'engage', run: () => R.react(em[1]) });
        searchSounds(q).forEach((sd) => out.push({ id: 'dyn-snd-' + sd.id, label: `Play ${sd.label} for everyone`, short: sd.label, glyph: sd.emoji, group: 'engage', run: () => R.playRoomSound(sd.id) }));
        if (q.trim().length >= 3 && !/\s/.test(q.trim())) searchEmoji(q.trim(), 4).forEach((e) => out.push({ id: 'dyn-em-' + e, label: `React ${e} (${emojiName(e)})`, short: emojiName(e).split(' ')[0], glyph: e, group: 'engage', run: () => R.react(e) }));
        // Qur'an (typed or spoken "surah al kahf 10"): suggest only; the host taps to open it in the Qur’an tool.
        if (looksLikeQuran(q)) surahCommands(q, loadSurahs(refreshBar), () => {}).slice(0, 3).forEach((c) => out.push({ ...c, id: 'dyn-scr-' + c.id, label: 'Qur’an: ' + c.short, run: () => { R.quranDraft = c.short.split(' · ')[0]; R.panel.open('tools', 'quran'); } }));
        if (/^[1-3]?\s?[a-z]+\.?\s+\d+(:\d+(-\d+)?)?$/i.test(q.trim())) out.push({ id: 'dyn-scr', label: `Bible: ${q.trim()}`, short: q.trim(), icon: 'bookOpen', group: 'faith', run: () => { R.bibleDraft = q.trim(); R.panel.open('tools', 'bible'); } });
        const pp = R.people().filter((p) => p.id !== R.me.id && p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 3);
        pp.forEach((p) => out.push({ id: 'dyn-p' + p.id, label: `Message ${p.name}`, short: p.name, icon: 'user', group: 'people', tail: true, run: () => { R.panel.sub.chat = 'dm'; R.dmWith = p.id; R.focusNext = true; R.panel.open('chat'); } }));
        if (q.trim().length > 2) out.push({ id: 'dyn-say', label: `Send “${q.trim().slice(0, 20)}” to chat`, short: 'Send to chat', icon: 'send', group: 'social', tail: true, run: () => R.send('chat', { text: q.trim() }) });
        return out;
      },
      fallback: (q) => R.send('chat', { text: q }),
    });
  },
  moreMenu() {
    const R = this;
    const s = sheet({ title: 'More', icon: 'more' });
    const it = (ic, label, g, run) => h('button', { class: 'tool-card', 'data-group': g, type: 'button', onclick: () => { s.close(); run(); } }, h('span', { class: 'ico-tile', 'data-group': g, html: icon(ic, { size: 20 }) }), h('b', null, label));
    s.body.append(h('div', { class: 'tool-grid' },
      R.me.role === 'host' && R.paidEntry?.enabled && R.paidEntry.model !== 'usage' ? it('clock', 'Extend 15 minutes · 15 credits', 'wallet', () => R.extendPaidEntry()) : null,
      R.me.role === 'host' && !R.paidEntry?.enabled ? it('wallet', 'Switch to Paid Entry', 'wallet', () => R.enablePaidEntry()) : null,
      it('captions', R.showCaptions ? 'Hide captions overlay' : 'Show captions overlay', 'content', () => { R.setShowCaptions(!R.showCaptions); R.changed(); }),
      R.me.role !== 'host' ? it('heart', 'Send a gift', 'wallet', () => openGiftSheet({ eventId: (R.event && R.event.id), meetingCode: R.code })) : null,
      R.isMod() && R.recorder.state !== 'idle' ? it('download', 'Stop & save recording', 'media', () => { R.announceRecording(false); R.recorder.stop(); }) : null,
      it('record', 'Record', 'media', () => R.panel.open('tools', 'record')),
      it('pip', 'Picture-in-Picture', 'media', () => R.popOutMeeting()),
      it('qr', 'Invite & QR', 'people', () => R.invite()),
      it('pen', 'My board', 'content', () => R.openMyBoard()),
      it('board', 'Team board', 'content', () => R.openTeamBoard()),
      it('bookOpen', 'Bible', 'faith', () => R.panel.open('tools', 'bible')),
      it('book', 'Qur’an', 'faith', () => R.panel.open('tools', 'quran')),
      it('sparkles', 'AI assistant', 'ai', () => R.panel.open('tools', 'ai')),
      it('presentation', 'Present', 'content', () => R.panel.open('tools', 'present')),
      it('timeline', 'Timeline', 'content', () => R.panel.open('tools', 'timeline')),
      it('split', 'Breakouts', 'people', () => R.panel.open('tools', 'breakouts')),
      it('headphones', 'Devices', 'media', () => R.deviceSheet()),
      it('maximize', 'Full screen', 'media', () => R.fullscreen()),
      it('activity', 'Diagnostics', 'settings', () => R.panel.open('tools', 'diagnostics')),
      R.isMod() ? it('shield', 'Security', 'admin', () => R.panel.open('tools', 'security')) : null,
      R.me.role === 'host' ? it('phoneOff', 'End for all', 'danger', () => R.endForAll()) : null));
  },
});
