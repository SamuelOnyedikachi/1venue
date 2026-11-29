// /projects: list, create, and join the projects you own or have been invited to.
import { icon } from '../icons.js';
import { h, api, toast, toastErr, timeAgo, avatar, sheet } from '../ui.js';
import { empty } from '../components.js';
import { navigate, requireLogin, setPageTitle, state } from '../app.js';

function visBadge(v) {
  return h('span', { class: `proj-vis${v === 'public' ? ' public' : ''}` }, v === 'public' ? 'Public' : 'Private');
}

function card(p) {
  return h('button', {
    class: 'proj-card',
    type: 'button',
    onclick: () => navigate(`/p/${p.slug}`),
  },
    h('div', { class: 'row gap-s' }, visBadge(p.visibility), h('span', { class: 'tiny muted' }, p.role || '')),
    h('h3', null, p.title || 'Untitled'),
    p.description ? h('p', null, p.description) : null,
    h('div', { class: 'proj-card-meta' },
      avatar(p.ownerName, p.ownerAvatar, 'xs'),
      h('span', null, p.ownerName || ''),
      h('span', null, '·'),
      h('span', null, p.updatedAt ? timeAgo(p.updatedAt) : ''),
    ),
  );
}

function createSheet({ onCreated, remaining, cap }) {
  const s = sheet({ title: 'New project', icon: 'fileText', group: 'content' });
  const title = h('input', { class: 'input', placeholder: 'Project title', maxlength: 120 });
  const desc = h('textarea', { class: 'textarea', placeholder: 'A short description (optional)', rows: 3, maxlength: 500 });
  const vis = h('select', { class: 'input' },
    h('option', { value: 'private' }, 'Private — invite only'),
    h('option', { value: 'public' }, 'Public — anyone can read, and can request to edit'),
  );
  const note = cap > 0
    ? h('p', { class: 'tiny muted' }, remaining === 0 ? 'You’ve used the projects on your plan. Upgrade to add more.' : `${remaining} of ${cap} projects left on your plan.`)
    : null;
  const go = async () => {
    try {
      const r = await api('/api/projects', { method: 'POST', body: { title: title.value, description: desc.value, visibility: vis.value } });
      s.close();
      toast('Project created', { icon: 'check', group: 'content' });
      if (onCreated) onCreated(r.project);
      else navigate(`/p/${r.project.slug}`);
    } catch (e) { toastErr(e); }
  };
  s.body.append(
    h('div', { class: 'proj-form' },
      h('label', null, 'Title', title),
      h('label', null, 'Description', desc),
      h('label', null, 'Visibility', vis),
      note,
      h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '.4rem' } },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', onclick: go, disabled: cap > 0 && remaining === 0 }, 'Create'),
      ),
    ),
  );
  setTimeout(() => title.focus(), 50);
}

export async function mount(view) {
  if (!requireLogin()) return;
  setPageTitle('Projects');
  view.className = 'main';
  const root = h('div', { class: 'proj-list page-wide' });
  view.replaceChildren(root);
  root.append(h('p', { class: 'muted' }, 'Loading…'));
  try {
    const r = await api('/api/projects');
    const cap = r.cap || 0;
    const remaining = r.remaining;
    const newBtn = h('button', {
      class: 'btn primary',
      type: 'button',
      html: icon('plus', { size: 16 }) + 'New project',
      onclick: () => createSheet({ remaining, cap }),
    });
    root.replaceChildren(
      h('div', { class: 'proj-list-head' },
        h('div', null,
          h('h1', { class: 'page-title' }, 'Projects'),
          h('p', { class: 'muted', style: { margin: '.25rem 0 0' } },
            cap > 0
              ? `A document you can write, share, and export. Your plan includes ${cap} project${cap === 1 ? '' : 's'}.`
              : 'A document you can write, share live, and export to Word, PDF or Markdown.',
          ),
        ),
        newBtn,
      ),
    );
    const list = r.projects || [];
    if (!list.length) {
      root.append(empty('fileText', 'No projects yet', 'Start a document, invite editors, and share it in a meeting.',
        h('button', { class: 'btn primary', type: 'button', onclick: () => createSheet({ remaining, cap }) }, 'Create a project')));
    } else {
      root.append(h('div', { class: 'proj-grid' }, ...list.map(card)));
    }
  } catch (e) {
    toastErr(e);
    root.replaceChildren(h('p', { class: 'muted' }, 'Could not load your projects.'));
  }
}

export { createSheet, visBadge, card };
