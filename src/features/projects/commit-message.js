'use strict';
/**
 * Suggest a commit message and description for one person's own uncommitted changes (their v113 working
 * copy diff). Uses the app's AI providers (src/venue/ai.js, same keys as excerpts and summaries); when
 * AI is off, mocked, out of allowance, or returns something unusable, falls back to a summary of the diff.
 */
const clipLine = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t;
};

function changedLines(diff) {
  const lines = (diff && diff.lines) || [];
  const adds = lines.filter((l) => l.type === 'add').map((l) => String(l.text || '').trim()).filter(Boolean);
  const dels = lines.filter((l) => l.type === 'del').map((l) => String(l.text || '').trim()).filter(Boolean);
  return { adds, dels };
}

function heuristic({ file, diff }) {
  const { adds, dels } = changedLines(diff);
  const name = (file && file.title) || 'the file';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  let message;
  if (adds.length && !dels.length) message = adds.length === 1 ? `Add “${clipLine(adds[0], 48)}”` : `Add ${plural(adds.length, 'line')} to ${name}`;
  else if (dels.length && !adds.length) message = dels.length === 1 ? `Remove “${clipLine(dels[0], 45)}”` : `Remove ${plural(dels.length, 'line')} from ${name}`;
  else if (adds.length === 1 && dels.length === 1) message = `Reword “${clipLine(adds[0], 46)}”`;
  else message = `Update ${name}: ${plural(adds.length, 'addition')}, ${plural(dels.length, 'removal')}`;
  message = clipLine(message, 72);
  const bullets = [
    ...adds.slice(0, 4).map((t) => `- Added: ${clipLine(t, 90)}`),
    ...dels.slice(0, 3).map((t) => `- Removed: ${clipLine(t, 90)}`),
  ];
  const more = Math.max(0, adds.length - 4) + Math.max(0, dels.length - 3);
  if (more) bullets.push(`- And ${plural(more, 'more line')}`);
  return { message, description: bullets.join('\n'), source: 'heuristic' };
}

function parseAi(text) {
  const raw = String(text || '');
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const message = clipLine(j.message || j.title || '', 72).replace(/\.$/, '');
    const description = String(j.description || j.body || '').trim().slice(0, 1200);
    if (!message) return null;
    return { message, description };
  } catch (_) { return null; }
}

function diffText(diff, max = 6000) {
  const { adds, dels } = changedLines(diff);
  const out = [...adds.map((t) => `+ ${t}`), ...dels.map((t) => `- ${t}`)].join('\n');
  return out.length > max ? out.slice(0, max) + '\n…' : out;
}

async function suggest({ file, diff, userId }) {
  const fallback = () => heuristic({ file, diff });
  let ai;
  try { ai = require('../../venue/ai'); } catch (_) { return fallback(); }
  const st = typeof ai.status === 'function' ? ai.status() : { mock: true };
  if (!st || st.mock || !st.enabled) return fallback();
  let take = null;
  try {
    take = await require('../../lib/plans').takeAi({ kind: 'summary', ownerId: userId });
    if (!take || !take.ok) return fallback();
  } catch (_) { return fallback(); }
  try {
    const r = await ai.chat('commit_message', [
      { role: 'system', content: 'You write git-style commit messages for edits to a shared document. Reply with JSON only: {"message": "...", "description": "..."}. message: imperative mood, at most 72 characters, no trailing period. description: 1 to 4 short lines, each starting with "- ". Describe only the changes shown; do not invent anything.' },
      { role: 'user', content: `File: "${(file && file.title) || 'Untitled'}" (${(file && file.kind) || 'doc'})\nLines this person added (+) and removed (-) since the last commit:\n${diffText(diff)}` },
    ], { maxTokens: 300, temperature: 0.2 });
    const parsed = !r || r.mock ? null : parseAi(r.text);
    if (!parsed) { try { await take.refund(); } catch (_) {} return fallback(); }
    return { ...parsed, source: 'ai', provider: r.provider };
  } catch (_) {
    try { await take.refund(); } catch (__) {}
    return fallback();
  }
}

module.exports = { suggest, heuristic, parseAi, diffText };
