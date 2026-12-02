import { asWorkbook, gridRange, parseA1Range } from './sheet-book.js';
import { Chart, BarController, BarElement, LineController, LineElement, PointElement, ArcElement, CategoryScale, LinearScale, Filler, Legend, Title, Tooltip } from 'chart.js';
import { CHART_THEMES, chartData, chartSignature } from './sheet-charts.js';

let registered = false;
function ensureChart() {
  if (registered) return;
  Chart.register(BarController, BarElement, LineController, LineElement, PointElement, ArcElement, CategoryScale, LinearScale, Filler, Legend, Title, Tooltip);
  registered = true;
}

function findSheet(book, sheetId) {
  if (!book || !book.sheets) return null;
  return book.sheets.find((s) => s.id === sheetId) || book.sheets[book.active] || book.sheets[0] || null;
}

function displayValue(raw) {
  const s = raw == null ? '' : String(raw);
  return s;
}

function tipFor(raw) {
  const s = displayValue(raw);
  if (!s) return '';
  if (s.startsWith('=')) return s;
  return s;
}

function embedChartType(chart) {
  return chart.type === 'bar' ? 'bar' : (chart.type === 'area' ? 'line' : (chart.type === 'column' ? 'bar' : chart.type || 'bar'));
}

/** What the embed shows, as a string: equal signature = skip the repaint. */
export function embedSignature(book, attrs, meta = {}) {
  if (!book) return 'x:' + (meta.status || '');
  const sheet = findSheet(book, attrs && attrs.sheetId);
  if (!sheet) return 'x:nosheet';
  const mode = (attrs && attrs.mode) || (attrs && attrs.chartId ? 'chart' : 'range');
  if (mode === 'chart') {
    const chart = (sheet.charts || []).find((c) => c.id === attrs.chartId);
    if (!chart) return 'x:nochart';
    const cfg = chartData(sheet, chart);
    return 'c:' + chartSignature(chart, cfg) + (meta.fileTitle || '') + sheet.name;
  }
  return 't:' + JSON.stringify([attrs, sheet.name, meta.fileTitle || '', sheet.data, sheet.styles || null]);
}

/** Mutate an existing embedded chart in place; false when a full re-render is needed. */
export function updateEmbedChart(chartInst, book, attrs) {
  try {
    const sheet = findSheet(book, attrs && attrs.sheetId);
    const chart = sheet && (sheet.charts || []).find((c) => c.id === attrs.chartId);
    if (!chart || !chartInst || !chartInst.config) return false;
    if (chartInst.config.type !== embedChartType(chart)) return false;
    const cfg = chartData(sheet, chart);
    chartInst.data.labels = cfg.labels;
    chartInst.data.datasets = cfg.datasets;
    chartInst.options.plugins.legend.display = chart.legend !== false;
    chartInst.options.plugins.title.display = !!chart.title;
    chartInst.options.plugins.title.text = chart.title || '';
    chartInst.update('none');
    return true;
  } catch (_) { return false; }
}

export function renderSheetEmbed(el, { book, attrs, status, fileTitle, onOpen, canOpen }) {
  if (!el) return { chart: null };
  el.classList.add('proj-sheet-embed');
  const mode = (attrs && attrs.mode) || (attrs && attrs.chartId ? 'chart' : 'range');
  if (status === 'deleted' || !book) {
    el.replaceChildren();
    const box = document.createElement('div');
    box.className = 'proj-sheet-embed-missing';
    box.textContent = 'Source deleted';
    el.append(box);
    return { chart: null };
  }
  const sheet = findSheet(book, attrs && attrs.sheetId);
  if (!sheet) {
    el.replaceChildren();
    const box = document.createElement('div');
    box.className = 'proj-sheet-embed-missing';
    box.textContent = 'Source deleted';
    el.append(box);
    return { chart: null };
  }

  const head = document.createElement('div');
  head.className = 'proj-sheet-embed-head';
  const title = document.createElement('span');
  title.className = 'proj-sheet-embed-title';
  title.textContent = [fileTitle, sheet.name].filter(Boolean).join(' · ') || 'Sheet';
  head.append(title);
  if (onOpen && canOpen !== false) {
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn ghost sm';
    open.textContent = 'Open in sheet';
    open.onclick = (e) => { e.preventDefault(); e.stopPropagation(); onOpen(attrs); };
    head.append(open);
  }

  let body;
  let chartInst = null;
  if (mode === 'chart') {
    const chart = (sheet.charts || []).find((c) => c.id === attrs.chartId);
    if (!chart) {
      body = document.createElement('div');
      body.className = 'proj-sheet-embed-missing';
      body.textContent = 'Source deleted';
    } else {
      body = document.createElement('div');
      body.className = 'proj-sheet-embed-chart';
      const canvas = document.createElement('canvas');
      body.append(canvas);
      ensureChart();
      const cfg = chartData(sheet, chart);
      const type = chart.type === 'bar' ? 'bar' : (chart.type === 'area' ? 'line' : (chart.type === 'column' ? 'bar' : chart.type || 'bar'));
      chartInst = new Chart(canvas.getContext('2d'), {
        type,
        data: { labels: cfg.labels, datasets: cfg.datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          indexAxis: chart.type === 'bar' ? 'y' : 'x',
          plugins: {
            legend: { display: chart.legend !== false, position: 'bottom', labels: { boxWidth: 10, font: { family: 'Inter, sans-serif', size: 11 } } },
            title: { display: !!chart.title, text: chart.title || '', font: { family: 'Inter, sans-serif', size: 13, weight: '600' } },
          },
        },
      });
    }
  } else {
    const cap = mode === 'sheet' ? { rows: 50, cols: 20 } : null;
    const range = mode === 'sheet'
      ? ('A1:' + colLetters(Math.max(0, Math.min(19, (sheet.cols || 1) - 1))) + Math.min(50, sheet.rows || 1))
      : (attrs.range || 'A1');
    const g = gridRange(sheet, range, cap);
    body = document.createElement('div');
    body.className = 'proj-sheet-embed-table-wrap';
    const table = document.createElement('table');
    table.className = 'proj-sheet-embed-table';
    const used = g.rows && g.rows.length ? g.rows : [['']];
    used.forEach((row, ri) => {
      const tr = document.createElement('tr');
      row.forEach((cell, ci) => {
        const td = document.createElement(ri === 0 ? 'th' : 'td');
        const raw = cell == null ? '' : String(cell);
        td.textContent = raw.startsWith('=') ? raw : raw;
        const tip = tipFor(raw);
        if (tip) {
          td.setAttribute('data-tip', tip);
          td.title = tip;
        }
        const name = a1(g.x1 + ci, g.y1 + ri);
        const st = sheet.styles && sheet.styles[name];
        if (st) td.setAttribute('style', typeof st === 'string' ? st : '');
        tr.append(td);
      });
      table.append(tr);
    });
    body.append(table);
    if (g.capped || mode === 'sheet') {
      const note = document.createElement('div');
      note.className = 'proj-sheet-embed-note';
      note.textContent = 'Showing up to 50 rows and 20 columns.';
      body.append(note);
    }
  }

  el.replaceChildren(head, body);
  return { chart: chartInst };
}

function colLetters(x) {
  let n = Number(x) + 1, s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
function a1(x, y) { return colLetters(x) + (Number(y) + 1); }

export { asWorkbook, findSheet, parseA1Range, CHART_THEMES };
