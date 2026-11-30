'use strict';

const JSZip = require('jszip');

const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

function fail(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

function extOf(name, format) {
  const fromName = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  const e = (format && String(format).toLowerCase().replace(/^\./, '')) || (fromName && fromName[1]) || '';
  return e;
}

function inferKind(ext) {
  if (['xlsx', 'xls', 'csv'].includes(ext)) return 'sheet';
  if (['pptx', 'ppt'].includes(ext)) return 'slides';
  if (['md', 'markdown', 'txt', 'html', 'htm', 'docx'].includes(ext)) return 'doc';
  return null;
}

function titleFromName(name, fallback) {
  const base = String(name || '').replace(/^.*[/\\]/, '').replace(/\.[a-z0-9]+$/i, '').trim();
  return (base || fallback || 'Imported').slice(0, 120);
}

function decodeXml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function plainToHtml(text) {
  const blocks = String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  if (!blocks.filter(Boolean).length) return '<p></p>';
  return blocks.map((b) => `<p>${esc(b).replace(/\n/g, '<br>')}</p>`).join('');
}

function mdToHtml(src) {
  const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let list = null;
  const closeList = () => { if (list) { out.push(list === 'ol' ? '</ol>' : '</ul>'); list = null; } };
  const inline = (t) => esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*$/.test(line)) { closeList(); continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { closeList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    if (ul) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ol) {
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return out.join('') || '<p></p>';
}

function sanitizeHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/javascript:/gi, '');
}

function htmlToText(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function slidesHtml(slides) {
  if (!slides.length) {
    return '<section data-type="slide" data-layout="title-body" class="proj-slide"><h2></h2><p></p></section>';
  }
  return slides.map((s) => {
    const layout = s.layout || (s.body ? 'title-body' : 'title');
    const title = s.title != null ? s.title : '';
    const body = s.body != null ? s.body : (s.html ? '' : '');
    if (s.html) {
      return `<section data-type="slide" data-layout="${esc(layout)}" class="proj-slide">${sanitizeHtml(s.html)}</section>`;
    }
    const paras = String(body || '').split(/\n+/).filter((l) => l.length).map((l) => `<p>${esc(l)}</p>`).join('') || '<p></p>';
    const heading = layout === 'title' ? 'h1' : 'h2';
    return `<section data-type="slide" data-layout="${esc(layout)}" class="proj-slide"><${heading}>${esc(title)}</${heading}>${paras}</section>`;
  }).join('');
}

async function fromPptx(buffer, opts = {}) {
  const parsed = await require('./import-pptx').fromPptx(buffer, opts);
  const html = (parsed.slides || []).map((slide) => {
    if (slide.boxes && slide.boxes.length) return require('./import-pptx').boxesHtml(slide);
    return slidesHtml([slide]);
  }).join('') || slidesHtml([]);
  return { kind: 'slides', html, text: htmlToText(html), json: JSON.stringify({ slides: parsed.slides }) };
}

async function fromDocx(buffer, opts = {}) {
  const mammoth = require('mammoth');
  const convertImage = mammoth.images.imgElement(async (image) => {
    const bytes = await image.read();
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const mime = (image.contentType || 'image/png').split(';')[0].trim();
    const ext = (mime.split('/')[1] || 'png').replace('jpeg', 'jpg');
    const filename = 'docx-image.' + ext;
    if (typeof opts.uploadImage === 'function') {
      try {
        const src = await opts.uploadImage(buf, filename, mime);
        if (src) return { src };
      } catch (_) {}
    }
    return { src: `data:${mime};base64,${buf.toString('base64')}` };
  });
  const result = await mammoth.convertToHtml({ buffer }, {
    convertImage,
    styleMap: [
      "p[style-name='Title'] => h1:fresh",
      "p[style-name='Subtitle'] => h2:fresh",
    ],
  });
  const html = sanitizeHtml(result.value || '<p></p>');
  return { kind: 'doc', html: html.trim() ? html : '<p></p>', text: htmlToText(html), json: '' };
}

function fromSlideJson(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { throw fail(400, 'That JSON is not valid'); }
  }
  const slides = Array.isArray(data && data.slides) ? data.slides
    : Array.isArray(data) ? data
    : null;
  if (!slides) throw fail(400, 'JSON should include a slides array');
  const html = slidesHtml(slides.map((s) => (typeof s === 'string' ? { title: s } : s)));
  return { kind: 'slides', html, text: htmlToText(html), json: JSON.stringify({ slides }) };
}

function fromDoc({ format, text, html }) {
  const fmt = String(format || 'txt').toLowerCase();
  let outHtml;
  if (fmt === 'html' || fmt === 'htm') outHtml = sanitizeHtml(html || text || '');
  else if (fmt === 'md' || fmt === 'markdown') outHtml = mdToHtml(text || '');
  else outHtml = plainToHtml(text || '');
  if (!outHtml.trim()) outHtml = '<p></p>';
  return { kind: 'doc', html: outHtml, text: htmlToText(outHtml), json: '' };
}

async function parseImport({ format, filename, base64, text, html, buffer, uploadImage } = {}) {
  const ext = extOf(filename, format);
  let buf = buffer;
  if (!buf && base64) {
    buf = Buffer.from(String(base64), 'base64');
    if (buf.length > MAX_IMPORT_BYTES) throw fail(413, 'That file is too large');
  }
  if (['xlsx', 'xls'].includes(ext)) {
    if (!buf || !buf.length) throw fail(400, 'Choose an Excel file to import');
    const parsed = await require('./sheet-xlsx').fromXlsx(buf);
    const csv = require('./sheet-csv');
    const extras = {};
    for (const k of ['formats', 'wrap', 'borders', 'styles', 'merge', 'colWidths', 'rowHeights']) if (parsed[k]) extras[k] = parsed[k];
    return {
      kind: 'sheet',
      html: '',
      text: csv.sheetToText(parsed),
      json: JSON.stringify({ rows: parsed.rows, cols: parsed.cols, data: parsed.data, ...extras }),
      truncated: !!parsed.truncated,
    };
  }
  if (ext === 'csv') {
    const parsed = require('./sheet-csv').parseCsv(text || (buf ? buf.toString('utf8') : ''));
    return {
      kind: 'sheet',
      html: '',
      text: require('./sheet-csv').sheetToText(parsed),
      json: JSON.stringify({ rows: parsed.rows, cols: parsed.cols, data: parsed.data }),
      truncated: !!parsed.truncated,
    };
  }
  if (ext === 'pptx' || ext === 'ppt') {
    if (!buf || !buf.length) throw fail(400, 'Choose a PowerPoint file to import');
    return fromPptx(buf, { uploadImage });
  }
  if (ext === 'json') {
    return fromSlideJson(text || (buf ? buf.toString('utf8') : ''));
  }
  if (ext === 'docx') {
    if (!buf || !buf.length) throw fail(400, 'Choose a Word file to import');
    return fromDocx(buf, { uploadImage });
  }
  if (['md', 'markdown', 'txt', 'html', 'htm'].includes(ext) || text || html) {
    const fmt = ext || (html ? 'html' : 'txt');
    return fromDoc({ format: fmt, text: text || (buf && !html ? buf.toString('utf8') : ''), html });
  }
  throw fail(400, 'Use a .docx, .md, .txt, .html, .csv, .xlsx, .pptx or JSON file');
}

module.exports = {
  MAX_IMPORT_BYTES,
  extOf,
  inferKind,
  titleFromName,
  parseImport,
  mdToHtml,
  slidesHtml,
  fromDocx,
  fromPptx,
};
