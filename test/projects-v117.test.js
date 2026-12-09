'use strict';
// Steady view (remote edits above the reader never move the view) and the Ctrl/Cmd+Enter hard page break.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const Y = require('yjs');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('page break round-trips through ydoc.js and Yjs, and stays between its paragraphs', async () => {
  const ydoc = require('../src/features/projects/ydoc');
  const html = '<p>Before</p><div data-type="page-break" class="proj-page-break" contenteditable="false"></div><p>After</p>';
  const doc = new Y.Doc();
  const res = await ydoc.seedOrRepair(doc, { html, text: 'Before\nAfter' });
  assert.equal(res.changed, true);
  const types = (n) => (n.content || []).map((c) => c.type);
  const json = ydoc.jsonFromYDoc(doc);
  assert.deepEqual(types(json), ['paragraph', 'pageBreak', 'paragraph']);
  // Another client applying the update gets the same document.
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  assert.deepEqual(types(ydoc.jsonFromYDoc(peer)), ['paragraph', 'pageBreak', 'paragraph']);
  // The legacy markup (label span inside) still imports as a break.
  const legacy = new Y.Doc();
  await ydoc.seedOrRepair(legacy, { html: '<p>A</p><div data-type="page-break" class="proj-page-break"><span class="proj-page-break-label">Page break</span></div><p>B</p>', text: 'A\nB' });
  assert.deepEqual(types(ydoc.jsonFromYDoc(legacy)), ['paragraph', 'pageBreak', 'paragraph']);
  assert.doesNotMatch(ydoc.textFromYDoc(legacy), /Page break/);
});

test('objects survive a server re-seed too (shape nodes are part of the server schema)', async () => {
  const ydoc = require('../src/features/projects/ydoc');
  const S = require('../src/features/projects/shapes');
  const m = S.normalizeShape({ kind: 'star', x: 10, y: 20, w: 100, h: 80, text: 'Hi' });
  const attrs = Object.entries(S.toDataAttrs(m)).map(([k, v]) => `${k}="${v}"`).join(' ');
  const html = `<section data-type="slide" class="proj-slide"><h1>T</h1><div data-type="shape" data-space="slide" class="proj-shape-anchor"><div class="proj-shape" ${attrs}><div class="proj-shape-text">Hi</div></div></div></section>`;
  const doc = new Y.Doc();
  await ydoc.seedOrRepair(doc, { html, text: 'T' });
  const slide = ydoc.jsonFromYDoc(doc).content[0];
  const shape = slide.content.find((c) => c.type === 'shapeObject');
  assert.ok(shape, 'shape kept');
  assert.equal(shape.attrs.kind, 'star'); assert.equal(shape.attrs.text, 'Hi'); assert.equal(shape.attrs.space, 'slide');
});

test('exports: DOCX gets a real page break, PDF (LibreOffice) starts the next text on page 2', async () => {
  const rich = require('../src/features/projects/export-rich');
  const html = '<p>Alpha first page</p><div data-type="page-break" class="proj-page-break" contenteditable="false"></div><p>Beta second page</p>';
  const docx = await rich.richDocx({ html });
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml').async('string');
  assert.match(xml, /<w:br w:type="page"\/>/);
  assert.ok(xml.indexOf('Alpha first page') < xml.indexOf('w:type="page"') && xml.indexOf('w:type="page"') < xml.indexOf('Beta second page'));
  assert.doesNotMatch(xml, />Page break</, 'the editor-only label never reaches the export');
  const pdf = await rich.officePdf(docx, 'docx').catch(() => null);
  if (!pdf) return; // LibreOffice not installed here
  const { PDFDocument } = require('pdf-lib');
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 2);
});

test('Ctrl/Cmd+Enter page break: one node for button and shortcut, marker is editor-only, hints mention it', () => {
  const ext = read('scripts/project-editor-src/extensions.js');
  assert.match(ext, /'Mod-Enter': \(\) => \(inSlides\(\) \|\| !this\.editor\.isEditable \? false : this\.editor\.commands\.setPageBreak\(\)\)/);
  assert.match(ext, /priority: 1000/, 'wins over the hard-break Mod-Enter');
  assert.match(ext, /Backspace: \(\) =>/);
  assert.match(ext, /forceAfter: forced/);
  assert.doesNotMatch(ext.slice(ext.indexOf('export const PageBreak'), ext.indexOf('export const CommentMark')), /proj-page-break-label/);
  const page = read('public/js/pages/project.js');
  assert.match(page, /onBreak: \(\) => edApi\?\.editor\.chain\(\)\.focus\(\)\.setPageBreak\(\)\.run\(\)/);
  assert.match(page, /Page break \(Ctrl\+Enter\)/);
  assert.match(page, /Ctrl\+Enter page break/);
  const css = read('public/css/src/20-pages/projects.css');
  assert.match(css, /\.proj-page-break::after \{\n {2}content: 'Page break';/);
  assert.match(css, /\.proj-app\[data-kind="doc"\] \.proj-foot \.hint-brk \{ display: inline; \}/);
});

test('steady view: remote and reflow transactions are anchored, the reader\'s own typing is not', () => {
  const sv = read('scripts/project-editor-src/steady-view.js');
  assert.match(sv, /ySyncPluginKey/);
  assert.match(sv, /const remote = !!\(sync && sync\.isChangeOrigin && !sync\.isUndoRedoOperation\)/);
  assert.match(sv, /const layout = !remote && !tr\.docChanged && !!tr\.getMeta\(pageKey\)/);
  assert.match(sv, /requestAnimationFrame\(settle\)/);
  assert.match(sv, /for \(let i = 0; i < 3; i\+\+\)/, 'measure, adjust, re-measure (zoom and rounding)');
  assert.match(sv, /view\.hasFocus\(\) && view\.editable/);
  assert.doesNotMatch(sv, /setTimeout\(\(\) => orig|queueMicrotask\(\(\) => orig/, 'the document update is never deferred');
  const entry = read('scripts/project-editor-src/entry.js');
  assert.match(entry, /extensions\.push\(ShapeObject, SteadyView\)/);
  // Page-gap decorations follow a collaborator's whole-document replace as one changed range.
  const ext = read('scripts/project-editor-src/extensions.js');
  assert.match(ext, /function decoMapping\(tr\)/);
  assert.doesNotMatch(ext.split('\n').filter((l) => /^import /.test(l)).join('\n'), /y-prosemirror/, 'extensions.js also loads on the server: no second Yjs copy');
  assert.match(ext, /old\.map\(decoMapping\(tr\), tr\.doc\)/);
  assert.match(read('public/css/src/20-pages/projects.css'), /\.proj-desk, \.proj-page, \.proj-page \.ProseMirror \{ overflow-anchor: none; \}/);
  assert.match(read('public/vendor/project-editor/index.js'), /steadyView/);
  assert.ok(fs.existsSync(path.join(root, 'scripts/verify-steady-view.mjs')));
  const html = read('public/index.html');
  assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 117);
  assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 131);
});
