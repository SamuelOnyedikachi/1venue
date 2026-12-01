import { Chart, BarController, BarElement, LineController, LineElement, PointElement, ArcElement, CategoryScale, LinearScale, Filler, Legend, Title, Tooltip } from 'chart.js';
import { gridRange, normalizeChart, newChartId, parseA1Range } from './sheet-book.js';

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

export function mountChartLayer(host, { getSheet, canEdit, onChange, overlayHost }) {
  const layer = document.createElement('div');
  layer.className = 'proj-chart-layer';
  host.append(layer);
  const charts = new Map();

  const sync = () => {
    const sheet = getSheet() || { data: [], charts: [] };
    const seen = new Set();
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
      layout(rec);
      draw(rec, sheet);
    }
    for (const [id, rec] of charts) {
      if (!seen.has(id)) { try { rec.chart.destroy(); } catch (_) {} rec.el.remove(); charts.delete(id); }
    }
  };

  function createCard(model) {
    const el = document.createElement('div');
    el.className = 'proj-chart';
    el.dataset.id = model.id;
    const head = document.createElement('div');
    head.className = 'proj-chart-head';
    const title = document.createElement('span');
    title.className = 'proj-chart-title';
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
    head.append(title, actions);
    const canvas = document.createElement('canvas');
    el.append(head, canvas);
    const handle = document.createElement('div');
    handle.className = 'proj-chart-resize';
    el.append(handle);
    const rec = { el, canvas, title, model, chart: null };

    gear.onclick = (e) => { e.stopPropagation(); if (canEdit) openSettings(rec); };
    trash.onclick = (e) => { e.stopPropagation(); if (canEdit) remove(rec.model.id); };

    if (canEdit) {
      let drag = null;
      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        drag = { kind: 'move', x: e.clientX, y: e.clientY, ox: rec.model.x, oy: rec.model.y };
        head.setPointerCapture(e.pointerId);
      });
      handle.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        drag = { kind: 'resize', x: e.clientX, y: e.clientY, ow: rec.model.w, oh: rec.model.h };
        handle.setPointerCapture(e.pointerId);
      });
      const onMove = (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (drag.kind === 'move') {
          rec.model.x = Math.max(0, drag.ox + dx);
          rec.model.y = Math.max(0, drag.oy + dy);
        } else {
          rec.model.w = Math.max(180, drag.ow + dx);
          rec.model.h = Math.max(140, drag.oh + dy);
        }
        layout(rec);
      };
      const onUp = () => { if (!drag) return; drag = null; emit(); };
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onUp);
    }
    return rec;
  }

  function layout(rec) {
    rec.el.style.left = rec.model.x + 'px';
    rec.el.style.top = rec.model.y + 'px';
    rec.el.style.width = rec.model.w + 'px';
    rec.el.style.height = rec.model.h + 'px';
    rec.title.textContent = rec.model.title || rec.model.type;
  }

  function draw(rec, sheet) {
    const cfg = chartData(sheet, rec.model);
    const type = rec.model.type === 'bar' ? 'bar' : chartJsType(rec.model.type);
    const indexAxis = rec.model.type === 'bar' ? 'y' : 'x';
    const data = { labels: cfg.labels, datasets: cfg.datasets };
    const options = {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis,
      plugins: {
        legend: { display: rec.model.legend !== false, position: 'bottom', labels: { boxWidth: 10, font: { family: 'Inter, sans-serif', size: 11 } } },
        title: { display: !!rec.model.title, text: rec.model.title || '', font: { family: 'Inter, sans-serif', size: 13, weight: '600' } },
        tooltip: { enabled: true },
      },
    };
    if (rec.chart) {
      rec.chart.config.type = type;
      rec.chart.data = data;
      rec.chart.options = options;
      rec.chart.update();
    } else {
      rec.chart = new Chart(rec.canvas.getContext('2d'), { type, data, options });
    }
  }

  function emit() {
    const list = [...charts.values()].map((r) => normalizeChart(r.model));
    if (onChange) onChange(list);
  }

  function remove(id) {
    const rec = charts.get(id);
    if (!rec) return;
    try { rec.chart.destroy(); } catch (_) {}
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
    const legend = document.createElement('label');
    legend.className = 'row gap-s';
    legend.innerHTML = `<input type="checkbox"${rec.model.legend !== false ? ' checked' : ''}/> Legend`;
    const swap = document.createElement('label');
    swap.className = 'row gap-s';
    swap.innerHTML = `<input type="checkbox"${rec.model.switchRowsCols ? ' checked' : ''}/> Switch rows / columns`;
    const save = document.createElement('button');
    save.className = 'btn primary'; save.type = 'button'; save.textContent = 'Update';
    body.append(title, range, type, theme, legend, swap, save);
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
      layout(rec);
      draw(rec, getSheet());
      emit();
      close();
    };
    root.append(scrim, box);
  }

  const add = (partial) => {
    const c = normalizeChart({ id: newChartId(), type: 'column', range: 'A1:B5', ...partial });
    const rec = createCard(c);
    rec.model = c;
    charts.set(c.id, rec);
    layer.append(rec.el);
    layout(rec);
    draw(rec, getSheet());
    emit();
    return c;
  };

  const destroy = () => {
    for (const rec of charts.values()) { try { rec.chart.destroy(); } catch (_) {} rec.el.remove(); }
    charts.clear();
    layer.remove();
  };

  sync();
  return { sync, add, destroy, layer };
}

export { chartData, parseA1Range };
