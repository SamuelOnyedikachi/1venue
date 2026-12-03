'use strict';
const { describe, it, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const skip = process.env.DB_DRIVER !== 'sqlite' && !process.env.DATABASE_URL ? 'set DATABASE_URL or DB_DRIVER=sqlite' : false;
if (process.env.DB_DRIVER === 'sqlite') require('./helpers/server');

const phone = () => '+23480' + String(Math.floor(10000000 + Math.random() * 89999999));

describe('project import and sheet format limits', () => {
  it('ships mammoth, richer pptx parsing, persisted formats, wrap toggle, borders, and pagination', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.ok(pkg.dependencies.mammoth, 'mammoth should be a dependency');
    assert.match(read('src/features/projects/import-file.js'), /fromDocx/);
    assert.match(read('src/features/projects/import-file.js'), /require\('mammoth'\)/);
    assert.match(read('src/features/projects/import-pptx.js'), /emuPct/);
    assert.match(read('src/features/projects/import-pptx.js'), /uploadImage/);
    assert.match(read('src/features/projects/sheet-xlsx.js'), /numFmt/);
    assert.match(read('src/features/projects/sheet-xlsx.js'), /wrapText/);
    assert.match(read('src/features/projects/sheet-xlsx.js'), /cell\.border/);
    const sheet = read('scripts/project-editor-src/sheet.js');
    assert.match(sheet, /MIN_ROWS/);
    assert.match(sheet, /Math\.max\(initial\.rows, MIN_ROWS\)/);
    assert.match(read('src/features/projects/files.js'), /rows: MIN_ROWS/);
    assert.match(read('scripts/project-editor-src/sheet-csv.js'), /MIN_ROWS = 100/);
    assert.match(sheet, /formatStore/);
    assert.match(sheet, /function setWrap/);
    assert.match(sheet, /function setBorders/);
    assert.match(read('public/js/pages/project.js'), /setNumberFormat/);
    assert.match(read('public/js/pages/project.js'), /Outer/);
    assert.match(read('public/js/pages/project.js'), /setWrap\(\)/);
    assert.match(read('public/js/pages/project.js'), /\.docx/);
    const ext = read('scripts/project-editor-src/extensions.js');
    assert.match(ext, /proj-page-gap-row/);
    assert.match(ext, /proj-page-thead-repeat/);
    assert.match(ext, /repeatH/); // v115: header rows repeat via the planner (repeatH)
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /--pg-ch/); // v115: the page text height comes from the page setup
    assert.match(css, /proj-page-thead-repeat/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
  });
});

async function minimalDocx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Imported heading</w:t></w:r></w:p>
  <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t> and </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r></w:p>
  <w:tbl>
    <w:tr>
      <w:tc><w:p><w:r><w:t>Alpha</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Beta</w:t></w:r></w:p></w:tc>
    </w:tr>
  </w:tbl>
</w:body>
</w:document>`);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

async function minimalPptx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`);
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
<p:sldSz cx="9144000" cy="5143500"/>
</p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`);
  // 1x1 png
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  zip.file('ppt/media/image1.png', png);
  zip.file('ppt/slides/_rels/slide1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>`);
  zip.file('ppt/slides/slide1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<p:cSld>
  <p:bg><p:bgPr><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></p:bgPr></p:bg>
  <p:spTree>
    <p:sp>
      <p:spPr>
        <a:xfrm><a:off x="914400" y="457200"/><a:ext cx="7315200" cy="914400"/></a:xfrm>
      </p:spPr>
      <p:txBody>
        <a:p>
          <a:r>
            <a:rPr sz="3200" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr>
            <a:t>Deck title</a:t>
          </a:r>
        </a:p>
      </p:txBody>
    </p:sp>
    <p:pic>
      <p:blipFill><a:blip r:embed="rId2"/></p:blipFill>
      <p:spPr>
        <a:xfrm><a:off x="4572000" y="2286000"/><a:ext cx="2286000" cy="1714500"/></a:xfrm>
      </p:spPr>
    </p:pic>
  </p:spTree>
</p:cSld>
</p:sld>`);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

test('xlsx export and import keep number formats, wrap and borders', async () => {
  const { toXlsx, fromXlsx } = require('../src/features/projects/sheet-xlsx');
  const json = {
    rows: 2, cols: 2,
    data: [['10', '20'], ['30', '40']],
    formats: { A1: '0.00', B2: '0%' },
    wrap: { A2: true },
    borders: { B1: { top: { w: 2, color: '#FF0000', style: '2px solid #FF0000' }, bottom: { w: 2, color: '#FF0000', style: '2px solid #FF0000' } } },
  };
  const raw = await toXlsx(json, 'Formats');
  const parsed = await fromXlsx(raw);
  assert.equal(parsed.formats.A1, '0.00');
  assert.ok(parsed.formats.B2 && /%/.test(parsed.formats.B2));
  assert.equal(parsed.wrap.A2, true);
  assert.ok(parsed.borders.B1 && parsed.borders.B1.top);
  assert.equal(parsed.borders.B1.top.w, 2);
});

test('docx and positioned pptx import over HTTP', { skip, timeout: 120000 }, async () => {
  const { boot, client, signupPayload } = require('./helpers/server');
  const s = await boot();
  try {
    const a = client(s.base);
    const su = await a.post('/api/signup', signupPayload({ phone: phone(), displayName: 'Imp Orter' }));
    assert.ok([200, 201].includes(su.status), JSON.stringify(su.body));
    const created = await a.post('/api/projects', { title: 'Limits pack', visibility: 'private' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const project = created.body.project;

    const docx = await a.post(`/api/projects/${project.id}/files/import`, {
      filename: 'notes.docx',
      format: 'docx',
      base64: (await minimalDocx()).toString('base64'),
    });
    assert.equal(docx.status, 200, JSON.stringify(docx.body));
    assert.equal(docx.body.file.kind, 'doc');
    assert.match(docx.body.file.html, /<h1[^>]*>Imported heading<\/h1>/);
    assert.match(docx.body.file.html, /<strong>Bold<\/strong>/);
    assert.match(docx.body.file.html, /<em>italic<\/em>/);
    assert.match(docx.body.file.html, /<table[\s\S]*Alpha[\s\S]*Beta/);

    const pptx = await a.post(`/api/projects/${project.id}/files/import`, {
      filename: 'talk.pptx',
      format: 'pptx',
      base64: (await minimalPptx()).toString('base64'),
    });
    assert.equal(pptx.status, 200, JSON.stringify(pptx.body));
    assert.equal(pptx.body.file.kind, 'slides');
    assert.match(pptx.body.file.html, /data-layout="free"/);
    assert.match(pptx.body.file.html, /data-bg="#1E3A8A"|background:#1E3A8A/i);
    assert.match(pptx.body.file.html, /Deck title/);
    assert.match(pptx.body.file.html, /left:10%/); // 914400/9144000
    assert.match(pptx.body.file.html, /font-size:32pt/);
    assert.match(pptx.body.file.html, /font-weight:700|<strong>/);
    assert.match(pptx.body.file.html, /<img[^>]+src="/);
    assert.match(pptx.body.file.html, /\/files\/|data:image\//);
  } finally {
    await s.stop();
  }
});
