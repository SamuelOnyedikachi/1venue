// Stage rendering: tiles (grid / spotlight / speaker), presentation area (screen, content, scripture,
// boards, timeline), captions overlay and floating reactions.
import { h, esc, api, avatar, toast, download, confirmDlg, uploadFile, menu } from '../ui.js';
import { state } from '../app.js';
import { icon } from '../icons.js';
import { translationSelect, versesEl, refLabel } from '../pages/bible.js';
import { sharePassageToFeed } from '../passage.js';
import { createBoard, boardToolbar, boardKeys } from '../pages/whiteboard.js';
import { mountYouTube } from './youtube.js';

const I = (n, s = 16) => h('span', { class: 'i', html: icon(n, { size: s }) });

export function createStage(R) {
  const el = h('section', { class: 'stage', 'aria-label': 'Stage' });
  const present = h('div', { class: 'present', hidden: true });
  const tilesEl = h('div', { class: 'tiles' });
  const caps = h('div', { class: 'cap-overlay', 'aria-live': 'polite' });
  const fx = h('div', { class: 'fx-layer', 'aria-hidden': 'true' });
  el.append(present, tilesEl, caps, fx);
  // Cameras the viewer pinned to the sidebar (⋯ → View camera in sidebar). Rendered as a responsive grid.
  const sideEl = h('div', { class: 'cam-side', hidden: true, 'aria-label': 'Pinned cameras' });
  const sideCams = new Map(); // id -> {el, video, track}
  // Viewer's own choice of what fills the spotlight while screens are shared:
  // a sharer's id, 'cameras', or null (auto = keep the current screen, never jump to a newer one).
  let pick = null, autoScreen = null;
  function setPick(v) { pick = v; if (v && v !== 'cameras') autoScreen = v; render(true); }
  const tiles = new Map(); // id -> {el, video, screenEl}
  let presentKey = null, presentCleanup = null;
  let lastSig = '';

  // gestures: swipe to cycle layouts, double-tap to pin
  let sx = null, sy = null;
  el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') return; sx = e.clientX; sy = e.clientY; });
  el.addEventListener('pointerup', (e) => {
    if (sx == null) return; const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 50 && !e.target.closest('.present .board-wrap, iframe, input, .wb, .slides-body, .slide-controls')) R.cycleLayout(dx < 0 ? 1 : -1);
  });

  function tileFor(id, kind = 'camera') {
    const key = kind === 'screen' ? id + ':screen' : id;
    let t = tiles.get(key);
    if (t) return t;
    const video = h('video', { autoplay: true, playsinline: true, muted: true });
    const tile = h('div', { class: `tile${kind === 'screen' ? ' screen' : ''}`, 'data-id': id, ondblclick: () => (kind === 'screen' ? setPick(id) : R.pin(R.pinned === id ? null : id)) },
      h('div', { class: 'tile-av' }), video,
      h('div', { class: 'tile-meta' }, h('span', { class: 'tile-mic' }), h('b', { class: 'tile-name ellipsis' }), h('span', { class: 'tile-q' })),
      h('div', { class: 'tile-badges' }),
      kind === 'screen' ? null : h('button', { class: 'tile-more', type: 'button', 'aria-label': 'More', 'data-tip': 'More', onclick: (e) => { e.stopPropagation(); tileMenu(e.currentTarget, id); }, html: icon('more', { size: 14 }) }));
    // Clicking a sharer's small card puts their screen on the big stage.
    if (kind !== 'screen') tile.addEventListener('click', (e) => { if (e.target.closest('button')) return; const sc = tiles.get(id + ':screen'); if (sc && sc.track) setPick(id); });
    t = { el: tile, video, kind, id, track: null };
    tiles.set(key, t);
    return t;
  }
  function paintTile(t) {
    const p = R.p(t.id) || (t.id === R.me.id ? R.me : { name: 'Guest' });
    const st = R.mediaState(t.id);
    const self = t.id === R.me.id;
    t.el.classList.toggle('mirror', self && t.kind === 'camera' && mirrorCamera());
    t.el.querySelector('.tile-name').textContent = (t.kind === 'screen' ? `${p.name}’s screen` : p.name + (self ? ' (you)' : ''));
    const av = t.el.querySelector('.tile-av');
    if (av.dataset.n !== p.name) { av.dataset.n = p.name; av.replaceChildren(avatar(p.name, p.avatarUrl, 'xl')); t.el.style.setProperty('--av-url', p.avatarUrl ? `url("${String(p.avatarUrl).replace(/"/g, '%22')}")` : 'none'); }
    t.el.querySelector('.tile-mic').innerHTML = t.kind === 'screen' ? icon('screen', { size: 14 }) : icon(st.mic ? 'mic' : 'micOff', { size: 14 });
    t.el.querySelector('.tile-mic').classList.toggle('off', !st.mic);
    const q = R.quality[t.id]; t.el.querySelector('.tile-q').innerHTML = q && q !== 'excellent' && q !== 'unknown' ? icon('signal', { size: 13 }) : ''; t.el.querySelector('.tile-q').dataset.q = q || '';
    t.el.classList.toggle('has-video', !!t.track);
    t.el.classList.toggle('speaking', R.speaking.has(t.id) && t.kind !== 'screen');
    t.el.classList.toggle('pinned', R.pinned === t.id);
    t.el.classList.toggle('self', self && t.kind !== 'screen');
    const hand = R.hands.findIndex((x) => (x.participantId || x.id) === t.id);
    const b = t.el.querySelector('.tile-badges'); b.innerHTML = '';
    if (hand >= 0) b.append(h('span', { class: 'tb hand' }, '✋ ' + (hand + 1)));
    const shareT = t.kind === 'camera' && tiles.get(t.id + ':screen');
    const isSharing = !!(shareT && shareT.track); t.el.classList.toggle('sharing', isSharing);
    t.el.classList.toggle('on-stage', isSharing && presentKey === 'screen:' + t.id);
    t.el.querySelector(':scope > .tile-share')?.remove();
    if (isSharing) t.el.append(h('button', { class: 'tile-share', type: 'button', 'data-tip': presentKey === 'screen:' + t.id ? 'On the big screen' : 'Show this screen on the big screen', 'aria-label': 'Show screen', onclick: (e) => { e.stopPropagation(); setPick(t.id); }, html: icon('screen', { size: 12 }) }));
    if (p.role === 'host') b.append(h('span', { class: 'tb', 'data-role': 'host', html: icon('crown', { size: 12 }) }));
    if (R.stage.enabled && R.isSpeaker(t.id) && p.role !== 'host') b.append(h('span', { class: 'tb', 'data-role': 'speaker', html: icon('mic', { size: 12 }) }));
  }
  function tileMenu(anchor, id) {
    const st = R.mediaState(id); const cam = tiles.get(id); const sc = tiles.get(id + ':screen');
    const hasCam = !!(cam && cam.track) || st.cam;
    menu(anchor, [
      sc && sc.track ? { label: 'Show screen on big screen', icon: 'screen', group: 'media', run: () => setPick(id) } : null,
      sideCams.has(id) ? { label: 'Remove camera from sidebar', icon: 'sidebar', group: 'media', run: () => toggleSide(id) }
        : { label: hasCam ? 'View camera in sidebar' : 'View camera in sidebar (camera off)', icon: 'sidebar', group: 'media', hidden: !hasCam, run: () => toggleSide(id) },
      { label: R.pinned === id ? 'Unpin' : 'Pin', icon: 'pin', group: 'media', run: () => R.pin(R.pinned === id ? null : id) },
    ].filter(Boolean));
  }
  function toggleSide(id) {
    const s = sideCams.get(id);
    if (s) { try { s.track && s.track.detach && s.track.detach(s.video); } catch { /* */ } sideCams.delete(id); }
    else sideCams.set(id, { video: h('video', { autoplay: true, playsinline: true, muted: true }), track: null });
    renderSide();
  }
  function renderSide() {
    for (const [id, s] of sideCams) {
      if (!R.p(id)) { try { s.track && s.track.detach && s.track.detach(s.video); } catch { /* */ } sideCams.delete(id); continue; }
      const tr = tiles.get(id)?.track || null;
      if (tr !== s.track) { try { s.track && s.track.detach && s.track.detach(s.video); } catch { /* */ } s.track = tr; if (tr && tr.attach) tr.attach(s.video); else s.video.srcObject = null; }
      s.video.closest('.cam-side-tile')?.classList.toggle('mirror', id === R.me.id && mirrorCamera());
    }
    sideEl.hidden = !sideCams.size; sideEl.dataset.n = Math.min(sideCams.size, 4);
    const sig = [...sideCams.keys()].join(',');
    if (sideEl.dataset.sig === sig) return; sideEl.dataset.sig = sig;
    sideEl.replaceChildren(h('div', { class: 'cam-side-head' }, h('span', { html: icon('video', { size: 14 }) }), h('b', { class: 'grow' }, 'Cameras'), h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Close', 'data-tip': 'Close', onclick: () => { [...sideCams.keys()].forEach(toggleSide); }, html: icon('x', { size: 14 }) })),
      h('div', { class: 'cam-side-grid' }, [...sideCams].map(([id, s]) => { const p = R.p(id) || { name: 'Guest' }; return h('div', { class: 'cam-side-tile' + (id === R.me.id && mirrorCamera() ? ' mirror' : '') }, s.video, h('span', { class: 'cst-name ellipsis' }, p.name), h('button', { class: 'tile-more', type: 'button', 'aria-label': 'Remove', onclick: () => toggleSide(id), html: icon('x', { size: 12 }) })); })));
  }
  const mirrorCamera = () => R.mirror && R.media.cameraFacing() !== 'environment';
  function setTrack(id, track, source) {
    const kind = source === 'screen_share' || source === 'screenShare' ? 'screen' : 'camera';
    const t = tileFor(id, kind);
    if (t.track === track) return;
    t.track = track;
    if (track && track.attach) track.attach(t.video); else t.video.srcObject = null;
    t.video.muted = true;
    render();
  }
  function clearTrack(id, source) {
    const kind = source === 'screen_share' || source === 'screenShare' ? 'screen' : 'camera';
    const t = tiles.get(kind === 'screen' ? id + ':screen' : id); if (!t) return;
    try { t.track && t.track.detach && t.track.detach(t.video); } catch { /* */ }
    t.track = null; t.video.srcObject = null;
    if (kind === 'screen') { t.el.remove(); tiles.delete(id + ':screen'); if (pick === id) pick = null; if (autoScreen === id) autoScreen = null; }
    render();
  }

  function visiblePeople() {
    let people = R.people();
    if (R.stage.enabled) people = people.filter((p) => R.isSpeaker(p.id) || p.id === R.me.id && (R.isSpeaker(p.id)));
    return people;
  }
  function screens() { return [...tiles.values()].filter((t) => t.kind === 'screen' && t.track); }

  // ---------- presentation area ----------
  function presentation() {
    if (R.stageView === 'team-board') return ['team-board'];
    if (R.stageView && R.stageView.startsWith('pboard:')) return [R.stageView];
    if (R.stageView === 'my-board') return ['my-board'];
    const sc = screens();
    if (!sc.length && pick === 'cameras') pick = null;
    if (sc.length && pick !== 'cameras') {
      const want = (pick && sc.find((t) => t.id === pick)) || (autoScreen && sc.find((t) => t.id === autoScreen)) || sc[0];
      autoScreen = want.id; return ['screen:' + want.id];
    }
    if (R.projectShare) return ['project:' + R.projectShare.projectId + ':' + (R.projectShare.fileId || '')];
    if (R.content) return ['content:' + R.content.type + ':' + (R.content.videoId || R.content.url) + ':' + R.content.remoteHolderId];
    if (R.timeline.slideshow || R.timelineView) return R.timeline.items.length ? ['timeline'] : null;
    if (R.scripture && R.scripture.mode === 'stage') return ['scripture:' + R.scripture.reference + ':' + R.scripture.at];
    return null;
  }
  const closeBtn = (label, run) => h('button', { class: 'btn sm glass present-close', type: 'button', onclick: run, html: icon('x', { size: 14 }) + `<span>${esc(label)}</span>` });

  function buildPresent(key) {
    presentCleanup && presentCleanup(); presentCleanup = null;
    present.replaceChildren(); present.dataset.kind = key.split(':')[0];
    if (key.startsWith('project:')) {
      const share = R.projectShare;
      if (!share) return;
      const fileBit = share.fileId ? `/f/${share.fileId}` : '';
      const src = `/p/${encodeURIComponent(share.slug)}${fileBit}?meeting=${encodeURIComponent(R.code)}&embed=1`;
      const iframe = h('iframe', { class: 'present-project', src, title: share.fileTitle || share.title || 'Project', allow: 'fullscreen' });
      R._projectShareFrame = iframe;
      iframe.addEventListener('load', () => {
        try { iframe.contentWindow.postMessage({ type: 'project-present-goto', index: share.presentIndex || 0 }, location.origin); } catch (_) {}
      });
      const stop = R.ownsProjectShare() ? closeBtn('Stop sharing', async () => {
        try { await api(`/api/meeting/${R.code}/project-share`, { method: 'DELETE' }); } catch (_) {}
        R.send('project-share-end', {});
      }) : null;
      present.append(
        h('div', { class: 'present-head', 'data-group': 'content' }, I('fileText'), h('b', { class: 'grow ellipsis' }, share.fileTitle || share.title || 'Project'), h('span', { class: 'tiny muted' }, share.mode === 'editable' ? 'Editable' : 'View only'), stop),
        h('div', { class: 'present-body' }, iframe),
      );
      presentCleanup = () => { if (R._projectShareFrame === iframe) R._projectShareFrame = null; };
      return;
    }
    if (key.startsWith('screen:')) {
      const t = tiles.get(key.slice(7) + ':screen');
      if (t) { present.append(t.el); t.el.classList.add('big'); }
      present.append(h('div', { class: 'present-tools hover-tools' }, R.isMod() || R.media.sharing ? h('button', { class: 'btn sm glass', 'data-group': 'content', 'data-tip': 'Save this slide to the timeline', onclick: () => R.snapshotToTimeline(), html: icon('camera', { size: 14 }) + '<span>Snapshot</span>' }) : null,
        h('button', { class: 'btn sm glass', 'data-group': 'media', 'data-tip': 'Fullscreen', onclick: () => R.fullscreen(), html: icon('maximize', { size: 14 }) })));
      // clear any leftover switchers so layout changes don't stack them
      tilesEl.querySelectorAll('.screen-switch-inline').forEach((el) => el.remove());
      present.querySelectorAll('.screen-switch-inline').forEach((el) => el.remove());
      const currentId = key.slice(7);
      const others = screens().filter(s => s.id !== currentId);
      if (others.length && t) {
        const links = others.map(s => {
          const p = R.p(s.id) || { name: 'Someone' };
          return h('button', { type: 'button', class: 'screen-switch-link', onclick: (e) => { e.preventDefault(); e.stopPropagation(); setPick(s.id); } }, p.name);
        });
        const switcher = h('span', { class: 'screen-switch-inline hover-tools' }, 'Switch to: ', ...links.reduce((acc, l, i) => i ? acc.concat(h('span', { class: 'screen-switch-sep' }, ' | '), l) : [l], []));
        const meta = t.el.querySelector('.tile-meta');
        if (meta) meta.append(switcher);
      }
      return;
    }
    if (key.startsWith('content:')) return buildContent();
    if (key === 'timeline') return buildTimeline();
    if (key.startsWith('scripture:')) return buildScripture();
    if (key === 'team-board') return buildTeamBoard();
    if (key === 'my-board') return buildMyBoard();
    if (key.startsWith('pboard:')) return buildViewBoard(key.slice(7));
  }
  function buildContent() {
    const c = R.content; const holder = c.remoteHolderId === R.me.id; const canStop = c.ownerId === R.me.id || R.isMod();
    const who = (R.p(c.ownerId) || {}).name || '';
    const sub = h('span', { class: 'tiny muted ellipsis' }, who + (c.type === 'youtube' ? (holder ? ' · you have the remote' : ' · synced') : ''));
    const head = h('div', { class: 'present-head' }, I(c.type === 'youtube' ? 'youtube' : 'presentation'), h('div', { class: 'grow col-tight' }, h('b', { class: 'ellipsis' }, c.title || 'Shared content'), sub),
      c.type === 'youtube' ? h('a', { class: 'icon-btn sm', href: c.url, target: '_blank', rel: 'noopener', 'data-tip': 'Open on YouTube', 'aria-label': 'Open on YouTube', html: icon('link', { size: 14 }) }) : null,
      canStop ? closeBtn('Stop', () => R.confirmStopContent()) : null);
    const body = h('div', { class: 'present-body' });
    present.append(head, body);
    R.applyMediaSync = null; R.applyPage = null; R.applySlideshow = null; R.applyScroll = null;
    if (c.type === 'youtube' && c.videoId) {
      body.classList.add('yt-wrap');
      const tap = h('button', { class: 'btn sm glass yt-tap', type: 'button', hidden: true, html: icon('volume', { size: 14 }) + '<span>Tap for sound</span>' });
      const fail = (msg) => body.replaceChildren(h('div', { class: 'empty-card' }, I('youtube'), h('b', null, msg || 'YouTube couldn’t play this video'), h('a', { class: 'btn sm', href: c.url, target: '_blank', rel: 'noopener' }, 'Watch on YouTube')));
      const yt = mountYouTube(body, { videoId: c.videoId, holder, media: c.media,
        onState: (m) => R.send('content-update', { media: m }),
        onError: fail,
        onNeedTap: () => { tap.hidden = false; } });
      tap.onclick = () => { yt.unmute(); tap.hidden = true; };
      body.append(tap);
      R.applyMediaSync = (m) => yt.apply(m);
      presentCleanup = () => { yt.destroy(); R.applyMediaSync = null; };
      return;
    }
    if (c.type === 'slides' && Array.isArray(c.pages) && c.pages.length) {
      const canControl = R.canControlContent();
      const n = c.pages.length; let pg = Math.min(Math.max(1, c.page || 1), n);
      body.classList.add('slides-body');
      const img = h('img', { class: 'present-img', alt: '', decoding: 'async' });
      const count = h('span', { class: 'tiny muted slide-count', 'aria-live': 'polite' });
      const prev = h('button', { class: 'icon-btn glass', type: 'button', 'aria-label': 'Previous page', onclick: () => go(-1), html: icon('chevronLeft') });
      const next = h('button', { class: 'icon-btn glass', type: 'button', 'aria-label': 'Next page', onclick: () => go(1), html: icon('chevronRight') });
      const grid = h('div', { class: 'slide-thumbs stage-thumbs', hidden: true, 'aria-label': 'Choose a slide' });
      if (canControl) c.pages.forEach((url, i) => grid.append(h('button', {
        class: 'slide-thumb', type: 'button', 'aria-label': 'Show page ' + (i + 1),
        onclick: () => { R.setContentPage(i + 1); grid.hidden = true; gridBtn.setAttribute('aria-expanded', 'false'); }
      }, h('img', { src: url, alt: 'Page ' + (i + 1), loading: 'lazy' }), h('span', { class: 'tiny' }, String(i + 1)))));
      const gridBtn = h('button', { class: 'icon-btn glass', type: 'button', 'aria-label': 'Thumbnail grid', 'aria-expanded': 'false', onclick: () => { grid.hidden = !grid.hidden; gridBtn.setAttribute('aria-expanded', String(!grid.hidden)); }, html: icon('grid') });
      const slideshow = h('input', { type: 'checkbox', checked: !!c.slideshow, onchange: (e) => R.toggleSlideshow(e.target.checked) });
      const preload = (i) => { if (c.pages[i - 1]) { const im = new Image(); im.src = c.pages[i - 1]; } };
      const show = (p) => {
        pg = Math.min(n, Math.max(1, p || 1)); img.src = c.pages[pg - 1]; img.alt = `${c.title || 'Slide'} - page ${pg}`;
        count.textContent = `${pg} / ${n}`; prev.disabled = pg <= 1; next.disabled = pg >= n;
        [...grid.children].forEach((el, i) => { el.classList.toggle('on', i + 1 === pg); el.setAttribute('aria-pressed', String(i + 1 === pg)); });
        preload(pg + 1);
      };
      const go = (d) => { if (canControl) R.setContentPage(pg + d); };
      body.append(img); if (canControl) body.append(grid); show(pg);
      present.append(h('div', { class: 'present-tools slide-controls' }, canControl ? prev : null, count, canControl ? next : null,
        canControl ? gridBtn : null,
        canControl && n > 1 ? h('label', { class: 'slide-auto' }, slideshow, 'Slideshow') : null));
      let unbind = () => {};
      if (canControl) {
        const key = (e) => { if (e.target.closest('input,textarea,select,[contenteditable]')) return; if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(1); } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(-1); } };
        document.addEventListener('keydown', key);
        let sx = null; body.addEventListener('touchstart', (e) => { if (!e.target.closest('.stage-thumbs')) sx = e.touches[0].clientX; }, { passive: true });
        body.addEventListener('touchend', (e) => { if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; sx = null; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }, { passive: true });
        unbind = () => document.removeEventListener('keydown', key);
      }
      R.applyPage = show;
      R.applySlideshow = (on) => { slideshow.checked = on; };
      presentCleanup = () => { unbind(); R.applyPage = null; R.applySlideshow = null; };
      return;
    }
    if (c.type === 'image' && c.url) { body.append(h('img', { src: c.url, alt: c.title || '', class: 'present-img' })); return; }
    if (c.type === 'doc' && c.url) {
      const canControl = R.canControlContent();
      let undo = () => {};
      import('./docview.js').then((m) => { if (present.contains(body)) undo = m.mountDoc(body, { R, c, canControl }); });
      presentCleanup = () => undo();
      return;
    }
    body.append(h('div', { class: 'empty-card' }, I('presentation'), h('b', null, 'This content type isn’t supported any more'), h('div', { class: 'tiny muted' }, 'Ask the presenter to share YouTube, slides, a document or an image.')));
  }
  function buildTimeline() {
    const tl = R.timeline; const i = Math.min(tl.selected || 0, tl.items.length - 1); const it = tl.items[i];
    const go = (d) => { const n = (i + d + tl.items.length) % tl.items.length; tl.selected = n; if (R.isMod() && tl.slideshow) R.send('screen-timeline-select', { index: n }); render(true); };
    present.append(h('div', { class: 'present-head' }, I('timeline'), h('b', { class: 'grow' }, `Slide ${i + 1} of ${tl.items.length}`), tl.slideshow ? h('span', { class: 'pill live' }, 'Slideshow') : null,
      !tl.slideshow ? closeBtn('Close', () => { R.timelineView = false; render(true); }) : R.isMod() ? closeBtn('End slideshow', () => R.send('screen-timeline-slideshow', { on: false })) : null),
    h('div', { class: 'present-body' }, h('img', { src: it.dataUrl, alt: it.title || 'Slide', class: 'present-img' })),
    (!tl.slideshow || R.isMod()) ? h('div', { class: 'present-tools' }, h('button', { class: 'icon-btn glass', onclick: () => go(-1), html: icon('chevronLeft') }), h('button', { class: 'icon-btn glass', onclick: () => go(1), html: icon('chevronRight') })) : null);
  }
  // Verses + a selection bar (share to meeting chat / feed, copy).
  const pcache = new Map();
  function scriptureBody(box) {
    const s = R.scripture;
    const selBar = h('div', { class: 'scr-sel', hidden: true });
    const tr = R.scrTr(); const ck = s.reference + '|' + tr;
    if (!pcache.has(ck)) { box.replaceChildren(h('div', { class: 'skel', style: { height: '90px' } })); pcache.set(ck, api(`/api/books/passage?ref=${encodeURIComponent(s.reference)}&t=${encodeURIComponent(tr)}`)); if (pcache.size > 30) pcache.delete(pcache.keys().next().value); }
    pcache.get(ck).then((p) => { p = { ...p };
      const paint = (vs) => {
        selBar.hidden = !vs.length; if (!vs.length) return;
        const text = p.verses.filter((v) => vs.includes(v.v)).map((v) => String(v.text).replace(/^¶\s*/, '')).join(' ');
        const ref = refLabel(p.bookName || p.reference.replace(/\s+\d.*$/, ''), p.chapter, vs);
        const passage = { reference: ref, text, translation: p.translation?.id || tr, short: p.translation?.short || '' };
        selBar.replaceChildren(h('b', { class: 'grow ellipsis' }, ref),
          h('button', { class: 'btn sm primary', 'data-group': 'social', onclick: () => { R.send('chat', { text: '', attachment: { kind: 'passage', ...passage } }); toast(`${ref} shared to chat`, { icon: 'chat', group: 'social', ms: 2000 }); clear(); }, html: icon('chat', { size: 14 }) + '<span>Share to chat</span>' }),
          h('button', { class: 'btn sm', 'data-group': 'social', onclick: () => sharePassageToFeed(passage), html: icon('feed', { size: 14 }) + '<span>Feed</span>' }),
          h('button', { class: 'icon-btn sm', 'aria-label': 'Clear selection', html: icon('x', { size: 14 }), onclick: () => clear() }));
      };
      p.selected = []; // selection here is the reader's own, not the host's highlight
      const verses = versesEl(p, { onSelect: paint });
      const clear = () => { verses.querySelectorAll('.verse.sel').forEach((e) => e.classList.remove('sel')); p.selected = []; selBar.hidden = true; };
      box.replaceChildren(h('div', { class: 'scripture-ref' }, p.reference, h('small', null, p.translation?.name || p.translation?.short || '')), verses, h('p', { class: 'tiny faint scr-hint' }, 'Tap verses to share them'));
    }).catch((e) => { pcache.delete(ck); box.replaceChildren(h('p', { class: 'muted' }, 'Couldn’t load this passage in that translation. ' + (e.message || ''))); });
    return selBar;
  }
  
  function buildScripture() {
    const s = R.scripture;
    const body = h('div', { class: 'scripture-card' });
    const corpus = R.scrCorpus();
    const tsel = translationSelect(R.scrTr(), (v) => { if (!R.canScripture()) R.scrOwnTr = true; R.setCorpusTr(corpus, v); }, { compact: true, corpus });
    const selBar = scriptureBody(body);
    present.append(h('div', { class: 'present-head', 'data-group': 'faith' }, I(corpus === 'quran' ? 'book' : 'bookOpen'), h('b', { class: 'grow' }, s.reference), h('span', { class: 'tiny muted' }, 'by ' + s.by), tsel,
      R.canScripture() ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Move to sidebar', 'aria-label': 'Move to sidebar', html: icon('sidebar', { size: 15 }), onclick: () => R.showScripture(s.reference, { translation: s.translation, mode: 'side' }) }) : null,
      R.canScripture() ? closeBtn('Clear', () => R.send('scripture-clear', {})) : null), h('div', { class: 'present-body scroll' }, body), selBar);
  }
  function buildTeamBoard() {
    const toStroke = (s) => ({ ...s, tool: s.tool || (s.erase ? 'eraser' : 'pen') });
    const b = createBoard({ strokes: (R.teamStrokes || []).map(toStroke), pages: false, upload: null,
      onChange: (bd, info) => { if (info.type !== 'stroke') return; const s = info.stroke; (R.teamStrokes ||= []).push({ ...s, erase: s.tool === 'eraser' }); R.send('wb-stroke', { id: s.id, tool: s.tool, points: s.points, color: s.color, width: s.width, erase: s.tool === 'eraser' }); } });
    R.teamBoard = { set strokes(v) { b.strokes = (v || []).map(toStroke); }, append: (list) => b.append(list.map(toStroke)) };
    const bar = boardToolbar(b, { tools: ['pencil', 'pen', 'brush', 'eraser'], files: false, pages: false, history: false, clear: false, title: () => 'team-board', compact: true });
    const unbind = boardKeys(b, bar);
    present.append(h('div', { class: 'present-head', 'data-group': 'content' }, I('users'), h('b', { class: 'grow' }, 'Team board'), h('span', { class: 'tiny muted' }, 'Everyone can draw'),
      R.isMod() ? h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmDlg('Clear the team board for everyone?', { ok: 'Clear', danger: true })) R.send('wb-clear', {}); }, html: icon('trash', { size: 14 }) + '<span>Clear</span>' }) : null, closeBtn('Close', () => { R.stageView = null; render(true); })),
    bar, h('div', { class: 'present-body board-wrap' }, b.el));
    presentCleanup = () => { unbind(); b.destroy(); R.teamBoard = null; };
  }
  function buildMyBoard() {
    const ref = R.myBoardRef;
    const b = createBoard({ doc: R.myBoard, upload: (f) => uploadFile(f, { purpose: 'whiteboard', headers: R.headers() }),
      onChange: (bd, info) => { R.myBoard = bd.doc; R.saveMyBoard(); R.sendBoardFrame(info); }, onPage: () => bar && bar.sync() });
    R.myBoard = b.doc;
    const bar = boardToolbar(b, { title: () => (R.myBoardRef && R.myBoardRef.title) || 'my-board', compact: true });
    const unbind = boardKeys(b, bar);
    const signed = !!state.user;
    present.append(h('div', { class: 'present-head', 'data-group': 'content' }, I('pen'),
      h('b', { class: 'ellipsis' }, ref ? ref.title : 'My board'), h('span', { class: 'tiny muted grow ellipsis' }, R.boardSharing ? '● Live for everyone' : ref ? 'Autosaves to My boards' : 'Private'),
      signed ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Open a saved board', 'aria-label': 'Open a saved board', html: icon('folder', { size: 16 }), onclick: () => R.openSavedBoard() }) : null,
      signed && !ref ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Save to my boards', 'aria-label': 'Save to my boards', html: icon('download', { size: 16 }), onclick: () => R.saveBoardToAccount() }) : null,
      h('button', { class: `btn sm ${R.boardSharing ? 'ghost' : 'primary'}`, 'data-group': 'content', onclick: () => { R.shareBoard(!R.boardSharing); render(true); }, html: icon(R.boardSharing ? 'eyeOff' : 'eye', { size: 14 }) + `<span>${R.boardSharing ? 'Stop sharing' : 'Share live'}</span>` }),
      closeBtn('Close', () => { R.stageView = null; render(true); })),
    bar, h('div', { class: 'present-body board-wrap' }, b.el));
    presentCleanup = () => { unbind(); b.destroy(); };
  }
  function buildViewBoard(ownerId) {
    const info = R.boards.find((x) => x.ownerId === ownerId);
    const b = createBoard({ readOnly: true, pages: false });
    const pg = h('span', { class: 'tiny muted' });
    const show = (f) => { if (!f) return; b.doc = { bg: f.bg, pages: [f] }; pg.textContent = f.pages > 1 ? `Page ${f.page + 1} of ${f.pages}` : ''; };
    R.viewingBoard = { show, append: (list) => b.append(list) }; R.viewingOwner = ownerId;
    show(R.viewFrames[ownerId]);
    present.append(h('div', { class: 'present-head', 'data-group': 'content' }, I('eye'), h('b', { class: 'grow ellipsis' }, `${info ? info.name : 'Someone'}’s board`), pg, h('span', { class: 'pill live' }, 'Live'),
      h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Save a PNG of this page', 'aria-label': 'Save PNG', html: icon('download', { size: 16 }), onclick: () => b.png().then((x) => download(`${(info && info.name) || 'board'}-board.png`, x)) }),
      closeBtn('Close', () => { R.stageView = null; render(true); })),
      h('div', { class: 'present-body board-wrap' }, b.el));
    presentCleanup = () => { R.viewingBoard = null; R.viewingOwner = null; b.destroy(); };
  }

  // ---------- layout ----------
  function render(force) {
    const pk = presentation(); const key = pk && pk[0];
    const people = visiblePeople();
    const ids = people.map((p) => p.id);
    if (!ids.includes(R.me.id) && (!R.stage.enabled || R.isSpeaker(R.me.id))) ids.unshift(R.me.id);

    // Stage mode: grid + spotlight use the same main+filmstrip layout as speaker view.
    let layout = R.layout;
    if (R.stage.enabled && (layout === 'grid' || layout === 'spotlight')) layout = 'speaker';

    let main = null;
    if (!key && (layout === 'spotlight' || layout === 'speaker')) {
      const pinned = ids.includes(R.pinned) ? R.pinned : null;
      const focusId = pinned || [...R.speaking].find((x) => x !== R.me.id && ids.includes(x))
        || (ids.includes(R.lastSpeaker) ? R.lastSpeaker : null) || ids.find((x) => x !== R.me.id) || ids[0];
      if (focusId) {
        if (!pinned) R.lastSpeaker = focusId;
        main = tileFor(focusId);
      }
    }

    const list = ids.map((id) => tileFor(id));
    const film = main ? list.filter((t) => t !== main) : list;
    const maxTiles = key || main ? 12 : (R.isMobile ? 8 : 25);
    const filmIds = film.slice(0, maxTiles).map((t) => t.id).join(',');
    const audCount = (R.stage.enabled && layout !== 'screenshare')
      ? R.people().filter((p) => !R.isSpeaker(p.id)).length
      : 0;
    const sig = [key || '', layout, main ? main.id : '', filmIds, audCount, R.stage.enabled ? 1 : 0].join('|');

    // Skip structural DOM work when only overlays/chat/reactions/etc. changed - avoids video blink.
    if (!force && sig === lastSig && key === presentKey) {
      for (const t of tiles.values()) paintTile(t);
      renderSide();
      return;
    }
    lastSig = sig;

    if (key !== presentKey || force) {
      // put a screen tile back if it was in the presentation area
      present.querySelectorAll('.tile').forEach((t) => t.classList.remove('big'));
      if (key) buildPresent(key); else { presentCleanup && presentCleanup(); presentCleanup = null; present.replaceChildren(); }
      presentKey = key;
    }
    present.hidden = !key;
    el.classList.toggle('presenting', !!key);
    el.classList.toggle('content-only', R.layout === 'screenshare' && !!key);
    el.dataset.layout = key ? 'present' : layout;

    // Rebuild structure by moving existing tile nodes (never recreate video elements).
    tilesEl.replaceChildren();
    if (main) {
      const mainWrap = h('div', { class: 'tile-main' });
      mainWrap.append(main.el);
      tilesEl.append(mainWrap);
    }
    const strip = (key || main) ? h('div', { class: 'filmstrip' }) : tilesEl;
    film.slice(0, maxTiles).forEach((t) => strip.append(t.el));
    if (film.length > maxTiles) strip.append(h('button', { class: 'tile more', onclick: () => R.panel.open('people') }, h('b', null, `+${film.length - maxTiles}`), h('small', null, 'more')));
    if (strip !== tilesEl) {
      // Match speaker-view filmstrip visibility: hide strip in speaker (and stage-forced speaker) and screenshare.
      if ((layout === 'speaker' && main && !key) || (layout === 'screenshare' && key)) strip.classList.add('hidden-strip');
      tilesEl.append(strip);
    }
    const n = Math.min(film.length, maxTiles) + (film.length > maxTiles ? 1 : 0);
    tilesEl.style.setProperty('--n', n);
    tilesEl.dataset.count = n > 9 ? 'many' : n;
    if (R.stage.enabled && !ids.length && !(R.layout === 'screenshare' && key)) {
      tilesEl.append(h('div', { class: 'empty sm stage-empty' }, I('stage', 28), h('p', null, 'The stage is open - speakers will appear here.')));
    }
    for (const t of tiles.values()) paintTile(t);
    // audience strip for stage events
    if (R.stage.enabled && layout !== 'screenshare') {
      const aud = R.people().filter((p) => !R.isSpeaker(p.id));
      if (aud.length) {
        tilesEl.append(h('div', { class: 'audience', onclick: () => R.panel.open('people') },
          ...aud.slice(0, 7).map((p) => avatar(p.name, p.avatarUrl, 'xs')),
          h('span', { class: 'tiny' }, `${aud.length} in the audience`)));
      }
    }
    // drop tiles of people that left
    for (const [k, t] of tiles) if (t.kind === 'camera' && t.id !== R.me.id && !R.p(t.id)) { t.el.remove(); tiles.delete(k); }
    renderSide();
  }

  // ---------- captions overlay ----------
  const interim = new Map();
  const CAPTION_TTL = 9000;
  const INTERIM_TTL = 4500;
  function caption(c) {
    const line = { ...c, at: Number(c.at) || Date.now() };
    if (!line.final) interim.set(line.participantId, line); else interim.delete(line.participantId);
    paintCaps();
  }
  function paintCaps() {
    caps.hidden = !R.showCaptions;
    if (!R.showCaptions) return;
    const now = Date.now();
    const latestBySpeaker = new Map();
    // Keep a recent line per speaker so one person taking several turns cannot crowd out
    // everyone else, and so the host appears alongside the other active speakers.
    for (let i = R.data.captions.length - 1; i >= 0; i--) {
      const line = R.data.captions[i];
      const at = Number(line.at) || 0;
      if (now - at > CAPTION_TTL) continue;
      if (!latestBySpeaker.has(line.participantId)) latestBySpeaker.set(line.participantId, line);
    }
    for (const [id, line] of interim) {
      if (now - line.at > INTERIM_TTL) { interim.delete(id); continue; }
      const current = latestBySpeaker.get(id);
      if (!current || line.at >= (Number(current.at) || 0)) latestBySpeaker.set(id, line);
    }
    const lines = [...latestBySpeaker.values()].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0)).slice(-4);
    caps.replaceChildren(...lines.map((l) => h('div', { class: `cap-line${l.final === false ? ' interim' : ''}` }, h('b', null, l.name + ': '), l.text)));
  }
  setInterval(paintCaps, 1000);

  // ---------- reactions ----------
  function burst(emoji, name) {
    const n = h('div', { class: 'fx', style: { left: (8 + Math.random() * 70) + '%', '--dx': (Math.random() * 80 - 40) + 'px' } }, h('span', { class: 'e' }, emoji), name ? h('small', null, name) : null);
    fx.append(n); setTimeout(() => n.remove(), 3200);
  }

  return { el, sideEl, scriptureBody, render, setPick, get pick() { return pick; }, setTrack, clearTrack, caption, paintCaps, burst, paintAll: () => { for (const t of tiles.values()) paintTile(t); }, tiles, screens, presentEl: present, get presentKey() { return presentKey; } };
}
