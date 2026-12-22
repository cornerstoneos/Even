// Our roofing material lines -> QXO item numbers. Every item, name and unit below
// came back from QXO's own item search on 2026-12-22 (test account, PA branch).
// Rules:
// - Items are tried in order; the first one the contractor's account has a price for wins.
// - A line that names a brand only matches that brand.
// - `per` converts OUR unit to theirs, only where the pack size is known. Without
//   it the contractor sees the unit price and no line total. Never guess a total.
const I = (item, uom, name, brand) => ({ item, uom, name, brand });
const RULES = [
  { id: 'nails', re: /roofing nail|coil nail/i, items: [
    I('656368', 'CTN', 'TRI-BUILT 1-1/4" ring shank coil roofing nails, 7,200 carton', 'tri-built'), I('12099', 'CTN', 'PrimeSource 1-1/4" coil roofing nails, 7,200 carton', 'primesource')] },
  { id: 'ridgevent', re: /ridge vent/i, per: { lf: 1 / 4 }, items: [I('680389', 'PC', 'TRI-BUILT shingle-over ridge vent, 4 ft', 'tri-built')] },
  { id: 'starter', re: /starter/i, per: { lf: 1 / 105 }, items: [I('606479', 'BDL', 'TRI-BUILT shingle starter, 105 ft bundle', 'tri-built')] },
  { id: 'ridge', re: /\bhips?\b|ridge/i, items: [
    I('859677', 'BDL', 'Owens Corning ProEdge AR hip & ridge', 'owens'), I('729251', 'BDL', 'IKO Hip & Ridge 12', 'iko'), I('730803', 'BDL', 'Atlas Pro-Cut hip & ridge', 'atlas')] },
  { id: 'drip', re: /drip edge/i, per: { lf: 1 / 10, ten: 1 }, items: [
    I('557536', 'PC', 'TRI-BUILT F5 aluminum drip edge, white, 10 ft', 'tri-built'), I('557530', 'PC', 'TRI-BUILT F8 aluminum drip edge, black, 10 ft', 'tri-built')] },
  { id: 'selfadhered', re: /peel|self[- ]?adher|ice (&|and) water/i, items: [
    I('828309', 'RL', 'TRI-BUILT 250HT self-adhered underlayment, 36 in x 66 ft', 'tri-built'), I('560176', 'RL', 'TRI-BUILT high-temp self-adhered underlayment, 36 in x 65 ft', 'tri-built')] },
  { id: 'underlayment', re: /underlayment/i, not: /felt|tile|floor/i, per: { sq: 1 / 10 }, items: [
    I('586865', 'RL', 'TRI-BUILT synthetic underlayment, 10 square roll', 'tri-built'), I('651897', 'RL', 'RhinoRoof U20 synthetic underlayment, 10 square roll', 'rhino')] },
  { id: 'cement', re: /roof(ing)? cement|flashing cement/i, items: [I('560088', '5GL', 'TRI-BUILT plastic roof cement, 5 gal', 'tri-built')] },
  { id: 'boot2', re: /(^|\D)2("|”|-?in|\s+in)[^,]*\b(boot|pipe flashing)/i, per: { ea: 1 }, items: [I('252474', 'EA', 'Mayco 2" lead boot', 'mayco')] },
  { id: 'boot3', re: /(^|\D)3("|”|-?in|\s+in)[^,]*\b(boot|pipe flashing)/i, per: { ea: 1 }, items: [I('252477', 'EA', 'Mayco 3" lead boot', 'mayco')] },
  { id: 'plywood', re: /plywood|\bcdx\b/i, not: /5\/8|3\/4|19\/32|23\/32|fire|treated|clip/i, items: [I('10935', 'PC', 'LP 1/2" CDX fir plywood', 'lp')] },
  { id: 'shingles', re: /shingle/i, not: /tile|3[- ]?tab|three[- ]?tab|cedar|metal|slate/i, per: { sq: 3, bdl: 1 }, items: [
    I('859505', 'BDL', 'GAF Timberline HDZ', 'gaf'), I('383894', 'BDL', 'GAF Timberline Natural Shadow', 'gaf'),
    I('729538', 'BDL', 'Owens Corning Duration', 'owens'), I('450261', 'BDL', 'CertainTeed Landmark', 'certainteed')] }
];
const BRANDS = { gaf: /\bgaf\b|timberline/i, owens: /owens/i, certainteed: /certainteed/i, atlas: /\batlas\b/i, iko: /\biko\b/i, tamko: /tamko/i,
  polyglass: /polyglass/i, apoc: /\bapoc\b/i, 'tri-built': /tri-?built/i, rhino: /rhino/i };

function unitKey(unit, desc) {
  const u = String(unit || '').toLowerCase().replace(/^per\s+/, '').trim();
  if (/^(sq|sqs|square|squares)\b(?!\s*(ft|f|feet|foot))/.test(u)) return 'sq';
  if (/^(bdl|bundle)/.test(u)) return 'bdl';
  if (/^(lf|lin|linear|ft|foot|feet)\b/.test(u)) return 'lf';
  if (/^(ea|each|pc|pcs|piece|pieces|stick)\b/.test(u)) return /\b10\s*('|’|ft|foot)/i.test(desc) ? 'ten' : 'ea';
  return null;
}
function ruleFor(desc) {
  const r = RULES.find(x => x.re.test(desc)); // the first kind it names; a `not` word means no match at all
  if (!r || (r.not && r.not.test(desc))) return null;
  const named = Object.keys(BRANDS).filter(b => BRANDS[b].test(desc));
  const items = named.length ? r.items.filter(i => named.includes(i.brand)) : r.items;
  return items.length ? { rule: r, items } : null;
}
// lines: [{ description, qty, unit }] -> same length, null where QXO has no match or no price.
async function matchLines(lines, getPrices) {
  const hits = lines.map(l => ruleFor(String(l.description || '')));
  const ask = hits.filter(Boolean).flatMap(h => h.items.map(i => ({ item: i.item, uom: i.uom })));
  if (!ask.length) return lines.map(() => null);
  const prices = await getPrices(ask);
  return hits.map((h, n) => {
    if (!h) return null;
    const i = h.items.find(x => prices[x.item] && prices[x.item][x.uom]);
    if (!i) return null;
    const p = prices[i.item][i.uom], out = { item: i.item, name: i.name, uom: i.uom, price: p.price, inStock: p.inStock };
    const d = lines[n].description, k = unitKey(lines[n].unit, String(d)), per = k && h.rule.per && (h.rule.per[k] || (k === 'ten' && h.rule.per.ea));
    const q = Number(lines[n].qty);
    if (per && q > 0) { out.qty = Math.ceil(q * per - 1e-6); out.total = Math.round(out.qty * p.price * 100) / 100; }
    return out;
  });
}
module.exports = { matchLines, ruleFor, unitKey };
