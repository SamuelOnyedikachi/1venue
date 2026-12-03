'use strict';
// Page setup (size/orientation/margins), Word-like pagination, Calibri default, status footer and zoom.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const { boot, client, signupPayload } = require('./helpers/server');
const P = require('../src/features/projects/page-setup');

const skip = !process.env.DATABASE_URL && process.env.DB_DRIVER !== 'sqlite' ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('page setup model: defaults, sizes, margins, custom clamping, units', () => {
  assert.deepEqual(P.normalize(null), { size: 'a4', orientation: 'portrait', margin: 'normal', unit: 'cm' });
  assert.deepEqual(P.normalize('{"size":"nope","orientation":"sideways","margin":"tiny"}'), P.normalize({}));
  assert.deepEqual(P.SIZE_ORDER, ['a4', 'a5', 'letter', 'legal', 'a3', 'b5']);
  assert.deepEqual(P.MARGIN_ORDER, ['normal', 'narrow', 'moderate', 'wide']);
  const a4 = P.dims({});
  assert.equal(a4.twips.w, 11906); assert.equal(a4.twips.h, 16838);
  for (const k of ['top', 'right', 'bottom', 'left']) { assert.equal(a4.twips[k], 1440, 'Normal = 1 in'); assert.equal(a4.px[k], 96); }
  assert.equal(a4.excelPaper, 9);
  const ll = P.dims({ size: 'letter', orientation: 'landscape', margin: 'narrow' });
  assert.deepEqual([ll.twips.w, ll.twips.h, ll.twips.left], [15840, 12240, 720]);
  assert.equal(ll.excelPaper, 1);
  const mod = P.dims({ margin: 'moderate' });
  assert.deepEqual([mod.inches.top, mod.inches.left], [1, 0.75]);
  const wide = P.dims({ margin: 'wide' });
  assert.deepEqual([wide.inches.left, wide.inches.right], [2, 2]);
  assert.deepEqual(Object.fromEntries(P.SIZE_ORDER.map((id) => [id, P.dims({ size: id }).excelPaper])), { a4: 9, a5: 11, letter: 1, legal: 5, a3: 8, b5: 13 });
  // Custom margins can never squeeze the text area below 25 mm.
  const c = P.normalize({ margin: 'custom', margins: { left: 150, right: 150, top: -3, bottom: 'x' } });
  assert.equal(c.margins.top, 25.4); assert.equal(c.margins.bottom, 25.4);
  assert.ok(210 - c.margins.left - c.margins.right >= 24.99);
  assert.equal(P.describe({ size: 'a5', orientation: 'landscape', margin: 'wide' }), 'A5 · Landscape · Wide margins');
  assert.equal(P.toUnit(25.4, 'in'), 1); assert.equal(P.toUnit(25.4, 'cm'), 2.54);
  assert.equal(P.fromUnit(1, 'in'), 25.4); assert.equal(P.fromUnit(2, 'cm'), 20);
});

test('pagination planner: nothing crosses the bottom margin; long blocks split by line; tables repeat headers', () => {
  const page = { contentH: 930, pageH: 1123, gap: 24 };
  const stride = page.pageH + page.gap;
  // Apply the plan and check every block (or line) sits inside some page's text area.
  const place = (blocks, plan) => {
    const out = [];
    let shift = 0; let bi = 0;
    const brk = new Map(plan.breaks.map((b) => [`${b.index}:${b.line == null ? '' : b.line}`, b]));
    for (const b of blocks) {
      const whole = brk.get(`${bi}:`);
      if (whole) shift += whole.shift;
      if (b.lines) {
        b.lines.forEach((L, li) => { const x = brk.get(`${bi}:${li}`); if (x && li > 0) shift += x.shift; out.push({ top: L.top + shift, bottom: L.bottom + shift, tall: false }); });
      } else out.push({ top: b.top + shift, bottom: b.bottom + shift, tall: b.bottom - b.top > page.contentH });
      bi++;
    }
    return out;
  };
  const inside = (r) => { const p = Math.floor((r.top + 0.5) / stride); return r.tall || (r.top >= p * stride - 0.5 && r.bottom <= p * stride + page.contentH + 0.5); };
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let run = 0; run < 25; run++) {
    const blocks = []; let y = 0;
    for (let i = 0; i < 60; i++) {
      const lineH = 17; const n = 1 + Math.floor(rnd() * (i % 9 === 0 ? 70 : 6));
      const lines = Array.from({ length: n }, (_, k) => ({ top: y + k * lineH, bottom: y + (k + 1) * lineH }));
      const isHeading = rnd() < 0.15;
      blocks.push({ top: y, bottom: y + n * lineH, splittable: !isHeading, lines: isHeading && n < 50 ? undefined : lines });
      if (isHeading && n < 50) delete blocks[blocks.length - 1].lines;
      y += n * lineH + 10;
    }
    const plan = P.planPages(blocks, page);
    const placed = place(blocks, plan);
    const bad = placed.filter((r) => !inside(r));
    assert.equal(bad.length, 0, `run ${run}: ${JSON.stringify(bad.slice(0, 3))}`);
    assert.ok(plan.pages >= 2);
  }
  // A 70-line paragraph starting near the bottom splits between lines, not as a whole block.
  const long = { top: 900, bottom: 900 + 70 * 17, splittable: true, lines: Array.from({ length: 70 }, (_, k) => ({ top: 900 + k * 17, bottom: 900 + (k + 1) * 17 })) };
  const plan = P.planPages([{ top: 0, bottom: 890 }, long], page);
  assert.equal(plan.breaks[0].index, 1); assert.equal(plan.breaks[0].line, 1, 'one line still fits on page 1');
  // A heading that does not fit moves whole; a forced page break starts a new page.
  const h = P.planPages([{ top: 0, bottom: 900 }, { top: 910, bottom: 950, splittable: false }], page);
  assert.deepEqual(h.breaks.map((b) => [b.index, b.line]), [[1, undefined]]);
  const f = P.planPages([{ top: 0, bottom: 20, forceAfter: true }, { top: 20, bottom: 40 }], page);
  assert.equal(f.pages, 2); assert.equal(f.breaks[0].at, stride);
  // A table row moving to a new page lands under the repeated header row.
  const t = P.planPages([{ top: 0, bottom: 920 }, { top: 920, bottom: 950, repeatH: 25 }], page);
  assert.equal(t.breaks[0].at, stride + 25);
});

test('client: Calibri default, page setup dropdown, footer views and zoom, Word-like pages', () => {
  const page = read('public/js/pages/project.js');
  const mod = read('public/js/pages/project-page.js');
  const css = read('public/css/src/20-pages/projects.css');
  const ext = read('scripts/project-editor-src/extensions.js');
  const entry = read('scripts/project-editor-src/entry.js');
  // Calibri first in both font pickers; @font-face prefers a local Calibri and falls back to bundled Carlito.
  assert.match(page, /const FONTS = \[\n {2}\[DOC_FONT, 'Calibri'\]/);
  assert.match(css, /font-family: 'Calibri';[^}]*src: local\('Calibri'\), url\('\/fonts\/Carlito-Regular\.woff2'\)/);
  for (const f of ['Regular', 'Bold', 'Italic', 'BoldItalic']) assert.ok(fs.statSync(path.join(root, `public/fonts/Carlito-${f}.woff2`)).size > 50000, f);
  assert.ok(fs.existsSync(path.join(root, 'public/fonts/OFL-carlito.txt')));
  assert.match(css, /font-size: 11pt; line-height: 1\.15;/);
  assert.match(css, /\[style\*="font-family: Inter"\][^{]*\{ font-family: var\(--doc-font\) !important; \}/, 'old Inter text shows as Calibri');
  assert.match(read('Dockerfile'), /fonts-crosextra-carlito/);
  // Margins are the page setup's, and nothing overflows the right margin.
  assert.match(css, /padding: var\(--pg-mt\) var\(--pg-mr\) var\(--pg-mb\) var\(--pg-ml\);/);
  assert.match(css, /overflow-wrap: anywhere/);
  assert.match(css, /table-layout: fixed; width: 100% !important/);
  assert.match(css, /max-height: var\(--pg-ch, 930px\)/);
  // Pagination: measured off-screen, planned by planPages, gaps as decorations (never in the Yjs doc).
  assert.match(entry, /if \(!isSlides\) extensions\.push\(PagePagination\)/);
  assert.match(ext, /planPages\(items/);
  assert.match(ext, /proj-line-gap/);
  assert.match(ext, /setMeta\('addToHistory', false\)/);
  assert.match(ext, /dataset\.layout !== 'web'/);
  // One page setup dropdown with orientation, six sizes and margin presets plus custom (cm/in), via the shared menu.
  assert.match(mod, /'Orientation'/); assert.match(mod, /'Size'/); assert.match(mod, /'Margins'/);
  assert.match(mod, /\['cm', 'in'\]/);
  assert.match(mod, /menu\(anchor, \[\], \{ header: panel, cls: 'proj-pgs-menu' \}\)/);
  assert.match(page, /kind === 'doc' && onPageSetup \? pageSetupBtn\(onPageSetup\)/);
  assert.match(page, /chart, (?:onObject \? objectBtn\(onObject\) : null, )?onPageSetup \? pageSetupBtn\(onPageSetup\) : null/);
  assert.match(page, /'data-tip': 'Page setup: size, orientation, margins'/);
  assert.match(page, /body: \{ pageSetup: next \}/);
  assert.match(page, /label: 'Undo', run: \(\) => setPageSetup\(prev/);
  // Footer: doc Print/Web Layout + page count; sheet Normal/Page Layout/Page Break Preview; zoom 10–400 per user per file.
  assert.match(page, /'Print Layout'/); assert.match(page, /'Web Layout'/);
  assert.match(page, /'Normal'/); assert.match(page, /'Page Layout'/); assert.match(page, /'Page Break Preview'/);
  assert.match(page, /`Page \$\{Math\.min\(cur, n\)\} of \$\{n\}`/);
  assert.match(mod, /ZOOM_MIN = 10/); assert.match(mod, /ZOOM_MAX = 400/);
  assert.match(mod, /proj-view:\$\{userId \|\| 'anon'\}:\$\{fileId \|\| 0\}/);
  assert.match(page, /e\.ctrlKey \|\| e\.metaKey\) \|\| !viewCtl/);
  assert.match(mod, /'Fit to width'/);
  assert.match(css, /@media \(max-width: 640px\) \{\n {2}\/\* On phones the footer is just the zoom\. \*\//);
  assert.match(mod, /export function paintSheetPages/);
  assert.match(css, /\.ps-breaks \.ps-break \{ border-top: 2px dashed/);
  // Live: another contributor's page setup change re-lays the pages out.
  assert.match(page, /JSON\.stringify\(currentFile\.pageSetup \|\| null\) !== before\) applyPageSetup\(\)/);
  const html = read('public/index.html');
  assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 115);
  assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 129);
});

test('exports: docx page size/margins/Calibri defaults; xlsx pageSetup, margins and print titles', async () => {
  const rich = require('../src/features/projects/export-rich');
  const X = require('../src/features/projects/sheet-xlsx');
  const xmlOf = async (buf, name) => (await JSZip.loadAsync(buf)).file(name).async('string');
  const def = await xmlOf(await rich.richDocx({ html: '<p style="font-family: Inter">Hello</p>' }), 'word/document.xml');
  assert.match(def, /<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"\/>/);
  assert.match(def, /<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/);
  const styles = await xmlOf(await rich.richDocx({ html: '<p>x</p>' }), 'word/styles.xml');
  assert.match(styles, /w:ascii="Calibri"/); assert.match(styles, /<w:sz w:val="22"\/>/); assert.match(styles, /w:line="276"/);
  assert.doesNotMatch(def + styles, /Inter/);
  const ll = await xmlOf(await rich.richDocx({ html: '<p>x</p>', pageSetup: { size: 'letter', orientation: 'landscape', margin: 'custom', margins: { top: 10, right: 20, bottom: 10, left: 20 } } }), 'word/document.xml');
  assert.match(ll, /<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"\/>/);
  assert.match(ll, /<w:pgMar w:top="567" w:right="1134" w:bottom="567" w:left="1134"/);
  // Tables: header row repeats on each page, rows never split.
  const tb = await xmlOf(await rich.richDocx({ html: '<table><tr><th>A</th></tr><tr><td>1</td></tr></table>' }), 'word/document.xml');
  assert.match(tb, /<w:cantSplit\/><w:tblHeader\/>/);
  const xl = await X.toXlsx(JSON.stringify({ data: [['Name', 'Amount'], ['a', '1'], ['b', '2'], ['c', '3']] }), 'S', { size: 'legal', orientation: 'landscape', margin: 'moderate' });
  const sh = await xmlOf(xl, 'xl/worksheets/sheet1.xml');
  assert.match(sh, /<pageSetup[^>]*paperSize="5"[^>]*orientation="landscape"[^>]*fitToWidth="1" fitToHeight="0"/);
  assert.match(sh, /<pageMargins left="0\.75" right="0\.75" top="1" bottom="1"/);
  assert.match(sh, /Page &amp;P of &amp;N/);
  assert.match(await xmlOf(xl, 'xl/workbook.xml'), /_xlnm\.Print_Titles/);
  const xd = await xmlOf(await X.toXlsx(JSON.stringify({ data: [['1']] }), 'S'), 'xl/worksheets/sheet1.xml');
  assert.match(xd, /paperSize="9"[^>]*orientation="portrait"/, 'default A4 portrait');
});

test('page setup is stored per file, synced, validated, and used by exports (server)', { skip, timeout: 60000 }, async (t) => {
  const s = await boot({ REMINDER_WORKER: 'false', REPLAY_WORKER: 'false', MESSAGES_RETENTION_WORKER: 'false' });
  t.after(() => s.stop());
  const owner = client(s.base);
  assert.equal((await owner.post('/api/signup', signupPayload())).status, 201);
  const project = (await owner.post('/api/projects', { title: 'Paper', visibility: 'private' })).body.project;
  const doc = (await owner.get(`/api/projects/${project.id}/files`)).body.files[0];
  assert.deepEqual(doc.pageSetup, { size: 'a4', orientation: 'portrait', margin: 'normal', unit: 'cm' }, 'old files default to A4 Normal');
  const r = await owner.patch(`/api/projects/${project.id}/files/${doc.id}`, { pageSetup: { size: 'b5', orientation: 'landscape', margin: 'custom', margins: { top: 12, right: 18, bottom: 12, left: 18 }, unit: 'in', junk: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.file.pageSetup, { size: 'b5', orientation: 'landscape', margin: 'custom', unit: 'in', margins: { top: 12, right: 18, bottom: 12, left: 18 } });
  assert.equal((await owner.get(`/api/projects/${project.id}/files/${doc.id}`)).body.file.pageSetup.size, 'b5');
  const slides = (await owner.post(`/api/projects/${project.id}/files`, { kind: 'slides', title: 'Deck' })).body.file;
  assert.equal((await owner.patch(`/api/projects/${project.id}/files/${slides.id}`, { pageSetup: { size: 'a3' } })).status, 400);
  await owner.post(`/api/projects/${project.id}/snapshot?file=${doc.id}`, { html: '<p>Own words of this file</p>', text: 'Own words of this file' });
  const other = (await owner.post(`/api/projects/${project.id}/files`, { kind: 'doc', title: 'Other', html: '<p>Somebody else</p>', text: 'Somebody else' })).body.file;
  await owner.patch(`/api/projects/${project.id}/files/${other.id}`, { title: 'Other renamed' });
  const ex = await fetch(`${s.base}/api/projects/${project.id}/export?format=docx&file=${doc.id}`, { headers: { cookie: owner.jar.header() } });
  assert.equal(ex.status, 200);
  const xml = await (await JSZip.loadAsync(Buffer.from(await ex.arrayBuffer()))).file('word/document.xml').async('string');
  assert.match(xml, /<w:pgSz w:w="14570" w:h="10318" w:orient="landscape"\/>/, 'B5 landscape');
  assert.match(xml, /Own words of this file/);
  assert.doesNotMatch(xml, /Somebody else/, 'a single-file export never includes the project rollup');
  // Duplicates keep the page setup.
  const dup = await owner.post(`/api/projects/${project.id}/files/${doc.id}/duplicate`);
  assert.equal(dup.body.file.pageSetup.size, 'b5');
});
