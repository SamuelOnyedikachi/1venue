'use strict';

/**
 * Render static WebP thumbnails for project file templates.
 * Uses the local app CSS plus headless Chrome. Run from the repo root
 * while the dev server is up: node scripts/render-template-thumbs.js
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const sharp = require('sharp');
const { TEMPLATES, TEMPLATES_BY_KIND } = require('../src/features/projects/templates');
const { asWorkbook } = require('../src/features/projects/sheet-book');
const { chartSvg } = require('../src/features/projects/chart-svg');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'public/img/templates');
const TMP = path.join(ROOT, 'public/_tpl-thumbs');
const FONT_SRC = '/usr/share/fonts/truetype/sand-box/google/Inter/Inter-VariableFont_opsz,wght.ttf';
const BASE = process.env.PUBLIC_URL || 'http://127.0.0.1:3000';
const CHROME = process.env.CHROME || ['google-chrome-stable', 'google-chrome', 'chromium'].find((c) => {
  try { return spawnSync('which', [c], { encoding: 'utf8' }).status === 0; } catch { return false; }
}) || 'google-chrome';

const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const IDS = Object.values(TEMPLATES_BY_KIND).flat().map((t) => t.id).filter((id) => !ONLY || ONLY.includes(id));

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function colLetter(i) {
  let n = i, s = '';
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s;
}

function styleMap(styles) {
  const map = {};
  if (!styles) return map;
  for (const [k, v] of Object.entries(styles)) map[k.toUpperCase()] = v;
  return map;
}

function looksNumeric(v) {
  return typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v || '').trim());
}

function colIndex(name) {
  let n = 0;
  for (const ch of String(name).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function parseA1(ref) {
  const m = String(ref).toUpperCase().match(/^([A-Z]+)(\d+)$/);
  return m ? { x: colIndex(m[1]), y: Number(m[2]) - 1 } : null;
}
function cellsIn(data, a, b) {
  const A = parseA1(a), B = parseA1(b);
  if (!A || !B) return [];
  const out = [];
  for (let y = Math.min(A.y, B.y); y <= Math.max(A.y, B.y); y++) {
    for (let x = Math.min(A.x, B.x); x <= Math.max(A.x, B.x); x++) {
      out.push(data[y] && data[y][x] != null ? data[y][x] : '');
    }
  }
  return out;
}
function num(v) {
  const n = Number(String(v == null ? '' : v).replace(/[$,]/g, ''));
  return Number.isFinite(n) ? n : 0;
}
function hydrateSheet(sheet) {
  const data = (sheet.data || []).map((r) => (r || []).slice());
  const evalCell = (v) => {
    const s = String(v == null ? '' : v);
    let m = s.match(/^=COUNTIF\(([A-Z]+\d+):([A-Z]+\d+),"([^"]+)"\)$/i);
    if (m) return cellsIn(data, m[1], m[2]).filter((c) => String(c) === m[3]).length;
    m = s.match(/^=COUNTA\(([A-Z]+\d+):([A-Z]+\d+)\)$/i);
    if (m) return cellsIn(data, m[1], m[2]).filter((c) => String(c).trim() && !String(c).startsWith('=')).length;
    m = s.match(/^=SUM\(([A-Z]+\d+):([A-Z]+\d+)\)$/i);
    if (m) return cellsIn(data, m[1], m[2]).reduce((a, c) => a + num(c), 0);
    m = s.match(/^=([A-Z]+\d+)\*([A-Z]+\d+)$/i);
    if (m) return num(data[parseA1(m[1]).y][parseA1(m[1]).x]) * num(data[parseA1(m[2]).y][parseA1(m[2]).x]);
    m = s.match(/^=([A-Z]+\d+)\-([A-Z]+\d+)$/i);
    if (m) return num(data[parseA1(m[1]).y][parseA1(m[1]).x]) - num(data[parseA1(m[2]).y][parseA1(m[2]).x]);
    m = s.match(/^=([A-Z]+\d+)\*(\d+(?:\.\d+)?)\*([A-Z]+\d+)$/i);
    if (m) return num(data[parseA1(m[1]).y][parseA1(m[1]).x]) * Number(m[2]) * num(data[parseA1(m[3]).y][parseA1(m[3]).x]);
    m = s.match(/^=IF\(([A-Z]+\d+)<=([A-Z]+\d+),"([^"]+)","([^"]+)"\)$/i);
    if (m) return num(data[parseA1(m[1]).y][parseA1(m[1]).x]) <= num(data[parseA1(m[2]).y][parseA1(m[2]).x]) ? m[3] : m[4];
    return v;
  };
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < data.length; y++) {
      for (let x = 0; x < (data[y] || []).length; x++) {
        const v = data[y][x];
        if (typeof v === 'string' && v.startsWith('=')) data[y][x] = evalCell(v);
      }
    }
  }
  return { ...sheet, data };
}

function sheetTable(sheet, { maxRows = 10, maxCols = 8 } = {}) {
  sheet = hydrateSheet(sheet);
  const data = sheet.data || [];
  const rows = Math.min(maxRows, Math.max(data.length, 8));
  const cols = Math.min(maxCols, Math.max((data[0] || []).length, sheet.cols || 5, 5));
  const styles = styleMap(sheet.styles);
  let html = '<div class="grid-wrap"><table class="sheet-grid"><thead><tr><th class="rh"></th>';
  for (let c = 0; c < cols; c++) html += `<th>${colLetter(c)}</th>`;
  html += '</tr></thead><tbody>';
  for (let r = 0; r < rows; r++) {
    html += `<tr><th class="rh">${r + 1}</th>`;
    for (let c = 0; c < cols; c++) {
      const name = colLetter(c) + (r + 1);
      const raw = data[r] && data[r][c] != null ? data[r][c] : '';
      const st = styles[name] || '';
      const cls = looksNumeric(raw) ? ' num' : '';
      let shown = raw;
      if (typeof raw === 'number') shown = Number.isInteger(raw) ? String(raw) : String(Math.round(raw * 100) / 100);
      html += `<td class="${cls}" style="${esc(typeof st === 'string' ? st : '')}">${esc(shown)}</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table></div>';
  const charts = sheet.charts || [];
  for (const ch of charts) {
    try {
      const svg = chartSvg(sheet, ch, { width: Math.round(ch.w || 420), height: Math.round(ch.h || 240) });
      const x = Math.max(0, ch.x || 24);
      const y = Math.max(0, ch.y || 200);
      const w = ch.w || 420;
      html += `<div class="chart" style="left:${x}px;top:${y}px;width:${w}px">${svg}</div>`;
    } catch (e) {
      console.warn('chart', sheet.name, e.message);
    }
  }
  return html;
}

function pageShell(kind, inner, extraCss = '') {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"/>
<title>thumb</title>
<link rel="stylesheet" href="${BASE}/css/app.css"/>
<style>
@font-face {
  font-family: Inter;
  src: url('/_tpl-thumbs/Inter.ttf') format('truetype');
  font-weight: 100 900;
  font-style: normal;
  font-display: block;
}
html, body { margin: 0; padding: 0; background: #e8eaef; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
${extraCss}
</style>
</head>
<body class="thumb thumb-${kind}">${inner}
<script>
(async function () {
  try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) {}
})();
</script>
</body></html>`;
}

function docHtml(tpl) {
  return pageShell('doc', `
    <div class="stage">
      <div class="proj-page"><div class="ProseMirror">${tpl.html}</div></div>
    </div>
  `, `
    body { width: 960px; height: 600px; overflow: hidden; }
    .stage { padding: 24px 40px; }
    .proj-page { width: 794px; min-height: 0; height: auto; padding: 48px 52px 36px; margin: 0 auto; }
    .proj-page .ProseMirror { min-height: 0; }
  `);
}

function slidesHtml(tpl) {
  const first = String(tpl.html || '').match(/<section[\s\S]*?<\/section>/i);
  const slide = first ? first[0] : tpl.html;
  return pageShell('slides', `<div class="stage">${slide}</div>`, `
    body { width: 960px; height: 540px; overflow: hidden; background: #e8eaef; }
    .stage { width: 960px; height: 540px; }
    .proj-slide { margin: 0; width: 960px; height: 540px; aspect-ratio: auto; border-radius: 0; box-shadow: none; }
    .proj-slide:not([data-layout="free"]) h1 { font-size: 2.6rem; margin: 0 0 .4em; }
    .proj-slide:not([data-layout="free"]) h2 { font-size: 1.8rem; margin: 0 0 .4em; }
    .proj-slide:not([data-layout="free"]) p, .proj-slide:not([data-layout="free"]) li { font-size: 1.15rem; }
  `);
}

function sheetHtml(tpl) {
  const book = asWorkbook(typeof tpl.json === 'string' ? JSON.parse(tpl.json) : tpl.json);
  const sheet = book.sheets[book.active] || book.sheets[0];
  return pageShell('sheet', `<div class="stage">${sheetTable(sheet)}</div>`, `
    body { width: 960px; height: 600px; overflow: hidden; background: #fff; }
    .stage { position: relative; width: 960px; height: 600px; overflow: hidden; background: #fff; }
    .grid-wrap { padding: 0; }
    .sheet-grid { border-collapse: collapse; font-size: 12px; width: max-content; min-width: 100%; }
    .sheet-grid th, .sheet-grid td {
      border: 1px solid #d1d5db; padding: 4px 8px; height: 24px; white-space: nowrap;
      font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #111;
    }
    .sheet-grid thead th { background: #f3f3f3; font-weight: 600; text-align: center; color: #334155; }
    .sheet-grid .rh, .sheet-grid thead th:first-child {
      width: 40px; min-width: 40px; max-width: 40px; padding: 0; text-align: center;
      background: #f3f3f3; color: #64748b; font-variant-numeric: tabular-nums; font-weight: 600;
    }
    .sheet-grid td { min-width: 88px; background: #fff; }
    .sheet-grid td.num { text-align: right; font-variant-numeric: tabular-nums; }
    .chart { position: absolute; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px;
      box-shadow: 0 8px 28px rgba(15,23,42,.12); overflow: hidden; }
    .chart svg { display: block; width: 100%; height: auto; }
  `);
}

function writePages() {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  if (fs.existsSync(FONT_SRC)) fs.copyFileSync(FONT_SRC, path.join(TMP, 'Inter.ttf'));
  for (const id of IDS) {
    const tpl = TEMPLATES[id];
    if (!tpl) throw new Error('missing template ' + id);
    let html;
    if (tpl.kind === 'doc') html = docHtml(tpl);
    else if (tpl.kind === 'slides') html = slidesHtml(tpl);
    else html = sheetHtml(tpl);
    fs.writeFileSync(path.join(TMP, id + '.html'), html);
  }
}

function screenshot(id) {
  const url = `${BASE}/_tpl-thumbs/${id}.html`;
  const png = path.join(TMP, id + '.png');
  const tpl = TEMPLATES[id];
  const size = tpl.kind === 'slides' ? '960,540' : '960,600';
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=2',
    `--window-size=${size}`,
    '--default-background-color=FFFFFFFF',
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=4000',
    `--screenshot=${png}`,
    url,
  ];
  const r = spawnSync(CHROME, args, { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) {
    throw new Error(`chrome ${id} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(-800)}`);
  }
  if (!fs.existsSync(png)) throw new Error('no screenshot for ' + id);
  return png;
}

async function toWebp(id, png) {
  const out = path.join(OUT, id + '.webp');
  await sharp(png)
    .resize({ width: Number(process.env.THUMB_W) || 480, withoutEnlargement: false })
    .webp({ quality: Number(process.env.THUMB_Q) || 72, effort: 5 })
    .toFile(out);
  const st = fs.statSync(out);
  console.log(id, Math.round(st.size / 1024) + 'KB');
  return st.size;
}

async function main() {
  writePages();
  let total = 0;
  for (const id of IDS) {
    const png = screenshot(id);
    total += await toWebp(id, png);
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('wrote', IDS.length, 'thumbs,', Math.round(total / 1024) + 'KB total, via', CHROME);
}

main().catch((e) => { console.error(e); process.exit(1); });
