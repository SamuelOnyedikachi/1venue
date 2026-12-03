// Shapes and text boxes floating over a sheet, pinned to a cell like charts (top-left cell + inset).
import shapesCore from '../../src/features/projects/shapes.js';
import { createShapeBox, hideShapeBar } from './shape-ui.js';
import { measureEdges } from './sheet-charts.js';
import { anchorFromOffset, offsetFromAnchor } from './sheet-chart-pin.js';

const { normalizeSheetShape, createShape } = shapesCore;

export function mountShapeLayer(host, { getSheet, canEdit, onChange }) {
  const layer = document.createElement('div');
  layer.className = 'proj-shape-layer';
  host.append(layer);
  const recs = new Map();
  let selected = null;
  let raf = 0;
  let scroller = null;

  const anchorOf = (m) => ({ col: m.anchorCol, row: m.anchorRow, dx: m.anchorDx, dy: m.anchorDy });
  const reanchor = (m, edges) => {
    if (!edges) return m;
    const a = anchorFromOffset(m.x, m.y, edges.colEdges, edges.rowEdges);
    return { ...m, anchorCol: a.col, anchorRow: a.row, anchorDx: a.dx, anchorDy: a.dy };
  };
  const place = (rec, edges) => {
    let m = rec.model;
    if (edges) {
      if (m.anchorCol == null || m.anchorRow == null) m = reanchor(m, edges);
      const p = offsetFromAnchor(anchorOf(m), edges.colEdges, edges.rowEdges);
      m = { ...m, x: p.x, y: p.y };
    }
    rec.model = m;
    rec.box.update(m);
  };
  const emit = () => { if (onChange) onChange([...recs.values()].map((r) => normalizeSheetShape(r.model))); };
  const select = (id) => {
    if (selected && selected !== id && recs.get(selected)) recs.get(selected).box.select(false);
    selected = id;
    if (id && recs.get(id)) recs.get(id).box.select(true);
  };
  const remove = (id) => {
    const rec = recs.get(id); if (!rec) return;
    rec.box.destroy(); recs.delete(id);
    if (selected === id) selected = null;
    emit();
  };

  function makeRec(model) {
    const rec = { model: normalizeSheetShape(model), box: null };
    rec.box = createShapeBox({
      model: rec.model,
      space: 'sheet',
      editable: () => !!canEdit,
      scale: () => 1,
      onSelect: () => select(rec.model.id),
      onCommit: (_patch, m) => {
        rec.model = reanchor({ ...rec.model, ...m }, measureEdges(host));
        emit();
      },
      onDelete: () => remove(rec.model.id),
    });
    layer.append(rec.box.el);
    return rec;
  }

  const relayout = () => { raf = 0; const edges = measureEdges(host); for (const rec of recs.values()) place(rec, edges); };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(relayout); };
  const bindScroll = () => {
    const next = host.querySelector('.jexcel_content') || host.querySelector('.jexcel_container') || null;
    if (next === scroller) return;
    if (scroller) scroller.removeEventListener('scroll', schedule);
    scroller = next;
    if (scroller) scroller.addEventListener('scroll', schedule, { passive: true });
  };

  const sync = () => {
    bindScroll();
    const sheet = getSheet() || {};
    const seen = new Set();
    const edges = measureEdges(host);
    for (const raw of sheet.shapes || []) {
      const m = normalizeSheetShape(raw); if (!m) continue;
      seen.add(m.id);
      let rec = recs.get(m.id);
      if (!rec) { rec = makeRec(m); recs.set(m.id, rec); }
      else rec.model = m;
      place(rec, edges);
    }
    for (const [id, rec] of recs) if (!seen.has(id)) { rec.box.destroy(); recs.delete(id); if (selected === id) selected = null; }
  };

  // Deselect on any press outside an object; Delete / Backspace removes the selected one (not cells).
  const onDocDown = (e) => {
    if (!selected) return;
    if (e.target.closest && (e.target.closest('.proj-shape') || e.target.closest('.proj-shape-bar') || e.target.closest('.proj-shape-pop'))) return;
    select(null);
  };
  const onKey = (e) => {
    if (!selected || !canEdit) return;
    const rec = recs.get(selected); if (!rec || rec.box.editing) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); remove(selected); }
    else if (e.key === 'Escape') { e.stopPropagation(); select(null); }
    else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); e.stopPropagation(); rec.box.startEdit(); }
  };
  document.addEventListener('pointerdown', onDocDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', schedule);

  const add = (kind) => {
    if (!canEdit) return null;
    const edges = measureEdges(host);
    const r = host.getBoundingClientRect();
    const base = createShape(kind);
    const left = edges ? Math.max(edges.clipLeft + 16, 0) : 40;
    const top = edges ? Math.max(edges.clipTop + 16, 0) : 40;
    const x = Math.max(left, Math.min(r.width - base.w - 24, r.width / 2 - base.w / 2));
    const y = Math.max(top, Math.min(r.height - base.h - 24, 120));
    const m = reanchor(createShape(kind, { x, y }), edges);
    const rec = makeRec(m);
    recs.set(m.id, rec);
    place(rec, edges);
    emit();
    select(m.id);
    if (kind === 'text') setTimeout(() => rec.box.startEdit(), 60);
    return m;
  };

  const destroy = () => {
    if (raf) cancelAnimationFrame(raf);
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', schedule);
    if (scroller) scroller.removeEventListener('scroll', schedule);
    for (const rec of recs.values()) rec.box.destroy();
    recs.clear();
    hideShapeBar();
    layer.remove();
  };

  bindScroll();
  sync();
  setTimeout(schedule, 0);
  return { sync, add, destroy, relayout: schedule, layer };
}
