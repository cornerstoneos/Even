// The week-by-week numbers from the app side (founder 2026-12-28): first job run,
// hit the free limit, paid monthly, paid annual. Pure, no I/O.
const { ymd } = require('./accounts');
function addDays(s, n) { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function monday(s) { const w = new Date(s + 'T12:00:00Z').getUTCDay(); return addDays(s, w === 0 ? -6 : 1 - w); }
// events: [{event, user_id, device_hash, plan, created_at}] oldest first. internal: Set of our own account ids.
// counts: {user_id: estimate_count}. Someone who ran jobs before signing up already counted
// as a device, so their account does not count as a second first job.
// proposals: [{user_id, job_id, token, created_at, viewed_at, approved_at}], requests: [{user_id, created_at}].
// 'Sent' is a proposal link made for a job, or a day he shared his quote link.
function weeks(events, { now, internal, counts, n = 4, proposals = [], requests = [] }) {
  const w0 = monday(ymd(now)), out = Array.from({ length: n }, (_, i) => ({ start: addDays(w0, -7 * i), opened: 0, started: 0, failed: 0, first: 0, limit: 0, monthly: 0, annual: 0, sent: 0, seen: 0, yes: 0, from: {} }));
  const at = t => { const m = monday(ymd(t)); return out.find(w => w.start === m); };
  const first = new Map(), runs = {}, src = {}, once = new Set(), paid = [];
  const add = (t, k, key) => { if (!t || isNaN(Date.parse(t))) return; const w = at(t); if (!w) return; if (key) { const u = w.start + k + key; if (once.has(u)) return; once.add(u); } w[k]++; };
  const from = (w, k, what) => { const s = src[k] || 'unknown'; (w.from[s] = w.from[s] || { first: 0, paid: 0 })[what]++; };
  for (const e of events) {
    if (isNaN(Date.parse(e.created_at)) || (e.user_id && internal.has(e.user_id))) continue;
    const k = e.user_id || (e.device_hash && 'd:' + e.device_hash);
    if (k && e.source && !src[k]) src[k] = e.source;
    if (e.event === 'visit') { if (k) add(e.created_at, 'opened', k); }
    else if (e.event === 'job_start') { if (k) add(e.created_at, 'started', k); }
    else if (e.event === 'job_failed') add(e.created_at, 'failed');
    else if (e.event === 'link_shared') add(e.created_at, 'sent', k + ymd(e.created_at));
    else if (e.event === 'page_open') add(e.created_at, 'seen', k + e.device_hash + ymd(e.created_at));
    else if (e.event === 'estimate_run') { if (!k) continue; if (!first.has(k)) first.set(k, e.created_at); runs[k] = (runs[k] || 0) + 1; }
    else { const w = at(e.created_at); if (!w) continue; if (e.event === 'limit_hit') w.limit++; else if (e.event === 'pro_started') { w[e.plan === 'annual' ? 'annual' : 'monthly']++; paid.push([w, k]); } }
  }
  for (const [k, t] of first) { if (!k.startsWith('d:') && (counts[k] || 0) > runs[k]) continue; const w = at(t); if (w) { w.first++; from(w, k, 'first'); } }
  for (const [w, k] of paid) from(w, k, 'paid');
  for (const p of proposals) if (!internal.has(p.user_id)) { const j = 'p' + (p.job_id || p.token); add(p.created_at, 'sent', j); add(p.viewed_at, 'seen', j); add(p.approved_at, 'yes', j); }
  for (const q of requests) if (!internal.has(q.user_id)) add(q.created_at, 'yes');
  return out;
}
// Stripe tells us what was paid, not which button: $300 and $490 are a year, $30 and $49 a month.
function planFrom(session) { const c = +((session || {}).amount_subtotal ?? (session || {}).amount_total); return c > 0 ? (c >= 20000 ? 'annual' : 'monthly') : null; }
module.exports = { weeks, planFrom, monday, addDays };
