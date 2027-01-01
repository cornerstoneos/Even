// The left-out check (founder 2027-01-01). Before a proposal goes out the contractor sees
// everything his price leaves out, what each one would add, and the questions nobody had
// an answer to yet ("who buys the lights?"). The model only says what work and parts an
// item needs; code prices them with the same engine as the estimate. Contractor only.
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const num = v => (Number.isFinite(+v) ? +v : 0);
const BASE = '__rest_of_job';

// What the browser sends, cut to size. mode: review (everything) | price (one item, with the
// size he typed) | decide (one open question, one answer).
function cleanRequest(b) {
  if (!b || typeof b !== 'object' || !['review', 'price', 'decide'].includes(b.mode)) return null;
  const arr = (v, n) => (Array.isArray(v) ? v : []).slice(0, n);
  const out = { mode: b.mode, lang: b.lang === 'es' ? 'es' : 'en', trade: clip(b.trade, 80), location: clip(b.location, 160), projtype: clip(b.projtype, 80), sqft: clip(b.sqft, 20), scope: clip(b.scope, 4000),
    marketAdj: ['aggressive', 'premium'].includes(b.marketAdj) ? b.marketAdj : 'standard',
    laborRate: b.labor && b.labor.mode === 'own' && num(b.labor.rate) > 0 && num(b.labor.rate) < 1000 ? num(b.labor.rate) : null,
    laborMult: b.labor && num(b.labor.mult) > 0 ? num(b.labor.mult) : null,
    lines: arr(b.lines, 120).map(l => ({ n: Math.max(0, parseInt(l && l.n, 10) || 0), category: clip(l && l.category, 60), description: clip(l && l.description, 300), qty: num(l && l.qty), unit: clip(l && l.unit, 20), total: Math.max(0, num(l && l.total)) })).filter(l => l.description),
    conditions: arr(b.conditions, 20).map(t => clip(t, 400)).filter(Boolean),
    items: arr(b.items, 20).map(x => ({ text: clip(x && x.text, 400), detail: clip(x && x.detail, 200) })).filter(x => x.text),
    open: arr(b.open, 12).map(q => ({ question: clip(q && q.question, 300), options: arr(q && q.options, 8).map(o => clip(o, 120)).filter(Boolean) })).filter(q => q.question && q.options.length),
    question: clip(b.question, 300), answer: clip(b.answer, 200) };
  if (!out.trade || !out.location || !out.lines.length) return null;
  if (b.mode === 'review' && !out.items.length && !out.open.length) return null;
  if (b.mode === 'price' && out.items.length !== 1) return null;
  if (b.mode === 'decide' && (!out.question || !out.answer)) return null;
  return out;
}

const RULES = `You help a contractor check a price he already built. Return ONLY JSON.
You say what work and parts are needed. Code does the pricing, so never write a price for a catalog item.

LINE TYPES for lineItems:
- {"type":"material","ref":"M12","qty":2,"description":"short","description_es":"same in Spanish"} ref from MATERIALS, or S# / H# when one matches. qty in the unit shown, before waste.
- {"type":"labor","ref":"L3","hours":6,"description":"short","description_es":"..."} ref from LABOR = the trade doing the work. hours = total person-hours.
- {"type":"sub","ref":"B1","qty":1,"description":"short","description_es":"..."} the contractor's own sub.
- {"type":"permit","ref":"P4","qty":0,"description":"short","description_es":"..."} only when this work needs a permit that is not already in the price.
- {"type":"other","category":"Materials","description":"short","description_es":"...","qty":1,"unit":"ea","unitCost":50} only for something the catalog does not have. category is one of Materials, Labor, Disposal, Delivery, Equipment Rental, Protection, Cleanup, Inspection, Other, or a trade name. You write unitCost: a normal trade price for a standard grade.
Use a catalog item only when it IS the item. Never repeat work or parts already in IN THE PRICE NOW. Descriptions are short, plain, and never say "estimated". No em dashes.`;

const jobText = (r, lines) => `TRADE: ${r.trade} | LOCATION: ${r.location} | TYPE: ${r.projtype || 'not specified'} | SQFT: ${r.sqft || 'not specified'}
JOB: ${r.scope || 'see the lines'}

IN THE PRICE NOW
${lines.map(l => `N${l.n} [${l.category}] ${l.description} | ${l.qty} ${l.unit}`).join('\n')}

CONDITIONS ON THE PROPOSAL
${r.conditions.map((t, i) => `C${i + 1} ${t}`).join('\n') || 'none'}`;

const ITEM_RULES = `For each X item, give the lineItems it takes to add that whole item to this job. Take counts and sizes from the job, the lines in the price and the conditions.
If the size or count is not there, do not guess: lineItems is [], and "needs" is one short question that would settle it (with "needs_es" in Spanish). If the contractor already answered, use his answer.
If it can't be priced as work (a disclaimer, or something only the owner or the city can do), lineItems is [] and "needs" is "".
"drops" lists the C numbers that stop being true once the item is added.`;

function prompt(r) {
  const job = jobText(r, r.lines);
  if (r.mode === 'decide') return `${job}

A question on this job has now been decided.
Q: ${r.question}
A: ${r.answer}

Say what changes in the price so it matches the answer. "remove" = N numbers that no longer belong. To change an amount, remove that line and add it back with the new amount. "lineItems" = what has to be added. Change nothing the answer does not touch. If the price already matches, both are empty.
"covers" = the X numbers that are no longer left out. "left_out" = if the answer takes something out of the price, one short plain line naming it for the customer, with "left_out_es" in Spanish. Otherwise empty.
"drops" = the C numbers that stop being true.

LEFT OUT OF THE PRICE
${r.items.map((x, i) => `X${i + 1} ${x.text}`).join('\n') || 'none'}

Return ONLY: {"remove":[],"lineItems":[],"drops":[],"covers":[],"left_out":"","left_out_es":""}`;
  return `${job}

LEFT OUT OF THE PRICE
${r.items.map((x, i) => `X${i + 1} ${x.text}${x.detail ? ` (contractor's answer: ${x.detail})` : ''}`).join('\n') || 'none'}

NOT DECIDED YET
${r.open.map((q, i) => `Q${i + 1} ${q.question}\n${q.options.map((o, k) => `  ${k + 1}) ${o}`).join('\n')}`).join('\n') || 'none'}

${ITEM_RULES}
For each Q, "assumes" is the number of the option the price is built on now, or 0 if you can't tell.
Return ONLY: {"items":[{"x":1,"needs":"","needs_es":"","lineItems":[],"drops":[]}],"open":[{"q":1,"assumes":1}]}`;
}

// Prices one set of lines as part of the whole job (the rest of the job rides along as one
// line, so small-job limits and permits that go by job value come out right).
function priceLines(PIPE, lineItems, catalog, s, restTotal) {
  const list = (Array.isArray(lineItems) ? lineItems : []).slice(0, 25).filter(x => x && typeof x === 'object');
  if (!list.length) return [];
  const adj = +s.marketAdj || 1;
  const d = PIPE.priceScope({ lineItems: [{ type: 'other', category: BASE, description: BASE, qty: 1, unit: 'job', unitCost: Math.max(1, restTotal) / adj }, ...list] }, catalog, { ...s, calibration: (s.calibration || []).filter(c => c.category !== BASE) });
  return d.lineItems.filter(l => l.category !== BASE && !l.removed && +l.total > 0);
}

// The model's answer -> what the screen shows. null when it can't be read.
function build(ans, r, PIPE, catalog, s) {
  if (!ans || typeof ans !== 'object') return null;
  const total = ls => ls.reduce((t, l) => t + (+l.total || 0), 0), round = n => Math.round(n * 100) / 100, all = total(r.lines);
  const drops = v => (Array.isArray(v) ? v : []).map(x => r.conditions[parseInt(String(x).replace(/\D/g, ''), 10) - 1]).filter(Boolean);
  const pack = lines => ({ lines, direct: round(total(lines)), guess: total(lines) > 0 && total(lines.filter(l => l.estimated)) > total(lines) / 2 });
  if (r.mode === 'decide') {
    if (!Array.isArray(ans.remove) || !Array.isArray(ans.lineItems)) return null;
    const have = new Set(r.lines.map(l => l.n)), remove = [...new Set(ans.remove.map(x => parseInt(String(x).replace(/\D/g, ''), 10)))].filter(n => have.has(n));
    if (remove.length === r.lines.length) return null; // one answer never empties the job
    const add = pack(priceLines(PIPE, ans.lineItems, catalog, s, all));
    if (ans.lineItems.length && !add.lines.length) return null;
    const out = round(total(r.lines.filter(l => remove.includes(l.n))));
    return { ...add, remove, direct: round(add.direct - out), drops: drops(ans.drops),
      covers: (Array.isArray(ans.covers) ? ans.covers : []).map(x => (r.items[parseInt(String(x).replace(/\D/g, ''), 10) - 1] || {}).text).filter(Boolean), leftOut: remove.length ? clip(r.lang === 'es' && ans.left_out_es ? ans.left_out_es : ans.left_out, 200) : '' };
  }
  const X = new Map((Array.isArray(ans.items) ? ans.items : []).map(x => [parseInt(String(x && x.x).replace(/\D/g, ''), 10), x]));
  const Q = new Map((Array.isArray(ans.open) ? ans.open : []).map(x => [parseInt(String(x && x.q).replace(/\D/g, ''), 10), x]));
  if (r.items.length && !X.size) return null;
  return {
    items: r.items.map((it, i) => { const a = X.get(i + 1) || {}, p = pack(priceLines(PIPE, a.lineItems, catalog, s, all)); return { text: it.text, ...p, needs: p.lines.length ? '' : clip(r.lang === 'es' && a.needs_es ? a.needs_es : a.needs, 200), drops: p.lines.length ? drops(a.drops) : [] }; }),
    open: r.open.map((q, i) => { const n = parseInt((Q.get(i + 1) || {}).assumes, 10); return { question: q.question, assumes: n >= 1 && n <= q.options.length ? n - 1 : -1 }; })
  };
}
module.exports = { RULES, cleanRequest, prompt, priceLines, build };
