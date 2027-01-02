const express = require('express');
const nodeFetch = require('node-fetch');
const cors = require('cors');
const crypto = require('crypto');
const MARKETS = require('./data/markets.json');
const MUNICIPALITIES = require('./data/municipalities.json');

// Prefer Node's built-in fetch (undici) — node-fetch v2 throws "Premature close"
// on long Anthropic responses. Fall back to node-fetch on older runtimes.
const fetch = (...args) => (globalThis.fetch ? globalThis.fetch(...args) : nodeFetch(...args));

const app = express();
// Only the app's own pages may call this server from a browser. The cache headers
// are read by the app (and are how a bad scope's key is found).
const ALLOWED_ORIGINS = [
  'https://even-os.com', 'https://www.even-os.com',
  ...String(process.env.EXTRA_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
];
const originAllowed = o => !!o && (ALLOWED_ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o));
app.use(cors({
  origin: (o, cb) => cb(null, originAllowed(o)),
  exposedHeaders: ['X-Even-Cache', 'X-Even-Cache-Key', 'X-Even-Build-Id'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Even-Cache', 'X-Even-Device', 'X-Even-Lang']
}));
const { buildRequest, FALLBACK_OK, planFileIds, MAIN: mainModel, LIGHT: lightModel, SCOPE_FIX_TEXT } = require('./lib/guard');
const guardModels = { MAIN: mainModel, LIGHT: lightModel };
const { makeUsage, LIMITS } = require('./lib/usage');
const STARTED_AT = new Date().toISOString();

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://klgofcqrncabfhskiijn.supabase.co';
// Lazily built: server.js reads env at call time so tests can set it after require.
let _usage = null;
const usage = () => _usage || (_usage = makeUsage({
  supabaseUrl: SUPABASE_URL,
  serviceKey: () => process.env.SUPABASE_SERVICE_ROLE_KEY,
  secret: () => process.env.USAGE_HASH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || 'even-dev',
  fetchImpl: (...a) => fetch(...a),
  onNewUser: (user, lang) => require('./lib/welcome').sendWelcome({ user, lang, supabaseUrl: SUPABASE_URL, serviceKey: () => process.env.SUPABASE_SERVICE_ROLE_KEY,
    fetchImpl: (...a) => fetch(...a), log: m => logError('email', m, null) })
}));

// ─── Market resolution (zip/city → nearest covered market) ───────────────────
function haversineMiles(lat1, lng1, lat2, lng2) {
  const R = 3958.8;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Beyond this, "nearest market" stops being a meaningful proxy for local pricing.
// Without a cap, a contractor in Boise silently inherits Denver's permit fees and
// material prices and the estimate is scored as fully-grounded local data — the
// same false precision the Miami fallback used to produce, just one layer down.
const MAX_MARKET_DISTANCE_MILES = 75;

// A municipality only counts as "you are here" if it's genuinely close. Past this
// we know the county but not the city, so permits fall back to county-level rows.
const MAX_MUNICIPALITY_DISTANCE_MILES = 15;

function nearestMarket(lat, lng) {
  let best = null, bestDist = Infinity;
  for (const m of MARKETS) {
    const d = haversineMiles(lat, lng, m.lat, m.lng);
    if (d < bestDist) { bestDist = d; best = m; }
  }
  if (!best || bestDist > MAX_MARKET_DISTANCE_MILES) return null;
  return { ...best, distanceMiles: Math.round(bestDist) };
}

// Narrows a resolved market down to a specific city, so permit fees can be filtered
// to the jurisdiction that will actually issue the permit instead of every city in
// the metro. Municipalities without coordinates are name-match only (see below).
function nearestMunicipality(lat, lng, market) {
  let best = null, bestDist = Infinity;
  for (const m of MUNICIPALITIES) {
    if (m.market !== market || typeof m.lat !== 'number') continue;
    const d = haversineMiles(lat, lng, m.lat, m.lng);
    if (d < bestDist) { bestDist = d; best = m; }
  }
  return best && bestDist <= MAX_MUNICIPALITY_DISTANCE_MILES ? best : null;
}

// Free, keyless zip → lat/lng lookup (no API key to manage, no dataset to bundle/maintain)
async function zipToLatLng(zip) {
  try {
    const r = await fetch(`https://api.zippopotam.us/us/${zip}`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const data = await r.json();
    const place = data?.places?.[0];
    if (!place) return null;
    return { lat: parseFloat(place.latitude), lng: parseFloat(place.longitude) };
  } catch (e) {
    console.error('zipToLatLng failed:', e.message);
    return null;
  }
}

const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Longest whole-word match wins. Word boundaries matter: plain substring matching
// resolves "Miamisburg, OH" to Miami and "Hollywood, CA" to Hollywood FL. Returns the
// length of the string that actually matched so callers can compare specificity
// across two different lists.
function bestNameMatch(lower, list, namesOf) {
  let hit = null, len = 0;
  for (const entry of list) {
    for (const raw of namesOf(entry)) {
      if (!raw) continue;
      const c = String(raw).toLowerCase();
      if (c.length <= len) continue;
      if (new RegExp(`\\b${escapeRegex(c)}\\b`).test(lower)) { hit = entry; len = c.length; }
    }
  }
  return { hit, len };
}

// Street addresses (founder 2026-11-28): the free US Census geocoder returns the
// exact incorporated place and county for an address, so a job near a city line
// gets the right permit office instead of the nearest city center. No key, no
// account; only the address the contractor typed is sent. Any failure (timeout,
// no match) falls back to the zip and name matching below.
const GEO_CACHE = new Map();
function looksLikeStreetAddress(t) {
  const rest = String(t || '').replace(/^\s*\d{1,6}[a-z]?\s+/i, '');
  return /^\s*\d{1,6}[a-z]?\s+[a-z0-9]/i.test(t || '') && /[a-z]{2,}/i.test(rest) && (/,/.test(rest) || /\b\d{5}\b/.test(rest));
}
async function geocodeAddress(text) {
  const key = String(text).toLowerCase().replace(/\s+/g, ' ').trim();
  if (GEO_CACHE.has(key)) return GEO_CACHE.get(key);
  try {
    const url = 'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=' + encodeURIComponent(text)
      + '&benchmark=Public_AR_Current&vintage=Current_Current&layers=' + encodeURIComponent('Counties,Incorporated Places') + '&format=json';
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const d = await r.json();
    const m = d && d.result && d.result.addressMatches && d.result.addressMatches[0];
    if (!m || !m.coordinates) return null;
    const g = m.geographies || {};
    const place = (g['Incorporated Places'] || [])[0], cty = (g['Counties'] || [])[0];
    const out = { lat: +m.coordinates.y, lng: +m.coordinates.x, place: place ? place.BASENAME : null,
      county: cty ? cty.BASENAME : null, state: (m.addressComponents || {}).state || null };
    if (!Number.isFinite(out.lat) || !Number.isFinite(out.lng)) return null;
    if (GEO_CACHE.size > 5000) GEO_CACHE.delete(GEO_CACHE.keys().next().value);
    GEO_CACHE.set(key, out);
    return out;
  } catch (e) { return null; }
}

// Resolves free-text location input (a street address, "City, State" or a 5-digit
// zip) to the nearest covered market, and — where we can tell — the specific
// municipality within it.
async function resolveMarket(locationText) {
  if (!locationText) return null;
  const text = locationText.trim();
  const lower = text.toLowerCase();

  if (looksLikeStreetAddress(text)) {
    const g = await geocodeAddress(text);
    if (g) {
      const market = nearestMarket(g.lat, g.lng);
      if (!market) return null;
      if (g.place) {
        const target = normalizeMuni(g.place);
        const muni = MUNICIPALITIES.find(m => m.market === market.market && (!g.state || !m.state || m.state === g.state)
          && [m.name, ...(m.aliases || [])].some(n => normalizeMuni(n) === target));
        return { ...market, municipality: muni ? muni.name : g.place, county: g.county, geocoded: true };
      }
      // No incorporated place at that address: unincorporated county land.
      return { ...market, county: g.county, unincorporatedCounty: !!g.county, geocoded: true };
    }
  }

  // A zip is the most precise signal available and is checked first — a street name
  // can contain a city name ("123 Miami St, Boise ID 83702"), so trusting free text
  // over the zip would resolve that address to Florida.
  // The LAST 5-digit number is the zip: a street number can have 5 digits too
  // ("12345 SW 8th St, Miami, FL 33184").
  const zipMatch = (text.match(/\b\d{5}\b/g) || []).slice(-1).map(z => [z, z])[0];
  if (zipMatch) {
    const coords = await zipToLatLng(zipMatch[1]);
    if (coords) {
      const market = nearestMarket(coords.lat, coords.lng);
      if (!market) return null;
      const muni = nearestMunicipality(coords.lat, coords.lng, market.market);
      return muni ? { ...market, municipality: muni.name } : market;
    }
  }

  // No usable zip — fall back to name matching, longest-match-wins across BOTH lists
  // rather than municipalities-first. Municipality names are substrings of some market
  // names ("Miami" inside "Miami-Dade"), so a naive municipality-first pass would
  // narrow someone who typed the county down to a single city's fee schedule.
  // Comparing match length lets "Miami-Dade" resolve to the market while
  // "Miami Gardens" and "North Miami Beach" still beat the shorter "Miami".
  // A state written after the city ("Edgewood, WA") rules out same-named places
  // in other states, so a Florida municipality name never captures them.
  const stateCode = (text.match(/,\s*([A-Za-z]{2})\b(?!\w)/) || [])[1];
  const muniPool = stateCode ? MUNICIPALITIES.filter(m => m.state === stateCode.toUpperCase()) : MUNICIPALITIES;
  const muni = bestNameMatch(lower, muniPool, m => [m.name, ...(m.aliases || [])]);
  const market = bestNameMatch(lower, MARKETS, m => [m.market, m.zone]);

  // A town named exactly like another market ("Columbia" TN vs the Columbia SC market)
  // only wins over that market when the state is typed ("Columbia, TN").
  const sameNameOtherMarket = !stateCode && market.hit && muni.hit && muni.len === market.len && market.hit.market !== muni.hit.market;
  if (muni.hit && muni.len >= market.len && !sameNameOtherMarket) {
    const parent = MARKETS.find(m => m.market === muni.hit.market);
    if (parent) return { ...parent, municipality: muni.hit.name, distanceMiles: 0 };
  }
  return market.hit || null;
}

async function getMarketData(market) {
  return supabaseFind('market_data', { market }, 'market,state,zone,materials,labor,permits,updated_at');
}

function verifyStripeSignature(rawBody, sigHeader, secret) {
  if (!secret) throw new Error('Missing STRIPE_WEBHOOK_SECRET env var');
  const parts = sigHeader.split(',');
  let timestamp = null;
  const signatures = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    const k = part.slice(0, eq);
    const v = part.slice(eq + 1);
    if (k === 't') timestamp = v;
    if (k === 'v1') signatures.push(v);
  }
  if (!timestamp || signatures.length === 0) throw new Error('Invalid Stripe-Signature header');
  const signed = `${timestamp}.${rawBody}`;
  const expected = crypto.createHmac('sha256', secret).update(signed, 'utf8').digest('hex');
  if (!signatures.includes(expected)) throw new Error('Stripe signature mismatch');
  return JSON.parse(rawBody);
}

async function supabaseUpdate(table, match, payload) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) { console.error('Missing SUPABASE_SERVICE_ROLE_KEY'); return; }
  const params = Object.entries(match).map(([k, v]) => `${k}=eq.${encodeURIComponent(v)}`).join('&');
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${params}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'apikey': key,
      'Authorization': `Bearer ${key}`,
      'Prefer': 'return=minimal'
    },
    body: JSON.stringify(payload)
  });
  if (!r.ok) console.error(`Supabase PATCH ${table} error:`, await r.text());
}

async function supabaseFind(table, match, select) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) { console.error('Missing SUPABASE_SERVICE_ROLE_KEY'); return null; }
  const params = Object.entries(match).map(([k, v]) => `${k}=eq.${encodeURIComponent(v)}`).join('&');
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${params}&select=${select}`, {
    headers: {
      'apikey': key,
      'Authorization': `Bearer ${key}`
    }
  });
  const data = await r.json();
  return data?.[0] || null;
}

// Fire-and-forget error logging to Supabase — never throws, never blocks the caller.
async function logError(source, message, context) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/error_log`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': key,
        'Authorization': `Bearer ${key}`,
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({ source, message: String(message).slice(0, 2000), context: context || null })
    });
  } catch (e) {
    console.error('logError failed:', e.message);
  }
}

// Stripe webhook — must be registered BEFORE express.json() to get raw body
app.post('/webhook/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;

  let event;
  try {
    event = verifyStripeSignature(req.body.toString('utf8'), sig, secret);
  } catch (err) {
    console.error('Stripe webhook sig error:', err.message);
    logError('stripe_webhook', err.message, { stage: 'signature' });
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  console.log('Stripe event:', event.type);

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      let userId = session.client_reference_id;
      const customerId = session.customer;
      // A payment link sent by text or email (founder 12/16) has no account id on it.
      // Match the account by the email typed at checkout instead.
      if (!userId || userId === 'guest') {
        const email = String(session.customer_details?.email || session.customer_email || '').trim().toLowerCase();
        const row = email ? await supabaseFind('users', { email }, 'id') : null;
        userId = row?.id || null;
        if (!userId) logError('stripe_webhook', 'paid_without_account', { stage: 'match', hasEmail: !!email });
      }
      if (userId && userId !== 'guest') {
        await supabaseUpdate('users', { id: userId }, { is_pro: true, stripe_customer_id: customerId });
        console.log(`Pro activated: user=${userId} customer=${customerId}`);
        const plan = require('./lib/scoreboard').planFrom(session);
        usage().event('pro_started', { user: { id: userId } }, plan ? { plan } : {});
        // Their lead turns into a Customer on its own. Never for our own test accounts.
        const who = ((await sbRest('GET', `users?id=eq.${userId}&select=id,email,prefs,is_internal`)).data || [])[0];
        if (who && !winback.isInternal(who)) {
          const lead = await leadFor({ ...who, id: userId });
          if (lead) await sbRest('PATCH', `crm_leads?id=eq.${lead.id}`, { stage: 'Customer' }, 'return=minimal');
        }
      }
    } else if (event.type === 'customer.subscription.deleted') {
      const sub = event.data.object;
      const row = await supabaseFind('users', { stripe_customer_id: sub.customer }, 'id');
      if (row?.id) {
        await supabaseUpdate('users', { id: row.id }, { is_pro: false });
        console.log(`Pro revoked: user=${row.id}`);
      }
    } else if (event.type === 'customer.subscription.updated') {
      const sub = event.data.object;
      const active = sub.status === 'active' || sub.status === 'trialing';
      const row = await supabaseFind('users', { stripe_customer_id: sub.customer }, 'id');
      if (row?.id) {
        await supabaseUpdate('users', { id: row.id }, { is_pro: active });
        console.log(`Sub updated: user=${row.id} is_pro=${active} status=${sub.status}`);
      }
    }
  } catch (err) {
    console.error('Webhook handler error:', err);
    logError('stripe_webhook', err.message, { stage: 'handler', eventType: event?.type });
  }

  res.json({ received: true });
});

// A supply house answered a material list (Resend inbound). Raw body: the signature covers it.
app.post('/webhook/supply-reply', express.raw({ type: () => true, limit: '1mb' }), (req, res) => supplyReply(req, res));
app.use(express.json({ limit: '25mb' }));

// ─── Health check ───────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    ok: true,
    // Which models are live right now (set on Railway: EVEN_MAIN_MODEL / EVEN_LIGHT_MODEL).
    models: { main: guardModels.MAIN(), light: guardModels.LIGHT() },
    hasAnthropicKey: !!process.env.ANTHROPIC_API_KEY,
    hasSupabaseKey: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
    hasStripeSecret: !!process.env.STRIPE_WEBHOOK_SECRET,
    // Email setup, as yes/no only (no addresses): founder alerts need a Resend key
    // + FOUNDER_EMAIL or REPLY_TO_EMAIL; client mail needs a verified domain sender.
    email: { resendKey: !!process.env.RESEND_API_KEY, founderAddress: !!(process.env.FOUNDER_EMAIL || process.env.REPLY_TO_EMAIL),
      fromSet: !!process.env.NOTIFY_FROM_EMAIL, quoteEmailOn: process.env.QUOTE_EMAIL_ENABLED === '1', welcomeEmailOn: process.env.WELCOME_EMAIL_ENABLED === '1', buildEmailOn: process.env.BUILD_EMAIL_ENABLED === '1', winbackOn: process.env.WINBACK_EMAIL_ENABLED === '1', winbackSecret: !!process.env.WINBACK_SECRET, welcomeFromSet: !!process.env.WELCOME_FROM_EMAIL },
    push: { on: process.env.PUSH_ENABLED === '1', vapidPublic: !!process.env.VAPID_PUBLIC_KEY, vapidPrivate: !!process.env.VAPID_PRIVATE_KEY },
    startedAt: STARTED_AT
  });
});

// ─── Markets (for frontend autocomplete) ─────────────────────────────────────
// Municipalities are included so a contractor in Hialeah or Miami Gardens can find
// their own city in the dropdown instead of having to know it maps to "Miami-Dade".
app.get('/api/markets', (req, res) => {
  const markets = MARKETS.map(({ market, state, zone }) => ({ market, state, zone, kind: 'market' }));
  const munis = MUNICIPALITIES.map(({ name, market, state, county }) => ({
    market: name, state, zone: `${county} County · ${market}`, kind: 'municipality', parent: market
  }));
  res.json([...markets, ...munis]);
});

// Permit rows are stored per-municipality, so a fully-researched metro can carry
// hundreds of them. Sending all of them costs real tokens on every estimate and
// buries the two lines that actually apply to this job. Narrow to the jurisdiction
// that will issue the permit (county rows only where the city has no fee on file).
const UNKNOWN_MUNI_PERMIT_CAP = 40;

function normalizeMuni(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\b(city|town|village|county) of\b/g, '')
    .replace(/\b(fl|florida|ga|georgia|nc|north carolina|sc|south carolina|tx|texas)\b/g, '')
    .replace(/[^a-z\s-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    // Rows in newer markets end in their state code ("City of Phoenix AZ") and some
    // use the consolidated government's name ("Metro Nashville TN").
    .replace(/\s(al|ak|az|ar|ca|co|ct|de|dc|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nd|oh|ok|or|pa|ri|sd|tn|ut|vt|va|wa|wv|wi|wy)$/, '')
    .replace(/^metro\s/, '');
}

// A single city row used to count as city-level grounding, so a city with 4 rows
// earned the same HIGH confidence as one with its full fee schedule on file. A city
// now has to carry the core fees (a base permit fee, and electrical / plumbing /
// mechanical / roofing — or one base fee that covers all trades) before its rows
// count as the city's schedule. Definition lives in data/permit_core_fees.json so
// the even-data checklist grades cities by exactly the same rule.
const CORE = (() => {
  const c = require('./data/permit_core_fees.json');
  const rx = s => new RegExp(s, 'i');
  return {
    exclude: rx(c.exclude), base: rx(c.base), allTrades: rx(c.all_trades),
    trades: Object.entries(c.trades).map(([name, s]) => [name, rx(s)])
  };
})();

function missingCoreFees(cityRows) {
  const rows = cityRows.filter(r => !CORE.exclude.test(r.work_type || ''));
  const bases = rows.filter(r => CORE.base.test(r.work_type || ''));
  const coversAll = bases.some(r => CORE.allTrades.test(`${r.work_type || ''} ${r.notes || ''}`));
  const missing = bases.length ? [] : ['base permit fee'];
  for (const [name, rx] of CORE.trades) {
    if (!coversAll && !rows.some(r => rx.test(r.work_type || ''))) missing.push(name);
  }
  return missing;
}

// City-first (decided 2026-10-02): a city with its own rows gets ONLY its own rows.
// The county schedule is never stacked on top of a city permit, which is how a
// Fort Lauderdale water heater used to come back with a city permit plus a
// Broward County one. County rows are used only as the labeled stand-in for a
// core fee the city schedule is missing, for a city we have not researched, and
// for unincorporated areas (Kendall, Jupiter Farms), where the county issues.
function countyRowsForMissing(countyRows, missing) {
  const tests = missing.map(m => m === 'base permit fee' ? CORE.base : (CORE.trades.find(([n]) => n === m) || [])[1]).filter(Boolean);
  return countyRows.filter(r => !CORE.exclude.test(r.work_type || '') && tests.some(rx => rx.test(r.work_type || '')));
}

// county: the county the job is in (the municipality's county, else the market's
// main county). Multi-county markets (Tampa: Hillsborough + Pinellas + Pasco;
// Orlando: Orange + Seminole + Osceola) carry several county schedules, and only
// the job's own county ever applies. No county given = every county row (the
// single-county markets, and markets with no municipality list).
// countyIssued: the county building department issues permits for this town
// (most North Carolina towns, founder 2026-11-28), so the county rows ARE the
// town's own fees, not a stand-in.
function filterPermits(permits, municipality, unincorporated, county, countyIssued) {
  if (!Array.isArray(permits) || !permits.length) return { permits, scope: 'none' };

  const isCounty = r => /\bcounty\b/i.test(r.municipality || '');
  const countyRx = county ? new RegExp(`\\b${String(county).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i') : null;
  const countyRows = permits.filter(r => isCounty(r) && (!countyRx || countyRx.test(r.municipality || '')));

  if (municipality) {
    if (unincorporated) return { permits: countyRows, scope: 'unincorporated', municipality };
    if (countyIssued) return { permits: countyRows, scope: 'county-issued', municipality, missing: countyRows.length ? missingCoreFees(countyRows) : [] };
    const target = normalizeMuni(municipality);
    const cityRows = permits.filter(r => !isCounty(r) && normalizeMuni(r.municipality) === target);
    if (cityRows.length) {
      const missing = missingCoreFees(cityRows);
      return {
        permits: missing.length ? [...cityRows, ...countyRowsForMissing(countyRows, missing)] : cityRows,
        scope: missing.length ? 'municipality-partial' : 'municipality',
        municipality,
        missing
      };
    }
    // We know exactly where they are, we just haven't researched this city's fee
    // schedule yet. County rows are the honest stand-in — flagged, not passed off
    // as this city's actual fees.
    return { permits: countyRows, scope: 'county-fallback', municipality };
  }

  if (countyRows.length) return { permits: countyRows, scope: 'county' };
  return { permits: permits.slice(0, UNKNOWN_MUNI_PERMIT_CAP), scope: 'partial' };
}

// Florida Building Code R202 defines the High Velocity Hurricane Zone as exactly
// two counties: Miami-Dade and Broward. Palm Beach is Wind-Borne Debris Region but
// NOT HVHZ, so it does not carry NOA-approved product cost. Deciding this from the
// resolved market rather than substring-matching the raw address is what keeps
// "Hollywood, CA" from being priced as hurricane zone.
const HVHZ_MARKETS = new Set(['Miami-Dade', 'Broward']);

// The county a job's permit falls under: its municipality's county, else (no city
// identified) the market's main county from markets.json, flagged as assumed so the
// estimate can say so. Markets without a main county keep every county row.
function jobCounty(matched, muniEntry) {
  if (matched?.geocoded && matched.county) return { county: matched.county, countyAssumed: false };
  if (muniEntry?.county) return { county: muniEntry.county, countyAssumed: false };
  const main = MARKETS.find(m => m.market === matched?.market)?.county;
  return main ? { county: main, countyAssumed: true } : { county: null, countyAssumed: false };
}

// ─── Local market data lookup (grounds estimates in real pipeline data) ──────
// One function so the quote-link draft reads exactly what the app reads.
async function marketPayload(location) {
  const matched = await resolveMarket(location || '');
  if (!matched) return { market: null, hvhz: null };
  const hvhz = HVHZ_MARKETS.has(matched.market);
  const data = await getMarketData(matched.market);
  if (!data) return { market: matched.market, state: matched.state, zone: matched.zone, municipality: matched.municipality || null, hvhz, materials: null, labor: null, permits: null };
  const muniEntry = MUNICIPALITIES.find(m => m.name === matched.municipality && m.market === matched.market);
  const { county, countyAssumed } = jobCounty(matched, muniEntry);
  const muniName = matched.municipality || (matched.unincorporatedCounty ? `Unincorporated ${matched.county} County` : null);
  const { permits, scope, municipality, missing } = filterPermits(data.permits, muniName, !!muniEntry?.unincorporated || !!matched.unincorporatedCounty, county, muniEntry?.permitsBy === 'county');
  return { ...data, permits, municipality: municipality || matched.municipality || null, permitScope: scope, permitMissing: missing || [], hvhz,
    permitCountyName: county ? `${county} County` : null, permitCountyAssumed: countyAssumed };
}
app.get('/api/market-data', async (req, res) => {
  res.json(await marketPayload(req.query.location || ''));
});

// ─── Scope cache: same job in = same scope out ───────────────────────────────
// The models on this route (see lib/guard.js) do not accept a temperature setting,
// so two identical requests can still come back with different scopes. The client
// marks the scope-reading calls (questions, estimate scope) with X-Even-Cache: 1;
// an identical request body is then answered from the first result instead of a
// second roll of the dice. Prices are computed in the browser from the scope, so
// an identical scope means an identical number. In memory: a server restart (each
// deploy) starts it empty.
const SCOPE_CACHE_MAX = 500;
const SCOPE_CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
const scopeCache = new Map();
// Keyed on what decides the answer (model, prompt, effort), not on transport
// details: the client's non-streaming fallback (after a stalled stream) and the
// bigger-budget retry must land on the same entry as the stream they replace.
function scopeCacheKey(body) {
  const { model, messages, output_config } = body || {};
  return crypto.createHash('sha256').update(JSON.stringify({ model, messages, output_config })).digest('hex');
}
// A request already running for the same key: a second identical request waits
// for its answer instead of rolling the dice again (a stalled phone stream whose
// fallback arrives while the first call is still finishing).
const scopeInflight = new Map();
function scopeInflightStart(key) {
  let resolve;
  const p = new Promise(r => { resolve = r; });
  scopeInflight.set(key, p);
  return text => { if (scopeInflight.get(key) === p) scopeInflight.delete(key); resolve(text || null); };
}
function scopeCacheGet(key) {
  const hit = scopeCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > SCOPE_CACHE_TTL_MS) { scopeCache.delete(key); return null; }
  scopeCache.delete(key); scopeCache.set(key, hit); // refresh LRU position
  return hit.text;
}
function scopeCacheSet(key, text) {
  if (!text) return;
  scopeCache.set(key, { text, at: Date.now() });
  while (scopeCache.size > SCOPE_CACHE_MAX) scopeCache.delete(scopeCache.keys().next().value);
}

// Second layer: Supabase table scope_cache, so a scope survives restarts and
// deploys. Holds only the key (a hash) and the scope JSON the model returned,
// never the prompt. Service role only (RLS on, no policies, anon/authenticated
// revoked). Rows expire 30 days after they were written (our default, not
// data-backed). A Load Market Batch changes the prompt, so it changes the key.
const SCOPE_DB_TTL_DAYS = 30;
const scopeDbHeaders = key => ({ 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` });
const scopeDbCutoff = () => new Date(Date.now() - SCOPE_DB_TTL_DAYS * 86400000).toISOString();
function parseScopeText(text) {
  const t = String(text || '').replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
  try { return JSON.parse(t); } catch (e) {}
  const m = t.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (e) {} }
  return null;
}
async function scopeDbGet(key) {
  const sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!sk) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/scope_cache?key=eq.${key}&created_at=gt.${encodeURIComponent(scopeDbCutoff())}&select=scope,hits`,
      { headers: scopeDbHeaders(sk), signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    const row = (await r.json())?.[0];
    // Stored as the model's exact text (a jsonb string). jsonb objects reorder keys,
    // and the next prompt is built from this scope, so a re-serialized object
    // would change that prompt's key and break same-in-same-out after a restart.
    if (!row) return null;
    if (typeof row.scope !== 'string') {
      // An older-format row (stored as an object): drop it so the fresh answer can be stored.
      await fetch(`${SUPABASE_URL}/rest/v1/scope_cache?key=eq.${key}`, { method: 'DELETE', headers: { ...scopeDbHeaders(sk), Prefer: 'return=minimal' } }).catch(() => {});
      return null;
    }
    // Fire-and-forget usage stats; never blocks the answer.
    fetch(`${SUPABASE_URL}/rest/v1/scope_cache?key=eq.${key}`, {
      method: 'PATCH', headers: { ...scopeDbHeaders(sk), Prefer: 'return=minimal' },
      body: JSON.stringify({ last_used_at: new Date().toISOString(), hits: (row.hits || 0) + 1 })
    }).catch(() => {});
    return row.scope;
  } catch (e) { console.error('scope_cache read failed:', e.message); return null; }
}
async function scopeDbPut(key, text) {
  const sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!sk || !parseScopeText(text)) return;   // only finished, parseable scopes
  try {
    // First answer wins: a later identical request never overwrites it.
    const r = await fetch(`${SUPABASE_URL}/rest/v1/scope_cache?on_conflict=key`, {
      method: 'POST', headers: { ...scopeDbHeaders(sk), Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({ key, scope: text })
    });
    if (!r.ok) console.error('scope_cache write failed:', r.status, await r.text());
  } catch (e) { console.error('scope_cache write failed:', e.message); }
}
async function scopeDbPurgeExpired() {
  const sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!sk) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/scope_cache?created_at=lt.${encodeURIComponent(scopeDbCutoff())}`,
      { method: 'DELETE', headers: { ...scopeDbHeaders(sk), Prefer: 'return=minimal' } });
  } catch (e) { console.error('scope_cache purge failed:', e.message); }
}
setTimeout(scopeDbPurgeExpired, 10000);
setInterval(scopeDbPurgeExpired, 6 * 3600 * 1000).unref();

// Clear one bad scope: DELETE /api/scope-cache/<key> with
// "Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>". The key is in the
// X-Even-Cache-Key response header and saved on the estimate as scopeKey.
app.delete('/api/scope-cache/:key', async (req, res) => {
  const sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const auth = req.get('authorization') || '';
  const given = Buffer.from(auth.replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(sk || '');
  if (!sk || given.length !== want.length || !crypto.timingSafeEqual(given, want)) return res.status(401).json({ error: 'unauthorized' });
  const key = String(req.params.key || '');
  if (!/^[a-f0-9]{64}$/.test(key)) return res.status(400).json({ error: 'key must be a 64-char hex hash' });
  scopeCache.delete(key);
  const r = await fetch(`${SUPABASE_URL}/rest/v1/scope_cache?key=eq.${key}`, { method: 'DELETE', headers: { ...scopeDbHeaders(sk), Prefer: 'return=representation' } });
  const rows = r.ok ? await r.json() : [];
  res.json({ ok: r.ok, deleted: rows.length, note: 'Cleared here and in Supabase. Another running server instance keeps its in-memory copy until it restarts.' });
});

// ─── Trade stats (user 2026-10-10) ───────────────────────────────────────────
// Read off the estimate's own job line ("Trade:...|Location:...\nLanguage:..."),
// so nothing extra comes from the browser. Trade is kept only if it is one of the
// app's trade options; city only if it names a known municipality (never the
// typed text, which can be a street address).
const STAT_TRADES = new Set(['General Contractor', 'Roofing', 'Electrical', 'Plumbing', 'HVAC', 'Remodeling', 'Framing', 'Painting', 'Flooring', 'Concrete', 'Siding', 'Decks', 'Landscaping', 'Pools', 'Fence']);
function jobStats(body, fallbackLang) {
  try {
    const job = (body.messages[0].content || []).map(b => b && b.text || '').find(t => /^Trade:/.test(t)) || '';
    const trade = (job.match(/^Trade:([^|\n]*)/) || [])[1] || '';
    const loc = ((job.match(/\|Location:([^|\n]*)/) || [])[1] || '').toLowerCase();
    // Prompts no longer name a language (they ask for both); the app's language
    // comes from the X-Even-Lang header. Older prompt shapes still carry it.
    const lang = /\nLanguage:Spanish/.test(job) ? 'es' : (fallbackLang === 'es' ? 'es' : 'en');
    const muni = loc ? bestNameMatch(loc, MUNICIPALITIES, m => [m.name, ...(m.aliases || [])]) : { hit: null };
    return { trade: STAT_TRADES.has(trade.trim()) ? trade.trim() : (trade.trim() ? 'Other' : null), city: muni.hit ? muni.hit.name : null, lang };
  } catch (e) { return {}; }
}

// ─── Is the AI working and paid for? (admin Home, founder 12/26) ─────────────
// There is no way to read the dollar balance from here, only whether calls go through.
// Out of money comes back as 400 with "credit balance" in the message, or 402.
const AI_HEALTH = { state: 'unknown', at: null, outAt: null };
const aiOutOfMoney = (status, data) => status === 402 || /credit balance|billing_error/i.test(JSON.stringify((data && data.error) || ''));
function aiNote(state) {
  const now = new Date().toISOString();
  if (state === 'out' && AI_HEALTH.state !== 'out') { AI_HEALTH.outAt = now; logError('ai_credits', 'out_of_credits', null); }
  AI_HEALTH.state = state; AI_HEALTH.at = now;
}
const aiDownBody = es => ({ error: { code: 'ai_down', message: es ? 'Tenemos un problema de nuestro lado. Tu trabajo está guardado. Inténtalo otra vez en un rato.' : 'We have a problem on our side. Your job is saved. Try again in a little while.' } });

// ─── Anthropic proxy ──────────────────────────────────────────────────────────
// ── Big plan sets (founder 2026-11-17) ──
// A plan set over the app's 15 MB inline limit that the browser couldn't trim to
// the job's trade is stored with the AI (Files API) and sent as a file reference.
// Only ids this server issued are accepted, they expire after a day, and expired
// files are deleted from the AI's storage (they are a customer's plans).
const FILES_BETA = 'files-api-2025-04-14';
const PLAN_FILE_TTL_MS = 24 * 3600 * 1000;
const planFiles = new Map();        // file id -> { sha, at }
const planFileBySha = new Map();    // sha256 of the PDF -> file id (same file, same id, so the scope cache still hits)
const planFileOk = id => { const f = planFiles.get(id); return !!f && Date.now() - f.at < PLAN_FILE_TTL_MS; };
async function deleteExpiredPlanFiles() {
  for (const [id, f] of planFiles) {
    if (Date.now() - f.at < PLAN_FILE_TTL_MS) continue;
    planFiles.delete(id); if (planFileBySha.get(f.sha) === id) planFileBySha.delete(f.sha);
    try {
      await fetch(`https://api.anthropic.com/v1/files/${id}`, { method: 'DELETE', headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': FILES_BETA } });
    } catch (e) { logError('plan_upload', 'delete failed: ' + e.message, null); }
  }
}
setInterval(() => { deleteExpiredPlanFiles().catch(() => {}); }, 3600 * 1000).unref();
app.post('/api/plan-upload', express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '60mb' }), async (req, res) => {
  const es = String(req.get('x-even-lang') || '') === 'es';
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: { code: 'misconfigured', message: 'Server misconfigured' } });
  if (!originAllowed(req.get('origin') || '')) return res.status(403).json({ error: { code: 'origin_not_allowed', message: 'Not allowed' } });
  const U = usage();
  const ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'plan_upload')) return res.status(429).json({ error: { code: 'rate_limited', message: es ? 'Demasiados intentos. Espera un minuto.' : 'Too many requests. Wait a minute.' } });
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 5 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return res.status(400).json({ error: { code: 'bad_file', message: es ? 'Ese archivo no es un PDF.' : 'That file is not a PDF.' } });
  }
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const known = planFileBySha.get(sha);
  if (known && planFileOk(known)) return res.json({ fileId: known });
  try {
    const form = new FormData();
    form.append('file', new Blob([buf], { type: 'application/pdf' }), 'plans.pdf');
    const r = await fetch('https://api.anthropic.com/v1/files', {
      method: 'POST',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': FILES_BETA },
      body: form
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.id) {
      logError('plan_upload', `files api ${r.status}: ${String(d.error?.message || '').slice(0, 200)}`, { bytes: buf.length });
      return res.status(502).json({ error: { code: 'upload_failed', message: es ? 'No pudimos subir los planos.' : "Couldn't upload the plans." } });
    }
    planFiles.set(d.id, { sha, at: Date.now() });
    planFileBySha.set(sha, d.id);
    U.event('plan_upload', ident, { bytes: buf.length });
    res.json({ fileId: d.id });
  } catch (e) {
    logError('plan_upload', e.message, { bytes: buf.length });
    res.status(502).json({ error: { code: 'upload_failed', message: es ? 'No pudimos subir los planos.' : "Couldn't upload the plans." } });
  }
});
app.use('/api/plan-upload', (err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large', message: 'Too large' } });
  next(err);
});

app.post('/api/estimate', async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY is not set — cannot call Anthropic');
    logError('anthropic_proxy', 'ANTHROPIC_API_KEY missing', null);
    return res.status(500).json({ error: { message: 'Server misconfigured: ANTHROPIC_API_KEY missing' } });
  }
  // ── Lock: app origin only, a known request shape, rate limits, free limits ──
  const origin = req.get('origin') || '';
  if (!originAllowed(origin)) {
    logError('proxy_reject', 'origin_not_allowed', { origin: origin.slice(0, 200) });
    return res.status(403).json({ error: { code: 'origin_not_allowed', message: 'Not allowed' } });
  }
  // Build it and walk away: a signed-in estimate may carry what the server needs
  // to finish and save it if the page closes. It is never part of the AI request.
  const bgIn = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body.even_build : null;
  const rawReq = bgIn ? (({ even_build, ...rest }) => rest)(req.body) : req.body;
  const built = buildRequest(rawReq);
  if (built.error) {
    logError('proxy_reject', built.error, { kind: String(req.body?.even_kind || '').slice(0, 40), model: String(req.body?.model || '').slice(0, 60) });
    return res.status(400).json({ error: { code: 'request_not_allowed', message: 'Request not allowed' } });
  }
  const planIds = planFileIds(built.body);
  if (planIds.some(id => !planFileOk(id))) {
    const es = String(req.get('x-even-lang') || '') === 'es';
    return res.status(400).json({ error: { code: 'plan_expired', message: es ? 'Tus planos ya no están disponibles. Súbelos otra vez.' : 'Your plans are no longer available. Upload them again.' } });
  }
  const U = usage();
  const ident = await U.identify(req);
  const tooMany = () => {
    logError('proxy_reject', 'rate_limited', { kind: built.kind });
    return res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests. Wait a minute and try again.' } });
  };
  if (!U.rateOk(ident.ipHash, 'any')) return tooMany();
  if (built.spec.pro) {
    const st = await U.status(ident);
    if (!st.isPro) return res.status(402).json({ error: { code: 'pro_required', message: 'Even Pro feature' } });
  }
  const wantStream = built.body.stream === true;
  const cacheKey = (built.kind === 'scope' || built.kind === 'estimate') ? scopeCacheKey(built.body) : null;
  let finishInflight = () => {};
  let onFresh = () => {}, release = () => {}, freshDone = false;
  if (cacheKey) {
    res.setHeader('X-Even-Cache-Key', cacheKey);
    let text = scopeCacheGet(cacheKey), layer = 'memory';
    if (!text && scopeInflight.has(cacheKey)) {
      text = await Promise.race([scopeInflight.get(cacheKey), new Promise(r => setTimeout(() => r(null), 170000))]);
      layer = 'inflight';
    }
    if (!text) {
      text = await scopeDbGet(cacheKey); layer = 'db';
      if (text) scopeCacheSet(cacheKey, text);
    }
    if (text) {
      res.setHeader('X-Even-Cache', `hit-${layer}`);
      const bgId = built.kind === 'estimate' ? await bgStart(bgIn, rawReq, ident) : null;
      if (bgId) { res.setHeader('X-Even-Build-Id', bgId); bgFinish(bgId, bgIn, text, cacheKey, false); }
      return res.json({ content: [{ type: 'text', text }], stop_reason: 'end_turn', cached: true });
    }
    // Not cached: this is a new AI call, so the free limit applies. A cached or
    // re-opened identical job above never counts and is never blocked.
    if (!built.spec.pro) {
      const st = await U.status(ident);
      if (!st.allowed) {
        return res.status(402).json({ error: { code: st.reason || 'limit_reached', message: 'Free estimates used', used: st.used, limit: st.limit, signedIn: st.signedIn } });
      }
      if (built.spec.counts && !st.isPro) {
        U.pend(st.pkey, 1);
        let released = false;
        release = () => { if (!released) { released = true; U.pend(st.pkey, -1); } };
        onFresh = () => { freshDone = true; U.record(ident, st).catch(e => logError('usage', e.message, null)).finally(release); U.event('estimate_run', ident, jobStats(built.body, ident.lang)); };
      } else if (built.spec.counts) {
        onFresh = () => U.event('estimate_run', ident, jobStats(built.body, ident.lang));
      }
    }
    if (!U.rateOk(ident.ipHash, built.kind)) { release(); return tooMany(); }
    finishInflight = scopeInflightStart(cacheKey);
    res.setHeader('X-Even-Cache', 'miss');
  } else if (!U.rateOk(ident.ipHash, built.kind)) return tooMany();
  // From here the job runs to the end even if the page closes (the loop below
  // never stops reading the AI's answer on a disconnect). A walk-away build
  // records whether the contractor was still watching when it finished.
  const bgId = cacheKey && built.kind === 'estimate' ? await bgStart(bgIn, rawReq, ident) : null;
  let clientGone = false, bgDone = false;
  if (bgId) {
    res.setHeader('X-Even-Build-Id', bgId);
    res.on('close', () => { if (!res.writableFinished) clientGone = true; });
  }
  const bgEnd = (ok, text, why) => { if (!bgId || bgDone) return; bgDone = true; ok ? bgFinish(bgId, bgIn, text, cacheKey, clientGone) : bgFail(bgId, why, clientGone); };
  try {
  const MAX_TRIES = 3;
  let lastErr;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': ['prompt-caching-2024-07-31', built.body.fallbacks ? 'server-side-fallback-2026-07-01' : null, planIds.length ? FILES_BETA : null].filter(Boolean).join(',')
        },
        body: JSON.stringify(built.body)
      });

      // Errors always come back as a normal JSON body — read + forward it (never stream an error)
      if (!response.ok) {
        const data = await response.json().catch(() => ({ error: { message: 'HTTP ' + response.status } }));
        console.error(`Anthropic ${response.status} for model=${built.body.model}:`, JSON.stringify(data));
        if (response.status >= 500 || response.status === 429) logError('anthropic_proxy', `HTTP ${response.status}: ${JSON.stringify(data).slice(0, 500)}`, { model: built.body.model });
        bgEnd(false, null, 'ai_http_' + response.status);
        if (aiOutOfMoney(response.status, data)) { aiNote('out'); return res.status(402).json(aiDownBody(ident.lang === 'es')); }
        return res.status(response.status).json(data);
      }

      aiNote('ok');
      if (wantStream) {
        // Pipe the Anthropic SSE stream straight to the browser. Once bytes start
        // flowing we're committed — no retry mid-stream — so the retry loop only
        // guards connection setup above.
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders && res.flushHeaders();
        const reader = response.body.getReader();
        // Read the text and stop reason off the stream as it passes, so a finished
        // scope can be cached. Never cache a cut-off one.
        const decoder = new TextDecoder();
        let sseBuf = '', fullText = '', stopReason = null;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!res.destroyed) res.write(Buffer.from(value));
            if (cacheKey) {
              sseBuf += decoder.decode(value, { stream: true });
              let idx;
              while ((idx = sseBuf.indexOf('\n\n')) >= 0) {
                const frame = sseBuf.slice(0, idx); sseBuf = sseBuf.slice(idx + 2);
                for (const line of frame.split('\n')) {
                  if (!line.startsWith('data:')) continue;
                  try {
                    const evt = JSON.parse(line.slice(5).trim());
                    if (evt.type === 'content_block_delta' && evt.delta?.type === 'text_delta') fullText += evt.delta.text;
                    else if (evt.type === 'message_delta' && evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
                  } catch (e) { /* ping or partial frame */ }
                }
              }
            }
          }
          if (cacheKey && stopReason === 'end_turn') { scopeCacheSet(cacheKey, fullText); finishInflight(fullText); scopeDbPut(cacheKey, fullText); onFresh(); }
          bgEnd(stopReason === 'end_turn', fullText, stopReason === 'refusal' ? 'refusal' : 'cut_off_' + stopReason);
        } catch (streamErr) {
          console.error('Anthropic stream interrupted:', streamErr.message);
          logError('anthropic_proxy', streamErr.message, { stage: 'stream', model: built.body.model });
          bgEnd(false, null, 'stream_interrupted');
        }
        return res.end();
      }

      const data = await response.json();
      if (cacheKey && data?.stop_reason === 'end_turn' && Array.isArray(data.content)) {
        const text = data.content.map(b => b.text || '').join('');
        scopeCacheSet(cacheKey, text); finishInflight(text); scopeDbPut(cacheKey, text); onFresh();
      }
      bgEnd(data?.stop_reason === 'end_turn', Array.isArray(data?.content) ? data.content.map(b => b.text || '').join('') : '', 'cut_off_' + data?.stop_reason);
      return res.status(response.status).json(data);
    } catch (err) {
      // Transient socket drops ("Premature close", ECONNRESET) during setup — retry with backoff
      lastErr = err;
      console.error(`Anthropic proxy fetch failed (attempt ${attempt}/${MAX_TRIES}):`, err.message);
      if (res.headersSent) return res.end();
      if (attempt < MAX_TRIES) await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  logError('anthropic_proxy', (lastErr && lastErr.message) || 'Upstream fetch failed after retries', { stage: 'exhausted', model: built.body.model });
  bgEnd(false, null, 'upstream_failed');
  res.status(502).json({ error: { message: (lastErr && lastErr.message) || 'Upstream fetch failed after retries' } });
  } finally {
    // Anything that ended without a cacheable answer (error, cut-off) releases waiters.
    finishInflight(null);
    // A finished estimate releases its reservation once it is recorded; anything
    // else (error, cut-off stream) releases it now, so a retry isn't blocked by it.
    if (!freshDone) release();
  }
});

// ─── Free-limit status, funnel events, data-trade credit ─────────────────────
function appOnly(req, res) {
  if (originAllowed(req.get('origin') || '')) return true;
  res.status(403).json({ error: { code: 'origin_not_allowed' } });
  return false;
}
app.get('/api/usage', async (req, res) => {
  if (!appOnly(req, res)) return;
  const U = usage(); const ident = await U.identify(req);
  const st = await U.status(ident);
  res.json({ signedIn: st.signedIn, isPro: st.isPro, used: st.used, limit: st.limit, remaining: st.remaining, allowed: st.allowed, reason: st.reason,
    limits: { anon: LIMITS.ANON_ESTIMATES, freeAccount: LIMITS.FREE_ACCOUNT_ESTIMATES } });
});
const CLIENT_EVENTS = new Set(['signup', 'pdf_download', 'pro_modal_shown', 'visit', 'job_start', 'job_failed', 'link_shared']);
// Which channel sent them (founder 2026-12-28): one link per channel, never per person.
const SOURCES = new Set(['call', 'dm', 'fb', 'ig', 'tt', 'yt', 'li', 'email', 'guide', 'webinar', 'counter', 'quote', 'google']);
// 'visit' (demand map, founder 2026-11-28): the visitor's city + state as the web
// host reported it ("Gastonia, NC"; outside the US "City, CC"). Never an IP.
function visitCity(b) {
  const city = clip(b.city, 60).replace(/[^\p{L}\p{N} .'-]/gu, '').trim();
  const region = clip(b.region, 6).replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
  const country = clip(b.country, 2).replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!city) return null;
  return country && country !== 'US' ? `${city}, ${country}` : (region ? `${city}, ${region}` : city);
}
app.post('/api/event', async (req, res) => {
  if (!appOnly(req, res)) return;
  const name = String(req.body?.event || '');
  if (!CLIENT_EVENTS.has(name)) return res.status(400).json({ error: { code: 'unknown_event' } });
  const U = usage(); const ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const from = SOURCES.has(req.body.from) ? { source: req.body.from } : {};
  if (name === 'link_shared' && !ident.user) return res.json({ ok: true });
  if (name === 'visit') {
    const city = visitCity(req.body || {});
    if (!city) return res.status(400).json({ error: { code: 'invalid' } });
    await U.event('visit', ident, { city, lang: req.body.lang === 'es' ? 'es' : 'en', ...from });
  } else await U.event(name, ident, from);
  res.json({ ok: true });
});
app.post('/api/data-trade-credit', async (req, res) => {
  if (!appOnly(req, res)) return;
  const U = usage(); const ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  try { res.json(await U.dataTradeCredit(ident)); } catch (e) { res.status(500).json({ ok: false }); }
});

// ─── Quote-request link (Phase B) ────────────────────────────────────────────
// even-os.com/q/<slug>: a homeowner sends a job, the server builds a DRAFT with
// the contractor's own settings through the app's own pipeline (lib/pipeline.js
// runs index.html's prompt and pricing code), and the contractor reviews it in
// the normal estimate screen. Nothing goes to the homeowner except a "we got
// your request" confirmation, and only once email is switched on.
// Tables contractor_pages and quote_requests: RLS on; homeowners never read
// anything; rows are written only here (service role); a contractor reads and
// updates only their own. Homeowner contact data stays in Supabase, never logs.
const PIPE = (() => { try { return require('./lib/pipeline').loadPipeline(); } catch (e) { console.error('pipeline load failed:', e.message); return null; } })();
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const RESERVED_SLUGS = new Set(['sample', 'admin', 'api', 'app', 'even', 'help', 'login', 'pro', 'q', 'signup', 'suppliers', 'support', 'test', 'www']);
const QUOTE_TRADES = ['General Contractor', 'Roofing', 'Electrical', 'Plumbing', 'HVAC', 'Remodeling', 'Framing', 'Painting', 'Flooring', 'Concrete', 'Siding', 'Decks', 'Landscaping', 'Pools', 'Fence'];
const svc = extra => ({ 'Content-Type': 'application/json', apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, ...(extra || {}) });
async function sbRest(method, pathQ, body, prefer) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { ok: false, status: 503, data: null };
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathQ}`, { method, headers: svc(prefer ? { Prefer: prefer } : {}), body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) {}
  return { ok: r.ok, status: r.status, data };
}
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const clipText = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, n);

// One AI call the way /api/estimate makes it: same request recipe, same cache
// key, same stored scope, same free-limit count. Throws { code } on a refusal.
async function anthropicCall(body) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01',
          'anthropic-beta': ['prompt-caching-2024-07-31', body.fallbacks ? 'server-side-fallback-2026-07-01' : null].filter(Boolean).join(',') },
        body: JSON.stringify(body)
      });
      if (!r.ok) { const errBody = await r.json().catch(() => null); if (aiOutOfMoney(r.status, errBody)) { aiNote('out'); const o = new Error('out_of_credits'); o.code = 'ai_error'; throw o; }
        const e = new Error('anthropic_http_' + r.status); e.code = r.status >= 500 || r.status === 429 ? 'retry' : 'ai_error'; throw e; }
      aiNote('ok');
      if (!body.stream) { const d = await r.json(); return { text: (d.content || []).map(b => b.text || '').join(''), stop: d.stop_reason }; }
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '', text = '', stop = null;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            try {
              const ev = JSON.parse(line.slice(5).trim());
              if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') text += ev.delta.text;
              else if (ev.type === 'message_delta' && ev.delta?.stop_reason) stop = ev.delta.stop_reason;
            } catch (e) {}
          }
        }
      }
      return { text, stop };
    } catch (e) {
      lastErr = e;
      if (e.code === 'ai_error') throw e;
      if (attempt < 3) await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastErr;
}
async function serverAI(raw, ident) {
  const built = buildRequest(raw);
  if (built.error) { const e = new Error(built.error); e.code = 'request_not_allowed'; throw e; }
  const key = (built.kind === 'scope' || built.kind === 'estimate') ? scopeCacheKey(built.body) : null;
  if (key) {
    let text = scopeCacheGet(key);
    if (!text && scopeInflight.has(key)) text = await Promise.race([scopeInflight.get(key), new Promise(r => setTimeout(() => r(null), 170000))]);
    if (!text) { text = await scopeDbGet(key); if (text) scopeCacheSet(key, text); }
    if (text) return { text, key, cached: true };
  }
  const U = usage();
  const st = await U.status(ident);
  if (!st.allowed) { const e = new Error('limit'); e.code = 'limit'; throw e; }
  if (built.spec.counts && !st.isPro) U.pend(st.pkey, 1);
  const finish = key ? scopeInflightStart(key) : () => {};
  try {
    const { text, stop } = await anthropicCall(built.body);
    if (stop === 'refusal') { const e = new Error('refusal'); e.code = 'refusal'; throw e; }
    if (stop !== 'end_turn') { const e = new Error('cut_off_' + stop); e.code = 'cut_off'; throw e; }
    if (key) { scopeCacheSet(key, text); finish(text); scopeDbPut(key, text); }
    if (built.spec.counts) {
      if (!st.isPro) await U.record(ident, st).catch(e => logError('usage', e.message, null));
      U.event('estimate_run', ident, jobStats(built.body, ident.lang));
    }
    return { text, key, cached: false };
  } finally {
    finish(null);
    if (built.spec.counts && !st.isPro) U.pend(st.pkey, -1);
  }
}

// Same as the app's getCostCalibration (Pro only): logged actuals by category.
async function costCalibrationFor(userId, trade) {
  if (!trade) return null;
  const jobs = (await sbRest('GET', `estimates?user_id=eq.${userId}&trade=ilike.${encodeURIComponent('*' + trade + '*')}&select=id,estimate_json&order=created_at.desc&limit=15`)).data || [];
  if (!jobs.length) return null;
  const entries = (await sbRest('GET', `cost_entries?estimate_id=in.(${jobs.map(j => j.id).join(',')})&select=estimate_id,line_index,actual_cost`)).data || [];
  if (entries.length < 3) return null;
  const byId = Object.fromEntries(jobs.map(j => [j.id, j.estimate_json]));
  const byCategory = {};
  entries.forEach(e => {
    const line = byId[e.estimate_id]?.lineItems?.[e.line_index];
    if (!line || !line.total) return;
    (byCategory[line.category || 'Other'] = byCategory[line.category || 'Other'] || []).push(((e.actual_cost - line.total) / line.total) * 100);
  });
  return Object.entries(byCategory).filter(([, a]) => a.length >= 2)
    .map(([category, a]) => ({ category, avgVariancePct: Math.round(a.reduce((s, v) => s + v, 0) / a.length), n: a.length }))
    .filter(c => Math.abs(c.avgVariancePct) >= 5);
}

// The contractor's estimate inputs for a request: what the app would hold if
// they typed this job in themselves (their saved settings, the homeowner's words).
function quoteJobContext(row, prefs, isPro) {
  const num = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
  const lang = prefs.lang === 'es' || prefs.lang === 'en' ? prefs.lang : (row.lang === 'es' ? 'es' : 'en');
  return {
    trade: QUOTE_TRADES.includes(row.trade) ? row.trade : 'General Contractor',
    location: [row.city, row.zip].filter(Boolean).join(' '),
    projtype: 'Residential — Single Family', sqft: 'not specified', client: row.name || '',
    bidType: prefs.bidType || 'fixed', laborType: prefs.laborType || 'own',
    oh: num(prefs.oh, 12), profit: num(prefs.profit, 22), cushion: num(prefs.cushion, 8),
    laborMult: +prefs.laborMult > 0 ? +prefs.laborMult : PIPE.LABOR_MULT_DEFAULT,
    laborRate: isPro && +prefs.laborRate > 0 ? +prefs.laborRate : null,
    projectLabel: '', lang, marketAdj: ['aggressive', 'premium'].includes(prefs.marketAdj) ? prefs.marketAdj : 'standard'
  };
}

// Builds the draft for one request. Same steps as the app: read the scope,
// load the city's data, build the catalog, run the estimate prompt, price it in
// code. The homeowner's job is never re-worded, so the contractor re-running
// it by hand (same words, same city, questions skipped) gets the same number.
async function buildQuoteDraft(row) {
  const setRow = patch => sbRest('PATCH', `quote_requests?id=eq.${row.id}`, patch, 'return=minimal');
  try {
    if (!PIPE || !process.env.ANTHROPIC_API_KEY) throw Object.assign(new Error('pipeline_unavailable'), { code: 'failed' });
    await setRow({ draft_status: 'building' });
    const u = ((await sbRest('GET', `users?id=eq.${row.user_id}&select=prefs,is_pro,email`)).data || [])[0] || {};
    const prefs = u.prefs || {}, isPro = !!u.is_pro;
    const ctx = quoteJobContext(row, prefs, isPro);
    const ident = { user: { id: row.user_id, email: u.email || null }, ipHash: 'quote-link', devHash: null, fpHash: 'quote-' + row.user_id };
    const scopeText = row.description;
    const first = { role: 'user', content: [{ type: 'text', text: PIPE.scopePromptText({ trade: ctx.trade, location: ctx.location, projtype: ctx.projtype, sqft: ctx.sqft, lang: ctx.lang, scope: scopeText, nDocs: 0, nImages: 0 }) }] };
    const sRes = await serverAI({ even_kind: 'scope', max_tokens: 3000, messages: [first], output_config: { effort: 'low' } }, ident);
    let scopeData = parseScopeText(sRes.text);
    if (!scopeData) {
      const fix = await serverAI({ even_kind: 'scope_fix', max_tokens: 1500, messages: [first, { role: 'assistant', content: sRes.text }, { role: 'user', content: SCOPE_FIX_TEXT }], output_config: { effort: 'low' } }, ident);
      scopeData = parseScopeText(fix.text);
    }
    if (!scopeData) throw Object.assign(new Error('scope_unreadable'), { code: 'failed' });
    let md = await marketPayload(ctx.location);
    const hvhz = md && md.market && typeof md.hvhz === 'boolean' ? md.hvhz : false;
    if (!md || !md.market || (!md.materials?.length && !md.labor?.length && !md.permits?.length)) md = null;
    if (md && Array.isArray(md.materials)) md.materials = md.materials.filter(r => r?.tier !== 'invalid_cross_market_copy');
    const scopeCats = PIPE.scopeMaterialCategories(ctx.trade, scopeData.tradeBreakdown);
    const partner = md ? (await partnerRowsFor(row.user_id, md.market)).rows : [];
    const catalog = PIPE.buildCatalog(md, scopeCats, { suppliers: prefs.suppliers, subs: prefs.subs, partner, trade: ctx.trade });
    const hvhzNote = PIPE.hvhzNoteFor(hvhz);
    const pricingBlock = PIPE.pricingBlockFor(md, hvhzNote, catalog, ctx.location);
    const blocks = PIPE.estimatePromptBlocks({ ctx, scope: scopeText, ansText: '', tradeBreakdown: scopeData.tradeBreakdown || [], pricingBlock, lang: ctx.lang });
    const eRes = await serverAI({ even_kind: 'estimate', max_tokens: 24000, stream: true, messages: [{ role: 'user', content: blocks }], output_config: { effort: 'medium' }, thinking: { type: 'adaptive', display: 'summarized' } }, ident);
    const scoped = parseScopeText(eRes.text);
    if (!scoped) throw Object.assign(new Error('estimate_unreadable'), { code: 'failed' });
    const adj = PIPE.marketAdjFor(ctx.marketAdj);
    const calibration = isPro ? await costCalibrationFor(row.user_id, ctx.trade).catch(() => null) : null;
    const data = PIPE.priceScope(scoped, catalog, { marketAdj: adj.mult, laborMult: ctx.laborMult, laborRate: ctx.laborRate, oh: ctx.oh, profit: ctx.profit, cushion: ctx.cushion,
      sqft: parseFloat(String(ctx.sqft).replace(/,/g, '')) || 0, hvhz, calibration, lang: ctx.lang });
    if (data.pricingNotes.length) data.assumptions = [...data.pricingNotes, ...data.assumptions];
    data.labelAdj = adj.label;
    data.scopeKey = eRes.key || null;
    const confTrades = { trade: ctx.trade, tradeBreakdown: scopeData.tradeBreakdown || [] };
    data.confidenceTier = PIPE.capConfidence(PIPE.computeConfidenceTier(md, scopeCats, confTrades), ctx.trade);
    const matQ = md ? PIPE.tradeMaterialQuality(md.materials, confTrades.trade, confTrades.tradeBreakdown) : null;
    if (PIPE.limitedTrade(ctx.trade)) data.limitedTrade = ctx.trade;
    data.jobAddress = [row.address, row.city].filter(Boolean).join(', ');
    const marketMeta = md ? {
      market: md.market, municipality: md.municipality, permitScope: md.permitScope, permitMissing: md.permitMissing || [],
      permitCount: (md.permits || []).length, materialCount: PIPE.inScopeMaterials(md.materials, scopeCats).length,
      materialScope: scopeCats ? [...scopeCats].join(', ') : null, laborCount: (md.labor || []).length,
      proMaterials: !!matQ && matQ.rank >= 3,
      weakTrade: matQ && matQ.weak.length ? { cats: [...new Set(matQ.weak.flatMap(g => g.cats))], rank: matQ.weak[0].rank } : null,
      permitCounty: md.permitCountyName || (md.permits || []).map(p => p.municipality || '').find(n => /\bcounty\b/i.test(n)) || null,
      permitCountyAssumed: !!md.permitCountyAssumed
    } : null;
    const draft = { v: 1, ctx, scopeText, scopeData: { projectName: scopeData.projectName, tradeBreakdown: scopeData.tradeBreakdown || [], keyFacts: scopeData.keyFacts || [], questions: scopeData.questions || [] },
      estimate: data, marketMeta, hvhz, builtAt: new Date().toISOString() };
    await setRow({ draft, draft_status: 'ready' });
    return { ok: true, draft };
  } catch (e) {
    const code = e.code === 'limit' ? 'limit' : 'failed';
    if (code === 'failed') logError('quote_draft', e.message, { request: row.id });
    await setRow({ draft_status: code }).catch(() => {});
    return { ok: false, code };
  }
}

// ─── Partner price rule (DECIDED founder 2026-10-14) ─────────────────────────
// A partner supply house's prices reach ONLY a paid (Pro) contractor who picked
// that supplier in My supply houses, labeled with the supplier's name. They live
// in partner_prices (server only), never in market_data, so the general price
// list, free and signed-out users, and contractors who picked another supplier
// never receive them: this function is the only way out of that table.
async function partnerRowsFor(userId, market) {
  if (!userId || !market) return { rows: [], reason: 'no_user' };
  const u = ((await sbRest('GET', `users?id=eq.${userId}&select=is_pro,prefs`)).data || [])[0];
  if (!u || !u.is_pro) return { rows: [], reason: 'not_pro' };
  const picked = [...new Set(((u.prefs || {}).shops || []).map(x => x && x.id).filter(id => /^V\d{3,4}$/.test(String(id || ''))))];
  if (!picked.length) return { rows: [], reason: 'none_picked' };
  const sup = (await sbRest('GET', `suppliers?id=in.(${picked.join(',')})&is_partner=eq.true&active=eq.true&select=id,name`)).data || [];
  if (!sup.length) return { rows: [], reason: 'no_partner_picked' };
  const names = Object.fromEntries(sup.map(x => [x.id, x.name]));
  const rows = (await sbRest('GET', `partner_prices?supplier_id=in.(${sup.map(x => x.id).join(',')})&market=eq.${encodeURIComponent(market)}&select=supplier_id,category,item,unit,price,source,date`)).data || [];
  return { rows: rows.filter(r => names[r.supplier_id]).map(r => ({ supplier_id: r.supplier_id, supplier: names[r.supplier_id], category: r.category, item: r.item, unit: r.unit, price: +r.price, source: r.source, date: r.date })), reason: rows.length ? null : 'no_rows_for_market' };
}
app.get('/api/partner-prices', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const m = await resolveMarket(String(req.query.location || ''));
  const out = await partnerRowsFor(ident.user.id, m && m.market);
  res.json(out);
});

// Email stays OFF until the founder turns it on: QUOTE_EMAIL_ENABLED=1 plus
// RESEND_API_KEY and NOTIFY_FROM_EMAIL on Railway (even-os.com must be verified
// in Resend first). No address is written in this public repo.
const quoteEmailOn = () => process.env.QUOTE_EMAIL_ENABLED === '1' && !!process.env.RESEND_API_KEY && !!process.env.NOTIFY_FROM_EMAIL;
// replyTo: 'founder' (default, Even's own reply address) or a specific address.
// Mail to a contractor's client must never reply to Even (founder 2026-12-16:
// the client's reply belongs to the contractor), so that call passes the
// contractor's email, or null for no reply-to at all.
async function sendEmail(to, subject, text, replyTo = 'founder') {
  if (!quoteEmailOn() || !to) return false;
  const rt = replyTo === 'founder' ? (process.env.REPLY_TO_EMAIL || '') : (replyTo || '');
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
      body: JSON.stringify({ from: process.env.NOTIFY_FROM_EMAIL, to: [to], subject, text, ...(rt ? { reply_to: rt } : {}) }) });
    if (!r.ok) logError('email', 'resend_' + r.status, null);
    return r.ok;
  } catch (e) { logError('email', e.message, null); return false; }
}

const quoteIpDay = new Map();
function quoteIpOk(ipHash) {
  const k = ipHash + ':' + new Date().toISOString().slice(0, 10);
  const n = (quoteIpDay.get(k) || 0) + 1;
  quoteIpDay.set(k, n);
  if (quoteIpDay.size > 20000) quoteIpDay.delete(quoteIpDay.keys().next().value);
  return n <= LIMITS.QUOTE_PER_IP_PER_DAY;
}
// Photos on the quote link (founder 2026-12-23). Both sides send small JPEGs the page
// already shrank. The contractor's own work photos are public (bucket page-photos); a
// client's photos of their home are private (request-photos), opened only through
// short links handed to the contractor who got the request.
const PHOTO_MAX_BYTES = 2 * 1024 * 1024, PAGE_PHOTOS_MAX = 6, REQUEST_PHOTOS_MAX = 5;
const PAGE_PHOTO_BASE = `${SUPABASE_URL}/storage/v1/object/public/page-photos/`;
function jpegFrom(b64) {
  if (typeof b64 !== 'string' || !b64 || b64.length > PHOTO_MAX_BYTES * 1.4) return null;
  const buf = Buffer.from(b64, 'base64');
  return buf.length > 100 && buf.length <= PHOTO_MAX_BYTES && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? buf : null;
}
async function putPhoto(bucket, userId, buf) {
  const sk = process.env.SUPABASE_SERVICE_ROLE_KEY; if (!sk) return null;
  const objPath = `${userId}/${crypto.randomUUID()}.jpg`;
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${objPath}`, { method: 'POST', headers: { apikey: sk, Authorization: `Bearer ${sk}`, 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }, body: buf });
    if (!r.ok) { logError('photo', bucket + '_' + r.status, null); return null; }
    return objPath;
  } catch (e) { logError('photo', e.message, null); return null; }
}
async function pageBySlug(slug) {
  if (!SLUG_RE.test(slug)) return null;
  const r = await sbRest('GET', `contractor_pages?slug=eq.${slug}&active=eq.true&select=user_id,slug,company,phone,logo_url,trades,thanks_msg,license,accent,photos`);
  return (r.data || [])[0] || null;
}

// Public: what the homeowner form shows. No prices, no pricing data, no user id.
app.get('/api/q/:slug', async (req, res) => {
  const U = usage(); const ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'page')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const page = await pageBySlug(String(req.params.slug || '').toLowerCase());
  if (!page) return res.status(404).json({ error: { code: 'not_found' } });
  // A customer opened his quote link. own=1 is the contractor looking at his own page.
  if (req.query.own !== '1') U.event('page_open', { user: { id: page.user_id } }, { device_hash: ident.fpHash });
  res.json({ slug: page.slug, company: page.company || '', phone: page.phone || '', logo: page.logo_url || '', thanks: page.thanks_msg || '', license: page.license || '', accent: page.accent || '', photos: page.photos || [], trades: (page.trades || []).filter(t => QUOTE_TRADES.includes(t)) });
});

app.post('/api/quote-request', async (req, res) => {
  if (!appOnly(req, res)) return;
  const U = usage(); const ident = await U.identify(req);
  const b = req.body || {};
  if (!U.rateOk(ident.ipHash, 'quote') || !quoteIpOk(ident.ipHash)) return res.status(429).json({ error: { code: 'rate_limited' } });
  // Honeypot: a hidden field people never see. A bot that fills it gets a normal
  // "thanks" and nothing is stored or built.
  if (clip(b.website, 200)) return res.json({ ok: true });
  const row = {
    slug: clip(b.slug, 40).toLowerCase(), name: clip(b.name, 100), phone: clip(b.phone, 40), email: clip(b.email, 200).toLowerCase(),
    address: clip(b.address, 200), city: clip(b.city, 80), zip: clip(b.zip, 10), trade: clip(b.trade, 40),
    description: clipText(b.description, 4000), lang: b.lang === 'es' ? 'es' : 'en'
  };
  const bad = [];
  if (!row.name) bad.push('name');
  if (!row.phone && !row.email) bad.push('contact');
  if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(row.email)) bad.push('email');
  if (row.phone && (row.phone.replace(/\D/g, '').length < 7)) bad.push('phone');
  if (!row.city) bad.push('city');
  if (row.zip && !/^\d{5}$/.test(row.zip)) bad.push('zip');
  if (row.description.length < 10) bad.push('description');
  if (bad.length) return res.status(400).json({ error: { code: 'invalid', fields: bad } });
  const page = await pageBySlug(row.slug);
  if (!page) return res.status(404).json({ error: { code: 'not_found' } });
  if (!(page.trades || []).includes(row.trade)) row.trade = 'General Contractor';
  const since = new Date(Date.now() - 86400000).toISOString();
  const recent = await sbRest('GET', `quote_requests?user_id=eq.${page.user_id}&created_at=gt.${encodeURIComponent(since)}&select=id`);
  const overCap = (recent.data || []).length >= LIMITS.QUOTE_DRAFTS_PER_PAGE_PER_DAY;
  const photos = (Array.isArray(b.photos) ? b.photos : []).slice(0, REQUEST_PHOTOS_MAX).map(jpegFrom).filter(Boolean);
  const photoPaths = (await Promise.all(photos.map(x => putPhoto('request-photos', page.user_id, x)))).filter(Boolean);
  if (photoPaths.length) row.photo_urls = photoPaths;
  const ins = await sbRest('POST', 'quote_requests', { ...row, user_id: page.user_id, status: 'new', draft_status: overCap ? 'capped' : 'pending' }, 'return=representation');
  if (!ins.ok || !ins.data?.[0]) { logError('quote_request', 'insert_failed_' + ins.status, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  const saved = ins.data[0];
  res.json({ ok: true, photos: photoPaths.length });
  // After the answer: the homeowner never waits on the AI.
  if (!overCap) buildQuoteDraft(saved).catch(() => {});
  const es = row.lang === 'es';
  const owner = ((await sbRest('GET', `users?id=eq.${page.user_id}&select=email,prefs`).catch(() => ({}))).data || [])[0] || null;
  sendEmail(row.email, es ? (page.company ? `Recibimos tu solicitud: ${page.company}` : 'Recibimos tu solicitud') : (page.company ? `We got your request: ${page.company}` : 'We got your request'),
    es ? `Hola ${row.name},\n\n${page.company || 'El contratista'} recibió tu solicitud de estimado y te contactará pronto.${page.thanks_msg ? '\n\n' + page.thanks_msg : ''}${page.phone ? '\nTeléfono: ' + page.phone : ''}\n` : `Hi ${row.name},\n\n${page.company || 'The contractor'} got your estimate request and will be in touch soon.${page.thanks_msg ? '\n\n' + page.thanks_msg : ''}${page.phone ? '\nPhone: ' + page.phone : ''}\n`, owner?.email || null);
  (async () => {
    const u = owner; if (!u) return;
    const ces = (u.prefs || {}).lang === 'es';
    sendEmail(u.email, ces ? 'Nueva solicitud de estimado en Even' : 'New estimate request on Even',
      ces ? `${row.name} (${row.city}) te pidió un estimado. Tu borrador se está preparando.\nÁbrelo en https://even-os.com/?requests=1\n` : `${row.name} (${row.city}) asked you for an estimate. Your draft is being built.\nOpen it at https://even-os.com/?requests=1\n`);
  })().catch(() => {});
});

// Contractor side: their own page (any signed-in account; drafts count toward
// the free-estimate limit for non-Pro accounts, Pro is unlimited).
async function signedInUser(req, res) {
  if (!appOnly(req, res)) return null;
  const ident = await usage().identify(req);
  if (!ident.user) { res.status(401).json({ error: { code: 'signin_required' } }); return null; }
  return ident;
}
app.get('/api/my-page', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const r = await sbRest('GET', `contractor_pages?user_id=eq.${ident.user.id}&select=slug,company,phone,logo_url,trades,active,thanks_msg,license,accent,photos`);
  res.json({ page: (r.data || [])[0] || null, emailOn: quoteEmailOn() });
});
app.put('/api/my-page', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const U = usage();
  if (!U.rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const b = req.body || {};
  const slug = clip(b.slug, 40).toLowerCase();
  if (!SLUG_RE.test(slug) || /--/.test(slug)) return res.status(400).json({ error: { code: 'bad_slug' } });
  if (RESERVED_SLUGS.has(slug)) return res.status(409).json({ error: { code: 'slug_taken' } });
  const trades = (Array.isArray(b.trades) ? b.trades : []).filter(t => QUOTE_TRADES.includes(t)).slice(0, 12);
  const u = ((await sbRest('GET', `users?id=eq.${ident.user.id}&select=logo_url`)).data || [])[0] || {};
  const row = { user_id: ident.user.id, slug, company: clip(b.company, 120), phone: clip(b.phone, 40), logo_url: u.logo_url || null,
    trades: trades.length ? trades : ['General Contractor'], active: b.active !== false, updated_at: new Date().toISOString() };
  // The contractor's own thank-you line (founder 12/16). Only sent by the settings card; the
  // background company/phone sync leaves it out so it is never wiped.
  if (b.thanks_msg !== undefined) row.thanks_msg = clipText(b.thanks_msg, 300) || null;
  // Same rule for license and color: left out = left alone (an older open tab sends neither).
  if (b.license !== undefined) row.license = clip(b.license, 60) || null;
  if (b.accent !== undefined) row.accent = /^#[0-9a-f]{6}$/i.test(String(b.accent || '')) ? String(b.accent) : null;
  const r = await sbRest('POST', 'contractor_pages?on_conflict=user_id', row, 'resolution=merge-duplicates,return=representation');
  if (!r.ok) {
    if (r.status === 409 || /duplicate|unique/i.test(JSON.stringify(r.data || ''))) return res.status(409).json({ error: { code: 'slug_taken' } });
    logError('my_page', 'upsert_failed_' + r.status, null);
    return res.status(500).json({ error: { code: 'unavailable' } });
  }
  const p = r.data[0];
  res.json({ page: { slug: p.slug, company: p.company, phone: p.phone, logo_url: p.logo_url, trades: p.trades, active: p.active, thanks_msg: p.thanks_msg || '', license: p.license || '', accent: p.accent || '', photos: p.photos || [] } });
});
async function myPagePhotos(userId) {
  const p = ((await sbRest('GET', `contractor_pages?user_id=eq.${userId}&select=photos`)).data || [])[0];
  return p ? (p.photos || []) : null;
}
app.post('/api/my-page/photo', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const buf = jpegFrom(req.body && req.body.data);
  if (!buf) return res.status(400).json({ error: { code: 'bad_photo' } });
  const have = await myPagePhotos(ident.user.id);
  if (!have) return res.status(404).json({ error: { code: 'no_page' } });
  if (have.length >= PAGE_PHOTOS_MAX) return res.status(400).json({ error: { code: 'photo_limit' } });
  const objPath = await putPhoto('page-photos', ident.user.id, buf);
  if (!objPath) return res.status(500).json({ error: { code: 'unavailable' } });
  const photos = [...have, PAGE_PHOTO_BASE + objPath];
  const up = await sbRest('PATCH', `contractor_pages?user_id=eq.${ident.user.id}`, { photos }, 'return=minimal');
  if (!up.ok) return res.status(500).json({ error: { code: 'unavailable' } });
  res.json({ photos });
});
app.post('/api/my-page/photo/remove', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const url = String((req.body && req.body.url) || ''), have = await myPagePhotos(ident.user.id);
  if (!have || !have.includes(url)) return res.status(404).json({ error: { code: 'not_found' } });
  const photos = have.filter(x => x !== url);
  const up = await sbRest('PATCH', `contractor_pages?user_id=eq.${ident.user.id}`, { photos }, 'return=minimal');
  if (!up.ok) return res.status(500).json({ error: { code: 'unavailable' } });
  const sk = process.env.SUPABASE_SERVICE_ROLE_KEY, objPath = url.slice(PAGE_PHOTO_BASE.length);
  // Only ever a file in their own folder.
  if (url.startsWith(PAGE_PHOTO_BASE) && new RegExp(`^${ident.user.id}/[0-9a-f-]{36}\\.jpg$`).test(objPath)) {
    fetch(`${SUPABASE_URL}/storage/v1/object/page-photos/${objPath}`, { method: 'DELETE', headers: { apikey: sk, Authorization: `Bearer ${sk}` } }).catch(() => {});
  }
  res.json({ photos });
});
// One-hour links to a client's photos, for the contractor who got the request. The
// path is checked against their own folder because they can edit their own rows.
app.get('/api/quote-requests/:id/photos', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const id = String(req.params.id || '');
  if (!/^[0-9a-f-]{36}$/.test(id)) return res.status(400).json({ error: { code: 'bad_id' } });
  const row = ((await sbRest('GET', `quote_requests?id=eq.${id}&user_id=eq.${ident.user.id}&select=photo_urls`)).data || [])[0];
  if (!row) return res.status(404).json({ error: { code: 'not_found' } });
  const mine = new RegExp(`^${ident.user.id}/[0-9a-f-]{36}\\.jpg$`), sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const photos = (await Promise.all((row.photo_urls || []).filter(x => mine.test(x)).slice(0, REQUEST_PHOTOS_MAX).map(async x => {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/request-photos/${x}`, { method: 'POST', headers: { apikey: sk, Authorization: `Bearer ${sk}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 3600 }) });
      const j = await r.json(), u = j.signedURL || j.signedUrl;
      return u ? `${SUPABASE_URL}/storage/v1${u}` : null;
    } catch (e) { return null; }
  }))).filter(Boolean);
  res.json({ photos });
});
// Retry a draft that failed (server restart, limit since lifted). Own rows only.
app.post('/api/quote-requests/:id/draft', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const id = String(req.params.id || '');
  if (!/^[0-9a-f-]{36}$/.test(id)) return res.status(400).json({ error: { code: 'bad_id' } });
  if (!usage().rateOk(ident.ipHash, 'quote')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const row = ((await sbRest('GET', `quote_requests?id=eq.${id}&user_id=eq.${ident.user.id}&select=*`)).data || [])[0];
  if (!row) return res.status(404).json({ error: { code: 'not_found' } });
  if (row.draft_status === 'ready') return res.json({ ok: true, draft_status: 'ready' });
  const out = await buildQuoteDraft(row);
  res.json({ ok: out.ok, draft_status: out.ok ? 'ready' : out.code });
});

// ─── Preview quote pages (/p/<token>) and proposal approval (/a/<token>) ─────
const links = require('./lib/links');
const plain = require('./lib/plainproposal');
const leftout = require('./lib/leftout');
const PV_RE = /^[a-z0-9-]{8,60}$/, PL_RE = /^[a-f0-9]{32}$/;
async function crmMember(ident) { return ((await sbRest('GET', `crm_members?user_id=eq.${ident.user.id}&select=role`)).data || [])[0] || null; }
// Admin only: makes (or finds) the page for one lead. Nobody else can put a company's name on one.
app.post('/api/admin/preview', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!await crmMember(ident)) return res.status(403).json({ error: { code: 'not_admin' } });
  const id = String((req.body || {}).lead_id || '');
  if (!/^L\d{3,6}$/.test(id)) return res.status(400).json({ error: { code: 'bad_id' } });
  const lead = ((await sbRest('GET', `crm_leads?id=eq.${id}&select=id,business,trade,city,do_not_contact`)).data || [])[0];
  if (!lead) return res.status(404).json({ error: { code: 'not_found' } });
  if (lead.do_not_contact) return res.status(400).json({ error: { code: 'do_not_contact' } });
  const company = clip(lead.business, 120);
  if (!company || /unknown/i.test(company)) return res.status(400).json({ error: { code: 'no_name' } });
  const had = ((await sbRest('GET', `quote_previews?lead_id=eq.${id}&removed=eq.false&select=*`)).data || [])[0];
  if (had) return res.json({ preview: had, url: `${APP_URL}/p/${had.token}` });
  const token = `${links.slugify(company) || 'page'}-${crypto.randomBytes(3).toString('hex')}`;
  const ins = await sbRest('POST', 'quote_previews', { token, removed: false, views: 0, lead_id: id, company, trades: links.tradesFrom(lead.trade), city: clip(lead.city, 80) || null }, 'return=representation');
  if (!ins.ok || !ins.data?.[0]) { logError('preview', 'insert_' + ins.status, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  res.json({ preview: ins.data[0], url: `${APP_URL}/p/${token}` });
});
async function previewBy(token) { return PV_RE.test(token) ? ((await sbRest('GET', `quote_previews?token=eq.${token}&removed=eq.false&select=*`)).data || [])[0] || null : null; }
app.get('/api/preview/:token', async (req, res) => {
  const U = usage(); const ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'page')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const pv = await previewBy(String(req.params.token || '').toLowerCase());
  if (!pv) return res.status(404).json({ error: { code: 'not_found' } });
  const now = new Date().toISOString();
  // Our own look at it doesn't count as the contractor opening it.
  const mine = ident.user && await crmMember(ident);
  if (!mine && req.query.mine !== '1') sbRest('PATCH', `quote_previews?token=eq.${pv.token}`, { views: (pv.views || 0) + 1, first_viewed_at: pv.first_viewed_at || now, last_viewed_at: now }, 'return=minimal').catch(() => {});
  res.json({ preview: true, claimed: !!pv.claimed_at, company: pv.company, city: pv.city || '', phone: '', logo: '', trades: pv.trades });
});
// "Make this mine": the signed-in contractor gets a real page with that name.
app.post('/api/preview/:token/claim', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const pv = await previewBy(String(req.params.token || '').toLowerCase());
  if (!pv) return res.status(404).json({ error: { code: 'not_found' } });
  const have = ((await sbRest('GET', `contractor_pages?user_id=eq.${ident.user.id}&select=slug,company,phone,logo_url,trades,active,thanks_msg,license,accent,photos`)).data || [])[0];
  if (have) return res.json({ page: have, existing: true });
  if (pv.claimed_at && pv.claimed_by !== ident.user.id) return res.status(409).json({ error: { code: 'claimed' } });
  const base = links.slugify(pv.company) || 'page';
  for (let i = 1; i <= 9; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (RESERVED_SLUGS.has(slug)) continue;
    const r = await sbRest('POST', 'contractor_pages', { user_id: ident.user.id, slug, company: pv.company, phone: '', trades: pv.trades, active: true }, 'return=representation');
    if (r.ok && r.data?.[0]) {
      await sbRest('PATCH', `quote_previews?token=eq.${pv.token}`, { claimed_at: new Date().toISOString(), claimed_by: ident.user.id }, 'return=minimal');
      return res.json({ page: r.data[0] });
    }
    if (r.status !== 409) break;
  }
  logError('preview', 'claim_failed', null);
  res.status(500).json({ error: { code: 'unavailable' } });
});

// The contractor sends one link; the client reads the proposal and approves it. What the
// client saw is saved as it was, so later edits never change an approved proposal. A new
// link for the same job retires the older unanswered ones.
// The customer's version in plain words. Any trouble (slow, unreadable, failed a check):
// null, and the page shows the contractor's own wording.
const plainSaved = new Map();
async function plainProposal(p) {
  if (p.lumpText || !p.scopeRows.length) return null;
  // Same proposal, same words: the PDF and the link a customer opens have to match.
  const ask = plain.prompt(p), key = crypto.createHash('sha256').update(ask).digest('hex');
  if (plainSaved.has(key)) return plainSaved.get(key);
  const work = writePlain(p, ask);
  plainSaved.set(key, work); if (plainSaved.size > 500) plainSaved.delete(plainSaved.keys().next().value);
  const got = await work; if (!got) plainSaved.delete(key);
  return got;
}
async function writePlain(p, ask) {
  try {
    const light = guardModels.LIGHT();
    const call = anthropicCall({ model: light, max_tokens: 2500, ...(/haiku-5/.test(light) ? { thinking: { type: 'disabled' } } : {}), messages: [{ role: 'user', content: ask }] });
    call.catch(() => {});
    const out = await Promise.race([call, new Promise((_, no) => setTimeout(() => no(new Error('slow')), 20000))]);
    const got = plain.parse(out.text, p);
    if (!got) logError('proposal_plain', 'failed_check', null);
    return got;
  } catch (e) { logError('proposal_plain', e.message || String(e), null); return null; }
}
// The plain words for the PDF (the link gets the same ones).
app.post('/api/proposals/plain', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const proposal = links.cleanProposal((req.body || {}).proposal);
  if (!proposal) return res.status(400).json({ error: { code: 'invalid' } });
  res.json({ plain: await plainProposal(proposal) });
});

// What the price leaves out, what each item would add, and the questions still open.
// Changing a price is Pro, like editing lines; seeing what's left out is free (no call here).
app.post('/api/left-out', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const U = usage(), st = await U.status(ident);
  if (!st.isPro) return res.status(402).json({ error: { code: 'pro_required' } });
  if (!U.rateOk(ident.ipHash, 'left_out')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const r = leftout.cleanRequest(req.body);
  if (!r) return res.status(400).json({ error: { code: 'invalid' } });
  if (!PIPE) return res.status(503).json({ error: { code: 'unavailable' } });
  try {
    const prefs = (((await sbRest('GET', `users?id=eq.${ident.user.id}&select=prefs`)).data || [])[0] || {}).prefs || {};
    let md = await marketPayload(r.location);
    const hvhz = !!(md && md.market && md.hvhz === true);
    if (!md || !md.market || (!md.materials?.length && !md.labor?.length && !md.permits?.length)) md = null;
    if (md && Array.isArray(md.materials)) md.materials = md.materials.filter(x => x?.tier !== 'invalid_cross_market_copy');
    // What's left out is usually another trade's work, so every material is on the table.
    const partner = md ? (await partnerRowsFor(ident.user.id, md.market)).rows : [];
    const catalog = PIPE.buildCatalog(md, null, { suppliers: prefs.suppliers, subs: prefs.subs, partner, commercial: PIPE.isCommercialProject(r.projtype) });
    const s = { marketAdj: PIPE.marketAdjFor(r.marketAdj).mult, laborMult: r.laborMult || +prefs.laborMult || PIPE.LABOR_MULT_DEFAULT, laborRate: r.laborRate, oh: +prefs.oh || 0, profit: +prefs.profit || 0, cushion: +prefs.cushion || 0,
      sqft: parseFloat(r.sqft.replace(/,/g, '')) || 0, hvhz, lang: r.lang, calibration: await costCalibrationFor(ident.user.id, r.trade).catch(() => null) };
    const main = guardModels.MAIN();
    const { text, stop } = await anthropicCall({ model: main, max_tokens: 16000, stream: true, thinking: { type: 'adaptive' }, output_config: { effort: 'medium' }, ...(FALLBACK_OK.test(main) ? { fallbacks: 'default' } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: leftout.RULES }, { type: 'text', text: PIPE.catalogPromptText(catalog) || 'No catalog for this city.', cache_control: { type: 'ephemeral' } }, { type: 'text', text: leftout.prompt(r) }] }] });
    const out = stop === 'end_turn' ? leftout.build(parseScopeText(text), r, PIPE, catalog, s) : null;
    if (!out) { logError('left_out', 'unreadable_' + stop, null); return res.status(502).json({ error: { code: 'unreadable' } }); }
    res.json(out);
  } catch (e) { logError('left_out', e.message || String(e), null); res.status(502).json({ error: { code: 'failed' } }); }
});
app.post('/api/proposals', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const proposal = links.cleanProposal((req.body || {}).proposal);
  if (!proposal) return res.status(400).json({ error: { code: 'invalid' } });
  let job = null; const est = String((req.body || {}).estimate_id || '');
  if (/^[0-9a-f-]{36}$/.test(est)) {
    const row = ((await sbRest('GET', `estimates?id=eq.${est}&user_id=eq.${ident.user.id}&select=id,job_id`)).data || [])[0];
    if (row) job = row.job_id || row.id;
  }
  const u = ((await sbRest('GET', `users?id=eq.${ident.user.id}&select=logo_url`)).data || [])[0] || {};
  proposal.plain = await plainProposal(proposal);
  proposal.logo = /^https:\/\//.test(u.logo_url || '') ? u.logo_url : '';
  if (job) await sbRest('PATCH', `proposal_links?user_id=eq.${ident.user.id}&job_id=eq.${job}&status=eq.open`, { status: 'replaced' }, 'return=minimal');
  const token = crypto.randomBytes(16).toString('hex');
  const ins = await sbRest('POST', 'proposal_links', { token, user_id: ident.user.id, job_id: job, proposal, status: 'open', expires_at: new Date(Date.now() + 30 * 86400000).toISOString() }, 'return=representation');
  if (!ins.ok) { logError('proposal_link', 'insert_' + ins.status, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  res.json({ url: `${APP_URL}/a/${token}` });
});
const proposalState = r => r.status === 'open' && Date.parse(r.expires_at) < Date.now() ? 'expired' : r.status;
app.get('/api/proposals/:token', async (req, res) => {
  const U = usage(); const ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'page')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const t = String(req.params.token || '');
  const row = PL_RE.test(t) ? ((await sbRest('GET', `proposal_links?token=eq.${t}&select=*`)).data || [])[0] : null;
  if (!row) return res.status(404).json({ error: { code: 'not_found' } });
  if (!row.viewed_at && req.query.own !== '1') sbRest('PATCH', `proposal_links?token=eq.${t}`, { viewed_at: new Date().toISOString() }, 'return=minimal').catch(() => {});
  res.json({ proposal: row.proposal, state: proposalState(row), approvedName: row.approved_name || '', approvedAt: row.approved_at || null });
});
app.post('/api/proposals/:token/approve', async (req, res) => {
  if (!appOnly(req, res)) return;
  const U = usage(); const ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'quote')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const t = String(req.params.token || ''), name = clip((req.body || {}).name, 100);
  if (name.length < 2) return res.status(400).json({ error: { code: 'name' } });
  const row = PL_RE.test(t) ? ((await sbRest('GET', `proposal_links?token=eq.${t}&select=*`)).data || [])[0] : null;
  if (!row) return res.status(404).json({ error: { code: 'not_found' } });
  const st = proposalState(row);
  if (st === 'approved') return res.json({ ok: true, approvedName: row.approved_name, approvedAt: row.approved_at });
  if (st !== 'open') return res.status(409).json({ error: { code: st } });
  const at = new Date().toISOString();
  const up = await sbRest('PATCH', `proposal_links?token=eq.${t}&status=eq.open`, { status: 'approved', approved_name: name, approved_at: at }, 'return=minimal');
  if (!up.ok) { logError('proposal_link', 'approve_' + up.status, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  res.json({ ok: true, approvedName: name, approvedAt: at });
  if (row.job_id) await sbRest('PATCH', `estimates?user_id=eq.${row.user_id}&or=(id.eq.${row.job_id},job_id.eq.${row.job_id})`, { status: 'won', lost_reason: null }, 'return=minimal').catch(e => logError('proposal_link', 'won_' + e.message, null));
  const u = ((await sbRest('GET', `users?id=eq.${row.user_id}&select=email,prefs`)).data || [])[0]; if (!u) return;
  const es = (u.prefs || {}).lang === 'es', p = row.proposal, job = [p.job, p.priceText].filter(Boolean).join(', ');
  sendEmail(u.email, es ? `Aprobado: ${name}` : `Approved: ${name}`, es ? `${name} aprobó tu propuesta.\n${job}\n\n${row.job_id ? 'El trabajo ya está marcado como Ganado en Even.\n' : ''}Verla: ${APP_URL}/a/${t}\n` : `${name} approved your proposal.\n${job}\n\n${row.job_id ? 'The job is marked Won in Even.\n' : ''}See it: ${APP_URL}/a/${t}\n`);
});

// ─── Supply house loop (founder 2027-01-01) ──────────────────────────────────
// Off until Railway has SUPPLY_REPLY_DOMAIN (where Resend receives mail) and
// RESEND_WEBHOOK_SECRET; until then the app opens the contractor's own email as before.
const supply = require('./lib/supplyloop');
const supplyOn = () => quoteEmailOn() && !!process.env.SUPPLY_REPLY_DOMAIN && !!process.env.RESEND_WEBHOOK_SECRET;
const SUPPLY_PER_DAY = 25;
const resendGet = async u => { const r = await fetch('https://api.resend.com/' + u, { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } }); if (!r.ok) throw new Error('resend_get_' + r.status); return r.json(); };
const supplyView = r => ({ id: r.id, supplier: r.supplier, supplier_id: r.supplier_id, to: r.to_email, status: r.status, sent_at: r.sent_at, replied_at: r.replied_at, from: r.reply_from, text: r.reply_text, lines: r.lines,
  files: (r.files || []).map(f => f.name), read: r.read, read_state: r.read_state === 'reading' && Date.now() - Date.parse(r.replied_at) > 10 * 60000 ? 'failed' : r.read_state });
app.get('/api/supply', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const job = String(req.query.job || ''); if (!supply.UUID.test(job)) return res.status(400).json({ error: { code: 'invalid' } });
  const r = await sbRest('GET', `supply_requests?user_id=eq.${ident.user.id}&job_id=eq.${job}&select=*&order=sent_at.desc&limit=20`);
  res.json({ on: supplyOn(), requests: (r.data || []).map(supplyView) });
});
app.post('/api/supply/send', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!supplyOn()) return res.status(503).json({ error: { code: 'off' } });
  if (!usage().rateOk(ident.ipHash, 'quote')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const r = supply.cleanRequest(req.body), uid = ident.user.id;
  if (!r) return res.status(400).json({ error: { code: 'invalid' } });
  const u = ((await sbRest('GET', `users?id=eq.${uid}&select=is_pro,email,prefs`)).data || [])[0] || {};
  if (!u.is_pro) return res.status(402).json({ error: { code: 'pro_required' } });
  const b = (u.prefs || {}).biz || {}, biz = { company: clip(b.company, 100), phone: clip(b.phone, 40), license: clip(b.license, 60) };
  if (!biz.company) return res.status(400).json({ error: { code: 'business' } });
  const est = ((await sbRest('GET', `estimates?id=eq.${r.estimate}&user_id=eq.${uid}&select=id,job_id`)).data || [])[0];
  if (!est) return res.status(404).json({ error: { code: 'not_found' } });
  const today = await sbRest('GET', `supply_requests?user_id=eq.${uid}&sent_at=gt.${new Date(Date.now() - 86400000).toISOString()}&select=id`);
  if (!today.ok) return res.status(503).json({ error: { code: 'unavailable' } });
  if ((today.data || []).length >= SUPPLY_PER_DAY) return res.status(429).json({ error: { code: 'daily_limit' } });
  const token = crypto.randomBytes(12).toString('hex'), m = supply.emailFor(r, biz);
  const ins = await sbRest('POST', 'supply_requests', { token, user_id: uid, job_id: est.job_id || est.id, supplier: r.shop.name, supplier_id: r.shop.id, to_email: r.shop.email, job_name: r.job, lang: r.lang, lines: r.lines, status: 'sent', sent_at: new Date().toISOString(), files: [] }, 'return=representation');
  const row = (ins.data || [])[0];
  if (!ins.ok || !row) { logError('supply', 'insert_' + ins.status, null); return res.status(503).json({ error: { code: 'unavailable' } }); }
  const from = `"${m.fromName} (Even)" <${supply.addr(process.env.NOTIFY_FROM_EMAIL)}>`;
  let ok = false;
  try {
    const x = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
      body: JSON.stringify({ from, to: [r.shop.email], ...(u.email && u.email.toLowerCase() !== r.shop.email ? { cc: [u.email] } : {}), reply_to: `quote-${token}@${process.env.SUPPLY_REPLY_DOMAIN}`, subject: m.subject, text: m.text }) });
    ok = x.ok; if (!ok) logError('supply', 'send_' + x.status, null);
  } catch (e) { logError('supply', 'send_' + e.message, null); }
  // Nothing went out: the job must not say it did.
  if (!ok) { await sbRest('DELETE', `supply_requests?id=eq.${row.id}`, null, 'return=minimal').catch(() => {}); return res.status(502).json({ error: { code: 'not_sent' } }); }
  res.json({ request: supplyView(row) });
});
app.get('/api/supply/file/:id/:n', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const id = String(req.params.id), n = +req.params.n, sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const row = supply.UUID.test(id) ? ((await sbRest('GET', `supply_requests?id=eq.${id}&user_id=eq.${ident.user.id}&select=files`)).data || [])[0] : null, f = row && Number.isInteger(n) && (row.files || [])[n];
  if (!f) return res.status(404).json({ error: { code: 'not_found' } });
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/supplier-sheets/${encodeURI(f.path)}`, { method: 'POST', headers: { apikey: sk, Authorization: `Bearer ${sk}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 3600 }) });
  const j = r.ok ? await r.json() : {}, u = j.signedURL || j.signedUrl;
  if (!u) return res.status(502).json({ error: { code: 'unavailable' } });
  res.json({ url: `${SUPABASE_URL}/storage/v1${u}` });
});
async function supplyReply(req, res) {
  if (!supplyOn()) return res.status(503).end();
  if (!Buffer.isBuffer(req.body) || !supply.verify(req.body, req.headers, process.env.RESEND_WEBHOOK_SECRET)) return res.status(401).end();
  let ev; try { ev = JSON.parse(req.body.toString('utf8')); } catch (e) { return res.status(400).end(); }
  const d = ev.data || {}, id = String(d.email_id || '');
  if (ev.type !== 'email.received' || !/^[0-9a-zA-Z-]{8,64}$/.test(id)) return res.json({ ok: true });
  const token = supply.tokenFrom([].concat(d.to || [], d.cc || [], d.received_for || []));
  let row, mail;
  try {
    if (!token) return res.json({ ok: true });
    const g = await sbRest('GET', `supply_requests?token=eq.${token}&select=*`);
    if (!g.ok) throw new Error('db_' + g.status);
    row = (g.data || [])[0];
    if (!row || row.reply_email_id === id) return res.json({ ok: true });
    mail = await resendGet('emails/receiving/' + id);
    const auto = supply.isAuto(mail.headers, mail.from || d.from), full = supply.plain(mail);
    if (!auto) {
      const up = await sbRest('PATCH', `supply_requests?id=eq.${row.id}`, { status: 'replied', replied_at: new Date().toISOString(), reply_from: supply.addr(mail.from || d.from), reply_text: supply.newPart(full), reply_email_id: id, read_state: 'reading' }, 'return=minimal');
      if (!up.ok) throw new Error('save_' + up.status);
    }
    res.json({ ok: true });                         // saved; the slow part comes after
    await supplyFinish(row, id, mail, full, auto);
  } catch (e) { logError('supply', 'reply_' + e.message, null); if (!res.headersSent) res.status(500).end(); }   // 500 = Resend tries again
}
async function supplyFinish(row, id, mail, full, auto) {
  const files = [], skipped = [], sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const list = (mail.attachments || []).length ? ((await resendGet(`emails/receiving/${id}/attachments`)).data || []) : [];
    for (const a of list.slice(0, 8)) {
      const type = String(a.content_type || '').split(';')[0].trim().toLowerCase(), name = clip(a.filename, 120) || 'file', ext = supply.FILES[type];
      if (/^image\//.test(type) && +a.size < 15000) continue;      // a logo in their signature
      if (!ext || +a.size > supply.MAX_FILE || files.length >= 4) { skipped.push(name); continue; }
      const f = await fetch(a.download_url), buf = f.ok ? Buffer.from(await f.arrayBuffer()) : null;
      if (!buf || buf.length > supply.MAX_FILE) { skipped.push(name); continue; }
      files.push({ name, type, buf, path: `replies/${row.user_id}/${crypto.randomUUID()}.${ext}` });
    }
  } catch (e) { logError('supply', 'files_' + e.message, null); skipped.push('?'); }
  let read = null, state = 'none';
  if (!auto) {
    const saved = [];
    for (const f of files) {
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/supplier-sheets/${encodeURI(f.path)}`, { method: 'POST', headers: { apikey: sk, Authorization: `Bearer ${sk}`, 'Content-Type': f.type, 'x-upsert': 'false' }, body: f.buf }).catch(() => ({ ok: false }));
      if (up.ok) saved.push({ name: f.name, type: f.type, path: f.path }); else logError('supply', 'store_' + up.status, null);
    }
    try {
      const light = guardModels.LIGHT(), att = files.filter(f => supply.READABLE.test(f.type)).slice(0, 3)
        .map(f => ({ type: f.type === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: f.type, data: f.buf.toString('base64') } }));
      const { text, stop } = await anthropicCall({ model: light, max_tokens: 12000, ...(/haiku-5/.test(light) ? { thinking: { type: 'disabled' } } : {}), messages: [{ role: 'user', content: [...att, { type: 'text', text: supply.prompt(row.lines, full) }] }] });
      read = stop === 'end_turn' ? supply.readItems(text, row.lines) : null;
      state = !read ? 'failed' : read.items.length ? 'done' : 'none';
    } catch (e) { logError('supply', 'read_' + (e.message || e), null); state = 'failed'; }
    // "Got it, thanks" after the quote must not wipe the prices already read.
    const keep = state !== 'done' && (row.read && (row.read.items || []).length);
    await sbRest('PATCH', `supply_requests?id=eq.${row.id}`, { files: [...saved, ...(row.files || [])].slice(0, 12), read: keep ? row.read : read, read_state: keep ? 'done' : state }, 'return=minimal');
  }
  const u = ((await sbRest('GET', `users?id=eq.${row.user_id}&select=email,prefs`)).data || [])[0]; if (!u || !u.email) return;
  const es = (u.prefs || {}).lang === 'es', n = read ? read.items.filter(x => x.price).length : 0, who = row.supplier;
  const text = [auto ? (es ? `Respuesta automática de ${who}. Seguimos esperando sus precios.` : `Automatic reply from ${who}. Still waiting on their prices.`)
    : es ? `${who} contestó tu lista de materiales${row.job_name ? ` para ${row.job_name}` : ''}.` : `${who} answered your material list${row.job_name ? ` for ${row.job_name}` : ''}.`,
    ...(auto ? [] : [n ? (es ? `Leímos ${n} de ${row.lines.length} precios. Ábrelo en Even, en Trabajos, y confirma cada uno.` : `We read ${n} of ${row.lines.length} prices. Open the job in Even to confirm each one.`) : (es ? 'Abre el trabajo en Even para verlo.' : 'Open the job in Even to see it.'), APP_URL]),
    ...(skipped.length ? [es ? `Hay archivos que no pudimos pasar: ${skipped.join(', ')}. Pídeselos directo.` : `Some files didn't come through: ${skipped.join(', ')}. Ask them to send those to you directly.`] : []),
    '', es ? 'Lo que escribieron:' : 'What they wrote:', supply.newPart(full) || '-'].join('\n');
  const size = files.reduce((t, f) => t + f.buf.length, 0);
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    body: JSON.stringify({ from: process.env.NOTIFY_FROM_EMAIL, to: [u.email], reply_to: supply.addr(mail.from) || undefined, subject: auto ? (es ? `Respuesta automática: ${who}` : `Automatic reply: ${who}`) : es ? `Llegó tu cotización: ${who}` : `Your quote is in: ${who}`, text,
      ...(files.length && size < 20 * 1024 * 1024 ? { attachments: files.map(f => ({ filename: f.name, content: f.buf.toString('base64') })) } : {}) }) });
  if (!r.ok) logError('supply', 'forward_' + r.status, null);
}

// ─── Admin: lead from a photo (founder 2026-12-06) ───────────────────────────
// Only a crm_members login (the admin) may use it, so nobody else spends AI money here.
// 1-4 photos in; the light model reads what's visible; details come back for the
// Add-lead form, where the founder checks them before saving. Photos are never stored.
const leadPhoto = require('./lib/leadphoto');
app.post('/api/admin/lead-from-photo', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const m = await sbRest('GET', `crm_members?user_id=eq.${ident.user.id}&select=role`);
  if (!(m.data || [])[0]) return res.status(403).json({ error: { code: 'not_admin' } });
  if (!usage().rateOk(ident.ipHash, 'price_sheet')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const images = leadPhoto.cleanImages(req.body && req.body.images);
  if (!images.length) return res.status(400).json({ error: { code: 'no_image' } });
  try {
    const light = guardModels.LIGHT();
    // Haiku 5 thinks by default and that would eat the small cap. Only Haiku takes
    // "disabled"; the current Opus rejects it, so it is never sent to anything else.
    const out = await anthropicCall({ model: light, max_tokens: 700, ...(/haiku-5/.test(light) ? { thinking: { type: 'disabled' } } : {}), messages: [{ role: 'user', content: [
      ...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } })),
      { type: 'text', text: leadPhoto.PROMPT }] }] });
    const lead = leadPhoto.parseLead(out.text);
    if (!lead) return res.status(502).json({ error: { code: 'unreadable_answer' } });
    res.json({ lead });
  } catch (e) {
    logError('lead_photo', e.message || String(e), {});
    res.status(502).json({ error: { code: 'ai_error' } });
  }
});

// Admin Home check: one tiny real call (a fraction of a cent), so "Working" means it
// works right now. Remembered for 5 minutes so opening Home over and over costs nothing.
let aiChecking = null;
app.get('/api/admin/ai-status', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const m = await sbRest('GET', `crm_members?user_id=eq.${ident.user.id}&select=role`);
  if (!(m.data || [])[0]) return res.status(403).json({ error: { code: 'not_admin' } });
  if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  if (!AI_HEALTH.at || Date.now() - Date.parse(AI_HEALTH.at) > 5 * 60000 || (AI_HEALTH.state !== 'ok' && req.query.fresh === '1')) {
    const light = guardModels.LIGHT();
    aiChecking = aiChecking || anthropicCall({ model: light, max_tokens: 1, ...(/haiku-5/.test(light) ? { thinking: { type: 'disabled' } } : {}), messages: [{ role: 'user', content: 'ok' }] })
      .catch(e => { if (e.message !== 'out_of_credits') aiNote('error'); }).finally(() => { aiChecking = null; });
    await aiChecking;
  }
  res.json({ state: AI_HEALTH.state, checkedAt: AI_HEALTH.at, outAt: AI_HEALTH.outAt });
});

// ─── Build it and walk away (founder spec 2026-10-31) ─────────────────────────
// A signed-in contractor taps Build; the estimate request carries what the server
// needs to finish the job without the page: the price catalog and pricing
// settings the page itself built. The server prices the AI's answer with the same
// priceScope code (lib/pipeline.js loads it from index.html), so the result is the
// number the page would have shown. Rows live in bg_builds (server only).
const notify = require('./lib/notify');
const BG_STALE_MS = 10 * 60 * 1000;
function bgLabel(v) { return clip(v, 120); }
async function bgStart(bgIn, rawReq, ident) {
  if (!bgIn || typeof bgIn !== 'object' || !ident || !ident.user) return null;
  const { catalog, priceOpts, meta } = bgIn;
  if (!catalog || typeof catalog !== 'object' || !priceOpts || typeof priceOpts !== 'object' || !meta || typeof meta !== 'object') return null;
  const inputs = { request: rawReq, catalog, priceOpts, meta };
  if (JSON.stringify(inputs).length > 3000000) return null;
  const r = await sbRest('POST', 'bg_builds', { user_id: ident.user.id, status: 'building', label: bgLabel(bgIn.label), lang: bgIn.lang === 'es' ? 'es' : 'en', inputs }, 'return=representation');
  if (!r.ok || !r.data?.[0]) { logError('bg_build', 'insert_failed_' + r.status, null); return null; }
  return r.data[0].id;
}
// The page sends the catalog without its byRef index (every entry would travel
// twice); it is rebuilt here exactly as buildCatalog makes it.
function bgCatalog(c) {
  const cat = { materials: [], labor: [], permits: [], partner: [], suppliers: [], subs: [], ...c, byRef: {} };
  for (const k of ['materials', 'labor', 'permits', 'partner', 'suppliers', 'subs']) for (const e of (cat[k] || [])) if (e && e.ref) cat.byRef[e.ref] = e;
  return cat;
}
// Same steps as the page after the AI answers (index.html _calculateEstimate).
function bgPrice(inputs, text, scopeKey) {
  const scoped = parseScopeText(text);
  if (!scoped) throw Object.assign(new Error('estimate_unreadable'), { code: 'failed' });
  const m = inputs.meta || {};
  const data = PIPE.priceScope(scoped, bgCatalog(inputs.catalog), inputs.priceOpts);
  if (data.pricingNotes.length) data.assumptions = [...data.pricingNotes, ...data.assumptions];
  data.labelAdj = m.labelAdj;
  data.scopeKey = scopeKey || null;
  data.confidenceTier = m.confidenceTier;
  if (PIPE.limitedTrade(m.trade)) data.limitedTrade = m.trade;
  return data;
}
async function bgFinish(id, bgIn, text, scopeKey, clientGone) {
  try {
    if (!PIPE) throw new Error('pipeline_unavailable');
    const result = bgPrice({ catalog: bgIn.catalog, priceOpts: bgIn.priceOpts, meta: bgIn.meta }, text, scopeKey);
    await sbRest('PATCH', `bg_builds?id=eq.${id}`, { status: 'ready', result, client_gone: !!clientGone, error: null, updated_at: new Date().toISOString() }, 'return=minimal');
    if (clientGone) bgNotify(id, true);
  } catch (e) { logError('bg_build', e.message, { build: id }); await bgFail(id, e.message, clientGone); }
}
async function bgFail(id, why, clientGone) {
  await sbRest('PATCH', `bg_builds?id=eq.${id}`, { status: 'failed', error: clip(why, 200), client_gone: !!clientGone, updated_at: new Date().toISOString() }, 'return=minimal').catch(() => {});
  if (clientGone) bgNotify(id, false);
}
// Push to every device the account turned on, and email if switched on. Once per build.
async function bgNotify(id, ok) {
  const row = ((await sbRest('GET', `bg_builds?id=eq.${id}&select=id,user_id,label,lang,notified_at,opened_at`)).data || [])[0];
  if (!row || row.notified_at || row.opened_at) return { sent: false };
  await sbRest('PATCH', `bg_builds?id=eq.${id}`, { notified_at: new Date().toISOString() }, 'return=minimal');
  const msg = notify.buildMessage(ok, row.label, row.lang);
  const url = `/?build=${row.id}`;
  const push = await notify.pushToUser({ userId: row.user_id, payload: { title: msg.title, body: msg.body, url, tag: 'build-' + row.id }, sbRest }).catch(e => ({ sent: 0, error: e.message }));
  let emailed = false;
  if (notify.emailOn()) {
    const u = ((await sbRest('GET', `users?id=eq.${row.user_id}&select=email`)).data || [])[0];
    emailed = await notify.emailUser({ to: u && u.email, subject: msg.body, text: `${msg.body}\n\nhttps://even-os.com${url}\n` }).catch(() => false);
  }
  return { sent: true, push, emailed };
}
// Builds still 'building' after 10 minutes were cut off (server restart): failed.
async function bgSweep(userId) {
  const cut = new Date(Date.now() - BG_STALE_MS).toISOString();
  await sbRest('PATCH', `bg_builds?user_id=eq.${userId}&status=eq.building&updated_at=lt.${encodeURIComponent(cut)}`, { status: 'failed', error: 'stale', updated_at: new Date().toISOString() }, 'return=minimal').catch(() => {});
}
const BG_ID_RE = /^[0-9a-f-]{36}$/;
app.get('/api/builds', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  await bgSweep(ident.user.id);
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const r = await sbRest('GET', `bg_builds?user_id=eq.${ident.user.id}&opened_at=is.null&created_at=gt.${encodeURIComponent(since)}&select=id,label,status,client_gone,created_at,updated_at,result->totalBid&order=created_at.desc&limit=20`);
  res.json({ builds: (r.data || []).map(b => ({ id: b.id, label: b.label, status: b.status, clientGone: b.client_gone, createdAt: b.created_at, updatedAt: b.updated_at, total: b.totalBid ?? null })) });
});
app.get('/api/builds/:id', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const id = String(req.params.id || ''); if (!BG_ID_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id' } });
  const row = ((await sbRest('GET', `bg_builds?id=eq.${id}&user_id=eq.${ident.user.id}&select=id,label,lang,status,client_gone,result,inputs->meta,created_at`)).data || [])[0];
  if (!row) return res.status(404).json({ error: { code: 'not_found' } });
  res.json({ build: { id: row.id, label: row.label, lang: row.lang, status: row.status, clientGone: row.client_gone, result: row.result, meta: row.meta, createdAt: row.created_at } });
});
app.post('/api/builds/:id/opened', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const id = String(req.params.id || ''); if (!BG_ID_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id' } });
  await sbRest('PATCH', `bg_builds?id=eq.${id}&user_id=eq.${ident.user.id}`, { opened_at: new Date().toISOString() }, 'return=minimal');
  res.json({ ok: true });
});
// Try a failed build again on the server (same request, same cache key, counts
// toward the free limit exactly like a normal estimate). The page can close.
app.post('/api/builds/:id/retry', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  const id = String(req.params.id || ''); if (!BG_ID_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id' } });
  if (!usage().rateOk(ident.ipHash, 'estimate')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const row = ((await sbRest('GET', `bg_builds?id=eq.${id}&user_id=eq.${ident.user.id}&select=id,status,inputs`)).data || [])[0];
  if (!row) return res.status(404).json({ error: { code: 'not_found' } });
  if (row.status !== 'failed') return res.json({ ok: true, status: row.status });
  const st = await usage().status(ident);
  if (!st.allowed) return res.status(402).json({ error: { code: st.reason || 'limit_reached' } });
  await sbRest('PATCH', `bg_builds?id=eq.${id}`, { status: 'building', error: null, notified_at: null, updated_at: new Date().toISOString() }, 'return=minimal');
  res.json({ ok: true, status: 'building' });
  const inp = row.inputs || {};
  serverAI(inp.request, ident)
    .then(out => bgFinish(id, inp, out.text, out.key, true))
    .catch(e => bgFail(id, e.code || e.message, true));
});
// Web push: the page asks permission only after a build finished while away.
app.get('/api/push/config', (req, res) => {
  if (!appOnly(req, res)) return;
  res.json({ enabled: notify.pushOn(), publicKey: notify.pushOn() ? process.env.VAPID_PUBLIC_KEY : null });
});
app.post('/api/push/subscribe', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const sub = (req.body || {}).subscription || {};
  const endpoint = clip(sub.endpoint, 1000), keys = sub.keys || {};
  if (!/^https:\/\//.test(endpoint) || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' || keys.p256dh.length > 200 || keys.auth.length > 100) return res.status(400).json({ error: { code: 'bad_subscription' } });
  const r = await sbRest('POST', 'push_subscriptions?on_conflict=endpoint', { user_id: ident.user.id, endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth },
    lang: (req.body || {}).lang === 'es' ? 'es' : 'en', user_agent: clip(req.get('user-agent'), 200) }, 'resolution=merge-duplicates,return=minimal');
  if (!r.ok) { logError('push', 'subscribe_failed_' + r.status, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  res.json({ ok: true });
});

// ─── "Your free estimates are back" win-back email (founder spec 2026-10-31) ──
// Run once a day by .github/workflows/winback.yml with the WINBACK_SECRET header.
// dryRun (the default) only lists who would get it. Sending needs the switch
// (lib/winback.js). The answer never carries an email address (Action logs are public).
const winback = require('./lib/winback');
const API_PUBLIC = () => process.env.PUBLIC_API_ORIGIN || 'https://even-production.up.railway.app';
const maskEmail = e => String(e || '').replace(/^(.).*(@.).*(\.[^.]+)$/, '$1***$2***$3');
app.post('/api/winback', async (req, res) => {
  const secret = process.env.WINBACK_SECRET;
  const got = String(req.get('x-winback-secret') || '');
  if (!secret) return res.status(503).json({ error: { code: 'not_configured' } });
  if (got.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(secret))) return res.status(401).json({ error: { code: 'unauthorized' } });
  const b = req.body || {};
  const dryRun = b.dryRun !== false;
  const only = typeof b.onlyUserId === 'string' && /^[0-9a-f-]{36}$/.test(b.onlyUserId) ? `&id=eq.${b.onlyUserId}` : '';
  const ur = await sbRest('GET', `users?is_pro=eq.false&email=not.is.null&email_unsub=eq.false${only}&select=id,email,estimate_count,bonus_estimates,prefs,created_at,winback_count,winback_last_at,is_internal,is_pro,email_unsub&limit=5000`);
  if (!ur.ok) return res.status(502).json({ error: { code: 'db_unavailable' } });
  const users = ur.data || [];
  const lastRun = {};
  for (let i = 0; i < users.length; i += 100) {
    const ids = users.slice(i, i + 100).map(u => u.id);
    const ev = await sbRest('GET', `app_events?event=eq.estimate_run&user_id=in.(${ids.join(',')})&select=user_id,created_at&order=created_at.desc&limit=10000`);
    (ev.data || []).forEach(e => { if (!lastRun[e.user_id] || e.created_at > lastRun[e.user_id]) lastRun[e.user_id] = e.created_at; });
  }
  const now = Date.now(), free = LIMITS.FREE_ACCOUNT_ESTIMATES;
  const decided = users.map(u => ({ u, ...winback.whyEligible(u, { now, freeLimit: free, lastRun: lastRun[u.id] || null }) }));
  const pick = decided.filter(d => d.ok);
  const summary = { checked: users.length, eligible: pick.length, skipped: decided.filter(d => !d.ok).reduce((m, d) => (m[d.why] = (m[d.why] || 0) + 1, m), {}),
    list: pick.map(d => ({ id: d.u.id, email: maskEmail(d.u.email), why: d.why, lang: (d.u.prefs || {}).lang === 'es' ? 'es' : 'en' })) };
  if (dryRun) return res.json({ dryRun: true, ...summary });
  if (!winback.enabled()) return res.json({ dryRun: false, sent: 0, reason: 'off', ...summary });
  let sent = 0, failed = 0;
  for (const d of pick) {
    const u = d.u, n = u.winback_count || 0;
    // Claim first (only if nothing changed since the read), so two runs can't both send.
    const claim = await sbRest('PATCH', `users?id=eq.${u.id}&winback_count=eq.${n}&email_unsub=eq.false`,
      { winback_count: n + 1, winback_last_at: new Date().toISOString() }, 'return=representation');
    if (!claim.ok || !(claim.data || []).length) continue;
    const lang = (u.prefs || {}).lang === 'es' ? 'es' : 'en';
    const unsubUrl = `${API_PUBLIC()}/api/unsubscribe?u=${u.id}&t=${winback.unsubToken(u.id)}&l=${lang}`;
    const m = winback.email(lang, { appUrl: `https://even-os.com/?${lang === 'es' ? 'lang=es&' : ''}gift=${winback.claimCode(u.id, winback.topUpBonus(u, free))}`, unsubUrl });
    try {
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
        body: JSON.stringify({ from: process.env.WELCOME_FROM_EMAIL, to: [u.email], subject: m.subject, text: m.text, html: m.html,
          headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
          ...(process.env.REPLY_TO_EMAIL ? { reply_to: process.env.REPLY_TO_EMAIL } : {}) }) });
      if (r.ok) sent++; else { failed++; logError('winback', 'resend_' + r.status, { user: u.id }); }
    } catch (e) { failed++; logError('winback', e.message, { user: u.id }); }
  }
  res.json({ dryRun: false, sent, failed, ...summary });
});
// ─── Who's using Even, matched to the lead list (founder 2026-12-27) ──────────
const accounts = require('./lib/accounts');
// The lead behind an account: already linked, same email, or same phone. The link is saved
// once found. Two leads sharing an email or phone = no guess.
async function leadFor(u) {
  const cols = 'select=id,business,phone,stage,do_not_contact,app_user_id&limit=2';
  let l = (await sbRest('GET', `crm_leads?app_user_id=eq.${u.id}&${cols}`)).data || [];
  if (l.length) return l[0];
  const email = String(u.email || '').trim().toLowerCase(), d = accounts.last10((u.prefs || {}).phone);
  if (email) l = (await sbRest('GET', `crm_leads?email=ilike.${encodeURIComponent(email.replace(/[\\%_*]/g, '\\$&'))}&${cols}`)).data || [];
  if (!l.length && d) l = (await sbRest('GET', `crm_leads?phone=like.${encodeURIComponent(`*${d.slice(0, 3)}*${d.slice(3, 6)}*${d.slice(6)}*`)}&${cols}`)).data || [];
  if (l.length !== 1 || (l[0].app_user_id && l[0].app_user_id !== u.id)) return null;
  await sbRest('PATCH', `crm_leads?id=eq.${l[0].id}&app_user_id=is.null`, { app_user_id: u.id }, 'return=minimal');
  return l[0];
}
// Admin Home: who hit the free limit and which call is due, then who is still on free jobs.
app.get('/api/admin/using-even', (req, res) => guarded(usingEven)(req, res));
async function usingEven(req, res) {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!await crmMember(ident)) return res.status(403).json({ error: { code: 'not_admin' } });
  const ur = await sbRest('GET', 'users?is_pro=eq.false&email=not.is.null&select=id,email,estimate_count,bonus_estimates,prefs,created_at,is_internal,is_pro&order=created_at.desc&limit=1000');
  if (!ur.ok) return res.status(502).json({ error: { code: 'db_unavailable' } });
  const people = (ur.data || []).filter(u => !winback.isInternal(u)).slice(0, 200), now = Date.now();
  const credits = new Set(((await sbRest('GET', 'app_usage?key=like.credit:user:*&select=key&limit=1000')).data || []).map(r => String(r.key).slice(12)));
  const rows = await Promise.all(people.map(async u => {
    const lead = await leadFor(u);
    const runs = (await sbRest('GET', `app_events?event=eq.estimate_run&user_id=in.(${u.id})&select=user_id,created_at,trade,city&order=created_at.desc&limit=20`)).data || [];
    const lastRun = runs[0] ? runs[0].created_at : u.created_at;
    const used = u.estimate_count || 0, limit = LIMITS.FREE_ACCOUNT_ESTIMATES + (u.bonus_estimates || 0) + (credits.has(u.id) ? LIMITS.DATA_TRADE_CREDIT : 0);
    const calls = lead ? ((await sbRest('GET', `crm_touches?lead_id=eq.${lead.id}&channel=eq.call&select=touch_date&limit=100`)).data || []).map(t => t.touch_date) : [];
    const p = u.prefs || {};
    return { user_id: u.id, email: u.email, company: clip((p.biz || {}).company, 120) || null, phone: accounts.showPhone(p.phone) || (lead && lead.phone) || null, lang: p.lang === 'es' ? 'es' : 'en',
      used, limit, atLimit: used >= limit, priced: accounts.priced(p), trades: [...new Set(runs.map(r => r.trade).filter(Boolean))].slice(0, 3), cities: [...new Set(runs.map(r => r.city).filter(Boolean))].slice(0, 2), lastRun,
      claimed: (u.bonus_estimates || 0) > 0, lead: lead ? { id: lead.id, business: lead.business, do_not_contact: !!lead.do_not_contact } : null, plan: used >= limit ? accounts.callPlan({ lastRun, callDates: calls, now }) : null };
  }));
  rows.sort((a, b) => (b.atLimit - a.atLimit) || ((b.plan?.due ? 1 : 0) - (a.plan?.due ? 1 : 0)) || (a.lastRun < b.lastRun ? 1 : -1));
  res.json({ people: rows, ours: await ourActivity() });
}
// Our own accounts, shown apart so the founder can test the tracking on himself
// (2026-12-28). Never in the call list or the scoreboard.
async function ourActivity() {
  const all = (await sbRest('GET', 'users?select=id,email,estimate_count,bonus_estimates,is_internal,is_pro&limit=1000')).data || [];
  const own = new Map(all.filter(winback.isInternal).map(u => [u.id, u])); if (!own.size) return [];
  const ev = (await sbRest('GET', `app_events?user_id=in.(${[...own.keys()].slice(0, 50).join(',')})&select=event,user_id,trade,city,created_at&order=created_at.desc&limit=15`)).data || [];
  return ev.filter(e => own.has(e.user_id)).map(e => { const u = own.get(e.user_id);
    return { event: e.event, trade: e.trade || null, city: e.city || null, at: e.created_at, email: u.email, pro: !!u.is_pro, used: u.estimate_count || 0, limit: LIMITS.FREE_ACCOUNT_ESTIMATES + (u.bonus_estimates || 0) }; });
}
// Admin Home scoreboard, app side: the last 4 weeks (founder 2026-12-28).
const guarded = fn => (req, res) => fn(req, res).catch(e => { logError('admin', e.message, null); if (!res.headersSent) res.status(500).json({ error: { code: 'unavailable' } }); });
app.get('/api/admin/scoreboard', guarded(async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  if (!await crmMember(ident)) return res.status(403).json({ error: { code: 'not_admin' } });
  const ur = await sbRest('GET', 'users?select=id,email,estimate_count,is_internal&limit=1000');
  if (!ur.ok) return res.status(502).json({ error: { code: 'db_unavailable' } });
  const events = [];
  for (let off = 0; off < 50000; off += 1000) {
    const r = await sbRest('GET', `app_events?event=in.(estimate_run,limit_hit,pro_started,visit,job_start,job_failed,link_shared,page_open)&select=event,user_id,device_hash,plan,source,created_at&order=created_at.asc,id.asc&limit=1000&offset=${off}`);
    if (!r.ok) return res.status(502).json({ error: { code: 'db_unavailable' } });
    events.push(...(r.data || [])); if ((r.data || []).length < 1000) break;
  }
  const users = ur.data || [], since = encodeURIComponent(new Date(Date.now() - 60 * 86400000).toISOString());
  const [pl, qr] = await Promise.all([sbRest('GET', `proposal_links?created_at=gt.${since}&select=user_id,job_id,token,created_at,viewed_at,approved_at&limit=1000`), sbRest('GET', `quote_requests?created_at=gt.${since}&select=user_id,created_at&limit=1000`)]);
  if (!pl.ok || !qr.ok) return res.status(502).json({ error: { code: 'db_unavailable' } });
  res.json({ weeks: require('./lib/scoreboard').weeks(events, { proposals: pl.data || [], requests: qr.data || [], now: Date.now(), internal: new Set(users.filter(winback.isInternal).map(u => u.id)), counts: Object.fromEntries(users.map(u => [u.id, u.estimate_count || 0])) }) });
}));
// They tapped "Claim my 3 free": add them now, and tell the founder who to call.
// The app sends this after the page opens, so an email scanner opening the link claims nothing.
const giftTold = new Set();
app.post('/api/winback/claim', async (req, res) => {
  if (!appOnly(req, res)) return;
  const U = usage(), ident = await U.identify(req);
  if (!U.rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
  const c = winback.readClaim((req.body || {}).code);
  if (!c) return res.status(400).json({ error: { code: 'invalid' } });
  const r = await sbRest('GET', `users?id=eq.${c.userId}&select=id,email,is_pro,is_internal,estimate_count,bonus_estimates,prefs`);
  const u = (r.data || [])[0];
  if (!r.ok) return res.status(502).json({ error: { code: 'db_unavailable' } });
  if (!u) return res.status(404).json({ error: { code: 'not_found' } });
  if (u.is_pro) return res.json({ ok: true, pro: true });
  if ((u.bonus_estimates || 0) < c.bonus) {
    const w = await sbRest('PATCH', `users?id=eq.${c.userId}`, { bonus_estimates: c.bonus }, 'return=minimal');
    if (!w.ok) return res.status(502).json({ error: { code: 'db_unavailable' } });
  }
  res.json({ ok: true, remaining: Math.max(0, LIMITS.FREE_ACCOUNT_ESTIMATES + Math.max(u.bonus_estimates || 0, c.bonus) - (u.estimate_count || 0)) });
  if (winback.isInternal(u) || giftTold.has(req.body.code)) return;
  giftTold.add(req.body.code);
  const lead = await leadFor({ ...u, id: c.userId }), phone = accounts.showPhone((u.prefs || {}).phone) || (lead && lead.phone);
  await emailFounder('Call today: they claimed their 3 free estimates', [`${u.email} just claimed 3 more free estimates.`, `They've run ${u.estimate_count || 0} so far.`, '',
    lead ? (lead.do_not_contact ? `${lead.id} ${lead.business}: marked do not contact. Don't call.` : `${lead.id} ${lead.business}: ${phone || 'no phone on file'}`) : phone ? `Phone from sign-up: ${phone}` : 'No phone on file. Reach them by email.'].join('\n'));
});
// The unsubscribe link in every win-back email (GET from the email, POST from one-click mail apps).
async function unsubscribe(req, res) {
  const u = String(req.query.u || ''), t = String(req.query.t || ''), es = req.query.l === 'es';
  const page = (title, body) => res.type('html').send(`<!doctype html><html lang="${es ? 'es' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Even</title></head><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0a0a0a;color:#f4f4f4;padding:40px 20px;text-align:center"><div style="font-size:24px;font-weight:800">even<span style="color:#FFB300">.</span></div><h1 style="font-size:20px">${title}</h1><p style="color:#9a9a9a">${body}</p></body></html>`);
  if (!/^[0-9a-f-]{36}$/.test(u) || !winback.unsubOk(u, t)) { res.status(400); return page(es ? 'Enlace no válido' : 'Link not valid', es ? 'Este enlace para cancelar no es válido.' : 'This unsubscribe link is not valid.'); }
  const r = await sbRest('PATCH', `users?id=eq.${u}`, { email_unsub: true }, 'return=minimal');
  if (!r.ok) { res.status(502); return page(es ? 'Intenta de nuevo' : 'Try again', es ? 'No pudimos guardar tu cambio. Intenta de nuevo en un rato.' : "We couldn't save that. Please try again in a bit."); }
  page(es ? 'Listo, cancelaste tu suscripción' : "You're unsubscribed", es ? 'No te enviaremos más correos de Even.' : "You won't get more emails from Even.");
}
app.get('/api/unsubscribe', unsubscribe);
app.post('/api/unsubscribe', unsubscribe);

// ─── QXO account connection (founder 2026-12-22) ──────────────────────────────
// lib/qxo.js holds the rules. Off until QXO_CLIENT_ID is set on Railway, and even
// then only accounts flagged is_internal see it: QXO has to approve us before any
// contractor does. QXO_ENV stays "uat" (their test system) until they do.
const qxoStore = {
  async get(userId) {
    const r = await sbRest('GET', `supplier_connections?user_id=eq.${userId}&supplier=eq.qxo&select=tokens,profile_id,account_id,accounts`);
    if (!r.ok) throw Object.assign(new Error('store'), { code: 'unavailable', status: 503 });
    return (r.data || [])[0] || null;
  },
  async put(userId, f) {
    const row = { ...f, updated_at: new Date().toISOString() };
    // Only a new sign-in brings tokens, and a row can't be made without them: anything else updates.
    const r = f.tokens && f.accounts
      ? await sbRest('POST', 'supplier_connections?on_conflict=user_id,supplier', { user_id: userId, supplier: 'qxo', ...row }, 'resolution=merge-duplicates,return=minimal')
      : await sbRest('PATCH', `supplier_connections?user_id=eq.${userId}&supplier=eq.qxo`, row, 'return=minimal');
    if (!r.ok) throw Object.assign(new Error('store'), { code: 'unavailable', status: 503 });
  },
  async del(userId) { await sbRest('DELETE', `supplier_connections?user_id=eq.${userId}&supplier=eq.qxo`); }
};
const QXO = require('./lib/qxo').createQxo({
  clientId: process.env.QXO_CLIENT_ID,
  redirectUri: process.env.QXO_REDIRECT_URI || 'https://even-production.up.railway.app/api/suppliers/qxo/callback',
  env: process.env.QXO_ENV === 'production' ? 'production' : 'uat',
  secret: process.env.SUPABASE_SERVICE_ROLE_KEY, store: qxoStore
});
const APP_URL = 'https://even-os.com';
async function qxoAllowed(userId) {
  if (!QXO.on) return false;
  const u = ((await sbRest('GET', `users?id=eq.${userId}&select=is_internal`)).data || [])[0];
  return !!(u && u.is_internal === true);
}
// Every route but the callback: signed in, allowed, errors as a plain code.
const qxoRoute = fn => async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  try {
    if (!(await qxoAllowed(ident.user.id))) return res.status(404).json({ error: { code: 'not_available' } });
    if (!usage().rateOk(ident.ipHash, 'event')) return res.status(429).json({ error: { code: 'rate_limited' } });
    res.json(await fn(ident.user.id, req) || { ok: true });
  } catch (e) {
    if (!e.code || !e.status) logError('qxo', e.message, null);
    else if (e.status >= 500) logError('qxo', e.code, null);
    // QXO support needs the trace ID and the time. No prices or account details in here.
    if (e.trace !== undefined) logError('qxo', `${e.code} ${e.qxo} trace=${e.trace} at=${e.at} ${e.detail}`, null);
    res.status(e.status || 500).json({ error: { code: e.status ? e.code : 'unavailable', ...(e.detail ? { detail: e.detail } : {}), ...(e.trace && QXO.env !== 'production' ? { trace: e.trace, at: e.at } : {}) } });
  }
};
app.get('/api/suppliers/qxo', async (req, res) => {
  const ident = await signedInUser(req, res); if (!ident) return;
  try {
    if (!(await qxoAllowed(ident.user.id))) return res.json({ available: false });
    res.json({ available: true, test: QXO.env !== 'production', ...(await QXO.status(ident.user.id)) });
  } catch (e) { res.status(503).json({ error: { code: 'unavailable' } }); }
});
app.post('/api/suppliers/qxo/start', qxoRoute(async (id, req) => {
  // They checked the box: which supplier, when, and which version of our terms.
  const v = clip((req.body || {}).agree, 10);
  if (/^\d{4}-\d\d-\d\d$/.test(v)) {
    const r = await sbRest('POST', 'supplier_agreements', { user_id: id, supplier: 'qxo', terms_version: v }, 'return=minimal');
    if (!r.ok) throw Object.assign(new Error('store'), { code: 'unavailable', status: 503 });
  }
  return { url: QXO.start(id) };
}));
app.get('/api/suppliers/qxo/callback', async (req, res) => {
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
  try {
    if (!QXO.on) throw Object.assign(new Error('off'), { code: 'off', status: 404 });
    const q = req.query, one = v => (typeof v === 'string' ? v : '');
    const ticket = await QXO.callback({ code: one(q.code), state: one(q.state), error: one(q.error) });
    res.redirect(303, `${APP_URL}/?qxo=connect#qt=${ticket}`);
  } catch (e) {
    if (e.code !== 'cancelled' && e.code !== 'expired') logError('qxo', 'callback_' + (e.code || e.message), null);
    res.redirect(303, `${APP_URL}/?qxo=${e.code === 'cancelled' ? 'stopped' : 'error'}`);
  }
});
app.post('/api/suppliers/qxo/finish', qxoRoute((id, req) => QXO.finish(id, (req.body || {}).ticket)));
app.put('/api/suppliers/qxo/account', qxoRoute((id, req) => QXO.pickAccount(id, (req.body || {}).account_id)));
app.post('/api/suppliers/qxo/prices', qxoRoute(async (id, req) => ({ prices: await QXO.prices(id, Array.isArray((req.body || {}).items) ? req.body.items.slice(0, 60) : []) })));
app.get('/api/suppliers/qxo/search', qxoRoute(async (id, req) => ({ result: await QXO.search(id, clip(req.query.q, 100), req.query.page) })));
app.post('/api/suppliers/qxo/match', qxoRoute(async (id, req) => {
  const lines = (Array.isArray((req.body || {}).lines) ? req.body.lines : []).slice(0, 80).map(l => ({ description: clip(l && l.description, 200), qty: Number(l && l.qty) || 0, unit: clip(l && l.unit, 40) }));
  return { lines: await require('./lib/qxo-map').matchLines(lines, items => QXO.prices(id, items)) };
}));
// A cart at QXO: the contractor reviews and pays on QXO's page. We keep which cart it is, never a price.
app.post('/api/suppliers/qxo/cart', qxoRoute(async (id, req) => {
  const b = req.body || {}, c = await QXO.createCart(id, b), now = new Date().toISOString();
  const r = await sbRest('POST', 'supplier_carts?on_conflict=id', { id: b.uuid, user_id: id, supplier: 'qxo', env: QXO.env, account_id: c.accountId, cart_id: c.id, job_name: clip(b.name, 120) || null, line_count: c.lines.length, status: c.status, order_number: c.orderNumber || null, updated_at: now }, 'resolution=merge-duplicates,return=minimal');
  if (!r.ok) logError('qxo', 'cart_store_' + r.status, null);
  return { cart_id: c.id, pay: c.paymentUrl, check: c.check };
}));
app.post('/api/suppliers/qxo/cart/confirm', qxoRoute(async (id, req) => {
  const cid = clip((req.body || {}).cart_id, 80);
  const row = /^[\w-]{1,80}$/.test(cid) ? ((await sbRest('GET', `supplier_carts?user_id=eq.${id}&cart_id=eq.${cid}&select=id,account_id,job_name`)).data || [])[0] : null;
  if (!row) throw Object.assign(new Error('none'), { code: 'not_found', status: 404 });
  const c = await QXO.cart(id, cid, row.account_id);
  await sbRest('PATCH', `supplier_carts?id=eq.${row.id}&user_id=eq.${id}`, { status: c.status, order_number: c.orderNumber || null, updated_at: new Date().toISOString() }, 'return=minimal');
  return { status: c.status, order: c.orderNumber, pay: c.status === 'Draft' ? c.paymentUrl : '', job: row.job_name || '' };
}));
// Test mode only: one search per call, saved without prices to the private
// crm_settings table so the item map comes from real QXO results.
const { CHECK_TERMS, CHECK_PRICES, dropPrices } = require('./lib/qxo');
app.post('/api/suppliers/qxo/check', qxoRoute(async (id, req) => {
  if (QXO.env === 'production') throw Object.assign(new Error('off'), { code: 'not_available', status: 404 });
  const i = parseInt((req.body || {}).i, 10);
  if (i === -1) return { prices: await QXO.prices(id, CHECK_PRICES), total: CHECK_TERMS.length };
  const term = CHECK_TERMS[i];
  if (!term) throw Object.assign(new Error('bad'), { code: 'bad_request', status: 400 });
  const result = dropPrices(await QXO.search(id, term));
  const r = await sbRest('POST', 'crm_settings?on_conflict=key', { key: `qxo_check_${i}`, value: { term, result }, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
  if (!r.ok) throw Object.assign(new Error('store'), { code: 'unavailable', status: 503 });
  return { term };
}));
app.delete('/api/suppliers/qxo', qxoRoute(id => QXO.disconnect(id)));

// ─── Supplier signup page (even-os.com/suppliers, founder 2026-10-15) ────────
// A supply house sends its contractor price sheet; no account. The file goes to
// the PRIVATE bucket supplier-sheets, the details to supplier_signups (server
// only), and the founder gets an email. The founder's address is read from
// Railway (FOUNDER_EMAIL, else REPLY_TO_EMAIL), never written in this repo.
// Sender: NOTIFY_FROM_EMAIL once even-os.com is verified in Resend; until then
// Resend's own test sender, which only delivers to the Resend account's email.
const founderEmail = () => process.env.FOUNDER_EMAIL || process.env.REPLY_TO_EMAIL || '';
const notifyFrom = () => process.env.NOTIFY_FROM_EMAIL || 'Even <onboarding@resend.dev>';
async function emailFounder(subject, text, attachment) {
  if (!process.env.RESEND_API_KEY || !founderEmail()) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
      body: JSON.stringify({ from: notifyFrom(), to: [founderEmail()], subject, text, ...(attachment ? { attachments: [attachment] } : {}) }) });
    if (!r.ok) logError('email', 'founder_resend_' + r.status + ' ' + (await r.text()).slice(0, 300), null);
    return r.ok;
  } catch (e) { logError('email', e.message, null); return false; }
}
const SHEET_TYPES = { pdf: 'application/pdf', csv: 'text/csv', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
const SHEET_MAX_BYTES = 10 * 1024 * 1024;
const SUPPLIER_COUNTIES = ['Miami-Dade', 'Broward', 'Palm Beach', 'Other'];
const SUPPLIER_TRADES = ['Roofing', 'Electrical', 'Plumbing', 'HVAC', 'Lumber and framing', 'Drywall', 'Flooring and tile', 'Concrete', 'Windows and doors', 'Pools', 'Landscaping and irrigation', 'Other'];
const supplierIpDay = new Map();
app.post('/api/supplier-signup', async (req, res) => {
  if (!appOnly(req, res)) return;
  const U = usage(); const ident = await U.identify(req);
  const k = ident.ipHash + ':' + new Date().toISOString().slice(0, 10);
  const n = (supplierIpDay.get(k) || 0) + 1; supplierIpDay.set(k, n);
  if (!U.rateOk(ident.ipHash, 'quote') || n > 10) return res.status(429).json({ error: { code: 'rate_limited' } });
  const b = req.body || {};
  if (clip(b.website, 200)) return res.json({ ok: true });   // honeypot
  const row = {
    company: clip(b.company, 120), contact_name: clip(b.contact_name, 100), phone: clip(b.phone, 40), email: clip(b.email, 200).toLowerCase(),
    counties: (Array.isArray(b.counties) ? b.counties : []).filter(x => SUPPLIER_COUNTIES.includes(x)),
    trades: (Array.isArray(b.trades) ? b.trades : []).filter(x => SUPPLIER_TRADES.includes(x)),
    note: clipText(b.note, 1000), lang: b.lang === 'es' ? 'es' : 'en'
  };
  const bad = [];
  if (!row.company) bad.push('company');
  if (!row.phone && !row.email) bad.push('contact');
  if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(row.email)) bad.push('email');
  let file = null;
  if (b.file && b.file.data) {
    const name = clip(b.file.name, 120).replace(/[^\w.\- ]+/g, '_') || 'price-sheet';
    const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
    const buf = Buffer.from(String(b.file.data), 'base64');
    if (!ext || !SHEET_TYPES[ext]) bad.push('file_type');
    else if (!buf.length || buf.length > SHEET_MAX_BYTES) bad.push('file_size');
    else file = { name, ext, type: SHEET_TYPES[ext], buf };
  } else bad.push('file');
  if (bad.length) return res.status(400).json({ error: { code: 'invalid', fields: bad } });
  const sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!sk) return res.status(503).json({ error: { code: 'unavailable' } });
  const objPath = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}-${file.name.replace(/\s+/g, '-')}`;
  try {
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/supplier-sheets/${encodeURI(objPath)}`, {
      method: 'POST', headers: { apikey: sk, Authorization: `Bearer ${sk}`, 'Content-Type': file.type, 'x-upsert': 'false' }, body: file.buf });
    if (!up.ok) { logError('supplier_signup', 'upload_' + up.status, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  } catch (e) { logError('supplier_signup', e.message, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  const ins = await sbRest('POST', 'supplier_signups', { ...row, file_path: objPath, file_name: file.name, file_type: file.type, file_size: file.buf.length }, 'return=representation');
  if (!ins.ok || !ins.data?.[0]) { logError('supplier_signup', 'insert_' + ins.status, null); return res.status(500).json({ error: { code: 'unavailable' } }); }
  res.json({ ok: true });
  // After the answer: a 7-day private link + the file itself to the founder.
  (async () => {
    let link = '';
    try {
      const sg = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/supplier-sheets/${encodeURI(objPath)}`, { method: 'POST', headers: { apikey: sk, Authorization: `Bearer ${sk}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 7 * 86400 }) });
      const j = sg.ok ? await sg.json() : null;
      if (j && (j.signedURL || j.signedUrl)) link = `${SUPABASE_URL}/storage/v1${j.signedURL || j.signedUrl}`;
    } catch (e) {}
    const text = [`New supplier price sheet from even-os.com/suppliers (${row.lang.toUpperCase()})`, '',
      `Company: ${row.company}`, `Contact: ${row.contact_name || '-'}`, `Phone: ${row.phone || '-'}`, `Email: ${row.email || '-'}`,
      `Counties: ${row.counties.join(', ') || '-'}`, `Trades: ${row.trades.join(', ') || '-'}`, `Note: ${row.note || '-'}`, '',
      `File: ${file.name} (${Math.round(file.buf.length / 1024)} KB), attached.`, link ? `Private link (7 days): ${link}` : 'Private link: not available, the file is in Supabase bucket supplier-sheets.',
      `Supabase row: supplier_signups ${ins.data[0].id}`].join('\n');
    const ok = await emailFounder(`New supplier price sheet: ${row.company}`, text, file.buf.length <= 7 * 1024 * 1024 ? { filename: file.name, content: file.buf.toString('base64') } : null);
    if (ok) sbRest('PATCH', `supplier_signups?id=eq.${ins.data[0].id}`, { emailed: true }, 'return=minimal');
  })().catch(() => {});
});

// ─── Client-side error reporting ──────────────────────────────────────────────
app.post('/api/log-error', async (req, res) => {
  const { message, stack, url, context } = req.body || {};
  if (!message) return res.status(400).json({ error: 'message is required' });
  await logError('client', String(message).slice(0, 2000), { stack: stack ? String(stack).slice(0, 2000) : null, url, ...context });
  res.json({ ok: true });
});

// ─── Start server ─────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Even proxy running on port ${PORT}`));
