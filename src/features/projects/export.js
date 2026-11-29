const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');

const FONT_DIR = path.join(__dirname, '../../../assets/fonts');

function strip(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '');
}

function blocksFromHtml(html) {
  const src = strip(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre|hr)>/gi, '</$1>\n');
  const blocks = [];
  const re = /<(h[1-6]|p|li|blockquote|pre|hr)(\s[^>]*)?>([\s\S]*?)<\/\1>|<(hr)\s*\/?>/gi;
  let m, last = 0;
  while ((m = re.exec(src))) {
    const rawBefore = src.slice(last, m.index).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
    if (rawBefore) blocks.push({ kind: 'p', text: decode(rawBefore) });
    const tag = (m[1] || m[4] || 'p').toLowerCase();
    if (tag === 'hr') blocks.push({ kind: 'hr', text: '' });
    else blocks.push({ kind: tag, text: decode(m[3].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')).trim() });
    last = m.index + m[0].length;
  }
  const rest = src.slice(last).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
  if (rest) blocks.push({ kind: 'p', text: decode(rest) });
  return blocks.filter((b) => b.kind === 'hr' || b.text);
}

function decode(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
}

async function loadFont(doc, file, fallback) {
  try {
    const bytes = fs.readFileSync(path.join(FONT_DIR, file));
    return await doc.embedFont(bytes, { subset: true });
  } catch (_) {
    return fallback;
  }
}

async function toPdf(project) {
  const doc = new PDFDocument();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  let regular = helv, bold = helvBold;
  try {
    const fontkit = require('@pdf-lib/fontkit');
    doc.registerFontkit(fontkit);
    regular = await loadFont(doc, 'SourceSans3-Regular.ttf', helv);
    bold = await loadFont(doc, 'SourceSans3-Semibold.ttf', helvBold);
  } catch (_) { /* standard fonts */ }

  const pageW = 595.28, pageH = 841.89;
  const margin = 64;
  const maxW = pageW - margin * 2;
  let page = doc.addPage([pageW, pageH]);
  let y = pageH - margin;

  const rgbInk = rgb(0.12, 0.14, 0.18);
  const rgbMuted = rgb(0.4, 0.42, 0.48);

  function ensure(h) {
    if (y - h < margin) {
      page = doc.addPage([pageW, pageH]);
      y = pageH - margin;
    }
  }
  function wrap(text, font, size) {
    const words = String(text || '').split(/\s+/);
    const lines = [];
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) > maxW && line) { lines.push(line); line = w; }
      else line = next;
    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
  }

  // Title
  const titleLines = wrap(project.title || 'Untitled', bold, 22);
  for (const line of titleLines) {
    ensure(28);
    page.drawText(line, { x: margin, y: y - 20, size: 22, font: bold, color: inkSafe(line, bold, 22, rgbInk) });
    y -= 26;
  }
  y -= 8;
  page.drawLine({ start: { x: margin, y }, end: { x: pageW - margin, y }, thickness: 0.6, color: rgb(0.8, 0.82, 0.86) });
  y -= 18;

  const sizes = { h1: 18, h2: 15, h3: 13.5, h4: 12.5, h5: 12, h6: 11.5, p: 11, li: 11, blockquote: 11, pre: 10 };
  for (const b of blocksFromHtml(project.latestSnapshotHtml || project.html || '')) {
    if (b.kind === 'hr') {
      ensure(16);
      y -= 6;
      page.drawLine({ start: { x: margin, y }, end: { x: pageW - margin, y }, thickness: 0.5, color: rgb(0.8, 0.82, 0.86) });
      y -= 12;
      continue;
    }
    const size = sizes[b.kind] || 11;
    const font = /^h[1-3]$/.test(b.kind) ? bold : regular;
    const prefix = b.kind === 'li' ? '• ' : (b.kind === 'blockquote' ? '  ' : '');
    const lines = wrap(prefix + b.text, font, size);
    const lh = size + 5;
    for (const line of lines) {
      ensure(lh + 2);
      const color = b.kind === 'blockquote' ? rgbMuted : rgbInk;
      try { page.drawText(line, { x: margin, y: y - size, size, font, color }); } catch (_) {}
      y -= lh;
    }
    y -= 6;
  }

  const bytes = await doc.save();
  return Buffer.from(bytes);
}

function inkSafe(text, font, size, color) {
  try { font.encodeText ? font.encodeText(text) : null; } catch (_) {}
  return color;
}

function toMarkdown(project) {
  const Turndown = require('turndown');
  const td = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  td.addRule('pageBreak', {
    filter: (n) => n.classList && n.classList.contains('proj-page-break') || (n.getAttribute && n.getAttribute('data-type') === 'page-break'),
    replacement: () => '\n\n---\n\n',
  });
  const body = td.turndown(project.latestSnapshotHtml || project.html || '') || (project.latestSnapshotText || '');
  const title = project.title || 'Untitled';
  return `# ${title}\n\n${body}\n`;
}

async function toDocx(project) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, BorderStyle } = require('docx');
  const children = [
    new Paragraph({ text: project.title || 'Untitled', heading: HeadingLevel.TITLE }),
  ];
  const level = { h1: HeadingLevel.HEADING_1, h2: HeadingLevel.HEADING_2, h3: HeadingLevel.HEADING_3, h4: HeadingLevel.HEADING_4, h5: HeadingLevel.HEADING_5, h6: HeadingLevel.HEADING_6 };
  for (const b of blocksFromHtml(project.latestSnapshotHtml || project.html || '')) {
    if (b.kind === 'hr') {
      children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CCCCCC' } }, spacing: { after: 200 } }));
      continue;
    }
    if (level[b.kind]) {
      children.push(new Paragraph({ text: b.text, heading: level[b.kind] }));
      continue;
    }
    if (b.kind === 'li') {
      children.push(new Paragraph({ text: b.text, bullet: { level: 0 } }));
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
  const doc = new Document({ sections: [{ properties: { page: { size: { width: 11906, height: 16838 } } }, children }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

function slugName(title, ext) {
  const s = String(title || 'project').toLowerCase().replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'project';
  return `${s}.${ext}`;
}

async function exportProject(project, format) {
  const fmt = String(format || 'pdf').toLowerCase();
  if (fmt === 'md' || fmt === 'markdown') {
    const raw = Buffer.from(toMarkdown(project), 'utf8');
    return { raw, type: 'text/markdown; charset=utf-8', filename: slugName(project.title, 'md') };
  }
  if (fmt === 'docx' || fmt === 'doc' || fmt === 'word') {
    const raw = await toDocx(project);
    return { raw, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename: slugName(project.title, 'docx') };
  }
  const raw = await toPdf(project);
  return { raw, type: 'application/pdf', filename: slugName(project.title, 'pdf') };
}

module.exports = { exportProject, toMarkdown, toPdf, toDocx, blocksFromHtml };
