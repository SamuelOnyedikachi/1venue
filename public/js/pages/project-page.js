// Page setup (size, orientation, margins), the Word/Excel-style status footer (views + zoom),
// and the sheet's Page Layout / Page Break Preview overlays.
import { h, menu } from '../ui.js';

const svg = (inner, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
export const PAGE_ICONS = {
  pageSetup: svg('<rect x="3.5" y="1.5" width="11" height="15" rx="1.2"/><rect x="6" y="4.2" width="6" height="9.6" stroke-dasharray="1.3 1.3"/>', 16),
  normal: svg('<rect x="2" y="2.5" width="14" height="13" rx="1"/><path d="M2 7h14M2 11h14M6.7 2.5v13M11.3 2.5v13"/>', 16),
  pageLayout: svg('<rect x="1.5" y="3" width="6.5" height="12" rx=".8"/><rect x="10" y="3" width="6.5" height="12" rx=".8"/>', 16),
  breaks: svg('<rect x="2" y="2" width="14" height="14" rx="1"/><path d="M2 9h14M9 2v14" stroke-dasharray="2 1.6"/>', 16),
  print: svg('<rect x="4" y="1.5" width="10" height="12.5" rx="1"/><path d="M6.5 5h5M6.5 7.5h5M6.5 10h3.5M2.5 16.5h13"/>', 16),
  web: svg('<rect x="1.5" y="2.5" width="15" height="13" rx="1.2"/><path d="M1.5 5.5h15M5 9h8M5 11.5h6"/>', 16),
  fullscreen: svg('<path d="M2.5 6.5v-4h4M11.5 2.5h4v4M15.5 11.5v4h-4M6.5 15.5h-4v-4"/>', 16),
  minus: svg('<path d="M4.5 9h9"/>', 14),
  plus: svg('<path d="M4.5 9h9M9 4.5v9"/>', 14),
  chevron: svg('<path d="M5 7l4 4 4-4"/>', 12),
};

/** A tiny paper drawing: the sheet's proportions, optionally with its margins dashed inside. */
export function paperIcon(wMm, hMm, m = null, box = 26) {
  const k = (box - 4) / Math.max(wMm, hMm);
  const w = Math.max(6, wMm * k), ht = Math.max(6, hMm * k);
  const x = (box - w) / 2, y = (box - ht) / 2;
  let inner = '';
  if (m) {
    const ix = x + m.left * k, iy = y + m.top * k, iw = Math.max(1, w - (m.left + m.right) * k), ih = Math.max(1, ht - (m.top + m.bottom) * k);
    inner = `<rect x="${ix.toFixed(1)}" y="${iy.toFixed(1)}" width="${iw.toFixed(1)}" height="${ih.toFixed(1)}" stroke-dasharray="1.4 1.2" stroke-width="1"/>`;
  }
  return `<svg width="${box}" height="${box}" viewBox="0 0 ${box} ${box}" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${ht.toFixed(1)}" rx="1.2" fill="#fff"/>${inner}</svg>`;
}

/**
 * One dropdown for orientation, paper size and margins (with custom margins in cm or inches).
 * P: the page-setup helpers exported by the editor bundle. get() returns the current setup; set(next) applies it.
 */
export function openPageSetup(anchor, { P, get, set, kindLabel = 'page' }) {
  const panel = h('div', { class: 'pgs', role: 'group', 'aria-label': 'Page setup', onclick: (e) => e.stopPropagation() });
  let customOpen = false;
  const apply = async (patch) => {
    const next = P.normalizePageSetup({ ...get(), ...patch });
    await set(next);
    paint();
  };
  const opt = (on, iconHtml, label, hint, onclick, tip) => h('button', {
    type: 'button', class: 'pgs-opt' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', 'data-tip': tip || label, onclick,
  }, h('span', { class: 'pgs-ico', html: iconHtml }), h('span', { class: 'pgs-txt' }, h('b', null, label), hint ? h('small', null, hint) : null));

  function paint() {
    const cur = P.normalizePageSetup(get());
    const d = P.pageDims(cur);
    const size = P.PAGE_SIZES[cur.size];
    const m = d.mm;
    const portraitIcon = paperIcon(size.w, size.h);
    const landscapeIcon = paperIcon(size.h, size.w);
    const orient = h('div', { class: 'pgs-row' },
      opt(cur.orientation === 'portrait', portraitIcon, 'Portrait', '', () => apply({ orientation: 'portrait' })),
      opt(cur.orientation === 'landscape', landscapeIcon, 'Landscape', '', () => apply({ orientation: 'landscape' })),
    );
    const sizes = h('div', { class: 'pgs-grid' }, ...P.PAGE_SIZE_ORDER.map((id) => {
      const s = P.PAGE_SIZES[id];
      const [w, ht] = cur.orientation === 'landscape' ? [s.h, s.w] : [s.w, s.h];
      return opt(cur.size === id, paperIcon(w, ht), s.label, s.hint, () => apply({ size: id }), `${s.label} (${s.hint})`);
    }));
    const pg = P.pageDims({ ...cur, margin: 'normal' }).mm;
    const margins = h('div', { class: 'pgs-grid' }, ...P.PAGE_MARGIN_ORDER.map((id) => {
      const mm = P.PAGE_MARGINS[id];
      return opt(cur.margin === id, paperIcon(pg.w, pg.h, mm), mm.label, mm.hint, () => { customOpen = false; apply({ margin: id, margins: undefined }); });
    }), opt(cur.margin === 'custom', paperIcon(pg.w, pg.h, m), 'Custom', cur.margin === 'custom' ? sideText(m, cur.unit, P) : 'Set your own', () => { customOpen = !customOpen; paint(); }, 'Custom margins'));
    const kids = [
      h('div', { class: 'pgs-head' }, h('span', { class: 'pgs-title' }, 'Page setup'), h('span', { class: 'pgs-sum' }, `${size.label} · ${cur.orientation === 'landscape' ? 'Landscape' : 'Portrait'}`)),
      h('div', { class: 'pgs-sec' }, 'Orientation'), orient,
      h('div', { class: 'pgs-sec' }, 'Size'), sizes,
      h('div', { class: 'pgs-sec' }, 'Margins'), margins,
    ];
    if (customOpen || cur.margin === 'custom') kids.push(customForm(cur, m));
    kids.push(h('div', { class: 'pgs-foot' }, `Applies to this ${kindLabel}: what you see and every export (Word, Excel, PDF).`));
    panel.replaceChildren(...kids);
  }

  function customForm(cur, m) {
    let unit = cur.unit;
    const box = h('form', { class: 'pgs-custom', onsubmit: (e) => { e.preventDefault(); save(); } });
    const field = (k, label) => h('label', { class: 'pgs-field' }, h('span', null, label),
      h('input', { class: 'input', type: 'number', name: k, min: '0', step: unit === 'in' ? '0.05' : '0.1', value: String(P.pageToUnit(m[k], unit)) }));
    const unitSel = h('div', { class: 'pgs-units', role: 'radiogroup', 'aria-label': 'Units' },
      ...['cm', 'in'].map((u) => h('button', { type: 'button', class: 'pgs-unit' + (u === unit ? ' on' : ''), 'data-tip': u === 'cm' ? 'Centimetres' : 'Inches', onclick: () => {
        const vals = read();
        unit = u;
        box.querySelectorAll('.pgs-unit').forEach((b) => b.classList.toggle('on', b.textContent === u));
        for (const k of ['top', 'bottom', 'left', 'right']) { const inp = box.querySelector(`[name="${k}"]`); inp.step = u === 'in' ? '0.05' : '0.1'; inp.value = String(P.pageToUnit(vals[k], u)); }
      } }, u)));
    const read = () => {
      const out = {};
      for (const k of ['top', 'bottom', 'left', 'right']) out[k] = P.pageFromUnit(box.querySelector(`[name="${k}"]`).value || 0, unit);
      return out;
    };
    const save = () => { customOpen = false; apply({ margin: 'custom', margins: read(), unit }); };
    box.append(
      h('div', { class: 'pgs-custom-grid' }, field('top', 'Top'), field('bottom', 'Bottom'), field('left', 'Left'), field('right', 'Right')),
      h('div', { class: 'pgs-custom-actions' }, unitSel, h('button', { type: 'submit', class: 'btn sm primary' }, 'Apply')),
    );
    return box;
  }

  paint();
  const m = menu(anchor, [], { header: panel, cls: 'proj-pgs-menu' });
  return m;
}

function sideText(m, unit, P) {
  const u = unit === 'in' ? 'in' : 'cm';
  const v = (k) => P.pageToUnit(m[k], unit);
  return `${v('top')} / ${v('right')} / ${v('bottom')} / ${v('left')} ${u}`;
}

/* ---------- per-user, per-file view state (zoom + view mode) ---------- */
export function viewStore(userId, fileId) {
  const key = `proj-view:${userId || 'anon'}:${fileId || 0}`;
  let v = {};
  try { v = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (_) { v = {}; }
  return {
    get: (k, d) => (v[k] != null ? v[k] : d),
    set(k, val) { v[k] = val; try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) {} },
  };
}

export const ZOOM_MIN = 10;
export const ZOOM_MAX = 400;
export const clampZoom = (z) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(Number(z) || 100)));
// Slider steps like Excel: 10–100 in tens on the left half, 100–400 on the right half.
const zoomToSlider = (z) => (z <= 100 ? ((z - 10) / 90) * 50 : 50 + ((z - 100) / 300) * 50);
const sliderToZoom = (s) => (s <= 50 ? 10 + (s / 50) * 90 : 100 + ((s - 50) / 50) * 300);

/**
 * The status footer. kind: 'doc' | 'sheet' | 'slides'.
 * views: [{ id, label, icon }] shown as icon toggles. onView(id), onZoom(z), onFit() -> zoom that fits the width.
 */
export function buildStatusFooter({ views = [], view, zoom = 100, onView, onZoom, onFit, onFullscreen, pagesText = '' }) {
  const viewBtns = views.map((v) => h('button', {
    type: 'button', class: 'pf-view' + (v.id === view ? ' on' : ''), 'data-view': v.id, 'data-tip': v.label, 'aria-label': v.label, 'aria-pressed': v.id === view ? 'true' : 'false',
    html: PAGE_ICONS[v.icon], onclick: () => { setView(v.id); onView && onView(v.id); },
  }));
  const pages = h('span', { class: 'pf-pages' }, pagesText);
  const pct = h('button', { type: 'button', class: 'pf-pct', 'data-tip': 'Zoom', 'aria-label': 'Zoom level', onclick: (e) => {
    const items = [400, 200, 150, 125, 100, 75, 50, 25].map((z) => ({ label: `${z}%`, hint: z === cur ? '✓' : '', run: () => change(z) }));
    if (onFit) items.push('-', { label: 'Fit to width', icon: 'maximize', run: () => change(onFit()) });
    menu(e.currentTarget, items, { cls: 'proj-zoom-menu' });
  } });
  const slider = h('input', { type: 'range', class: 'pf-slider', min: '0', max: '100', step: '1', 'aria-label': 'Zoom', 'data-tip': 'Zoom', oninput: () => change(sliderToZoom(Number(slider.value)), { fromSlider: true }) });
  const minus = h('button', { type: 'button', class: 'pf-step', 'data-tip': 'Zoom out', 'aria-label': 'Zoom out', html: PAGE_ICONS.minus, onclick: () => change(stepZoom(cur, -1)) });
  const plus = h('button', { type: 'button', class: 'pf-step', 'data-tip': 'Zoom in', 'aria-label': 'Zoom in', html: PAGE_ICONS.plus, onclick: () => change(stepZoom(cur, 1)) });
  const fs = onFullscreen ? h('button', { type: 'button', class: 'pf-step pf-fs', 'data-tip': 'Full screen', 'aria-label': 'Full screen', html: PAGE_ICONS.fullscreen, onclick: () => onFullscreen() }) : null;
  const zoomBox = h('div', { class: 'pf-zoom' }, pct, minus, slider, plus, fs);
  const el = h('div', { class: 'pf' },
    viewBtns.length ? h('div', { class: 'pf-views', role: 'group', 'aria-label': 'Views' }, ...viewBtns) : null,
    viewBtns.length ? h('span', { class: 'pf-sep', 'aria-hidden': 'true' }) : null,
    zoomBox,
  );
  let cur = clampZoom(zoom);
  function paintZoom(fromSlider) {
    pct.textContent = `${cur}%`;
    if (!fromSlider) slider.value = String(zoomToSlider(cur));
  }
  function change(z, { fromSlider = false } = {}) {
    cur = clampZoom(z);
    paintZoom(fromSlider);
    onZoom && onZoom(cur);
  }
  function setView(id) {
    view = id;
    viewBtns.forEach((b) => { const on = b.dataset.view === id; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  }
  paintZoom();
  return { el, views: el.querySelector('.pf-views'), zoomBox, pages, setZoom: (z) => { cur = clampZoom(z); paintZoom(); }, change, setView, get zoom() { return cur; } };
}

export function stepZoom(z, dir) {
  const steps = [10, 25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400];
  if (dir > 0) return steps.find((s) => s > z + 0.5) || ZOOM_MAX;
  return [...steps].reverse().find((s) => s < z - 0.5) || ZOOM_MIN;
}

/**
 * Sheet Page Layout / Page Break Preview: outline each printed page over the grid, using the same rule as the export
 * (columns fit one page wide, rows flow onto new pages). Returns the page count (0 in Normal view).
 */
export function paintSheetPages(pageEl, mode, d, label = '') {
  const content = pageEl.querySelector('.jexcel_content');
  if (!content) return 0;
  content.querySelectorAll(':scope > .ps-overlay').forEach((n) => n.remove());
  pageEl.dataset.sheetView = mode;
  if (mode === 'normal') return 0;
  const table = content.querySelector(':scope > table') || content.querySelector('table');
  const body = table && table.tBodies && table.tBodies[0];
  const rows = body ? [...body.rows] : [];
  if (!rows.length || !rows[0].cells[1]) return 0;
  let lastR = -1, lastC = -1;
  rows.forEach((tr, r) => {
    const cells = tr.cells;
    for (let c = 1; c < cells.length; c++) {
      if (cells[c].textContent.trim()) { if (r > lastR) lastR = r; if (c - 1 > lastC) lastC = c - 1; }
    }
  });
  if (lastR < 0) { lastR = 0; lastC = 0; }
  const cr = content.getBoundingClientRect();
  const X = (v) => v - cr.left + content.scrollLeft;
  const Y = (v) => v - cr.top + content.scrollTop;
  const z = table.offsetWidth ? table.getBoundingClientRect().width / table.offsetWidth : 1;
  const firstR = rows[0].cells[1].getBoundingClientRect();
  const lastCell = (rows[lastR].cells[lastC + 1] || rows[lastR].cells[rows[lastR].cells.length - 1]).getBoundingClientRect();
  const left = X(firstR.left), right = X(lastCell.right);
  const usedW = Math.max(1, (right - left) / (z || 1));
  const scale = Math.min(1, d.px.contentW / usedW);
  const pageH = d.px.contentH / scale;
  const groups = [];
  let start = 0, acc = 0;
  for (let r = 0; r <= lastR; r++) {
    const rh = rows[r].getBoundingClientRect().height / (z || 1);
    if (acc > 0 && acc + rh > pageH) { groups.push([start, r - 1]); start = r; acc = 0; }
    acc += rh;
  }
  groups.push([start, lastR]);
  const overlay = h('div', { class: 'ps-overlay ps-' + mode, 'aria-hidden': 'true' });
  overlay.style.width = content.scrollWidth + 'px';
  overlay.style.height = content.scrollHeight + 'px';
  const top0 = Y(rows[0].getBoundingClientRect().top);
  const bottom = Y(rows[lastR].getBoundingClientRect().bottom);
  overlay.append(h('div', { class: 'ps-area', style: { left: left + 'px', top: top0 + 'px', width: (right - left) + 'px', height: (bottom - top0) + 'px' } }));
  groups.forEach(([a, b], i) => {
    const t = Y(rows[a].getBoundingClientRect().top), bt = Y(rows[b].getBoundingClientRect().bottom);
    const pageBox = h('div', { class: 'ps-page', style: { left: left + 'px', top: t + 'px', width: (right - left) + 'px', height: (bt - t) + 'px' } },
      h('span', { class: 'ps-label' }, mode === 'layout' && label ? `Page ${i + 1} · ${label}` : `Page ${i + 1}`),
      mode === 'breaks' ? h('span', { class: 'ps-mark' }, `Page ${i + 1}`) : null,
    );
    overlay.append(pageBox);
    if (i > 0) overlay.append(h('div', { class: 'ps-break', style: { left: left + 'px', top: t + 'px', width: (right - left) + 'px' } }));
  });
  content.append(overlay);
  return groups.length;
}
