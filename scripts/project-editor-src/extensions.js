import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Mapping, StepMap } from '@tiptap/pm/transform';
import { dims as pageDims, planPages } from '../../src/features/projects/page-setup.js';

export const FontSize = Extension.create({
  name: 'fontSize',
  addOptions() { return { types: ['textStyle'] }; },
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        fontSize: {
          default: null,
          parseHTML: (el) => el.style.fontSize || null,
          renderHTML: (attrs) => (attrs.fontSize ? { style: `font-size: ${attrs.fontSize}` } : {}),
        },
      },
    }];
  },
  addCommands() {
    return {
      setFontSize: (size) => ({ chain }) => chain().setMark('textStyle', { fontSize: size }).run(),
      unsetFontSize: () => ({ chain }) => chain().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run(),
    };
  },
});

/** Hard page break: one node for the ribbon button and Ctrl/Cmd+Enter. The pagination engine starts the next
 *  block on a new page; the "Page break" label is editor chrome only (CSS), never part of the saved HTML. */
export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  priority: 1000,
  parseHTML() { return [{ tag: 'div[data-type="page-break"]' }, { tag: 'div.proj-page-break' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'page-break', class: 'proj-page-break', contenteditable: 'false' })];
  },
  addCommands() {
    return {
      setPageBreak: () => ({ state, dispatch, tr }) => {
        const type = state.schema.nodes[this.name];
        const para = state.schema.nodes.paragraph;
        if (!type || !para) return false;
        if (!state.selection.empty) tr.deleteSelection();
        const $from = tr.selection.$from;
        const top = $from.depth >= 1 ? $from.node(1) : null;
        let at;
        if ($from.depth === 1 && top.isTextblock && $from.parentOffset > 0 && $from.parentOffset < top.content.size) {
          // Mid-paragraph (Word-like): the text after the caret moves to the new page.
          tr.split($from.pos);
          at = $from.pos + 1;
        } else if ($from.depth === 1 && top.isTextblock && $from.parentOffset === 0 && top.content.size > 0) {
          at = $from.before(1);
        } else {
          // End of a paragraph, empty line, or inside a list/table/quote: break after the top-level block.
          at = $from.depth >= 1 ? $from.after(1) : tr.doc.content.size;
        }
        if (!dispatch) return true;
        tr.insert(at, type.create());
        const afterBreak = at + 1;
        const next = tr.doc.nodeAt(afterBreak);
        if (!next || !next.isTextblock) tr.insert(afterBreak, para.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(afterBreak + 1)));
        dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
  addKeyboardShortcuts() {
    const inSlides = () => !!(this.editor.view.dom.classList && this.editor.view.dom.classList.contains('proj-slides'));
    const isBreak = (n) => !!n && n.type.name === this.name;
    return {
      'Mod-Enter': () => (inSlides() || !this.editor.isEditable ? false : this.editor.commands.setPageBreak()),
      // Backspace at the start of the line after a break removes the break (one press, not select-then-delete).
      Backspace: () => {
        const { selection } = this.editor.state;
        if (!selection.empty || !this.editor.isEditable) return false;
        const { $from } = selection;
        if ($from.parentOffset !== 0 || $from.depth < 1) return false;
        const idx = $from.index($from.depth - 1);
        const prev = idx > 0 ? $from.node($from.depth - 1).child(idx - 1) : null;
        if (!isBreak(prev)) return false;
        const from = $from.before($from.depth) - prev.nodeSize;
        return this.editor.commands.command(({ tr, dispatch }) => { if (dispatch) dispatch(tr.delete(from, from + prev.nodeSize)); return true; });
      },
      Delete: () => {
        const { selection } = this.editor.state;
        if (!selection.empty || !this.editor.isEditable) return false;
        const { $from } = selection;
        if ($from.depth < 1 || $from.parentOffset !== $from.parent.content.size) return false;
        const after = $from.after($from.depth);
        const next = this.editor.state.doc.nodeAt(after);
        if (!isBreak(next)) return false;
        return this.editor.commands.command(({ tr, dispatch }) => { if (dispatch) dispatch(tr.delete(after, after + next.nodeSize)); return true; });
      },
    };
  },
});

export const CommentMark = Mark.create({
  name: 'comment',
  excludes: '',
  inclusive: false,
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-comment-id'),
        renderHTML: (attrs) => (attrs.id ? { 'data-comment-id': attrs.id } : {}),
      },
    };
  },
  parseHTML() { return [{ tag: 'span[data-comment-id]' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'proj-comment-mark' }), 0];
  },
});


export const Slide = Node.create({
  name: 'slide',
  group: 'block',
  content: 'block+',
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      layout: {
        default: 'title-body',
        parseHTML: (el) => el.getAttribute('data-layout') || 'title-body',
        renderHTML: (attrs) => ({ 'data-layout': attrs.layout || 'title-body' }),
      },
      bg: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-bg') || null,
        renderHTML: (attrs) => (attrs.bg ? { 'data-bg': attrs.bg, style: 'background:' + attrs.bg } : {}),
      },
    };
  },
  parseHTML() { return [{ tag: 'section[data-type="slide"]' }, { tag: 'div.proj-slide' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['section', mergeAttributes(HTMLAttributes, { 'data-type': 'slide', class: 'proj-slide' }), 0];
  },
  addCommands() {
    return {
      setSlideLayout: (layout) => ({ commands }) => commands.updateAttributes(this.name, { layout }),
      insertSlide: (layout = 'title-body') => ({ dispatch, state, tr }) => {
        let depth = state.selection.$from.depth;
        while (depth > 0 && state.selection.$from.node(depth).type.name !== this.name) depth -= 1;
        const insertPos = depth > 0 ? state.selection.$from.after(depth) : state.doc.content.size;
        const type = state.schema.nodes[this.name];
        if (!type) return false;
        const heading = state.schema.nodes.heading.createAndFill({ level: layout === 'title' ? 1 : 2 });
        const para = state.schema.nodes.paragraph.createAndFill();
        const node = type.createAndFill({ layout }, heading && para ? [heading, para] : undefined);
        if (!node) return false;
        if (dispatch) {
          const next = tr.insert(insertPos, node);
          const sel = TextSelection.near(next.doc.resolve(Math.min(insertPos + 1, next.doc.content.size)));
          dispatch(next.setSelection(sel).scrollIntoView());
        }
        return true;
      },
    };
  },
});



export const SlideBoxAttrs = Extension.create({
  name: 'slideBoxAttrs',
  addGlobalAttributes() {
    return [{
      types: ['paragraph', 'heading', 'image'],
      attributes: {
        box: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-type') === 'slide-box' ? '1' : null,
          renderHTML: (attrs) => (attrs.box ? { 'data-type': 'slide-box' } : {}),
        },
        boxStyle: {
          default: null,
          parseHTML: (el) => (el.getAttribute('data-type') === 'slide-box' ? (el.getAttribute('style') || null) : null),
          renderHTML: (attrs) => (attrs.boxStyle ? { style: attrs.boxStyle } : {}),
        },
      },
    }];
  },
});

// Word-like pages for docs. The text is laid out once, off-screen and without page gaps (a hidden clone of the
// editor), then planPages() decides where each sheet starts: a block that would cross the bottom margin moves to
// the next sheet, a long paragraph or list item splits between two lines, and a table splits between rows with
// its header row repeated. The gaps are editor decorations only, so the Yjs document never changes.
export const PAGE_GAP = 24;
const GAP_CLASSES = ['proj-page-gap', 'proj-page-gap-row', 'proj-page-thead-repeat', 'proj-line-gap'];
export const pageKey = new PluginKey('pagePagination');

/** How page-gap decorations follow a transaction. A collaborator's edit arrives as one whole-document replace, which
 *  would send every gap widget to the end of the document (the pages collapse for a moment and the reader's view jumps);
 *  map it as the single changed range instead, so everything outside the edit keeps its place until the next layout. */
function decoMapping(tr) {
  // y-prosemirror's plugin key is 'y-sync' (meta stored as 'y-sync$'); not imported here because this file also loads on the server.
  const sync = tr.getMeta('y-sync$');
  if (!(sync && sync.isChangeOrigin) || tr.steps.length === 0) return tr.mapping;
  const a = tr.before.content; const b = tr.doc.content;
  const start = a.findDiffStart(b);
  if (start == null) return tr.mapping;
  const end = a.findDiffEnd(b);
  if (!end) return tr.mapping;
  let { a: endA, b: endB } = end;
  const over = start - Math.min(endA, endB);
  if (over > 0) { endA += over; endB += over; }
  return new Mapping([new StepMap([start, endA - start, endB - start])]);
}

function isGapEl(el) {
  return !!(el && el.classList && GAP_CLASSES.some((c) => el.classList.contains(c)));
}
const realKids = (el) => [...el.children].filter((c) => !isGapEl(c) && !c.classList.contains('ProseMirror-widget'));

export function hostPageDims(host) {
  return pageDims(host && host.dataset ? host.dataset.pageSetup : null);
}
function isPrintLayout(host) {
  return !!host && host.dataset.layout !== 'web' && host.dataset.kind !== 'slides';
}

function tableRows(table) {
  return [...table.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tr')].filter((r) => !isGapEl(r));
}
function headerRowsOf(table) {
  if (table.tHead && table.tHead.rows.length) return [...table.tHead.rows].filter((r) => !isGapEl(r));
  const first = table.querySelector(':scope > tbody > tr, :scope > tr');
  if (first && first.querySelector('th')) return [first];
  return [];
}
function tableColCount(table) {
  const row = tableRows(table)[0];
  if (!row) return 1;
  return [...row.children].reduce((n, c) => n + (Number(c.colSpan) || 1), 0);
}
function tableOf(el) {
  if (!el) return null;
  if (el.tagName === 'TABLE') return el;
  if (el.classList && el.classList.contains('tableWrapper')) return el.querySelector(':scope > table');
  return null;
}

/** PM position just before the closest ancestor node (of the DOM element) whose type matches. */
function posBefore(view, el, types) {
  try {
    const $p = view.state.doc.resolve(view.posAtDOM(el, 0));
    for (let d = $p.depth; d > 0; d--) if (types.includes($p.node(d).type.name)) return $p.before(d);
  } catch (_) {}
  return null;
}

/** Text nodes of an element in document order. */
function textNodes(el) {
  const out = [];
  const w = el.ownerDocument.createTreeWalker(el, 4 /* SHOW_TEXT */);
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n);
  return out;
}

/** Line boxes (top/bottom in content coordinates) of a block, from its text and inline images. */
function lineBoxes(el, y) {
  const doc = el.ownerDocument;
  const rects = [];
  const r = doc.createRange();
  for (const t of textNodes(el)) {
    if (!t.nodeValue) continue;
    r.selectNodeContents(t);
    for (const q of r.getClientRects()) if (q.height > 0) rects.push({ top: y(q.top), bottom: y(q.bottom) });
  }
  for (const img of el.querySelectorAll('img')) {
    const q = img.getBoundingClientRect();
    if (q.height > 0) rects.push({ top: y(q.top), bottom: y(q.bottom) });
  }
  rects.sort((a, b) => a.top - b.top);
  const lines = [];
  for (const q of rects) {
    const last = lines[lines.length - 1];
    if (last && q.top < last.bottom - 2) { last.top = Math.min(last.top, q.top); last.bottom = Math.max(last.bottom, q.bottom); }
    else lines.push({ top: q.top, bottom: q.bottom });
  }
  return lines;
}

/** Character offset (within the block's text) of the first character on the line that starts at lineTop. */
function lineStartOffset(el, y, lineTop) {
  const doc = el.ownerDocument;
  const r = doc.createRange();
  let acc = 0;
  const topAt = (t, i) => { r.setStart(t, i); r.setEnd(t, i + 1); const q = r.getClientRects()[0] || r.getBoundingClientRect(); return y(q.top); };
  for (const t of textNodes(el)) {
    const len = (t.nodeValue || '').length;
    if (!len) continue;
    if (topAt(t, len - 1) < lineTop - 1) { acc += len; continue; }
    let lo = 0, hi = len - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (topAt(t, mid) >= lineTop - 1) hi = mid; else lo = mid + 1; }
    return acc + lo;
  }
  return null;
}

/** PM position of the n-th text character inside the node that starts at nodePos. */
function textOffsetPos(node, nodePos, offset) {
  let acc = 0, found = null;
  node.descendants((n, pos) => {
    if (found != null) return false;
    if (n.isText) {
      const len = n.text.length;
      if (offset < acc + len) { found = nodePos + 1 + pos + (offset - acc); return false; }
      acc += len;
    }
    return true;
  });
  return found;
}

/** Lay the document out without gaps (off-screen clone) and describe each breakable unit. */
function measure(view, host) {
  const pm = view.dom;
  const win = pm.ownerDocument.defaultView;
  const clone = pm.cloneNode(true);
  clone.querySelectorAll(GAP_CLASSES.map((c) => '.' + c).join(',') + ', .collaboration-cursor__caret, .collaboration-carets__caret, .ProseMirror-widget').forEach((n) => n.remove());
  clone.removeAttribute('contenteditable');
  clone.setAttribute('aria-hidden', 'true');
  clone.classList.add('proj-measure');
  Object.assign(clone.style, { position: 'absolute', left: '0', top: '0', width: '100%', visibility: 'hidden', pointerEvents: 'none', zIndex: '-1' });
  host.append(clone);
  const box = clone.getBoundingClientRect();
  // Zoom factor between screen and layout px (CSS zoom on the page, browser zoom is already in both).
  const cssW = parseFloat(win.getComputedStyle(clone).width) || clone.offsetWidth;
  const scale = cssW ? (box.width / cssW) || 1 : 1;
  const padT = parseFloat(win.getComputedStyle(clone).paddingTop) || 0;
  const origin = box.top + padT * scale;
  const y = (v) => (v - origin) / scale;
  const items = [];
  const offsets = [];
  view.state.doc.forEach((node, offset) => offsets.push({ node, offset }));
  const ck = realKids(clone);
  const ok = realKids(pm);
  const n = Math.min(ck.length, ok.length, offsets.length);
  for (let i = 0; i < n; i++) {
    const c = ck[i], o = ok[i], top = offsets[i];
    const cs = win.getComputedStyle(c);
    const mt = parseFloat(cs.marginTop) || 0, mb = parseFloat(cs.marginBottom) || 0;
    const ctable = tableOf(c), otable = tableOf(o);
    if (ctable && otable) {
      const crows = tableRows(ctable), orows = tableRows(otable);
      const heads = headerRowsOf(ctable);
      const headH = heads.reduce((s, r) => s + r.getBoundingClientRect().height / scale, 0);
      crows.forEach((row, ri) => {
        const q = row.getBoundingClientRect();
        if (!orows[ri]) return;
        items.push({ kind: 'row', el: row, orig: orows[ri], table: otable, top: y(q.top), bottom: y(q.bottom), mt: 0, mb: 0, repeatH: heads.length && !heads.includes(row) ? headH : 0 });
      });
      continue;
    }
    if (/^(UL|OL)$/.test(c.tagName)) {
      const cli = [...c.children].filter((x) => x.tagName === 'LI'), oli = [...o.children].filter((x) => x.tagName === 'LI');
      cli.forEach((li, j) => {
        if (!oli[j]) return;
        const q = li.getBoundingClientRect();
        items.push({ kind: 'li', el: li, orig: oli[j], top: y(q.top), bottom: y(q.bottom), mt: 0, mb: 0, splittable: true, lines: () => lineBoxes(li, y) });
      });
      continue;
    }
    const q = c.getBoundingClientRect();
    const forced = c.matches('[data-type="page-break"], .proj-page-break');
    const split = /^(P|PRE|BLOCKQUOTE)$/.test(c.tagName);
    const isHeading = /^H[1-6]$/.test(c.tagName);
    items.push({ kind: 'block', el: c, orig: o, pos: top.offset, node: top.node, top: y(q.top), bottom: y(q.bottom), mt, mb, forceAfter: forced, splittable: split, lines: (split || isHeading) ? () => lineBoxes(c, y) : null });
  }
  clone.remove();
  return { items, y };
}

function buildDecos(view, plan, items, y) {
  const decos = [];
  const doc = view.state.doc;
  for (const br of plan.breaks) {
    const it = items[br.index];
    if (!it) continue;
    if (br.line != null) {
      // Split inside a text block: a block-level spacer at the start of the line that must start the next page.
      const lines = typeof it.lines === 'function' ? it.lines() : it.lines;
      const L = lines && lines[br.line];
      if (!L) continue;
      const off = lineStartOffset(it.el, y, L.top);
      if (off == null) continue;
      let nodePos = it.kind === 'block' ? it.pos : posBefore(view, it.orig, ['listItem', 'taskItem']);
      if (nodePos == null) continue;
      const node = doc.nodeAt(nodePos);
      if (!node) continue;
      const pos = textOffsetPos(node, nodePos, off);
      if (pos == null) continue;
      // +2px: a line box sits a hair below its glyph rectangle, so the moved line clears the top margin.
      const hgt = Math.max(0, br.shift + 2);
      decos.push(Decoration.widget(pos, () => {
        const el = document.createElement('span');
        el.className = 'proj-line-gap';
        el.style.height = hgt + 'px';
        el.setAttribute('contenteditable', 'false');
        el.setAttribute('aria-hidden', 'true');
        return el;
      }, { side: -1, ignoreSelection: true, marks: [], key: 'lg-' + pos + '-' + Math.round(hgt) }));
      continue;
    }
    if (it.kind === 'row') {
      const pos = posBefore(view, it.orig, ['tableRow']);
      if (pos == null) continue;
      const hgt = Math.max(0, br.shift - (it.repeatH || 0));
      const cols = tableColCount(it.table);
      decos.push(Decoration.widget(pos, () => {
        const tr = document.createElement('tr');
        tr.className = 'proj-page-gap-row';
        tr.setAttribute('contenteditable', 'false');
        tr.setAttribute('aria-hidden', 'true');
        const td = document.createElement('td');
        td.colSpan = cols;
        Object.assign(td.style, { height: hgt + 'px', padding: '0', border: '0', background: 'transparent' });
        tr.append(td);
        return tr;
      }, { side: -1, ignoreSelection: true, key: 'pr-' + pos + '-' + Math.round(hgt) }));
      if (it.repeatH) {
        const head = headerRowsOf(it.table)[0];
        const html = head ? head.innerHTML : '';
        decos.push(Decoration.widget(pos, () => {
          const tr = document.createElement('tr');
          tr.className = 'proj-page-thead-repeat';
          tr.setAttribute('contenteditable', 'false');
          tr.setAttribute('aria-hidden', 'true');
          tr.innerHTML = html;
          return tr;
        }, { side: -1, ignoreSelection: true, key: 'th-' + pos }));
      }
      continue;
    }
    const pos = it.kind === 'block' ? it.pos : posBefore(view, it.orig, ['listItem', 'taskItem']);
    if (pos == null) continue;
    // A spacer between two siblings stops their margins collapsing; take that back off the height.
    const prev = items[br.index - 1];
    const collapse = prev && prev.kind === it.kind ? Math.min(prev.mb || 0, it.mt || 0) : 0;
    const hgt = Math.max(0, br.shift - collapse);
    decos.push(Decoration.widget(pos, () => {
      const el = document.createElement('div');
      el.className = 'proj-page-gap';
      el.style.height = hgt + 'px';
      el.setAttribute('contenteditable', 'false');
      el.setAttribute('aria-hidden', 'true');
      return el;
    }, { side: -1, ignoreSelection: true, key: 'pg-' + pos + '-' + Math.round(hgt) }));
  }
  return DecorationSet.create(doc, decos);
}

function paintPapers(host, pages, d) {
  let papers = host.querySelector(':scope > .proj-papers');
  if (!papers) {
    papers = document.createElement('div');
    papers.className = 'proj-papers';
    papers.setAttribute('aria-hidden', 'true');
    host.insertBefore(papers, host.firstChild);
  }
  const n = Math.max(1, pages);
  if (papers.children.length !== n) {
    papers.replaceChildren(...Array.from({ length: n }, (_, i) => {
      const p = document.createElement('div');
      p.className = 'proj-paper';
      p.dataset.page = String(i + 1);
      return p;
    }));
  }
  host.style.minHeight = (n * d.px.h + (n - 1) * PAGE_GAP) + 'px';
  if (host.dataset.pages !== String(n)) {
    host.dataset.pages = String(n);
    host.dispatchEvent(new CustomEvent('proj-pages', { detail: { pages: n } }));
  }
}

/** Pure planning step on measured items (exported for tests through planPages in page-setup). */
export function paginate(items, d) {
  return planPages(items, { contentH: d.px.contentH, pageH: d.px.h, gap: PAGE_GAP });
}

export const PagePagination = Extension.create({
  name: 'pagePagination',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: pageKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, old) {
            const next = tr.getMeta(pageKey);
            if (next) return next.decos;
            if (tr.docChanged) return old.map(decoMapping(tr), tr.doc);
            return old;
          },
        },
        props: {
          decorations(state) { return pageKey.getState(state); },
        },
        view(view) {
          let timer = 0;
          let last = '';
          const host = view.dom.parentElement;
          const run = () => {
            timer = 0;
            if (!view || !view.dom || !view.dom.isConnected || !host) return;
            if (!isPrintLayout(host)) {
              host.querySelectorAll(':scope > .proj-papers').forEach((x) => x.remove());
              host.style.minHeight = '';
              if (last !== 'web') { last = 'web'; view.dispatch(view.state.tr.setMeta(pageKey, { decos: DecorationSet.empty }).setMeta('addToHistory', false)); }
              if (host.dataset.pages !== '1') { host.dataset.pages = '1'; host.dispatchEvent(new CustomEvent('proj-pages', { detail: { pages: 1 } })); }
              return;
            }
            const d = hostPageDims(host);
            const { items, y } = measure(view, host);
            const plan = paginate(items, d);
            const sig = d.px.w + 'x' + d.px.h + '|' + plan.breaks.map((b) => `${b.index}.${b.line == null ? '' : b.line}:${Math.round(b.shift)}`).join('|');
            paintPapers(host, plan.pages, d);
            if (sig === last) return;
            last = sig;
            const decos = buildDecos(view, plan, items, y);
            view.dispatch(view.state.tr.setMeta(pageKey, { decos }).setMeta('addToHistory', false));
          };
          const schedule = (ms = 90) => { clearTimeout(timer); timer = setTimeout(run, ms); };
          schedule(0);
          const onLoad = () => schedule();
          view.dom.addEventListener('load', onLoad, true);
          const fonts = view.dom.ownerDocument.fonts;
          if (fonts && fonts.addEventListener) fonts.addEventListener('loadingdone', onLoad);
          if (fonts && fonts.ready) fonts.ready.then(onLoad, () => {});
          const onRelayout = () => { last = ''; schedule(0); };
          if (host) host.addEventListener('proj-relayout', onRelayout);
          return {
            update: (v, prev) => { if (!prev || v.state.doc !== prev.doc) schedule(); },
            destroy() {
              clearTimeout(timer);
              view.dom.removeEventListener('load', onLoad, true);
              if (fonts && fonts.removeEventListener) fonts.removeEventListener('loadingdone', onLoad);
              if (host) host.removeEventListener('proj-relayout', onRelayout);
            },
          };
        },
      }),
    ];
  },
});


export const SheetEmbed = Node.create({
  name: 'sheetEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  addOptions() {
    return { embed: null };
  },
  addAttributes() {
    return {
      fileId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-file-id'),
        renderHTML: (attrs) => (attrs.fileId ? { 'data-file-id': String(attrs.fileId) } : {}),
      },
      sheetId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-sheet-id'),
        renderHTML: (attrs) => (attrs.sheetId ? { 'data-sheet-id': String(attrs.sheetId) } : {}),
      },
      range: {
        default: 'A1',
        parseHTML: (el) => el.getAttribute('data-range') || 'A1',
        renderHTML: (attrs) => (attrs.range ? { 'data-range': attrs.range } : {}),
      },
      mode: {
        default: 'range',
        parseHTML: (el) => el.getAttribute('data-mode') || 'range',
        renderHTML: (attrs) => ({ 'data-mode': attrs.mode || 'range' }),
      },
      chartId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-chart-id'),
        renderHTML: (attrs) => (attrs.chartId ? { 'data-chart-id': String(attrs.chartId) } : {}),
      },
    };
  },
  parseHTML() { return [{ tag: 'div[data-type="sheet-embed"]' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'sheet-embed', class: 'proj-sheet-embed' })];
  },
  addCommands() {
    return {
      insertSheetEmbed: (attrs) => ({ commands }) => commands.insertContent({ type: this.name, attrs }),
    };
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const el = document.createElement('div');
      el.className = 'proj-sheet-embed';
      el.setAttribute('data-type', 'sheet-embed');
      el.setAttribute('contenteditable', 'false');
      let chart = null;
      let stop = null;
      let alive = true;
      const embed = (this.options && this.options.embed) || (editor && editor.options && editor.options.editorProps && editor.options.editorProps.sheetEmbed) || {};

      let lastSig = null;
      let settle = 0;
      const paintNow = (book, meta = {}) => {
        if (!alive) return;
        import('./sheet-embed-view.js').then((mod) => {
          if (!alive) return;
          const sig = mod.embedSignature(book, node.attrs, meta);
          if (sig === lastSig) return; // data unchanged: leave the chart alone
          lastSig = sig;
          if (chart && mod.updateEmbedChart && mod.updateEmbedChart(chart, book, node.attrs, meta)) return;
          if (chart && chart.destroy) try { chart.destroy(); } catch (_) {}
          const out = mod.renderSheetEmbed(el, {
            book,
            attrs: node.attrs,
            status: meta.status,
            fileTitle: meta.fileTitle,
            canOpen: meta.canOpen,
            onOpen: () => embed.open && embed.open(node.attrs),
          });
          chart = out && out.chart;
        }).catch(() => {});
      };
      // first paint / status changes are immediate; live data updates settle after activity stops
      const paint = (book, meta = {}) => {
        if (!book || !lastSig || lastSig.startsWith('x:')) { clearTimeout(settle); paintNow(book, meta); return; }
        clearTimeout(settle);
        settle = setTimeout(() => paintNow(book, meta), 700);
      };

      paint(null, { status: 'loading' });
      const start = async () => {
        try {
          if (embed.subscribe) {
            stop = await embed.subscribe(node.attrs.fileId, (book, err) => {
              if (err && (err.status === 404 || err.code === 'deleted')) paint(null, { status: 'deleted' });
              else if (!book) paint(null, { status: 'deleted' });
              else paint(book, { fileTitle: err && err.fileTitle, canOpen: true });
            });
          } else if (embed.snapshot) {
            const file = await embed.snapshot(node.attrs.fileId);
            if (!file) paint(null, { status: 'deleted' });
            else {
              const { asWorkbook } = await import('./sheet-book.js');
              paint(asWorkbook(file.json || {}), { fileTitle: file.title, canOpen: true });
            }
          } else {
            paint(null, { status: 'deleted' });
          }
        } catch (e) {
          paint(null, { status: (e && e.status === 404) ? 'deleted' : 'deleted' });
        }
      };
      start();

      return {
        dom: el,
        update(updated) {
          node = updated;
          return true;
        },
        destroy() {
          alive = false;
          clearTimeout(settle);
          if (stop) try { const r = stop(); if (r && r.then) r.catch(() => {}); } catch (_) {}
          if (chart && chart.destroy) try { chart.destroy(); } catch (_) {}
        },
        ignoreMutation: () => true,
      };
    };
  },
});
