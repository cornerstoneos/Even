// Two kinds of links the app hands out (founder 2026-12-26):
// - preview quote page (/p/<token>): what a contractor's quote page would look like with
//   his name on it. Never takes real requests; "Make this mine" turns it on.
// - proposal approval (/a/<token>): the client reads the proposal and approves it.
// Pure helpers only; the routes live in server.js.
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const list = (v, n, len) => (Array.isArray(v) ? v : []).slice(0, n).map(x => clip(x, len)).filter(Boolean);

// The CRM's trade is free text ("HVAC, Refrigeration, Building Controls").
const TRADE_RX = [['Roofing', /roof/i], ['Electrical', /electric/i], ['Plumbing', /plumb|septic/i], ['HVAC', /hvac|air cond|\ba\/?c\b|cooling|refriger|mechanical/i], ['Pools', /pool/i], ['Landscaping', /landscap|irrigat|lawn|sod/i],
  ['Fence', /fenc/i], ['Painting', /paint|waterproof/i], ['Concrete', /concrete|paver|paving|mason/i], ['Flooring', /floor|tile/i], ['Siding', /siding|stucco/i], ['Decks', /deck/i], ['Framing', /fram|drywall|carpent/i], ['Remodeling', /remodel|renovat|kitchen|bath/i], ['General Contractor', /general|\bgc\b|builder|construction/i]];
function tradesFrom(text) { const t = TRADE_RX.filter(([, rx]) => rx.test(String(text || ''))).map(([n]) => n).slice(0, 4); return t.length ? t : ['General Contractor']; }

function slugify(name) {
  const s = String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/\b(llc|inc|corp|co)\b\.?/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34).replace(/-+$/, '');
  return s.length >= 3 ? s : '';
}

// Only the fields the approval page prints, cut to size. Anything else sent is dropped.
function cleanProposal(p) {
  if (!p || typeof p !== 'object') return null;
  const price = Number(p.price);
  const out = {
    lang: p.lang === 'es' ? 'es' : 'en', company: clip(p.company, 120), phone: clip(p.phone, 40), email: clip(p.email, 200), license: clip(p.license, 60), number: clip(p.number, 40), date: clip(p.date, 60),
    client: clip(p.client, 120), job: clip(p.job, 300), place: clip(p.place, 200), note: clip(p.note, 1000), lumpText: p.lump ? clip(p.lumpText, 200) : '',
    scopeRows: (Array.isArray(p.scopeRows) ? p.scopeRows : []).slice(0, 40).map(r => ({ category: clip(r && r.category, 80), items: list(r && r.items, 80, 400) })).filter(r => r.items.length),
    exclusions: list(p.exclusions, 20, 400), assumptions: list(p.assumptions, 20, 400), priceText: clip(p.priceText, 40), payment: clip(p.payment, 400), validity: clip(p.validity, 200),
    // Left-out items the contractor chose to show with a price.
    adds: (Array.isArray(p.adds) ? p.adds : []).slice(0, 20).map(x => ({ t: clip(x && x.t, 400), price: clip(x && x.price, 20) })).filter(x => x.t && /^\$[\d,]+$/.test(x.price)),
    accent: /^#[0-9a-f]{6}$/i.test(String(p.accent || '')) ? p.accent : '#FFB300'
  };
  if (!out.company || !(price > 0) || !/^\$[\d,]+(\.\d\d)?$/.test(out.priceText) || (!out.scopeRows.length && !out.lumpText)) return null;
  return out;
}
module.exports = { tradesFrom, slugify, cleanProposal };
