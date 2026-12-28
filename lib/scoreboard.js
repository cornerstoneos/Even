// The week-by-week numbers from the app side (founder 2026-12-28): first job run,
// hit the free limit, paid monthly, paid annual. Pure, no I/O.
const { ymd } = require('./accounts');
function addDays(s, n) { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function monday(s) { const w = new Date(s + 'T12:00:00Z').getUTCDay(); return addDays(s, w === 0 ? -6 : 1 - w); }
// events: [{event, user_id, device_hash, plan, created_at}] oldest first. internal: Set of our own account ids.
// counts: {user_id: estimate_count}. Someone who ran jobs before signing up already counted
// as a device, so their account does not count as a second first job.
function weeks(events, { now, internal, counts, n = 4 }) {
  const w0 = monday(ymd(now)), out = Array.from({ length: n }, (_, i) => ({ start: addDays(w0, -7 * i), first: 0, limit: 0, monthly: 0, annual: 0 }));
  const at = t => { const m = monday(ymd(t)); return out.find(w => w.start === m); };
  const first = new Map(), runs = {};
  for (const e of events) {
    if (isNaN(Date.parse(e.created_at)) || (e.user_id && internal.has(e.user_id))) continue;
    if (e.event === 'estimate_run') { const k = e.user_id || (e.device_hash && 'd:' + e.device_hash); if (!k) continue; if (!first.has(k)) first.set(k, e.created_at); runs[k] = (runs[k] || 0) + 1; }
    else { const w = at(e.created_at); if (!w) continue; if (e.event === 'limit_hit') w.limit++; else if (e.event === 'pro_started') w[e.plan === 'annual' ? 'annual' : 'monthly']++; }
  }
  for (const [k, t] of first) { if (!k.startsWith('d:') && (counts[k] || 0) > runs[k]) continue; const w = at(t); if (w) w.first++; }
  return out;
}
// Stripe tells us what was paid, not which button: $300 and $490 are a year, $30 and $49 a month.
function planFrom(session) { const c = +((session || {}).amount_subtotal ?? (session || {}).amount_total); return c > 0 ? (c >= 20000 ? 'annual' : 'monthly') : null; }
module.exports = { weeks, planFrom, monday, addDays };
