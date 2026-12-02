'use strict';
// v109: single-file exports (zip stays as the explicit "all files" bundle) and PPTX that keeps every text
// in free-layout slides, including editor-serialised HTML and nested / em-based structures.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const { richPptx } = require('../src/features/projects/export-rich');
const { parseHtmlTree } = require('../src/features/projects/ydoc');
const ex = require('../src/features/projects/export');

const slideXml = async (buf) => {
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/)) - Number(b.match(/\d+/)));
  return { count: names.length, xml: (await Promise.all(names.map((n) => zip.file(n).async('string')))).join('\n') };
};
const xmlText = (xml) => xml.replace(/<\/a:p>/g, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').toLowerCase();
const leafTexts = (html) => {
  const out = [];
  const walk = (n) => {
    if (n.name && /^(p|h[1-6]|li)$/.test(n.name)) { const t = []; const w = (m) => { if (m.text != null) t.push(m.text); else (m.children || []).forEach(w); }; w(n); const s = t.join('').replace(/\s+/g, ' ').trim(); if (s) out.push(s); return; }
    (n.children || []).forEach(walk);
  };
  walk(parseHtmlTree(html));
  return out;
};

describe('v109 versions', () => {
  it('bumps cache to ?v=109+ and service worker to v123+ (later releases bump again)', () => {
    const html = read('public/index.html');
    assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 109);
    assert.ok(Number((html.match(/app\.js\?v=(\d+)/) || [])[1]) >= 109);
    assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 123);
  });
});

describe('v109 PPTX keeps every text', () => {
  it('editor-serialised template slides (rgb colours, spaced styles) export all text', async () => {
    const html = read('test/fixtures-v109-editor-event-agenda.html');
    const texts = leafTexts(html);
    assert.ok(texts.length > 40);
    const { count, xml } = await slideXml(await richPptx({ title: 'EA', html }));
    assert.equal(count, (html.match(/<section\b/g) || []).length);
    const T = xmlText(xml);
    const missing = texts.filter((s) => !T.includes(s.toLowerCase()));
    assert.deepEqual(missing, []);
  });
  it('nested wrappers, spans, em units, lists and nested absolute boxes keep their text and position', async () => {
    const html = `<section data-type="slide" data-layout="free" class="proj-slide" style="background:#0f172a;color:#e2e8f0">
      <div class="wrap"><div data-type="slide-box" style="position:absolute;left:10cqw;top:10cqw;width:40cqw;height:30cqw;background:rgba(255,255,255,.1)">
        <span style="font-size:2cqw;font-weight:700;color:#22d3ee">Stat label</span><div style="font-size:3em">42%</div>
        <ul><li>First point</li><li>Second <b>bold</b> point</li></ul>
        <div style="position:absolute;left:2cqw;top:20cqw;width:20cqw;height:4cqw;font-size:1.5cqw">Nested absolute caption</div>
      </div></div>
      <h2 style="position:absolute;left:5%;top:60%;width:50%;font-size:2em">Heading em units</h2><p>Loose paragraph</p></section>`;
    const { xml } = await slideXml(await richPptx({ title: 't', html }));
    const T = xmlText(xml);
    for (const s of ['stat label', '42%', 'first point', 'second bold point', 'nested absolute caption', 'heading em units', 'loose paragraph']) assert.ok(T.includes(s), s);
    assert.match(xml, /sz="1920"/);                 // 2cqw of 960px
    assert.match(xml, /sz="4800"/);                 // 3em of 16px
    assert.match(xml, /<a:off x="6095\d\d" y="41146\d\d"\/>/); // 5% and 60% of the 960x540pt slide, in EMU
  });
  it('plain text slides (flow layouts) still export', async () => {
    const html = '<section data-type="slide" data-layout="title" class="proj-slide"><h1>Plain title</h1><p>Plain subtitle</p></section><section data-type="slide" data-layout="title-body" class="proj-slide"><h2>Agenda</h2><ul><li>One</li><li>Two</li></ul></section>';
    const { count, xml } = await slideXml(await richPptx({ title: 'p', html }));
    assert.equal(count, 2);
    const T = xmlText(xml);
    for (const s of ['plain title', 'plain subtitle', 'agenda', 'one', 'two']) assert.ok(T.includes(s), s);
  });
});

describe('v109 export scope', () => {
  it('per-format exports write only the given file; the zip bundles all', async () => {
    const files = [
      { id: 1, kind: 'doc', title: 'Alpha doc', html: '<h1>Alpha heading</h1><p>alpha body</p>', text: '' },
      { id: 2, kind: 'doc', title: 'Beta doc', html: '<h1>Beta heading</h1><p>beta body</p>', text: '' },
      { id: 3, kind: 'sheet', title: 'Gamma sheet', json: '', html: '', text: '' },
    ];
    const one = await ex.exportProject({ title: files[0].title, html: files[0].html, kind: 'doc', files }, 'md');
    const md = one.raw.toString();
    assert.match(md, /Alpha heading/); assert.doesNotMatch(md, /Beta heading/);
    const docx = await ex.exportProject({ title: files[0].title, html: files[0].html, kind: 'doc', files }, 'docx');
    const xml = await (await JSZip.loadAsync(docx.raw)).file('word/document.xml').async('string');
    assert.match(xml, /Alpha heading/); assert.doesNotMatch(xml, /Beta heading/);
    const zip = await ex.exportProject({ title: 'Proj', html: '', kind: 'doc', files }, 'zip');
    const names = Object.keys((await JSZip.loadAsync(zip.raw)).files).filter((n) => !n.endsWith('/'));
    assert.ok(names.some((n) => /alpha/i.test(n)) && names.some((n) => /beta/i.test(n)) && names.some((n) => /gamma/i.test(n)), names.join(','));
  });
  it('server loads sibling files only for the zip or an embedded sheet', () => {
    const r = read('src/features/projects/routes.js');
    assert.match(r, /const needsSiblings = wantZip \|\| \(file && file\.kind === 'doc' && \/data-type="sheet-embed"\//);
    assert.doesNotMatch(r, /\(docx\|doc\|word\|pptx\|ppt\|pdf\|zip\)/);
  });
  it('export menu is scoped to the open file and keeps a labelled all-files zip', () => {
    const js = read('public/js/pages/project.js');
    assert.match(js, /Export all files \(\.zip\)/);
    assert.match(js, /`Export “\$\{target\.title \|\| 'Untitled'\}”`/);
    assert.match(js, /format !== 'zip' \? `&file=\$\{target\.id\}`/);
    assert.match(js, /exportMenu\(anchor, f\)/);   // Files-rail item menu passes its own file
  });
});
