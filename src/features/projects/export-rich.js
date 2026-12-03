'use strict';
/**
 * Formatting-preserving exports for project files.
 *   docs   -> DOCX built from the platform HTML (headings, marks, colours, highlights, sizes, fonts,
 *             alignment, nested lists, task lists, tables with borders/fills/spans, images, links,
 *             page breaks, sheet embeds); PDF = that DOCX rendered by LibreOffice.
 *   slides -> PPTX with backgrounds (gradients rasterised), positioned boxes, shapes, colours, icons
 *             and images; PDF = that PPTX rendered by LibreOffice.
 *   sheets -> PDF = the styled XLSX rendered by LibreOffice (fit to page width).
 * Callers fall back to the older plain exporters when LibreOffice is not installed.
 */
const fs = require('fs');
const path = require('path');
const { parseHtmlTree, styleMap } = require('./ydoc');

const PUBLIC_DIR = path.join(__dirname, '../../../public');

/* ----------------------------------------------------------------- css helpers */
const NAMED = {
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', orange: 'FFA500',
  purple: '800080', gray: '808080', grey: '808080', pink: 'FFC0CB', teal: '008080', navy: '000080', transparent: null,
};
/** CSS colour -> { hex: 'RRGGBB', alpha: 0..1 } or null. */
function parseColor(css) {
  const s = String(css || '').trim().toLowerCase();
  if (!s || s === 'inherit' || s === 'initial' || s === 'currentcolor') return null;
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    const alpha = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { hex: h.slice(0, 6).toUpperCase(), alpha };
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    const hex = [m[1], m[2], m[3]].map((v) => Math.max(0, Math.min(255, Math.round(Number(v)))).toString(16).padStart(2, '0')).join('').toUpperCase();
    let alpha = m[4] == null ? 1 : (String(m[4]).endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]));
    return { hex, alpha: Number.isFinite(alpha) ? alpha : 1 };
  }
  if (Object.prototype.hasOwnProperty.call(NAMED, s)) return NAMED[s] ? { hex: NAMED[s], alpha: 1 } : null;
  return null;
}
/** Colour flattened over a background (default white) -> 'RRGGBB'. */
function solidHex(css, over = 'FFFFFF') {
  const c = parseColor(css);
  if (!c) return null;
  if (c.alpha >= 0.999) return c.hex;
  const a = Math.max(0, c.alpha);
  const mix = (i) => Math.round(parseInt(c.hex.slice(i, i + 2), 16) * a + parseInt(over.slice(i, i + 2), 16) * (1 - a));
  return [0, 2, 4].map((i) => mix(i).toString(16).padStart(2, '0')).join('').toUpperCase();
}
function firstColorIn(css) {
  const m = /(#[0-9a-f]{3,8}|rgba?\([^)]*\))/i.exec(String(css || ''));
  return m ? m[1] : null;
}
/** Length -> px. `unit` context: { w, h } of the container for cqw/%; font px for em. */
function lenPx(v, ctx = {}) {
  const s = String(v == null ? '' : v).trim();
  const m = /^(-?[\d.]+)\s*(px|pt|em|rem|cqw|cqh|%|vw|in|cm|mm)?$/i.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  switch ((m[2] || 'px').toLowerCase()) {
    case 'pt': return n / 0.75;
    case 'em': return n * (ctx.em || 16);
    case 'rem': return n * 16;
    case 'cqw': case 'vw': return (n / 100) * (ctx.w || 960);
    case 'cqh': return (n / 100) * (ctx.h || 540);
    case '%': return (n / 100) * (ctx.pct || ctx.w || 960);
    case 'in': return n * 96;
    case 'cm': return (n * 96) / 2.54;
    case 'mm': return (n * 96) / 25.4;
    default: return n;
  }
}
const isBold = (w) => /bold/i.test(String(w || '')) || Number(w) >= 600;

/* ----------------------------------------------------------------- images */
async function imageBytes(src) {
  const s = String(src || '');
  if (!s || /^(javascript|file):/i.test(s)) return null;
  if (/^data:image\//i.test(s)) {
    const m = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/is.exec(s);
    if (m) return Buffer.from(m[2], 'base64');
    const u = /^data:image\/svg\+xml(?:;charset=[^,]*)?,(.*)$/is.exec(s);
    return u ? Buffer.from(decodeURIComponent(u[1])) : null;
  }
  const local = s.replace(/^https?:\/\/[^/]+/i, '').split('?')[0];
  if (/^\/(img|brand|icons|vendor)\//.test(local)) {
    const p = path.normalize(path.join(PUBLIC_DIR, local));
    if (p.startsWith(PUBLIC_DIR) && fs.existsSync(p)) return fs.readFileSync(p);
  }
  if (/^\/files\//.test(local)) {
    try { const { buf } = await require('../materials/analysis').readStored(local, 8 * 1048576); if (buf && buf.length) return buf; } catch (_) {}
  }
  try {
    let url = s;
    if (!/^https?:\/\//i.test(url)) {
      const base = String(process.env.PUBLIC_URL || '').replace(/\/$/, '');
      if (!base) return null;
      url = base + (url.startsWith('/') ? url : '/' + url);
    }
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 8000);
    try {
      const res = await fetch(url, { signal: ac.signal, redirect: 'follow' });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length < 8e6 ? buf : null;
    } finally { clearTimeout(t); }
  } catch (_) { return null; }
}
/** Any image -> { data: png|jpg buffer, type, width, height } (SVG/WebP/GIF rasterised to PNG). */
async function normImage(buf, { density = 192 } = {}) {
  if (!buf) return null;
  const sharp = require('sharp');
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
  try {
    if (isPng || isJpg) {
      const meta = await sharp(buf).metadata();
      return { data: buf, type: isPng ? 'png' : 'jpg', width: meta.width || 600, height: meta.height || 400 };
    }
    const isSvg = /<svg[\s>]/i.test(buf.slice(0, 2048).toString('utf8'));
    const img = isSvg ? sharp(buf, { density }) : sharp(buf).rotate();
    const out = await img.png().toBuffer({ resolveWithObject: true });
    // SVGs are rasterised sharp (high density) but keep their CSS size for layout.
    const k = isSvg ? 72 / density : 1;
    return { data: out.data, type: 'png', width: Math.max(1, Math.round(out.info.width * k)), height: Math.max(1, Math.round(out.info.height * k)) };
  } catch (_) { return null; }
}

/* ======================================================================= DOCX */
// Page size and margins come from the file's page setup (default A4 portrait, Normal 2.54 cm margins).
const pageSetup = require('./page-setup');
const DEFAULT_PAGE = pageSetup.dims(null);
const CONTENT_PX = Math.floor(DEFAULT_PAGE.px.contentW);
// Calibri is the default face. Old files saved with the previous default (Inter) and Carlito (Calibri's
// metric-compatible stand-in) are written as Calibri so Word uses the real font.
const DOC_FONT = 'Calibri';
const fontName = (css) => {
  const first = String(css || '').split(',')[0].replace(/["']/g, '').trim();
  return !first || /^(inter|carlito|var\(--font\))$/i.test(first) ? DOC_FONT : first;
};

function runFmt(base, node) {
  const f = { ...base };
  const name = node.name;
  const st = styleMap(node.attrs && node.attrs.style);
  if (name === 'strong' || name === 'b') f.bold = true;
  if (name === 'em' || name === 'i') f.italics = true;
  if (name === 'u') f.underline = true;
  if (name === 's' || name === 'strike' || name === 'del') f.strike = true;
  if (name === 'sup') f.sup = true;
  if (name === 'sub') f.sub = true;
  if (name === 'code') { f.font = 'Courier New'; f.shade = f.shade || 'F1F5F9'; }
  if (name === 'mark') {
    const c = node.attrs['data-color'] || st['background-color'] || st.background || '#FEF08A';
    f.shade = solidHex(c) || 'FEF08A';
  }
  if (name === 'a' && node.attrs.href && !/^javascript:/i.test(node.attrs.href)) { f.link = node.attrs.href; f.color = f.color || '2563EB'; f.underline = true; }
  if (st.color) f.color = solidHex(st.color) || f.color;
  const bg = st['background-color'] || (st.background && firstColorIn(st.background));
  if (bg && name !== 'mark') f.shade = solidHex(bg) || f.shade;
  if (st['font-size']) { const px = lenPx(st['font-size'], { em: f.px || 16 }); if (px) f.px = px; }
  if (st['font-family']) f.font = fontName(st['font-family']) || f.font;
  if (st['font-weight']) f.bold = isBold(st['font-weight']) || (f.bold && !/normal|[1-5]00/.test(st['font-weight']));
  if (st['font-style']) f.italics = /italic/.test(st['font-style']);
  if (st['text-decoration'] || st['text-decoration-line']) {
    const d = st['text-decoration'] || st['text-decoration-line'];
    if (/underline/.test(d)) f.underline = true;
    if (/line-through/.test(d)) f.strike = true;
  }
  return f;
}

function docxRun(D, text, f) {
  const o = { text };
  if (f.bold) o.bold = true;
  if (f.italics) o.italics = true;
  if (f.underline) o.underline = {};
  if (f.strike) o.strike = true;
  if (f.sup) o.superScript = true;
  if (f.sub) o.subScript = true;
  if (f.color) o.color = f.color;
  if (f.px) o.size = Math.max(2, Math.round(f.px * 1.5));
  if (f.font) o.font = f.font;
  if (f.shade) o.shading = { type: D.ShadingType.CLEAR, color: 'auto', fill: f.shade };
  return new D.TextRun(o);
}

async function inlineRuns(D, nodes, f, ctx) {
  const out = [];
  for (const n of nodes || []) {
    if (n.text != null) {
      const t = n.text.replace(/\s+/g, ' ');
      if (!t) continue;
      const r = docxRun(D, t, f);
      out.push(f.link ? new D.ExternalHyperlink({ link: f.link, children: [r] }) : r);
      continue;
    }
    if (n.name === 'br') { out.push(new D.TextRun({ text: '', break: 1 })); continue; }
    if (n.name === 'img') { const img = await docxImage(D, n, ctx); if (img) out.push(img); continue; }
    if (n.name === 'label' && n.children.some((c) => c.name === 'input')) continue;
    if (n.name === 'input') continue;
    out.push(...await inlineRuns(D, n.children, runFmt(f, n), ctx));
  }
  return out;
}

async function docxImage(D, node, ctx) {
  const norm = await normImage(await imageBytes(node.attrs.src));
  if (!norm) return new D.TextRun({ text: node.attrs.alt ? `[${node.attrs.alt}]` : '', italics: true, color: '64748B' });
  const st = styleMap(node.attrs.style);
  const contentPx = ctx.contentPx || CONTENT_PX;
  let w = lenPx(node.attrs.width || st.width, { pct: ctx.maxPx || contentPx }) || norm.width;
  const maxW = ctx.maxPx || contentPx;
  if (w > maxW) w = maxW;
  let h = Math.round(norm.height * (w / norm.width));
  // Never taller than the text area of a page either (scale down, keep the aspect ratio).
  const maxH = Math.floor((ctx.contentHPx || DEFAULT_PAGE.px.contentH) - 4);
  if (h > maxH) { w = w * (maxH / h); h = maxH; }
  return new D.ImageRun({ type: norm.type, data: norm.data, transformation: { width: Math.round(w), height: h } });
}

function alignOf(D, node) {
  const a = styleMap(node.attrs && node.attrs.style)['text-align'] || (node.attrs && node.attrs.align);
  return ({ center: D.AlignmentType.CENTER, right: D.AlignmentType.RIGHT, justify: D.AlignmentType.JUSTIFIED, left: D.AlignmentType.LEFT })[String(a || '').toLowerCase()];
}

const HEAD_PX = { h1: 26 / 0.75, h2: 18 / 0.75, h3: 14 / 0.75, h4: 12 / 0.75, h5: 12 / 0.75, h6: 12 / 0.75 };
const isBlockName = (n) => /^(p|h[1-6]|ul|ol|li|table|blockquote|pre|hr|div|section|article|img|figure)$/.test(n || '');

async function docxBlocks(D, nodes, ctx) {
  const out = [];
  let inline = [];
  const flush = async () => {
    if (!inline.length) return;
    const kids = await inlineRuns(D, inline, ctx.fmt || {}, ctx);
    inline = [];
    if (kids.length) out.push(new D.Paragraph({ children: kids, ...(ctx.para || {}) }));
  };
  for (const n of nodes || []) {
    if (n.text != null || !isBlockName(n.name)) {
      if (n.text != null && !n.text.trim() && !inline.length) continue;
      inline.push(n);
      continue;
    }
    await flush();
    out.push(...await docxBlock(D, n, ctx));
  }
  await flush();
  return out;
}

async function docxBlock(D, n, ctx) {
  const name = n.name;
  const attrs = n.attrs || {};
  if (attrs['data-type'] === 'page-break' || /\bproj-page-break\b/.test(attrs.class || '')) {
    return [new D.Paragraph({ children: [new D.PageBreak()] })];
  }
  if (attrs['data-type'] === 'shape') {
    // Objects float in front of the text, anchored to this point: a floating picture in an empty, zero-height paragraph.
    const box = findShapeBox(n);
    if (!box) return [];
    const m = shapeModelOf(box);
    const png = await shapePng(m, '111827');
    const emu = (px) => Math.round(px * 9525);
    const img = new D.ImageRun({
      type: 'png', data: png,
      transformation: { width: Math.max(1, Math.round(m.w)), height: Math.max(1, Math.round(m.h || 2)) },
      floating: {
        horizontalPosition: { relative: D.HorizontalPositionRelativeFrom.COLUMN, offset: emu(m.x) },
        verticalPosition: { relative: D.VerticalPositionRelativeFrom.PARAGRAPH, offset: emu(m.y) },
        wrap: { type: D.TextWrappingType.NONE },
        allowOverlap: true,
        behindDocument: false,
        zIndex: 10 + (m.z || 0),
      },
      altText: { name: m.kind, title: m.kind, description: m.text || m.kind },
    });
    return [new D.Paragraph({ children: [img], spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' } })];
  }
  if (attrs['data-type'] === 'sheet-embed' && ctx.resolveEmbed) {
    const b = await ctx.resolveEmbed({
      kind: 'sheet-embed', fileId: attrs['data-file-id'], sheetId: attrs['data-sheet-id'], range: attrs['data-range'] || 'A1',
      mode: attrs['data-mode'] || 'range', chartId: attrs['data-chart-id'] || '',
    });
    if (b && b.kind === 'img-bytes' && b.bytes) {
      const w = Math.min(ctx.contentPx || CONTENT_PX, 640);
      return [new D.Paragraph({ children: [new D.ImageRun({ type: 'png', data: b.bytes, transformation: { width: w, height: Math.round((b.height || 500) * (w / (b.width || 900))) } })] })];
    }
    if (b && b.kind === 'table') {
      const html = '<table>' + b.rows.map((r, i) => '<tr>' + r.map((c) => `<${i ? 'td' : 'th'}>${String(c).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</${i ? 'td' : 'th'}>`).join('') + '</tr>').join('') + '</table>';
      return docxBlocks(D, parseHtmlTree(html).children, ctx);
    }
    return [new D.Paragraph({ children: [new D.TextRun({ text: (b && b.text) || 'Embedded sheet', italics: true, color: '64748B' })] })];
  }
  if (/^h[1-6]$/.test(name)) {
    const lvl = Number(name[1]);
    const f = { ...(ctx.fmt || {}), bold: true, px: HEAD_PX[name] };
    return [new D.Paragraph({
      heading: D.HeadingLevel['HEADING_' + Math.min(6, lvl)],
      alignment: alignOf(D, n),
      spacing: { before: lvl === 1 ? 0 : 260, after: 120, line: 288 },
      children: await inlineRuns(D, n.children, f, ctx),
    })];
  }
  if (name === 'p') {
    const kids = await inlineRuns(D, n.children, ctx.fmt || {}, ctx);
    return [new D.Paragraph({ alignment: alignOf(D, n), children: kids, ...(ctx.para || {}) })];
  }
  if (name === 'ul' || name === 'ol') {
    const task = attrs['data-type'] === 'taskList';
    const level = ctx.listLevel == null ? 0 : ctx.listLevel + 1;
    const instance = name === 'ol' ? (ctx.counter.n += 1) : 0;
    const out = [];
    for (const li of n.children.filter((c) => c.name === 'li')) {
      const checked = li.attrs['data-checked'] === 'true';
      let first = true;
      const items = li.children.flatMap((c) => (c.name === 'div' || c.name === 'label' ? c.children : [c]));
      const nested = items.filter((c) => c.name === 'ul' || c.name === 'ol');
      const body = items.filter((c) => !(c.name === 'ul' || c.name === 'ol'));
      const groups = body.some((c) => isBlockName(c.name)) ? body.filter((c) => isBlockName(c.name)) : [{ name: 'p', attrs: {}, children: body }];
      for (const g of groups) {
        const kids = g.name === 'p' || /^h[1-6]$/.test(g.name) ? await inlineRuns(D, g.children, ctx.fmt || {}, ctx) : await inlineRuns(D, [g], ctx.fmt || {}, ctx);
        if (task && first) kids.unshift(new D.TextRun({ text: checked ? '☑ ' : '☐ ' }));
        const para = { children: kids, spacing: { after: 60 } };
        if (task) para.indent = { left: 360 * (level + 1) };
        else if (first) para.numbering = { reference: name === 'ol' ? 'num' : 'bullet', level: Math.min(8, level), ...(name === 'ol' ? { instance } : {}) };
        else para.indent = { left: 720 * (level + 1) };
        out.push(new D.Paragraph(para));
        first = false;
      }
      for (const sub of nested) out.push(...await docxBlock(D, sub, { ...ctx, listLevel: level }));
    }
    return out;
  }
  if (name === 'blockquote') {
    return docxBlocks(D, n.children, {
      ...ctx,
      fmt: { ...(ctx.fmt || {}), color: '334155' },
      para: { indent: { left: 360 }, border: { left: { style: D.BorderStyle.SINGLE, size: 18, color: 'CBD5E1', space: 10 } } },
    });
  }
  if (name === 'pre') {
    const text = textOf(n);
    return text.split('\n').map((line) => new D.Paragraph({ shading: { type: D.ShadingType.CLEAR, color: 'auto', fill: 'F1F5F9' }, spacing: { after: 0 }, children: [new D.TextRun({ text: line || ' ', font: 'Courier New', size: 20 })] }));
  }
  if (name === 'hr') return [new D.Paragraph({ border: { bottom: { style: D.BorderStyle.SINGLE, size: 6, color: 'CBD5E1', space: 1 } }, spacing: { before: 240, after: 240 } })];
  if (name === 'img') return [new D.Paragraph({ alignment: alignOf(D, n), children: [await docxImage(D, n, ctx)] })];
  if (name === 'table') return [await docxTable(D, n, ctx), new D.Paragraph({ spacing: { after: 120 }, children: [] })];
  if (name === 'li') return docxBlocks(D, n.children, ctx);
  return docxBlocks(D, n.children, ctx);
}

function textOf(n) {
  if (n.text != null) return n.text;
  if (n.name === 'br') return '\n';
  return (n.children || []).map(textOf).join('');
}

async function docxTable(D, table, ctx) {
  const rows = [];
  const walk = (node) => { for (const c of node.children || []) { if (c.name === 'tr') rows.push(c); else if (/^(thead|tbody|tfoot)$/.test(c.name)) walk(c); } };
  walk(table);
  const cols = Math.max(1, ...rows.map((r) => r.children.filter((c) => c.name === 'td' || c.name === 'th').reduce((s, c) => s + (Number(c.attrs.colspan) || 1), 0)));
  const total = ctx.contentTw || DEFAULT_PAGE.twips.contentW;
  const colgroup = (table.children.find((c) => c.name === 'colgroup') || { children: [] }).children.map((c) => lenPx(styleMap(c.attrs.style).width || c.attrs.width) || 0);
  const firstRowW = (rows[0] ? rows[0].children.filter((c) => c.name === 'td' || c.name === 'th') : []).flatMap((c) => String(c.attrs.colwidth || '').split(',').map(Number).filter(Boolean));
  const pxW = colgroup.length === cols && colgroup.every(Boolean) ? colgroup : firstRowW.length === cols ? firstRowW : null;
  const widths = pxW ? pxW.map((w) => Math.round((w / pxW.reduce((a, b) => a + b, 0)) * total)) : Array.from({ length: cols }, () => Math.floor(total / cols));
  const border = { style: D.BorderStyle.SINGLE, size: 6, color: 'CBD5E1' };
  const trs = [];
  for (const tr of rows) {
    const cells = [];
    let col = 0;
    for (const c of tr.children.filter((x) => x.name === 'td' || x.name === 'th')) {
      const span = Number(c.attrs.colspan) || 1;
      const st = styleMap(c.attrs.style);
      const fill = solidHex(st['background-color'] || (st.background && firstColorIn(st.background))) || (c.name === 'th' ? 'F1F5F9' : null);
      const w = widths.slice(col, col + span).reduce((a, b) => a + b, 0);
      col += span;
      let kids = await docxBlocks(D, c.children, { ...ctx, fmt: { ...(ctx.fmt || {}), ...(c.name === 'th' ? { bold: true } : {}) }, para: { spacing: { after: 0 } }, maxPx: Math.round((w / 1440) * 96) - 12 });
      if (!kids.length) kids = [new D.Paragraph({ children: [] })];
      const cell = {
        children: kids,
        width: { size: w, type: D.WidthType.DXA },
        margins: { top: 60, bottom: 60, left: 100, right: 100 },
        borders: { top: border, bottom: border, left: border, right: border },
      };
      if (span > 1) cell.columnSpan = span;
      if (Number(c.attrs.rowspan) > 1) cell.rowSpan = Number(c.attrs.rowspan);
      if (fill) cell.shading = { type: D.ShadingType.CLEAR, color: 'auto', fill };
      const va = st['vertical-align'];
      if (va) cell.verticalAlign = va === 'middle' ? D.VerticalAlign.CENTER : va === 'bottom' ? D.VerticalAlign.BOTTOM : D.VerticalAlign.TOP;
      cells.push(new D.TableCell(cell));
    }
    // Rows never split across pages, and a leading all-<th> row repeats at the top of each page (like the editor).
    const isHead = trs.length === 0 && tr.children.some((c) => c.name === 'th') && tr.children.every((c) => c.name !== 'td');
    if (cells.length) trs.push(new D.TableRow({ children: cells, cantSplit: true, ...(isHead ? { tableHeader: true } : {}) }));
  }
  if (!trs.length) trs.push(new D.TableRow({ children: [new D.TableCell({ children: [new D.Paragraph({ children: [] })] })] }));
  return new D.Table({ rows: trs, width: { size: total, type: D.WidthType.DXA }, columnWidths: widths, layout: D.TableLayoutType.FIXED });
}

async function richDocx(project, { resolveEmbed } = {}) {
  const D = require('docx');
  const html = project.latestSnapshotHtml || project.html || '';
  const tree = parseHtmlTree(html);
  const pg = pageSetup.dims(project.pageSetup);
  const ctx = { counter: { n: 0 }, resolveEmbed, contentPx: Math.floor(pg.px.contentW), contentHPx: pg.px.contentH, contentTw: pg.twips.contentW };
  let children = await docxBlocks(D, tree.children, ctx);
  if (!children.length) {
    children = String(project.latestSnapshotText || project.text || '').split('\n').map((line) => new D.Paragraph({ children: [new D.TextRun(line)] }));
  }
  const bulletChars = ['•', '◦', '▪', '•', '◦', '▪', '•', '◦', '▪'];
  const numFmts = [D.LevelFormat.DECIMAL, D.LevelFormat.LOWER_LETTER, D.LevelFormat.LOWER_ROMAN, D.LevelFormat.DECIMAL, D.LevelFormat.LOWER_LETTER, D.LevelFormat.LOWER_ROMAN, D.LevelFormat.DECIMAL, D.LevelFormat.LOWER_LETTER, D.LevelFormat.LOWER_ROMAN];
  const lvl = (i, format, text) => ({ level: i, format, text, alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 720 * (i + 1), hanging: 360 } } } });
  const page = pageSetup.dims(project.pageSetup);
  const heading = (id, name, pt) => ({ id, name, basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: pt * 2, bold: true, color: '1A1A1A', font: DOC_FONT }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } });
  const doc = new D.Document({
    title: project.title || 'Document',
    creator: '1venue',
    styles: {
      // Calibri 11 pt, 1.15 line spacing, 8 pt after: the Word defaults (and the editor's).
      default: { document: { run: { font: DOC_FONT, size: 22, color: '1A1A1A' }, paragraph: { spacing: { after: 160, line: 276 } } } },
      paragraphStyles: [heading('Heading1', 'Heading 1', 26), heading('Heading2', 'Heading 2', 18), heading('Heading3', 'Heading 3', 14), heading('Heading4', 'Heading 4', 12), heading('Heading5', 'Heading 5', 12), heading('Heading6', 'Heading 6', 12)],
    },
    numbering: {
      config: [
        { reference: 'bullet', levels: bulletChars.map((c, i) => lvl(i, D.LevelFormat.BULLET, c)) },
        { reference: 'num', levels: numFmts.map((f, i) => lvl(i, f, `%${i + 1}.`)) },
      ],
    },
    sections: [{
      properties: { page: {
        // docx expects portrait width/height plus an orientation flag; it swaps them for landscape.
        size: page.setup.orientation === 'landscape'
          ? { width: page.twips.h, height: page.twips.w, orientation: D.PageOrientation.LANDSCAPE }
          : { width: page.twips.w, height: page.twips.h, orientation: D.PageOrientation.PORTRAIT },
        margin: { top: page.twips.top, bottom: page.twips.bottom, left: page.twips.left, right: page.twips.right, header: 708, footer: 708, gutter: 0 },
      } },
      children,
    }],
  });
  return Buffer.from(await D.Packer.toBuffer(doc));
}

/* ======================================================================= PPTX */
const SLIDE = { wIn: 13.333, hIn: 7.5, wPx: 960, hPx: 540 };
const pxIn = (px) => (px / SLIDE.wPx) * SLIDE.wIn;
const THEMES = { light: { bg: 'FFFFFF', fg: '111111' }, dark: { bg: '0F172A', fg: 'F8FAFC' }, accent: { bg: '1E3A8A', fg: 'EFF6FF' }, muted: { bg: 'F1F5F9', fg: '0F172A' } };

/** CSS linear-gradient(...) -> SVG <linearGradient> (angle + stops), or null. */
function gradientSvg(css, w, h, { rx = 0 } = {}) {
  const m = /linear-gradient\((.*)\)\s*$/is.exec(String(css || '').trim());
  if (!m) return null;
  const parts = []; let depth = 0, cur = '';
  for (const ch of m[1]) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { parts.push(cur.trim()); cur = ''; } else cur += ch; }
  if (cur.trim()) parts.push(cur.trim());
  let angle = 180;
  if (/^-?[\d.]+deg$/.test(parts[0])) angle = parseFloat(parts.shift());
  else if (/^to /.test(parts[0])) { const d = parts.shift(); angle = /right/.test(d) ? 90 : /left/.test(d) ? 270 : /top/.test(d) ? 0 : 180; }
  const stops = parts.map((p, i) => {
    const c = firstColorIn(p) || p.split(/\s+/)[0];
    const col = parseColor(c) || { hex: '000000', alpha: 1 };
    const pos = /([\d.]+)%\s*$/.exec(p);
    return `<stop offset="${pos ? pos[1] : Math.round((i / Math.max(1, parts.length - 1)) * 100)}%" stop-color="#${col.hex}" stop-opacity="${col.alpha}"/>`;
  });
  const rad = ((angle - 90) * Math.PI) / 180;
  const x = Math.cos(rad) / 2, y = Math.sin(rad) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="${0.5 - x}" y1="${0.5 - y}" x2="${0.5 + x}" y2="${0.5 + y}">${stops.join('')}</linearGradient></defs><rect width="${w}" height="${h}" rx="${rx}" ry="${rx}" fill="url(#g)"/></svg>`;
}
async function svgPng(svg) {
  return require('sharp')(Buffer.from(svg), { density: 96 }).png().toBuffer();
}
const shapesCore = require('./shapes');
/** The object model stored on a shape box (data-* attributes + its text with <br> line breaks). */
function shapeModelOf(box) {
  const textNode = (box.children || []).find((c) => c.attrs && /\bproj-shape-text\b/.test(c.attrs.class || ''));
  const textOfShape = (n) => (n.text != null ? n.text : n.name === 'br' ? '\n' : (n.children || []).map(textOfShape).join(''));
  return shapesCore.fromDataAttrs((k) => (box.attrs || {})[k], textNode ? textOfShape(textNode) : '');
}
const isShapeBox = (n) => !!(n && n.attrs && n.attrs['data-kind'] && /\bproj-shape\b/.test(n.attrs.class || ''));
const findShapeBox = (n) => (isShapeBox(n) ? n : ((n && n.children) || []).map(findShapeBox).find(Boolean) || null);
async function shapePng(m, textColor) {
  return require('sharp')(Buffer.from(shapesCore.standaloneSvg(m, { scale: 2, textColor })), { density: 96 }).png().toBuffer();
}
const b64 = (buf, type = 'png') => `image/${type};base64,` + Buffer.from(buf).toString('base64');

/** An absolutely positioned element (a free-layout slide box), at any nesting depth. */
const isAbs = (n) => !!(n && n.attrs && (n.attrs['data-type'] === 'slide-box' || /position\s*:\s*absolute/i.test(n.attrs.style || '')));
const BLOCKISH = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'section', 'article', 'header', 'footer', 'figure', 'figcaption', 'dl', 'dt', 'dd', 'pre']);
const hasText = (n) => n.text != null ? !!n.text.trim() : (n.children || []).some((c) => !isAbs(c) && hasText(c));

function pptRuns(nodes, f) {
  const out = [];
  for (const n of nodes || []) {
    if (n.text == null && isAbs(n)) continue;
    if (n.text != null) {
      const t = n.text.replace(/\s+/g, ' ');
      if (!t) continue;
      const o = {};
      if (f.bold) o.bold = true;
      if (f.italics) o.italic = true;
      if (f.underline) o.underline = { style: 'sng' };
      if (f.strike) o.strike = 'sngStrike';
      if (f.color) o.color = f.color;
      if (f.px) o.fontSize = Math.round(f.px * 10) / 10;
      if (f.font) o.fontFace = f.font;
      if (f.shade) o.highlight = f.shade;
      if (f.link) o.hyperlink = { url: f.link };
      out.push({ text: t, options: o });
      continue;
    }
    if (n.name === 'br') { out.push({ text: '', options: { breakLine: true } }); continue; }
    out.push(...pptRuns(n.children, runFmt(f, n)));
  }
  return out;
}

/** Box content -> runs, with a paragraph break after each block child (div / p / li ...) so nothing runs together. */
function boxRuns(nodes, f, bullet) {
  const out = [];
  const endPara = () => { if (out.length && !out[out.length - 1].options.breakLine) out[out.length - 1].options = { ...out[out.length - 1].options, breakLine: true }; };
  for (const n of nodes || []) {
    if (n.text == null && isAbs(n)) continue;
    if (n.text == null && (n.name === 'ul' || n.name === 'ol')) {
      const items = (n.children || []).filter((c) => c.name === 'li');
      items.forEach((li, i) => {
        const sub = boxRuns(li.children, runFmt(f, li), n.name === 'ol' ? `${i + 1}. ` : '• ');
        if (sub.length) { endPara(); out.push(...sub); endPara(); }
      });
      continue;
    }
    if (n.text == null && n.name && BLOCKISH.has(n.name)) {
      const sub = boxRuns(n.children, runFmt(f, n), '');
      if (!sub.length) continue;
      endPara();
      out.push(...sub); endPara();
      continue;
    }
    out.push(...pptRuns([n], f));
  }
  // Whitespace between block elements isn't content: drop it at paragraph starts and ends.
  for (let i = out.length - 1; i >= 0; i--) {
    const r = out[i];
    if (r.text.trim() === '' && !r.options.breakLine && (i === 0 || out[i - 1].options.breakLine || i === out.length - 1)) out.splice(i, 1);
  }
  if (bullet && out.length) out.unshift({ text: bullet, options: { ...(out[0].options || {}), bold: false } });
  return out;
}

async function slideFromSection(pres, sec, theme) {
  const slide = pres.addSlide();
  const a = sec.attrs || {};
  const T = THEMES[theme] || THEMES.light;
  const bg = a['data-bg'] || styleMap(a.style).background || styleMap(a.style)['background-color'] || '';
  let bgHex = T.bg;
  if (/gradient/i.test(bg)) {
    const svg = gradientSvg(bg, 1600, 900);
    if (svg) slide.background = { data: b64(await svgPng(svg)) };
    const c = firstColorIn(bg); if (c) bgHex = solidHex(c) || bgHex;
  } else if (bg) {
    bgHex = solidHex(firstColorIn(bg) || bg) || T.bg;
    slide.background = { color: bgHex };
  } else slide.background = { color: T.bg };
  const layout = a['data-layout'] || 'title-body';
  // Free-layout boxes can sit at any depth (wrapper divs, groups): collect every absolutely positioned element.
  const boxes = [];
  const gather = (nodes) => { for (const c of nodes || []) { if (c.text != null) continue; if (isAbs(c)) boxes.push(c); else gather(c.children); } };
  gather(sec.children);
  const secColor = solidHex(styleMap(a.style).color);
  const baseColor = secColor || T.fg;
  if (layout === 'free' || boxes.length) {
    for (const b of boxes) await addBox(pres, slide, b, baseColor, { x: 0, y: 0, w: SLIDE.wPx, h: SLIDE.hPx, px: 16 });
    // Loose text beside the boxes (not positioned) still belongs on the slide.
    const loose = sec.children.filter((c) => !isAbs(c) && hasText(c) && !(c.children || []).some(isAbs));
    if (!loose.length) return slide;
    sec = { ...sec, children: loose };
  }
  // Flow layouts (title / title-body / two-col): same metrics as the editor slide at 960px.
  const padX = 52, padY = 48;
  const items = [];
  for (const n of sec.children) {
    if (n.text != null && !n.text.trim()) continue;
    const tag = n.name || 'p';
    const px = /^h[1-6]$/.test(tag) ? HEAD_PX[tag] : 16;
    if (tag === 'ul' || tag === 'ol') {
      n.children.filter((c) => c.name === 'li').forEach((li, i) => items.push({ runs: [{ text: tag === 'ol' ? `${i + 1}. ` : '• ', options: { color: baseColor, fontSize: 16 } }, ...pptRuns(li.children, { color: baseColor, px: 16 })], px: 16 }));
      continue;
    }
    if (tag === 'img') { items.push({ img: n }); continue; }
    if (tag === 'table') { items.push({ table: n }); continue; }
    const runs = pptRuns(n.children || [n], { color: baseColor, px, bold: /^h[1-6]$/.test(tag) });
    if (runs.length) items.push({ runs, px, align: styleMap(n.attrs && n.attrs.style)['text-align'] });
  }
  const textItems = items.filter((i) => i.runs);
  const paras = [];
  for (const it of textItems) {
    it.runs.forEach((r, i) => { if (i === it.runs.length - 1) r.options = { ...r.options, breakLine: true }; });
    paras.push(...it.runs.map((r) => ({ text: r.text, options: { ...r.options, paraSpaceAfter: Math.round(it.px * 0.5), align: layout === 'title' ? 'center' : (it.align || 'left') } })));
  }
  if (paras.length) {
    slide.addText(paras, {
      x: pxIn(padX), y: pxIn(padY), w: pxIn(SLIDE.wPx - padX * 2), h: pxIn(SLIDE.hPx - padY * 2),
      valign: layout === 'title' ? 'middle' : 'top', fontFace: DOC_FONT, margin: 0,
    });
  }
  for (const it of items.filter((i) => i.img)) {
    const norm = await normImage(await imageBytes(it.img.attrs.src));
    if (norm) { const w = Math.min(6, (norm.width / 96)); slide.addImage({ data: b64(norm.data, norm.type), x: (SLIDE.wIn - w) / 2, y: 3.4, w, h: w * (norm.height / norm.width) }); }
  }
  return slide;
}

async function addBox(pres, slide, b, baseColor, parent = { x: 0, y: 0, w: SLIDE.wPx, h: SLIDE.hPx, px: 16 }) {
  if (isShapeBox(b)) return addShapeObject(pres, slide, shapeModelOf(b), baseColor);
  const st = styleMap(b.attrs.style);
  // cqw/cqh are relative to the slide; % and em relative to the parent box and its font size.
  const ctxW = { w: SLIDE.wPx, h: SLIDE.hPx, pct: parent.w, em: parent.px };
  const ctxH = { w: SLIDE.wPx, h: SLIDE.hPx, pct: parent.h, em: parent.px };
  const x = parent.x + (lenPx(st.left, ctxW) || 0), y = parent.y + (lenPx(st.top, ctxH) || 0);
  const w = lenPx(st.width, ctxW) || (parent.w - (x - parent.x) > 40 ? Math.min(parent.w - (x - parent.x), 400) : 200), h = lenPx(st.height, ctxH) || 60;
  const geo = { x: pxIn(x), y: pxIn(y), w: pxIn(w), h: pxIn(h) };
  const ownPx = lenPx(st['font-size'], ctxW) || (/^h[1-6]$/.test(b.name) ? { h1: 40, h2: 32, h3: 24, h4: 20, h5: 17, h6: 16 }[b.name] : parent.px);
  const self = { x, y, w, h, px: ownPx };
  const nested = () => (async () => { for (const c of (function find(nodes) { const o = []; for (const n of nodes || []) { if (n.text != null) continue; if (isAbs(n)) o.push(n); else o.push(...find(n.children)); } return o; })(b.children)) await addBox(pres, slide, c, solidHex(st.color) || baseColor, self); })();
  const radius = lenPx(String(st['border-radius'] || '').split(/\s+/)[0], ctxW) || 0;
  if (b.name === 'img') {
    const norm = await normImage(await imageBytes(b.attrs.src));
    if (norm) {
      const r = norm.width / norm.height; const br = w / h;
      const iw = r > br ? w : h * r; const ih = r > br ? w / r : h;   // object-fit: contain
      slide.addImage({ data: b64(norm.data, norm.type), x: pxIn(x + (w - iw) / 2), y: pxIn(y + (h - ih) / 2), w: pxIn(iw), h: pxIn(ih) });
    }
    return;
  }
  const bgCss = st.background || st['background-color'] || '';
  const border = /^([\d.]+)(px|cqw)?\s+(solid|dashed|dotted)\s+(.+)$/i.exec(String(st.border || '').trim());
  const line = border ? { color: solidHex(border[4]) || 'CBD5E1', width: Math.max(0.5, (lenPx(border[1] + (border[2] || 'px'), ctxW) || 1) * 0.75), dashType: border[3] === 'dashed' ? 'dash' : border[3] === 'dotted' ? 'sysDot' : 'solid' } : null;
  const runs = boxRuns(b.children, {
    color: solidHex(st.color) || baseColor,
    px: ownPx,
    bold: isBold(st['font-weight']) || /^h[1-6]$/.test(b.name),
    italics: /italic/.test(st['font-style'] || ''),
    font: st['font-family'] ? st['font-family'].split(',')[0].replace(/["']/g, '').trim() : undefined,
  }, '');
  if (runs.length) delete runs[runs.length - 1].options.breakLine;
  const textOpts = {
    ...geo, margin: 0, valign: 'top', fontFace: DOC_FONT,
    align: ({ center: 'center', right: 'right', justify: 'justify' })[st['text-align']] || 'left',
    lineSpacingMultiple: Number(st['line-height']) > 0 && Number(st['line-height']) < 4 ? Number(st['line-height']) : 1.2,
  };
  if (st['letter-spacing']) { const ls = lenPx(st['letter-spacing'], { em: ownPx }); if (ls) textOpts.charSpacing = Math.round(ls * 0.75 * 10) / 10; }
  if (st['text-transform'] === 'uppercase') runs.forEach((r) => { r.text = r.text.toUpperCase(); });
  if (/gradient/i.test(bgCss)) {
    const svg = gradientSvg(bgCss, Math.max(2, Math.round(w * 2)), Math.max(2, Math.round(h * 2)), { rx: radius * 2 });
    if (svg) slide.addImage({ data: b64(await svgPng(svg)), ...geo });
  } else if (bgCss || line) {
    const c = parseColor(firstColorIn(bgCss) || bgCss);
    const shape = radius >= Math.min(w, h) / 2 - 0.5 && Math.abs(w - h) < 1 ? pres.ShapeType.ellipse : radius > 0 ? pres.ShapeType.roundRect : pres.ShapeType.rect;
    const opts = { ...geo, line: line || { type: 'none' } };
    if (c) opts.fill = { color: c.hex, transparency: Math.round((1 - c.alpha) * 100) };
    else opts.fill = { type: 'none' };
    if (shape === pres.ShapeType.roundRect) opts.rectRadius = Math.min(0.5, radius / Math.min(w, h));
    slide.addShape(shape, opts);
  }
  if (runs.length) slide.addText(runs, textOpts);
  await nested();
}

/** A slide object -> a native PowerPoint shape (text inside the shape where it has any). */
function addShapeObject(pres, slide, m, baseColor) {
  const k = shapesCore.KINDS.find((x) => x.id === m.kind) || {};
  const hex = (c) => (c && c !== 'none' && c !== 'transparent' ? solidHex(c) : null);
  let geo = { x: pxIn(m.x), y: pxIn(m.y), w: pxIn(m.w), h: pxIn(m.h) };
  if (shapesCore.isLine(m.kind)) {
    const color = hex(m.stroke) || '334155';
    if (m.h < 24) geo = { ...geo, y: pxIn(m.y + m.h / 2), h: 0 };
    else if (m.w < 24) geo = { ...geo, x: pxIn(m.x + m.w / 2), w: 0 };
    const line = { color, width: Math.max(0.5, m.sw || 2) };
    if (m.kind === 'arrow') line[m.flip && m.h < 24 ? 'beginArrowType' : 'endArrowType'] = 'triangle';
    slide.addShape(pres.ShapeType.line, { ...geo, line, flipV: !!m.flip && m.h >= 24 && m.w >= 24 });
    return;
  }
  const fill = hex(m.fill);
  const stroke = m.sw > 0 ? hex(m.stroke) : null;
  const opts = {
    ...geo,
    shape: k.ppt ? pres.ShapeType[k.ppt] : pres.ShapeType.rect,
    fill: fill ? { color: fill } : { type: 'none' },
    line: stroke ? { color: stroke, width: Math.max(0.25, m.sw) } : { type: 'none' },
    fontFace: 'Inter', fontSize: Math.round(m.fs * 10) / 10, color: hex(m.color) || baseColor || '111111',
    bold: !!m.bold, italic: !!m.italic, align: m.align, valign: m.valign === 'middle' ? 'middle' : m.valign,
    margin: 4,
  };
  if (m.kind === 'round') opts.rectRadius = 0.18 * Math.min(geo.w, geo.h);
  const text = m.text ? m.text.split('\n').map((t, i, a) => ({ text: t, options: i < a.length - 1 ? { breakLine: true } : {} })) : '';
  slide.addText(text, opts);
}

async function richPptx(project) {
  const PptxGenJS = require('pptxgenjs');
  const pres = new PptxGenJS();
  pres.defineLayout({ name: 'WIDE', width: SLIDE.wIn, height: SLIDE.hIn });
  pres.layout = 'WIDE';
  pres.title = project.title || 'Slides';
  const tree = parseHtmlTree(project.html || '');
  const sections = [];
  const collect = (node) => { for (const c of node.children || []) { if (c.name === 'section' || (c.attrs && /\bproj-slide\b/.test(c.attrs.class || ''))) sections.push(c); else if (c.children) collect(c); } };
  collect(tree);
  if (!sections.length) sections.push({ name: 'section', attrs: { 'data-layout': 'title-body' }, children: tree.children });
  for (const sec of sections) await slideFromSection(pres, sec, project.theme || 'light');
  return fixRunParagraphProps(Buffer.from(await pres.write({ outputType: 'nodebuffer' })));
}

/** pptxgenjs repeats <a:pPr> before every run of a multi-run paragraph; the schema allows it only first, and PowerPoint
 *  may offer to "repair" such files. Keep the first one per paragraph and drop the rest. */
async function fixRunParagraphProps(buf) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(buf);
  const re = /(<\/a:r>)<a:pPr\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/a:pPr>)/g;
  let changed = false;
  for (const name of Object.keys(zip.files)) {
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
    const xml = await zip.file(name).async('string');
    const fixed = xml.replace(re, '$1');
    if (fixed !== xml) { zip.file(name, fixed); changed = true; }
  }
  return changed ? Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })) : buf;
}

/* ======================================================================= PDF */
async function officePdf(buf, ext) {
  return require('../../venue/pptx').officeBufferToPdf(buf, ext);
}

module.exports = { richDocx, richPptx, officePdf, parseColor, solidHex, lenPx, gradientSvg, imageBytes, normImage };
