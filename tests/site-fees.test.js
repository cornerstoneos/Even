// Even OS site fee stack (engineering Stage 1, 2026-12-05): the rule file, the math on rules whose
// formula is printed in their own notes/trigger, and the safety walls (never sealed, nothing stored).
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const check = (n, c, d) => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}\n         ${d || ''}`)); };
const root = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const E = require('../site-fees/engine.js');
const R = JSON.parse(root('data/site_fees/rules.json')).rules;
const rule = id => R.find(r => r.id === id);
const amt = (id, p, c) => E.priceRule(rule(id), p, c).amount;

console.log('\n=== Rule file ===');
check(`${R.length} rules, ids unique`, R.length >= 200 && new Set(R.map(r => r.id)).size === R.length);
check('every rule has a source link, document title and scope', R.every(r => r.source_url && r.doc_title && r.scope && r.scope.kind));
const P = { units: 10, bldg_sqft: 20000, site_acres: 3, site_work_cost: 5e5, utility_cost: 2e5, construction_cost: 4e6, daily_trips: 800, wetland_acres: 0, boat_slips: 0, gpd: 3500, ercs: 10, linear_ft: 250, count: 2, new_impervious_sqft: 40000, disturbed_acres: 3 };
let crash = []; for (const r of R) { try { E.priceRule(r, P, {}); } catch (e) { crash.push(r.id); } }
check('every rule prices or says what it needs, no crash', !crash.length, crash.join(', '));

console.log('\n=== Math matches the printed rule ===');
check('Broward plat review "$1,163 base + $38 per acre", 3 ac = $1,277', amt('BC-PLAT-REVIEW', { site_acres: 3 }) === 1277);
check('Pompano engineering permit 4% of $500,000 = $20,000', amt('PB-ENG-PERMIT', { site_work_cost: 500000 }) === 20000);
check('FDOT connection: 800 daily trips = Category C, $1,000', amt('FDOT-CONN', { daily_trips: 800 }) === 1000);
check('Miami-Dade ROW utility work "$290 for 100 LF + $150 per added 100 LF or fraction", 250 LF = $590', amt('MDC-DTPW-ROW-UTIL', { linear_ft: 250 }) === 590);
check('Miami-Dade admin site plan, 12 ac + 40 units = 2 x $847.09 + 40 x $51.30 = $3,746.18 (above the $1,691.15 minimum)', amt('MDC-RER-ASPR-RES', { site_acres: 12, units: 40 }) === 3746.18);
check('same site plan, 1 ac + 2 units falls to the $1,691.15 minimum', amt('MDC-RER-ASPR-RES', { site_acres: 1, units: 2 }) === 1691.15);
check('WASD water connection $1.39 per gpd x 14,000 = $19,460', amt('MDC-WASD-WATER-CONN', { gpd: 14000 }) === 19460);
const st = { site: { county: 'miami-dade', city: '', utilities: [] }, project: { type: 'residential', units: 40, site_acres: 12, sitePlan: true, newBuilding: true }, picks: { 'MDC-RER-ASPR-RES': { on: true }, 'MDC-RER-SURCHARGE': { on: true } } };
const sur = E.buildStack(R, st).lines.find(l => l.rule.id === 'MDC-RER-SURCHARGE');
check('RER 7.5% surcharge is 7.5% of the checked RER fees ($3,746.18 x 7.5% = $280.96)', sur.price.amount === 280.96, JSON.stringify(sur.price));

console.log('\n=== Round 2 cities (read 2026-12-05) ===');
check('Palm Beach Gardens engineering permit at $300,000: 3% of $20,000 + 2.5% of $80,000 + 2% of $200,000 = $6,600', amt('PBG-ENG-PERMIT', { site_work_cost: 300000 }) === 6600);
check('Palm Beach Gardens engineering permit on $3,000 hits the $150 minimum', amt('PBG-ENG-PERMIT', { site_work_cost: 3000 }) === 150);
check('Hialeah commercial site plan 20,000 sq ft = 20 x $25 = $500, minimum $1,500', amt('HIA-SP-COM', { bldg_sqft: 20000 }) === 1500);
check('Hialeah multi-family site plan 40 units = $2,000', amt('HIA-SP-MF', { units: 40 }) === 2000);
check('Lake Worth Beach water capacity 10 ERU = $36,590', amt('LWB-WATER-CAP', { ercs: 10 }) === 36590);
check('Royal Palm Beach site plan 5 acres = $3,500 + 5 x $300 = $5,000', amt('RPB-SP', { site_acres: 5 }) === 5000);
check('Coral Gables parks impact, 1,401-2,500 sq ft unit x 10 units = $57,740', amt('CG-IMPACT-PARKS', { units: 10 }, { tier: 2 }) === 57740);
check('North Miami 2" turbine water impact, 1 meter = $84,565', amt('NM-WATER-IMPACT', {}, { tier: 5, qty: 1 }) === 84565);
check('new cities appear in the city picker', ['Hialeah', 'Coral Gables', 'North Miami'].every(c => E.citiesFor(R, 'miami-dade').includes(c)) && ['Palm Beach Gardens', 'Lake Worth Beach', 'Royal Palm Beach'].every(c => E.citiesFor(R, 'palm-beach').includes(c)));

console.log('\n=== Round 4 (read 2026-12-28), worked by hand ===');
{
  const run = (county, city, project, picks) => { const s = E.buildStack(R, { site: { county, city, utilities: [] }, project, picks: picks || {} }), f = id => s.lines.find(l => l.rule.id === id);
    return { on: id => f(id).on, st: id => f(id).price.status, amt: id => f(id).price.amount, sum: re => E.round2(s.lines.filter(l => l.on && re.test(l.rule.id) && l.price.amount != null).reduce((a, l) => a + l.price.amount, 0)) }; };
  const nb = { newBuilding: true, connects: true, sitePlan: true };
  let x = run('broward', 'Fort Lauderdale', { ...nb, type: 'mixed', construction_cost: 5000000 });
  check('Fort Lauderdale permit on $5M: 87,500 + 2,600 + 875 + 1,312.50 + 5 + 405 = $92,697.50', x.sum(/^FTLB-/) === 92697.5, String(x.sum(/^FTLB-/)));
  x = run('broward', 'Fort Lauderdale', { ...nb, type: 'mixed', construction_cost: 5000 });
  check('small job: permit minimum $131 and state surcharge minimum $2', x.amt('FTLB-PERMIT') === 131 && x.amt('FTLB-DBPR') === 2);
  x = run('broward', 'Miramar', { ...nb, type: 'mixed', units: 10, bldg_sqft: 4000 });
  check('Miramar mixed site plan, 10 units + 4,000 sq ft = 5,150 + 1,000 + 400', x.amt('MIR-SP-MIX') === 6550 && !x.on('MIR-SP-RES') && !x.on('MIR-SP-NON'));
  x = run('broward', 'Miramar', { ...nb, type: 'residential', units: 40, site_acres: 3, site_work_cost: 500000, ercs: 40 }, { 'MIR-REC': { tier: 1 }, 'MIR-PARKLAND': { tier: 1 } });
  check('Miramar engineering at 3 ac, $500,000: 1,500 + 1,600 + 35,000, then 8% = 3,048', x.amt('MIR-ENG-SCHEM') === 1500 && x.amt('MIR-ENG-FINAL') === 1600 && x.amt('MIR-ENG-PERMIT') === 35000 && x.amt('MIR-ENG-SUR') === 3048);
  check('Miramar impact fees, 40 two-bedroom homes: 29,440 + 22,960 + 35,040 + 55,560, then 3% = 4,290', x.sum(/^MIR-(POLICE|FIRE|REC|PARKLAND)/) === 143000 && x.amt('MIR-IMPACT-ADMIN') === 4290 && !x.on('MIR-POLICE-NON'));
  x = run('broward', 'Miramar', { type: 'nonresidential', sitePlan: true, site_acres: 12, site_work_cost: 100000 });
  check('Miramar steps: 12 ac = 1,500 + the 2 acres over 10 x 100, exactly $100,000 stays at $400', x.amt('MIR-ENG-SCHEM') === 1700 && x.amt('MIR-ENG-FINAL') === 400);
  x = run('broward', '__other', { newBuilding: true, type: 'residential', units: 230 }, { 'BC-SCHOOL': { tier: 9 } });
  check('Broward school fee in any city: 230 high-rise units x $461 = $106,030; not on a non-residential job', x.on('BC-SCHOOL') && x.amt('BC-SCHOOL') === 106030 && !run('broward', 'Hollywood', { newBuilding: true, type: 'nonresidential' }).on('BC-SCHOOL'));
  x = run('miami-dade', 'Miami Beach', { ...nb, type: 'residential', units: 10, bldg_sqft: 100000 }, { 'MB-MOB-HOME': { tier: 0 }, 'MB-WATER': { tier: 3, qty: 1 } });
  check('Miami Beach: design review capped at $40,000, 10 apartments mobility $20,490.20, one 2 inch water meter $13,380', x.amt('MB-DRB') === 40000 && x.amt('MB-MOB-HOME') === 20490.2 && x.amt('MB-WATER') === 13380 && !x.on('MB-COA'));
  const off = c => run('palm-beach', 'West Palm Beach', { ...nb, type: 'nonresidential', bldg_sqft: 10000 }, { 'WPB-MOB-SF': { tier: 0, ...(c ? { col: c } : {}) } });
  check('West Palm Beach never guesses the zone', off().st('WPB-MOB-SF') === 'pick' && off().amt('WPB-MOB-SF') === null);
  check('West Palm Beach office, 10,000 sq ft, west zone = $81,200', off('west').amt('WPB-MOB-SF') === 81200);
  check('West Palm Beach plat, 150 units = 1,236 + 1,235 + 360', run('palm-beach', 'West Palm Beach', { plat: true, units: 150 }).amt('WPB-ENG-PLAT') === 2831);
  x = run('broward', 'Pompano Beach', { ...nb, type: 'nonresidential' }, { 'POM-WATER-CRF': { tier: 3, qty: 2 } });
  check('Pompano, two 2 inch water meters = $10,448, tagged to confirm', x.amt('POM-WATER-CRF') === 10448 && R.find(r => r.id === 'POM-WATER-CRF').status === 'verify');
  check('fees charged on other fees name real rules', R.filter(r => r.of).every(r => r.of.every(id => R.some(y => y.id === id))));
}
console.log('\n=== Fort Lauderdale (read 2026-12-27) + real project hand checks ===');
{
  const ftl = (project, picks) => E.buildStack(R, { site: { county: 'broward', city: 'Fort Lauderdale', utilities: [] }, project, picks: picks || {} });
  const sumFtl = s => E.round2(s.lines.filter(l => l.on && l.rule.id.startsWith('FTL-') && l.price.amount != null).reduce((a, l) => a + l.price.amount, 0));
  // Galt East, UDP-S26037: 230 apartments + 4,000 sq ft commercial. ERCs 230 x 0.805 + 4 x 0.550 = 187.35.
  const galt = ftl({ type: 'mixed', units: 230, bldg_sqft: 4000, ercs: 187.35, sitePlan: true, newBuilding: true, connects: true },
    { 'FTL-SITEPLAN': { tier: 1 }, 'FTL-PARK': { tier: 1 }, 'FTL-ENG-NEW': { tier: 3 }, 'FTL-ENG-SURVEY': { tier: 3 }, 'FTL-CAP-LETTER': { tier: 1 } });
  // water 431,467.05 + sewer 353,716.80 + park 230 x 1,875 = 431,250 + 7,102 + 530 + 3,960 + 1,134 + 2,544
  check('Galt East city fees by hand = $1,231,703.85', sumFtl(galt) === 1231703.85, String(sumFtl(galt)));
  // 3110 SW 8 Ave: 15,980 sq ft maintenance building. Vehicle repair 0.473 x 15.98 = 7.55854 ERCs.
  const sw8 = ftl({ type: 'nonresidential', bldg_sqft: 15980, site_acres: 4.99, ercs: 7.55854, sitePlan: true, newBuilding: true, connects: true },
    { 'FTL-SITEPLAN': { tier: 1 }, 'FTL-ENG-NEW': { tier: 3 }, 'FTL-ENG-SURVEY': { tier: 3 }, 'FTL-CAP-LETTER': { tier: 0 } });
  check('SW 8 Ave city fees by hand: 17,407.32 + 14,270.52 + 7,102 + 530 + 3,960 + 1,134 + 1,018 = $45,421.84', sumFtl(sw8) === 45421.84, String(sumFtl(sw8)));
  check('park fee is not suggested on a non-residential job', !sw8.lines.find(l => l.rule.id === 'FTL-PARK').on);
  check('site plan level is the engineer\'s pick, never guessed', ftl({ sitePlan: true }).lines.find(l => l.rule.id === 'FTL-SITEPLAN').price.status === 'pick');
  check('right-of-way permit prices only the right-of-way work, minimum $127', amt('FTL-ROW-CIVIL', { site_work_cost: 900000 }) === null && amt('FTL-ROW-CIVIL', { row_civil_cost: 100000 }) === 2000 && amt('FTL-ROW-UTIL', { row_utility_cost: 1000 }) === 127);
  check('dewatering 20 working days = $199 + 20 x $32 = $839', amt('FTL-DEWATER', {}, { qty: 20 }) === 839);
  // Pompano, 3305 SE 5 St: 8 townhomes on 0.48 acres.
  const pom = E.buildStack(R, { site: { county: 'broward', city: 'Pompano Beach', utilities: [] }, project: { type: 'residential', units: 8, site_acres: 0.48, sitePlan: true, newBuilding: true }, picks: {} });
  check('Pompano townhomes: 0.48 ac lands on the smallest site plan row ($10,315) and county environmental review is 8 x $55 = $440', pom.lines.find(l => l.rule.id === 'PB-MAJOR-SP').price.amount === 10315 && pom.lines.find(l => l.rule.id === 'BC-ENVREV-27-66' && l.on).price.amount === 440);
}

console.log('\n=== Parcel table ===');
{
  const T = require('../site-fees/parcels.js');
  const rows = [{ name: 'A', use: 'Commercial', acres: '1.00', ex_imp: '10,000', pr_imp: '30,000', pr_perv: '' }, { name: 'B', use: 'Open space', acres: '0.50', ex_imp: '0', pr_imp: '1780', pr_perv: '20000' }];
  const c = T.calc(rows);
  check('1.00 + 0.50 ac = 65,340 sf, impervious 31,780, pervious 13,560 + 20,000', c.total.area === 65340 && c.total.imp === 31780 && c.total.perv === 33560 && !c.issues.length, JSON.stringify(c.issues));
  check('new impervious = proposed less existing = 21,780', c.newImp === 21780);
  check('land use shares add to 100%', Math.abs(c.uses.reduce((a, u) => a + u.share, 0) - 100) < 1e-9);
  check('pervious + impervious that misses the parcel area is flagged', T.calc([{ ...rows[1], pr_perv: '15000' }]).issues.some(x => /16,780 sf, the parcel is 21,780/.test(x)));
  check('a missing number leaves the total blank, never a partial sum', T.calc([rows[0], { name: 'C', use: 'Road', acres: '' }]).total.area === null);
  check('save then open gives the same table back', JSON.stringify(T.fromCsv(T.toCsv(rows))) === JSON.stringify(rows));
  check('text that looks like a formula is saved as text', /'=HYPER/.test(T.toCsv([{ ...rows[0], name: '=HYPERLINK("x")' }])));
  const d = T.diff(rows, [{ ...rows[0], pr_imp: '32000' }, { name: 'C', use: 'Road', acres: '1' }]);
  check('compare shows what changed, was added and was removed', d.length === 3 && d[0].from === '30,000' && d[0].to === '32000' && d[1].kind === 'added' && d[2].kind === 'removed');
  check('30,000 and 30000 are the same number', T.diff(rows, [{ ...rows[0], pr_imp: '30000' }, rows[1]]).length === 0);
  check('parcel table stores and sends nothing', !/fetch\(|localStorage|sessionStorage|POST/.test(root('site-fees/parcels.js')));
}

console.log('\n=== Construction cost + fee proposal ===');
{
  const K = require('../site-fees/cost.js'), F = require('../site-fees/proposal.js'), U = JSON.parse(root('data/site_fees/unit_prices.json'));
  const est = (l, c, set) => K.estimate(l, U.items, c || 'broward', U.areas, set);
  check('every price carries how many contracts it came from', U.items.every(i => !i.prices || Object.values(i.prices).every(p => p.state.contracts > 0 && p.state.price > 0 && (p.use !== 'area' || p.area.contracts >= 3))));
  check('Broward sidewalk uses the local average ($84.73), Miami-Dade its own ($66.91)', est([{ id: 'F0522-1', qty: '100' }]).total > 0 && est([{ id: 'F0522-1', qty: '100' }]).sub === 8473 && est([{ id: 'F0522-1', qty: '100' }], 'miami-dade').sub === 6691);
  const far = est([{ id: 'F0110-1-1', qty: '2' }], 'miami-dade');
  check('Miami-Dade clearing: local $241,840 and state $52,554 are far apart, so the engineer picks', far.open.length === 1 && far.rows[0].from === 'pick' && est([{ id: 'F0110-1-1', qty: '2', use: 'area' }], 'miami-dade').sub === 483680.48);
  check('a single contract is only a reference: hydrant stays open until the engineer uses it', U.items.find(i => i.id === 'O-fire-hydrant-assembly').ref.price === 8000 && est([{ id: 'O-fire-hydrant-assembly', qty: '2' }]).rows[0].amount === null && est([{ id: 'O-fire-hydrant-assembly', qty: '2', price: '8000' }]).rows[0].amount === 16000);
  check('no published price = open line, never a number', est([{ id: 'O-lift-station', qty: '1' }]).rows[0].amount === null);
  const job = est([{ id: 'F0522-1', qty: '100' }, { id: 'O-lift-station', qty: '1', price: '350,000' }], 'broward', { stage: 'siteplan', mobilization: '10', bond: '110' });
  // 8,473 + 350,000 = 358,473; mob 35,847.30; contingency 15% of 394,320.30 = 59,148.05 (rounded); total 453,468.35 (59,148.045 rounds up)
  check('by hand: 358,473 + 10% + 15% = $453,468.35, bond 110% = $498,815.19', job.sub === 358473 && job.mob === 35847.3 && job.contingency === 59148.05 && job.total === 453468.35 && job.bond === 498815.19, JSON.stringify([job.contingency, job.total, job.bond]));
  check('contingency starts at 25 / 15 / 10 by stage, the firm can type over it', est([], 'broward', { stage: 'concept' }).contPct === 25 && est([], 'broward', { stage: 'final' }).contPct === 10 && est([], 'broward', { stage: 'final', contingency: '12' }).contPct === 12);
  check('water and sewer cost only counts once every line is priced', job.utility === 350000 && est([{ id: 'O-lift-station', qty: '1' }]).utility === null);
  check('quantity math: 1,200*1.5*110/2000 = 99', K.qty('1,200*1.5*110/2000') === 99 && K.qty('(10+2)*3') === 36);
  check('quantity refuses anything that is not math', ['alert(1)', '5x', '1/0', '-4', '(2', ''].every(x => K.qty(x) === null));
  const d = K.diff(est([{ id: 'F0522-1', qty: '100' }, { id: 'F0570-1-2', qty: '10' }]), est([{ id: 'F0522-1', qty: '120' }]));
  check('compare: sidewalk +20 SY = +$1,694.60, sod removed', d.lines[0].delta === 1694.6 && d.lines[1].kind === 'removed');
  const p = F.starter(); p.roles[1].rate = '180'; p.roles[3].rate = '110'; p.tasks = p.tasks.slice(0, 2);
  p.tasks[0].hours = ['', '6', '', '10', '']; p.tasks[1].hours = ['', '20', '', '60', '']; p.tasks[1].sub = '3000'; p.markup = '10'; p.roundTo = '100';
  // 6x180 + 10x110 = 2,180 -> 2,200; 20x180 + 60x110 + 3,300 = 13,500
  let r = F.price(p); check('proposal by hand: $2,200 + $13,500 = $15,700', r.tasks[0].fee === 2200 && r.tasks[1].fee === 13500 && r.total === 15700, JSON.stringify(r));
  p.tasks[0].hours[0] = '2'; r = F.price(p); check('hours with no rate = no total, never a partial fee', r.total === null && r.issues[0] === 'Add a rate for Principal');
  check('rates and hours start blank', F.starter().roles.every(x => x.rate === '') && F.starter().tasks.every(t => t.hours.every(h => h === '')));
  const w = root('site-fees/work.js'), doc = w.slice(w.indexOf("$('propdoc').innerHTML"), w.indexOf("document.addEventListener('input'", w.indexOf("$('propdoc').innerHTML")));
  check('the client copy never shows hours, rates or our cost', !/\.hours|\.rate|\.labor|\.cost\b|\.sub\b/.test(doc));
  check('new tabs store and send nothing', !/method:\s*'POST'|localStorage|sessionStorage|supabase/i.test(w + root('site-fees/cost.js') + root('site-fees/proposal.js')) && !/\beval\(|Function\(/.test(root('site-fees/cost.js')));
}

console.log('\n=== Never a guess ===');
check('unknown number = "needs input", no amount', E.priceRule(rule('PB-ENG-PERMIT'), {}, {}).amount === null && E.priceRule(rule('PB-ENG-PERMIT'), {}, {}).status === 'needs-input');
check('rate table not loaded = "see source", no amount', E.priceRule(rule('MDC-IMPACT-FIRE'), P, {}).status === 'see-source');
check('ERP tier needs wetland acres: without it, PM picks the row', E.priceRule(rule('SFWMD-ERP-IND'), { site_acres: 3 }, {}).status === 'pick');

console.log('\n=== Scope ===');
const lines = s => E.buildStack(R, { site: s, project: {}, picks: {} }).lines.map(l => l.rule.id);
const pb = lines({ county: 'broward', city: 'Pompano Beach', utilities: [] });
check('Pompano site gets Pompano + Broward + SFWMD rules, not Hollywood or Miami-Dade', pb.includes('PB-ENG-PERMIT') && pb.includes('BC-PLAT-REVIEW') && pb.includes('SFWMD-ERP-IND') && !pb.some(i => /^HWD-|^MDC-/.test(i)));
check('state road fees only when the site connects to a state road', !pb.includes('FDOT-CONN') && lines({ county: 'broward', city: 'Pompano Beach', utilities: [], stateRoad: true }).includes('FDOT-CONN'));
const inCity = lines({ county: 'palm-beach', city: 'Boca Raton', utilities: [] });
check('unincorporated county fees stay off a city site', !inCity.some(i => rule(i).scope.kind === 'uninc'));

console.log('\n=== Walls (security + compliance track S6-S8) ===');
const page = root('site-fees/index.html');
check('page and printout carry "Planning estimate for PE review. Not sealed or signed."', (page.match(/Planning estimate for PE review\. Not sealed or signed\./g) || []).length >= 2 && /Not sealed or signed/.test(page.slice(page.indexOf("$('xlsx')"))));
check('no seal, signature or certification field anywhere', !/seal block|signature line|certif(y|ied) by/i.test(page));
check('page stores and sends nothing (no POST, no storage, no keys)', !/method:\s*'POST'|localStorage|sessionStorage|supabase|service_role|sk_live/i.test(page + root('site-fees/engine.js')));
check('page is unlisted (noindex meta + header) and the contractor app does not link it', /noindex/.test(page) && /\/site-fees\/\*[\s\S]*noindex/.test(root('_headers')) && !/site-fees/.test(root('index.html')));
check('product never named "Engineering" on the page (Fla. Stat. 471.031)', !/even engineering|engineering services/i.test(page));

console.log('\n=== Address lookup (public maps, 2026-12-12) ===');
const LK = require('../site-fees/lookup.js');
const bc = E.citiesFor(R, 'broward'), md = E.citiesFor(R, 'miami-dade'), pbc = E.citiesFor(R, 'palm-beach');
check('county map "FORT LAUDERDALE" -> our Fort Lauderdale rules', LK.matchCity('FORT LAUDERDALE', bc).city === 'Fort Lauderdale');
check('Broward BMSD (unincorporated) -> county rules only', LK.matchCity('BMSD- CENTRAL COUNTY', bc).city === '');
check('a city we have no fees for -> "another city", name kept', LK.matchCity('PLANTATION', bc).city === '__other' && LK.matchCity('PLANTATION', bc).found === 'PLANTATION');
check('Miami-Dade "UNINCORPORATED MIAMI-DADE" -> unincorporated', LK.matchCity('UNINCORPORATED MIAMI-DADE', md).city === '');
check('Palm Beach "Unincorporated" and "CITY OF ..." names match', LK.matchCity('Unincorporated', pbc).city === '' && LK.matchCity('City of West Palm Beach', pbc).city === 'West Palm Beach');
check('utility codes map to our rule names (MDWS -> WASD, BC W&W -> Broward WWS), unknown codes dropped', JSON.stringify(LK.mapUtilities('miami-dade', ['MDWS', 'CH'])) === '["Miami-Dade Water & Sewer (WASD)"]' && LK.mapUtilities('broward', ['BC Water & Wastewater'])[0] === 'Broward County Water & Wastewater (WWS)');
check('every mapped utility name exists in the fee rules', Object.entries(LK.UTILITY_MAP).every(([c, m]) => Object.values(m).every(u => E.utilitiesFor(R, c).includes(u))));
check('lookup only GETs public map services (no POST, no storage, no keys)', !/method:\s*'POST'|localStorage|sessionStorage|supabase|token=|apikey|key=/i.test(root('site-fees/lookup.js')));
(async () => {
  const fake = { geocode: async () => ({ x: -80.14, y: 26.12, matched: 'X', county: 'broward', countyName: 'Broward' }),
    pointQuery: async url => /Municipality/.test(url) ? [{ CITYNAME: 'FORT LAUDERDALE' }] : /WaterandSewer/.test(url) ? [{ UTL_NAME: 'BC Water & Wastewater' }] : /Flood/.test(url) ? [{ FLD_ZONE: 'AH' }] : [] };
  const r = await LK.lookup('x', R, E.citiesFor, fake);
  check('lookup fills county, city and utility from the map answers', r.county === 'broward' && r.city === 'Fort Lauderdale' && r.utilities[0] === 'Broward County Water & Wastewater (WWS)' && r.info.some(i => i.value === 'AH'));
  const out = await LK.lookup('x', R, E.citiesFor, { geocode: async () => ({ x: 0, y: 0, county: null, countyName: 'Orange' }), pointQuery: async () => [] });
  check('address outside the 3 counties says so', /Orange County/.test(out.error) && !out.county);
  const down = await LK.lookup('x', R, E.citiesFor, { geocode: fake.geocode, pointQuery: async () => { throw new Error('down'); } });
  check('a map that does not answer -> warning, user picks it', down.city === null && down.warnings.length >= 1);
  const sq = [[[-80.150, 26.120], [-80.149, 26.120], [-80.149, 26.121], [-80.150, 26.121]]];
  const roadsFake = (parcelRings) => async (url, x, y, opt) => /Parcel/.test(url) ? (parcelRings ? [{ __geometry: { rings: parcelRings } }] : []) : /State_Roads/.test(url) ? [{ ROUTE: 'SR  842', _opt: opt }] : [];
  const srA = await LK.stateRoadCheck({ county: 'broward', x: -80.1495, y: 26.1205 }, roadsFake(sq));
  check('state road next to the parcel -> "SR 842" (spaces cleaned), checked from the parcel outline', JSON.stringify(srA) === '{"roads":["SR 842"],"how":"parcel"}');
  const huge = [[[-80.5, 26.0], [-80.0, 26.0], [-80.0, 26.9], [-80.5, 26.9]]];
  const srB = await LK.stateRoadCheck({ county: 'palm-beach', x: -80.05, y: 26.71 }, roadsFake(huge));
  check('a county-sized map shape is not used as a parcel -> falls back to the point check', srB.how === 'point');
  const srC = await LK.stateRoadCheck({ county: 'broward', x: 0, y: 0 }, async () => { throw new Error('down'); });
  check('state road map down -> roads null, user answers the question', srC.roads === null);
  check('page pre-sets the state road answer to Yes only when a road is found, and tells the user to confirm', /sr\.roads && sr\.roads\.length\) \{ \$\('stateRoad'\)\.value = '1'/.test(page) && /change it if the site's driveway and drainage won't connect/.test(page));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
