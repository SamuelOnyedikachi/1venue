'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('v102 sheet polish, templates, and cache', () => {
  it('bumps cache to ?v=102 and service worker to v116-2026-12-01', () => {
    const html = read('public/index.html');
    assert.match(html, /app\.css\?v=102/);
    assert.match(html, /app\.js\?v=102/);
    assert.match(html, /name="app-version" content="v116-2026-12-01"/);
    assert.match(read('public/sw.js'), /VERSION = 'v116-2026-12-01'/);
  });

  it('does not treat initial sheet padding as uncommitted changes', () => {
    const { sheetToText, compactSheetText, toCsv, MIN_ROWS } = require('../src/features/projects/sheet-csv');
    const empty = Array.from({ length: MIN_ROWS }, () => Array(8).fill(''));
    assert.equal(compactSheetText(toCsv(empty)), '');
    assert.equal(sheetToText({ rows: MIN_ROWS, cols: 8, data: [] }), '');
    const padded = toCsv(empty) + '\n';
    assert.equal(compactSheetText(padded), '');
    const { uncommittedDiff } = require('../src/features/projects/data');
    const diff = uncommittedDiff({ latest_snapshot_text: toCsv(empty), kind: 'sheet' }, { plain_text: '' }, { kind: 'sheet' });
    assert.equal(diff.changes, 0);
    const real = uncommittedDiff({ latest_snapshot_text: 'Item,Qty\nApples,2', kind: 'sheet' }, { plain_text: '' }, { kind: 'sheet' });
    assert.ok(real.changes > 0);
    const sheet = read('scripts/project-editor-src/sheet.js');
    assert.match(sheet, /let boot = true/);
    assert.match(sheet, /dirty: !silent/);
    assert.match(sheet, /compactSheetText/);
    assert.match(sheet, /if \(applying \|\| boot \|\| !canEdit\) return/);
    assert.match(read('public/js/pages/project.js'), /dirty !== false/);
  });

  it('keeps toolbar actions on the current sheet selection and wires undo/redo', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /function buildSheetRibbon/);
    assert.match(page, /holdSheetSel/);
    assert.match(page, /(bar|wrap)\.addEventListener\('mousedown', holdSheetSel\)/);
    assert.match(page, /ribBtn\('undo'/);
    assert.match(page, /ribBtn\('redo'/);
    const sheet = read('scripts/project-editor-src/sheet.js');
    assert.match(sheet, /let lastRange = null/);
    assert.match(sheet, /function cellsFromRange/);
    assert.match(sheet, /function selectedCells/);
    assert.match(sheet, /inst\.historyIndex = -1/);
  });

  it('pins the sheet tab bar and narrows the row index column', () => {
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /\[data-kind="sheet"\] \.proj-desk \{[^}]*overflow: hidden/s);
    assert.match(css, /proj-sheet-wrap \{[^}]*overflow: hidden/s);
    assert.match(css, /\.proj-sheet-tabs \{[^}]*flex: 0 0 auto/s);
    assert.match(css, /td\.jexcel_row/);
    assert.match(css, /width: 40px/);
    assert.match(read('scripts/project-editor-src/sheet.js'), /headCol\.setAttribute\('width', '40'\)/);
  });

  it('offers templates from the Files panel and ships real preview thumbnails', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /From template/);
    assert.match(page, /function openTemplatesDialog/);
    assert.match(page, /function templateThumb/);
    assert.match(page, /\/img\/templates\/' \+ tpl\.id \+ '\.webp'/);
    assert.match(page, /loading: 'lazy'/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /proj-template-thumb/);
    const ids = ['proposal', 'meeting-notes', 'report', 'budget', 'inventory', 'staff-roster', 'pitch-deck', 'project-update', 'event-agenda'];
    for (const id of ids) {
      const file = path.join(root, 'public/img/templates', id + '.webp');
      assert.ok(fs.existsSync(file), id + ' thumbnail missing');
      const size = fs.statSync(file).size;
      assert.ok(size > 800, id + ' thumbnail too small: ' + size);
      const buf = fs.readFileSync(file);
      assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
    }
  });

  it('uses a simple sidebar icon for Files collapse and expand', () => {
    const icons = read('public/js/icons.js');
    assert.match(icons, /sidebar: '<rect width="18" height="18" x="3" y="3" rx="2"\/><path d="M9 3v18"\/>'/);
    assert.equal(icons.includes('m16 15-3-3'), false);
    assert.equal(icons.includes('m14 9 3 3-3 3'), false);
    const page = read('public/js/pages/project.js');
    assert.match(page, /icon\(wide \? 'sidebar' : 'chevronDown', \{ size: 16, stroke: 1\.75 \}\)/);
    assert.match(page, /Collapse sidebar/);
    assert.match(page, /Expand sidebar/);
  });
});
