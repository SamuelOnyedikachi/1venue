import { icon } from '../icons.js';
import { h, avatar, timeAgo } from '../ui.js';
import { filterCommits, highlightParts, formatCommitLabel, matchesSpecial } from '../lib/commit-search.js';

let comboSeq = 0;

function highlighted(text, query) {
  const span = document.createElement('span');
  for (const part of highlightParts(text, query)) {
    if (part.match) {
      const mark = document.createElement('mark');
      mark.className = 'proj-combo-mark';
      mark.textContent = part.text;
      span.appendChild(mark);
    } else {
      span.appendChild(document.createTextNode(part.text));
    }
  }
  return span;
}

export function specialCompareOptions({ commits = [], uncommitted = null, user = null } = {}) {
  const latest = commits[0] || null;
  const items = [{
    id: 'latest',
    value: 'latest',
    label: 'Current / latest',
    hint: latest?.shortHash || '',
    keywords: ['current', 'latest', 'head'],
    special: true,
    author: latest?.author || null,
  }];
  if (uncommitted && Number(uncommitted.changes) > 0) {
    const name = user?.displayName || user?.name || 'You';
    items.push({
      id: 'working',
      value: 'working',
      label: 'Working copy',
      hint: 'Uncommitted',
      keywords: ['working', 'copy', 'uncommitted', 'working-copy'],
      special: true,
      author: { name, avatarUrl: user?.avatarUrl || user?.avatar_url || null },
    });
  }
  return items;
}

export function createCommitCombobox({
  placeholder = 'Compare…',
  commits = [],
  specials = [],
  value = '',
  onChange,
  searchRemote,
} = {}) {
  const uid = `proj-combo-${++comboSeq}`;
  const listId = `${uid}-list`;
  let open = false;
  let active = -1;
  let query = '';
  let selectedValue = value || '';
  let selectedItem = findItem(selectedValue);
  let remoteExtra = [];
  let remoteTimer = 0;
  let destroyed = false;
  let items = [];

  const input = h('input', {
    class: 'proj-combo-input',
    type: 'text',
    role: 'combobox',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': listId,
    'aria-haspopup': 'listbox',
    placeholder,
  });
  const clearBtn = h('button', {
    class: 'proj-combo-clear',
    type: 'button',
    'aria-label': 'Clear',
    html: icon('x', { size: 14 }),
  });
  clearBtn.hidden = true;
  const field = h('div', { class: 'proj-combo-field' },
    h('span', { class: 'proj-combo-search', html: icon('search', { size: 16 }) }),
    input,
    clearBtn,
  );
  const el = h('div', { class: 'proj-combo' }, field);
  const list = h('ul', {
    class: 'proj-combo-list',
    id: listId,
    role: 'listbox',
    hidden: true,
  });

  function findItem(val) {
    if (!val) return null;
    return specials.find((s) => s.value === val)
      || commits.find((c) => c.hash === val || c.shortHash === val || String(c.id) === String(val))
      || remoteExtra.find((c) => c.hash === val || c.shortHash === val)
      || null;
  }

  function syncField() {
    if (document.activeElement === input && open && query) {
      /* keep the text the user is typing */
    } else if (selectedItem) {
      input.value = formatCommitLabel(selectedItem);
    } else if (document.activeElement !== input) {
      input.value = '';
    }
    clearBtn.hidden = !selectedValue;
  }

  function setSelected(item, val) {
    selectedItem = item || findItem(val) || null;
    selectedValue = val || (item && (item.value || item.hash)) || '';
    query = '';
    syncField();
    onChange?.(selectedValue, selectedItem);
  }

  function allCommits() {
    const seen = new Set(commits.map((c) => c.hash));
    return commits.concat(remoteExtra.filter((c) => c.hash && !seen.has(c.hash)));
  }

  function visible() {
    const q = query;
    const specs = specials.filter((s) => matchesSpecial(s, q));
    const { items: found } = filterCommits(allCommits(), q);
    return { specs, found, empty: !specs.length && !found.length };
  }

  function optionId(i) { return `${uid}-opt-${i}`; }

  function renderList() {
    const vis = visible();
    items = [...vis.specs, ...vis.found];
    list.replaceChildren();
    if (vis.empty) {
      list.appendChild(h('li', { class: 'proj-combo-empty', role: 'presentation' }, 'No matching commits'));
      active = -1;
      input.removeAttribute('aria-activedescendant');
      return;
    }
    if (active >= items.length) active = items.length - 1;
    if (active < 0) active = 0;
    items.forEach((item, i) => {
      const isSpecial = !!item.special;
      const author = item.author || {};
      const msg = isSpecial ? item.label : (item.message || 'Commit');
      const hash = isSpecial
        ? (item.id === 'latest' ? (item.hint || '') : '')
        : (item.shortHash || String(item.hash || '').slice(0, 7));
      const when = isSpecial
        ? (item.id === 'working' ? 'Uncommitted' : 'Latest')
        : timeAgo(item.createdAt);
      const row = h('div', {
        class: 'proj-combo-opt' + (i === active ? ' on' : ''),
        id: optionId(i),
        role: 'option',
        'aria-selected': i === active ? 'true' : 'false',
      });
      row.appendChild(avatar(author.name || (isSpecial ? item.label : 'Someone'), author.avatarUrl || author.avatar_url || null, 'sm'));
      const body = h('div', { class: 'proj-combo-opt-body' });
      const msgEl = h('span', { class: 'proj-combo-opt-msg' });
      msgEl.appendChild(highlighted(msg, query));
      body.appendChild(msgEl);
      const meta = h('span', { class: 'proj-combo-opt-meta' });
      if (hash) {
        const hashEl = h('span', { class: 'proj-combo-hash' });
        hashEl.appendChild(highlighted(hash, query));
        meta.appendChild(hashEl);
      }
      if (when) meta.appendChild(h('span', { class: 'proj-combo-time' }, when));
      body.appendChild(meta);
      row.appendChild(body);
      row.addEventListener('mousedown', (e) => { e.preventDefault(); pick(item); });
      row.addEventListener('mouseenter', () => { active = i; paintActive(); });
      const li = h('li', { role: 'presentation' });
      li.appendChild(row);
      list.appendChild(li);
    });
    input.setAttribute('aria-activedescendant', optionId(active));
  }

  function paintActive() {
    [...list.querySelectorAll('.proj-combo-opt')].forEach((node, i) => {
      node.classList.toggle('on', i === active);
      node.setAttribute('aria-selected', i === active ? 'true' : 'false');
    });
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', optionId(active));
      list.querySelector(`#${optionId(active)}`)?.scrollIntoView({ block: 'nearest' });
    }
  }

  function place() {
    const r = field.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(r.width, 280), Math.max(160, vw - 16));
    list.style.position = 'fixed';
    list.style.zIndex = '96';
    list.style.width = `${width}px`;
    list.style.left = `${Math.max(8, Math.min(r.left, vw - width - 8))}px`;
    const spaceBelow = vh - r.bottom - 8;
    const spaceAbove = r.top - 8;
    const maxH = Math.min(320, Math.max(140, spaceBelow >= spaceAbove ? spaceBelow : spaceAbove));
    list.style.maxHeight = `${maxH}px`;
    if (spaceBelow < 160 && spaceAbove > spaceBelow) {
      list.style.top = 'auto';
      list.style.bottom = `${vh - r.top + 4}px`;
    } else {
      list.style.top = `${r.bottom + 4}px`;
      list.style.bottom = 'auto';
    }
  }

  function show() {
    if (destroyed) return;
    if (!list.isConnected) document.body.appendChild(list);
    open = true;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    renderList();
    place();
  }

  function hide({ restore = true } = {}) {
    open = false;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
    if (restore) syncField();
  }

  function pick(item) {
    const val = item.value || item.hash;
    setSelected(item, val);
    hide({ restore: true });
  }

  function onDocPointer(e) {
    if (!open) return;
    if (el.contains(e.target) || list.contains(e.target)) return;
    hide();
  }

  function onReposition() {
    if (open) place();
  }

  input.addEventListener('focus', () => {
    query = '';
    show();
  });
  input.addEventListener('input', () => {
    query = input.value;
    if (selectedValue && formatCommitLabel(selectedItem) !== input.value) {
      selectedValue = '';
      selectedItem = null;
      clearBtn.hidden = true;
      onChange?.('', null);
    }
    show();
    if (typeof searchRemote === 'function' && query.trim()) {
      clearTimeout(remoteTimer);
      remoteTimer = setTimeout(async () => {
        try {
          const extra = await searchRemote(query.trim());
          if (Array.isArray(extra)) remoteExtra = extra;
          if (open) { renderList(); place(); }
        } catch (_) { /* keep local results */ }
      }, 200);
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) { show(); return; }
      if (!items.length) return;
      active = (active + 1) % items.length;
      paintActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { show(); return; }
      if (!items.length) return;
      active = (active - 1 + items.length) % items.length;
      paintActive();
    } else if (e.key === 'Enter') {
      if (open && active >= 0 && items[active]) {
        e.preventDefault();
        pick(items[active]);
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        hide();
      }
    } else if (e.key === 'Tab') {
      if (open) hide();
    }
  });
  clearBtn.addEventListener('mousedown', (e) => e.preventDefault());
  clearBtn.addEventListener('click', () => {
    setSelected(null, '');
    input.value = '';
    query = '';
    input.focus();
    show();
  });

  document.addEventListener('mousedown', onDocPointer);
  window.addEventListener('resize', onReposition);
  window.addEventListener('scroll', onReposition, true);
  window.visualViewport?.addEventListener('resize', onReposition);
  window.visualViewport?.addEventListener('scroll', onReposition);

  if (selectedValue) syncField();

  return {
    el,
    getValue: () => selectedValue,
    setValue(val) {
      selectedValue = val || '';
      selectedItem = findItem(selectedValue);
      syncField();
    },
    setCommits(next, nextSpecials) {
      commits = next || commits;
      if (nextSpecials) specials = nextSpecials;
      if (selectedValue) selectedItem = findItem(selectedValue);
      if (open) { renderList(); place(); }
    },
    destroy() {
      destroyed = true;
      clearTimeout(remoteTimer);
      document.removeEventListener('mousedown', onDocPointer);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
      window.visualViewport?.removeEventListener('resize', onReposition);
      window.visualViewport?.removeEventListener('scroll', onReposition);
      list.remove();
    },
  };
}
