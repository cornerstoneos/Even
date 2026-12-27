// Who ran jobs in Even and who to call next (founder 2026-12-27). Pure rules, no I/O.
// Calls go out on day 0, 2 and 7 after the last free job; the "claim 3 free" email
// (lib/winback.js) goes out on day 14.
const DAY = 86400000, CALL_DAYS = [0, 2, 7], CLAIM_DAY = 14;
const ymd = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const last10 = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? d.slice(1) : d.length === 10 ? d : null; };
const showPhone = p => { const d = last10(p); return d ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : null; };

// lastRun: ISO time of the newest job. callDates: YYYY-MM-DD of calls logged on the matched lead.
function callPlan({ lastRun, callDates, now }) {
  const start = Date.parse(lastRun), done = (callDates || []).filter(d => d >= ymd(start)).length;
  if (done >= CALL_DAYS.length) return { done, due: false, next: null, claim: ymd(start + CLAIM_DAY * DAY) };
  const next = ymd(start + CALL_DAYS[done] * DAY);
  return { done, due: next <= ymd(now), next, claim: ymd(start + CLAIM_DAY * DAY) };
}
// What the contractor's own app reported pricing (kept in their settings, so read it with care).
function priced(prefs) {
  const p = (prefs || {}).priced || {}, n = Math.floor(+p.n), total = +p.total;
  return n > 0 && n <= 500 && total > 0 && total < 1e9 ? { n, total: Math.round(total) } : null;
}
module.exports = { CALL_DAYS, CLAIM_DAY, ymd, last10, showPhone, callPlan, priced };
