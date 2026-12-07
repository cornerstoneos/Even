// Lead from a photo (founder 2026-12-06): read a truck, van, business card or yard sign
// and return the details for the admin's Add-lead form. Only what is visible on the
// photo; no web lookups. The minimum that makes a lead useful is a name + a phone.
const PROMPT = `These photos show a contractor's truck, van, business card, yard sign or similar.
Read ONLY what is visible. Do not guess or look anything up. If a field is not visible, use null.
Return ONLY this JSON object, nothing else:
{"business": "company name as written", "name": "a person's name if shown", "trade": "plumbing / electrical / HVAC / roofing / general contractor / pool / landscaping / painting / other, from the words on it", "phone": "main phone number", "phone2": "a second number if shown", "website": "", "email": "", "license": "license number(s) as written, e.g. CFC1234567", "city": "city if shown", "slogan_or_services": "short text of services listed", "readable": true}
Set "readable": false if the photo has no business information at all.`;

const clip = (v, n) => (v == null ? null : String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) || null);

function fmtPhone(v) {
  const d = String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : clip(v, 40);
}

// The model's text -> a clean lead object (or null if nothing usable came back).
function parseLead(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o; try { o = JSON.parse(m[0]); } catch (e) { return null; }
  if (!o || typeof o !== 'object') return null;
  const lead = {
    business: clip(o.business, 120), name: clip(o.name, 80), trade: clip(o.trade, 60),
    phone: o.phone ? fmtPhone(o.phone) : null, website: clip(o.website, 160), email: clip(o.email, 120),
    license: clip(o.license, 120), city: clip(o.city, 60)
  };
  const extra = [o.phone2 && 'Other phone: ' + fmtPhone(o.phone2), o.slogan_or_services && 'On the truck: ' + clip(o.slogan_or_services, 240)].filter(Boolean);
  lead.notes = extra.length ? extra.join('. ') : null;
  lead.readable = o.readable !== false && !!(lead.business || lead.phone);
  return lead;
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// Keep at most 4 valid images (base64, under ~5 MB each once decoded).
function cleanImages(list) {
  return (Array.isArray(list) ? list : []).filter(i => i && IMAGE_TYPES.includes(i.media_type) && typeof i.data === 'string'
    && i.data.length > 100 && i.data.length < 7000000 && /^[A-Za-z0-9+/=]+$/.test(i.data.slice(0, 200))).slice(0, 4);
}

module.exports = { PROMPT, parseLead, cleanImages, fmtPhone };
