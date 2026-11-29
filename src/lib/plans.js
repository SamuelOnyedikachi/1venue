/**
 * Plans and limits: the single place that says what Free, Pro, Business and Organisation get.
 * 'premium' is kept as an alias of 'pro' for older subscriptions and saved admin settings.
 *
 * Values come from three layers, last wins:
 *   1. DEFAULTS below
 *   2. env fallbacks, e.g. PLAN_PREMIUM_AUDIENCE=300, AI_WEIGHT_SUMMARY=2, BILLING_GRACE_DAYS=5
 *   3. the app_settings row 'plans' edited from /admin (no redeploy needed)
 * Per-account overrides (users.plan_overrides JSON) are applied on top for one user.
 *
 * Server hard ceilings still apply: MAX_AUDIENCE (stage) and MAX_PARTICIPANTS (meetings).
 */
const config = require('../config');

const PLAN_IDS = ['free', 'pro', 'business', 'organisation'];
const PAID = ['pro', 'business', 'organisation'];
const PLAN_ALIASES = { premium: 'pro' };
function canonicalPlan(id) {
  if (!id) return 'free';
  const mapped = PLAN_ALIASES[id] || id;
  return PLAN_IDS.includes(mapped) ? mapped : 'free';
}
const INTERVALS = ['month', 'year'];
// Short-link add-ons per venue (paid plans): slug4 = 4+ characters (₦10,000), slug3 = 3+ (₦25,000). Links are
// never shorter than 3. Admin prices saved before this change used the keys { slug3: ₦10k price, slug2: ₦25k price };
// they map across by price (old slug3 → slug4, old slug2 → slug3), see legacySlugPrices.
const SLUG_TIERS = ['none', 'slug4', 'slug3'];
const SLUG_FOR_SALE = ['slug4', 'slug3'];
const SLUG_RANK = { none: 0, slug4: 1, slug3: 2 };
const SLUG_PRICES_V = 2;
/** Old price keys { slug3, slug2 } → { slug4, slug3 } (same money). */
function legacySlugPrices(old) {
  const out = {};
  if (old && old.slug3 != null) out.slug4 = old.slug3;
  if (old && old.slug2 != null) out.slug3 = old.slug2;
  return out;
}
const LIMIT_KEYS = ['venues', 'audience', 'meeting', 'speakerSeats', 'uploadMB', 'includedCredits', 'projects'];
const PRICE_KEYS = ['priceMonthKobo', 'priceYearKobo'];
const AI_KINDS = ['ask', 'catchup', 'translate', 'title', 'summary', 'finetune', 'scripture', 'analysis', 'transcribe', 'whiteboard_ai'];
// Phase 2/3 feature switches per plan (0 = off, 1 = on), editable from /admin like the limits.
const FEATURE_KEYS = ['branding', 'recurring', 'reminders', 'whatsapp', 'exports', 'analytics', 'badge', 'selfPromo', 'ticketing', 'replays', 'callVideo'];
// Numeric Phase 3 limits per plan: organisation members (0 = cannot create an organisation), replay storage.
// Messages: standing group size, call size (2 = 1:1 only) and message history in days (0 = forever).
const EXTRA_LIMIT_KEYS = ['orgMembers', 'replayMB', 'groupMembers', 'callParticipants', 'historyDays'];
// Site-wide money and scheduling settings (not per plan).
const PLATFORM_KEYS = {
  feeBps: [500, 5000], // platform cut of tickets and donations, basis points (500 = 5%)
  materialsFeeBps: [2000, 5000], // platform cut of material sales, basis points (2000 = 20%)
  promoDayKobo: [100000, 1e10], // self-serve promotion price per day
  promoMaxDays: [90, 365], // default 90; override with PLATFORM_PROMO_MAX_DAYS (ceiling 365)
  promoApproval: [1, 1], // 1 = admin approves paid promotions before they go live
  payoutMinKobo: [500000, 1e12],
  ticketMaxPerOrder: [10, 100],
  donationMinKobo: [10000, 1e10],
  reminderLeadA: [1440, 20160], // minutes before start
  reminderLeadB: [60, 20160], // 0 turns the second reminder off
  whatsappEnabled: [1, 1], // still needs WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID in env
  verifiedBoost: [1, 1], // 1 = verified hosts rank higher in Discover
  replayUploadMB: [500, 20480], // manual replay upload size cap
  seriesMax: [52, 200], // occurrences one recurring series may create
  aiCallSilenceMs: [1500, 4000], // end-of-turn silence before the Notification AI responds (ms)
  aiCallSilenceQuestionMs: [800, 2000], // extra silence after the AI asks a question (ms)
};

// Self-serve promotion pricing: a per-day rate for each placement, times days, less a duration discount.
// Rates are kobo per day; tiers are "N+ days → P% off" (0 days or 0% turns a tier off). Env: PROMO_RATE_<PLACEMENT>_KOBO,
// PROMO_TIER<n>_DAYS, PROMO_TIER<n>_PERCENT. The original four default rates still add up to the old flat
// promoDayKobo (₦1,000 a day). Profile is a separate placement (default ₦150 / day) and is not part of that split.
const PROMO_PLACEMENTS = ['discover', 'feed', 'venues', 'books', 'profile'];
const LEGACY_PROMO_PLACEMENTS = ['discover', 'feed', 'venues', 'books'];
const PROMO_SHARE = { discover: 35, feed: 30, venues: 20, books: 15 };
const PROMO_KEYS = {
  discover: [35000, 1e10], feed: [30000, 1e10], venues: [20000, 1e10], books: [15000, 1e10], profile: [15000, 1e10],
  tier1Days: [7, 365], tier1Pct: [10, 90], tier2Days: [14, 365], tier2Pct: [15, 90], tier3Days: [30, 365], tier3Pct: [25, 90],
};
/** Placement rates that add up to one flat per-day price (used when only promoDayKobo was customised).
 *  Profile is left out so a saved flat day price keeps the same Discover/Feed/Venues/Books total. */
function scaledRates(dayKobo) {
  const out = {}; let left = dayKobo;
  for (const k of LEGACY_PROMO_PLACEMENTS.slice(1)) { out[k] = Math.floor((dayKobo * PROMO_SHARE[k]) / 100); left -= out[k]; }
  out.discover = left;
  return out;
}

const DEFAULTS = Object.freeze({
  plans: {
    free: { venues: 1, audience: 100, meeting: 25, speakerSeats: 2, uploadMB: 250, includedCredits: 0, projects: 3, priceMonthKobo: 0, priceYearKobo: 0 },
    pro: { venues: 3, audience: 300, meeting: 50, speakerSeats: 4, uploadMB: 2048, includedCredits: 2000, projects: 0, priceMonthKobo: 1500000, priceYearKobo: 15000000 },
    business: { venues: 10, audience: 500, meeting: 75, speakerSeats: 6, uploadMB: 5120, includedCredits: 5000, projects: 0, priceMonthKobo: 3500000, priceYearKobo: 35000000 },
    organisation: { venues: 20, audience: 1000, meeting: 50, speakerSeats: 10, uploadMB: 10240, includedCredits: 12000, projects: 0, priceMonthKobo: 7500000, priceYearKobo: 75000000 },
  },
  aiWeights: { ask: 1, translate: 1, title: 1, scripture: 1, summary: 1, catchup: 1, finetune: 1, analysis: 1, transcribe: 1, whiteboard_ai: 1 },
  slugAddons: { slug4: 1000000, slug3: 2500000 }, // kobo, one-off, per venue, paid plans only (4-char ₦10,000, 3-char ₦25,000)
  graceDays: 5,
  aiGuestPerIpDaily: 30, // points one guest IP may spend from a host's pool per day
  features: {
    free: { branding: 0, recurring: 0, reminders: 0, whatsapp: 0, exports: 0, analytics: 0, badge: 0, selfPromo: 1, ticketing: 0, replays: 0, orgMembers: 0, replayMB: 0, callVideo: 0, groupMembers: 8, callParticipants: 2, historyDays: 365 },
    pro: { branding: 1, recurring: 1, reminders: 1, whatsapp: 1, exports: 1, analytics: 1, badge: 1, selfPromo: 1, ticketing: 0, replays: 0, orgMembers: 0, replayMB: 0, callVideo: 1, groupMembers: 32, callParticipants: 8, historyDays: 0 },
    business: { branding: 1, recurring: 1, reminders: 1, whatsapp: 1, exports: 1, analytics: 1, badge: 1, selfPromo: 1, ticketing: 0, replays: 0, orgMembers: 0, replayMB: 0, callVideo: 1, groupMembers: 48, callParticipants: 12, historyDays: 0 },
    organisation: { branding: 1, recurring: 1, reminders: 1, whatsapp: 1, exports: 1, analytics: 1, badge: 1, selfPromo: 1, ticketing: 1, replays: 1, orgMembers: 25, replayMB: 51200, callVideo: 1, groupMembers: 64, callParticipants: 16, historyDays: 0 },
  },
  platform: Object.fromEntries(Object.entries(PLATFORM_KEYS).map(([k, [d]]) => [k, d])),
  promoPricing: Object.fromEntries(Object.entries(PROMO_KEYS).map(([k, [d]]) => [k, d])),
});

const snake = (k) => k.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
const nonNegInt = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : null; };
function envNum(name) { const v = process.env[name]; if (v == null || v === '') return null; return nonNegInt(v); }

/** DEFAULTS with env fallbacks applied. */
function envDefaults() {
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  for (const p of PLAN_IDS) for (const k of [...LIMIT_KEYS, ...PRICE_KEYS]) {
    const v = envNum(`PLAN_${p.toUpperCase()}_${snake(k)}`) ?? (p === 'pro' ? envNum(`PLAN_PREMIUM_${snake(k)}`) : null);
    if (v != null) out.plans[p][k] = v;
  }
  for (const k of AI_KINDS) { const v = envNum(`AI_WEIGHT_${k.toUpperCase()}`); if (v != null) out.aiWeights[k] = v; }
  // LINK4_PRICE_KOBO / LINK3_PRICE_KOBO; the old SLUG3_PRICE_KOBO / SLUG2_PRICE_KOBO still work and map across by price.
  for (const [k, oldName, newName] of [['slug4', 'SLUG3_PRICE_KOBO', 'LINK4_PRICE_KOBO'], ['slug3', 'SLUG2_PRICE_KOBO', 'LINK3_PRICE_KOBO']]) {
    const v = envNum(newName) ?? envNum(oldName); if (v != null) out.slugAddons[k] = v;
  }
  if (envNum('PLAN_FREE_UPLOAD_MB') == null && envNum('UPLOAD_USER_QUOTA_MB') != null) out.plans.free.uploadMB = envNum('UPLOAD_USER_QUOTA_MB');
  const g = envNum('BILLING_GRACE_DAYS'); if (g != null) out.graceDays = g;
  const ip = envNum('AI_GUEST_PER_IP_DAILY'); if (ip != null) out.aiGuestPerIpDaily = ip;
  for (const p of PLAN_IDS) for (const k of [...FEATURE_KEYS, ...EXTRA_LIMIT_KEYS]) {
    const v = envNum(`PLAN_${p.toUpperCase()}_${snake(k)}`) ?? (p === 'pro' ? envNum(`PLAN_PREMIUM_${snake(k)}`) : null);
    if (v != null) out.features[p][k] = FEATURE_KEYS.includes(k) ? (v ? 1 : 0) : v;
  }
  for (const [k, [, max]] of Object.entries(PLATFORM_KEYS)) { const v = envNum(`PLATFORM_${snake(k)}`); if (v != null && v <= max) out.platform[k] = v; }
  if (envNum('PLATFORM_PROMO_DAY_KOBO') != null) Object.assign(out.promoPricing, scaledRates(out.platform.promoDayKobo));
  for (const k of PROMO_PLACEMENTS) { const v = envNum(`PROMO_RATE_${k.toUpperCase()}_KOBO`); if (v != null && v <= PROMO_KEYS[k][1]) out.promoPricing[k] = v; }
  for (const n of [1, 2, 3]) for (const [k, env] of [[`tier${n}Days`, `PROMO_TIER${n}_DAYS`], [`tier${n}Pct`, `PROMO_TIER${n}_PERCENT`]]) {
    const v = envNum(env); if (v != null && v <= PROMO_KEYS[k][1]) out.promoPricing[k] = v;
  }
  return out;
}

/** Validate and merge a partial settings object (from admin) over a base. Throws {status:400}. */
function mergeSettings(base, patch) {
  const bad = (m) => { const e = new Error(m); e.status = 400; throw e; };
  const out = JSON.parse(JSON.stringify(base));
  if (!patch || typeof patch !== 'object') return out;
  const num = (v, label, max = 1e12) => { const n = nonNegInt(v); if (n == null || n > max) bad(`${label} must be a whole number from 0 to ${max}`); return n; };
  if (patch.plans) for (const [raw, vals] of Object.entries(patch.plans)) {
    const p = raw === 'premium' ? 'pro' : raw;
    if (!PLAN_IDS.includes(p)) bad(`Unknown plan ${raw}`);
    for (const [k, v] of Object.entries(vals || {})) {
      if (k === 'aiDaily') continue;
      if (![...LIMIT_KEYS, ...PRICE_KEYS].includes(k)) bad(`Unknown limit ${k}`);
      out.plans[p][k] = num(v, `${p}.${k}`);
    }
  }
  if (patch.aiWeights) for (const [k, v] of Object.entries(patch.aiWeights)) { if (!AI_KINDS.includes(k)) bad(`Unknown AI feature ${k}`); out.aiWeights[k] = num(v, `weight ${k}`, 1000); }
  if (patch.slugAddons) {
    // A patch that still names slug2 uses the old keys (e.g. an admin page loaded before the update): map it across.
    const addons = patch.slugAddons && Object.prototype.hasOwnProperty.call(patch.slugAddons, 'slug2') ? legacySlugPrices(patch.slugAddons) : patch.slugAddons;
    for (const [k, v] of Object.entries(addons || {})) { if (!SLUG_FOR_SALE.includes(k)) bad(`Unknown add-on ${k}`); out.slugAddons[k] = num(v, `${k} price`); }
  }
  if (patch.graceDays != null) out.graceDays = num(patch.graceDays, 'Grace days', 60);
  if (patch.aiGuestPerIpDaily != null) out.aiGuestPerIpDaily = num(patch.aiGuestPerIpDaily, 'Guest AI per IP', 1e6);
  if (patch.features) for (const [raw, vals] of Object.entries(patch.features)) {
    const p = raw === 'premium' ? 'pro' : raw;
    if (!PLAN_IDS.includes(p)) bad(`Unknown plan ${p}`);
    for (const [k, v] of Object.entries(vals || {})) {
      if (FEATURE_KEYS.includes(k)) out.features[p][k] = num(v, `${p}.${k}`, 1);
      else if (EXTRA_LIMIT_KEYS.includes(k)) out.features[p][k] = num(v, `${p}.${k}`, 1e7);
      else bad(`Unknown feature ${k}`);
    }
  }
  if (patch.platform) for (const [k, v] of Object.entries(patch.platform)) {
    if (!PLATFORM_KEYS[k]) bad(`Unknown platform setting ${k}`);
    out.platform[k] = num(v, k, PLATFORM_KEYS[k][1]);
  }
  if (patch.promoPricing) for (const [k, v] of Object.entries(patch.promoPricing)) {
    if (!PROMO_KEYS[k]) bad(`Unknown promotion price ${k}`);
    out.promoPricing[k] = num(v, k, PROMO_KEYS[k][1]);
  }
  if (patch.promoPricing && PROMO_PLACEMENTS.every((k) => out.promoPricing[k] === 0)) bad('At least one placement needs a price');
  for (const p of PAID) for (const k of PRICE_KEYS) if (out.plans[p][k] < 100) bad(`${p} ${k} must be at least 100 kobo`);
  return out;
}

/** Only the leaves of `next` that differ from `base`. */
function diff(base, next) {
  const out = {};
  for (const [k, v] of Object.entries(next)) {
    if (v && typeof v === 'object') { const d = diff(base[k] || {}, v); if (Object.keys(d).length) out[k] = d; }
    else if (base[k] !== v) out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------- DB-backed settings (cached)
let cache = null; let cacheAt = 0;
const TTL = 30000;
function db() { return require('../core/db'); }
/** Saved settings written before the 4/3-character change keep their prices under the old names. */
function remapPremium(obj) {
  if (!obj || typeof obj !== 'object' || !obj.premium) return obj;
  const { premium, ...rest } = obj;
  return { ...rest, pro: { ...(rest.pro || {}), ...premium } };
}
function upgradeSaved(saved) {
  if (!saved || typeof saved !== 'object') return saved;
  const { slugAddonsV, promoPricingV, ...rest } = saved;
  if (rest.plans) rest.plans = remapPremium(rest.plans);
  if (rest.features) rest.features = remapPremium(rest.features);
  if (promoPricingV) rest.promoPricingV = promoPricingV;
  if (slugAddonsV !== SLUG_PRICES_V && rest.slugAddons) rest.slugAddons = legacySlugPrices(rest.slugAddons);
  // A flat promotion day price saved before per-placement pricing keeps the same all-placement total.
  if (rest.platform && rest.platform.promoDayKobo != null && !rest.promoPricing && !rest.promoPricingV) {
    const n = nonNegInt(rest.platform.promoDayKobo); if (n) rest.promoPricing = scaledRates(n);
  }
  return rest;
}
async function getSettings({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cacheAt < TTL) return cache;
  let saved = null;
  try { const r = await db().one("SELECT value FROM app_settings WHERE key='plans'"); saved = r ? JSON.parse(r.value) : null; } catch (_) { saved = null; }
  saved = upgradeSaved(saved);
  let merged;
  try { merged = mergeSettings(envDefaults(), saved); } catch (_) { merged = envDefaults(); }
  cache = merged; cacheAt = Date.now();
  return merged;
}
async function saveSettings(patch, actorId) {
  const current = await getSettings({ fresh: true });
  const next = mergeSettings(current, patch);
  // Store only what differs from env defaults, so env changes still flow through for untouched values.
  await db().q(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ('plans', $1, $2, NOW())
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=NOW()`, [JSON.stringify({ ...diff(envDefaults(), next), slugAddonsV: SLUG_PRICES_V, promoPricingV: 1 }), actorId || null]);
  cache = next; cacheAt = Date.now();
  return next;
}
async function resetSettings(actorId) {
  await db().q("DELETE FROM app_settings WHERE key='plans'");
  cache = null;
  void actorId;
  return getSettings({ fresh: true });
}
function clearCache() { cache = null; }

// ---------------------------------------------------------------- pure helpers
const ms = (d) => (d == null ? null : new Date(d).getTime());

/** Which plan a subscription row grants at `now`. Grace keeps the paid plan; cancelled keeps it to period end. */
function effectivePlan(sub, now = Date.now()) {
  if (!sub || !PAID.includes(canonicalPlan(sub.plan))) return 'free';
  const t = typeof now === 'number' ? now : ms(now);
  const end = ms(sub.current_period_end);
  if (sub.status === 'comp') return end == null || t < end ? canonicalPlan(sub.plan) : 'free';
  if (!['active', 'past_due', 'cancelled'].includes(sub.status)) return 'free';
  if (end != null && t < end) return canonicalPlan(sub.plan);
  const grace = ms(sub.grace_until);
  if (sub.status !== 'cancelled' && !sub.cancel_at_period_end && grace != null && t < grace) return canonicalPlan(sub.plan);
  return 'free';
}
function parseOverrides(v) {
  if (!v) return {};
  let o = v;
  if (typeof v === 'string') { try { o = JSON.parse(v); } catch (_) { return {}; } }
  const out = {};
  for (const k of LIMIT_KEYS) { const n = nonNegInt(o && o[k]); if (n != null) out[k] = n; }
  return out;
}
/** Plan limits for a plan id with optional per-account overrides. */
function limitsFor(settings, plan, overrides) {
  const id = canonicalPlan(plan);
  const base = settings.plans[id] || settings.plans.free;
  const l = { ...base, ...parseOverrides(overrides) };
  return {
    venues: l.venues, audience: Math.min(l.audience, config.MAX_AUDIENCE), meeting: Math.min(l.meeting, config.MAX_PARTICIPANTS),
    speakerSeats: Math.min(50, Math.max(1, l.speakerSeats)), uploadBytes: l.uploadMB * 1024 * 1024, uploadMB: l.uploadMB,
    includedCredits: l.includedCredits || 0,
    projects: l.projects || 0,
  };
}
/** Venue link rights: paid plans get clean links; shorter links need the venue's slug add-on and a paid plan. */
function slugRights(plan, slugTier = 'none') {
  const paid = PAID.includes(canonicalPlan(plan));
  return { clean: paid, tier: paid && SLUG_TIERS.includes(slugTier) ? slugTier : 'none' };
}
/** Feature switches and extra limits for a plan: { branding: true, ..., orgMembers, replayMB }. */
function featuresFor(settings, plan) {
  const f = (settings.features || DEFAULTS.features)[canonicalPlan(plan)];
  const out = {};
  for (const k of FEATURE_KEYS) out[k] = !!f[k];
  for (const k of EXTRA_LIMIT_KEYS) out[k] = f[k] || 0;
  return out;
}
const platform = (settings) => ({ ...DEFAULTS.platform, ...(settings.platform || {}) });
const promoPricing = (settings) => ({ ...DEFAULTS.promoPricing, ...(settings.promoPricing || {}) });
/** Discount tiers sorted by days, only the switched-on ones. */
function promoTiers(pp) {
  return [1, 2, 3].map((n) => ({ minDays: pp[`tier${n}Days`], percent: pp[`tier${n}Pct`] })).filter((t) => t.minDays > 0 && t.percent > 0).sort((a, b) => a.minDays - b.minDays);
}
/**
 * Pure: the server-side promotion price. sum(rate of each chosen placement) x days, less the best tier the
 * days reach. No placements = all priced placements. Throws 400 on bad days or unknown/unpriced placements.
 */
function promoQuote(settings, { days, placements } = {}) {
  const bad = (m) => { const e = new Error(m); e.status = 400; e.expose = true; throw e; };
  const pf = platform(settings); const pp = promoPricing(settings);
  const d = Number(days);
  if (!Number.isInteger(d) || d < 1 || d > pf.promoMaxDays) bad(`Choose 1 to ${pf.promoMaxDays} days`);
  let list = Array.isArray(placements) ? placements : typeof placements === 'string' && placements ? placements.split(',') : [];
  list = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  for (const x of list) if (!PROMO_PLACEMENTS.includes(x)) bad(`Unknown placement ${x}`);
  if (!list.length) list = PROMO_PLACEMENTS.filter((k) => pp[k] > 0);
  for (const x of list) if (!(pp[x] > 0)) bad(`${x} is not available right now`);
  list = PROMO_PLACEMENTS.filter((k) => list.includes(k));
  const lines = list.map((k) => ({ id: k, dayKobo: pp[k], kobo: pp[k] * d }));
  const perDayKobo = lines.reduce((a, l) => a + l.dayKobo, 0);
  const grossKobo = perDayKobo * d;
  const tiers = promoTiers(pp);
  const tier = tiers.filter((t) => d >= t.minDays).pop() || null;
  const discountPercent = tier ? tier.percent : 0;
  const discountKobo = Math.round((grossKobo * discountPercent) / 100);
  const next = tiers.find((t) => d < t.minDays) || null;
  return { days: d, placements: lines, perDayKobo, grossKobo, discountPercent, discountKobo, subtotalKobo: grossKobo - discountKobo, priceKobo: grossKobo - discountKobo,
    dayKobo: perDayKobo, tiers, nextTier: next, maxDays: pf.promoMaxDays, approval: !!pf.promoApproval };
}
/** Platform fee on a gross amount in kobo: rounded half up to whole kobo; net = gross - fee. */
function feeSplit(grossKobo, feeBps) {
  const g = Number(grossKobo); const b = Number(feeBps);
  if (!Number.isSafeInteger(g) || g < 0 || !Number.isSafeInteger(b) || b < 0 || b > 10000) throw Object.assign(new Error('Invalid amount'), { status: 400 });
  const fee = Math.floor((g * b + 5000) / 10000);
  return { gross: g, fee, net: g - fee };
}
function aiWeight(settings, kind) { const w = settings.aiWeights[kind]; return w == null ? 1 : w; }
function priceFor(settings, plan, interval) {
  const id = canonicalPlan(plan);
  if (!PAID.includes(id) || !INTERVALS.includes(interval)) return null;
  return settings.plans[id][interval === 'year' ? 'priceYearKobo' : 'priceMonthKobo'];
}
const planRank = (p) => PLAN_IDS.indexOf(canonicalPlan(p));
function addInterval(from, interval) {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + (interval === 'year' ? 12 : 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

// ---------------------------------------------------------------- per-user resolution
async function subscriptionOf(userId) {
  if (!userId) return null;
  return db().one('SELECT * FROM subscriptions WHERE user_id=$1', [userId]).catch(() => null);
}
/** Entitlements for a user (or free for anonymous): { plan, limits, subscription }. */
async function entitlements(userId, { settings } = {}) {
  const s = settings || await getSettings();
  if (!userId) return { plan: 'free', limits: limitsFor(s, 'free'), subscription: null };
  const [sub, u] = await Promise.all([subscriptionOf(userId), db().one('SELECT plan_overrides FROM users WHERE id=$1', [userId]).catch(() => null)]);
  const plan = effectivePlan(sub);
  const limits = limitsFor(s, plan, u && u.plan_overrides);
  // Organisation members inherit their organisation's plan features and room sizes (venues, AI and
  // storage stay personal, so a team cannot multiply them).
  const orgPlan = await orgPlanFor(userId);
  let featurePlan = plan;
  if (orgPlan && planRank(orgPlan) > planRank(plan)) {
    featurePlan = orgPlan;
    const ol = limitsFor(s, orgPlan);
    for (const k of ['audience', 'meeting', 'speakerSeats']) limits[k] = Math.max(limits[k], ol[k]);
  }
  return { plan, orgPlan: orgPlan || null, limits, features: featuresFor(s, featurePlan), subscription: sub, overrides: parseOverrides(u && u.plan_overrides) };
}
/** Best plan among the organisations this user belongs to (by the org owner's subscription). */
async function orgPlanFor(userId) {
  let rows = [];
  try { rows = (await db().q('SELECT DISTINCT o.owner_user_id FROM org_members m JOIN organisations o ON o.id=m.org_id WHERE m.user_id=$1 AND o.owner_user_id<>$1', [userId])).rows; } catch (_) { return null; }
  let best = null;
  for (const r of rows.slice(0, 10)) {
    const p = effectivePlan(await subscriptionOf(r.owner_user_id));
    if (p !== 'free' && (!best || planRank(p) > planRank(best))) best = p;
  }
  return best;
}
/** Throw 403 with an upgrade hint unless the user's plan includes `feature`. Returns entitlements. */
async function requireFeature(userId, feature, label) {
  const ent = await entitlements(userId);
  if (!ent.features[feature]) {
    throw Object.assign(new Error(`${label || 'This feature'} is not included in your plan. Upgrade to use it.`), { status: 403, upgrade: true, expose: true });
  }
  return ent;
}

// ---------------------------------------------------------------- AI credits (wallet)
/**
 * Spend wallet credits for an AI action. A light per-user hourly cap is the only
 * remaining allowance (abuse guard). Guests must sign in. Returns
 * { ok, cost, topUp, needSignIn, refund() }. cost is credits, not daily points.
 */
async function takeAi({ kind, ownerId, guestIp, seconds = 0, chars = 0 }) {
  const rates = require('../features/wallet/rates');
  const db = require('../core/db');
  const usage = require('./usage');
  const s = await getSettings();
  const cost = rates.aiCredits(kind, { seconds, chars });
  if (!ownerId) return { ok: false, cost, needSignIn: true, topUp: false, refund: async () => {} };
  if (!cost) return { ok: true, cost: 0, refund: async () => {} };
  const hourly = rates.aiRatePerUserHourly();
  const rate = await usage.take(`u:${ownerId}`, 'ai-hour', 1, hourly);
  if (!rate.ok) return { ok: false, cost, limited: true, refund: async () => {} };
  if (guestIp && s.aiGuestPerIpDaily > 0) {
    const g = await usage.take(`ip:${guestIp}`, 'ai-guest', 1, s.aiGuestPerIpDaily);
    if (!g.ok) {
      await usage.refund(`u:${ownerId}`, 'ai-hour', 1).catch(() => {});
      return { ok: false, cost, limited: true, guestCap: true, refund: async () => {} };
    }
  }
  const units = Math.round(cost * rates.UNITS_PER_CREDIT);
  try {
    await db.tx(async (c) => {
      await require('../features/wallet/spend').debitLocked(c, ownerId, units, { kind: 'ai' });
    });
  } catch (e) {
    await usage.refund(`u:${ownerId}`, 'ai-hour', 1).catch(() => {});
    if (e && e.status === 402) return { ok: false, cost, topUp: true, balanceCredits: e.balanceCredits, refund: async () => {} };
    throw e;
  }
  return {
    ok: true, cost,
    refund: async () => {
      try {
        await db.tx(async (c) => {
          await require('../features/wallet/spend').refundLocked(c, ownerId, units, { kind: 'ai' });
        });
      } catch (err) { console.warn('[ai] refund', err.message); }
      await usage.refund(`u:${ownerId}`, 'ai-hour', 1).catch(() => {});
    },
  };
}
async function aiUsed(userId) { return require('./usage').used(`u:${userId}`, 'ai-hour'); }
function aiTopUpError() {
  return Object.assign(new Error('Add credits to continue.'), { status: 402, topUp: true, expose: true });
}
function throwIfAiDenied(t) {
  if (t && t.ok) return t;
  if (t && t.needSignIn) throw Object.assign(new Error('Sign in to continue.'), { status: 401, expose: true });
  if (t && t.topUp) throw aiTopUpError();
  throw Object.assign(new Error('Please wait a moment and try again.'), { status: 429, expose: true });
}

module.exports = {
  PLAN_IDS, PAID, PLAN_ALIASES, INTERVALS, SLUG_TIERS, SLUG_FOR_SALE, SLUG_RANK, legacySlugPrices, LIMIT_KEYS, PRICE_KEYS, AI_KINDS, DEFAULTS, FEATURE_KEYS, EXTRA_LIMIT_KEYS, PLATFORM_KEYS,
  PROMO_PLACEMENTS, PROMO_KEYS, promoPricing, promoTiers, promoQuote, scaledRates,
  featuresFor, platform, feeSplit, requireFeature, orgPlanFor, canonicalPlan,
  envDefaults, mergeSettings, diff, getSettings, saveSettings, resetSettings, clearCache,
  effectivePlan, parseOverrides, limitsFor, slugRights, aiWeight, priceFor, planRank, addInterval,
  subscriptionOf, entitlements, takeAi, aiUsed, aiTopUpError, throwIfAiDenied,
};
