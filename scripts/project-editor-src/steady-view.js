// Steady view: when other people's edits (or the pagination reflow they trigger) add or remove content ABOVE
// the viewport, the reader's scroll position is compensated so what they are looking at does not move.
// Only the scroll is adjusted; the document is never delayed. The reader's own typing is never anchored.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { ySyncPluginKey } from 'y-prosemirror';
import { pageKey } from './extensions.js';

const key = new PluginKey('steadyView');
const LOCAL_QUIET_MS = 700;

function scrollerOf(dom) {
  for (let el = dom.parentElement; el && el !== document.body; el = el.parentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) return el;
  }
  const se = document.scrollingElement || document.documentElement;
  return se.scrollHeight > se.clientHeight + 1 ? se : null;
}
function viewportOf(scroller) {
  const se = document.scrollingElement || document.documentElement;
  if (!scroller || scroller === se) return { top: 0, bottom: window.innerHeight };
  const r = scroller.getBoundingClientRect();
  return { top: Math.max(0, r.top), bottom: Math.min(window.innerHeight, r.bottom) };
}

/** Top-level block elements in document order (zero-height anchors such as objects and page breaks are skipped). */
function blockEls(view) {
  const out = [];
  view.state.doc.forEach((node, off) => {
    const el = view.nodeDOM(off);
    if (el && el.nodeType === 1) out.push({ el, off });
  });
  return out;
}
/** The first block whose bottom is below `y` (and has height). */
function blockBelow(list, y) {
  let lo = 0; let hi = list.length - 1; let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = list[mid].el.getBoundingClientRect();
    if (r.bottom > y) { ans = mid; hi = mid - 1; } else lo = mid + 1;
  }
  for (let i = Math.max(0, ans); i >= 0 && i < list.length; i++) {
    const r = list[i].el.getBoundingClientRect();
    if (r.height > 0.5 && r.bottom > y) return list[i];
  }
  return null;
}
const firstVisible = (list, vp) => blockBelow(list, vp.top + 1);

export function installSteadyView(view) {
  let pending = null;
  let raf = 0;
  let lastRemote = 0;
  let lastLocal = 0;
  const orig = view.dispatch.bind(view);

  function capture() {
    if (!view.dom.isConnected) return null;
    const scroller = scrollerOf(view.dom);
    if (!scroller) return null;
    const vp = viewportOf(scroller);
    if (vp.bottom - vp.top < 40) return null;
    const list = blockEls(view);
    if (!list.length) return null;
    const first = firstVisible(list, vp);
    if (!first) return null;
    // Without a caret in view, hold the block at the reader's reading line (upper third) rather than the very first one:
    // a page boundary that moves inside the viewport then shifts the content around the reader, not what they are reading.
    let anchor = blockBelow(list, vp.top + (vp.bottom - vp.top) * 0.3) || first; let caret = false;
    if (view.hasFocus() && view.editable) {
      const sel = view.state.selection;
      const off = sel.$from.depth >= 1 ? sel.$from.before(1) : sel.from;
      const hit = list.find((b) => b.off === off);
      if (hit) {
        const r = hit.el.getBoundingClientRect();
        // The caret's block anchors only while it starts inside the viewport (a tall block that starts above would not move).
        if (r.top >= vp.top - 1 && r.top < vp.bottom) { anchor = hit; caret = true; }
      }
    }
    return { scroller, anchorEl: anchor.el, topEl: first.el, top: anchor.el.getBoundingClientRect().top, caret, above: false, layout: false };
  }

  function topOff(p) {
    if (!p.topEl.isConnected || !view.dom.contains(p.topEl)) return null;
    try { return view.posAtDOM(p.topEl, 0) - 1; } catch (_) { return null; }
  }

  function settle() {
    raf = 0;
    const p = pending; pending = null;
    if (!p || !(p.above || p.layout)) return;
    let el = p.anchorEl;
    if (!el.isConnected || !view.dom.contains(el)) el = p.topEl;
    if (!el.isConnected || !view.dom.contains(el)) return;
    // Measure, adjust, re-measure: self-corrects for zoom, rounding and a scroller that clamps.
    let want = p.top;
    if (el !== p.anchorEl) return;
    for (let i = 0; i < 3; i++) {
      const delta = el.getBoundingClientRect().top - want;
      if (Math.abs(delta) < 0.5) break;
      const before = p.scroller.scrollTop;
      p.scroller.scrollTop = before + delta;
      if (p.scroller.scrollTop === before) break;
    }
  }

  view.dispatch = (tr) => {
    const sync = tr.getMeta(ySyncPluginKey);
    const remote = !!(sync && sync.isChangeOrigin && !sync.isUndoRedoOperation);
    const layout = !remote && !tr.docChanged && !!tr.getMeta(pageKey);
    const now = performance.now();
    if (!remote && tr.docChanged) lastLocal = now;
    if (remote) lastRemote = now;
    let track = remote || layout;
    // A reflow caused by the reader's own typing is theirs: the caret scroll handles it.
    if (layout && lastLocal > lastRemote && now - lastLocal < LOCAL_QUIET_MS && !pending) track = false;
    if (track) {
      if (!pending) pending = capture();
      if (pending) {
        if (layout) pending.layout = true;
        if (remote && tr.docChanged) {
          const diff = tr.before.content.findDiffStart(tr.doc.content);
          const t = topOff(pending);
          if (diff == null || t == null || diff <= t) pending.above = true;
        }
      }
    }
    orig(tr);
    if (pending && !raf) raf = requestAnimationFrame(settle);
  };
  return () => { view.dispatch = orig; if (raf) cancelAnimationFrame(raf); pending = null; };
}

export const SteadyView = Extension.create({
  name: 'steadyView',
  addProseMirrorPlugins() {
    return [new Plugin({
      key,
      view(view) {
        const off = installSteadyView(view);
        return { destroy: off };
      },
    })];
  },
});
