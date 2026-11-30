// /projects: list, create, and join the projects you own or have been invited to.
import { icon } from '../icons.js';
import { h, api, toast, toastErr, timeAgo, avatar, sheet, frag, debounce } from '../ui.js';
import { empty } from '../components.js';
import { navigate, requireLogin, setPageTitle } from '../app.js';
import { filterBar } from './discover.js';

const FILTERS = [
  ['all', 'All', 'fileText'],
  ['mine', 'Mine', 'user'],
  ['shared', 'Shared with me', 'users'],
  ['public', 'Public', 'globe'],
];
const SORTS = [
  ['updated', 'Recently updated', 'history'],
  ['newest', 'Newest', 'sparkle'],
];

function visBadge(v) {
  return h('span', { class: `proj-vis${v === 'public' ? ' public' : ''}` }, v === 'public' ? 'Public' : 'Private');
}

function roleLabel(role) {
  if (role === 'owner') return 'Owner';
  if (role === 'editor') return 'Editor';
  if (role === 'viewer') return 'Viewer';
  return '';
}

function card(p) {
  return h('button', {
    class: 'proj-card',
    type: 'button',
    onclick: () => navigate(`/p/${p.slug}`),
  },
    h('div', { class: 'row gap-s' }, visBadge(p.visibility), roleLabel(p.role) ? h('span', { class: 'tiny muted' }, roleLabel(p.role)) : null),
    h('h3', null, p.title || 'Untitled'),
    (p.excerpt || p.description) ? h('p', null, p.excerpt || p.description) : null,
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

export async function mount(view, params = {}) {
  if (!requireLogin()) return;
  setPageTitle('Projects');
  document.body.dataset.page = 'projects';
  view.className = 'main';
  const q0 = params.q || '';
  const values = {
    filter: ['all', 'mine', 'shared', 'public'].includes(params.filter) ? params.filter : 'all',
    sort: params.sort === 'newest' ? 'newest' : 'updated',
  };
  let q = q0;
  let cap = 0, remaining = null;

  const input = h('input', { class: 'input', type: 'search', placeholder: 'Search projects...', value: q, 'aria-label': 'Search projects' });
  const searchLine = h('div', { class: 'search-line' }, frag(icon('search', { size: 20 })), input);
  const results = h('div');
  const newBtn = h('button', {
    class: 'btn primary proj-new',
    type: 'button',
    html: icon('plus', { size: 16 }) + ' New project',
    onclick: () => createSheet({ remaining, cap, onCreated: () => load() }),
  });
  const filters = filterBar({
    fields: [
      { key: 'filter', title: 'All', icon: 'fileText', options: FILTERS, alwaysSet: true },
      { key: 'sort', title: 'Recently updated', icon: 'history', options: SORTS, alwaysSet: true },
    ],
    values,
    onChange: () => sync(),
  });

  view.replaceChildren(
    h('div', { class: 'proj-list page-wide' },
      h('div', { class: 'dz-head' },
        h('h1', { class: 'dz-title', html: icon('fileText', { size: 22 }) + 'Projects' }),
        searchLine,
        filters,
        newBtn,
      ),
      results,
    ),
  );

  function sync() {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (values.filter && values.filter !== 'all') sp.set('filter', values.filter);
    if (values.sort && values.sort !== 'updated') sp.set('sort', values.sort);
    history.replaceState({}, '', location.pathname + (sp.toString() ? '?' + sp : ''));
    load();
  }

  let seq = 0;
  async function load() {
    const my = ++seq;
    results.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    try {
      const sp = new URLSearchParams();
      if (q) sp.set('q', q);
      if (values.filter) sp.set('filter', values.filter);
      if (values.sort) sp.set('sort', values.sort);
      const r = await api('/api/projects?' + sp);
      if (my !== seq) return;
      cap = r.cap || 0;
      remaining = r.remaining;
      const list = r.projects || [];
      if (!list.length) {
        const searched = !!q || values.filter !== 'all';
        results.replaceChildren(empty(
          'fileText',
          searched ? (q ? `Nothing matches “${q}”` : 'No projects here') : 'No projects yet',
          searched ? 'Try another search or filter.' : 'Start a document, invite editors, and share it in a meeting.',
          searched ? null : h('button', { class: 'btn primary', type: 'button', onclick: () => createSheet({ remaining, cap, onCreated: () => load() }) }, 'Create a project'),
        ));
      } else {
        results.replaceChildren(h('div', { class: 'proj-grid' }, ...list.map(card)));
      }
    } catch (e) {
      if (my !== seq) return;
      toastErr(e);
      results.replaceChildren(h('p', { class: 'muted' }, 'Could not load your projects.'));
    }
  }

  input.addEventListener('input', debounce(() => { q = input.value.trim(); sync(); }, 280));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { q = input.value.trim(); sync(); } });
  load();
}

export { createSheet, visBadge, card };
