// v119 Supports: the top-nav button (admins + support staff only), its open-ticket badge, and the
// ring + toast when a new ticket comes in over /ws/me.
import { h, api, toast } from './ui.js';
import { icon } from './icons.js';

let role = null;
export const supportRole = () => role;

function paint(open) {
  const btn = document.querySelector('[data-nav-supports]');
  if (!btn) return;
  let b = btn.querySelector('.nav-badge');
  if (!open) { b?.remove(); return; }
  if (!b) { b = h('span', { class: 'nav-badge' }); btn.append(b); }
  b.textContent = open > 99 ? '99+' : String(open);
  b.setAttribute('aria-label', `${open} open tickets`);
}

/** Show (or remove) the Supports button next to Books for the signed-in user. */
export async function initSupportNav(user, navigate) {
  document.querySelectorAll('[data-nav-supports]').forEach((n) => n.remove());
  role = null;
  if (!user) return;
  try { role = await api('/api/support/me'); } catch { role = null; }
  if (!role || !role.staff) return;
  const books = document.querySelector('.topnav [data-nav-books]');
  if (!books) return;
  const btn = h('a', {
    class: 'topnav-supports icon-btn', href: '/supports', 'data-link': '', 'data-nav-supports': '', 'data-nav': '/supports',
    'data-tip': 'Supports', 'aria-label': 'Supports', html: icon('headphones', { size: 18 }),
  });
  books.after(btn);
  paint(role.counts ? role.counts.open : 0);
  btn.addEventListener('click', (e) => { if (navigate) { e.preventDefault(); navigate('/supports'); } });
}

export async function refreshSupportBadge() {
  if (!role || !role.staff) return;
  try { const r = await api('/api/support/me'); role = r; paint(r.counts ? r.counts.open : 0); } catch { /* offline */ }
}

/** A new ticket: ring briefly and offer to open it. */
export function onSupportEvent(m) {
  if (!role || !role.staff) return;
  refreshSupportBadge();
  if (m.type !== 'support-ticket' || !m.ring || !m.ticket) return;
  import('./messages/tones.js').then((t) => { const stop = t.startRingtone(); setTimeout(stop, 3500); }).catch(() => {});
  toast(`New support ticket #${m.ticket.id} · ${m.ticket.categoryLabel || m.ticket.category} · ${m.ticket.user}`, {
    icon: 'headphones', group: 'admin', ms: 15000,
    action: { label: 'Open', run: () => import('./app.js').then((a) => a.navigate(`/supports?chat=${m.ticket.chatId}`)) },
  });
}
