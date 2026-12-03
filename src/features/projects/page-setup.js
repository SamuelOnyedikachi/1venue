'use strict';
// Page setup for docs and sheets: paper size, orientation and margins.
// One model shared by the server (exports) and the editor bundle (pagination, page view).
// Lengths are stored in millimetres; Word/Excel units are derived from them.

const MM_PER_IN = 25.4;
const PX_PER_MM = 96 / MM_PER_IN; // CSS px at 96 dpi

// Excel paperSize codes (ECMA-376 ST_PaperSize). B5 is JIS B5, the "B5" Word and Excel show.
const SIZES = {
  a4: { id: 'a4', label: 'A4', w: 210, h: 297, excel: 9, hint: '21 × 29.7 cm' },
  a5: { id: 'a5', label: 'A5', w: 148, h: 210, excel: 11, hint: '14.8 × 21 cm' },
  letter: { id: 'letter', label: 'Letter', w: 215.9, h: 279.4, excel: 1, hint: '8.5 × 11 in' },
  legal: { id: 'legal', label: 'Legal', w: 215.9, h: 355.6, excel: 5, hint: '8.5 × 14 in' },
  a3: { id: 'a3', label: 'A3', w: 297, h: 420, excel: 8, hint: '29.7 × 42 cm' },
  b5: { id: 'b5', label: 'B5', w: 182, h: 257, excel: 13, hint: '18.2 × 25.7 cm' },
};
const SIZE_ORDER = ['a4', 'a5', 'letter', 'legal', 'a3', 'b5'];

// Word's margin presets (inches): top, right, bottom, left.
const IN = (t, r, b, l) => ({ top: t * MM_PER_IN, right: r * MM_PER_IN, bottom: b * MM_PER_IN, left: l * MM_PER_IN });
const MARGINS = {
  normal: { id: 'normal', label: 'Normal', ...IN(1, 1, 1, 1), hint: '2.54 cm all round' },
  narrow: { id: 'narrow', label: 'Narrow', ...IN(0.5, 0.5, 0.5, 0.5), hint: '1.27 cm all round' },
  moderate: { id: 'moderate', label: 'Moderate', ...IN(1, 0.75, 1, 0.75), hint: '2.54 cm top/bottom, 1.91 cm sides' },
  wide: { id: 'wide', label: 'Wide', ...IN(1, 2, 1, 2), hint: '2.54 cm top/bottom, 5.08 cm sides' },
};
const MARGIN_ORDER = ['normal', 'narrow', 'moderate', 'wide'];
const SIDES = ['top', 'right', 'bottom', 'left'];

const DEFAULT = Object.freeze({ size: 'a4', orientation: 'portrait', margin: 'normal', unit: 'cm' });
// The smallest text area we allow, so a custom margin can never squeeze the page to nothing.
const MIN_TEXT_MM = 25;

const round2 = (n) => Math.round(n * 100) / 100;

/** Page size in mm for a setup, honouring orientation. */
function paper(ps) {
  const s = SIZES[ps.size] || SIZES.a4;
  return ps.orientation === 'landscape' ? { w: s.h, h: s.w } : { w: s.w, h: s.h };
}

/** Clean any stored or posted value into a valid setup. Unknown input becomes the default (A4 portrait, Normal). */
function normalize(input) {
  let v = input;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { v = null; } }
  if (!v || typeof v !== 'object') v = {};
  const out = {
    size: SIZES[v.size] ? v.size : DEFAULT.size,
    orientation: v.orientation === 'landscape' ? 'landscape' : 'portrait',
    margin: v.margin === 'custom' || MARGINS[v.margin] ? v.margin : DEFAULT.margin,
    unit: v.unit === 'in' ? 'in' : 'cm',
  };
  if (out.margin === 'custom') {
    const src = v.margins && typeof v.margins === 'object' ? v.margins : {};
    const pg = paper(out);
    const m = {};
    for (const k of SIDES) {
      const n = Number(src[k]);
      m[k] = Number.isFinite(n) && n >= 0 ? n : MARGINS.normal[k];
    }
    // Keep at least MIN_TEXT_MM of text area each way by shrinking the offending pair proportionally.
    const fit = (a, b, total) => {
      const room = total - MIN_TEXT_MM;
      if (m[a] + m[b] > room) { const k = room / (m[a] + m[b]); m[a] *= k; m[b] *= k; }
    };
    fit('left', 'right', pg.w);
    fit('top', 'bottom', pg.h);
    out.margins = {};
    for (const k of SIDES) out.margins[k] = round2(m[k]);
  }
  return out;
}

/** Margins in mm for a (normalized) setup. */
function marginsMm(ps) {
  if (ps.margin === 'custom' && ps.margins) return { ...ps.margins };
  const p = MARGINS[ps.margin] || MARGINS.normal;
  return { top: p.top, right: p.right, bottom: p.bottom, left: p.left };
}

/** Everything a renderer needs: paper and margins in mm, CSS px, twips (Word) and inches (Excel). */
function dims(input) {
  const ps = normalize(input);
  const pg = paper(ps);
  const m = marginsMm(ps);
  const px = (mm) => round2(mm * PX_PER_MM);
  const tw = (mm) => Math.round((mm / MM_PER_IN) * 1440);
  const inch = (mm) => Math.round((mm / MM_PER_IN) * 1000) / 1000;
  return {
    setup: ps,
    mm: { w: pg.w, h: pg.h, ...m },
    px: { w: px(pg.w), h: px(pg.h), top: px(m.top), right: px(m.right), bottom: px(m.bottom), left: px(m.left), contentW: px(pg.w - m.left - m.right), contentH: px(pg.h - m.top - m.bottom) },
    twips: { w: tw(pg.w), h: tw(pg.h), top: tw(m.top), right: tw(m.right), bottom: tw(m.bottom), left: tw(m.left), contentW: tw(pg.w - m.left - m.right) },
    inches: { top: inch(m.top), right: inch(m.right), bottom: inch(m.bottom), left: inch(m.left) },
    excelPaper: (SIZES[ps.size] || SIZES.a4).excel,
  };
}

/** Human summary, e.g. "A4 · Portrait · Normal margins". */
function describe(input) {
  const ps = normalize(input);
  return `${SIZES[ps.size].label} · ${ps.orientation === 'landscape' ? 'Landscape' : 'Portrait'} · ${ps.margin === 'custom' ? 'Custom' : MARGINS[ps.margin].label} margins`;
}

/** mm <-> display unit for the custom margin inputs. */
const toUnit = (mm, unit) => round2(unit === 'in' ? mm / MM_PER_IN : mm / 10);
const fromUnit = (v, unit) => (unit === 'in' ? Number(v) * MM_PER_IN : Number(v) * 10);

/**
 * Pagination planner (pure). Given blocks in natural (unpaginated) layout, decide where each page starts.
 * blocks: [{ top, bottom, forceBefore?, forceAfter?, lines?: [{ top, bottom }] | () => lines, splittable?, repeatH? }]
 *   top/bottom: border-box edges in content coordinates (0 = first line of page 1's text area).
 *   repeatH: for a table row, the height of the header row repeated at the top of a new page.
 *   lines: line boxes of a text block, so a block taller than the room left can split between lines.
 * page: { contentH, pageH, gap, top } where top is the top margin (text starts that far into each sheet).
 * Returns { pages, breaks: [{ index, line?, shift }] } where shift = how far the block (or line) must move down so
 * it starts at the top of the next page's text area. Nothing ever crosses the bottom margin unless a single line
 * (or an unsplittable block) is taller than a whole text area.
 */
function planPages(blocks, page) {
  const H = page.contentH;
  const stride = page.pageH + page.gap; // distance between the text-area tops of consecutive sheets
  let shift = 0; // how far everything after the last break has moved down
  let pageNo = 0;
  const breaks = [];
  const bottomOf = (p) => p * stride + H; // text-area bottom of page p, in the paginated coordinates
  const topOf = (p) => p * stride;
  let firstOnPage = true;
  const moveTo = (naturalTop, i, line, repeatH) => {
    pageNo += 1;
    // A table row that moves to a new page sits under a repeated header row of height repeatH.
    const target = topOf(pageNo) + (line == null && repeatH ? repeatH : 0);
    const s = target - naturalTop; // new total shift so naturalTop lands on target
    breaks.push({ index: i, ...(line != null ? { line } : {}), shift: Math.max(0, s - shift), at: target });
    shift = s;
    firstOnPage = true;
  };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.forceBefore && !firstOnPage) moveTo(b.top, i, null, b.repeatH);
    let top = b.top + shift;
    let bottom = b.bottom + shift;
    if (bottom > bottomOf(pageNo) + 0.5) {
      const tall = b.bottom - b.top > H;
      const wantSplit = tall || b.splittable;
      const got = wantSplit ? (typeof b.lines === 'function' ? b.lines() : b.lines) : null;
      const lines = Array.isArray(got) && got.length > 1 ? got : null;
      if (lines) {
        // Split between lines: walk the lines and start a new page before the first one that does not fit.
        let started = !firstOnPage || top > topOf(pageNo) + 0.5;
        for (let li = 0; li < lines.length; li++) {
          const L = lines[li];
          if (L.bottom + shift > bottomOf(pageNo) + 0.5) {
            if (li === 0) { if (started) moveTo(b.top, i, null, b.repeatH); }
            else moveTo(L.top, i, li);
          }
          started = true;
        }
        firstOnPage = false;
        continue;
      }
      if (!firstOnPage) {
        moveTo(b.top, i, null, b.repeatH);
        top = b.top + shift; bottom = b.bottom + shift;
      }
      // An unsplittable block taller than a page stays where it is (images are scaled to fit by CSS/export).
    }
    firstOnPage = false;
    if (b.forceAfter && i < blocks.length - 1) {
      const nb = blocks[i + 1];
      moveTo(nb.top, i + 1, null, nb.repeatH);
      firstOnPage = true;
      // The next block has been placed by the forced break already; skip its own forceBefore.
      if (nb.forceBefore) nb.forceBefore = false;
    }
  }
  return { pages: pageNo + 1, breaks };
}

module.exports = { SIZES, SIZE_ORDER, MARGINS, MARGIN_ORDER, SIDES, DEFAULT, MM_PER_IN, PX_PER_MM, normalize, paper, marginsMm, dims, describe, toUnit, fromUnit, planPages };
