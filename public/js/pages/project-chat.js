// v111: the project's team chat and team calls, for the project page.
// The chat is the project's group conversation in Messages, shown with the same thread UI as the
// Messages page (mountThread), docked beside the editor on desktop and as a sheet on phones.
// Calls are Messages calls in that conversation: a 1:1 ring from a contributor, a group ring, people
// added mid-call, and a "Call in progress · Join" banner for everyone else on the project.
import { h, api, toast, toastErr, avatar, isMobile, overlayHost } from '../ui.js';
import { icon } from '../icons.js';
import { bus, setChatOpener, refreshUnread } from '../messages/live.js';

const CALL_EVENTS = ['call-live', 'call-started', 'call-accepted', 'call-left', 'call-people', 'call-ended', 'call-declined'];

const CHAT_TIP = 'Chat (C)';

function typingTarget(el) {
  if (!el || el === document.body || el === document.documentElement) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (el.closest && el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .ProseMirror, .jexcel .editor, .jexcel_textarea, .jexcel_richtext, .jss_textarea')) return true;
  return false;
}
function dialogOpen() {
  return !!(document.querySelector('.sheet, .menu, .modal, .call-ring, [role="alertdialog"], .proj-color-pop, .proj-size-pop, .proj-chart-settings, .proj-sheet-tab-menu'));
}
function relayoutEditors() {
  try { window.dispatchEvent(new Event('resize')); } catch (_) {}
}

export function projectChat({ project, me, app }) {
  const S = { convId: null, unread: 0, call: null, open: false, view: null, dock: null, back: null, gone: false, busy: false, closing: false };
  const badges = new Set();
  const callBtns = new Set();
  let cm = null;
  const callMod = async () => (cm = cm || await import('../messages/call.js'));
  const offs = [];
  const on = (t, f) => { const g = (e) => f(e.detail || {}); bus.addEventListener(t, g); offs.push(() => bus.removeEventListener(t, g)); };

  // ------------------------------------------------------------ buttons + badge
  function paintBadges() {
    for (const b of [...badges]) {
      if (!b.isConnected && b._painted) { badges.delete(b); continue; }
      b._painted = true;
      const n = S.open ? 0 : S.unread;
      b.hidden = !n;
      b.textContent = n > 99 ? '99+' : String(n || '');
      const btn = b.parentElement;
      if (btn) { btn.classList.toggle('on', S.open); btn.setAttribute('data-tip', CHAT_TIP); btn.setAttribute('aria-label', n ? `Chat, ${n} unread (C)` : CHAT_TIP); }
    }
    for (const c of [...callBtns]) {
      if (!c.isConnected && c._painted) { callBtns.delete(c); continue; }
      c._painted = true;
      const live = !!(S.call && S.call.state !== 'ended');
      c.classList.toggle('live', live);
      const tip = live ? 'Join the project call' : 'Group call';
      c.setAttribute('data-tip', tip); c.setAttribute('aria-label', tip);
    }
  }
  function chatButton(cls = '') {
    const badge = h('span', { class: 'pchat-badge', hidden: true });
    const btn = h('button', { class: `icon-btn pchat-btn ${cls}`, type: 'button', 'data-tip': CHAT_TIP, 'aria-label': CHAT_TIP, onclick: (e) => { e.stopPropagation(); toggle(); } });
    btn.innerHTML = icon('messages', { size: 16 });
    btn.append(badge);
    badges.add(badge); paintBadges();
    return btn;
  }
  function callButton(cls = '') {
    const btn = h('button', { class: `icon-btn pchat-call-btn ${cls}`, type: 'button', 'data-tip': 'Group call', 'aria-label': 'Group call', onclick: (e) => { e.stopPropagation(); groupCall(); } });
    btn.innerHTML = icon('phone', { size: 16 });
    callBtns.add(btn); paintBadges();
    return btn;
  }

  // ------------------------------------------------------------ "Call in progress" banner
  const banner = h('div', { class: 'pchat-banner', hidden: true, role: 'status', 'aria-live': 'polite' });
  function paintBanner() {
    const c = S.call;
    if (!c || c.state === 'ended') { banner.hidden = true; banner.replaceChildren(); return; }
    const ppl = c.participants || [];
    const joined = ppl.filter((p) => p.state === 'joined');
    const ringingN = ppl.filter((p) => p.state === 'invited').length;
    const onIt = cm && cm.currentCallId && cm.currentCallId() === c.id;
    const listed = joined.some((p) => Number(p.userId) === Number(me && me.id));
    const names = joined.map((p) => (Number(p.userId) === Number(me && me.id) ? 'You' : p.name.split(' ')[0]));
    const sub = (names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '') : 'Ringing…') + (ringingN ? ` · ringing ${ringingN}` : '');
    banner.hidden = false;
    banner.replaceChildren(
      h('span', { class: 'pchat-live-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'pchat-banner-avs' }, ...joined.slice(0, 4).map((p) => avatar(p.name, p.avatarUrl, 'xs'))),
      h('span', { class: 'pchat-banner-txt' }, h('b', null, onIt ? 'You’re on the project call' : 'Call in progress'), h('small', { class: 'ellipsis' }, sub)),
      onIt ? null : h('button', { class: 'btn sm primary pchat-join', type: 'button', html: icon('phone', { size: 14 }) + (listed ? 'Rejoin' : 'Join'), onclick: () => join() }),
    );
  }

  // ------------------------------------------------------------ state
  let refreshing = null;
  async function refresh() {
    if (S.gone) return null;
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const r = await api(`/api/projects/${project.id}/chat`);
        S.convId = r.conversationId;
        S.unread = (r.conversation && r.conversation.unread) || 0;
        S.call = r.call && r.call.state !== 'ended' ? r.call : null;
        setChatOpener(S.convId, () => openPanel());
        await callMod().catch(() => null);
        paintBadges(); paintBanner();
        return r;
      } catch (e) {
        if (e.status === 403 || e.status === 401) { S.gone = true; banner.hidden = true; }
        return null;
      } finally { refreshing = null; }
    })();
    return refreshing;
  }
  let rt = null;
  const refreshSoon = () => { clearTimeout(rt); rt = setTimeout(refresh, 250); };
  on('unread', (d) => { if (!S.convId) return; S.unread = Number((d.conversations || {})[S.convId]) || 0; paintBadges(); });
  for (const t of CALL_EVENTS) on(t, (m) => {
    const conv = Number(m.conversationId || (m.call && m.call.conversationId) || 0);
    const id = m.callId || (m.call && m.call.id);
    if ((S.convId && conv === S.convId) || (S.call && id === S.call.id)) {
      if (m.type === 'call-ended') { S.call = null; paintBadges(); paintBanner(); }
      else if (m.participants && S.call && id === S.call.id) { S.call = { ...S.call, participants: m.participants }; paintBanner(); }
      refreshSoon();
    }
  });
  on('open', () => refresh()); // socket reconnected (e.g. after a redeploy)
  on('conversation-removed', (m) => { if (S.convId && Number(m.conversationId) === S.convId) { closePanel(); S.gone = true; banner.hidden = true; toast('You are no longer on this project', { icon: 'info' }); } });

  // ------------------------------------------------------------ panel
  const shell = () => app || document.querySelector('.proj-app');
  function afterLayout() {
    // Let the width transition finish, then tell sheets / charts / slide scaling to relayout.
    const run = () => relayoutEditors();
    requestAnimationFrame(() => requestAnimationFrame(run));
    const dock = S.dock;
    if (dock && !isMobile()) {
      const onEnd = (e) => { if (e.propertyName === 'width' || e.propertyName === 'flex-basis' || e.propertyName === 'max-width') { dock.removeEventListener('transitionend', onEnd); run(); } };
      dock.addEventListener('transitionend', onEnd);
    }
    setTimeout(run, 260);
  }
  async function openPanel() {
    if (S.closing) return;
    if (S.open) { S.dock && S.dock.querySelector('.wa-input, textarea, [contenteditable]')?.focus(); return; }
    if (!S.convId) await refresh();
    if (!S.convId) return toast('Only people on this project can use its chat', { icon: 'lock' });
    const mobile = isMobile();
    const host = h('div', { class: 'pchat-thread' });
    const dock = h('aside', { class: 'pchat-dock' + (mobile ? ' is-sheet' : ' is-push'), role: 'dialog', 'aria-label': `${project.title || 'Project'} chat` }, host);
    const back = mobile ? h('div', { class: 'pchat-backdrop', onclick: () => closePanel() }) : null;
    if (mobile) {
      const root = overlayHost();
      if (back) root.append(back);
      root.append(dock);
    } else {
      const wrap = shell();
      if (!wrap) return;
      wrap.append(dock);
      wrap.classList.add('has-pchat');
      // Start collapsed so the column animates open and pushes the editor.
      requestAnimationFrame(() => dock.classList.add('is-open'));
    }
    document.body.classList.add('pchat-open');
    S.dock = dock; S.back = back; S.open = true; S.unread = 0; paintBadges();
    dock.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest('.menu, .sheet')) { e.stopPropagation(); closePanel(); } });
    afterLayout();
    try {
      const msgs = await import('./messages.js');
      const view = await msgs.mountThread(host, S.convId, { onClose: () => closePanel(), onCall: () => groupCall() });
      if (!S.open || S.dock !== dock) { view && view.unmount && view.unmount(); return; }
      S.view = view;
      setTimeout(() => refreshUnread(), 400);
    } catch (e) { toastErr(e); closePanel(); }
  }
  function unmountDock() {
    try { S.view && S.view.unmount && S.view.unmount(); } catch (_) { /* ignore */ }
    S.view = null;
    S.dock && S.dock.remove(); S.back && S.back.remove();
    S.dock = null; S.back = null;
    const wrap = shell();
    if (wrap) wrap.classList.remove('has-pchat');
    document.body.classList.remove('pchat-open');
    S.open = false; S.closing = false;
    paintBadges();
    refreshUnread();
    afterLayout();
  }
  function closePanel() {
    if (!S.open || S.closing) return;
    const dock = S.dock;
    const mobile = !!(S.back) || isMobile() || !(dock && dock.classList.contains('is-push'));
    if (mobile || !dock) { unmountDock(); return; }
    S.closing = true;
    dock.classList.remove('is-open');
    const wrap = shell();
    if (wrap) wrap.classList.remove('has-pchat');
    document.body.classList.remove('pchat-open');
    let done = false;
    const finish = () => { if (done) return; done = true; dock.removeEventListener('transitionend', onEnd); unmountDock(); };
    const onEnd = (e) => { if (!e.propertyName || /width|flex-basis|max-width/.test(e.propertyName)) finish(); };
    dock.addEventListener('transitionend', onEnd);
    setTimeout(finish, 320);
  }
  function toggle() { return S.open ? closePanel() : openPanel(); }

  const onKey = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.key !== 'c' && e.key !== 'C') return;
    if (typingTarget(e.target) || typingTarget(document.activeElement) || dialogOpen()) return;
    e.preventDefault();
    toggle();
  };
  document.addEventListener('keydown', onKey);
  offs.push(() => document.removeEventListener('keydown', onKey));
  // If the window crosses the mobile breakpoint while the chat is open, switch overlay ↔ column.
  const onBreak = () => {
    if (!S.open || S.closing) return;
    const wantSheet = isMobile();
    const isSheet = !!(S.dock && S.dock.classList.contains('is-sheet'));
    if (wantSheet !== isSheet) { closePanel(); setTimeout(() => openPanel(), 80); }
  };
  window.addEventListener('resize', onBreak);
  offs.push(() => window.removeEventListener('resize', onBreak));

  // ------------------------------------------------------------ calls
  async function join() {
    if (!S.call) await refresh();
    if (!S.call) return toast('That call has ended', { icon: 'phoneOff' });
    const c = await callMod();
    await c.joinCall({ id: S.call.id, title: project.title || 'Project call', projectId: project.id });
    paintBanner(); refreshSoon();
  }
  async function groupCall() {
    if (S.busy) return;
    S.busy = true;
    try {
      if (!S.convId) await refresh();
      if (!S.convId) return toast('Only people on this project can call here', { icon: 'lock' });
      const c = await callMod();
      if (S.call) {
        if (c.currentCallId() === S.call.id) return toast('You are on the project call. Use + on the call bar to ring more people.', { icon: 'phone' });
        return await join();
      }
      await c.startCall(S.convId, 'audio', project.title || 'Project call');
      refreshSoon();
    } catch (e) {
      if (e.status === 409 && e.data && e.data.callId) { await refresh(); return join(); }
      toastErr(e);
    } finally { S.busy = false; }
  }
  /** The phone button on a contributor: a 1:1 ring inside the project call (others can join or be added). */
  async function callMember(userId, name) {
    try {
      if (!S.convId) await refresh();
      if (!S.convId) return toast('Only people on this project can call here', { icon: 'lock' });
      const c = await callMod();
      await refresh();
      if (S.call) {
        if (c.currentCallId() !== S.call.id) await join();
        if (c.currentCallId() !== S.call.id) return;
        await api(`/api/messages/calls/${S.call.id}/invite`, { method: 'POST', body: { userIds: [Number(userId)] } });
        toast(`Ringing ${name || 'them'}`, { icon: 'phone', ms: 1500 });
        return refreshSoon();
      }
      await c.startCall(S.convId, 'audio', name ? `${name} · ${project.title || 'Project'}` : (project.title || 'Call'), { ring: [Number(userId)] });
      refreshSoon();
    } catch (e) { toastErr(e); }
  }

  function destroy() {
    offs.forEach((f) => f()); offs.length = 0;
    clearTimeout(rt);
    S.closing = false;
    if (S.open || S.dock) unmountDock();
    setChatOpener(null);
    banner.remove();
  }

  return { chatButton, callButton, banner, refresh, openPanel, closePanel, toggle, groupCall, callMember, join, destroy, get conversationId() { return S.convId; }, get isOpen() { return S.open; } };
}
