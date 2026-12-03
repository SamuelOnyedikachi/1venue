// One interactive object box (shape / text box), shared by the doc+slide node view and the sheet layer.
// The box only renders the model; changes leave through onCommit(patch) so the owner writes them to Yjs.
import shapesCore from '../../src/features/projects/shapes.js';

const { normalizeShape, svgInner, boxStyle, isLine, KINDS } = shapesCore;
const SVGNS = 'http://www.w3.org/2000/svg';
const SWATCHES = ['#111827', '#475569', '#94a3b8', '#e2e8f0', '#ffffff', '#dc2626', '#f97316', '#f59e0b', '#16a34a', '#0d9488', '#0284c7', '#2563eb', '#4f46e5', '#7c3aed', '#db2777', '#e0e7ff', '#dcfce7', '#fef3c7', '#fee2e2', '#cffafe'];
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

const ic = (d, extra = '') => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
export const SHAPE_ICONS = {
  text: ic('<path d="M5 6V4h14v2M12 4v16M9 20h6"/>'),
  rect: ic('<rect x="4" y="6" width="16" height="12" rx="1"/>'),
  round: ic('<rect x="4" y="6" width="16" height="12" rx="4"/>'),
  ellipse: ic('<ellipse cx="12" cy="12" rx="8" ry="6"/>'),
  triangle: ic('<path d="M12 5l8 14H4z"/>'),
  diamond: ic('<path d="M12 3l8 9-8 9-8-9z"/>'),
  hexagon: ic('<path d="M8 4h8l4 8-4 8H8l-4-8z"/>'),
  star: ic('<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z"/>'),
  callout: ic('<path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3v-3H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/>'),
  rarrow: ic('<path d="M3 9h10V5l8 7-8 7v-4H3z"/>'),
  line: ic('<path d="M4 20L20 4"/>'),
  arrow: ic('<path d="M4 20L19 5M11 5h8v8"/>'),
  object: ic('<rect x="3" y="11" width="9" height="9" rx="1.5"/><circle cx="16.5" cy="7.5" r="4.5"/>'),
};
const TB = {
  fill: ic('<path d="M5 11l7-7 7 7-7 7z"/><path d="M19 15s2 2.3 2 3.5a2 2 0 0 1-4 0c0-1.2 2-3.5 2-3.5z"/>'),
  stroke: ic('<rect x="4" y="4" width="16" height="16" rx="3" stroke-dasharray="3 2"/>'),
  color: ic('<path d="M7 18l5-13 5 13M9 13h6"/>'),
  minus: ic('<path d="M7 12h10"/>'),
  plus: ic('<path d="M12 7v10M7 12h10"/>'),
  bold: ic('<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>'),
  left: ic('<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>'),
  center: ic('<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>'),
  right: ic('<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>'),
  edit: ic('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  front: ic('<rect x="8" y="8" width="12" height="12" rx="2" fill="currentColor" fill-opacity=".25"/><path d="M4 16V5a1 1 0 0 1 1-1h11"/>'),
  back: ic('<rect x="4" y="4" width="12" height="12" rx="2"/><path d="M20 8v11a1 1 0 0 1-1 1H8"/>'),
  flip: ic('<path d="M7 4v16M17 4v16M7 12h10"/>'),
  trash: ic('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
};

let bar = null; let barOwner = null; let pop = null;
function ensureBar() {
  if (bar) return bar;
  bar = document.createElement('div');
  bar.className = 'proj-shape-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Object');
  bar.addEventListener('pointerdown', (e) => { e.stopPropagation(); if (!e.target.closest('input')) e.preventDefault(); });
  bar.addEventListener('mousedown', (e) => e.stopPropagation());
  const reposition = () => { if (barOwner) placeBar(); };
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
  return bar;
}
function closePop() { if (pop) { pop.remove(); pop = null; } }
function placeBar() {
  if (!bar || !barOwner) return;
  const r = barOwner.el.getBoundingClientRect();
  if (!barOwner.el.isConnected || (r.width === 0 && r.height === 0)) { hideBar(); return; }
  const bw = bar.offsetWidth || 300; const bh = bar.offsetHeight || 36;
  let top = r.top - bh - 10;
  if (top < 8) top = r.bottom + 10;
  const left = Math.max(8, Math.min(window.innerWidth - bw - 8, r.left + r.width / 2 - bw / 2));
  bar.style.top = Math.round(top) + 'px';
  bar.style.left = Math.round(left) + 'px';
  if (pop) { pop.style.top = Math.round(top + bh + 6 > window.innerHeight - 160 ? top - 6 - pop.offsetHeight : top + bh + 6) + 'px'; pop.style.left = Math.round(Math.min(window.innerWidth - (pop.offsetWidth || 220) - 8, left)) + 'px'; }
}
function hideBar(owner) {
  if (owner && owner !== barOwner) return;
  closePop();
  if (bar) bar.remove();
  barOwner = null;
}

function btn(html, tip, fn, on) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'proj-shape-tb' + (on ? ' on' : '');
  b.innerHTML = html; b.setAttribute('data-tip', tip); b.setAttribute('aria-label', tip);
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(e.currentTarget); });
  return b;
}
function swatchPop(anchor, { current, allowNone, widths, width, onPick, onWidth }) {
  closePop();
  pop = document.createElement('div');
  pop.className = 'proj-shape-pop';
  pop.addEventListener('pointerdown', (e) => { e.stopPropagation(); if (!e.target.closest('input')) e.preventDefault(); });
  const grid = document.createElement('div'); grid.className = 'proj-shape-swatches';
  if (allowNone) {
    const n = document.createElement('button'); n.type = 'button'; n.className = 'proj-shape-sw none' + (current === 'none' ? ' on' : ''); n.setAttribute('aria-label', 'None'); n.setAttribute('data-tip', 'None');
    n.onclick = () => { onPick('none'); closePop(); }; grid.append(n);
  }
  for (const c of SWATCHES) {
    const s = document.createElement('button'); s.type = 'button'; s.className = 'proj-shape-sw' + (String(current).toLowerCase() === c ? ' on' : ''); s.style.background = c; s.setAttribute('aria-label', c);
    s.onclick = () => { onPick(c); closePop(); }; grid.append(s);
  }
  const custom = document.createElement('input'); custom.type = 'color'; custom.className = 'proj-shape-custom'; custom.setAttribute('aria-label', 'Custom colour');
  custom.value = /^#[0-9a-f]{6}$/i.test(current) ? current : '#4f46e5';
  custom.oninput = () => onPick(custom.value);
  grid.append(custom);
  pop.append(grid);
  if (widths) {
    const row = document.createElement('div'); row.className = 'proj-shape-widths';
    for (const wv of widths) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'proj-shape-w' + (Number(width) === wv ? ' on' : '');
      b.innerHTML = `<span style="height:${Math.max(1, wv)}px"></span>`; b.setAttribute('aria-label', wv + ' px'); b.setAttribute('data-tip', wv + ' px');
      b.onclick = () => { onWidth(wv); closePop(); }; row.append(b);
    }
    pop.append(row);
  }
  document.body.append(pop);
  placeBar();
}

/**
 * opts: { model, space: 'slide'|'page'|'sheet', editable(): bool, scale(): screen px per model px,
 *         onSelect(), onCommit(patch), onDelete(), position?(model) -> {x,y} override for sheets }
 */
export function createShapeBox(opts) {
  let m = normalizeShape(opts.model);
  let selected = false; let editing = false;
  const el = document.createElement('div');
  el.className = 'proj-shape';
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'proj-shape-svg');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const txt = document.createElement('div');
  txt.className = 'proj-shape-text';
  const ui = document.createElement('div');
  ui.className = 'proj-shape-ui';
  ui.setAttribute('contenteditable', 'false');
  for (const d of HANDLES) { const hd = document.createElement('span'); hd.className = 'proj-shape-h h-' + d; hd.dataset.dir = d; ui.append(hd); }
  el.append(svg, txt);

  const paint = () => {
    el.dataset.kind = m.kind;
    el.dataset.valign = m.valign;
    el.setAttribute('style', boxStyle(m, opts.space === 'slide' ? 'slide' : 'page'));
    if (opts.position) { const p = opts.position(m); if (p) { el.style.left = p.x + 'px'; el.style.top = p.y + 'px'; } }
    svg.setAttribute('viewBox', `0 0 ${Math.max(1, m.w)} ${Math.max(1, m.h || 1)}`);
    svg.innerHTML = svgInner(m);
    txt.style.textAlign = m.align;
    txt.style.fontWeight = m.bold ? '700' : '';
    txt.style.fontStyle = m.italic ? 'italic' : '';
    if (!editing) txt.textContent = m.text || '';
    txt.hidden = isLine(m.kind);
    el.classList.toggle('is-empty-text', m.kind === 'text' && !m.text);
    if (barOwner === api) { paintBar(); placeBar(); }
  };

  const commit = (patch) => { m = normalizeShape({ ...m, ...patch }); paint(); opts.onCommit && opts.onCommit(patch, m); };

  function paintBar() {
    const b = ensureBar();
    b.replaceChildren();
    const line = isLine(m.kind);
    const sep = () => { const s = document.createElement('span'); s.className = 'proj-shape-sep'; return s; };
    if (!line) b.append(btn(TB.fill + `<i class="proj-shape-dot" style="background:${m.fill === 'none' ? 'transparent' : m.fill}"></i>`, 'Fill', (a) => swatchPop(a, { current: m.fill, allowNone: true, onPick: (c) => commit({ fill: c }) })));
    b.append(btn(TB.stroke + `<i class="proj-shape-dot" style="background:${m.stroke === 'none' ? 'transparent' : m.stroke}"></i>`, line ? 'Line colour and weight' : 'Outline', (a) => swatchPop(a, {
      current: m.stroke, allowNone: !line, widths: line ? [1, 2, 3, 5, 8] : [0, 1, 1.5, 2, 4], width: m.sw,
      onPick: (c) => commit(c !== 'none' && !m.sw ? { stroke: c, sw: 1.5 } : { stroke: c }), onWidth: (wv) => commit(wv === 0 ? { sw: 0, stroke: 'none' } : { sw: wv, stroke: m.stroke === 'none' ? '#334155' : m.stroke }),
    })));
    if (!line) {
      b.append(sep());
      b.append(btn(TB.color + `<i class="proj-shape-dot" style="background:${m.color || 'currentColor'}"></i>`, 'Text colour', (a) => swatchPop(a, { current: m.color, onPick: (c) => commit({ color: c }) })));
      b.append(btn(TB.minus, 'Smaller text', () => commit({ fs: Math.max(6, Math.round(m.fs - (m.fs > 24 ? 4 : 2))) })));
      const size = document.createElement('span'); size.className = 'proj-shape-size'; size.textContent = Math.round(m.fs); b.append(size);
      b.append(btn(TB.plus, 'Larger text', () => commit({ fs: Math.min(200, Math.round(m.fs + (m.fs >= 24 ? 4 : 2))) })));
      b.append(btn(TB.bold, 'Bold', () => commit({ bold: !m.bold }), m.bold));
      const next = { left: 'center', center: 'right', right: 'left' }[m.align];
      b.append(btn(TB[m.align], 'Align: ' + m.align, () => commit({ align: next })));
      b.append(btn(TB.edit, 'Edit text', () => startEdit()));
    } else {
      b.append(btn(TB.flip, 'Flip direction', () => commit({ flip: !m.flip })));
    }
    b.append(sep());
    b.append(btn(TB.front, 'Bring forward', () => commit({ z: Math.min(50, (m.z || 0) + 1) })));
    b.append(btn(TB.back, 'Send backward', () => commit({ z: Math.max(-50, (m.z || 0) - 1) })));
    b.append(btn(TB.trash, 'Delete', () => { hideBar(api); opts.onDelete && opts.onDelete(); }));
  }

  function select(on) {
    selected = !!on;
    el.classList.toggle('is-selected', selected);
    if (selected && opts.editable()) {
      if (!ui.isConnected) el.append(ui);
      barOwner = api; paintBar(); document.body.append(ensureBar()); placeBar();
    } else {
      if (ui.isConnected) ui.remove();
      hideBar(api);
      if (editing) endEdit(true);
    }
  }

  function startEdit() {
    if (!opts.editable() || isLine(m.kind) || editing) return;
    editing = true;
    el.classList.add('is-editing');
    try { txt.contentEditable = 'plaintext-only'; } catch (_) { txt.contentEditable = 'true'; }
    if (txt.contentEditable !== 'plaintext-only') txt.contentEditable = 'true';
    txt.focus();
    const range = document.createRange(); range.selectNodeContents(txt);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
  }
  function endEdit(save) {
    if (!editing) return;
    editing = false;
    el.classList.remove('is-editing');
    const value = txt.innerText.replace(/\n$/, '');
    txt.contentEditable = 'false';
    txt.removeAttribute('contenteditable');
    if (save && value !== m.text) commit({ text: value });
    else paint();
    opts.onEditEnd && opts.onEditEnd();
  }
  txt.addEventListener('keydown', (e) => {
    if (!editing) return;
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); endEdit(true); }
  });
  txt.addEventListener('blur', () => endEdit(true));
  ['keyup', 'keypress', 'input', 'paste', 'beforeinput'].forEach((t) => txt.addEventListener(t, (e) => { if (editing) e.stopPropagation(); }));

  // Move / resize.
  let drag = null;
  el.addEventListener('pointerdown', (e) => {
    if (editing && txt.contains(e.target)) return;
    if (!opts.editable()) return;
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    opts.onSelect && opts.onSelect();
    const hd = e.target.closest && e.target.closest('.proj-shape-h');
    drag = { dir: hd ? hd.dataset.dir : 'move', sx: e.clientX, sy: e.clientY, o: { ...m }, moved: false, keep: e.shiftKey };
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const s = Math.max(0.05, opts.scale ? opts.scale() : 1);
    const dx = (e.clientX - drag.sx) / s, dy = (e.clientY - drag.sy) / s;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 3) return;
    drag.moved = true;
    const o = drag.o; const minW = isLine(o.kind) ? 4 : 12, minH = isLine(o.kind) ? 0 : 12;
    let { x, y, w, h } = o;
    if (drag.dir === 'move') { x = o.x + dx; y = o.y + dy; }
    else {
      if (drag.dir.includes('e')) w = Math.max(minW, o.w + dx);
      if (drag.dir.includes('s')) h = Math.max(minH, o.h + dy);
      if (drag.dir.includes('w')) { w = Math.max(minW, o.w - dx); x = o.x + (o.w - w); }
      if (drag.dir.includes('n')) { h = Math.max(minH, o.h - dy); y = o.y + (o.h - h); }
      if ((drag.keep || e.shiftKey) && drag.dir.length === 2 && o.h > 0) {
        const r = o.w / o.h; if (w / r > h) h = w / r; else w = h * r;
        if (drag.dir.includes('w')) x = o.x + (o.w - w);
        if (drag.dir.includes('n')) y = o.y + (o.h - h);
      }
    }
    m = normalizeShape({ ...m, x, y, w, h });
    paint();
    if (opts.onPreview) opts.onPreview(m);
  });
  const up = () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.moved) commit({ x: m.x, y: m.y, w: m.w, h: m.h });
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('dblclick', (e) => { if (!opts.editable()) return; e.preventDefault(); e.stopPropagation(); startEdit(); });

  const api = {
    el,
    get model() { return m; },
    get editing() { return editing; },
    update(next) { if (drag) return; m = normalizeShape(next); paint(); },
    select,
    startEdit,
    repaint: paint,
    destroy() { hideBar(api); el.remove(); },
  };
  paint();
  return api;
}

export const SHAPE_KINDS = KINDS;
export { hideBar as hideShapeBar };
