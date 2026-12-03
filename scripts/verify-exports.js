#!/usr/bin/env node
'use strict';
// End-to-end export check against a running server (default http://127.0.0.1:3000).
//   node scripts/verify-exports.js [--keep] [--out /tmp/export-check]
// Creates one project holding a file from every template, exports each file in every format through the real
// HTTP endpoint, checks scope (one file only), text/formatting presence, converts PPTX with LibreOffice, then deletes the project.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const JSZip = require('jszip');

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const LOGIN = process.env.LOGIN || 'adaeze';
const PASS = process.env.PASS || '@1venued';
const argv = process.argv.slice(2);
const KEEP = argv.includes('--keep');
const OUT = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : fs.mkdtempSync(path.join(os.tmpdir(), 'export-check-'));
fs.mkdirSync(OUT, { recursive: true });

let cookie = '';
async function call(method, url, body, raw = false) {
  const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (url === '/api/auth/login') cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  if (raw) return { status: r.status, type: r.headers.get('content-type') || '', disp: r.headers.get('content-disposition') || '', buf: Buffer.from(await r.arrayBuffer()) };
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
}
const rows = [];
const rec = (file, fmt, ok, note) => { rows.push({ file, fmt, ok, note }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${file.padEnd(26)} ${fmt.padEnd(6)} ${note || ''}`); };
const pdfInfo = (buf) => { const f = path.join(OUT, `tmp-${Math.random().toString(36).slice(2)}.pdf`); fs.writeFileSync(f, buf); try { return { pages: Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [f]).toString())[1]), text: execFileSync('pdftotext', ['-raw', f, '-']).toString() }; } finally { fs.unlinkSync(f); } };
const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const squash = (s) => String(s).toLowerCase().replace(/[\s\u00ad]+/g, ''); // PDFs space out letter-spaced captions

(async () => {
  const { TEMPLATES } = await import(path.join(__dirname, '../public/js/pages/project-templates.js'));
  const { parseHtmlTree } = require('../src/features/projects/ydoc');
  const textsOf = (html) => { // visible text strings, one per text-bearing element
    const out = [];
    const walk = (n, acc) => {
      if (n.text != null) { acc.push(n.text); return; }
      for (const c of n.children || []) walk(c, acc);
    };
    const blocks = (n) => {
      if (n.name && /^(p|h[1-6]|li|td|th|div)$/.test(n.name) && !(n.children || []).some((c) => c.name && /^(p|h[1-6]|li|div|ul|ol|table)$/.test(c.name))) { const a = []; walk(n, a); const t = a.join('').replace(/\s+/g, ' ').trim(); if (t) out.push(t); return; }
      for (const c of n.children || []) blocks(c);
    };
    blocks(parseHtmlTree(html || ''));
    return out;
  };

  await call('POST', '/api/auth/login', { login: LOGIN, password: PASS });
  const proj = (await call('POST', '/api/projects', { title: 'Export check ' + Date.now().toString(36) })).project;
  const pid = proj.id;
  console.log('project', pid, proj.slug, '-> out', OUT);
  const made = [];
  try {
    for (const t of Object.values(TEMPLATES)) {
      const f = (await call('POST', `/api/projects/${pid}/files`, { kind: t.kind, title: t.title, html: t.html, text: t.text, json: t.json })).file;
      made.push({ ...f, tpl: t });
    }
    // The project's auto-created first file counts too: zip must contain everything.
    const all = (await call('GET', `/api/projects/${pid}/files`)).files;
    console.log('files in project:', all.length);
    const FORMATS = { doc: ['docx', 'pdf', 'md'], sheet: ['xlsx', 'csv', 'pdf'], slides: ['pptx', 'pdf'] };
    const ext = { docx: 'docx', pdf: 'pdf', md: 'md', xlsx: 'xlsx', csv: 'csv', pptx: 'pptx' };
    for (const f of made) {
      const t = f.tpl;
      const others = made.filter((o) => o.id !== f.id && o.kind === f.kind).map((o) => o.title);
      for (const fmt of FORMATS[f.kind]) {
        const label = `${f.kind}:${t.id}`;
        let res;
        try { res = await call('GET', `/api/projects/${pid}/export?format=${fmt}&file=${f.id}`, null, true); } catch (e) { rec(label, fmt, false, e.message); continue; }
        if (res.status !== 200 || !res.buf.length) { rec(label, fmt, false, `HTTP ${res.status} ${res.buf.toString().slice(0, 120)}`); continue; }
        const file = path.join(OUT, `${t.id}.${ext[fmt]}`); fs.writeFileSync(file, res.buf);
        const wanted = f.kind === 'sheet' ? [] : textsOf(t.html);
        try {
          if (fmt === 'pdf') {
            const { pages, text } = pdfInfo(res.buf); const T = squash(text);
            const sections = f.kind === 'slides' ? (t.html.match(/<section\b/g) || []).length : 0;
            const probe = f.kind === 'sheet' ? Object.values(JSON.parse(t.json).sheets ? {} : {}) : wanted;
            const missing = (f.kind === 'slides' ? wanted : wanted.slice(0, 40)).filter((s) => !T.includes(squash(s).slice(0, 24)));
            const distinct = made.filter((o) => o.id !== f.id && o.kind !== 'sheet').map((o) => textsOf(o.tpl.html).find((s) => s.length > 14 && !textsOf(t.html || '').includes(s))).filter(Boolean);
            const leak = distinct.filter((s) => T.includes(squash(s))).concat(others.filter((o) => o && o !== t.title && T.includes(squash(o)) && !squash(t.title).includes(squash(o))));
            const pageOk = f.kind !== 'slides' || pages === sections;
            const ok = pageOk && !missing.length && !leak.length && res.type.includes('pdf');
            rec(label, fmt, ok, `pages=${pages}${f.kind === 'slides' ? `/${sections} slides` : ''} missingText=${missing.length}${missing.length ? ' e.g. ' + JSON.stringify(missing.slice(0, 3)) : ''} otherFiles=${leak.length}`);
          } else if (fmt === 'pptx') {
            const zip = await JSZip.loadAsync(res.buf);
            const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/)) - Number(b.match(/\d+/)));
            const xml = (await Promise.all(names.map((n) => zip.file(n).async('string')))).join('\n');
            const xmlText = norm(xml.replace(/<\/a:p>/g, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
            const missing = wanted.filter((s) => !xmlText.includes(norm(s)));
            const sections = (t.html.match(/<section\b/g) || []).length;
            // LibreOffice round trip
            const pdfBuf = require('../src/venue/pptx').officeBufferToPdf ? await require('../src/venue/pptx').officeBufferToPdf(res.buf, 'pptx') : null;
            const info = pdfBuf ? pdfInfo(pdfBuf) : { pages: 0, text: '' };
            if (pdfBuf) fs.writeFileSync(path.join(OUT, `${t.id}.pptx.pdf`), pdfBuf);
            const T = squash(info.text);
            const lost = wanted.filter((s) => !T.includes(squash(s).slice(0, 24)));
            rec(label, fmt, names.length === sections && !missing.length && !lost.length, `slides=${names.length}/${sections} texts=${wanted.length - missing.length}/${wanted.length} in XML; LibreOffice pdf pages=${info.pages} texts=${wanted.length - lost.length}/${wanted.length}${missing.length ? ' missing ' + JSON.stringify(missing.slice(0, 3)) : ''}`);
          } else if (fmt === 'docx') {
            const xml = await (await JSZip.loadAsync(res.buf)).file('word/document.xml').async('string');
            const T = norm(xml.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&'));
            const missing = wanted.filter((s) => !T.includes(norm(s).slice(0, 30)));
            rec(label, fmt, !missing.length, `texts=${wanted.length - missing.length}/${wanted.length}${missing.length ? ' missing ' + JSON.stringify(missing.slice(0, 3)) : ''}`);
          } else if (fmt === 'md') {
            const strip = (s) => squash(s).replace(/[*_`\\\[\]|#>]/g, '');
            const T = strip(res.buf.toString());
            const missing = wanted.filter((s) => !T.includes(strip(s).slice(0, 22)));
            rec(label, fmt, !missing.length, `texts=${wanted.length - missing.length}/${wanted.length}${missing.length ? ' missing ' + JSON.stringify(missing.slice(0, 4)) : ''}`);
          } else if (fmt === 'xlsx') {
            const zip = await JSZip.loadAsync(res.buf);
            const sheets = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
            const shared = zip.file('xl/sharedStrings.xml') ? await zip.file('xl/sharedStrings.xml').async('string') : '';
            rec(label, fmt, sheets.length >= 1 && shared.length > 50, `worksheets=${sheets.length} strings=${(shared.match(/<si>/g) || []).length}`);
          } else if (fmt === 'csv') {
            const lines = res.buf.toString().split(/\r?\n/).filter(Boolean);
            rec(label, fmt, lines.length > 2, `rows=${lines.length}`);
          }
        } catch (e) { rec(label, fmt, false, 'check error: ' + e.message); }
      }
    }
    // zip of everything
    const z = await call('GET', `/api/projects/${pid}/export?format=zip`, null, true);
    fs.writeFileSync(path.join(OUT, 'all.zip'), z.buf);
    const names = Object.keys((await JSZip.loadAsync(z.buf)).files).filter((n) => !n.endsWith('/'));
    const expectFiles = all.length;
    const bySlug = (s) => names.some((n) => norm(n).includes(norm(s).replace(/[^a-z0-9]+/g, '-').slice(0, 10)) || norm(n).includes(norm(s).replace(/[^a-z0-9]+/g, '').slice(0, 10)));
    const absent = all.filter((f) => !bySlug(f.title)).map((f) => f.title);
    rec('zip (all files)', 'zip', z.status === 200 && !absent.length && names.length >= expectFiles, `entries=${names.length} files=${expectFiles}${absent.length ? ' missing ' + JSON.stringify(absent) : ''} :: ${names.slice(0, 40).join(', ')}`);

    // Page setup: a long multi-page doc and sheet with a non-default paper/orientation/margins. The DOCX and XLSX must
    // carry the size and margins, and the LibreOffice PDF must come out on that paper with several pages.
    const para = (i) => `<p>Paragraph ${i}. ${'The responses were coded and analysed with descriptive statistics and chi-square tests. '.repeat(4)}</p>`;
    const longHtml = '<h1>Page setup check</h1>' + Array.from({ length: 40 }, (_, i) => para(i + 1)).join('')
      + '<table><tr><th>Item</th><th>Value</th></tr>' + Array.from({ length: 60 }, (_, i) => `<tr><td>Row ${i + 1}</td><td>${i}</td></tr>`).join('') + '</table>'
      + '<p>https://example.com/a/very/long/link/without/any/spaces/that/must/wrap/inside/the/right/margin/abcdefghijklmnopqrstuvwxyz0123456789</p>';
    const cases = [
      { kind: 'doc', setup: { size: 'letter', orientation: 'landscape', margin: 'narrow' }, pts: [792, 612], twips: { w: 15840, h: 12240, m: 720 } },
      { kind: 'doc', setup: { size: 'a5', orientation: 'portrait', margin: 'custom', margins: { top: 20, right: 15, bottom: 20, left: 15 } }, pts: [420, 595], twips: { w: 8391, h: 11906, m: 850 } },
      { kind: 'sheet', setup: { size: 'a3', orientation: 'landscape', margin: 'wide' }, pts: [1191, 842], excel: { paper: '8', orient: 'landscape', left: '2' } },
    ];
    for (const c of cases) {
      const label = `pagesetup:${c.kind}:${c.setup.size}-${c.setup.orientation}`;
      const body = c.kind === 'doc'
        ? { kind: 'doc', title: label, html: longHtml, text: 'x' }
        : { kind: 'sheet', title: label, json: JSON.stringify({ data: [['Name', 'Amount'], ...Array.from({ length: 300 }, (_, i) => [`Item ${i + 1}`, String(i * 7)])] }) };
      const f = (await call('POST', `/api/projects/${pid}/files`, body)).file;
      const patched = (await call('PATCH', `/api/projects/${pid}/files/${f.id}`, { pageSetup: c.setup })).file;
      rec(label, 'meta', patched.pageSetup && patched.pageSetup.size === c.setup.size && patched.pageSetup.orientation === c.setup.orientation, JSON.stringify(patched.pageSetup));
      const office = c.kind === 'doc' ? 'docx' : 'xlsx';
      const o = await call('GET', `/api/projects/${pid}/export?format=${office}&file=${f.id}`, null, true);
      fs.writeFileSync(path.join(OUT, `${label.replace(/[^\w-]+/g, '_')}.${office}`), o.buf);
      const zz = await JSZip.loadAsync(o.buf);
      if (c.kind === 'doc') {
        const xml = await zz.file('word/document.xml').async('string');
        const sz = /<w:pgSz w:w="(\d+)" w:h="(\d+)"/.exec(xml) || [];
        const mar = /<w:pgMar w:top="(\d+)" w:right="(\d+)"/.exec(xml) || [];
        const ok = Math.abs(Number(sz[1]) - c.twips.w) <= 2 && Math.abs(Number(sz[2]) - c.twips.h) <= 2 && Math.abs(Number(mar[2]) - c.twips.m) <= 2;
        const fonts = await zz.file('word/styles.xml').async('string');
        rec(label, 'docx', ok && /w:ascii="Calibri"/.test(fonts), `pgSz=${sz[1]}x${sz[2]} pgMar.right=${mar[2]} calibri=${/w:ascii="Calibri"/.test(fonts)}`);
      } else {
        const xml = await zz.file('xl/worksheets/sheet1.xml').async('string');
        const ps = /<pageSetup[^>]*>/.exec(xml) || [''];
        const pm = /<pageMargins[^>]*>/.exec(xml) || [''];
        const ok = ps[0].includes(`paperSize="${c.excel.paper}"`) && ps[0].includes(`orientation="${c.excel.orient}"`) && pm[0].includes(`left="${c.excel.left}"`) && /fitToWidth="1"/.test(ps[0]);
        rec(label, 'xlsx', ok, `${ps[0]} ${pm[0]}`);
      }
      const pdf = await call('GET', `/api/projects/${pid}/export?format=pdf&file=${f.id}`, null, true);
      const pf = path.join(OUT, `${label.replace(/[^\w-]+/g, '_')}.pdf`); fs.writeFileSync(pf, pdf.buf);
      try {
        const info = execFileSync('pdfinfo', [pf]).toString();
        const m = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info) || [];
        const pages = Number((/Pages:\s+(\d+)/.exec(info) || [])[1]);
        const okSize = Math.abs(Number(m[1]) - c.pts[0]) < 3 && Math.abs(Number(m[2]) - c.pts[1]) < 3;
        const T = norm(execFileSync('pdftotext', ['-raw', pf, '-']).toString());
        const own = c.kind === 'doc' ? T.includes('page setup check') && T.includes('row 60') && !T.includes('proposal') : T.includes('item 300');
        rec(label, 'pdf', okSize && pages >= 2 && own, `size=${m[1]}x${m[2]}pt pages=${pages} ownContent=${own}`);
      } catch (e) { rec(label, 'pdf', false, e.message); }
    }
  } finally {
    if (!KEEP) { try { await call('DELETE', `/api/projects/${pid}`); console.log('cleaned up project', pid); } catch (e) { console.log('cleanup failed', e.message); } }
  }
  const bad = rows.filter((r) => !r.ok);
  console.log(`\n${rows.length - bad.length}/${rows.length} checks passed`);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(rows, null, 1));
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
