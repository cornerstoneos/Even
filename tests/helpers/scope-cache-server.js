// Child process for scope-cache.test.js and access.test.js: runs the real
// server.js with Anthropic and the Supabase REST/auth APIs mocked. The fake
// tables live in a JSON file, so a second process (a "restart") sees what the
// first one wrote.
const fs = require('fs');
const DB = process.env.FAKE_DB, LOG = process.env.FAKE_LOG;
process.env.ANTHROPIC_API_KEY = 'test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc-test-key';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
const load = () => (fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB, 'utf8')) : {});
const save = d => fs.writeFileSync(DB, JSON.stringify(d));
const log = l => fs.appendFileSync(LOG, l + '\n');
const table = (d, t) => (d['__' + t] = d['__' + t] || {});
const USERS = { 'tok-free': { id: '11111111-1111-1111-1111-111111111111', email: 'free@example.com' }, 'tok-pro': { id: '22222222-2222-2222-2222-222222222222', email: 'pro@example.com' }, 'tok-pro2': { id: '33333333-3333-3333-3333-333333333333', email: 'pro2@example.com' } };
const real = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
  // Files API (big-plans.test.js): a stored plan set gets an id; deletes are logged.
  if (url.includes('api.anthropic.com/v1/files')) {
    if ((opts.method || 'GET') === 'DELETE') { log('files-delete ' + url.split('/').pop()); return json({ id: url.split('/').pop(), type: 'file_deleted' }); }
    const f = opts.body && opts.body.get ? opts.body.get('file') : null;
    log('files-upload ' + JSON.stringify({ beta: (opts.headers || {})['anthropic-beta'], size: f ? f.size : 0, type: f ? f.type : null }));
    return json({ id: 'file_test' + Math.random().toString(36).slice(2, 12), type: 'file' });
  }
  // The left-out check (left-out.test.js).
  if (url.includes('api.anthropic.com') && String(opts.body).includes('You help a contractor check a price he already built')) {
    log('anthropic-leftout ' + opts.body);
    const t = JSON.stringify({ items: [{ x: 1, needs: '', lineItems: [{ type: 'other', category: 'Drywall', description: 'Patch drywall', qty: 1, unit: 'job', unitCost: 200 }], drops: [] }], open: [] });
    return new Response('data: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } }) + '\n\ndata: ' + JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }) + '\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  // The customer's page in plain words (links.test.js).
  if (url.includes('api.anthropic.com') && String(opts.body).includes('does not know the trade')) {
    log('anthropic-plain ' + opts.body);
    return json({ content: [{ type: 'text', text: JSON.stringify({ title: 'New water heater', summary: 'We install a new 50 gallon water heater.', parts: [{ title: 'Water heater', text: 'A new 50 gallon heater, installed.', w: [1] }], out: [{ x: 1, what: 'Wall repair', note: '' }], know: [] }) }], stop_reason: 'end_turn' });
  }
  // The supply house's prices (supply-loop.test.js).
  if (url.includes('api.anthropic.com') && String(opts.body).includes('asked a supply house to quote')) {
    log('anthropic-supply ' + opts.body);
    const thanks = String(opts.body).includes('Got it, thanks');
    return json({ content: [{ type: 'text', text: JSON.stringify({ items: thanks ? [] : [{ n: 1, price: 12.5, unit: 'each', same_unit: true, in_stock: true, name: 'PVC elbow' }, { n: 2, price: null, in_stock: false }, { n: 9, price: 5, in_stock: true }], extra: 'Good for 30 days' }) }], stop_reason: 'end_turn' });
  }
  // Lead from a photo (lead-photo.test.js): the model "reads" a truck.
  if (url.includes('api.anthropic.com') && String(opts.body).includes("contractor's truck, van, business card")) {
    log('anthropic-leadphoto ' + JSON.parse(opts.body).messages[0].content.filter(c => c.type === 'image').length);
    return json({ content: [{ type: 'text', text: '{"business":"Acme Plumbing LLC","name":null,"trade":"plumbing","phone":"1-954-555-0123","phone2":"305.555.0199","website":"acmeplumbing.com","email":null,"license":"CFC1234567","city":"Davie","slogan_or_services":"Repipes, water heaters","readable":true}' }], stop_reason: 'end_turn' });
  }
  if (url.includes('api.anthropic.com') && fs.existsSync(LOG + '.no-credits')) return json({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }, 400);
  if (url.includes('api.anthropic.com')) {
    log('anthropic');
    { const b = JSON.parse(opts.body); log('req ' + JSON.stringify({ model: b.model, fileDoc: opts.body.includes('"type":"file"'), beta: (opts.headers || {})['anthropic-beta'], fallbacks: b.fallbacks || null, thinking: b.thinking || null, effort: b.output_config?.effort || null })); }
    if (opts.body.includes('REFUSE_ME')) {
      if (JSON.parse(opts.body).stream) return new Response(`data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      return json({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: null } });
    }
    const n = fs.readFileSync(LOG, 'utf8').split('\n').filter(x => x === 'anthropic').length;
    // A partner supply-house row in the prompt (where-i-shop.test.js): the scope buys from it.
    const hRef = /\\nH1 /.test(opts.body) ? ',{"type":"material","ref":"H1","qty":10}' : '';
    const text = `{"projectName":"run${n}","tradeBreakdown":[{"trade":"Plumbing","icon":"x","items":[]}],"questions":[],"lineItems":[{"type":"other","category":"Labor","description":"Mock line","qty":1,"unit":"ea","unitCost":100},{"type":"material","ref":"M1","qty":2},{"type":"labor","ref":"L1","hours":3},{"type":"permit","ref":"P1","qty":0}${hRef}]}`;
    // FAIL_ONCE (walk-away.test.js): the first try is cut off, the next one works.
    if (opts.body.includes('FAIL_ONCE') && !fs.existsSync(LOG + '.failed-once')) {
      fs.writeFileSync(LOG + '.failed-once', '1');
      return new Response(`data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    // SLOW_STREAM (walk-away.test.js): the answer arrives over ~1.2s so a test can close the page mid-build.
    if (JSON.parse(opts.body).stream && opts.body.includes('SLOW_STREAM')) {
      const enc = new TextEncoder(), half = Math.floor(text.length / 2);
      const frame = t => `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })}\n\n`;
      const body = new ReadableStream({ async start(c) {
        c.enqueue(enc.encode(frame(text.slice(0, half)))); await new Promise(r => setTimeout(r, 1200));
        c.enqueue(enc.encode(frame(text.slice(half)) + 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n')); c.close();
      } });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (JSON.parse(opts.body).stream && opts.body.includes('CUT_OFF_STREAM')) {
      return new Response(`data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (JSON.parse(opts.body).stream) {
      const sse = `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text } })}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return json({ content: [{ type: 'text', text: `{"projectName":"run${n}","tradeBreakdown":[{"trade":"Plumbing","icon":"x","items":[]}],"questions":[],"lineItems":[{"type":"other","category":"Labor","description":"Mock line","qty":1,"unit":"ea","unitCost":100},{"type":"material","ref":"M1","qty":2},{"type":"labor","ref":"L1","hours":3},{"type":"permit","ref":"P1","qty":0}]}` }], stop_reason: 'end_turn' });
  }
  // A supply house's reply (supply-loop.test.js). The mail itself is whatever the test put in the db.
  if (url.includes('api.resend.com/emails/receiving/')) {
    const [id, sub] = url.split('/receiving/')[1].split('/'), mail = (load().__inbox || {})[id];
    return !mail ? json({ message: 'not found' }, 404) : sub ? json({ data: (mail.attachments || []).map(a => ({ ...a, download_url: 'https://cdn.resend.app/x/' + a.filename })) }) : json(mail);
  }
  if (url.startsWith('https://cdn.resend.app/')) return new Response(Buffer.from('%PDF-1.4 quote'));
  if (url.includes('api.resend.com') && fs.existsSync(LOG + '.no-email')) return json({ message: 'down' }, 500);
  if (url.includes('api.resend.com')) {
    const b = JSON.parse(opts.body); log('email ' + JSON.stringify({ from: b.from, to: b.to, reply_to: b.reply_to || null, headers: b.headers || null, subject: b.subject, cc: b.cc || null, hasAttachment: !!(b.attachments && b.attachments.length), text: b.text }));
    return json({ id: 'email_test' });
  }
  if (url.includes('/storage/v1/object/sign/')) return json({ signedURL: '/object/sign/supplier-sheets/x?token=t' });
  if (url.includes('/storage/v1/object/')) {
    const d0 = load(); const st = (d0.__storage = d0.__storage || {});
    const p0 = decodeURI(url.split('/storage/v1/object/')[1]);
    const ok = (opts.headers || {}).apikey === 'svc-test-key';
    if (!ok) return json({ error: 'unauthorized' }, 401);
    if (opts.method === 'DELETE') { delete st[p0]; save(d0); return json({ message: 'ok' }); }
    st[p0] = { size: Buffer.from(opts.body).length, type: (opts.headers || {})['Content-Type'] }; save(d0);
    return json({ Key: p0 });
  }
  if (url.includes('/auth/v1/user')) {
    const tok = String((opts.headers || {}).Authorization || '').replace('Bearer ', '');
    return USERS[tok] ? json(USERS[tok]) : json({ msg: 'bad jwt' }, 401);
  }
  const u = new URL(url), m = opts.method || 'GET', d = load();
  const svc = (opts.headers || {}).apikey === 'svc-test-key' ? 'svc' : 'NOKEY';
  if (url.includes('/rest/v1/scope_cache')) {
    const key = (u.searchParams.get('key') || '').replace(/^eq\./, '');
    log(`db ${m} ${svc}`);
    if (m === 'GET') return json(d[key] ? [{ scope: d[key].scope, hits: d[key].hits }] : []);
    if (m === 'POST') { const b = JSON.parse(opts.body); if (!d[b.key]) d[b.key] = { scope: b.scope, hits: 0, bodyKeys: Object.keys(b) }; save(d); return new Response('', { status: 201 }); }
    if (m === 'PATCH') { if (d[key]) { d[key].hits = JSON.parse(opts.body).hits; save(d); } return new Response(null, { status: 204 }); }
    if (m === 'DELETE') { const had = key && d[key] ? [d[key]] : []; if (key) delete d[key]; save(d); return json(had); }
  }
  if (url.includes('/rest/v1/app_usage')) {
    const t = table(d, 'app_usage');
    if (m === 'GET') {
      const keys = (u.searchParams.get('key') || '').replace(/^in\.\(|\)$/g, '').split(',').map(k => k.replace(/^"|"$/g, ''));
      return json(keys.filter(k => t[k]).map(k => ({ key: k, ...t[k] })));
    }
    if (m === 'POST') { for (const r of JSON.parse(opts.body)) t[r.key] = { count: r.count, first_at: r.first_at }; save(d); return new Response('', { status: 201 }); }
  }
  if (url.includes('/rest/v1/users')) {
    const t = table(d, 'users');
    const id = (u.searchParams.get('id') || '').replace(/^eq\./, '');
    if (m === 'GET' && !id && u.searchParams.get('is_pro')) {
      // Win-back list (winback.test.js): not Pro, has an email, not unsubscribed.
      return json(Object.entries(t).map(([k, v]) => ({ id: k, ...v })).filter(r => !r.is_pro && r.email && !r.email_unsub && (!u.searchParams.get('id') || u.searchParams.get('id') === 'eq.' + r.id)));
    }
    if (m === 'GET' && !id && u.searchParams.get('email')) {
      // Stripe webhook email match (access.test.js): payment link with no account id.
      const em = u.searchParams.get('email').replace(/^eq\./, '');
      return json(Object.entries(t).filter(([, v]) => v.email === em).map(([k, v]) => ({ id: k, ...v })));
    }
    if (m === 'GET' && !u.searchParams.get('id')) return json(Object.entries(t).map(([k, v]) => ({ id: k, ...v })));
    if (m === 'GET') return json(t[id] ? [t[id]] : []);
    if (m === 'POST') { const b = JSON.parse(opts.body); if (!t[b.id]) t[b.id] = { estimate_count: 0, is_pro: b.id === USERS['tok-pro'].id }; save(d); return new Response('', { status: 201 }); }
    if (m === 'PATCH' && u.searchParams.get('winback_count')) {
      const want = +u.searchParams.get('winback_count').slice(3);
      if (!t[id] || (t[id].winback_count || 0) !== want || t[id].email_unsub) return json([]);
      Object.assign(t[id], JSON.parse(opts.body)); save(d); return json([{ id, ...t[id] }]);
    }
    if (m === 'PATCH' && u.searchParams.get('welcome_sent_at') === 'is.null') {
      if (!t[id] || t[id].welcome_sent_at) return json([]);
      Object.assign(t[id], JSON.parse(opts.body)); save(d); return json([{ id, ...t[id] }]);
    }
    if (m === 'PATCH') { Object.assign(t[id] = t[id] || {}, JSON.parse(opts.body)); save(d); return new Response(null, { status: 204 }); }
  }
  if (url.includes('/rest/v1/app_events')) {
    const t = (d.__events = d.__events || []);
    if (m === 'GET') { if ((u.searchParams.get('event') || '').startsWith('in.')) return json(+(u.searchParams.get('offset') || 0) ? [] : t); const ids = (u.searchParams.get('user_id') || '').replace(/^in\.\(|\)$/g, '').split(','); return json(t.filter(e => e.event === 'estimate_run' && ids.includes(e.user_id))); }
    t.push(JSON.parse(opts.body)); save(d); return new Response('', { status: 201 });
  }
  // Quote-request link tables (quote-link.test.js). Filters: eq. only, enough for the server's queries.
  const rows = name => (d['__' + name] = d['__' + name] || []);
  const matches = row => [...u.searchParams.entries()].every(([k, v]) => {
    if (['select', 'order', 'limit', 'on_conflict'].includes(k)) return true;
    if (v.startsWith('eq.')) return String(row[k]) === v.slice(3);
    if (v.startsWith('gt.')) return String(row[k]) > v.slice(3);
    if (v.startsWith('lt.')) return String(row[k]) < v.slice(3);
    if (k === 'or') return v.slice(1, -1).split(',').some(c => { const [f, , ...x] = c.split('.'); return String(row[f]) === x.join('.'); });
    if (v === 'is.null') return row[k] == null;
    if (v.startsWith('in.(')) return v.slice(4, -1).split(',').includes(String(row[k]));
    if (/^i?like\./.test(v)) { // PostgREST: * is any text, backslash escapes
      const pat = v.slice(v.indexOf('.') + 1).replace(/\\(.)|\*|[.+?^${}()|[\]\\]/g, (m0, esc) => esc ? '\\' + esc.replace(/\w/, '') + (/\w/.test(esc) ? esc : '') : m0 === '*' ? '.*' : '\\' + m0);
      return new RegExp('^' + pat.replace(/\\(?=_)/g, '') + '$', v[0] === 'i' ? 'i' : '').test(String(row[k] == null ? '' : row[k]));
    }
    return true;
  });
  if (url.includes('/rest/v1/market_data')) {
    const mkt = (u.searchParams.get('market') || '').replace(/^eq\./, '');
    const batch = JSON.parse(fs.readFileSync(require('path').join(__dirname, '..', '..', 'data', 'batches', 'even_master_batch.json'), 'utf8'));
    const m = batch.find(x => x.market === mkt);
    return json(m ? [{ market: m.market, state: m.state, zone: m.zone, materials: m.materials, labor: m.labor, permits: m.permits }] : []);
  }
  // Walk-away builds + push subscriptions (walk-away.test.js). select a->b returns b like PostgREST.
  for (const name of ['bg_builds', 'push_subscriptions']) {
    if (!url.includes('/rest/v1/' + name)) continue;
    const t = rows(name);
    log(`db ${name} ${m} ${svc}`);
    if (svc !== 'svc') return json({ message: 'no key' }, 401);
    if (m === 'GET') {
      const arrows = (u.searchParams.get('select') || '').split(',').filter(x => x.includes('->')).map(x => x.split('->'));
      return json(t.filter(matches).map(r => { const o = { ...r }; for (const [a, b] of arrows) o[b] = r[a] ? r[a][b] : null; return o; }));
    }
    if (m === 'POST') {
      const b = JSON.parse(opts.body);
      if (name === 'push_subscriptions') { const i = t.findIndex(x => x.endpoint === b.endpoint); const row = { id: i >= 0 ? t[i].id : t.length + 1, ...b }; if (i >= 0) t[i] = row; else t.push(row); save(d); return new Response('', { status: 201 }); }
      const now = new Date().toISOString();
      const row = { id: require('crypto').randomUUID(), created_at: now, updated_at: now, result: null, error: null, client_gone: false, notified_at: null, opened_at: null, ...b };
      t.push(row); save(d); return json([row], 201);
    }
    if (m === 'PATCH') { const b = JSON.parse(opts.body); t.filter(matches).forEach(r => Object.assign(r, b)); save(d); return new Response(null, { status: 204 }); }
    if (m === 'DELETE') { d['__' + name] = t.filter(r => !matches(r)); save(d); return new Response(null, { status: 204 }); }
  }
  for (const name of ['contractor_pages', 'quote_requests', 'suppliers', 'partner_prices', 'supplier_signups', 'crm_members', 'crm_leads', 'crm_touches', 'quote_previews', 'proposal_links', 'estimates', 'supply_requests']) {
    if (!url.includes('/rest/v1/' + name)) continue;
    const t = rows(name);
    log(`db ${name} ${m} ${svc}`);
    if (svc !== 'svc') return json({ message: 'no key' }, 401);
    if (m === 'GET') return json(t.filter(matches));
    if (m === 'POST') {
      const b = JSON.parse(opts.body);
      if (name === 'contractor_pages') {
        const clash = t.find(x => x.slug === b.slug && x.user_id !== b.user_id);
        if (clash) return json({ code: '23505', message: 'duplicate key value violates unique constraint' }, 409);
        const i = t.findIndex(x => x.user_id === b.user_id);
        if (i >= 0) t[i] = { ...t[i], ...b }; else t.push(b);
        save(d); return json([t.find(x => x.user_id === b.user_id)], 201);
      }
      const row = { id: require('crypto').randomUUID(), created_at: new Date().toISOString(), draft: null, estimate_id: null, ...b };
      t.push(row); save(d); return json([row], 201);
    }
    if (m === 'PATCH') { const b = JSON.parse(opts.body); t.filter(matches).forEach(r => Object.assign(r, b)); save(d); return new Response(null, { status: 204 }); }
    if (m === 'DELETE' && name === 'supply_requests') { d['__' + name] = t.filter(r => !matches(r)); save(d); return new Response(null, { status: 204 }); }
  }
  if (url.includes('/rest/v1/')) return json([]);
  return real(url, opts);
};
// Web push is never sent for real in tests: the library's send is replaced with a logger.
try { const wp = require('web-push'); wp.sendNotification = async (sub, body) => { if (sub.endpoint.includes('gone')) { const e = new Error('gone'); e.statusCode = 410; throw e; } log('push ' + JSON.stringify({ endpoint: sub.endpoint, body: JSON.parse(body) })); return { statusCode: 201 }; }; } catch (e) {}
require('../../server.js');
