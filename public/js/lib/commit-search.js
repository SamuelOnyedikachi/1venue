/** Filter and highlight helpers for the project history compare pickers. */

export const EMPTY_LIMIT = 5;
export const RESULT_LIMIT = 20;

export function dateSearchText(iso, now = Date.now()) {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(+t)) return '';
  const s = Math.max(0, (now - t.getTime()) / 1000);
  const rel = s < 45 ? 'just now'
    : s < 3600 ? `${Math.round(s / 60)}m`
      : s < 86400 ? `${Math.round(s / 3600)}h`
        : s < 604800 ? `${Math.round(s / 86400)}d`
          : '';
  const locale = t.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return [t.toISOString(), locale, rel, t.toDateString(), t.toLocaleDateString()].filter(Boolean).join(' ');
}

export function commitSearchHaystack(commit, now = Date.now()) {
  const author = commit?.author || {};
  return [
    commit?.message,
    commit?.description,
    author.name,
    author.username,
    commit?.shortHash,
    commit?.hash,
    dateSearchText(commit?.createdAt, now),
  ].filter(Boolean).join('\n').toLowerCase();
}

export function filterCommits(commits, query, { emptyLimit = EMPTY_LIMIT, resultLimit = RESULT_LIMIT, now = Date.now() } = {}) {
  const list = Array.isArray(commits) ? commits : [];
  const q = String(query || '').trim();
  if (!q) {
    return {
      items: list.slice(0, emptyLimit),
      query: '',
      total: list.length,
      truncated: list.length > emptyLimit,
    };
  }
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matched = list.filter((c) => {
    const hay = commitSearchHaystack(c, now);
    return terms.every((t) => hay.includes(t));
  });
  return {
    items: matched.slice(0, resultLimit),
    query: q,
    total: matched.length,
    truncated: matched.length > resultLimit,
  };
}

export function highlightParts(text, query) {
  const src = String(text ?? '');
  const terms = String(query || '').trim().split(/\s+/).filter(Boolean);
  if (!src || !terms.length) return [{ text: src, match: false }];
  const lower = src.toLowerCase();
  const ranges = [];
  for (const term of terms) {
    const needle = term.toLowerCase();
    if (!needle) continue;
    let from = 0;
    while (from < lower.length) {
      const i = lower.indexOf(needle, from);
      if (i < 0) break;
      ranges.push([i, i + needle.length]);
      from = i + needle.length;
    }
  }
  if (!ranges.length) return [{ text: src, match: false }];
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const parts = [];
  let cur = 0;
  for (const [a, b] of merged) {
    if (a > cur) parts.push({ text: src.slice(cur, a), match: false });
    parts.push({ text: src.slice(a, b), match: true });
    cur = b;
  }
  if (cur < src.length) parts.push({ text: src.slice(cur), match: false });
  return parts;
}

export function formatCommitLabel(commit) {
  if (!commit) return '';
  if (commit.special) return commit.label || commit.message || '';
  const msg = String(commit.message || 'Commit').replace(/\s+/g, ' ').trim();
  const hash = commit.shortHash || String(commit.hash || '').slice(0, 7);
  return hash ? `${msg} (${hash})` : msg;
}

export function matchesSpecial(option, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const hay = [option?.id, option?.value, option?.label, option?.hint, ...(option?.keywords || [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every((t) => hay.includes(t));
}
