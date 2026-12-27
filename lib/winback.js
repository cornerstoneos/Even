// "Your free estimates are back" win-back email (founder spec 2026-10-31).
// Who: signed-up accounts with an email, not Pro, not internal/test, not
// unsubscribed, with no estimate run in 14 days, whether or not they used all their
// free ones (founder 2026-12-27: calls on day 0, 2 and 7 come first, so nobody who
// just hit the limit gets free estimates back before we've talked to them).
// What: email them in their language with a button to CLAIM 3 free estimates
// (founder 2026-12-27). Nothing is added until they tap it; the tap also tells us
// who to call.  Limits: at most once per 30 days, at most 3 times ever.
// OFF unless Railway has WINBACK_EMAIL_ENABLED=1, RESEND_API_KEY, WELCOME_FROM_EMAIL.
// The daily run is protected by WINBACK_SECRET. No address is written in this public repo.
const crypto = require('crypto');

const DAY = 86400000;
const RULES = { topUpTo: 3, idleDays: 14, everyDays: 30, maxTimes: 3 };
const enabled = () => process.env.WINBACK_EMAIL_ENABLED === '1' && !!process.env.RESEND_API_KEY && !!process.env.WELCOME_FROM_EMAIL;
const unsubSecret = () => process.env.UNSUB_SECRET || process.env.USAGE_HASH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || 'even-dev';

function unsubToken(userId) { return crypto.createHmac('sha256', unsubSecret()).update('unsub:' + userId).digest('hex').slice(0, 32); }
function unsubOk(userId, token) {
  const a = Buffer.from(unsubToken(userId)), b = Buffer.from(String(token || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Internal and test accounts never get it: the founder's address, anything listed
// in WINBACK_EXCLUDE (comma separated, Railway only), the users.is_internal flag,
// and test addresses (@example.com / @test.*).
function isInternal(u) {
  const email = String(u.email || '').toLowerCase();
  const list = [process.env.FOUNDER_EMAIL, process.env.REPLY_TO_EMAIL, ...String(process.env.WINBACK_EXCLUDE || '').split(',')]
    .map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
  return !!u.is_internal || list.includes(email) || /@example\.(com|org|net)$/.test(email) || /@test\./.test(email);
}

// lastRun: the account's newest estimate_run time (ISO) or null.
function whyEligible(u, { now, freeLimit, lastRun }) {
  if (!u.email) return { ok: false, why: 'no_email' };
  if (u.is_pro) return { ok: false, why: 'pro' };
  if (u.email_unsub) return { ok: false, why: 'unsubscribed' };
  if (isInternal(u)) return { ok: false, why: 'internal' };
  if ((u.winback_count || 0) >= RULES.maxTimes) return { ok: false, why: 'max_times' };
  if (u.winback_last_at && now - Date.parse(u.winback_last_at) < RULES.everyDays * DAY) return { ok: false, why: 'sent_recently' };
  const limit = freeLimit + (u.bonus_estimates || 0), used = u.estimate_count || 0;
  const since = lastRun ? Date.parse(lastRun) : Date.parse(u.created_at || 0);
  const quiet = now - since >= RULES.idleDays * DAY;
  if (used >= limit) return quiet ? { ok: true, why: 'used_all' } : { ok: false, why: 'at_limit_call_first' };
  return quiet ? { ok: true, why: 'idle_14_days' } : { ok: false, why: 'active' };
}

// The bonus that leaves 3 free estimates available (never lowers it).
function topUpBonus(u, freeLimit) {
  const used = u.estimate_count || 0, bonus = u.bonus_estimates || 0;
  return Math.max(bonus, used + RULES.topUpTo - freeLimit);
}

// The claim code: account, the exact bonus it is worth, signed. Using it twice gives
// the same bonus, so it can never stack.
function claimSig(userId, bonus) { return crypto.createHmac('sha256', unsubSecret()).update(`claim:${userId}:${bonus}`).digest('hex').slice(0, 32); }
function claimCode(userId, bonus) { return `${userId}.${bonus}.${claimSig(userId, bonus)}`; }
function readClaim(code) {
  const m = /^([0-9a-f-]{36})\.(\d{1,4})\.([0-9a-f]{32})$/.exec(String(code || '')); if (!m) return null;
  return crypto.timingSafeEqual(Buffer.from(claimSig(m[1], +m[2])), Buffer.from(m[3])) ? { userId: m[1], bonus: +m[2] } : null;
}

function email(lang, { appUrl, unsubUrl }) {
  if (lang === 'es') return {
    subject: 'Tienes 3 estimados gratis más',
    text: ['Hola,', '', 'Even te arma el estimado completo de un trabajo real: materiales, mano de obra y los permisos de tu ciudad, con tus números.', '',
      'Claridad antes de cotizar.', '', 'Tienes 3 estimados gratis más. Actívalos cuando tengas un trabajo.', '', `Activa mis 3 gratis: ${appUrl}`, '', 'Lenny, Even', '',
      `¿No quieres más correos de Even? Cancela aquí: ${unsubUrl}`].join('\n'),
    html: `<p>Hola,</p><p>Even te arma el estimado completo de un trabajo real: materiales, mano de obra y los permisos de tu ciudad, con tus números.</p><p><b>Claridad antes de cotizar.</b></p><p>Tienes 3 estimados gratis más. Actívalos cuando tengas un trabajo.</p><p><a href="${appUrl}" style="display:inline-block;background:#FFB300;color:#000;padding:12px 20px;border-radius:8px;font-weight:700;text-decoration:none">Activa mis 3 gratis</a></p><p>Lenny, Even</p><p style="font-size:12px;color:#888">¿No quieres más correos de Even? <a href="${unsubUrl}">Cancela aquí</a>.</p>`
  };
  return {
    subject: 'You have 3 more free estimates',
    text: ['Hey,', '', 'Even builds the full estimate for a real job: materials, labor and your city\'s permit fees, with your numbers.', '',
      'Clarity before you bid.', '', 'You have 3 more free estimates. Claim them when you have a job.', '', `Claim my 3 free: ${appUrl}`, '', 'Lenny, Even', '',
      `Don't want emails from Even? Unsubscribe: ${unsubUrl}`].join('\n'),
    html: `<p>Hey,</p><p>Even builds the full estimate for a real job: materials, labor and your city's permit fees, with your numbers.</p><p><b>Clarity before you bid.</b></p><p>You have 3 more free estimates. Claim them when you have a job.</p><p><a href="${appUrl}" style="display:inline-block;background:#FFB300;color:#000;padding:12px 20px;border-radius:8px;font-weight:700;text-decoration:none">Claim my 3 free</a></p><p>Lenny, Even</p><p style="font-size:12px;color:#888">Don't want emails from Even? <a href="${unsubUrl}">Unsubscribe</a>.</p>`
  };
}

module.exports = { RULES, enabled, unsubToken, unsubOk, isInternal, whyEligible, topUpBonus, claimCode, readClaim, email };
