'use strict';
// Present is read-only (template slides kept intact), the command bar never covers the editor footer,
// and objects (shapes, lines, text boxes) in docs, slides and sheets, with their exports.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const { boot, client, signupPayload } = require('./helpers/server');
const S = require('../src/features/projects/shapes');

const skip = !process.env.DATABASE_URL && process.env.DB_DRIVER !== 'sqlite' ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const fnBody = (src, name) => {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  let depth = 0; let j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) return src.slice(j, k + 1); }
  return '';
};

/** The HTML the editor saves for an object (see shape-node.js renderHTML). */
function shapeHtml(model, space) {
  const m = S.normalizeShape(model);
  const attrs = Object.entries(S.toDataAttrs(m)).map(([k, v]) => `${k}="${v}"`).join(' ');
  const text = m.text ? `<div class="proj-shape-text">${m.text.split('\n').join('<br>')}</div>` : '';
  return `<div data-type="shape" data-space="${space}" class="proj-shape-anchor"><div class="proj-shape" ${attrs} style="${S.boxStyle(m, space)}"><svg class="proj-shape-svg" viewBox="0 0 ${m.w} ${m.h}">${S.svgInner(m)}</svg>${text}</div></div>`;
}

test('present never mutates the editor: no classes on ProseMirror slide DOM, clone only', () => {
  const page = read('public/js/pages/project.js');
  const apply = fnBody(page, 'applyPresent');
  const setP = fnBody(page, 'setPresenting');
  // The v115 bug: toggling is-current on the editor's <section>s made ProseMirror re-parse them
  // (slide boxes became <strong>, slides nested), and the damage synced to everyone.
  assert.doesNotMatch(apply, /els\.forEach\([^)]*classList/);
  assert.doesNotMatch(apply, /src\.classList|src\.setAttribute/);
  assert.doesNotMatch(setP, /pageEl\.querySelectorAll\([^)]*\)\.forEach\([^)]*classList/);
  assert.match(apply, /const clone = src\.cloneNode\(true\)/);
  assert.match(apply, /clone\.querySelectorAll\('\.proj-shape-ui'\)\.forEach\(\(n\) => n\.remove\(\)\)/);
  assert.doesNotMatch(apply, /setContent|insertContent|dispatch/);
  // Comment flash no longer adds a class to marks inside the editor.
  const jump = fnBody(page, 'jumpToComment');
  assert.doesNotMatch(jump, /classList\.add\('is-flash'\)/);
  assert.match(jump, /proj-comment-flash/);
  const css = read('public/css/src/20-pages/projects.css');
  assert.doesNotMatch(css, /\.proj-slide\.is-current/);
  assert.match(css, /\.proj-app\.is-presenting \.proj-desk \.proj-slide \{ display: none;/);
});

test('command bar: editor column reserves the bar, focus/fullscreen/present hide it, Ctrl+K summons it', () => {
  const css = read('public/css/src/20-pages/projects.css');
  assert.match(css, /body\.proj-open \{ --proj-dock-reserve: calc\(var\(--cmd-h\) \+ 14px \+ 8px \+ var\(--safe-b, 0px\)\); \}/);
  assert.match(css, /body\.proj-open #app \{ height: 100dvh; min-height: 0; overflow: hidden; \}/);
  assert.match(css, /padding-bottom: var\(--proj-dock-reserve\);/);
  assert.match(css, /body\.proj-focus \.cmdbar:not\(\.is-summoned\),\nbody\.embed-project \.cmdbar,\nbody\.proj-presenting \.cmdbar \{ display: none !important; \}/);
  assert.match(css, /body\.proj-focus,\nbody\.embed-project,\nbody\.proj-presenting \{ --proj-dock-reserve: 0px; \}/);
  assert.match(css, /@media \(max-width: 820px\) \{\n {2}body\.proj-open \{ --proj-dock-reserve: calc\(var\(--nav-h\) \+ 56px \+ 16px/);
  const cmd = read('public/js/commands.js');
  assert.match(cmd, /bar\.classList\.add\('is-summoned'\);\n {6}input\.focus\(\);/);
  assert.match(cmd, /bar\.addEventListener\('focusout'/);
  const built = read('public/css/app.css');
  assert.match(built, /--proj-dock-reserve/);
});

test('shape model: kinds, defaults, clamping, geometry and standalone SVG', () => {
  const ids = S.KINDS.map((k) => k.id);
  for (const k of ['text', 'rect', 'round', 'ellipse', 'triangle', 'diamond', 'hexagon', 'star', 'callout', 'rarrow', 'line', 'arrow']) assert.ok(ids.includes(k), k);
  const t = S.createShape('text');
  assert.equal(t.fill, 'none'); assert.equal(t.stroke, 'none'); assert.equal(t.text, 'Text'); assert.equal(t.valign, 'top');
  const r = S.normalizeShape({ kind: 'nope', w: -5, h: 99999, fill: 'url(javascript:x)', stroke: '#123', sw: 99, fs: 1, align: 'x' });
  assert.equal(r.kind, 'rect'); assert.equal(r.w, 8); assert.equal(r.h, 4000); assert.equal(r.fill, '#e0e7ff');
  assert.equal(r.stroke, '#123'); assert.equal(r.sw, 24); assert.equal(r.fs, 6); assert.equal(r.align, 'center');
  const line = S.normalizeShape({ kind: 'arrow', text: 'no', fill: '#f00' });
  assert.equal(line.text, ''); assert.equal(line.fill, 'none');
  for (const k of ids) assert.ok(S.svgInner(S.createShape(k)).length > (k === 'text' ? -1 : 20), k);
  const svg = S.standaloneSvg({ kind: 'callout', text: 'Hello <world> & more', w: 200, h: 100 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="400" height="200"/);
  assert.match(svg, /Hello &lt;world&gt; &amp; more/);
  // Slides: positions in cqw of the 960px slide so they scale with it (and in Present).
  assert.match(S.boxStyle(S.normalizeShape({ x: 96, y: 48, w: 480, h: 96 }), 'slide'), /left:10cqw;top:5cqw;width:50cqw;height:10cqw/);
  assert.match(S.boxStyle(S.normalizeShape({ x: 10, y: 20, w: 30, h: 40 }), 'page'), /left:10px;top:20px;width:30px;height:40px/);
  // data-* round trip.
  const m = S.normalizeShape({ kind: 'star', x: 1, y: 2, w: 3e2, h: 150, text: 'a\nb', bold: true, flip: true, z: 2 });
  const back = S.fromDataAttrs((k) => S.toDataAttrs(m)[k], 'a\nb');
  for (const k of ['kind', 'x', 'y', 'w', 'h', 'fill', 'stroke', 'sw', 'text', 'bold', 'flip', 'z']) assert.deepEqual(back[k], m[k], k);
});

test('sheets keep objects with their cell anchor through the workbook model and Yjs', () => {
  const B = require('../src/features/projects/sheet-book');
  const Y = require('yjs');
  const wb = B.asWorkbook({ sheets: [{ id: 's1', name: 'A', data: [['1']], shapes: [{ id: 'o1', kind: 'ellipse', x: 5, y: 6, anchorCol: 2, anchorRow: 3, anchorDx: 4, anchorDy: 5 }] }] });
  assert.deepEqual(wb.sheets[0].shapes.map((s) => [s.id, s.kind, s.anchorCol, s.anchorRow, s.anchorDx, s.anchorDy]), [['o1', 'ellipse', 2, 3, 4, 5]]);
  assert.equal(JSON.parse(B.workbookToJson(wb)).sheets[0].shapes.length, 1);
  const doc = new Y.Doc();
  B.writeWorkbookToY(doc, wb);
  assert.equal(B.readWorkbookFromY(doc).sheets[0].shapes[0].id, 'o1');
  assert.ok(B.workbookHasContent({ sheets: [{ data: [['']], shapes: [{ kind: 'rect' }] }] }), 'objects alone count as content');
  // The client copy of the workbook model knows about objects too.
  const client = read('scripts/project-editor-src/sheet-book.js');
  assert.match(client, /shapes: s\.charts, shapes: s\.shapes,|charts: s\.charts, shapes: s\.shapes,/);
  assert.match(read('scripts/project-editor-src/sheet.js'), /shapes: \(book\.sheets\[book\.active\] && book\.sheets\[book\.active\]\.shapes\) \|\| \[\]/);
});

test('exports: native PPTX shapes, floating DOCX pictures, XLSX pictures anchored to cells', async () => {
  const rich = require('../src/features/projects/export-rich');
  const X = require('../src/features/projects/sheet-xlsx');
  const xml = async (buf, name) => (await JSZip.loadAsync(buf)).file(name).async('string');
  const slide = `<section data-type="slide" class="proj-slide" data-layout="title-body"><h1>Deck</h1>${shapeHtml({ kind: 'star', x: 100, y: 50, w: 200, h: 150, fill: '#f59e0b' }, 'slide')}${shapeHtml({ kind: 'text', x: 400, y: 300, w: 300, h: 60, text: 'Boxed words\nline two', color: '#ff0000' }, 'slide')}${shapeHtml({ kind: 'arrow', x: 50, y: 400, w: 300, h: 10 }, 'slide')}</section>`;
  const s1 = await xml(await rich.richPptx({ title: 'D', html: slide }), 'ppt/slides/slide1.xml');
  assert.match(s1, /prstGeom prst="star5"/);
  assert.match(s1, /<a:srgbClr val="F59E0B"\/>/i);
  assert.match(s1, /Boxed words/); assert.match(s1, /line two/);
  assert.match(s1, /prstGeom prst="line"/); assert.match(s1, /tailEnd type="triangle"/);
  assert.match(s1, /<a:off x="12699\d\d" y="6349\d\d"\/><a:ext cx="25399\d\d"/, "x 100px of 960 = 1.389in, w 200px");
  const docx = await rich.richDocx({ html: `<p>Before</p>${shapeHtml({ kind: 'round', x: 24, y: 8, w: 180, h: 120, text: 'Note' }, 'page')}<p>After</p>` });
  const dx = await xml(docx, 'word/document.xml');
  assert.match(dx, /<wp:anchor[^>]*behindDoc="0"/);
  assert.match(dx, /<wp:positionH relativeFrom="column"><wp:posOffset>228600<\/wp:posOffset>/);
  assert.match(dx, /<wp:wrapNone\/>/);
  assert.ok(Object.keys((await JSZip.loadAsync(docx)).files).some((f) => /^word\/media\/.+\.png$/.test(f)));
  const xb = await X.toXlsx({ sheets: [{ name: 'A', data: [['1', '2']], shapes: [{ kind: 'rect', anchorCol: 1, anchorRow: 2, anchorDx: 10, anchorDy: 5, w: 120, h: 60, text: 'Hi' }] }] }, 'S');
  const drawing = await xml(xb, 'xl/drawings/drawing1.xml');
  assert.match(drawing, /<xdr:from><xdr:col>1<\/xdr:col>/);
  assert.match(drawing, /<xdr:row>2<\/xdr:row>/);
});

test('objects are wired into all three editors and the ribbons', () => {
  const entry = read('scripts/project-editor-src/entry.js');
  assert.match(entry, /extensions\.push\(ShapeObject(, SteadyView)?\);/);
  assert.match(entry, /insertShapeObject\(kindId, \{ space: isSlides \? 'slide' : 'page' \}\)/);
  const node = read('scripts/project-editor-src/shape-node.js');
  assert.match(node, /ignoreMutation: \(\) => true/);
  assert.match(node, /tag: 'div\[data-type="shape"\]'/);
  assert.match(read('scripts/project-editor-src/sheet.js'), /shapeLayer = mountShapeLayer\(host,/);
  const page = read('public/js/pages/project.js');
  assert.match(page, /'aria-label': 'Insert object'/);
  assert.match(page, /onObject: openObjectMenu/g);
  assert.equal((page.match(/onObject \? objectBtn\(onObject\) : null/g) || []).length, 2, 'docs/slides ribbon and sheet ribbon');
  const bundle = read('public/vendor/project-editor/index.js');
  assert.match(bundle, /proj-shape-bar/);
  assert.match(bundle, /insertShapeObject/);
  const html = read('public/index.html');
  assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 116);
  assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 130);
});

test('server: template deck with objects round-trips unchanged and exports its shapes', { skip }, async (t) => {
  const s = await boot({ REMINDER_WORKER: 'false', REPLAY_WORKER: 'false', MESSAGES_RETENTION_WORKER: 'false' });
  t.after(() => s.stop());
  const owner = client(s.base);
  assert.equal((await owner.post('/api/signup', signupPayload())).status, 201);
  const project = (await owner.post('/api/projects', { title: 'Deck', visibility: 'private' })).body.project;
  const { TEMPLATES } = await import(path.join(root, 'public/js/pages/project-templates.js'));
  const tpl = TEMPLATES['pitch-deck'] || Object.values(TEMPLATES).find((x) => x.id === 'pitch-deck');
  const deck = (await owner.post(`/api/projects/${project.id}/files`, { kind: 'slides', title: 'Pitch', html: tpl.html, text: tpl.text })).body.file;
  const got = (await owner.get(`/api/projects/${project.id}/files/${deck.id}`)).body.file;
  assert.equal(got.html, tpl.html, 'the template is stored exactly as given');
  const withObj = tpl.html.replace('</section>', shapeHtml({ kind: 'star', x: 600, y: 200, w: 180, h: 120 }, 'slide') + '</section>');
  await owner.post(`/api/projects/${project.id}/snapshot?file=${deck.id}`, { html: withObj, text: tpl.text });
  const after = (await owner.get(`/api/projects/${project.id}/files/${deck.id}`)).body.file;
  assert.match(after.html, /data-kind="star"/);
  assert.equal((after.html.match(/<section/g) || []).length, (tpl.html.match(/<section/g) || []).length, 'no slide is added or nested');
  const ex = await fetch(`${s.base}/api/projects/${project.id}/export?format=pptx&file=${deck.id}`, { headers: { cookie: owner.jar.header() } });
  assert.equal(ex.status, 200);
  const slide1 = await (await JSZip.loadAsync(Buffer.from(await ex.arrayBuffer()))).file('ppt/slides/slide1.xml').async('string');
  assert.match(slide1, /prstGeom prst="star5"/);
  assert.match(slide1, /A sharper way to grow/);
});
