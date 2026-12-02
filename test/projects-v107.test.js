'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const src = (f) => import(path.join(ROOT, 'scripts/project-editor-src', f));

describe('v107 versions', () => {
  it('bumps cache to ?v=107+ and service worker to v121+', () => {
    const html = read('public/index.html');
    // Forward-compatible: later releases bump these again.
    assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 107);
    assert.ok(Number((html.match(/app\.js\?v=(\d+)/) || [])[1]) >= 107);
    assert.ok(Number((html.match(/name="app-version" content="v(\d+)-/) || [])[1]) >= 121);
    assert.ok(Number((html.match(/data-asset="(\d+)"/) || [])[1]) >= 82);
    assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 121);
  });
});

describe('v107 borders', () => {
  const sq = (x0, y0, x1, y1) => { const c = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) c.push({ x, y }); return c; };
  const nameOf = (x, y) => 'ABCDEFGH'[x] + (y + 1);

  it('None clears every border set by All, Outer and Inner, including neighbours', async () => {
    const { planBorders, applyPlan } = await src('sheet-borders.js');
    const store = {};
    const cells = sq(1, 1, 3, 3);
    for (const mode of ['all', 'outer', 'inner', 'top', 'left']) applyPlan(store, planBorders({ mode, cells, color: '#ff0000', width: 'medium' }), nameOf);
    assert.ok(Object.keys(store).length > 0);
    // a neighbour outside the selection owns the shared edge as well
    applyPlan(store, planBorders({ mode: 'right', cells: [{ x: 0, y: 2 }], color: '#00f' }), nameOf);
    applyPlan(store, planBorders({ mode: 'none', cells: sq(0, 0, 4, 4) }), nameOf);
    assert.deepEqual(store, {});
  });

  it('None on a sub-range removes the shared edge held by the neighbour cell', async () => {
    const { planBorders, applyPlan } = await src('sheet-borders.js');
    const store = {};
    applyPlan(store, planBorders({ mode: 'all', cells: sq(0, 0, 2, 0) }), nameOf);
    applyPlan(store, planBorders({ mode: 'none', cells: [{ x: 1, y: 0 }] }), nameOf);
    assert.equal(store.B1, undefined);
    assert.equal(store.A1.right, undefined);
    assert.equal(store.C1.left, undefined);
    assert.ok(store.A1.left && store.C1.right);
  });

  it('Outer writes the shared edge on the neighbour and uses the picked colour', async () => {
    const { planBorders, applyPlan } = await src('sheet-borders.js');
    const store = {};
    applyPlan(store, planBorders({ mode: 'outer', cells: sq(1, 1, 2, 2), color: '#16a34a', width: 'thick' }), nameOf);
    assert.equal(store.B2.top.color, '#16a34a');
    assert.equal(store.B2.top.w, 3);
    assert.equal(store.B1.bottom.style, '3px solid #16a34a');
    assert.equal(store.B2.right, undefined);
  });
});

describe('v107 currency', () => {
  it('uses exact symbols and falls back to Naira', async () => {
    const c = await src('sheet-currency.js');
    assert.equal(c.FALLBACK_CURRENCY, 'NGN');
    assert.equal(c.symbolFor('NGN', 'en-NG'), '₦');
    assert.equal(c.symbolFor('GHS', 'en'), '₵');
    assert.equal(c.symbolFor('KES', 'en'), 'KSh');
    assert.equal(c.symbolFor('ZAR', 'en'), 'R');
    assert.equal(c.symbolFor('EGP', 'en'), 'E£');
    assert.equal(c.symbolFor('INR', 'en'), '₹');
    assert.equal(c.toCurrencyFormat(''), 'cur:NGN');
    assert.equal(c.currencyOf('cur:EUR'), 'EUR');
    assert.equal(c.currencyOf('$#,##0.00'), '');
    assert.ok(c.CURRENCY_CODES.length >= 30);
  });

  it('names currencies in the viewer language and builds locale-aware masks', async () => {
    const c = await src('sheet-currency.js');
    assert.match(c.currencyName('NGN', 'fr'), /naira/i);
    assert.notEqual(c.currencyName('EUR', 'fr'), c.currencyName('EUR', 'en'));
    const mEn = c.currencyMask('NGN', 'en-NG');
    const mDe = c.currencyMask('EUR', 'de-DE');
    assert.ok(mEn.includes('₦'));
    assert.match(mDe, /,00/); // decimal comma in German
    const opts = c.currencyOptions('en', 'GHS');
    assert.ok(opts.find((o) => o.code === 'NGN' && o.symbol === '₦'));
  });
});

describe('v107 chart stability', () => {
  it('signature ignores no-op updates and changes with data', async () => {
    const { chartSignature, CHART_SETTLE_MS } = await src('sheet-charts.js');
    const model = { type: 'bar', theme: 'default', legend: true, title: 'T' };
    const cfg = { labels: ['a', 'b'], datasets: [{ label: 'x', data: [1, 2] }] };
    assert.equal(chartSignature(model, cfg), chartSignature({ ...model }, JSON.parse(JSON.stringify(cfg))));
    assert.notEqual(chartSignature(model, cfg), chartSignature(model, { ...cfg, datasets: [{ label: 'x', data: [1, 3] }] }));
    assert.ok(CHART_SETTLE_MS >= 600);
  });

  it('draws update charts in place, not by recreating', () => {
    const s = read('scripts/project-editor-src/sheet-charts.js');
    assert.match(s, /update\('none'\)/);
    const e = read('scripts/project-editor-src/sheet-embed-view.js');
    assert.match(e, /export function updateEmbedChart/);
  });
});

describe('v107 slide templates', () => {
  const { TEMPLATES_BY_KIND } = require('../src/features/projects/templates');
  it('ships three rich free-layout decks with icons, shapes and gradients', () => {
    const decks = TEMPLATES_BY_KIND.slides;
    assert.equal(decks.length, 3);
    for (const d of decks) {
      const slides = d.html.match(/<section /g) || [];
      assert.ok(slides.length >= 5, d.id + ' has several slides');
      assert.equal((d.html.match(/data-layout="free"/g) || []).length, slides.length);
      assert.match(d.html, /linear-gradient/);
      assert.ok((d.html.match(/<img data-type="slide-box"/g) || []).length >= 8, d.id + ' has icons');
      assert.ok((d.html.match(/border-radius/g) || []).length >= 10, d.id + ' has shapes');
      for (const m of d.html.matchAll(/src="(\/img\/slide-icons\/[^"]+)"/g)) assert.ok(fs.existsSync(path.join(ROOT, 'public', m[1])), m[1]);
      assert.ok(fs.existsSync(path.join(ROOT, 'public/img/templates', d.id + '.webp')));
    }
    assert.equal(read('public/js/pages/project-templates.js').includes('slide-icons'), true);
  });
});

describe('v107 present mode', () => {
  it('renders the clone inside editor ancestors on a fixed scaled canvas', () => {
    const js = read('public/js/pages/project.js');
    assert.match(js, /proj-page proj-present-canvas/);
    assert.match(js, /ProseMirror proj-doc/);
    assert.match(js, /SLIDE_W = 960/);
    assert.match(js, /scale\(' \+ scale/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.doesNotMatch(css, /\.proj-present-slide \{\s*display: block !important/);
    assert.match(css, /\.proj-slide\[data-layout="title"\] \{ display: flex/);
    assert.match(css, /\.proj-present-canvas \{/);
  });
});

describe('v107 borders in the grid + slide seeding', () => {
  it('clears borders through the object form (empty values are ignored by setStyle(cell,key,value))', () => {
    const s = read('scripts/project-editor-src/sheet.js');
    assert.match(s, /function paintBorderSide/);
    assert.match(s, /inst\.setStyle\(\{ \[name\]: key \+ ':' \}, null, null, true\)/);
    assert.doesNotMatch(s, /inst\.setStyle\(name, 'border-' \+ side, css \|\| ''/);
  });

  it('server seeding keeps slide structure, backgrounds and free-layout boxes', async () => {
    const { htmlToPmJSON, editorSchema } = require('../src/features/projects/ydoc');
    const { TEMPLATES } = require('../src/features/projects/templates');
    const json = htmlToPmJSON(TEMPLATES['pitch-deck'].html);
    const slides = json.content.filter((n) => n.type === 'slide');
    assert.equal(slides.length, 6);
    assert.equal(slides[0].attrs.layout, 'free');
    assert.match(slides[0].attrs.bg, /linear-gradient/);
    const boxes = slides[0].content.filter((n) => n.attrs && n.attrs.box === '1');
    assert.ok(boxes.length > 10);
    assert.match(boxes[0].attrs.boxStyle, /position:absolute/);
    const schema = await editorSchema();
    assert.doesNotThrow(() => schema.nodeFromJSON(json).check());
  });
});
