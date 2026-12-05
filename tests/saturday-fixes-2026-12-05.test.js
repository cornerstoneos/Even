// Saturday fixes 2026-12-05 (CEO chat): tiered_per_1000 permits (Orlando), Pasco's
// "$45 base + per sq ft" permits, and the roofing core-fee pattern ("Proof" and
// "Waterproofing" no longer count as roofing). Uses the real functions from index.html.
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const check = (n, c, d) => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}\n         ${d || ''}`)); };
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const fn = n => { const i = html.indexOf('function ' + n + '('); return html.slice(i, html.indexOf('\n}', i) + 2); };
const cst = n => { const i = html.indexOf('const ' + n + '='); return html.slice(i, html.indexOf('\n', i) + 1); };
const E = new Function(cst('FLAT_PERMIT_METHOD_RE') + fn('permitBasis') + fn('permitNum') + cst('round2') + fn('permitMoney') + fn('permitBracket')
  + cst('isBasePlusPercent') + cst('permitFirstTierOnly') + cst('isBasePlusPer1000') + cst('isBasePlusPercentOver') + cst('isBasePlusPerSqft')
  + fn('tieredPer1000Fee') + fn('bandsFee') + fn('percentOverThreshold') + fn('permitBracketRow') + fn('computePermitFee') + ';return {computePermitFee};')();
const batch = JSON.parse(fs.readFileSync(path.join(root, 'data', 'batches', 'even_master_batch.json'), 'utf8'));
const mk = n => batch.find(m => m.market === n);
const row = (market, muni, wt) => mk(market).permits.find(r => r.municipality === muni && (r.work_type || '').startsWith(wt));
const fee = (r, v, sqft) => E.computePermitFee(r, v, 0, sqft || 0);

console.log('\n=== tiered_per_1000 (Orlando, Jan 2026 schedules) ===');
const el = row('Orlando', 'City of Orlando FL', 'Electrical Permit Fee');
const me = row('Orlando', 'City of Orlando FL', 'Mechanical Permit Fee');
const fire = row('Orlando', 'City of Orlando FL', 'Fire Alarm');
check(`electrical $30,000 = 66.24 + 11.03 x 24 + 8.28 x 5 = $372.36 (got $${fee(el, 30000).fee})`, fee(el, 30000).fee === 372.36 && fee(el, 30000).approx === false);
check(`electrical $25,000 = 66.24 + 11.03 x 24 = $330.96 (got $${fee(el, 25000).fee})`, fee(el, 25000).fee === 330.96);
check(`electrical $800 = base only $66.24 (got $${fee(el, 800).fee})`, fee(el, 800).fee === 66.24);
check(`electrical $1,001 = 66.24 + 11.03 (fraction of a $1,000) = $77.27 (got $${fee(el, 1001).fee})`, fee(el, 1001).fee === 77.27);
check(`mechanical $30,000 = $372.36 (got $${fee(me, 30000).fee})`, fee(me, 30000).fee === 372.36);
check(`fire $2,500,000 walks all 5 tiers = $18,507.16 (got $${fee(fire, 2500000).fee})`, fee(fire, 2500000).fee === 18507.16);
check(`fire $150,000 = 66.24 + 8.83x24 + 8.28x75 + 8.12x50 = $1,305.16 (got $${fee(fire, 150000).fee})`, fee(fire, 150000).fee === 1305.16);
const allTiered = batch.flatMap(m => m.permits.filter(r => r.method === 'tiered_per_1000'));
check(`every tiered_per_1000 row prices above its base at $30,000 (${allTiered.length} rows)`, allTiered.length > 0 && allTiered.every(r => fee(r, 30000).fee > (+r.min_fee || 0) && fee(r, 30000).approx === false));

console.log('\n=== Pasco: $45 base + per sq ft ===');
const pres = row('Tampa', 'Pasco County FL', 'Building permit, new 1-2 family');
check(`Pasco new house 2,000 sq ft = $45 + $0.08 x 2,000 = $205 (got $${pres && fee(pres, 300000, 2000).fee})`, pres && pres.method === 'base_plus_per_sqft' && fee(pres, 300000, 2000).fee === 205);
const pel = row('Tampa', 'Pasco County FL', 'Electrical permit, new construction');
check(`Pasco electrical 2,000 sq ft = $45 + $0.04 x 2,000 = $125 (was $80) (got $${pel && fee(pel, 0, 2000).fee})`, pel && fee(pel, 0, 2000).fee === 125);
check('no Pasco row is left on the old per_sqft_with_min reading of a "$45 base fee +" rule',
  !mk('Tampa').permits.some(r => /Pasco/.test(r.municipality) && r.method === 'per_sqft_with_min' && /\$45\.00 base/.test(r.notes || '')));

console.log('\n=== South Florida valuation tiers (bands, 2026-12-05) ===');
const sf = (market, muni, wt) => mk(market).permits.find(r => r.municipality === muni && (r.work_type || '').startsWith(wt));
const cgR = sf('Miami-Dade', 'Coral Gables', 'Electrical (Residential)');
check(`Coral Gables residential $30,000 = 2% = $600 (was the $200 minimum) (got $${fee(cgR, 30000).fee})`, fee(cgR, 30000).fee === 600 && fee(cgR, 30000).approx === false);
check(`Coral Gables residential $400,000 = $5,000 + 2.25% x $150,000 = $8,375 (got $${fee(cgR, 400000).fee})`, fee(cgR, 400000).fee === 8375);
check(`Coral Gables residential $5,000 hits the $200 minimum (got $${fee(cgR, 5000).fee})`, fee(cgR, 5000).fee === 200);
const mbR = sf('Miami-Dade', 'Miami Beach', 'Plumbing (Residential');
check(`Miami Beach residential plumbing $20,000 = 1.7% = $340 (got $${fee(mbR, 20000).fee})`, fee(mbR, 20000).fee === 340);
const pz = sf('Broward', 'Pompano Beach', 'Building Permit Fee (with Zoning');
check(`Pompano with zoning $600,000 = $8,000 + 1.45% x $100,000 = $9,450, matching the printed base (got $${fee(pz, 600000).fee})`, fee(pz, 600000).fee === 9450);
check(`Pompano small job $2,000 = 1.65% = $33, minimum $65 (got $${fee(pz, 2000).fee})`, fee(pz, 2000).fee === 65);
const rv = sf('Palm Beach', 'Riviera Beach', 'Building Permit Fee - Tiered');
check(`Riviera Beach $800 = $75, $2,000 = $100, $5,000 = $100 + 2.5% x $2,500 = $162.50 (got ${fee(rv, 800).fee}/${fee(rv, 2000).fee}/${fee(rv, 5000).fee})`, fee(rv, 800).fee === 75 && fee(rv, 2000).fee === 100 && fee(rv, 5000).fee === 162.5);
const wm = sf('Broward', 'Wilton Manors', 'Building Permit - Construction');
check(`Wilton Manors $2,000,000 = printed $21,000 + 1.6% x $750,000 = $33,000 (got $${fee(wm, 2000000).fee})`, fee(wm, 2000000).fee === 33000);
const mdNew = sf('Miami-Dade', 'Miami-Dade County', 'New construction — all other occupancy');
check(`Miami-Dade County new construction 120,000 sq ft = $40,000 + $0.15 x 20,000 = $43,000 (got $${mdNew && fee(mdNew, 0, 120000).fee})`, mdNew && fee(mdNew, 0, 120000).fee === 43000);
const banded = ['Miami-Dade', 'Broward', 'Palm Beach'].flatMap(n => mk(n).permits.filter(r => Array.isArray(r.bands)));
check(`${banded.length} South Florida rows carry bands; each prices above zero at $50,000 or 5,000 sq ft and none is marked approximate`, banded.length === 38 && banded.every(r => { const v = fee(r, 50000, 5000); return v.fee > 0 && v.approx === false; }));

console.log('\n=== Roofing core-fee pattern ===');
const core = JSON.parse(fs.readFileSync(path.join(root, 'data', 'permit_core_fees.json'), 'utf8'));
const roof = new RegExp(core.trades.roofing, 'i');
for (const w of ['Re-roof, residential', 'Reroof', 'Roofing permit', 'Roof structure, residential'])
  check(`"${w}" counts as roofing`, roof.test(w));
for (const w of ['Flooring - Interior or Exterior (Waterproofing) Condominium Unit', 'Waiver — Proof Taxes/Fees/Fines Not Delinquent', 'Floodplain - Certificate of Completion (Flood Proofing)'])
  check(`"${w}" does NOT count as roofing`, !roof.test(w));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
