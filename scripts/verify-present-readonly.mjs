// Browser regression check: Present must never change a deck. Builds a template deck, opens it, presents,
// steps through slides, exits, and compares the editor HTML and the saved file HTML with the original.
// Usage: BASE=http://127.0.0.1:3007 [PLAYWRIGHT_DIR=/path/with/node_modules/] node scripts/verify-present-readonly.mjs
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(process.env.PLAYWRIGHT_DIR || path.join(here, '..', 'node_modules') + '/');
let pw; try { pw = require('playwright'); } catch (_) { pw = require('playwright-core'); }
const exe = ['/usr/bin/google-chrome'].find((f) => require('fs').existsSync(f));
const chromium = { launch: (o = {}) => pw.chromium.launch({ ...(exe && !process.env.PW_BUNDLED ? { executablePath: exe } : {}), ...o }) };
const base = process.env.BASE || 'http://127.0.0.1:3007';
const { TEMPLATES } = await import(path.join(here, '..', 'public/js/pages/project-templates.js'));
const ids = ['pitch-deck', 'project-update', 'event-agenda'];
const b = await chromium.launch();
let failed = 0;
for (const id of ids) {
  const tpl = TEMPLATES[id] || Object.values(TEMPLATES).find((t) => t.id === id);
  if (!tpl) continue;
  const u = 'pr' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const r = ctx.request;
  await r.post(base + '/api/signup', { data: { username: u, email: u + '@ex.test', password: 'Passw0rd!long', phone: '+2348031234567', country: 'NG' } });
  const p = (await (await r.post(base + '/api/projects', { data: { title: 'Deck', visibility: 'private' } })).json()).project;
  const f = (await (await r.post(`${base}/api/projects/${p.id}/files`, { data: { kind: 'slides', title: id, html: tpl.html, text: tpl.text } })).json()).file;
  const pg = await ctx.newPage();
  await pg.goto(`${base}/p/${p.slug}/f/${f.id}`);
  await pg.waitForTimeout(2200);
  const w = pg.getByRole('button', { name: /start exploring/i }); if (await w.count()) await w.first().click();
  await pg.waitForSelector('.proj-page .ProseMirror .proj-slide', { state: 'attached' }).catch(async (e) => { await pg.screenshot({ path: '/tmp/verify-present-fail.png' }); throw e; });
  await pg.waitForTimeout(1200);
  const html = () => pg.evaluate(() => document.querySelector('.proj-page .ProseMirror').innerHTML);
  const before = await html();
  await pg.click('.proj-present-btn');
  await pg.waitForTimeout(600);
  for (let i = 0; i < 4; i++) { await pg.keyboard.press('ArrowRight'); await pg.waitForTimeout(200); }
  await pg.keyboard.press('ArrowLeft');
  await pg.keyboard.press('Escape');
  await pg.waitForTimeout(300);
  if (await pg.evaluate(() => document.body.classList.contains('proj-presenting'))) await pg.locator('.proj-present-hud [aria-label="Exit present"]').click();
  await pg.waitForTimeout(3000);
  const after = await html();
  const saved = ((await (await r.get(`${base}/api/projects/${p.id}/files/${f.id}`)).json()).file || {}).html || '';
  const ok = before === after && saved.length > 0 && (saved.match(/<section/g) || []).length === (tpl.html.match(/<section/g) || []).length;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}: editor ${before.length} -> ${after.length}, saved slides ${(saved.match(/<section/g) || []).length}`);
  if (!ok) failed += 1;
  await ctx.close();
}
await b.close();
process.exit(failed ? 1 : 0);
