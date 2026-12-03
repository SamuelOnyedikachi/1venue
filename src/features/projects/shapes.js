'use strict';
/**
 * Insertable objects (shapes and text boxes) shared by the editor bundle, the sheet layer and the exporters.
 * A model is plain data: { id, kind, x, y, w, h, fill, stroke, sw, text, color, fs, bold, italic, align, valign, flip, z }.
 * Geometry is in CSS px of the object's own box (slides use a 960px-wide reference, rendered in cqw).
 */

const SLIDE_REF_W = 960;
const SLIDE_REF_H = 540;

const KINDS = [
  { id: 'text', label: 'Text box', group: 'text' },
  { id: 'rect', label: 'Rectangle', group: 'basic', ppt: 'rect' },
  { id: 'round', label: 'Rounded rectangle', group: 'basic', ppt: 'roundRect' },
  { id: 'ellipse', label: 'Ellipse', group: 'basic', ppt: 'ellipse' },
  { id: 'triangle', label: 'Triangle', group: 'basic', ppt: 'triangle' },
  { id: 'diamond', label: 'Diamond', group: 'basic', ppt: 'diamond' },
  { id: 'hexagon', label: 'Hexagon', group: 'basic', ppt: 'hexagon' },
  { id: 'star', label: 'Star', group: 'basic', ppt: 'star5' },
  { id: 'callout', label: 'Speech bubble', group: 'basic', ppt: 'wedgeRoundRectCallout' },
  { id: 'rarrow', label: 'Block arrow', group: 'basic', ppt: 'rightArrow' },
  { id: 'line', label: 'Line', group: 'lines', ppt: 'line' },
  { id: 'arrow', label: 'Arrow', group: 'lines', ppt: 'line' },
];
const KIND_IDS = new Set(KINDS.map((k) => k.id));
const isLine = (kind) => kind === 'line' || kind === 'arrow';

const DEFAULTS = {
  text: { w: 260, h: 60, fill: 'none', stroke: 'none', sw: 0, text: 'Text', fs: 18, align: 'left', valign: 'top' },
  line: { w: 240, h: 20, fill: 'none', stroke: '#334155', sw: 2, text: '' },
  arrow: { w: 240, h: 20, fill: 'none', stroke: '#334155', sw: 2, text: '' },
  shape: { w: 180, h: 120, fill: '#e0e7ff', stroke: '#4f46e5', sw: 1.5, text: '', fs: 16, align: 'center', valign: 'middle' },
};

const COLOR_RE = /^(#[0-9a-f]{3,8}|none|transparent|currentColor|rgba?\(\s*[\d.\s,%]+\)|hsla?\(\s*[\d.\s,%deg]+\))$/i;
const color = (v, d) => (v != null && COLOR_RE.test(String(v).trim()) ? String(v).trim() : d);
const num = (v, d, lo = -1e6, hi = 1e6) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const round1 = (n) => Math.round(n * 10) / 10;

function newShapeId() { return 'o' + Math.random().toString(36).slice(2, 10); }

function normalizeShape(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = KIND_IDS.has(raw.kind) ? raw.kind : 'rect';
  const d = DEFAULTS[kind] || DEFAULTS.shape;
  const base = { ...DEFAULTS.shape, ...d };
  const line = isLine(kind);
  const out = {
    id: String(raw.id || newShapeId()).replace(/[^\w-]/g, '').slice(0, 24) || newShapeId(),
    kind,
    x: round1(num(raw.x, 0)),
    y: round1(num(raw.y, 0)),
    w: round1(num(raw.w, base.w, line ? 4 : 8, 4000)),
    h: round1(num(raw.h, base.h, line ? 0 : 8, 4000)),
    fill: color(raw.fill, base.fill),
    stroke: color(raw.stroke, base.stroke),
    sw: round1(num(raw.sw, base.sw, 0, 24)),
    text: String(raw.text == null ? base.text : raw.text).slice(0, 4000),
    color: color(raw.color, ''),
    fs: round1(num(raw.fs, base.fs || 16, 6, 200)),
    bold: !!raw.bold && raw.bold !== '0' && raw.bold !== 'false',
    italic: !!raw.italic && raw.italic !== '0' && raw.italic !== 'false',
    align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : (base.align || 'center'),
    valign: ['top', 'middle', 'bottom'].includes(raw.valign) ? raw.valign : (base.valign || 'middle'),
    flip: !!raw.flip && raw.flip !== '0' && raw.flip !== 'false',
    z: Math.round(num(raw.z, 0, -50, 50)),
  };
  if (line) { out.text = ''; out.fill = 'none'; }
  return out;
}

function createShape(kind, at = {}) {
  const d = DEFAULTS[kind] || DEFAULTS.shape;
  return normalizeShape({ kind, ...DEFAULTS.shape, ...d, ...at, id: newShapeId() });
}

/** Geometry for a model as a list of [tag, attrs] SVG elements in a w x h box. */
function geometry(m) {
  const w = Math.max(1, m.w), h = Math.max(1, m.h);
  const sw = m.stroke === 'none' ? 0 : m.sw;
  const i = sw / 2;
  const paint = { fill: m.fill === 'none' ? 'none' : m.fill, stroke: m.stroke === 'none' ? 'none' : m.stroke, 'stroke-width': sw || 0, 'stroke-linejoin': 'round' };
  const pts = (arr) => arr.map(([x, y]) => `${round1(x)},${round1(y)}`).join(' ');
  switch (m.kind) {
    case 'text': return m.fill !== 'none' || sw ? [['rect', { x: i, y: i, width: Math.max(0, w - sw), height: Math.max(0, h - sw), ...paint }]] : [];
    case 'rect': return [['rect', { x: i, y: i, width: Math.max(0, w - sw), height: Math.max(0, h - sw), ...paint }]];
    case 'round': { const r = Math.min(w, h) * 0.18; return [['rect', { x: i, y: i, width: Math.max(0, w - sw), height: Math.max(0, h - sw), rx: round1(r), ry: round1(r), ...paint }]]; }
    case 'ellipse': return [['ellipse', { cx: w / 2, cy: h / 2, rx: Math.max(0, w / 2 - i), ry: Math.max(0, h / 2 - i), ...paint }]];
    case 'triangle': return [['polygon', { points: pts([[w / 2, i], [w - i, h - i], [i, h - i]]), ...paint }]];
    case 'diamond': return [['polygon', { points: pts([[w / 2, i], [w - i, h / 2], [w / 2, h - i], [i, h / 2]]), ...paint }]];
    case 'hexagon': return [['polygon', { points: pts([[w * 0.25, i], [w * 0.75, i], [w - i, h / 2], [w * 0.75, h - i], [w * 0.25, h - i], [i, h / 2]]), ...paint }]];
    case 'star': {
      const p = []; const cx = w / 2, cy = h / 2; const R = 0.5, r = 0.2;
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 5; const rr = k % 2 ? r : R;
        p.push([cx + Math.cos(a) * rr * (w - sw), cy + Math.sin(a) * rr * (h - sw) * 1.05 + h * 0.03]);
      }
      return [['polygon', { points: pts(p), ...paint }]];
    }
    case 'callout': {
      const bh = h * 0.78; const r = Math.min(w, bh) * 0.16;
      const d = `M${i + r},${i} H${w - i - r} Q${w - i},${i} ${w - i},${i + r} V${bh - r} Q${w - i},${bh} ${w - i - r},${bh} H${w * 0.42} L${w * 0.22},${h - i} L${w * 0.26},${bh} H${i + r} Q${i},${bh} ${i},${bh - r} V${i + r} Q${i},${i} ${i + r},${i} Z`;
      return [['path', { d: d.replace(/(\d+\.\d{2,})/g, (s) => String(round1(Number(s)))), ...paint }]];
    }
    case 'rarrow': {
      const t = h * 0.28, hx = w - Math.min(w * 0.4, h * 0.9);
      return [['polygon', { points: pts([[i, t], [hx, t], [hx, i], [w - i, h / 2], [hx, h - i], [hx, h - t], [i, h - t]]), ...paint }]];
    }
    case 'line':
    case 'arrow': {
      const lw = Math.max(1, m.sw || 2);
      let [x1, y1, x2, y2] = m.flip ? [0, h, w, 0] : [0, 0, w, h];
      if (h < 24) { y1 = y2 = h / 2; x1 = 0; x2 = w; if (m.flip) [x1, x2] = [w, 0]; }
      else if (w < 24) { x1 = x2 = w / 2; y1 = 0; y2 = h; if (m.flip) [y1, y2] = [h, 0]; }
      const out = [];
      const stroke = m.stroke === 'none' ? '#334155' : m.stroke;
      if (m.kind === 'arrow') {
        const len = Math.hypot(x2 - x1, y2 - y1) || 1; const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
        const ah = Math.min(len * 0.45, 8 + lw * 3), aw = ah * 0.6;
        const bx = x2 - ux * ah, by = y2 - uy * ah;
        out.push(['line', { x1: round1(x1), y1: round1(y1), x2: round1(bx + ux), y2: round1(by + uy), stroke, 'stroke-width': lw, 'stroke-linecap': 'round' }]);
        out.push(['polygon', { points: pts([[x2, y2], [bx - uy * aw, by + ux * aw], [bx + uy * aw, by - ux * aw]]), fill: stroke, stroke: 'none' }]);
      } else {
        out.push(['line', { x1: round1(x1), y1: round1(y1), x2: round1(x2), y2: round1(y2), stroke, 'stroke-width': lw, 'stroke-linecap': 'round' }]);
      }
      return out;
    }
    default: return [['rect', { x: i, y: i, width: w - sw, height: h - sw, ...paint }]];
  }
}

const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function svgInner(m) {
  return geometry(m).map(([tag, a]) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${escXml(v)}"`).join(' ')}/>`).join('');
}

/** Wrap text into lines for a fixed width (used when rasterising; the editor wraps with CSS). */
function wrapLines(text, maxW, fs, bold) {
  const cw = fs * (bold ? 0.58 : 0.54);
  const maxChars = Math.max(1, Math.floor(maxW / cw));
  const out = [];
  for (const para of String(text || '').split('\n')) {
    let cur = '';
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      if (!cur) cur = word;
      else if ((cur + ' ' + word).length <= maxChars) cur += ' ' + word;
      else { out.push(cur); cur = word; }
      while (cur.length > maxChars) { out.push(cur.slice(0, maxChars)); cur = cur.slice(maxChars); }
    }
    out.push(cur);
  }
  return out;
}

/** A self-contained SVG (shape + its text) for rasterising into DOCX / XLSX. `scale` multiplies the pixel size. */
function standaloneSvg(raw, { scale = 2, textColor = '#111827', font = 'Inter, Carlito, Calibri, Arial, sans-serif' } = {}) {
  const m = normalizeShape(raw);
  const w = Math.max(2, m.w), h = Math.max(2, m.h);
  let text = '';
  if (m.text && !isLine(m.kind)) {
    const pad = 8; const fs = m.fs; const lh = fs * 1.25;
    const lines = wrapLines(m.text, w - pad * 2, fs, m.bold);
    const total = lines.length * lh;
    const y0 = m.valign === 'top' ? pad : m.valign === 'bottom' ? h - pad - total : (h - total) / 2;
    const anchor = m.align === 'left' ? 'start' : m.align === 'right' ? 'end' : 'middle';
    const x = m.align === 'left' ? pad : m.align === 'right' ? w - pad : w / 2;
    const fill = m.color && m.color !== 'currentColor' ? m.color : textColor;
    text = `<text font-family="${escXml(font)}" font-size="${fs}" fill="${escXml(fill)}" text-anchor="${anchor}"${m.bold ? ' font-weight="700"' : ''}${m.italic ? ' font-style="italic"' : ''}>`
      + lines.map((l, k) => `<tspan x="${round1(x)}" y="${round1(y0 + fs * 0.95 + k * lh)}">${escXml(l)}</tspan>`).join('') + '</text>';
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w * scale)}" height="${Math.round(h * scale)}" viewBox="0 0 ${w} ${h}">${svgInner(m)}${text}</svg>`;
}

/** Model -> data-* attributes on the object box (the HTML the editor saves and the exporters read). */
function toDataAttrs(m) {
  return {
    'data-id': m.id, 'data-kind': m.kind, 'data-x': m.x, 'data-y': m.y, 'data-w': m.w, 'data-h': m.h,
    'data-fill': m.fill, 'data-stroke': m.stroke, 'data-sw': m.sw, 'data-fs': m.fs,
    'data-color': m.color || '', 'data-bold': m.bold ? '1' : '', 'data-italic': m.italic ? '1' : '',
    'data-align': m.align, 'data-valign': m.valign, 'data-flip': m.flip ? '1' : '', 'data-z': m.z || '',
  };
}
function fromDataAttrs(get, text) {
  const g = (k) => { const v = get('data-' + k); return v == null || v === '' ? undefined : v; };
  return normalizeShape({
    id: g('id'), kind: g('kind'), x: g('x'), y: g('y'), w: g('w'), h: g('h'), fill: g('fill'), stroke: g('stroke'), sw: g('sw'),
    fs: g('fs'), color: g('color'), bold: g('bold'), italic: g('italic'), align: g('align'), valign: g('valign'), flip: g('flip'), z: g('z'),
    text: text == null ? '' : text,
  });
}

/** CSS for the object box in a space: 'slide' = cqw of a 960px slide; 'page' = px from the anchor. */
function boxStyle(m, space) {
  const u = space === 'slide' ? (v) => `${round1((v / SLIDE_REF_W) * 100 * 1000) / 1000}cqw` : (v) => `${round1(v)}px`;
  const parts = [`position:absolute`, `left:${u(m.x)}`, `top:${u(m.y)}`, `width:${u(m.w)}`, `height:${u(Math.max(m.h, isLine(m.kind) ? 2 : 0))}`, `z-index:${3 + (m.z || 0)}`];
  parts.push(`font-size:${u(m.fs)}`);
  if (m.color) parts.push(`color:${m.color}`);
  return parts.join(';');
}

/** A sheet object: a shape model plus its cell anchor (top-left cell + inset), like pinned charts. */
function normalizeSheetShape(raw) {
  const m = normalizeShape(raw);
  if (!m) return null;
  const int = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null; };
  m.anchorCol = int(raw.anchorCol);
  m.anchorRow = int(raw.anchorRow);
  m.anchorDx = round1(num(raw.anchorDx, 0, -4000, 4000));
  m.anchorDy = round1(num(raw.anchorDy, 0, -4000, 4000));
  return m;
}

module.exports = {
  normalizeSheetShape,
  SLIDE_REF_W, SLIDE_REF_H, KINDS, DEFAULTS, isLine, newShapeId, normalizeShape, createShape,
  geometry, svgInner, standaloneSvg, wrapLines, toDataAttrs, fromDataAttrs, boxStyle,
};
