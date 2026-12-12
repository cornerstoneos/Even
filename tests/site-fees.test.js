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
