'use strict';
// v119 Support: permissions (staff vs env admin vs user), ticket creation rings staff, closing records who
// closed it, staff replies carry the sender's first name, and the AI pauses once a human takes over.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('support permissions, ringing, takeover, sign-off and closing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-v119-'));
  const script = `
    const db = require('./db');
    const socket = require('./src/features/messages/socket');
    const sent = []; socket.sendToUser = (id, p) => { sent.push({ id: Number(id), ...p }); return 1; };
    const sup = require('./src/features/support/service');
    const { one, q, many } = require('./src/core/db');
    const { shapeUser, isAdmin } = require('./src/lib/auth');
    const mk = async (username, email, display) => {
      await q("INSERT INTO users (username, email, password_hash, display_name, email_verified_at, handle) VALUES ($1,$2,'x',$3,NOW(),$1)", [username, email, display]);
      return shapeUser(await one('SELECT * FROM users WHERE username=$1', [username]));
    };
    const wait = () => new Promise((r) => setTimeout(r, 30));
    (async () => {
      await db.ensureReady();
      const out = {};
      const admin = await mk('ada', 'admin@x.test', 'Ada Admin');
      const sam = await mk('sam', 'sam@x.test', 'Samuel Okafor');
      const user = await mk('uche', 'uche@x.test', 'Uche Obi');
      const plain = await mk('pat', 'pat@x.test', 'Pat Plain');
      out.roleBefore = [await sup.roleOf(admin), await sup.roleOf(sam), await sup.roleOf(plain)].map((r) => (r.admin ? 'A' : '-') + (r.staff ? 'S' : '-')).join(' ');
      out.staffCantAdd = await sup.addStaff(sam, 'pat').then(() => 'allowed', (e) => e.status);
      out.missingUser = await sup.addStaff(admin, 'nobody').then(() => 'allowed', (e) => e.status);
      await sup.addStaff(admin, '@sam');
      out.roleAfter = [await sup.roleOf(admin), await sup.roleOf(sam), await sup.roleOf(plain)].map((r) => (r.admin ? 'A' : '-') + (r.staff ? 'S' : '-')).join(' ');
      out.samNotSiteAdmin = isAdmin(sam) === false && !sam.isAdmin;
      out.plainBlocked = await sup.requireStaff(plain).then(() => 'allowed', (e) => e.status);
      out.plainCantReply = await sup.reply(plain, 1, 'hi').then(() => 'allowed', (e) => e.status);

      const chat = await sup.ensureForUser(user.id);
      const conv = { id: chat.conversation_id };
      const pinned = await one('SELECT pinned FROM conversation_members WHERE conversation_id=$1 AND user_id=$2', [chat.conversation_id, user.id]);
      out.pinned = !!pinned.pinned;
      const bot = await sup.botUser();
      out.botVerified = !!bot.is_system && !!bot.verified_active && bot.display_name === 'Support';
      const welcome = await one('SELECT payload FROM dm_messages WHERE sender_user_id=$1 ORDER BY id LIMIT 1', [bot.id]);
      const wp = typeof welcome.payload === 'string' ? JSON.parse(welcome.payload) : welcome.payload;
      out.chips = (wp.chips || []).map((c) => c.label).join('|');

      sent.length = 0;
      await sup.onUserMessage(user, conv, { id: 1, text: 'hello' });
      out.aiOnlyRang = sent.filter((x) => x.type === 'support-ticket').length;
      await sup.onUserMessage(user, conv, { id: 2, text: 'I was charged twice and want a refund' });
      const ring = sent.filter((x) => x.type === 'support-ticket');
      out.rang = ring.map((x) => x.id).sort().join(',');
      out.expectRang = [admin.id, sam.id].sort().join(',');
      const ticket = await one('SELECT * FROM support_tickets WHERE chat_id=$1', [chat.id]);
      out.ticketCat = ticket.category; out.ticketStatus = ticket.status;
      out.toldNumber = !!(await one("SELECT id FROM support_messages WHERE chat_id=$1 AND sender_type='ai' AND body LIKE $2", [chat.id, '%ticket #' + ticket.id + '%']));

      await sup.pickUp(sam, chat.id);
      const aiBefore = Number((await one("SELECT COUNT(*) AS n FROM support_messages WHERE chat_id=$1 AND sender_type='ai'", [chat.id])).n);
      await sup.onUserMessage(user, conv, { id: 3, text: 'are you there?' });
      const aiAfter = Number((await one("SELECT COUNT(*) AS n FROM support_messages WHERE chat_id=$1 AND sender_type='ai'", [chat.id])).n);
      out.aiPaused = aiBefore === aiAfter;

      const r = await sup.reply(sam, chat.id, 'Refund sent, sorry about that.');
      out.signoff = r.message.payload && r.message.payload.staff && r.message.payload.staff.firstName;
      out.fromName = r.message.fromName;
      out.responders = r.chat.responders.join(',');
      out.pendingAfterReply = (await one('SELECT status FROM support_tickets WHERE id=$1', [ticket.id])).status;

      const closed = await sup.setStatus(sam, ticket.id, 'closed');
      const t2 = await one('SELECT * FROM support_tickets WHERE id=$1', [ticket.id]);
      out.closedBy = Number(t2.closed_by) === sam.id && !!t2.closed_at && t2.status === 'closed';
      out.closedByName = closed.tickets[0].closedBy && closed.tickets[0].closedBy.name;
      const items = await sup.list({ status: 'closed' });
      out.listResponders = items[0] && items[0].ticket.responders.join(',');
      await sup.onUserMessage(user, conv, { id: 4, text: 'Billing & credits' });
      const aiResumed = Number((await one("SELECT COUNT(*) AS n FROM support_messages WHERE chat_id=$1 AND sender_type='ai'", [chat.id])).n);
      out.aiResumed = aiResumed > aiAfter;
      // Feedback: a chip tap opens a ticket at once (no troubleshooting), rings staff, thanks the user with the number.
      const fbUser = await mk('fola', 'fola@x.test', 'Fola Fb');
      const fbChat = await sup.ensureForUser(fbUser.id);
      sent.length = 0;
      await sup.onUserMessage(fbUser, { id: fbChat.conversation_id }, { id: 10, text: 'Feedback' });
      const fbTicket = await one('SELECT * FROM support_tickets WHERE chat_id=$1', [fbChat.id]);
      out.fbTicket = fbTicket && fbTicket.category + ':' + fbTicket.status;
      out.fbRang = sent.filter((x) => x.type === 'support-ticket').map((x) => x.id).sort().join(',');
      const fbAi = await many("SELECT body FROM support_messages WHERE chat_id=$1 AND sender_type='ai' ORDER BY id", [fbChat.id]);
      out.fbReply = fbAi.length === 1 && /Thank you for the feedback/.test(fbAi[0].body) && fbAi[0].body.includes('#' + fbTicket.id);
      out.fbFilter = (await sup.list({ status: 'all', category: 'feedback' })).map((i) => i.chatId).join(',') === String(fbChat.id);
      // Date + category + status filters combine on the server.
      out.fbToday = (await sup.list({ status: 'open', category: 'feedback', range: 'today' })).length;
      out.fbWrongCat = (await sup.list({ status: 'open', category: 'billing', range: 'today' })).length;
      const d = new Date(); const ymd = (x) => x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
      out.customToday = (await sup.list({ status: 'all', from: ymd(d), to: ymd(d) })).length;
      out.customPast = (await sup.list({ status: 'all', from: '2020-01-01', to: '2020-01-31' })).length;
      out.badRange = await sup.list({ status: 'all', from: '2026-02-02', to: '2026-01-01' }).then(() => 'ok', (e) => e.status);
      out.logged = Number((await one("SELECT COUNT(*) AS n FROM support_messages WHERE chat_id=$1 AND sender_type='user'", [chat.id])).n);
      process.stdout.write(JSON.stringify(out));
      await db.close();
    })().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
  `;
  const { stdout } = await execFile(process.execPath, ['-e', script], {
    cwd: root, timeout: 30000,
    env: { ...process.env, DB_DRIVER: 'sqlite', SQLITE_PATH: path.join(dir, 't.sqlite'), STORAGE_DIR: path.join(dir, 'up'), NODE_ENV: 'test', AI_MOCK: 'true', ADMIN_EMAILS: 'admin@x.test' },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  const out = JSON.parse(stdout.slice(stdout.indexOf('{')));
  assert.equal(out.roleBefore, 'AS -- --', 'env admin is staff; others are not');
  assert.equal(out.staffCantAdd, 403, 'support staff cannot manage the team');
  assert.equal(out.missingUser, 404, 'only registered usernames can be added');
  assert.equal(out.roleAfter, 'AS -S --', 'added username gets support only');
  assert.ok(out.samNotSiteAdmin, 'support staff are not site admins');
  assert.equal(out.plainBlocked, 403); assert.equal(out.plainCantReply, 403);
  assert.ok(out.pinned, 'Support chat is pinned'); assert.ok(out.botVerified, 'Support is a verified system account');
  assert.equal(out.chips, 'Billing & credits|Meetings & calls|Venues|Projects & files|Account & login|Feedback|Other');
  assert.equal(out.aiOnlyRang, 0, 'AI-only chats do not ring anyone');
  assert.equal(out.rang, out.expectRang, 'a new ticket rings every admin and support staff member');
  assert.equal(out.ticketCat, 'billing'); assert.equal(out.ticketStatus, 'open');
  assert.ok(out.toldNumber, 'the AI tells the user the ticket number');
  assert.ok(out.aiPaused, 'the AI stays quiet after a human picks the chat up');
  assert.equal(out.signoff, 'Samuel', 'staff reply carries the first name'); assert.equal(out.fromName, 'Support', 'user still sees Support');
  assert.equal(out.responders, 'Samuel Okafor'); assert.equal(out.pendingAfterReply, 'pending');
  assert.ok(out.closedBy, 'closing records who closed it and when'); assert.equal(out.closedByName, 'Samuel Okafor');
  assert.equal(out.listResponders, 'Samuel Okafor', 'the Supports list shows who responded');
  assert.ok(out.aiResumed, 'the AI answers again once the ticket is closed');
  assert.equal(out.logged, 4, 'every user message is logged for staff');
  assert.equal(out.fbTicket, 'feedback:open', 'choosing Feedback opens a ticket straight away');
  assert.equal(out.fbRang, out.expectRang, 'a Feedback ticket rings staff like any other');
  assert.ok(out.fbReply, 'the AI only thanks the user and gives the ticket number');
  assert.ok(out.fbFilter, 'the Supports filter includes Feedback');
  assert.equal(out.fbToday, 1, 'status + category + today combine'); assert.equal(out.fbWrongCat, 0);
  assert.equal(out.customToday, 2, 'custom from/to includes today'); assert.equal(out.customPast, 0, 'custom range excludes other days');
  assert.equal(out.badRange, 400);
});

test('client: Support chips, sign-off, Supports nav and page conventions', () => {
  const msgs = read('public/js/pages/messages.js');
  assert.match(msgs, /p\.type === 'support_chips'/); assert.match(msgs, /support-signoff/);
  const nav = read('public/js/support-nav.js');
  assert.match(nav, /'data-tip': 'Supports'/); assert.match(nav, /books\.after\(btn\)/); assert.match(nav, /startRingtone/);
  assert.match(read('public/js/messages/live.js'), /support-ticket/);
  const page = read('public/js/pages/supports.js');
  assert.match(page, /max-width: 640px/); assert.match(page, /'Last 7 days'/); assert.match(page, /type: 'date'/); assert.match(page, /Support team/); assert.doesNotMatch(page + msgs, /Sponsored/);
  const css = read('src/features/support/client/support.css');
  assert.match(css, /\.support-signoff \{ margin-top: 1em;/); assert.match(css, /@media \(max-width: 640px\)/);
  assert.ok(fs.existsSync(path.join(root, 'migrations/sqlite/045_support.sql')));
  assert.ok(fs.existsSync(path.join(root, 'src/features/support/migrations/20261209190000_support.sql')));
  assert.ok(Number((read('public/index.html').match(/app\.js\?v=(\d+)/) || [])[1]) >= 119); assert.ok(Number((read('public/sw.js').match(/VERSION = 'v(\d+)-/) || [])[1]) >= 133);
});
