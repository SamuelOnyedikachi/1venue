'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('v106 text-only cards, overlays, scrollbars, pinned scroll, deploy resilience', () => {
  it('bumps cache to ?v=106+ and service worker to v120+', () => {
    const html = read('public/index.html');
    // Forward-compatible: later releases bump these again.
    assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 106);
    assert.ok(Number((html.match(/app\.js\?v=(\d+)/) || [])[1]) >= 106);
    assert.ok(Number((html.match(/name="app-version" content="v(\d+)-/) || [])[1]) >= 120);
    assert.ok(Number((html.match(/data-asset="(\d+)"/) || [])[1]) >= 81);
    assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 120);
  });

  it('renders project cards without a thumbnail column', () => {
    const js = read('public/js/pages/projects.js');
    assert.doesNotMatch(js, /thumbPreview|proj-card-thumb/);
    assert.doesNotMatch(read('public/css/src/20-pages/projects.css'), /proj-card-thumb/);
    assert.doesNotMatch(read('src/features/projects/data.js'), /attachPreviews/);
  });

  it('keeps sheet dialogs above their scrim', () => {
    const css = read('public/css/src/20-pages/projects.css');
    assert.doesNotMatch(css, /\.proj-chart-settings \{[^}]*z-index: 90/);
    assert.match(css, /\.proj-sheet-tab-menu \{ position: fixed; z-index: 2010/);
    assert.match(css, /::-webkit-scrollbar-thumb/);
    assert.match(css, /--chart-clip-top/);
  });

  it('serves a stale-safe service worker and a one-shot stylesheet heal', () => {
    const sw = read('public/sw.js');
    assert.match(sw, /const ASSETS = 'assets-shared'/);
    assert.match(sw, /ignoreSearch: true/);
    assert.match(sw, /bad asset/);
    const html = read('public/index.html');
    assert.match(html, /venue\.cssHeal/);
    assert.match(html, /sessionStorage\.getItem\(KEY\)/);
  });

  it('lets pinned charts scroll away (negative offsets) instead of clamping', async () => {
    const pin = await import(pathToFileURL(path.join(root, 'scripts/project-editor-src/sheet-chart-pin.js')).href);
    const cols = [40, 120, 200, 280];
    const rows = [24, 48, 72, 96];
    const a = pin.anchorFromOffset(130, 60, cols, rows); // anchored to B2 (+10,+12)
    // grid scrolled down 100px and right 50px: every edge shifts
    const sc = rows.map((v) => v - 100);
    const sx = cols.map((v) => v - 50);
    const pos = pin.offsetFromAnchor(a, sx, sc);
    assert.deepEqual(pos, { x: 80, y: -40 });
    assert.ok(pos.y < 0, 'chart moves above the viewport rather than sticking at 0');
    const src = read('scripts/project-editor-src/sheet-charts.js');
    assert.doesNotMatch(src, /rec\.model\.x = Math\.max\(0, pos\.x\)/);
    assert.match(src, /layer\.style\.setProperty\('--chart-clip-top'/);
  });
});
