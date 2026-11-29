import { icon } from '../icons.js';
import { h, api, toast, toastErr } from '../ui.js';
import { empty } from '../components.js';
import { navigate, requireLogin, setPageTitle, loginUrl } from '../app.js';

export async function mount(view, params) {
  setPageTitle('Project invite');
  view.className = 'main';
  const token = params.token;
  const root = h('div', { class: 'page-narrow col', style: { gap: '1rem', padding: '2rem 1rem' } });
  view.replaceChildren(root);
  try {
    const inv = await api(`/api/projects/invite/${encodeURIComponent(token)}`);
    if (inv.accepted) {
      root.append(empty('check', 'This invite has already been used', 'Ask the owner for a new link if you still need access.'));
      return;
    }
    root.append(
      h('div', { class: 'col', style: { gap: '.5rem', maxWidth: '28rem' } },
        h('p', { class: 'tiny muted' }, 'You’ve been invited to a project'),
        h('h1', { class: 'page-title' }, inv.title || 'Untitled'),
        h('p', { class: 'muted' }, `You’ll join as ${inv.role === 'viewer' ? 'a viewer' : 'an editor'}.`),
        h('button', {
          class: 'btn primary',
          type: 'button',
          html: icon('login', { size: 16 }) + 'Accept invite',
          onclick: async () => {
            if (!requireLogin()) { location.href = loginUrl(location.pathname); return; }
            try {
              const r = await api(`/api/projects/invite/${encodeURIComponent(token)}/accept`, { method: 'POST', body: {} });
              toast('You’re in', { icon: 'check', group: 'content' });
              navigate(`/p/${r.project.slug}`);
            } catch (e) { toastErr(e); }
          },
        }),
      ),
    );
  } catch (e) {
    toastErr(e);
    root.append(empty('alert', 'This invite is not valid', 'It may have been revoked, or the link is incomplete.'));
  }
}
