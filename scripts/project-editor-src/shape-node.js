// Shapes and text boxes in docs and slides: an atom block node whose box floats absolutely.
// Slides: the box is placed on the slide (960px reference, rendered in cqw so it scales with the slide).
// Docs: the node is a zero-height anchor in the text flow and the box is offset from it in px.
import { Node } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import shapesCore from '../../src/features/projects/shapes.js';
import { createShapeBox } from './shape-ui.js';

const { normalizeShape, geometry, toDataAttrs, fromDataAttrs, boxStyle, createShape, SLIDE_REF_W, SLIDE_REF_H } = shapesCore;
const KEYS = ['id', 'kind', 'x', 'y', 'w', 'h', 'fill', 'stroke', 'sw', 'text', 'color', 'fs', 'bold', 'italic', 'align', 'valign', 'flip', 'z'];
let pendingEdit = null;

function textFromDom(el) {
  if (!el) return '';
  let out = '';
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) out += c.nodeValue;
      else if (c.nodeName === 'BR') out += '\n';
      else { if (/^(DIV|P)$/.test(c.nodeName) && out && !out.endsWith('\n')) out += '\n'; walk(c); }
    }
  };
  walk(el);
  return out;
}

function svgAttrs(a) { const o = {}; for (const [k, v] of Object.entries(a)) o[k] = String(v); return o; }

export const ShapeObject = Node.create({
  name: 'shapeObject',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    const out = { space: { default: 'page', rendered: false } };
    for (const k of KEYS) out[k] = { default: null, rendered: false };
    return out;
  },
  parseHTML() {
    return [{
      tag: 'div[data-type="shape"]',
      getAttrs: (el) => {
        const box = el.querySelector('.proj-shape') || el;
        const m = fromDataAttrs((k) => box.getAttribute(k), textFromDom(box.querySelector('.proj-shape-text')));
        return { ...m, space: el.getAttribute('data-space') === 'slide' ? 'slide' : 'page' };
      },
    }];
  },
  renderHTML({ node }) {
    const m = normalizeShape(node.attrs);
    const space = node.attrs.space === 'slide' ? 'slide' : 'page';
    const lines = String(m.text || '').split('\n');
    const textKids = [];
    lines.forEach((l, i) => { if (i) textKids.push(['br']); if (l) textKids.push(l); });
    const textStyle = `text-align:${m.align}${m.bold ? ';font-weight:700' : ''}${m.italic ? ';font-style:italic' : ''}`;
    return ['div', { 'data-type': 'shape', 'data-space': space, class: 'proj-shape-anchor' },
      ['div', { class: 'proj-shape', ...toDataAttrs(m), style: boxStyle(m, space) },
        ['http://www.w3.org/2000/svg svg', { class: 'proj-shape-svg', viewBox: `0 0 ${Math.max(1, m.w)} ${Math.max(1, m.h || 1)}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
          ...geometry(m).map(([tag, a]) => [tag, svgAttrs(a)])],
        ...(m.kind === 'line' || m.kind === 'arrow' ? [] : [['div', { class: 'proj-shape-text', style: textStyle }, ...textKids]]),
      ]];
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let cur = node;
      const space = node.attrs.space === 'slide' ? 'slide' : 'page';
      const dom = document.createElement('div');
      dom.className = 'proj-shape-anchor';
      dom.dataset.type = 'shape';
      dom.dataset.space = space;
      dom.contentEditable = 'false';
      const posOf = () => { const p = typeof getPos === 'function' ? getPos() : null; return typeof p === 'number' ? p : null; };
      const box = createShapeBox({
        model: node.attrs,
        space,
        editable: () => editor.isEditable,
        scale: () => {
          if (space === 'slide') { const s = dom.closest('.proj-slide'); return s ? s.getBoundingClientRect().width / SLIDE_REF_W : 1; }
          const el = box.el; return el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth : 1;
        },
        onSelect: () => {
          const p = posOf(); if (p == null) return;
          const { state } = editor.view;
          if (!(state.selection instanceof NodeSelection && state.selection.from === p)) editor.view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, p)));
          editor.view.focus();
        },
        onCommit: (_patch, m) => {
          const p = posOf(); if (p == null) return;
          const tr = editor.view.state.tr.setNodeMarkup(p, undefined, { ...cur.attrs, ...m, space });
          tr.setSelection(NodeSelection.create(tr.doc, p));
          editor.view.dispatch(tr);
        },
        onDelete: () => {
          const p = posOf(); if (p == null) return;
          editor.view.dispatch(editor.view.state.tr.delete(p, p + cur.nodeSize));
          editor.view.focus();
        },
        onEditEnd: () => { try { editor.view.focus(); } catch (_) {} },
      });
      dom.append(box.el);
      if (pendingEdit && node.attrs.id === pendingEdit) { pendingEdit = null; setTimeout(() => box.startEdit(), 60); }
      return {
        dom,
        update(n) { if (n.type !== cur.type) return false; cur = n; box.update(n.attrs); return true; },
        selectNode() { box.select(true); },
        deselectNode() { box.select(false); },
        stopEvent: () => true,
        ignoreMutation: () => true,
        destroy() { box.destroy(); },
      };
    };
  },
  addCommands() {
    return {
      insertShapeObject: (kind, { space = 'page', edit } = {}) => ({ state, dispatch, tr }) => {
        const type = state.schema.nodes[this.name];
        if (!type) return false;
        const $from = state.selection.$from;
        let at; let model;
        if (space === 'slide') {
          let depth = $from.depth;
          while (depth > 0 && $from.node(depth).type.name !== 'slide') depth -= 1;
          let slidePos; let slideNode;
          if (depth > 0) { slidePos = $from.before(depth); slideNode = $from.node(depth); }
          else {
            state.doc.forEach((n, off) => { if (n.type.name === 'slide') { slidePos = off; slideNode = n; } });
            if (slideNode == null) return false;
          }
          let count = 0; slideNode.forEach((c) => { if (c.type === type) count += 1; });
          const base = createShape(kind);
          const shift = (count % 6) * 18;
          model = createShape(kind, { x: Math.round((SLIDE_REF_W - base.w) / 2) + shift, y: Math.round((SLIDE_REF_H - base.h) / 2) + shift });
          at = slidePos + slideNode.nodeSize - 1;
        } else {
          at = $from.depth > 0 ? $from.after(1) : state.doc.content.size;
          if (state.selection instanceof NodeSelection && state.selection.$from.depth === 0) at = state.selection.to;
          model = createShape(kind, { x: 24, y: 8 });
        }
        if (!dispatch) return true;
        if (edit || kind === 'text') pendingEdit = model.id;
        const node = type.create({ ...model, space });
        tr.insert(at, node);
        tr.setSelection(NodeSelection.create(tr.doc, at));
        dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});
