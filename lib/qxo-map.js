// Our roofing material lines -> QXO item numbers. Every item, name and unit below is
// from QXO's own catalog download and branch files (2026-12-23) or item search (12-22).
// Order: stocked at QXO's South Florida roofing branches first, and among those the ones
// whose QXO standards text names Miami-Dade approval (md); then items for other regions.
// Rules:
// - The first item the contractor's account has a price for wins.
// - A line that names a brand only matches that brand.
// - `per` converts OUR unit to theirs, only where the pack size is known. Without
//   it the contractor sees the unit price and no line total. Never guess a total.
// - md means "QXO's text says so". It is not an NOA check; the app says to confirm.
const I = (item, uom, name, brand, x) => ({ item, uom, name, brand, ...x });
const MD = { md: true };
const RULES = [
  { id: 'nails', re: /roofing nail|coil nail/i, not: /cap nail|stainless|copper/i, items: [
    I('404115', 'CTN', 'PrimeSource 1-1/4" ring shank coil roofing nails, 7,200 carton', 'primesource', MD),
    I('656368', 'CTN', 'TRI-BUILT 1-1/4" ring shank coil roofing nails, 7,200 carton', 'tri-built'), I('12099', 'CTN', 'PrimeSource 1-1/4" coil roofing nails, 7,200 carton', 'primesource')] },
  { id: 'ridgevent', re: /ridge vent/i, per: { lf: 1 / 4 }, items: [
    I('286633', 'PC', 'GAF Cobra Rigid Vent 3, 4 ft', 'gaf', MD), I('680389', 'PC', 'TRI-BUILT shingle-over ridge vent, 4 ft', 'tri-built')] },
  { id: 'starter', re: /starter/i, items: [
    I('353731', 'BDL', 'GAF Pro-Start starter strip', 'gaf', MD),
    I('560384', 'BDL', 'TRI-BUILT shingle starter, 105 ft bundle', 'tri-built', { per: { lf: 1 / 105 } }), I('606479', 'BDL', 'TRI-BUILT perforated starter, 105 ft bundle', 'tri-built', { per: { lf: 1 / 105 } })] },
  { id: 'ridge', re: /\bhips?\b|ridge/i, not: /tile|metal|slate|cedar/i, items: [
    I('652341', 'BDL', 'GAF Seal-A-Ridge, 25 ft bundle', 'gaf', { md: true, per: { lf: 1 / 25 } }),
    I('660592', 'BDL', 'Owens Corning ProEdge hip & ridge, 33.3 ft bundle', 'owens', { md: true, per: { lf: 1 / 33.3 } }),
    I('416454', 'BDL', 'CertainTeed Shadow Ridge', 'certainteed', MD),
    I('729250', 'BDL', 'IKO Hip & Ridge 12, 36.5 ft bundle', 'iko', { md: true, per: { lf: 1 / 36.5 } }),
    I('859677', 'BDL', 'Owens Corning ProEdge AR hip & ridge', 'owens', MD), I('729251', 'BDL', 'IKO Hip & Ridge 12, 36.5 ft bundle', 'iko', { md: true, per: { lf: 1 / 36.5 } }), I('730803', 'BDL', 'Atlas Pro-Cut hip & ridge', 'atlas', MD)] },
  { id: 'drip', re: /drip edge/i, items: [
    I('390399', 'PC', 'East Coast Metals 26 ga 3x3 drip edge, 10 ft', 'eastcoast', { per: { lf: 1 / 10, ten: 1 } }),
    I('859858', 'PC', 'TRI-BUILT galvanized drip edge', 'tri-built'),
    I('557536', 'PC', 'TRI-BUILT F5 aluminum drip edge, white, 10 ft', 'tri-built', { per: { lf: 1 / 10, ten: 1 } }), I('557530', 'PC', 'TRI-BUILT F8 aluminum drip edge, black, 10 ft', 'tri-built', { per: { lf: 1 / 10, ten: 1 } })] },
  { id: 'tileunder', re: /tu[ -]?(plus|max)|\bmts\b|tile underlayment/i, per: { sq: 1 / 2 }, items: [
    I('293756', 'RL', 'Polyglass Polystick TU PLUS, 2 square roll', 'polyglass', MD), I('448387', 'RL', 'Polyglass Polystick TU MAX, 2 square roll', 'polyglass', MD), I('486332', 'RL', 'Polyglass Polystick MTS Plus, 2 square roll', 'polyglass', MD)] },
  { id: 'selfadhered', re: /peel|self[- ]?adher|ice (&|and) water/i, per: { sq: 1 / 2 }, items: [
    I('351259', 'RL', 'Polyglass Polystick IR-Xe, 2 square roll', 'polyglass', MD), I('560514', 'RL', 'TRI-BUILT sand surface self-adhered, 2 square roll', 'tri-built', MD),
    I('537266', 'RL', 'APOC Weather-Armor SB-1, 2 square roll', 'apoc'),
    I('560176', 'RL', 'TRI-BUILT high-temp self-adhered underlayment, 2 square roll', 'tri-built', MD), I('828309', 'RL', 'TRI-BUILT 250HT self-adhered underlayment, 36 in x 66 ft', 'tri-built')] },
  { id: 'felt30', re: /#?\s*30\b.*felt|felt.*#?\s*30\b/i, per: { sq: 1 / 2 }, items: [
    I('560076', 'RL', 'TRI-BUILT #30 ASTM D226 felt, 216 sq ft roll', 'tri-built'), I('30289', 'RL', 'TAMKO No. 30 felt, 2 square roll', 'tamko')] },
  { id: 'underlayment', re: /underlayment/i, not: /felt|tile|floor/i, per: { sq: 1 / 10 }, items: [
    I('651897', 'RL', 'RhinoRoof U20 synthetic underlayment, 10 square roll', 'rhino', MD), I('586865', 'RL', 'TRI-BUILT synthetic underlayment, 10 square roll', 'tri-built', MD)] },
  { id: 'tileadhesive', re: /tile (bond|adhesive|foam)|roof tile adhesive/i, not: /floor|ceramic|porcelain|thinset/i, items: [I('480724', 'KIT', 'DOW Tile Bond kit, 23 lb', 'dow', MD)] },
  { id: 'cement', re: /roof(ing)? cement|flashing cement/i, items: [
    I('397723', '5GL', 'Polyglass PG 400 plastic roof cement, 5 gal', 'polyglass', MD), I('569818', '5GL', 'TRI-BUILT wet/dry plastic roof cement, 5 gal', 'tri-built'), I('560088', '5GL', 'TRI-BUILT plastic roof cement, 5 gal', 'tri-built')] },
  // No lead pipe boots at the South Florida branches in the 12-23 files: these are other-region items.
  { id: 'boot2', re: /(^|\D)2("|”|-?in|\s+in)[^,]*\b(boot|pipe flashing)/i, per: { ea: 1 }, items: [I('252474', 'EA', 'Mayco 2" lead boot', 'mayco')] },
  { id: 'boot3', re: /(^|\D)3("|”|-?in|\s+in)[^,]*\b(boot|pipe flashing)/i, per: { ea: 1 }, items: [I('252477', 'EA', 'Mayco 3" lead boot', 'mayco')] },
  { id: 'plywood58', re: /(5\/8|19\/32).*(plywood|\bcdx\b)|(plywood|\bcdx\b).*(5\/8|19\/32)/i, not: /fire|treated|clip|tongue|t&g/i, per: { ea: 1 }, items: [I('10940', 'PC', 'LP 19/32" CDX plywood', 'lp')] },
  { id: 'plywood', re: /plywood|\bcdx\b/i, not: /3\/4|23\/32|fire|treated|clip/i, per: { ea: 1 }, items: [I('10935', 'PC', 'LP 1/2" CDX fir plywood', 'lp')] },
  { id: 'shingles', re: /shingle/i, not: /tile|3[- ]?tab|three[- ]?tab|cedar|metal|slate/i, per: { sq: 3, bdl: 1 }, items: [
    I('756597', 'BDL', 'GAF Timberline HDZ', 'gaf', MD), I('363743', 'BDL', 'CertainTeed Landmark', 'certainteed', MD),
    I('710118', 'BDL', 'TAMKO Titan XT', 'tamko', MD), I('729529', 'BDL', 'Owens Corning Duration', 'owens'),
    I('859505', 'BDL', 'GAF Timberline HDZ', 'gaf', MD), I('383894', 'BDL', 'GAF Timberline Natural Shadow', 'gaf', MD),
    I('729538', 'BDL', 'Owens Corning Duration', 'owens'), I('450261', 'BDL', 'CertainTeed Landmark', 'certainteed', MD)] }
];
const BRANDS = { gaf: /\bgaf\b|timberline/i, owens: /owens/i, certainteed: /certainteed/i, atlas: /\batlas\b/i, iko: /\biko\b/i, tamko: /tamko/i,
  polyglass: /polyglass|polystick/i, apoc: /\bapoc\b/i, 'tri-built': /tri-?built/i, rhino: /rhino/i };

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
    const p = prices[i.item][i.uom], out = { item: i.item, name: i.name, uom: i.uom, price: p.price, inStock: p.inStock, ...(i.md ? { md: true } : {}) };
    const d = lines[n].description, k = unitKey(lines[n].unit, String(d)), P = i.per || h.rule.per, per = k && P && (P[k] || (k === 'ten' && P.ea));
    const q = Number(lines[n].qty);
    if (per && q > 0) { out.qty = Math.ceil(q * per - 1e-6); out.total = Math.round(out.qty * p.price * 100) / 100; }
    return out;
  });
}
module.exports = { matchLines, ruleFor, unitKey };
