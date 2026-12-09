// /supports: the staff inbox for Support (env admins + support staff). Tickets and AI-only chats with
// filters, who responded, pick up / hand back, assign, reply (signed with your first name), close/reopen.
// Env admins also manage the Support team here. Live over /ws/me (support-ticket, support-update).
import { icon } from '../icons.js';
import { h, esc, api, toast, toastErr, avatar, timeAgo, confirmDlg, uploadFile } from '../ui.js';
import { pillComposer } from '../composer.js';
import { state, requireLogin } from '../app.js';
import { bus } from '../messages/live.js';
import { refreshSupportBadge } from '../support-nav.js';

const narrow = () => matchMedia('(max-width: 640px)').matches;
const STATUSES = [['open', 'Open'], ['pending', 'Pending'], ['closed', 'Closed'], ['chats', 'AI chats'], ['all', 'All']];
const I = (n, s = 16) => h('span', { class: 'sup-i', html: icon(n, { size: s }) });
const ib = (ic, tip, onclick, extra = {}) => h('button', { class: 'icon-btn sup-ib', type: 'button', 'data-tip': tip, 'aria-label': tip, html: icon(ic, { size: 17 }), onclick, ...extra });

export async function mount(view, params = {}) {
  if (!requireLogin('Sign in to continue')) return;
  view.classList.add('sup-view');
  const head = h('div', { class: 'page-head sup-head' }, h('h1', { html: `<span class="ico-tile" data-group="admin">${icon('headphones', { size: 20 })}</span> Supports` }));
  let me;
  try { me = await api('/api/support/me'); } catch (e) { me = null; }
  if (!me || !me.staff) {
    view.append(head, h('div', { class: 'card pad' }, h('h3', null, 'Support staff only'), h('p', { class: 'muted small' }, 'Ask a site admin to add your username to the Support team.')));
    return;
  }
  const cats = me.categories || [];
  const catOf = (id) => cats.find((c) => c.id === id);
  const qs = new URLSearchParams(location.search);
  const S = { status: 'open', category: '', range: '', from: '', to: '', items: [], counts: me.counts || {}, chatId: Number(qs.get('chat')) || null, drafts: {}, chat: null, alive: true };

  const filters = h('div', { class: 'sup-filters', role: 'tablist' });
  const catRow = h('div', { class: 'sup-cats' });
  const dateRow = h('div', { class: 'sup-dates' });
  const listEl = h('div', { class: 'sup-list', role: 'list' });
  const detailEl = h('div', { class: 'sup-detail' });
  const teamEl = me.admin ? h('details', { class: 'sup-team' }) : null;
  const side = h('aside', { class: 'sup-side' }, filters, catRow, dateRow, listEl);
  const layout = h('div', { class: 'sup-layout' }, side, detailEl);
  if (teamEl) side.append(teamEl); // collapsed at the bottom of the list sidebar
  view.append(head, layout);

  function query() {
    const p = new URLSearchParams({ status: S.status });
    if (S.category) p.set('category', S.category);
    if (S.range && S.range !== 'custom') p.set('range', S.range);
    if (S.range === 'custom') { if (S.from) p.set('from', S.from); if (S.to) p.set('to', S.to); }
    return p.toString();
  }
  const DATES = [['', 'Any time'], ['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['custom', 'Custom']];
  function paintDates() {
    const kids = [h('span', { class: 'sup-i sup-dates-ic', html: icon('calendar', { size: 13 }) }),
      ...DATES.map(([id, label]) => h('button', { class: `sup-date${S.range === id ? ' on' : ''}`, type: 'button', 'aria-pressed': String(S.range === id),
        onclick: () => { S.range = id; if (id !== 'custom' || (S.from || S.to)) load(); else paintDates(); } }, label))];
    if (S.range === 'custom') {
      const from = h('input', { class: 'input sup-dt', type: 'date', value: S.from, 'aria-label': 'From date', max: S.to || undefined });
      const to = h('input', { class: 'input sup-dt', type: 'date', value: S.to, 'aria-label': 'To date', min: S.from || undefined });
      const apply = () => { S.from = from.value; S.to = to.value; load(); };
      from.addEventListener('change', apply); to.addEventListener('change', apply);
      kids.push(h('div', { class: 'sup-range' }, from, h('span', { class: 'muted tiny' }, '–'), to));
    }
    dateRow.replaceChildren(...kids);
  }
  function paintFilters() {
    paintDates();
    filters.replaceChildren(...STATUSES.map(([id, label]) => h('button', {
      class: `sup-tab${S.status === id ? ' on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(S.status === id),
      onclick: () => { S.status = id; load(); },
    }, label, ['open', 'pending', 'closed'].includes(id) && S.counts[id] ? h('span', { class: 'sup-count' }, String(S.counts[id])) : null)));
    catRow.replaceChildren(
      h('button', { class: `support-chip sm${!S.category ? ' on' : ''}`, type: 'button', onclick: () => { S.category = ''; load(); } }, 'All topics'),
      ...cats.map((c) => h('button', { class: `support-chip sm${S.category === c.id ? ' on' : ''}`, type: 'button', 'data-cat': c.id, onclick: () => { S.category = S.category === c.id ? '' : c.id; load(); } },
        h('span', { class: 'support-chip-ic', html: icon(c.icon, { size: 12 }) }), c.label)));
  }
  const statusPill = (t) => t ? h('span', { class: `sup-status s-${t.status}` }, `#${t.id} · ${t.status}`) : h('span', { class: 'sup-status s-ai' }, 'AI chat');
  function paintList() {
    if (!S.items.length) { listEl.replaceChildren(h('p', { class: 'muted small sup-empty' }, 'Nothing here.')); return; }
    listEl.replaceChildren(...S.items.map((it) => {
      const cat = catOf(it.category);
      return h('button', { class: `sup-item${S.chatId === it.chatId ? ' on' : ''}`, type: 'button', role: 'listitem', onclick: () => open(it.chatId) },
        avatar(it.user.name, it.user.avatarUrl, 'sm'),
        h('div', { class: 'sup-item-main' },
          h('div', { class: 'sup-item-top' }, h('b', null, it.user.name), h('time', null, timeAgo(it.lastMessageAt))),
          h('div', { class: 'sup-item-msg' }, it.lastMessage || ''),
          h('div', { class: 'sup-item-tags' }, statusPill(it.ticket), cat ? h('span', { class: 'support-chip xs', 'data-cat': cat.id }, h('span', { class: 'support-chip-ic', html: icon(cat.icon, { size: 11 }) }), cat.label) : null,
            it.responders && it.responders.length ? h('span', { class: 'sup-resp', title: 'Responded' }, I('userCheck', 12), it.responders.join(', ')) : null)));
    }));
  }
  async function load() {
    paintFilters();
    try {
      const r = await api(`/api/support/items?${query()}`);
      S.items = r.items; S.counts = r.counts || S.counts;
    } catch (e) { toastErr(e); }
    paintFilters(); paintList();
    if (S.chatId) open(S.chatId, true); else if (!narrow() && S.items[0]) open(S.items[0].chatId, true); else paintDetail();
  }
  async function open(id, quiet) {
    S.chatId = id;
    layout.classList.add('has-detail');
    try { S.chat = (await api(`/api/support/chats/${id}`)).chat; } catch (e) { if (!quiet) toastErr(e); S.chat = null; }
    try { history.replaceState(history.state, '', `/supports?chat=${id}`); } catch { /* ignore */ }
    paintList(); paintDetail();
  }
  async function act(path, body) {
    try { const r = await api(path, { method: 'POST', body: body || {} }); if (r.chat) S.chat = r.chat; paintDetail(); refreshList(); refreshSupportBadge(); } catch (e) { toastErr(e); }
  }
  let listT = null;
  function refreshList() { clearTimeout(listT); listT = setTimeout(async () => { try { const r = await api(`/api/support/items?${query()}`); S.items = r.items; S.counts = r.counts || S.counts; paintFilters(); paintList(); } catch { /* offline */ } }, 200); }

  const kb = (n) => (n ? (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`) : '');
  function attEl(a) {
    if (!a) return null;
    const src = a.url || a.dataUrl || '';
    if (a.kind === 'image' || String(a.mime || '').startsWith('image/')) return h('div', { class: 'sup-att' }, h('a', { href: src, target: '_blank', rel: 'noopener' }, h('img', { class: 'msg-img', src, alt: a.name || 'image', loading: 'lazy' })));
    if (a.kind === 'voice' || String(a.mime || '').startsWith('audio/')) return h('div', { class: 'sup-att' }, h('audio', { src, controls: true, preload: 'metadata' }));
    if (String(a.mime || '').startsWith('video/')) return h('div', { class: 'sup-att' }, h('video', { src, controls: true, preload: 'metadata', style: { maxWidth: '260px', borderRadius: '10px' } }));
    return h('div', { class: 'sup-att' }, h('a', { class: 'msg-file', href: src, target: '_blank', rel: 'noopener', download: a.name || 'file', html: icon('paperclip', { size: 16 }) + `<span>${esc(a.name || 'file')}</span>${a.size ? ` <small class="muted">${kb(a.size)}</small>` : ''}` }));
  }
  function bubble(m) {
    if (m.senderType === 'system') return h('div', { class: 'sup-sys' }, m.body);
    const mine = m.senderType !== 'user';
    return h('div', { class: `sup-msg${mine ? ' out' : ''} t-${m.senderType}` },
      h('div', { class: 'sup-bubble' },
        h('div', { class: 'sup-who' }, m.senderType === 'user' ? (S.chat.user?.name || 'User') : m.senderType === 'ai' ? 'Support AI' : (m.staff?.name || 'Staff')),
        m.body ? h('div', { class: 'sup-txt' }, m.body) : null,
        attEl(m.attachment),
        m.senderType === 'staff' && m.staff ? h('div', { class: 'support-signoff' }, m.staff.firstName) : null,
        h('time', null, timeAgo(m.createdAt))));
  }
  function paintDetail() {
    const c = S.chat;
    if (!c) { detailEl.replaceChildren(h('div', { class: 'sup-blank muted' }, I('headphones', 28), h('p', null, 'Pick a chat or ticket'))); return; }
    const t = c.tickets.find((x) => x.status !== 'closed') || c.tickets[0] || null;
    const mineHuman = c.handledBy && Number(c.handledBy.id) === Number(state.user.id);
    const actions = h('div', { class: 'sup-actions' },
      narrow() ? ib('chevronLeft', 'Back to list', () => { layout.classList.remove('has-detail'); S.chatId = null; }) : null,
      mineHuman ? ib('sparkles', 'Hand back to AI', () => act(`/api/support/chats/${c.chatId}/handback`)) : ib('hand', c.handledBy ? `Take over from ${c.handledBy.name}` : 'Pick up chat (pauses AI)', () => act(`/api/support/chats/${c.chatId}/pickup`)),
      t && t.status !== 'closed' && !(t.assignedTo && Number(t.assignedTo.id) === Number(state.user.id)) ? ib('userCheck', 'Assign to me', () => act(`/api/support/tickets/${t.id}/assign`)) : null,
      t && t.status !== 'closed' ? ib('checkCircle', `Close ticket #${t.id}`, async () => { if (await confirmDlg(`Close ticket #${t.id}? The AI answers this chat again after closing.`, { ok: 'Close ticket' })) act(`/api/support/tickets/${t.id}/status`, { status: 'closed' }); }) : null,
      t && t.status === 'closed' ? ib('refresh', `Reopen ticket #${t.id}`, () => act(`/api/support/tickets/${t.id}/status`, { status: 'open' })) : null,
      !t || t.status === 'closed' ? ib('ticket', 'Open a ticket', () => act(`/api/support/chats/${c.chatId}/ticket`, { category: c.category || 'other' })) : null);
    const meta = h('div', { class: 'sup-meta' },
      t ? h('span', null, statusPill(t)) : statusPill(null),
      catOf(t?.category || c.category) ? h('span', { class: 'support-chip xs', 'data-cat': t?.category || c.category }, h('span', { class: 'support-chip-ic', html: icon(catOf(t?.category || c.category).icon, { size: 11 }) }), catOf(t?.category || c.category).label) : null,
      c.handledBy ? h('span', { class: 'sup-kv' }, I('hand', 12), `With ${c.handledBy.name} · AI paused`) : h('span', { class: 'sup-kv' }, I('sparkles', 12), 'AI answering'),
      t && t.assignedTo ? h('span', { class: 'sup-kv' }, I('userCheck', 12), `Assigned: ${t.assignedTo.name}`) : null,
      c.responders.length ? h('span', { class: 'sup-kv' }, I('reply', 12), `Responded: ${c.responders.join(', ')}`) : null,
      t && t.closedBy ? h('span', { class: 'sup-kv' }, I('checkCircle', 12), `Closed by ${t.closedBy.name} ${timeAgo(t.closedAt)}`) : null);
    const log = h('div', { class: 'sup-log' }, ...c.messages.map(bubble));
    const composer = pillComposer({
      placeholder: `Reply as Support, signed “${(state.user.displayName || state.user.username || '').split(/\s+/)[0]}”`, maxLength: 4000,
      upload: (f, purpose, opts) => uploadFile(f, { purpose: purpose === 'voice' ? 'voice' : 'chat', ...(opts || {}) }),
      drafts: S.drafts, draftKey: `c${c.chatId}`,
      onSend: async (text, attachment) => {
        try { const r = await api(`/api/support/chats/${c.chatId}/reply`, { method: 'POST', body: { text, attachment: attachment || undefined } }); S.chat = r.chat; delete S.drafts[`c${c.chatId}`]; paintDetail(); refreshList(); }
        catch (e) { toastErr(e); return false; } // keep the text and attachment in the composer
      },
    });
    const tickets = c.tickets.length > 1 ? h('details', { class: 'sup-tix' }, h('summary', null, `${c.tickets.length} tickets`),
      ...c.tickets.map((x) => h('div', { class: 'sup-tix-row' }, statusPill(x), h('span', null, x.subject || x.reason || ''), x.responders.length ? h('span', { class: 'muted' }, `· ${x.responders.join(', ')}`) : null, x.closedBy ? h('span', { class: 'muted' }, `· closed by ${x.closedBy.name}`) : null))) : null;
    detailEl.replaceChildren(
      h('header', { class: 'sup-dhead' }, avatar(c.user?.name, c.user?.avatarUrl, 'sm'), h('div', { class: 'grow min0' }, h('b', null, c.user?.name), h('div', { class: 'tiny muted' }, '@' + (c.user?.username || ''))), actions),
      meta, tickets || '', log,
      h('div', { class: 'sup-compose' }, composer.el));
    log.scrollTop = log.scrollHeight;
  }

  async function paintTeam() {
    if (!teamEl) return;
    let team = [];
    try { team = (await api('/api/support/team')).team; } catch (e) { toastErr(e); }
    const input = h('input', { class: 'input sm', placeholder: 'Registered username', 'aria-label': 'Username to add' });
    const add = async () => {
      try { team = (await api('/api/support/team', { method: 'POST', body: { username: input.value } })).team; toast('Added to the Support team', { icon: 'check' }); input.value = ''; paintRows(); } catch (e) { toastErr(e); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const rows = h('div', { class: 'sup-team-rows' });
    const paintRows = () => rows.replaceChildren(...(team.length ? team.map((m) => h('div', { class: 'sup-team-row' }, avatar(m.name, null, 'sm'), h('div', { class: 'grow min0' }, h('b', null, m.name), h('div', { class: 'tiny muted' }, `@${m.username}${m.addedBy ? ` · added by @${m.addedBy}` : ''}`)),
      ib('trash', `Remove @${m.username}`, async () => { if (!(await confirmDlg(`Remove @${m.username} from the Support team?`, { ok: 'Remove', danger: true }))) return; try { team = (await api(`/api/support/team/${m.id}`, { method: 'DELETE' })).team; paintRows(); } catch (e) { toastErr(e); } }))) : [h('p', { class: 'muted small' }, 'No support staff yet. Site admins always have access.')]));
    paintRows();
    teamEl.replaceChildren(h('summary', null, I('users', 16), h('b', null, 'Support team'), h('span', { class: 'tiny muted sup-team-sub' }, 'Supports page only')),
      h('div', { class: 'sup-team-add' }, input, h('button', { class: 'btn sm primary', type: 'button', onclick: add }, 'Add')), rows);
  }

  const onLive = () => { if (!S.alive) return; refreshList(); if (S.chatId) open(S.chatId, true); };
  bus.addEventListener('support-update', onLive);
  bus.addEventListener('support-ticket', onLive);
  await load();
  paintTeam();
  return { unmount() { view.classList.remove('sup-view'); S.alive = false; bus.removeEventListener('support-update', onLive); bus.removeEventListener('support-ticket', onLive); } };
}
