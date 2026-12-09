// /p/:slug — a Word-style editor with live cursors, GitHub-style history, and a media library.
import { icon } from '../icons.js';
import { h, api, toast, toastErr, timeAgo, avatar, sheet, menu, confirmDlg, copy, uploadFile, esc, isMobile, overlayHost } from '../ui.js';
import { TEMPLATES_BY_KIND, templateById } from './project-templates.js';
import { navigate, requireLogin, setPageTitle, state, loginUrl } from '../app.js';
import { saveRoomSeat, resolveMeetingConflict } from '../meet-conflict.js';
import { loadMoney, moneyConfig } from '../money.js';
import { createCommitCombobox, specialCompareOptions } from './project-compare.js';
import { projectChat } from './project-chat.js';
import { bus as liveBus } from '../messages/live.js';
import { PAGE_ICONS, openPageSetup, viewStore, buildStatusFooter, paintSheetPages, clampZoom } from './project-page.js';

// Calibri is the default face for docs, sheets and slides (Carlito, its metric twin, when Calibri isn't installed).
const DOC_FONT = 'Calibri, Carlito, "Segoe UI", Arial, sans-serif';
const FONTS = [
  [DOC_FONT, 'Calibri'],
  ['Inter, var(--font), sans-serif', 'Inter'],
  ['Arial, Helvetica, sans-serif', 'Arial'],
  ['Georgia, "Times New Roman", serif', 'Georgia'],
  ['"Times New Roman", Times, serif', 'Times New Roman'],
  ['"Courier New", Courier, monospace', 'Courier New'],
  ['Verdana, Geneva, sans-serif', 'Verdana'],
];
const SIZES = ['10px', '11px', '12px', '14px', '16px', '18px', '20px', '24px', '28px', '36px'];

const debounce = (fn, ms) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

function dayLabel(d) {
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  const today = new Date();
  const start = (x) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const diff = Math.round((start(today) - start(t)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return t.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: t.getFullYear() !== today.getFullYear() ? 'numeric' : undefined });
}

function groupByDay(commits) {
  const groups = [];
  for (const c of commits) {
    const label = dayLabel(c.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(c);
    else groups.push({ label, items: [c] });
  }
  return groups;
}

function diffView(diff, { from, to } = {}) {
  const add = Number((diff && diff.additions) || 0);
  const del = Number((diff && diff.deletions) || 0);
  const lines = (diff && diff.lines) || [];
  const box = h('div', { class: 'proj-diff' },
    h('div', { class: 'proj-diff-head' },
      h('span', null, from && to ? `${from} → ${to}` : 'Changes'),
      h('span', { class: 'proj-stat' }, h('span', { class: 'add' }, `+${add}`), ' ', h('span', { class: 'del' }, `−${del}`)),
    ),
  );
  const body = h('div', { class: 'proj-diff-body' });
  if (!lines.length) body.append(h('div', { class: 'proj-diff-line equal' }, 'No line changes.'));
  for (const row of lines) {
    const pre = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
    body.append(h('div', { class: `proj-diff-line ${row.type === 'add' ? 'add' : row.type === 'del' ? 'del' : 'equal'}` }, `${pre} ${row.text || ''}`));
  }
  if (diff && diff.truncated) body.append(h('div', { class: 'proj-diff-line equal' }, 'Diff truncated for a very long document.'));
  box.append(body);
  return box;
}

const SLIDE_LAYOUTS = [
  { id: 'title', label: 'Title' },
  { id: 'title-body', label: 'Title and body' },
  { id: 'two-col', label: 'Two columns' },
  { id: 'blank', label: 'Blank' },
  { id: 'image-text', label: 'Image and text' },
];
const SLIDE_THEMES = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'accent', label: 'Accent' },
  { id: 'muted', label: 'Muted' },
];

function uncommittedBtn(uncommitted, onClick, { compact } = {}) {
  const n = uncommitted && uncommitted.changes;
  if (!n) return null;
  const full = `${n} uncommitted change${n === 1 ? '' : 's'}`;
  const label = compact ? `${n} unc.` : full;
  return h('button', {
    class: 'proj-uncommitted' + (compact ? ' compact' : ''),
    type: 'button',
    onclick: onClick,
    'data-tip': full,
    'aria-label': full,
  }, label);
}

function commitDialog({ defaultMessage = '', onSubmit, suggest = null }) {
  const s = sheet({ title: 'Commit changes', icon: 'fileText', group: 'content', wide: true });
  const msg = h('input', { class: 'input', placeholder: 'Commit message', maxlength: 160, value: defaultMessage });
  msg.value = defaultMessage;
  const desc = h('textarea', { class: 'textarea', placeholder: 'Description (optional)', rows: 5, maxlength: 2000 });
  // v114: prefill from this person's own uncommitted changes (AI when configured, else a summary of the diff).
  let touched = !!defaultMessage;
  msg.addEventListener('input', () => { touched = true; });
  desc.addEventListener('input', () => { touched = true; });
  const note = h('span', { class: 'tiny muted proj-commit-note' });
  const runSuggest = async (force) => {
    if (!suggest) return;
    note.textContent = 'Writing a message from your changes…';
    msg.placeholder = 'Writing a message…';
    try {
      const r = await suggest();
      if (r && r.message && (force || !touched)) { msg.value = r.message; desc.value = r.description || ''; touched = false; }
      note.textContent = !r || !r.message ? '' : r.source === 'ai' ? 'Suggested by AI from your changes. Edit as you like.' : 'Suggested from your changes. Edit as you like.';
    } catch (_) { note.textContent = ''; }
    msg.placeholder = 'Commit message';
  };
  const suggestBtn = suggest ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Suggest a message', 'aria-label': 'Suggest a message', html: icon('sparkles', { size: 16 }), onclick: () => runSuggest(true) }) : null;
  const go = async () => {
    const message = msg.value.trim();
    if (!message) { toast('Write a commit message', { icon: 'alert' }); return; }
    try {
      await onSubmit({ message, description: desc.value.trim() });
      s.close();
    } catch (e) { toastErr(e); }
  };
  s.body.append(
    h('div', { class: 'proj-form proj-commit-form' },
      h('label', null, h('span', { class: 'row gap-s' }, h('span', { class: 'grow' }, 'Message'), suggestBtn), msg),
      h('label', null, 'Description', desc),
      suggest ? note : null,
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', onclick: go }, 'Commit'),
      ),
    ),
  );
  setTimeout(() => msg.focus(), 50);
  runSuggest(false);
}

function ribBtn(name, tip, fn) {
  return h('button', { class: 'icon-btn', type: 'button', 'data-tip': tip, 'aria-label': tip, onclick: fn, html: icon(name, { size: 16 }) });
}


const COLOR_SWATCHES = [
  '#111827', '#374151', '#6b7280', '#d1d5db', '#f3f4f6', '#ffffff',
  '#7f1d1d', '#dc2626', '#ea580c', '#d97706', '#ca8a04', '#65a30d',
  '#047857', '#0f766e', '#0369a1', '#2563eb', '#6d28d9', '#be185d',
  '#fde68a', '#bbf7d0', '#bfdbfe', '#e9d5ff', '#fecdd3', '#fecaca',
];

/** 2x2 grid glyph with the relevant edges drawn in the picked colour (--bc) and weight (--bw). */
function borderIconSvg(mode) {
  const seg = {
    top: 'M3 3H17', bottom: 'M3 17H17', left: 'M3 3V17', right: 'M17 3V17', vmid: 'M10 3V17', hmid: 'M3 10H17',
  };
  const on = {
    all: ['top', 'bottom', 'left', 'right', 'vmid', 'hmid'], outer: ['top', 'bottom', 'left', 'right'], inner: ['vmid', 'hmid'],
    top: ['top'], bottom: ['bottom'], left: ['left'], right: ['right'], none: [],
  }[mode] || [];
  const faint = Object.values(seg).map((d) => `<path d="${d}" class="bi-f"/>`).join('');
  const hi = on.map((k) => `<path d="${seg[k]}" class="bi-h"/>`).join('');
  return `<svg class="bi" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">${faint}${hi}</svg>`;
}

function colorWell({ label, value = '', onChange, onClear } = {}) {
  let current = value || '';
  const native = h('input', {
    type: 'color',
    class: 'proj-color-native',
    value: /^#[0-9a-fA-F]{6}$/.test(current) ? current : '#000000',
    tabIndex: -1,
    'aria-hidden': 'true',
  });
  const btn = h('button', { class: 'proj-color-well', type: 'button', 'data-tip': label, 'aria-label': label });
  const paint = () => {
    btn.classList.toggle('is-empty', !current);
    btn.style.setProperty('--swatch', current || 'transparent');
  };
  const set = (v, emit) => {
    current = v || '';
    if (/^#[0-9a-fA-F]{6}$/.test(current)) native.value = current;
    paint();
    if (emit === 'change' && onChange) onChange(current);
    if (emit === 'clear' && onClear) onClear();
  };
  native.addEventListener('input', () => set(native.value, 'change'));
  function openPop(e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    document.querySelectorAll('.proj-color-pop').forEach((n) => n.remove());
    const pop = h('div', { class: 'proj-color-pop', role: 'dialog', 'aria-label': label });
    const grid = h('div', { class: 'proj-color-swatches' });
    const clearBtn = h('button', { type: 'button', class: 'proj-color-swatch is-clear', 'data-tip': 'No colour', 'aria-label': 'No colour' });
    clearBtn.addEventListener('click', (ev) => { ev.stopPropagation(); set('', 'clear'); pop.remove(); });
    grid.append(clearBtn);
    for (const hex of COLOR_SWATCHES) {
      const sw = h('button', {
        type: 'button',
        class: 'proj-color-swatch' + (current && current.toLowerCase() === hex.toLowerCase() ? ' on' : ''),
        style: { background: hex },
        'data-tip': hex,
        'aria-label': hex,
      });
      sw.addEventListener('click', (ev) => { ev.stopPropagation(); set(hex, 'change'); pop.remove(); });
      grid.append(sw);
    }
    const custom = h('button', { type: 'button', class: 'proj-color-custom' }, 'Custom…');
    custom.addEventListener('click', (ev) => {
      ev.stopPropagation();
      pop.remove();
      try { if (native.showPicker) native.showPicker(); else native.click(); } catch (_) { native.click(); }
    });
    pop.append(grid, custom);
    pop.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    const host = overlayHost();
    host.append(pop);
    const place = () => {
      if (!pop.isConnected) return;
      const r = btn.getBoundingClientRect();
      const tw = pop.offsetWidth, th = pop.offsetHeight;
      let top = r.bottom + 6;
      if (top + th > innerHeight - 8) top = Math.max(8, r.top - th - 6);
      let left = r.left;
      if (left + tw > innerWidth - 8) left = Math.max(8, innerWidth - tw - 8);
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
    };
    const onKey = (ev) => { if (ev.key === 'Escape') pop.remove(); };
    const off = (ev) => { if (!pop.contains(ev.target) && ev.target !== btn) pop.remove(); };
    const remove = pop.remove.bind(pop);
    pop.remove = () => {
      remove();
      window.removeEventListener('resize', place);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', off);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('keydown', onKey);
    setTimeout(() => { if (pop.isConnected) document.addEventListener('pointerdown', off); }, 0);
  }
  btn.addEventListener('click', openPop);
  paint();
  const wrap = h('span', { class: 'proj-color-wrap' }, btn, native);
  Object.defineProperty(wrap, 'value', { get() { return current; }, set(v) { set(v); } });
  return wrap;
}

function headerAction(name, tip, fn, extra = '') {
  return h('button', { class: 'icon-btn proj-action' + (extra ? ' ' + extra : ''), type: 'button', 'data-tip': tip, 'aria-label': tip, onclick: fn, html: icon(name, { size: 16 }) });
}

function uniquePeople(people) {
  const out = [];
  const seen = new Set();
  for (const p of people || []) {
    const id = p && (p.userId || p.id || p.user_id);
    const key = id != null && id !== '' ? 'id:' + id : 'n:' + ((p && p.name) || '') + ':' + ((p && (p.avatarUrl || p.avatar || p.avatar_url)) || '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}



const EDITOR_MOBILE_MQ = '(max-width: 820px)';
function isEditorMobile() {
  return window.matchMedia(EDITOR_MOBILE_MQ).matches;
}

function ribGroupBtn(name, label, onClick) {
  const btn = ribBtn(name, label, onClick);
  btn.classList.add('rib-group');
  btn.setAttribute('aria-pressed', 'false');
  return btn;
}

function buildTemplateStrip(kind, onPick) {
  const row = h('div', { class: 'proj-rib-templates' });
  for (const tpl of (TEMPLATES_BY_KIND[kind] || [])) {
    const thumb = `/img/templates/${encodeURIComponent(tpl.id)}.webp?v=117`;
    row.append(h('button', {
      type: 'button',
      class: 'proj-rib-tpl',
      'data-tip': tpl.title,
      'aria-label': tpl.title,
      onclick: () => onPick && onPick(tpl),
    }, h('img', { src: thumb, alt: '', width: '72', height: '48', loading: 'lazy' }), h('span', null, tpl.title)));
  }
  if (!row.childElementCount) row.append(h('span', { class: 'muted', style: { fontSize: '.78rem', padding: '0 .4rem' } }, 'No templates'));
  return row;
}

function templateApplyDialog(tpl, kind) {
  return new Promise((resolve) => {
    let done = false;
    const noun = kind === 'sheet' ? 'spreadsheet' : kind === 'slides' ? 'presentation' : 'document';
    const insertLabel = kind === 'sheet' ? 'Add as new tab' : kind === 'slides' ? 'Append slides' : 'Insert below';
    const s = sheet({
      title: tpl.title || 'Template',
      icon: 'layers',
      group: 'content',
      onClose: () => { if (!done) resolve(null); },
    });
    s.body.append(
      h('p', { class: 'muted', style: { margin: '0 0 1rem' } }, `Apply “${tpl.title}” to this ${noun}? Replacing overwrites the current content.`),
      h('div', { class: 'col', style: { display: 'flex', flexDirection: 'column', gap: '.5rem' } },
        h('button', { type: 'button', class: 'btn primary', onclick: () => { done = true; s.close(); resolve('replace'); } }, 'Replace content'),
        h('button', { type: 'button', class: 'btn', onclick: () => { done = true; s.close(); resolve('insert'); } }, insertLabel),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => s.close() }, 'Cancel'),
      ),
    );
  });
}

async function applyTemplateToEditor(kind, tpl, mode, api) {
  if (!api || !mode) return;
  if (kind === 'sheet') {
    const raw = typeof tpl.json === 'string' ? JSON.parse(tpl.json) : (tpl.json || {});
    if (mode === 'replace') {
      if (api.importWorkbook) api.importWorkbook(raw);
      return;
    }
    const sheets = (raw && Array.isArray(raw.sheets) && raw.sheets.length) ? raw.sheets : [raw];
    for (const s of sheets) {
      const partial = { ...(s || {}) };
      delete partial.id;
      if (api.addSheet) api.addSheet(partial);
    }
    return;
  }
  const ed = api.editor;
  const html = tpl.html || '';
  if (!ed || !html) return;
  if (mode === 'replace') {
    ed.chain().focus().setContent(html).run();
    return;
  }
  if (kind === 'slides') {
    const end = ed.state.doc.content.size;
    ed.chain().focus().insertContentAt(end, html).run();
    return;
  }
  let pos = ed.state.doc.content.size;
  try {
    const after = ed.state.selection.$from.after(1);
    if (typeof after === 'number' && after >= 0) pos = after;
  } catch {}
  ed.chain().focus().insertContentAt(pos, html).run();
}

function attachRibbonGroups(wrap, bar, desk, sub, groups) {
  let openKey = null;
  function park(key) {
    const g = groups[key];
    if (!g || !g.content) return;
    if (g.slot && g.slot.parentNode) g.slot.after(g.content);
    else if (g.park === 'desk') desk.append(g.content);
  }
  function closeGroup() {
    if (!openKey) {
      sub.hidden = true;
      sub.replaceChildren();
      return;
    }
    park(openKey);
    const prev = groups[openKey];
    if (prev && prev.btn) {
      prev.btn.classList.remove('on');
      prev.btn.setAttribute('aria-pressed', 'false');
    }
    openKey = null;
    sub.hidden = true;
    sub.replaceChildren();
  }
  function toggleGroup(key) {
    const g0 = groups[key];
    if (!isEditorMobile() && !(g0 && g0.anyWidth)) return;
    if (openKey === key) { closeGroup(); return; }
    closeGroup();
    const g = groups[key];
    if (!g || !g.content) return;
    sub.append(g.content);
    sub.hidden = false;
    sub.setAttribute('aria-label', g.label || key);
    g.btn.classList.add('on');
    g.btn.setAttribute('aria-pressed', 'true');
    openKey = key;
  }
  Object.keys(groups).forEach((key) => {
    const g = groups[key];
    if (g.btn) g.btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggleGroup(key); });
  });
  const mq = window.matchMedia(EDITOR_MOBILE_MQ);
  const onMq = () => {
    if (mq.matches) return;
    if (openKey && groups[openKey] && groups[openKey].anyWidth) return;
    closeGroup();
  };
  if (mq.addEventListener) mq.addEventListener('change', onMq);
  else if (mq.addListener) mq.addListener(onMq);
  wrap.closeGroups = closeGroup;
  wrap.toggleGroup = toggleGroup;
  wrap._groups = groups;
  return wrap;
}

function pageSetupBtn(onPageSetup) {
  return h('button', { type: 'button', class: 'icon-btn proj-pgs-btn', 'data-tip': 'Page setup: size, orientation, margins', 'aria-label': 'Page setup', 'aria-haspopup': 'menu', html: PAGE_ICONS.pageSetup, onclick: (e) => onPageSetup && onPageSetup(e.currentTarget) });
}

const OBJECT_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="9" height="9" rx="1.5"/><circle cx="16.5" cy="7.5" r="4.5"/></svg>';
function objectBtn(onObject) {
  return h('button', { type: 'button', class: 'icon-btn proj-obj-btn-rib', 'data-tip': 'Insert object: shapes, lines, text box', 'aria-label': 'Insert object', 'aria-haspopup': 'menu', html: OBJECT_ICON, onclick: (e) => onObject && onObject(e.currentTarget) });
}

function buildRibbon(getEditor, { canEdit, onImage, onTable, onComment, onBreak, onSheetEmbed, kind = 'doc', onTemplate, slide, onPageSetup, onObject }) {
  if (!canEdit) return h('div', { class: 'proj-ribbon' }, h('span', { class: 'rib-lab' }, 'View only'));
  const style = h('select', { class: 'proj-select', 'aria-label': 'Style', onchange: () => {
    const ed = getEditor(); if (!ed) return;
    const v = style.value;
    if (v === 'p') ed.chain().focus().setParagraph().run();
    else ed.chain().focus().toggleHeading({ level: Number(v) }).run();
  } },
    h('option', { value: 'p' }, 'Normal'),
    h('option', { value: '1' }, 'Heading 1'),
    h('option', { value: '2' }, 'Heading 2'),
    h('option', { value: '3' }, 'Heading 3'),
  );
  const font = h('select', { class: 'proj-select', 'aria-label': 'Font', onchange: () => getEditor()?.chain().focus().setFontFamily(font.value).run() },
    ...FONTS.map(([v, l]) => h('option', { value: v }, l)),
  );
  const size = h('select', { class: 'proj-select', 'aria-label': 'Size', onchange: () => getEditor()?.chain().focus().setFontSize(size.value).run() },
    ...SIZES.map((v) => h('option', { value: v }, v.replace('px', ''))),
  );
  const color = colorWell({
    label: 'Text colour',
    value: '#1a1a1a',
    onChange: (v) => getEditor()?.chain().focus().setColor(v).run(),
    onClear: () => getEditor()?.chain().focus().unsetColor().run(),
  });
  const highlight = colorWell({
    label: 'Highlight',
    value: '#fde68a',
    onChange: (v) => getEditor()?.chain().focus().setHighlight({ color: v }).run(),
    onClear: () => getEditor()?.chain().focus().unsetHighlight().run(),
  });
  const undo = ribBtn('undo', 'Undo', () => getEditor()?.chain().focus().undo().run());
  const redo = ribBtn('redo', 'Redo', () => getEditor()?.chain().focus().redo().run());
  const bold = ribBtn('bold', 'Bold', () => getEditor()?.chain().focus().toggleBold().run());
  const italic = ribBtn('italic', 'Italic', () => getEditor()?.chain().focus().toggleItalic().run());
  const underline = ribBtn('underline', 'Underline', () => getEditor()?.chain().focus().toggleUnderline().run());
  const strike = ribBtn('strike', 'Strikethrough', () => getEditor()?.chain().focus().toggleStrike().run());
  const alignL = ribBtn('alignLeft', 'Align left', () => getEditor()?.chain().focus().setTextAlign('left').run());
  const alignC = ribBtn('alignCenter', 'Align centre', () => getEditor()?.chain().focus().setTextAlign('center').run());
  const alignR = ribBtn('alignRight', 'Align right', () => getEditor()?.chain().focus().setTextAlign('right').run());
  const bullet = ribBtn('list', 'Bullets', () => getEditor()?.chain().focus().toggleBulletList().run());
  const ordered = ribBtn('listOrdered', 'Numbered list', () => getEditor()?.chain().focus().toggleOrderedList().run());
  const check = ribBtn('checkSquare', 'Checklist', () => getEditor()?.chain().focus().toggleTaskList().run());
  const indent = ribBtn('indent', 'Indent', () => getEditor()?.chain().focus().sinkListItem('listItem').run());
  const outdent = ribBtn('outdent', 'Outdent', () => getEditor()?.chain().focus().liftListItem('listItem').run());
  const link = ribBtn('link', 'Link', () => {
    const ed = getEditor(); if (!ed) return;
    const prev = ed.getAttributes('link').href || '';
    const href = prompt('Link URL', prev || 'https://');
    if (href === null) return;
    if (!href) ed.chain().focus().unsetLink().run();
    else ed.chain().focus().extendMarkRange('link').setLink({ href }).run();
  });
  const image = ribBtn('image', 'Image', () => onImage && onImage());
  const table = ribBtn('table', 'Table', () => onTable && onTable());
  const sheetEmbed = ribBtn('grid', 'Insert from sheet', () => onSheetEmbed && onSheetEmbed());
  const hr = ribBtn('minus', 'Horizontal line', () => getEditor()?.chain().focus().setHorizontalRule().run());
  const pageBreak = ribBtn('file', 'Page break', () => onBreak && onBreak());
  pageBreak.setAttribute('data-tip', 'Page break (Ctrl+Enter)');
  const comment = ribBtn('chat', 'Comment', () => onComment && onComment());
  const clearFmt = ribBtn('removeFormatting', 'Clear formatting', () => getEditor()?.chain().focus().unsetAllMarks().clearNodes().run());

  const templatesBtn = ribGroupBtn('layers', 'Templates', () => {});
  const textBtn = ribGroupBtn('type', 'Text', () => {});
  const formatBtn = ribGroupBtn('bold', 'Format', () => {});
  const paraBtn = ribGroupBtn('list', 'Paragraph', () => {});
  const insertBtn = ribGroupBtn('plus', 'Insert', () => {});
  const reviewBtn = ribGroupBtn('messageSquare', 'Review', () => {});

  const textTools = h('div', { class: 'rib-cluster' }, style, font, size);
  const formatTools = h('div', { class: 'rib-cluster' }, bold, italic, underline, strike, color, highlight);
  const paraTools = h('div', { class: 'rib-cluster' },
    alignL, alignC, alignR, bullet, ordered, check, indent, outdent,
  );
  const insertTools = h('div', { class: 'rib-cluster' }, link, image, onObject ? objectBtn(onObject) : null, table, sheetEmbed, hr, pageBreak, kind === 'doc' && onPageSetup ? pageSetupBtn(onPageSetup) : null);
  const reviewTools = h('div', { class: 'rib-cluster' }, comment, clearFmt);

  const presentBtn = slide ? h('button', {
    type: 'button',
    class: 'icon-btn proj-present-btn',
    'data-tip': 'Present',
    'aria-label': 'Present',
    html: icon('presentation', { size: 16 }),
    onclick: () => slide.onPresent && slide.onPresent(),
  }) : null;

  const slideTools = slide ? h('div', { class: 'rib-cluster rib-slide-tools' },
    ribBtn('plus', 'Add slide', () => slide.onAdd && slide.onAdd()),
    (() => {
      const sel = h('select', {
        class: 'proj-slide-layout',
        'data-tip': 'Layout',
        'aria-label': 'Layout',
        onchange: () => slide.onLayout && slide.onLayout(sel.value),
      });
      SLIDE_LAYOUTS.forEach((l) => sel.append(h('option', { value: l.id }, l.label)));
      sel.value = 'title-body';
      return sel;
    })(),
    (() => {
      const sel = h('select', {
        class: 'proj-slide-theme',
        'data-tip': 'Theme',
        'aria-label': 'Theme',
        onchange: () => slide.onTheme && slide.onTheme(sel.value),
      });
      SLIDE_THEMES.forEach((t) => sel.append(h('option', { value: t.id }, t.label)));
      sel.value = (slide.theme || 'light');
      return sel;
    })(),
    presentBtn,
  ) : null;

  const mobileGroups = h('div', { class: 'rib-mobile' },
    textBtn, formatBtn, paraBtn, insertBtn, reviewBtn,
    ...(slide ? [ribGroupBtn('presentation', 'Slide', () => {})] : []),
  );
  const slideBtn = slide ? mobileGroups.querySelector('[data-tip="Slide"]') : null;

  const textSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const formatSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const paraSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const insertSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const reviewSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const desk = h('div', { class: 'rib-desk' },
    textSlot, textTools, h('span', { class: 'sep' }),
    formatSlot, formatTools, h('span', { class: 'sep' }),
    paraSlot, paraTools, h('span', { class: 'sep' }),
    insertSlot, insertTools, h('span', { class: 'sep' }),
    reviewSlot, reviewTools,
  );

  const bar = h('div', { class: 'proj-ribbon' }, undo, redo, templatesBtn, mobileGroups, desk);
  const sub = h('div', { class: 'proj-rib-sub', hidden: true, role: 'toolbar', 'aria-label': 'Tools' });
  const wrap = h('div', { class: 'proj-ribbon-wrap' }, bar, sub);

  const groups = {
    templates: { btn: templatesBtn, label: 'Templates', anyWidth: true, content: buildTemplateStrip(kind, async (tpl) => {
      const mode = await templateApplyDialog(tpl, kind);
      if (mode && onTemplate) onTemplate(tpl, mode);
    }) },
    text: { btn: textBtn, label: 'Text', content: textTools, slot: textSlot },
    format: { btn: formatBtn, label: 'Format', content: formatTools, slot: formatSlot },
    para: { btn: paraBtn, label: 'Paragraph', content: paraTools, slot: paraSlot },
    insert: { btn: insertBtn, label: 'Insert', content: insertTools, slot: insertSlot },
    review: { btn: reviewBtn, label: 'Review', content: reviewTools, slot: reviewSlot },
  };
  if (slide && slideBtn && slideTools) {
    groups.slide = { btn: slideBtn, label: 'Slide', content: slideTools };
  }
  attachRibbonGroups(wrap, bar, desk, sub, groups);

  wrap.sync = () => {
    const ed = getEditor(); if (!ed) return;
    wrap.querySelectorAll('.icon-btn').forEach((b) => {
      const lab = b.getAttribute('aria-label');
      const map = {
        Bold: () => ed.isActive('bold'),
        Italic: () => ed.isActive('italic'),
        Underline: () => ed.isActive('underline'),
        Strikethrough: () => ed.isActive('strike'),
        Bullets: () => ed.isActive('bulletList'),
        'Numbered list': () => ed.isActive('orderedList'),
        Checklist: () => ed.isActive('taskList'),
        Link: () => ed.isActive('link'),
      };
      if (map[lab]) b.classList.toggle('on', !!map[lab]());
    });
    if (ed.isActive('heading', { level: 1 })) style.value = '1';
    else if (ed.isActive('heading', { level: 2 })) style.value = '2';
    else if (ed.isActive('heading', { level: 3 })) style.value = '3';
    else style.value = 'p';
  };
  wrap.presentBtn = presentBtn || null;
  return wrap;
}



function buildSheetRibbon(getApi, { canEdit, onTemplate, onPageSetup, onObject }) {
  if (!canEdit) return h('div', { class: 'proj-ribbon' }, h('span', { class: 'rib-lab' }, 'View only'));
  const api = () => getApi && getApi();
  const font = h('select', { class: 'proj-select', 'aria-label': 'Font', onchange: () => api() && api().applyStyle && api().applyStyle({ 'font-family': font.value }) },
    ...FONTS.map(([v, l]) => h('option', { value: v }, l)),
  );
  const size = h('select', { class: 'proj-select', 'aria-label': 'Size', onchange: () => api() && api().applyStyle && api().applyStyle({ 'font-size': size.value }) },
    ...SIZES.map((v) => h('option', { value: v }, v.replace('px', ''))),
  );
  const color = colorWell({
    label: 'Text colour',
    value: '#1a1a1a',
    onChange: (v) => api() && api().applyStyle && api().applyStyle({ color: v }),
    onClear: () => api() && api().applyStyle && api().applyStyle({ color: '' }),
  });
  const fill = colorWell({
    label: 'Fill colour',
    value: '',
    onChange: (v) => api() && api().applyStyle && api().applyStyle({ 'background-color': v }),
    onClear: () => api() && api().applyStyle && api().applyStyle({ 'background-color': '' }),
  });
  const format = h('select', { class: 'proj-select', 'aria-label': 'Number format', onchange: () => {
    const a = api(); if (!a) return;
    if (a.setNumberFormat) a.setNumberFormat(format.value);
  } },
    h('option', { value: '' }, 'General'),
    h('option', { value: '0' }, 'Number'),
    h('option', { value: '0.00' }, '2 decimals'),
    h('option', { value: '#,##0.00' }, 'Thousands'),
    h('option', { value: '0%' }, 'Percent'),
  );
  const currencyBtn = ribBtn('coin', 'Currency', (e) => {
    const a = api(); if (!a || !a.setCurrencyFormat) return;
    const def = String((moneyConfig() && moneyConfig().currency) || 'NGN').toUpperCase();
    const opts = a.currencyOptions ? a.currencyOptions(def) : [{ code: def, symbol: def, name: def }];
    const sorted = [...opts].sort((x, y) => (x.code === def ? -1 : y.code === def ? 1 : 0));
    const items = sorted.map((o) => ({
      label: `${o.code} · ${o.name}`,
      iconHtml: `<span class="cur-sym">${esc(o.symbol)}</span>`,
      hint: o.code === def ? 'Default' : '',
      run: () => a.setCurrencyFormat(o.code),
    }));
    items.push('-', { label: 'Remove currency format', icon: 'x', run: () => a.setCurrencyFormat('') });
    const search = h('input', { class: 'input proj-cur-search', type: 'search', placeholder: 'Search currency', 'aria-label': 'Search currency' });
    const head = h('div', { class: 'proj-cur-head', onclick: (ev) => ev.stopPropagation() }, search);
    const m = menu(e.currentTarget, items, { header: head, cls: 'proj-cur-menu' });
    const rows = [...m.querySelectorAll('button[role="menuitem"]')];
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      rows.forEach((r) => { r.hidden = !!q && !r.textContent.toLowerCase().includes(q); });
      if (m.place) m.place();
    });
    setTimeout(() => search.focus(), 30);
  });

  const wrapBtn = ribBtn('type', 'Wrap text', () => {
    const a = api(); if (!a || !a.setWrap) return;
    const on = a.setWrap();
    wrapBtn.classList.toggle('on', !!on);
  });
  let borderMenu = null;
  const paintBorderPreview = () => {
    if (!borderMenu || !borderMenu.isConnected) return;
    borderMenu.style.setProperty('--bc', borderColor.value || '#111827');
    borderMenu.style.setProperty('--bw', ({ thin: 1.4, medium: 2.2, thick: 3.2 })[borderWidth.value] || 1.4);
  };
  const borderColor = colorWell({
    label: 'Border colour',
    value: '#111827',
    onChange: paintBorderPreview,
    onClear: () => { borderColor.value = ''; paintBorderPreview(); },
  });
  const borderWidth = h('select', { class: 'proj-select', 'aria-label': 'Line style', onchange: paintBorderPreview },
    h('option', { value: 'thin' }, 'Thin'),
    h('option', { value: 'medium' }, 'Medium'),
    h('option', { value: 'thick' }, 'Thick'),
  );
  const borderBtn = ribBtn('grid', 'Borders', (e) => {
    const apply = (mode) => {
      const a = api(); if (!a || !a.setBorders) return;
      a.setBorders({ mode, color: borderColor.value || '#111827', width: borderWidth.value });
    };
    const rows = [['all', 'All borders'], ['outer', 'Outer'], ['inner', 'Inner'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right'], ['none', 'None']];
    const head = h('div', { class: 'proj-border-head', onclick: (ev) => ev.stopPropagation() },
      h('span', { class: 'proj-border-lab' }, 'Colour'),
      borderColor,
      borderWidth,
    );
    borderMenu = menu(e.currentTarget, rows.map(([mode, label]) => ({ label, iconHtml: borderIconSvg(mode), run: () => apply(mode) })), { header: head, cls: 'proj-border-menu' });
    paintBorderPreview();
  });

  const undo = ribBtn('undo', 'Undo', () => api() && api().undo && api().undo());
  const redo = ribBtn('redo', 'Redo', () => api() && api().redo && api().redo());
  const bold = ribBtn('bold', 'Bold', () => api() && api().toggleStyle && api().toggleStyle('font-weight', 'bold', 'normal'));
  const italic = ribBtn('italic', 'Italic', () => api() && api().toggleStyle && api().toggleStyle('font-style', 'italic', 'normal'));
  const underline = ribBtn('underline', 'Underline', () => api() && api().toggleStyle && api().toggleStyle('text-decoration', 'underline', 'none'));
  const strike = ribBtn('strike', 'Strikethrough', () => api() && api().toggleStyle && api().toggleStyle('text-decoration', 'line-through', 'none'));
  const alignL = ribBtn('alignLeft', 'Align left', () => api() && api().applyStyle && api().applyStyle({ 'text-align': 'left' }));
  const alignC = ribBtn('alignCenter', 'Align centre', () => api() && api().applyStyle && api().applyStyle({ 'text-align': 'center' }));
  const alignR = ribBtn('alignRight', 'Align right', () => api() && api().applyStyle && api().applyStyle({ 'text-align': 'right' }));
  const merge = ribBtn('table', 'Merge cells', () => api() && api().mergeSelected && api().mergeSelected());
  const clear = ribBtn('removeFormatting', 'Clear', (e) => {
    menu(e.currentTarget, [
      { label: 'Clear contents', run: () => api() && api().clearCells && api().clearCells('contents') },
      { label: 'Clear formats', run: () => api() && api().clearCells && api().clearCells('formats') },
      { label: 'Clear all', run: () => api() && api().clearCells && api().clearCells('all') },
    ]);
  });
  const chart = ribBtn('chart', 'Insert chart', (e) => {
    const a = api(); if (!a || !a.insertChart) return;
    menu(e.currentTarget, [
      { label: 'Column', run: () => a.insertChart({ type: 'column' }) },
      { label: 'Bar', run: () => a.insertChart({ type: 'bar' }) },
      { label: 'Line', run: () => a.insertChart({ type: 'line' }) },
      { label: 'Area', run: () => a.insertChart({ type: 'area' }) },
      { label: 'Pie', run: () => a.insertChart({ type: 'pie' }) },
      { label: 'Doughnut', run: () => a.insertChart({ type: 'doughnut' }) },
    ]);
  });

  const textTools = h('div', { class: 'rib-cluster' }, font, size);
  const formatTools = h('div', { class: 'rib-cluster' }, bold, italic, underline, strike, color, fill);
  const alignTools = h('div', { class: 'rib-cluster' }, alignL, alignC, alignR);
  const cellTools = h('div', { class: 'rib-cluster' }, borderBtn, format, currencyBtn, wrapBtn, merge, clear, chart, onObject ? objectBtn(onObject) : null, onPageSetup ? pageSetupBtn(onPageSetup) : null);

  const templatesBtn = ribGroupBtn('layers', 'Templates', () => {});
  const textBtn = ribGroupBtn('type', 'Text', () => {});
  const formatBtn = ribGroupBtn('bold', 'Format', () => {});
  const alignBtn = ribGroupBtn('alignLeft', 'Align', () => {});
  const cellsBtn = ribGroupBtn('table', 'Cells', () => {});
  const mobileGroups = h('div', { class: 'rib-mobile' }, textBtn, formatBtn, alignBtn, cellsBtn);

  const textSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const formatSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const alignSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const cellSlot = h('span', { class: 'rib-slot', 'aria-hidden': 'true' });
  const desk = h('div', { class: 'rib-desk' },
    textSlot, textTools, h('span', { class: 'sep' }),
    formatSlot, formatTools, h('span', { class: 'sep' }),
    alignSlot, alignTools, h('span', { class: 'sep' }),
    cellSlot, cellTools,
  );

  const bar = h('div', { class: 'proj-ribbon' }, undo, redo, templatesBtn, mobileGroups, desk);
  const sub = h('div', { class: 'proj-rib-sub', hidden: true, role: 'toolbar', 'aria-label': 'Tools' });
  const fxName = h('span', { class: 'proj-fx-name', title: 'Active cell', 'aria-label': 'Active cell' }, 'A1');
  const fxMirror = h('div', { class: 'proj-fx-mirror', 'aria-hidden': 'true' });
  const fxField = h('input', { class: 'proj-fx-field', type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Formula bar' });
  const fx = h('div', { class: 'proj-fx' }, fxName, h('div', { class: 'proj-fx-input' }, fxMirror, fxField));
  const wrap = h('div', { class: 'proj-ribbon-wrap' }, bar, sub, fx);
  wrap.fx = { name: fxName, field: fxField, mirror: fxMirror };

  attachRibbonGroups(wrap, bar, desk, sub, {
    templates: { btn: templatesBtn, label: 'Templates', anyWidth: true, content: buildTemplateStrip('sheet', async (tpl) => {
      const mode = await templateApplyDialog(tpl, 'sheet');
      if (mode && onTemplate) onTemplate(tpl, mode);
    }) },
    text: { btn: textBtn, label: 'Text', content: textTools, slot: textSlot },
    format: { btn: formatBtn, label: 'Format', content: formatTools, slot: formatSlot },
    align: { btn: alignBtn, label: 'Align', content: alignTools, slot: alignSlot },
    cells: { btn: cellsBtn, label: 'Cells', content: cellTools, slot: cellSlot },
  });

  wrap.sync = () => {
    const a = api();
    wrapBtn.classList.toggle('on', !!(a && a.isWrapped && a.isWrapped()));
  };
  const holdSheetSel = (e) => {
    e.stopPropagation();
    if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
  };
  wrap.addEventListener('mousedown', holdSheetSel);
  wrap.addEventListener('pointerdown', holdSheetSel);

  const placeFx = () => {
    if (isEditorMobile()) wrap.append(fx);
    else bar.append(fx);
  };
  placeFx();
  const mqFx = window.matchMedia(EDITOR_MOBILE_MQ);
  const onFx = () => placeFx();
  if (mqFx.addEventListener) mqFx.addEventListener('change', onFx);
  else if (mqFx.addListener) mqFx.addListener(onFx);

  return wrap;
}


// Fall back gracefully if some icons are missing from the set.
const ICON_FALLBACKS = { alignLeft: 'alignLeft', alignCenter: 'alignCenter', alignRight: 'alignRight', listOrdered: 'listOrdered', checkSquare: 'checkSquare', indent: 'indent', outdent: 'outdent', strike: 'minus', removeFormatting: 'x', redo: 'redo', undo: 'undo', table: 'table' };

let edApi = null;

export async function mount(view, params) {
  loadMoney().catch(() => {});
  const slug = params.slug;
  const meeting = params.meeting || '';
  view.className = 'main proj-main';
  const embed = !!(params.meeting || params.embed);
  if (embed) document.body.classList.add('embed-project');
  const app = h('div', { class: 'proj-app' });
  view.replaceChildren(app);
  app.append(h('p', { class: 'muted', style: { padding: '2rem' } }, 'Opening…'));

  let data;
  try {
    const bootQs = [];
    if (params.fileId) bootQs.push('file=' + encodeURIComponent(params.fileId));
    if (meeting) bootQs.push('meeting=' + encodeURIComponent(meeting));
    data = await api(`/api/projects/${encodeURIComponent(slug)}${bootQs.length ? '?' + bootQs.join('&') : ''}`);
  } catch (e) {
    if (e.status === 401) { location.href = loginUrl(location.pathname + location.search); return; }
    toastErr(e);
    app.replaceChildren(h('p', { class: 'muted', style: { padding: '2rem' } }, e.message || 'This project could not be opened.'));
    return;
  }

  const project = data.project;
  if (project.slug && slug && String(slug) !== String(project.slug)) {
    const qs = location.search || '';
    navigate(`/p/${project.slug}${qs}`, { replace: true });
    return;
  }
  setPageTitle(project.title || 'Project');
  document.body.classList.add('proj-open');
  let canEdit = !!data.canEdit;
  let canManage = !!data.canManage;
  let uncommitted = canEdit ? (data.uncommitted || { changes: 0 }) : null;
  let members = data.members || [];
  let snapshot = { html: project.latestSnapshotHtml || (data.latestCommit && data.latestCommit.html) || '', text: project.latestSnapshotText || (data.latestCommit && data.latestCommit.text) || '' };
  let saveState = 'Saved';
  let words = 0, chars = 0;
  let sideTab = params.tab === 'share' ? 'share' : (params.tab === 'history' ? 'history' : null);
  let openCommit = null;
  let compareFrom = '', compareTo = '';
  let fromCombo = null, toCombo = null;
  let comments = data.comments || [];
  let commentFocus = null; // mark ids when the sidebar shows only the comments on clicked text
  const commentStyle = h('style', { 'data-proj-comments': '' });
  document.head.append(commentStyle);
  let fileList = data.files || [];
  let currentFile = data.file || fileList[0] || null;
  if (params.fileId) {
    const found = fileList.find((f) => Number(f.id) === Number(params.fileId));
    if (found) currentFile = found;
  }
  if (currentFile && (data.file || currentFile.html != null)) {
    snapshot = {
      html: (data.file && data.file.html) || currentFile.html || snapshot.html,
      text: (data.file && data.file.text) || currentFile.text || snapshot.text,
      json: (data.file && data.file.json) || currentFile.json || '',
    };
  }
  if (!params.fileId && !embed) {
    try {
      const last = Number(localStorage.getItem('proj-last-file:' + project.id) || 0);
      const found = last && fileList.find((f) => Number(f.id) === last);
      if (found) currentFile = found;
    } catch (_) {}
  }
  if (currentFile) {
    try { localStorage.setItem('proj-last-file:' + project.id, String(currentFile.id)); } catch (_) {}
  }
  if (currentFile && !embed && !params.fileId) {
    try { history.replaceState(null, '', `/p/${project.slug}/f/${currentFile.id}${location.search || ''}`); } catch (_) {}
  }
  let presentIndex = Number((data.meetingShare && data.meetingShare.presentIndex) || 0) || 0;
  let presenting = !!(embed && currentFile && currentFile.kind === 'slides');

  const q = (path, opts) => {
    const extra = [];
    if (currentFile) extra.push('file=' + encodeURIComponent(currentFile.id));
    if (meeting && !/[?&]meeting=/.test(path)) extra.push('meeting=' + encodeURIComponent(meeting));
    const join = extra.length ? (path.includes('?') ? '&' : '?') : '';
    return api(`/api/projects/${project.id}${path}${join}${extra.join('&')}`, opts);
  };

  // v111: team chat + team calls for people on the project (owner, editors, invited viewers). Not for
  // public visitors or meeting-share viewers; the server refuses them too.
  const isMember = () => !!(state.user && (members || []).some((m) => Number(m.userId) === Number(state.user.id)));
  const pchat = !embed && isMember() ? projectChat({ project, me: state.user, app }) : null;
  if (pchat) pchat.refresh();
  const chromeStatus = h('span', { class: 'proj-status' }, saveState);
  const presence = h('div', { class: 'proj-presence' });
  const uncommittedSlot = h('span');
  const titleInp = h('input', {
    class: 'proj-title',
    value: project.title,
    title: project.title || '',
    'aria-label': 'Project title',
    disabled: !canManage,
    oninput: () => { titleInp.title = titleInp.value || project.title || ''; },
    onchange: async () => {
      if (!canManage) return;
      try {
        const r = await q('', { method: 'PATCH', body: { title: titleInp.value } });
        project.title = r.project.title;
        titleInp.value = project.title;
        titleInp.title = project.title;
        setPageTitle(project.title);
        toast('Title saved', { icon: 'check', group: 'content', ms: 1200 });
      } catch (e) { toastErr(e); }
    },
  });

  function contentKey(html, text, json) {
    return JSON.stringify({
      html: html == null ? '' : String(html),
      text: text == null ? '' : String(text),
      json: json == null ? '' : String(json),
    });
  }
  let lastSavedKey = contentKey(snapshot.html, snapshot.text, snapshot.json);
  let lastPushedKey = lastSavedKey;

  function pushSnapshot(html, text, json, { local } = {}) {
    if (local === false) return;
    const next = { html, text, json: json != null ? json : snapshot.json };
    const key = contentKey(next.html, next.text, next.json);
    if (key === lastSavedKey || key === lastPushedKey) return;
    snapshot = next;
    lastPushedKey = key;
    saveState = 'Saving…';
    paintChrome();
    saveSoon();
  }

  const saveSoon = debounce(async () => {
    if (!canEdit) return;
    const key = contentKey(snapshot.html, snapshot.text, snapshot.json);
    if (key === lastSavedKey) {
      if (saveState === 'Saving…') { saveState = 'Saved'; paintChrome(); }
      return;
    }
    try {
      const r = await q('/snapshot', { method: 'POST', body: snapshot });
      if (canEdit && r.uncommitted) uncommitted = r.uncommitted;
      lastSavedKey = key;
      if (!r.unchanged && !r.kept) saveState = 'Saved';
      else if (saveState === 'Saving…') saveState = 'Saved';
      paintChrome();
    } catch (e) {
      lastPushedKey = lastSavedKey;
      saveState = 'Couldn’t save';
      chromeStatus.classList.add('err');
      chromeStatus.textContent = saveState;
    }
  }, 900);

  const titleStatus = h('span', { class: 'proj-title-status' });
  let titleRow;

  function paintChrome() {
    chromeStatus.classList.toggle('err', saveState.startsWith('Could'));
    chromeStatus.textContent = canEdit ? saveState : '';
    if (!canEdit) {
      uncommittedSlot.replaceChildren();
      if (titleRow) titleRow.dataset.mode = 'saved';
      titleStatus.replaceChildren();
      titleStatus.className = 'proj-title-status';
      titleStatus.removeAttribute('data-tip');
      titleStatus.removeAttribute('aria-label');
      return;
    }
    uncommittedSlot.replaceChildren(uncommittedBtn(uncommitted, () => openCommitDialog()) || '');
    const n = uncommitted && uncommitted.changes;
    const isErr = saveState.startsWith('Could');
    let mode = 'saved';
    if (isErr) mode = 'error';
    else if (n) mode = 'uncommitted';
    else if (saveState === 'Saving…' || saveState === 'Connecting…') mode = 'busy';
    if (titleRow) titleRow.dataset.mode = mode;
    titleStatus.replaceChildren();
    titleStatus.className = 'proj-title-status';
    titleStatus.removeAttribute('data-tip');
    titleStatus.removeAttribute('aria-label');
    if (mode === 'uncommitted') {
      const pill = uncommittedBtn(uncommitted, () => openCommitDialog(), { compact: true });
      if (pill) titleStatus.append(pill);
    } else if (mode === 'error') {
      titleStatus.classList.add('is-err');
      titleStatus.textContent = 'Error';
    } else if (mode === 'saved') {
      titleStatus.classList.add('is-saved');
      titleStatus.innerHTML = icon('check', { size: 15 });
      const tip = saveState === 'Live' ? 'Live' : 'Saved';
      titleStatus.setAttribute('data-tip', tip);
      titleStatus.setAttribute('aria-label', tip);
    }
    if (ribbon && ribbon.presentBtn) {
      const btn = ribbon.presentBtn;
      btn.classList.toggle('primary', !presenting);
      btn.setAttribute('data-tip', presenting ? 'Exit present' : 'Present');
      btn.setAttribute('aria-label', presenting ? 'Exit present' : 'Present');
    }
  }

  /** Save the open file now. Only POSTs when the content differs from what was last saved. */
  async function saveNow() {
    if (!canEdit || !edApi) return false;
    snapshot = edApi.editor
      ? { html: edApi.editor.getHTML(), text: edApi.editor.getText(), json: snapshot.json }
      : { html: snapshot.html, text: edApi.exportCsv ? edApi.exportCsv() : snapshot.text, json: edApi.getJson ? JSON.stringify(edApi.getJson()) : snapshot.json };
    const key = contentKey(snapshot.html, snapshot.text, snapshot.json);
    if (key === lastSavedKey) return false;
    try {
      const r = await q('/snapshot', { method: 'POST', body: snapshot });
      if (r && r.uncommitted) uncommitted = r.uncommitted;
      lastSavedKey = key; lastPushedKey = key;
      saveState = 'Saved';
      paintChrome();
      return true;
    } catch (e) { toastErr(e); return false; }
  }

  async function openCommitDialog(preset) {
    if (!canEdit) return;
    await saveNow();
    commitDialog({
      defaultMessage: preset || '',
      suggest: preset ? null : () => q('/commit-message', { method: 'POST', body: {} }),
      onSubmit: async ({ message, description }) => {
        const r = await q('/commits', { method: 'POST', body: { message, description, ...snapshot } });
        uncommitted = r.uncommitted || { changes: 0, additions: 0, deletions: 0 };
        paintChrome();
        toast(`Committed ${r.commit.shortHash}`, { icon: 'check', group: 'content' });
        openSide('history');
      },
    });
  }

  /** v114: Ctrl/Cmd+S saves now, then offers Commit changes for this person's own uncommitted work. */
  async function saveAndCommit() {
    if (!canEdit) { toast('You can view this file, but not edit it', { icon: 'info' }); return; }
    const before = saveState;
    await saveNow();
    if (uncommitted && uncommitted.changes) openCommitDialog();
    else toast(before.startsWith('Could') ? 'Saved' : 'Saved. You have no changes to commit', { icon: 'check', ms: 1600 });
  }
  const onSaveKey = (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (String(e.key || '').toLowerCase() !== 's') return;
    e.preventDefault();
    if (embed || presenting) return;
    if (document.querySelector('.proj-commit-form')) return; // the commit overlay is already open
    saveAndCommit();
  };
  document.addEventListener('keydown', onSaveKey);

  async function doExport(format, file) {
    const target = file || currentFile;
    try {
      if (edApi && canEdit && target && currentFile && Number(target.id) === Number(currentFile.id)) {
        snapshot = edApi.editor
          ? { html: edApi.editor.getHTML(), text: edApi.editor.getText(), json: snapshot.json }
          : { html: snapshot.html, text: edApi.exportCsv ? edApi.exportCsv() : snapshot.text, json: edApi.getJson ? JSON.stringify(edApi.getJson()) : snapshot.json };
        await q('/snapshot', { method: 'POST', body: snapshot }).catch(() => {});
      }
      const res = await fetch(`/api/projects/${project.id}/export?format=${format}${target && format !== 'zip' ? `&file=${target.id}` : ''}`);
      if (!res.ok) {
        let msg = `Couldn't export this project as ${format === 'docx' ? 'Word' : format.toUpperCase()}.`;
        try {
          const j = await res.json();
          if (j && (j.error || j.message)) msg = j.error || j.message;
        } catch (_) {}
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      const blob = await res.blob();
      const name = (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || `project.${format}`;
      const a = h('a', { href: URL.createObjectURL(blob), download: name });
      document.body.append(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } catch (e) { toastErr(e); }
  }

  const pageEl = h('div', { class: 'proj-page' });
  const desk = h('div', { class: 'proj-desk' }, pageEl);
  const foot = h('div', { class: 'proj-foot' },
    h('span', { class: 'words' }, ''),
    h('span', { class: 'grow' }),
    h('span', { class: 'hint muted' }, 'Ctrl+B / I / U', h('span', { class: 'hint-brk' }, ' · Ctrl+Enter page break'), ' · paste from Word or Google Docs'),
  );
  const col = h('div', { class: 'proj-col' });
  const side = h('aside', { class: 'proj-side', hidden: true });

  // v115: page setup (size, orientation, margins), view modes and zoom. Zoom and view are per user, per file.
  let pageMod = null;
  let viewCtl = null;
  let vstore = null;
  let sheetPages = 0;
  let sheetT = 0;
  const footViews = h('div', { class: 'pf-views-slot' });
  const footPages = h('span', { class: 'pf-pages' });
  const footZoom = h('div', { class: 'pf-zoom-slot' });
  foot.prepend(footViews, footPages);
  foot.append(footZoom);
  const fileKind = () => (currentFile && currentFile.kind) || 'doc';
  const DEFAULT_SETUP = { size: 'a4', orientation: 'portrait', margin: 'normal', unit: 'cm' };
  function fileSetup() { return (currentFile && currentFile.pageSetup) || DEFAULT_SETUP; }
  function applyPageSetup() {
    const ps = fileSetup();
    pageEl.dataset.pageSetup = JSON.stringify(ps);
    pageEl.dataset.kind = fileKind();
    if (fileKind() !== 'doc') {
      pageEl.querySelectorAll(':scope > .proj-papers').forEach((n) => n.remove());
      pageEl.style.minHeight = '';
    }
    if (pageMod) {
      const d = pageMod.pageDims(ps);
      const set = (k, v) => pageEl.style.setProperty(k, v + 'px');
      set('--pg-w', d.px.w); set('--pg-h', d.px.h); set('--pg-ch', d.px.contentH); set('--pg-cw', d.px.contentW);
      set('--pg-mt', d.px.top); set('--pg-mr', d.px.right); set('--pg-mb', d.px.bottom); set('--pg-ml', d.px.left);
    }
    pageEl.dispatchEvent(new CustomEvent('proj-relayout'));
    if (fileKind() === 'sheet') scheduleSheetPages();
  }
  async function setPageSetup(next, { undoable = true } = {}) {
    if (!currentFile) return;
    const prev = fileSetup();
    const fid = currentFile.id;
    currentFile.pageSetup = next;
    applyPageSetup();
    try {
      const r = await q(`/files/${fid}`, { method: 'PATCH', body: { pageSetup: next } });
      if (!currentFile || currentFile.id !== fid) return;
      if (r.file && r.file.pageSetup) currentFile.pageSetup = r.file.pageSetup;
      const f = (fileList || []).find((x) => Number(x.id) === Number(fid));
      if (f) f.pageSetup = currentFile.pageSetup;
      applyPageSetup();
      if (undoable && pageMod) toast(pageMod.describePageSetup(currentFile.pageSetup), { icon: 'check', ms: 2600, action: { label: 'Undo', run: () => setPageSetup(prev, { undoable: false }) } });
    } catch (e) {
      if (currentFile && currentFile.id === fid) { currentFile.pageSetup = prev; applyPageSetup(); }
      toastErr(e);
    }
  }
  function openPageSetupMenu(anchor) {
    if (!pageMod || !currentFile) return;
    openPageSetup(anchor, { P: pageMod, get: fileSetup, set: (n) => setPageSetup(n), kindLabel: fileKind() === 'sheet' ? 'spreadsheet' : 'document' });
  }
  // Insert object: a text box, shapes and lines, placed on the slide, the doc page or over the sheet.
  function openObjectMenu(anchor) {
    if (!pageMod || !edApi || !edApi.insertShape) return;
    const kinds = pageMod.SHAPE_KINDS || [];
    const icons = pageMod.SHAPE_ICONS || {};
    let m = null;
    const pick = (id) => { if (m) m.remove(); try { edApi.insertShape(id); } catch (e) { toastErr(e); } };
    const grid = (group) => h('div', { class: 'proj-obj-grid' }, ...kinds.filter((k) => k.group === group).map((k) =>
      h('button', { type: 'button', class: 'proj-obj-btn', 'data-tip': k.label, 'aria-label': k.label, html: icons[k.id] || '', onclick: (e) => { e.stopPropagation(); pick(k.id); } })));
    const head = h('div', { class: 'proj-obj-head', onclick: (e) => e.stopPropagation() },
      h('button', { type: 'button', class: 'proj-obj-btn proj-obj-text', 'aria-label': 'Text box', html: (icons.text || '') + '<span>Text box</span>', onclick: (e) => { e.stopPropagation(); pick('text'); } }),
      h('div', { class: 'proj-obj-lab' }, 'Shapes'), grid('basic'),
      h('div', { class: 'proj-obj-lab' }, 'Lines'), grid('lines'),
    );
    m = menu(anchor, [], { header: head, cls: 'proj-obj-menu' });
  }
  function sheetTable() { return pageEl.querySelector('.jexcel_content > table') || pageEl.querySelector('.jexcel_content table'); }
  function applyZoom(z) {
    const k = fileKind();
    const f = clampZoom(z) / 100;
    if (k === 'doc') { pageEl.style.zoom = String(f); updatePageCount(); }
    else pageEl.style.zoom = '';
    if (k === 'sheet') { const t = sheetTable(); if (t) t.style.zoom = String(f); scheduleSheetPages(); }
  }
  function fitZoom(initial = false) {
    const k = fileKind();
    if (k === 'doc') {
      const pw = pageMod ? pageMod.pageDims(fileSetup()).px.w : 794;
      const avail = Math.max(120, desk.clientWidth - (desk.clientWidth <= 640 ? 16 : 48));
      const z = Math.floor((avail / pw) * 100);
      return clampZoom(initial ? Math.min(100, z) : z);
    }
    if (k === 'sheet') {
      if (initial) return 100;
      const t = sheetTable(); const c = pageEl.querySelector('.jexcel_content');
      if (!t || !c || !t.offsetWidth) return 100;
      return clampZoom(Math.floor((c.clientWidth / t.offsetWidth) * 100));
    }
    return 100;
  }
  function updatePageCount() {
    const k = fileKind();
    if (k === 'doc' && pageEl.dataset.layout !== 'web') {
      const n = Number(pageEl.dataset.pages || 1) || 1;
      const papers = [...pageEl.querySelectorAll(':scope > .proj-papers > .proj-paper')];
      const r = desk.getBoundingClientRect();
      const mid = r.top + Math.min(desk.clientHeight, r.height) / 2;
      let cur = 1;
      papers.forEach((pp, i) => { if (pp.getBoundingClientRect().top <= mid) cur = i + 1; });
      footPages.textContent = `Page ${Math.min(cur, n)} of ${n}`;
      footPages.setAttribute('data-tip', pageMod ? pageMod.describePageSetup(fileSetup()) : '');
    } else if (k === 'sheet' && sheetPages) {
      footPages.textContent = `${sheetPages} page${sheetPages === 1 ? '' : 's'} when printed`;
      footPages.setAttribute('data-tip', pageMod ? pageMod.describePageSetup(fileSetup()) : '');
    } else { footPages.textContent = ''; footPages.removeAttribute('data-tip'); }
  }
  function scheduleSheetPages() {
    clearTimeout(sheetT);
    sheetT = setTimeout(() => {
      if (fileKind() !== 'sheet' || !pageMod) return;
      const t = sheetTable();
      if (t && viewCtl) t.style.zoom = String(viewCtl.zoom / 100);
      const mode = vstore ? vstore.get('view', 'normal') : 'normal';
      const ps = fileSetup();
      sheetPages = paintSheetPages(pageEl, mode, pageMod.pageDims(ps), pageMod.describePageSetup(ps));
      updatePageCount();
    }, 120);
  }
  function paintStatus() {
    const k = fileKind();
    vstore = viewStore(state.user && (state.user.id || state.user.userId), currentFile && currentFile.id);
    footViews.replaceChildren(); footZoom.replaceChildren(); footPages.textContent = '';
    foot.dataset.kind = k;
    viewCtl = null;
    if (k === 'slides') { pageEl.style.zoom = ''; delete pageEl.dataset.layout; return; }
    const views = k === 'doc'
      ? [{ id: 'print', label: 'Print Layout', icon: 'print' }, { id: 'web', label: 'Web Layout', icon: 'web' }]
      : [{ id: 'normal', label: 'Normal', icon: 'normal' }, { id: 'layout', label: 'Page Layout', icon: 'pageLayout' }, { id: 'breaks', label: 'Page Break Preview', icon: 'breaks' }];
    let view = vstore.get('view', views[0].id);
    if (!views.some((v) => v.id === view)) view = views[0].id;
    const zoom = clampZoom(vstore.get('zoom', null) != null ? vstore.get('zoom') : fitZoom(true));
    const ctl = buildStatusFooter({
      views, view, zoom,
      onView: (id) => {
        vstore.set('view', id);
        if (fileKind() === 'doc') { pageEl.dataset.layout = id; pageEl.dispatchEvent(new CustomEvent('proj-relayout')); updatePageCount(); }
        else { if (id === 'normal') sheetPages = 0; scheduleSheetPages(); }
      },
      onZoom: (z) => { vstore.set('zoom', z); applyZoom(z); },
      onFit: () => fitZoom(false),
      onFullscreen: k === 'sheet' ? () => setProjectFullscreen(!isProjectFullscreen()) : null,
    });
    viewCtl = ctl;
    if (ctl.views) footViews.append(ctl.views);
    footZoom.append(ctl.zoomBox);
    if (k === 'doc') pageEl.dataset.layout = view; else delete pageEl.dataset.layout;
    applyZoom(zoom);
    updatePageCount();
  }
  pageEl.addEventListener('proj-pages', () => updatePageCount());
  let pageScrollT = 0;
  desk.addEventListener('scroll', () => { if (!pageScrollT) pageScrollT = requestAnimationFrame(() => { pageScrollT = 0; updatePageCount(); }); }, { passive: true });
  // Ctrl/Cmd + wheel zooms the page (not the browser).
  desk.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey) || !viewCtl) return;
    e.preventDefault();
    viewCtl.change(viewCtl.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
  }, { passive: false });
  const onPageResize = () => { if (fileKind() === 'sheet') scheduleSheetPages(); else updatePageCount(); };
  window.addEventListener('resize', onPageResize);


  async function changeVisibility() {
    const next = project.visibility === 'public' ? 'private' : 'public';
    const text = next === 'public'
      ? 'Make this project public? Anyone with the link will be able to view it. Contributors keep their current roles.'
      : 'Make this project private? It will only be visible to you and the people you have invited.';
    if (!(await confirmDlg(text, { ok: next === 'public' ? 'Make public' : 'Make private' }))) return;
    try {
      const r = await q('', { method: 'PATCH', body: { visibility: next } });
      project.visibility = r.project.visibility;
      toast(next === 'public' ? 'This project is now public' : 'This project is now private', { icon: 'check' });
      paintAll();
    } catch (e) { toastErr(e); }
  }

  function startImport() {
    const input = h('input', { type: 'file', accept: '.docx,.md,.markdown,.txt,.html,.htm,.csv,.xlsx,.xls,.pptx,.json,text/plain,text/markdown,text/html,text/csv,application/json,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation' });
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const kind = ['csv', 'xlsx', 'xls'].includes(ext) ? 'sheet' : (['pptx', 'ppt'].includes(ext) || ext === 'json' ? 'slides' : 'doc'); // docx included as doc
      if (ext === 'json') {
        // JSON may be a slide deck; confirm via content if needed on the server
      }
      const same = currentFile && currentFile.kind === kind;
      const s = sheet({ title: 'Import “' + file.name + '”', icon: 'upload', group: 'content' });
      const bodyTxt = kind === 'sheet'
        ? 'Spreadsheets import from Excel or CSV (up to 1,000 rows and 50 columns).'
        : kind === 'slides'
          ? 'Presentations import text and layout from PowerPoint or a slides JSON file.'
          : 'Documents import from Markdown, plain text or HTML.';
      s.body.append(
        h('p', { class: 'muted' }, bodyTxt),
        h('div', { class: 'col gap-s', style: { marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '.5rem' } },
          h('button', { class: 'btn primary', type: 'button', onclick: () => { s.close(); runImport(file, { replace: false, kind }); } }, 'Create a new file'),
          same ? h('button', { class: 'btn', type: 'button', onclick: async () => {
            s.close();
            if (!(await confirmDlg('Replace “' + (currentFile.title || 'this file') + '” with the imported content? This cannot be undone from here.', { ok: 'Replace' }))) return;
            runImport(file, { replace: true, kind });
          } }, 'Replace current file') : null,
          h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
        ),
      );
    };
    input.click();
  }

  async function runImport(file, { replace }) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const body = { filename: file.name, format: ext };
    const binary = ['xlsx', 'xls', 'pptx', 'ppt', 'docx'].includes(ext);
    try {
      if (binary) {
        const buf = new Uint8Array(await file.arrayBuffer());
        let bin = '';
        for (const b of buf) bin += String.fromCharCode(b);
        body.base64 = btoa(bin);
      } else {
        body.text = await file.text();
        if (ext === 'html' || ext === 'htm') body.html = body.text;
      }
      if (replace && currentFile) body.replaceFileId = currentFile.id;
      const r = await api(`/api/projects/${project.id}/files/import`, { method: 'POST', body });
      if (r.file) {
        if (r.created) fileList = (fileList || []).concat([r.file]);
        else {
          const i = fileList.findIndex((x) => Number(x.id) === Number(r.file.id));
          if (i >= 0) fileList[i] = { ...fileList[i], ...r.file };
        }
        await openFile(r.file.id);
      }
      toast(r.truncated ? 'Imported up to 1,000 rows and 50 columns' : (r.created ? 'Imported as a new file' : 'File replaced'), { icon: r.truncated ? 'alert' : 'check' });
    } catch (e) { toastErr(e); }
  }

  function exportMenu(anchor, file) {
    const target = file || currentFile;
    const items = target && target.kind === 'sheet'
      ? [
        { label: 'Excel (.xlsx)', icon: 'table', run: () => doExport('xlsx', target) },
        { label: 'CSV', icon: 'table', run: () => doExport('csv', target) },
        { label: 'PDF', icon: 'fileText', run: () => doExport('pdf', target) },
      ]
      : target && target.kind === 'slides'
        ? [
          { label: 'PDF', icon: 'fileText', run: () => doExport('pdf', target) },
          { label: 'PowerPoint (.pptx)', icon: 'presentation', run: () => doExport('pptx', target) },
        ]
        : [
          { label: 'Word (.docx)', icon: 'file', run: () => doExport('docx', target) },
          { label: 'PDF', icon: 'fileText', run: () => doExport('pdf', target) },
          { label: 'Markdown (.md)', icon: 'fileText', run: () => doExport('md', target) },
        ];
    // Every format above exports only this file; the zip is a separate, clearly labelled bundle of the whole project.
    if (fileList.length > 1 || !target) items.push('-', { label: 'Export all files (.zip)', icon: 'download', hint: `${fileList.length || 1} files`, run: () => doExport('zip') });
    const head = target ? h('div', { class: 'menu-head tiny muted', style: { padding: '.45rem .8rem .2rem', maxWidth: '16rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `Export “${target.title || 'Untitled'}”`) : null;
    menu(anchor, items, { header: head });
  }

  function adminMoreItems() {
    return [
      canManage ? { label: project.visibility === 'public' ? 'Make private' : 'Make public', icon: 'shield', run: () => changeVisibility() } : null,
      canManage ? { label: 'Delete project', icon: 'trash', group: 'admin', run: async () => {
        if (!(await confirmDlg('Delete this project and its history? This cannot be undone.', { ok: 'Delete', danger: true }))) return;
        try { await q('', { method: 'DELETE' }); toast('Project deleted', { icon: 'trash' }); navigate('/projects'); } catch (e) { toastErr(e); }
      } } : null,
      { label: 'Copy link', icon: 'copy', run: () => copy(location.origin + `/p/${project.slug}`, 'Link copied') },
    ];
  }
  function mobileActionItems(anchor) {
    const hasExcerpt = !!(project.excerpt && String(project.excerpt).trim());
    return [
      { label: 'History', icon: 'history', run: () => toggleSide('history') },
      { label: 'Media', icon: 'image', run: () => toggleSide('media') },
      excerptBtn ? { label: hasExcerpt ? 'Regenerate excerpt' : 'Generate excerpt', icon: 'sparkles', run: () => excerptBtn.click() } : null,
      { label: 'Comments', icon: 'chat', run: () => toggleSide('comments') },
      { label: 'Contributors', icon: 'users', run: () => toggleSide('share') },
      importBtn ? { label: 'Import', icon: 'upload', run: () => startImport() } : null,
      { label: 'Export', icon: 'download', run: () => exportMenu(anchor) },
      { label: isProjectFullscreen() ? 'Exit fullscreen' : 'Fullscreen', icon: isProjectFullscreen() ? 'minimize' : 'maximize', run: () => setProjectFullscreen(!isProjectFullscreen()) },
    ];
  }
  function openMoreMenu(anchor) {
    const items = isMobile() ? mobileActionItems(anchor).concat(adminMoreItems()) : adminMoreItems();
    menu(anchor, items);
  }
  const moreBtn = h('button', {
    class: 'icon-btn proj-more proj-more-desktop', type: 'button', 'data-tip': 'More', 'aria-label': 'More',
    html: icon('more', { size: 18, cls: 'proj-more-h' }) + icon('moreVertical', { size: 18, cls: 'proj-more-v' }),
    onclick: () => openMoreMenu(moreBtn),
  });
  const moreBtnMobile = h('button', {
    class: 'icon-btn proj-more proj-more-mobile', type: 'button', 'data-tip': 'More', 'aria-label': 'More',
    html: icon('moreVertical', { size: 18 }),
    onclick: () => openMoreMenu(moreBtnMobile),
  });

  const histBtn = headerAction('history', 'History', () => toggleSide('history'));
  const shareBtn = headerAction('users', 'Contributors', () => toggleSide('share'));
  const mediaBtn = headerAction('image', 'Media', () => toggleSide('media'));
  const commentsBtn = headerAction('chat', 'Comments', () => toggleSide('comments'));
  const exportBtn = headerAction('download', 'Export', () => exportMenu(exportBtn));
  const importBtn = canEdit ? headerAction('upload', 'Import', () => startImport()) : null;
  const excerptBtn = canManage ? headerAction('sparkles', 'Generate excerpt', () => {}) : null;
  function paintExcerptBtn() {
    if (!excerptBtn) return;
    const has = !!(project.excerpt && String(project.excerpt).trim());
    excerptBtn.innerHTML = icon('sparkles', { size: 16 });
    excerptBtn.setAttribute('data-tip', has ? 'Regenerate excerpt' : 'Generate excerpt');
    excerptBtn.setAttribute('aria-label', has ? 'Regenerate excerpt' : 'Generate excerpt');
  }
  paintExcerptBtn();
  if (excerptBtn) excerptBtn.onclick = async () => {
    excerptBtn.disabled = true;
    try {
      const r = await q('/excerpt', { method: 'POST' });
      if (r.project) Object.assign(project, r.project);
      else project.excerpt = r.excerpt;
      paintExcerptBtn();
      toast(r.excerpt ? 'Excerpt updated' : 'Excerpt ready', { icon: 'sparkles', group: 'content' });
    } catch (e) { toastErr(e); }
    finally { excerptBtn.disabled = false; }
  };
  const fullBtn = h('button', { class: 'icon-btn proj-action proj-full-btn', type: 'button' });
  function isProjectFullscreen() {
    return document.body.classList.contains('proj-focus') || !!(document.fullscreenElement);
  }
  function paintFullBtn() {
    const on = isProjectFullscreen();
    fullBtn.innerHTML = icon(on ? 'minimize' : 'maximize', { size: 16 });
    fullBtn.setAttribute('data-tip', on ? 'Exit fullscreen' : 'Fullscreen');
    fullBtn.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Fullscreen editor');
    fullBtn.classList.toggle('on', on);
  }
  async function setProjectFullscreen(on) {
    document.body.classList.toggle('proj-focus', !!on);
    try {
      const fsTarget = document.documentElement;
      if (on && !document.fullscreenElement && fsTarget.requestFullscreen) await fsTarget.requestFullscreen();
      else if (!on && document.fullscreenElement) await document.exitFullscreen();
    } catch (_) {}
    paintFullBtn();
  }
  paintFullBtn();
  fullBtn.onclick = () => setProjectFullscreen(!isProjectFullscreen());
  const onFsChange = () => {
    if (!document.fullscreenElement) document.body.classList.remove('proj-focus');
    else document.body.classList.add('proj-focus');
    paintFullBtn();
  };
  document.addEventListener('fullscreenchange', onFsChange);
  const onFsKey = (e) => { if (e.key === 'Escape' && document.body.classList.contains('proj-focus') && !document.fullscreenElement) setProjectFullscreen(false); };
  document.addEventListener('keydown', onFsKey);

  function visInfo() {
    const v = project.visibility;
    if (v === 'public') return { key: 'public', label: 'Public', ic: 'globe' };
    if (v === 'unlisted') return { key: 'unlisted', label: 'Unlisted', ic: 'eyeOff' };
    return { key: 'private', label: 'Private', ic: 'lock' };
  }
  function paintVisBadge(el) {
    const target = el || visBadge;
    if (!target) return;
    const st = visInfo();
    target.className = 'proj-vis' + (st.key === 'public' ? ' public' : st.key === 'unlisted' ? ' unlisted' : '');
    target.innerHTML = icon(st.ic, { size: 16 });
    target.setAttribute('data-tip', st.label);
    target.setAttribute('aria-label', st.label);
  }
  const visBadge = h(canManage ? 'button' : 'span', {
    class: 'proj-vis',
    type: canManage ? 'button' : undefined,
    onclick: canManage ? (e) => { e.preventDefault(); changeVisibility(); } : undefined,
  });
  paintVisBadge(visBadge);
  const backBtn = h('a', { href: '/projects', 'data-link': '', class: 'icon-btn proj-back', 'data-tip': 'All projects', 'aria-label': 'All projects', html: icon('chevronLeft', { size: 18 }) });
  const titleCluster = h('div', { class: 'proj-title-cluster' }, titleInp, titleStatus);
  titleRow = h('div', { class: 'proj-title-row' }, titleCluster);
  const chromeRight = h('div', { class: 'proj-chrome-right' },
    chromeStatus,
    uncommittedSlot,
    visBadge,
    presence,
    pchat ? h('div', { class: 'pchat-chrome' }, pchat.callButton('proj-team-call'), pchat.chatButton('proj-team-chat')) : null,
    moreBtnMobile,
  );
  const chromeLine1 = h('div', { class: 'proj-chrome-line1' },
    backBtn,
    titleRow,
    chromeRight,
  );
  const chromeLine2 = h('div', { class: 'proj-chrome-line2' },
    histBtn, mediaBtn, excerptBtn, commentsBtn, shareBtn, importBtn, exportBtn, fullBtn, moreBtn,
  );
  const chrome = h('div', { class: 'proj-chrome' }, chromeLine1, chromeLine2);

  let ribbon = h('div');
  const sticky = h('div', { class: 'proj-sticky' }, chrome, ribbon);
  if (pchat) sticky.insertBefore(pchat.banner, ribbon);
  col.append(sticky, desk, foot);

  const filesRail = h('nav', { class: 'proj-files', 'aria-label': 'Project files' });
  const slideBar = h('div', { class: 'proj-slide-bar', hidden: true });
  sticky.append(slideBar);
  const presentHud = h('div', { class: 'proj-present-hud', hidden: true });
  const presentFrame = h('div', { class: 'proj-present-frame' });
  const presentStage = h('div', { class: 'proj-present-stage', hidden: true, tabindex: '0', role: 'dialog', 'aria-label': 'Presentation' }, presentFrame, presentHud);
  document.body.append(presentStage);
  desk.style.position = 'relative';

  function docPageSkeleton() {
    return h('div', { class: 'proj-page-skeleton', 'aria-hidden': 'true' },
      h('i'), h('i'), h('i'), h('i'), h('i'),
    );
  }
  function showDocShell() {
    // v114: one continuous white sheet; no A4 paper blocks behind the text.
    pageEl.querySelectorAll(':scope > .proj-papers').forEach((n) => n.remove());
    if (!pageEl.querySelector('.ProseMirror') && !pageEl.querySelector(':scope > .proj-page-skeleton')) {
      pageEl.append(docPageSkeleton());
    }
  }
  function preparePageShell(kind) {
    if (kind === 'doc') showDocShell();
  }

  app.dataset.kind = (currentFile && currentFile.kind) || 'doc';
  app.dataset.slideTheme = (currentFile && currentFile.theme) || 'light';
  preparePageShell(app.dataset.kind);

  const KIND_ICON = { doc: 'fileText', sheet: 'table', slides: 'presentation' };
  const KIND_LABEL = { doc: 'Document', sheet: 'Spreadsheet', slides: 'Presentation' };

  function fileUrl(id) { return `/p/${project.slug}/f/${id}`; }

  const FILES_OPEN_KEY = 'proj-files-expanded';
  const FILES_WIDE_KEY = 'proj-files-wide';
  function filesLayoutWide() {
    return typeof matchMedia === 'function' && matchMedia('(min-width: 641px)').matches;
  }
  function filesListOpen() {
    try {
      const v = localStorage.getItem(FILES_OPEN_KEY);
      if (v === '1') return true;
      if (v === '0') return false;
    } catch (_) {}
    return !isMobile();
  }
  function setFilesListOpen(on) {
    try { localStorage.setItem(FILES_OPEN_KEY, on ? '1' : '0'); } catch (_) {}
  }
  function filesWideOpen() {
    try {
      const v = localStorage.getItem(FILES_WIDE_KEY);
      if (v === '0') return false;
      if (v === '1') return true;
    } catch (_) {}
    return true;
  }
  function setFilesWideOpen(on) {
    try { localStorage.setItem(FILES_WIDE_KEY, on ? '1' : '0'); } catch (_) {}
  }

  const FILE_VIS = {
    public: { icon: 'globe', label: 'Public', tip: 'Public: anyone who can open the project' },
    contributors: { icon: 'users', label: 'Contributors only', tip: 'Contributors only: people on the project' },
    private: { icon: 'lock', label: 'Private', tip: 'Private: you and the project owner' },
  };
  async function setFileVisibility(f, visibility) {
    try {
      const r = await q(`/files/${f.id}`, { method: 'PATCH', body: { visibility } });
      const i = fileList.findIndex((x) => Number(x.id) === Number(f.id));
      if (i >= 0) fileList[i] = { ...fileList[i], ...r.file };
      paintFiles();
      toast(`${f.title || 'File'} is now ${FILE_VIS[visibility].label.toLowerCase()}`, { icon: FILE_VIS[visibility].icon, ms: 1500 });
    } catch (e) { toastErr(e); }
  }
  function openFileMenu(anchor, f) {
    const vis = f.visibility || 'public';
    const items = [
      canEdit && f.canRename ? { label: 'Rename', icon: 'fileText', run: () => startInlineRename(f) } : null,
      canEdit ? { label: 'Duplicate', icon: 'copy', run: () => duplicateFileRow(f) } : null,
      { label: 'Download / Export', icon: 'download', run: () => exportMenu(anchor, f) },
      ...(f.canSetVisibility ? ['-', ...Object.entries(FILE_VIS).map(([k, v]) => ({ label: v.label + (k === vis ? ' ✓' : ''), icon: v.icon, run: () => { if (k !== vis) setFileVisibility(f, k); } }))] : []),
      canEdit && f.canDelete ? '-' : null,
      canEdit && f.canDelete ? { label: 'Delete', icon: 'trash', group: 'admin', run: () => trashFile(f) } : null,
    ].filter(Boolean);
    if (!items.length) return;
    menu(anchor, items);
  }

  function startInlineRename(f) {
    const row = filesRail.querySelector(`.proj-file[data-id="${f.id}"]`);
    const nameEl = row && row.querySelector('.proj-file-name');
    if (!nameEl) return renameFile(f);
    const input = h('input', { class: 'proj-file-rename', type: 'text', value: f.title || '', maxlength: 120, 'aria-label': 'File name' });
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const title = input.value.trim();
      if (!save || !title || title === (f.title || '')) { paintFiles(); return; }
      try {
        const r = await q(`/files/${f.id}`, { method: 'PATCH', body: { title } });
        const i = fileList.findIndex((x) => Number(x.id) === Number(f.id));
        if (i >= 0) fileList[i] = { ...fileList[i], ...r.file };
        if (currentFile && Number(currentFile.id) === Number(f.id)) currentFile = { ...currentFile, ...r.file };
        paintFiles();
      } catch (e) { toastErr(e); paintFiles(); }
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    input.onblur = () => finish(true);
  }

  async function duplicateFileRow(f) {
    try {
      const r = await q(`/files/${f.id}/duplicate`, { method: 'POST' });
      if (r.file) {
        fileList = (fileList || []).concat([r.file]);
        paintFiles();
        await openFile(r.file.id);
      }
      toast('File duplicated', { icon: 'copy', ms: 1200 });
    } catch (e) { toastErr(e); }
  }

  function paintFiles() {
    const wide = filesLayoutWide();
    const open = wide ? filesWideOpen() : filesListOpen();
    const rail = wide && !open;
    const toggle = h('button', {
      class: 'icon-btn proj-files-toggle',
      type: 'button',
      'aria-expanded': open ? 'true' : 'false',
      'aria-label': wide ? (open ? 'Collapse sidebar' : 'Expand sidebar') : (open ? 'Collapse file list' : 'Expand file list'),
      'data-tip': wide ? (open ? 'Collapse sidebar' : 'Expand sidebar') : (open ? 'Collapse files' : 'Expand files'),
      html: icon(wide ? 'sidebar' : 'chevronDown', { size: 16, stroke: 1.75 }),
      onclick: (e) => {
        e.stopPropagation();
        if (filesLayoutWide()) {
          const next = !filesWideOpen();
          setFilesWideOpen(next);
          filesRail.classList.toggle('is-rail', !next);
          filesRail.classList.toggle('is-collapsed', false);
        } else {
          const next = !filesListOpen();
          setFilesListOpen(next);
          filesRail.classList.toggle('is-collapsed', !next);
          filesRail.classList.toggle('is-rail', false);
        }
        paintFiles();
      },
    });
    const trashBtn = h('button', {
      class: 'icon-btn proj-files-trash',
      type: 'button',
      'data-tip': 'Trash',
      'aria-label': 'Trash',
      html: icon('trash', { size: 16 }),
      onclick: (e) => { e.stopPropagation(); showTrash(); },
    });
    const head = h('div', { class: 'proj-files-head' },
      toggle,
      h('span', { class: 'grow' }, 'Files'),
      pchat ? pchat.chatButton('proj-files-chat') : null,
      trashBtn,
      canEdit ? h('button', { class: 'icon-btn', type: 'button', 'data-tip': 'New file', 'aria-label': 'New file', html: icon('plus', { size: 16 }), onclick: (e) => {
        e.stopPropagation();
        menu(e.currentTarget, [
          { label: 'From template', icon: 'layers', run: () => openTemplatesDialog() },
          '-',
          { label: 'Document', icon: 'fileText', run: () => createKind('doc') },
          { label: 'Spreadsheet', icon: 'table', run: () => createKind('sheet') },
          { label: 'Presentation', icon: 'presentation', run: () => createKind('slides') },
        ]);
      } }) : null,
    );
    const list = h('div', { class: 'proj-files-list' });
    for (const f of fileList) {
      const more = h('button', {
        class: 'icon-btn sm proj-file-more',
        type: 'button',
        'data-tip': 'File options',
        'aria-label': 'File options',
        html: icon('more', { size: 16 }),
        onclick: (e) => { e.stopPropagation(); openFileMenu(e.currentTarget, f); },
      });
      const btn = h('button', {
        class: 'proj-file' + (currentFile && Number(currentFile.id) === Number(f.id) ? ' on' : ''),
        type: 'button',
        'data-id': String(f.id),
        'data-tip': f.title || KIND_LABEL[f.kind] || 'Untitled',
        title: f.title || KIND_LABEL[f.kind] || 'Untitled',
        onclick: () => openFile(f.id),
      }, h('span', { class: 'i', html: icon(KIND_ICON[f.kind] || 'file', { size: 14 }) }), h('span', { class: 'proj-file-name', title: f.title }, f.title || KIND_LABEL[f.kind] || 'Untitled'),
        f.visibility && f.visibility !== 'public' ? h('span', { class: 'proj-file-vis', 'data-tip': FILE_VIS[f.visibility].tip, 'aria-label': FILE_VIS[f.visibility].tip, html: icon(FILE_VIS[f.visibility].icon, { size: 12 }) }) : null,
        more);
      if (canEdit) {
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          openFileMenu(btn, f);
        });
      }
      list.append(btn);
    }
    const footEl = h('div', { class: 'proj-files-foot' },
      h('button', { class: 'btn ghost sm proj-files-trash-foot', type: 'button', html: icon('trash', { size: 14 }) + ' Trash', onclick: showTrash }),
    );
    filesRail.classList.toggle('is-collapsed', !wide && !open);
    filesRail.classList.toggle('is-rail', !!rail);
    filesRail.replaceChildren(head, list, footEl);
  }
  if (!window._projFilesWideBound) {
    window._projFilesWideBound = true;
    window.addEventListener('resize', () => {
      const rail = document.querySelector('.proj-files');
      if (rail) paintFiles();
    });
  }


  async function createKind(kind, preset) {
    if (!preset) return openNewFileDialog(kind);
    try {
      const body = { kind, title: preset.title };
      if (preset.html) body.html = preset.html;
      if (preset.text) body.text = preset.text;
      if (preset.json) body.json = preset.json;
      const r = await q('/files', { method: 'POST', body });
      fileList = (fileList || []).concat([r.file]);
      await openFile(r.file.id);
      toast(`${preset.title || KIND_LABEL[kind] || 'File'} created`, { icon: 'check', ms: 1200 });
    } catch (e) { toastErr(e); }
  }

  function templateThumb(tpl, kind) {
    const k = kind || (tpl && tpl.kind) || '';
    const preview = h('div', { class: 'proj-template-preview' + (k ? ' kind-' + k : '') });
    if (tpl && tpl.id) {
      preview.append(h('img', {
        class: 'proj-template-thumb',
        src: '/img/templates/' + tpl.id + '.webp?v=117',
        alt: '',
        width: '480',
        height: '300',
        loading: 'lazy',
        decoding: 'async',
      }));
    } else {
      preview.append(h('span', { class: 'proj-template-preview-label' }, 'Blank'));
    }
    return preview;
  }

  function appendTemplateCard(grid, s, kind, tpl) {
    const isBlank = !tpl;
    grid.append(h('button', {
      class: 'proj-template-card' + (kind ? ' kind-' + kind : ''),
      type: 'button',
      onclick: async () => {
        s.close();
        await createKind(kind, isBlank ? { title: KIND_LABEL[kind] } : (templateById(tpl.id) || tpl));
      },
    },
      templateThumb(tpl, kind),
      h('div', { class: 'proj-template-body' },
        h('b', null, isBlank ? 'Blank' : tpl.title),
        h('span', null, isBlank ? ('Start from an empty ' + (KIND_LABEL[kind] || 'file').toLowerCase() + '.') : (tpl.blurb || '')),
      ),
    ));
  }

  function openNewFileDialog(kind) {
    const s = sheet({ title: 'New ' + (KIND_LABEL[kind] || 'file').toLowerCase(), icon: KIND_ICON[kind] || 'plus', group: 'content', wide: true });
    const grid = h('div', { class: 'proj-template-grid' });
    appendTemplateCard(grid, s, kind, null);
    for (const tpl of (TEMPLATES_BY_KIND[kind] || [])) appendTemplateCard(grid, s, kind, tpl);
    s.body.append(grid);
  }

  function openTemplatesDialog() {
    const s = sheet({ title: 'From template', icon: 'layers', group: 'content', wide: true });
    for (const kind of ['doc', 'sheet', 'slides']) {
      const block = h('div', { class: 'proj-template-group' },
        h('h3', { class: 'proj-template-group-title' }, KIND_LABEL[kind] || kind),
      );
      const grid = h('div', { class: 'proj-template-grid' });
      for (const tpl of (TEMPLATES_BY_KIND[kind] || [])) appendTemplateCard(grid, s, kind, tpl);
      block.append(grid);
      s.body.append(block);
    }
  }

  async function openInsertSheetEmbed() {
    const sheets = (fileList || []).filter((f) => f.kind === 'sheet');
    const s = sheet({ title: 'Insert from sheet', icon: 'grid', group: 'content' });
    if (!sheets.length) {
      s.body.append(h('p', { class: 'muted' }, 'This project has no spreadsheets yet.'));
      return;
    }
    const form = h('div', { class: 'proj-embed-picker' });
    const fileSel = h('select', { class: 'proj-select', 'aria-label': 'Spreadsheet' },
      ...sheets.map((f) => h('option', { value: String(f.id) }, f.title || 'Spreadsheet')),
    );
    const tabSel = h('select', { class: 'proj-select', 'aria-label': 'Tab' });
    const modeSel = h('select', { class: 'proj-select', 'aria-label': 'What to insert' },
      h('option', { value: 'range' }, 'A range'),
      h('option', { value: 'sheet' }, 'Whole sheet (up to 50×20)'),
      h('option', { value: 'chart' }, 'An existing chart'),
    );
    const rangeInp = h('input', { class: 'input', placeholder: 'A1:D8', value: 'A1:D8', 'aria-label': 'Range' });
    const chartSel = h('select', { class: 'proj-select', 'aria-label': 'Chart' });
    const note = h('p', { class: 'tiny muted' }, 'Whole sheets are capped at 50 rows and 20 columns.');
    const rangeRow = h('label', null, 'Range', rangeInp);
    const chartRow = h('label', null, 'Chart', chartSel);
    chartRow.hidden = true;
    note.hidden = true;

    async function loadMeta() {
      tabSel.replaceChildren(h('option', { value: '' }, 'Loading…'));
      chartSel.replaceChildren();
      try {
        const r = await api(`/api/projects/${project.id}/files/${fileSel.value}`);
        const file = r.file || r;
        let book = { sheets: [] };
        try { book = JSON.parse(file.json || '{}'); } catch (_) {}
        const list = (book.sheets && book.sheets.length) ? book.sheets : [{ id: 's1', name: 'Sheet1', charts: book.charts || [] }];
        tabSel.replaceChildren(...list.map((sh) => h('option', { value: sh.id }, sh.name || 'Sheet')));
        const charts = [];
        for (const sh of list) for (const c of (sh.charts || [])) charts.push({ ...c, sheetId: sh.id, sheetName: sh.name });
        if (book.charts && !list.some((sh) => sh.charts && sh.charts.length)) {
          for (const c of book.charts) charts.push({ ...c, sheetId: list[0].id, sheetName: list[0].name });
        }
        if (!charts.length) chartSel.replaceChildren(h('option', { value: '' }, 'No charts in this sheet'));
        else chartSel.replaceChildren(...charts.map((c) => h('option', { value: c.id, 'data-sheet': c.sheetId }, (c.title || c.type || 'Chart') + ' · ' + (c.sheetName || ''))));
        tabSel._charts = charts;
      } catch (e) {
        tabSel.replaceChildren(h('option', { value: '' }, 'Could not load'));
        toastErr(e);
      }
    }
    fileSel.onchange = loadMeta;
    modeSel.onchange = () => {
      rangeRow.hidden = modeSel.value !== 'range';
      chartRow.hidden = modeSel.value !== 'chart';
      note.hidden = modeSel.value !== 'sheet';
    };
    const go = h('button', { class: 'btn primary', type: 'button', onclick: () => {
      const attrs = {
        fileId: String(fileSel.value),
        sheetId: tabSel.value || null,
        mode: modeSel.value,
        range: rangeInp.value.trim().toUpperCase() || 'A1',
        chartId: modeSel.value === 'chart' ? (chartSel.value || null) : null,
      };
      if (edApi && edApi.editor && edApi.editor.commands.insertSheetEmbed) {
        edApi.editor.chain().focus().insertSheetEmbed(attrs).run();
        s.close();
      }
    } }, 'Insert');
    form.append(
      h('label', null, 'Spreadsheet', fileSel),
      h('label', null, 'Tab', tabSel),
      h('label', null, 'Insert', modeSel),
      rangeRow, chartRow, note, go,
    );
    s.body.append(form);
    loadMeta();
  }

  async function renameFile(f) {
    const name = prompt('File name', f.title || '');
    if (name == null) return;
    try {
      const r = await q(`/files/${f.id}`, { method: 'PATCH', body: { title: name } });
      const i = fileList.findIndex((x) => Number(x.id) === Number(f.id));
      if (i >= 0) fileList[i] = { ...fileList[i], ...r.file };
      if (currentFile && Number(currentFile.id) === Number(f.id)) currentFile = { ...currentFile, ...r.file };
      paintFiles();
    } catch (e) { toastErr(e); }
  }

  async function trashFile(f) {
    if (!(await confirmDlg(`Move “${f.title}” to the trash? You can restore it later.`, { ok: 'Move to trash' }))) return;
    try {
      await q(`/files/${f.id}`, { method: 'DELETE' });
      fileList = fileList.filter((x) => Number(x.id) !== Number(f.id));
      if (currentFile && Number(currentFile.id) === Number(f.id)) {
        currentFile = fileList[0] || null;
        if (currentFile) await openFile(currentFile.id);
      } else paintFiles();
    } catch (e) { toastErr(e); }
  }

  async function showTrash() {
    const s = sheet({ title: 'Trash', icon: 'trash', group: 'content' });
    let rows = [];
    try { rows = (await q('/files?trash=1')).files || []; } catch (e) { toastErr(e); }
    if (!rows.length) {
      s.body.append(h('p', { class: 'muted' }, 'Trash is empty.'));
      return;
    }
    for (const f of rows) {
      s.body.append(h('div', { class: 'row', style: { justifyContent: 'space-between', gap: '.5rem', marginBottom: '.5rem' } },
        h('div', null, h('b', null, f.title), h('div', { class: 'tiny muted' }, KIND_LABEL[f.kind] || f.kind)),
        canEdit ? h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          try {
            const r = await q(`/files/${f.id}/restore`, { method: 'POST' });
            fileList.push(r.file);
            paintFiles();
            s.close();
            toast('File restored', { icon: 'check', ms: 1200 });
          } catch (e) { toastErr(e); }
        } }, 'Restore') : null,
      ));
    }
  }

  function getSlideEls() {
    let els = [];
    try { if (edApi && edApi.slideEls) els = edApi.slideEls() || []; } catch (_) {}
    if (!els.length && pageEl) els = [...pageEl.querySelectorAll('.proj-slide, section[data-type="slide"]')];
    return els;
  }

  // The slide canvas is a fixed 960x540 box carrying the same ancestors/CSS the editor gives a
  // slide (.proj-page > .ProseMirror > section.proj-slide); it is scaled uniformly to fit.
  const SLIDE_W = 960;
  const SLIDE_H = 540;
  function fitPresentSlide() {
    const canvas = presentFrame.firstElementChild;
    if (!canvas || !presentStage) return;
    const sw = Math.max(1, presentStage.clientWidth);
    const sh = Math.max(1, presentStage.clientHeight);
    const scale = Math.min(sw / SLIDE_W, sh / SLIDE_H);
    canvas.style.width = SLIDE_W + 'px';
    canvas.style.height = SLIDE_H + 'px';
    canvas.style.transform = 'scale(' + scale + ')';
    canvas.style.transformOrigin = 'center center';
  }

  function applyPresent(index) {
    const els = getSlideEls();
    if (!els.length) {
      presentFrame.replaceChildren(h('p', { class: 'proj-present-empty' }, 'This presentation has no slides yet.'));
      presentHud.replaceChildren(
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Exit present', html: icon('x', { size: 16 }), onclick: () => setPresenting(false) }),
      );
      return;
    }
    presentIndex = Math.max(0, Math.min(els.length - 1, Number(index) || 0));
    // Present is strictly read-only: never touch the editor's own slide DOM (no classes, no attributes).
    // ProseMirror treats attribute mutations on its node DOM as edits and re-parses them, which
    // mangled template slides (styled boxes became <strong>, slides nested) and synced the damage.
    const src = els[presentIndex];
    const clone = src.cloneNode(true);
    clone.classList.add('is-current', 'proj-present-slide');
    clone.removeAttribute('contenteditable');
    clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
    clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    clone.querySelectorAll('.ProseMirror-trailingBreak, .ProseMirror-separator').forEach((n) => n.remove());
    clone.querySelectorAll('.proj-shape-ui').forEach((n) => n.remove());
    clone.querySelectorAll('.proj-shape.is-selected, .proj-shape.is-editing').forEach((n) => n.classList.remove('is-selected', 'is-editing'));
    const canvas = h('div', { class: 'proj-page proj-present-canvas' }, h('div', { class: 'ProseMirror proj-doc' }, clone));
    presentFrame.replaceChildren(canvas);
    presentStage.dataset.slideTheme = (app && app.dataset && app.dataset.slideTheme) || (currentFile && currentFile.theme) || 'light';
    requestAnimationFrame(fitPresentSlide);
    presentHud.replaceChildren(
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous slide', html: icon('chevronLeft', { size: 16 }), onclick: (e) => { e.stopPropagation(); applyPresent(presentIndex - 1); } }),
      h('span', null, `${presentIndex + 1} / ${els.length}`),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next slide', html: icon('chevronRight', { size: 16 }), onclick: (e) => { e.stopPropagation(); applyPresent(presentIndex + 1); } }),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Exit present', 'data-tip': 'Exit', html: icon('x', { size: 16 }), onclick: (e) => { e.stopPropagation(); setPresenting(false); } }),
    );
    if (embed) {
      try { window.parent.postMessage({ type: 'project-present', index: presentIndex }, '*'); } catch (_) {}
    }
  }

  function setPresenting(on) {
    presenting = !!on;
    document.body.classList.toggle('proj-presenting', presenting);
    app.classList.toggle('is-presenting', presenting);
    presentStage.hidden = !presenting;
    presentHud.hidden = !presenting || !!embed;
    if (presenting) {
      applyPresent(presentIndex);
      try { presentStage.focus({ preventScroll: true }); } catch (_) {}
      const fsTarget = presentStage;
      if (!document.fullscreenElement && fsTarget.requestFullscreen) {
        fsTarget.requestFullscreen().catch(() => {});
      }
    } else {
      presentFrame.replaceChildren();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      document.body.classList.remove('proj-focus');
    }
    paintSlideBar();
    paintChrome();
  }

  let presentSwipe = null;
  presentStage.addEventListener('pointerdown', (e) => {
    if (!presenting || (e.target && e.target.closest && e.target.closest('.proj-present-hud'))) return;
    presentSwipe = { x: e.clientX, y: e.clientY, t: Date.now() };
  });
  presentStage.addEventListener('pointerup', (e) => {
    if (!presenting || !presentSwipe) return;
    const dx = e.clientX - presentSwipe.x;
    const dy = e.clientY - presentSwipe.y;
    const dt = Date.now() - presentSwipe.t;
    presentSwipe = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      applyPresent(presentIndex + (dx < 0 ? 1 : -1));
      return;
    }
    if (dt < 400 && Math.abs(dx) < 12 && Math.abs(dy) < 12) {
      const mid = presentStage.getBoundingClientRect();
      const x = e.clientX - mid.left;
      if (x < mid.width * 0.33) applyPresent(presentIndex - 1);
      else if (x > mid.width * 0.66) applyPresent(presentIndex + 1);
    }
  });
  window.addEventListener('resize', () => { if (presenting) fitPresentSlide(); });

  function paintSlideBar() {
    const isSlides = currentFile && currentFile.kind === 'slides';
    slideBar.hidden = !isSlides;
    if (!isSlides) return;
    const theme = h('select', { class: 'proj-select', 'aria-label': 'Theme', onchange: async () => {
      try {
        await q(`/files/${currentFile.id}`, { method: 'PATCH', body: { theme: theme.value } });
        currentFile.theme = theme.value;
        app.dataset.slideTheme = theme.value;
      } catch (e) { toastErr(e); }
    } },
      ...[['light', 'Light'], ['dark', 'Dark'], ['accent', 'Accent'], ['muted', 'Muted']].map(([v, l]) => h('option', { value: v, selected: (currentFile.theme || 'light') === v }, l)),
    );
    const layout = h('select', { class: 'proj-select', 'aria-label': 'Layout', onchange: () => edApi && edApi.setSlideLayout && edApi.setSlideLayout(layout.value) },
      ...[['title', 'Title'], ['title-body', 'Title and body'], ['two-col', 'Two columns'], ['blank', 'Blank'], ['image-text', 'Image and text']].map(([v, l]) => h('option', { value: v }, l)),
    );
    if (canEdit) {
      layout.className = 'proj-select';
      theme.className = 'proj-select';
    }
    if (!canEdit) {
      slideBar.replaceChildren();
      slideBar.hidden = true;
      return;
    }
    slideBar.replaceChildren(
      ribBtn('plus', 'Add slide', () => edApi && edApi.insertSlide && edApi.insertSlide('title-body')),
      layout,
      theme,
      h('button', { class: 'icon-btn proj-present-btn', type: 'button', 'data-tip': presenting ? 'Exit present' : 'Present', 'aria-label': presenting ? 'Exit present' : 'Present', onclick: () => setPresenting(!presenting), html: icon(presenting ? 'x' : 'play', { size: 16 }) }),
    );
    const mobTheme = ribbon && ribbon.querySelector && ribbon.querySelector('.proj-slide-theme');
    if (mobTheme) mobTheme.value = currentFile.theme || 'light';
    if (ribbon && ribbon.presentBtn) {
      ribbon.presentBtn.setAttribute('data-tip', presenting ? 'Exit present' : 'Present');
      ribbon.presentBtn.setAttribute('aria-label', presenting ? 'Exit present' : 'Present');
    }
  }

  async function openFile(id, { fromRoute = false } = {}) {
    if (currentFile && Number(currentFile.id) === Number(id) && edApi) return;
    if (edApi && canEdit) {
      try {
        snapshot = edApi.editor
          ? { html: edApi.editor.getHTML(), text: edApi.editor.getText(), json: snapshot.json }
          : { html: snapshot.html, text: edApi.exportCsv ? edApi.exportCsv() : snapshot.text, json: edApi.getJson ? JSON.stringify(edApi.getJson()) : snapshot.json };
        await q('/snapshot', { method: 'POST', body: snapshot });
      } catch (_) {}
    }
    try { if (edApi) edApi.destroy(); } catch (_) {}
    edApi = null;
    pageEl.replaceChildren();
    const pending = fileList.find((f) => Number(f.id) === Number(id));
    preparePageShell((pending && pending.kind) || app.dataset.kind);
    try {
      const r = await api(`/api/projects/${project.id}?file=${id}${meeting ? `&meeting=${encodeURIComponent(meeting)}` : ''}`);
      currentFile = r.file;
      fileList = r.files || fileList;
      comments = r.comments || [];
      commentFocus = null;
      paintCommentMarks();
      if (canEdit) uncommitted = r.uncommitted || { changes: 0 };
      snapshot = { html: (currentFile && currentFile.html) || '', text: (currentFile && currentFile.text) || '', json: (currentFile && currentFile.json) || '' };
    } catch (e) { toastErr(e); return; }
    app.dataset.kind = (currentFile && currentFile.kind) || 'doc';
    app.dataset.slideTheme = (currentFile && currentFile.theme) || 'light';
    preparePageShell(app.dataset.kind);
    if (currentFile) {
      try { localStorage.setItem('proj-last-file:' + project.id, String(currentFile.id)); } catch (_) {}
    }
    if (!fromRoute && !embed && currentFile) {
      try { history.pushState(null, '', fileUrl(currentFile.id) + (location.search || '')); } catch (_) {}
    }
    paintFiles();
    paintSlideBar();
    paintChrome();
    try { await bootEditor(); } catch (e) { console.error(e); }
  }

  function onPresentKey(e) {
    if (!presenting) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') {
      e.preventDefault(); applyPresent(presentIndex + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
      e.preventDefault(); applyPresent(presentIndex - 1);
    } else if (e.key === 'Escape') {
      setPresenting(false);
    }
  }
  document.addEventListener('keydown', onPresentKey);
  const onPresentMessage = (e) => {
    const d = e && e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'project-present-goto' && currentFile && currentFile.kind === 'slides') {
      setPresenting(true);
      applyPresent(d.index);
    }
  };
  window.addEventListener('message', onPresentMessage);

  let mobileSheet = null;

  function panelBody() {
    if (mobileSheet && mobileSheet.body) return mobileSheet.body;
    return side.querySelector('.proj-side-body');
  }

  function closeMobileSheet() {
    try { destroyCompareCombos(); } catch (_) {}
    if (!mobileSheet) return;
    const s = mobileSheet;
    mobileSheet = null;
    try { s.close(); } catch (_) {}
  }

  const SIDE_META = {
    history: { title: 'History', icon: 'history' },
    media: { title: 'Media', icon: 'image' },
    comments: { title: 'Comments', icon: 'chat' },
    share: { title: 'Contributors', icon: 'users' },
  };

  function openMobileTray(tab) {
    closeMobileSheet();
    const meta = SIDE_META[tab] || { title: tab, icon: 'fileText' };
    const s = sheet({
      title: meta.title,
      icon: meta.icon,
      group: 'content',
      wide: true,
      onClose: () => {
        if (mobileSheet === s) mobileSheet = null;
        if (sideTab === tab) sideTab = null;
      },
    });
    mobileSheet = s;
    paintTab(tab);
  }

  /** Open a side panel (never toggles it closed). */
  function openSide(tab) {
    if (isMobile()) {
      if (sideTab === tab && mobileSheet) { paintTab(tab); return; }
      sideTab = tab; side.hidden = true; app.classList.remove('has-side'); openMobileTray(tab); return;
    }
    if (sideTab === tab && !side.hidden) { paintTab(tab); return; }
    closeMobileSheet();
    sideTab = tab; side.hidden = false; app.classList.add('has-side'); paintSide();
  }

  function toggleSide(tab) {
    if (isMobile()) {
      if (sideTab === tab && mobileSheet) {
        closeMobileSheet();
        sideTab = null;
        return;
      }
      sideTab = tab;
      side.hidden = true;
      app.classList.remove('has-side');
      openMobileTray(tab);
      return;
    }
    closeMobileSheet();
    if (sideTab === tab && !side.hidden) { sideTab = null; side.hidden = true; app.classList.remove('has-side'); return; }
    sideTab = tab;
    side.hidden = false;
    app.classList.add('has-side');
    paintSide();
  }

  function destroyCompareCombos() {
    try { fromCombo?.destroy(); } catch (_) {}
    try { toCombo?.destroy(); } catch (_) {}
    fromCombo = null;
    toCombo = null;
  }

  async function paintHistory() {
    const body = panelBody();
    if (!body) return;
    destroyCompareCombos();
    body.replaceChildren(h('p', { class: 'tiny muted' }, 'Loading…'));
    try {
      const r = await q('/commits?limit=500');
      if (canEdit && r.uncommitted) uncommitted = r.uncommitted;
      paintChrome();
      const head = canEdit ? h('div', { class: 'proj-compare-bar' },
        uncommittedBtn(uncommitted, () => openCommitDialog()) || h('span', { class: 'tiny muted' }, 'Working tree is clean'),
        h('button', { class: 'btn sm primary', type: 'button', onclick: () => openCommitDialog() }, 'Commit'),
      ) : null;
      if (openCommit && openCommit.compare) {
        const d = openCommit.compare;
        body.replaceChildren(
          h('button', { class: 'btn ghost sm', type: 'button', html: icon('chevronLeft', { size: 14 }) + 'Back to history', onclick: () => { openCommit = null; paintHistory(); } }),
          h('div', { class: 'proj-commit-detail' },
            h('h3', { style: { margin: '.4rem 0 0' } }, 'Compare versions'),
            diffView(d, { from: d.from && d.from.shortHash, to: d.to && d.to.shortHash }),
          ),
        );
        return;
      }
      if (openCommit && openCommit.hash) {
        body.replaceChildren(h('p', { class: 'tiny muted' }, 'Loading…'));
        try {
          const d = await q(`/commits/${encodeURIComponent(openCommit.hash)}`);
          const c = d.commit;
          body.replaceChildren(
            h('button', { class: 'btn ghost sm', type: 'button', html: icon('chevronLeft', { size: 14 }) + 'Back to history', onclick: () => { openCommit = null; paintHistory(); } }),
            h('div', { class: 'proj-commit-detail' },
              h('div', { class: 'row gap-s' }, avatar(c.author.name, c.author.avatarUrl || c.author.avatar_url, 'sm'), h('div', { class: 'grow' },
                h('div', { class: 'proj-commit-msg' }, c.message),
                c.description ? h('div', { class: 'proj-commit-desc', style: { WebkitLineClamp: 'unset' } }, c.description) : null,
                h('div', { class: 'proj-commit-meta' },
                  h('span', null, c.author.name),
                  h('span', null, 'committed'),
                  h('span', null, timeAgo(c.createdAt)),
                  h('button', { class: 'proj-hash', type: 'button', onclick: () => copy(c.hash, 'Copied hash') }, c.shortHash),
                ),
              )),
              h('div', { class: 'proj-commit-actions' },
                canEdit ? h('button', { class: 'btn sm', type: 'button', onclick: () => restore(c) }, 'Restore this version') : null,
                canEdit ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => revert(c) }, 'Revert') : null,
              ),
              diffView(d.diff, { from: 'parent', to: c.shortHash }),
            ),
          );
        } catch (e) { toastErr(e); }
        return;
      }
      const commits = r.commits || [];
      const specials = specialCompareOptions({ commits, uncommitted: canEdit ? r.uncommitted : null, user: state.user });
      const searchRemote = commits.length >= 500
        ? async (query) => {
            const res = await q(`/commits?limit=500&q=${encodeURIComponent(query)}`);
            return res.commits || [];
          }
        : null;
      const compareBtn = h('button', {
        class: 'btn sm proj-compare-go',
        type: 'button',
        disabled: true,
      }, 'Compare');
      function syncCompareBtn() {
        compareBtn.disabled = !compareFrom || !compareTo || compareFrom === compareTo;
      }
      fromCombo = createCommitCombobox({
        placeholder: 'Compare from…',
        commits,
        specials,
        value: compareFrom,
        searchRemote,
        onChange: (val) => { compareFrom = val; syncCompareBtn(); },
      });
      toCombo = createCommitCombobox({
        placeholder: 'Compare to…',
        commits,
        specials,
        value: compareTo,
        searchRemote,
        onChange: (val) => { compareTo = val; syncCompareBtn(); },
      });
      syncCompareBtn();
      compareBtn.addEventListener('click', async () => {
        if (!compareFrom || !compareTo) { toast('Choose two versions', { icon: 'info' }); return; }
        if (compareFrom === compareTo) { toast('Choose two different versions', { icon: 'info' }); return; }
        try {
          const d = await q(`/compare?from=${encodeURIComponent(compareFrom)}&to=${encodeURIComponent(compareTo)}`);
          openCommit = { compare: d };
          paintHistory();
        } catch (e) { toastErr(e); }
      });
      const swapBtn = h('button', {
        class: 'icon-btn proj-compare-swap',
        type: 'button',
        'aria-label': 'Swap versions',
        title: 'Swap versions',
        html: icon('arrowLeftRight', { size: 16 }),
        onclick: () => {
          const a = compareFrom;
          compareFrom = compareTo;
          compareTo = a;
          fromCombo.setValue(compareFrom);
          toCombo.setValue(compareTo);
          syncCompareBtn();
        },
      });
      const compareBar = h('div', { class: 'proj-compare-bar' }, fromCombo.el, swapBtn, toCombo.el, compareBtn);
      const timeline = h('div');
      if (!(r.commits || []).length) {
        timeline.append(h('p', { class: 'tiny muted' }, 'No commits yet. Commit to keep a version you can restore or compare.'));
      }
      for (const g of groupByDay(r.commits || [])) {
        timeline.append(h('div', { class: 'proj-day' }, g.label));
        for (const c of g.items) {
          timeline.append(h('div', {
            class: 'proj-commit',
            onclick: () => { openCommit = c; paintHistory(); },
          },
            avatar(c.author.name, c.author.avatarUrl || c.author.avatar_url, 'sm'),
            h('div', null,
              h('div', { class: 'proj-commit-msg' }, c.message),
              c.description ? h('div', { class: 'proj-commit-desc' }, c.description) : null,
              h('div', { class: 'proj-commit-meta' },
                h('span', null, c.author.name),
                h('span', null, timeAgo(c.createdAt)),
                h('button', { class: 'proj-hash', type: 'button', onclick: (e) => { e.stopPropagation(); copy(c.hash, 'Copied hash'); } }, c.shortHash),
              ),
            ),
            h('span', { class: 'proj-stat' }, h('span', { class: 'add' }, `+${c.additions}`), ' ', h('span', { class: 'del' }, `−${c.deletions}`)),
          ));
        }
      }
      body.replaceChildren(...[head, compareBar, timeline].filter(Boolean));
    } catch (e) { toastErr(e); }
  }

  async function restore(c) {
    if (!(await confirmDlg(`Restore this project to ${c.shortHash}? This creates a new commit and does not rewrite history.`, { ok: 'Restore' }))) return;
    try {
      const r = await q(`/commits/${encodeURIComponent(c.hash)}/restore`, { method: 'POST', body: {} });
      toast(`Restored to ${c.shortHash}`, { icon: 'check', group: 'content' });
      if (edApi) {
        try { edApi.destroy(); } catch (_) {}
        edApi = null;
        await bootEditor();
      }
      openCommit = r.commit;
      await paintHistory();
    } catch (e) { toastErr(e); }
  }

  async function revert(c) {
    if (!(await confirmDlg(`Revert ${c.shortHash}? This creates a new commit that undoes that version.`, { ok: 'Revert' }))) return;
    try {
      const r = await q(`/commits/${encodeURIComponent(c.hash)}/revert`, { method: 'POST', body: {} });
      toast(`Reverted ${c.shortHash}`, { icon: 'check', group: 'content' });
      if (edApi) { try { edApi.destroy(); } catch (_) {} edApi = null; await bootEditor(); }
      openCommit = r.commit;
      await paintHistory();
    } catch (e) { toastErr(e); }
  }

  async function paintMedia() {
    const body = panelBody();
    body.replaceChildren(h('p', { class: 'tiny muted' }, 'Loading…'));
    try {
      const r = await q('/media');
      const grid = h('div', { class: 'proj-media-grid' });
      const add = canEdit ? h('button', { class: 'btn sm primary', type: 'button', html: icon('plus', { size: 14 }) + 'Upload', onclick: pickMedia }) : null;
      for (const m of r.media || []) {
        const isImg = /^image\//.test(m.mime);
        const el = h('div', { class: 'proj-media-item', title: m.filename, onclick: () => {
          if (canEdit && edApi && isImg) { edApi.insertImage(m.url, m.filename); toast('Image inserted', { icon: 'image', ms: 1200 }); }
          else window.open(m.url, '_blank', 'noopener');
        } }, isImg ? h('img', { src: m.url, alt: m.filename }) : h('span', null, m.filename));
        if (canEdit) {
          el.append(h('button', {
            class: 'icon-btn sm', type: 'button', style: { position: 'absolute', top: '2px', right: '2px' },
            'data-tip': 'Remove', onclick: async (e) => {
              e.stopPropagation();
              if (!(await confirmDlg('Remove this file from the library?', { ok: 'Remove', danger: true }))) return;
              try { await q(`/media/${m.id}`, { method: 'DELETE' }); paintMedia(); } catch (err) { toastErr(err); }
            }, html: icon('x', { size: 12 }),
          }));
        }
        grid.append(el);
      }
      body.replaceChildren(
        h('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '.6rem' } }, h('b', null, 'Media library'), add),
        (r.media || []).length ? grid : h('p', { class: 'tiny muted' }, 'Upload images and files to reuse in this document.'),
      );
    } catch (e) { toastErr(e); }
  }

  async function pickMedia() {
    const inp = h('input', { type: 'file', accept: 'image/*,.pdf,.doc,.docx', hidden: true });
    document.body.append(inp);
    inp.onchange = async () => {
      const file = inp.files && inp.files[0];
      inp.remove();
      if (!file) return;
      try {
        const up = await uploadFile(file, { purpose: 'content' });
        const rec = await q('/media', { method: 'POST', body: { fileId: up.id, url: up.url, filename: up.filename, mime: up.mime, size: up.size } });
        if (edApi && /^image\//.test(up.mime || '')) edApi.insertImage(rec.media.url, rec.media.filename);
        toast('Added to the library', { icon: 'image', group: 'content' });
        if (sideTab === 'media') paintMedia();
      } catch (e) { toastErr(e); }
    };
    inp.click();
  }


  function needLogin() {
    if (state.user) return false;
    location.href = loginUrl(location.pathname + location.search);
    return true;
  }
  async function openDraftMessage(userId, name) {
    if (needLogin()) return;
    if (state.user && Number(state.user.id) === Number(userId)) return toast('That’s you', { icon: 'info' });
    try {
      const r = await api('/api/messages/dm', { method: 'POST', body: { userId: Number(userId) } });
      const draft = `Hi${name ? ' ' + name : ''}, I’m writing about “${project.title}”.`;
      navigate(`/messages/${r.conversation.id}?draft=${encodeURIComponent(draft)}`);
    } catch (e) { toastErr(e); }
  }
  async function startMemberCall(userId, name, kind = 'audio') {
    if (needLogin()) return;
    if (state.user && Number(state.user.id) === Number(userId)) return toast('That’s you', { icon: 'info' });
    // v111: on a project you're part of, a 1:1 call happens in the project chat, so it can grow into a
    // group call (others join, or you add them) without anyone reconnecting.
    if (pchat && kind === 'audio') return pchat.callMember(userId, name);
    try {
      const r = await api('/api/messages/dm', { method: 'POST', body: { userId: Number(userId) } });
      const cm = await import('../messages/call.js');
      await cm.startCall(r.conversation.id, kind, name || 'Call');
    } catch (e) { toastErr(e); }
  }
  function defaultWhen() {
    const d = new Date(Date.now() + 3600000);
    d.setMinutes(0, 0, 0);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fileSelect() {
    const prefer = fileList.find((f) => f.kind === 'slides') || currentFile || fileList[0];
    return h('select', { class: 'proj-select', 'aria-label': 'File' },
      ...fileList.map((f) => h('option', { value: f.id, selected: prefer && Number(prefer.id) === Number(f.id) }, `${f.title} (${f.kind})`)),
    );
  }

  function scheduleSheet({ title, presentation = false }) {
    return new Promise((resolve) => {
      const when = h('input', { class: 'input', type: 'datetime-local', value: defaultWhen() });
      const vis = presentation ? h('label', { class: 'row gap-s', style: { alignItems: 'center' } },
        h('input', { type: 'checkbox', name: 'public' }),
        h('span', { class: 'small' }, 'Make this presentation public (discoverable as an event)'),
      ) : null;
      const fileEl = presentation && fileList.length ? fileSelect() : null;
      const s = sheet({ title, icon: presentation ? 'presentation' : 'calendar', onClose: () => resolve(null) });
      const submit = () => {
        const startsAt = when.value ? new Date(when.value).toISOString() : null;
        const visibility = vis && vis.querySelector('input').checked ? 'public' : 'unlisted';
        const fileId = fileEl ? Number(fileEl.value) : undefined;
        s.close();
        resolve({ startsAt, visibility, startNow: false, fileId });
      };
      s.body.append(
        fileEl ? h('label', { class: 'col', style: { gap: '.35rem' } }, h('span', { class: 'small muted' }, 'File'), fileEl) : null,
        h('label', { class: 'col', style: { gap: '.35rem' } }, h('span', { class: 'small muted' }, 'Starts'), when),
        vis,
        h('p', { class: 'tiny muted' }, presentation ? 'Attendees join as the audience. You can grant stage access once it starts. Presentations are unlisted unless you make them public.' : 'This opens a 1venue room for the project’s contributors.'),
        h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '1rem', gap: '.5rem' } },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
          h('button', { class: 'btn primary', type: 'button', onclick: submit }, 'Schedule'),
        ),
      );
    });
  }
  async function goLiveRoom(body) {
    const attempt = async (extra = {}) => {
      const r = await api('/api/create', { method: 'POST', body: { ...body, ...extra } });
      if (r.participantId) saveRoomSeat(r.code, { participantId: r.participantId, wsCredential: r.wsCredential, name: body.participantName });
      if (r.code) navigate(`/${r.code}`);
      return r;
    };
    try {
      return await attempt();
    } catch (e) {
      if (e.status === 409 && e.data && e.data.activeMeeting) {
        const out = await resolveMeetingConflict(e, { retry: (opts) => attempt({ leaveOther: true, ...(opts || {}) }) });
        if (out) return out;
        return null;
      }
      throw e;
    }
  }
  async function startProjectMeeting() {
    if (needLogin()) return;
    try {
      const planned = await q('/meetings', { method: 'POST', body: { startNow: true } });
      await goLiveRoom({
        name: planned.name || (project.title + ' meeting'),
        participantName: (state.user && (state.user.displayName || state.user.username)) || 'Host',
        projectId: project.id,
      });
    } catch (e) { toastErr(e); }
  }
  async function scheduleProjectMeeting() {
    if (needLogin()) return;
    const picked = await scheduleSheet({ title: 'Schedule meeting' });
    if (!picked) return;
    try {
      const r = await q('/meetings', { method: 'POST', body: { startsAt: picked.startsAt } });
      toast('Meeting scheduled', { icon: 'calendar' });
      if (r.url) copy(r.url.startsWith('http') ? r.url : location.origin + r.url, 'Meeting link copied');
    } catch (e) { toastErr(e); }
  }
  async function startPresentation() {
    if (needLogin()) return;
    const picked = await new Promise((resolve) => {
      const pub = h('input', { type: 'checkbox' });
      const fileEl = fileList.length ? fileSelect() : null;
      const s = sheet({ title: 'Start presentation', icon: 'presentation', onClose: () => resolve(null) });
      s.body.append(
        h('p', { class: 'small' }, 'Attendees join as the audience. You can grant stage access once it starts.'),
        fileEl ? h('label', { class: 'col', style: { gap: '.35rem' } }, h('span', { class: 'small muted' }, 'File'), fileEl) : null,
        h('label', { class: 'row gap-s', style: { alignItems: 'center' } }, pub, h('span', { class: 'small' }, 'Make it public (discoverable as an event). Default is unlisted.')),
        h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '1rem', gap: '.5rem' } },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
          h('button', { class: 'btn primary', type: 'button', onclick: () => { const v = pub.checked ? 'public' : 'unlisted'; s.close(); resolve({ visibility: v, startNow: true, fileId: fileEl ? Number(fileEl.value) : undefined }); } }, 'Start'),
        ),
      );
    });
    if (!picked) return;
    try {
      const ev = await q('/presentations', { method: 'POST', body: picked });
      await goLiveRoom({ name: ev.event.title, eventId: ev.event.id, stage: true, participantName: (state.user && (state.user.displayName || state.user.username)) || 'Host' });
    } catch (e) { toastErr(e); }
  }
  async function schedulePresentation() {
    if (needLogin()) return;
    const picked = await scheduleSheet({ title: 'Schedule presentation', presentation: true });
    if (!picked) return;
    try {
      const r = await q('/presentations', { method: 'POST', body: picked });
      toast(picked.visibility === 'public' ? 'Public presentation scheduled' : 'Unlisted presentation scheduled', { icon: 'calendar' });
      if (r.url) copy(r.url.startsWith('http') ? r.url : location.origin + r.url, 'Presentation link copied');
    } catch (e) { toastErr(e); }
  }

  async function paintShare() {

    const body = panelBody();
    const list = h('div');
    for (const m of members) {
      list.append(h('div', { class: 'proj-member' },
        avatar(m.name, m.avatarUrl || m.avatar_url, 'sm'),
        h('div', { class: 'grow' }, h('div', null, m.name), h('div', { class: 'tiny muted' }, '@' + m.username)),
        m.role === 'owner' ? h('span', { class: 'tiny muted' }, 'Owner') : (
          canManage ? h('select', { class: 'proj-select proj-select-role', onchange: async (e) => {
            try { await q(`/members/${m.userId}`, { method: 'PATCH', body: { role: e.target.value } }); toast('Role updated', { icon: 'check', ms: 1200 }); } catch (err) { toastErr(err); }
          } }, h('option', { value: 'editor', selected: m.role === 'editor' }, 'Editor'), h('option', { value: 'viewer', selected: m.role === 'viewer' }, 'Viewer'))
            : h('span', { class: 'tiny muted' }, m.role)
        ),
        state.user && Number(m.userId) !== Number(state.user.id) ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Message', 'aria-label': 'Message ' + m.name, onclick: () => openDraftMessage(m.userId, m.name), html: icon('messages', { size: 14 }) }) : null,
        (canEdit || pchat) && state.user && Number(m.userId) !== Number(state.user.id) ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Call', 'aria-label': 'Call ' + m.name, onclick: () => startMemberCall(m.userId, m.name, 'audio'), html: icon('phone', { size: 14 }) }) : null,
        canManage && m.role !== 'owner' ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Remove', onclick: async () => {
          if (!(await confirmDlg(`Remove ${m.name} from this project?`, { ok: 'Remove', danger: true }))) return;
          try { await q(`/members/${m.userId}`, { method: 'DELETE' }); members = members.filter((x) => x.userId !== m.userId); paintShare(); } catch (e) { toastErr(e); }
        }, html: icon('x', { size: 14 }) }) : null,
      ));
    }
    const owner = members.find((m) => m.role === 'owner') || members[0];
    const actions = [];
    if (owner && state.user && Number(owner.userId) !== Number(state.user.id)) {
      actions.push(h('button', { class: 'btn sm', type: 'button', html: icon('messages', { size: 14 }) + 'Message', onclick: () => openDraftMessage(owner.userId, owner.name) }));
    } else if (owner && !state.user) {
      actions.push(h('button', { class: 'btn sm', type: 'button', html: icon('messages', { size: 14 }) + 'Message', onclick: () => needLogin() }));
    }
    if (pchat) {
      actions.push(
        h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Group call', 'aria-label': 'Group call', onclick: () => pchat.groupCall(), html: icon('phone', { size: 16 }) }),
        h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Chat (C)', 'aria-label': 'Chat (C)', onclick: () => pchat.openPanel(), html: icon('messages', { size: 16 }) }),
      );
    }
    if (canEdit) {
      actions.push(
        h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Start meeting', 'aria-label': 'Start meeting', onclick: () => startProjectMeeting(), html: icon('video', { size: 16 }) }),
        h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Schedule meeting', 'aria-label': 'Schedule meeting', onclick: () => scheduleProjectMeeting(), html: icon('calendar', { size: 16 }) }),
        h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Start presentation', 'aria-label': 'Start presentation', onclick: () => startPresentation(), html: icon('presentation', { size: 16 }) }),
        h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Schedule presentation', 'aria-label': 'Schedule presentation', onclick: () => schedulePresentation(), html: icon('calendarScreen', { size: 16 }) }),
      );
    }
    const parts = [h('b', null, 'Contributors'), actions.length ? h('div', { class: 'proj-contrib-actions row wrap' }, ...actions) : null, list];

    if (canManage) {
      const linkBtn = h('button', { class: 'btn sm', type: 'button', html: icon('link', { size: 14 }) + 'Copy invite link', onclick: async () => {
        try {
          const r = await q('/invites', { method: 'POST', body: { role: 'editor' } });
          copy(r.url, 'Invite link copied');
        } catch (e) { toastErr(e); }
      } });
      const userInp = h('input', { class: 'input', placeholder: 'Name, username or email', autocomplete: 'off' });
      const suggestBox = h('div', { class: 'proj-suggest-list', hidden: true });
      let suggestTimer = 0;
      let picked = null;
      const hideSuggest = () => { suggestBox.hidden = true; suggestBox.replaceChildren(); };
      const sendInvite = async (payload) => {
        const r = await q('/invites', { method: 'POST', body: { role: 'editor', ...payload } });
        toast(r.reused ? 'Invite already pending' : 'Invite sent. They’ll need to accept it.', { icon: 'check' });
        userInp.value = '';
        picked = null;
        hideSuggest();
        paintShare();
      };
      const addBtn = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
        try {
          const v = userInp.value.trim();
          if (picked && picked.id) await sendInvite({ userId: picked.id });
          else if (v) await sendInvite(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? { email: v } : { username: v });
          else toast('Enter a name, username or email', { icon: 'info' });
        } catch (e) { toastErr(e); }
      } }, 'Invite');
      const paintSuggest = (users, qv) => {
        const items = [];
        for (const u of users || []) {
          items.push(h('button', { class: 'proj-suggest-item', type: 'button', onclick: () => {
            picked = u;
            userInp.value = u.name || u.username || '';
            hideSuggest();
          } },
            avatar(u.name || u.username, u.avatarUrl, 'xs'),
            h('span', { class: 'grow' }, u.name || u.username, u.username ? h('span', { class: 'tiny muted' }, ' @' + u.username) : null),
          ));
        }
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(qv) && !(users || []).length) {
          items.push(h('button', { class: 'proj-suggest-item', type: 'button', onclick: () => { picked = { email: qv }; hideSuggest(); addBtn.click(); } },
            h('span', null, 'Invite ' + qv + ' by email')));
        }
        if (!items.length) { hideSuggest(); return; }
        suggestBox.hidden = false;
        suggestBox.replaceChildren(...items);
      };
      userInp.addEventListener('input', () => {
        picked = null;
        const qv = userInp.value.trim();
        clearTimeout(suggestTimer);
        if (qv.length < 2) { hideSuggest(); return; }
        suggestTimer = setTimeout(async () => {
          try {
            const r = await api('/api/users/search?q=' + encodeURIComponent(qv));
            paintSuggest(r.users || [], qv);
          } catch { hideSuggest(); }
        }, 180);
      });
      userInp.addEventListener('blur', () => setTimeout(hideSuggest, 180));
      parts.push(h('div', { class: 'proj-invite-add' },
        h('div', { class: 'row gap-s' }, h('div', { class: 'proj-suggest grow' }, userInp, suggestBox), addBtn),
        linkBtn,
      ));
      try {
        const pending = await q('/invites?status=pending');
        if ((pending.invites || []).length) {
          parts.push(h('b', { style: { marginTop: '.4rem' } }, 'Pending invites'));
          for (const inv of pending.invites) {
            const token = inv.token;
            const canCopy = !!(token && (inv.email || !inv.invitedUserId || inv.invitee));
            parts.push(h('div', { class: 'proj-member' },
              h('div', { class: 'grow' }, h('div', null, inv.invitee || inv.email || 'Invite link'), h('div', { class: 'tiny muted' }, (inv.role || 'editor') + (inv.expiresAt ? ' · expires ' + timeAgo(inv.expiresAt) : ''))),
              h('span', { class: 'icon-btn sm', 'data-tip': 'Pending', 'aria-label': 'Pending invite', html: icon('clock', { size: 14 }) }),
              token ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Copy link', 'aria-label': 'Copy invite link', onclick: () => copy((inv.url && /^https?:/.test(inv.url) ? inv.url : (location.origin + '/p/invite/' + token)), 'Invite link copied'), html: icon('link', { size: 14 }) }) : null,
              h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Revoke', 'aria-label': 'Revoke invite', onclick: async () => {
                if (!(await confirmDlg('Revoke this invite? The link will stop working.', { ok: 'Revoke', danger: true }))) return;
                try { await q(`/invites/${inv.id}/revoke`, { method: 'POST' }); toast('Invite revoked', { icon: 'check', ms: 1200 }); paintShare(); } catch (e) { toastErr(e); }
              }, html: icon('x', { size: 14 }) }),
            ));
          }
        }
      } catch (_) {}
      try {
        const reqs = await q('/requests');
        if ((reqs.requests || []).length) {
          parts.push(h('b', { style: { marginTop: '.8rem' } }, 'Join requests'));
          for (const r of reqs.requests) {
            parts.push(h('div', { class: 'proj-member' },
              avatar(r.user.name, r.user.avatarUrl || r.user.avatar_url, 'sm'),
              h('div', { class: 'grow' }, h('div', null, r.user.name), r.message ? h('div', { class: 'tiny muted' }, r.message) : null),
              h('button', { class: 'btn xs primary', type: 'button', onclick: async () => { try { await q(`/requests/${r.id}`, { method: 'POST', body: { action: 'approve' } }); toast('Approved', { icon: 'check' }); members = (await q('/members')).members; paintShare(); } catch (e) { toastErr(e); } } }, 'Approve'),
              h('button', { class: 'btn xs ghost', type: 'button', onclick: async () => { try { await q(`/requests/${r.id}`, { method: 'POST', body: { action: 'reject' } }); paintShare(); } catch (e) { toastErr(e); } } }, 'Decline'),
            ));
          }
        }
      } catch (_) {}
    } else if (state.user && !data.canEdit && project.visibility === 'public' && !members.some((m) => state.user && m.userId === state.user.id)) {
      parts.push(h('button', { class: 'btn sm primary', type: 'button', onclick: async () => {
        try { await q('/join', { method: 'POST', body: {} }); toast('Request sent', { icon: 'check' }); } catch (e) { toastErr(e); }
      } }, 'Request to edit'));
    }
    if (canEdit && !canManage) {
      try {
        const pending = await q('/invites?status=pending');
        if ((pending.invites || []).length) {
          parts.push(h('b', { style: { marginTop: '.4rem' } }, 'Pending invites'));
          for (const inv of pending.invites) {
            const token = inv.token;
            parts.push(h('div', { class: 'proj-member' },
              h('div', { class: 'grow' }, h('div', null, inv.invitee || inv.email || 'Invite link'), h('div', { class: 'tiny muted' }, (inv.role || 'editor') + (inv.expiresAt ? ' · expires ' + timeAgo(inv.expiresAt) : ''))),
              h('span', { class: 'icon-btn sm', 'data-tip': 'Pending', 'aria-label': 'Pending invite', html: icon('clock', { size: 14 }) }),
              token ? h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Copy link', 'aria-label': 'Copy invite link', onclick: () => copy((inv.url && /^https?:/.test(inv.url) ? inv.url : (location.origin + '/p/invite/' + token)), 'Invite link copied'), html: icon('link', { size: 14 }) }) : null,
              h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'Revoke', 'aria-label': 'Revoke invite', onclick: async () => {
                if (!(await confirmDlg('Revoke this invite? The link will stop working.', { ok: 'Revoke', danger: true }))) return;
                try { await q(`/invites/${inv.id}/revoke`, { method: 'POST' }); toast('Invite revoked', { icon: 'check', ms: 1200 }); paintShare(); } catch (e) { toastErr(e); }
              }, html: icon('x', { size: 14 }) }),
            ));
          }
        }
      } catch (_) {}
    }
    body.replaceChildren(...parts);
  }

  /** v114: only open comments get the hairline underline; resolved and deleted ones show none. */
  function paintCommentMarks() {
    const esc2 = (v) => (window.CSS && CSS.escape ? CSS.escape(String(v)) : String(v).replace(/["\\]/g, ''));
    const ids = (comments || []).filter((c) => !c.resolved && c.markId).map((c) => esc2(c.markId));
    commentStyle.textContent = ids.length
      ? ids.map((id) => `.proj-page .ProseMirror .proj-comment-mark[data-comment-id="${id}"]`).join(',\n') + ' { text-decoration-line: underline; cursor: pointer; }'
      : '';
  }
  function jumpToComment(c) {
    if (!c || !c.markId) return;
    const sel = `.proj-comment-mark[data-comment-id="${window.CSS && CSS.escape ? CSS.escape(String(c.markId)) : c.markId}"]`;
    const el = pageEl.querySelector(sel);
    if (!el) { toast('The commented text is no longer in this file', { icon: 'info', ms: 1600 }); return; }
    if (isMobile()) closeMobileSheet();
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // Flash via a style rule, not a class on the mark: editor DOM must never be mutated directly.
    let flash = document.getElementById('proj-comment-flash');
    if (!flash) { flash = document.createElement('style'); flash.id = 'proj-comment-flash'; document.head.appendChild(flash); }
    flash.textContent = `.proj-page .ProseMirror ${sel} { background-color: color-mix(in srgb, var(--accent, #2563eb) 18%, transparent); }`;
    clearTimeout(jumpToComment.t);
    jumpToComment.t = setTimeout(() => { flash.textContent = ''; }, 1600);
  }
  async function refreshComments() {
    try { comments = (await q('/comments')).comments || []; } catch (_) { return; }
    paintCommentMarks();
    if (sideTab === 'comments') paintComments({ fetch: false });
  }
  async function paintComments({ fetch = true } = {}) {
    const body = panelBody();
    if (!body) return;
    if (fetch) {
      if (!body.querySelector('.pc-notes')) body.replaceChildren(h('p', { class: 'tiny muted' }, 'Loading…'));
      try { comments = (await q('/comments')).comments || []; } catch (e) { toastErr(e); }
      if (panelBody() !== body) return;
      paintCommentMarks();
    }
    const focus = commentFocus && commentFocus.length ? new Set(commentFocus.map(String)) : null;
    const shown = focus ? comments.filter((c) => focus.has(String(c.markId))) : comments;
    if (focus && !shown.length) { commentFocus = null; return paintComments({ fetch: false }); }
    const meId = state.user && Number(state.user.id);
    const act = (ic, tip, fn, cls = '') => h('button', { class: 'icon-btn xs pc-act ' + cls, type: 'button', 'data-tip': tip, 'aria-label': tip, html: icon(ic, { size: 14 }), onclick: (e) => { e.stopPropagation(); fn(); } });
    const resolve = async (c) => { try { await q(`/comments/${c.id}/resolve`, { method: 'POST', body: { resolved: !c.resolved } }); notifyCommentsChanged(); paintComments(); } catch (e) { toastErr(e); } };
    const remove = async (c) => {
      try {
        await api(`/api/projects/${project.id}/comments/${c.id}`, { method: 'DELETE' });
        comments = comments.filter((x) => Number(x.id) !== Number(c.id));
        if (!comments.some((x) => String(x.markId) === String(c.markId))) { try { edApi && edApi.removeComment && edApi.removeComment(c.markId); } catch (_) {} }
        paintCommentMarks();
        notifyCommentsChanged();
        paintComments();
      } catch (e) { toastErr(e); }
    };
    const render = (c) => h('div', { class: 'pc-note' + (c.resolved ? ' is-resolved' : ''), role: 'button', tabindex: '0', 'data-tip': 'Show in the document', onclick: () => jumpToComment(c), onkeydown: (e) => { if (e.key === 'Enter') jumpToComment(c); } },
      h('div', { class: 'pc-line1' },
        h('b', { class: 'pc-name' }, (c.author && (c.author.name || c.author.username)) || 'Someone'),
        h('span', { class: 'pc-time', title: c.createdAt ? new Date(c.createdAt).toLocaleString() : '' }, timeAgo(c.createdAt)),
        h('span', { class: 'pc-acts' },
          canEdit ? (c.resolved ? act('undo', 'Reopen', () => resolve(c)) : act('check', 'Resolve', () => resolve(c))) : null,
          (canManage || Number(c.author.id) === meId) ? act('trash', 'Delete', () => remove(c), 'pc-del') : null,
        ),
      ),
      c.quote ? h('div', { class: 'pc-quote', title: c.quote }, c.quote) : null,
      h('div', { class: 'pc-body' }, c.body),
    );
    const list = h('div', { class: 'pc-notes' });
    if (focus) {
      list.append(h('div', { class: 'pc-focus' },
        h('button', { class: 'icon-btn sm', type: 'button', 'data-tip': 'All comments', 'aria-label': 'All comments', html: icon('chevronLeft', { size: 16 }), onclick: () => { commentFocus = null; paintComments({ fetch: false }); } }),
        h('span', { class: 'tiny muted' }, `${shown.length} comment${shown.length === 1 ? '' : 's'} on this text`)));
    }
    const open = shown.filter((c) => !c.resolved);
    const done = shown.filter((c) => c.resolved);
    if (!comments.length) list.append(h('p', { class: 'tiny muted' }, 'Select text in the document and click Comment to leave a note.'));
    open.forEach((c) => list.append(render(c)));
    if (done.length) { list.append(h('div', { class: 'pc-section' }, 'Resolved')); done.forEach((c) => list.append(render(c))); }
    body.replaceChildren(list);
  }

  function paintTab(tab) {
    if (tab === 'history') paintHistory();
    else if (tab === 'media') paintMedia();
    else if (tab === 'comments') paintComments();
    else paintShare();
  }

  function paintSide() {
    if (mobileSheet) { paintTab(sideTab); return; }
    const tabs = [['history', 'History'], ['media', 'Media'], ['comments', 'Comments'], ['share', 'Contributors']];
    side.replaceChildren(
      h('div', { class: 'proj-side-head' }, h('b', { class: 'grow' }, tabs.find((t) => t[0] === sideTab)?.[1] || ''), h('button', { class: 'icon-btn sm', type: 'button', onclick: () => toggleSide(sideTab), html: icon('x', { size: 16 }) })),
      h('div', { class: 'proj-side-tabs' }, ...tabs.map(([id, l]) => h('button', { class: sideTab === id ? 'on' : '', type: 'button', onclick: () => { sideTab = id; paintSide(); } }, l))),
      h('div', { class: 'proj-side-body' }),
    );
    paintTab(sideTab);
  }

  function paintAll() {
    const vis = chrome.querySelector('.proj-vis');
    if (vis) paintVisBadge(vis);
    paintChrome();
    foot.querySelector('.words').textContent = words ? `${words} word${words === 1 ? '' : 's'} · ${chars} characters` : '';
  }

  function notifyCommentsChanged() {
    try { if (edApi && edApi.sendStateless) edApi.sendStateless(JSON.stringify({ type: 'comments', fileId: currentFile && currentFile.id })); } catch (_) {}
  }
  function onCollabStateless(payload) {
    let msg = payload && payload.payload != null ? payload.payload : payload;
    if (typeof msg === 'string') {
      try { msg = JSON.parse(msg); } catch (_) { return; }
    }
    if (msg && msg.type === 'comments') refreshComments();
  }

  async function addComment() {
    if (!edApi || !state.user) return;
    const { from, to } = edApi.editor.state.selection;
    if (from === to) { toast('Select the text you want to comment on', { icon: 'info' }); return; }
    const quote = edApi.editor.state.doc.textBetween(from, to, ' ').slice(0, 280);
    const body = await new Promise((resolve) => {
      let settled = false;
      const finish = (v) => { if (settled) return; settled = true; resolve(v); };
      const s = sheet({ title: 'Add a comment', icon: 'chat', onClose: () => finish(null) });
      const ta = h('textarea', { class: 'textarea', rows: 4, placeholder: 'Write a comment' });
      s.body.append(ta, h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '.6rem' } },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => { const v = ta.value.trim(); finish(v || null); s.close(); } }, 'Comment'),
      ));
      setTimeout(() => ta.focus(), 40);
    });
    if (!body) return;
    const markId = Math.random().toString(36).slice(2, 10);
    try {
      const r = await q('/comments', { method: 'POST', body: { markId, quote, body } });
      if (r && r.comment) {
        const id = Number(r.comment.id);
        if (!comments.some((c) => Number(c.id) === id)) comments = [r.comment, ...comments];
      }
      try { edApi.insertComment(markId); } catch (_) {}
      paintCommentMarks();
      notifyCommentsChanged();
      toast('Comment added', { icon: 'chat', ms: 1200 });
      if (sideTab === 'comments') paintComments();
      else toggleSide('comments');
    } catch (e) { toastErr(e); }
  }

  async function importSheetCsv() {
    const input = h('input', { type: 'file', accept: '.csv,text/csv,text/plain' });
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const text = await file.text();
      try {
        const parsed = edApi && edApi.importCsv && edApi.importCsv(text);
        if (parsed && parsed.truncated) toast('Imported up to 1,000 rows and 50 columns', { icon: 'alert' });
        else toast('CSV imported', { icon: 'check', ms: 1200 });
      } catch (e) { toastErr(e); }
    };
    input.click();
  }

  async function importSheetXlsx() {
    const input = h('input', { type: 'file', accept: '.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file || !currentFile) return;
      const buf = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (const b of buf) binary += String.fromCharCode(b);
      const base64 = btoa(binary);
      try {
        const r = await q(`/files/${currentFile.id}/import`, { method: 'POST', body: { format: 'xlsx', base64 } });
        snapshot = { html: '', text: (r.file && r.file.text) || '', json: (r.file && r.file.json) || '' };
        if (edApi && edApi.importWorkbook && r.file && r.file.json) edApi.importWorkbook(r.file.json);
        else if (edApi && edApi.importCsv) edApi.importCsv((r.file && r.file.text) || '');
        if (r.truncated) toast('Imported up to 1,000 rows and 50 columns', { icon: 'alert' });
        else toast('Excel file imported', { icon: 'check', ms: 1200 });
      } catch (e) { toastErr(e); }
    };
    input.click();
  }

  async function fetchCollabAuth() {
    const t = await q(`/collab-token${meeting ? `?meeting=${encodeURIComponent(meeting)}` : ''}`);
    if (embed) canEdit = false;
    else if (t.canEdit != null) canEdit = t.canEdit;
    if (embed && ((currentFile && currentFile.kind) || 'doc') === 'sheet') canEdit = false;
    return t;
  }

  async function bootEditor() {
    const ver = (document.querySelector('script[src*="/js/app.js"]')?.getAttribute('src') || '').split('v=')[1] || '';
    const edMod = await import(`/vendor/project-editor/index.js?v=${ver}`);
    const { createProjectEditor } = edMod;
    pageMod = edMod;
    const user = state.user || { displayName: 'Visitor' };
    const kind = (currentFile && currentFile.kind) || 'doc';
    // Page size, margins, layout and zoom are in place before the editor lays the text out.
    applyPageSetup();
    paintStatus();
    if (kind === 'sheet') {
      const { createProjectSheet } = await import(`/vendor/project-editor/index.js?v=${ver}`);
      const user = state.user || { displayName: 'Visitor' };
      let token = null, documentName = null, color = '#2563eb';
      let avatarUrl = user.avatarUrl || user.avatar_url || null;
      try {
        const t = await fetchCollabAuth();
        token = async () => (await fetchCollabAuth()).token;
        documentName = t.document; color = t.color;
        if (t.avatarUrl || t.avatar_url) avatarUrl = t.avatarUrl || t.avatar_url;
      } catch (_) {}
      let allowSave = false;
      edApi = await createProjectSheet(pageEl, {
        token, documentName, canEdit, follow: !!embed,
        overlayHost,
        user: { name: user.displayName || user.display_name || user.username || 'You', color, avatarUrl, id: user.id || user.userId || null },
        json: snapshot.json || '',
        onStateless: onCollabStateless,
        onStatus: (st) => { if (st === 'connected') saveState = 'Live'; else if (st === 'connecting') saveState = 'Connecting…'; paintChrome(); },
        onAwareness: (people) => {
          const list = uniquePeople(people);
          presence.replaceChildren(...list.slice(0, 8).map((p) => avatar(p.name, p.avatarUrl || p.avatar || p.avatar_url || null, 'sm')));
          presence.title = list.map((p) => p.name).join(', ');
        },
        onUpdate: ({ text, json, words: w, chars: c, dirty }) => {
          words = w; chars = c;
          if (canEdit && allowSave && dirty !== false) pushSnapshot('', text, json, { local: true });
          scheduleSheetPages();
          foot.querySelector('.words').textContent = `${w} cell${w === 1 ? '' : 's with values'} · ${c} characters`;
        },
      });
      allowSave = true;
      scheduleSheetPages();
      const nextRibbon = buildSheetRibbon(() => edApi, { canEdit, onTemplate: (tpl, mode) => applyTemplateToEditor('sheet', tpl, mode, edApi), onPageSetup: openPageSetupMenu, onObject: openObjectMenu });
      if (edApi && edApi.attachFormulaBar && nextRibbon.fx) edApi.attachFormulaBar(nextRibbon.fx);
      nextRibbon.sync && nextRibbon.sync();
      pageEl.addEventListener('mouseup', () => nextRibbon.sync && nextRibbon.sync());
      pageEl.addEventListener('keyup', () => nextRibbon.sync && nextRibbon.sync());

      ribbon.replaceWith(nextRibbon);
      ribbon = nextRibbon;
      paintSlideBar();
      return;
    }
    let token = null, documentName = null, color = '#2563eb';
    let avatarUrl = user.avatarUrl || user.avatar_url || null;
    try {
      const t = await fetchCollabAuth();
      token = async () => (await fetchCollabAuth()).token;
      documentName = t.document; color = t.color;
      if (t.avatarUrl || t.avatar_url) avatarUrl = t.avatarUrl || t.avatar_url;
    } catch (_) {}
    let allowSave = false;

    const sheetEmbedApi = {
      list: () => (fileList || []).filter((f) => f.kind === 'sheet'),
      open: async (attrs) => { if (attrs && attrs.fileId) await openFile(attrs.fileId); },
      snapshot: async (fileId) => {
        const r = await api(`/api/projects/${project.id}/files/${fileId}${meeting ? `?meeting=${encodeURIComponent(meeting)}` : ''}`);
        const file = r.file || r;
        if (!file || file.deletedAt || file.deleted_at) { const err = new Error('Source deleted'); err.status = 404; throw err; }
        return file;
      },
      subscribe: async (fileId, onData) => {
        try {
          const tkn = await api(`/api/projects/${project.id}/collab-token?file=${encodeURIComponent(fileId)}${meeting ? `&meeting=${encodeURIComponent(meeting)}` : ''}`);
          const ver = (document.querySelector('script[src*="/js/app.js"]')?.getAttribute('src') || '').split('v=')[1] || '';
          const { subscribeWorkbook, asWorkbook } = await import(`/vendor/project-editor/index.js?v=${ver}`);
          const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/collab`;
          const tokenFn = async () => (await api(`/api/projects/${project.id}/collab-token?file=${encodeURIComponent(fileId)}${meeting ? `&meeting=${encodeURIComponent(meeting)}` : ''}`)).token;
          return subscribeWorkbook({
            url,
            token: tokenFn,
            documentName: tkn.document,
            onData: (book) => onData(book, { fileTitle: tkn.name }),
            onError: async (err) => {
              try {
                const file = await sheetEmbedApi.snapshot(fileId);
                onData(asWorkbook(file.json || {}), { fileTitle: file.title });
              } catch (e) {
                onData(null, { status: (e && e.status) || (err && err.status) || 404 });
              }
            },
          });
        } catch (e) {
          onData(null, { status: e && e.status });
          return () => {};
        }
      },
    };
    edApi = await createProjectEditor(pageEl, {
      token, documentName, canEdit,
      kind,
      follow: !!embed,
      embed: sheetEmbedApi,
      user: { name: user.displayName || user.display_name || user.username || 'You', color, avatarUrl, id: user.id || user.userId || null },
      onStateless: onCollabStateless,
      html: snapshot.html,
      placeholder: kind === 'slides' ? 'Add a title…' : 'Start writing, or paste from Word or Google Docs…',
      onStatus: (st) => { if (st === 'connected') saveState = 'Live'; else if (st === 'connecting') saveState = 'Connecting…'; paintChrome(); },
      onAwareness: (people) => {
        const list = uniquePeople(people);
        presence.replaceChildren(...list.slice(0, 8).map((p) => avatar(p.name, p.avatarUrl || p.avatar || p.avatar_url || null, 'sm')));
        presence.title = list.map((p) => p.name).join(', ');
      },
      onUpdate: ({ html, text, words: w, chars: c, local }) => {
        words = w; chars = c;
        if (canEdit && allowSave && local !== false) pushSnapshot(html, text, snapshot.json, { local: true });
        foot.querySelector('.words').textContent = `${w} word${w === 1 ? '' : 's'} · ${c} characters`;
      },
    });
    allowSave = true;
    const nextRibbon = buildRibbon(() => edApi && edApi.editor, {
      canEdit,
      onImage: pickMedia,
      onTable: () => edApi?.editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      onComment: addComment,
      onBreak: () => edApi?.editor.chain().focus().setPageBreak().run(),
      onSheetEmbed: openInsertSheetEmbed,
      onPageSetup: openPageSetupMenu,
      onObject: openObjectMenu,
      kind,
      onTemplate: (tpl, mode) => applyTemplateToEditor(kind, tpl, mode, edApi),
      slide: kind === 'slides' ? {
        onAdd: () => edApi && edApi.insertSlide && edApi.insertSlide('title-body'),
        onPresent: () => setPresenting(!presenting),
        theme: (currentFile && currentFile.theme) || 'light',
        onTheme: async (v) => {
          try {
            await q(`/files/${currentFile.id}`, { method: 'PATCH', body: { theme: v } });
            currentFile.theme = v;
            app.dataset.slideTheme = v;
          } catch (e) { toastErr(e); }
        },
        onLayout: (v) => edApi && edApi.setSlideLayout && edApi.setSlideLayout(v),
      } : null,
    });
    ribbon.replaceWith(nextRibbon);
    ribbon = nextRibbon;
    edApi.editor.on('selectionUpdate', () => ribbon.sync && ribbon.sync());
    edApi.editor.on('transaction', () => ribbon.sync && ribbon.sync());
    paintSlideBar();
    if (kind === 'slides' && (presenting || embed)) {
      setPresenting(true);
      applyPresent(presentIndex);
    }
  }

  // Join request banner for public visitors
  const banners = [];
  if (data.meetingShare) {
    banners.push(h('div', { class: 'proj-banner' },
      h('span', { class: 'grow' }, `Shared in a meeting · ${data.meetingShare.mode === 'editable' ? 'Editable' : 'Read only'}`),
    ));
  }

  app.replaceChildren(...banners, filesRail, col, side);
  paintFiles();
  paintSlideBar();
  if (params.tab) toggleSide(params.tab);
  paintChrome();
  try { await bootEditor(); } catch (e) {
    console.error(e);
  }
  const visibleText = () => String((edApi && edApi.editor && edApi.editor.getText()) || pageEl.innerText || '').replace(/\s+/g, '');
  const isLive = !!(edApi && edApi.provider);
  const isSheet = !!(edApi && edApi.kind === 'sheet') || (currentFile && currentFile.kind === 'sheet');
  // Never setContent into a collaborative document — Yjs already has the truth
  // after sync. Viewers can still fall back to the saved snapshot.
  if (!isSheet && !isLive && snapshot.html && !visibleText()) {
    try { if (edApi) edApi.setContent(snapshot.html); } catch (_) {}
  }
  if (!isSheet && !isLive && snapshot.html && !visibleText()) {
    try { if (edApi) edApi.destroy(); } catch (_) {}
    edApi = null;
    pageEl.replaceChildren();
    const doc = document.createElement('div');
    doc.className = 'proj-doc ProseMirror';
    doc.innerHTML = snapshot.html;
    pageEl.append(doc);
  }
  if (!pageEl.childNodes.length) {
    pageEl.append(h('p', { class: 'muted' }, 'The editor could not start. You can still export the last saved version.'));
  }

  paintCommentMarks();
  // v114: clicking commented text opens the comments panel with just that text's comments.
  const onMarkClick = (e) => {
    const t = e.target && e.target.closest ? e.target.closest('.proj-comment-mark[data-comment-id]') : null;
    if (!t || !pageEl.contains(t)) return;
    const ids = [];
    for (let n = t; n && n !== pageEl; n = n.parentElement) if (n.dataset && n.dataset.commentId) ids.push(n.dataset.commentId);
    const live = ids.filter((id) => comments.some((c) => String(c.markId) === String(id) && !c.resolved));
    if (!live.length) return;
    commentFocus = live;
    if (sideTab === 'comments' && (mobileSheet || !side.hidden)) paintComments({ fetch: false });
    else openSide('comments');
  };
  pageEl.addEventListener('click', onMarkClick);

  // v114: live file and comment updates for everyone on the project (user socket), no refresh needed.
  let liveT = null;
  const liveKinds = new Set();
  const onProjectEvent = (ev) => {
    const m = ev && ev.detail;
    if (!m || Number(m.projectId) !== Number(project.id)) return;
    liveKinds.add(m.kind + ':' + (m.fileId == null ? '' : m.fileId));
    clearTimeout(liveT);
    liveT = setTimeout(applyLive, 150);
  };
  async function applyLive() {
    const kinds = [...liveKinds]; liveKinds.clear();
    const has = (k) => kinds.some((x) => x.startsWith(k));
    if (has('file-') || has('files-')) {
      try {
        const r = await q('/files');
        fileList = r.files || fileList;
        const still = currentFile && fileList.some((f) => Number(f.id) === Number(currentFile.id));
        if (currentFile && !still && fileList[0]) {
          toast('That file was removed or made private', { icon: 'info', ms: 1800 });
          await openFile(fileList[0].id);
        } else {
          if (currentFile) {
            const f = fileList.find((x) => Number(x.id) === Number(currentFile.id));
            const before = JSON.stringify(currentFile.pageSetup || null);
            if (f) currentFile = { ...currentFile, ...f };
            // Someone changed the page size or margins: re-lay the pages out here too.
            if (f && JSON.stringify(currentFile.pageSetup || null) !== before) applyPageSetup();
          }
          paintFiles();
        }
      } catch (_) {}
    }
    if (has('comment-')) {
      const mine = kinds.filter((x) => x.startsWith('comment-')).some((x) => { const fid = x.split(':')[1]; return !fid || !currentFile || Number(fid) === Number(currentFile.id); });
      if (mine) refreshComments();
    }
    if (has('committed') && sideTab === 'history') paintHistory();
  }
  liveBus.addEventListener('project-event', onProjectEvent);

  return {
    unmount() {
      try { liveBus.removeEventListener('project-event', onProjectEvent); } catch (_) {}
      clearTimeout(liveT);
      try { commentStyle.remove(); } catch (_) {}
      document.removeEventListener('keydown', onSaveKey);
      window.removeEventListener('resize', onPageResize);
      clearTimeout(sheetT);
      try { if (pchat) pchat.destroy(); } catch (_) {}
      try { destroyCompareCombos(); } catch (_) {}
      try { closeMobileSheet(); } catch (_) {}
      try { if (edApi) edApi.destroy(); } catch (_) {}
      edApi = null;
      view.className = 'main';
      document.body.classList.remove('embed-project');
      document.body.classList.remove('proj-focus');
      document.body.classList.remove('proj-presenting');
      document.body.classList.remove('proj-open');
      try { if (presentStage && presentStage.remove) presentStage.remove(); } catch (_) {}
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('keydown', onFsKey);
      document.removeEventListener('keydown', onPresentKey);
      window.removeEventListener('message', onPresentMessage);
      try { if (document.fullscreenElement) document.exitFullscreen(); } catch (_) {}
    },
    holds(path) {
      return path === `/p/${project.slug}` || path.startsWith(`/p/${project.slug}/f/`);
    },
    async update(next) {
      const id = Number(next && next.fileId) || 0;
      if (id && (!currentFile || id !== Number(currentFile.id))) await openFile(id, { fromRoute: true });
    },
  };
}

export { diffView, groupByDay, dayLabel, commitDialog };
