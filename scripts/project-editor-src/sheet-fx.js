'use strict';

export const REF_COLORS = ['#4485F5', '#E52D27', '#8E44AD', '#1D9E75', '#F39C12', '#16A085', '#C0392B', '#2980B9'];

const REF_TOKEN = /\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?/i;
const REF_GLOBAL = /\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?/gi;

export function colLetters(x) {
  let n = Number(x), s = '';
  if (!Number.isFinite(n) || n < 0) return 'A';
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s;
}

export function parseA1(token) {
  const m = String(token || '').trim().match(/^\$?([A-Z]{1,3})\$?(\d{1,7})$/i);
  if (!m) return null;
  let x = 0;
  for (const ch of m[1].toUpperCase()) x = x * 26 + (ch.charCodeAt(0) - 64);
  return { x: x - 1, y: Number(m[2]) - 1 };
}

export function a1(x, y) {
  return colLetters(x) + String(Number(y) + 1);
}

export function rangeA1(x0, y0, x1, y1) {
  const ax = Math.min(x0, x1), ay = Math.min(y0, y1);
  const bx = Math.max(x0, x1), by = Math.max(y0, y1);
  const a = a1(ax, ay);
  const b = a1(bx, by);
  return a === b ? a : a + ':' + b;
}

export function parseRange(token) {
  const parts = String(token || '').split(':');
  const a = parseA1(parts[0]);
  const b = parts[1] ? parseA1(parts[1]) : a;
  if (!a || !b) return null;
  return {
    x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
    x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y),
  };
}

function skipQuoted(text) {
  const skip = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      const start = i;
      i += 1;
      while (i < text.length) {
        if (text[i] === q) { i += 1; break; }
        i += 1;
      }
      skip.push([start, i]);
    } else i += 1;
  }
  return (idx) => skip.some(([a, b]) => idx >= a && idx < b);
}

export function parseRefs(text) {
  const src = String(text || '');
  if (!src.startsWith('=')) return [];
  const inQuote = skipQuoted(src);
  const out = [];
  REF_GLOBAL.lastIndex = 0;
  let m;
  while ((m = REF_GLOBAL.exec(src))) {
    if (inQuote(m.index)) continue;
    const range = parseRange(m[0]);
    if (!range) continue;
    out.push({ text: m[0], start: m.index, end: m.index + m[0].length, color: REF_COLORS[out.length % REF_COLORS.length], ...range });
  }
  return out;
}

export function refExpected(text, caret) {
  const before = String(text || '').slice(0, Math.max(0, caret));
  return /(?:^|=|[+\-*/^&<>,(])\s*$/.test(before);
}

export function pendingAtCaret(text, caret) {
  const before = String(text || '').slice(0, Math.max(0, caret));
  const m = before.match(/(\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?)$/i);
  if (!m) return null;
  const start = before.length - m[1].length;
  return { start, end: start + m[1].length };
}

export function insertRef(text, caret, pending, ref) {
  const src = String(text || '');
  const pos = Math.max(0, Math.min(src.length, Number(caret) || 0));
  const slot = pending || pendingAtCaret(src, pos);
  if (slot) {
    const next = src.slice(0, slot.start) + ref + src.slice(slot.end);
    const end = slot.start + ref.length;
    return { text: next, caret: end, pending: { start: slot.start, end } };
  }
  if (refExpected(src, pos)) {
    const next = src.slice(0, pos) + ref + src.slice(pos);
    const end = pos + ref.length;
    return { text: next, caret: end, pending: { start: pos, end } };
  }
  return null;
}

export function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function mirrorHtml(text) {
  const src = String(text || '');
  const refs = parseRefs(src);
  if (!refs.length) return escapeHtml(src);
  let html = '';
  let i = 0;
  for (const r of refs) {
    html += escapeHtml(src.slice(i, r.start));
    html += `<span style="color:${r.color}">${escapeHtml(src.slice(r.start, r.end))}</span>`;
    i = r.end;
  }
  html += escapeHtml(src.slice(i));
  return html;
}

export { REF_TOKEN };
