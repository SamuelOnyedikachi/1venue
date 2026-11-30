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
    if (inv.declined) {
      root.append(empty('x', 'This invite was declined', 'Ask the owner if you still need access.'));
      return;
    }
    if (inv.expired) {
      root.append(empty('alert', 'This invite has expired', 'Ask the owner to send a new invite.'));
      return;
    }
    const comment = h('input', { class: 'input', placeholder: 'Comment to decline (required)', hidden: true });
    const reason = h('input', { class: 'input', placeholder: 'Why are you reporting this?', hidden: true });
    const needAuth = () => {
      if (!requireLogin()) { location.href = loginUrl(location.pathname); return true; }
      return false;
    };
    const act = async (action) => {
      if (needAuth()) return;
      try {
        if (action === 'decline' && !comment.value.trim()) { comment.hidden = false; comment.focus(); return toast('Add a short comment to decline', { icon: 'info' }); }
        if (action === 'report' && !reason.value.trim()) { reason.hidden = false; comment.hidden = false; reason.focus(); return toast('Please say why you’re reporting this invite', { icon: 'info' }); }
        const r = await api(`/api/projects/invite/${encodeURIComponent(token)}/${action}`, {
          method: 'POST',
          body: action === 'accept' ? {} : { comment: comment.value, reason: reason.value },
        });
        if (action === 'accept') {
          toast('You’re in', { icon: 'check', group: 'content' });
          navigate(`/p/${r.project.slug}`);
        } else {
          toast(action === 'report' ? 'Report sent' : 'Invite declined', { icon: 'check' });
          root.replaceChildren(empty('check', action === 'report' ? 'Report sent' : 'Invite declined', action === 'report' ? 'Thanks. This invite was declined and reviewed by our team.' : 'The owner has been told you declined.'));
        }
      } catch (e) { toastErr(e); }
    };
    root.append(
      h('div', { class: 'col', style: { gap: '.5rem', maxWidth: '28rem' } },
        h('p', { class: 'tiny muted' }, inv.inviter ? `${inv.inviter} invited you to a project` : 'You’ve been invited to a project'),
        h('h1', { class: 'page-title' }, inv.title || 'Untitled'),
        h('p', { class: 'muted' }, `You’ll join as ${inv.role === 'viewer' ? 'a viewer' : 'an editor'}.`),
        h('div', { class: 'row wrap', style: { gap: '.5rem' } },
          h('button', { class: 'btn primary', type: 'button', html: icon('login', { size: 16 }) + 'Accept invite', onclick: () => act('accept') }),
          h('button', { class: 'btn', type: 'button', onclick: () => act('decline') }, 'Decline'),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => act('report') }, 'Report'),
        ),
        reason,
        comment,
      ),
    );
  } catch (e) {
    toastErr(e);
    root.append(empty('alert', 'This invite is not valid', 'It may have been revoked, or the link is incomplete.'));
  }
}
