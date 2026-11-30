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


export const PAGE_H = 1123;
export const PAGE_GAP = 28;
export const PAGE_PAD = 72;
export const PAGE_CONTENT_H = PAGE_H - PAGE_PAD * 2;

const pageKey = new PluginKey('pagePagination');

function blockHeight(el) {
  const st = el.ownerDocument.defaultView.getComputedStyle(el);
  return el.offsetHeight + (parseFloat(st.marginTop) || 0) + (parseFloat(st.marginBottom) || 0);
}

function measureGaps(view) {
  const pm = view.dom;
  const kids = [...pm.children];
  const gaps = [];
  let used = 0;
  const spacerExtra = PAGE_PAD + PAGE_GAP + PAGE_PAD;
  for (const el of kids) {
    if (el.classList && el.classList.contains('proj-page-gap')) continue;
    const h = blockHeight(el);
    const forced = el.matches && (el.matches('[data-type="page-break"]') || el.classList.contains('proj-page-break'));
    if (used > 0 && (forced || used + h > PAGE_CONTENT_H)) {
      let pos = 0;
      try { pos = view.posAtDOM(el, 0); } catch (_) { continue; }
      gaps.push({ pos, height: (PAGE_CONTENT_H - used) + spacerExtra });
      used = Math.min(h, PAGE_CONTENT_H);
    } else {
      used += h;
      if (forced) {
        let pos = 0;
        try { pos = view.posAtDOM(el, el.childNodes.length || 0); } catch (_) { pos = 0; }
        if (pos) {
          gaps.push({ pos, height: (PAGE_CONTENT_H - used) + spacerExtra });
          used = 0;
        }
      }
    }
  }
  return gaps;
}

function decorationsFromGaps(doc, gaps) {
  const decos = gaps.map((g) => Decoration.widget(g.pos, () => {
    const el = document.createElement('div');
    el.className = 'proj-page-gap';
    el.style.height = g.height + 'px';
    el.setAttribute('contenteditable', 'false');
    el.setAttribute('aria-hidden', 'true');
    return el;
  }, { side: -1, ignoreSelection: true, key: 'pg-' + g.pos + '-' + Math.round(g.height) }));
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
              const host = view.dom && view.dom.parentElement;
              const papers = host && host.querySelector(':scope > .proj-papers');
              if (papers) papers.remove();
            },
          };
        },
      }),
    ];
  },
});
