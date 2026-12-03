import { Chart, BarController, BarElement, LineController, LineElement, PointElement, ArcElement, CategoryScale, LinearScale, Filler, Legend, Title, Tooltip } from 'chart.js';
import { gridRange, normalizeChart, newChartId, parseA1Range } from './sheet-book.js';
import { anchorFromOffset, offsetFromAnchor } from './sheet-chart-pin.js';

Chart.register(BarController, BarElement, LineController, LineElement, PointElement, ArcElement, CategoryScale, LinearScale, Filler, Legend, Title, Tooltip);

export const CHART_THEMES = {
  default: ['#2563eb', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#0891b2'],
  ocean: ['#0e7490', '#2563eb', '#1d4ed8', '#0369a1', '#155e75', '#0f766e'],
  sunset: ['#ea580c', '#e11d48', '#c026d3', '#f59e0b', '#fb7185', '#f97316'],
  forest: ['#15803d', '#0f766e', '#365314', '#3f6212', '#166534', '#047857'],
  mono: ['#0f172a', '#334155', '#64748b', '#94a3b8', '#1e293b', '#475569'],
};

function chartData(sheet, chart) {
  const g = gridRange(sheet, chart.range);
  const rows = g.rows || [];
  if (!rows.length) return { labels: [], datasets: [] };
  const first = rows[0].map((c) => String(c ?? ''));
  const headerIsText = first.some((c, i) => i > 0 && c && Number.isNaN(Number(String(c).replace(/[$,]/g, ''))));
  let labels, series, names;
  if (chart.switchRowsCols) {
    labels = rows.slice(headerIsText ? 1 : 0).map((r) => String(r[0] ?? ''));
    names = first.slice(1);
    series = first.slice(1).map((_, i) => rows.slice(headerIsText ? 1 : 0).map((r) => Number(r[i + 1]) || 0));
    if (!headerIsText) {
      labels = first;
      names = rows.slice(1).map((r, i) => String(r[0] || 'Series ' + (i + 1)));
      series = rows.slice(1).map((r) => r.map((c) => Number(c) || 0));
    }
  } else {
    if (headerIsText || first.some((c) => c && Number.isNaN(Number(String(c).replace(/[$,]/g, ''))))) {
      labels = rows.slice(1).map((r) => String(r[0] ?? ''));
      names = first.slice(1);
      series = first.slice(1).map((_, i) => rows.slice(1).map((r) => Number(String(r[i + 1] ?? '').replace(/[$,]/g, '')) || 0));
    } else {
      labels = rows.map((_, i) => String(i + 1));
      names = ['Series 1'];
      series = [rows.map((r) => Number(String(r[0] ?? '').replace(/[$,]/g, '')) || 0)];
    }
  }
  const colors = CHART_THEMES[chart.theme] || CHART_THEMES.default;
  const datasets = series.map((data, i) => ({
    label: names[i] || 'Series ' + (i + 1),
    data,
    backgroundColor: (chart.type === 'pie' || chart.type === 'doughnut') ? data.map((_, j) => colors[j % colors.length]) : colors[i % colors.length],
    borderColor: colors[i % colors.length],
    fill: chart.type === 'area',
    tension: 0.25,
  }));
  return { labels, datasets };
}

function chartJsType(type) {
  if (type === 'column' || type === 'bar') return type === 'bar' ? 'bar' : 'bar';
  if (type === 'area') return 'line';
  if (type === 'doughnut') return 'doughnut';
  if (type === 'pie') return 'pie';
  return 'line';
}

/** Stable fingerprint of what a chart draws; equal signature = nothing to repaint. */
export function chartSignature(model, cfg) {
  return JSON.stringify([
    model.type, model.theme, model.legend !== false, model.title || '',
    cfg.labels, (cfg.datasets || []).map((d) => [d.label, d.data]),
  ]);
}

export const CHART_SETTLE_MS = 700;

export function measureEdges(host) {
  if (!host) return null;
  const topCells = host.querySelectorAll('tbody td[data-y="0"][data-x]');
  const leftCells = host.querySelectorAll('tbody td[data-x="0"][data-y]');
  if (!topCells.length || !leftCells.length) return null;
  const hostRect = host.getBoundingClientRect();
  const colEdges = [];
  let lastRight = 0;
  for (const td of topCells) {
    const c = Number(td.getAttribute('data-x'));
    if (!Number.isFinite(c)) continue;
    const r = td.getBoundingClientRect();
    colEdges[c] = r.left - hostRect.left;
    lastRight = r.right - hostRect.left;
  }
  colEdges.push(lastRight);
  const rowEdges = [];
  let lastBottom = 0;
  for (const td of leftCells) {
    const rr = Number(td.getAttribute('data-y'));
    if (!Number.isFinite(rr)) continue;
    const r = td.getBoundingClientRect();
    rowEdges[rr] = r.top - hostRect.top;
    lastBottom = r.bottom - hostRect.top;
  }
  rowEdges.push(lastBottom);
  for (let i = 0; i < colEdges.length; i++) if (colEdges[i] == null) colEdges[i] = colEdges[i - 1] || 0;
  for (let i = 0; i < rowEdges.length; i++) if (rowEdges[i] == null) rowEdges[i] = rowEdges[i - 1] || 0;
  // Frozen header row / index column: charts are clipped beneath them, never clamped.
  const head = host.querySelector('thead td');
  const idx = host.querySelector('tbody td.jexcel_row');
  const clipTop = head ? Math.max(0, head.getBoundingClientRect().bottom - hostRect.top) : 0;
  const clipLeft = idx ? Math.max(0, idx.getBoundingClientRect().right - hostRect.left) : 0;
  return { colEdges, rowEdges, clipTop, clipLeft };
}

function pinAnchor(model) {
  return { col: model.anchorCol, row: model.anchorRow, dx: model.anchorDx, dy: model.anchorDy };
}

function applyAnchor(model, anchor) {
  model.anchorCol = anchor.col;
  model.anchorRow = anchor.row;
  model.anchorDx = anchor.dx;
  model.anchorDy = anchor.dy;
}

export function mountChartLayer(host, { getSheet, canEdit, onChange, overlayHost }) {
  const layer = document.createElement('div');
  layer.className = 'proj-chart-layer';
  host.append(layer);
  const charts = new Map();
  let scroller = null;

  let raf = 0;
  const relayoutAll = () => {
    raf = 0;
    const edges = measureEdges(host);
    if (edges) {
      layer.style.setProperty('--chart-clip-top', edges.clipTop + 'px');
      layer.style.setProperty('--chart-clip-left', edges.clipLeft + 'px');
    }
    for (const rec of charts.values()) layout(rec, edges);
  };
  const onScrollOrResize = () => { if (!raf) raf = requestAnimationFrame(relayoutAll); };

  const bindScroll = () => {
    const next = host.querySelector('.jexcel_content') || host.querySelector('.jexcel_container') || null;
    if (next === scroller) return;
    if (scroller) scroller.removeEventListener('scroll', onScrollOrResize);
    scroller = next;
    if (scroller) scroller.addEventListener('scroll', onScrollOrResize, { passive: true });
  };

  let drawTimer = 0;
  const scheduleDraw = () => {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => {
      drawTimer = 0;
      const sheet = getSheet() || { data: [], charts: [] };
      for (const rec of charts.values()) draw(rec, sheet);
    }, CHART_SETTLE_MS);
  };

  const sync = () => {
    const sheet = getSheet() || { data: [], charts: [] };
    const seen = new Set();
    bindScroll();
    const sharedEdges = measureEdges(host);
    if (sharedEdges) {
      layer.style.setProperty('--chart-clip-top', sharedEdges.clipTop + 'px');
      layer.style.setProperty('--chart-clip-left', sharedEdges.clipLeft + 'px');
    }
    for (const raw of sheet.charts || []) {
      const c = normalizeChart(raw);
      if (!c) continue;
      seen.add(c.id);
      let rec = charts.get(c.id);
      if (!rec) {
        rec = createCard(c);
        charts.set(c.id, rec);
        layer.append(rec.el);
      }
      rec.model = { ...rec.model, ...c };
      layout(rec, sharedEdges);
      if (!rec.chart) draw(rec, sheet); // first build: immediate, animated once
    }
    scheduleDraw(); // later data changes settle after activity stops, then update in place
    for (const [id, rec] of charts) {
      if (!seen.has(id)) { try { rec.chart && rec.chart.destroy(); } catch (_) {} rec.el.remove(); charts.delete(id); }
    }
  };

  function createCard(model) {
    const el = document.createElement('div');
    el.className = 'proj-chart' + (canEdit ? '' : ' is-readonly');
    el.dataset.id = model.id;
    const head = document.createElement('div');
    head.className = 'proj-chart-head';
    const title = document.createElement('span');
    title.className = 'proj-chart-title';
    head.append(title);
    const rec = { el, canvas: null, title, model, chart: null, handle: null };

    if (canEdit) {
      const actions = document.createElement('div');
      actions.className = 'proj-chart-actions';
      const gear = document.createElement('button');
      gear.type = 'button';
      gear.className = 'icon-btn sm';
      gear.setAttribute('data-tip', 'Chart settings');
      gear.setAttribute('aria-label', 'Chart settings');
      gear.textContent = '⚙';
      const trash = document.createElement('button');
      trash.type = 'button';
      trash.className = 'icon-btn sm';
      trash.setAttribute('data-tip', 'Delete chart');
      trash.setAttribute('aria-label', 'Delete chart');
      trash.textContent = '✕';
      actions.append(gear, trash);
      head.append(actions);
      gear.onclick = (e) => { e.stopPropagation(); openSettings(rec); };
      trash.onclick = (e) => { e.stopPropagation(); remove(rec.model.id); };
    }

    const canvas = document.createElement('canvas');
    rec.canvas = canvas;
    el.append(head, canvas);

    if (canEdit) {
      const handle = document.createElement('div');
      handle.className = 'proj-chart-resize';
      el.append(handle);
      rec.handle = handle;
      let drag = null;
      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        drag = { kind: 'move', x: e.clientX, y: e.clientY, ox: rec.el.offsetLeft, oy: rec.el.offsetTop };
        rec.dragging = true;
        head.setPointerCapture(e.pointerId);
      });
      handle.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        drag = { kind: 'resize', x: e.clientX, y: e.clientY, ow: rec.model.w, oh: rec.model.h };
        rec.dragging = true;
        handle.setPointerCapture(e.pointerId);
      });
      const onMove = (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (drag.kind === 'move') {
          rec.model.x = rec.model.pin === 'float' ? Math.max(0, drag.ox + dx) : drag.ox + dx;
          rec.model.y = rec.model.pin === 'float' ? Math.max(0, drag.oy + dy) : drag.oy + dy;
        } else {
          rec.model.w = Math.max(180, drag.ow + dx);
          rec.model.h = Math.max(140, drag.oh + dy);
        }
        layout(rec);
      };
      const onUp = () => {
        if (!drag) return;
        const was = drag.kind;
        drag = null;
        rec.dragging = false;
        if (was === 'move' && rec.model.pin !== 'float') {
          const edges = measureEdges(host);
          if (edges) applyAnchor(rec.model, anchorFromOffset(rec.model.x, rec.model.y, edges.colEdges, edges.rowEdges));
        }
        emit();
      };
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onUp);
    }
    return rec;
  }

  function layout(rec, shared) {
    if (!rec.dragging && rec.model.pin !== 'float') {
      const edges = shared === undefined ? measureEdges(host) : shared;
      if (edges) {
        if (rec.model.anchorCol == null || rec.model.anchorRow == null) {
          applyAnchor(rec.model, anchorFromOffset(rec.model.x, rec.model.y, edges.colEdges, edges.rowEdges));
        }
        const pos = offsetFromAnchor(pinAnchor(rec.model), edges.colEdges, edges.rowEdges);
        rec.model.x = pos.x;
        rec.model.y = pos.y;
      }
    }
    rec.el.style.left = rec.model.x + 'px';
    rec.el.style.top = rec.model.y + 'px';
    rec.el.style.width = rec.model.w + 'px';
    rec.el.style.height = rec.model.h + 'px';
    rec.title.textContent = rec.model.title || rec.model.type;
  }

  function draw(rec, sheet) {
    const cfg = chartData(sheet, rec.model);
    const sig = chartSignature(rec.model, cfg);
    if (rec.chart && rec.sig === sig) return; // nothing changed: no repaint, no jerk
    const type = rec.model.type === 'bar' ? 'bar' : chartJsType(rec.model.type);
    const indexAxis = rec.model.type === 'bar' ? 'y' : 'x';
    const kind = type + ':' + indexAxis;
    const plugins = {
      legend: { display: rec.model.legend !== false, position: 'bottom', labels: { boxWidth: 10, font: { family: 'Inter, sans-serif', size: 11 } } },
      title: { display: !!rec.model.title, text: rec.model.title || '', font: { family: 'Inter, sans-serif', size: 13, weight: '600' } },
      tooltip: { enabled: true },
    };
    rec.sig = sig;
    if (rec.chart && rec.kind === kind) {
      // update in place (no destroy/recreate, no animation)
      rec.chart.data.labels = cfg.labels;
      rec.chart.data.datasets = cfg.datasets;
      rec.chart.options.plugins = plugins;
      rec.chart.update('none');
      return;
    }
    if (rec.chart) { try { rec.chart.destroy(); } catch (_) {} rec.chart = null; }
    rec.kind = kind;
    rec.chart = new Chart(rec.canvas.getContext('2d'), {
      type,
      data: { labels: cfg.labels, datasets: cfg.datasets },
      options: { responsive: true, maintainAspectRatio: false, indexAxis, animation: { duration: 450 }, transitions: { resize: { animation: { duration: 0 } } }, plugins },
    });
    const made = rec.chart;
    setTimeout(() => { if (rec.chart === made) made.options.animation = false; }, 600); // animate only the first build
  }

  function emit() {
    const list = [...charts.values()].map((r) => normalizeChart(r.model));
    if (onChange) onChange(list);
  }

  function remove(id) {
    const rec = charts.get(id);
    if (!rec) return;
    try { rec.chart && rec.chart.destroy(); } catch (_) {}
    rec.el.remove();
    charts.delete(id);
    emit();
  }

  function openSettings(rec) {
    const root = (overlayHost && overlayHost()) || document.body;
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    const box = document.createElement('div');
    box.className = 'sheet proj-chart-settings';
    box.style.width = 'min(420px, 100%)';
    box.innerHTML = `<div class="sh-head"><h3>Chart settings</h3><button type="button" class="icon-btn" aria-label="Close">✕</button></div>`;
    const body = document.createElement('div');
    body.className = 'sh-body col';
    body.style.gap = '.65rem';
    const title = document.createElement('input');
    title.className = 'input'; title.value = rec.model.title || ''; title.placeholder = 'Title';
    const range = document.createElement('input');
    range.className = 'input'; range.value = rec.model.range || ''; range.placeholder = 'Range (A1:B6)';
    const type = document.createElement('select');
    type.className = 'proj-select';
    for (const t of ['column', 'bar', 'line', 'area', 'pie', 'doughnut']) {
      const o = document.createElement('option'); o.value = t; o.textContent = t[0].toUpperCase() + t.slice(1); if (t === rec.model.type) o.selected = true; type.append(o);
    }
    const theme = document.createElement('select');
    theme.className = 'proj-select';
    for (const t of Object.keys(CHART_THEMES)) {
      const o = document.createElement('option'); o.value = t; o.textContent = t[0].toUpperCase() + t.slice(1); if (t === rec.model.theme) o.selected = true; theme.append(o);
    }
    const pin = document.createElement('select');
    pin.className = 'proj-select';
    pin.setAttribute('aria-label', 'Placement');
    for (const [v, l] of [['cell', 'Pin to cells'], ['float', 'Float']]) {
      const o = document.createElement('option'); o.value = v; o.textContent = l; if ((rec.model.pin || 'cell') === v) o.selected = true; pin.append(o);
    }
    const pinLab = document.createElement('label');
    pinLab.className = 'col';
    pinLab.append('Placement', pin);
    const legend = document.createElement('label');
    legend.className = 'row gap-s';
    legend.innerHTML = `<input type="checkbox"${rec.model.legend !== false ? ' checked' : ''}/> Legend`;
    const swap = document.createElement('label');
    swap.className = 'row gap-s';
    swap.innerHTML = `<input type="checkbox"${rec.model.switchRowsCols ? ' checked' : ''}/> Switch rows / columns`;
    const save = document.createElement('button');
    save.className = 'btn primary'; save.type = 'button'; save.textContent = 'Update';
    body.append(title, range, type, theme, pinLab, legend, swap, save);
    box.append(body);
    const close = () => { scrim.remove(); box.remove(); };
    box.querySelector('.icon-btn').onclick = close;
    scrim.onclick = close;
    save.onclick = () => {
      rec.model.title = title.value.trim();
      rec.model.range = range.value.trim().toUpperCase() || rec.model.range;
      rec.model.type = type.value;
      rec.model.theme = theme.value;
      rec.model.legend = legend.querySelector('input').checked;
      rec.model.switchRowsCols = swap.querySelector('input').checked;
      rec.model.pin = pin.value === 'float' ? 'float' : 'cell';
      rec.model.x = rec.el.offsetLeft;
      rec.model.y = rec.el.offsetTop;
      if (rec.model.pin === 'cell') {
        const edges = measureEdges(host);
        if (edges) applyAnchor(rec.model, anchorFromOffset(rec.model.x, rec.model.y, edges.colEdges, edges.rowEdges));
      }
      layout(rec);
      draw(rec, getSheet());
      emit();
      close();
    };
    root.append(scrim, box);
  }

  const add = (partial) => {
    const c = normalizeChart({ id: newChartId(), type: 'column', range: 'A1:B5', pin: 'cell', ...partial });
    const rec = createCard(c);
    rec.model = c;
    charts.set(c.id, rec);
    layer.append(rec.el);
    const edges = measureEdges(host);
    if (c.pin !== 'float' && edges && (c.anchorCol == null || c.anchorRow == null)) {
      applyAnchor(c, anchorFromOffset(c.x, c.y, edges.colEdges, edges.rowEdges));
    }
    layout(rec);
    draw(rec, getSheet());
    emit();
    return c;
  };

  const destroy = () => {
    if (raf) cancelAnimationFrame(raf);
    window.removeEventListener('resize', onScrollOrResize);
    if (scroller) scroller.removeEventListener('scroll', onScrollOrResize);
    clearTimeout(drawTimer);
    for (const rec of charts.values()) { try { rec.chart && rec.chart.destroy(); } catch (_) {} rec.el.remove(); }
    charts.clear();
    layer.remove();
  };

  window.addEventListener('resize', onScrollOrResize);
  bindScroll();
  sync();
  setTimeout(onScrollOrResize, 0);
  return { sync, add, destroy, layer, relayout: onScrollOrResize };
}

export { chartData, parseA1Range, anchorFromOffset, offsetFromAnchor };
