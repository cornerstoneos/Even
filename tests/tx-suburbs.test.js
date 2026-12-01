// Texas suburbs (2026-11-28): Collin County towns were their own empty markets (0 materials, 0 labor);
// now cities inside Dallas/Fort Worth/Houston/Austin/San Antonio. Copied harness from atl-clt-counties.
// (was: Atlanta + Charlotte city lists, founder 2026-11-25): each address gets its own
// county's permit rows, and same-named places elsewhere are not captured. Offline: the real resolver + permit filter + marketPayload
// out of server.js, the master batch as the database, and a fake zip lookup.
const fs=require('fs'),path=require('path');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d||''}`))};
const root=path.join(__dirname,'..');
const srv=fs.readFileSync(path.join(root,'server.js'),'utf8');
const a=srv.indexOf('// ─── Market resolution'), z=srv.indexOf('app.get(\'/api/market-data\'');
if(a<0||z<0) throw new Error('anchors moved in server.js');
const batch=JSON.parse(fs.readFileSync(path.join(root,'data/batches/even_master_batch.json'),'utf8'));
// Zip -> lat/lng answers for the zip checks (real zip centroids, rounded).
const ZIPS={'75024':[33.08,-96.80],'75069':[33.20,-96.64],'75002':[33.10,-96.67],'77494':[29.74,-95.82],'76092':[32.94,-97.15],'34677':[28.04,-82.67],'33701':[27.77,-82.64],'33511':[27.91,-82.29],'34741':[28.31,-81.42],'32771':[28.81,-81.30],'33602':[27.95,-82.46]};
const fakeFetch=async url=>{const zip=String(url).match(/us\/(\d{5})/)?.[1];const c=ZIPS[zip];
  return {ok:!!c,json:async()=>({places:[{latitude:String(c[0]),longitude:String(c[1])}]})};};
const P=new Function('require','fetch','app','express','MARKETS','MUNICIPALITIES','batch',
  srv.slice(a,z)+`
;getMarketData=async market=>{const m=batch.find(x=>x.market===market);return m?JSON.parse(JSON.stringify(m)):null;};
return {marketPayload,resolveMarket,filterPermits};`)(
  p=>require(p.startsWith('.')?path.join(root,p):p), fakeFetch, {get(){},post(){},use(){}}, {raw:()=>null,json:()=>null},
  require(path.join(root,'data/markets.json')), require(path.join(root,'data/municipalities.json')), batch);
const munis=r=>[...new Set((r.permits||[]).map(x=>x.municipality))];
const hasHills=r=>(r.permits||[]).some(x=>/Hillsborough/.test(x.municipality||''));

(async()=>{
  console.log('\n=== Texas suburbs (2026-11-28) ===');
  const M=require(path.join(root,'data/markets.json'));
  check('no empty Prosper/Frisco/McKinney markets left', !M.some(m=>['Prosper','Frisco','McKinney'].includes(m.market)));
  check('every markets.json market has a batch entry', M.every(m=>batch.some(b=>b.market===m.market)), M.filter(m=>!batch.some(b=>b.market===m.market)).map(m=>m.market).join());
  for(const [t,mk,city] of [['Plano, TX 75024','Dallas','Plano'],['Frisco, TX','Dallas','Frisco'],['McKinney, TX 75069','Dallas','McKinney'],['Allen, TX 75002','Dallas','Allen'],['Prosper, TX','Dallas','Prosper'],['Katy, TX 77494','Houston','Katy'],['Southlake, TX 76092','Fort Worth','Southlake'],['Round Rock, TX','Austin','Round Rock'],['New Braunfels, TX','San Antonio','New Braunfels'],['Sugar Land, TX','Houston','Sugar Land']]){
    const r=await P.marketPayload(t);
    check(`'${t}' -> ${mk}, materials + labor present, no big-city rows borrowed (${r.market}, ${(r.materials||[]).length}/${(r.labor||[]).length}, ${munis(r)})`,
      r.market===mk&&(r.materials||[]).length>0&&(r.labor||[]).length>0&&!munis(r).some(x=>/^City of (Dallas|Houston|Fort Worth|Austin|San Antonio) TX$/.test(x)));
  }
  for(const [t,mk,muni] of [['Frisco, TX','Dallas','City of Frisco TX'],['Allen, TX 75002','Dallas','City of Allen TX'],['Round Rock, TX','Austin','City of Round Rock TX'],['Plano, TX','Dallas','City of Plano TX'],['Georgetown, TX','Austin','City of Georgetown TX'],['Arlington, TX','Fort Worth','City of Arlington TX'],['McKinney, TX 75069','Dallas','City of McKinney TX'],['League City, TX','Houston','City of League City TX'],['Prosper, TX','Dallas','Town of Prosper TX'],['Baytown, TX','Houston','City of Baytown TX'],['Pasadena, TX','Houston','City of Pasadena TX'],['Schertz, TX','San Antonio','City of Schertz TX'],['Pflugerville, TX','Austin','City of Pflugerville TX'],['Denton, TX','Fort Worth','City of Denton TX'],['Celina, TX','Dallas','City of Celina TX']]){
    const r=await P.marketPayload(t);
    check(`'${t}' -> its own rows only, core fees complete (${r.permitScope}, ${munis(r)})`, r.market===mk&&munis(r).join()===muni&&r.permitScope==='municipality'&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing));
  }
  for(const [t,mk] of [['Dallas, TX','Dallas'],['Houston, TX','Houston'],['Fort Worth, TX','Fort Worth'],['Austin, TX','Austin'],['San Antonio, TX','San Antonio']]){
    const r=await P.marketPayload(t);
    check(`'${t}' keeps its own city rows (${r.permitScope}, ${munis(r)})`, r.market===mk&&munis(r).join()===`City of ${mk} TX`);
  }
  for(const [t,mk] of [['Weston, FL','Broward'],['Fairview, NC','Charlotte'],['Westlake, FL','Palm Beach']]){
    const r=await P.marketPayload(t);
    check(`same-name '${t}' stays ${mk} (got ${r.market})`, r.market===mk);
  }
  console.log('\n=== Arizona + Tennessee cities (2026-11-28) ===');
  for(const [t,mk,muni] of [['Nashville, TN','Nashville','Metro Nashville TN'],['Phoenix, AZ','Phoenix','City of Phoenix AZ']]){
    const r=await P.marketPayload(t);
    check(`'${t}' keeps its own city rows (${r.permitScope}, ${munis(r)})`, r.market===mk&&munis(r).join()===muni);
  }
  for(const [t,mk,muni,complete] of [['Phoenix, AZ','Phoenix','City of Phoenix AZ',true],['Mt. Juliet, TN','Nashville','City of Mount Juliet TN',true],['Scottsdale, AZ','Phoenix','City of Scottsdale AZ',false],['Surprise, AZ','Phoenix','City of Surprise AZ',false],['Mesa, AZ','Phoenix','City of Mesa AZ',true],['Peoria, AZ','Phoenix','City of Peoria AZ',false],['Gilbert, AZ','Phoenix','Town of Gilbert AZ',false],['Queen Creek, AZ','Phoenix','Town of Queen Creek AZ',true],['Goodyear, AZ','Phoenix','City of Goodyear AZ',true]]){
    const r=await P.marketPayload(t);
    check(`'${t}' -> its own rows (${r.permitScope}, ${munis(r)})`, r.market===mk&&munis(r).includes(muni)&&(complete?r.permitScope==='municipality'&&!(r.permitMissing||[]).length:true), JSON.stringify(r.permitMissing));
  }
  { const r=await P.marketPayload('Tucson, AZ');
    check(`'Tucson, AZ' -> City of Tucson FY27 rows, partial: only roofing missing (${r.permitScope}, ${JSON.stringify(r.permitMissing)})`, munis(r)[0]==='City of Tucson AZ'&&JSON.stringify(r.permitMissing)==='["roofing"]'&&munis(r).slice(1).every(x=>x==='Pima County AZ')); }
  for(const t of ['Memphis, TN','Germantown, TN']){ const r=await P.marketPayload(t);
    check(`'${t}' -> county-issued Memphis/Shelby rows (${r.permitScope})`, r.permitScope==='county-issued'&&munis(r).every(x=>/Shelby County TN/.test(x))&&munis(r).length===1); }
  { const r=await P.marketPayload('Murfreesboro, TN');
    check(`'Murfreesboro, TN' -> Res. 26-R-10 rows, only roofing missing (${r.permitScope})`, munis(r).join()==='City of Murfreesboro TN'&&JSON.stringify(r.permitMissing)==='["roofing"]'); }
  for(const [t,muni] of [['Franklin, TN','City of Franklin TN'],['Smyrna, TN','Town of Smyrna TN']]){ const r=await P.marketPayload(t);
    check(`'${t}' -> its own rows, only roofing missing (${r.permitScope})`, munis(r).join()===muni&&JSON.stringify(r.permitMissing)==='["roofing"]'); }
  for(const [t,mk] of [['Franklin, TN','Nashville'],['Murfreesboro, TN','Nashville'],['Oro Valley, AZ','Tucson']]){
    const r=await P.marketPayload(t);
    check(`'${t}' -> ${mk}, no big-city rows borrowed (${r.market}, ${munis(r)})`, r.market===mk&&!munis(r).some(x=>/^(City of Phoenix AZ|Metro Nashville TN)$/.test(x)));
  }
  for(const [t,mk] of [['Columbia','Columbia'],['Columbia, SC','Columbia'],['Columbia, TN','Nashville'],['Portland','Portland'],['Portland, TN','Nashville'],['Arlington, TX','Fort Worth']]){
    const r=await P.marketPayload(t);
    check(`same-name '${t}' -> ${mk} (got ${r&&r.market})`, r&&r.market===mk);
  }
  console.log('\n=== Raleigh area (2026-11-30) ===');
  { const r=await P.marketPayload('Raleigh, NC');
    check(`'Raleigh, NC' keeps its own city rows (${r.permitScope}, ${munis(r)})`, r.market==='Raleigh'&&munis(r).join()==='City of Raleigh NC'); }
  for(const t of ['Wendell, NC','Zebulon, NC','Rolesville, NC']){ const r=await P.marketPayload(t);
    check(`'${t}' -> Wake County rows as its own (county-issued, per Wake County FAQ) (${r.permitScope}, ${munis(r)})`, r.market==='Raleigh'&&r.permitScope==='county-issued'&&munis(r).join()==='Wake County NC'&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Leander, TX');
    check(`'Leander, TX' -> its own rows (roofing not on its sheet, so partial) (${r.permitScope}, ${munis(r)})`, r.market==='Austin'&&r.permitScope==='municipality-partial'&&munis(r)[0]==='City of Leander TX'&&JSON.stringify(r.permitMissing)==='["roofing"]', JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Knightdale, NC');
    check(`'Knightdale, NC' -> Wake County rows as its own (county-issued), complete (${r.permitScope}, ${munis(r)})`, r.market==='Raleigh'&&r.permitScope==='county-issued'&&munis(r).join()==='Wake County NC'&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing)); }
  for(const [t,muni] of [['Cary, NC','Town of Cary NC'],['Garner, NC','Town of Garner NC'],['Morrisville, NC','Town of Morrisville NC']]){ const r=await P.marketPayload(t);
    check(`'${t}' -> its own FY27 rows, core fees complete (${r.permitScope}, ${munis(r)})`, r.market==='Raleigh'&&r.permitScope==='municipality'&&munis(r).join()===muni&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing)); }
  for(const [t,muni,miss] of [['Apex, NC','Town of Apex NC','[]'],['Wake Forest, NC','Town of Wake Forest NC','[]'],['Holly Springs, NC','Town of Holly Springs NC','["roofing"]'],['Fuquay-Varina, NC','Town of Fuquay-Varina NC','["roofing"]']]){ const r=await P.marketPayload(t);
    check(`'${t}' -> Raleigh, its own rows, missing ${miss} (${r.permitScope}, ${munis(r)[0]})`, r.market==='Raleigh'&&munis(r)[0]===muni&&JSON.stringify(r.permitMissing||[])===miss, JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Conroe, TX'); check(`'Conroe, TX' -> own rows, roofing missing (${r.permitScope})`, r.market==='Houston'&&munis(r)[0]==='City of Conroe TX'&&JSON.stringify(r.permitMissing)==='["roofing"]', JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Cedar Park, TX'); check(`'Cedar Park, TX' -> own rows, roofing missing (${r.permitScope})`, r.market==='Austin'&&munis(r)[0]==='City of Cedar Park TX'&&JSON.stringify(r.permitMissing)==='["roofing"]', JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Kyle, TX'); check(`'Kyle, TX' -> own FY26 rows, trade fees by inspection so partial (${r.permitScope})`, r.market==='Austin'&&munis(r)[0]==='City of Kyle TX'&&r.permitScope==='municipality-partial', JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Summerville, SC'); check(`'Summerville, SC' -> Charleston, own rows, complete with re-roof under the building permit (${r.permitScope}, ${munis(r)[0]})`, r.market==='Charleston'&&munis(r)[0]==='Town of Summerville SC'&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing)); }
  for(const [t,mk,muni] of [['Hendersonville, TN','Nashville','City of Hendersonville TN'],['Gallatin, TN','Nashville','City of Gallatin TN'],['Lebanon, TN','Nashville','City of Lebanon TN'],['La Vergne, TN','Nashville','City of La Vergne TN'],['Nolensville, TN','Nashville','Town of Nolensville TN'],['Bartlett, TN','Memphis','City of Bartlett TN'],['Lakeland, TN','Memphis','City of Lakeland TN']]){ const r=await P.marketPayload(t);
    check(`'${t}' -> ${mk}, its own rows (${r.permitScope}, ${munis(r)[0]})`, r.market===mk&&munis(r)[0]===muni, JSON.stringify(r.permitMissing)); }
  for(const [t,mk] of [['Nashville, TN','Nashville'],['North Charleston, SC','Charleston'],['Goose Creek, SC','Charleston']]){ const r=await P.marketPayload(t);
    check(`'${t}' complete with the re-roof row (${r.permitScope})`, r.market===mk&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Millington, TN'); check(`'Millington, TN' -> Shelby County rows (county-issued) (${r.permitScope})`, r.market==='Memphis'&&r.permitScope==='county-issued', r.permitScope); }
  { const r=await P.marketPayload('Holly Springs, GA'); check(`'Holly Springs, GA' stays Atlanta (got ${r.market})`, r.market==='Atlanta'); }
  for(const t of []){ const r=await P.marketPayload(t);
    check(`'${t}' -> Raleigh, Wake County stand-in, no City of Raleigh rows borrowed (${r.permitScope}, ${munis(r)})`, r.market==='Raleigh'&&r.permitScope==='county-fallback'&&munis(r).join()==='Wake County NC'); }
  console.log('\n=== Charleston SC area + Fort Worth FY27 (2026-12-01) ===');
  { const r=await P.marketPayload('Charleston, SC'); check(`'Charleston, SC' keeps its own city rows (${r.permitScope}, ${munis(r)})`, r.market==='Charleston'&&munis(r).join()==='City of Charleston SC'); }
  for(const [t,muni,miss] of [['Mount Pleasant, SC','Town of Mount Pleasant SC','["electrical","plumbing","mechanical"]'],['North Charleston, SC','City of North Charleston SC','[]'],['Goose Creek, SC','City of Goose Creek SC','[]']]){ const r=await P.marketPayload(t);
    check(`'${t}' -> Charleston, its own rows, missing ${miss} (${r.permitScope}, ${munis(r)[0]})`, r.market==='Charleston'&&munis(r)[0]===muni&&!munis(r).includes('City of Charleston SC')&&JSON.stringify(r.permitMissing||[])===miss, JSON.stringify(r.permitMissing)); }
  for(const [t,mk] of [['Mount Pleasant, NC','Charlotte'],['Mount Pleasant, TN','Nashville']]){ const r=await P.marketPayload(t); check(`same-name '${t}' stays ${mk} (got ${r&&r.market})`, r&&r.market===mk); }
  { const r=await P.marketPayload('Fort Worth, TX'); check(`'Fort Worth, TX' -> FY27 rows (Ord. 26-28781), complete (${r.permitScope})`, r.market==='Fort Worth'&&munis(r).join()==='City of Fort Worth TX'&&r.permits.every(x=>x.date==='2026-10-01')&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing)); }
  { const r=await P.marketPayload('Dallas, TX'); check(`'Dallas, TX' -> July 2025 rows, alterations table covers trades, complete (${r.permitScope})`, r.market==='Dallas'&&munis(r).join()==='City of Dallas TX'&&r.permits.every(x=>x.date==='2025-07-01')&&r.permits.some(x=>/includes standalone trade permits/.test(x.work_type))&&!(r.permitMissing||[]).length, JSON.stringify(r.permitMissing)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
