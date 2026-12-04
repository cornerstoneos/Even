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
  + fn('tieredPer1000Fee') + fn('percentOverThreshold') + fn('permitBracketRow') + fn('computePermitFee') + ';return {computePermitFee};')();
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

console.log('\n=== Roofing core-fee pattern ===');
const core = JSON.parse(fs.readFileSync(path.join(root, 'data', 'permit_core_fees.json'), 'utf8'));
const roof = new RegExp(core.trades.roofing, 'i');
for (const w of ['Re-roof, residential', 'Reroof', 'Roofing permit', 'Roof structure, residential'])
  check(`"${w}" counts as roofing`, roof.test(w));
for (const w of ['Flooring - Interior or Exterior (Waterproofing) Condominium Unit', 'Waiver — Proof Taxes/Fees/Fines Not Delinquent', 'Floodplain - Certificate of Completion (Flood Proofing)'])
  check(`"${w}" does NOT count as roofing`, !roof.test(w));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
