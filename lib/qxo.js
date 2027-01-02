// QXO (Beacon) account connection: a contractor signs in to their OWN QXO account
// and Even looks up that account's prices live. Spec: developers.qxo.com, read
// 2026-12-22, plus the QXO recap of the same day.
//
// Rules this file holds:
// - Sign-in is OpenID Connect with PKCE. Even never sees the QXO password.
// - Tokens stay on the server, encrypted. They never reach the browser or a log.
// - The Even account that started the sign-in must be the one that finishes it,
//   so nobody can attach their QXO login to someone else's Even account.
// - QXO rotates refresh tokens: always store the newest, one refresh at a time.
// - Prices are never stored. A price of 0, or none, means "no price", never free.
const crypto = require('crypto');

const ENVS = {
  uat: { realm: 'https://identity-uat.qxo.digital/realms/becnus', api: 'https://uat-api.qxo.com' },
  production: { realm: 'https://login.qxo.com/realms/becnus', api: 'https://api.qxo.com' }
};
const TTL = 10 * 60000;
const MAX_PENDING = 2000;
const b64 = b => b.toString('base64url');
const rand = () => b64(crypto.randomBytes(32));
const err = (code, status = 502) => Object.assign(new Error(code), { code, status });

// store: { get(userId) -> row|null, put(userId, fields), del(userId) }
function createQxo({ clientId, redirectUri, env = 'uat', secret, store, fetch: f = fetch, now = Date.now }) {
  const E = ENVS[env] || ENVS.uat;
  const on = !!(clientId && redirectUri && secret);
  const key = secret ? Buffer.from(crypto.hkdfSync('sha256', secret, 'even-supplier-tokens', 'v1', 32)) : null;

  // The user id is bound in, so a token row copied to another account won't open.
  const seal = (userId, obj) => {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(userId));
    const body = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), body].map(b64).join('.');
  };
  const open = (userId, s) => {
    const [iv, tag, body] = String(s).split('.').map(x => Buffer.from(x, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAAD(Buffer.from(userId)); d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString('utf8'));
  };

  // Half-finished sign-ins live in memory only. A restart just means "try again".
  const states = new Map(), tickets = new Map();
  const hold = (map, k, v) => {
    for (const [x, y] of map) if (y.exp < now()) map.delete(x);
    if (map.size >= MAX_PENDING) map.delete(map.keys().next().value);
    map.set(k, { ...v, exp: now() + TTL });
  };
  const take = (map, k) => { const v = map.get(k); map.delete(k); return v && v.exp >= now() ? v : null; };

  async function tokenCall(params) {
    const r = await f(E.realm + '/protocol/openid-connect/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, ...params }).toString(), signal: AbortSignal.timeout(15000)
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.access_token) return { access: d.access_token, refresh: d.refresh_token || params.refresh_token || null, exp: now() + (Number(d.expires_in) || 1800) * 1000 };
    // Only a clear "this sign-in is over" ends the connection. An outage must not.
    throw err(d.error === 'invalid_grant' ? 'reconnect' : 'qxo_unavailable', d.error === 'invalid_grant' ? 409 : 502);
  }

  function start(userId) {
    const state = rand(), verifier = rand();
    hold(states, state, { userId, verifier });
    return E.realm + '/protocol/openid-connect/auth?' + new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: 'openid offline_access', state,
      code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256'
    });
  }

  // QXO sends the browser here. The code lives about a minute, so swap it now, but
  // connect nothing until the signed-in Even user confirms with the ticket (finish).
  async function callback({ code, state, error }) {
    const s = take(states, String(state || ''));
    if (!s) throw err('expired', 400);
    if (error || !code) throw err('cancelled', 400);
    const t = await tokenCall({ grant_type: 'authorization_code', redirect_uri: redirectUri, code: String(code), code_verifier: s.verifier });
    const ticket = rand();
    hold(tickets, ticket, { userId: s.userId, tokens: t });
    return ticket;
  }

  async function getJson(url, access) {
    const r = await f(url, { headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    return { status: r.status, data: await r.json().catch(() => null) };
  }

  async function finish(userId, ticket) {
    const t = take(tickets, String(ticket || ''));
    if (!t) throw err('expired', 400);
    if (t.userId !== userId) throw err('wrong_account', 403);
    const me = await getJson(E.realm + '/protocol/openid-connect/userinfo', t.tokens.access);
    const profileId = me.data && me.data.commercetools_id;
    if (!profileId) throw err('no_profile');
    const a = await getJson(`${E.api}/v1/rest/com/becn/accounts?profileId=${encodeURIComponent(profileId)}`, t.tokens.access);
    const accounts = cleanAccounts(a.data);
    if (!accounts.length) throw err('no_accounts', 409);
    const account_id = accounts.length === 1 ? accounts[0].id : null; // more than one: the contractor picks
    await store.put(userId, { tokens: seal(userId, t.tokens), profile_id: String(profileId), accounts, account_id });
    return { accounts, account_id };
  }

  // One refresh at a time per contractor: two at once would burn the newer token.
  const refreshing = new Map();
  function refresh(userId, tokens) {
    if (refreshing.has(userId)) return refreshing.get(userId);
    const p = (async () => {
      if (!tokens.refresh) { await store.del(userId); throw err('reconnect', 409); }
      try {
        const t = await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh });
        await store.put(userId, { tokens: seal(userId, t) });
        return t;
      } catch (e) { if (e.code === 'reconnect') await store.del(userId); throw e; }
    })().finally(() => refreshing.delete(userId));
    refreshing.set(userId, p);
    return p;
  }

  async function connection(userId) {
    const row = await store.get(userId);
    if (!row) throw err('not_connected', 409);
    let tokens;
    try { tokens = open(userId, row.tokens); } catch (e) { await store.del(userId); throw err('reconnect', 409); }
    return { row, tokens };
  }

  // One call with the contractor's own sign-in; an expired one is renewed once.
  async function withToken(userId, tokens, go) {
    if (tokens.exp - now() < 60000) tokens = await refresh(userId, tokens);
    let r = await go(tokens.access);
    if ([401, 417, 419].includes(r.status)) { tokens = await refresh(userId, tokens); r = await go(tokens.access); }
    return r;
  }

  async function call(userId, path, params) {
    const { row, tokens } = await connection(userId);
    if (!row.account_id) throw err('pick_account', 409);
    const url = `${E.api}${path}?` + new URLSearchParams({ accountId: row.account_id, ...params });
    const r = await withToken(userId, tokens, access => getJson(url, access));
    if (r.status === 429) throw err('slow_down', 429); // never retried here: QXO asks callers to back off
    if (r.status === 403) throw err('not_allowed', 403);
    if (r.status !== 200 || !r.data) throw err('qxo_unavailable');
    return r.data;
  }

  // items: [{ item: '586865', uom: 'RL' }] -> { '586865': { RL: { price: 102.1, inStock: true } } }
  // An item QXO can't price is simply absent. The caller shows "no price".
  async function prices(userId, items) {
    const list = [...new Set((items || []).map(i => {
      const id = String(i.item || ''), u = String(i.uom || '').toUpperCase();
      return /^[A-Za-z0-9]{1,6}$/.test(id) ? id + (/^[A-Z0-9]{1,6}$/.test(u) ? ':' + u : '') : null;
    }).filter(Boolean))];
    if (!list.length) return {};
    const d = await call(userId, '/v2/rest/com/becn/pricing', { skuIds: list.join(',') });
    if (!d.success) {
      const code = ((d.messages || [])[0] || {}).code;
      if (code === 4002) return {};
      throw err(code === 1007 ? 'not_allowed' : 'qxo_unavailable', code === 1007 ? 403 : 502);
    }
    return cleanPrices(d.result);
  }

  const search = (userId, q, page = 1) => call(userId, '/v2/rest/com/becn/itemlist',
    { filter: String(q || '').slice(0, 100), showSkuList: 'true', pageSize: '20', pageNo: String(Math.max(1, Math.min(50, parseInt(page, 10) || 1))) });

  // ── Cart (developer portal, read 2026-12-29). QXO holds it unpaid and returns a page
  // where the contractor reviews and pays. Even never orders and never sees a card.
  // apiSiteId stays out of every call: our client is tied to Even's application (QXO, 12/29).
  const cartErr = r => {
    const m = ((r.data && r.data.messages) || [])[0] || {};
    const c = { 400: 'cart_rejected', 403: 'cart_off', 404: 'cart_gone', 409: 'already_ordered', 429: 'slow_down' }[r.status] || 'qxo_unavailable';
    return Object.assign(err(c, r.status === 404 ? 410 : r.status >= 400 && r.status < 500 ? r.status : 502), { detail: String(m.value || '').slice(0, 200), qxo: m.code || r.status, trace: String((r.data && r.data.traceId) || '').slice(0, 80), at: new Date(now()).toISOString() });
  };
  async function createCart(userId, input) {
    const c = cleanCart(input);
    const { row, tokens } = await connection(userId);
    if (!row.account_id) throw err('pick_account', 409);
    if (c.shipping.shippingMethod === 'P') {
      let a = (row.accounts || []).find(x => x.id === row.account_id);
      if (!a || !a.branchNo) { // connected before branch numbers were kept: read the accounts again
        const r = await withToken(userId, tokens, access => getJson(`${E.api}/v1/rest/com/becn/accounts?profileId=${encodeURIComponent(row.profile_id)}`, access));
        const accounts = cleanAccounts(r.data); a = accounts.find(x => x.id === row.account_id);
        if (a && a.branchNo) await store.put(userId, { accounts }).catch(() => {}); // saved for next time; the order goes on either way
      }
      if (!a || !a.branchNo) throw err('no_branch', 409);
      c.shipping.shippingBranch = a.branchNo;
    }
    const fresh = await connection(userId);
    const body = JSON.stringify({ accountId: row.account_id, paymentFinishedRedirectUrl: 'https://even-os.com/?qxo=cart&c={{ cartId }}', ...c });
    const r = await withToken(userId, fresh.tokens, async access => {
      const x = await f(E.api + '/v2/rest/com/becn/submitCart', { method: 'POST', headers: { Authorization: `Bearer ${access}`, Accept: 'application/json', 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(30000) });
      return { status: x.status, data: await x.json().catch(() => null) };
    });
    const cart = r.status >= 200 && r.status < 300 && readCart(r.data);
    if (!cart || !cart.id || !cart.paymentUrl) throw cartErr(cart ? { ...r, status: 502 } : r);
    return { ...cart, accountId: row.account_id, check: cartMismatch(input.items, c.lineItems, cart.lines) };
  }
  // What really happened, asked of QXO. The address bar the customer came back with proves nothing.
  async function cart(userId, cartId, accountId) {
    const { tokens } = await connection(userId);
    const r = await withToken(userId, tokens, access => getJson(`${E.api}/v2/rest/com/becn/cartDetails?` + new URLSearchParams({ cartId, accountId }), access));
    const c = r.status === 200 && readCart(r.data);
    if (!c || !c.id) throw cartErr(r);
    return c;
  }

  async function status(userId) {
    const row = await store.get(userId);
    return row ? { connected: true, accounts: row.accounts || [], account_id: row.account_id || null } : { connected: false };
  }

  async function pickAccount(userId, id) {
    const row = await store.get(userId);
    if (!row) throw err('not_connected', 409);
    if (!(row.accounts || []).some(a => a.id === String(id))) throw err('bad_account', 400);
    await store.put(userId, { account_id: String(id) });
  }

  async function disconnect(userId) {
    const row = await store.get(userId);
    if (!row) return;
    await store.del(userId);
    // Best effort: tell QXO to end the sign-in too. Ours is already gone either way.
    try {
      const t = open(userId, row.tokens);
      if (t.refresh) await f(E.realm + '/protocol/openid-connect/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, token: t.refresh, token_type_hint: 'refresh_token' }).toString(), signal: AbortSignal.timeout(8000) });
    } catch (e) {}
  }

  return { on, env, start, callback, finish, prices, search, status, pickAccount, disconnect, createCart, cart };
}

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Only what QXO accepts, checked before it leaves. The same item on two lines becomes one.
function cleanCart(i) {
  i = i || {}; const bad = d => { throw Object.assign(err('bad_cart', 400), { detail: d }); }, t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  if (!UUID4.test(i.uuid || '')) bad('uuid');
  const n = new Map();
  for (const x of (Array.isArray(i.items) ? i.items : []).slice(0, 80)) {
    const q = Number(x && x.qty); if (!q) continue;
    if (!/^[A-Za-z0-9]{1,6}$/.test(String(x.item || '')) || !Number.isInteger(q) || q < 0) bad('qty');
    n.set(String(x.item), (n.get(String(x.item)) || 0) + q);
  }
  if (!n.size) bad('empty');
  if ([...n.values()].some(q => q > 99999)) bad('qty');
  const s = i.ship || {}, shipping = { shippingMethod: s.method === 'D' ? 'D' : 'P' };
  if (shipping.shippingMethod === 'D') {
    const a = { address1: t(s.address, 31), city: t(s.city, 26), state: t(s.state, 3).toUpperCase(), postalCode: t(s.zip, 10) };
    if (!a.address1 || a.address1.length > 30 || !a.city || a.city.length > 25 || !/^[A-Z]{2}$/.test(a.state) || !/^\d{5}(-\d{4})?$/.test(a.postalCode)) bad('address');
    shipping.address = a;
  }
  const po = t(i.po, 23); if (po.length > 22) bad('po');
  return { UUID: i.uuid, lineItems: [...n].map(([itemNumber, quantity]) => ({ itemNumber, quantity })), shipping,
    orderName: `${t(i.name, 200) || 'Even order'} ${i.uuid.slice(0, 8)}`, ...(po ? { purchaseOrderNo: po } : {}) };
}
// The pay page must be QXO's own.
const payUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(qxo\.com|qxo\.digital|becn\.com|becn\.digital)$/.test(x.hostname) ? String(u) : ''; } catch (e) { return ''; } };
function readCart(d) {
  const c = d && (d.id ? d : d.result && (d.result.id ? d.result : d.result.cart) || d.cart || d.data);
  if (!c || !c.id) return null;
  return { id: String(c.id).slice(0, 80), status: ['Draft', 'Pending', 'Approved', 'Rejected'].includes(c.status) ? c.status : 'Draft', orderNumber: c.orderNumber ? String(c.orderNumber).slice(0, 40) : '', paymentUrl: payUrl(c.paymentUrl),
    lines: (c.lineItems || []).map(l => ({ ids: [l.productId, l.variant && l.variant.sku, l.variant && l.variant.productNumber].filter(Boolean).map(String), name: String(l.name || (l.variant && l.variant.name) || '').slice(0, 160), qty: Number(l.quantity) || 0, uom: String(l.uom || (l.variant && l.variant.uom) || '').toUpperCase() })) };
}
// QXO's cart takes no unit, so compare the unit it chose with the one the count was made in.
function cartMismatch(items, sent, got) {
  const out = [];
  for (const s of sent) {
    const want = [...new Set((items || []).filter(x => String(x.item) === s.itemNumber && Number(x.qty)).map(x => String(x.uom || '').toUpperCase()).filter(Boolean))], g = got.find(l => l.ids.some(id => id.replace(/^C-0*/i, '') === s.itemNumber || id === s.itemNumber));
    if (!g) out.push({ item: s.itemNumber, why: 'not_seen' });
    else if (g.qty !== s.quantity || (g.uom && want.length && (want.length > 1 || want[0] !== g.uom))) out.push({ item: s.itemNumber, why: 'unit', name: g.name, qty: g.qty, uom: g.uom, sent: s.quantity, want: want.join('/') });
  }
  return out;
}


// Keep only what the account picker shows. Closed or disabled accounts are left out.
function cleanAccounts(d) {
  return ((d && d.accounts) || []).filter(a => a && a.accountLegacyId && !a.isAccountClosed && a.accountEnabled !== false).slice(0, 100).map(a => ({
    id: String(a.accountLegacyId), name: String(a.accountName || '').slice(0, 120),
    branch: String((a.branch && a.branch.branchName) || '').slice(0, 80), branchNo: String((a.branch && a.branch.branchNumber) || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 4), state: String((a.branch && a.branch.address && a.branch.address.state) || '').slice(0, 2),
    prices: a.accountViewPrices !== false
  }));
}

function cleanPrices(result) {
  const out = {}, gone = new Set((result && result.unavailableSkuList) || []);
  for (const [item, units] of Object.entries((result && result.priceInfo) || {})) {
    for (const [uom, v] of Object.entries(units || {})) {
      const price = Number(v);
      if (!(price > 0)) continue; // 0 = no price
      (out[item] = out[item] || {})[uom.toUpperCase()] = { price, inStock: !gone.has(item) };
    }
  }
  return out;
}

// Item check (test mode only): look up each roofing line we use, so the map from
// our lines to QXO item numbers is built from what QXO really returns.
const CHECK_TERMS = ['architectural shingles', 'hip and ridge shingles', 'starter shingles', 'synthetic underlayment',
  'self-adhered underlayment', 'drip edge', 'coil roofing nails', 'ridge vent', 'pipe boot', 'roof cement', 'plywood', 'concrete roof tile'];
// Items QXO's own docs and recap use as pricing examples.
const CHECK_PRICES = [{ item: '413335', uom: 'BDL' }, { item: '586865', uom: 'RL' }, { item: '39596', uom: 'EA' }];

// Prices are never stored: drop anything price-like before a result is saved.
function dropPrices(v) {
  if (Array.isArray(v)) return v.map(dropPrices);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !/price|cost|amount/i.test(k)).map(([k, x]) => [k, dropPrices(x)]));
}

module.exports = { cleanCart, readCart, createQxo, cleanAccounts, cleanPrices, dropPrices, CHECK_TERMS, CHECK_PRICES };
