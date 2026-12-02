import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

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

export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  parseHTML() { return [{ tag: 'div[data-type="page-break"]' }, { tag: 'div.proj-page-break' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'page-break', class: 'proj-page-break', contenteditable: 'false' }), ['span', { class: 'proj-page-break-label' }, 'Page break']];
  },
  addCommands() {
    return {
      setPageBreak: () => ({ commands }) => commands.insertContent({ type: this.name }),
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

export const PAGE_H = 1123;
export const PAGE_GAP = 28;
export const PAGE_PAD = 72;
export const PAGE_CONTENT_H = PAGE_H - PAGE_PAD * 2;

const pageKey = new PluginKey('pagePagination');

function blockHeight(el) {
  const st = el.ownerDocument.defaultView.getComputedStyle(el);
  return el.offsetHeight + (parseFloat(st.marginTop) || 0) + (parseFloat(st.marginBottom) || 0);
}

function isGapEl(el) {
  if (!el || !el.classList) return false;
  return el.classList.contains('proj-page-gap') || el.classList.contains('proj-page-gap-row') || el.classList.contains('proj-page-thead-repeat');
}

function contentHeight(view) {
  const pm = view.dom;
  const st = pm.ownerDocument.defaultView.getComputedStyle(pm);
  const padT = parseFloat(st.paddingTop) || PAGE_PAD;
  const padB = parseFloat(st.paddingBottom) || PAGE_PAD;
  const h = PAGE_H - padT - padB;
  pm.style.setProperty('--proj-page-content-h', h + 'px');
  return h;
}

function posBefore(view, el, typeName) {
  try {
    const pos = view.posAtDOM(el, 0);
    const $p = view.state.doc.resolve(pos);
    for (let d = $p.depth; d > 0; d--) {
      const n = $p.node(d);
      if (!typeName || n.type.name === typeName) return $p.before(d);
    }
    return pos;
  } catch (_) { return null; }
}

function tableRows(table) {
  return [...table.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tr')]
    .filter((r) => !isGapEl(r));
}

function headerRowsOf(table) {
  if (table.tHead && table.tHead.rows.length) return [...table.tHead.rows].filter((r) => !isGapEl(r));
  const first = table.querySelector(':scope > tbody > tr, :scope > tr');
  if (first && first.querySelector('th')) return [first];
  return [];
}

function measureGaps(view) {
  const pm = view.dom;
  const kids = [...pm.children];
  const gaps = [];
  let used = 0;
  const pageH = contentHeight(view);
  const padT = parseFloat(view.dom.ownerDocument.defaultView.getComputedStyle(pm).paddingTop) || PAGE_PAD;
  const padB = parseFloat(view.dom.ownerDocument.defaultView.getComputedStyle(pm).paddingBottom) || PAGE_PAD;
  const spacerExtra = padB + PAGE_GAP + padT;
  for (const el of kids) {
    if (isGapEl(el)) continue;
    const forced = el.matches && (el.matches('[data-type="page-break"]') || el.classList.contains('proj-page-break'));
    if (el.tagName === 'TABLE') {
      const rows = tableRows(el);
      const headers = headerRowsOf(el);
      const headerH = headers.reduce((n, r) => n + r.offsetHeight, 0);
      const topMargin = (parseFloat(view.dom.ownerDocument.defaultView.getComputedStyle(el).marginTop) || 0);
      used += topMargin;
      for (const row of rows) {
        const rh = row.offsetHeight;
        const isHeader = headers.includes(row);
        if (used > 0 && used + rh > pageH) {
          const pos = posBefore(view, row, 'tableRow');
          if (pos == null) continue;
          const repeat = !isHeader && headers.length > 0;
          gaps.push({ pos, height: (pageH - used) + spacerExtra, kind: 'table', headerRepeat: repeat });
          used = (repeat ? headerH : 0) + rh;
        } else {
          used += rh;
        }
      }
      used += (parseFloat(view.dom.ownerDocument.defaultView.getComputedStyle(el).marginBottom) || 0);
      continue;
    }
    const h = blockHeight(el);
    if (used > 0 && (forced || used + h > pageH)) {
      const pos = posBefore(view, el) || 0;
      if (!pos) continue;
      gaps.push({ pos, height: (pageH - used) + spacerExtra });
      used = Math.min(h, pageH);
    } else {
      used += h;
      if (forced) {
        const pos = posBefore(view, el) || 0;
        if (pos) {
          gaps.push({ pos: pos + (el.nodeName ? 0 : 0), height: (pageH - used) + spacerExtra, after: true });
          used = 0;
        }
      }
    }
  }
  return gaps;
}

function tableColCount(table) {
  const row = tableRows(table)[0];
  if (!row) return 1;
  return [...row.children].reduce((n, c) => n + (Number(c.colSpan) || 1), 0);
}

function decorationsFromGaps(doc, gaps) {
  const decos = [];
  for (const g of gaps) {
    decos.push(Decoration.widget(g.pos, (view) => {
      if (g.kind === 'table') {
        const tr = document.createElement('tr');
        tr.className = 'proj-page-gap-row';
        tr.setAttribute('contenteditable', 'false');
        tr.setAttribute('aria-hidden', 'true');
        const td = document.createElement('td');
        let cols = 1;
        try {
          const $p = view.state.doc.resolve(g.pos);
          for (let d = $p.depth; d > 0; d--) {
            if ($p.node(d).type.name === 'table') {
              const table = view.nodeDOM($p.before(d));
              if (table && table.tagName === 'TABLE') cols = tableColCount(table);
              break;
            }
          }
        } catch (_) {}
        td.colSpan = cols;
        td.style.height = g.height + 'px';
        td.style.padding = '0';
        td.style.border = '0';
        td.style.background = 'transparent';
        tr.append(td);
        return tr;
      }
      const el = document.createElement('div');
      el.className = 'proj-page-gap';
      el.style.height = g.height + 'px';
      el.setAttribute('contenteditable', 'false');
      el.setAttribute('aria-hidden', 'true');
      return el;
    }, { side: -1, ignoreSelection: true, key: 'pg-' + g.pos + '-' + Math.round(g.height) }));
    if (g.kind === 'table' && g.headerRepeat) {
      decos.push(Decoration.widget(g.pos, (view) => {
        const tr = document.createElement('tr');
        tr.className = 'proj-page-thead-repeat';
        tr.setAttribute('contenteditable', 'false');
        tr.setAttribute('aria-hidden', 'true');
        try {
          const $p = view.state.doc.resolve(g.pos);
          for (let d = $p.depth; d > 0; d--) {
            if ($p.node(d).type.name === 'table') {
              const table = view.nodeDOM($p.before(d));
              const headers = table && headerRowsOf(table);
              const src = headers && headers[0];
              if (src) {
                tr.innerHTML = src.innerHTML;
                return tr;
              }
              break;
            }
          }
        } catch (_) {}
        return tr;
      }, { side: 1, ignoreSelection: true, key: 'th-' + g.pos }));
    }
  }
  return DecorationSet.create(doc, decos);
}

function paintPapers(view, pageCount) {
  const host = view.dom.parentElement;
  if (!host) return;
  let papers = host.querySelector(':scope > .proj-papers');
  if (!papers) {
    papers = document.createElement('div');
    papers.className = 'proj-papers';
    papers.setAttribute('aria-hidden', 'true');
    host.insertBefore(papers, host.firstChild);
  }
  const n = Math.max(1, pageCount);
  if (papers.children.length !== n) {
    papers.replaceChildren(...Array.from({ length: n }, () => {
      const p = document.createElement('div');
      p.className = 'proj-paper';
      return p;
    }));
  }
  const total = n * PAGE_H + (n - 1) * PAGE_GAP;
  host.style.minHeight = total + 'px';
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
            if (next) return decorationsFromGaps(tr.doc, next.gaps || []);
            if (tr.docChanged) return old.map(tr.mapping, tr.doc);
            return old;
          },
        },
        props: {
          decorations(state) { return pageKey.getState(state); },
        },
        view(view) {
          let timer = 0;
          paintPapers(view, 1);
          const run = () => {
            if (!view || !view.dom || !view.dom.isConnected) return;
            const gaps = measureGaps(view);
            const sig = gaps.map((g) => g.pos + ':' + Math.round(g.height)).join('|');
            if (view.dom.dataset.pageSig === sig && view.dom.dataset.pageReady === '1') {
              paintPapers(view, gaps.length + 1);
              return;
            }
            view.dom.dataset.pageSig = sig;
            view.dom.dataset.pageReady = '1';
            paintPapers(view, gaps.length + 1);
            const tr = view.state.tr.setMeta(pageKey, { gaps });
            tr.setMeta('addToHistory', false);
            view.dispatch(tr);
          };
          const schedule = () => {
            cancelAnimationFrame(timer);
            timer = requestAnimationFrame(run);
          };
          schedule();
          const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
          if (ro) ro.observe(view.dom);
          return {
            update: schedule,
            destroy() {
              cancelAnimationFrame(timer);
              if (ro) ro.disconnect();
              /* Leave .proj-papers in the host so the white page does not flash grey. */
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
