/**
 * Support API.
 *   GET  /api/support/me                      { staff, admin, counts? }   (any signed-in user)
 *   POST /api/support/chat                    ensure my pinned Support chat -> { conversationId }
 * Staff (env admins + support_staff) only, enforced here and in service.requireStaff:
 *   GET  /api/support/items?status=open|pending|closed|chats|all&category=&range=today|7d|30d&from=YYYY-MM-DD&to=YYYY-MM-DD
 *   GET  /api/support/chats/:id               log, tickets, who responded
 *   POST /api/support/chats/:id/pickup | handback | reply { text, attachment? } | ticket { category }
 *   POST /api/support/tickets/:id/assign | status { status: open|pending|closed }
 * Env admins only:
 *   GET /api/support/team   POST /api/support/team { username }   DELETE /api/support/team/:userId
 */
const svc = require('./service');

module.exports = function routes(route, { requireUser, int }) {
  const me = (ctx) => requireUser(ctx.req, ctx.res);
  const staff = async (ctx) => { const u = await me(ctx); await svc.requireStaff(u); return u; };
  route('GET', '/api/support/me', async (ctx) => {
    const u = await me(ctx);
    const r = await svc.roleOf(u);
    return { staff: r.staff, admin: r.admin, counts: r.staff ? await svc.counts() : null, categories: svc.CATEGORIES };
  });
  route('POST', '/api/support/chat', async (ctx) => {
    const u = await me(ctx);
    const chat = await svc.ensureForUser(u.id);
    return { conversationId: chat ? Number(chat.conversation_id) : null };
  });
  route('GET', '/api/support/items', async (ctx) => {
    await staff(ctx);
    const s = ctx.url.searchParams;
    return { items: await svc.list({ status: s.get('status') || 'open', category: s.get('category') || '', range: s.get('range') || '', from: s.get('from') || '', to: s.get('to') || '' }), counts: await svc.counts() };
  });
  route('GET', '/api/support/chats/(\\d+)', async (ctx, [id]) => { await staff(ctx); return { chat: await svc.detail(int(id)) }; });
  route('POST', '/api/support/chats/(\\d+)/pickup', async (ctx, [id]) => ({ chat: await svc.pickUp(await staff(ctx), int(id)) }));
  route('POST', '/api/support/chats/(\\d+)/handback', async (ctx, [id]) => ({ chat: await svc.handBack(await staff(ctx), int(id)) }));
  route('POST', '/api/support/chats/(\\d+)/reply', async (ctx, [id]) => { const u = await staff(ctx); const b = await ctx.body(); return svc.reply(u, int(id), b.text, b.attachment || null); });
  route('POST', '/api/support/chats/(\\d+)/ticket', async (ctx, [id]) => { const u = await staff(ctx); return { chat: await svc.openTicketByStaff(u, int(id), (await ctx.body()).category) }; });
  route('POST', '/api/support/tickets/(\\d+)/assign', async (ctx, [id]) => ({ chat: await svc.assign(await staff(ctx), int(id)) }));
  route('POST', '/api/support/tickets/(\\d+)/status', async (ctx, [id]) => { const u = await staff(ctx); return { chat: await svc.setStatus(u, int(id), (await ctx.body()).status) }; });
  route('GET', '/api/support/team', async (ctx) => { await svc.requireEnvAdmin(await me(ctx)); return { team: await svc.listTeam() }; });
  route('POST', '/api/support/team', async (ctx) => { const u = await me(ctx); return { team: await svc.addStaff(u, (await ctx.body()).username) }; });
  route('DELETE', '/api/support/team/(\\d+)', async (ctx, [id]) => ({ team: await svc.removeStaff(await me(ctx), int(id)) }));
};
