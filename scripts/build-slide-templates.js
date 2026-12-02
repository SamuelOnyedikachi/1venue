'use strict';

/**
 * Builds the three rich slide templates (pitch-deck, project-update, event-agenda).
 * Slides are free-layout: a themed background (gradient), accent shapes, inline icons
 * (SVG files generated from the 1venue icon set into public/img/slide-icons) and text
 * boxes positioned with container-query units, so a slide looks identical in the editor,
 * the thumbnail and Present mode. Run: node scripts/build-slide-templates.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SERVER_FILE = path.join(ROOT, 'src/features/projects/templates.js');
const CLIENT_FILE = path.join(ROOT, 'public/js/pages/project-templates.js');
const ICON_DIR = path.join(ROOT, 'public/img/slide-icons');

const U = 'cqw';
const num = (v) => String(Math.round(v * 1000) / 1000);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let ICONS = {};
const usedIcons = new Map();

function geom(x, y, w, h) {
  let s = `position:absolute;left:${num(x)}${U};top:${num(y)}${U};`;
  if (w != null) s += `width:${num(w)}${U};`;
  if (h != null) s += `height:${num(h)}${U};`;
  return s;
}
function css(o) {
  return Object.entries(o || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}:${v}`).join(';');
}

/** Filled shape (an empty block with a background). */
function rect(x, y, w, h, bg, o = {}) {
  const st = geom(x, y, w, h) + 'margin:0;' + css({
    background: bg, 'border-radius': o.r != null ? `${num(o.r)}${U}` : null, border: o.border, 'box-shadow': o.shadow, opacity: o.op,
  });
  return `<p data-type="slide-box" style="${esc(st)}"></p>`;
}
const circle = (x, y, d, bg, o = {}) => rect(x, y, d, d, bg, { ...o, r: d / 2 });

/** Text block. */
function text(x, y, w, h, content, o = {}) {
  const tag = o.tag || 'p';
  const st = geom(x, y, w, h) + 'margin:0;padding:0;' + css({
    'font-size': `${num(o.size || 1.6)}${U}`,
    'line-height': o.lh || 1.3,
    'font-weight': o.weight || 400,
    color: o.color || '#0f172a',
    'text-align': o.align || 'left',
    'letter-spacing': o.ls || null,
    'text-transform': o.tt || null,
    'font-style': o.italic ? 'italic' : null,
  });
  return `<${tag} data-type="slide-box" style="${esc(st)}">${o.raw ? content : esc(content)}</${tag}>`;
}

function iconFile(name, color) {
  const body = ICONS[name];
  if (!body) throw new Error('unknown icon ' + name);
  const hex = String(color).replace('#', '').toLowerCase();
  const file = `${name}-${hex}.svg`;
  if (!usedIcons.has(file)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#${hex}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body.replace(/currentColor/g, '#' + hex)}</svg>\n`;
    usedIcons.set(file, svg);
  }
  return `/img/slide-icons/${file}`;
}
function icon(name, color, x, y, s) {
  const st = geom(x, y, s, s) + `margin:0;object-fit:contain;`;
  return `<img data-type="slide-box" src="${iconFile(name, color)}" alt="" style="${esc(st)}">`;
}
/** Icon on a tinted rounded tile. */
function tile(name, color, tint, x, y, s, o = {}) {
  const r = o.r != null ? o.r : s * 0.28;
  return rect(x, y, s, s, tint, { r }) + icon(name, color, x + s * 0.24, y + s * 0.24, s * 0.52);
}
/** Dashed image drop-zone. */
function imagePlaceholder(x, y, w, h, label, o = {}) {
  const c = o.color || '#94a3b8';
  return rect(x, y, w, h, o.bg || '#f8fafc', { r: o.r != null ? o.r : 1.4, border: `0.15${U} dashed ${c}` })
    + icon('image', c, x + w / 2 - 1.8, y + h / 2 - 3.2, 3.6)
    + text(x, y + h / 2 + 1.4, w, 2.6, label, { size: 1.2, weight: 600, color: c, align: 'center' });
}
function slide(bg, inner, layout = 'free') {
  return `<section data-type="slide" data-layout="${layout}" class="proj-slide" data-bg="${esc(bg)}" style="${esc('background:' + bg + ';position:relative;overflow:hidden;padding:0;')}">${inner}</section>`;
}
const label = (x, y, str, color, w = 40) => text(x, y, w, 2.4, str, { size: 1.15, weight: 700, color, ls: '.16em', tt: 'uppercase' });
const h2 = (x, y, w, h, str, color, size = 3.6) => text(x, y, w, h, str, { tag: 'h2', size, weight: 800, color, lh: 1.12, ls: '-.01em' });

/* ------------------------------------------------------------------ pitch deck */
function pitch() {
  const IND = '#6366f1', VIO = '#8b5cf6', CY = '#22d3ee', PK = '#f472b6', AM = '#fbbf24';
  const dark1 = 'linear-gradient(135deg,#1e1b4b 0%,#312e81 55%,#4c1d95 100%)';
  const dark2 = 'linear-gradient(135deg,#0f172a 0%,#1e1b4b 100%)';
  const ask = 'linear-gradient(135deg,#4c1d95 0%,#312e81 55%,#1e1b4b 100%)';
  const light = '#f8fafc';
  const s = [];

  s.push(slide(dark1, [
    circle(66, -14, 50, 'rgba(99,102,241,.32)'), circle(80, 30, 30, 'rgba(34,211,238,.16)'), circle(58, 38, 13, 'rgba(244,114,182,.22)'),
    rect(66, 15, 25, 26, 'rgba(255,255,255,.08)', { r: 2.2, border: '1px solid rgba(255,255,255,.18)' }),
    rect(69, 18.5, 19, 3.2, 'rgba(255,255,255,.16)', { r: 1.6 }), rect(69, 24.5, 13, 2.2, 'rgba(255,255,255,.1)', { r: 1.1 }),
    rect(69, 29, 6, 8, CY, { r: .8 }), rect(76.5, 31.5, 6, 5.5, IND, { r: .8 }), rect(84, 27, 4, 10, PK, { r: .8 }),
    rect(8, 9, 24, 4.4, 'rgba(255,255,255,.12)', { r: 2.2 }),
    icon('sparkles', '#c7d2fe', 9.4, 10, 2.4),
    text(12.6, 9.7, 19, 3, 'Seed round · [Date]', { size: 1.25, weight: 600, color: '#c7d2fe', ls: '.04em' }),
    rect(8, 17.5, 8, .8, CY, { r: .4 }),
    text(8, 20, 56, 17, 'A sharper way to grow', { tag: 'h1', size: 6.4, weight: 800, color: '#ffffff', lh: 1.06, ls: '-.02em' }),
    text(8, 39, 50, 7, '[Company] · one workspace for documents, sheets and decks', { size: 1.9, color: '#c7d2fe', lh: 1.4 }),
    text(8, 50, 50, 3, '[Founder name] · [email] · [website]', { size: 1.3, color: '#a5b4fc' }),
  ].join('')));

  const prob = [
    ['alert', '#ef4444', '#fee2e2', 'Scattered work', 'Plans live in one tool, numbers in another and decks in a third.'],
    ['clock', '#f59e0b', '#fef3c7', 'Slow decisions', 'Every review starts with hunting for the latest version.'],
    ['coin', IND, '#e0e7ff', 'Hidden cost', 'Rework and hand-offs quietly eat budget every quarter.'],
  ];
  s.push(slide(light, [
    circle(84, -10, 30, 'rgba(99,102,241,.08)'),
    label(6, 6, 'The problem', IND),
    h2(6, 9.5, 66, 12, 'Teams lose time stitching tools together', '#0f172a'),
    ...prob.map(([ic, c, tint, t, b], i) => {
      const x = 6 + i * 30;
      return rect(x, 26, 28, 24, '#ffffff', { r: 1.6, border: '1px solid #e2e8f0', shadow: '0 .4cqw 1.6cqw rgba(15,23,42,.06)' })
        + rect(x, 26, 28, .7, c, { r: .35 })
        + tile(ic, c, tint, x + 2.2, 29, 5.6)
        + text(x + 2.2, 36.2, 24, 3, t, { size: 2, weight: 700 })
        + text(x + 2.2, 40.2, 24, 8.5, b, { size: 1.35, color: '#475569', lh: 1.5 });
    }),
  ].join('')));

  s.push(slide(dark2, [
    circle(70, 30, 40, 'rgba(99,102,241,.2)'),
    label(6, 7, 'The insight', CY),
    h2(6, 10.5, 46, 17, 'Work is better when it lives in one room', '#ffffff', 4),
    text(6, 29.5, 42, 7, 'Documents, sheets and slides share one live source of truth, so numbers never go stale.', { size: 1.6, color: '#cbd5e1', lh: 1.5 }),
    ...['Live data inside every deck', 'One place for feedback', 'Ready to present in a click'].map((t, i) =>
      icon('checkCircle', CY, 6, 39 + i * 5, 2.6) + text(9.8, 39.2 + i * 5, 40, 3, t, { size: 1.6, weight: 500, color: '#f1f5f9' })),
    rect(56, 8, 38, 41, 'rgba(255,255,255,.07)', { r: 2, border: '1px solid rgba(255,255,255,.14)' }),
    tile('zap', '#ffffff', 'rgba(99,102,241,.8)', 59, 11, 5.4),
    text(59, 18.5, 30, 6.5, '3.2×', { size: 5, weight: 800, color: '#ffffff', lh: 1 }),
    text(59, 25, 32, 3, 'faster review cycles', { size: 1.4, color: '#a5b4fc' }),
    rect(60, 41.5, 5, 5, IND, { r: .6 }), rect(67, 38, 5, 8.5, '#818cf8', { r: .6 }), rect(74, 34, 5, 12.5, CY, { r: .6 }), rect(81, 30, 5, 16.5, VIO, { r: .6 }),
    rect(59, 47, 30, .25, 'rgba(255,255,255,.25)'),
  ].join('')));

  const feats = [['fileText', 'Docs', 'Write with live, linked numbers.', IND], ['chart', 'Sheets', 'Model, chart and share in place.', CY], ['presentation', 'Decks', 'Present straight from the data.', PK]];
  s.push(slide(light, [
    label(6, 6, 'The product', VIO),
    h2(6, 9.5, 70, 8, 'One workspace, three superpowers', '#0f172a'),
    ...feats.map(([ic, t, b, c], i) => {
      const x = 6 + i * 30;
      return rect(x, 22, 28, 28, '#ffffff', { r: 1.6, border: '1px solid #e2e8f0', shadow: '0 .4cqw 1.6cqw rgba(15,23,42,.06)' })
        + rect(x + 2.2, 24.2, 6.6, 6.6, `linear-gradient(135deg,${c},${VIO})`, { r: 1.7 })
        + icon(ic, '#ffffff', x + 3.7, 25.7, 3.6)
        + text(x + 2.2, 33, 24, 3, t, { size: 2.2, weight: 800 })
        + text(x + 2.2, 37, 24, 6, b, { size: 1.4, color: '#475569', lh: 1.5 })
        + rect(x + 2.2, 44.2, 9.5, 3.2, '#eef2ff', { r: 1.6 })
        + text(x + 2.2, 44.8, 9.5, 2.2, 'Included', { size: 1.05, weight: 700, color: IND, align: 'center' });
    }),
  ].join('')));

  const stats = [['120+', 'Pilot teams', CY], ['3.2×', 'Faster reviews', PK], ['48%', 'Weekly active', AM], ['4.8/5', 'Satisfaction', '#a5b4fc']];
  s.push(slide(dark2, [
    circle(-8, 36, 30, 'rgba(139,92,246,.18)'),
    label(6, 6, 'Traction', CY),
    h2(6, 9.5, 70, 8, 'Early signals are strong', '#ffffff'),
    ...stats.map(([n, l, c], i) => {
      const x = 6 + i * 22.5;
      return rect(x, 23, 20.5, 19, 'rgba(255,255,255,.07)', { r: 1.6, border: '1px solid rgba(255,255,255,.14)' })
        + rect(x + 2, 25, 3, .6, c, { r: .3 })
        + text(x + 2, 27.2, 17, 7, n, { size: 4.4, weight: 800, color: c, lh: 1 })
        + text(x + 2, 35.6, 17, 3, l, { size: 1.4, color: '#cbd5e1' });
    }),
    text(6, 45.8, 40, 2.6, 'Pilot goal · 150 teams', { size: 1.3, weight: 600, color: '#c7d2fe' }),
    text(60, 45.8, 34, 2.6, '80%', { size: 1.3, weight: 700, color: CY, align: 'right' }),
    rect(6, 49.5, 88, 1.4, 'rgba(255,255,255,.12)', { r: .7 }),
    rect(6, 49.5, 70.4, 1.4, `linear-gradient(90deg,${IND},${CY})`, { r: .7 }),
  ].join('')));

  const uses = [['users', 'Hiring', '40%', 40, CY], ['brush', 'Product polish', '35%', 35, PK], ['userCheck', 'Design partners', '25%', 25, AM]];
  s.push(slide(ask, [
    circle(74, -16, 46, 'rgba(244,114,182,.16)'), circle(-10, 38, 34, 'rgba(34,211,238,.12)'),
    rect(41, 6.5, 18, 4.2, 'rgba(255,255,255,.14)', { r: 2.1 }),
    text(41, 7.2, 18, 3, 'The ask', { size: 1.3, weight: 700, color: '#e0e7ff', ls: '.16em', tt: 'uppercase', align: 'center' }),
    text(10, 13, 80, 14, 'A partner to fund the next two quarters', { tag: 'h2', size: 4.4, weight: 800, color: '#ffffff', align: 'center', lh: 1.1, ls: '-.01em' }),
    text(15, 28.5, 70, 4, 'Raising [Amount] to hire, polish the product and onboard our first design partners.', { size: 1.6, color: '#c7d2fe', align: 'center', lh: 1.45 }),
    ...uses.map(([ic, t, p, v, c], i) => {
      const x = 10 + i * 27;
      return rect(x, 36.5, 25, 15.5, 'rgba(255,255,255,.09)', { r: 1.6, border: '1px solid rgba(255,255,255,.18)' })
        + icon(ic, c, x + 2, 38.4, 3)
        + text(x + 6, 38.5, 12, 3, p, { size: 2.4, weight: 800, color: '#ffffff', lh: 1.1 })
        + text(x + 2, 43.2, 21, 2.6, t, { size: 1.4, weight: 600, color: '#e0e7ff' })
        + rect(x + 2, 47.4, 21, 1.1, 'rgba(255,255,255,.16)', { r: .55 })
        + rect(x + 2, 47.4, 21 * v / 40, 1.1, c, { r: .55 });
    }),
  ].join('')));

  return s;
}

/* -------------------------------------------------------------- project update */
function update() {
  const G = '#059669', T = '#0d9488', A = '#f59e0b', R = '#ef4444', GL = '#ecfdf5', INK = '#064e3b';
  const heroBg = 'linear-gradient(120deg,#ecfdf5 0%,#f0fdfa 52%,#e0f2fe 100%)';
  const s = [];
  const pill = (x, y, w, t, bg, c) => rect(x, y, w, 3.6, bg, { r: 1.8 }) + circle(x + 1.4, y + 1.2, 1.2, c) + text(x + 3.4, y + .7, w - 3.8, 2.4, t, { size: 1.15, weight: 700, color: c });

  s.push(slide(heroBg, [
    rect(0, 0, 3, 56.25, `linear-gradient(180deg,${G},${T})`),
    circle(60, -16, 54, 'rgba(16,185,129,.1)'), circle(84, 34, 26, 'rgba(14,165,233,.1)'),
    rect(63, 9, 30, 38, `linear-gradient(145deg,${G},${T} 70%,#0891b2)`, { r: 2.4, shadow: '0 1.2cqw 3cqw rgba(5,150,105,.28)' }),
    circle(80, -2, 22, 'rgba(255,255,255,.12)'),
    icon('activity', '#ffffff', 68, 15, 8),
    text(68, 28, 22, 3, 'Status', { size: 1.4, weight: 600, color: '#a7f3d0', ls: '.14em', tt: 'uppercase' }),
    text(68, 32, 22, 7, 'Week [n]', { size: 4, weight: 800, color: '#ffffff', lh: 1 }),
    text(68, 40, 22, 3, 'Overall · On track', { size: 1.4, color: '#d1fae5' }),
    rect(9, 9.5, 22, 4.2, '#d1fae5', { r: 2.1 }),
    text(9, 10.2, 22, 3, 'Project update', { size: 1.25, weight: 700, color: '#047857', ls: '.14em', tt: 'uppercase', align: 'center' }),
    text(9, 18, 50, 14, 'Project update', { tag: 'h1', size: 6.2, weight: 800, color: INK, lh: 1.04, ls: '-.02em' }),
    text(9, 33, 48, 4, '[Project] · [Date] · Week [n]', { size: 1.9, color: '#047857' }),
    pill(9, 42.5, 15.5, 'Schedule', '#d1fae5', G), pill(26, 42.5, 15.5, 'Scope', '#fef3c7', '#b45309'), pill(42.5, 42.5, 15.5, 'Quality', '#d1fae5', G),
  ].join('')));

  const shipped = ['Release candidate is in review', 'New onboarding flow is live', 'Reporting dashboard v1 shipped'];
  s.push(slide('#f8fafc', [
    label(6, 6, 'This period', G),
    h2(6, 9.5, 70, 8, 'What shipped and what we learned', '#0f172a'),
    rect(6, 22, 54, 28, '#ffffff', { r: 1.6, border: '1px solid #e2e8f0', shadow: '0 .4cqw 1.6cqw rgba(15,23,42,.06)' }),
    text(8.5, 24, 30, 3, 'Shipped', { size: 1.5, weight: 700, color: G, ls: '.1em', tt: 'uppercase' }),
    ...shipped.map((t, i) => icon('checkCircle', G, 8.5, 29.2 + i * 6.2, 3) + text(12.8, 29.4 + i * 6.2, 44, 3, t, { size: 1.75, weight: 500 })),
    rect(63, 22, 31, 13.5, `linear-gradient(135deg,${G},${T})`, { r: 1.6 }),
    text(65.5, 24, 14, 6.5, '12', { size: 4.6, weight: 800, color: '#ffffff', lh: 1 }),
    text(65.5, 31, 26, 3, 'items shipped', { size: 1.35, color: '#d1fae5' }),
    icon('listChecks', '#a7f3d0', 87, 24, 4),
    rect(63, 37.5, 31, 12.5, '#ffffff', { r: 1.6, border: '1px solid #e2e8f0' }),
    text(65.5, 39.2, 14, 6, '94%', { size: 4, weight: 800, color: T, lh: 1 }),
    text(65.5, 45, 26, 3, 'delivered on time', { size: 1.35, color: '#475569' }),
    icon('timer', T, 88, 40, 3.6),
  ].join('')));

  const rows = [['Schedule', 'On track', 'Release candidate lands one week ahead of plan.', 88, G, '#d1fae5'], ['Scope', 'Watch', 'Two requests added; one deferred to the next period.', 64, '#d97706', '#fef3c7'], ['Quality', 'On track', 'No critical defects open; test coverage is up.', 92, G, '#d1fae5']];
  s.push(slide('#f8fafc', [
    label(6, 5, 'Progress', G),
    h2(6, 8.2, 70, 8, 'A short read of the work', '#0f172a', 3.4),
    ...rows.map(([t, st, ev, p, c, tint], i) => {
      const y = 19.5 + i * 11.8;
      return rect(6, y, 88, 10, '#ffffff', { r: 1.4, border: '1px solid #e2e8f0' })
        + rect(6, y, .8, 10, c, { r: .4 })
        + text(9, y + 1.6, 18, 3, t, { size: 1.9, weight: 700 })
        + text(9, y + 5.2, 44, 3, ev, { size: 1.2, color: '#64748b' })
        + rect(57, y + 4.2, 22, 1.3, '#e2e8f0', { r: .65 }) + rect(57, y + 4.2, 22 * p / 100, 1.3, c, { r: .65 })
        + text(81, y + 3.2, 5, 3, p + '%', { size: 1.4, weight: 700, color: '#334155', align: 'right' })
        + rect(87, y + 2.7, 6, 3.4, tint, { r: 1.7 })
        + text(87, y + 3.3, 6, 2.4, st === 'On track' ? 'OK' : 'Watch', { size: 1, weight: 700, color: c, align: 'center' });
    }),
  ].join('')));

  s.push(slide('#f8fafc', [
    label(6, 6, 'Risks and decisions', G, 60),
    h2(6, 9.5, 80, 8, 'The calls we need from this room', '#0f172a'),
    rect(6, 22, 43, 28, '#ffffff', { r: 1.6, border: '1px solid #e2e8f0', shadow: '0 .4cqw 1.6cqw rgba(15,23,42,.06)' }),
    rect(6, 22, 43, .8, R, { r: .4 }),
    tile('alert', R, '#fee2e2', 8.4, 25, 5.6),
    text(15.5, 25.6, 30, 4.4, 'Risk', { size: 2.2, weight: 800 }),
    text(8.4, 32.6, 38, 8, 'Vendor delay may move the launch by one week if not resolved.', { size: 1.5, color: '#334155', lh: 1.5 }),
    rect(8.4, 44, 14, 3.2, '#fef2f2', { r: 1.6 }), text(8.4, 44.6, 14, 2.4, 'Owner · [Name]', { size: 1.05, weight: 700, color: '#b91c1c', align: 'center' }),
    rect(51, 22, 43, 28, '#ffffff', { r: 1.6, border: '1px solid #e2e8f0', shadow: '0 .4cqw 1.6cqw rgba(15,23,42,.06)' }),
    rect(51, 22, 43, .8, G, { r: .4 }),
    tile('flag', G, '#d1fae5', 53.4, 25, 5.6),
    text(60.5, 25.6, 30, 4.4, 'Decision needed', { size: 2.2, weight: 800 }),
    text(53.4, 32.6, 38, 8, 'Approve an extra QA week so the release keeps its quality bar.', { size: 1.5, color: '#334155', lh: 1.5 }),
    rect(53.4, 44, 14, 3.2, '#ecfdf5', { r: 1.6 }), text(53.4, 44.6, 14, 2.4, 'Due · [Date]', { size: 1.05, weight: 700, color: '#047857', align: 'center' }),
  ].join('')));

  const steps = [['1', 'calendar', 'Plan the next sprint', '[Owner] · [Date]'], ['2', 'users', 'Review with stakeholders', '[Owner] · [Date]'], ['3', 'flag', 'Ship and report back', '[Owner] · [Date]']];
  s.push(slide('linear-gradient(135deg,#064e3b 0%,#0f766e 100%)', [
    circle(72, -18, 50, 'rgba(255,255,255,.07)'), circle(-8, 40, 28, 'rgba(255,255,255,.06)'),
    label(6, 6, 'Next', '#6ee7b7'),
    h2(6, 9.5, 80, 8, 'The work for the coming period', '#ffffff'),
    rect(10, 33.8, 80, .5, 'rgba(255,255,255,.28)', { r: .25 }),
    ...steps.map(([n, ic, t, o], i) => {
      const x = 10 + i * 28.5;
      return rect(x - 1, 22, 24, 8.5, 'rgba(255,255,255,.1)', { r: 1.4, border: '1px solid rgba(255,255,255,.16)' })
        + icon(ic, '#a7f3d0', x + 1, 24.2, 4)
        + circle(x, 31.5, 5.6, '#ffffff') + text(x, 32.7, 5.6, 3.2, n, { size: 2.4, weight: 800, color: G, align: 'center', lh: 1 })
        + text(x - 1, 39, 25, 6, t, { size: 1.9, weight: 700, color: '#ffffff', lh: 1.25 })
        + text(x - 1, 46, 25, 3, o, { size: 1.3, color: '#a7f3d0' });
    }),
  ].join('')));

  return s;
}

/* --------------------------------------------------------------- event agenda */
function agenda() {
  const OR = '#f97316', PK = '#ec4899', VI = '#8b5cf6', AM = '#f59e0b';
  const warm = 'linear-gradient(135deg,#f97316 0%,#ec4899 58%,#8b5cf6 100%)';
  const s = [];
  const chip = (ic, x, y, w, t) => rect(x, y, w, 4.6, 'rgba(255,255,255,.18)', { r: 2.3, border: '1px solid rgba(255,255,255,.28)' }) + icon(ic, '#ffffff', x + 1.5, y + 1.1, 2.4) + text(x + 4.6, y + 1.1, w - 5, 2.6, t, { size: 1.35, weight: 600, color: '#ffffff' });

  s.push(slide(warm, [
    circle(62, -18, 58, 'rgba(255,255,255,.12)'), circle(78, 24, 34, 'rgba(255,255,255,.1)'), circle(54, 40, 14, 'rgba(255,255,255,.12)'),
    rect(70, 12, 20, 24, 'rgba(255,255,255,.95)', { r: 2, shadow: '0 1.4cqw 3cqw rgba(76,29,149,.28)' }),
    rect(70, 12, 20, 6.5, '#ffffff', { r: 2 }), rect(70, 12, 20, 6.5, `linear-gradient(90deg,${OR},${PK})`, { r: 2 }),
    text(70, 13.6, 20, 3.4, 'Event day', { size: 1.5, weight: 700, color: '#ffffff', align: 'center', ls: '.12em', tt: 'uppercase' }),
    text(70, 20.5, 20, 8, '[dd]', { size: 5.6, weight: 800, color: '#be185d', align: 'center', lh: 1 }),
    text(70, 29.5, 20, 3, '[Month]', { size: 1.7, weight: 600, color: '#9d174d', align: 'center' }),
    text(8, 11, 40, 3, 'You are invited', { size: 1.5, weight: 700, color: '#ffe4e6', ls: '.18em', tt: 'uppercase' }),
    rect(8, 15.2, 8, .8, '#ffffff', { r: .4 }),
    text(8, 18, 54, 16, 'Event agenda', { tag: 'h1', size: 6.8, weight: 800, color: '#ffffff', lh: 1.04, ls: '-.02em' }),
    text(8, 33.5, 50, 4, '[Event name] — a day of ideas and conversation', { size: 1.9, color: '#ffe4e6', lh: 1.35 }),
    chip('calendar', 8, 44, 17, '[Date]'), chip('mapPin', 27, 44, 17, '[Place]'), chip('clock', 46, 44, 19, '09:30 – 16:30'),
  ].join('')));

  const info = [['door', 'Doors open', '09:00 · Main entrance'], ['mapPin', 'Main hall', 'Level 2 · follow the signs'], ['wifi', 'Wi-Fi', '[Network] · [Password]']];
  s.push(slide('#fff7ed', [
    circle(-8, -10, 28, 'rgba(249,115,22,.1)'),
    label(6, 6, 'Welcome', OR),
    h2(6, 9.5, 50, 16, 'Glad you are here', '#7c2d12', 4.4),
    text(6, 20.5, 46, 10, 'Doors, arrivals and a short opening — how the day will run and how to take part.', { size: 1.7, color: '#9a3412', lh: 1.5 }),
    imagePlaceholder(60, 6, 34, 26, 'Add an event photo', { bg: '#ffedd5', color: '#fb923c' }),
    ...info.map(([ic, t, b], i) => {
      const x = 6 + i * 30;
      return rect(x, 37, 28, 13, '#ffffff', { r: 1.5, border: '1px solid #fed7aa', shadow: '0 .3cqw 1.2cqw rgba(154,52,18,.08)' })
        + tile(ic, OR, '#ffedd5', x + 2, 39.5, 5.6)
        + text(x + 8.8, 39.4, 18, 3, t, { size: 1.6, weight: 700, color: '#7c2d12' })
        + text(x + 8.8, 43.4, 18.5, 5, b, { size: 1.15, color: '#9a3412', lh: 1.35 });
    }),
  ].join('')));

  const sessionSlide = (bg, accent, tint, ink, lab, title, rows) => slide(bg, [
    circle(80, -14, 40, tint),
    label(6, 6, lab, accent),
    h2(6, 9.5, 70, 8, title, ink),
    ...rows.map(([time, t, d, ic], i) => {
      const y = 22 + i * 10.4;
      return rect(6, y, 88, 9, '#ffffff', { r: 1.5, border: '1px solid ' + tint, shadow: '0 .3cqw 1.2cqw rgba(15,23,42,.05)' })
        + rect(8, y + 2.1, 12, 4.8, accent, { r: 2.4 })
        + text(8, y + 3.1, 12, 3, time, { size: 1.55, weight: 800, color: '#ffffff', align: 'center' })
        + text(23, y + 1.4, 56, 3.4, t, { size: 1.9, weight: 700, color: ink })
        + text(23, y + 5.2, 56, 3, d, { size: 1.25, color: '#64748b' })
        + tile(ic, accent, tint, 86, y + 1.9, 5.2);
    }),
  ].join(''));

  s.push(sessionSlide('#ffffff', OR, '#ffedd5', '#7c2d12', 'Morning', 'Opening and first sessions', [
    ['09:30', 'Opening remarks', 'Welcome from the host and the day at a glance', 'mic'],
    ['10:00', 'First session', '[Speaker] on [topic]', 'users'],
    ['11:15', 'Conversation', 'Panel and open questions from the room', 'chat'],
  ]));
  s.push(sessionSlide('#fdf2f8', PK, '#fce7f3', '#831843', 'Afternoon', 'Hands-on and showcase', [
    ['13:30', 'Workshops', 'Pick a track and build something together', 'wrench'],
    ['15:00', 'Showcase', 'Teams share what they made', 'star'],
    ['16:15', 'Close', 'Thanks, next steps and where to continue', 'heart'],
  ]));

  const speakers = [['[Speaker one]', '[Role, Company]', OR], ['[Speaker two]', '[Role, Company]', PK], ['[Speaker three]', '[Role, Company]', VI]];
  s.push(slide('linear-gradient(135deg,#faf5ff 0%,#fdf2f8 100%)', [
    label(6, 6, 'Speakers', VI),
    h2(6, 9.5, 70, 8, 'Who you will hear from', '#4c1d95'),
    ...speakers.map(([n, r, c], i) => {
      const x = 6 + i * 30;
      return rect(x, 22, 28, 28, '#ffffff', { r: 1.6, border: '1px solid #e9d5ff' })
        + circle(x + 7, 24.5, 14, '#f3e8ff', { border: `0.15${U} dashed ${c}` })
        + icon('camera', c, x + 11.4, 29.5, 5.2)
        + text(x, 40, 28, 3.4, n, { size: 1.8, weight: 700, color: '#3b0764', align: 'center' })
        + text(x, 44, 28, 3, r, { size: 1.3, color: '#7e22ce', align: 'center' });
    }),
  ].join('')));

  s.push(slide('linear-gradient(135deg,#8b5cf6 0%,#ec4899 60%,#f97316 100%)', [
    circle(60, -20, 56, 'rgba(255,255,255,.12)'), circle(-10, 34, 34, 'rgba(255,255,255,.1)'),
    icon('sparkles', '#ffffff', 47.5, 9, 5),
    text(10, 17, 80, 12, 'Thank you', { tag: 'h2', size: 6.6, weight: 800, color: '#ffffff', align: 'center', lh: 1.05, ls: '-.02em' }),
    text(20, 30.5, 60, 6, 'The one thing to take away, and where to continue the conversation.', { size: 1.8, color: '#fce7f3', align: 'center', lh: 1.45 }),
    chip('mail', 22, 42, 25, '[email]'), chip('globe', 53, 42, 25, '[website]'),
  ].join('')));

  return s;
}

/* ----------------------------------------------------------------------- main */
function plain(htmlSlides) {
  return htmlSlides.map((h) => {
    const m = h.match(/<h[12][^>]*>([^<]*)<\/h[12]>/);
    return m ? m[1] : null;
  }).filter(Boolean);
}

async function main() {
  ICONS = (await import(path.join(ROOT, 'public/js/icons.js'))).ICONS;
  const { TEMPLATES } = require(SERVER_FILE);
  const defs = {
    'pitch-deck': { slides: pitch(), blurb: 'A bold investor deck with gradients, icons, stat cards and a clear ask.', preview: 'Problem · Product · Traction · Ask' },
    'project-update': { slides: update(), blurb: 'A clean status deck with RAG tracking, stat cards and a next-steps timeline.', preview: 'Shipped · Progress · Risks · Next' },
    'event-agenda': { slides: agenda(), blurb: 'A vibrant agenda deck with a timeline of sessions, speakers and a warm close.', preview: 'Welcome · Sessions · Speakers · Close' },
  };
  for (const [id, d] of Object.entries(defs)) {
    if (!TEMPLATES[id]) throw new Error('missing template ' + id);
    TEMPLATES[id] = { ...TEMPLATES[id], blurb: d.blurb, preview: d.preview, html: d.slides.join(''), text: plain(d.slides).join('\n') };
  }
  const byKind = {};
  for (const t of Object.values(TEMPLATES)) (byKind[t.kind] = byKind[t.kind] || []).push(t);
  // keep the original ordering of each kind
  const orig = require(SERVER_FILE).TEMPLATES_BY_KIND;
  for (const k of Object.keys(orig)) byKind[k] = orig[k].map((t) => TEMPLATES[t.id]);

  const ascii = (o) => JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  fs.writeFileSync(SERVER_FILE, `'use strict';\nconst TEMPLATES = ${ascii(TEMPLATES)};\nconst TEMPLATES_BY_KIND = ${ascii(byKind)};\nfunction templateById(id) { return TEMPLATES[id] || null; }\nmodule.exports = { TEMPLATES, TEMPLATES_BY_KIND, templateById };\n`);
  fs.writeFileSync(CLIENT_FILE, `export const TEMPLATES = ${ascii(TEMPLATES)};\nexport const TEMPLATES_BY_KIND = ${ascii(byKind)};\nexport function templateById(id) { return TEMPLATES[id] || null; }\n`);
  fs.mkdirSync(ICON_DIR, { recursive: true });
  for (const f of fs.readdirSync(ICON_DIR)) if (f.endsWith('.svg')) fs.unlinkSync(path.join(ICON_DIR, f));
  for (const [f, svg] of usedIcons) fs.writeFileSync(path.join(ICON_DIR, f), svg);
  console.log('templates written;', usedIcons.size, 'icons');
}

main().catch((e) => { console.error(e); process.exit(1); });
