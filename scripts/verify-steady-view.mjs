// Browser check for the steady view: a collaborator inserts ~2.5 pages ABOVE a reader and the reader's view must not move.
// Usage: BASE=http://127.0.0.1:3009 [PLAYWRIGHT_DIR=/dir/containing/node_modules/] [CHROME=/usr/bin/google-chrome] node scripts/verify-steady-view.mjs
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire((process.env.PLAYWRIGHT_DIR || path.join(here, '..', 'node_modules')) + '/');
let pw; try { pw = require('playwright'); } catch (_) { pw = require('playwright-core'); }
const base = process.env.BASE || 'http://127.0.0.1:3009';
const exe = process.env.CHROME || (await import('fs')).existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const b = await pw.chromium.launch({ executablePath: exe });
const u = 'sv' + Date.now().toString(36);
const ctx0 = await b.newContext();
await ctx0.request.post(base + '/api/signup', { data: { username: u, email: u + '@ex.test', password: 'Passw0rd!long', phone: '+2348031234567', country: 'NG' } });
const proj = (await (await ctx0.request.post(base + '/api/projects', { data: { title: 'Steady', visibility: 'private' } })).json()).project;
const para = (i) => `<p>PARA ${i} — The quick brown fox jumps over the lazy dog, again and again, to fill a line of the page.</p>`;
const html = Array.from({ length: 160 }, (_, i) => para(i)).join('');
const file = (await (await ctx0.request.post(`${base}/api/projects/${proj.id}/files`, { data: { kind: 'doc', title: 'Long', html, text: 'x' } })).json()).file;
const state = await ctx0.storageState();
const open = async (vw = 1280, vh = 800) => {
  const ctx = await b.newContext({ storageState: state, viewport: { width: vw, height: vh } });
  const pg = await ctx.newPage();
  await pg.goto(`${base}/p/${proj.slug}/f/${file.id}`);
  await pg.waitForTimeout(2500);
  const w = pg.getByRole('button', { name: /start exploring/i }); if (await w.count()) await w.first().click();
  await pg.waitForSelector('.proj-page .ProseMirror p');
  await pg.waitForTimeout(1500);
  return pg;
};
const A = await open();
const B = await open();
const probe = (pg, label) => pg.evaluate((label) => {
  const el = [...document.querySelectorAll('.proj-page .ProseMirror > p')].find((p) => p.textContent.startsWith(label));
  const desk = document.querySelector('.proj-desk');
  return { top: el.getBoundingClientRect().top, scrollTop: desk.scrollTop, scrollHeight: desk.scrollHeight };
}, label);
const scrollTo = (pg, label) => pg.evaluate((label) => {
  const el = [...document.querySelectorAll('.proj-page .ProseMirror > p')].find((p) => p.textContent.startsWith(label));
  const desk = document.querySelector('.proj-desk');
  desk.scrollTop += el.getBoundingClientRect().top - 300;
}, label);
const insertAbove = async (n) => {
  await A.locator('.proj-page .ProseMirror > p').first().click();
  await A.keyboard.press('Control+Home');
  await A.evaluate((n) => {
    const pm = document.querySelector('.proj-page .ProseMirror');
    const rows = Array.from({ length: n }, (_, i) => `NEW ${i} remote text inserted above the reader`);
    const dt = new DataTransfer();
    dt.setData('text/html', rows.map((r) => `<p>${r}</p>`).join(''));
    dt.setData('text/plain', rows.join('\n'));
    pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, n);
};
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`); if (!ok) failed += 1; };

for (const [zoom, layout] of [[1, 'print'], [0.7, 'print'], [1, 'web']]) {
  await B.evaluate(([z, l]) => { const pg = document.querySelector('.proj-page'); pg.style.zoom = String(z); pg.dataset.layout = l; pg.dispatchEvent(new CustomEvent('proj-relayout')); }, [zoom, layout]);
  await B.waitForTimeout(600);
  await scrollTo(B, 'PARA 90 ');
  await B.waitForTimeout(500);
  const before = await probe(B, 'PARA 90 ');
  await insertAbove(zoom === 1 ? 82 : 70);
  await B.waitForTimeout(2500);
  const after = await probe(B, 'PARA 90 ');
  const grew = after.scrollHeight - before.scrollHeight;
  const pageH = 1123 * zoom;
  check(`${layout} layout, zoom ${zoom}: reader anchor offset kept`, Math.abs(after.top - before.top) <= 2, `(${before.top.toFixed(1)} -> ${after.top.toFixed(1)}, content grew ${Math.round(grew)}px = ${(grew / pageH).toFixed(2)} pages, scrollTop ${Math.round(before.scrollTop)} -> ${Math.round(after.scrollTop)})`);
  if (layout === 'print') check(`${layout} layout, zoom ${zoom}: about 2.5 pages inserted`, grew / pageH > 2 && grew / pageH < 3.2);
}

// Reader with the caret in view: the caret block is the anchor.
await B.locator('.proj-page .ProseMirror > p', { hasText: 'PARA 91 ' }).click();
await B.waitForTimeout(300);
const c0 = await probe(B, 'PARA 91 ');
await insertAbove(30);
await B.waitForTimeout(2500);
const c1 = await probe(B, 'PARA 91 ');
check('caret block stays put while others edit above', Math.abs(c1.top - c0.top) <= 2, `(${c0.top.toFixed(1)} -> ${c1.top.toFixed(1)})`);

// Edits below the reader never move the view.
await A.locator('.proj-page .ProseMirror > p', { hasText: 'PARA 150 ' }).click();
await A.keyboard.press('End');
await A.keyboard.type(' typed far below', { delay: 5 });
await B.waitForTimeout(1500);
const c2 = await probe(B, 'PARA 91 ');
check('edits below leave the view alone', Math.abs(c2.top - c1.top) <= 1 && c2.scrollTop === c1.scrollTop, `(top ${c1.top.toFixed(1)} -> ${c2.top.toFixed(1)}, scrollTop ${c1.scrollTop} -> ${c2.scrollTop})`);

// Document state is not held back: the reader's text shows the remote edit.
check('remote text arrives immediately', (await B.locator('.proj-page .ProseMirror').innerText()).includes('typed far below'));

// The reader's own typing is never anchored: typing adds a line and the caret stays visible.
await B.keyboard.type(' own typing that is long enough to wrap onto another line of the page, again and again and again.', { delay: 3 });
const vis = await B.evaluate(() => { const s = getSelection().getRangeAt(0).getBoundingClientRect(); const d = document.querySelector('.proj-desk').getBoundingClientRect(); return s.top >= d.top && s.bottom <= d.bottom; });
check('own typing keeps the caret in view', vis);

// Ctrl+Enter: hard page break. The next text starts at the top of a new sheet; Backspace removes the marker.
await B.evaluate(() => { const pg = document.querySelector('.proj-page'); pg.style.zoom = '1'; pg.dataset.layout = 'print'; pg.dispatchEvent(new CustomEvent('proj-relayout')); });
await B.waitForTimeout(800);
const target = B.locator('.proj-page .ProseMirror > p', { hasText: 'PARA 40 ' });
await target.click();
await B.keyboard.press('Home');
await B.keyboard.press('Control+Enter');
await B.waitForTimeout(1500);
const pb = await B.evaluate(() => {
  const br = document.querySelector('.proj-page-break');
  if (!br) return null;
  const next = br.nextElementSibling.matches('.proj-page-gap, .proj-page-gap-row') ? br.nextElementSibling.nextElementSibling : br.nextElementSibling;
  let el = br.nextElementSibling; while (el && !el.matches('p')) el = el.nextElementSibling;
  const papers = [...document.querySelectorAll('.proj-papers .proj-paper')].map((p) => p.getBoundingClientRect());
  const r = el.getBoundingClientRect();
  const paper = papers.find((p) => r.top >= p.top - 1 && r.top < p.bottom);
  return { text: el.textContent.slice(0, 8), fromPaperTop: paper ? r.top - paper.top : null, breaks: document.querySelectorAll('.proj-page-break').length, label: getComputedStyle(br, '::after').content };
});
check('Ctrl+Enter inserts one page break and the next text starts a new sheet (96px top margin)', pb && pb.breaks === 1 && pb.text.startsWith('PARA 40') && Math.abs(pb.fromPaperTop - 96) <= 3, JSON.stringify(pb));
check('marker label is CSS only', pb && /Page break/.test(pb.label) && !(await B.evaluate(() => document.querySelector('.proj-page-break').textContent)));
await B.keyboard.press('Backspace');
await B.waitForTimeout(500);
check('Backspace at the start of the next line deletes the break', (await B.locator('.proj-page-break').count()) === 0);
await b.close();
process.exit(failed ? 1 : 0);
