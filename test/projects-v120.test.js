'use strict';
// v120 Supports: staff replies can carry an attachment (shown to the user with the sign-off), the
// "<name> from the 1venue team has joined this chat." notice is gone, category chips are one neutral grey.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('support staff attachment and retired joined notice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-v120-'));
  const script = `
    const db = require('./db');
    const sup = require('./src/features/support/service');
    const msgs = require('./src/features/messages/service');
    const { one, q } = require('./src/core/db');
    const { shapeUser } = require('./src/lib/auth');
    const mk = async (username, email, display) => {
      await q("INSERT INTO users (username, email, password_hash, display_name, email_verified_at, handle) VALUES ($1,$2,'x',$3,NOW(),$1)", [username, email, display]);
      return shapeUser(await one('SELECT * FROM users WHERE username=$1', [username]));
    };
    (async () => {
      await db.ensureReady();
      const out = {};
      const sam = await mk('sam2', 'sam2@x.test', 'Samuel Okafor');
      const user = await mk('uche2', 'uche2@x.test', 'Uche Obi');
      const chat = await sup.ensureForUser(user.id);
      await q('INSERT INTO support_staff (user_id) VALUES ($1)', [sam.id]);
      await sup.pickUp(sam, chat.id);
      const att = { kind: 'file', name: 'receipt.pdf', mime: 'application/pdf', size: 1234, url: '/files/abcdefghijkl/receipt.pdf' };
      const r = await sup.reply(sam, chat.id, 'Here is the receipt.', att);
      out.returnedAttachment = r.message && r.message.attachment && r.message.attachment.name;
      out.signed = r.message && r.message.payload && r.message.payload.staff && r.message.payload.staff.firstName;
      out.staffSees = (r.chat.messages.find((m) => m.senderType === 'staff') || {}).attachment?.name;
      out.badAttachment = await sup.reply(sam, chat.id, '', { kind: 'file', url: 'https://evil.example/x.pdf' }).then(() => 'sent', () => 'rejected');
      // An old joined notice stored before v120 is hidden on both sides.
      const bot = await sup.botUser();
      await q("INSERT INTO dm_messages (thread_id, sender_user_id, sender_name, body) SELECT dm_thread_id, $2, 'Support', 'Samuel from the 1venue team has joined this chat.' FROM conversations WHERE id=$1", [chat.conversation_id, bot.id]);
      await q("INSERT INTO support_messages (chat_id, sender_type, body) VALUES ($1, 'system', 'Samuel from the 1venue team has joined this chat.')", [chat.id]);
      out.staffJoined = (await sup.detail(chat.id)).messages.filter((m) => /has joined this chat/.test(m.body)).length;
      const conv = await one('SELECT * FROM conversations WHERE id=$1', [chat.conversation_id]);
      out.userJoined = (await msgs.listMessages(user.id, conv.id, { limit: 100 })).messages.filter((m) => /has joined this chat/.test(m.text)).length;
      console.log('OUT' + JSON.stringify(out));
      process.exit(0);
    })().catch((e) => { console.error(e); process.exit(1); });
  `;
  const { stdout } = await execFile(process.execPath, ['-e', script], { cwd: root, env: { ...process.env, DB_DRIVER: 'sqlite', SQLITE_PATH: path.join(dir, 't.sqlite'), DATA_DIR: dir, STORAGE_DIR: path.join(dir, 'up'), AI_MOCK: 'true', NODE_ENV: 'test' } });
  const out = JSON.parse(stdout.split('OUT')[1]);
  assert.equal(out.returnedAttachment, 'receipt.pdf');
  assert.equal(out.signed, 'Samuel');
  assert.equal(out.staffSees, 'receipt.pdf');
  assert.equal(out.badAttachment, 'rejected', 'an attachment-only reply with a disallowed link is rejected');
  assert.equal(out.staffJoined, 0); assert.equal(out.userJoined, 0);
});

test('client: neutral chips, attachment composer, fixed Supports layout', () => {
  const css = read('src/features/support/client/support.css');
  assert.doesNotMatch(css, /\.support-chip\[data-cat=/);
  assert.match(css, /\.main\.sup-view \{[^}]*overflow: hidden/);
  const page = read('public/js/pages/supports.js');
  assert.match(page, /pillComposer\(/); assert.match(page, /attachment: attachment \|\| undefined/);
  assert.doesNotMatch(read('src/features/support/service.js'), /has joined this chat\.`/);
  assert.match(read('public/index.html'), /app\.js\?v=120/); assert.match(read('public/sw.js'), /v134-/);
});
