'use strict';
// v108: formatted exports (docx/xlsx/pptx/pdf/md/csv), meeting join UI, presenting project files and
// local Word/spreadsheet presentations in meetings.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const JSZip = require('jszip');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const has = (bin) => { try { execFileSync('which', [bin], { stdio: 'ignore' }); return true; } catch { return false; } };
const OFFICE = (has('soffice') || has('libreoffice')) && has('pdftotext');
const ex = require('../src/features/projects/export');
const { DOC_HTML, SHEET_JSON, SLIDES_HTML } = require('./fixtures-v108-export');
const unzip = async (buf, name) => (await JSZip.loadAsync(buf)).file(name).async('string');
const pdfText = (buf) => { const f = path.join(require('os').tmpdir(), `v108-${process.pid}-${Math.random().toString(36).slice(2)}.pdf`); fs.writeFileSync(f, buf); try { return { text: execFileSync('pdftotext', ['-layout', f, '-']).toString(), info: execFileSync('pdfinfo', [f]).toString() }; } finally { fs.unlinkSync(f); } };

describe('v108 versions', () => {
  it('bumps cache to ?v=108 and service worker to v122', () => {
    const html = read('public/index.html');
    // Forward-compatible: later releases bump these again.
    assert.ok(Number((html.match(/app\.css\?v=(\d+)/) || [])[1]) >= 108);
    assert.ok(Number((html.match(/app\.js\?v=(\d+)/) || [])[1]) >= 108);
    assert.ok(Number((html.match(/name="app-version" content="v(\d+)-/) || [])[1]) >= 122);
    assert.ok(Number((html.match(/data-asset="(\d+)"/) || [])[1]) >= 83);
    assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 122);
  });
  it('busts the template thumbnails', () => {
    const js = read('public/js/pages/project.js');
    assert.ok((js.match(/\.webp\?v=(\d+)/g) || []).filter((x) => Number(x.split('=')[1]) >= 108).length >= 2);
  });
});

describe('v108 doc exports keep formatting', () => {
  const doc = { title: 'Doc', html: DOC_HTML, kind: 'doc', files: [] };
  let xml;
  before(async () => { xml = await unzip((await ex.exportProject(doc, 'docx')).raw, 'word/document.xml'); });
  it('DOCX has marks, colours, highlight, sizes, fonts, alignment', () => {
    for (const m of ['<w:b/>', '<w:i/>', '<w:u w:val="single"/>', '<w:strike/>', '<w:color w:val="DC2626"/>', 'w:fill="FDE68A"', '<w:sz w:val="36"/>', 'Georgia', '<w:jc w:val="center"/>', '<w:jc w:val="right"/>']) assert.ok(xml.includes(m), m);
  });
  it('DOCX has lists, a table with fills and spans, image, link and page break', () => {
    assert.ok((xml.match(/<w:numPr>/g) || []).length >= 5);
    assert.match(xml, /<w:ilvl w:val="1"\/>/); // nested bullet
    for (const m of ['<w:tbl>', '<w:gridSpan w:val="2"/>', 'w:fill="DCFCE7"', 'w:fill="F1F5F9"', '<pic:pic', 'w:hyperlink', '<w:br w:type="page"/>', '☑', '☐']) assert.ok(xml.includes(m), m);
  });
  it('Markdown keeps strike, underline, highlight, tasks and tables', () => {
    const md = ex.toMarkdown({ title: 'Doc', html: DOC_HTML });
    for (const m of ['**bold**', '~~strike~~', '<u>underline</u>', '<mark>highlight</mark>', '- [x] Done task', '- [ ] Open task', '| Region | Revenue |', '| --- | --- |', '[link](https://1venue.example/docs)']) assert.ok(md.includes(m), m);
  });
  it('PDF is laid out by LibreOffice with the page break', { skip: !OFFICE && 'LibreOffice/poppler not installed' }, async () => {
    const { text, info } = pdfText((await ex.exportProject(doc, 'pdf')).raw);
    assert.match(info, /Pages:\s+2/);
    assert.match(info, /Producer:.*LibreOffice/);
    for (const m of ['Quarterly Review', 'Nested bullet', 'Merged footer', 'Second page']) assert.ok(text.includes(m), m);
  });
});

describe('v108 sheet exports keep formatting', () => {
  const sh = { title: 'Sheet', json: SHEET_JSON, kind: 'sheet', files: [] };
  it('XLSX has fills, fonts, currency formats, widths and real numbers', async () => {
    const zip = await JSZip.loadAsync((await ex.exportProject(sh, 'xlsx')).raw);
    const styles = await zip.file('xl/styles.xml').async('string');
    const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
    assert.match(styles, /formatCode="&quot;₦&quot;#,##0\.00/);
    assert.match(styles, /rgb="FF1E3A8A"/);
    assert.match(styles, /<b\/>/);
    assert.match(sheet, /<col [^>]*width="4[0-9](\.\d+)?"/); // the 320px column
    assert.match(sheet, /<c r="C2"[^>]*><v>4500<\/v>/);
    assert.match(sheet, /fitToWidth="1"/);
  });
  it('CSV has every value', async () => {
    const csv = (await ex.exportProject(sh, 'csv')).raw.toString();
    assert.match(csv, /Rice/); assert.match(csv, /should not be cut off/);
  });
  it('PDF renders the formatted grid', { skip: !OFFICE && 'LibreOffice/poppler not installed' }, async () => {
    const { text } = pdfText((await ex.exportProject(sh, 'pdf')).raw);
    assert.match(text, /₦4,500\.00/);
    assert.match(text, /should not be cut off in the export/);
  });
});

describe('v108 slide exports keep the design', () => {
  const sl = { title: 'Deck', html: SLIDES_HTML, kind: 'slides', theme: 'light', files: [] };
  it('PPTX has backgrounds, positioned shapes, colours and images', async () => {
    const zip = await JSZip.loadAsync((await ex.exportProject(sl, 'pptx')).raw);
    const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    assert.equal(slides.length, 7);
    const s1 = await zip.file('ppt/slides/slide1.xml').async('string');
    assert.match(s1, /<p:bg>/);
    assert.match(s1, /prstGeom prst="(roundRect|ellipse|rect)"/);
    assert.match(s1, /<p:pic>/);
    assert.match(s1, /<a:solidFill><a:srgbClr val="[0-9A-F]{6}"/);
    assert.match(s1, /A sharper way to/);
    assert.ok(Object.keys(zip.files).some((n) => /^ppt\/media\//.test(n)));
  });
  it('PDF has one page per slide', { skip: !OFFICE && 'LibreOffice/poppler not installed' }, async () => {
    const { text, info } = pdfText((await ex.exportProject(sl, 'pdf')).raw);
    assert.match(info, /Pages:\s+7/);
    assert.match(text, /Early signals are strong/);
  });
});

describe('v108 meeting UI', () => {
  it('home join input has no inner border; the pill shows focus', () => {
    const css = read('public/css/app.css');
    assert.match(css, /\.join-box input\.input[^{]*\{[^}]*border:\s*0 !important/);
    assert.match(css, /\.join-box:focus-within\s*\{/);
  });
  it('pre-join shows the meeting name with the code underneath', () => {
    const js = read('public/js/room/room.js');
    assert.match(js, /const infoName = String\(\(this\.meetingInfo && this\.meetingInfo\.name\)/);
    assert.match(js, /\(namedTitle \|\| this\.roomName \|\| \(rawCode/);
  });
  it('presenter turns doc pages locally (server does not echo doc updates)', () => {
    const js = read('public/js/room/room.js');
    assert.match(js, /c\.type === 'doc' && page !== c\.page/);
    assert.match(js, /this\.applyPage\(page\)/);
  });
  it('spreadsheet presentations wrap instead of cutting cells', () => {
    const css = read('public/css/app.css');
    assert.match(css, /\.doc-table-full th, \.doc-table-full td \{[^}]*white-space: normal[^}]*text-overflow: clip/);
    const { buildDoc } = require('../src/features/content/doc');
    const long = 'x'.repeat(900);
    const d = buildDoc({ rows: [['A', 'B'], ['1', long]] }, 'T', { colWidths: [10, 60] });
    assert.equal(d.rows[0][1].length, 900);
    assert.deepEqual(d.colWidths, [10, 60]);
    const wide = buildDoc({ rows: [Array.from({ length: 35 }, (_, i) => `c${i}`)] }, 'W');
    assert.equal(wide.header.length, 35);
  });
  it('Word files present as rendered pages, with a formatted HTML fallback', () => {
    const routes = read('src/features/content/routes.js');
    assert.match(routes, /convertPptxToSlides\(buf, \{\s*ext: type/);
    assert.match(read('public/js/room/tools.js'), /data\.contentType === 'slides' && Array\.isArray\(data\.pages\)/);
    const { htmlPages, safeHtml } = require('../src/features/content/doc');
    const pages = htmlPages('<h1>T</h1>' + '<p><strong>b</strong> ' + 'w '.repeat(800) + '</p>'.repeat(1) + '<p>' + 'z '.repeat(1500) + '</p>');
    assert.ok(pages.length >= 2 && pages[0].includes('<strong>b</strong>'));
    assert.doesNotMatch(safeHtml('<p onclick="x()">a</p><script>bad()</script><a href="javascript:1">l</a>'), /onclick|script|javascript:/);
  });
  it('the doc converter renders a real DOCX to page images', { skip: !OFFICE && 'LibreOffice/poppler not installed' }, async () => {
    const { officeBufferToPdf } = require('../src/venue/pptx');
    const docx = (await ex.exportProject({ title: 'Doc', html: DOC_HTML, kind: 'doc', files: [] }, 'docx')).raw;
    const pdf = await officeBufferToPdf(docx, 'docx');
    assert.match(pdfText(pdf).info, /Pages:\s+2/);
  });
});

describe('v108 present a project file from a meeting', () => {
  const routes = read('src/features/projects/routes.js');
  const ws = read('src/features/projects/ws.js');
  it('lists public projects and private ones you own or edit', () => {
    assert.match(routes, /presentable-projects/);
    assert.match(routes, /p\.visibility === 'public' \|\| p\.role === 'owner' \|\| p\.role === 'editor'/);
    assert.match(routes, /canPresentProject = \(projectRow, member\) => projectRow\.visibility === 'public' \|\| data\.canEdit\(member\)/);
  });
  it('server enforces presenter + project permission on HTTP and WS', () => {
    assert.match(routes, /can\(meeting, actor, 'screenShare'\)/);
    assert.match(routes, /if \(!canPresentProject\(projectRow, member\)\) throw httpError\(403/);
    assert.match(routes, /b\.mode === 'editable' && data\.canEdit\(member\)/);
    assert.match(ws, /project\.visibility === 'public' \|\| data\.canEdit\(member\)/);
    assert.match(ws, /mayControl\(actor, meeting\)/);
  });
  it('present menu has the project file picker', () => {
    const t = read('public/js/room/tools.js');
    assert.match(t, /'Present a project file', \(\) => pickProjectFile\(R\)/);
    assert.match(t, /\/api\/meeting\/\$\{R\.code\}\/presentable-projects/);
  });
});
