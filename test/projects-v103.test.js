'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('v103 mobile-only compact project editor', () => {
  it('bumps cache to ?v=103 and service worker to v117-2026-12-01', () => {
    const html = read('public/index.html');
    assert.match(html, /app\.css\?v=103/);
    assert.match(html, /app\.js\?v=103/);
    assert.match(html, /name="app-version" content="v117-2026-12-01"/);
    assert.match(html, /data-asset="78"/);
    assert.match(read('public/sw.js'), /VERSION = 'v117-2026-12-01'/);
  });

  it('hides the site topbar and editor footer on mobile while a project is open', () => {
    const css = read('public/css/src/20-pages/projects.css');
    const page = read('public/js/pages/project.js');
    assert.match(page, /document\.body\.classList\.add\('proj-open'\)/);
    assert.match(page, /document\.body\.classList\.remove\('proj-open'\)/);
    const mobile = css.split('@media (max-width: 820px)');
    assert.ok(mobile.length > 1, 'missing 820px breakpoint');
    const last = mobile.slice(1).join('\n');
    assert.match(last, /body\.proj-open \{[^}]*--top-h: 0px/s);
    assert.match(last, /body\.proj-open \.topbar \{[^}]*display: none !important/s);
    assert.match(last, /body\.proj-open \.proj-foot \{[^}]*display: none !important/s);
    const desk = css.split('@media (min-width: 821px)').pop();
    assert.match(desk, /\.rib-mobile/);
    assert.match(desk, /display: none !important/);
  });

  it('compacts the mobile title row and keeps desktop chrome line 2 unchanged', () => {
    const page = read('public/js/pages/project.js');
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(page, /proj-title-cluster/);
    assert.match(page, /proj-title-status/);
    assert.match(page, /\$\{n\} unc\./);
    assert.match(page, /compact: true/);
    assert.match(page, /textContent = 'Error'/);
    assert.match(page, /icon\('check', \{ size: 15 \}\)/);
    assert.match(page, /\$\{n\} uncommitted change/);
    const mobile = css.split('@media (max-width: 820px)').slice(1).join('\n');
    assert.match(mobile, /\.proj-chrome-line2 \{[^}]*display: none !important/s);
    assert.match(mobile, /\[data-mode="uncommitted"\] \.proj-title/);
    const desktopCss = read('public/css/src/20-pages/projects.css');
    assert.match(desktopCss, /@media \(min-width: 821px\)[\s\S]*\.proj-title-status \{[^}]*display: none !important/s);
  });

  it('uses grouped mobile ribbons with a Templates group after undo/redo', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /function attachRibbonGroups/);
    assert.match(page, /function buildTemplateStrip/);
    assert.match(page, /ribGroupBtn\('layers', 'Templates'/);
    // Templates button is built immediately after undo/redo in both editors.
    assert.match(page, /const undo = ribBtn\('undo'[\s\S]*?const redo = ribBtn\('redo'[\s\S]*?ribGroupBtn\('layers', 'Templates'/s);
    assert.match(page, /\/img\/templates\/\$\{encodeURIComponent\(tpl\.id\)\}\.webp/);
    assert.match(page, /function templateApplyDialog/);
    assert.match(page, /Replace content/);
    assert.match(page, /Insert below/);
    assert.match(page, /Add as new tab/);
    assert.match(page, /Append slides/);
    assert.match(page, /function applyTemplateToEditor/);
    assert.match(page, /importWorkbook/);
    assert.match(page, /addSheet/);
    assert.match(page, /insertContentAt/);
    assert.match(page, /EDITOR_MOBILE_MQ = '\(max-width: 820px\)'/);
  });

  it('moves slide +/layout/theme into a Slide group on mobile and keeps Present standalone', () => {
    const page = read('public/js/pages/project.js');
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(page, /ribGroupBtn\('presentation', 'Slide'/);
    assert.match(page, /groups\.slide = /);
    assert.match(page, /proj-present-btn rib-mobile/);
    assert.match(page, /function paintSlideBar/);
    const mobile = css.split('@media (max-width: 820px)').slice(1).join('\n');
    assert.match(mobile, /\.proj-slide-bar \{[^}]*display: none !important/s);
    assert.match(mobile, /\.proj-ribbon \.proj-present-btn/);
  });

  it('spaces group icons and makes the sub-row scroll, with a visible mobile formula bar', () => {
    const css = read('public/css/src/20-pages/projects.css');
    const mobile = css.split('@media (max-width: 820px)').slice(1).join('\n');
    assert.match(mobile, /\.proj-ribbon \{[^}]*gap: 6px/s);
    assert.match(mobile, /\.proj-rib-sub \{[^}]*gap: 8px/s);
    assert.match(mobile, /\.proj-rib-sub \{[^}]*overflow-x: auto/s);
    assert.match(mobile, /width: 32px/);
    assert.match(mobile, /height: 32px/);
    assert.match(mobile, /height: 36px/);
    assert.match(mobile, /\.proj-fx/);
    const files = css.split('@media (max-width: 640px)').pop();
    assert.match(files, /\.proj-files-head \{[^}]*height: 36px/s);
  });
});
