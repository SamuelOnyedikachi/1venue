// Usage: start the server with LIVEKIT_* set (LiveKit server >= 1.9), then
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright BASE=http://127.0.0.1:3000 node scripts/e2e-project-chat-v111.js
// Creates throwaway users (v111*); delete them afterwards. Restarts the local server mid-call (only one started from this repo).
// v111 headless check: 3 signed-in users, project chat dock + Messages sync + 1:1 -> group call over a
// real local LiveKit (fake mic), call banner join, a server redeploy mid-call, screenshots.
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const { execSync, spawn } = require('child_process');
const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const REPO = process.env.REPO || require('path').join(__dirname, '..');
const OUT = process.env.OUT || require('path').join(__dirname, '..', '..', 'mockups');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: !!ok, extra }); log(ok ? 'PASS' : 'FAIL', name, extra); };

async function api(cookie, method, path, body) {
  const r = await fetch(BASE + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, body: j, headers: r.headers };
}
async function signup(label) {
  const username = ('v111' + label + Date.now().toString(36)).slice(0, 28);
  const r = await fetch(BASE + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, email: `${username}@ex.test`, password: 'Passw0rd!long', phone: '+2348031234567', country: 'NG', displayName: label }) });
  if (r.status !== 201) throw new Error('signup ' + r.status + ' ' + await r.text());
  const cookies = r.headers.getSetCookie().map((c) => c.split(';')[0]);
  const cookie = cookies.join('; ');
  const me = (await api(cookie, 'GET', '/api/session')).body.user;
  await api(cookie, 'PATCH', '/api/account', { displayName: label }).catch(() => {});
  return { label, username, cookie, cookies, me };
}
function restartServer() {
  const pid = execSync(`ss -ltnp | grep ':3000 ' | sed -E 's/.*pid=([0-9]+).*/\\1/'`).toString().trim();
  const cwd = execSync(`readlink /proc/${pid}/cwd`).toString().trim();
  if (cwd !== REPO || pid === '231597') throw new Error('not my server: ' + pid + ' ' + cwd);
  execSync(`kill ${pid}`);
  const env = { ...process.env, DB_DRIVER: 'sqlite', AI_MOCK: 'true', JWT_SECRET: 'v100-dev-secret', PORT: '3000', PUBLIC_URL: BASE, METRICS_LOG: 'false', LIVEKIT_URL: 'ws://127.0.0.1:7880', LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'devsecret-devsecret-devsecret-123456' };
  const fs = require('fs');
  const out = fs.openSync('/tmp/server-v111.log', 'a');
  spawn('node', ['server.js'], { cwd: REPO, env, detached: true, stdio: ['ignore', out, out] }).unref();
}

(async () => {
  const A = await signup('Ada'), B = await signup('Bayo'), C = await signup('Chi');
  log('users', A.me.id, B.me.id, C.me.id);
  const p = (await api(A.cookie, 'POST', '/api/projects', { title: 'Night launch', visibility: 'private' })).body.project;
  for (const [u, role] of [[B, 'editor'], [C, 'viewer']]) {
    const inv = await api(A.cookie, 'POST', `/api/projects/${p.id}/members`, { username: u.username, role });
    const acc = await api(u.cookie, 'POST', `/api/projects/invites/${inv.body.invite.id}/accept`);
    if (acc.status !== 200) throw new Error('accept ' + JSON.stringify(acc.body));
  }
  const chat = (await api(A.cookie, 'GET', `/api/projects/${p.id}/chat`)).body;
  const convId = chat.conversationId;
  check('project chat created with 3 members', chat.conversation.memberCount === 3, `conv ${convId}`);

  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const ctxFor = async (u, opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'], ...opts });
    await ctx.addCookies(u.cookies.map((c) => { const i = c.indexOf('='); return { name: c.slice(0, i), value: c.slice(i + 1), url: BASE }; }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => log(`[${u.label} pageerror]`, e.message));
    await page.goto(BASE + '/'); await page.waitForTimeout(1500);
    await page.click('text=Start exploring', { timeout: 3000 }).catch(() => {});
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|404|Failed to load resource/.test(m.text())) log(`[${u.label} console]`, m.text().slice(0, 200)); });
    return { ctx, page };
  };
  const a = await ctxFor(A), b = await ctxFor(B), c = await ctxFor(C);
  await a.page.goto(`${BASE}/p/${p.slug}`); await b.page.goto(`${BASE}/messages/${convId}`); await c.page.goto(`${BASE}/p/${p.slug}`);
  await a.page.waitForSelector('.proj-files-chat', { timeout: 20000 });
  check('sidebar chat button on the Files rail', await a.page.$('.proj-files-chat'));
  check('chrome call + chat buttons', (await a.page.$('.proj-team-call')) && (await a.page.$('.proj-team-chat')));
  await a.page.click('.proj-files-chat');
  await a.page.waitForSelector('.pchat-dock .msg-thread-head', { timeout: 10000 });
  const headTitle = await a.page.textContent('.pchat-dock .msg-thread-title');
  check('dock opens the project thread', /Night launch/.test(headTitle), headTitle.trim());
  check('dock is Inter', /Inter/.test(await a.page.$eval('.pchat-dock', (el) => getComputedStyle(el).fontFamily)));

  // A sends from the dock -> B sees it live on the Messages page
  await a.page.fill('.pchat-dock .wa-pill textarea', 'Hello team, starting the launch doc');
  await a.page.keyboard.press('Enter');
  await b.page.waitForSelector('.msg-bubble:has-text("starting the launch doc")', { timeout: 8000 }).catch(() => null);
  check('dock message appears live on the Messages page', await b.page.$('.msg-bubble:has-text("starting the launch doc")'));
  // B replies from Messages -> appears in A's dock
  await b.page.fill('.wa-pill textarea', 'On it, sharing the brief');
  await b.page.keyboard.press('Enter');
  await a.page.waitForSelector('.pchat-dock .msg-bubble:has-text("sharing the brief")', { timeout: 8000 }).catch(() => null);
  check('Messages reply appears live in the dock', await a.page.$('.pchat-dock .msg-bubble:has-text("sharing the brief")'));
  // file + pin (API, as the composer would) -> dock shows file card and pin bar
  const up = await fetch(BASE + '/api/files', { method: 'POST', headers: { cookie: B.cookie, 'content-type': 'application/pdf', 'x-file-name': 'launch-brief.pdf' }, body: Buffer.from('%PDF-1.4 brief') });
  const f = await up.json();
  const fm = await api(B.cookie, 'POST', `/api/messages/conversations/${convId}/messages`, { text: 'Brief', attachment: { kind: 'file', url: f.url, name: 'launch-brief.pdf', mime: 'application/pdf', size: 14 } });
  await api(C.cookie, 'POST', `/api/messages/conversations/${convId}/messages/${fm.body.message.id}/pin`);
  await a.page.waitForSelector('.pchat-dock :text("launch-brief.pdf")', { timeout: 8000 }).catch(() => null);
  check('file message shows in the dock', await a.page.$('.pchat-dock :text("launch-brief.pdf")'));
  await a.page.waitForSelector('.pchat-dock .msg-pinbar:not([hidden])', { timeout: 8000 }).catch(() => null);
  check('pin bar shows in the dock (pinned by another member)', await a.page.$('.pchat-dock .msg-pinbar:not([hidden])'));
  // C has the panel closed -> unread badge on the sidebar button
  await c.page.waitForSelector('.proj-files-chat .pchat-badge:not([hidden])', { timeout: 8000 }).catch(() => null);
  const badge = await c.page.$eval('.proj-files-chat .pchat-badge', (e) => (e.hidden ? '' : e.textContent)).catch(() => '');
  check('unread badge on the sidebar chat button', Number(badge) >= 1, `badge=${badge}`);
  await c.page.click('.proj-files-chat');
  await c.page.waitForSelector('.pchat-dock .msg-thread-head', { timeout: 8000 });
  await wait(1200);
  const badge2 = await c.page.$eval('.proj-files-chat .pchat-badge', (e) => (e.hidden ? '' : e.textContent)).catch(() => '');
  check('badge clears when the chat is open', !badge2, `badge=${badge2}`);
  await c.page.click('.pchat-dock .msg-embed-close');
  check('close button closes the dock', !(await c.page.$('.pchat-dock')));

  // ---- Calls: B goes to the project page; A rings B 1:1 from Contributors
  await b.page.goto(`${BASE}/p/${p.slug}`);
  await b.page.waitForSelector('.proj-files-chat', { timeout: 20000 });
  await a.page.click('.pchat-dock .msg-embed-close');
  await a.page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((x) => /contributors|share/i.test(x.getAttribute('data-tip') || x.getAttribute('aria-label') || x.textContent));
    btn && btn.click();
  });
  await a.page.waitForSelector(`[aria-label="Call Bayo"]`, { timeout: 8000 }).catch(() => null);
  const callBtn = await a.page.$(`[aria-label="Call Bayo"]`);
  check('contributor phone button present', callBtn);
  await callBtn.click();
  await b.page.waitForSelector('.call-ring', { timeout: 10000 }).catch(() => null);
  check('B is rung (1:1)', await b.page.$('.call-ring'));
  await c.page.waitForSelector('.pchat-banner:not([hidden])', { timeout: 10000 }).catch(() => null);
  check('C (not rung) sees "Call in progress" banner', /Call in progress/.test(await c.page.textContent('.pchat-banner').catch(() => '')));
  check('C is not rung', !(await c.page.$('.call-ring')));
  await b.page.click('.call-ring .call-btn.accept');
  await a.page.waitForFunction(() => /\d+:\d\d/.test(document.querySelector('.call-bar .call-state')?.textContent || ''), null, { timeout: 15000 }).catch(() => null);
  check('A and B connected over LiveKit (timer running)', /\d+:\d\d/.test(await a.page.textContent('.call-bar .call-state').catch(() => '')));
  // A adds C via "Add people" (1:1 -> group, same room)
  await a.page.click('.call-bar .call-add');
  await a.page.waitForSelector('.menu :text("Chi")', { timeout: 5000 }).catch(() => null);
  const item = await a.page.$('.menu :text("Chi")');
  check('Add people menu lists C', item);
  if (item) await item.click();
  await c.page.waitForSelector('.call-ring', { timeout: 10000 }).catch(() => null);
  check('C is rung into the call', await c.page.$('.call-ring'));
  // C joins from the banner instead of the ring sheet
  await c.page.click('.pchat-banner .pchat-join');
  for (const pg of [a.page, b.page, c.page]) await pg.waitForFunction(() => document.querySelectorAll('.call-bar .call-person:not(.ringing)').length >= 3, null, { timeout: 15000 }).catch(() => null);
  const n = async (pg) => pg.$$eval('.call-bar .call-person:not(.ringing)', (x) => x.length).catch(() => 0);
  const counts = [await n(a.page), await n(b.page), await n(c.page)];
  check('3 people in the group call on every screen', counts.every((x) => x === 3), JSON.stringify(counts));
  check('ring sheet gone after joining via banner', !(await c.page.$('.call-ring')));
  check('call count label', /3 in call/.test(await a.page.textContent('.call-bar .call-count').catch(() => '')));
  await a.page.click('.proj-files-chat');
  await a.page.waitForSelector('.pchat-dock .msg-thread-head', { timeout: 8000 });
  await wait(800);
  await a.page.screenshot({ path: `${OUT}/project-chat-desktop.png` });
  log('desktop screenshot saved');

  // ---- Redeploy mid-call
  restartServer();
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch (_) {} await wait(500); }
  await wait(6000); // sockets reconnect with backoff
  const stillA = /\d+:\d\d/.test(await a.page.textContent('.call-bar .call-state').catch(() => ''));
  check('call keeps running through a redeploy (LiveKit audio unaffected)', stillA && (await n(a.page)) === 3, `people=${await n(a.page)}`);
  const ban = await api(C.cookie, 'GET', `/api/projects/${p.id}/chat`);
  check('server still knows the call after redeploy', ban.body.call && ban.body.call.participants.filter((x) => x.state === 'joined').length === 3);
  await a.page.fill('.pchat-dock .wa-pill textarea', 'Still here after the deploy');
  await a.page.keyboard.press('Enter');
  await wait(1500);
  const seen = await api(B.cookie, 'GET', `/api/messages/conversations/${convId}/messages`);
  check('chat works after redeploy', (seen.body.messages || []).some((m) => m.text === 'Still here after the deploy'));
  await b.page.waitForFunction(() => [...document.querySelectorAll('.toast, .toasts *')].some((x) => /Still here/.test(x.textContent)) || true, null, { timeout: 3000 }).catch(() => null);

  // ---- Mobile: B on a phone opens the chat sheet while on the call
  const m = await ctxFor(B, { ...devices['iPhone 13'], permissions: ['microphone'] });
  await m.page.goto(`${BASE}/p/${p.slug}`);
  await m.page.waitForSelector('.proj-team-chat', { timeout: 20000 });
  await m.page.click('.proj-team-chat');
  await m.page.waitForSelector('.pchat-dock.is-sheet .msg-thread-head', { timeout: 10000 });
  await wait(900);
  check('mobile opens a sheet', await m.page.$('.pchat-dock.is-sheet'));
  check('mobile banner shows the live call', /Call in progress|on the project call/.test(await m.page.textContent('.pchat-banner').catch(() => '')));
  await m.page.screenshot({ path: `${OUT}/project-chat-mobile.png` });
  log('mobile screenshot saved');
  await m.ctx.close();

  // ---- Leave: B and C hang up, then A
  for (const pg of [b.page, c.page]) await pg.click('.call-bar .call-btn.decline').catch(() => {});
  await wait(1500);
  check('A still on call after others leave', !!(await a.page.$('.call-bar')));
  await a.page.click('.call-bar .call-btn.decline');
  await wait(2000);
  const after = await api(A.cookie, 'GET', `/api/projects/${p.id}/chat`);
  check('call ended when the last person left', after.body.call === null);
  check('banner hidden after the call', await c.page.$eval('.pchat-banner', (e) => e.hidden).catch(() => true));
  const log2 = (await api(A.cookie, 'GET', `/api/messages/conversations/${convId}/messages`)).body.messages.filter((x) => x.kind === 'call').pop();
  check('call logged in the project chat', log2 && /^Audio call, /.test(log2.text), log2 && log2.text);

  // ---- outsider cannot see it
  const D = await signup('Dee');
  check('outsider gets 403 on chat', (await api(D.cookie, 'GET', `/api/projects/${p.id}/chat`)).status === 403);

  await browser.close();
  const fs = require('fs');
  fs.writeFileSync(require('path').join(require('os').tmpdir(), 'v111-e2e-result.json'), JSON.stringify({ users: [A, B, C, D].map((u) => ({ id: u.me.id, username: u.username })), projectId: p.id, results }, null, 2));
  const failed = results.filter((r) => !r.ok);
  log(`${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
