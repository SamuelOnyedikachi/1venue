/**
 * Word documents and spreadsheets shared in a meeting (content type "doc").
 * The presenter's file is extracted once on the server (materials/extract.js), turned into a small
 * paged JSON document and saved to storage like slide images. Everyone fetches that JSON through
 * GET /api/convert/doc (same origin, so R2 CORS never matters) and the presenter's page and scroll
 * position are synced over the existing content-update channel.
 *   text  pages of ~2,200 characters, split on paragraph boundaries (DOCX, DOC, PDF text)
 *   table header + rows, 50 rows a page (CSV, XLSX, XLS)
 */
const ROWS_PER_PAGE = 50;
const MAX_ROWS = 2000;
const MAX_COLS = 40;
const MAX_CELL = 2000; // full cell text: the viewer wraps instead of cutting off
const CHARS_PER_PAGE = 2200;
const MAX_PAGES = 120;

function textPages(text) {
  const paras = String(text || '').replace(/\r/g, '').split(/\n{2,}|\n(?=\s*[-•*]\s)/).map((p) => p.trim()).filter(Boolean);
  const pages = []; let cur = '';
  for (let p of paras) {
    while (p.length > CHARS_PER_PAGE) { if (cur) { pages.push(cur); cur = ''; } pages.push(p.slice(0, CHARS_PER_PAGE)); p = p.slice(CHARS_PER_PAGE); }
    if (cur && cur.length + p.length + 2 > CHARS_PER_PAGE) { pages.push(cur); cur = ''; }
    cur = cur ? `${cur}\n\n${p}` : p;
    if (pages.length >= MAX_PAGES) break;
  }
  if (cur && pages.length < MAX_PAGES) pages.push(cur);
  return pages.length ? pages : ['(This document has no readable text)'];
}
/** extract() output -> { v, kind, title, pageCount, pages | header+rows+rowsPerPage } */
function buildDoc(x, title, { colWidths = null } = {}) {
  if (x.rows) {
    const width = Math.min(MAX_COLS, Math.max(0, ...x.rows.slice(0, MAX_ROWS + 1).map((r) => (r || []).length)));
    const header = Array.from({ length: Math.max(1, width) }, (_, i) => String((x.rows[0] || [])[i] || `Column ${i + 1}`).slice(0, 200));
    const rows = x.rows.slice(1, MAX_ROWS + 1).map((r) => header.map((_, i) => String((r || [])[i] ?? '').slice(0, MAX_CELL)));
    const widths = Array.isArray(colWidths) ? header.map((_, i) => (Number(colWidths[i]) > 0 ? Math.min(120, Math.round(Number(colWidths[i]))) : null)) : null;
    return { v: 1, kind: 'table', title, header, rows, colWidths: widths, rowsPerPage: ROWS_PER_PAGE, totalRows: Math.max(0, x.rows.length - 1), sheets: x.sheets || [], pageCount: Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE)) };
  }
  const pages = textPages(x.text);
  return { v: 1, kind: 'text', title, pages, pageCount: pages.length };
}
const DOC_TYPES = new Set(['docx', 'doc', 'csv', 'xlsx', 'xls', 'pdf']);

/** Strip anything executable from converter HTML (mammoth output is already tag-limited). */
function safeHtml(html) {
  return String(html || '')
    .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
}
/** Formatted HTML (DOCX via mammoth) -> pages of top-level blocks, weighted by text/images/rows. */
function htmlPages(html) {
  const blocks = String(html || '').match(/<(h[1-6]|p|ul|ol|table|blockquote|pre|figure|div)\b[\s\S]*?<\/\1>|<img\b[^>]*>|<hr\b[^>]*>/gi) || [];
  const pages = []; let cur = ''; let weight = 0;
  for (const b of blocks) {
    const text = b.replace(/<[^>]+>/g, '').length;
    const w = text + (b.match(/<img\b/gi) || []).length * 900 + (b.match(/<tr\b/gi) || []).length * 60 + (/^<h[1-3]/i.test(b) ? 120 : 0);
    if (cur && weight + w > CHARS_PER_PAGE) { pages.push(cur); cur = ''; weight = 0; }
    cur += b; weight += w;
    if (pages.length >= MAX_PAGES) break;
  }
  if (cur && pages.length < MAX_PAGES) pages.push(cur);
  return pages.length ? pages : ['<p>(This document has no readable text)</p>'];
}
async function docxHtmlDoc(buf, title) {
  const mammoth = require('mammoth');
  const r = await mammoth.convertToHtml({ buffer: buf }, {
    styleMap: ["p[style-name='Title'] => h1.doc-title:fresh", "p[style-name='Subtitle'] => p.doc-subtitle:fresh", "r[style-name='Strong'] => strong", 'u => u', 'strike => s'],
    convertImage: mammoth.images.imgElement((image) => image.read('base64').then((data) => (data.length > 900000 ? { src: '', alt: 'Image too large to show' } : { src: `data:${image.contentType};base64,${data}` }))),
  });
  const pages = htmlPages(safeHtml(r.value));
  return { v: 1, kind: 'html', title, pages, pageCount: pages.length };
}

module.exports = { buildDoc, textPages, htmlPages, safeHtml, docxHtmlDoc, DOC_TYPES, ROWS_PER_PAGE };
