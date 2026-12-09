'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Y = require('yjs');
const { getSchema } = require('@tiptap/core');
const { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } = require('y-prosemirror');

const FRAGMENT = 'default';

function normalizeText(s) {
  return String(s || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function meaningfulHtml(html) {
  const text = String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0;
}

function escapeText(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function textFromPmNode(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  const parts = (node.content || []).map(textFromPmNode);
  if (node.type === 'doc') return parts.join('\n');
  if (node.type === 'tableRow') return parts.join('\t');
  return parts.join('');
}

function jsonFromYDoc(ydoc) {
  const content = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(FRAGMENT));
  if (content && content.type === 'doc') return content;
  return { type: 'doc', content: Array.isArray(content) ? content : (content ? [content] : []) };
}

function textFromYDoc(ydoc) {
  return textFromPmNode(jsonFromYDoc(ydoc));
}

function isYDocEmpty(ydoc) {
  return ydoc.getXmlFragment(FRAGMENT).length === 0;
}

function isRepeatOf(current, base) {
  const c = normalizeText(current);
  const b = normalizeText(base);
  if (!b || !c || c === b) return false;
  for (let n = 2; n <= 8; n++) {
    for (const sep of ['', '\n', '\n\n']) {
      if (normalizeText(Array(n).fill(b).join(sep)) === c) return true;
    }
  }
  return false;
}

function exactHalf(text) {
  const t = normalizeText(text);
  if (t.length < 2) return null;
  for (const sep of ['\n\n', '\n', '']) {
    if (!sep) {
      if (t.length % 2) continue;
      const h = t.slice(0, t.length / 2);
      if (h && t === h + h) return h;
      continue;
    }
    const parts = t.split(sep);
    if (parts.length >= 2 && parts.length % 2 === 0) {
      const mid = parts.length / 2;
      const a = parts.slice(0, mid).join(sep);
      const b = parts.slice(mid).join(sep);
      if (a && a === b) return a;
    }
  }
  return null;
}

function collapseRepeats(text, base) {
  const t = normalizeText(text);
  if (base != null && String(base).length) {
    const b = normalizeText(base);
    if (b && isRepeatOf(t, b)) return b;
    return null;
  }
  let cur = t;
  let changed = false;
  for (let i = 0; i < 4; i++) {
    const half = exactHalf(cur);
    if (!half) break;
    cur = half;
    changed = true;
  }
  return changed ? cur : null;
}

const VOID = new Set(['br', 'hr', 'img', 'input', 'col', 'area', 'source', 'wbr']);

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function parseAttrs(raw) {
  const attrs = {};
  String(raw || '').replace(/([:@\w-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g, (_, name, _q, a, b, c) => {
    attrs[String(name).toLowerCase()] = decodeEntities(a ?? b ?? c ?? '');
  });
  return attrs;
}

function styleMap(style) {
  const o = {};
  String(style || '').split(';').forEach((p) => {
    const i = p.indexOf(':');
    if (i > 0) o[p.slice(0, i).trim().toLowerCase()] = p.slice(i + 1).trim();
  });
  return o;
}

function parseHtmlTree(html) {
  const root = { name: 'fragment', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w:-]*)([^>]*)\/?>|([^<]+)/g;
  let m;
  while ((m = re.exec(String(html || '')))) {
    if (m[0].startsWith('<!--')) continue;
    const top = stack[stack.length - 1];
    if (m[1]) {
      const name = m[1].toLowerCase();
      if (name === 'script' || name === 'style') {
        if (!m[0].startsWith('</') && !VOID.has(name) && !/\/\s*>$/.test(m[0])) {
          const close = new RegExp(`</${name}\\s*>`, 'i');
          close.lastIndex = re.lastIndex;
          const found = close.exec(String(html || ''));
          if (found) re.lastIndex = found.index + found[0].length;
        }
        continue;
      }
      if (m[0].startsWith('</')) {
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].name === name) {
            stack.length = i;
            break;
          }
        }
        continue;
      }
      const node = { name, attrs: parseAttrs(m[2]), children: [] };
      top.children.push(node);
      if (!VOID.has(name) && !/\/\s*>$/.test(m[0])) stack.push(node);
    } else if (m[3]) {
      top.children.push({ text: decodeEntities(m[3]) });
    }
  }
  return root;
}

function applyMarks(nodes, marks) {
  if (!marks.length) return nodes;
  return nodes.map((n) => {
    if (n.type !== 'text') return n;
    const existing = n.marks || [];
    return { ...n, marks: existing.concat(marks) };
  });
}

function inlineFrom(node, marks = []) {
  if (node.text != null) {
    const t = node.text;
    if (!t) return [];
    if (!t.trim() && !t.includes('\n')) {
      // keep spaces between words
      if (!t.replace(/\s+/g, '')) return [];
    }
    const text = t.replace(/\n+/g, ' ');
    if (!text) return [];
    return applyMarks([{ type: 'text', text }], marks);
  }
  const name = node.name;
  if (name === 'br') return [{ type: 'hardBreak' }];
  const next = marks.slice();
  if (name === 'strong' || name === 'b') next.push({ type: 'bold' });
  else if (name === 'em' || name === 'i') next.push({ type: 'italic' });
  else if (name === 'u') next.push({ type: 'underline' });
  else if (name === 's' || name === 'del' || name === 'strike') next.push({ type: 'strike' });
  else if (name === 'code') next.push({ type: 'code' });
  else if (name === 'a') {
    const href = node.attrs.href || node.attrs.src || '';
    if (href) next.push({ type: 'link', attrs: { href, target: node.attrs.target || null, rel: node.attrs.rel || 'noopener noreferrer' } });
  } else if (name === 'mark') {
    const st = styleMap(node.attrs.style);
    const color = node.attrs['data-color'] || st['background-color'] || st.background || null;
    next.push({ type: 'highlight', attrs: { color } });
  }
  if (name === 'span' || name === 'font' || name === 'mark') {
    const st = styleMap(node.attrs.style);
    const color = st.color || node.attrs.color;
    const fontFamily = st['font-family'];
    const fontSize = st['font-size'];
    if (color || fontFamily || fontSize) {
      next.push({ type: 'textStyle', attrs: { color: color || null, fontFamily: fontFamily || null, fontSize: fontSize || null } });
    }
    const cid = node.attrs['data-comment-id'];
    if (cid) next.push({ type: 'comment', attrs: { id: cid } });
  }
  const out = [];
  for (const ch of node.children || []) out.push(...inlineFrom(ch, next));
  return out;
}

function paragraph(content) {
  const c = (content || []).filter(Boolean);
  return c.length ? { type: 'paragraph', content: c } : { type: 'paragraph' };
}

function ensureCellContent(nodes) {
  const out = [];
  let inline = [];
  const flush = () => {
    if (!inline.length) return;
    out.push(paragraph(inline));
    inline = [];
  };
  for (const n of nodes || []) {
    if (!n) continue;
    if (n.type === 'text' || n.type === 'hardBreak' || n.marks) {
      inline.push(n);
    } else {
      flush();
      out.push(n);
    }
  }
  flush();
  return out.length ? out : [{ type: 'paragraph' }];
}

function blockFromBase(node) {
  if (node.text != null) {
    const t = node.text.replace(/\s+/g, ' ').trim();
    return t ? [paragraph([{ type: 'text', text: t }])] : [];
  }
  const name = node.name;
  const children = node.children || [];
  if (name === 'h1' || name === 'h2' || name === 'h3' || name === 'h4' || name === 'h5' || name === 'h6') {
    const level = Math.min(3, Number(name.slice(1)) || 1);
    const content = [];
    for (const ch of children) content.push(...inlineFrom(ch));
    return [{ type: 'heading', attrs: { level }, ...(content.length ? { content } : {}) }];
  }
  if (name === 'p' || name === 'div' && !isPageBreak(node) && !isSpecialDiv(node)) {
    if (isPageBreak(node)) return [{ type: 'pageBreak' }];
    const content = [];
    const blocks = [];
    for (const ch of children) {
      if (isBlockName(ch.name)) blocks.push(...blockFrom(ch));
      else content.push(...inlineFrom(ch));
    }
    return [paragraph(content), ...blocks];
  }
  if (isPageBreak(node)) return [{ type: 'pageBreak' }];
  if (name === 'blockquote') {
    const content = flattenBlocks(children);
    return [{ type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] }];
  }
  if (name === 'pre') {
    const text = collectText(node);
    return [{ type: 'codeBlock', content: text ? [{ type: 'text', text }] : undefined }];
  }
  if (name === 'hr') return [{ type: 'horizontalRule' }];
  if (name === 'ul' && (node.attrs['data-type'] === 'taskList' || children.some((c) => c.attrs && (c.attrs['data-type'] === 'taskItem' || 'data-checked' in (c.attrs || {}))))) {
    const items = children.filter((c) => c.name === 'li').map((li) => {
      const checked = li.attrs['data-checked'] === 'true' || li.attrs.checked === '' || li.attrs.checked === 'checked';
      return { type: 'taskItem', attrs: { checked }, content: listItemContent(li) };
    });
    return [{ type: 'taskList', content: items.length ? items : [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph' }] }] }];
  }
  if (name === 'ul') {
    const items = children.filter((c) => c.name === 'li').map((li) => ({ type: 'listItem', content: listItemContent(li) }));
    return [{ type: 'bulletList', content: items.length ? items : [{ type: 'listItem', content: [{ type: 'paragraph' }] }] }];
  }
  if (name === 'ol') {
    const start = Number(node.attrs.start) || 1;
    const items = children.filter((c) => c.name === 'li').map((li) => ({ type: 'listItem', content: listItemContent(li) }));
    return [{ type: 'orderedList', attrs: { start }, content: items.length ? items : [{ type: 'listItem', content: [{ type: 'paragraph' }] }] }];
  }
  if (name === 'table') {
    const rows = [];
    const walk = (n) => {
      if (!n || !n.name) return;
      if (n.name === 'tr') rows.push(n);
      else (n.children || []).forEach(walk);
    };
    children.forEach(walk);
    const body = rows.map((tr, i) => {
      const cells = (tr.children || []).filter((c) => c.name === 'td' || c.name === 'th').map((cell) => {
        const type = cell.name === 'th' || i === 0 && rows.every((r) => (r.children || []).every((x) => x.name === 'th')) ? 'tableHeader' : (cell.name === 'th' ? 'tableHeader' : 'tableCell');
        const colspan = Number(cell.attrs.colspan) || 1;
        const rowspan = Number(cell.attrs.rowspan) || 1;
        return { type, attrs: { colspan, rowspan }, content: ensureCellContent(flattenBlocks(cell.children)) };
      });
      return { type: 'tableRow', content: cells.length ? cells : [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] };
    });
    return body.length ? [{ type: 'table', content: body }] : [];
  }
  if (name === 'img') {
    const src = node.attrs.src || '';
    if (!src) return [];
    return [{ type: 'image', attrs: { src, alt: node.attrs.alt || '', title: node.attrs.title || null } }];
  }
  if (name === 'br') return [paragraph([{ type: 'hardBreak' }])];
  if (name === 'fragment' || name === 'body' || name === 'html' || name === 'div' || name === 'section' || name === 'article') {
    return flattenBlocks(children);
  }
  // Unknown wrapper: try as blocks, else inline paragraph
  if (children.some((c) => isBlockName(c.name))) return flattenBlocks(children);
  const inline = inlineFrom(node);
  return inline.length ? [paragraph(inline)] : [];
}

const BOX_TYPES = new Set(['paragraph', 'heading', 'image']);

/** Slides keep their structure: <section data-type="slide"> becomes a slide node and
 * free-layout boxes (data-type="slide-box") keep their inline style, as in the editor schema. */
function blockFrom(node) {
  const attrs = (node && node.attrs) || {};
  if (node && node.name === 'div' && attrs['data-type'] === 'shape') {
    // Objects (shapes, text boxes) keep their model in data-* on the inner .proj-shape box.
    const shapes = require('./shapes');
    const find = (n) => (n && n.attrs && n.attrs['data-kind'] && /\bproj-shape\b/.test(n.attrs.class || '') ? n : ((n && n.children) || []).map(find).find(Boolean));
    const box = find(node);
    if (!box) return [];
    const textNode = (box.children || []).find((c) => c.attrs && /\bproj-shape-text\b/.test(c.attrs.class || ''));
    const tx = (n) => (n.text != null ? n.text : n.name === 'br' ? '\n' : (n.children || []).map(tx).join(''));
    const m = shapes.fromDataAttrs((k) => box.attrs[k], textNode ? tx(textNode) : '');
    return [{ type: 'shapeObject', attrs: { ...m, space: attrs['data-space'] === 'slide' ? 'slide' : 'page' } }];
  }
  if (node && node.name === 'section' && (attrs['data-type'] === 'slide' || /\bproj-slide\b/.test(attrs.class || ''))) {
    const content = flattenBlocks(node.children);
    return [{
      type: 'slide',
      attrs: { layout: attrs['data-layout'] || 'title-body', bg: attrs['data-bg'] || null },
      content: content.length ? content : [{ type: 'paragraph' }],
    }];
  }
  const out = blockFromBase(node);
  if (attrs['data-type'] === 'slide-box') {
    return out.map((n) => (BOX_TYPES.has(n.type) ? { ...n, attrs: { ...(n.attrs || {}), box: '1', boxStyle: attrs.style || null } } : n));
  }
  return out;
}

function isPageBreak(node) {
  if (!node || !node.attrs) return false;
  if (node.attrs['data-type'] === 'page-break') return true;
  const cls = node.attrs.class || '';
  return /\bproj-page-break\b/.test(cls);
}

function isSpecialDiv(node) {
  return isPageBreak(node);
}

function isBlockName(name) {
  return /^(p|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|blockquote|pre|hr|div|section|article|img)$/.test(name || '');
}

function collectText(node) {
  if (!node) return '';
  if (node.text != null) return node.text;
  return (node.children || []).map(collectText).join('');
}

function listItemContent(li) {
  const blocks = [];
  const inline = [];
  for (const ch of li.children || []) {
    if (ch.name === 'ul' || ch.name === 'ol') {
      if (inline.length) { blocks.push(paragraph(inline.splice(0))); }
      blocks.push(...blockFrom(ch));
    } else if (isBlockName(ch.name) && ch.name !== 'li') {
      if (inline.length) { blocks.push(paragraph(inline.splice(0))); }
      blocks.push(...blockFrom(ch));
    } else {
      inline.push(...inlineFrom(ch));
    }
  }
  if (inline.length) blocks.push(paragraph(inline));
  return blocks.length ? blocks : [{ type: 'paragraph' }];
}

function flattenBlocks(children) {
  const out = [];
  for (const ch of children || []) out.push(...blockFrom(ch));
  return out.filter(Boolean);
}

function htmlToPmJSON(html) {
  const tree = parseHtmlTree(html);
  let content = flattenBlocks(tree.children);
  if (!content.length && meaningfulHtml(html)) {
    const text = String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (text) content = [paragraph([{ type: 'text', text }])];
  }
  if (!content.length) content = [{ type: 'paragraph' }];
  return { type: 'doc', content };
}

let schemaPromise = null;

async function editorSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const pick = (mod) => {
        const m = typeof mod === 'string' ? require(mod) : mod;
        return m.default || m;
      };
      const StarterKit = pick('@tiptap/starter-kit');
      const Underline = pick('@tiptap/extension-underline');
      const Link = pick('@tiptap/extension-link');
      const Image = pick('@tiptap/extension-image');
      const TextAlign = pick('@tiptap/extension-text-align');
      const textStyleMod = require('@tiptap/extension-text-style');
      const TextStyle = textStyleMod.TextStyle || textStyleMod.default || textStyleMod;
      const colorMod = require('@tiptap/extension-color');
      const Color = colorMod.Color || colorMod.default || colorMod;
      const Highlight = pick('@tiptap/extension-highlight');
      const FontFamily = pick('@tiptap/extension-font-family');
      const Table = require('@tiptap/extension-table').Table || pick('@tiptap/extension-table');
      const TableRow = require('@tiptap/extension-table-row').TableRow || pick('@tiptap/extension-table-row');
      const TableHeader = require('@tiptap/extension-table-header').TableHeader || pick('@tiptap/extension-table-header');
      const TableCell = require('@tiptap/extension-table-cell').TableCell || pick('@tiptap/extension-table-cell');
      const TaskList = pick('@tiptap/extension-task-list');
      const TaskItem = pick('@tiptap/extension-task-item');
      const extUrl = pathToFileURL(path.join(__dirname, '../../../scripts/project-editor-src/extensions.js')).href;
      const { FontSize, PageBreak, CommentMark, Slide, SlideBoxAttrs } = await import(extUrl);
      const { ShapeObject } = await import(pathToFileURL(path.join(__dirname, '../../../scripts/project-editor-src/shape-node.js')).href);
      return getSchema([
        StarterKit.configure({ heading: { levels: [1, 2, 3] }, history: false }),
        Underline,
        Link.configure({ openOnClick: false, autolink: true }),
        Image.configure({ inline: false, allowBase64: true }),
        TextAlign.configure({ types: ['heading', 'paragraph'] }),
        TextStyle,
        Color,
        FontFamily,
        FontSize,
        Highlight.configure({ multicolor: true }),
        Table.configure({ resizable: true }),
        TableRow,
        TableHeader,
        TableCell,
        TaskList,
        TaskItem.configure({ nested: true }),
        PageBreak,
        CommentMark,
        Slide,
        SlideBoxAttrs,
        ShapeObject,
      ]);
    })();
  }
  return schemaPromise;
}

function fillFromHtml(ydoc, schema, html) {
  const json = htmlToPmJSON(html);
  const dest = ydoc.getXmlFragment(FRAGMENT);
  ydoc.transact(() => {
    if (dest.length) dest.delete(0, dest.length);
    prosemirrorJSONToYXmlFragment(schema, json, dest);
  });
}

/**
 * Seed an empty Y.Doc from HTML once, or repair a document whose text is an
 * exact repeat of the latest commit (or of itself, if there is no commit).
 * Mutates `ydoc` inside a transaction. Does not touch the database.
 */
async function seedOrRepair(ydoc, { html, text, commitHtml, commitText } = {}) {
  const schema = await editorSchema();
  const canonHtml = meaningfulHtml(commitHtml) ? commitHtml : (meaningfulHtml(html) ? html : '');
  const canonText = normalizeText(commitText || '') || normalizeText(text || '');
  const current = normalizeText(textFromYDoc(ydoc));
  const seedHtml = canonHtml || (canonText ? `<p>${escapeText(canonText).replace(/\n/g, '</p><p>')}</p>` : '');

  if (isYDocEmpty(ydoc)) {
    if (!seedHtml) return { changed: false };
    fillFromHtml(ydoc, schema, seedHtml);
    return { changed: true, seeded: true };
  }

  const fromCommit = canonText && isRepeatOf(current, normalizeText(commitText || '') || canonText);
  const collapsed = fromCommit ? normalizeText(commitText || canonText) : collapseRepeats(current, commitText || null);
  if (collapsed && collapsed !== current) {
    const repairHtml = meaningfulHtml(commitHtml) ? commitHtml
      : (collapsed === normalizeText(text) ? html : null)
        || (collapsed === canonText && canonHtml ? canonHtml : `<p>${escapeText(collapsed).replace(/\n/g, '</p><p>')}</p>`);
    fillFromHtml(ydoc, schema, repairHtml);
    const snapText = normalizeText(text || '');
    const needSnap = snapText && (isRepeatOf(snapText, collapsed) || (canonText && isRepeatOf(snapText, canonText)));
    return {
      changed: true,
      repaired: true,
      snapshotHtml: needSnap ? (meaningfulHtml(commitHtml) ? commitHtml : repairHtml) : undefined,
      snapshotText: needSnap ? collapsed : undefined,
    };
  }

  // Yjs is already clean, but the HTML snapshot may have been autosaved as a duplicate.
  const snapText = normalizeText(text || '');
  if (canonText && current === normalizeText(canonText) && snapText && isRepeatOf(snapText, canonText)) {
    return {
      changed: false,
      snapshotHtml: meaningfulHtml(commitHtml) ? commitHtml : html,
      snapshotText: canonText,
    };
  }

  return { changed: false };
}

module.exports = {
  parseHtmlTree,
  styleMap,
  FRAGMENT,
  normalizeText,
  meaningfulHtml,
  textFromYDoc,
  textFromPmNode,
  jsonFromYDoc,
  isYDocEmpty,
  isRepeatOf,
  exactHalf,
  collapseRepeats,
  htmlToPmJSON,
  editorSchema,
  fillFromHtml,
  seedOrRepair,
};
