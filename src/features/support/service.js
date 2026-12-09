/**
 * Support: every user has a pinned, verified "Support" DM (like Notification). The AI answers first,
 * offers category chips, does safe read-only lookups (credit balance, last meeting end reason) and opens
 * a ticket for money, refunds, data loss, bugs or "talk to a human". Every message is logged in
 * support_messages so staff see all chats, ticketed or not. A staff pick-up pauses the AI until the
 * ticket is closed or the chat is handed back. Staff = env admins (ADMIN_EMAILS) + support_staff rows.
 */
const { q, one, many } = require('../../core/db');
const config = require('../../config');
const { isAdmin } = require('../../lib/auth');

const CATEGORIES = [
  { id: 'billing', label: 'Billing & credits', icon: 'wallet' },
  { id: 'meetings', label: 'Meetings & calls', icon: 'video' },
  { id: 'venues', label: 'Venues', icon: 'door' },
  { id: 'projects', label: 'Projects & files', icon: 'folder' },
  { id: 'account', label: 'Account & login', icon: 'user' },
  { id: 'feedback', label: 'Feedback', icon: 'megaphone' },
  { id: 'other', label: 'Other', icon: 'question' },
];
const CAT_IDS = new Set(CATEGORIES.map((c) => c.id));
const catLabel = (id) => (CATEGORIES.find((c) => c.id === id) || CATEGORIES.find((c) => c.id === 'other')).label;
const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const BOT_EMAIL = 'support@system.1venue.invalid';

// ---------------------------------------------------------------- the Support account
let cachedBot = null; let cachedAt = 0;
async function botUser() {
  if (cachedBot && Date.now() - cachedAt < 60_000) return cachedBot;
  let row = await one('SELECT * FROM users WHERE email=$1 LIMIT 1', [BOT_EMAIL]);
  if (!row) {
    // Never take over a real person's account: if "support" is taken by a human, use a reserved fallback.
    const want = (process.env.SUPPORT_USERNAME || 'support').toLowerCase();
    const taken = await one('SELECT id FROM users WHERE lower(username)=lower($1)', [want]);
    const username = taken ? 'support-1venue' : want;
    await q(`INSERT INTO users (username, email, password_hash, display_name, email_verified_at, verified_active, is_system, handle)
      VALUES ($1,$2,$3,$4,NOW(),TRUE,TRUE,$1) ON CONFLICT DO NOTHING`, [username, BOT_EMAIL, '$disabled$', 'Support']).catch((e) => console.warn('[support] bot user', e.message));
    row = await one('SELECT * FROM users WHERE email=$1 LIMIT 1', [BOT_EMAIL]);
  }
  cachedBot = row; cachedAt = Date.now();
  return row;
}

// ---------------------------------------------------------------- staff
async function isStaffId(userId) {
  return !!(await one('SELECT user_id FROM support_staff WHERE user_id=$1', [userId]));
}
/** { admin, staff }: admin = env admin (full), staff = may use Supports only. */
async function roleOf(user) {
  if (!user) return { admin: false, staff: false };
  const admin = !!(user.isAdmin || isAdmin(user));
  return { admin, staff: admin || await isStaffId(user.id) };
}
async function requireStaff(user) {
  const r = await roleOf(user);
  if (!r.staff) throw fail(403, 'Support staff only');
  return r;
}
async function requireEnvAdmin(user) {
  const r = await roleOf(user);
  if (!r.admin) throw fail(403, 'Only site admins can manage the support team');
  return r;
}
/** Every user id that should be rung / kept live: confirmed ADMIN_EMAILS accounts plus support staff. */
async function staffIds() {
  const ids = new Set((await many('SELECT user_id FROM support_staff')).map((r) => Number(r.user_id)));
  const emails = config.ADMIN_EMAILS || [];
  if (emails.length) {
    const rows = await many('SELECT id, email FROM users WHERE email_verified_at IS NOT NULL AND lower(email) = ANY($1::text[])', [emails]);
    for (const r of rows) ids.add(Number(r.id));
  }
  return [...ids];
}
function firstName(u) {
  const n = String((u && (u.displayName || u.display_name || u.username)) || 'Support').trim();
  return n.split(/\s+/)[0].slice(0, 40);
}
function sendTo(ids, payload) {
  const socket = require('../messages/socket');
  for (const id of ids) socket.sendToUser(id, payload);
}
async function liveStaff(payload) { sendTo(await staffIds(), payload); }

// ---------------------------------------------------------------- the chat
const ensured = new Set();
async function chatFor(userId) { return one('SELECT * FROM support_chats WHERE user_id=$1', [userId]); }

/** Make sure the user has the pinned Support DM (idempotent, cached per process). */
async function ensureForUser(userId) {
  userId = Number(userId);
  const bot = await botUser();
  if (!bot || Number(bot.id) === userId) return null;
  if (ensured.has(userId)) return chatFor(userId);
  const db = require('../../../db');
  const service = require('../messages/service');
  const thread = await db.findOrCreateDmThread(userId, bot.id);
  const c = await service.ensureDmConversation(thread, bot.id);
  await q('UPDATE conversation_members SET pinned=TRUE, archived=FALSE WHERE conversation_id=$1 AND user_id=$2', [c.id, userId]);
  let chat = await chatFor(userId);
  if (!chat) {
    await q('INSERT INTO support_chats (user_id, conversation_id) VALUES ($1,$2) ON CONFLICT (user_id) DO NOTHING', [userId, Number(c.id)]);
    chat = await chatFor(userId);
    const u = await one('SELECT username, display_name FROM users WHERE id=$1', [userId]);
    const hello = await botSay(chat, `Hi ${firstName(u)}, I’m 1venue Support. Tell me what’s going on, or pick what it’s about and I’ll help right away.`, { chips: true, notify: false, type: 'system' });
    // The greeting is always there; it should not show up as an unread badge.
    if (hello && hello.id) await q('UPDATE conversation_members SET last_read_message_id=$3 WHERE conversation_id=$1 AND user_id=$2 AND COALESCE(last_read_message_id,0) < $3', [c.id, userId, hello.id]);
  } else if (Number(chat.conversation_id) !== Number(c.id)) {
    await q('UPDATE support_chats SET conversation_id=$2 WHERE id=$1', [chat.id, Number(c.id)]);
    chat.conversation_id = Number(c.id);
  }
  ensured.add(userId);
  return chat;
}

async function convOf(chat) {
  return one('SELECT c.*, t.user_a_id AS dm_user_a, t.user_b_id AS dm_user_b FROM conversations c LEFT JOIN dm_threads t ON t.id=c.dm_thread_id WHERE c.id=$1', [chat.conversation_id]);
}
async function openTicketOf(chatId) {
  return one("SELECT * FROM support_tickets WHERE chat_id=$1 AND status<>'closed' ORDER BY id DESC LIMIT 1", [chatId]);
}
async function log(chat, { senderType, body, staffUserId = null, messageId = null, ticketId }) {
  const t = ticketId !== undefined ? ticketId : (await openTicketOf(chat.id))?.id || null;
  await q('INSERT INTO support_messages (chat_id, ticket_id, sender_type, staff_user_id, body, message_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [chat.id, t, senderType, staffUserId, String(body || '').slice(0, 4000), messageId]);
  await q('UPDATE support_chats SET last_message_at=NOW() WHERE id=$1', [chat.id]);
}
/**
 * Write as "Support" into the user's DM. `staff` adds the sign-off name (payload.staff); `chips` adds the
 * category tags. Logged as ai/staff/system for the Supports page.
 */
async function botSay(chat, text, { chips = false, staff = null, notify = true, type = null, ticket = null, attachment = null } = {}) {
  const service = require('../messages/service');
  const bot = await botUser();
  const c = await convOf(chat);
  if (!c) return null;
  const payload = {};
  if (chips) Object.assign(payload, { type: 'support_chips', chips: CATEGORIES });
  if (staff) payload.staff = { id: Number(staff.id), firstName: firstName(staff) };
  if (ticket) payload.ticket = { id: Number(ticket.id), status: ticket.status };
  const row = await service.insertMessage(c, {
    senderUserId: bot.id, senderName: 'Support', text, attachment, kind: chips ? 'card' : 'text', payload: Object.keys(payload).length ? payload : null,
  });
  const msg = await service.deliver(c, row, { senderId: bot.id, notify });
  await log(chat, { senderType: type || (staff ? 'staff' : 'ai'), body: text, staffUserId: staff ? staff.id : null, messageId: Number(row.id) });
  return msg;
}

// ---------------------------------------------------------------- the AI
const NEEDS_TICKET = /\b(refund|charged?|charging|overcharg\w*|double[- ]?charg\w*|money|payment|paid|pay|debit\w*|card|withdraw\w*|payout|lost|deleted?|disappeared|missing|data loss|bug|broken|crash\w*|error|not working|doesn'?t work|glitch|human|agent|real person|someone|staff|speak to|talk to)\b/i;
const CAT_WORDS = [
  ['billing', /\b(credit|credits|wallet|billing|bill|charge|refund|payment|paid|plan|subscription|top ?up|balance|paystack|money|invoice)\b/i],
  ['meetings', /\b(meeting|call|calls|livekit|camera|mic|microphone|audio|video|join|ended|dropped|disconnect\w*|recording|screen ?share)\b/i],
  ['venues', /\b(venue|venues|event|events|stage|ticket(?:ed)? event|rsvp)\b/i],
  ['projects', /\b(project|projects|file|files|doc|document|sheet|slides|upload|export)\b/i],
  ['feedback', /\b(feedback|suggestion|suggest|feature request|idea for|would be nice|wish (?:you|it|the app))\b/i],
  ['account', /\b(account|login|log in|sign ?in|password|email|verify|verification|username|profile|2fa)\b/i],
];
function detectCategory(text) {
  const t = String(text || '');
  const chip = CATEGORIES.find((c) => t.trim().toLowerCase() === c.label.toLowerCase() || t.trim().toLowerCase() === c.id);
  if (chip) return { id: chip.id, chip: true };
  for (const [id, re] of CAT_WORDS) if (re.test(t)) return { id, chip: false };
  return null;
}
function needsTicket(text) { return NEEDS_TICKET.test(String(text || '')); }

/** Read-only facts the AI may quote. Never writes anything. */
async function facts(userId, category) {
  const out = {};
  if (category === 'billing' || category === 'meetings') {
    const U = require('../wallet/rules').UNITS_PER_CREDIT;
    const w = await one('SELECT balance_units FROM credit_wallets WHERE user_id=$1', [userId]).catch(() => null);
    out.balanceCredits = w ? Math.round((Number(w.balance_units) / U) * 100) / 100 : 0;
  }
  if (category === 'meetings') {
    const m = await one(`SELECT h.code, h.name, h.ended_at, s.end_reason FROM meeting_history h
      LEFT JOIN credit_billing_sessions s ON s.history_id=h.id WHERE h.host_user_id=$1 ORDER BY h.created_at DESC LIMIT 1`, [userId]).catch(() => null);
    if (m) out.lastMeeting = { name: m.name, code: m.code, endedAt: m.ended_at, endReason: m.end_reason || (m.ended_at ? 'ended' : 'still open') };
  }
  return out;
}
const REASON_WORDS = {
  'credits-exhausted': 'it ended because your credits ran out', 'credits-required': 'the free time ended and the host was not signed in with credits',
  'host-ended': 'the host ended it', empty: 'everyone left', inactivity: 'nobody was active for a long time', 'stale-presence': 'it was closed when its host opened another meeting',
  'restart-lost': 'the server restarted and could not bring it back', 'restart-expired': 'the server restarted and could not bring it back', 'admin-countdown': 'an admin ended it',
};
function templateReply(category, f, text) {
  switch (category) {
    case 'billing': return `Your wallet has ${f.balanceCredits ?? 0} credits right now. Meetings use credits per minute after the free time, and you can top up any time at /wallet. If a charge looks wrong, tell me what you expected and I’ll open a ticket for the team.`;
    case 'meetings': {
      const m = f.lastMeeting;
      const last = m ? `Your last meeting “${m.name || m.code}” ${m.endedAt ? (REASON_WORDS[m.endReason] ? `ended: ${REASON_WORDS[m.endReason]}` : `ended (${m.endReason})`) : 'is still open'}. ` : '';
      return `${last}Most call problems are fixed by reloading the page and allowing the camera and microphone. If calls keep dropping, tell me when it happened and I’ll pass it to the team.`;
    }
    case 'venues': return 'Venues are opened from your venue page (/venues). Only the owner or a venue admin can open one, and guests wait in the waiting room until you let them in. What would you like to do with your venue?';
    case 'projects': return 'Projects keep every file’s history, so you can restore an earlier version from the file’s History panel. Tell me which project and file and what happened.';
    case 'account': return 'You can change your email, password and profile in /settings. If you can’t sign in, use “Forgot password” on the login page. I’ll never ask for your password here.';
    default: return text && text.length > 3 ? 'Thanks, I’ve noted that. Can you tell me a little more, or pick the topic that fits best?' : 'How can I help?';
  }
}
async function aiReply(user, chat, category, f, text) {
  const fallback = templateReply(category, f, text);
  try {
    const history = (await many('SELECT sender_type, body FROM support_messages WHERE chat_id=$1 ORDER BY id DESC LIMIT 8', [chat.id])).reverse();
    const system = `You are 1venue Support, a verified in-app assistant. Be brief, warm and concrete (max 3 sentences). Topic: ${catLabel(category)}. Facts you may quote (read-only, do not invent others): ${JSON.stringify(f)}. You cannot move money, refund, restore data or change accounts; for those say the team will look at it. Never ask for passwords. Never claim to be human. Site paths: /wallet, /settings, /venues, /messages, /dashboard.`;
    const msgs = [{ role: 'system', content: system }, ...history.map((m) => ({ role: m.sender_type === 'user' ? 'user' : 'assistant', content: m.body }))];
    const r = await require('../../venue/ai').chat('support', msgs, { maxTokens: 300, temperature: 0.3 });
    if (!r || r.mock || !String(r.text || '').trim()) return fallback;
    return require('../messages/notify').sanitizeAssistantText(r.text).slice(0, 1200) || fallback;
  } catch (e) {
    console.warn('[support] ai', e.message);
    return fallback;
  }
}

async function createTicket(chat, { category, subject, reason, by = 'ai' }) {
  const row = await one(`INSERT INTO support_tickets (chat_id, user_id, category, subject, reason) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [chat.id, chat.user_id, CAT_IDS.has(category) ? category : 'other', String(subject || '').slice(0, 200), reason || by]);
  // Earlier messages in this chat that had no ticket now belong to it, so staff see the whole story.
  await q('UPDATE support_messages SET ticket_id=$2 WHERE chat_id=$1 AND ticket_id IS NULL', [chat.id, row.id]);
  const u = await one('SELECT username, display_name FROM users WHERE id=$1', [chat.user_id]);
  const ids = await staffIds();
  sendTo(ids, { type: 'support-ticket', ring: true, ticket: { id: Number(row.id), chatId: Number(chat.id), category: row.category, categoryLabel: catLabel(row.category), subject: row.subject, user: u ? (u.display_name || u.username) : 'A user' } });
  console.info(`[support] ticket #${row.id} opened chat=${chat.id} user=${chat.user_id} category=${row.category} rang=${ids.length}`);
  return row;
}

/** Hook from messages.sendMessage: the user wrote in their Support DM. */
async function onUserMessage(user, c, message) {
  if (!user || !c || !message) return;
  const chat = await one('SELECT * FROM support_chats WHERE conversation_id=$1 AND user_id=$2', [c.id, user.id]);
  if (!chat) return;
  const text = String(message.text || '').trim();
  let ticket = await openTicketOf(chat.id);
  await log(chat, { senderType: 'user', body: text || '[attachment]', messageId: message.id, ticketId: ticket ? ticket.id : null });
  if (ticket && ticket.status === 'pending') { await q("UPDATE support_tickets SET status='open', updated_at=NOW() WHERE id=$1", [ticket.id]); ticket.status = 'open'; }
  await liveStaff({ type: 'support-update', chatId: Number(chat.id), ticketId: ticket ? Number(ticket.id) : null });
  if (chat.human_staff_id) return; // a person has this chat: the AI stays quiet
  const detected = detectCategory(text);
  const category = (detected && detected.id) || chat.category || null;
  if (detected && detected.id !== chat.category) await q('UPDATE support_chats SET category=$2 WHERE id=$1', [chat.id, detected.id]);
  const userTurns = Number((await one("SELECT COUNT(*) AS n FROM support_messages WHERE chat_id=$1 AND sender_type='user'", [chat.id])).n) || 0;
  if (category === 'feedback' && detected && detected.id === 'feedback') {
    // Feedback goes straight to the team: no troubleshooting, just thanks and the ticket number.
    if (!ticket) ticket = await createTicket(chat, { category: 'feedback', subject: detected.chip ? 'Feedback' : text.slice(0, 140), reason: 'feedback' });
    await botSay(chat, `Thank you for the feedback! I’ve opened ticket #${ticket.id} (${catLabel(ticket.category)}) and passed it to the team. ${detected.chip ? 'Write your feedback here and it goes straight onto the ticket.' : 'Feel free to add anything else here.'}`, { ticket, notify: false });
    return;
  }
  if (needsTicket(text) && !ticket) {
    ticket = await createTicket(chat, { category: category || 'other', subject: text.slice(0, 140), reason: /human|agent|person|someone|staff|speak to|talk to/i.test(text) ? 'asked for a human' : 'needs the team' });
    await botSay(chat, `I’ve opened ticket #${ticket.id} (${catLabel(ticket.category)}) so our team can look at this. You’ll get the reply right here. Anything else you can add, like dates, amounts or the meeting code, helps.`, { ticket, notify: false });
    return;
  }
  if (ticket && !detected?.chip) {
    await botSay(chat, `Thanks, I’ve added that to ticket #${ticket.id}. The team will reply here.`, { notify: false });
    return;
  }
  if (!category || (userTurns <= 1 && !detected)) {
    await botSay(chat, 'Thanks for reaching out. Which of these is it about? Tap one so I can check the right things.', { chips: true, notify: false });
    return;
  }
  const f = await facts(user.id, category);
  await botSay(chat, await aiReply(user, chat, category, f, text), { notify: false });
}

// ---------------------------------------------------------------- staff side
function peopleNames(rows) { return rows.map((r) => r.display_name || r.username).filter(Boolean); }
async function responders(chatIds) {
  if (!chatIds.length) return new Map();
  const rows = await many(`SELECT DISTINCT m.chat_id, m.ticket_id, u.id, u.username, u.display_name FROM support_messages m JOIN users u ON u.id=m.staff_user_id
    WHERE m.sender_type='staff' AND m.chat_id = ANY($1::int[])`, [chatIds]);
  const map = new Map();
  for (const r of rows) {
    const k = Number(r.chat_id);
    if (!map.has(k)) map.set(k, { chat: new Map(), byTicket: new Map() });
    const e = map.get(k);
    e.chat.set(Number(r.id), r.display_name || r.username);
    if (r.ticket_id != null) { const t = Number(r.ticket_id); if (!e.byTicket.has(t)) e.byTicket.set(t, new Map()); e.byTicket.get(t).set(Number(r.id), r.display_name || r.username); }
  }
  return map;
}
/** Supports list: chats (with their latest ticket) filtered by ticket status and category. */
/**
 * Date window for the Supports list: range=today|7d|30d, or from/to (YYYY-MM-DD, inclusive, server time).
 * Returns [fromMs, toMs) or null. A ticket is dated by when it was opened, an AI-only chat by its last message.
 */
function dateWindow({ range = '', from = '', to = '' } = {}, now = new Date()) {
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const day = 86400000;
  if (range === 'today') return [startOfDay(now), startOfDay(now) + day];
  if (range === '7d') return [startOfDay(now) - 6 * day, startOfDay(now) + day];
  if (range === '30d') return [startOfDay(now) - 29 * day, startOfDay(now) + day];
  const parse = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '')); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null; };
  const f = parse(from); const t = parse(to);
  if (f == null && t == null) return null;
  if (f != null && t != null && t < f) throw fail(400, 'The “to” date is before the “from” date');
  return [f == null ? 0 : f, t == null ? Infinity : t + day];
}
async function list({ status = 'open', category = '', range = '', from = '', to = '' } = {}) {
  const win = dateWindow({ range, from, to });
  const rows = await many(`SELECT ch.*, u.username, u.display_name, u.avatar_url,
      t.id AS t_id, t.status AS t_status, t.category AS t_category, t.subject AS t_subject, t.created_at AS t_created_at, t.closed_at AS t_closed_at,
      t.assigned_to AS t_assigned_to, t.closed_by AS t_closed_by, au.display_name AS assigned_name, au.username AS assigned_username,
      cu.display_name AS closed_name, cu.username AS closed_username, hu.display_name AS human_name, hu.username AS human_username,
      (SELECT body FROM support_messages sm WHERE sm.chat_id=ch.id ORDER BY sm.id DESC LIMIT 1) AS last_body,
      (SELECT COUNT(*) FROM support_messages sm WHERE sm.chat_id=ch.id AND sm.sender_type='user') AS user_msgs
    FROM support_chats ch JOIN users u ON u.id=ch.user_id
    LEFT JOIN support_tickets t ON t.id=(SELECT MAX(id) FROM support_tickets x WHERE x.chat_id=ch.id)
    LEFT JOIN users au ON au.id=t.assigned_to LEFT JOIN users cu ON cu.id=t.closed_by LEFT JOIN users hu ON hu.id=ch.human_staff_id
    ORDER BY COALESCE(ch.last_message_at, ch.created_at) DESC LIMIT 300`);
  let items = rows.filter((r) => Number(r.user_msgs) > 0 || r.t_id).map((r) => ({
    chatId: Number(r.id), user: { id: Number(r.user_id), username: r.username, name: r.display_name || r.username, avatarUrl: r.avatar_url || null },
    category: r.t_category || r.category || null, lastMessage: r.last_body || '', lastMessageAt: r.last_message_at || r.created_at,
    handledBy: r.human_staff_id ? { id: Number(r.human_staff_id), name: r.human_name || r.human_username } : null,
    ticket: r.t_id ? { id: Number(r.t_id), status: r.t_status, category: r.t_category, subject: r.t_subject, createdAt: r.t_created_at, closedAt: r.t_closed_at,
      assignedTo: r.t_assigned_to ? { id: Number(r.t_assigned_to), name: r.assigned_name || r.assigned_username } : null,
      closedBy: r.t_closed_by ? { id: Number(r.t_closed_by), name: r.closed_name || r.closed_username } : null } : null,
  }));
  if (status === 'chats') items = items.filter((i) => !i.ticket);
  else if (status && status !== 'all') items = items.filter((i) => i.ticket && i.ticket.status === status);
  if (category) items = items.filter((i) => i.category === category);
  if (win) items = items.filter((i) => { const ms = new Date(i.ticket ? i.ticket.createdAt : i.lastMessageAt).getTime(); return ms >= win[0] && ms < win[1]; });
  const resp = await responders(items.map((i) => i.chatId));
  for (const i of items) {
    const e = resp.get(i.chatId);
    i.responders = e ? [...e.chat.values()] : [];
    if (i.ticket) i.ticket.responders = e && e.byTicket.get(i.ticket.id) ? [...e.byTicket.get(i.ticket.id).values()] : [];
  }
  return items;
}
async function counts() {
  const r = await many("SELECT status, COUNT(*) AS n FROM support_tickets GROUP BY status");
  const out = { open: 0, pending: 0, closed: 0 };
  for (const x of r) out[x.status] = Number(x.n) || 0;
  return out;
}
async function chatById(id) {
  const chat = await one('SELECT * FROM support_chats WHERE id=$1', [id]);
  if (!chat) throw fail(404, 'Support chat not found');
  return chat;
}
function parseAtt(v) { if (!v) return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } }
async function detail(chatId) {
  const chat = await chatById(chatId);
  const u = await one('SELECT id, username, display_name, avatar_url, email FROM users WHERE id=$1', [chat.user_id]);
  const msgs = await many(`SELECT m.*, s.display_name AS staff_name, s.username AS staff_username, dm.attachments AS dm_attachments FROM support_messages m LEFT JOIN users s ON s.id=m.staff_user_id LEFT JOIN dm_messages dm ON dm.id=m.message_id
    WHERE m.chat_id=$1 ORDER BY m.id ASC LIMIT 500`, [chat.id]);
  const tickets = await many(`SELECT t.*, a.display_name AS assigned_name, a.username AS assigned_username, c.display_name AS closed_name, c.username AS closed_username
    FROM support_tickets t LEFT JOIN users a ON a.id=t.assigned_to LEFT JOIN users c ON c.id=t.closed_by WHERE t.chat_id=$1 ORDER BY t.id DESC`, [chat.id]);
  const human = chat.human_staff_id ? await one('SELECT id, username, display_name FROM users WHERE id=$1', [chat.human_staff_id]) : null;
  const resp = (await responders([chat.id])).get(Number(chat.id));
  return {
    chatId: Number(chat.id), category: chat.category, user: u && { id: Number(u.id), username: u.username, name: u.display_name || u.username, avatarUrl: u.avatar_url || null },
    handledBy: human ? { id: Number(human.id), name: human.display_name || human.username } : null,
    responders: resp ? [...resp.chat.values()] : [],
    messages: msgs
      .filter((m) => !(m.sender_type === 'system' && / from the 1venue team has joined this chat\.$/.test(m.body || '')))
      .map((m) => ({ id: Number(m.id), ticketId: m.ticket_id ? Number(m.ticket_id) : null, senderType: m.sender_type, body: m.body, createdAt: m.created_at,
      attachment: parseAtt(m.dm_attachments),
      staff: m.staff_user_id ? { id: Number(m.staff_user_id), name: m.staff_name || m.staff_username, firstName: firstName({ display_name: m.staff_name, username: m.staff_username }) } : null })),
    tickets: tickets.map((t) => ({ id: Number(t.id), status: t.status, category: t.category, subject: t.subject, reason: t.reason, createdAt: t.created_at, closedAt: t.closed_at,
      assignedTo: t.assigned_to ? { id: Number(t.assigned_to), name: t.assigned_name || t.assigned_username } : null,
      closedBy: t.closed_by ? { id: Number(t.closed_by), name: t.closed_name || t.closed_username } : null,
      responders: resp && resp.byTicket.get(Number(t.id)) ? [...resp.byTicket.get(Number(t.id)).values()] : [] })),
  };
}
/** A person takes the chat: the AI stops answering until the ticket closes or it is handed back. */
async function pickUp(staff, chatId) {
  await requireStaff(staff);
  const chat = await chatById(chatId);
  if (Number(chat.human_staff_id) !== Number(staff.id)) {
    await q('UPDATE support_chats SET human_staff_id=$2 WHERE id=$1', [chat.id, staff.id]);
    const t = await openTicketOf(chat.id);
    if (t && !t.assigned_to) await q('UPDATE support_tickets SET assigned_to=$2, updated_at=NOW() WHERE id=$1', [t.id, staff.id]);
  }
  await liveStaff({ type: 'support-update', chatId: Number(chat.id) });
  return detail(chat.id);
}
async function handBack(staff, chatId) {
  await requireStaff(staff);
  const chat = await chatById(chatId);
  await q('UPDATE support_chats SET human_staff_id=NULL WHERE id=$1', [chat.id]);
  await log(chat, { senderType: 'system', body: `${firstName(staff)} handed the chat back to the assistant.`, staffUserId: staff.id });
  await liveStaff({ type: 'support-update', chatId: Number(chat.id) });
  return detail(chat.id);
}
async function reply(staff, chatId, text, attachment = null) {
  await requireStaff(staff);
  text = String(text || '').trim().slice(0, 4000);
  // Same attachment rules as a normal message (uploaded via /api/files).
  attachment = attachment ? require('../../lib/attachment').normalizeAttachment(attachment) : null;
  if (!text && !attachment) throw fail(400, 'Type a reply or attach a file');
  const chat = await chatById(chatId);
  if (Number(chat.human_staff_id) !== Number(staff.id)) await pickUp(staff, chat.id);
  const t = await openTicketOf(chat.id);
  if (t) await q("UPDATE support_tickets SET status='pending', assigned_to=COALESCE(assigned_to,$2), updated_at=NOW() WHERE id=$1", [t.id, staff.id]);
  const message = await botSay(chat, text, { staff, attachment });
  await liveStaff({ type: 'support-update', chatId: Number(chat.id), ticketId: t ? Number(t.id) : null });
  return { message, chat: await detail(chat.id) };
}
async function ticketById(id) {
  const t = await one('SELECT * FROM support_tickets WHERE id=$1', [id]);
  if (!t) throw fail(404, 'Ticket not found');
  return t;
}
async function assign(staff, ticketId) {
  await requireStaff(staff);
  const t = await ticketById(ticketId);
  await q('UPDATE support_tickets SET assigned_to=$2, updated_at=NOW() WHERE id=$1', [t.id, staff.id]);
  await liveStaff({ type: 'support-update', chatId: Number(t.chat_id), ticketId: Number(t.id) });
  return detail(t.chat_id);
}
async function setStatus(staff, ticketId, status) {
  await requireStaff(staff);
  if (!['open', 'pending', 'closed'].includes(status)) throw fail(400, 'Unknown status');
  const t = await ticketById(ticketId);
  const chat = await chatById(t.chat_id);
  if (status === 'closed') {
    await q("UPDATE support_tickets SET status='closed', closed_at=NOW(), closed_by=$2, updated_at=NOW() WHERE id=$1", [t.id, staff.id]);
    await q('UPDATE support_chats SET human_staff_id=NULL WHERE id=$1', [chat.id]); // AI is back for the next question
    await botSay(chat, `Ticket #${t.id} is now closed. If anything else comes up, just write here.`, { type: 'system', ticket: { id: t.id, status: 'closed' }, notify: false });
  } else {
    await q('UPDATE support_tickets SET status=$2, closed_at=NULL, closed_by=NULL, updated_at=NOW() WHERE id=$1', [t.id, status]);
    if (t.status === 'closed') await log(chat, { senderType: 'system', body: `${firstName(staff)} reopened ticket #${t.id}.`, staffUserId: staff.id, ticketId: t.id });
  }
  console.info(`[support] ticket #${t.id} ${status} by user=${staff.id}`);
  await liveStaff({ type: 'support-update', chatId: Number(chat.id), ticketId: Number(t.id) });
  return detail(chat.id);
}
/** Staff can open a ticket on a chat that has none (e.g. the AI missed it). Rings like any new ticket. */
async function openTicketByStaff(staff, chatId, category) {
  await requireStaff(staff);
  const chat = await chatById(chatId);
  const existing = await openTicketOf(chat.id);
  if (existing) return detail(chat.id);
  const t = await createTicket(chat, { category: category || chat.category || 'other', subject: 'Opened by staff', reason: 'opened by staff' });
  await q('UPDATE support_tickets SET assigned_to=$2 WHERE id=$1', [t.id, staff.id]);
  await botSay(chat, `I’ve opened ticket #${t.id} for this conversation.`, { type: 'system', ticket: t, notify: false });
  return detail(chat.id);
}

// ---------------------------------------------------------------- support team (env admins only)
async function listTeam() {
  return (await many(`SELECT s.user_id, s.created_at, u.username, u.display_name, a.username AS added_by_username
    FROM support_staff s JOIN users u ON u.id=s.user_id LEFT JOIN users a ON a.id=s.added_by ORDER BY s.created_at`)).map((r) => ({
    id: Number(r.user_id), username: r.username, name: r.display_name || r.username, addedBy: r.added_by_username || null, addedAt: r.created_at,
  }));
}
async function addStaff(admin, username) {
  await requireEnvAdmin(admin);
  const name = String(username || '').trim().replace(/^@/, '');
  if (!name) throw fail(400, 'Enter a username');
  const u = await one('SELECT id, username, is_system FROM users WHERE lower(username)=lower($1)', [name]);
  if (!u || u.is_system) throw fail(404, `No registered user called @${name}`);
  await q('INSERT INTO support_staff (user_id, added_by) VALUES ($1,$2) ON CONFLICT (user_id) DO NOTHING', [u.id, admin.id]);
  console.info(`[support] @${u.username} added to support staff by user=${admin.id}`);
  return listTeam();
}
async function removeStaff(admin, userId) {
  await requireEnvAdmin(admin);
  await q('DELETE FROM support_staff WHERE user_id=$1', [userId]);
  return listTeam();
}

module.exports = {
  CATEGORIES, botUser, roleOf, requireStaff, requireEnvAdmin, staffIds, firstName, ensureForUser, onUserMessage,
  detectCategory, needsTicket, createTicket, dateWindow, list, counts, detail, pickUp, handBack, reply, assign, setStatus, openTicketByStaff,
  listTeam, addStaff, removeStaff, BOT_EMAIL,
};
