// Commercial job costs (founder 2026-12-08): dumpster, portable toilet, temp fence + power, final clean,
// permit expediter are offered as their own lines on Light Commercial / Commercial jobs only, and never
// change material confidence. Prices checked on each provider's page 12/8 (sources in each row).
const fs=require('fs'),path=require('path');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d||''}`))};
const P=require('../lib/pipeline').loadPipeline();
const batch=JSON.parse(fs.readFileSync(path.join(__dirname,'..','data/batches/even_master_batch.json'),'utf8'));
for(const mk of ['Miami-Dade','Broward','Palm Beach']){
  const md=batch.find(m=>m.market===mk);
  const gc=md.materials.filter(r=>P.isGeneralConditions(r.category));
  check(`${mk}: 9 job-cost rows, each with a source link`, gc.length===9&&gc.every(r=>/https:\/\//.test(r.source)&&r.mid>0), gc.length);
  const cats=P.scopeMaterialCategories('Electrical',[{trade:'Electrical'}]);
  const com=P.buildCatalog(md,cats,{trade:'Electrical',commercial:true});
  const res=P.buildCatalog(md,cats,{trade:'Electrical',commercial:false});
  const gcIn=c=>c.materials.filter(e=>P.isGeneralConditions(e.row.category)).length;
  check(`${mk}: commercial electrical job sees the 9 job-cost rows`, gcIn(com)===9, gcIn(com));
  check(`${mk}: residential job sees none`, gcIn(res)===0, gcIn(res));
  const broad=P.buildCatalog(md,null,{trade:'General Contractor'});
  check(`${mk}: residential general contractor (all categories) still sees none`, gcIn(broad)===0, gcIn(broad));
  check(`${mk}: job costs never counted in material confidence`, P.inScopeMaterials(md.materials,null).every(r=>!P.isGeneralConditions(r.category)));
}
check('project type: Light Commercial and Commercial count, residential does not', P.isCommercialProject('Light Commercial')&&P.isCommercialProject('Commercial')&&!P.isCommercialProject('Residential — Single Family')&&!P.isCommercialProject(''));
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
check('app passes the project type into the catalog', /commercial:isCommercialProject\(ctx\.projtype\)/.test(html));
console.log(`\n──────────────\n${pass} passed, ${fail} failed\n`);process.exit(fail?1:0);
