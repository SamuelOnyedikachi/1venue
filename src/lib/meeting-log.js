'use strict';
/**
 * One greppable log format for everything that ends a meeting or disconnects someone from one.
 *   [meeting-end] ...         the whole room is ending (or its billing/media was closed)
 *   [meeting-disconnect] ...  one person was cut off (or refused) on the server side
 * Always console.warn so it shows in Coolify's runtime log even with log levels turned down.
 */
function fmt(fields) {
  return Object.entries(fields || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => {
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return /[\s"]/.test(s) ? `${k}=${JSON.stringify(s)}` : `${k}=${s}`;
    })
    .join(' ');
}
function logEnd(stage, fields) {
  try { console.warn(`[meeting-end] ${stage} ${fmt(fields)}`); } catch (_) { /* never let logging break an end */ }
}
function logDisconnect(stage, fields) {
  try { console.warn(`[meeting-disconnect] ${stage} ${fmt(fields)}`); } catch (_) { /* ignore */ }
}
module.exports = { logEnd, logDisconnect, fmt };
