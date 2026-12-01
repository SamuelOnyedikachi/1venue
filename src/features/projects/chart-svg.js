'use strict';

const THEMES = {
  default: ['#2563eb', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#0891b2'],
  ocean: ['#0e7490', '#2563eb', '#1d4ed8', '#0369a1', '#155e75', '#0f766e'],
  sunset: ['#ea580c', '#e11d48', '#c026d3', '#f59e0b', '#fb7185', '#f97316'],
  forest: ['#15803d', '#0f766e', '#365314', '#3f6212', '#166534', '#047857'],
  mono: ['#0f172a', '#334155', '#64748b', '#94a3b8', '#1e293b', '#475569'],
};

function parseRange(text) {
  const m = String(text || '').trim().toUpperCase().match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) return null;
  const col = (s) => { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const x1 = col(m[1]), y1 = Number(m[2]) - 1;
  const x2 = m[3] ? col(m[3]) : x1, y2 = m[4] ? Number(m[4]) - 1 : y1;
  return { x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) };
}

function seriesFromSheet(sheet, chart) {
  const r = parseRange(chart.range);
  const data = (sheet && sheet.data) || [];
  if (!r) return { labels: [], series: [], names: [] };
  const rows = [];
  for (let y = r.y1; y <= r.y2; y++) {
    const row = [];
    for (let x = r.x1; x <= r.x2; x++) row.push(data[y] && data[y][x] != null ? data[y][x] : '');
    rows.push(row);
  }
  if (!rows.length) return { labels: [], series: [], names: [] };
  const first = rows[0].map((c) => String(c ?? ''));
  const headerIsText = first.slice(1).some((c) => c && Number.isNaN(Number(String(c).replace(/[$,]/g, ''))));
  if (chart.switchRowsCols) {
    return {
      labels: rows.slice(1).map((row) => String(row[0] ?? '')),
      names: first.slice(1),
      series: first.slice(1).map((_, i) => rows.slice(1).map((row) => Number(String(row[i + 1] ?? '').replace(/[$,]/g, '')) || 0)),
    };
  }
  if (headerIsText || first.some((c) => c && Number.isNaN(Number(String(c).replace(/[$,]/g, ''))))) {
    return {
      labels: rows.slice(1).map((row) => String(row[0] ?? '')),
      names: first.slice(1),
      series: first.slice(1).map((_, i) => rows.slice(1).map((row) => Number(String(row[i + 1] ?? '').replace(/[$,]/g, '')) || 0)),
    };
  }
  return { labels: rows.map((_, i) => String(i + 1)), names: ['Series 1'], series: [rows.map((row) => Number(String(row[0] ?? '').replace(/[$,]/g, '')) || 0)] };
}

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function chartSvg(sheet, chart, { width = 720, height = 420 } = {}) {
  const colors = THEMES[chart.theme] || THEMES.default;
  const { labels, series, names } = seriesFromSheet(sheet, chart);
  const w = width, h = height, pad = 48, plotW = w - pad * 2, plotH = h - pad * 2 - 24;
  const title = esc(chart.title || '');
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
    title ? `<text x="${w / 2}" y="28" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="16" font-weight="600" fill="#0f172a">${title}</text>` : ''];
  const type = chart.type || 'column';
  const max = Math.max(1, ...series.flatMap((s) => s));
  if (type === 'pie' || type === 'doughnut') {
    const values = series[0] || [];
    const total = values.reduce((a, b) => a + b, 0) || 1;
    let a0 = -Math.PI / 2;
    const cx = w / 2, cy = h / 2 + 8, r = Math.min(plotW, plotH) / 2 - 8;
    const r0 = type === 'doughnut' ? r * 0.55 : 0;
    values.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2;
      const x1 = cx + Math.cos(a0) * r, y1 = cy + Math.sin(a0) * r;
      const x2 = cx + Math.cos(a1) * r, y2 = cy + Math.sin(a1) * r;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const ix1 = cx + Math.cos(a0) * r0, iy1 = cy + Math.sin(a0) * r0;
      const ix2 = cx + Math.cos(a1) * r0, iy2 = cy + Math.sin(a1) * r0;
      const d = r0
        ? `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} L ${ix2} ${iy2} A ${r0} ${r0} 0 ${large} 0 ${ix1} ${iy1} Z`
        : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
      parts.push(`<path d="${d}" fill="${colors[i % colors.length]}"/>`);
      a0 = a1;
    });
  } else {
    const n = Math.max(1, labels.length);
    const group = plotW / n;
    series.forEach((s, si) => {
      const color = colors[si % colors.length];
      if (type === 'line' || type === 'area') {
        const pts = s.map((v, i) => {
          const x = pad + group * (i + 0.5);
          const y = pad + 16 + plotH - (v / max) * plotH;
          return [x, y];
        });
        const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0] + ' ' + p[1]).join(' ');
        if (type === 'area' && pts.length) {
          parts.push(`<path d="${line} L ${pts[pts.length - 1][0]} ${pad + 16 + plotH} L ${pts[0][0]} ${pad + 16 + plotH} Z" fill="${color}33"/>`);
        }
        parts.push(`<path d="${line}" fill="none" stroke="${color}" stroke-width="2"/>`);
        pts.forEach((p) => parts.push(`<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="${color}"/>`));
      } else if (type === 'bar') {
        const barH = Math.max(4, (plotH / n) * 0.6 / Math.max(1, series.length));
        s.forEach((v, i) => {
          const bw = (v / max) * plotW;
          const y = pad + 16 + (plotH / n) * i + barH * si + 4;
          parts.push(`<rect x="${pad}" y="${y}" width="${Math.max(0, bw)}" height="${barH}" fill="${color}"/>`);
        });
      } else {
        const bw = (group * 0.7) / Math.max(1, series.length);
        s.forEach((v, i) => {
          const bh = (v / max) * plotH;
          const x = pad + group * i + group * 0.15 + bw * si;
          const y = pad + 16 + plotH - bh;
          parts.push(`<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(0, bh)}" fill="${color}"/>`);
        });
      }
    });
    labels.forEach((lab, i) => {
      const x = pad + group * (i + 0.5);
      parts.push(`<text x="${x}" y="${h - 20}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="10" fill="#64748b">${esc(lab).slice(0, 12)}</text>`);
    });
  }
  if (chart.legend !== false && names && names.length) {
    names.forEach((n, i) => {
      const x = pad + i * 110;
      parts.push(`<rect x="${x}" y="${h - 14}" width="8" height="8" fill="${colors[i % colors.length]}"/><text x="${x + 12}" y="${h - 6}" font-family="Inter, Arial, sans-serif" font-size="10" fill="#334155">${esc(n).slice(0, 16)}</text>`);
    });
  }
  parts.push('</svg>');
  return parts.join('');
}

async function chartPng(sheet, chart, opts = {}) {
  const sharp = require('sharp');
  const svg = chartSvg(sheet, chart, opts);
  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = { chartSvg, chartPng, seriesFromSheet };
