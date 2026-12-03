const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');
const sheetCsv = require('./sheet-csv');
const sheetXlsx = require('./sheet-xlsx');
const sheetBook = require('./sheet-book');
const chartSvg = require('./chart-svg');
const filesApi = require('./files');

const FONT_DIR = path.join(__dirname, '../../../assets/fonts');

function strip(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '');
}

function decode(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
}

function innerText(html) {
  return decode(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '));
}

function attr(tag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag || '');
  return m ? (m[1] || m[2] || m[3] || '') : '';
}

function parseTable(html) {
  const rows = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRe.exec(html))) {
    const cells = [];
    const cellRe = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let c;
    while ((c = cellRe.exec(tr[1]))) cells.push(innerText(c[2]));
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function blocksFromHtml(html) {
  const src = strip(html);
  const blocks = [];
  const re = /<table\b[\s\S]*?<\/table>|<img\b[^>]*>|<(ul|ol)\b([^>]*)>([\s\S]*?)<\/\1>|<((h[1-6])|p|blockquote|pre)\b[^>]*>([\s\S]*?)<\/\5>|<hr\b[^>]*\/?>|<div\b[^>]*data-type="page-break"[^>]*>[\s\S]*?<\/div>|<div\b[^>]*data-type="sheet-embed"[^>]*>[\s\S]*?<\/div>/gi;
  let m, last = 0;
  const flushText = (raw) => {
    const text = innerText(raw);
    if (text) blocks.push({ kind: 'p', text });
  };
  while ((m = re.exec(src))) {
    flushText(src.slice(last, m.index));
    last = m.index + m[0].length;
    const full = m[0];
    if (/^<table\b/i.test(full)) {
      const rows = parseTable(full);
      if (rows.length) blocks.push({ kind: 'table', rows });
      continue;
    }
    if (/^<img\b/i.test(full)) {
      const srcUrl = attr(full, 'src');
      const alt = innerText(attr(full, 'alt') || '');
      if (srcUrl) blocks.push({ kind: 'img', src: srcUrl, alt });
      continue;
    }
    if (/data-type="sheet-embed"/i.test(full)) {
      blocks.push({
        kind: 'sheet-embed',
        fileId: attr(full, 'data-file-id'),
        sheetId: attr(full, 'data-sheet-id'),
        range: attr(full, 'data-range') || 'A1',
        mode: attr(full, 'data-mode') || 'range',
        chartId: attr(full, 'data-chart-id') || '',
      });
      continue;
    }
    if (/^<(ul|ol)\b/i.test(full)) {
      const ordered = /^<ol\b/i.test(full);
      const task = /data-type\s*=\s*["']taskList["']/i.test(full);
      const itemRe = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
      let li, n = 1;
      while ((li = itemRe.exec(m[3] || ''))) {
        const text = innerText(li[2]);
        if (!text) continue;
        if (task) {
          const checked = /data-checked\s*=\s*["']true["']/i.test(li[1] || '');
          blocks.push({ kind: 'task', text, checked });
        } else if (ordered) {
          blocks.push({ kind: 'li', text: `${n}. ${text}` });
          n += 1;
        } else {
          blocks.push({ kind: 'li', text });
        }
      }
      continue;
    }
    if (/^<hr\b/i.test(full) || /data-type="page-break"/i.test(full)) {
      blocks.push({ kind: 'hr', text: '' });
      continue;
    }
    const tag = (m[5] || 'p').toLowerCase();
    const text = innerText(m[6] || '');
    if (text) blocks.push({ kind: tag, text });
  }
  flushText(src.slice(last));
  return blocks.filter((b) => b.kind === 'hr' || b.kind === 'table' || b.kind === 'img' || b.kind === 'sheet-embed' || b.text);
}

async function loadFont(doc, file, fallback) {
  try {
    const bytes = fs.readFileSync(path.join(FONT_DIR, file));
    return await doc.embedFont(bytes, { subset: true });
  } catch (_) {
    return fallback;
  }
}

function safeText(font, text) {
  const raw = String(text || '');
  if (!raw) return '';
  try {
    if (typeof font.encodeText === 'function') font.encodeText(raw);
    return raw;
  } catch (_) {
    return [...raw].map((ch) => {
      try {
        if (typeof font.encodeText === 'function') font.encodeText(ch);
        return ch;
      } catch {
        return ch === '—' || ch === '–' ? '-' : (ch === '“' || ch === '”' || ch === '„' ? '"' : (ch === '‘' || ch === '’' ? "'" : '?'));
      }
    }).join('');
  }
}

function wrap(text, font, size, maxW) {
  const words = String(text || '').split(/(\s+)/);
  const lines = [];
  let line = '';
  const width = (s) => font.widthOfTextAtSize(s, size);
  const pushChunks = (word) => {
    if (width(word) <= maxW) { line = word; return; }
    let chunk = '';
    for (const ch of word) {
      if (chunk && width(chunk + ch) > maxW) { lines.push(chunk); chunk = ch; }
      else chunk += ch;
    }
    line = chunk;
  };
  for (const w of words) {
    if (!w) continue;
    const next = line + w;
    if (line && width(next) > maxW) {
      lines.push(line.replace(/\s+$/, ''));
      if (/^\s+$/.test(w)) line = '';
      else pushChunks(w.replace(/^\s+/, ''));
    } else line = next;
  }
  if (line.trim()) lines.push(line.replace(/\s+$/, ''));
  return lines.length ? lines : [''];
}

function isPng(buf) { return buf && buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47; }
function isJpg(buf) { return buf && buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff; }

function absUrl(src) {
  if (!src) return null;
  if (/^data:/i.test(src) || /^https?:\/\//i.test(src)) return src;
  try {
    const { siteUrl } = require('../../config');
    const base = String(siteUrl && siteUrl() || process.env.PUBLIC_URL || '').replace(/\/$/, '');
    if (!base) return src.startsWith('/') ? src : null;
    return base + (src.startsWith('/') ? src : `/${src}`);
  } catch (_) {
    return src.startsWith('http') ? src : null;
  }
}

async function fetchImageBytes(src) {
  if (!src || /^file:/i.test(src) || /^javascript:/i.test(src)) return null;
  if (/^data:/i.test(src)) {
    const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/s.exec(src);
    if (!m) return null;
    const buf = Buffer.from(m[1], 'base64');
    return buf.length && buf.length < 8_000_000 ? buf : null;
  }
  const url = absUrl(src);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 8000);
  try {
    const res = await fetch(url, { signal: ac.signal, redirect: 'follow' });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length && buf.length < 8_000_000 ? buf : null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function embedImage(doc, src) {
  const raw = await fetchImageBytes(src);
  if (!raw) return null;
  try {
    if (isPng(raw)) return await doc.embedPng(raw);
    if (isJpg(raw)) return await doc.embedJpg(raw);
  } catch (_) { /* convert below */ }
  try {
    const sharp = require('sharp');
    const png = await sharp(raw).rotate().png().toBuffer();
    return await doc.embedPng(png);
  } catch (_) {
    return null;
  }
}

async function toPdf(project) {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  let regular = helv, bold = helvBold;
  try {
    const fontkit = require('@pdf-lib/fontkit');
    doc.registerFontkit(fontkit);
    regular = await loadFont(doc, 'SourceSans3-Regular.ttf', helv);
    bold = await loadFont(doc, 'SourceSans3-Semibold.ttf', helvBold);
  } catch (_) { /* standard fonts still work for basic Latin */ }

  const pageW = 595.28, pageH = 841.89;
  const margin = 64;
  const maxW = pageW - margin * 2;
  let page = doc.addPage([pageW, pageH]);
  let y = pageH - margin;

  const rgbInk = rgb(0.12, 0.14, 0.18);
  const rgbMuted = rgb(0.4, 0.42, 0.48);
  const rgbLine = rgb(0.8, 0.82, 0.86);
  const rgbHead = rgb(0.95, 0.96, 0.97);

  function ensure(h) {
    if (y - h < margin) {
      page = doc.addPage([pageW, pageH]);
      y = pageH - margin;
    }
  }

  function drawLines(lines, { font, size, color, indent = 0, gap = 6 }) {
    const lh = size + 5;
    const width = maxW - indent;
    for (const line of lines) {
      const safe = safeText(font, line);
      ensure(lh + 2);
      try { page.drawText(safe, { x: margin + indent, y: y - size, size, font, color }); } catch (_) {}
      y -= lh;
    }
    y -= gap;
  }

  const titleLines = wrap(safeText(bold, project.title || 'Untitled'), bold, 22, maxW);
  drawLines(titleLines, { font: bold, size: 22, color: rgbInk, gap: 8 });
  ensure(12);
  page.drawLine({ start: { x: margin, y }, end: { x: pageW - margin, y }, thickness: 0.6, color: rgbLine });
  y -= 18;

  const sizes = { h1: 18, h2: 15, h3: 13.5, h4: 12.5, h5: 12, h6: 11.5, p: 11, li: 11, task: 11, blockquote: 11, pre: 10 };

  async function drawTable(rows) {
    if (!rows.length) return;
    const cols = Math.max(...rows.map((r) => r.length));
    const colW = maxW / cols;
    const size = 10;
    const pad = 4;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const isHead = r === 0;
      const font = isHead ? bold : regular;
      const cellLines = [];
      let rowH = size + pad * 2;
      for (let c = 0; c < cols; c++) {
        const lines = wrap(safeText(font, row[c] || ''), font, size, colW - pad * 2);
        cellLines.push(lines);
        rowH = Math.max(rowH, lines.length * (size + 3) + pad * 2);
      }
      ensure(rowH + 2);
      const top = y;
      const bottom = y - rowH;
      if (isHead) {
        page.drawRectangle({ x: margin, y: bottom, width: maxW, height: rowH, color: rgbHead });
      }
      for (let c = 0; c <= cols; c++) {
        const x = margin + c * colW;
        page.drawLine({ start: { x, y: top }, end: { x, y: bottom }, thickness: 0.4, color: rgbLine });
      }
      page.drawLine({ start: { x: margin, y: top }, end: { x: margin + maxW, y: top }, thickness: 0.4, color: rgbLine });
      page.drawLine({ start: { x: margin, y: bottom }, end: { x: margin + maxW, y: bottom }, thickness: 0.4, color: rgbLine });
      for (let c = 0; c < cols; c++) {
        let ty = top - pad - size;
        for (const line of cellLines[c]) {
          try { page.drawText(line, { x: margin + c * colW + pad, y: ty, size, font, color: rgbInk }); } catch (_) {}
          ty -= size + 3;
        }
      }
      y = bottom;
    }
    y -= 10;
  }

  async function drawImage(block) {
    const img = await embedImage(doc, block.src);
    if (!img) {
      if (block.alt) drawLines(wrap(`[Image: ${block.alt}]`, regular, 10, maxW), { font: regular, size: 10, color: rgbMuted, gap: 8 });
      return;
    }
    const maxH = 280;
    let w = img.width, h = img.height;
    if (w > maxW) { h = h * (maxW / w); w = maxW; }
    if (h > maxH) { w = w * (maxH / h); h = maxH; }
    ensure(h + 12);
    try { page.drawImage(img, { x: margin, y: y - h, width: w, height: h }); } catch (_) {}
    y -= h + 10;
  }

  const { ImageRun, Media } = require('docx');
  for (const b of await expandBlocks(project, blocksFromHtml(project.latestSnapshotHtml || project.html || ''))) {
    if (b.kind === 'hr') {
      ensure(16);
      y -= 6;
      page.drawLine({ start: { x: margin, y }, end: { x: pageW - margin, y }, thickness: 0.5, color: rgbLine });
      y -= 12;
      continue;
    }
    if (b.kind === 'table') { await drawTable(b.rows); continue; }
    if (b.kind === 'img') { await drawImage(b); continue; }
    const size = sizes[b.kind] || 11;
    const font = /^h[1-3]$/.test(b.kind) ? bold : regular;
    let prefix = '';
    if (b.kind === 'li' && !/^\d+\.\s/.test(b.text)) prefix = '• ';
    if (b.kind === 'task') prefix = b.checked ? '☑ ' : '☐ ';
    if (b.kind === 'blockquote') prefix = '  ';
    const color = b.kind === 'blockquote' ? rgbMuted : rgbInk;
    const indent = b.kind === 'li' || b.kind === 'task' || b.kind === 'blockquote' ? 12 : 0;
    const lines = wrap(safeText(font, prefix + b.text), font, size, maxW - indent);
    drawLines(lines, { font, size, color, indent, gap: 6 });
  }

  const bytes = await doc.save();
  return Buffer.from(bytes);
}


async function workbookForFile(file) {
  if (!file) return null;
  try {
    const Y = require('yjs');
    const buf = await filesApi.loadFileDocument(file.id);
    if (buf) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.isBuffer(buf) ? new Uint8Array(buf) : new Uint8Array(Buffer.from(buf)));
      const book = sheetBook.readWorkbookFromY(doc);
      if (book && book.sheets && book.sheets.length) return book;
    }
  } catch (_) {}
  if (file.json) return sheetBook.asWorkbook(file.json);
  return null;
}

function findExportFile(project, fileId) {
  const list = (project && project.files) || [];
  return list.find((f) => String(f.id) === String(fileId)) || null;
}

function pickSheet(book, sheetId) {
  if (!book || !book.sheets) return null;
  return book.sheets.find((s) => String(s.id) === String(sheetId)) || book.sheets[book.active] || book.sheets[0] || null;
}

async function resolveEmbedBlock(project, b) {
  const file = findExportFile(project, b.fileId);
  if (!file) return { kind: 'p', text: 'Source deleted' };
  const book = await workbookForFile(file);
  if (!book) return { kind: 'p', text: 'Source deleted' };
  const sheet = pickSheet(book, b.sheetId);
  if (!sheet) return { kind: 'p', text: 'Source deleted' };
  if ((b.mode === 'chart' || b.chartId) && b.chartId) {
    const chart = (sheet.charts || []).find((c) => String(c.id) === String(b.chartId));
    if (!chart) return { kind: 'p', text: 'Source deleted' };
    try {
      const png = await chartSvg.chartPng(sheet, chart, { width: 900, height: 500 });
      return { kind: 'img-bytes', bytes: png, alt: chart.title || 'Chart', width: 900, height: 500 };
    } catch (_) {
      return { kind: 'p', text: chart.title || 'Chart' };
    }
  }
  const cap = b.mode === 'sheet' ? { rows: 50, cols: 20 } : null;
  const range = b.mode === 'sheet' ? 'A1:T50' : (b.range || 'A1');
  const g = sheetBook.gridRange(sheet, range, cap);
  const rows = (g.rows && g.rows.length) ? g.rows.map((r) => r.map((c) => (c == null ? '' : String(c)))) : [['']];
  return { kind: 'table', rows };
}

async function expandBlocks(project, blocks) {
  const out = [];
  for (const b of blocks || []) {
    if (b.kind === 'sheet-embed') out.push(await resolveEmbedBlock(project, b));
    else out.push(b);
  }
  return out;
}

function toMarkdown(project) {
  const Turndown = require('turndown');
  const td = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  td.addRule('pageBreak', {
    filter: (n) => (n.classList && n.classList.contains('proj-page-break')) || (n.getAttribute && n.getAttribute('data-type') === 'page-break'),
    replacement: () => '\n\n---\n\n',
  });
  // GitHub-flavoured extras so formatting survives: strike, underline, highlight, task lists, tables.
  td.addRule('strike', { filter: ['s', 'del', 'strike'], replacement: (c) => (c.trim() ? `~~${c}~~` : c) });
  td.addRule('underline', { filter: ['u'], replacement: (c) => (c.trim() ? `<u>${c}</u>` : c) });
  td.addRule('mark', { filter: ['mark'], replacement: (c) => (c.trim() ? `<mark>${c}</mark>` : c) });
  td.addRule('colour', {
    filter: (n) => n.nodeName === 'SPAN' && /color\s*:/i.test(n.getAttribute('style') || ''),
    replacement: (c, n) => (c.trim() ? `<span style="${String(n.getAttribute('style')).replace(/"/g, "'")}">${c}</span>` : c),
  });
  td.addRule('taskItem', {
    filter: (n) => n.nodeName === 'LI' && n.hasAttribute && n.hasAttribute('data-checked'),
    replacement: (c, n) => `- [${n.getAttribute('data-checked') === 'true' ? 'x' : ' '}] ${c.replace(/^\s+|\s+$/g, '').replace(/\n+/g, ' ')}\n`,
  });
  td.addRule('table', {
    filter: ['table'],
    replacement: (_c, n) => {
      const rows = Array.from(n.querySelectorAll('tr')).map((tr) => Array.from(tr.children).flatMap((cell) => {
        const text = td.turndown(cell.innerHTML || '').replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim();
        const span = Math.max(1, Number(cell.getAttribute('colspan')) || 1);
        return [text, ...Array(span - 1).fill('')];
      }));
      if (!rows.length) return '';
      const cols = Math.max(...rows.map((r) => r.length));
      const line = (r) => '| ' + Array.from({ length: cols }, (_, i) => r[i] || '').join(' | ') + ' |';
      return '\n\n' + [line(rows[0]), '| ' + Array(cols).fill('---').join(' | ') + ' |', ...rows.slice(1).map(line)].join('\n') + '\n\n';
    },
  });
  const body = td.turndown(project.latestSnapshotHtml || project.html || '') || (project.latestSnapshotText || '');
  const title = project.title || 'Untitled';
  return `# ${title}\n\n${body}\n`;
}

async function toDocx(project) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, BorderStyle, Table, TableRow, TableCell, WidthType, CheckBox } = require('docx');
  const children = [
    new Paragraph({ text: project.title || 'Untitled', heading: HeadingLevel.TITLE }),
  ];
  const level = { h1: HeadingLevel.HEADING_1, h2: HeadingLevel.HEADING_2, h3: HeadingLevel.HEADING_3, h4: HeadingLevel.HEADING_4, h5: HeadingLevel.HEADING_5, h6: HeadingLevel.HEADING_6 };
  for (const b of blocksFromHtml(project.latestSnapshotHtml || project.html || '')) {
    if (b.kind === 'hr') {
      children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CCCCCC' } }, spacing: { after: 200 } }));
      continue;
    }
    if (b.kind === 'table' && b.rows && b.rows.length) {
      const cols = Math.max(...b.rows.map((r) => r.length));
      const width = Math.floor(9026 / cols);
      children.push(new Table({
        width: { size: 9026, type: WidthType.DXA },
        rows: b.rows.map((row, i) => new TableRow({
          children: Array.from({ length: cols }, (_, c) => new TableCell({
            children: [new Paragraph({ children: [new TextRun({ text: row[c] || '', bold: i === 0 })] })],
            width: { size: width, type: WidthType.DXA },
          })),
        })),
      }));
      children.push(new Paragraph({ text: '' }));
      continue;
    }
    if (b.kind === 'img-bytes' && b.bytes) {
      try {
        const w = 540;
        const h = Math.round((b.height || 500) * (w / (b.width || 900)));
        children.push(new Paragraph({
          children: [new ImageRun({ type: 'png', data: b.bytes, transformation: { width: w, height: h } })],
        }));
        children.push(new Paragraph({ text: '' }));
      } catch (_) {
        children.push(new Paragraph({ children: [new TextRun({ text: b.alt || 'Chart', italics: true, color: '555555' })] }));
      }
      continue;
    }
    if (b.kind === 'img') {
      children.push(new Paragraph({ children: [new TextRun({ text: b.alt ? `[Image: ${b.alt}]` : '[Image]', italics: true, color: '555555' })] }));
      continue;
    }
    if (b.kind === 'task') {
      try {
        children.push(new Paragraph({ children: [new CheckBox({ checked: !!b.checked }), new TextRun({ text: ' ' + b.text })] }));
      } catch (_) {
        children.push(new Paragraph({ text: `${b.checked ? '[x]' : '[ ]'} ${b.text}` }));
      }
      continue;
    }
    if (level[b.kind]) {
      children.push(new Paragraph({ text: b.text, heading: level[b.kind] }));
      continue;
    }
    if (b.kind === 'li') {
      children.push(new Paragraph({ text: b.text.replace(/^\d+\.\s/, ''), bullet: { level: 0 } }));
      continue;
    }
    if (b.kind === 'blockquote') {
      children.push(new Paragraph({ children: [new TextRun({ text: b.text, italics: true, color: '555555' })] }));
      continue;
    }
    children.push(new Paragraph({ children: [new TextRun({ text: b.text || '' })] }));
  }
  if (children.length === 1 && (project.latestSnapshotText || '')) {
    for (const line of String(project.latestSnapshotText).split('\n')) {
      children.push(new Paragraph({ text: line }));
    }
  }
  const pg = require('./page-setup').dims(project.pageSetup);
  const land = pg.setup.orientation === 'landscape';
  const doc = new Document({
    styles: { default: { document: { run: { font: 'Calibri', size: 22 }, paragraph: { spacing: { after: 160, line: 276 } } } } },
    sections: [{ properties: { page: {
      size: { width: land ? pg.twips.h : pg.twips.w, height: land ? pg.twips.w : pg.twips.h, orientation: land ? 'landscape' : 'portrait' },
      margin: { top: pg.twips.top, right: pg.twips.right, bottom: pg.twips.bottom, left: pg.twips.left },
    } }, children }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

function slugName(title, ext) {
  const s = String(title || 'project').toLowerCase().replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'project';
  return `${s}.${ext}`;
}

function slideChunks(html) {
  const src = String(html || '');
  const re = /<(section|div)\b[^>]*(?:data-type=["']slide["']|class=["'][^"']*proj-slide)[^>]*>([\s\S]*?)<\/\1>/gi;
  const chunks = [];
  let m;
  while ((m = re.exec(src))) chunks.push(m[0]);
  return chunks.length ? chunks : [src];
}

async function toSlidesPdf(project) {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  let regular = helv, bold = helvBold;
  try {
    const fontkit = require('@pdf-lib/fontkit');
    doc.registerFontkit(fontkit);
    regular = await loadFont(doc, 'SourceSans3-Regular.ttf', helv);
    bold = await loadFont(doc, 'SourceSans3-Semibold.ttf', helvBold);
  } catch (_) {}
  const pageW = 960, pageH = 540;
  const margin = 48;
  const maxW = pageW - margin * 2;
  const ink = rgb(0.12, 0.14, 0.18);
  const muted = rgb(0.4, 0.42, 0.48);
  const chunks = slideChunks(project.html || '');
  function wrap(font, size, text) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      const width = font.widthOfTextAtSize(safeText(font, next), size);
      if (width > maxW && cur) { lines.push(cur); cur = w; }
      else cur = next;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  }
  function safeText(font, line) {
    try { font.widthOfTextAtSize(line, 12); return line; } catch (_) {
      return String(line || '').replace(/[^\x00-\xff]/g, '?');
    }
  }
  for (const chunk of chunks) {
    const page = doc.addPage([pageW, pageH]);
    let y = pageH - margin;
    const blocks = blocksFromHtml(chunk);
    for (const b of blocks) {
      const isHead = b.kind && /^h[1-6]$/.test(b.kind);
      const size = b.kind === 'h1' ? 32 : b.kind === 'h2' ? 24 : b.kind === 'h3' ? 18 : 14;
      const font = isHead ? bold : regular;
      const lines = wrap(font, size, b.text || (b.kind === 'table' && b.rows ? b.rows.map((r) => r.join('  ')).join('\n') : ''));
      for (const line of lines) {
        if (y < margin + size) break;
        try { page.drawText(safeText(font, line), { x: margin, y: y - size, size, font, color: isHead ? ink : ink }); } catch (_) {}
        y -= size + 8;
      }
      y -= 8;
    }
    if (!blocks.length) {
      const text = innerText(chunk);
      if (text) {
        try { page.drawText(safeText(regular, text).slice(0, 500), { x: margin, y: y - 16, size: 16, font: regular, color: muted }); } catch (_) {}
      }
    }
  }
  if (!chunks.length) doc.addPage([pageW, pageH]);
  return Buffer.from(await doc.save());
}


async function toPptx(project) {
  const PptxGenJS = require('pptxgenjs');
  const pres = new PptxGenJS();
  pres.defineLayout({ name: 'WIDE', width: 13.333, height: 7.5 });
  pres.layout = 'WIDE';
  const chunks = slideChunks(project.html || '');
  const list = chunks.length ? chunks : [''];
  for (const chunk of list) {
    const slide = pres.addSlide();
    const theme = project.theme || 'light';
    if (theme === 'dark') slide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 7.5, fill: { color: '0F172A' } });
    else if (theme === 'accent') slide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 7.5, fill: { color: '1E3A8A' } });
    const color = theme === 'dark' || theme === 'accent' ? 'F8FAFC' : '111827';
    const blocks = await expandBlocks(project, blocksFromHtml(chunk));
    let y = 0.7;
    if (!blocks.length) {
      const text = innerText(chunk);
      if (text) slide.addText(text.slice(0, 2000), { x: 0.7, y, w: 12, h: 1, fontSize: 20, color });
      continue;
    }
    for (const b of blocks) {
      if (b.kind === 'img-bytes' && b.bytes) {
        const h = 3.2;
        if (y + h > 7.1) break;
        try { slide.addImage({ data: 'image/png;base64,' + Buffer.from(b.bytes).toString('base64'), x: 0.7, y, w: 8, h }); } catch (_) {}
        y += h + 0.15;
        continue;
      }
      if (b.kind === 'table' && b.rows && b.rows.length) {
        const h = Math.min(3.4, 0.3 + b.rows.length * 0.28);
        if (y + h > 7.1) break;
        try {
          slide.addTable(b.rows.map((r) => r.map((c) => ({ text: String(c || ''), options: { fontSize: 11, color } }))), { x: 0.7, y, w: 12, h, border: [{ pt: 0.5, color: 'CBD5E1' }] });
        } catch (_) {
          slide.addText(b.rows.map((r) => r.join('  ')).join('\n').slice(0, 2000), { x: 0.7, y, w: 12, h, fontSize: 12, color });
        }
        y += h + 0.15;
        continue;
      }
      const text = b.text || '';
      if (!text) continue;
      const size = b.kind === 'h1' ? 36 : b.kind === 'h2' ? 24 : b.kind === 'h3' ? 18 : 16;
      const h = b.kind === 'h1' ? 1.1 : 0.55;
      if (y + h > 7.1) break;
      slide.addText(String(text).slice(0, 2000), { x: 0.7, y, w: 12, h, fontSize: size, color, bold: /^h[1-3]$/.test(b.kind || '') });
      y += h + 0.1;
    }
  }
  const out = await pres.write('nodebuffer');
  return Buffer.from(out);
}

const rich = require('./export-rich');
const richLog = (what, e) => { try { console.warn('[projects] rich export fallback', what, e && (e.message || e)); } catch (_) {} };

/** Formatting-preserving exports, each with the older plain exporter as a fallback. */
async function docxOf(project) {
  try { return await rich.richDocx(project, { resolveEmbed: (b) => resolveEmbedBlock(project, b) }); } catch (e) { richLog('docx', e); return toDocx(project); }
}
async function docPdfOf(project) {
  try { return await rich.officePdf(await rich.richDocx(project, { resolveEmbed: (b) => resolveEmbedBlock(project, b) }), 'docx'); } catch (e) { richLog('doc pdf', e); return toPdf(project); }
}
async function pptxOf(project) {
  try { return await rich.richPptx(project); } catch (e) { richLog('pptx', e); return toPptx(project); }
}
async function slidesPdfOf(project) {
  try { return await rich.officePdf(await rich.richPptx(project), 'pptx'); } catch (e) { richLog('slides pdf', e); return toSlidesPdf(project); }
}
async function sheetPdfOf(project) {
  try { return await rich.officePdf(await sheetXlsx.toXlsx(project.json != null ? project.json : '', project.title, project.pageSetup), 'xlsx'); } catch (e) { richLog('sheet pdf', e); return toPdf(project); }
}

async function exportOneFile(file, projectTitle, siblings) {
  const pack = {
    title: file.title || projectTitle,
    html: file.html || '',
    text: file.text || '',
    json: file.json || '',
    kind: file.kind,
    theme: file.theme,
    pageSetup: file.pageSetup,
    files: siblings || [],
  };
  if (file.kind === 'sheet') {
    const xlsx = await sheetXlsx.toXlsx(pack.json, pack.title, pack.pageSetup);
    const csv = Buffer.from(sheetCsv.sheetToText(pack.json), 'utf8');
    return [
      { name: slugName(pack.title, 'xlsx'), raw: xlsx },
      { name: slugName(pack.title, 'csv'), raw: csv },
    ];
  }
  if (file.kind === 'slides') {
    const parts = [{ name: slugName(pack.title, 'pdf'), raw: await slidesPdfOf(pack) }];
    try { parts.push({ name: slugName(pack.title, 'pptx'), raw: await pptxOf(pack) }); } catch (_) {}
    return parts;
  }
  const parts = [
    { name: slugName(pack.title, 'pdf'), raw: await docPdfOf(pack) },
    { name: slugName(pack.title, 'docx'), raw: await docxOf(pack) },
  ];
  return parts;
}

async function toProjectZip(project) {
  const JSZip = require('jszip');
  const zip = new JSZip();
  const folder = zip.folder(slugName(project.title, 'zip').replace(/\.zip$/, '') || 'project');
  const list = project.files && project.files.length
    ? project.files
    : [{ title: project.title, html: project.html, text: project.text, json: project.json, kind: project.kind || 'doc', theme: project.theme }];
  const used = new Set();
  for (const file of list) {
    if (file.deletedAt) continue;
    const parts = await exportOneFile(file, project.title, list);
    for (const part of parts) {
      let name = part.name;
      if (used.has(name)) {
        const i = name.lastIndexOf('.');
        name = (i >= 0 ? name.slice(0, i) : name) + '-' + (file.id || used.size) + (i >= 0 ? name.slice(i) : '');
      }
      used.add(name);
      folder.file(name, part.raw);
    }
  }
  const raw = await zip.generateAsync({ type: 'nodebuffer' });
  return Buffer.from(raw);
}

async function exportProject(project, format) {
  const fmt = String(format || 'pdf').toLowerCase();
  // Only the zip bundles several files; every other format writes the one file it was given.
  if (fmt !== 'zip' && project.files && project.files.length) project = { ...project, singleFile: true };
  try {
    if (fmt === 'csv') {
      const json = project.json != null ? project.json : '';
      const raw = Buffer.from(sheetCsv.sheetToText(json), 'utf8');
      return { raw, type: 'text/csv; charset=utf-8', filename: slugName(project.title, 'csv') };
    }
    if (fmt === 'xlsx' || fmt === 'xls') {
      const raw = await sheetXlsx.toXlsx(project.json != null ? project.json : '', project.title, project.pageSetup);
      return { raw, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: slugName(project.title, 'xlsx') };
    }
    if (fmt === 'pptx' || fmt === 'ppt') {
      const raw = await pptxOf(project);
      return { raw, type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', filename: slugName(project.title, 'pptx') };
    }
    if (fmt === 'zip') {
      const raw = await toProjectZip(project);
      return { raw, type: 'application/zip', filename: slugName(project.title, 'zip') };
    }
    if (fmt === 'md' || fmt === 'markdown') {
      const raw = Buffer.from(toMarkdown(project), 'utf8');
      return { raw, type: 'text/markdown; charset=utf-8', filename: slugName(project.title, 'md') };
    }
    if (fmt === 'docx' || fmt === 'doc' || fmt === 'word') {
      const raw = await docxOf(project);
      return { raw, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename: slugName(project.title, 'docx') };
    }
    if ((fmt === 'pdf' || fmt === 'slides') && project.kind === 'slides') {
      const raw = await slidesPdfOf(project);
      return { raw, type: 'application/pdf', filename: slugName(project.title, 'pdf') };
    }
    if (fmt === 'pdf' && project.kind === 'sheet') {
      const raw = await sheetPdfOf(project);
      return { raw, type: 'application/pdf', filename: slugName(project.title, 'pdf') };
    }
    const raw = await docPdfOf(project);
    return { raw, type: 'application/pdf', filename: slugName(project.title, 'pdf') };
  } catch (e) {
    const err = new Error(`Couldn't export this project as ${fmt === 'docx' || fmt === 'doc' || fmt === 'word' ? 'Word' : fmt}. ${e && e.message ? e.message : 'Please try again.'}`);
    err.status = 500;
    err.expose = true;
    err.cause = e;
    throw err;
  }
}

module.exports = { exportProject, toMarkdown, toPdf, toSlidesPdf, toPptx, toDocx, toProjectZip, blocksFromHtml, docxOf, docPdfOf, pptxOf, slidesPdfOf, sheetPdfOf };
