// Out of AI credits (founder 12/26): the contractor gets a plain message, never the AI
// company's billing error, and the admin Home check says so. Real server, AI mocked.
const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
let pass=0,fail=0;const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'even-credits-')),DB=path.join(dir,'db.json'),LOG=path.join(dir,'log.txt');
fs.writeFileSync(LOG,'');fs.writeFileSync(DB,JSON.stringify({__crm_members:[{user_id:'22222222-2222-2222-2222-222222222222',role:'owner'}]}));
const port=43100+Math.floor(Math.random()*300),B=`http://localhost:${port}`,O='https://even-os.com';
const {loadPipeline}=require('../lib/pipeline');
(async()=>{
  const p=spawn(process.execPath,[path.join(__dirname,'helpers','scope-cache-server.js')],{env:{...process.env,FAKE_DB:DB,FAKE_LOG:LOG,PORT:String(port),USAGE_HASH_SECRET:'h'},stdio:['ignore','pipe','pipe']});
  await new Promise((res,rej)=>{p.stdout.on('data',d=>{if(/running on port/.test(d))res();});p.on('exit',c=>rej(new Error('exit '+c)));});
  const st=async(tok,q='')=>{const r=await fetch(B+'/api/admin/ai-status'+q,{headers:{origin:O,...(tok?{authorization:'Bearer '+tok}:{})}});return {s:r.status,b:await r.json()};};
  const run=async lang=>{const P=loadPipeline();const r=await fetch(B+'/api/estimate',{method:'POST',headers:{'content-type':'application/json',origin:O,'x-even-lang':lang,'user-agent':'T','x-forwarded-for':'203.0.113.9'},body:JSON.stringify({even_kind:'scope',max_tokens:3000,messages:[{role:'user',content:[{type:'text',text:P.scopePromptText({trade:'Plumbing',location:'Davie',projtype:'Residential',sqft:'not specified',lang,scope:'Replace a water heater '+Math.random(),nDocs:0,nImages:0})}]}],output_config:{effort:'low'}})});return {s:r.status,b:await r.json()};};
  try{
    check('no login: 401',(await st()).s===401);check('not an admin: 403',(await st('tok-free')).s===403);
    let r=await st('tok-pro');check('admin: working',r.b.state==='ok',JSON.stringify(r));
    fs.writeFileSync(LOG+'.no-credits','1');
    r=await run('en');check('contractor sees a plain message, code ai_down',r.s===402&&r.b.error.code==='ai_down'&&!/credit|anthropic|balance/i.test(r.b.error.message),JSON.stringify(r));
    r=await run('es');check('in Spanish too',/problema de nuestro lado/.test(r.b.error.message),JSON.stringify(r));
    r=await st('tok-pro');check('admin right after: out of money',r.b.state==='out'&&r.b.outAt,JSON.stringify(r));
    fs.unlinkSync(LOG+'.no-credits');
    r=await st('tok-pro','?fresh=1');check('credits added, Check again: working',r.b.state==='ok',JSON.stringify(r));
    const h=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8'),a=fs.readFileSync(path.join(__dirname,'..','admin','index.html'),'utf8');
    check('app shows it in both languages',/code==='ai_down'/.test(h)&&/We have a problem on our side/.test(h)&&/Tenemos un problema de nuestro lado/.test(h));
    check('admin Home has the card and the balance link',/id="ai-card"/.test(a)&&/settings\/billing/.test(a));
  }finally{p.kill();}
  console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
